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
        const previous = new Fengsheng.Match(six.players.map(({ name, ai }) => ({ name, ai })), 2, 3);
        game.refresh(previous.view(0), true);
        const oldSixTiming = game.cards.find((c) => c.name === '截獲').timing;
        const oldSixRulesHidden = document.querySelector('#cardOrderRules').hidden;
        game.match = Fengsheng.Match.replay(record);
        game.undoStack = [];
        game.refresh(game.match.view(0), true);
        // ID 80 only exists in this edition. Its face and move must survive a real undo.
        const face = document.querySelector('#hand [data-card="80"]');
        const card = face?.querySelector('.fs-card-sub')?.textContent;
        game.choose({ key: 'send/80' });
        game.undo();
        return {
            current, card, oldSixTiming, oldSixRulesHidden, legacy: JSON.stringify(game.match.record()) === JSON.stringify(record),
            restored: game.match.cardSummary(80), oldSeats: document.querySelectorAll('.seat').length,
            deck: document.getElementById('deckRules').textContent
        };
    });
    assert.deepEqual(result.current, { version: 6, players: 6, turn: 0, sends: 0 });
    assert.equal(result.oldSixTiming, '他人傳遞時');
    assert.ok(result.oldSixRulesHidden);
    assert.equal(result.legacy, true);
    assert.equal(result.oldSeats, 5);
    assert.match(result.deck, /81 張/);
    assert.match(result.card, /軍情處.*棄/);
    assert.match(result.restored, /試探 · 盤查軍情/);
}

async function checkResponseOrder(page) {
    const scenario = await page.evaluate(() => {
        const lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53, 4);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const intel = g.cards.find((c) => c.name === '燒毀' && c.color === '紅').id;
        const counter = g.cards.find((c) => c.name === '識破').id;
        const [a, b] = g.cards.filter((c) => c.name === '截獲');
        g.players[0].hand = [intel, counter];
        g.players[3].hand = [a.id];
        g.players[4].hand = [b.id];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        for (const [seat, key] of [[0, 'send/' + intel], [0, '1'], [1, 'accept'], [3, 'intercept/' + a.id], [4, 'intercept/' + b.id]]) {
            if (!g.move(seat, { key })) throw Error('unexpected seat ' + seat + ' for ' + key);
        }
        game.reset();
        game.match = g;
        game.seat = 5;
        game.refresh(g.view(5), true);
        const hidden = !!document.querySelector('#transitPanel .cipher-back');
        const pending = document.querySelector('#transitPanel strong').textContent;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return { hidden, pending, counter, intel };
    });
    assert.ok(scenario.hidden);
    assert.match(scenario.pending, /等待回應/);
    assert.match(await page.$eval('#responseOrder', (el) => el.textContent), /小馬哥的【截獲】 → 六姐的【截獲】 → 黑玫瑰收件/);
    assert.equal(await page.$eval('#phaseStrip [aria-current]', (el) => el.textContent), '回應');
    await page.click('#hand [data-card="' + scenario.counter + '"]');
    assert.match(await page.$eval('#decision', (el) => el.textContent), /回應小馬哥的【截獲】/);
    await page.click('#actions [data-choice="shipo/' + scenario.counter + '"]');
    const result = await page.evaluate((intel) => ({
        received: game.match.players.filter((p) => p.intel.includes(intel)).map((p) => p.hero),
        showing: document.querySelector('#responseOrder').textContent,
        visible: !document.querySelector('#responseOrder').hidden,
        fits: document.documentElement.scrollWidth <= innerWidth
    }), scenario.intel);
    assert.deepEqual(result.received, ['六姐']);
    assert.ok(result.visible && result.fits);
    assert.match(result.showing, /刀鋒的【識破】 → 小馬哥的【截獲】/);
}

async function checkLockedSendAndSwap(page) {
    const { lock, swap } = await page.evaluate(() => {
        const lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
        const g = new Fengsheng.Match(lineup.map((name) => ({ name, ai: false })), 53);
        lineup.forEach((hero, i) => g.move(i, { hero }));
        g.players.forEach((p) => { p.hand = []; });
        const lock = g.cards.find((c) => c.locksOnSend && c.color === '紅').id;
        const swap = g.cards.find((c) => c.name === '調包' && c.color === '藍').id;
        g.players[0].hand = [lock, swap];
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        game.reset();
        game.match = g;
        game.seat = 0;
        game.refresh(g.view(0), true);
        return { lock, swap };
    });
    await page.click('#hand [data-card="' + lock + '"]');
    assert.match(await page.$eval('#decision', (e) => e.textContent), /必須收下/);
    await page.click('.seat.target[data-seat="2"]');
    await page.waitForFunction(() => !game.running && game.match.prompt.seat === 0);
    assert.equal(await page.$eval('#phaseStrip [aria-current]', (e) => e.textContent), '爭奪');
    assert.ok(await page.$eval('#responseOrder', (e) => e.hidden));
    await page.click('#hand [data-card="' + swap + '"]');
    await page.click('#actions [data-choice="swap/' + swap + '"]');
    const result = await page.evaluate(() => ({
        received: game.match.players[2].intel,
        swapped: game.match.events.find((e) => e.kind === 'swap'),
        cap: document.querySelector('#handCount').textContent,
        simple: !document.querySelector('#simpleCardRules').hidden && document.querySelector('#cardOrderRules').hidden
    }));
    assert.deepEqual(result.received, [swap]);
    assert.equal(result.swapped.discarded, lock);
    assert.equal(result.swapped.card, undefined);
    assert.match(result.cap, /0 \/ 6 張/);
    assert.equal(result.simple, true);
}

async function checkDurations(page, majorSeconds) {
    for (const [ms, kinds] of [
        [500, ['turn', 'draw', 'MustAccept', 'acceptIntent', 'deal', 'shuffle']],
        [2000, ['reject', 'probe', 'lure', 'lock', 'decrypt', 'intercept', 'zhenwei', 'counterResult', 'cardMiss', 'redirect']],
        [majorSeconds * 1000, ['card', 'skill', 'reveal', 'conceal', 'transmit', 'intel', 'response', 'swap', 'burn', 'death', 'victory']]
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

async function checkCardFaces(frame, columns) {
    await frame.waitForFunction(() => game.boardReady && !game.running);
    const problems = await frame.evaluate((columns) => {
        const original = game.view;
        const { cards, colorLabel, handLimit } = FengshengData;
        const problems = [];
        try {
            for (let start = 0; start < cards.length; start += handLimit) {
                const hand = cards.slice(start, start + handLimit).map((c) => c.id);
                game.view = {
                    ...original,
                    players: original.players.map((p) => p.i === game.seat ? { ...p, hand, handCount: hand.length } : p)
                };
                game.renderBoard();
                const shelf = document.getElementById('hand');
                const faces = [...shelf.querySelectorAll('[data-card]')];
                if (document.querySelector('#handNav, #prevHand, #nextHand') || shelf.scrollWidth > shelf.clientWidth ||
                    faces.length !== hand.length || document.getElementById('handCount').textContent !== hand.length + ' / 6 張') {
                    problems.push('hand layout or count at ' + start);
                }
                const bounds = faces.map((face) => face.getBoundingClientRect());
                if (new Set(bounds.map((b) => b.top)).size !== Math.ceil(hand.length / columns)) problems.push('wrong row count');
                for (const [i, face] of faces.entries()) {
                    const c = cards[hand[i]];
                    const effect = face.querySelector('.fs-card-sub');
                    const box = bounds[i];
                    if (face.querySelector('.fs-color-name').textContent !== colorLabel(c.color) ||
                        face.querySelector('.fs-delivery-badge').textContent !== c.delivery ||
                        face.querySelector('.fs-card-title').textContent !== c.name || effect.textContent !== c.shortRule ||
                        getComputedStyle(face.querySelector('.fs-art')).backgroundImage === 'none') problems.push('wrong face ' + c.id);
                    if (box.left < 0 || box.right > innerWidth || (i % columns && bounds[i - 1].right > box.left) ||
                        parseFloat(getComputedStyle(effect).fontSize) < 15 || effect.clientHeight < effect.scrollHeight ||
                        effect.clientWidth < effect.scrollWidth ||
                        effect.getBoundingClientRect().bottom > face.querySelector('.fs-card-foot').getBoundingClientRect().top + 1) {
                        problems.push('obscured text ' + c.id);
                    }
                }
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
    }, columns);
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
        await checkCardFaces(b, 3);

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
        await checkLockedSendAndSwap(b);
        await checkResponseOrder(b);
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
        await checkCardFaces(host, 6);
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
