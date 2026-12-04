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

async function checkRivals(frame, columns) {
    const layout = await frame.$$eval('#rivals .seat', (els) => {
        const rects = els.map((el) => el.getBoundingClientRect());
        return {
            visible: rects.every((r) => r.width >= 100 && r.height > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight),
            columns: new Set(rects.map((r) => Math.round(r.left))).size,
            count: rects.length
        };
    });
    assert.deepEqual(layout, { visible: true, columns, count: 5 });
}

async function checkUndo(page) {
    const result = await page.evaluate(() => {
        game.undo();
        const six = game.match;
        const current = { version: six.rulesVersion, players: six.players.length, turn: six.prompt.seat, sends: six.events.filter((e) => e.kind === 'transmit').length };
        const old = new Fengsheng.Match(Array.from({ length: 5 }, (_, i) => ({ name: 'P' + i, ai: i > 0 })), 2, 2);
        old.move(0, { hero: '職業殺手' });
        const record = old.record();
        game.match = Fengsheng.Match.replay(record);
        game.undoStack = [];
        game.refresh(game.match.view(0), true);
        // ID 80 only exists in this edition. Its face and move must survive a real undo.
        const face = document.querySelector('#hand [data-card="80"]');
        const card = face?.querySelector('.fs-card-sub')?.textContent;
        game.choose({ key: 'send/80' });
        game.undo();
        return {
            current, card, legacy: JSON.stringify(game.match.record()) === JSON.stringify(record),
            restored: game.match.cardSummary(80), oldSeats: document.querySelectorAll('.seat').length,
            deck: document.getElementById('deckRules').textContent
        };
    });
    assert.deepEqual(result.current, { version: 3, players: 6, turn: 0, sends: 0 });
    assert.equal(result.legacy, true);
    assert.equal(result.oldSeats, 5);
    assert.match(result.deck, /81 張/);
    assert.match(result.card, /軍情處.*棄/);
    assert.match(result.restored, /試探 · 盤查軍情/);
}

async function checkDurations(page, majorSeconds) {
    for (const [ms, kinds] of [
        [500, ['turn', 'draw', 'MustAccept', 'deal', 'shuffle']],
        [2000, ['reject', 'probe', 'lure', 'lock', 'decrypt', 'intercept', 'zhenwei']],
        [majorSeconds * 1000, ['card', 'skill', 'reveal', 'conceal', 'transmit', 'intel', 'response', 'burn', 'death', 'victory']]
    ]) {
        const durations = await page.evaluate((kinds) => kinds.map((kind) => game.eventDurationMs(kind)), kinds);
        assert.deepEqual(durations, kinds.map(() => ms));
    }
}

async function checkRoomPlayback(frame) {
    await frame.waitForFunction(() => game.boardReady && !game.running);
    const samples = await frame.evaluate(async () => {
        const v = game.view;
        const sender = v.players[v.active];
        const holder = v.players[(sender.i + 1) % v.players.length];
        const events = [
            { kind: 'turn', seat: sender.i, text: sender.hero + '的回合開始' },
            { kind: 'transmit', seat: sender.i, target: holder.i, text: sender.hero + '發出密電', delivery: '密電', faceUp: false, card: null },
            { kind: 'reject', seat: holder.i, text: holder.hero + '拒收情報，繼續傳往下一家' }
        ].map((e, i) => ({ ...e, id: game.lastId + i + 1, turnNo: v.turnNo + 1 }));
        // A second room update arrives while the first event is still on screen.
        game.syncRoom({ ...v, events: v.events.concat(events[0]) }, game.seat);
        const transit = { sender: sender.i, holder: (holder.i + 1) % v.players.length, dir: 1, delivery: '密電', faceUp: false, cardId: null };
        game.syncRoom({ ...v, events: v.events.concat(events), transit }, game.seat);
        const shown = [];
        while (game.running) {
            const index = game.presentedId - events[0].id;
            if (index === shown.length) {
                const e = events[index];
                shown.push({
                    at: performance.now(),
                    readable: document.getElementById('decision').textContent === e.text,
                    controlsHidden: !document.querySelector('#actions button'),
                    cardHidden: e.kind !== 'transmit' ||
                        !!document.querySelector('#center .lane-item:first-child .cipher-back')?.getClientRects().length
                });
            }
            await new Promise(requestAnimationFrame);
        }
        const end = performance.now();
        return shown.map((s, i) => ({ ...s, ms: (shown[i + 1]?.at ?? end) - s.at }));
    });
    assert.equal(samples.length, 3);
    for (const [i, ms] of [500, 4000, 2000].entries()) {
        const s = samples[i];
        assert.ok(s.readable && s.controlsHidden && s.cardHidden, JSON.stringify(s));
        assert.ok(s.ms >= ms - 60 && s.ms < ms + 1200, 'expected ' + ms + ' ms, saw ' + s.ms);
    }
    assert.equal(await frame.$eval('#transitPanel', (box) => !box.hidden), true);
    console.log('Room playback intervals in milliseconds:', samples.map((s) => Math.round(s.ms)).join(', '));
}

async function checkCardFaces(frame) {
    await frame.waitForFunction(() => game.boardReady && !game.running);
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

        // 2. Solo 6-player mode + mobile layout + hidden identities + direct card-play flow
        await b.goto(base + '/fengsheng?solo=1');
        await b.evaluate(() => localStorage.setItem('fengsheng-action-gap', '0.5'));
        await b.reload();
        await b.click('#rulesBtn');
        assert.equal(await b.$eval('#majorActionSeconds', (e) => e.value), '4');
        await checkDurations(b, 4);
        await b.select('#majorActionSeconds', '5');
        await b.reload();
        await b.click('#rulesBtn');
        assert.equal(await b.$eval('#majorActionSeconds', (e) => e.value), '5');
        await checkDurations(b, 5);
        await b.select('#majorActionSeconds', '4');
        await b.click('#rulesDialog [data-close]');
        await b.evaluate(() => game.start(5));
        // Secret role is already shown on draft screen while other 5 seats are hidden!
        const myDealtRole = await b.$eval('#roles .identity', (el) => el.textContent);
        assert.ok(['潛伏戰線', '軍情處'].includes(myDealtRole));
        assert.ok(!(await b.$eval('#draft', (el) => el.textContent)).includes('打醬油'));
        assert.equal(await b.$$eval('#draftSeats li', (els) => els.length), 6);
        await draft(b, '老鬼');
        await b.waitForFunction(() => !game.running && game.view.phase === '佈局' && game.view.turn.includes(0));
        assert.ok(await b.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        // 5 rivals show 未知身分, self shows own secret role!
        assert.deepEqual(
            await b.$$eval('#rivals .seat .identity', (els) => els.map((e) => e.textContent)),
            Array(5).fill('未知身分')
        );
        assert.equal(await b.$eval('#self .seat .identity', (el) => el.textContent), myDealtRole);

        await checkRivals(b, 2);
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
        await b.waitForFunction(() => game.view.events.some((e) =>
            e.kind === 'transmit' && game.presentedId === e.id && document.getElementById('decision').textContent === e.text
        ));
        await checkUndo(b);
        console.log('Solo 6-player mobile layout, hidden identities and intel transmission verified');

        // 3. Six-seat room (2 humans + 4 BOTs) with hidden identities and free character choice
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

        await draft(host, '黑玫瑰');
        await guest.waitForFunction(
            () => document.querySelector('[data-draft-seat="0"] .identity')?.textContent === '已選角 · 暗置'
        );
        await draft(guest, '禮服蒙面人');

        for (const frame of [host, guest]) {
            await frame.waitForFunction(() => document.querySelectorAll('.seat').length === 6);
            const rivalBadges = await frame.$$eval('#rivals .seat .identity', (els) => els.map((e) => e.textContent));
            assert.deepEqual(rivalBadges, Array(5).fill('未知身分'));
            const myBadge = await frame.$eval('#self .seat .identity', (el) => el.textContent);
            assert.ok(['潛伏戰線', '軍情處'].includes(myBadge));
        }
        assert.equal(await host.evaluate(() => game.view.players.find((p) => p.hero === '黑玫瑰').i), 0);
        assert.ok(await guest.evaluate(() => game.view.players.every((p) => !p.ai || p.hero !== '黑玫瑰')));
        await checkRivals(host, 5);
        await checkRivals(guest, 2);
        await checkCardFaces(host);
        await b.bringToFront();
        assert.equal(await guest.$eval('#majorActionSeconds', (e) => e.value), '4');
        await checkRoomPlayback(guest);
        await guest.click('#rulesBtn');
        await guest.select('#majorActionSeconds', '5');
        await checkDurations(guest, 5);
        await guest.click('#rulesDialog [data-close]');
        console.log('Multiplayer 6-player hidden-identity room draft verified');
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
