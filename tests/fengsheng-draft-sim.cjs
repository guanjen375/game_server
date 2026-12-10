'use strict';

// random and human-only measure strengths under a uniform draft. Use live to validate the released dealer.
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const D = require('../games/assets/fengsheng-data.js');

const [games = 4000, firstSeed = 60000, version = currentRulesVersion, maxSteps = 2000] = process.argv.slice(2, 6).map(Number);
const mode = process.argv[6] || 'random';
if (![games, firstSeed, version, maxSteps].every(Number.isSafeInteger) || games < 1 || firstSeed < 0 ||
    firstSeed + games > 2 ** 32 || version < 15 || version > currentRulesVersion || maxSteps < 1 ||
    !['random', 'human-only', 'live'].includes(mode)) {
    throw Error('Usage: node tests/fengsheng-draft-sim.cjs games firstSeed version maxSteps [random|human-only|live]');
}

const seats = D.roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
const restricted = Object.entries(D.heroesForVersion(version)).filter(([name, hero]) =>
    hero.special || D.humanOnlyClassicHeroes(version).includes(name)).map(([name]) => name);

// Measure the unbalanced draft under the selected gameplay rules. The optional
// second cohort fixes one otherwise unobservable hero. All eight seats still play as BOTs.
class CalibrationMatch extends Match {
    launch() {
        if (mode === 'human-only') {
            if (!restricted.length) throw Error('No human-only heroes in this rules version');
            const factionSeats = this.players.filter(p => D.campColors[p.role]);
            this.sampleSeat = factionSeats[Math.floor(this.seed / restricted.length) % factionSeats.length].i;
            this.sampleHero = restricted[this.seed % restricted.length];
            this.assignHero(this.players[this.sampleSeat], this.sampleHero);
        }
        super.launch();
    }

    // Calibration uses uniformly shuffled faction heroes, including after a new draft model ships.
    factionBotRoster(shuffled) {
        return shuffled;
    }
}

const Table = mode === 'live' ? Match : CalibrationMatch;
const heroes = {};
const skipped = [];
let totalTurns = 0;
let firstRoundWins = 0;
for (let seed = firstSeed; seed < firstSeed + games; seed++) {
    const match = new Table(seats, seed, version);
    while (!match.winner && match.prompt && match.actions.length < maxSteps) {
        if (!match.move(match.prompt.seat, match.bot())) throw Error('Invalid BOT move at seed ' + seed);
    }
    if (!match.winner) {
        skipped.push({ seed, turn: match.turnNo, steps: match.actions.length });
        continue;
    }
    totalTurns += match.turnNo;
    if (match.roundNo === 1) firstRoundWins++;
    const sample = mode === 'human-only' ? [match.players[match.sampleSeat]] : match.players.filter(p => D.campColors[p.role]);
    for (const p of sample) {
        const hero = mode === 'human-only' ? match.sampleHero : p.hero;
        const row = heroes[hero] ||= { wins: 0, games: 0 };
        row.games++;
        if (p.role === match.winner) row.wins++;
    }
}
for (const row of Object.values(heroes)) row.winRate = 100 * row.wins / row.games;
console.log(JSON.stringify({ mode, version, firstSeed, games, maxSteps, completed: games - skipped.length,
    skipped, heroes, totalTurns, firstRoundWins }, null, 2));
