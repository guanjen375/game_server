// SPDX-License-Identifier: GPL-3.0-or-later
import './noname/init/polyfill.js';
import './noname/init/compatible.js';
import './character/rank.js';
import './character/replace.js';
import './character/perfectPairs.js';
import './game/package.js';
import { game, lib, ui, get, ai, _status } from 'noname';
import { loadCard, loadCardPile, loadCharacter, loadMode } from './noname/init/loading.js';
import { CacheContext } from './noname/library/cache/cacheContext.js';
import { initializeSandboxRealms, security } from './noname/util/sandbox.js';
import identity from './mode/identity.js';
import standard from './card/standard.js';
import extra from './card/extra.js';
import * as backport from './backport.js';
import * as olRules from './ol-rules.js';
import * as tianfeng from './tianfeng.js';

const catalog = Object.values(window.SanguoshaOlRoster)
    .flat()
    .sort((a, b) => a[0] - b[0]);
const packs = [
    'standard',
    'shenhua',
    'extra',
    'yijiang',
    'sp',
    'sp2',
    'refresh',
    'onlyOL',
    'yingbian',
    'clan',
    'xianding',
    'mobile',
    'old',
    'huicui',
    'offline',
    'tw',
    'shiji',
    'sb',
    'sixiang',
    'newjiang',
    'bingshi',
    'jsrg',
    'collab',
    'sxrm',
    'diy',
    'key'
];
const factions = { 魏: 'wei', 蜀: 'shu', 吳: 'wu', 群: 'qun', 神: 'shen', 晉: 'jin', 魔: 'qun' };
const roles = { 主公: 'zhu', 忠臣: 'zhong', 反賊: 'fan' };
const official = new Map(),
    publicEvents = [],
    seats = [];
let bridgeError = '',
    winner = '';
const began = Date.now();
const simpPairs = `
    並并 亂乱 俠侠 備备 傳传 傷伤 傾倾 儉俭 內内 則则 剛刚 劉刘 劍剑 動动 務务 勢势 勵励 協协 厭厌 厲厉 參参
    吳吴 呂吕 問问 啟启 喪丧 喬乔 單单 嚴严 國国 圍围 圖图 執执 堅坚 壞坏 奪夺 奮奋 婦妇 孫孙 學学 寧宁 審审
    寬宽 寵宠 寶宝 將将 專专 對对 師师 帶带 廣广 張张 強强 彈弹 從从 復复 徵征 徹彻 惡恶 憤愤 憲宪 憶忆 應应
    懷怀 懸悬 戰战 戲戏 挾挟 掃扫 揚扬 撫抚 擁拥 擇择 擊击 據据 敵敌 斂敛 斬斩 斷断 時时 晉晋 書书 會会 東东
    梟枭 楊杨 業业 極极 榮荣 構构 槍枪 樂乐 標标 機机 權权 欽钦 歷历 歸归 殘残 殤殇 殺杀 毀毁 決决 淵渊 溫温
    滅灭 滿满 漢汉 漸渐 潛潜 潰溃 澤泽 濟济 無无 煩烦 營营 爭争 牽牵 獨独 獲获 獵猎 獻献 環环 異异 當当 發发
    盜盗 盡尽 盧卢 眾众 矯矫 禍祸 禪禅 禮礼 稱称 積积 窮穷 竊窃 節节 範范 簡简 籌筹 糧粮 紀纪 約约 紅红 納纳
    純纯 紹绍 結结 絕绝 統统 維维 綱纲 緩缓 練练 縛缚 縱纵 績绩 繕缮 繼继 纏缠 羅罗 義义 聖圣 聯联 聲声 聽听
    肅肃 腸肠 膽胆 臨临 興兴 舉举 華华 蓋盖 蔣蒋 蘇苏 蘭兰 處处 虛虚 虜虏 蠱蛊 蠻蛮 術术 衛卫 衝冲 補补 襲袭
    見见 視视 覽览 觀观 計计 討讨 訓训 設设 許许 詐诈 詔诏 詞词 詡诩 詩诗 詭诡 該该 誅诛 誘诱 語语 誠诚 誡诫
    說说 調调 論论 諫谏 諸诸 謀谋 謙谦 謝谢 識识 議议 護护 譽誉 變变 讓让 豐丰 貞贞 貪贪 貴贵 費费 賀贺 資资
    賈贾 賞赏 賢贤 賦赋 贈赠 趙赵 趨趋 車车 軍军 輔辅 輕轻 輪轮 輸输 辯辩 連连 進进 運运 過过 達达 遜逊 遠远
    適适 遲迟 遷迁 選选 遺遗 遼辽 還还 鄧邓 醜丑 釋释 銀银 銘铭 銳锐 鋒锋 錦锦 鎮镇 鏈链 鐵铁 鑄铸 鑒鉴 鑿凿
    長长 閃闪 閉闭 開开 間间 關关 陣阵 陰阴 陳陈 陸陆 險险 隱隐 雙双 離离 難难 雲云 霧雾 靈灵 韋韦 韓韩 響响
    順顺 頌颂 預预 頓顿 顏颜 顧顾 風风 飛飞 飾饰 饋馈 馬马 馭驭 馳驰 駁驳 駐驻 駕驾 騎骑 騰腾 驅驱 驍骁 驕骄
    驚惊 魯鲁 鳳凤 鳴鸣 黃黄 點点 齊齐 龍龙 龐庞 棄弃 體体 階阶 鍛锻 礙碍 額额 區区 壓压 態态 屬属 數数
    條条 樣样 況况 準准 確确 碼码 類类 給给 號号 裝装 頂顶 須须 題题 養养 餘余 驗验 請请 兩两 與与 為为
`;
const s2tChar = new Map(
    simpPairs
        .trim()
        .split(/\s+/u)
        .filter((p) => [...p].length === 2)
        .map((pair) => {
            const [trad, simp] = [...pair];
            return [simp, trad];
        })
);
const s2tPhrases = [
    ['五谷丰登', '五穀豐登'],
    ['无懈可击', '無懈可擊'],
    ['顺手牵羊', '順手牽羊'],
    ['过河拆桥', '過河拆橋'],
    ['铁索连环', '鐵索連環'],
    ['万箭齐发', '萬箭齊發'],
    ['南蛮入侵', '南蠻入侵'],
    ['桃园结义', '桃園結義'],
    ['借刀杀人', '借刀殺人'],
    ['无中生有', '無中生有'],
    ['乐不思蜀', '樂不思蜀'],
    ['兵粮寸断', '兵糧寸斷'],
    ['诸葛连弩', '諸葛連弩'],
    ['雌雄双股剑', '雌雄雙股劍'],
    ['青釭剑', '青釭劍'],
    ['青龙偃月刀', '青龍偃月刀'],
    ['贯石斧', '貫石斧'],
    ['方天画戟', '方天畫戟'],
    ['寒冰剑', '寒冰劍'],
    ['古锭刀', '古錠刀'],
    ['八卦阵', '八卦陣'],
    ['白银狮子', '白銀獅子'],
    ['爪黄飞电', '爪黃飛電'],
    ['骅骝', '驊騮'],
    ['紫骍', '紫騂'],
    ['木牛流马', '木牛流馬'],
    ['回复', '回復'],
    ['发动', '發動'],
    ['准备阶段', '準備階段'],
    ['摸牌阶段', '摸牌階段'],
    ['出牌阶段', '出牌階段'],
    ['弃牌阶段', '棄牌階段'],
    ['结束阶段', '結束階段'],
    ['判定阶段', '判定階段'],
    ['手牌区', '手牌區'],
    ['装备区', '裝備區'],
    ['判定区', '判定區'],
    ['AI代选', 'AI 代選']
];
function toTraditional(input) {
    let text = String(input || '');
    if (!text) return '';
    for (const [s, t] of s2tPhrases) if (text.includes(s)) text = text.split(s).join(t);
    return [...text].map((ch) => s2tChar.get(ch) || ch).join('');
}
const plain = document.createElement('div');
function words(html) {
    plain.innerHTML = html || '';
    return plain.textContent || '';
}
const playerSeat = (player) => seats.indexOf(player);
function log(kind, text, data = {}) {
    publicEvents.push({ id: publicEvents.length + 1, kind, text, at: Date.now() - began, ...data });
}
const publicCards = {
    sha: '殺',
    shan: '閃',
    tao: '桃',
    jiu: '酒',
    wuxie: '無懈可擊',
    wuzhong: '無中生有',
    tiesuo: '鐵索連環',
    guohe: '過河拆橋',
    shunshou: '順手牽羊',
    juedou: '決鬥',
    jiedao: '借刀殺人',
    nanman: '南蠻入侵',
    wanjian: '萬箭齊發',
    taoyuan: '桃園結義',
    wugu: '五穀豐登',
    shandian: '閃電',
    huogong: '火攻',
    bingliang: '兵糧寸斷',
    lebu: '樂不思蜀',
    zhuge: '諸葛連弩',
    cixiong: '雌雄雙股劍',
    qinggang: '青釭劍',
    qinglong: '青龍偃月刀',
    zhangba: '丈八蛇矛',
    guanshi: '貫石斧',
    fangtian: '方天畫戟',
    qilin: '麒麟弓',
    hanbing: '寒冰劍',
    guding: '古錠刀',
    zhuque: '朱雀羽扇',
    bagua: '八卦陣',
    renwang: '仁王盾',
    tengjia: '藤甲',
    baiyin: '白銀獅子',
    jueying: '絕影',
    dilu: '的盧',
    zhuahuang: '爪黃飛電',
    hualiu: '驊騮',
    chitu: '赤兔',
    dayuan: '大宛',
    zixin: '紫騂',
    muniu: '木牛流馬'
};
function cardName(card) {
    if (!card) return '';
    return (
        (card.name === 'sha' ? { fire: '火', thunder: '雷' }[card.nature] || '' : '') +
        (publicCards[card.name] || toTraditional(words(get.translation(card.name))))
    );
}
const suitMarks = { club: '♣', diamond: '♦', heart: '♥', spade: '♠' };
const suitNames = { club: '梅花', diamond: '方塊', heart: '紅心', spade: '黑桃' };
function face(card) {
    if (!card) return null;
    const suit = suitMarks[card.suit] || '';
    const rank = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' }[card.number] || card.number || '';
    return {
        name: cardName(card),
        rawName: card.name || '',
        suit,
        rank: card.number || '',
        pip: suit + rank,
        red: ['heart', 'diamond'].includes(card.suit)
    };
}
function eventHooks() {
    const kills = [0, 0, 0, 0];
    const addVideo = game.addVideo.bind(game);
    game.addVideo = (type, player, value) => {
        if (type === 'log') log('log', toTraditional(words(value)));
        return addVideo(type, player, value);
    };
    lib.skill._table_public = {
        trigger: {
            player: [
                'useCard',
                'respond',
                'damageEnd',
                'dieAfter',
                'phaseBegin',
                'logSkillBegin',
                'recoverEnd',
                'dying',
                'turnOverAfter',
                'linkAfter',
                'judgeEnd'
            ]
        },
        forced: true,
        popup: false,
        firstDo: true,
        forceDie: true,
        async content(event, trigger) {
            const seat = playerSeat(trigger.player);
            if (seat < 0) return;
            const from = get.translation(trigger.player.name);
            const targets = (trigger.targets || []).map(playerSeat).filter((i) => i >= 0);
            const to = targets.map((i) => get.translation(seats[i].name)).join('、');
            switch (event.triggername) {
                case 'useCard':
                case 'respond': {
                    const as = cardName(trigger.card);
                    const raw = trigger.cards?.[0] || trigger.card;
                    const cardFace = face({
                        name: trigger.card.name,
                        nature: trigger.card.nature,
                        suit: trigger.card.suit || raw?.suit,
                        number: trigger.card.number || raw?.number
                    });
                    const recast = event.triggername === 'useCard' && trigger.card.name === 'tiesuo' && !targets.length;
                    log(
                        event.triggername === 'useCard' ? 'card' : 'response',
                        from +
                            (to ? '對' + to : '') +
                            (event.triggername === 'useCard' ? '使用了' : '打出了') +
                            '【' +
                            as +
                            '】',
                        {
                            seat,
                            targets,
                            as,
                            cardFace,
                            who: from,
                            targetNames: targets.map((i) => toTraditional(words(get.translation(seats[i].name)))),
                            recast
                        }
                    );
                    break;
                }
                case 'logSkillBegin':
                    if (trigger.skill)
                        log('skill', from + '發動【' + toTraditional(words(get.translation(trigger.skill))) + '】', {
                            seat,
                            targets,
                            skill: toTraditional(words(get.translation(trigger.skill)))
                        });
                    break;
                case 'damageEnd': {
                    const source = playerSeat(trigger.source);
                    const attack = trigger.card ? '以【' + cardName(trigger.card) + '】' : '';
                    log(
                        'damage',
                        (source >= 0
                            ? get.translation(trigger.source.name) + attack + '對' + from + '造成 '
                            : from + '受到 ') +
                            trigger.num +
                            ' 點傷害',
                        { seat, source, amount: trigger.num }
                    );
                    break;
                }
                case 'dieAfter': {
                    const source = playerSeat(trigger.source);
                    log('death', from + '陣亡', {
                        seat,
                        role: Object.keys(roles).find((k) => roles[k] === trigger.player.identity),
                        source
                    });
                    if (source >= 0 && source !== seat)
                        log('streak', get.translation(trigger.source.name) + '擊破' + from, {
                            seat: source,
                            count: ++kills[source]
                        });
                    break;
                }
                case 'recoverEnd':
                    log('heal', from + '回復 ' + trigger.num + ' 點體力', { seat });
                    break;
                case 'dying':
                    log('dying', from + '進入瀕死', { seat });
                    break;
                case 'turnOverAfter':
                    log('flip', from + (trigger.player.isTurnedOver() ? '翻至背面' : '翻至正面'), { seat });
                    break;
                case 'linkAfter':
                    log('chain', from + (trigger.player.isLinked() ? '橫置' : '解除橫置'), { seat });
                    break;
                case 'judgeEnd':
                    log(
                        'judge',
                        from + '的判定結果：' + toTraditional(words(get.translation(trigger.result?.card))),
                        {
                            seat,
                            who: from,
                            skill: toTraditional(words(trigger.judgestr || '判定')),
                            cardFace: trigger.result?.card ? face(trigger.result.card) : null
                        }
                    );
                    break;
                case 'phaseBegin':
                    log('phase', from + '的回合', { seat });
                    break;
            }
        }
    };
    const over = game.over.bind(game);
    game.over = (...args) => {
        if (!winner) {
            winner = game.zhu.isDead()
                ? '反賊'
                : game.hasPlayer((p) => p.identity === 'fan')
                  ? '對局結束'
                  : '主忠';
            log('victory', winner === '對局結束' ? winner : winner + '勝利');
        }
        return over(...args);
    };
}
function portraits() {
    const set = HTMLDivElement.prototype.setBackground;
    HTMLDivElement.prototype.setBackground = function (name, type, ...rest) {
        const entry = official.get(name);
        if (!entry || type !== 'character') return set.call(this, name, type, ...rest);
        const cell = entry.index % 64;
        this.style.backgroundImage = 'url("../sanguosha-ol-art-' + Math.floor(entry.index / 64) + '.webp")';
        this.style.backgroundSize = '800% 800%';
        this.style.backgroundPosition =
            ((cell % 8) * 100) / 7 + '% ' + (Math.floor(cell / 8) * 100) / 7 + '%';
        return this;
    };
}
async function initialize() {
    const [config, editions] = await Promise.all(
        ['./game/config.json', './editions.json'].map(async (url) => {
            const response = await fetch(url);
            if (!response.ok) throw new Error('無法載入 ' + url);
            return response.json();
        })
    );
    lib.config = config;
    Object.assign(config, {
        mode: 'identity',
        characters: packs,
        cards: ['standard', 'extra'],
        new_tutorial: true,
        video: 0,
        keep_awake: false,
        background_audio: false,
        background_speak: false,
        background_music: 'music_off',
        animation: false,
        show_log: 'off',
        log_highlight: false,
        low_performance: true,
        game_speed: 'vvfast',
        touchscreen: false,
        show_history: 'off',
        change_skin_auto: 'off',
        auto_confirm: false
    });
    config.mode_config.identity = {
        ...config.mode_config.global,
        ...config.mode_config.identity,
        player_number: '4',
        identity_mode: 'normal',
        change_card: 'disabled',
        double_character: false,
        revive: false
    };
    Object.assign(lib, {
        game,
        ui,
        get,
        ai,
        storage: {},
        configOL: {},
        connectCharacterPack: [],
        connectCardPack: []
    });
    _status.event = lib.element.GameEvent.initialGameEvent();
    _status.mode = 'normal';
    await initializeSandboxRealms(!config.debug && !get.is.safari());
    await security.initSecurity({ lib, game, ui, get, ai, _status });
    CacheContext.setProxy({ lib, game, get });
    game.layout = 'mobile';
    // The upstream arena scans the optional local fonts/skins directory on desktop.
    game.getFileList = (path, callback) => callback([], []);
    ui.css = {};
    await Promise.all(
        packs.map(async (pack) => {
            const data = await import('./character/' + pack + '.js');
            if (data.default) await game.import('character', data.default);
        })
    );
    await Promise.all(Object.values(_status.importing).flat());
    loadMode(identity);
    // The enclosing table saves both solo and room results in GameRecorder.
    delete game.addRecord;
    for (const pack of packs) loadCharacter(lib.imported.character[pack]);
    loadCardPile();
    [standard, extra].forEach(loadCard);
    // This table uses the 160-card standard/EX/army deck, without the Wooden Ox promo.
    lib.card.list = lib.card.list.filter((row) => row[2] !== 'muniu');
    lib.config.sort_card = get.sortCard(config.sort);
    Object.assign(lib.skill, backport.skills, tianfeng.skills, olRules.skills);
    Object.assign(lib.translate, backport.translate, tianfeng.translate, olRules.translate);
    olRules.patchEditions();
    const supplemental = {
        tangtang: ['female', 'qun', 3],
        ol_sb_zhouyu: ['male', 'wu', 4],
        table_sb_tianfeng: ['male', 'qun', 3]
    };
    for (const [id, definition] of Object.entries(supplemental))
        lib.character[id] = new lib.element.Character([...definition, []]);
    for (const [index, [id, name, faction, maxHp, startHp, labels]] of catalog.entries()) {
        const [code, ...skills] = editions[id];
        const hero = lib.character[code];
        if (!hero || !skills.length || !skills.every((skill) => lib.skill[skill]))
            throw new Error('缺少武將規則 ' + id + ' ' + name);
        official.set(code, { id, index });
        hero.hp = startHp || maxHp;
        hero.maxHp = maxHp;
        hero.group = factions[faction] || hero.group;
        hero.skills = skills;
        lib.translate[code] = name;
        const names = labels.split(' ');
        skills.forEach((skill, k) => {
            lib.translate[skill] = names[k];
        });
    }
    portraits();
    eventHooks();
    return editions;
}
const ready = initialize();
const prompts = new WeakMap();
let nextPrompt = 0;
function status() {
    if (bridgeError) throw new Error(bridgeError);
    const event = _status.event;
    const seat = playerSeat(event?.player);
    // The engine also pauses while dealing and moving cards. Publish only actionable choices.
    const mine = !winner && _status.paused && seat >= 0 && !seats[seat].tableBot && game.me === seats[seat];
    const custom =
        mine &&
        ui.dialog?.isConnected &&
        !ui.dialog.matches('.hidden,.removing') &&
        (event.name === 'chooseToMove' ||
            ui.dialog.querySelector('canvas,input,textarea,select,button,.button,.moves,.choose-to-move'));
    const actor = mine && (actions().length || custom) ? seat : -1;
    if (actor >= 0 && !prompts.has(event)) prompts.set(event, ++nextPrompt);
    return { over: !!winner, actor, revision: actor >= 0 ? prompts.get(event) : null };
}
function dialogZone(el) {
    let cur = el.parentElement?.previousElementSibling || el.previousElementSibling;
    while (cur) {
        const text = toTraditional(words(cur.innerHTML)).trim();
        if (text) return text;
        cur = cur.previousElementSibling;
    }
    return '';
}
function actions() {
    const result = [];
    for (const el of document.querySelectorAll(
        '#control > .control:not(.removing,.hidden,.disabled) > div, .dialog:not(.removing,.hidden) .button:is(.selectable,.selected), .handcards .card:is(.selectable,.selected), #arena .equips .card:is(.selectable,.selected), #arena > .player:is(.selectable,.selected)'
    )) {
        if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
        const selected = el.classList.contains('selected');
        if (el.closest('.dialog') && el.classList.contains('card')) {
            const visible = words(el.innerText).trim();
            const hiddenCard = el.classList.contains('infohidden') || !visible;
            if (hiddenCard) {
                result.push({
                    el,
                    label: '手牌',
                    selected,
                    dialogCard: { back: true },
                    zone: dialogZone(el) || '手牌區'
                });
            } else {
                const c = el.link && typeof el.link === 'object' ? el.link : el;
                const cf = face(c);
                result.push({
                    el,
                    label: toTraditional(words(get.translation(c)) || visible),
                    selected,
                    dialogCard: cf,
                    zone: dialogZone(el)
                });
            }
            continue;
        }
        const rawLabel =
            el.link === 'ok'
                ? '確定'
                : el.link === 'cancel'
                  ? '取消'
                  : el.classList.contains('player')
                    ? get.translation(el.name)
                    : el.classList.contains('character') && el.link
                      ? get.translation(el.link)
                      : el.classList.contains('card')
                        ? get.translation(el)
                        : el.innerText;
        const label = toTraditional(words(rawLabel)).trim();
        if (label) result.push({ el, label, selected });
    }
    return result;
}
function describeAction({ el, label, selected, dialogCard, zone }, hand, player) {
    const option = { label, selected };
    if (dialogCard) option.dialogCard = dialogCard;
    if (zone) option.zone = zone;
    const index = hand.indexOf(el);
    if (index >= 0) Object.assign(option, { kind: 'hand', handIndex: index });
    else if (el.closest('.equips') && el.classList.contains('card')) {
        option.kind = 'equip';
        option.equipName = cardName(el);
        option.equipIndex = player.getCards('e').indexOf(el);
    } else if (seats.includes(el)) Object.assign(option, { kind: 'target', seat: playerSeat(el) });
    else if (el.parentElement.skills?.includes(el.link))
        Object.assign(option, { kind: 'skill', skill: el.link });
    else if (el.link === 'ok') option.kind = 'confirm';
    else if (el.link === 'cancel') option.kind = 'cancel';
    else if (el.closest('.dialog')) option.kind = 'choice';
    if (_status.event.skill === 'relonghun' && (option.kind === 'hand' || option.kind === 'equip')) {
        const as = lib.skill.relonghun.viewAs([el], player);
        if (as) {
            option.as = cardName(as);
            option.suit = suitNames[get.suit(el, player)];
        }
    }
    return option;
}
function instruction(controls, rawPrompt) {
    const event = _status.event;
    const prompt = toTraditional(rawPrompt).trim();
    const confirm = controls.some((c) => c.kind === 'confirm');
    const target = controls.some((c) => c.kind === 'target');
    const selectedTargets = controls.filter((c) => c.kind === 'target' && c.selected);
    const selectedCards = controls.filter((c) => (c.kind === 'hand' || c.kind === 'equip') && c.selected);
    if (event.skill === 'relonghun') {
        const cards = controls.filter((c) => c.as);
        const selected = cards.filter((c) => c.selected);
        if (selected.length) {
            const next = confirm ? '可按確定' : target ? '請點選目標武將' : '請繼續選擇';
            return '龍魂 · 已選 ' + selected.length + ' 張牌當【' + selected[0].as + '】，' + next + '。';
        }
        const suits = new Set(cards.map((c) => c.suit));
        if (suits.size === 1)
            return (
                '龍魂 · 選 1 張' + cards[0].suit + '牌當【' + cards[0].as + '】，也可選 2 張同花色牌加強。'
            );
        return '龍魂 · 點選手牌或裝備，牌上標有轉化效果。可選 1 或 2 張同花色牌。';
    }
    if (event.type === 'respondShan' && !event.skill) {
        const attacker = event.respondTo?.[0];
        if (confirm && ui.selected.cards.length) return '已選【閃】，請按確定。';
        const dragon = controls.some((c) => c.skill === 'relonghun');
        return (
            (attacker ? toTraditional(words(get.translation(attacker.name))) + '對你出【殺】' : '你受到【殺】') +
            '，請出【閃】。' +
            (dragon ? '可發動【龍魂】把梅花牌當閃。' : '')
        );
    }
    if (event.name === 'phaseDiscard') {
        const need = Array.isArray(event.selectCard) ? event.selectCard[0] : event.selectCard || 1;
        const picked = ui.selected.cards.length;
        return (
            '棄牌階段 · 請選 ' +
            need +
            ' 張手牌棄置（已選 ' +
            picked +
            '/' +
            need +
            '）' +
            (confirm ? '，按「確定」完成。' : '。')
        );
    }
    if (event.type === 'phase') {
        if (event.skill) {
            const skillName = toTraditional(words(get.translation(event.skill)));
            const step =
                target && !selectedTargets.length && !confirm
                    ? '請點選上方發亮的目標武將'
                    : confirm
                      ? '按「確定」發動'
                      : prompt || '請選擇卡牌';
            return '【' + skillName + '】· ' + step;
        }
        if (selectedCards.length) {
            const cname = ui.selected.cards[0] ? cardName(ui.selected.cards[0]) : selectedCards[0].label;
            if (target && !selectedTargets.length && !confirm)
                return '出牌階段 · 已選【' + cname + '】→ 請點選上方發亮的目標武將';
            if (selectedTargets.length && confirm)
                return (
                    '出牌階段 · 【' +
                    cname +
                    '】→ ' +
                    selectedTargets.map((t) => t.label).join('、') +
                    ' · 按「確定」出牌'
                );
            if (target && selectedTargets.length && !confirm)
                return '出牌階段 · 已指定 ' + selectedTargets.map((t) => t.label).join('、') + ' → 請再選下一位目標';
            if (confirm) return '出牌階段 · 已選【' + cname + '】→ 按「確定」出牌（或再點一次該牌）';
        }
        return prompt || '你的出牌階段 · 點選手牌或技能出牌，完成後按「結束回合」。';
    }
    if (controls.some((c) => c.dialogCard)) {
        return (prompt || '請在中央面板點選卡牌') + (confirm ? '，再按「確定」。' : '。');
    }
    if (target && !confirm && (ui.selected.cards.length || event.skill))
        return (prompt ? prompt + ' · ' : '') + '請點選上方發亮的目標武將。';
    if (confirm && (ui.selected.cards.length || selectedTargets.length) && prompt)
        return prompt + '（已選好，請按「確定」）';
    return prompt || '請選擇本次操作。';
}
function needsBoard(dialog, controls) {
    if (!dialog) return false;
    if (
        _status.event.name === 'chooseToMove' ||
        dialog.querySelector('canvas,input,textarea,select,button,.moves,.choose-to-move')
    )
        return true;
    return !!dialog.querySelector('.button') && !controls.some((c) => c.kind === 'choice');
}
async function start(draft, shared = false) {
    const editions = await ready;
    if (seats.length || draft.length !== 4) throw new Error('牌桌已啟動或缺少座位');
    ui.create.arena();
    lib.onfree = null;
    game.prepareArena(4);
    seats.push(...game.players);
    // Player.init registers each triggered skill under its owner's existing playerid.
    for (const p of seats) p.getId();
    for (const [i, pick] of draft.entries()) {
        const p = seats[i],
            code = editions[pick.id][0];
        p.tableId = pick.id;
        p.tableBot = pick.bot;
        p.identity = roles[pick.role];
        if (p.identity === 'zhu') {
            game.zhu = p;
            p.isZhu = true;
        }
        p.init(code);
        if (pick.faction && factions[pick.faction] !== p.group) {
            p.group = factions[pick.faction];
            p.node.name.dataset.nature = get.groupnature(p.group);
        }
        p.setIdentity();
        p.identityShown = true;
        p.ai.shown = 1;
        if (p.isZhu) {
            p.hp++;
            p.maxHp++;
            p.update();
        }
        if (shared)
            p.isMine = function () {
                if (this.tableBot || this.isMad() || _status.auto || game.notMe) return false;
                if (_status.event?.player === this && game.me !== this) game.swapControl(this);
                return true;
            };
    }
    const lordSeat = playerSeat(game.zhu);
    seats.forEach((p, i) => {
        p.seatNum = ((i - lordSeat + 4) % 4) + 1;
    });
    _status.characterlist = [...official.keys()].filter((code) => !seats.some((p) => p.name === code));
    const first = game.createEvent('game', false);
    first.setContent(async function (event) {
        await event.trigger('gameStart');
        await game.gameDraw(game.zhu, 4);
        game.phaseLoop(game.zhu);
    });
    log('deal', '亮將，從主公開始發牌');
    game.loop().catch((err) => {
        bridgeError = err.message;
        console.error(err);
    });
}
const phaseMap = {
    phaseZhunbei: '準備',
    phaseJudge: '判定',
    phaseDraw: '摸牌',
    phaseUse: '出牌',
    phaseDiscard: '棄牌',
    phaseJieshu: '結束'
};
const slotLabels = {
    equip1: '武器',
    equip2: '防具',
    equip3: '+1馬',
    equip4: '-1馬',
    equip5: '寶物'
};
function currentTurnPhase() {
    let cur = _status.event;
    for (let depth = 0; cur && depth < 14; depth++) {
        if (phaseMap[cur.name]) return phaseMap[cur.name];
        cur = cur.parent;
    }
    return '';
}
function view(seat) {
    const { actor, over, revision } = status();
    const p = seats[seat];
    const hand = p.getCards('hs');
    const controls = actor === seat ? actions().map((c) => describeAction(c, hand, p)) : [];
    const dialog =
        actor === seat && ui.dialog?.isConnected && !ui.dialog.matches('.removing,.hidden')
            ? ui.dialog
            : null;
    const prompt = dialog?.content?.innerText || '';
    return {
        over,
        winner,
        actor,
        revision,
        phase: _status.event?.name || '',
        turnPhase: currentTurnPhase(),
        active: playerSeat(_status.currentPhase),
        players: seats.map((p, i) => ({
            id: p.isUnseen(0) && i !== seat ? null : official.get(p.name)?.id || p.tableId,
            name:
                p.isUnseen(0) && i !== seat
                    ? '未明置'
                    : get.translation(p.name === 'unknown' ? p.name1 : p.name),
            hp: p.hp,
            max: p.maxHp,
            role: Object.keys(roles).find((r) => roles[r] === p.identity),
            faction: Object.keys(factions).find((f) => factions[f] === p.group) || p.group,
            alive: p.isAlive(),
            dying: !!(p.isAlive() && (p.isDying?.() || _status.dying?.includes(p) || p.hp < 1)),
            chained: !!p.isLinked?.(),
            faceDown: !!p.isTurnedOver?.(),
            seatNum: p.seatNum || i + 1,
            handCount: p.countCards('h'),
            equip: p.getCards('e').map((c) => toTraditional(words(get.translation(c)))),
            equipNames: p.getCards('e').map((c) => cardName(c)),
            equipSlots: p.getCards('e').map((c, equipIndex) => ({
                equipIndex,
                slot: slotLabels[get.subtype(c)] || '裝備',
                ...face(c)
            })),
            judges: p.getCards('j').map((c) => toTraditional(words(get.translation(c.viewAs || c)))),
            judgeNames: p.getCards('j').map((c) => cardName(c.viewAs || c)),
            marks: Object.values(p.marks || {})
                .map((el) => toTraditional(words(el?.innerHTML || '')).trim())
                .filter(Boolean)
                .slice(0, 4),
            skills: p
                .getSkills()
                .filter((k) => lib.translate[k] && !lib.skill[k]?.charlotte)
                .map((k) => [toTraditional(words(get.translation(k))), toTraditional(words(lib.translate[k + '_info']))])
        })),
        hand: hand.map((c) => toTraditional(words(get.translation(c)))),
        handFaces: hand.map(face),
        deck: ui.cardPile.childElementCount,
        discard: ui.discardPile?.childElementCount ?? 0,
        roundNo: game.roundNumber,
        events: publicEvents,
        controls,
        prompt: actor === seat ? instruction(controls, prompt) : '',
        needsBoard: needsBoard(dialog, controls)
    };
}
function currentPrompt(seat, revision) {
    const current = status();
    return (
        current.actor >= 0 &&
        (seat === undefined || (current.actor === seat && current.revision === revision))
    );
}
function act(index, seat, revision, label) {
    const option = actions()[index];
    if (option && currentPrompt(seat, revision) && (label === undefined || option.label === label)) {
        option.el.click();
        return true;
    }
    return false;
}
function canPoint(x, y, seat, revision) {
    if (!currentPrompt(seat, revision)) return false;
    const el = document.elementFromPoint(x, y);
    return !!el?.closest(
        '#control,.dialog:not(.removing),.handcards .card,#arena .equips .card:is(.selected,.selectable),#arena > .player:is(.selected,.selectable)'
    );
}
let savedDelays = null;
async function setFastForward(fast) {
    await ready;
    if (fast && !savedDelays) {
        savedDelays = {
            duration: lib.config.duration,
            delay: game.delay,
            delayx: game.delayx,
            delayex: game.delayex,
            asyncDelay: game.asyncDelay,
            asyncDelayx: game.asyncDelayx
        };
        lib.config.duration = 1;
        game.delay = game.delayx = game.delayex = () => {};
        game.asyncDelay = game.asyncDelayx = () => Promise.resolve();
    } else if (!fast && savedDelays) {
        lib.config.duration = savedDelays.duration;
        game.delay = savedDelays.delay;
        game.delayx = savedDelays.delayx;
        game.delayex = savedDelays.delayex;
        game.asyncDelay = savedDelays.asyncDelay;
        game.asyncDelayx = savedDelays.asyncDelayx;
        savedDelays = null;
    }
}
window.OlEngine = {
    ready,
    start,
    view,
    status,
    act,
    canPoint,
    setFastForward,
    record: () => ({ events: publicEvents, winner }),
    skills: async (id) =>
        (await ready)[id].slice(1).map((k) => [get.translation(k), words(lib.translate[k + '_info'])])
};
