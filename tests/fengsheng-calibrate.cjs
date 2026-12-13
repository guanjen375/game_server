'use strict';
// node tests/fengsheng-calibrate.cjs [games] [first seed] [rules version]
// node tests/fengsheng-calibrate.cjs --validate [games] [first seed] [rules version]
// Standard output is the generated browser/Node data module, or the held-out reliability scores.
const { Match } = require('../games/assets/fengsheng.js');
const previousCounts = require('../games/assets/fengsheng-policy-counts.js');
const v32Counts = require('../games/assets/fengsheng-policy-counts-v32.js');
const { probeKinds, campColors } = require('../games/assets/fengsheng-data.js');
const { handContext, scoreContext, evidenceScale } = require('../games/assets/fengsheng-policy.js');
const validate = process.argv[2] === '--validate';
const [games = validate ? 160 : 400, first = validate ? 49000 : 31000, version = validate ? 25 : 24] =
    process.argv.slice(validate ? 3 : 2).map(Number);
if (![games, first, version].every(Number.isSafeInteger) || games < 1 || version < (validate ? 25 : 15))
    throw Error('Expected a positive game count, numeric seed and compatible eight-seat rules version');
const seats = Array.from({ length: 8 }, (_, i) => ({ ai: true, name: 'BOT ' + (i + 1) }));
const counts = {};
let current;
function sample(context, color) {
    let key = '';
    for (const part of context.keys) {
        key += (key ? ':' : '') + part;
        const row = current[key] ||= [0, 0, 0, 0];
        row[color == null ? 3 : context.index(color)]++;
    }
}

class CalibrationMatch extends Match {
    // Use the preceding calibration for self-play so its replacement can be reproduced from these seeds.
    get policyCounts() { return this.rulesVersion >= 43 ? v32Counts : previousCounts; }

    // Estimate action likelihoods on uniform lineups so private draft preferences cannot become evidence.
    pickOpening() { return null; }
    factionBotRoster(shuffled) { return shuffled; }

    *resolveProbe(actor, id, target) {
        if (this.rulesVersion < 32) {
            sample(handContext(this, actor, target, 'probe', actor.hand.length + 1),
                campColors[probeKinds[this.cards[id].probe].targetRole]);
        }
        yield* super.resolveProbe(actor, id, target);
    }

    sendChoiceEvidence(tr) {
        const actor = this.players[tr.sender], target = this.players[tr.intended];
        const aimed = tr.delivery === '直達';
        const candidates = aimed ? this.alivePlayers().filter(p => p !== actor) : [target];
        for (const q of candidates) {
            const context = handContext(this, actor, q, tr.blade ? 'blade' : tr.delivery, actor.hand.length + 1);
            sample(context, q === target ? this.cards[tr.cardId].color : null);
        }
        return super.sendChoiceEvidence(tr);
    }

    move(seat, move) {
        const tr = this.transit;
        if (tr) {
            const actor = this.players[seat], options = this.prompt.options;
            for (const [prefix, label] of [['intercept/', '截獲'], ['lure/', '調虎離山']]) {
                if (!options.some(o => o.key.startsWith(prefix))) continue;
                const impact = this.transitActionValue(actor, actor, label);
                const gain = impact + this.interferenceDrawValue(actor, tr, label, impact);
                const reserve = this.rulesVersion >= 43 ? this.contestCardReserve(actor) : 0;
                sample(scoreContext(label, gain - reserve), move.key.startsWith(prefix) ? '紅' : null);
            }
            if (move.key === 'accept' || move.key === 'reject') {
                const take = options.find(o => o.key === 'accept'), pass = options.find(o => o.key === 'reject');
                if (take && pass) sample(scoreContext('receive', take.score - pass.score), move.key === 'accept' ? '紅' : null);
            }
        }
        if (tr && this.prompt.options.some(o => o.key.startsWith('swap/'))) {
            const actor = this.players[seat], holder = this.players[tr.holder];
            const old = this.transitColor(tr, seat);
            const context = handContext(this, actor, holder, 'swap', actor.hand.length, old);
            sample(context, move.key.startsWith('swap/') ? this.cards[Number(move.key.slice(5))].color : null);
        }
        return super.move(seat, move);
    }
}

class ValidationMatch extends Match {
    event(kind, actor, ...rest) {
        const id = super.event(kind, actor, ...rest);
        if (kind !== 'turn') return id;
        const { probs, dealPrior } = this.inferRoles(actor, false);
        for (const q of this.alivePlayers()) {
            const actual = this.factions.indexOf(q.role);
            const row = this.factions.map(r => probs[q.i][r]), prior = this.factions.map(r => dealPrior[q.i][r]);
            if (row.filter(p => p > 0).length < 2) continue;
            for (const scale of [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.5, 1]) {
                const weights = prior.map((p, i) => p ? p * (row[i] / p) ** (scale / evidenceScale) : 0);
                const sum = weights.reduce((a, b) => a + b);
                const scored = weights.map(v => v / sum);
                const entry = current[scale] ||= [0, 0, 0, 0];
                entry[0]++;
                entry[1] += Number(Math.max(...scored) > scored[actual] + 1e-12);
                entry[2] += scored.reduce((err, v, i) => err + (v - Number(i === actual)) ** 2, 0) / 2;
                entry[3] += Number(scored[actual] <= 0.01);
            }
        }
        return id;
    }
}

const skipped = [], Table = validate ? ValidationMatch : CalibrationMatch;
for (let seed = first; seed < first + games; seed++) {
    current = {};
    const game = new Table(seats, seed, version);
    while (game.prompt && !game.winner && game.actions.length < 2000) game.move(game.prompt.seat, game.bot());
    if (!game.winner) skipped.push(seed);
    else for (const [key, values] of Object.entries(current)) {
        const row = counts[key] ||= [0, 0, 0, 0];
        values.forEach((n, i) => { row[i] += n; });
    }
}
if (validate) {
    const results = Object.fromEntries(Object.entries(counts).map(([scale, [predictions, wrong, squaredError, wrongAt99]]) =>
        [scale, { predictions, wrong, squaredError, wrongAt99 }]));
    console.log(JSON.stringify({ version, games, first, skipped, results }, null, 2));
    return;
}
console.log('// Generated by tests/fengsheng-calibrate.cjs ' + [games, first, version].join(' ') + '. Skipped seeds: ' + JSON.stringify(skipped));
console.log("(() => {\n    'use strict';\n    const counts = {");
const entries = Object.entries(counts).sort(([a], [b]) => a < b ? -1 : Number(a !== b));
entries.forEach(([key, row], i) => console.log('        ' + JSON.stringify(key) + ': ' + JSON.stringify(row) + (i + 1 < entries.length ? ',' : '')));
const globalName = version >= 43 ? 'FengshengPolicyCountsV43' : version >= 32 ? 'FengshengPolicyCountsV32' : 'FengshengPolicyCounts';
console.log("    };\n    if (typeof module === 'object') module.exports = counts;\n    else window." + globalName + " = counts;\n})();");
