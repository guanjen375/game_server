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
async function openRoom(base, a, b) {
    await a.goto(base + '/sanguosha');
    await a.select('#humanCount', '2');
    await Promise.all([a.waitForNavigation(), a.click('#createRoom button')]);
    await b.goto(a.url());
    await b.waitForSelector('#joinRoom:enabled');
    await b.click('#joinRoom');
    await a.waitForSelector('#startRoom:enabled');
    await a.click('#startRoom');
    return Promise.all([a, b].map(async (p) => (await p.waitForSelector('#roomTableFrame.ready')).contentFrame()));
}
async function exerciseRoom(base, a, b, decline) {
    const [host, initialGuest] = await openRoom(base, a, b);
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
    await waitPlay(guest);
    const lord = await guest.evaluate(() => game.view.players[0]);
    assert.deepEqual([lord.hp, lord.max, lord.handCount], [5, 5, 5]);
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
async function recastFromHand(frame, cardName, skill = '') {
    await waitPlay(frame);
    const before = await frame.evaluate(
        (name, viaSkill) => {
            const hand = game.view.players[game.seat].hand;
            return {
                id: hand.find(
                    (i) =>
                        SanguoshaData.cards[i].name === name && (!viaSkill || SanguoshaData.cards[i].suit === '♣')
                ),
                count: hand.length,
                chained: game.view.players.map((p) => p.chained),
                deck: game.view.deck,
                event: game.view.events.at(-1).id
            };
        },
        cardName,
        !!skill
    );
    assert.equal(typeof before.id, 'number');
    await frame.locator('#hand [data-card="' + before.id + '"]').click();
    const button = '#actions [data-choice="重鑄/' + before.id + '"]';
    assert.equal(await frame.$eval(button, (b) => b.textContent), skill + '重鑄（摸一張牌）');
    await frame.locator(button).click();
    await frame.waitForFunction(
        (id) => !game.running && !game.view.players[game.seat].hand.includes(id),
        {},
        before.id
    );
    const after = await frame.evaluate(
        (last) => ({
            count: game.view.players[game.seat].hand.length,
            deck: game.view.deck,
            chained: game.view.players.map((p) => p.chained),
            events: game.view.events.filter((e) => e.id > last).map((e) => e.kind)
        }),
        before.event
    );
    assert.equal(after.count, before.count);
    assert.equal(after.deck, before.deck - 1);
    assert.deepEqual(after.chained, before.chained);
    assert.deepEqual(after.events, skill ? ['skill', 'card', 'draw'] : ['card', 'draw']);
    return before.id;
}
async function fireSlashAtFullHealth(frame, double) {
    await frame.waitForSelector('#actions [data-choice="蜀"]');
    await frame.click('#actions [data-choice="蜀"]');
    await waitPlay(frame);
    const diamonds = await frame.evaluate(() =>
        game.view.players[0].hand.filter((id) => SanguoshaData.cards[id].suit === '♦')
    );
    assert.deepEqual(await frame.evaluate(() => [game.view.players[0].hp, game.view.players[0].max]), [3, 3]);
    const first = diamonds[0],
        single = '火殺/龍魂♦/' + first;
    await frame.locator('#hand [data-card="' + first + '"]').click();
    assert.match(await frame.$eval('#actions [data-choice="' + single + '"]', (b) => b.textContent), /單張/);
    await frame.click('#actions [data-choice="' + single + (double ? '/雙張' : '') + '"]');
    if (double) {
        await frame.waitForFunction(() => !game.running && game.view.prompt?.includes('再選一張同花色牌'));
        await frame.click('#actions [data-choice="' + diamonds[1] + '"]');
    }
    await frame.waitForSelector('.seat.target[data-seat="1"]');
    await frame.click('.seat.target[data-seat="1"]');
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
        await a.evaluate(() => game.start(27));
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
        await b.goto(base + '/sanguosha?solo=1');
        await b.evaluate(() => game.start(6));
        await draft(b, '主公', '張飛');
        await recastFromHand(b, '鐵索連環');
        const [host, guest] = await openRoom(base, a, b);
        await draft(host, '主公', '龐統');
        await draft(guest, '反賊', '黃忠');
        const recast = await recastFromHand(host, '殺', '連環 · ');
        await guest.waitForFunction(
            (id) => !game.running && game.view.events.some((e) => e.recast && e.card === id),
            {},
            recast
        );
        await openLog(guest);
        assert.ok((await guest.$eval('#history', (h) => h.textContent)).includes('龐統以【連環】重鑄【殺】'));
        console.log('Iron Chain recast from hand in solo and in a two-player room using 連環');
        await b.goto(base + '/sanguosha?solo=1');
        await b.evaluate(() => game.start(7));
        await draft(b, '主公', '神趙雲');
        await fireSlashAtFullHealth(b, true);
        await b.waitForFunction(() =>
            game.view.events.some((e) => e.kind === 'damage' && e.nature === '火' && e.amount === 2)
        );
        const [god, defender] = await openRoom(base, a, b);
        await draft(god, '主公', '神趙雲');
        await draft(defender, '反賊', '黃忠');
        await fireSlashAtFullHealth(god, false);
        await defender.waitForFunction(() => !game.running && game.view.prompt?.includes('請出閃'));
        await defender.click('#actions [data-choice="pass"]');
        await god.waitForFunction(() =>
            game.view.events.some((e) => e.kind === 'damage' && e.nature === '火' && e.amount === 1)
        );
        console.log('OL 龍魂 at full health, single diamond in multiplayer and two diamonds in solo');
        await a.goto(base + '/sanguosha?solo=1');
        await a.click('[data-hero="董卓"]');
        await a.click('[data-role="忠臣"]');
        assert.equal(await a.$eval('#heroHealth', (el) => el.textContent), '體力 8');
        await a.click('[data-role="主公"]');
        assert.equal(await a.$eval('#heroHealth', (el) => el.textContent), '體力 9（主公 +1）');
        await a.click('#confirmDraft');
        await a.waitForSelector('#self .seat');
        assert.equal(await a.$$eval('#self .jade:not(.spent)', (gems) => gems.length), 9);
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
