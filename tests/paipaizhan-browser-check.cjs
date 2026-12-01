'use strict';
// Optional real-browser check of games/paipaizhan.html. GAME_PUPPETEER and GAME_CHROME work as in poker-layout-check.cjs.
// The file is opened directly (no server, so nothing is recorded): the table is measured at phone, tablet and desktop
// sizes at three moments of a round, and a round is played with real clicks and keys, including a card lower than
// every row, the coach and taking back.
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const puppeteer = require(process.env.GAME_PUPPETEER || 'puppeteer');
const URL = pathToFileURL(path.resolve(__dirname, '../games/paipaizhan.html')).href;

const SIZES = [[1920, 1080], [1366, 768], [1280, 600], [1024, 768], [1024, 600], [844, 390], [820, 1180], [800, 600], [640, 360],
    [430, 932], [390, 844], [390, 664], [360, 640], [320, 568]];

async function open(browser, width, height, speed = 30) {
    const page = await browser.newPage();
    await page.setViewport({ width, height });
    page.failures = [];
    page.on('pageerror', error => page.failures.push(String(error)));
    await page.evaluateOnNewDocument(speed => {
        let state = 20261201;
        Math.random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32);
        const real = window.setTimeout;
        window.setTimeout = (fn, delay, ...rest) => real(fn, (delay || 0) / speed, ...rest);
    }, speed);
    await page.goto(URL);
    await page.evaluate(() => { game.soundOn = false; game.botSamples = 6; return document.fonts.ready; });
    return page;
}

// Plays through the page's own functions until `tricks` are finished and the three computers have picked again.
async function advance(page, tricks) {
    await page.evaluate(async tricks => {
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        for (let guard = 0; game.round.trick < tricks && !game.round.over && guard < 6000; guard++) {
            if (game.canPick()) game.playCard(game.handCards()[Math.floor(game.handCards().length / 2)]);
            else if (game.choosingRow()) game.takeRow(PaiPai.chooseRow(game.round.rows));
            await wait(15);
        }
        for (let guard = 0; guard < 400 && !(game.round.phase === 'choose' && game.round.picks.slice(1).every(Boolean)); guard++) await wait(15);
        if (game.canPick()) game.pick(game.handCards()[game.handCards().length - 1].id);
        await wait(60);
    }, tricks);
}

function measure() {
    const failures = [];
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const root = document.documentElement;
    if (root.scrollWidth > innerWidth) failures.push('page scrolls sideways');
    const boxes = {};
    for (const [name, selector] of Object.entries({ header: '.table-header', west: '#panel-west', north: '#panel-north', east: '#panel-east',
        south: '#panel-south', board: '#board', hand: '#hand', controls: '.hand-controls', tracker: '.gz-tracker', scores: '.gz-scores' })) {
        if (document.querySelector(selector).getClientRects().length) boxes[name] = rect(selector);
    }
    const names = Object.keys(boxes);
    for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
            const a = boxes[names[i]], b = boxes[names[j]];
            if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) {
                failures.push(`${names[i]} overlaps ${names[j]}`);
            }
        }
        if (boxes[names[i]].left < -0.5 || boxes[names[i]].right > innerWidth + 0.5) failures.push(`${names[i]} leaves the screen sideways`);
    }
    const cell = rect('.gz-trick'), board = boxes.board;
    if (board.left < cell.left - 1 || board.right > cell.right + 1 || board.top < cell.top - 1 || board.bottom > cell.bottom + 1) failures.push('board does not fit its cell');
    for (const el of document.querySelectorAll('#board .gz-card, #board .pp-row-tag, #board .pp-stage-slot')) {
        const r = el.getBoundingClientRect();
        if (r.left < board.left - 1 || r.right > board.right + 1 || r.top < board.top - 1 || r.bottom > board.bottom + 1) { failures.push('a card sticks out of the board'); break; }
    }
    const card = document.querySelector('#rows .gz-card').getBoundingClientRect().width;
    if (card < 30) failures.push(`cards on the table are only ${Math.round(card)}px wide`);
    if (boxes.tracker) {
        const cell = document.querySelector('#recordMoreBtn [data-card="104"]'), range = document.createRange();
        range.selectNodeContents(cell);
        if (range.getBoundingClientRect().width > cell.getBoundingClientRect().width - 1) failures.push('three-digit tracker labels overflow');
        if (cell.getBoundingClientRect().bottom > boxes.tracker.bottom) failures.push('tracker rows overflow');
    }
    document.querySelector('#hand button')?.scrollIntoView({ block: 'center' });
    for (const button of document.querySelectorAll('#hand button')) {
        const r = button.getBoundingClientRect();
        if (document.elementFromPoint(r.left + 6, r.top + 18)?.closest('button') !== button) failures.push(`hand card ${button.dataset.card} is covered`);
    }
    scrollTo(0, 0);
    // On a desktop-sized window everything, the play button included, fits without scrolling.
    if (innerWidth >= 1024 && innerHeight >= 600 && (root.scrollHeight > innerHeight || rect('#playBtn').bottom > innerHeight)) failures.push('a desktop window has to scroll');
    return failures;
}

const state = page => page.evaluate(() => ({
    trick: game.round.trick, over: game.round.over, hand: game.handCards().map(card => card.id), picks: game.round.picks.map(card => card && card.id),
    rows: game.round.rows.map(row => row.map(card => card.id)), penalty: game.round.penalty.slice(), selected: game.selected,
    choosingRow: game.choosingRow(), modal: game.modal && game.modal.id, undo: game.undoStack.length,
    info: document.getElementById('selectionInfo').textContent, coach: document.getElementById('coachAdvice').textContent,
    rowsShown: [...document.querySelectorAll('#rows .pp-row')].map(row => [...row.querySelectorAll('.pp-slot [data-card]')].map(el => el.dataset.card)),
    handShown: [...document.querySelectorAll('#hand button')].map(el => el.dataset.card)
}));
const myTurn = page => page.waitForFunction(() => game.canPick() || game.choosingRow() || (game.round.over && !!game.modal));
const botsReady = page => page.waitForFunction(() => game.round.picks.slice(1).every(Boolean));
const card = id => `#hand button[data-card="${id}"]`;
const rowTag = n => `#rows .pp-row[data-row="${n}"] .pp-row-tag`;

const customDeal = (page, rowNumbers, starts, botTricks = []) => page.evaluate(({ rowNumbers, starts, botTricks }) => {
    game.newRound();
    clearTimeout(game.timer);
    const rows = rowNumbers.map(PaiPai.cardOf), hands = starts.map(numbers => numbers.map(PaiPai.cardOf));
    const reserved = new Set([...rows, ...hands.flat()]);
    const rest = PaiPai.createDeck().filter(card => !reserved.has(card));
    for (const hand of hands) while (hand.length < PaiPai.HAND_SIZE) hand.push(rest.shift());
    game.round = new PaiPai.Round({ rows, hands });
    game.dealt = { rows: game.round.rows.map(row => row[0].id), hands: game.round.hands.map(hand => hand.map(card => card.id)) };
    if (botTricks.length) {
        const choose = PaiPai.chooseCard;
        PaiPai.chooseCard = (view, options) => botTricks[game.round.trick]
            ? PaiPai.cardOf(botTricks[game.round.trick][view.seat - 1]) : choose(view, options);
    }
    game.render();
    game.flow(50);
}, { rowNumbers, starts, botTricks });

async function checkSixthCard(browser) {
    const page = await open(browser, 1366, 768);
    await customDeal(page, [21, 40, 60, 80], [[22, 26], [23, 25], [24, 61], [41, 81]], [[23, 24, 41], [25, 61, 81]]);
    await botsReady(page);
    assert.equal(await page.$$eval('#stage .pp-back', backs => backs.length), 3);
    assert.equal(await page.$('#stage [data-card]'), null);
    await page.click(card(22));
    await page.click('#playBtn');
    await myTurn(page);
    assert.deepEqual((await state(page)).rowsShown[0], ['21', '22', '23', '24']);
    await botsReady(page);
    await page.click(card(26));
    assert.match((await state(page)).info, /1 個未見的牌號/);
    await page.click('#playBtn');
    await myTurn(page);
    const s = await state(page);
    assert.deepEqual(s.rowsShown[0], ['26']);
    assert.deepEqual(s.penalty, [10, 0, 0, 0]);
    await page.click('#recordMoreBtn');
    const entries = await page.$$eval('#fullRecord .log-trick:first-child .log-row', rows => rows.map(el => el.textContent));
    assert.match(entries[0], /東家25/);
    assert.match(entries[1], /您26.*第六張，收走 5 張 \+10 分/);
    assert.deepEqual(page.failures, []);
    await page.close();
}

async function run() {
    const browser = await puppeteer.launch({ headless: true, executablePath: process.env.GAME_CHROME, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
        for (const [width, height] of SIZES) {
            const page = await open(browser, width, height);
            for (const [stage, tricks] of [['start', 0], ['middle', 5], ['late', 9]]) {
                await advance(page, tricks);
                const failures = await page.evaluate(measure);
                assert.deepEqual(failures, [], `${stage} at ${width} × ${height}: ${failures.join(', ')}`);
            }
            assert.deepEqual(page.failures, []);
            await page.close();
        }

        await checkSixthCard(browser);
        const page = await open(browser, 1366, 768, 8);
        await botsReady(page);
        let s = await state(page);
        assert.equal(s.handShown.length, 10);
        assert.deepEqual(s.rowsShown, s.rows);
        const tracker = () => page.$eval('.gz-tracker .gz-deck', el => ['mine', 'out', 'live'].map(state => el.querySelectorAll('.is-' + state).length));
        assert.deepEqual(await tracker(), [10, 4, 90]);

        // A click previews, a second click on the same card plays it; the button does the same.
        await page.click(card(s.hand[6]));
        s = await state(page);
        assert.equal(s.selected, s.hand[6]);
        assert.equal(s.picks[0], null);
        assert.match(s.info, /會接在第 \d 排|比四排的排尾都小|已經滿了/);
        await page.keyboard.press('Escape');
        assert.equal((await state(page)).selected, null);
        const first = s.hand[6];
        await page.click(card(first));
        await page.click(card(first));
        assert.ok(!(await state(page)).hand.includes(first));
        await myTurn(page);
        if ((await state(page)).choosingRow) { await page.click(rowTag(0)); await myTurn(page); }
        s = await state(page);
        assert.equal(s.trick, 1);
        assert.deepEqual(s.rowsShown, s.rows);
        await botsReady(page);
        await page.click(card(s.hand[0]));
        await page.click('#playBtn');
        await myTurn(page);
        if ((await state(page)).choosingRow) { await page.click('#rows .pp-row[data-row="1"] .pp-slot'); await myTurn(page); }

        // The coach, then taking everything of this trick back.
        await botsReady(page);
        const before = await state(page);
        await page.click('#hintBtn');
        s = await state(page);
        assert.match(s.coach, /^教練建議　出 /);
        const advised = s.selected;
        await page.click('#hintBtn');
        assert.match((await state(page)).coach, /^其他選擇（第 2 順位）/);
        await page.click(card(advised));
        await page.click(card(advised));
        await myTurn(page);
        if ((await state(page)).choosingRow) { await page.click(rowTag(2)); await myTurn(page); }
        while ((await state(page)).undo > before.undo) await page.click('#undoBtn');
        s = await state(page);
        assert.deepEqual([s.hand, s.rows, s.penalty, s.picks, s.trick], [before.hand, before.rows, before.penalty, before.picks, before.trick]);
        assert.deepEqual([s.rowsShown, s.handShown], [s.rows, s.hand]);

        // Keys: down from the toolbar to the hand, right along it, space selects, Enter plays.
        await page.keyboard.press('ArrowDown');
        const entered = await page.evaluate(() => document.activeElement.dataset.card);
        assert.ok(s.hand.includes(entered));
        await page.keyboard.press('ArrowRight');
        const focused = await page.evaluate(() => document.activeElement.dataset.card);
        assert.equal(s.hand.indexOf(focused), Math.min(s.hand.indexOf(entered) + 1, s.hand.length - 1));
        await page.keyboard.press(' ');
        assert.equal((await state(page)).selected, focused);
        await page.keyboard.press('Enter');
        assert.ok(!(await state(page)).hand.includes(focused));
        await myTurn(page);

        // Card 1 is lower than every row. The coach suggests 57, worth one point on the third row.
        await customDeal(page, [11, 20, 57, 99], [[1, 2, 14, 28, 39, 53, 64, 77, 85, 104], [], [], []]);
        await botsReady(page);
        await page.keyboard.press('ArrowRight');     // keyboard mode
        await page.click(card(1));
        assert.match((await state(page)).info, /比四排的排尾都小/);
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => game.choosingRow());
        assert.match((await state(page)).info, /您的 1 比四排都小，請按想收走的那一排/);
        assert.equal(await page.$$eval('#rows .pp-row-tag:enabled', tags => tags.length), 4);
        assert.equal(await page.$eval('#playBtn', button => button.disabled), true);
        await page.waitForFunction(() => document.activeElement.matches('.pp-row-tag[data-row="0"]'));
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('ArrowDown');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.row), '2');
        await page.click('#hintBtn');
        assert.match((await state(page)).coach, /^教練建議　收第 3 排（\+1 分）/);
        await page.focus(rowTag(2));
        await page.keyboard.press('Enter');
        await myTurn(page);
        s = await state(page);
        assert.equal(s.penalty[0], 1);
        assert.equal(s.rows[2][0], '1');
        assert.equal(await page.$$eval('#rows .pp-row-tag:enabled', tags => tags.length), 0);
        await page.click('#undoBtn');
        assert.equal((await state(page)).choosingRow, true, 'taking back returns to the choice of a row');
        await page.click(rowTag(2));
        await myTurn(page);

        // The windows, then the rest of the round with clicks.
        await page.click('.table-menu > summary');
        await page.click('#rulesBtn');
        assert.equal((await state(page)).modal, 'rulesDialog');
        assert.ok(await page.$('#rulesDialog .game-theme-setting select'));
        await page.keyboard.press('Escape');
        await page.click('#recordMoreBtn');
        assert.match(await page.$eval('#fullRecord', el => el.textContent), /比四排都小，收走 1 張 \+1 分/);
        await page.click('#recordDialog .close');
        for (let guard = 0; guard < 40; guard++) {
            await myTurn(page);
            s = await state(page);
            if (s.over) break;
            if (s.choosingRow) await page.click(rowTag(guard % 4));
            else { await page.click(card(s.hand[guard % s.hand.length])); await page.click('#playBtn'); }
        }
        s = await state(page);
        assert.deepEqual([s.over, s.modal, s.hand.length], [true, 'scoreDialog', 0]);
        assert.equal(s.trick, 10);
        assert.deepEqual(await tracker(), [0, 44, 60]);
        assert.equal(await page.$eval('#nextBtn', button => button.hidden), false);
        await page.click('#nextBtn');
        s = await state(page);
        assert.deepEqual([s.over, s.modal, s.hand.length], [false, null, 10]);
        assert.deepEqual(page.failures, []);
        console.log(`Pai Pai Zhan: layout at ${SIZES.length} window sizes, mouse, keyboard, coach and take-back passed.`);
    } finally {
        await browser.close();
    }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
