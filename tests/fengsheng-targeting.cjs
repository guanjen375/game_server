'use strict';

// node tests/fengsheng-targeting.cjs [pairs] [firstSeed] [workers]
// Keep seat 0 human for inference and targeting. Use the same BOT policy to play its moves.
const assert = require('node:assert/strict');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { Match } = require('../games/assets/fengsheng.js');
const D = require('../games/assets/fengsheng-data.js');
const seats = D.roles.map((_, i) => ({ name: 'Seat ' + i, ai: i !== 0 }));
const heroes = D.agents.filter(h => D.canDraftHero(h, { ai: true, role: '軍情處' }, 85)).map(h => h.name);
const limits = [1, 1.01, 1.02, 1.03, 1.04, 1.05];

class Audit extends Match {
    recordSeatReports() {}

    skillTargetWithMargin(pick) {
        const next = super.skillTargetWithMargin(pick, this.limit);
        if (next !== pick) {
            const ratio = pick.score === next.score ? 1 :
                Math.max(pick.score, next.score) / Math.min(pick.score, next.score);
            assert(ratio === 1 || (ratio > 1 && ratio < this.limit));
            assert(this.players[this.prompt.seat].ai && !this.players[pick.target].ai && this.players[next.target].ai);
            this.maxUsed = Math.max(this.maxUsed, ratio);
            this.swaps++;
        }
        return next;
    }
}

function play(m, limit) {
    m.limit = limit;
    m.maxUsed = 0;
    m.swaps = 0;
    const role = m.players[0].role;
    let human = 0, teammates = 0, rose = 0;
    while (!m.winner && m.prompt && m.actions.length < 2000) {
        const { seat, harmfulTarget, options } = m.prompt;
        const actor = m.players[seat], move = m.bot();
        if (actor.ai && actor.role !== role && harmfulTarget) {
            const option = options.find(o => o.key === move.key), target = m.players[option.target];
            // Use actual camps only to count decisions that the BOT has already made.
            if (target?.role === role && (harmfulTarget === true || harmfulTarget(target, option.score))) {
                if (target.ai) teammates++;
                else {
                    human++;
                    if (actor.hero === '黑玫瑰') rose++;
                }
            }
        }
        assert(m.move(seat, move));
    }
    if (!m.winner) return null;
    return { completed: 1, human, teammates, rose, swaps: m.swaps, humanWins: +(m.winner === role), redWins: +(m.winner === '潛伏戰線') };
}

function compare(seed) {
    const hero = heroes[seed % heroes.length];
    const base = new Audit(seats, seed, 85);
    assert(base.move(0, { hero }));
    const deal = m => [m.turn, m.players.map(p => [p.role, p.hero, p.hand.slice()]), m.pile.slice()];
    const initial = deal(base);
    const results = { v85: play(base) };
    if (!results.v85) return null;
    for (let i = limits.length - 1; i >= 0;) {
        const m = new Audit(seats, seed, 86, base.opening, base.openingStatus);
        assert(m.move(0, { hero }));
        assert.deepEqual(deal(m), initial);
        const stats = play(m, limits[i]);
        if (!stats) return null;
        if (!stats.swaps) assert.deepEqual(stats, results.v85);
        // A stricter threshold produces identical moves until it excludes an actual switch.
        do {
            results[limits[i--]] = stats;
        } while (i >= 0 && (m.maxUsed <= 1 || limits[i] > m.maxUsed));
    }
    return results;
}

function add(totals, results) {
    for (const [name, stats] of Object.entries(results)) {
        const row = totals[name] ??= {};
        for (const [key, value] of Object.entries(stats)) row[key] = (row[key] || 0) + value;
    }
}

if (isMainThread) {
    const [count = 6000, firstSeed = 8610000, workers = 4] = process.argv.slice(2).map(Number);
    if (![count, firstSeed, workers].every(Number.isSafeInteger) || count < 1 || workers < 1 ||
        firstSeed < 0 || firstSeed + count > 2 ** 32)
        throw Error('Usage: node tests/fengsheng-targeting.cjs [pairs] [firstSeed] [workers]');
    const totals = {};
    for (let i = 0; i < Math.min(workers, count); i++) {
        const worker = new Worker(__filename, { workerData: { i, count, firstSeed, workers } });
        worker.on('message', data => add(totals, data));
        worker.on('exit', code => assert.equal(code, 0));
    }
    process.on('beforeExit', () => console.log(JSON.stringify({ count, firstSeed, totals }, null, 2)));
} else {
    const { i, count, firstSeed, workers } = workerData;
    const totals = {};
    for (let n = i; n < count; n += workers) {
        const results = compare(firstSeed + n);
        if (results) add(totals, results);
    }
    parentPort.postMessage(totals);
}
