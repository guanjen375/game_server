'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const os = require('node:os'),
    path = require('node:path');
const { createInterface } = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const root = path.resolve(__dirname, '..');
const temp = () => mkdtemp(path.join(os.tmpdir(), 'sanguosha-ol-check-'));

async function draft(frame, hero, role, faction) {
    await frame.waitForSelector('[data-role="' + role + '"]:enabled');
    await frame.click('[data-role="' + role + '"]');
    await frame.type('#search', hero);
    await frame.click('[data-hero="' + hero + '"]');
    if (faction) await frame.select('#faction', faction);
    await frame.click('#confirmDraft');
}
async function clickable(frame, text) {
    await frame.waitForFunction(
        (t) => [...document.querySelectorAll('#actions button')].some((b) => b.textContent === t),
        {},
        text
    );
    await frame.evaluate(
        (t) => [...document.querySelectorAll('#actions button')].find((b) => b.textContent === t).click(),
        text
    );
}
async function checkRoster(page, base) {
    await page.goto(base + '/sanguosha-ol?solo=1&hero=224');
    await page.waitForFunction(() => document.querySelectorAll('#generals button').length === 591);
    assert.match(await page.$eval('#heroHealth', (el) => el.textContent), /4 \/ 7/);
    await page.type('#search', '龍魂');
    assert.ok(await page.$('[data-hero="神趙雲"]'));
    await page.click('#confirmDraft');
    await page.waitForSelector('#seats .ol-seat');
    const frame = page.frames().find((f) => f.url().endsWith('/noname/frame.html'));
    assert.ok(frame);
    const result = await frame.evaluate(async () => {
        const editions = await OlEngine.ready;
        const { ui } = await import('/assets/noname/noname.js');
        const errors = [];
        for (const [id, name, , max, start] of Object.values(SanguoshaOlRoster).flat()) {
            const [code, ...keys] = editions[id];
            const p = ui.create.player();
            p.isZhu = true;
            p.identity = 'zhu';
            p.init(code);
            const skills = p.getSkills(true, false, false).concat(p.hiddenSkills);
            if (
                (p.storage.rawHp ?? p.hp) !== (start || max) ||
                (p.storage.rawMaxHp ?? p.maxHp) !== max ||
                !keys.every((k) => skills.includes(k))
            )
                errors.push(name);
            p.uninit();
            p.remove();
        }
        return { errors, count: Object.keys(editions).length, player: OlEngine.view(0).players[0] };
    });
    assert.deepEqual(result.errors, []);
    assert.equal(result.count, 591);
    assert.deepEqual(
        [result.player.name, result.player.hp, result.player.max, result.player.faction],
        ['神甘寧', 4, 7, '魏']
    );
    console.log('591 editions initialize with their actual skills, printed health and concealed health');
}
async function checkFullGame(page, base) {
    await page.goto(base + '/assets/noname/frame.html');
    await page.evaluate(async () => {
        await OlEngine.ready;
        const { game, lib, _status } = await import('/assets/noname/noname.js');
        // Skip presentation delays so that a complete real-AI game can run in the browser check.
        lib.config.duration = 1;
        _status.auto = true;
        game.delay = game.delayx = game.delayex = () => {};
        game.asyncDelay = game.asyncDelayx = () => Promise.resolve();
        await OlEngine.start(
            [634, 207, 659, 769].map((id, i) => ({
                id,
                role: ['主公', '忠臣', '反賊', '反賊'][i],
                bot: true
            }))
        );
    });
    await page.waitForFunction(() => OlEngine.status().over, { timeout: 90000 });
    const record = await page.evaluate(() => OlEngine.record());
    assert.ok(['主忠', '反賊'].includes(record.winner));
    assert.ok(record.events.some((e) => e.kind === 'card' && e.targets.length && e.text.includes('使用了')));
    assert.equal(record.events.filter((e) => e.kind === 'victory').length, 1);
    console.log('Full OL BOT game finished with targets in its battle report');
}
async function checkRoom(a, b, base) {
    await a.goto(base + '/sanguosha-ol');
    await a.select('#humanCount', '2');
    await Promise.all([a.waitForNavigation(), a.click('#createRoom button')]);
    await b.goto(a.url());
    await b.waitForSelector('#joinRoom:enabled');
    await b.click('#joinRoom');
    await a.waitForSelector('#startRoom:enabled');
    await a.click('#startRoom');
    const frames = await Promise.all(
        [a, b].map(async (pg) => (await pg.waitForSelector('#roomTableFrame.ready')).contentFrame())
    );
    const [host, guest] = frames;
    await draft(host, '神甘寧', '主公', '吳');
    await guest.waitForFunction(() => document.querySelector('#draftSeats').textContent.includes('主公'));
    await draft(guest, '張飛', '反賊');
    await host.waitForSelector('#screen:not([hidden])[src]');
    await guest.waitForSelector('#waiting:not([hidden])');
    assert.equal(await guest.$('#screen[src]'), null);
    assert.equal(await guest.$('#actions button'), null);
    assert.match(await host.$eval('#seats', (el) => el.innerText), /神甘寧 · 主公\n體力 4\/7/);
    await b.reload();
    const rejoined = await (await b.waitForSelector('#roomTableFrame.ready')).contentFrame();
    await rejoined.waitForSelector('#waiting:not([hidden])');
    assert.equal(await rejoined.$('#screen[src]'), null);
    await clickable(host, '结束回合');
    await clickable(host, 'AI代选');
    await clickable(host, '確定');
    await rejoined.waitForSelector('#screen:not([hidden])[src]');
    await host.waitForSelector('#waiting:not([hidden])');
    assert.equal(await host.$('#screen[src]'), null);
    assert.match(await rejoined.$eval('#hand', (el) => el.textContent), /【/);
    console.log('Two humans and two BOTs, god faction, lord health, private turns and reconnect');
    a.once('dialog', (d) => d.accept());
    await a.evaluate(() => window.roomTable.close());
}
(async () => {
    const dir = await temp(),
        seed = path.join(dir, 'seed.cjs');
    await writeFile(seed, 'Math.random=()=>0;');
    const py = [
        'from pathlib import Path',
        'import sys',
        'from open_server import GameServer, GameHandler',
        'GameHandler.log_message=lambda *args: None',
        'with GameServer(("127.0.0.1",0),GameHandler) as server:',
        '    server.data_dir=Path(sys.argv[1])',
        '    print(server.server_port,flush=True)',
        '    server.serve_forever()'
    ].join('\n');
    const srv = spawn('python3', ['-u', '-c', py, dir], {
        cwd: root,
        env: { ...process.env, NODE_OPTIONS: '--require=' + seed },
        stdio: ['ignore', 'pipe', 'inherit']
    });
    let browser;
    try {
        const lines = createInterface({ input: srv.stdout });
        const [port] = await require('node:events').once(lines, 'line');
        const base = 'http://127.0.0.1:' + port;
        browser = await puppeteer.launch({
            executablePath: process.env.GAME_CHROME,
            args: ['--disable-dev-shm-usage']
        });
        const [a, b] = await Promise.all(
            [1, 2].map(async () => (await browser.createBrowserContext()).newPage())
        );
        const errors = [];
        [a, b].forEach((pg) => pg.on('pageerror', (e) => errors.push(String(e))));
        await checkRoster(a, base);
        await checkFullGame(a, base);
        await checkRoom(a, b, base);
        assert.deepEqual(errors, []);
    } finally {
        await browser?.close();
        srv.kill();
        await rm(dir, { recursive: true, force: true });
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
