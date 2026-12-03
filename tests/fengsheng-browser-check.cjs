'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { createInterface } = require('node:readline');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const root = path.resolve(__dirname, '..');

async function draft(frame, hero) {
    await frame.waitForSelector('[data-hero="' + hero + '"]:enabled');
    await frame.click('[data-hero="' + hero + '"]');
    await frame.click('#confirmDraft');
}

async function checkCardFaces(frame) {
    const problems = await frame.evaluate(() => {
        const original = game.view;
        const { cards, colorLabel } = FengshengData;
        const problems = [];
        // Exercise every printed combination, including the four different probe effects.
        game.view = {
            ...original,
            players: original.players.map((p) => p.i === game.seat ? { ...p, hand: cards.map((c) => c.id), handCount: cards.length } : p)
        };
        try {
            game.renderBoard();
            let right = -Infinity;
            const faces = document.querySelectorAll('#hand [data-card]');
            if (faces.length !== cards.length) problems.push('missing hand cards');
            for (const face of faces) {
                const c = cards[face.dataset.card];
                const effect = face.querySelector('.fs-card-sub');
                const box = face.getBoundingClientRect();
                const art = face.querySelector('.fs-art');
                if (face.querySelector('.fs-color-name').textContent !== colorLabel(c.color) ||
                    face.querySelector('.fs-delivery-badge').textContent !== c.delivery ||
                    face.querySelector('.fs-card-title').textContent !== c.name ||
                    effect.textContent !== c.shortRule || getComputedStyle(art).backgroundImage === 'none') {
                    problems.push('wrong face ' + c.id);
                }
                if (right > box.left || parseFloat(getComputedStyle(effect).fontSize) < 15 ||
                    effect.clientHeight < effect.scrollHeight || effect.clientWidth < effect.scrollWidth ||
                    effect.getBoundingClientRect().bottom > face.querySelector('.fs-card-foot').getBoundingClientRect().top + 1) {
                    problems.push('obscured text ' + c.id);
                }
                right = box.right;
            }
            const transit = { holder: 1, sender: 0, dir: 1, delivery: '密電', faceUp: false, cardId: null };
            game.view.transit = transit;
            game.renderTransit();
            const panel = document.getElementById('transitPanel');
            if (!panel.querySelector('.cipher-back') || panel.querySelector('[data-color], [data-action], [data-inspect-card]')) {
                problems.push('concealed card exposed');
            }
            const openCard = cards.find((c) => c.delivery === '文本');
            game.view.transit = { ...transit, delivery: '文本', faceUp: true, cardId: openCard.id };
            game.renderTransit();
            panel.querySelector('[data-inspect-card]').click();
            if (document.querySelector('#detailDialog[open] .fs-card-sub')?.textContent !== openCard.shortRule) {
                problems.push('public card cannot be inspected');
            }
            document.getElementById('detailDialog').close();
        } finally {
            game.view = original;
            game.renderBoard();
        }
        return problems;
    });
    assert.deepEqual(problems, []);
}

(async () => {
    const temp = await mkdtemp(path.join(tmpdir(), 'fengsheng-check-'));
    const python = [
        'from pathlib import Path',
        'import sys',
        'from open_server import GameServer, GameHandler',
        'GameHandler.log_message = lambda *args: None',
        'with GameServer(("127.0.0.1", 0), GameHandler) as server:',
        '    server.data_dir = Path(sys.argv[1])',
        '    print(server.server_port, flush=True)',
        '    server.serve_forever()'
    ].join('\n');
    const srv = spawn('python3', ['-u', '-c', python, temp], {
        cwd: root,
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
            args: ['--no-sandbox', '--disable-dev-shm-usage']
        });
        const [a, b] = await Promise.all(
            [0, 1].map(async (n) => {
                const ctx = await browser.createBrowserContext(),
                    p = await ctx.newPage();
                await p.setViewport(
                    n ? { width: 390, height: 844, isMobile: true, hasTouch: true } : { width: 1280, height: 800 }
                );
                return p;
            })
        );
        const errors = [];
        [a, b].forEach((p) => p.on('pageerror', (e) => errors.push(String(e))));

        // 1. Check Lobby entry & cover art
        await a.goto(base + '/');
        await a.waitForSelector('a.game-card[href="/fengsheng"] img[src="/assets/fengsheng.webp"]');

        // 2. Solo 5-player mode + mobile layout + hidden identities + direct card-play flow
        await b.goto(base + '/fengsheng?solo=1');
        await b.click('#rulesBtn');
        assert.equal(await b.$eval('#actionGap', (e) => e.value), '1');
        await b.select('#actionGap', '0.5');
        await b.click('#rulesDialog [data-close]');
        await b.evaluate(() => game.start(5));
        // Secret role is already shown on draft screen while other 4 seats are hidden!
        const myDealtRole = await b.$eval('#roles .identity', (el) => el.textContent);
        assert.ok(['潛伏戰線', '軍情處', '打醬油'].includes(myDealtRole));
        await draft(b, '老鬼');
        await b.waitForFunction(() => !game.running && game.view.phase === '佈局' && game.view.turn.includes(0));
        assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        // 4 rivals show 未知身分, self shows own secret role!
        assert.deepEqual(
            await b.$$eval('#rivals .seat .identity', (els) => els.map((e) => e.textContent)),
            ['未知身分', '未知身分', '未知身分', '未知身分']
        );
        assert.equal(await b.$eval('#self .seat .identity', (el) => el.textContent), myDealtRole);

        await checkCardFaces(b);
        await b.click('#nextHand');
        await b.waitForFunction(() => document.querySelector('#hand').scrollLeft > 10);
        await b.click('#prevHand');
        await b.waitForSelector('#prevHand:disabled');

        // Click first playable hand card -> verify action buttons & cancel button appear
        await b.click('#hand .sg-handcard:not(.inactive)');
        await b.waitForSelector('#actions [data-clear]');
        const sendBtn = await b.$('#actions button.confirm');
        assert.ok(sendBtn, 'transmit intel button shown');
        await sendBtn.click();
        if ((await b.$$('.seat.target')).length > 0) {
            await b.click('.seat.target');
        }
        await b.waitForFunction(() => game.view.events.some((e) => e.kind === 'transmit'));
        console.log('Solo 5-player mobile layout, hidden identities and intel transmission verified');

        // 3. Five-seat room (2 humans + 3 BOTs) with hidden identities and free character choice
        await a.goto(base + '/fengsheng');
        await a.select('#humanCount', '2');
        await Promise.all([a.waitForNavigation(), a.click('#createRoom button')]);
        await b.goto(a.url());
        await b.waitForSelector('#joinRoom:enabled');
        await b.click('#joinRoom');
        await a.waitForSelector('#startRoom:enabled');
        await a.click('#startRoom');
        const [host, guest] = await Promise.all(
            [a, b].map(async (p) => (await p.waitForSelector('#roomTableFrame.ready')).contentFrame())
        );

        await draft(host, '大美女');
        await guest.waitForFunction(
            () => document.querySelector('[data-draft-seat="0"] .identity')?.textContent === '已選角 · 暗置'
        );
        await draft(guest, '禮服蒙面人');

        for (const frame of [host, guest]) {
            await frame.waitForFunction(() => document.querySelectorAll('.seat').length === 5);
            const rivalBadges = await frame.$$eval('#rivals .seat .identity', (els) => els.map((e) => e.textContent));
            assert.deepEqual(rivalBadges, ['未知身分', '未知身分', '未知身分', '未知身分']);
            const myBadge = await frame.$eval('#self .seat .identity', (el) => el.textContent);
            assert.ok(['潛伏戰線', '軍情處', '打醬油'].includes(myBadge));
        }
        await checkCardFaces(host);
        console.log('Multiplayer 5-player hidden-identity room draft verified');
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
