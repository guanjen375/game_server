'use strict';

// node tests/fengsheng-action-audit.cjs [pairs] [first trial] [workers]
// Replay identical benchmark deals. Never load/write the live pool or benchmark checkpoints.
const assert = require('node:assert/strict');
const { availableParallelism } = require('node:os');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { Match } = require('../games/assets/fengsheng.js');
const { roles, campColors } = require('../games/assets/fengsheng-data.js');
const { trial, MAX_STEPS } = require('./fengsheng-benchmark.cjs');
const seats = roles.map((_, i) => ({ ai: true, name: 'BOT ' + (i + 1) }));
const versions = [117, 118];
const opponents = (a, b) => campColors[a.role] && campColors[b.role] && a.role !== b.role;
const totals = () => ({ games: 0, turns: 0, swaps: 0, rivalColor: 0, lastStand: 0, afterIntercept: 0, afterLure: 0, enemyProbeDraws: 0 });

// Ground truth belongs only to this observer after the choice is committed.
class AuditMatch extends Match {
    recordSeatReports() {}

    *runTurn(p) {
        assert.ok(this.players.every(q => q.hand.length <= this.endTurnHandLimit));
        yield* super.runTurn(p);
        if (!this.winner) assert.ok(this.players.every(q => q.hand.length <= this.endTurnHandLimit));
    }

    *drawForSkill(p, skill, count) {
        const before = p.hand.length;
        yield* super.drawForSkill(p, skill, count);
        if (skill === '隔牆有耳' && p.hero === '情報處長' && opponents(p, this.players[this.turn]))
            this.stats.enemyProbeDraws += p.hand.length - before;
    }

    *swapIntel(p, id, tr) {
        const recipient = this.players[tr.holder];
        if (opponents(p, recipient) && this.cards[id].color === campColors[recipient.role]) {
            this.stats.rivalColor++;
            // Independently check the last survivor, the pending retaliation
            // and the absence of a safer swap before the original card is revealed.
            if (this.transitColor(tr, p.i) === '黑' && this.canUseReceiptSkill(recipient, '英雄本色') &&
                this.alivePlayers().filter(q => q.role === p.role).length === 1 &&
                this.intelCount(p, '黑') === 2 && p.hero !== '偽造師' && !p.sniperUsesLeft &&
                !this.oneFromWin(recipient, recipient.role, this.cards[id].color) &&
                !p.hand.some(cid => this.cards[cid].name === '調包' && this.cards[cid].color === campColors[p.role]))
                this.stats.lastStand++;
            else if (this.rulesVersion >= 118) console.warn('Check swap', this.seed, this.turnNo, p.hero, recipient.hero);
        }
        return yield* super.swapIntel(p, id, tr);
    }

    event(kind, p, text, detail = {}) {
        if (kind === 'deal') this.stats = totals();
        if (kind === 'intercept' || kind === 'lure') {
            this.moveBeforeSwap = { kind, p, recipient: detail.nextRecipient ?? p.i };
        } else if (kind === 'swap') {
            const move = this.moveBeforeSwap, recipient = this.players[detail.target];
            if (campColors[p.role]) {
                this.stats.swaps++;
                if (move && move.recipient === recipient.i && p.i !== move.p.i && p.role === move.p.role)
                    this.stats[move.kind === 'intercept' ? 'afterIntercept' : 'afterLure']++;
            }
        }
        if (['transmit', 'reject', 'redirect', 'swap', 'intel'].includes(kind)) this.moveBeforeSwap = null;
        return super.event(kind, p, text, detail);
    }
}

function add(sum, row) {
    for (const key of Object.keys(sum)) sum[key] += row[key];
}

function run({ start, end, stride }) {
    const counts = versions.map(totals);
    let skipped = 0;
    for (let n = start; n < end; n += stride) {
        const { seed, opening } = trial(n);
        const pair = versions.map(version => {
            const game = new AuditMatch(seats, seed, version, opening);
            while (!game.winner && game.prompt && game.actions.length < MAX_STEPS) {
                assert.ok(game.move(game.prompt.seat, game.bot()), 'trial ' + n);
                assert.ok(game.players.every(p => p.hand.length <= game.handLimit));
            }
            if (!game.winner) {
                assert.equal(game.actions.length, MAX_STEPS);
                console.warn('Reached the action limit in trial', n, 'v' + version, 'turn', game.turnNo);
                return null;
            }
            return { ...game.stats, games: 1, turns: game.turnNo };
        });
        if (pair.includes(null)) skipped++;
        else pair.forEach((row, i) => add(counts[i], row));
    }
    return { counts, skipped };
}

if (isMainThread) {
    const [pairs = 1000, first = 1, workers = Math.min(6, availableParallelism())] = process.argv.slice(2).map(Number);
    assert.ok([pairs, first, workers].every(n => Number.isSafeInteger(n) && n > 0));
    const counts = versions.map(totals);
    let skipped = 0;
    const stride = Math.min(pairs, workers, availableParallelism());
    for (let i = 0; i < stride; i++) {
        const worker = new Worker(__filename, { workerData: { start: first + i, end: first + pairs, stride } });
        worker.once('message', result => {
            result.counts.forEach((row, j) => add(counts[j], row));
            skipped += result.skipped;
        });
    }
    process.once('beforeExit', () => {
        assert.equal(counts[0].games + skipped, pairs);
        console.log({ first, pairs, skipped });
        console.table(Object.fromEntries(versions.map((v, i) => ['v' + v, counts[i]])));
    });
} else parentPort.postMessage(run(workerData));
