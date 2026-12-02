'use strict';
// Uses the real lobby, policy file and record endpoint with a temporary data directory.
// GAME_PUPPETEER and GAME_CHROME may point to an existing Puppeteer and Chrome installation.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const S = require('../games/assets/splendor.js');

async function newTable(page, count) {
    await page.click('.table-menu summary');
    await page.click('#newBtn');
    await page.select('#playerCount', String(count));
    await page.click('#startBtn');
    assert.equal(await page.$$eval('#seats button', nodes => nodes.length), count);
    assert.equal(await page.$$eval('#nobles button', nodes => nodes.length), count + 1);
    assert.equal(await page.$$eval('.dev-card', nodes => nodes.length), 12);
}

async function useAction(page, a) {
    switch (a.type) {
    case 'take':
        for (const c of a.colors) await page.click('[data-gem="' + c + '"]');
        await page.click('#takeBtn');
        break;
    case 'buy':
    case 'reserve':
        await page.click('[data-card="' + a.card + '"]');
        await page.click(a.type === 'buy' ? '#buyBtn' : '#reserveBtn');
        break;
    case 'blind':
        await page.click('[data-deck="' + a.tier + '"]');
        await page.click('#reserveBtn');
        break;
    case 'discard':
        await page.click('[data-gem="' + a.color + '"]');
        break;
    case 'noble':
        await page.click('#nobleDialog [data-visit="' + a.noble + '"]');
        break;
    case 'pass':
        await page.click('#passBtn');
        break;
    default: assert.fail('Unknown action ' + a.type);
    }
}

async function layouts(page) {
    const sizes = [[2560,1440], [1920,1080], [1720,812], [1536,864], [1366,768], [1280,720],
        [1100,800], [1024,768], [844,390], [768,1024], [640,760], [390,844], [320,568]];
    for (const [width, height] of sizes) {
        await page.setViewport({width, height, deviceScaleFactor: 1});
        const issue = await page.evaluate(() => {
            if (document.documentElement.scrollWidth > innerWidth) return 'horizontal scrolling';
            const blocks = [...document.querySelectorAll('.sp-layout > section, .table-header')].map(el => el.getBoundingClientRect());
            for (const [i, a] of blocks.entries()) {
                if (a.left < -.5 || a.right > innerWidth + .5) return 'panel outside viewport';
                for (const b of blocks.slice(i + 1)) {
                    if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) return 'overlapping panels';
                }
            }
            if (innerWidth >= 1280) {
                const market = document.querySelector('#market').getBoundingClientRect();
                const seats = document.querySelector('#seats').getBoundingClientRect();
                if (seats.right - market.left < innerWidth * .90) return 'desktop table leaves wide side gutters';
                if (market.bottom < innerHeight * .90 || document.documentElement.scrollHeight > innerHeight + 1) return 'desktop table does not fit the window height';
            }
            for (const card of document.querySelectorAll('.dev-card')) {
                const {width: w, height: h, right, bottom} = card.getBoundingClientRect();
                if (w < 44 || h < 44) return 'card too small';
                if (card.querySelector('.card-scene').getBoundingClientRect().height < 35) return 'card art collapsed';
                const costs = card.querySelectorAll('.prices .counter');
                for (const cost of costs) {
                    const r = cost.getBoundingClientRect();
                    if (r.bottom > bottom + .5 || r.right > right + .5) return 'price clipped';
                }
                if (innerWidth >= 1600 && (w < innerWidth * .14 || parseFloat(getComputedStyle(costs[0]).fontSize) < 16)) return 'wide-screen cards or prices too small';
            }
            return null;
        });
        assert.equal(issue, null, width + ' × ' + height + ' ' + issue);
        if (process.env.SPLENDOR_SCREENSHOTS && [1920, 1720, 1366, 390].includes(width)) {
            await page.screenshot({path: path.join(process.env.SPLENDOR_SCREENSHOTS, 'splendor-' + width + '.png'), fullPage: true});
        }
    }
    await page.setViewport({width: 1720, height: 812, deviceScaleFactor: 1});
}

async function cornerCases(page) {
    await page.evaluate(() => game.start(4, 584));
    for (let i = 0; i < 3; i++) {
        await useAction(page, {type: 'blind', tier: 2});
        await page.waitForFunction(() => game.isHuman);
    }
    await page.click('#hintBtn');
    assert.equal(await page.$$eval('#reserved button', nodes => nodes.length), 3);
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
        'the 1720 × 812 table should fit with three reserved cards and the coach open');
    await page.evaluate(() => {
        game.start(3, 15);
        const s = game.state;
        s.market[0][0] = 0;
        s.players[0].tokens = [0, 0, 0, 2, 1, 1];
        s.players[0].tokens.forEach((n, c) => { s.bank[c] -= n; });
        game.render();
    });
    await page.click('[data-card="0"]');
    await page.click('#cardDetail details summary');
    await page.click('[data-pay="3"][data-change="-1"]');
    await page.click('#buyBtn');
    assert.deepEqual(await page.evaluate(() => game.state.log[0].payment), [0,0,0,1,1,1]);

    await page.evaluate(() => {
        game.start(3, 2);
        const s = game.state;
        s.players[0].tokens = [2, 2, 2, 2, 1, 1];
        s.players[0].tokens.forEach((n, c) => { s.bank[c] -= n; });
        s.players[0].bonuses = [4, 4, 4, 0, 0];
        s.nobles = [0, 1, 2];
        game.render();
    });
    await useAction(page, {type: 'blind', tier: 2});
    assert.equal(await page.$eval('#bankTitle', el => el.textContent), '退回寶石');
    await page.click('[data-gem="5"]');
    await page.waitForSelector('#nobleDialog[open]');
    assert.equal(await page.$$eval('#nobleDialog [data-visit]', nodes => nodes.length), 2);
    await page.click('#nobleDialog [data-visit="1"]');
    assert.deepEqual(await page.evaluate(() => game.state.players[0].nobles), [1]);
    await page.evaluate(() => {
        game.start(2, 8);
        game.commit(42);
        game.commit(44);
    }); // two public reserve actions, both card identities are private
    await page.click('[data-seat="1"]');
    assert.match(await page.$eval('#seatDetail', el => el.textContent), /盲抽牌/);
    await page.keyboard.press('Escape');
    await page.click('#lastMove');
    assert.equal(await page.$$eval('#recordList .log-line', nodes => nodes.length), 2);
    assert.match(await page.$eval('#recordList', el => el.textContent), /盲抽預留/);
    await page.keyboard.press('Escape');
}

async function finishTable(page, count) {
    await newTable(page, count);
    if (count === 2) await page.waitForFunction(() => Boolean(game.policy));
    const seed = await page.evaluate(() => game.state.seed);
    for (let i = 0; i < 220; i++) {
        await page.waitForFunction(() => game.isHuman || game.state.phase === 'over', {polling: 15, timeout: 3500});
        const a = await page.evaluate(() => Splendor.chooseMove(game.state));
        if (!a) break;
        const length = await page.evaluate(() => game.state.log.length);
        await useAction(page, a);
        assert.ok(await page.evaluate(before => game.state.log.length > before, length), 'click must commit ' + JSON.stringify(a));
    }
    await page.waitForSelector('#scoreDialog[open]');
    assert.equal(await page.$eval('#scoreTitle', el => el.textContent), '本局結算');
    assert.match(await page.$eval('#scores .winner-text', el => el.textContent), /獲勝/);
    const result = await page.evaluate(() => game.getRecord().result);
    assert.ok(Math.max(...result.points) >= 15);
    assert.equal(result.turns % count, 0);
    await page.click('#scoreDialog .modal-foot [data-close]');
    return {seed, count, result};
}

async function run() {
    const root = path.resolve(__dirname, '..');
    const data = await fs.mkdtemp(path.join(os.tmpdir(), 'splendor-browser-'));
    const server = spawn('python3', ['-u', '-c', [
        'from pathlib import Path', 'import sys', 'from open_server import GameHandler, GameServer',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as server:',
        '    server.data_dir = Path(sys.argv[1])', '    print(server.server_port, flush=True)', '    server.serve_forever()'
    ].join('\n'), data], {cwd: root, stdio: ['ignore', 'pipe', 'inherit']});
    let browser;
    try {
        const lines = createInterface({input: server.stdout});
        const {value: port} = await lines[Symbol.asyncIterator]().next();
        lines.close();
        assert.ok(Number(port) > 0, 'temporary game server did not start');
        const base = 'http://127.0.0.1:' + Number(port);
        const alias = await fetch(base + '/' + encodeURIComponent('璀璨寶石') + '/?solo=1');
        assert.ok(alias.ok);
        assert.match(await alias.text(), /src="\/assets\/splendor-table.js"/);
        const bin = await fetch(base + '/assets/splendor-policy.bin');
        assert.equal(bin.headers.get('content-type'), 'application/octet-stream');
        assert.equal((await bin.arrayBuffer()).byteLength, 1757492);
        browser = await puppeteer.launch({headless: true, executablePath: process.env.GAME_CHROME,
            args: ['--no-sandbox', '--disable-setuid-sandbox']});
        const page = await browser.newPage(), errors = [];
        page.on('pageerror', err => errors.push(String(err)));
        page.on('response', res => { if (res.url().includes('/assets/') && res.status() >= 400) errors.push(res.url()); });
        await page.evaluateOnNewDocument(() => {
            localStorage.setItem('game-lobby-theme', 'paper');
            let seed = 419;
            Math.random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
            const original = window.setTimeout;
            window.setTimeout = (fn, ms, ...args) => original(fn, ms === 580 ? 8 : ms, ...args);
        });
        await page.goto(base);
        const link = '.game-card[href="/splendor"]';
        assert.deepEqual(await page.$$eval('.filters a', links => links.map(el => el.textContent)), ['全部', '最愛']);
        const star = '.favorite-toggle[aria-label="收藏《璀璨寶石》"]';
        await page.click(star);
        await page.waitForSelector(star + '[aria-pressed="true"]');
        await Promise.all([page.waitForNavigation(), page.click('[data-filter="favorites"]')]);
        assert.equal(await page.$$eval('.game-card', nodes => nodes.length), 1);
        await page.focus(star);
        await page.keyboard.press('Enter');
        await page.waitForSelector('#favorites-empty:not([hidden])');
        assert.equal(await page.$eval('#game-count', el => el.textContent), '0 款遊戲');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.filter), 'all');
        await Promise.all([page.waitForNavigation(), page.click('[data-filter="all"]')]);
        assert.equal(await page.$eval(star, el => el.getAttribute('aria-pressed')), 'false');
        await Promise.all([page.waitForNavigation(), page.click(link)]);
        await Promise.all([page.waitForNavigation(), page.click('#createRoom button')]);
        await page.waitForSelector('#startRoom:not(:disabled)');
        await Promise.all([page.waitForNavigation(), page.click('#startRoom')]);
        await page.waitForSelector('.dev-card');
        await page.evaluate(() => document.fonts.ready);
        await layouts(page);
        await page.focus('#rulesBtn');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#rulesDialog[open]');
        assert.match(await page.$eval('#rulesDialog', el => el.textContent), /同分/);
        await page.keyboard.press('Escape');
        await page.focus('[data-key-cell="1"]');
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.keyCell), '6');
        await page.keyboard.press('Enter');
        await page.waitForSelector('#cardDialog[open]');
        await page.keyboard.press('Escape');
        await page.keyboard.press('h');
        assert.match(await page.$eval('#coach', el => el.textContent), /教練建議/);
        const hint = await page.evaluate(() => game.advice);
        if (hint.type === 'take') await page.click('#takeBtn');
        else await useAction(page, hint);
        assert.equal(await page.evaluate(() => game.state.log[0].hint), true);
        await newTable(page, 3);
        await cornerCases(page);
        const complete = [];
        for (const count of [2, 3, 4]) complete.push(await finishTable(page, count));
        await page.waitForFunction(() => !Object.keys(localStorage).some(k => k.startsWith('game_record:splendor:')));
        const records = [];
        const folder = path.join(data, 'splendor');
        for (const month of await fs.readdir(folder)) for (const file of await fs.readdir(path.join(folder, month))) {
            records.push(JSON.parse(await fs.readFile(path.join(folder, month, file), 'utf8')));
        }
        for (const {seed, count, result} of complete) {
            const saved = records.find(r => r.status === 'finished' && r.seed === seed && r.players.length === count);
            assert.ok(saved, 'server must persist the completed match');
            if (count === 2) assert.ok(saved.actions.some(a => a.seat === 1 && a.bot === 'domdomegg/splendor'));
            const replay = S.createGame(count, seed);
            for (const a of saved.actions) assert.ok(S.play(replay, a.index, a.payment));
            assert.deepEqual(S.winners(replay), result.winners);
            assert.deepEqual(replay.players.map(p => p.points), result.points);
            assert.deepEqual(saved.result, result);
            console.log(count + ' players, ' + result.turns + ' turns, scores ' + result.points.join(' / ') + ', saved and replayed');
        }
        assert.deepEqual(errors, []);
    } finally {
        try { if (browser) await browser.close(); }
        finally { server.kill(); await fs.rm(data, {recursive: true, force: true}); }
    }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
