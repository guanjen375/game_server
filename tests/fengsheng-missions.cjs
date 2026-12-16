'use strict';

// Same seats, heroes, starting hands and first turn. Only compare games both versions finish.
const assert = require('node:assert/strict');
const { Match } = require('../games/assets/fengsheng.js');
const { roles, campColors } = require('../games/assets/fengsheng-data.js');
const [games = 1000, firstSeed = 8200000] = process.argv.slice(2).map(Number);
if (![games, firstSeed].every(Number.isSafeInteger) || games < 1 || firstSeed < 0 || firstSeed + games > 2 ** 32)
    throw Error('Usage: node tests/fengsheng-missions.cjs [games] [firstSeed]');
const seats = roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
class AuditMatch extends Match {
    factionBotRoster(shuffled) { return shuffled; }
    recordSeatReports() {}
    noteMission(p) {
        super.noteMission(p);
        if (this.completedMissions?.has(p.i)) (this.completedAt ||= {})[p.i] ??= this.sequence;
    }
}

const summary = () => ({ redWins: 0, blueWins: 0, eliminations: 0, trueIntel: 0, independentTrue: 0,
    independentSends: 0, contestedByCamp: 0 });
const report = { games, firstSeed, completed: 0, v81: summary(), v82: summary(), missions: {} };
const contested = new Set(['intercept', 'swap', 'lure']);
function tally(m, totals) {
    totals.redWins += Number(campColors[m.winner] === '紅');
    totals.blueWins += Number(campColors[m.winner] === '藍');
    totals.eliminations += Number(m.events.findLast(e => e.kind === 'victory').seat === null);
    let independentSend = false;
    for (const e of m.events) {
        if (e.kind === 'transmit') {
            independentSend = !campColors[m.players[e.seat].role];
            if (independentSend) totals.independentSends++;
        }
        if (independentSend && contested.has(e.kind) && campColors[m.players[e.seat].role]) {
            totals.contestedByCamp++;
            independentSend = false;
        }
        if (e.kind !== 'intel' || e.color === '黑') continue;
        totals.trueIntel++;
        if (!campColors[m.players[e.seat].role]) totals.independentTrue++;
    }
    if (m.rulesVersion !== 82) return;
    for (const p of m.players.filter(p => !campColors[p.role])) {
        const row = report.missions[p.hero] ||= { games: 0, met: 0, before: [0, 0, 0], after: [0, 0, 0] };
        row.games++;
        const at = m.completedAt?.[p.i] ?? Infinity;
        if (at < Infinity) row.met++;
        for (const e of m.events) {
            if (e.seat !== p.i) continue;
            const phase = e.id > at ? row.after : row.before;
            if (e.kind === 'transmit') phase[0]++;
            if (e.kind === 'intel' && e.delivery) phase[1]++;
            if (contested.has(e.kind)) phase[2]++;
        }
    }
}
const lineup = m => [m.turn, m.pile, ...m.players.map(p => [p.role, p.hero, p.hand])];
for (let seed = firstSeed; seed < firstSeed + games; seed++) {
    const pair = [81, 82].map(v => new AuditMatch(seats, seed, v, null));
    assert.deepEqual(lineup(pair[0]), lineup(pair[1]));
    for (const m of pair) {
        while (!m.winner && m.prompt && m.actions.length < 2000)
            assert.ok(m.move(m.prompt.seat, m.bot()), 'Invalid BOT action at seed ' + seed);
        if (m.winner) assert.ok(campColors[m.winner]);
    }
    if (!pair.every(m => m.winner)) continue;
    report.completed++;
    tally(pair[0], report.v81);
    tally(pair[1], report.v82);
}
console.log(JSON.stringify(report, null, 2));
