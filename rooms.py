"""In-memory multiplayer rooms. Each active table runs its existing JavaScript rules in Node."""
import json
import logging
import re
import secrets
import string
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

CAPACITIES = {
    "banqi": (2,), "xiangqi": (2,), "reversi": (2,),
    "mahjong": (4,), "mahjong-me": (4,), "gongzhu": (4,), "bigtwo": (4,),
    "paipaizhan": (4,), "sanguosha": (4,), "sanguosha-ol": (4,), "fengsheng": (8,), "splendor": (2, 3, 4),
    "criminal-dance": (4,), "love-letter": (4,),
}
AUTO_FILL = {"criminal-dance", "love-letter"}
MIN_BOTS = {"fengsheng": 2}
CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
CODE_RE = re.compile(r"[A-Z2-9]{6}")
TOKEN_RE = re.compile(r"[a-f0-9]{48}")
SEAT_GRACE = 90
POLL_TIMEOUT = 18
OFFLINE_AFTER = 2 * POLL_TIMEOUT + 5
IDLE_LIMIT = 6 * 3600
WORKER = Path(__file__).with_name("multiplayer") / "table.cjs"


class RoomError(Exception):
    def __init__(self, status, message):
        self.status = status
        super().__init__(message)


def require(condition, status, message):
    if not condition:
        raise RoomError(status, message)


class Table:
    def __init__(self, bots=None):
        self.bots = bots
        self.bot_fallback = False
        try:
            self.process = subprocess.Popen(
                ["node", str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                text=True, encoding="utf-8", bufsize=1)
        except OSError as error:
            raise RoomError(503, "多人牌桌無法啟動，請確認伺服器已安裝 Node.js。") from error

    def exchange(self, command):
        try:
            self.process.stdin.write(json.dumps(command, ensure_ascii=False) + "\n")
            self.process.stdin.flush()
            reply = json.loads(self.process.stdout.readline())
        except (OSError, ValueError) as error:
            raise RoomError(503, "牌桌連線中斷，請重新開房。") from error
        if "error" in reply:
            raise RoomError(reply.get("status", 409), reply["error"])
        return reply

    def command(self, command, bot_play="builtin"):
        mode, _, model = bot_play.partition(":")
        reply = self.exchange(dict(command, useModel=mode != "builtin"))
        # These requests travel only over the worker pipe. The browser receives its seat view.
        while "botRequest" in reply:
            turn = reply["botRequest"]
            try:
                answer = self.bots.play("gongzhu", turn["record"], turn["seat"], mode, model)
            except Exception:
                logging.exception("拱豬房模型出牌失敗")
                answer = None
            self.bot_fallback = not answer
            reply = self.exchange(dict(action="botReply", answer=answer, model=model, useModel=True))
        return reply

    def close(self):
        try:
            self.process.stdin.close()
        except BrokenPipeError:
            pass
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.process.stdout.close()


class Room:
    def __init__(self, code, game, count, humans, token, save_record, bots=None, engine_origin=None):
        self.engine_origin = engine_origin
        self.code, self.game = code, game
        self.seats = ["human"] + ["open"] * (humans - 1) + ["bot"] * (count - humans)
        self.tokens = [token] + [None] * (count - 1)
        self.last_seen = [time.monotonic()] * count
        self.offline = []
        self.touched = self.last_seen[0]
        self.phase = "waiting"
        self.version = 1
        self.changed = threading.Condition()
        self.table = None
        self.views = []
        self.table_version = 0
        self.last_engine_poll = 0
        self.save_record = save_record
        self.bots = bots
        self.bot_play = "builtin"
        self.bot_choices = []
        if game == "gongzhu":
            info = bots.info(game) if bots else {}
            self.bot_choices = list(info.get("choices") or [
                {"play": mode + ":" + m["name"], "label": (m["name"] or "模型") + "・" + label}
                for m in info.get("models", []) for mode, label in (("normal", "正常"), ("weak", "較弱"))])
            if not any(c["play"] == "builtin" for c in self.bot_choices):
                self.bot_choices.insert(0, {"play": "builtin", "label": "遊戲內建"})

    def notify(self):
        self.version += 1
        self.changed.notify_all()

    def release_absent(self, now):
        if self.phase == "waiting":
            for i in range(1, len(self.seats)):
                if self.seats[i] == "human" and now - self.last_seen[i] > SEAT_GRACE:
                    self.seats[i], self.tokens[i] = "open", None
                    self.notify()

    def touch(self, seat, now):
        if seat is not None:
            self.last_seen[seat] = self.touched = now
        if self.phase == "playing":
            absent = [i for i, kind in enumerate(self.seats)
                      if kind == "human" and now - self.last_seen[i] > OFFLINE_AFTER]
            if absent != self.offline:
                self.offline = absent
                self.notify()

    def member(self, token):
        return self.tokens.index(token) if token and token in self.tokens else None

    def view(self, seat):
        data = dict(code=self.code, game=self.game, seats=list(self.seats), phase=self.phase,
                    version=self.version, seat=seat)
        if self.phase == "playing" and seat is not None:
            data["table"] = self.views[seat]
            data["tableVersion"] = self.table_version
            data["offline"] = list(self.offline)
        if self.bot_choices and seat is not None and "bot" in self.seats:
            data.update(botChoices=self.bot_choices, botPlay=self.bot_play,
                        botFallback=bool(self.table and self.table.bot_fallback))
        return data

    def read(self, token, since):
        with self.changed:
            now = time.monotonic()
            self.release_absent(now)
            seat = self.member(token)
            self.touch(seat, now)
            if seat is not None and since == self.version and self.phase not in ("closed", "solo"):
                if self.game == "sanguosha-ol" and self.phase == "playing" and not self.views[seat].get("draft"):
                    self.wait_ol(since)
                else:
                    self.changed.wait_for(lambda: self.version != since, timeout=POLL_TIMEOUT)
                self.touch(None, time.monotonic())
            return self.view(self.member(token))

    def wait_ol(self, since):
        # A timed skill can finish without a network move. Refresh once for all seated readers.
        deadline = time.monotonic() + POLL_TIMEOUT
        while self.version == since:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            if self.changed.wait_for(lambda: self.version != since, timeout=min(2, remaining)):
                break
            now = time.monotonic()
            if now - self.last_engine_poll >= 1.9 and not self.views[0].get("over"):
                self.last_engine_poll = now
                try:
                    reply = self.table.command({"action": "poll"})
                except RoomError:
                    self.close()
                    raise
                if not reply.get("unchanged"):
                    self.apply_table(reply)

    def close(self):
        with self.changed:
            if self.table:
                self.table.close()
                self.table = None
            self.phase = "closed"
            self.notify()

    def begin_record(self):
        now = datetime.now().astimezone()
        self.started = now.isoformat(timespec="seconds")
        self.record_id = now.strftime("%Y%m%d-%H%M%S-") + "".join(
            secrets.choice(string.ascii_lowercase + string.digits) for _ in range(6))

    def apply_table(self, reply):
        self.views = reply["views"]
        self.table_version += 1
        self.notify()
        record = reply.get("record")
        if record:
            finished = record.pop("finished")
            record.update(id=self.record_id, seq=self.version, session=self.code, started=self.started,
                          ended=datetime.now().astimezone().isoformat(timespec="seconds") if finished else None,
                          status="finished" if finished else "unfinished")
            self.save_record(record)

    def update(self, token, action, data):
        with self.changed:
            now = time.monotonic()
            self.release_absent(now)
            seat = self.member(token)
            require(self.phase != "closed", 410, "房間已關閉。")
            if action == "join" and seat is None:
                require(self.phase == "waiting", 409, "這一桌已經開始了。")
                require("open" in self.seats, 409, "目前沒有空位。")
                seat = self.seats.index("open")
                self.seats[seat], self.tokens[seat] = "human", token
                self.notify()
            require(seat is not None, 403, "請先加入房間。")
            self.touch(seat, now)
            if action == "join":
                return self.view(seat)
            if action == "leave":
                if seat == 0:
                    self.close()
                else:
                    require(self.phase == "waiting", 409, "對局中會保留您的座位，可用原分頁回到房間。")
                    self.seats[seat], self.tokens[seat] = "open", None
                    self.notify()
                return self.view(None)
            if action == "seat":
                require(seat == 0, 403, "只有房主可以安排座位。")
                require(self.phase == "waiting", 409, "這一桌已經開始了。")
                target, kind = data.get("target"), data.get("kind")
                require(type(target) is int and 0 < target < len(self.seats) and kind in ("bot", "open"),
                        400, "座位設定無效。")
                require(self.seats[target] != "human", 409, "這個座位已經有玩家。")
                if self.seats[target] == "bot" and kind == "open":
                    require(self.seats.count("bot") > MIN_BOTS.get(self.game, 0), 409, "風聲須保留兩個 BOT 座位給打醬油。")
                self.seats[target] = kind
                self.notify()
            elif action == "bot":
                require(seat == 0, 403, "只有房主可以選擇電腦的打法。")
                play = data.get("play")
                require("bot" in self.seats and any(c["play"] == play for c in self.bot_choices),
                        400, "請選擇可用的電腦打法。")
                self.bot_play = play
                if self.table:
                    self.table.bot_fallback = False
                self.notify()
            elif action == "start":
                require(seat == 0, 403, "只有房主可以開始。")
                if self.phase == "waiting":
                    seats = self.seats
                    if self.game in AUTO_FILL:
                        seats = ["bot" if kind == "open" else kind for kind in seats]
                    require("open" not in seats, 409, "還有空位，請等待玩家或改由 BOT 補位。")
                    if seats.count("human") == 1:
                        self.seats = seats
                        self.phase = "solo"
                        self.notify()
                    else:
                        table = Table(self.bots)
                        try:
                            reply = table.command(dict(action="start", game=self.game, seats=seats, engineOrigin=self.engine_origin), self.bot_play)
                        except Exception:
                            table.close()
                            raise
                        self.table = table
                        self.seats = seats
                        self.phase = "playing"
                        self.begin_record()
                        self.apply_table(reply)
            elif action in ("move", "next"):
                require(self.phase == "playing", 409, "牌桌尚未開始。")
                require(action != "next" or seat == 0, 403, "只有房主可以開始下一局。")
                require(type(data.get("decision")) is str, 400, "缺少回合編號。")
                try:
                    reply = self.table.command(dict(action=action, seat=seat, decision=data["decision"],
                                                    move=data.get("move")), self.bot_play)
                except RoomError as error:
                    if error.status >= 500:
                        self.close()
                    raise
                if action == "next":
                    self.begin_record()
                self.apply_table(reply)
            else:
                raise RoomError(404, "找不到這個房間操作。")
            return self.view(seat)


class Rooms:
    def __init__(self, engine_origin=None):
        self.engine_origin = engine_origin
        self.lock = threading.Lock()
        self.rooms = {}

    def create(self, game, count, humans, token, save_record, bots=None):
        require(isinstance(game, str) and game in CAPACITIES, 400, "這款遊戲無法開多人房。")
        require(type(count) is int and count in CAPACITIES[game] and type(humans) is int and 1 <= humans <= count - MIN_BOTS.get(game, 0),
                400, "請選擇有效的開局人數。")
        with self.lock:
            # The same tab can retry creation after losing the HTTP response.
            for room in self.rooms.values():
                if room.tokens[0] == token and room.phase != "closed":
                    return room.read(token, None)
            code = "".join(secrets.choice(CODE_CHARS) for _ in range(6))
            while code in self.rooms:
                code = "".join(secrets.choice(CODE_CHARS) for _ in range(6))
            room = self.rooms[code] = Room(code, game, count, humans, token, save_record, bots, self.engine_origin)
            return room.view(0)

    def get(self, code):
        with self.lock:
            room = self.rooms.get(code)
        require(room is not None, 404, "找不到房間，請確認房號或重新開房。")
        return room

    def reap(self, closing=False):
        now = time.monotonic()
        with self.lock:
            stale = [code for code, room in self.rooms.items()
                     if closing or now - room.touched > IDLE_LIMIT or room.phase == "closed"]
            for code in stale:
                self.rooms.pop(code).close()
