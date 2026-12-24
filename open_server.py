#!/usr/bin/env python3
"""Tailscale 內網遊戲伺服器

在這台機器上執行：
    python3 open_server.py            在背景開啟伺服器（關掉終端機、登出後仍會繼續執行）
    python3 open_server.py status     查看伺服器狀態與網址
    python3 open_server.py stop       關閉伺服器
    python3 open_server.py restart    重新啟動
    python3 open_server.py run        在前景執行（Ctrl+C 結束），除錯用

需要先安裝並登入 Tailscale：伺服器會自動抓這台的 Tailscale IP（tailscale ip -4），只在這個位址上監聽，
所以只有同一個 Tailscale 內網的裝置連得到。
Tailscale 內網的裝置用瀏覽器打開 http://<這台的 Tailscale IP>:8686/ 就會看到遊戲大廳。
每個遊戲有自己的路徑：games/<名稱>.html 對應 http://<IP>:8686/<名稱>。
新增遊戲只要把 .html 放進 games/，不用重開伺服器。

每一局打完（或打到一半離開）會自動記錄下來，存在 gaming_data/<遊戲>/<年-月>/ 底下，一局一個 JSON 檔；
--data-dir 可以改存放位置。

train_out/<遊戲>/model.pt（train_gpu.py 練出來的模型）放著就能用：那個遊戲裡「電腦的打法」多了模型可以選
（正常、較弱兩種），選了之後電腦每一手都照模型出牌。模型檔換了不用重開伺服器；--model-dir 可以改放模型的資料夾。
用 status 可以看現在哪些遊戲有模型可以選。

LOCAL LLM（/local-llm）啟動時在背景用一句短對話預熱預設模型。LOCAL_LLM_WARMUP=off 可改為收到訊息才載入。

這個程式不會設定開機自動啟動；重新開機後要再執行一次。
"""

import argparse
import errno
import gzip
import hashlib
import html
import mimetypes
from functools import lru_cache
from zipfile import ZipFile
import ipaddress
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from contextlib import closing
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, quote, unquote, urlsplit

import llm_history
import local_llm
import rooms
from fengsheng_jobs import OPENINGS_PER_BAND, POOL_GOAL, FengshengJobs

try:
    import model_bot
except Exception as error:      # 訓練程式出問題時伺服器照常開，只是遊戲裡沒有模型可以選
    model_bot = None
    print(f"照模型出牌的功能沒有開（{type(error).__name__}：{error}）", flush=True)

DEFAULT_PORT = 8686
SCRIPT_PATH = Path(__file__).resolve()
BASE_DIR = SCRIPT_PATH.parent
GAMES_DIR = BASE_DIR / "games"
PID_FILE = BASE_DIR / "server.pid"
LOG_FILE = BASE_DIR / "server.log"
LOG_MAX_BYTES = 1_000_000

# 對局紀錄：預設存在專案裡的 gaming_data/（不進 git），--data-dir 可以改
DATA_DIR = BASE_DIR / "gaming_data"
RECORD_MAX_BYTES = 2_000_000    # 一局紀錄的大小上限（實際上一局只有幾 KB 到幾十 KB）
RECORD_ID_RE = re.compile(r"\d{8}-\d{6}-[a-z0-9]{6}")    # 開局時間＋亂碼，例如 20261120-164512-k3f9x2
RECORD_LOCK = threading.Lock()

# 沒有模型可以選時 GET /api/bot/<遊戲> 的回答（格式見 model_bot.Bots.info）
NO_MODEL = {"model": None, "why": None, "models": [], "strength": {}, "choices": []}

# 已知遊戲的顯示資料。新增的 .html 會用網頁標題顯示，卡片類型預設為「其他」。
CATALOG = {
    "banqi": {
        "name": "暗棋", "category": "棋類", "icon": "暗", "seats": 2,
        "desc": "翻出暗藏的棋子，以大吃小、隔子跳吃。",
        "aliases": ["暗棋"],
    },
    "xiangqi": {
        "name": "中國象棋", "category": "棋類", "icon": "帥", "seats": 2,
        "desc": "隔河對弈，調兵遣將，步步逼近敵帥。",
        "aliases": ["象棋"],
    },
    "reversi": {
        "name": "黑白棋", "category": "棋類", "icon": "黑", "seats": 2,
        "desc": "夾住對手的棋子翻面，搶下四角與多數。",
        "aliases": ["黑白棋"],
    },
    "mahjong": {
        "name": "台灣十六張麻將", "category": "麻將", "icon": "中", "seats": 4,
        "desc": "十六張起手，吃碰槓胡，依台數計分。",
        "aliases": ["麻將", "majhong"],
    },
    "mahjong-me": {
        "name": "台灣麻將（自我模式）", "category": "麻將", "icon": "發", "seats": 4,
        "desc": "三家電腦只胡您打出的牌，也不會自摸。",
        "aliases": [],
    },
    "gongzhu": {
        "name": "拱豬", "category": "撲克", "icon": "♠Q", "seats": 4,
        "desc": "跟花吃墩，避開黑桃 Q，搶下方塊 J。",
        "aliases": ["拱豬", "gongzhu_argon"],
    },
    "bigtwo": {
        "name": "大老二", "category": "撲克", "icon": "♠2", "seats": 4,
        "desc": "梅花 3 開局，比牌型、拚點數，搶先出完手牌。",
        "aliases": ["大老二"],
    },
    "paipaizhan": {
        "name": "誰是牛頭王", "category": "卡牌", "icon": "牛", "seats": 4,
        "desc": "四家同時蓋下牛頭數字牌，第六張收走前五張，累計牛頭罰分越少越好。",
        "aliases": ["誰是牛頭王", "排排站"],
    },
    "sanguosha": {
        "name": "三國殺", "category": "卡牌", "icon": "殺", "seats": 4,
        "desc": "選身分、點將，與同陣營玩家或 BOT 在四人軍爭桌交鋒。",
        "aliases": ["三國殺", "三国杀"],
    },
    "sanguosha-ol": {
        "name": "三國殺 OL", "category": "卡牌", "icon": "殺", "seats": 4,
        "desc": "591 個身分局武將版本。與真人或 BOT 選將，四人明陣營對戰。",
        "aliases": [],
    },
    "fengsheng": {
        "name": "風聲", "category": "卡牌", "icon": "密", "seats": 8,
        "desc": "三名潛伏戰線、三名軍情處爭奪情報。兩名打醬油 BOT 各自收集五張紅、藍情報，達成後繼續阻止雙方集滿情報。只有紅、藍方能獲勝。",
        "aliases": ["風聲", "风声"],
    },
    "criminal-dance": {
        "name": "犯人在跳舞", "category": "卡牌", "icon": "探", "seats": 4,
        "desc": "犯人牌會在四人之間換手。循線指認犯人，或帶著最後一張牌逃脫。",
        "aliases": ["犯人在跳舞"],
    },
    "love-letter": {
        "name": "月下情書", "category": "卡牌", "icon": "箋", "seats": 4,
        "desc": "抽一張、打一張。猜角色、比劍或換牌，設法留到最後。",
        "aliases": ["月下情書", "情書", "情书"],
    },
    "splendor": {
        "name": "璀璨寶石", "category": "卡牌", "icon": "◆", "seats": "2–4",
        "desc": "收集寶石、投資工坊，爭取貴族來訪與最高聲望。",
        "aliases": ["璀璨寶石"],
    },
    "balatro": {
        "name": "小丑牌：午夜劇場", "category": "撲克", "icon": "♦", "seats": 1,
        "desc": "湊出撲克牌型，組合小丑效果，挑戰八幕盲注。",
        "aliases": ["小丑牌", "午夜劇場"],
    },
    "local-llm": {
        "name": "LOCAL LLM", "category": "工具", "icon": "聊",
        "desc": "在主機上執行語言模型，進行多輪對話、分析文字與撰寫程式。",
        "aliases": ["llm", "本機對話"],
    },
}
CATEGORY_ORDER = ["棋類", "麻將", "撲克", "卡牌", "其他", "工具"]
SLUG_RE = re.compile(r"[a-z0-9][a-z0-9_-]*")

ASSETS_DIR = GAMES_DIR / "assets"
ASSET_TYPES = {".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
               ".png": "image/png", ".webp": "image/webp", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8",
               ".bin": "application/octet-stream", ".mp4": "video/mp4"}

NONAME_DIR = BASE_DIR / "vendor" / "noname"
NONAME_LOCAL = {"frame.html", "frame.css", "runtime.js", "tianfeng.js", "ol-rules.js", "backport.js", "editions.json", "skills.json", "LICENSE", "THIRD-PARTY.txt", "core.zip", "package.py", "README.md"}

@lru_cache(maxsize=2)
def noname_archive(name):
    return ZipFile(NONAME_DIR / name)


# 插在每個遊戲頁面最後：點左上角的遊戲圖示回到大廳（手機「加入主畫面」後沒有上一頁按鈕）
HOME_BUTTON = """<script>
(() => {
    const mark = document.querySelector('[data-game-mark], header > div:first-child > .rounded-xl, header .brand-mark');
    if (!mark) return;
    const link = document.createElement('a');
    link.className = 'table-home';
    link.href = '/';
    if (window.RoomTable || window.RoomMarket) link.target = '_top';
    link.title = '回遊戲大廳';
    link.setAttribute('aria-label', link.title);
    mark.replaceWith(link);
    link.append(mark);
    link.addEventListener('click', event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!confirm('離開牌桌，回到遊戲大廳？')) event.preventDefault();
    });
})();
</script>
"""

# 插在每個遊戲頁面的 <head>：自動記錄對局（__GAME__、__BUILD__ 由 add_lobby_links 填入）。
# 遊戲在每一局開始時呼叫 GameRecorder.begin(fn)，一局結束、或還沒打完就要換掉這一局之前呼叫 GameRecorder.end()；
# fn() 回傳這一局目前的紀錄。這裡負責編號和送到伺服器，送不出去的先留在瀏覽器，連得上時再送
RECORDER = """<script>
/* 遊戲伺服器加入：自動記錄對局 */
window.GameRecorder = (function () {
    var API = '/api/records/', GAME = '__GAME__', BUILD = '__BUILD__';
    var PREFIX = 'game_record:';    // 還沒送到伺服器的紀錄放在 localStorage 的 game_record:<遊戲>:<編號>
    var RETRY_MS = 60000;
    var session = token(8), current = null, ended = null, memory = {}, failed = {}, beaconed = {}, busy = false, timer = null;

    function token(length) {
        var chars = 'abcdefghijklmnopqrstuvwxyz0123456789', text = '';
        for (var i = 0; i < length; i++) text += chars.charAt(Math.floor(Math.random() * chars.length));
        return text;
    }

    // 玩家裝置上的時間，例如 2026-11-20T16:45:12+08:00
    function clock() {
        var d = new Date(), offset = -d.getTimezoneOffset(), minutes = Math.abs(offset);
        function pad(n) { return (n < 10 ? '0' : '') + n; }
        return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate())
            + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
            + (offset < 0 ? '-' : '+') + pad(Math.floor(minutes / 60)) + ':' + pad(minutes % 60);
    }

    // 瀏覽器不給用 localStorage（無痕模式、空間滿了）時改放在記憶體，這個頁面開著的期間照樣會送
    function read(key) {
        if (key in memory) return memory[key];
        try { return localStorage.getItem(key); } catch (e) { return null; }
    }
    function keep(key, text) {
        try { localStorage.setItem(key, text); delete memory[key]; } catch (e) { memory[key] = text; }
    }
    function drop(key) {
        delete memory[key];
        delete beaconed[key];
        try { localStorage.removeItem(key); } catch (e) {}
    }

    // 還沒送到伺服器的紀錄（包含之前開頁面時留下的），舊的排前面
    function waiting() {
        var keys = Object.keys(memory);
        try {
            for (var i = 0; i < localStorage.length; i++) {
                var key = localStorage.key(i);
                if (key && key.indexOf(PREFIX) === 0 && keys.indexOf(key) < 0) keys.push(key);
            }
        } catch (e) {}
        return keys.sort(function (a, b) {
            a = a.slice(a.lastIndexOf(':'));
            b = b.slice(b.lastIndexOf(':'));
            return a < b ? -1 : a > b ? 1 : 0;
        });
    }

    // 之前沒送成功的全部再試一次
    function retry() {
        failed = {};
        send();
    }

    // 一次送一筆。伺服器收下了，或明講這一筆永遠不收（格式不對、沒有這個遊戲、太大），就從瀏覽器刪掉；
    // 其他情況（連不上、伺服器出錯）先跳過，一分鐘後（或網路恢復、回到這個頁面時）再試
    function send() {
        if (busy) return;
        var key = waiting().filter(function (k) { return !failed[k]; })[0];
        if (!key) return;
        var body = read(key), game = key.split(':')[1];
        if (!body || !game) { drop(key); send(); return; }
        busy = true;
        function done(received) {
            busy = false;
            if (!received) {
                failed[key] = true;
                if (!timer) timer = setTimeout(function () { timer = null; retry(); }, RETRY_MS);
            } else if (read(key) === body) {
                drop(key);      // 送的途中這一局又有新的進度時先不刪，下一輪送新的
            }
            send();
        }
        try {
            fetch(API + game, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
                .then(function (response) {
                    done(response.ok || response.status === 400 || response.status === 404 || response.status === 413);
                }, function () { done(false); });
        } catch (e) {
            done(false);
        }
    }

    // 把這一局目前的樣子存下來準備送出；內容和上次一樣就不用再送
    function save() {
        if (!current) return;
        var record = current.snapshot();
        if (!record) return;
        var text = JSON.stringify(record);
        if (text === current.saved) return;
        current.saved = text;
        var out = {
            id: current.id, seq: ++current.seq, session: session, build: BUILD,
            status: record.finished ? 'finished' : 'unfinished', started: current.started, ended: clock()
        };
        for (var name in record) {
            if (name !== 'finished' && !(name in out)) out[name] = record[name];
        }
        var key = PREFIX + GAME + ':' + current.id;
        keep(key, JSON.stringify(out));
        delete failed[key];
    }

    // 離開頁面（關掉、切到別的 App、回大廳）：先存下打到一半的這一局，再用 sendBeacon 送，頁面關掉了也送得出去。
    // sendBeacon 不知道伺服器有沒有收到，所以紀錄先留在瀏覽器，下次開頁面時 send() 確認過才刪
    function leave() {
        save();
        var queued = !!navigator.sendBeacon;
        if (queued) {
            waiting().slice(-5).forEach(function (key) {
                var body = read(key);
                if (!body || beaconed[key] === body) return;
                if (navigator.sendBeacon(API + key.split(':')[1], body)) beaconed[key] = body;
                else queued = false;    // 太大或瀏覽器排不進去
            });
        }
        if (!queued) send();
    }

    // 記錄出錯不可以影響遊戲
    function quiet(fn) {
        return function (arg) {
            try { fn(arg); } catch (e) { if (window.console) console.error('GameRecorder', e); }
        };
    }

    document.addEventListener('visibilitychange', quiet(function () {
        if (document.visibilityState === 'hidden') leave(); else retry();
    }));
    window.addEventListener('pagehide', quiet(leave));
    window.addEventListener('online', quiet(retry));
    quiet(send)();

    return {
        // 新的一局開始。snapshot() 回傳這一局目前的紀錄；還沒有值得記的內容時回傳 null
        begin: quiet(function (snapshot) {
            var started = clock();
            ended = null;
            current = {
                id: started.slice(0, 19).replace(/[-:]/g, '').replace('T', '-') + '-' + token(6),
                started: started, seq: 0, saved: '', snapshot: snapshot
            };
        }),
        // 這一局結束，或還沒打完就要換掉：記下最後的樣子，之後不再更新這一局
        end: quiet(function () {
            if (current) {
                try { save(); } finally { ended = current; current = null; }
            }
            send();
        }),
        // 結算後悔牌回到這一局：沿用同一個編號並以較大的 seq 蓋過剛才結算的那一份
        reopen: quiet(function () {
            if (!current && ended) {
                current = ended;
                ended = null;
                save();
                send();
            }
        })
    };
})();
</script>
"""

# 插在每個遊戲頁面的 <head>：讓電腦照訓練好的模型出牌（__GAME__ 由 add_lobby_links 填入）。
# 玩家在遊戲裡選了模型的話，遊戲輪到電腦時呼叫 GameBot.choose(這一局到目前為止的紀錄, 輪到的座位, 打法)，
# 拿到的是模型選的那一手；伺服器上沒有模型、連不上、太久沒回答時拿到 null，遊戲就用自己原本的電腦。
# 遊戲頁面不用它也沒關係
BOT = """<script>
/* 遊戲伺服器加入：電腦照訓練好的模型出牌 */
window.GameBot = (function () {
    var API = '/api/bot/__GAME__';
    var WAIT_MS = 2500;     // 等伺服器回答最久多久，超過就當作連不上
    var REST_MS = 30000;    // 連不上之後隔多久才再問；這段時間電腦用遊戲自己的打法，不會每一手都卡住
    var model = null, models = [], strength = {}, choices = [], why = null, restUntil = 0, watchers = [];

    function changed() {
        watchers.forEach(function (fn) {
            try { fn(); } catch (e) { if (window.console) console.error('GameBot', e); }
        });
    }
    function learn(next, reason, all, rated, listed) {
        var before = JSON.stringify([model, why, models, strength, choices]);
        model = next || null;
        why = reason || null;
        models = model ? (Array.isArray(all) && all.length ? all : [model]) : [];
        strength = model && rated && typeof rated === 'object' ? rated : {};
        choices = model && Array.isArray(listed) ? listed : [];
        if (JSON.stringify([model, why, models, strength, choices]) !== before) changed();
    }
    function rest() {
        restUntil = Date.now() + REST_MS;
        setTimeout(changed, REST_MS + 50);
        changed();
    }

    // 問伺服器一次。回傳 Promise：{ status, body }；連不上、太久沒回答、回的不是 JSON 都是 null
    function ask(options) {
        return new Promise(function (resolve) {
            var settled = false, abort = window.AbortController ? new AbortController() : null;
            function settle(value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(value);
            }
            var timer = setTimeout(function () {
                settle(null);
                if (abort) abort.abort();
            }, WAIT_MS);
            if (abort) options.signal = abort.signal;
            try {
                fetch(API, options).then(function (response) {
                    return response.json().then(function (body) { settle({ status: response.status, body: body }); });
                }).catch(function () { settle(null); });
            } catch (e) {
                settle(null);
            }
        });
    }

    var api = {
        // 伺服器上這個遊戲的模型（沒指定模型時用的那一個）：{ name, id, saved, rounds, decisions, accuracy, chance,
        // finished }；沒有可以用的是 null
        model: function () { return model; },
        // 伺服器上這個遊戲的每個模型，格式同 model()，name 是模型的名稱（例如 '20261123_b'，沒有名稱的是 ''）
        models: function () { return models; },
        // 「電腦的打法」每個選項量出來的強度 { 'builtin': 56, 'normal:20261123_b': 100, ... }，最強的是 100；沒量過是 {}
        strength: function () { return strength; },
        // 伺服器設定好的「電腦的打法」選單 [{ label: 選單上的字, play: 'builtin' 或 '<打法>:<模型名稱>' }]；沒設定是 []
        choices: function () { return choices; },
        // 有模型檔卻不能用的原因；沒有這種情況是 null
        why: function () { return why; },
        // 剛剛連不上伺服器，暫時不問
        resting: function () { return Date.now() < restUntil; },
        // 模型換了、沒了，或連不上、恢復的時候呼叫 fn()
        watch: function (fn) { watchers.push(fn); },
        // 問伺服器現在有沒有模型。遊戲每一局開始時要問一次（沒問過就當作沒有模型）；模型換了不用重新整理頁面
        refresh: function () {
            return ask({ method: 'GET' }).then(function (answer) {
                if (answer && answer.body) {
                    var ok = answer.status === 200;
                    learn(ok && answer.body.model, answer.body.why, ok && answer.body.models, ok && answer.body.strength,
                        ok && answer.body.choices);
                }
            });
        },
        // 這一手模型出什麼。record：這一局到目前為止的紀錄；seat：輪到的那一家；mode：'normal'（正常）或 'weak'（較弱）；
        // name：問哪一個模型（models() 裡的 name，不給就是 model() 那一個）。
        // 回傳 Promise：{ play: 寫進紀錄的那一筆, mode, model: 模型的編號 }；沒有模型、連不上、伺服器不收時是 null
        choose: function (record, seat, mode, name) {
            if (!model || api.resting()) return Promise.resolve(null);
            var asked = typeof name === 'string' ? models.filter(function (m) { return m.name === name; })[0] : model;
            var body;
            try {
                body = JSON.stringify(typeof name === 'string'
                    ? { record: record, seat: seat, mode: mode, model: name } : { record: record, seat: seat, mode: mode });
            } catch (e) {
                return Promise.resolve(null);
            }
            var options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body };
            return ask(options).then(function (answer) {
                if (!answer || answer.status >= 500) { rest(); return null; }
                if (answer.status === 404) { learn(null, null); return null; }      // 模型被拿掉了
                if (answer.status !== 200 || !answer.body || !answer.body.play) return null;
                if (!asked || answer.body.model !== asked.id) api.refresh();         // 模型換了一個：更新說明
                return answer.body;
            });
        }
    };
    return api;
})();
</script>
"""


def now():
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def tailscale_ip():
    """這台在 Tailscale 內網的 IPv4 位址；Tailscale 沒連線時回傳 None。"""
    try:
        result = subprocess.run(["tailscale", "ip", "-4"], capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.SubprocessError):
        return None
    addresses = result.stdout.split()
    return addresses[0] if result.returncode == 0 and addresses else None


def read_title(path):
    """讀出網頁的 <title>，例如「台灣麻將 Mahjong - 網頁十六張麻將遊戲」取「台灣麻將 Mahjong」。"""
    try:
        with path.open("rb") as f:
            head = f.read(65536).decode("utf-8", "replace")
    except OSError:
        return None
    match = re.search(r"<title[^>]*>(.*?)</title>", head, re.I | re.S)
    if not match:
        return None
    return html.unescape(match.group(1)).split(" - ")[0].strip() or None


def find_games(include_tools=True):
    """大廳入口依分類與 CATALOG 排列。遊戲服務只查詢遊戲。"""
    games = []
    for path in GAMES_DIR.glob("*.html"):
        slug = path.stem.lower()
        if not path.is_file() or not SLUG_RE.fullmatch(slug):
            continue
        info = CATALOG.get(slug)
        if info is None:
            name = read_title(path) or path.stem
            info = {"name": name, "category": "其他", "icon": name[:1],
                    "desc": path.name, "aliases": []}
        if include_tools or info["category"] != "工具":
            games.append({"slug": slug, "path": path, **info})

    known = list(CATALOG)

    def order(game):
        category = game["category"]
        rank = CATEGORY_ORDER.index(category) if category in CATEGORY_ORDER else len(CATEGORY_ORDER)
        position = known.index(game["slug"]) if game["slug"] in known else len(known)
        return rank, category, position, game["slug"]

    return sorted(games, key=order)


def find_game(name, include_tools=True):
    """網址路徑（去掉斜線）對應的遊戲，例如 "mahjong" 或 "麻將"。"""
    name = name.lower()
    for game in find_games(include_tools):
        if name == game["slug"] or name in game["aliases"]:
            return game
    return None


def icon_uri(char):
    """瀏覽器分頁用的小圖示（桌遊室印記）。"""
    svg = ("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'>"
           "<rect width='64' height='64' rx='16' fill='#254c3d'/>"
           "<text x='32' y='45' font-size='38' font-weight='900' text-anchor='middle' "
           f"font-family='serif' fill='#fff6dc'>{html.escape(char)}</text></svg>")
    return "data:image/svg+xml," + quote(svg)


def page_shell(title, body):
    return f"""<!DOCTYPE html>
<html lang="zh-Hant" class="lobby">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="apple-mobile-web-app-title" content="棋聚桌遊室">
<meta name="theme-color" content="#f8f7f2">
<title>{html.escape(title)} · 棋聚桌遊室</title>
<link rel="icon" href="{icon_uri("棋")}">
<link rel="stylesheet" href="/assets/palette.css">
<link rel="stylesheet" href="/assets/lobby.css">
<script src="/assets/interface.js"></script>
</head>
<body>
<a class="skip-link" href="#main">跳至主要內容</a>
<header class="masthead"><div class="shell mast-inner">
  <a class="wordmark" href="/"><span class="club-mark" aria-hidden="true">⚄</span>棋聚桌遊室</a>
  <nav aria-label="主選單"><a class="nav-link" href="/#library">遊戲大廳</a></nav>
  <label class="appearance" data-theme-picker hidden>
    <i class="ui-icon i-palette" aria-hidden="true"></i>
    <select aria-label="大廳主題"></select><i class="ui-icon i-chevron-down" aria-hidden="true"></i>
  </label>
</div></header>
{body}
</body></html>"""


def game_card(game, modelled=False, favorite=False, favorites_only=False):
    slug, category = game["slug"], html.escape(game["category"], quote=True)
    name = html.escape(game["name"])
    art = "sanguosha" if slug == "sanguosha-ol" else slug
    if (ASSETS_DIR / f"{art}.webp").is_file():
        cover = f'<img src="/assets/{art}.webp" alt="" width="680" height="383" loading="lazy" decoding="async">'
    else:
        cover = f'<span class="cover-letter" aria-hidden="true">{html.escape(game["icon"])}</span>'
    seats_label = (f'1–{game["seats"] - rooms.MIN_BOTS.get(slug, 0)} 位真人'
                   if slug in rooms.MIN_BOTS or slug in rooms.AUTO_FILL else f'{game.get("seats")} 人')
    players = (f'<span class="players"><i class="ui-icon i-people" aria-hidden="true"></i>{seats_label}</span>'
               if game.get("seats") else "")
    model = '<span class="model">可以和模型對打</span>' if modelled else ""
    solo = (f'<a class="solo-link" href="/{slug}?solo=1" aria-label="單人遊玩《{name}》">單人遊玩</a>'
            if slug in rooms.CAPACITIES else "")
    star = ""
    if favorite is not None:
        pressed = "true" if favorite else "false"
        title = "移出最愛" if favorite else "加入最愛"
        star = f"""<form class="favorite-form" method="post" action="/api/favorites">
    <input type="hidden" name="game" value="{slug}">
    <input type="hidden" name="view" value="{'favorites' if favorites_only else 'all'}">
    <button class="favorite-toggle" type="submit" name="favorite" value="{'0' if favorite else '1'}"
      aria-label="收藏《{name}》" aria-pressed="{pressed}" title="{title}"><span aria-hidden="true"></span></button>
  </form>"""
    return f"""<div class="library-entry"><a class="game-card" data-category="{category}" href="/{slug}">
  <div class="cover">{cover}{model}</div>
  <div class="card-body">
    <div class="card-meta"><span>{category}</span>{players}</div>
    <h2>{name}</h2><p>{html.escape(game["desc"])}</p>
    <span class="card-arrow" aria-hidden="true"><i class="ui-icon i-arrow-up-right"></i></span>
  </div>
</a>{solo}{star}<p class="favorite-error" role="status"></p></div>"""


def lobby_page(address, bots=None, favorites=(), favorites_only=False, include_tools=True):
    games = find_games(include_tools)
    if favorites_only:
        games = [game for game in games if favorites and game["slug"] in favorites]
    tools = sum(game["category"] == "工具" for game in games)
    count = f"{len(games) - tools} 款遊戲" + (f" · {tools} 項工具" if tools else "")
    cards = "".join(game_card(game, bool(bots and game["category"] != "工具" and bots.info(game["slug"])["model"]),
                              None if favorites is None else game["slug"] in favorites, favorites_only)
                    for game in games)
    current = ' aria-current="page"'
    empty = ""
    if favorites is None:
        empty = '<p class="empty">暫時讀不到最愛，請重新整理後再試。</p>'
    elif favorites_only:
        empty = (f'<p id="favorites-empty" class="empty"{" hidden" if games else ""}>還沒有最愛。'
                 '<a href="/">回到「全部」</a>，點遊戲封面上的星號即可收藏。</p>')
    elif not games:
        empty = '<p class="empty">目前沒有遊戲。將遊戲 HTML 放入 games 資料夾後，就會出現在這裡。</p>'
    body = f"""<main class="shell lobby-main" id="main">
<section class="library" id="library" aria-labelledby="library-title">
  <div class="library-head">
    <div class="library-title"><h1 id="library-title">遊戲收藏</h1><span id="game-count" aria-live="polite">{count}</span></div>
    <form class="join-by-code" action="/room"><label>加入房間
      <input name="code" placeholder="六碼房號" maxlength="6" minlength="6" required autocapitalize="characters" autocomplete="off" spellcheck="false"></label>
      <button>加入</button></form>
    <nav class="filters" aria-label="篩選遊戲">
      <a href="/" data-filter="all"{'' if favorites_only else current}>全部</a>
      <a href="/?view=favorites" data-filter="favorites"{current if favorites_only else ''}>最愛</a>
    </nav>
  </div>
  <div class="library-grid">{cards}</div>
  {empty}
</section>
</main>
<footer class="shell lobby-footer">
  <p><i class="ui-icon i-hdd-network" aria-hidden="true"></i>Tailscale 內網<span class="address">{html.escape(address)}</span></p>
  <details><summary>加入主畫面<i class="ui-icon i-chevron-down" aria-hidden="true"></i></summary>
    <p>在 iPhone 或 iPad 上用 Safari 打開大廳，從分享選單選擇「加入主畫面」。</p></details>
</footer>"""
    return page_shell("遊戲大廳", body)


def room_page(game, code=""):
    slug = game["slug"]
    sizes = ",".join(str(n) for n in rooms.CAPACITIES[slug])
    art = "sanguosha" if slug == "sanguosha-ol" else slug
    editions = '<p><a href="/sanguosha-ol">三國殺 OL · 591 個武將版本</a></p>' if slug == "sanguosha" and not code else ""
    benchmark = ('<a class="simulation-link" href="/fengsheng-benchmark">角色評測與平衡開局池 →</a>'
                 if slug == "fengsheng" and not code else "")
    body = f"""<link rel="stylesheet" href="/assets/room.css">
<main class="shell room-main" id="main" data-game="{slug}" data-code="{code}" data-sizes="{sizes}"
      data-min-bots="{rooms.MIN_BOTS.get(slug, 0)}" data-auto-fill="{int(slug in rooms.AUTO_FILL)}">
  <section class="room-card" id="roomCard">
    <div class="room-cover"><img src="/assets/{art}.webp" alt=""></div>
    <div class="room-content">{benchmark}<h1>{html.escape(game["name"])}</h1>
      <div id="roomPanel"></div>{editions}
    </div>
  </section>
  <p id="roomPresence" role="status" hidden></p>
  <section id="roomTable" hidden></section>
  <p id="roomError" role="status" aria-live="polite"></p>
  <noscript>請開啟 JavaScript 以安排座位並加入對局。</noscript>
</main><script src="/assets/room.js"></script>"""
    return page_shell(game["name"], body)


def fengsheng_benchmark_page():
    return page_shell("風聲評測", f"""<link rel="stylesheet" href="/assets/fengsheng-benchmark.css">
<main class="shell simulations" id="main">
  <a href="/fengsheng">← 回風聲大廳</a>
  <h1>風聲評測 <span id="version"></span></h1>
  <p>兩項模擬都需要手動啟動。執行時會使用伺服器的 CPU，關閉分頁仍會繼續。</p>
  <div class="jobs">
    <section id="benchmark">
      <header><h2>角色評測</h2><span role="status">讀取中</span></header>
      <p>用隨機陣容統計角色勝率。每 10,000 局會儲存並暫停，確認後才跑下一批。</p>
      <div class="result">
        <strong></strong>
        <progress aria-label="角色評測進度" value="0" max="50000"></progress>
        <p class="detail"></p>
      </div>
      <button type="button" disabled>開始角色評測</button>
      <a href="/assets/fengsheng-benchmark.txt" target="_blank" rel="noopener" hidden>查看報告</a>
    </section>
    <section id="pool">
      <header><h2>平衡開局池</h2><span role="status">讀取中</span></header>
      <p>每組先模擬 100 局，通過初篩再跑 100 局。依合計勝率分成三池，各 <span id="poolQuota">{OPENINGS_PER_BAND:,}</span> 組，容許偏差 2 個百分點。</p>
      <div class="result">
        <div class="pool-count"><strong></strong><b id="poolPercent"></b></div>
        <progress aria-label="開局池建立進度" value="0" max="{POOL_GOAL}"></progress>
        <div id="poolBands"></div>
        <p class="detail"></p>
      </div>
      <button type="button" disabled>建立開局池</button>
      <p id="poolTime" hidden></p>
      <div class="pool-effect">
        <h3 id="poolMode">開局池如何影響對局</h3>
        <p><b>未建立、建立中或暫停時</b>，照常開桌，依角色強度和難度估配 BOT 陣容。</p>
        <p><b>建立完成後</b>，新對局優先依難度和真人選角配對，沒有符合的陣容就依角色強度估配。進行中的對局不變。</p>
        <p>單人可選己方目標勝率 40%、45%、50%、55% 或 60%。兩位以上真人固定平衡。</p>
      </div>
    </section>
  </div>
  <p id="error" role="alert"></p>
  <noscript>請開啟 JavaScript 以查看進度與啟動模擬。</noscript>
</main><script src="/assets/fengsheng-benchmark.js"></script>""")


def not_found_page():
    return page_shell("找不到遊戲", """<main class="shell missing" id="main">
  <p>404</p><h1>找不到這個遊戲</h1>
  <a class="play" href="/">回遊戲大廳<i class="ui-icon i-arrow-right" aria-hidden="true"></i></a>
</main>""")


def save_owner(address):
    ip = ipaddress.ip_address(address)
    return str(getattr(ip, "ipv4_mapped", None) or ip)


def game_favorites(data_dir, address, game=None, selected=False):
    """用連線 IP 查詢收藏。每次只變更一款遊戲，同一 IP 的多個分頁可同時儲存。"""
    path = data_dir / "favorites.sqlite3"
    if game is None and not path.exists():
        return set()
    owner = save_owner(address)
    data_dir.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""CREATE TABLE IF NOT EXISTS favorites (
            owner TEXT NOT NULL, game TEXT NOT NULL, PRIMARY KEY (owner, game)
        ) WITHOUT ROWID""")
        if game is not None:
            if selected:
                db.execute("INSERT OR IGNORE INTO favorites (owner, game) VALUES (?, ?)", (owner, game))
            else:
                db.execute("DELETE FROM favorites WHERE owner = ? AND game = ?", (owner, game))
        return {row[0] for row in db.execute("SELECT game FROM favorites WHERE owner = ?", (owner,))}


def insert_before(page, marker, extra, last):
    lower = page.lower()
    index = lower.rfind(marker) if last else lower.find(marker)
    return page if index < 0 else page[:index] + extra + page[index:]


def page_version(page):
    """遊戲檔的版本編號，記在每一局的紀錄裡（build），之後分得出這一局是哪一版的規則和電腦打的。

    用的是 git 的 blob 編號：`git log --all --find-object=<編號>` 可以查到是哪一次 commit 的檔案。
    """
    return hashlib.sha1(b"blob %d\0" % len(page) + page).hexdigest()


def fengsheng_sources():
    """Keep the input order in sync with openingSourceHash in fengsheng.js."""
    return sorted(p for p in ASSETS_DIR.glob("fengsheng*.js")
                  if re.fullmatch(r"fengsheng(?:-data|-policy[^.]*)?\.js", p.name))


def fengsheng_source_hash():
    digest = hashlib.sha256()
    for path in fengsheng_sources():
        digest.update(path.read_bytes())
    return digest.hexdigest()


def add_lobby_links(page, game, table_config="", room_table=False):
    """組裝伺服器提供的外觀與功能。對局版本始終取自原始遊戲 HTML。"""
    services = ""
    if not room_table and game["category"] != "工具":
        services = (RECORDER.replace("__GAME__", game["slug"]).replace("__BUILD__", page_version(page))
                    + BOT.replace("__GAME__", game["slug"]))
        if game["slug"] == "fengsheng":
            services += f'<script>window.FengshengOpeningHash="{fengsheng_source_hash()}"</script>'
    head = (table_config + f'<meta name="apple-mobile-web-app-title" content="{html.escape(game["name"])}">'
            f'<link rel="icon" href="{icon_uri(game["icon"])}">{services}')
    if game["slug"] in CATALOG:
        # 原始檔與 assets 同層；伺服器上的別名與帶尾斜線的網址一律從 /assets 載入。
        page = page.replace(b'href="assets/', b'href="/assets/').replace(b'src="assets/', b'src="/assets/')
    page = insert_before(page, b"</head>", head.encode(), last=False)
    if game["category"] == "工具":
        return page
    return insert_before(page, b"</body>", HOME_BUTTON.encode(), last=True)


def dump_record(record):
    """紀錄寫成 JSON：一個欄位一行；欄位內容是一串動作（或四家的手牌）時一筆一行，直接打開就看得懂。"""
    def compact(value):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

    lines = []
    for key, value in record.items():
        if isinstance(value, list) and value and all(isinstance(item, (dict, list)) for item in value):
            text = "[\n" + ",\n".join("  " + compact(item) for item in value) + "\n ]"
        else:
            text = compact(value)
        lines.append(f" {compact(key)}: {text}")
    return "{\n" + ",\n".join(lines) + "\n}\n"


def reject_constant(name):
    """紀錄裡不收 NaN、Infinity（不是標準 JSON，存下來別的程式讀不了）。"""
    raise ValueError(name)


def store_record(data_dir, game, record, address, agent):
    """把遊戲頁面送來的一局存成 <data_dir>/<遊戲>/<年-月>/<編號>.json。

    同一局可能送來不只一次（打到一半離開頁面時先存一次進度，回來打完再存一次），只留 seq 最大的那一份。
    回傳這次有沒有寫入；內容不合格式時丟出 ValueError。
    """
    if not isinstance(record, dict):
        raise ValueError("not an object")
    record_id, seq = record.get("id"), record.get("seq")
    if not isinstance(record_id, str) or not RECORD_ID_RE.fullmatch(record_id):
        raise ValueError("id")
    datetime.strptime(record_id[:15], "%Y%m%d-%H%M%S")    # 編號開頭要是真的日期時間（也決定存進哪個月的資料夾）
    if type(seq) is not int or seq < 0:
        raise ValueError("seq")

    # 這幾欄由伺服器決定，排在最前面；其餘照遊戲頁面送來的內容
    saved = {
        "game": game, "id": record_id,
        "status": "finished" if record.get("status") == "finished" else "unfinished",
        "started": record.get("started"), "ended": record.get("ended"),
        "saved": datetime.now().astimezone().isoformat(timespec="seconds"),
        "ip": address, "ua": agent,
    }
    saved.update((key, value) for key, value in record.items() if key not in saved)

    path = data_dir / game / f"{record_id[:4]}-{record_id[4:6]}" / f"{record_id}.json"
    with RECORD_LOCK:
        try:
            previous = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(previous, dict) and type(previous.get("seq")) is int and previous["seq"] >= seq:
                return False
        except (OSError, ValueError):
            pass    # 還沒存過這一局（或舊檔讀不出來）：直接寫
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(path.name + ".tmp")
        temporary.write_text(dump_record(saved), encoding="utf-8")
        os.replace(temporary, path)    # 寫完整份才換上去，不會留下寫到一半的檔案
    return True


class GameHandler(BaseHTTPRequestHandler):
    server_version = "GameServer/1.0"
    timeout = 60

    def version_string(self):
        return self.server_version

    def do_GET(self):
        self.respond(send_body=True)

    def do_HEAD(self):
        self.respond(send_body=False)

    def do_POST(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/api/fengsheng-benchmark":
            return self.fengsheng_request(write=True)
        if path in ("/api/local-llm/chat", "/api/local-llm/warmup", "/api/local-llm/history"):
            return self.llm_chat(path.rsplit("/", 1)[-1])
        if path == "/api/rooms" or path.startswith("/api/rooms/"):
            return self.room_request(path, write=True)
        if path == "/api/favorites":
            return self.update_favorite()
        if path.startswith("/api/records/"):
            return self.receive_record(path[len("/api/records/"):])
        if path.startswith("/api/bot/"):
            return self.bot_play(path[len("/api/bot/"):])
        self.send_text(HTTPStatus.NOT_FOUND, "not found")

    def fengsheng_request(self, write=False, send_body=True):
        start = None
        if write:
            body = self.read_body()
            if body is None:
                return
            try:
                if self.headers.get_content_type() != "application/json" or len(body) > 512:
                    raise ValueError
                start = json.loads(body, parse_constant=reject_constant)
                if not isinstance(start, dict) or set(start) not in ({"job", "key", "goal"}, {"job", "key", "goal", "action"}):
                    raise ValueError
            except (ValueError, RecursionError):
                return self.send_json(HTTPStatus.BAD_REQUEST, {"error": "請確認評測項目與批次。"})
        try:
            status, data = self.server.fengsheng_jobs.request(start)
        except (OSError, ValueError) as error:
            print(f"風聲評測無法執行，{error}", flush=True)
            status, data = HTTPStatus.SERVICE_UNAVAILABLE, {"error": "無法讀取或啟動評測，請查看伺服器紀錄。"}
        return self.send_json(status, data, send_body)

    def llm_chat(self, action):
        body = self.read_body()
        if body is None:
            return
        try:
            data = json.loads(body, parse_constant=reject_constant)
        except (ValueError, RecursionError):
            return self.send_json(HTTPStatus.BAD_REQUEST, {"error": "無法讀取對話內容。"})

        # 首筆資料以前仍可回傳 HTTP 錯誤。開始串流後，每行是一個完整的 JSON 事件。
        started = False
        try:
            if not isinstance(data, dict):
                raise local_llm.ChatError(400, "無法讀取對話內容。")
            if action == "warmup":
                self.server.llm.warmup(data.get("model"))
                return self.send_json(HTTPStatus.OK, {"done": True})
            if self.server.llm.mode not in ("auto", "cpu"):
                raise local_llm.ChatError(503, "這台主機已停用 LOCAL LLM。")
            if action == "history":
                return self.send_json(HTTPStatus.OK, self.server.history.manage(data))
            with closing(self.server.llm_events(data)) as events:
                for event in events:
                    if not started:
                        self.send_response(HTTPStatus.OK)
                        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
                        self.send_header("Cache-Control", "no-store")
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.send_header("Connection", "close")
                        self.end_headers()
                        self.close_connection = started = True
                    self.wfile.write((json.dumps(event, ensure_ascii=False) + "\n").encode())
        except local_llm.ChatError as error:
            if not started:
                return self.send_json(error.status, {"error": str(error)})
            self.wfile.write((json.dumps({"error": str(error)}) + "\n").encode())

    def room_request(self, path, write=False, send_body=True):
        parts = path.strip("/").split("/")[2:]
        scheme, _, value = self.headers.get("Authorization", "").partition(" ")
        token = value if scheme.lower() == "bearer" else ""
        try:
            if write:
                body = self.read_body()
                if body is None:
                    return
                rooms.require(len(body) <= 4096, 413, "操作資料過大。")
                data = json.loads(body, parse_constant=reject_constant)
                rooms.require(isinstance(data, dict), 400, "房間資料格式有誤。")
                rooms.require(rooms.TOKEN_RE.fullmatch(token), 403, "缺少座位憑證，請重新加入。")
            if write and not parts:
                slug = data.get("game")
                game = find_game(slug, include_tools=False) if isinstance(slug, str) else None
                rooms.require(game is not None, 404, "找不到這款遊戲。")
                folder, address, agent = self.server.data_dir, self.client_address[0], self.headers.get("User-Agent", "")
                build = page_version(game["path"].read_bytes())

                def save(record):
                    try:
                        store_record(folder, game["slug"], dict(record, build=build), address, agent)
                    except OSError as error:
                        print(f"[{now()}] 房間對局紀錄寫入失敗：{error}", flush=True)

                result = self.server.rooms.create(slug, data.get("count"), data.get("humans"), token, save, self.server.bots)
            else:
                rooms.require(parts and rooms.CODE_RE.fullmatch(parts[0]), 404, "找不到房間。")
                room = self.server.rooms.get(parts[0])
                if write:
                    rooms.require(len(parts) == 2, 404, "找不到這個房間操作。")
                    result = room.update(token, parts[1], data)
                else:
                    rooms.require(len(parts) == 1, 404, "找不到房間。")
                    since = parse_qs(urlsplit(self.path).query).get("since", ["-1"])[0]
                    result = room.read(token, int(since) if send_body else None)
            self.send_json(HTTPStatus.OK, result, send_body)
        except rooms.RoomError as error:
            self.send_json(error.status, {"error": str(error)}, send_body)
        except (ValueError, RecursionError):
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "房間資料格式有誤。"}, send_body)

    def read_body(self):
        """遊戲頁面 POST 過來的內容。不收的（沒寫長度、太大、別的網站的網頁送來的）回應原因後回傳 None。"""
        try:
            length = int(self.headers.get("Content-Length", ""))
        except ValueError:
            return self.send_text(HTTPStatus.LENGTH_REQUIRED, "Content-Length required")
        if length > 10 * RECORD_MAX_BYTES:    # 大得離譜的不收，直接斷線
            self.close_connection = True
            return self.send_text(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "record too large")
        body = self.rfile.read(max(length, 0))    # 先把內容收完再回應，對方才收得到被拒絕的原因
        if length > RECORD_MAX_BYTES:
            return self.send_text(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "record too large")
        # 只收遊戲頁面自己送來的：別的網站的網頁不能叫瀏覽器往這裡寫資料
        origin = self.headers.get("Origin")
        if origin is not None and urlsplit(origin).netloc != self.headers.get("Host"):
            return self.send_text(HTTPStatus.FORBIDDEN, "cross-site request")
        return body

    def update_favorite(self):
        body = self.read_body()
        if body is None:
            return
        try:
            fields = parse_qs(body.decode(), strict_parsing=True, max_num_fields=3)
        except ValueError:
            return self.send_text(HTTPStatus.BAD_REQUEST, "invalid favorite")
        if len(fields.get("game", [])) != 1 or fields.get("favorite") not in (["0"], ["1"]):
            return self.send_text(HTTPStatus.BAD_REQUEST, "invalid favorite")
        game = find_game(fields["game"][0])
        if game is None:
            return self.send_text(HTTPStatus.NOT_FOUND, "unknown game")
        selected = fields["favorite"] == ["1"]
        try:
            favorites = game_favorites(self.server.data_dir, self.client_address[0], game["slug"], selected)
        except (OSError, sqlite3.Error):
            return self.send_text(HTTPStatus.SERVICE_UNAVAILABLE, "最愛儲存失敗，請再試一次。")
        if "application/json" in self.headers.get("Accept", ""):
            return self.send_json(HTTPStatus.OK, {"favorite": game["slug"] in favorites})
        # 一般 HTML 表單也能收藏，重新整理大廳時不會再次送出。
        self.send_response(HTTPStatus.SEE_OTHER)
        self.send_header("Location", "/?view=favorites" if fields.get("view") == ["favorites"] else "/")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def receive_record(self, name):
        """遊戲頁面送來的一局紀錄（POST /api/records/<遊戲>）：存進對局紀錄資料夾。"""
        body = self.read_body()
        if body is None:
            return
        game = find_game(name, include_tools=False)
        if game is None:
            return self.send_text(HTTPStatus.NOT_FOUND, "unknown game")
        try:
            record = json.loads(body, parse_constant=reject_constant)
            written = store_record(self.server.data_dir, game["slug"], record,
                                   self.client_address[0], self.headers.get("User-Agent", ""))
        except (ValueError, RecursionError) as e:
            return self.send_text(HTTPStatus.BAD_REQUEST, f"bad record: {e}")
        except OSError as e:
            print(f"[{now()}] 對局紀錄寫入失敗：{e}", flush=True)
            return self.send_text(HTTPStatus.INTERNAL_SERVER_ERROR, "cannot save the record")
        self.send_text(HTTPStatus.OK, "saved" if written else "already saved")

    def bot_info(self, name, send_body=True):
        """這個遊戲現在有沒有模型可以用（GET /api/bot/<遊戲>）：{"model": 沒指定時用的模型的說明或 null,
        "why": 不能用的原因, "models": 每個能用的模型的說明}（見 model_bot.Bots.info）。"""
        game = find_game(name, include_tools=False)
        if game is None:
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "unknown game"}, send_body)
        bots = self.server.bots
        self.send_json(HTTPStatus.OK, bots.info(game["slug"]) if bots else NO_MODEL, send_body)

    def bot_play(self, name):
        """輪到電腦，問模型這一手出什麼（POST /api/bot/<遊戲>，內容是 {"record": 這一局到目前為止的紀錄,
        "seat": 輪到的座位, "mode": "normal" 或 "weak", "model": 模型的名稱（可以不給）}）。
        這個遊戲沒有模型時回 404，遊戲頁面就用自己的電腦。"""
        body = self.read_body()
        if body is None:
            return
        game, bots = find_game(name, include_tools=False), self.server.bots
        if game is None:
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "unknown game"})
        if not bots:
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "no model"})
        try:
            asked = json.loads(body, parse_constant=reject_constant)
            if not isinstance(asked, dict):
                raise ValueError("not an object")
            answer = bots.play(game["slug"], asked.get("record"), asked.get("seat"), asked.get("mode", "normal"),
                               asked.get("model"))
        except (ValueError, RecursionError) as e:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"error": f"bad request: {e}"})
        except model_bot.Refused as e:
            return self.send_json(HTTPStatus.BAD_REQUEST, {"error": str(e)})
        except Exception:       # 模型算到一半出錯：記下來，遊戲頁面會改用自己的電腦
            print(f"[{now()}] 模型出牌失敗（{game['slug']}）：\n{traceback.format_exc()}", flush=True)
            return self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "the model failed"})
        if not answer:
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "no model"})
        self.send_json(HTTPStatus.OK, answer)

    def send_json(self, status, value, send_body=True):
        body = json.dumps(value, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if send_body:
            self.wfile.write(body)

    def send_text(self, status, text):
        body = text.encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def send_movie(self, file, send_body):
        # Safari and the reference chapter picker both seek with HTTP byte ranges.
        try:
            stream = file.open("rb")
        except OSError:
            return self.send_error(HTTPStatus.NOT_FOUND)
        with stream:
            stat = os.fstat(stream.fileno())
            size = stat.st_size
            etag = f'"{stat.st_mtime_ns:x}-{size:x}"'
            if self.headers.get("If-None-Match") == etag:
                self.send_response(HTTPStatus.NOT_MODIFIED)
                self.send_header("ETag", etag)
                self.end_headers()
                return
            start, end = 0, size - 1
            requested = self.headers.get("Range")
            partial = requested and self.headers.get("If-Range", etag) == etag
            if partial:
                m = re.fullmatch(r"bytes=(\d{0,20})-(\d{0,20})", requested)
                if m and any(m.groups()):
                    if m[1]:
                        start = int(m[1])
                        end = min(end, int(m[2])) if m[2] else end
                    else:
                        start = max(0, size - int(m[2]))
                else:
                    start = size
                if start > end:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
            self.send_response(HTTPStatus.PARTIAL_CONTENT if partial else HTTPStatus.OK)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "private, no-cache")
            self.send_header("Content-Length", str(end - start + 1))
            if partial:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if send_body:
                stream.seek(start)
                remaining = end - start + 1
                try:
                    while remaining > 0:
                        chunk = stream.read(min(256 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    pass

    def send_noname(self, name, send_body):
        path = Path(name)
        if path.is_absolute() or ".." in path.parts or not name:
            return self.send_page(HTTPStatus.NOT_FOUND, not_found_page(), send_body)
        try:
            if name in NONAME_LOCAL:
                file = NONAME_DIR / name
                stamp = file.stat().st_mtime_ns
                read = file.read_bytes
            else:
                archive = noname_archive("cards.zip" if name.startswith("image/card/") else "core.zip")
                entry = archive.getinfo(name)
                stamp = entry.CRC
                read = lambda: archive.read(entry)
        except (OSError, KeyError):
            return self.send_page(HTTPStatus.NOT_FOUND, not_found_page(), send_body)
        etag = f'"noname-{stamp:x}"'
        cached = self.headers.get("If-None-Match") == etag
        self.send_response(HTTPStatus.NOT_MODIFIED if cached else HTTPStatus.OK)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
        if not cached:
            body = read()
            media = "text/plain; charset=utf-8" if name == "LICENSE" else (mimetypes.guess_type(name)[0] or "application/octet-stream")
            self.send_header("Content-Type", media)
            if len(body) > 2048 and path.suffix in (".js", ".json", ".css", ".html"):
                self.send_header("Vary", "Accept-Encoding")
                if "gzip" in self.headers.get("Accept-Encoding", ""):
                    body = gzip.compress(body, compresslevel=3, mtime=0)
                    self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if send_body and not cached:
            self.wfile.write(body)

    def send_asset(self, name, send_body):
        # 僅公開 assets 裡的前端檔案。請求路徑不能包含子目錄。
        media = ASSET_TYPES.get(Path(name).suffix)
        if not media or not re.fullmatch(r"[a-z0-9-]+\.[a-z0-9]+", name):
            return self.send_page(HTTPStatus.NOT_FOUND, not_found_page(), send_body)
        file = ASSETS_DIR / name
        if media == "video/mp4":
            if name == "sanguosha-reference.mp4" and not file.is_file():
                file = Path.home() / "劉焉1k7.mp4"
            return self.send_movie(file, send_body)
        try:
            with file.open("rb") as stream:
                stat = os.fstat(stream.fileno())
                etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
                cached = self.headers.get("If-None-Match") == etag
                body = stream.read() if send_body and not cached else None
        except OSError:
            return self.send_page(HTTPStatus.NOT_FOUND, not_found_page(), send_body)
        self.send_response(HTTPStatus.NOT_MODIFIED if cached else HTTPStatus.OK)
        self.send_header("ETag", etag)
        self.send_header("Cache-Control", "no-cache")
        if not cached:
            self.send_header("Content-Type", media)
            self.send_header("Content-Length", str(stat.st_size))
            self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if body is not None:
            self.wfile.write(body)

    def respond(self, send_body):
        path = unquote(urlsplit(self.path).path)
        query = parse_qs(urlsplit(self.path).query)
        if path == "/fengsheng-benchmark":
            return self.send_page(HTTPStatus.OK, fengsheng_benchmark_page(), send_body)
        if path == "/api/fengsheng-benchmark":
            return self.fengsheng_request(send_body=send_body)
        if path == "/api/local-llm/models":
            return self.send_json(HTTPStatus.OK, self.server.llm.info(), send_body)
        if path.startswith("/api/rooms/"):
            return self.room_request(path, send_body=send_body)
        if path == "/room" or path.startswith("/room/"):
            code = (query.get("code", [""])[0] if path == "/room" else path[6:]).strip().upper()
            try:
                room = self.server.rooms.get(code)
            except rooms.RoomError:
                page = page_shell("找不到房間", '<main class="shell missing" id="main"><h1>找不到房間</h1>'
                                  '<p>請確認六碼房號，或向房主索取新的邀請連結。</p><a class="play" href="/">回遊戲大廳</a></main>')
                return self.send_page(HTTPStatus.NOT_FOUND, page, send_body)
            if path != "/room/" + code:
                self.send_response(HTTPStatus.SEE_OTHER)
                self.send_header("Location", "/room/" + code)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            return self.send_page(HTTPStatus.OK, room_page(dict(slug=room.game, **CATALOG[room.game]), code), send_body)
        if path.startswith("/assets/noname/"):
            return self.send_noname(path[len("/assets/noname/"):], send_body)
        if path.startswith("/assets/"):
            return self.send_asset(path[len("/assets/"):], send_body)
        if path in ("/", "/index.html"):
            favorites_only = parse_qs(urlsplit(self.path).query).get("view") == ["favorites"]
            try:
                favorites = game_favorites(self.server.data_dir, self.client_address[0])
            except (OSError, sqlite3.Error):
                favorites = None
            page = lobby_page(self.headers.get("Host", ""), self.server.bots, favorites, favorites_only,
                              include_tools=self.server.llm.visible)
            return self.send_page(HTTPStatus.OK, page, send_body, cache_control="private, no-store")
        if path.startswith("/api/bot/"):
            return self.bot_info(path[len("/api/bot/"):], send_body)
        if path == "/favicon.ico":
            self.send_response(HTTPStatus.NO_CONTENT)
            self.end_headers()
            return
        game = find_game(path.strip("/"))
        if game is None:
            return self.send_page(HTTPStatus.NOT_FOUND, not_found_page(), send_body)
        config = ""
        room_table = False
        if game["slug"] in rooms.CAPACITIES:
            if query.get("table") == ["1"]:
                room_table = True
                if game["slug"] == "splendor":
                    config = '<script>window.RoomMarket = true;</script>'
                else:
                    config = '<script>if (parent === window) location.replace(location.pathname);</script>'
            elif query.get("solo") == ["1"]:
                sizes = rooms.CAPACITIES[game["slug"]]
                count = next((n for n in sizes if query.get("seats") == [str(n)]), sizes[-1])
                config = f'<script>window.RoomSoloSeats = {count};</script>'
            else:
                return self.send_page(HTTPStatus.OK, room_page(game), send_body)
        try:
            page = game["path"].read_bytes()
        except OSError:
            return self.send_page(HTTPStatus.NOT_FOUND, not_found_page(), send_body)
        self.send_page(HTTPStatus.OK, add_lobby_links(page, game, config, room_table), send_body)

    def send_page(self, status, page, send_body, cache_control="no-cache"):
        body = page.encode() if isinstance(page, str) else page
        compress = "gzip" in self.headers.get("Accept-Encoding", "")
        if compress:
            body = gzip.compress(body)
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        if compress:
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Vary", "Accept-Encoding")
        self.end_headers()
        if send_body:
            self.wfile.write(body)

    def log_request(self, code="-", size="-"):
        # 電腦每出一張牌就問一次模型：問成功的不記（不然紀錄檔全是這個），出錯的照記
        if getattr(self, "path", "").startswith(("/api/bot/", "/api/rooms")) and getattr(code, "value", code) == HTTPStatus.OK:
            return
        super().log_request(code, size)

    def log_message(self, format, *args):
        print(f"[{now()}] {self.client_address[0]} {format % args}", flush=True)


class GameServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_port = False  # 同一個 port 不能被第二個伺服器搶走
    data_dir = DATA_DIR       # 對局紀錄存放的資料夾
    bots = None               # 訓練好的模型（model_bot.Bots）；None＝沒有模型可以選，電腦都用遊戲頁面自己的打法

    def __init__(self, *args, **kwargs):
        self.next_reap = time.monotonic() + 60
        self.llm = local_llm.LocalLLM()
        self.history = llm_history.ChatHistory(Path(os.environ.get("LOCAL_LLM_DATA") or BASE_DIR / "llm_data").expanduser())
        self.fengsheng_jobs = FengshengJobs(BASE_DIR, ASSETS_DIR, fengsheng_source_hash)
        self.rooms = None  # 綁定位址失敗時，父類別會在取得實際連接埠前呼叫 server_close()
        super().__init__(*args, **kwargs)
        host, port = self.server_address[:2]
        self.rooms = rooms.Rooms(f"http://{host if host != '0.0.0.0' else '127.0.0.1'}:{port}")

    def llm_events(self, data):
        """只有完整的問答會接到該帳號的對話，預熱不經過這裡。"""
        previous_query = self.history.check_and_get_query(data)
        parts, sources, query = [], [], ""
        with closing(self.llm.chat(data, previous_query=previous_query)) as events:
            for event in events:
                if event.get("reset"):
                    parts.clear()
                if "text" in event:
                    parts.append(event["text"])
                if "sources" in event:
                    sources = event["sources"]
                if "web_query" in event:
                    query = event["web_query"]
                if event.get("done") and "".join(parts).strip():
                    turn = {"question": data["messages"][-1]["content"], "answer": "".join(parts),
                            "model": data["model"], "web_query": query if sources else "",
                            "sources": sources, "stats": dict(event)}
                    event["conversation"] = self.history.append(data, turn)
                yield event

    def warm_llm(self):
        """伺服器啟動時執行一次，預熱失敗仍可進大廳或稍後重新提問。"""
        try:
            elapsed = self.llm.warmup()
            if elapsed is not None:
                print(f"[{now()}] LOCAL LLM 預熱完成，含載入的首字時間 {elapsed:.2f} 秒", flush=True)
        except local_llm.ChatError as error:
            print(f"[{now()}] LOCAL LLM 預熱失敗，{error}", flush=True)

    def service_actions(self):
        if time.monotonic() >= self.next_reap:
            self.rooms.reap()
            self.llm.reap()
            self.fengsheng_jobs.reap()
            self.next_reap = time.monotonic() + 60

    def server_close(self):
        self.llm.close()
        self.fengsheng_jobs.close()
        if self.rooms is not None:
            self.rooms.reap(closing=True)
        super().server_close()

    def handle_error(self, request, client_address):
        # 手機切換 App 或關掉分頁時常會中斷連線，不必印出錯誤
        if isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)):
            return
        super().handle_error(request, client_address)


def is_server(pid):
    try:
        return SCRIPT_PATH.name.encode() in Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:
        return False


def read_pid_file():
    """執行中的伺服器 (pid, host, port)；沒在執行時回傳 None。"""
    try:
        pid, host, port = PID_FILE.read_text().split()
        pid, port = int(pid), int(port)
    except (OSError, ValueError):
        return None
    return (pid, host, port) if is_server(pid) else None


def print_urls(host, port, include_tools=None):
    base = f"http://{host}:{port}"
    if include_tools is None:
        try:
            with urllib.request.urlopen(base + "/api/local-llm/models", timeout=3) as response:
                include_tools = not json.load(response)["error"]
        except (OSError, ValueError, KeyError):
            include_tools = False
    print(f"遊戲大廳：{base}/", flush=True)
    for game in find_games(include_tools):
        print(f"  {base}/{game['slug']:<12}{game['name']}", flush=True)


def describe_model(model):
    """一個模型寫成一行人看的話（model 是 GET /api/bot/<遊戲> 的 models 裡的一個）。"""
    text = f"用 {model.get('rounds')} 局練的模型"
    if model.get("saved"):
        text += f"（{str(model['saved'])[:16].replace('T', ' ')} 存檔）"
    if model.get("accuracy") is not None:
        text += f"，沒練過的對局裡猜中 {model['accuracy']:.1%}"
    if model.get("search"):     # 只有載入了推算程式（gongzhu_search）的伺服器才會回報這一項
        text += "，出牌前會先推算"
    return text + ("" if model.get("finished") else "，還沒練完")


def model_lines(game_name, info):
    """一個遊戲的模型，一個一行（info 是 GET /api/bot/<遊戲> 的內容）；沒有模型檔時是空的。"""
    models = info.get("models") or ([info["model"]] if info.get("model") else [])    # 舊版的伺服器只回一個
    lines = [f"{game_name}{' ' + model['name'] if model.get('name') else ''}：{describe_model(model)}" for model in models]
    if info.get("why"):
        lines.append(f"{game_name}：有模型檔但不能用：{info['why']}")
    return lines


def print_models(infos, folder=None):
    """哪些遊戲有模型可以選。infos：{遊戲的顯示名稱: GET /api/bot/<遊戲> 的內容}。"""
    lines = [f"  {line}" for name, info in infos.items() for line in model_lines(name, info)]
    where = f"（{folder}）" if folder else ""
    if lines:
        print(f"可以選模型當電腦的遊戲{where}（在遊戲的規則說明或計分板裡選「電腦的打法」）：", flush=True)
        for line in lines:
            print(line, flush=True)
    else:
        print(f"還沒有訓練好的模型{where}：電腦都是遊戲內建的打法。"
              "train_out/<遊戲>/model.pt 放進來，遊戲裡就能選模型當電腦。", flush=True)


def ask_models(host, port):
    """問執行中的伺服器它現在用哪些模型（它自己最清楚用的是哪個資料夾）；問不到（例如還是舊版）回傳 None。"""
    infos = {}
    for game in find_games(include_tools=False):
        try:
            with urllib.request.urlopen(f"http://{host}:{port}/api/bot/{quote(game['slug'])}", timeout=3) as response:
                infos[game["name"]] = json.load(response)
        except (OSError, ValueError):
            return None
    return infos


def rotate_log():
    try:
        if LOG_FILE.stat().st_size > LOG_MAX_BYTES:
            LOG_FILE.replace(BASE_DIR / "server.log.1")
    except FileNotFoundError:
        pass


def log_tail(lines=10, *, offset=0):
    try:
        with LOG_FILE.open("rb") as log:
            log.seek(offset)
            return "\n".join(log.read().decode(errors="replace").splitlines()[-lines:])
    except OSError:
        return ""


def run(host, port, data_dir=DATA_DIR, model_dir=None):
    """在前景執行伺服器，直到 Ctrl+C 或收到 SIGTERM。"""
    GAMES_DIR.mkdir(exist_ok=True)
    deadline = time.monotonic() + 60
    while True:
        try:
            server = GameServer((host, port), GameHandler)
            break
        except OSError as e:
            if e.errno == errno.EADDRNOTAVAIL and time.monotonic() < deadline:
                time.sleep(2)  # 剛開機時 Tailscale 可能還沒拿到 IP，等一下再試
                continue
            if e.errno == errno.EADDRINUSE:
                print(f"port {port} 已被占用。請用 `python3 {SCRIPT_PATH.name} status` 查看伺服器狀態，"
                      f"或用 `ss -ltnp 'sport = :{port}'` 查詢占用的程序。", flush=True)
            elif e.errno == errno.EADDRNOTAVAIL:
                print(f"這台沒有 {host} 這個位址，請確認 Tailscale 已連線（tailscale status）。", flush=True)
            else:
                print(f"無法開啟伺服器：{e}", flush=True)
            return 1

    server.data_dir = data_dir
    server.bots = model_bot.Bots(model_dir) if model_bot else None
    PID_FILE.write_text(f"{os.getpid()} {host} {port}\n")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print(f"[{now()}] 遊戲伺服器已啟動", flush=True)
    print_urls(host, port, server.llm.visible)
    print(f"對局紀錄存放在：{data_dir}", flush=True)
    if server.bots:
        print_models({game["name"]: server.bots.info(game["slug"]) for game in find_games(include_tools=False)},
                     server.bots.folder)
    try:
        if server.llm.visible:
            try:
                server.history.prepare()
            except OSError:
                print(f"[{now()}] 無法建立 llm_data，請檢查目錄權限。", flush=True)
        if server.llm.visible and server.llm.preheat:
            threading.Thread(target=server.warm_llm, name="llm-warmup", daemon=True).start()
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        try:
            if PID_FILE.read_text().split()[:1] == [str(os.getpid())]:
                PID_FILE.unlink()
        except OSError:
            pass
        print(f"[{now()}] 遊戲伺服器已關閉", flush=True)
    return 0


def start(host, port, data_dir=DATA_DIR, model_dir=None):
    """在背景開啟伺服器（新的 session，關掉終端機也不會停）。"""
    running = read_pid_file()
    if running:
        print(f"遊戲伺服器已經在執行（PID {running[0]}）。")
        print_urls(running[1], running[2])
        return 0

    rotate_log()
    with LOG_FILE.open("ab") as log:
        log_start = log.tell()
        proc = subprocess.Popen(
            [sys.executable, "-u", str(SCRIPT_PATH), "run", "--host", host, "--port", str(port),
             "--data-dir", str(data_dir), *(["--model-dir", str(model_dir)] if model_dir else [])],
            cwd=BASE_DIR, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            start_new_session=True,
        )

    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            print("遊戲伺服器啟動失敗：")
            print(log_tail(offset=log_start))
            return 1
        running = read_pid_file()
        if running and running[0] == proc.pid:
            print(f"遊戲伺服器已在背景啟動（PID {proc.pid}），紀錄檔：{LOG_FILE}")
            print_urls(host, port)
            print(f"對局紀錄存放在：{data_dir}")
            infos = ask_models(host, port)
            if infos is not None:
                print_models(infos)
            return 0
        time.sleep(0.2)
    print(f"遊戲伺服器正在等待 Tailscale 連線（PID {proc.pid}），稍後用 `python3 {SCRIPT_PATH.name} status` 查看。")
    return 0


def stop():
    running = read_pid_file()
    if not running:
        PID_FILE.unlink(missing_ok=True)
        print("遊戲伺服器沒有在執行。")
        return 0
    pid = running[0]
    os.kill(pid, signal.SIGTERM)
    deadline = time.monotonic() + 5
    while is_server(pid) and time.monotonic() < deadline:
        time.sleep(0.1)
    if is_server(pid):
        os.kill(pid, signal.SIGKILL)
    PID_FILE.unlink(missing_ok=True)
    print("遊戲伺服器已關閉。")
    return 0


def status():
    running = read_pid_file()
    if not running:
        print(f"遊戲伺服器沒有在執行。開啟：python3 {SCRIPT_PATH.name}")
        return 1
    print(f"遊戲伺服器執行中（PID {running[0]}）")
    print_urls(running[1], running[2])
    infos = ask_models(running[1], running[2])
    if infos is None:
        print(f"問不到這個伺服器有哪些模型。它如果是更新之前開的，要重新啟動才能選模型：python3 {SCRIPT_PATH.name} restart")
    else:
        print_models(infos)
    return 0


def main():
    parser = argparse.ArgumentParser(description="Tailscale 內網遊戲伺服器")
    parser.add_argument("command", nargs="?", default="start",
                        choices=["start", "stop", "status", "restart", "run"],
                        help="start（預設，背景執行）、stop、status、restart、run（前景執行）")
    parser.add_argument("--port", type=int, help=f"port（預設 {DEFAULT_PORT}）")
    parser.add_argument("--host", help="監聽的位址（預設：自動抓這台的 Tailscale IP，只有 Tailscale 內網連得到）")
    parser.add_argument("--data-dir", help="對局紀錄存放的資料夾（預設：這個程式旁邊的 gaming_data/）")
    parser.add_argument("--model-dir", help="訓練好的模型放在哪個資料夾（預設：這個程式旁邊的 train_out/）")
    args = parser.parse_args()

    if args.command == "status":
        return status()
    if args.command == "stop":
        return stop()

    # 先抓到要監聽的位址再動作：抓不到時 restart 也不會先把正在執行的伺服器關掉
    host = args.host or tailscale_ip()
    if not host:
        print("抓不到這台的 Tailscale IP。請先安裝並登入 Tailscale（tailscale up），"
              "用 `tailscale ip -4` 確認有 100.x.x.x 的位址；或用 --host 指定要監聽的位址。")
        return 1
    previous = read_pid_file()
    if args.command == "restart":
        stop()
    port = args.port or (previous[2] if previous else DEFAULT_PORT)
    data_dir = Path(args.data_dir).expanduser().resolve() if args.data_dir else DATA_DIR
    model_dir = Path(args.model_dir).expanduser().resolve() if args.model_dir else None    # None：train_out/
    if args.command == "run":
        return run(host, port, data_dir, model_dir)
    return start(host, port, data_dir, model_dir)


if __name__ == "__main__":
    sys.exit(main())
