'use strict';

// node tests/fengsheng-skill-audit.cjs [pool version | random] [rounds] [first seed] [versions | discard | beret | ghost | contest | soy] [workers]
const { Worker, isMainThread, workerData, parentPort } = require('node:worker_threads');
const { availableParallelism, cpus } = require('node:os');
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const { roles, campColors, cardsForVersion, canDraftHero, heroesForVersion, contestRestriction } = require('../games/assets/fengsheng-data.js');
const seats = roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));

function add(row, key, n = 1) {
    row[key] = (row[key] || 0) + n;
}

// Compare the same unbalanced deal or each pool row exactly once per round.
// Observe after choosing the action. Never supply a BOT with the actual card or camp.
class Deal extends Match {
    recordSeatReports() {}
    factionBotRoster(shuffled) { return shuffled; }
}

class RecordedDeal extends Deal {
    *run() {
        this.deal = JSON.stringify([this.turn, this.players.map(p => [p.role, p.hero, p.hand]), this.pile, this.rng]);
        this.counts = {};
        this.decisions = {};
        yield* super.run();
    }
}

class SoyAudit extends RecordedDeal {
    bot() {
        const move = super.bot(), tr = this.transit, p = this.players[this.prompt.seat];
        if (!tr) return move;
        const action = /^(intercept|lure|swap)\//.exec(move.key)?.[1];
        const q = this.players[tr.holder], color = this.cards[tr.cardId].color;
        if (action && p.role !== q.role && this.oneFromWin(q, q.role, color)) {
            const by = campColors[p.role] ? 'opponent' : 'independent';
            add(this.counts, by + '.' + campColors[q.role]);
            // Red/blue totals alone can hide a bias against whoever got to two first.
            if (!this.players.some(r => r.alive && r.role !== q.role && this.atMatchPoint(r, r.role)))
                add(this.counts, 'lone.' + by + '.' + campColors[q.role]);
        }
        if (campColors[p.role]) return move;
        // Inspect the original card and holder after the BOT has committed,
        // before a swap replaces the card or an intercept changes the holder.
        if (action) {
            add(this.counts, 'card.' + action + '.' + color);
            add(this.counts, 'holder.' + action + '.' + (campColors[q.role] || '打醬油'));
        }
        if (tr.faceUp && color !== '黑' && this.intelCount(q, color) < 2 && this.valuesMissionColor(p, color) &&
            this.prompt.options.some(o => o.key.startsWith('intercept/'))) {
            add(this.counts, 'mission.opportunities');
            if (action === 'intercept') add(this.counts, 'mission.intercepts');
        }
        return move;
    }

    event(kind, p, text, detail = {}) {
        const id = super.event(kind, p, text, detail);
        if (kind === 'transmit' && !campColors[p.role]) {
            this.sentCard = this.transit.cardId;
            add(this.counts, 'sends');
        }
        if (kind === 'intel' && detail.delivery && detail.from !== p.i && !campColors[this.players[detail.from].role] &&
            detail.color !== '黑' && this.intelCount(p, detail.color) === 2) {
            const group = this.sentCard === detail.card ? 'original' : 'swapped';
            add(this.counts, group + '.second.' + (campColors[p.role] || '打醬油'));
            if (detail.color === campColors[p.role]) add(this.counts, group + '.ownColor');
        }
        return id;
    }
}

class ContestAudit extends RecordedDeal {
    *transmitIntel(...args) {
        const t = this.contest = { spent: {}, intercepts: {}, cards: 0 };
        const sent = yield* super.transmitIntel(...args);
        if (sent) {
            const s = this.counts;
            add(s, 'sent');
            add(s, 'cards', t.cards);
            const most = Math.max(0, ...Object.values(t.spent));
            const repeated = Object.values(t.intercepts).some(n => n >= 2);
            if (most >= 2) add(s, 'multiple');
            if (most >= 3) add(s, 'threeOrMore');
            if (repeated) add(s, 'multipleIntercepts');
            if (!t.win && !t.lethal) {
                add(s, 'ordinary');
                add(s, 'ordinary.cards', t.cards);
                if (most >= 2) add(s, 'ordinary.multiple');
                if (repeated) add(s, 'ordinary.multipleIntercepts');
            }
            if (t.win && this.winner !== t.win) add(s, 'critical.stopped');
        }
        return sent;
    }

    // Inspect actual roles and hands only in the audit. Count the first genuine
    // winning receipt on each send, including one created by a swap.
    pendingIntel(tr) {
        const q = this.players[tr.holder], color = this.cards[tr.cardId].color;
        if (color === '黑' && q.hero !== '偽造師' && this.intelCount(q, color) === 2) this.contest.lethal = true;
        if (this.contest.win || !campColors[q.role] || !this.oneFromWin(q, q.role, color)) return;
        this.contest.win = q.role;
        add(this.counts, 'critical');
        const defenders = this.players.filter(p => p.alive && campColors[p.role] && p.role !== q.role);
        const able = defenders.filter(p => p.hand.some(id => {
            const c = this.cards[id];
            if (contestRestriction(c.name, tr, p.i, this.lockedSeats.has(q.i))) return false;
            return c.name === '截獲' || c.name === '調虎離山' || (c.name === '調包' && !this.oneFromWin(q, q.role, c.color));
        }));
        add(this.counts, 'critical.seats', defenders.length);
        add(this.counts, 'critical.seatsReady', able.length);
        if (able.length) add(this.counts, 'critical.ready');
        if (tr.interceptOnly) {
            add(this.counts, 'critical.sealed');
            if (able.length) add(this.counts, 'critical.sealedReady');
        }
    }

    *contestIntel(tr) {
        this.pendingIntel(tr);
        return yield* super.contestIntel(tr);
    }

    *swapIntel(p, id, tr) {
        yield* super.swapIntel(p, id, tr);
        this.pendingIntel(tr);
    }

    *afterInterference(p, tr, action) {
        const t = this.contest;
        t.cards++;
        add(t.spent, p.role);
        if (action === '截獲') add(t.intercepts, p.role);
        add(this.counts, 'cards.' + action);
        if (action === '截獲' && t.last === '截獲' && t.actor.role === p.role) {
            add(this.counts, 'consecutive');
            const color = this.cards[tr.cardId].color;
            if (campColors[p.role] && this.transitColor(tr, p.i) && this.oneFromWin(p, p.role, color) &&
                !this.oneFromWin(t.actor, p.role, color)) add(this.counts, 'consecutive.visibleWin');
            else if (color === '黑' && t.actor.hero !== '偽造師' && this.intelCount(t.actor, color) === 2)
                add(this.counts, 'consecutive.lethal');
            else add(this.counts, 'consecutive.other');
        }
        t.last = action;
        t.actor = p;
        yield* super.afterInterference(p, tr, action);
    }
}

class BeretAudit extends RecordedDeal {
    *takeTableIntel(actor) {
        const intel = this.players.flatMap(p => this.transferableTrueIntel(p, actor));
        const start = this.events.length, space = this.handSpace(actor);
        yield* super.takeTableIntel(actor);
        if (!space || !intel.length) return;
        const ownOnly = intel.every(id => this.cards[id].color === campColors[actor.role]);
        const use = this.events.slice(start).find(e => e.skill === '偷天');
        add(this.counts, 'beret.available');
        if (ownOnly) add(this.counts, 'beret.ownOnly');
        if (!use) return;
        const target = this.players[use.target];
        const mode = use.card == null ? 'hand' : 'intel';
        add(this.counts, 'beret.' + mode);
        if (ownOnly) add(this.counts, 'beret.ownOnly.' + mode);
        if (target.role === actor.role && this.cards[use.card]?.color === campColors[actor.role]) {
            add(this.counts, 'beret.removedAllyColor');
            if (ownOnly) add(this.counts, 'beret.ownOnly.removedAllyColor');
        }
    }
}

function rivalSniper({ heroes, roles }) {
    const ghost = roles[heroes.indexOf('老鬼')], flash = roles[heroes.indexOf('閃靈')];
    return campColors[ghost] && campColors[flash] && ghost !== flash;
}

class GhostAudit extends RecordedDeal {
    *playGhostHand(actor) {
        const start = this.events.length;
        const sniper = this.players.find(p => p.hero === '閃靈');
        const shots = sniper.alive ? sniper.sniperUsesLeft : 0;
        yield* super.playGhostHand(actor);
        const events = this.events.slice(start);
        const placement = events.find(e => e.placing && e.skill === '鬼手');
        if (!placement) return;
        add(this.counts, 'ghost.used');
        if (this.winner === actor.role) add(this.counts, 'ghost.immediateWin');
        if (!shots) return;
        add(this.counts, 'ghost.sniperReady');
        if (events.some(e => e.kind === 'burn' && e.seat === sniper.i && e.target === placement.target)) {
            add(this.counts, 'ghost.blocked');
            add(this.counts, shots === 1 ? 'ghost.lastShot' : 'ghost.firstShot');
        }
    }
}

// Keep the same 悼亡 rules on both sides of the comparison.
class PreviousGhost extends GhostAudit {
    ghostSniperValue(actor, target, id, value) { return value; }
}

class Audit extends RecordedDeal {
    bot() {
        const move = super.bot(), t = this.transit;
        if (!t) return move;
        const p = this.players[this.prompt.seat], q = this.players[t.holder];
        const face = this.transitColor(t, p.i), color = this.cards[t.cardId].color;
        if (/^(swap|intercept|lure|tuihui)\//.test(move.key)) {
            add(this.counts, p.hero + '.responses');
            if (move.key.startsWith('swap/') && face && face === this.cards[Number(move.key.split('/')[1])].color) {
                add(this.counts, p.hero + '.same');
                if (p.hero === '致命香水' && campColors[p.role])
                    this.decisions.swap ??= { index: this.actions.length, seat: p.i, role: p.role, alternative: 'pass' };
                if (p.role === q.role && this.oneFromWin(q, q.role, face)) add(this.counts, p.hero + '.sameWinning');
                else if (p.role === this.players[t.sender].role && this.canRefillOnInterference(this.players[t.sender]))
                    add(this.counts, p.hero + '.sameJin');
            }
        }
        if (!face && campColors[p.role] && p.hero !== '偽造師' && this.atMatchPoint(p, p.role) && this.intelCount(p, '黑') === 2) {
            const intercept = move.key.startsWith('intercept/');
            if (intercept || move.key === 'accept') {
                const key = intercept ? 'catch' : 'take';
                this.decisions[key] ??= { index: this.actions.length, seat: p.i, role: p.role, alternative: intercept ? 'pass' : 'reject' };
                add(this.counts, key);
                if (color === '黑') add(this.counts, key + '.black');
                this.gamble = { p, key };
            }
        }
        return move;
    }

    draw(p, n = 1, silent = false) {
        const reason = this.events.at(-1)?.skill || this.phase;
        const cards = super.draw(p, n, silent);
        if (!silent && p.alive && cards.length < n) {
            add(this.counts, 'blocked', n - cards.length);
            add(this.counts, p.hero + '.blocked', n - cards.length);
            add(this.counts, p.hero + '.blocked.' + reason, n - cards.length);
        }
        return cards;
    }

    event(kind, p, text, detail = {}) {
        const result = super.event(kind, p, text, detail);
        if (!this.counts) return result;
        const s = this.counts;
        if (kind === 'transmit') {
            const t = this.transit, q = this.players[t.holder], color = this.cards[t.cardId].color;
            this.gamble = null;
            if (this.roundNo === 1 && this.hasSkill(p, '密令') && campColors[p.role]) {
                add(s, 'blade.opening');
                if (t.blade) {
                    add(s, 'blade.convert');
                    if (q.role === p.role) add(s, 'blade.convertAlly');
                }
                if (t.interceptOnly && color === campColors[p.role]) {
                    add(s, 'blade.order');
                    if (q.role === p.role) add(s, 'blade.orderAlly');
                }
                if (t.delivery === '直達' && color === campColors[p.role]) {
                    add(s, 'blade.direct');
                    if (q.role === p.role) add(s, 'blade.ally');
                }
            }
            if (p.role === '打醬油' && q.hero === '小馬哥' && campColors[q.role] &&
                t.delivery === '直達' && color === '黑') {
                add(s, 'soy.directMa');
                if (this.intelCount(q, '黑') < 2 && this.canUseReceiptSkill(q, '英雄本色')) add(s, 'soy.safeMa');
            }
        }
        if (kind === 'intel' && detail.delivery) {
            const sender = this.players[detail.from];
            if (p === this.gamble?.p) {
                const key = this.gamble.key;
                add(s, key + '.landed');
                if (detail.color === '黑') add(s, key + '.thirdBlack');
                if (this.winningProgress(p, p.role) === this.victoryThreshold(p)) add(s, key + '.thirdColor');
            }
            if (sender?.role === '打醬油' && p.hero === '小馬哥' && campColors[p.role] && detail.color === '黑')
                add(s, 'soy.landedMa');
        }
        if (kind === 'discard' && this.phase === '棄牌') {
            add(s, 'discard');
            add(s, p.hero + '.discard');
        }
        if (kind === 'skill' && detail.target != null) {
            const q = this.players[detail.target];
            if (detail.skill === '棄卒保帥') {
                add(s, p === q ? 'jin.self' : p.role === q.role ? 'jin.ally' : 'jin.other');
                add(s, 'jin.cards', this.handSpace(q));
            }
            if (detail.skill === '血染玫瑰') {
                add(s, 'rose');
                if (p.role !== q.role && campColors[q.role]) add(s, 'rose.rival');
                if (p.role !== q.role && campColors[q.role] && q.hero !== '偽造師' && this.intelCount(q, '黑') === 2)
                    add(s, 'rose.lethal');
            }
            if (['調度', '愛情'].includes(detail.skill)) {
                const key = detail.skill === '調度' ? 'give' : detail.card == null ? 'love.draw' : 'love.burn';
                add(s, key);
                if (q !== p) add(s, key + (q.role === p.role ? '.ally' : '.other'));
                // The burn event follows removal. Dispatch has already added the card to the recipient's hand.
                const black = this.intelCount(q, '黑') + Number(key === 'love.burn');
                if (black >= 2) add(s, key + '.danger');
                if (key === 'love.burn' && black === 1 && this.turnBurnSkill(q) && !this.cards[detail.card].protectedIntel)
                    add(s, 'love.burn.auto');
                if (key === 'give' && p.role === q.role) {
                    const card = this.cards[q.hand.at(-1)];
                    if (card.name === '調包' && this.oneFromWin(q, q.role, card.color)) add(s, 'give.finishSwap');
                    if (this.hasSkill(q, '鬼手') && !q.usedOnce.鬼手 && this.advancesFaction(q, q.role, card.color))
                        add(s, 'give.ghost');
                }
            }
        }
        return result;
    }
}

// Keep the v73 deck on both sides. Playing v72 would also change every shuffle.
class DiscardAudit extends Audit {
    rivalSwap(p, id) {
        const c = this.cards[id];
        return campColors[p.role] && p.hero !== '線報員' && c?.name === '調包' &&
            c.color !== '黑' && c.color !== campColors[p.role];
    }

    *resolveProbe(actor, id, target) {
        this.prober = actor;
        yield* super.resolveProbe(actor, id, target);
        this.prober = null;
    }

    bot() {
        const move = super.bot();
        const { seat, options, text } = this.prompt, p = this.players[seat];
        const chosen = options.find(o => o.key === move.key);
        if (this.prober && text.includes('為【試探】棄置') && p.hand.length > 1 && p.hand.some(id => this.rivalSwap(p, id))) {
            const q = this.prober;
            const key = campColors[q.role] && q.role !== p.role && this.canInterrogate(q, p) && this.handSpace(q) ?
                'swap.interrogation' : 'swap.otherProbe';
            add(this.counts, key + '.choices');
            if (this.rivalSwap(p, chosen.card)) add(this.counts, key + '.discard');
        }
        if (chosen.mode === 'discard' && this.rivalSwap(p, chosen.card))
            add(this.counts, text.includes('【調香】') ? 'swap.perfume' : 'swap.endTurn');
        return move;
    }

    takeRandomHandCard(actor, source) {
        const taken = super.takeRandomHandCard(actor, source);
        if (taken && campColors[actor.role] && campColors[source.role] && source.role !== actor.role) {
            add(this.counts, 'thefts');
            if (this.rivalSwap(source, actor.hand.at(-1))) {
                add(this.counts, 'swap.stolen');
                add(this.counts, 'swap.stolen.' + actor.hero);
            }
        }
        return taken;
    }

    event(kind, p, text, detail = {}) {
        if (kind === 'swap' && this.rivalSwap(p, this.transit.cardId) && this.cards[detail.discarded].color === '黑') {
            const q = this.players[detail.target];
            if (q !== p && q.role === p.role) {
                add(this.counts, 'swap.allyBlack');
                if (this.intelCount(q, '黑') >= 2 && q.hero !== '偽造師') add(this.counts, 'swap.allyThirdBlack');
            }
        }
        return super.event(kind, p, text, detail);
    }
}

class PreviousDiscard extends DiscardAudit {
    discardKeepValue(p, id, reserve = 0) {
        return this.handKeepValue(p, id, true) + reserve;
    }
}

function play(m, limit = 2000) {
    while (m.prompt && !m.winner && m.actions.length < limit)
        if (!m.move(m.prompt.seat, m.bot())) throw Error('Invalid action for seed ' + m.seed);
}

// Branch once per decision type and game. Play out both lines from the
// identical prompt. Only the chosen action is forced to pass or reject.
function compareChoice(m, opening, seed, key, { index, seat, role, alternative }) {
    const branch = new Deal(seats, seed, m.rulesVersion, opening);
    for (const move of m.actions.slice(0, index))
        if (!branch.move(move.seat, move)) throw Error('Replay mismatch for seed ' + seed);
    if (!branch.move(seat, { key: alternative })) throw Error('Cannot ' + alternative + ' for seed ' + seed);
    play(branch);
    if (!branch.winner) return;
    add(m.counts, key + '.paired');
    const win = m.winner === role, passWin = branch.winner === role;
    if (win) add(m.counts, key + '.won');
    if (passWin) add(m.counts, key + '.alternativeWon');
    if (win !== passWin) add(m.counts, key + (win ? '.only' : '.alternativeOnly'));
}

function auditOpenings(pool) {
    if (pool === 'random') return [null];
    if (pool === '69') return require('./fixtures/fengsheng-openings-v69.cjs').openings;
    return require('../games/assets/fengsheng-openings-v' + pool + '.js').openings;
}

function run({ pool, rounds, first, versions, workers, index, discard, beret, ghost, contest, soy }) {
    const openings = auditOpenings(pool);
    const rows = ghost && pool !== 'random' ? openings.filter(rivalSniper) : openings;
    const totals = versions.map(() => ({}));
    const pairs = versions.slice(1).map(() => ({}));
    for (let i = index; i < rounds * rows.length; i += workers) {
        const row = rows[i % rows.length], seed = first + i;
        // Keep the same seeds in every group, even when a newer rule excludes a pool row.
        if (row && versions.some(v => row.heroes.some((name, seat) =>
            !canDraftHero(heroesForVersion(v)[name], { ai: true, role: row.roles[seat] }, v)))) {
            for (const s of totals) add(s, 'incompatible');
            continue;
        }
        const opening = row && { roles: row.roles, heroes: row.heroes, firstSeat: row.firstSeat };
        const Scenario = soy ? SoyAudit : contest ? ContestAudit : beret ? BeretAudit : Audit;
        const matches = discard ? [PreviousDiscard, DiscardAudit].map(Game => new Game(seats, seed, 73, opening)) :
            ghost ? [PreviousGhost, GhostAudit].map(Game => new Game(seats, seed, 77, opening)) :
            versions.map(v => new Scenario(seats, seed, v, opening));
        if (new Set(matches.map(g => g.deal)).size > 1) throw Error('Different deals for seed ' + seed);
        if (ghost && !row && !rivalSniper({ heroes: matches[0].players.map(p => p.hero), roles: matches[0].players.map(p => p.role) })) continue;
        if (beret && !matches[0].players.some(p => p.hero === '貝雷帽')) continue;
        for (const match of matches) play(match, beret || contest || soy ? 10000 : 2000);
        if (matches.some(m => !m.winner)) continue;
        for (const [j, m] of matches.entries()) {
            if (!discard) for (const [key, decision] of Object.entries(m.decisions)) compareChoice(m, opening, seed, key, decision);
            const s = totals[j];
            add(s, 'games');
            if (contest || soy) add(s, 'turns', m.turnNo);
            if (soy) add(s, 'wins.' + campColors[m.winner]);
            for (const [k, n] of Object.entries(m.counts)) add(s, k, n);
            for (const p of m.players) {
                add(s, p.hero + '.games');
                if (!campColors[p.role]) continue;
                add(s, p.hero + '.camp');
                if (m.winner === p.role) add(s, p.hero + '.wins');
                if (j && m.winner !== matches[0].winner)
                    add(pairs[j - 1], p.hero + (m.winner === p.role ? '.gained' : '.lost'));
            }
        }
    }
    return [...totals, ...pairs];
}

async function main() {
    const [pool = '69', roundsArg = '6', firstArg = '210000', list = '67,69,72',
        threads = availableParallelism?.() ?? cpus().length] = process.argv.slice(2);
    const rounds = Number(roundsArg), first = Number(firstArg), workers = Number(threads);
    const discard = list === 'discard';
    const beret = list === 'beret';
    const ghost = list === 'ghost';
    const contest = list === 'contest';
    const soy = list === 'soy';
    const versions = discard ? [73, 73] : beret ? [74, 75] : ghost ? [77, 77] : contest ? [78, 79] : soy ? [86, 87] : [...new Set(list.split(',').map(Number))];
    if (![rounds, first, workers, ...versions].every(Number.isSafeInteger) || rounds < 1 || first < 0 ||
        workers < 1 || versions.some(v => v < 67 || v > currentRulesVersion) ||
        !(pool === 'random' || (/^\d+$/.test(pool) && Number(pool) >= 64 && Number(pool) <= currentRulesVersion)))
        throw Error('Expected a pool version or random, rounds, first seed, comma-separated BOT versions, discard, beret, ghost, contest or soy, and workers');
    if (versions.some(v => cardsForVersion(v) !== cardsForVersion(versions[0])))
        throw Error('Decks differ. Use discard or beret to compare the corresponding versions with identical deals.');
    const result = Array.from({ length: 2 * versions.length - 1 }, () => ({}));
    const size = auditOpenings(pool).length;
    await Promise.all(Array.from({ length: Math.min(workers, rounds * size) }, (_, index) => new Promise((resolve, reject) => {
        const worker = new Worker(__filename, { workerData: { pool, rounds, first, versions, workers, index, discard, beret, ghost, contest, soy } });
        worker.once('error', reject);
        worker.once('message', rows => {
            rows.forEach((row, i) => Object.entries(row).forEach(([key, n]) => add(result[i], key, n)));
            resolve();
        });
    })));
    const keys = [...new Set(result.flatMap(row => Object.keys(row)))].sort();
    const labels = discard ? ['v73-oldDiscard', 'v73', 'old→new'] :
        ghost ? ['v77-oldGhost', 'v77', 'old→new'] :
        [...versions.map(v => 'v' + v), ...versions.slice(1).map(v => versions[0] + '→' + v)];
    console.log(['metric', ...labels].join('\t'));
    for (const k of keys) console.log([k, ...result.map(row => row[k] || 0)].join('\t'));
}

if (!isMainThread) parentPort.postMessage(run(workerData));
else main().catch(e => { console.error(e); process.exitCode = 1; });
