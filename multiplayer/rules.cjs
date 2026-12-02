'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const games = path.join(__dirname, '../games');
const noop = () => {};

// The standalone pages keep their rules inline so they can also be opened as files.
// Load only the project's scripts in an isolated realm. Browser onload is never run.
function pageRules(slug, exports) {
    const timers = [];
    const context = vm.createContext({performance, clearTimeout: noop, setTimeout: noop});
    context.window = context;
    if (slug === 'gongzhu') {
        vm.runInContext(fs.readFileSync(path.join(games, 'assets/gongzhu-ai.js'), 'utf8'), context);
    }
    const page = fs.readFileSync(path.join(games, slug + '.html'), 'utf8');
    for (const script of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        vm.runInContext(script[1], context, {filename: slug + '.html'});
    }
    const rules = vm.runInContext('({' + exports + '})', context);
    const g = rules.game;
    if (g) {
        g.sound.enabled = false;
        for (const name of ['render', 'renderAll', 'renderAllPlayers', 'renderTrickCard', 'updateHeaderInfo',
            'showCenterBanner', 'openScoreModal', 'openResultModal', 'drawBoardLines', 'buildPieces',
            'clearTrickSlots', 'animateTrickWinner', 'pushUndo']) {
            if (name in g) g[name] = noop;
        }
        // Complete rule transitions (draws, claims and trick collection) in order.
        // Cosmetic browser timers and the browser's AI clock never run on the server.
        g.scheduleAI = noop;
        g.later = g.schedule = fn => timers.push(fn);
    }
    rules.flush = () => { while (timers.length) timers.shift()(); };
    return rules;
}

class InvalidMove extends Error {}
function check(valid, message = '這個動作已無法執行，請依目前的牌面選擇。') {
    if (!valid) throw new InvalidMove(message);
}

const ids = cards => cards.map(c => c.id);
const suits = {S: '♠', H: '♥', D: '♦', C: '♣'};
const face = c => suits[c.suit] + c.label;
function playingCard(c, enabled = true) {
    return {id: c.id, label: face(c), red: c.suit === 'D' || c.suit === 'H', enabled};
}
const group = (title, items) => ({title, items});

// The standalone tables draw the local player at the bottom (seat zero / south).
// Rotate only seat references. Board coordinates, card IDs and winds stay absolute.
function perspective(mine, count) {
    const index = seat => seat == null ? seat : (seat - mine + count) % count;
    const order = values => values.slice(mine).concat(values.slice(0, mine));
    const key = (seat, keys) => seat == null ? seat : keys[index(keys.indexOf(seat))];
    const keyed = (values, keys) => Object.fromEntries(keys.map(s => [key(s, keys), values[s]]));
    return {index, order, key, keyed};
}
module.exports = {pageRules, check, InvalidMove, ids, face, playingCard, group, perspective};
