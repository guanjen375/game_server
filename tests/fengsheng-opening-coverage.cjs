'use strict';

// Compare the same seats, faction draws and human picks across both rules versions.
const assert = require('node:assert/strict');
const D = require('../games/assets/fengsheng-data.js');
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const samples = Number(process.argv[2] ?? 5000);
if (!Number.isSafeInteger(samples) || samples < 1) throw Error('Usage: node tests/fengsheng-opening-coverage.cjs [samples]');
const heroes = Object.values(D.heroes).filter(h =>
    [64, currentRulesVersion].every(v => D.canDraftHero(h, { ai: true, role: '潛伏戰線' }, v))).map(h => h.name);
class Deal extends Match {
    recordSeatReports() {}
    *run() {}
}
let state = 11133;
const random = () => (state = (Math.imul(1664525, state) + 1013904223) >>> 0) / 2 ** 32;
const percent = n => (100 * n / samples).toFixed(2) + '%';
console.log('每種人數 ' + samples + ' 桌，真人從 ' + heroes.length + ' 位 BOT 可用角色均勻選取，座位自 1 號起連坐');
console.log('真人數\tv64 完全\tv' + currentRulesVersion + ' 完全\t相近\t合計\t一般');
for (let humans = 1; humans <= 6; humans++) {
    const seats = D.roles.map((_, i) => ({ ai: i >= humans, name: String(i) }));
    const counts = { pool: 0, adapted: 0, unmatched: 0 };
    let original = 0;
    for (let i = 0; i < samples; i++) {
        const seed = Math.floor(random() * 2 ** 32);
        const old = new Deal(seats, seed, 64);
        const game = new Deal(seats, seed);
        const picks = game.shuffle(heroes.slice(), random).slice(0, humans);
        for (const [seat, hero] of picks.entries()) {
            assert.equal(old.players[seat].role, game.players[seat].role);
            assert.ok(old.move(seat, { hero }) && game.move(seat, { hero }));
        }
        if (old.opening) original++;
        assert.ok(Object.hasOwn(counts, game.openingStatus), game.openingStatus);
        counts[game.openingStatus]++;
    }
    console.log([humans, ...[original, counts.pool, counts.adapted, counts.pool + counts.adapted, counts.unmatched].map(percent)].join('\t'));
}
