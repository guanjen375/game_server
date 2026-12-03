'use strict';
// Run with the same GAME_PUPPETEER and GAME_CHROME settings as the other browser checks.
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const root = path.resolve(__dirname, '..');
async function draft(frame, role, hero) {
    await frame.waitForSelector('[data-role="' + role + '"]:enabled');
    await frame.click('[data-role="' + role + '"]');
    await frame.click('[data-hero="' + hero + '"]');
    await frame.click('#confirmDraft');
}
const waitPlay = (frame) => frame.waitForFunction(() => !game.running && game.view.prompt?.startsWith('出牌階段'));
async function openLog(frame) {
    await frame.click('.table-menu summary');
    await frame.click('#logBtn');
    await frame.waitForSelector('#logDialog[open]');
}
async function exerciseRoom(base, a, b, decline) {
    await a.goto(base + '/sanguosha');
    await a.select('#humanCount', '2');
    await Promise.all([a.waitForNavigation(), a.click('#createRoom button')]);
    await b.goto(a.url());
    await b.waitForSelector('#joinRoom:enabled');
    await b.click('#joinRoom');
    await a.waitForSelector('#startRoom:enabled');
    await a.click('#startRoom');
    const [host, initialGuest] = await Promise.all(
        [a, b].map(async (p) => (await p.waitForSelector('#roomTableFrame.ready')).contentFrame())
    );
    let guest = initialGuest;
    await draft(host, '主公', '張飛');
    await guest.waitForFunction(
        () => document.querySelector('[data-draft-seat="0"] .identity')?.textContent === '主公'
    );
    assert.equal(await guest.$eval('[data-draft-seat="2"] .identity', (el) => el.textContent), '待分配');
    await draft(guest, '反賊', '黃忠');
    await waitPlay(host);
    if (decline) {
        await b.reload();
        guest = await (await b.waitForSelector('#roomTableFrame.ready')).contentFrame();
    }
    const publicRoles = await host.evaluate(() => game.view.players.map((p) => p.role));
    assert.deepEqual([...publicRoles].sort(), ['主公', '忠臣', '反賊', '反賊'].sort());
    for (const frame of [host, guest]) {
        await frame.waitForFunction(() => document.querySelectorAll('.seat .identity[data-camp]').length === 4);
        assert.deepEqual(
            await frame.evaluate(() =>
                game.view.players.map(
                    (p) => document.querySelector('.seat[data-seat="' + p.i + '"] .identity').textContent
                )
            ),
            publicRoles
        );
        assert.ok(
            await frame.evaluate(() => game.view.players.every((p) => p.i === game.seat || p.hand === undefined))
        );
    }
    const weapon = await host.evaluate(() =>
        game.view.players[game.seat].hand.find((id) => SanguoshaData.cards[id].name === '青龍偃月刀')
    );
    assert.equal(typeof weapon, 'number');
    await host.click('#hand [data-card="' + weapon + '"]');
    await host.click('#actions [data-choice="青龍偃月刀//' + weapon + '"]');
    await host.waitForFunction((w) => !game.running && game.view.players[0].equip.武器 === w, {}, weapon);
    await host.click('#actions [data-choice="end"]');
    await host.waitForFunction(() => !game.running && game.view.prompt?.includes('棄置的牌'));
    const discard = await host.evaluate(
        () => game.view.options.find((o) => !SanguoshaData.slashes.includes(SanguoshaData.cards[o.card].name)).key
    );
    await host.click('#actions [data-choice="' + discard + '"]');
    await waitPlay(guest);
    const id = await guest.evaluate(() =>
        game.view.players[1].hand.find((id) => SanguoshaData.cards[id].name === '借刀殺人')
    );
    const select = async () => {
        await guest.click('#hand [data-card="' + id + '"]');
        await guest.waitForFunction(() => !game.running && game.view.prompt?.includes('先選一名已裝備'));
    };
    await select();
    assert.equal((await guest.$$('.seat.target')).length, 1);
    await guest.click('#actions [data-choice="cancel"]');
    await waitPlay(guest);
    await select();
    await guest.click('.seat.target[data-seat="0"]');
    await guest.waitForFunction(() => !game.running && game.view.prompt?.includes('要讓張飛攻擊'));
    await guest.click('.seat.target[data-seat="1"]');
    await host.waitForFunction(() => !game.running && game.view.prompt?.includes('對黃忠用殺'));
    assert.equal(await host.$eval('#actions [data-choice="pass"]', (e) => e.textContent), '交出青龍偃月刀');
    await guest.waitForSelector('#currentUse:not([hidden])');
    assert.match(await host.$eval('#useText', (e) => e.textContent), /【借刀殺人】 黃忠 → 張飛，指定攻擊黃忠/);
    assert.match(
        await guest.$eval('#notice', (e) => e.textContent),
        /黃忠對張飛使用了【借刀殺人】.*指定張飛對黃忠出【殺】/
    );
    assert.match(await host.$eval('#actionInterval:not([hidden])', (e) => e.textContent), /間隔 [\d.]+ 秒/);
    const layout = await guest.$eval('.action-feed', (feed) => {
        const text = feed.querySelector('#notice');
        return feed.scrollWidth === feed.clientWidth && text.getBoundingClientRect().right <= window.innerWidth;
    });
    assert.ok(layout, 'The mobile action and both targets fit the table width');
    if (decline) {
        await openLog(guest);
        const currentRow = '#history [aria-current="step"]';
        assert.match(await guest.$eval(currentRow, (e) => e.textContent), /黃忠對張飛使用了【借刀殺人】/);
        await host.click('#actions [data-choice="pass"]');
        await guest.waitForFunction((w) => !game.running && game.view.players[1].hand.includes(w), {}, weapon);
        assert.equal(await guest.evaluate(() => game.view.players[0].equip.武器), undefined);
        assert.ok(await guest.$('#hand [data-card="' + weapon + '"]'));
        assert.ok(await guest.evaluate(() => game.view.events.some((e) => e.text === '張飛將青龍偃月刀交給黃忠')));
        assert.match(
            await guest.$eval(currentRow, (e) => e.textContent),
            /第 \d+ 回合 · 距上個動作 [\d.]+ 秒張飛將青龍偃月刀交給黃忠/
        );
        await guest.click('#logDialog [data-close]');
    } else {
        const hp = await guest.evaluate(() => game.view.players[1].hp);
        const slash = await host.evaluate(
            () =>
                game.view.options.find((o) => SanguoshaData.slashes.includes(SanguoshaData.cards[o.card]?.name))
                    .key
        );
        await host.click('#actions [data-choice="' + slash + '"]');
        await guest.waitForFunction(
            (before) =>
                !game.running &&
                (game.view.players[1].hp < before || game.view.options.some((o) => o.key === 'pass')),
            {},
            hp
        );
        if (await guest.evaluate((before) => game.view.players[1].hp === before, hp))
            await guest.click('#actions [data-choice="pass"]');
        await guest.waitForFunction((before) => !game.running && game.view.players[1].hp === before - 1, {}, hp);
        assert.equal(await guest.evaluate(() => game.view.players[0].equip.武器), weapon);
        await openLog(guest);
        const rows = await guest.$$eval('.history-row', (els) => els.map((row) => row.textContent));
        assert.ok(rows.some((s) => /張飛對黃忠使用了【.*殺】/.test(s)));
        assert.ok(rows.some((s) => /黃忠未對張飛的【.*殺】打出【閃】/.test(s)));
        assert.ok(rows.some((s) => /張飛以【.*殺】對黃忠造成 1 點.*傷害/.test(s)));
        await guest.click('#logDialog [data-close]');
    }
    console.log('Two players and two bots, actual clicks:', decline ? 'weapon transferred' : 'slash resolved');
}
(async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'sanguosha-collateral-'));
    const preload = path.join(temp, 'seed.cjs');
    // The room seed gives the host a weapon and the guest collateral through the ordinary deal.
    await writeFile(preload, 'Math.random = () => 275 / 0x100000000;');
    const python = [
        'from pathlib import Path',
        'import sys',
        'from open_server import GameServer, GameHandler',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as server:',
        '    server.data_dir=Path(sys.argv[1])',
        '    print(server.server_port,flush=True)',
        '    server.serve_forever()'
    ].join('\n');
    const srv = spawn('python3', ['-u', '-c', python, temp], {
        cwd: root,
        env: {
            ...process.env,
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require=' + JSON.stringify(preload)]
                .filter(Boolean)
                .join(' ')
        },
        stdio: ['ignore', 'pipe', 'inherit']
    });
    let browser;
    try {
        const port = (await createInterface({ input: srv.stdout })[Symbol.asyncIterator]().next()).value;
        assert.ok(port);
        const base = 'http://127.0.0.1:' + port;
        browser = await puppeteer.launch({
            headless: true,
            executablePath: process.env.GAME_CHROME,
            args: [
                '--no-sandbox',
                '--disable-dev-shm-usage',
                '--use-gl=angle',
                '--use-angle=swiftshader',
                '--enable-unsafe-swiftshader'
            ]
        });
        const [a, b] = await Promise.all(
            [0, 1].map(async (n) => {
                const ctx = await browser.createBrowserContext(),
                    p = await ctx.newPage();
                await p.setViewport(n ? { width: 390, height: 844 } : { width: 1280, height: 800 });
                return p;
            })
        );
        const errors = [];
        [a, b].forEach((p) => p.on('pageerror', (e) => errors.push(String(e))));
        for (const page of [a, b]) {
            await page.goto(base + '/sanguosha?solo=1');
            await page.click('#rulesBtn');
            assert.equal(await page.$eval('#actionGap', (e) => e.value), '1');
            await page.select('#actionGap', '0.5');
            await page.click('#rulesDialog [data-close]');
            await page.reload();
            assert.equal(await page.$eval('#actionGap', (e) => e.value), '0.5');
        }
        await a.evaluate(() => game.start(7));
        await draft(a, '主公', '張飛');
        await a.waitForFunction(() => game.running && game.items.length > 1);
        await openLog(a);
        const sample = () =>
            a.evaluate(() => {
                const row = document.querySelector('#history [aria-current="step"]');
                return {
                    id: Number(row.dataset.eventId),
                    presented: game.presentedId,
                    end: game.view.events.at(-1).id,
                    action: document.querySelector('#notice').textContent,
                    report: row.lastChild.textContent
                };
            });
        const first = await sample();
        assert.equal(first.id, first.presented);
        assert.ok(first.id < first.end, 'The report hides later actions while a batch plays');
        assert.equal(first.action, first.report);
        await a.waitForFunction((id) => game.presentedId > id, {}, first.id);
        const second = await sample();
        assert.equal(second.id, second.presented);
        assert.equal(second.action, second.report);
        assert.match(await a.$eval('#history [aria-current] small', (s) => s.textContent), /距上個動作 [\d.]+ 秒/);
        assert.ok(await a.evaluate(() => [...game.intervals.values()].every((s) => s >= 0.49)));
        await a.click('#logDialog [data-close]');
        await waitPlay(a);
        await a.locator('#hand button.inactive[title*="其他存活角色都沒有裝備武器"]').click();
        await a.waitForSelector('#detailDialog[open] .card-block-reason', { visible: true });
        assert.match(
            await a.$eval('#detailDialog[open] .card-block-reason', (e) => e.textContent),
            /沒有裝備武器/
        );
        await a.keyboard.press('Escape');
        await waitPlay(a);
        console.log('Solo unavailable reason');
        await exerciseRoom(base, a, b, true);
        await exerciseRoom(base, a, b, false);
        assert.deepEqual(errors, []);
    } finally {
        if (browser) await browser.close();
        srv.kill();
        await rm(temp, { recursive: true, force: true });
    }
})().catch((e) => {
    console.error(e);
    process.exitCode = 1;
});
