'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {mkdtemp, rm, readdir, readFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const {Match} = require('../games/assets/love-letter.js');

async function ready(page) {
    const frame = await (await page.waitForSelector('#roomTableFrame.ready')).contentFrame();
    await frame.waitForFunction(() => window.game?.view);
    return frame;
}

async function play(frames) {
    // The active seat plays through the same buttons used by a human. Synchronize
    // on action numbers because other clients may still be receiving the last move.
    let previous = -1;
    for (;;) {
        await frames[0].waitForFunction(t => game.view.turnNo > t, {}, previous);
        const {actor, turnNo, over} = await frames[0].evaluate(() => game.view);
        if (over) break;
        if (frames.length > 1) assert.ok(await frames[0].evaluate(() =>
            !('review' in game.view) && !document.querySelector('#timeline .card-path')));
        previous = turnNo;
        const frame = frames[actor];
        if (!frame) continue; // Solo BOTs animate one turn at a time.
        await frame.waitForFunction(t => game.view.turnNo === t && game.view.options.length, {}, turnNo);
        const move = await frame.evaluate(() => MoonLetters.botMove(game.view));
        await frame.click('[data-card="' + move.card + '"]');
        if (move.target !== undefined) await frame.click('[data-target="' + move.target + '"]');
        if (move.guess !== undefined) await frame.click('[data-guess="' + move.guess + '"]');
        await frame.click('#sendBtn');
    }
    await Promise.all(frames.map(f => f.waitForFunction(() => game.view.over)));
    for (const [i, frame] of frames.entries()) {
        assert.equal(await frame.$eval('#nextBtn', b => b.hidden), i !== 0);
        assert.equal(await frame.$$eval('#scoreList tr', list => list.length), 4);
        assert.ok(await frame.evaluate(() => {
            const v = game.view;
            return v.review.length === v.turnNo &&
                document.querySelector('#scoreList .won').dataset.seat === String(v.result.winner) &&
                [...document.querySelectorAll('#timeline .entry')].every((el, n) =>
                    Number(el.dataset.turn) === n + 1 && el.querySelectorAll('.card-path span').length === 4);
        }));
        assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await frames[0].click('#historyModes [data-mode="live"]');
    assert.ok(await frames[0].evaluate(() => Number(document.querySelector('#timeline li').dataset.turn) === game.view.turnNo
        && !document.querySelector('#timeline .card-path')));
    await frames[0].click('#historyModes [data-mode="review"]');
    assert.equal(await frames[0].$eval('#timeline li', node => node.dataset.turn), '1');
    const result = await frames[0].evaluate(() => game.view.result);
    await frames[0].click('#nextBtn');
    for (const frame of frames) {
        await frame.waitForFunction(() => game.view.round === 2);
        assert.deepEqual(await frame.evaluate(() => game.view.players.map(p => p.wins)), result.wins);
        assert.equal(await frame.evaluate(() => game.view.first), result.winner);
        assert.ok(await frame.evaluate(() => !document.getElementById('previousBtn').hidden));
    }
}

async function checkIntelligence(page) {
    await page.evaluate(() => {
        clearTimeout(game.timer);
        const ps = game.view.players, $ = s => document.querySelector(s);
        function expect(expr, message) { if (!expr) throw Error(message); }
        function ui(m, seat) { game.render(m.view(seat)); }
        function play(m, [card, target, guess]) {
            expect(m.move(m.actor, {card, target, guess}), 'bad fixture');
        }
        const m = new MoonLetters.Match(ps, {seed: 25});
        for (const move of [[2,3], [7,3], [4,1]]) play(m, move);
        ui(m, 1);
        expect($('#timeline .private').textContent.includes('低 4 點'), 'loser sees the exact margin');
        ui(m, 0);
        expect(!$('#timeline .private'), 'other seat cannot read a duel or draw');
        for (const move of [[1,3,5], [1,3,8], [5,2]]) play(m, move);
        ui(m, 0);
        const seat = $('#seats [data-seat="2"]');
        expect(seat.querySelector('.face') && seat.querySelector('.back'), 'one known card and a new draw');
        expect(seat.textContent.includes('第 6 手與你換牌'), 'source shown beside seat');
        expect($('#timeline .private').textContent.includes('交出 2 占星師'), 'exchange sent');
        expect($('#timeline .private').textContent.includes('收到 6 賭徒'), 'exchange received');
        expect($('#deckAlert').dataset.left === '3' && !$('#deckAlert').hidden, 'three cards warning');
        ui(m, 1);
        expect(!$('#seats [data-seat="2"] .face'), 'no exchange leak to eliminated player');
        play(m, [7,0]);
        ui(m, 0);
        expect($('#timeline .private').textContent.includes('補抽到 1 追影人'), 'private replacement');
        expect($('#deckAlert').dataset.left === '1' && !$('#deckAlert').hidden, 'one card warning');
        ui(m, 2);
        expect(!$('#timeline li:first-child .private'), 'attacker cannot see replacement');
        expect($('#seats [data-seat="0"] .stale').textContent.includes('曾持有 6 賭徒'), 'replaced card is history');
        play(m, [1,2,2]);
        ui(m, 0);
        expect($('#resultTitle').textContent.includes('只剩一人'), 'survivor reason');
        expect($('#scoreList [data-seat="1"]').textContent.includes('第 3 手出局'), 'elimination turn');
        expect($('#timeline [data-turn="7"]').textContent.includes('補抽到 1 追影人'), 'post-game review');
        for (const [seed, moves, expected] of [
            [555, [[3],[3],[2,1],[1,0,8],[1,1,4],[5,2],[1,3,2],[1,1,6],[5,2],[7,1]], '14 點、BOT 3 12 點'],
            [1014, [[1,3,1],[8],[7,0],[7,1],[1,0,1],[2,1],[2,1],[5,3],[1,0,5]], '最早行動'],
            [2, [[3],[2,2],[1,1,8],[3],[5,2],[4,0],[7,2],[2,2],[1,3,7],[7,2]], '8 星后']
        ]) {
            const match = new MoonLetters.Match(ps, {seed});
            for (const move of moves) {
                ui(match, 0);
                expect($('#deckAlert').hidden === (match.remaining >= 4), 'deck warning visibility');
                expect(+$('#deckAlert').dataset.left === match.remaining, 'current count in warning');
                play(match, move);
            }
            ui(match, 0);
            expect($('#resultInfo').textContent.includes(expected), 'missing reason ' + expected);
        }
    });
}

// Show a fixed hand without submitting anything to the recorder.
async function checkQueen(page) {
    await page.evaluate(() => {
        clearTimeout(game.timer);
        game.render(new MoonLetters.Match(game.view.players, {first: 0, seed: 41}).view(0));
    });
    await page.click('[data-card="8"]');
    assert.equal(await page.$eval('#sendBtn', b => b.textContent), '確認出局');
    await page.click('[data-card="7"]');
    assert.equal(await page.$$eval('[data-target]', buttons => buttons.length), 4);
    await page.click('[data-target="0"]');
    assert.equal(await page.$eval('#sendBtn', b => b.textContent), '確認出局');
    await page.click('[data-target="1"]');
    assert.equal(await page.$eval('#sendBtn', b => b.textContent), '打出薔薇夫人');
}

async function run() {
    const data = await mkdtemp(path.join(tmpdir(), 'moon-letters-'));
    const server = spawn('python3', ['-u', '-c', [
        'import sys', 'from pathlib import Path', 'from open_server import GameServer, GameHandler',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as s:',
        '    s.data_dir = Path(sys.argv[1])', '    print(s.server_port, flush=True)', '    s.serve_forever()'
    ].join('\n'), data], {cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit']});
    let browser;
    try {
        const port = (await createInterface({input: server.stdout})[Symbol.asyncIterator]().next()).value;
        const base = 'http://127.0.0.1:' + port;
        browser = await puppeteer.launch({headless: true, executablePath: process.env.GAME_CHROME,
            args: ['--no-sandbox', '--disable-dev-shm-usage']});
        const errors = [];
        for (let n = 1; n <= 4; n++) {
            const pages = [];
            for (let i = 0; i < n; i++) {
                const page = await (await browser.createBrowserContext()).newPage();
                page.on('pageerror', e => errors.push(e.message));
                page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
                await page.setViewport(i % 2 ? {width: 360, height: 780, isMobile: true, hasTouch: true} :
                    {width: 1280, height: 820});
                pages.push(page);
            }
            const [host, guest] = pages;
            if (n === 1) {
                await host.goto(base);
                await host.click('a[href="/love-letter"]');
            } else await host.goto(base + '/情書');
            await host.waitForSelector('#humanCount');
            assert.deepEqual(await host.$$eval('#humanCount option', items => items.map(o => o.value)), ['1', '2', '3', '4']);
            await host.select('#humanCount', n === 2 ? '4' : String(n));
            await host.click('#createRoom button');
            let frames;
            if (n === 1) {
                await host.waitForFunction(() => window.game?.view);
                frames = [host];
            } else {
                await host.waitForSelector('#startRoom');
                for (const [j, page] of pages.slice(1).entries()) {
                    await page.goto(host.url());
                    await page.click('#joinRoom');
                    await host.waitForFunction(left => document.querySelectorAll('.roster [data-slot]').length === left, {}, 2 - j);
                }
                await host.click('#startRoom');
                frames = await Promise.all(pages.map(ready));
                const before = await frames[1].evaluate(() => game.view);
                await guest.reload();
                frames[1] = await ready(guest);
                assert.deepEqual(await frames[1].evaluate(() => game.view), before);
                assert.ok(await frames[1].evaluate(() => game.match === null && !('seed' in game.view)));
            }
            for (const [i, frame] of frames.entries()) {
                assert.deepEqual(await frame.evaluate(() => [game.view.seat, game.view.players.filter(p => p.ai).length]), [i, 4 - n]);
                assert.ok(await frame.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            }
            await host.bringToFront();
            await frames[0].click('#bookBtn');
            assert.equal(await frames[0].$$eval('#dialogContent tr td:first-of-type', cells => cells.length), 8);
            assert.equal(await frames[0].$$eval('#dialogContent tr td:first-of-type',
                cells => cells.reduce((n, cell) => n + Number(cell.textContent), 0)), 16);
            await frames[0].click('#closeBtn');
            await frames[0].click('#rulesBtn');
            assert.equal(await frames[0].$$eval('#dialogContent dt', items => items.length), 8);
            assert.doesNotMatch(await frames[0].$eval('#dialogContent', el => el.textContent), /月令|密匣/);
            await frames[0].click('#closeBtn');
            await play(frames);
            if (n === 1) {
                await checkQueen(host);
                await checkIntelligence(host);
            }
            console.log(n + ' human seats, settlement and next round OK');
            for (const page of pages) await page.browserContext().close();
        }
        const folder = path.join(data, 'love-letter');
        const seats = [];
        for (const month of await readdir(folder)) {
            if (!/^\d{4}-\d\d$/.test(month)) continue;
            for (const file of await readdir(path.join(folder, month))) {
                if (!file.endsWith('.json')) continue;
                const r = JSON.parse(await readFile(path.join(folder, month, file), 'utf8'));
                if (r.status !== 'finished') continue;
                assert.equal(r.rulesVersion, 2);
                assert.deepEqual(Match.replay(r).result, r.result);
                seats.push(Object.values(r.players).filter(p => !p.ai).length);
            }
        }
        assert.deepEqual(seats.sort(), [1, 2, 3, 4]);
        assert.deepEqual(errors, []);
        console.log('All saved deals replayed successfully.');
    } finally {
        await browser?.close();
        server.kill();
        await rm(data, {recursive: true, force: true});
    }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
