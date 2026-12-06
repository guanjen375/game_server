'use strict';
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {mkdtemp, rm, readdir, readFile} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {createInterface} = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');

async function ready(page) {
    const element = await page.waitForSelector('#roomTableFrame.ready');
    const frame = await element.contentFrame();
    await frame.waitForFunction(() => window.game?.view);
    return frame;
}

async function settle(frames) {
    for (let n = 0; n < 100; n++) {
        if (await frames[0].evaluate(() => game.view.over)) return;
        for (const frame of frames) {
            // Exercise the card, target and secret-choice buttons from this player's own view.
            const decision = await frame.evaluate(() => {
                const view = game.view;
                if (!view.options.length) return null;
                const move = CriminalDance.botMove(view);
                const card = [...document.querySelectorAll('#hand button')].find(b => b.dataset.card === move.card);
                card.click();
                const action = [...document.querySelectorAll('#actions button')].find(b =>
                    move.target == null || b.dataset.target === String(move.target));
                if (!action) throw Error('找不到出牌按鈕');
                action.click();
                return view.decision;
            });
            if (decision !== null) await frame.waitForFunction(old => game.view.decision !== old, {}, decision);
        }
        if (frames.length === 1) await frames[0].waitForFunction(() => game.view.over || game.view.options.length);
    }
    throw Error('未能結算');
}

async function run() {
    const folder = await mkdtemp(path.join(tmpdir(), 'criminal-dance-check-'));
    const py = [
        'from pathlib import Path', 'import sys', 'from open_server import GameServer, GameHandler',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as s:',
        '    s.data_dir = Path(sys.argv[1])', '    print(s.server_port, flush=True)', '    s.serve_forever()'
    ].join('\n');
    const server = spawn('python3', ['-u', '-c', py, folder], {cwd: path.join(__dirname, '..'), stdio: ['ignore', 'pipe', 'inherit']});
    let browser;
    try {
        const port = (await createInterface({input: server.stdout})[Symbol.asyncIterator]().next()).value;
        const base = 'http://127.0.0.1:' + port;
        browser = await puppeteer.launch({headless: true, executablePath: process.env.GAME_CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage']});
        const host = await browser.newPage(), visitor = await (await browser.createBrowserContext()).newPage();
        const errors = [];
        for (const page of [host, visitor]) {
            page.on('pageerror', e => errors.push(e.message));
            page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
        }
        await host.setViewport({width: 1280, height: 820});
        await visitor.setViewport({width: 360, height: 780, isMobile: true, hasTouch: true});
        await host.goto(base);
        await host.click('a[href="/criminal-dance"]');
        await host.waitForSelector('#createRoom button');
        await host.click('#createRoom button');
        await host.waitForFunction(() => window.game?.view);
        assert.deepEqual(await host.evaluate(() => game.view.players.map(p => p.ai)), [false, true, true, true]);
        await host.click('#rulesBtn');
        assert.equal(await host.$$eval('#dialogContent dt', els => els.length), 11);
        await host.click('#caseDialog .close-button');
        await host.click('#cluesBtn');
        assert.equal(await host.$eval('#dialogTitle', e => e.textContent), '我的線索簿');
        await host.click('#caseDialog .close-button');
        if (process.env.DANCE_SCREENSHOT_DIR) await host.screenshot({path: path.join(process.env.DANCE_SCREENSHOT_DIR, 'table.png')});
        await settle([host]);
        await host.waitForSelector('#nextBtn', {visible: true});
        const totals = await host.evaluate(() => game.view.result.scores);
        await host.click('#nextBtn');
        assert.deepEqual(await host.evaluate(() => game.match.startScores), totals);

        await host.goto(base + '/犯人在跳舞');
        await host.select('#humanCount', '4');
        await host.click('#createRoom button');
        await host.waitForSelector('#startRoom');
        const room = host.url();
        await visitor.goto(room);
        await visitor.click('#joinRoom');
        await host.waitForFunction(() => document.querySelectorAll('.roster [data-slot]').length === 2);
        assert.equal(await host.$eval('#startRoom', e => e.disabled), false);
        await host.click('#startRoom');
        const a = await ready(host);
        let b = await ready(visitor);
        assert.deepEqual(await a.evaluate(() => game.view.players.map(p => p.ai)), [false, false, true, true]);
        assert.deepEqual(await b.evaluate(() => [game.view.seat, game.match]), [1, null]);
        assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (process.env.DANCE_SCREENSHOT_DIR) await visitor.screenshot({path: path.join(process.env.DANCE_SCREENSHOT_DIR, 'mobile.png')});
        const before = await b.evaluate(() => game.view);
        await visitor.reload();
        b = await ready(visitor);
        assert.deepEqual(await b.evaluate(() => game.view), before);
        await settle([a, b]);
        await b.waitForFunction(() => game.view.over);
        assert.ok(await b.$eval('#nextBtn', e => e.hidden));
        const scores = await a.evaluate(() => game.view.result.scores);
        assert.deepEqual(await b.evaluate(() => game.view.result.scores), scores);
        await a.click('#nextBtn');
        await b.waitForFunction(() => game.view.round === 2);
        const dir = path.join(folder, 'criminal-dance');
        const month = (await readdir(dir)).find(d => /^\d{4}-\d{2}$/.test(d));
        const names = (await readdir(path.join(dir, month))).filter(n => n.endsWith('.json'));
        const records = await Promise.all(names.map(n => readFile(path.join(dir, month, n), 'utf8').then(JSON.parse)));
        for (const bots of [2, 3]) assert.ok(records.some(r =>
            r.status === 'finished' && Object.values(r.players).filter(p => p.ai).length === bots));
        assert.deepEqual(errors, []);
        console.log('Solo, two-human room with automatic fill, refresh, scoring, next deals, private views and saved records OK.');
    } finally {
        await browser?.close();
        server.kill();
        await rm(folder, {recursive: true, force: true});
    }
}
run().catch(err => { console.error(err); process.exitCode = 1; });
