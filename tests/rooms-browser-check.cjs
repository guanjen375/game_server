// Two independent browser profiles connect to the same temporary Python server.
'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const Splendor = require('../games/assets/splendor.js');
const {checkSeatLayouts} = require('./rooms-seat-layouts.cjs');

async function visible(page, selector) { return page.waitForSelector(selector, {visible: true}); }
async function clickNavigate(page, selector) {
    await Promise.all([page.waitForNavigation(), page.click(selector)]);
}
async function roomState(page) {
    return page.evaluate(async () => {
        const code = location.pathname.split('/').at(-1);
        return (await fetch('/api/rooms/' + code, {headers: {
            Authorization: 'Bearer ' + sessionStorage.getItem('table-room:' + code),
        }})).json();
    });
}

async function start(base, host, guest, game, count) {
    await host.goto(base + '/' + game);
    if (count) await host.select('#tableSize', String(count));
    await host.select('#humanCount', '2');
    await clickNavigate(host, '#createRoom button');
    await visible(host, '#startRoom:disabled');
    const code = new URL(host.url()).pathname.split('/').at(-1);
    await guest.goto(base);
    await guest.type('.join-by-code input', code.toLowerCase());
    await clickNavigate(guest, '.join-by-code button');
    await visible(guest, '#joinRoom:enabled');
    await guest.click('#joinRoom');
    await visible(host, '#startRoom:enabled');
    assert.equal(await guest.$('#startRoom'), null);
    if (game === 'gongzhu') {
        const trained = await host.$eval('[data-room-bot]', el => [...el.options].find(o => o.value.startsWith('normal:'))?.value);
        if (trained) {
            await host.select('[data-room-bot]', trained);
            await guest.waitForFunction(play => document.querySelector('[data-room-bot]:disabled')?.value === play, {}, trained);
        }
    }
    await host.click('#startRoom');
    await Promise.all([host, guest].map(p => visible(p, '#roomTable:not([hidden])')));
    return code;
}

async function frame(page) {
    return (await page.waitForSelector('#roomTableFrame.ready', {visible: true, timeout: 12000})).contentFrame();
}
async function sync(page, version) {
    await page.waitForFunction(async previous => {
        const code = location.pathname.split('/').at(-1);
        const r = await (await fetch('/api/rooms/' + code, {headers: {
            Authorization: 'Bearer ' + sessionStorage.getItem('table-room:' + code),
        }})).json();
        return r.version > previous;
    }, {}, version);
}

async function seeGongZhuCards(frame, plays) {
    await frame.waitForFunction(expected => expected.every(({seat, card}) => {
        const face = document.querySelector('#trick-slot-' + seat + ' .gz-card-idx');
        const suit = {S: '♠', H: '♥', C: '♣', D: '♦'}[card.suit];
        if (!face) return false;
        const rect = face.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0
            && rect.right <= innerWidth && rect.bottom <= innerHeight && face.querySelector('b').textContent === card.label
            && face.querySelector('i').textContent === suit;
    }), {polling: 'mutation', timeout: 6000}, plays).catch(async err => {
        const board = await frame.evaluate(() => ({
            viewer: document.documentElement.dataset.roomSeat, trick: game.trickNumber,
            slots: [...document.querySelectorAll('.gz-slot')].map(el => [el.id, el.textContent]),
            played: game.tricksSoFar().at(-1)?.map(p => [p.seat, p.card.id]),
        }));
        throw new Error('Missing ' + JSON.stringify(plays.map(p => [p.seat, p.card.id])) + ' on ' + JSON.stringify(board), {cause: err});
    });
}

async function checkGongZhuTrick(pages, frames) {
    const directions = ['south', 'west', 'north', 'east'];
    let state = await roomState(pages[0]);
    const trick = state.table.native.trickHistory.length;
    do {
        const seat = state.table.turn[0];
        const button = await visible(frames[seat], '#playerHandContainer .is-playable button:enabled');
        const id = await button.evaluate(el => el.parentElement.dataset.card);
        const own = await roomState(pages[seat]);
        const card = own.table.native.players[0].hand.find(c => c.id === id);
        // The exposed rank in the top-left stays clickable when hands overlap on a phone.
        await button.click({offset: {x: 8, y: 12}});
        await sync(pages[seat], own.version);
        await Promise.all(frames.map((f, i) => seeGongZhuCards(f, [{seat: directions[(seat - i + 4) % 4], card}])));
        state = await roomState(pages[0]);
    } while (state.table.native.trickHistory.length === trick);

    await Promise.all(frames.map(async (f, i) => {
        const v = (await roomState(pages[i])).table.native;
        await seeGongZhuCards(f, v.trickHistory[trick]);
        assert.equal(await f.$('#playerHandContainer .is-playable button:enabled'), null);
        await f.waitForFunction(n => !game.isProcessingTrick && game.trickNumber === n, {}, v.trickNumber);
        assert.equal(await f.$$eval('.gz-slot > .gz-card', els => els.length), v.currentTrick.length);
        await seeGongZhuCards(f, v.currentTrick);
    }));
}

async function checkPaiPaiReveal(pages, frames) {
    let states = await Promise.all(pages.map(roomState));
    await Promise.all(frames.map(async (f, i) => {
        const plays = states[i].table.native.plays;
        assert.equal(plays.length, 4);
        await f.waitForFunction(cards => cards.every(({seat, card}, k) => {
            const slot = document.getElementById('stage').children[k];
            const face = slot?.querySelector('.gz-card-idx b');
            const rect = face?.getBoundingClientRect();
            return slot?.dataset.seat === String(seat) && face?.textContent === card
                && rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
        }), {polling: 'mutation', timeout: 6000}, plays);
        assert.equal(await f.$eval('#playBtn', el => el.disabled), true);
    }));
    while (states[0].table.native.trick === 0) {
        const seat = states.findIndex(s => s.table.buttons.length);
        assert.ok(seat >= 0, 'a low card needs a row');
        await (await visible(frames[seat], '#rows button:enabled')).click();
        await sync(pages[seat], states[seat].version);
        states = await Promise.all(pages.map(roomState));
    }
    await Promise.all(frames.map((f, i) => f.waitForFunction(rows => game.canPick() &&
        rows.every((row, j) => JSON.stringify([...document.querySelectorAll('#rows > [data-row="' + j + '"] .gz-card')]
            .map(el => el.dataset.card)) === JSON.stringify(row)), {}, states[i].table.native.rows)));
}

async function checkBoardMove(slug, pages, frames, to) {
    const states = await Promise.all(pages.map(roomState));
    await Promise.all(frames.map(async (f, i) => {
        const v = states[i].table, cell = v.board.cells[to];
        const key = v.board.flipped ? 89 - to : to;
        const square = '[data-key-cell="' + key + '"]';
        if (slug === 'reversi') await visible(f, square + '.last .disc[data-color="' + v.native.board[to] + '"]');
        else if (slug === 'banqi') {
            const target = await visible(f, square + '.last-to');
            assert.ok((await target.evaluate(el => el.getAttribute('aria-label'))).endsWith(cell.label));
            assert.ok(await target.$('.piece'));
        } else {
            const target = await visible(f, '.xq-piece.' + cell.tone + square);
            assert.ok((await target.evaluate(el => el.getAttribute('aria-label'))).endsWith(cell.label));
            await visible(f, '#xqMarkers .xq-last.to');
        }
    }));
}

async function playBigTwo(f, v) {
    await f.waitForFunction(count => game.round.turn === 0 && game.round.actions.length === count
        && !document.getElementById('hintBtn').disabled, {}, v.native.actions.length);
    const ids = await f.evaluate(() => (game.legalPlays.find(m => m.size === 1) || game.legalPlays[0])?.cards.map(c => c.id));
    if (!ids) {
        await (await visible(f, '#passBtn:enabled')).click();
        return;
    }
    if (await f.$('#clearBtn:enabled')) await f.click('#clearBtn');
    for (const id of ids) await (await visible(f, '#hand button[data-card="' + id + '"]')).click({offset: {x: 7, y: 10}});
    await (await visible(f, '#playBtn:enabled')).click();
    return ids;
}

async function watchMahjongDiscards(f) {
    await f.evaluate(() => {
        let previous;
        new MutationObserver(() => {
            const labels = [...document.querySelectorAll('.room-last-discard')].map(el => el.innerText).join('|');
            if (previous?.labels === labels) return;
            const now = performance.now();
            if (previous?.replaying && now - previous.at >= 400) window.sawPacedDiscard = true;
            previous = {at: now, labels, replaying: game.phase === 'idle' && !!labels};
        }).observe(document.querySelector('.mj-layout'), {childList: true, subtree: true});
    });
}

async function checkMahjongLabelWithMelds(f) {
    assert.ok(await f.evaluate(() => {
        const panel = [2, 1, 3].map(i => document.getElementById('panel-' + i)).find(p => p.querySelector('.room-last-discard'));
        const seat = Number(panel.id.slice(-1)), p = game.players[seat];
        const {melds, flowers} = p;
        try {
            p.melds = [4, 6].map(t => ({type: 'pung', tiles: [t, t, t], claimed: t, from: 0}));
            p.flowers = [34, 35, 36];
            game.renderPanel(seat);
            game.fitTable();
            const note = panel.querySelector('.room-last-discard').getBoundingClientRect(), bounds = panel.getBoundingClientRect();
            return note.height > 0 && note.top >= bounds.top && note.bottom <= bounds.bottom &&
                note.left >= bounds.left && note.right <= bounds.right && note.bottom <= innerHeight;
        } finally {
            Object.assign(p, {melds, flowers});
            game.renderPanel(seat);
            game.fitTable();
        }
    }), 'the full discard label fits beside two open melds and flowers on the phone');
}

// Finish these temporary games quickly through the normal API, then use the
// native settlement dialog from each browser, including the non-host seat.
async function settle(base, code, pages, slug) {
    const tokens = await Promise.all(pages.map(p => p.evaluate(code => sessionStorage.getItem('table-room:' + code), code)));
    const url = base + '/api/rooms/' + code;
    async function call(seat, data) {
        const headers = {Authorization: 'Bearer ' + tokens[seat], 'Content-Type': 'application/json'};
        const res = await fetch(data ? url + '/move' : url, {method: data ? 'POST' : 'GET', headers, body: JSON.stringify(data)});
        assert.ok(res.ok, slug + ' settlement ' + res.status);
        return res.json();
    }
    let seat = 0, state = await call(seat);
    for (let step = 0; step < 1600 && !state.table.over; step++) {
        const v = state.table;
        if (!v.decision) {
            seat = 1 - seat;
            state = await call(seat);
            continue;
        }
        let move;
        if (v.board) move = v.board.legal[0];
        else if (v.market) move = {index: Splendor.chooseMove({...v.market, decks: v.market.deckSizes.map(n => Array(n))}).index};
        else {
            const hand = v.hand.filter(c => c.enabled);
            const option = v.buttons?.find(b => ['win', 'self', 'pass'].includes(b.key));
            if (option) move = {key: option.key};
            else if (!hand.length) move = {key: v.buttons[0].key};
            else if (slug === 'bigtwo') move = {cards: [hand.find(c => c.id === 'C3')?.id || hand[0].id]};
            else move = {card: hand[0].id};
        }
        state = await call(seat, {decision: v.decision, move});
    }
    assert.ok(state.table.over, slug + ' must settle');
    const [host, guest] = await Promise.all(pages.map(frame));
    for (const f of [host, guest]) await f.waitForSelector('html[data-room-phase="over"]');
    const next = '[data-next-round]';
    assert.ok(await guest.$$eval(next, els => els.every(el => !el.getClientRects().length)), slug);
    if (slug.startsWith('mahjong')) {
        for (const f of [host, guest]) {
            await (await visible(f, '#resultModal button[onclick^="game.closeModal"]')).click();
            await f.waitForSelector('#resultModal', {hidden: true});
            await (await visible(f, '#actionBar button[onclick="game.openResultModal()"]')).click();
        }
    }
    await (await visible(host, next)).click();
    for (const f of [host, guest]) await f.waitForSelector('html[data-room-phase="playing"]');
}

async function run() {
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'game-rooms-'));
    const server = spawn('python3', ['-u', '-c', [
        'from open_server import GameServer, GameHandler', 'from model_bot import Bots', 'from pathlib import Path', 'import sys',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as srv:',
        '    srv.data_dir = Path(sys.argv[1])', '    srv.bots = Bots()', '    print(srv.server_port, flush=True)', '    srv.serve_forever()',
    ].join('\n'), data], {cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit']});
    let browser;
    try {
        const lines = createInterface({input: server.stdout});
        const {value: port} = await lines[Symbol.asyncIterator]().next();
        lines.close();
        const base = 'http://127.0.0.1:' + Number(port);
        browser = await puppeteer.launch({headless: true, executablePath: process.env.GAME_CHROME,
            args: ['--no-sandbox', '--disable-dev-shm-usage']});
        const contexts = await Promise.all([browser.createBrowserContext(), browser.createBrowserContext()]);
        const [host, guest] = await Promise.all(contexts.map(c => c.newPage()));
        const errors = [];
        for (const page of [host, guest]) {
            page.on('pageerror', e => { errors.push(String(e)); console.error(e); });
            page.on('console', async m => {
                if (m.type() !== 'error') return;
                for (const arg of m.args()) {
                    const stack = await arg.evaluate(o => o?.stack).catch(() => null);
                    if (stack) { errors.push(stack); console.error(stack); }
                }
            });
        }
        await host.setViewport({width: 1280, height: 850});
        await guest.setViewport({width: 390, height: 844});

        for (const slug of ['paipaizhan', 'reversi', 'xiangqi', 'banqi', 'bigtwo', 'gongzhu', 'mahjong', 'mahjong-me', 'splendor']) {
            const code = await start(base, host, guest, slug, slug === 'splendor' ? 3 : null);
            const frames = await Promise.all([host, guest].map(frame));
            const [hf, gf] = frames;
            const states = await Promise.all([host, guest].map(roomState));
            const [h, g] = states;
            assert.deepEqual([h.seat, g.seat], [0, 1]);
            for (const [i, f] of frames.entries()) {
                assert.equal(await f.$eval('html', el => el.dataset.roomSeat), String(i));
                assert.equal(await f.$eval('.table-home', el => el.target), '_top');
                assert.ok((await f.$eval('.room-seat-info', el => el.textContent)).includes(code));
                assert.equal(await f.evaluate(() => innerWidth), i ? 390 : 1280);
                assert.equal(await f.evaluate(() => innerHeight), i ? 844 : 850);
                assert.ok(await f.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
            }
            assert.equal(await gf.$('#endRoom'), null);
            assert.ok(await hf.$('#endRoom'));
            const turn = states.findIndex(s => s.table.decision !== null);
            if (slug !== 'splendor' && turn >= 0 && !states[turn].table.over) {
                const f = frames[turn];
                await f.click('.hint-tool');
                await f.waitForFunction(() => document.getElementById('coachAdvice').textContent.trim().length > 0);
                await [host, guest][turn].keyboard.press('Escape');
            }
            if (slug === 'paipaizhan') {
                assert.deepEqual(h.seats, ['human', 'human', 'bot', 'bot']);
                const first = h.table.hand[0].id;
                await hf.click('#hand button[data-card="' + first + '"]');
                await hf.click('#playBtn');
                await visible(hf, '#stage [data-seat="0"] [data-card="' + first + '"]');
                assert.equal(await hf.$('#hand button[data-card="' + first + '"]'), null);
                await visible(gf, '#stage [data-seat="3"] .pp-back');
                assert.ok(!(await gf.$$eval('#hand button', list => list.map(b => b.dataset.card))).includes(first));
                assert.equal((await roomState(guest)).table.native.picks[3], true);
                await guest.reload();
                const reconnected = await frame(guest);
                assert.deepEqual((await roomState(guest)).table.hand, g.table.hand);
                const resumed = await contexts[1].newPage();
                await resumed.goto(guest.url());
                await visible(resumed, '#resumeRoom');
                await resumed.click('#resumeRoom');
                await frame(resumed);
                assert.equal((await roomState(resumed)).seat, g.seat);
                await resumed.close();
                await reconnected.click('#hand button');
                await reconnected.click('#playBtn');
                await sync(guest, h.version + 1);
                await checkPaiPaiReveal([host, guest], [hf, reconnected]);
            } else if (h.table.board) {
                for (const [i, f] of frames.entries()) {
                    const p = i ? guest : host;
                    const before = await roomState(p), board = before.table.board;
                    const {from, to} = board.legal[0];
                    const cell = n => '[data-key-cell="' + (board.flipped ? 89 - n : n) + '"][data-game-choice="true"]';
                    if (from != null) await (await visible(f, cell(from))).click();
                    await (await visible(f, cell(to))).click();
                    await sync(p, before.version);
                    await checkBoardMove(slug, [host, guest], frames, to);
                }
                await host.reload();
                const restored = await frame(host);
                assert.equal(await restored.evaluate(() => game.moveLog.length), 2);
            } else if (slug === 'splendor') {
                await gf.click('#rulesBtn');
                await (await visible(hf, '[data-deck="0"]:enabled')).click();
                await hf.click('#reserveBtn');
                await gf.waitForFunction(() => game.isHuman);
                assert.ok(await gf.$('#rulesDialog[open]'));
                await gf.click('#rulesDialog [data-close]');
                await hf.click('#market [data-card]');
                assert.deepEqual((await roomState(guest)).table.market.players[0].reserved, [{blind: true}]);
                assert.equal(typeof (await roomState(host)).table.market.players[0].reserved[0].id, 'number');
                for (const color of [0, 1, 2]) await gf.click('[data-gem="' + color + '"]');
                await gf.click('#takeBtn');
                await hf.waitForFunction(() => game.isHuman && game.state.log.length === 3);
                assert.ok(await hf.$('#cardDialog[open]'));
                await hf.click('#cardDialog [data-close]');
                assert.ok(await gf.$eval('#lastMove', el => el.getBoundingClientRect().bottom <= innerHeight));
                for (const f of frames) {
                    assert.match(await f.$eval('#seats [data-seat="0"] small', el => el.innerText), /盲抽預留/);
                    assert.match(await f.$eval('#seats [data-seat="1"] small', el => el.innerText), /拿取白、藍、綠/);
                }
                const colors = await hf.evaluate(() => game.legal.find(a => a.type === 'take').colors);
                for (const c of colors) await hf.click('[data-gem="' + c + '"]');
                await hf.click('#takeBtn');
                await gf.waitForFunction(() => game.isHuman);
                const id = await gf.$eval('#market [data-card]', el => el.dataset.card);
                for (const f of frames) await f.click('#market [data-card="' + id + '"]');
                await gf.click('#reserveBtn');
                await hf.waitForFunction(() => game.isHuman && document.querySelector('#cardDialog[open]') &&
                    document.getElementById('reserveBtn').hidden && document.getElementById('buyBtn').disabled);
                assert.match(await hf.$eval('#cardDetail', el => el.textContent), /已離開市場/);
                await hf.click('#cardDialog [data-close]');
            } else if (slug === 'gongzhu') {
                assert.equal(await hf.$eval('[data-room-bot]', el => el.value), h.botPlay);
                assert.equal(await gf.$eval('[data-room-bot]', el => el.disabled), true);
                await checkGongZhuTrick([host, guest], frames);
            } else {
                const played = new Set();
                let paced = !slug.startsWith('mahjong');
                if (!paced) await watchMahjongDiscards(gf);
                for (let i = 0; i < 80 && (played.size < 2 || !paced); i++) {
                    const both = await Promise.all([host, guest].map(roomState));
                    const seat = both.findIndex(s => s.table.decision && !s.table.over);
                    assert.ok(seat >= 0);
                    const p = seat ? guest : host, f = frames[seat], v = both[seat].table;
                    let cards, tile;
                    if (slug === 'bigtwo') {
                        cards = await playBigTwo(f, v);
                    } else if (v.buttons.some(b => b.key === 'pass')) {
                        await (await visible(f, '#actionBar button[data-turn-action]:last-child')).click();
                    } else {
                        const selector = '#playerHand [data-game-choice="true"]';
                        const button = await visible(f, selector);
                        tile = await button.evaluate(el => el.querySelector('[data-tile]').dataset.tile);
                        await button.click();
                        await f.click(selector);
                    }
                    await sync(p, both[seat].version);
                    if (cards || tile != null) {
                        played.add(seat);
                        await Promise.all(frames.map(async (other, viewer) => {
                            const local = (seat - viewer + 4) % 4;
                            if (cards) {
                                const panel = '#panel-' + ['south', 'east', 'north', 'west'][local];
                                await Promise.all(cards.map(id => visible(other, panel + ' .last-cards [data-card="' + id + '"]')));
                            } else {
                                await visible(other, '#panel-' + local + ' .room-last-discard[data-tile-played="' + tile + '"]');
                            }
                        }));
                    }
                    if (!paced) paced = await gf.evaluate(() => window.sawPacedDiscard);
                }
                assert.equal(played.size, 2, slug);
                assert.ok(paced, slug + ' presents successive discards separately');
                if (slug.startsWith('mahjong')) await checkMahjongLabelWithMelds(gf);
            }
            await settle(base, code, [host, guest], slug);
            if (slug === 'gongzhu' && h.botPlay !== 'builtin') {
                const folder = path.join(data, slug);
                const [month] = await fs.readdir(folder);
                const saved = await Promise.all((await fs.readdir(path.join(folder, month))).map(async file =>
                    JSON.parse(await fs.readFile(path.join(folder, month, file), 'utf8'))));
                const record = saved.find(r => r.session === code && r.status === 'finished');
                const moves = record.tricks.flat().filter(p => record.players[p.seat].ai);
                assert.ok(record.model && moves.length && moves.every(p => p.bot === 'normal'));
            }
            if (slug === 'splendor') {
                host.once('dialog', d => d.accept());
                await hf.click('.table-menu summary');
                await hf.click('#endRoom');
                await guest.waitForFunction(() => document.getElementById('roomPanel')?.textContent.includes('房間已關閉'));
                assert.ok(await guest.$eval('.masthead', el => !!el.getClientRects().length));
            }
            console.log(slug + ' verified on both native tables');
        }

        await host.goto(base + '/splendor');
        await host.select('#tableSize', '2');
        await clickNavigate(host, '#createRoom button');
        await visible(host, '.dev-card');
        assert.equal(await host.evaluate(() => game.state.players.length), 2);
        await guest.goto(base);
        await clickNavigate(guest, '.solo-link[href="/splendor?solo=1"]');
        await visible(guest, '.dev-card');
        assert.equal(await guest.evaluate(() => game.state.players.length), 4);
        await guest.goto(base + '/balatro');
        assert.equal(await guest.$('#roomCard'), null);
        const card = await visible(guest, '#hand button');
        const id = await card.evaluate(el => el.dataset.card);
        await card.click();
        await (await visible(guest, '#playButton:enabled')).click();
        await guest.waitForFunction(id => !document.querySelector('#hand [data-card="' + id + '"]')
            && Number(document.getElementById('score').textContent) > 0 && document.getElementById('notice').innerText, {}, id);
        assert.deepEqual(errors, []);
        console.log('Verified public plays, reconnect and settlement on nine multiplayer tables, plus a scored Balatro hand.');
        await Promise.all(contexts.map(context => context.close()));
        await checkSeatLayouts(base, browser);
    } finally {
        if (browser) await browser.close();
        server.kill();
        await fs.rm(data, {recursive: true, force: true});
    }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
