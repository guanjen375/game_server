'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const D = require('../games/assets/fengsheng-data.js');
const { currentRulesVersion } = require('../games/assets/fengsheng.js');
const { TARGET, MAX_STEPS, trial, summarize, acquire, loadRows } = require('./fengsheng-benchmark.cjs');

test('the complete benchmark schedule has distinct seeds and legal, reproducible eight-seat openings', () => {
    const seeds = new Set(), lineups = new Set(), heroes = new Set();
    const first = new Array(8).fill(0), independent = new Array(8).fill(0);
    const names = D.heroesForVersion(currentRulesVersion);
    assert.equal(TARGET, 10000);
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
            if (role === '打醬油') independent[i]++;
            else heroes.add(name);
        });
    }
    assert.equal(seeds.size, TARGET);
    assert.equal(lineups.size, TARGET);
    assert.equal(heroes.size, 16);
    assert.ok(first.every(n => n > 1000 && n < 1500));
    assert.ok(independent.every(n => n > 2200 && n < 2800));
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
});
