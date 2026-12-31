'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../games/assets/fengsheng-data.js');
const { currentRulesVersion } = require('../games/assets/fengsheng.js');
const { TARGET, BATCH, MAX_STEPS, trial, summarize, describeDeck, timing, render, acquire, loadRows,
    workerBudget } = require('./fengsheng-benchmark.cjs');

test('the public benchmark shows UTC+8 to the second, including midnight rollover', () => {
    const report = { version: currentRulesVersion, ...describeDeck(D.cardsForVersion(currentRulesVersion)),
        ...summarize([]), ...timing(0, 0, TARGET) };
    const show = updatedAt => render({ ...report, updatedAt }).split('\n')[1];
    assert.match(show('2026-12-21T13:17:31.597Z'), /更新時間 2026-12-21 21:17:31（UTC\+8）$/);
    assert.match(show('2026-12-31T16:00:00.999Z'), /更新時間 2027-01-01 00:00:00（UTC\+8）$/);
    assert.equal(BATCH, 10000);
});

test('simulation parallelism scales with available CPUs and backs off under load', () => {
    assert.equal(workerBudget(1, 1), 1);
    assert.equal(workerBudget(4, 1), 2);
    assert.equal(workerBudget(12, 1), 4);
    assert.equal(workerBudget(60, 1), 20);
    assert.equal(workerBudget(60, 0.4), 12);
    assert.equal(workerBudget(60, 0), 1);
});

test('v128 reports 4/7/4 調包 and keeps every other count from v127', () => {
    const deck = describeDeck(D.cardsForVersion(128));
    const others = version => describeDeck(D.cardsForVersion(version)).deckComposition.types.filter(t => t.name !== '調包');
    assert.equal(deck.deckSize, 70);
    assert.deepEqual(deck.deckComposition.totals, [21, 28, 21]);
    assert.deepEqual(deck.swaps, [4, 7, 4]);
    assert.deepEqual(others(128), others(127));
    assert.match(render({ version: 128, ...deck, ...summarize([]) }), /調包\s+4／7／4（15 張）/);
});

test('v132 keeps 70 cards and changes only the colors of 調包', () => {
    const deck = describeDeck(D.cardsForVersion(132));
    const old = describeDeck(D.cardsForVersion(131));
    assert.deepEqual(old.swaps, [4, 7, 4]);
    assert.equal(deck.deckSize, 70);
    assert.deepEqual(deck.deckComposition.totals, [20, 30, 20]);
    assert.deepEqual(deck.swaps, [3, 9, 3]);
    const others = report => report.deckComposition.types.filter(t => t.name !== '調包');
    assert.deepEqual(others(deck), others(old));
    assert.match(render({ version: 132, ...deck, ...summarize([]) }), /調包\s+3／9／3（15 張）/);
});

for (const [version, totals, counts] of [[134, [22, 26, 22], [5, 2, 5]], [135, [21, 27, 21], [4, 3, 4]], [138, [22, 27, 22], [5, 3, 5]]])
test('v' + version + ' changes only 直達情報 to ' + counts.join('/'), () => {
    const deck = describeDeck(D.cardsForVersion(version));
    const old = describeDeck(D.cardsForVersion(133));
    assert.equal(deck.deckSize, totals.reduce((sum, n) => sum + n));
    assert.deepEqual(deck.deckComposition.totals, totals);
    const direct = report => report.deckComposition.types.find(t => t.name === '直達情報').counts;
    assert.deepEqual(direct(old), [3, 6, 3]);
    assert.deepEqual(direct(deck), counts);
    const others = report => report.deckComposition.types.filter(t => t.name !== '直達情報');
    assert.deepEqual(others(deck), others(old));
    const line = render({ version, ...deck, ...summarize([]) }).split('\n').find(row => row.includes('直達情報'));
    assert.ok(line.includes(counts.join('／') + '（' + counts.reduce((sum, n) => sum + n) + ' 張）'));
});

test('v146 reports 80 cards with six red, three black and six blue 調虎離山', () => {
    const deck = describeDeck(D.cardsForVersion(146));
    assert.equal(deck.deckSize, 80);
    assert.deepEqual(deck.deckComposition.totals, [26, 28, 26]);
    const others = report => report.deckComposition.types.filter(t => t.name !== '調虎離山');
    assert.deepEqual(others(deck), others(describeDeck(D.cardsForVersion(145))));
    assert.match(render({ version: 146, ...deck, ...summarize([]) }), /調虎離山\s+6／3／6（15 張）/);
});

test('v107 reports the live deck, elapsed time and ETA based on completed games', () => {
    const deck = describeDeck(D.cardsForVersion(107));
    assert.deepEqual(deck.deckComposition.totals, [21, 27, 21]);
    assert.deepEqual(deck.swaps, [4, 6, 4]);
    assert.deepEqual(deck.deckComposition.types.find(t => t.name === '真偽莫辨').counts, [0, 1, 0]);
    const report = { version: 107, ...deck, ...summarize([]) };
    assert.match(render({ ...report, ...timing(0, 0, TARGET) }), /已進行 0 秒.*預估剩餘 估算中/);
    const progress = timing(3600000, 10000, TARGET);
    assert.deepEqual(progress, { elapsedMs: 3600000, remainingMs: 14400000 });
    assert.match(render({ ...report, ...progress }), /已進行 1 小時 0 分 0 秒.*預估剩餘 4 小時 0 分 0 秒/);
    assert.equal(timing(9999, TARGET, TARGET).remainingMs, 0);
});

test('v106 reports all 69 cards by name in red, black, blue order, combining every 試探', () => {
    const deck = describeDeck(D.cardsForVersion(106));
    const { colors, totals, types } = deck.deckComposition;
    assert.equal(deck.deckSize, 69);
    assert.deepEqual(deck.swaps, [4, 5, 4]);
    assert.deepEqual(colors, ['紅', '黑', '藍']);
    assert.deepEqual(totals, [22, 25, 22]);
    assert.equal(types.length, 7);
    assert.deepEqual(Object.fromEntries(types.map(t => [t.name, t.counts])), {
        試探: [8, 4, 8], 調包: [4, 5, 4], 直達情報: [3, 6, 3], 退回: [3, 2, 3],
        截獲: [1, 6, 1], 調虎離山: [2, 2, 2], 真偽莫辨: [1, 0, 1]
    });
    const text = render({ version: 106, ...deck, ...summarize([]) });
    assert.match(text, /紅／黑／藍\s+22／25／22/);
    for (const { name, counts, total } of types) {
        assert.equal(total, counts.reduce((a, b) => a + b));
        assert.equal(text.split(name).length, 2);
        assert.ok(text.replace(/\s/g, '').includes(name + counts.join('／') + '（' + total + '張）'));
    }
});

test('the complete benchmark schedule has distinct seeds and legal, reproducible eight-seat openings', () => {
    const seeds = new Set(), lineups = new Set(), heroes = new Set(), soyHeroes = new Set();
    const first = new Array(8).fill(0), independent = new Array(8).fill(0);
    const names = D.heroesForVersion(currentRulesVersion);
    assert.equal(TARGET, 50000);
    assert.equal(MAX_STEPS, 10000);
    assert.equal(trial(1).seed, 3316924980);
    assert.deepEqual(trial(100), trial(100));
    for (let n = 1; n <= TARGET; n++) {
        const { seed, opening } = trial(n);
        seeds.add(seed);
        lineups.add(JSON.stringify(opening));
        assert.equal(D.hasMaRosePair(opening), false);
        assert.deepEqual(opening.roles.slice().sort(), D.roles.slice().sort());
        assert.equal(new Set(opening.heroes).size, 8);
        first[opening.firstSeat]++;
        opening.heroes.forEach((name, i) => {
            const role = opening.roles[i];
            assert.ok(D.canDraftHero(names[name], { ai: true, role }, currentRulesVersion));
            if (role === '打醬油') {
                independent[i]++;
                soyHeroes.add(name);
            } else heroes.add(name);
        });
    }
    assert.equal(seeds.size, TARGET);
    assert.equal(lineups.size, TARGET);
    assert.equal(heroes.size, 16);
    assert.deepEqual(soyHeroes, heroes);
    assert.ok(first.every(n => n / TARGET > .10 && n / TARGET < .15));
    assert.ok(independent.every(n => n / TARGET > .22 && n / TARGET < .28));
});

function row(number, winner) {
    const { seed, opening: { firstSeat, heroes, roles } } = trial(number);
    const r = roles.map(role => D.campColors[role] || '醬');
    return { number, seed, first: firstSeat, heroes, roles: r, winner, turns: 15, rounds: 2,
        finisher: r.lastIndexOf(winner), dead: [r.indexOf('醬'), r.indexOf(winner)],
        missions: [r.indexOf('醬')], steps: winner ? 225 : MAX_STEPS };
}

test('each completed game gives three wins including a dead teammate, two separate mission results, and no timeout loss', () => {
    const sample = row(1, '紅');
    const first = summarize([sample, row(2, null)], 2);
    assert.equal(first.status, 'partial');
    assert.deepEqual(first.skipped, [2]);
    assert.equal(first.completed, 1);
    assert.equal(first.comeback.wins, 1);
    const red = first.rankings.find(h => h.name === sample.heroes[sample.dead[1]]);
    assert.equal(red.rate, 1);
    assert.equal(red.red.wins, 1);
    assert.equal(red.blue.rate, null);
    assert.ok(red.interval[0] > 0 && red.interval[0] < 1);
    const soy = first.rankings.find(h => h.name === sample.heroes[sample.dead[0]]);
    assert.equal(soy.games, 0);
    assert.equal(soy.rate, null);
    assert.equal(soy.independent.wins, 1);
    const full = summarize([sample, row(2, null), row(3, '藍')], 2);
    assert.equal(full.status, 'complete');
    assert.equal(full.attempts, 3);
    assert.equal(full.red.rate, .5);
    assert.equal(full.rankings.reduce((s, h) => s + h.games, 0), 12);
    assert.equal(full.rankings.reduce((s, h) => s + h.wins, 0), 6);
    assert.equal(full.rankings.reduce((s, h) => s + h.independent.games, 0), 4);
});

test('v120 keeps draws on resume and credits neither side, without treating the round limit as elimination', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsheng-draw-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'matches.ndjson');
    const limit = { rounds: D.roundLimit, roundLimit: true, finisher: null, dead: [] };
    const rows = [{ ...row(1, '平手'), ...limit }, { ...row(2, '紅'), ...limit }, { ...row(3, '藍'), finisher: null }];
    fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
    const r = summarize(loadRows(file), 3);
    assert.equal(r.status, 'complete');
    assert.deepEqual(r.skipped, []);
    assert.equal(r.draws, 1);
    assert.equal(r.roundLimit, 2);
    assert.equal(r.elimination.wins, 1);
    assert.equal(r.red.rate, 1 / 3);
    assert.equal(r.blue.rate, 1 / 3);
    assert.equal(r.rankings.reduce((s, h) => s + h.games, 0), 18);
    assert.equal(r.rankings.reduce((s, h) => s + h.wins, 0), 6);
    assert.equal(r.rankings.reduce((s, h) => s + h.independent.wins, 0), 3);
    assert.match(render({ version: 120, ...describeDeck(D.cardsForVersion(120)), ...r }),
        new RegExp('第 ' + D.roundLimit + ' 輪結算 2 局，其中平手 1 局'));
});

test('one writer, safe tail recovery and no duplicate or changed openings on resume', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fengsheng-sample-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const lock = path.join(root, 'worker.pid');
    assert.equal(acquire(lock), true);
    assert.equal(acquire(lock), false);
    fs.writeFileSync(lock, '2147483647');
    assert.equal(acquire(lock), true);
    const file = path.join(root, 'matches.ndjson');
    const one = row(1, '藍'), line = JSON.stringify(one) + '\n';
    fs.writeFileSync(file, line + '{"number":2');
    assert.deepEqual(loadRows(file), [one]);
    assert.equal(fs.readFileSync(file, 'utf8'), line);
    fs.appendFileSync(file, line);
    assert.throws(() => loadRows(file), /無法核對/);
    fs.writeFileSync(file, JSON.stringify({ ...one, first: -1 }) + '\n');
    assert.throws(() => loadRows(file), /無法核對/);
    // Only an explicit failure or reaching the step limit permits a missing winner.
    const unfinished = { ...one, winner: null };
    for (const bad of [unfinished, { ...unfinished, error: '' }, { ...one, error: 'failed' }]) {
        fs.writeFileSync(file, JSON.stringify(bad) + '\n');
        assert.throws(() => loadRows(file), /無法核對/);
    }
});
