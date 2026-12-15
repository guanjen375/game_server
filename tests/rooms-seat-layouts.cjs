// Exercise every lobby capacity and every placement of BOTs around a human host.
'use strict';
const assert = require('node:assert/strict');
const {randomBytes} = require('node:crypto');
const {pageRules} = require('../multiplayer/rules.cjs');
const S = require('../games/assets/splendor.js');
const {BigTwo} = pageRules('bigtwo', 'BigTwo');
const deck = new Map(BigTwo.createDeck().map(card => [card.id, card]));

function seatLayouts(count) {
    return Array.from({length: 2 ** (count - 1)}, (_, mask) =>
        Array.from({length: count}, (_, i) => i === 0 || mask & (1 << (i - 1)) ? 'human' : 'bot'));
}

async function soloTable(page, slug, count) {
    await page.waitForFunction(n => !window.RoomTable && window.RoomSoloSeats === n && typeof game !== 'undefined', {}, count);
    if (['reversi', 'banqi', 'xiangqi'].includes(slug)) {
        await page.waitForFunction(() => game.isHumanTurn());
        await page.click('[data-game-choice="true"]');
        if (slug === 'xiangqi') await page.click('[data-game-choice="true"]:not(.selected)');
        await page.waitForFunction(() => game.moveLog.length >= 2);
    } else if (slug === 'paipaizhan') {
        await page.click('#hand button');
        await page.click('#playBtn');
        await page.waitForFunction(() => document.querySelectorAll('#stage .pp-number').length === 4);
    } else if (slug === 'gongzhu') {
        await (await page.waitForSelector('#playerHandContainer .is-playable button:enabled')).click({offset: {x: 7, y: 10}});
        await page.waitForFunction(() => game.trickHistory.length > 0);
    } else if (slug === 'bigtwo') {
        await page.waitForFunction(() => game.round.turn === 0);
        const start = await page.evaluate(() => {
            const at = game.round.actions.length;
            const play = game.legalPlays[0];
            if (play) game.performPlay(0, play.cards); else game.performPass(0);
            return at;
        });
        await page.waitForFunction(at => game.round.actions.slice(at).some(a => a.seat !== 0 && a.type !== 'reset'), {}, start);
    } else if (slug.startsWith('mahjong')) {
        await page.waitForFunction(() => {
            if (game.phase === 'claim' && game.claim?.humanOpt) game.humanClaim('pass');
            if (game.phase === 'rob' && game.claim?.humanOpt) game.humanRob(false);
            return game.phase === 'turn' && game.turn === 0;
        });
        const start = await page.evaluate(() => {
            const at = game.actionLog.length;
            game.discard(0, game.players[0].hand[0]);
            return at;
        });
        await page.waitForFunction(at => game.actionLog.slice(at).some(a => a.s !== 0 && a.a === 'discard') ||
            game.phase === 'end', {}, start);
    } else {
        assert.equal(await page.evaluate(() => game.state.players.length), count);
        for (const color of [0, 1, 2]) await page.click('[data-gem="' + color + '"]');
        await page.click('#takeBtn');
        await page.waitForFunction(n => new Set(game.state.log.map(a => a.seat)).size === n, {}, count);
    }
}

function moveFor(slug, v) {
    if (v.board) return v.board.legal[0];
    if (v.market) {
        const legal = S.legalActions({...v.market, decks: v.market.deckSizes.map(n => Array(n))});
        return {index: (legal.find(a => a.type === 'blind') || legal[0]).index};
    }
    if (slug === 'bigtwo') {
        const n = v.native, hand = n.hands[0].map(id => deck.get(id));
        const target = n.lastPlay && BigTwo.classify(n.lastPlay.cards.map(id => deck.get(id)));
        const legal = BigTwo.legalMoves(hand, target, n.opening);
        const play = legal.find(m => m.size === 1) || legal[0];
        return play ? {cards: play.cards.map(c => c.id)} : {key: 'pass'};
    }
    const hand = v.hand.filter(c => c.enabled);
    if (hand.length) return {card: hand.at(-1).id};
    return {key: (v.buttons.find(b => b.key === 'pass') || v.buttons[0]).key};
}

async function submitFromSeat(frame, slug, v, move) {
    async function click(selector) {
        const el = await frame.waitForSelector(selector, {visible: true});
        await el.evaluate(button => button.click());
    }
    if (v.board) {
        const square = n => '[data-game-choice="true"][data-key-cell="' + (v.board.flipped ? 89 - n : n) + '"]';
        if (move.from != null) await click(square(move.from));
        return click(square(move.to));
    }
    if (v.market) {
        const actions = S.legalActions({...v.market, decks: v.market.deckSizes.map(n => Array(n))});
        const action = actions.find(a => a.index === move.index);
        assert.equal(action.type, 'blind');
        await click('[data-deck="' + action.tier + '"]:enabled');
        return click('#reserveBtn:enabled');
    }
    if (slug === 'gongzhu') return click('#playerHandContainer [data-card="' + move.card + '"].is-playable button:enabled');
    if (slug === 'paipaizhan') {
        await click('#hand button[data-game-choice="true"][data-card="' + move.card + '"]');
        return click('#playBtn:enabled');
    }
    if (slug === 'bigtwo') {
        await frame.waitForFunction(n => !game.presentingPlays && game.round.turn === 0 && game.round.actions.length === n,
            {}, v.native.actions.length);
        if (move.key === 'pass') return click('#passBtn:enabled');
        for (const card of move.cards) await click('#hand button[data-card="' + card + '"]');
        return click('#playBtn:enabled');
    }
    if (move.key === 'pass') return click('#actionBar button:last-child');
    const face = await frame.waitForSelector('#playerHand [data-game-choice="true"] [data-tile="' + move.card + '"]', {visible: true});
    await face.evaluate(el => {
        const slot = el.closest('[data-i]');
        slot.click();
        if (game.settings.discardMode === 'double' && Number(slot.dataset.i) === game.selectedIndex) {
            document.querySelector('#playerHand [data-i="' + slot.dataset.i + '"]').click();
        }
    });
}

async function seePublicTable(frame, slug, view) {
    await frame.waitForFunction((slug, v) => {
        const visible = el => el && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
        const n = v.native;
        if (v.board) {
            const to = v.board.last, key = v.board.flipped ? 89 - to : to;
            const sq = '[data-key-cell="' + key + '"]';
            if (slug === 'reversi') return visible(document.querySelector(sq + '.last .disc[data-color="' + n.board[to] + '"]'));
            if (slug === 'banqi') return visible(document.querySelector(sq + '.last-to .piece:not(.show-back)'));
            return visible(document.querySelector('.xq-piece.' + v.board.cells[to].tone + sq));
        }
        if (slug === 'paipaizhan') {
            return n.plays.length === 4 && n.plays.every(({seat, card}) =>
                visible(document.querySelector('#stage [data-seat="' + seat + '"] .gz-card[data-card="' + card + '"]')));
        }
        if (slug === 'gongzhu') {
            return n.trickHistory[0].every(({seat, card}) => {
                const face = document.querySelector('#trick-slot-' + seat + ' .gz-card-idx');
                return visible(face) && face.querySelector('b').textContent === card.label &&
                    face.querySelector('i').textContent === ({C: '♣', D: '♦', H: '♥', S: '♠'})[card.suit];
            });
        }
        if (slug === 'bigtwo') {
            const plays = [];
            for (const a of n.actions) if (a.type === 'play') plays[a.seat] = a;
            return plays.every(a => a.cards.every(id => {
                const panel = document.getElementById('panel-' + SEATS[a.seat]);
                return visible(panel.querySelector('.last-cards [data-card="' + id + '"]')) || a.cards.length === 13 && panel.innerText.includes('一條龍');
            }));
        }
        if (slug.startsWith('mahjong')) return n.lastDiscards.every((d, i) => {
            if (!d) return true;
            const note = document.querySelector('#panel-' + i + ' .room-last-discard');
            return visible(note?.querySelector('.mj-tile[data-tile="' + d.tile + '"]'))
                && (!d.called || note.textContent.includes('被' + ({chow: '吃', pung: '碰', kong: '槓', win: '胡'})[d.called]));
        });
        return v.market.players.every((p, i) => {
            const note = document.querySelector('#seats [data-seat="' + i + '"] small');
            return visible(note) && /拿取|購買|預留|退回|迎接|略過/.test(note.innerText);
        });
    }, {timeout: 12000, polling: slug.startsWith('mahjong') ? 60 : 'mutation'}, slug, view).catch(async err => {
        const shown = await frame.evaluate(() => ({
            seat: document.documentElement.dataset.roomSeat,
            riverLabels: [...document.querySelectorAll('.room-last-discard')].map(el => [el.parentElement.id, el.innerText, el.offsetWidth]),
            stage: document.getElementById('stage')?.innerText,
            error: parent.document.getElementById('roomError')?.textContent,
        }));
        throw new Error(slug + ' expected ' + JSON.stringify(view.native?.lastDiscards || view.native?.plays || view.status)
            + ', displayed ' + JSON.stringify(shown), {cause: err});
    });
}

async function exerciseRoom(base, pages, slug, seats) {
    const humans = seats.flatMap((s, i) => s === 'human' ? [i] : []);
    const tokens = seats.map(() => randomBytes(24).toString('hex'));
    async function api(seat, suffix, data) {
        const options = {headers: {Authorization: 'Bearer ' + tokens[seat], 'Content-Type': 'application/json'}};
        if (data !== undefined) Object.assign(options, {method: 'POST', body: JSON.stringify(data)});
        const response = await fetch(base + '/api/rooms' + suffix, options);
        const body = await response.json();
        assert.ok(response.ok, slug + ' ' + suffix + ' ' + JSON.stringify(body.error));
        return body;
    }
    const created = await api(0, '', {game: slug, count: seats.length, humans: 1});
    const path = '/' + created.code;
    try {
        for (const i of humans.slice(1)) {
            await api(0, path + '/seat', {target: i, kind: 'open'});
            assert.equal((await api(i, path + '/join', {})).seat, i);
        }
        const started = await api(0, path + '/start', {});
        assert.deepEqual(started.seats, seats);
        await Promise.all(humans.map(async i => {
            await pages[i].evaluate((code, token) => sessionStorage.setItem('table-room:' + code, token), created.code, tokens[i]);
            await pages[i].goto(base + '/room' + path);
        }));
        if (humans.length === 1) {
            assert.equal(started.phase, 'solo');
            await soloTable(pages[0], slug, seats.length);
            return;
        }
        const frames = await Promise.all(humans.map(async i => {
            const f = await (await pages[i].waitForSelector('#roomTableFrame.ready')).contentFrame();
            assert.equal(await f.$eval('html', el => Number(el.dataset.roomSeat)), i);
            return f;
        }));
        const read = () => Promise.all(humans.map(i => api(i, path)));
        let states = await read();
        const acted = new Set();
        for (let step = 0; step < 100; step++) {
            const view = states[0].table, n = view.native;
            if (slug === 'gongzhu' && n.trickHistory.length) break;
            if (slug === 'paipaizhan' && n.plays.length) break;
            if (slug !== 'gongzhu' && slug !== 'paipaizhan' && acted.size === humans.length) break;
            assert.ok(!view.over, 'expected an action from every human in ' + slug);
            const i = states.findIndex(s => s.table.decision !== null);
            assert.ok(i >= 0);
            const seat = humans[i], v = states[i].table, m = moveFor(slug, v);
            await submitFromSeat(frames[i], slug, v, m);
            const updated = await api(seat, path + '?since=' + states[i].version);
            assert.ok(updated.version > states[i].version, 'the seat submitted its move');
            if (m.key !== 'pass') acted.add(seat);
            states = await read();
            if (slug === 'paipaizhan' && !states[0].table.native.plays.length) {
                for (const [j, s] of states.entries()) {
                    const local = (seat - humans[j] + seats.length) % seats.length;
                    assert.equal(s.table.native.picks[local], j === i ? m.card : true);
                }
            }
        }
        assert.equal(acted.size, humans.length, slug + ' all human seats played');
        for (const {table: v} of states) {
            const hands = v.native?.hands || v.native?.players?.map(p => p.hand);
            if (hands && Array.isArray(hands[0])) assert.ok(hands.slice(1).every(h => typeof h === 'number'));
        }
        await Promise.all(frames.map((f, i) => seePublicTable(f, slug, states[i].table)));
        const guest = humans.at(-1), page = pages[guest];
        await page.reload();
        const restored = await (await page.waitForSelector('#roomTableFrame.ready')).contentFrame();
        assert.equal(await restored.$eval('html', el => Number(el.dataset.roomSeat)), guest);
        const after = await api(guest, path);
        assert.deepEqual(after, states.at(-1), 'reloading keeps the seat and current game');
        if (slug === 'paipaizhan') {
            assert.deepEqual(await restored.evaluate(() => game.round.rows.map(row => row.map(c => c.id))), after.table.native.rows);
        } else if (slug === 'gongzhu') {
            assert.deepEqual(await restored.evaluate(() => game.currentTrick.map(p => p.card.id)),
                after.table.native.currentTrick.map(p => p.card.id));
        } else await seePublicTable(restored, slug, after.table);
    } finally {
        await api(0, path + '/leave', {});
    }
}

async function checkSeatLayouts(base, browser) {
    const lobby = await browser.newPage();
    await lobby.goto(base);
    const catalog = await lobby.$$eval('.game-card:not([data-category="工具"])', list => list.map(a => a.pathname));
    await lobby.close();
    const errors = [];
    let checked = 0;
    for (const path of catalog) {
        const body = await (await fetch(base + path)).text();
        const sizes = body.match(/data-sizes="([\d,]+)"/);
        if (!sizes) { assert.equal(path, '/balatro'); continue; }
        const counts = sizes[1].split(',').map(Number);
        const slug = path.slice(1);
        const contexts = await Promise.all(Array.from({length: Math.max(...counts)}, () => browser.createBrowserContext()));
        try {
            const pages = await Promise.all(contexts.map(c => c.newPage()));
            await Promise.all(pages.map(async (p, i) => {
                p.on('pageerror', e => errors.push(String(e)));
                await p.setViewport(i % 2 ? {width: 390, height: 844} : {width: 1280, height: 850});
                await p.goto(base);
            }));
            for (const count of counts) {
                for (const seats of seatLayouts(count)) {
                    try { await exerciseRoom(base, pages, slug, seats); }
                    catch (err) { throw new Error(slug + ' ' + seats.join('/') + ': ' + err.message, {cause: err}); }
                    checked++;
                }
            }
            console.log(slug + ' verified all seat layouts for ' + counts.join('/') + ' seats');
        } finally {
            await Promise.all(contexts.map(c => c.close()));
        }
    }
    assert.deepEqual(errors, []);
    assert.equal(checked, 60);
    console.log('Verified all ' + checked + ' human/BOT seat layouts in the lobby.');
}

module.exports = {checkSeatLayouts, seatLayouts};
