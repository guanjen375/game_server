'use strict';

// Hold seats, faction draws and human picks fixed. A prefix isolates the effect of pool size.
const assert = require('node:assert/strict');
const D = require('../games/assets/fengsheng-data.js');
const { Match, currentRulesVersion, openingBand } = require('../games/assets/fengsheng.js');
const samples = Number(process.argv[2] ?? 5000);
const prefix = process.argv[3] == null ? null : Number(process.argv[3]);
const pool = require('../games/assets/fengsheng-openings-v' + currentRulesVersion + '.js');
const full = { ...pool, openings: pool.openings.filter(row => openingBand(row) === 50) };
if (!Number.isSafeInteger(samples) || samples < 1 || process.argv.length > 4 ||
    (prefix != null && (!Number.isSafeInteger(prefix) || prefix < 1 || prefix >= full.openings.length)))
    throw Error('Usage: node tests/fengsheng-opening-coverage.cjs [samples] [prefixSize]');
const referenceVersion = prefix == null ? 64 : currentRulesVersion;
const reference = prefix == null ? undefined : { ...full, openings: full.openings.slice(0, prefix) };
const heroes = Object.values(D.heroes).filter(h =>
    [referenceVersion, currentRulesVersion].every(v => D.canDraftHero(h, { ai: true, role: '潛伏戰線' }, v))).map(h => h.name);
class Deal extends Match {
    recordSeatReports() {}
    *run() {}
}
class ReferenceDeal extends Deal {
    pickOpening() { return super.pickOpening(reference ?? require('./fixtures/fengsheng-openings-v64.cjs')); }
}
let state = 11133;
const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32;
const percent = n => (100 * n / samples).toFixed(2) + '%';
console.log('每種人數 ' + samples + ' 桌，真人從 ' + heroes.length + ' 位 BOT 可用角色均勻選取，座位自 1 號起連坐');
console.log(reference ? '真人數\t' + prefix + ' 組完全\t相近\t合計\t一般\t' + full.openings.length + ' 組完全\t相近\t合計\t一般' :
    '真人數\tv64 完全\tv' + currentRulesVersion + ' 完全\t相近\t合計\t一般');
const rates = c => [c.pool, c.adapted, c.pool + c.adapted, c.unmatched].map(percent);
for (let humans = 1; humans <= 6; humans++) {
    const seats = D.roles.map((_, i) => ({ ai: i >= humans, name: String(i) }));
    const counts = { pool: 0, adapted: 0, unmatched: 0 };
    const original = { ...counts };
    for (let i = 0; i < samples; i++) {
        const seed = Math.floor(random() * 2 ** 32);
        const old = new ReferenceDeal(seats, seed, referenceVersion);
        const game = new Deal(seats, seed);
        const picks = game.shuffle(heroes.slice(), random).slice(0, humans);
        for (const [seat, hero] of picks.entries()) {
            assert.equal(old.players[seat].role, game.players[seat].role);
            assert.ok(old.move(seat, { hero }) && game.move(seat, { hero }));
        }
        const previous = reference ? old.openingStatus : old.opening ? 'pool' : 'unmatched';
        assert.ok(Object.hasOwn(original, previous), previous);
        original[previous]++;
        assert.ok(Object.hasOwn(counts, game.openingStatus), game.openingStatus);
        if (reference && old.opening) {
            assert.ok(game.opening);
            if (previous === 'pool') assert.equal(game.openingStatus, 'pool');
        }
        counts[game.openingStatus]++;
    }
    console.log([humans, ...(reference ? rates(original) : [percent(original.pool)]), ...rates(counts)].join('\t'));
}
