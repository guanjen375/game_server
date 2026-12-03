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
    lebu: '樂不思蜀'
};
function cardName(card) {
    return (
        (card.name === 'sha' ? { fire: '火', thunder: '雷' }[card.nature] || '' : '') +
        (publicCards[card.name] || words(get.translation(card.name)))
    );
}
const suitMarks = { club: '♣', diamond: '♦', heart: '♥', spade: '♠' };
const suitNames = { club: '梅花', diamond: '方塊', heart: '紅心', spade: '黑桃' };
function face(card) {
    const rank = { 1: 'A', 11: 'J', 12: 'Q', 13: 'K' }[card.number] || card.number || '';
    return {
        name: cardName(card),
        pip: (suitMarks[card.suit] || '') + rank,
        red: ['heart', 'diamond'].includes(card.suit)
    };
}
function eventHooks() {
    const kills = [0, 0, 0, 0];
    const addVideo = game.addVideo.bind(game);
    game.addVideo = (type, player, value) => {
        if (type === 'log') log('log', words(value));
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
                    log(
                        event.triggername === 'useCard' ? 'card' : 'response',
                        from +
                            (to ? '對' + to : '') +
                            (event.triggername === 'useCard' ? '使用了' : '打出了') +
                            '【' +
                            as +
                            '】',
                        { seat, targets, as }
                    );
                    break;
                }
                case 'logSkillBegin':
                    if (trigger.skill)
                        log('skill', from + '發動【' + get.translation(trigger.skill) + '】', {
                            seat,
                            targets,
                            skill: get.translation(trigger.skill)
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
                    log('judge', from + '的判定結果：' + get.translation(trigger.result?.card), { seat });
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
function actions() {
    const result = [];
    for (const el of document.querySelectorAll(
        '#control > .control:not(.removing,.hidden,.disabled) > div, .dialog:not(.removing,.hidden) .button:is(.selectable,.selected), .handcards .card:is(.selectable,.selected), #arena .equips .card:is(.selectable,.selected), #arena > .player:is(.selectable,.selected)'
    )) {
        if (!el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') continue;
        const label =
            el.link === 'ok'
                ? '確定'
                : el.link === 'cancel'
                  ? '取消'
                  : el.classList.contains('player')
                    ? get.translation(el.name)
                    : el.classList.contains('card')
                      ? get.translation(el)
                      : el.innerText;
        if (label?.trim())
            result.push({ el, label: words(label), selected: el.classList.contains('selected') });
    }
    return result;
}
function describeAction({ el, label, selected }, hand, player) {
    const option = { label, selected };
    const index = hand.indexOf(el);
    if (index >= 0) Object.assign(option, { kind: 'hand', handIndex: index });
    else if (el.closest('.equips') && el.classList.contains('card')) option.kind = 'equip';
    else if (seats.includes(el)) Object.assign(option, { kind: 'target', seat: playerSeat(el) });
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
function instruction(controls, prompt) {
    const event = _status.event;
    const confirm = controls.some((c) => c.kind === 'confirm');
    const target = controls.some((c) => c.kind === 'target');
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
            (attacker ? get.translation(attacker.name) + '對你出【殺】' : '你受到【殺】') +
            '，請出【閃】。' +
            (dragon ? '可發動【龍魂】把梅花牌當閃。' : '')
        );
    }
    if (target && !confirm && (ui.selected.cards.length || event.skill))
        return '請點選目標武將。' + (prompt || '');
    return (
        prompt || (event.type === 'phase' ? '你的出牌階段，請選手牌、技能或結束回合。' : '請選擇本次操作。')
    );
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
            handCount: p.countCards('h'),
            equip: p.getCards('e').map((c) => get.translation(c)),
            judges: p.getCards('j').map((c) => get.translation(c.viewAs || c)),
            skills: p
                .getSkills()
                .filter((k) => lib.translate[k] && !lib.skill[k]?.charlotte)
                .map((k) => [get.translation(k), words(lib.translate[k + '_info'])])
        })),
        hand: hand.map((c) => get.translation(c)),
        handFaces: hand.map(face),
        deck: ui.cardPile.childElementCount,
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
window.OlEngine = {
    ready,
    start,
    view,
    status,
    act,
    canPoint,
    record: () => ({ events: publicEvents, winner }),
    skills: async (id) =>
        (await ready)[id].slice(1).map((k) => [get.translation(k), words(lib.translate[k + '_info'])])
};
