'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const os = require('node:os'),
    path = require('node:path');
const { createInterface } = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const { defaultBotHeroes } = require('../games/assets/sanguosha-ol-draft.js');
const root = path.resolve(__dirname, '..');
const temp = () => mkdtemp(path.join(os.tmpdir(), 'sanguosha-ol-check-'));
const visibleIds = (frame) => frame.$$eval('#generals [data-id]', (tiles) => tiles.map((t) => +t.dataset.id));
const contents = (frame, selector) => frame.$eval(selector, (el) => el.textContent);

async function search(frame, value) {
    const input = await frame.$('#search');
    await input.evaluate((el) => {
        el.focus();
        el.select();
    });
    if (value) await input.type(value);
    else await input.press('Backspace');
}

async function draft(frame, hero, role, faction) {
    await frame.waitForSelector('[data-role="' + role + '"]:enabled');
    await frame.click('[data-role="' + role + '"]');
    await search(frame, hero);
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
async function checkPicker(page, base) {
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await page.goto(base + '/sanguosha-ol?solo=1');
    await page.waitForSelector('#generals [data-id]');
    const starters = await visibleIds(page);
    assert.deepEqual(starters.slice(0, 8), [1, 5, 15, 17, 8, 12, 22, 23]);
    assert.equal(await contents(page, '#count'), '共 27 位');
    assert.deepEqual(await page.$$eval('#generals .ol-group', (els) => els.map((e) => e.textContent)), ['入門武將', 'BOT 允許武將']);
    await page.click('#botHeroes');
    const first = await visibleIds(page);
    await page.click('#nextPage');
    assert.deepEqual([...first, ...await visibleIds(page)], defaultBotHeroes);
    await search(page, '龙魂');
    assert.deepEqual(await visibleIds(page), []);
    await page.click('#allHeroes');
    await page.click('#toggleBotHero');
    assert.ok(await page.$('[data-id="207"] .ol-bot-badge'));
    await page.click('#botHeroes');
    await search(page, '龍魂');
    assert.deepEqual(await visibleIds(page), [207]);
    await page.click('#toggleBotHero');
    assert.deepEqual(await visibleIds(page), []);
    await page.click('#usualHeroes');
    await page.click('[data-role="反賊"]');
    const client = await page.createCDPSession();
    await page.focus('#search');
    await client.send('Input.imeSetComposition', { text: 'ㄓㄠ', selectionStart: 2, selectionEnd: 2 });
    assert.deepEqual(await visibleIds(page), starters);
    await client.send('Input.insertText', { text: '赵云' });
    assert.deepEqual(await visibleIds(page), [5, 108, 207, 302, 688]);
    assert.equal(await contents(page, '#heroName'), '趙雲');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'search');
    assert.ok(await page.$('[data-role="反賊"][aria-pressed="true"]'));
    await page.click('[data-id="207"]');
    await page.click('#favoriteHero');
    await search(page, '查無此將');
    assert.deepEqual(await visibleIds(page), []);
    assert.ok(await page.$('#noHeroes:not([hidden])'));
    assert.ok(await page.$('#confirmDraft:disabled'));
    await search(page, '');
    assert.deepEqual(await visibleIds(page), [207, ...defaultBotHeroes].slice(0, 24));
    assert.ok(await page.$('#usualHeroes[aria-pressed="true"]'));
    await page.reload();
    await page.waitForSelector('#favoriteHero[aria-pressed="true"]');
    assert.deepEqual(await visibleIds(page), [207, ...defaultBotHeroes].slice(0, 24));
    await page.click('#favoriteHero');
    assert.deepEqual(await visibleIds(page), starters);
    await search(page, '龙魂');
    assert.deepEqual(await visibleIds(page), [207]);
    await page.click('#favoriteHero');
    await page.click('#usualHeroes');
    await page.click('#allHeroes');
    assert.match(await contents(page, '#count'), /591/);
    const found = [];
    while (true) {
        const ids = await visibleIds(page);
        assert.ok(ids.length > 0 && ids.length <= 24);
        found.push(...ids);
        if (await page.$('#nextPage:disabled')) break;
        await page.click('#nextPage');
    }
    assert.equal(found.length, 591);
    assert.equal(new Set(found).size, 591);
    await page.select('#pack', '標準');
    assert.equal(await contents(page, '#pageNumber'), '1 / 2');
    await search(page, 'ＳＰ　赵云');
    assert.deepEqual(await visibleIds(page), []);
    await page.select('#pack', '');
    assert.deepEqual(await visibleIds(page), [108]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await client.detach();
    await page.setViewport({ width: 1100, height: 800 });
    console.log(
        'Mobile Chinese composition, simplified/traditional search, favorites and all 591 paginated editions'
    );
}
async function checkRoster(page, base) {
    await page.goto(base + '/sanguosha-ol?solo=1&hero=224');
    await page.waitForSelector('[data-id="224"][aria-pressed="true"]');
    assert.match(await page.$eval('#heroHealth', (el) => el.textContent), /4 \/ 7/);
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
    await page.goto(base + '/sanguosha-ol?solo=1');
    await page.waitForSelector('#generals [data-id]');
    assert.deepEqual(await visibleIds(page), [207, 224, ...defaultBotHeroes].slice(0, 24));
    assert.deepEqual(await page.$$eval('.ol-group', (els) => els.map((el) => el.textContent)), [
        '我的最愛',
        '最近出陣',
        'BOT 允許武將'
    ]);
    console.log('591 editions initialize with their actual skills, printed health and concealed health');
}
async function checkLonghun(page, base) {
    const setup = await page.evaluateOnNewDocument(() => {
        if (!location.pathname.endsWith('/noname/frame.html')) return;
        Object.defineProperty(window, 'OlEngine', {
            configurable: true,
            set(engine) {
                Object.defineProperty(window, 'OlEngine', { value: engine, configurable: true });
                const start = engine.start;
                engine.start = async (picks) => {
                    await engine.ready;
                    const { game } = await import('/assets/noname/noname.js');
                    game.gameDraw = () => {
                        const cards = [
                            ['guohe', 'club', 7],
                            ['jiu', 'club', 8],
                            ['shan', 'diamond', 2],
                            ['tao', 'diamond', 3]
                        ];
                        game.me.directgain(
                            cards.map(([name, suit, number]) => game.createCard(name, suit, number))
                        );
                    };
                    game.phaseLoop = () => {
                        const e = game.createEvent('longhunTest', false);
                        e.setContent(async () => {
                            await game.players[1].useCard({ name: 'sha' }, game.me, false);
                            game.me.directequip([game.createCard('zhuge', 'diamond', 5)]);
                            await game.me.phaseUse();
                            await game.me.chooseToGuanxing(3);
                        });
                    };
                    return start(picks.map((p, i) => ({ ...p, id: [207, 682, 1, 8][i] })));
                };
            }
        });
    });
    try {
        await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
        await page.goto(base + '/sanguosha-ol?solo=1&hero=207');
        await page.waitForSelector('[data-id="207"][aria-pressed="true"]');
        await page.tap('#confirmDraft');
        await page.waitForFunction(() =>
            document.querySelector('#prompt').textContent.includes('對你出【殺】')
        );
        assert.ok(await page.$('#boardToggle[aria-expanded="false"]'));
        await page.waitForSelector('#skillActions button');
        await page.tap('#skillActions button');
        await page.waitForFunction(() =>
            document.querySelector('#prompt').textContent.includes('梅花牌當【閃】')
        );
        const legal = await page.$$eval('#hand button:enabled', (cards) => cards.map((c) => c.textContent));
        assert.ok(legal.length && legal.every((label) => label.includes('♣') && label.includes('當閃')));
        await page.tap('#hand button:enabled');
        await page.waitForSelector('#hand [aria-pressed="true"]');
        assert.match(await contents(page, '#prompt'), /已選 1 張牌當【閃】/);
        await page.tap('#actions .gold');
        const core = page.frames().find((f) => f.url().endsWith('/noname/frame.html'));
        await core.waitForFunction(() => OlEngine.record().events.some((e) => e.as === '閃'));
        assert.equal(await core.evaluate(() => OlEngine.view(0).players[0].hp), 3);
        // Pei Yuanshao may offer a 復掠 counterattack after his Slash misses.
        await page.waitForFunction(() =>
            /[复復]掠|出牌階段/.test(document.querySelector('#prompt').textContent)
        );
        if (/[复復]掠/.test(await contents(page, '#prompt'))) await page.tap('#actions [data-kind="cancel"]');
        await page.waitForFunction(() => document.querySelector('#prompt').textContent.includes('出牌階段'));
        await page.tap('#skillActions button');
        await page.waitForFunction(() =>
            [...document.querySelectorAll('#hand button')].some((b) => b.textContent.includes('當火殺'))
        );
        await page.tap('#hand button:enabled');
        const gear = await page.waitForSelector('#actions [data-kind="equip"]');
        await gear.tap();
        await page.waitForFunction(() =>
            document.querySelector('#prompt').textContent.includes('已選 2 張牌當【火殺】')
        );
        await page.tap('[data-seat="3"].ol-target');
        await page.tap('#actions .gold');
        await core.waitForFunction(() =>
            OlEngine.record().events.some((e) => e.kind === 'damage' && e.seat === 3 && e.amount === 2)
        );
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await page.tap('#boardToggle');
        assert.ok(await page.$('#olField:not(.ol-stowed):not([inert])'));
        await page.tap('#boardToggle');
        await clickable(page, '結束回合');
        await page.waitForSelector('#boardToggle[hidden]');
        assert.ok(await page.$('#olField:not(.ol-stowed):not([inert])'));
        await core.waitForFunction(() => OlEngine.view(0).needsBoard);
        console.log(
            'Mobile OL hand blocks a real attack with one club and deals two fire damage with a diamond hand card and equipment'
        );
    } finally {
        await page.removeScriptToEvaluateOnNewDocument(setup.identifier);
        await page.setViewport({ width: 1100, height: 800 });
    }
}
async function checkFullGame(page, base) {
    await page.goto(base + '/assets/noname/frame.html');
    await page.evaluate(async () => {
        await OlEngine.ready;
        const { game, lib, _status } = await import('/assets/noname/noname.js');
        let seed = 1;
        Math.random = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 0x100000000;
        };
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
    await b.evaluate(() => localStorage.setItem('sanguosha-ol-bot-pool', '[634]'));
    await b.waitForSelector('#joinRoom:enabled');
    await b.click('#joinRoom');
    await a.waitForSelector('#startRoom:enabled');
    await a.click('#startRoom');
    const frames = await Promise.all(
        [a, b].map(async (pg) => (await pg.waitForSelector('#roomTableFrame.ready')).contentFrame())
    );
    let host = frames[0];
    const guest = frames[1];
    assert.deepEqual(await visibleIds(host), [207, 224, ...defaultBotHeroes].slice(0, 24));
    assert.equal(await contents(guest, '#botHeroes'), 'BOT 允許武將（27）');
    assert.equal(await guest.$eval('#toggleBotHero', (el) => el.hidden), true);
    await host.click('[data-id="207"]');
    await host.click('#toggleBotHero');
    await guest.waitForFunction(() => document.querySelector('#botHeroes').textContent.includes('28'));
    await guest.click('#botHeroes');
    await search(guest, '龙魂');
    assert.deepEqual(await visibleIds(guest), [207]);
    assert.ok(await guest.$('[data-id="207"] .ol-bot-badge'));
    assert.equal(await guest.evaluate(() => localStorage.getItem('sanguosha-ol-bot-pool')), '[634]');
    const savedPool = await host.evaluate(() => {
        const saved = localStorage.getItem('sanguosha-ol-bot-pool');
        localStorage.setItem('sanguosha-ol-bot-pool', '[634]');
        return saved;
    });
    await a.reload();
    host = await (await a.waitForSelector('#roomTableFrame.ready')).contentFrame();
    assert.equal(await contents(host, '#botHeroes'), 'BOT 允許武將（28）');
    assert.ok(await host.$('[data-id="207"] .ol-bot-badge'));
    await host.evaluate((saved) => localStorage.setItem('sanguosha-ol-bot-pool', saved), savedPool);
    await guest.click('#usualHeroes');
    await search(guest, '神甘寧');
    assert.ok(await guest.$('#confirmDraft:disabled'));
    await draft(host, '神甘寧', '主公', '吳');
    await guest.waitForFunction(() => document.querySelector('#draftSeats').textContent.includes('主公'));
    assert.deepEqual(await visibleIds(guest), [224]);
    assert.ok(await guest.$('[data-id="224"]:disabled'));
    assert.ok(await guest.$('#confirmDraft:disabled'));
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
    assert.deepEqual(await rejoined.evaluate(() => JSON.parse(localStorage.getItem('sanguosha-ol-recent'))), [
        3
    ]);
    assert.deepEqual(await host.evaluate(() => JSON.parse(localStorage.getItem('sanguosha-ol-recent'))), [
        224
    ]);
    await clickable(host, '結束回合');
    await clickable(host, 'AI 代選');
    await clickable(host, '確定');
    await host.waitForFunction(() => document.querySelector('#prompt').textContent.includes('劫營'));
    await host.click('#seats [data-seat="1"].ol-target');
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
        await checkPicker(a, base);
        await checkRoster(a, base);
        await checkFullGame(a, base);
        await checkRoom(a, b, base);
        await checkLonghun(a, base);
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
