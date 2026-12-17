'use strict';

// Uniform cohorts measure strengths; live cohorts exercise the production dealer.
const { Match, currentRulesVersion, factionDraftScore } = require('../games/assets/fengsheng.js');
const D = require('../games/assets/fengsheng-data.js');

const [games = 4000, firstSeed = 60000, version = currentRulesVersion, maxSteps = 2000] = process.argv.slice(2, 6).map(Number);
const mode = process.argv[6] || 'random';
const modes = ['random', 'human-only', 'live', 'killer-random', 'killer-live'];
if (![games, firstSeed, version, maxSteps].every(Number.isSafeInteger) || games < 1 || firstSeed < 0 ||
    firstSeed + games > 2 ** 32 || version < 15 || version > currentRulesVersion || maxSteps < 1 || !modes.includes(mode)) {
    throw Error('Usage: node tests/fengsheng-draft-sim.cjs games firstSeed version maxSteps [' + modes.join('|') + ']');
}

const seats = D.roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
const restricted = Object.values(D.heroesForVersion(version)).filter(hero =>
    !D.canDraftHero(hero, { ai: true, role: D.roles[0] }, version)).map(hero => hero.name);
const balanced = mode === 'live' || mode === 'killer-live';
const killer = mode.startsWith('killer-');
const humanPick = killer || (mode === 'human-only' && version >= 45);
const model = D.draftBalanceForVersion(version);

class SimulationMatch extends Match {
    launch() {
        // Reproduce the synthetic restricted cohort used to generate the historical v44 table.
        if (mode === 'human-only' && version < 45) {
            const factionSeats = this.players.filter(p => D.campColors[p.role]);
            this.sampleSeat = factionSeats[Math.floor(this.seed / restricted.length) % factionSeats.length].i;
            this.assignHero(this.players[this.sampleSeat], restricted[this.seed % restricted.length]);
        }
        super.launch();
    }

    factionBotRoster(shuffled, vacancies) {
        if (!balanced || !model) return shuffled;
        // The first candidate is the same uniform deal with the same fixed humans and neutral seats.
        this.uniformLineup = this.players.map(p => p.hero);
        vacancies.forEach((p, i) => { this.uniformLineup[p.i] = shuffled[i]; });
        return super.factionBotRoster(shuffled, vacancies);
    }

    removeIntelCard(owner, id, toDiscard, skill, actor) {
        const beauty = this.players[this.turn];
        const urgent = skill === '愛情' && this.intelCount(beauty, '黑') === 2;
        const targetBlack = urgent ? this.intelCount(owner, '黑') : 0;
        const removed = super.removeIntelCard(owner, id, toDiscard, skill, actor);
        if (removed && urgent) (this.urgentLove ||= []).push({ self: beauty === owner, targetBlack });
        return removed;
    }

    event(kind, actor, text, detail = {}) {
        const id = super.event(kind, actor, text, detail);
        // A sealed direct can be intercepted. Count the original address while the face is available.
        if (kind === 'transmit' && detail.interceptOnly && this.cards[this.transit.cardId].color === '黑')
            (this.blackOrders ||= new Set()).add(id);
        return id;
    }

    observeSupport(actor, target, action, ...args) {
        // The choice is committed, but the card has not yet left the giver's hand.
        const color = D.campColors[actor.role];
        if (action === '調度' && actor.ai && color && this.rulesVersion >= 47) {
            const directs = actor.hand.filter(id => this.cards[id].delivery === '直達' && this.cards[id].color === color);
            if (directs.length && this.alivePlayers().some(q => q.i !== actor.i &&
                this.oneFromWin(q, actor.role, color) && this.credibleWinningAlly(actor, q))) {
                const stats = this.dispatchFinishers ||= { opportunities: 0, sole: 0, gaveAwayLast: 0 };
                stats.opportunities++;
                if (directs.length === 1) {
                    stats.sole++;
                    if (Number(this.actions.at(-1).key) === directs[0]) stats.gaveAwayLast++;
                }
            }
        }
        return super.observeSupport(actor, target, action, ...args);
    }

    // Nobody is watching the simulation. Private UI timelines never feed gameplay.
    recordSeatReports() {}
}

const heroes = {}, neutralAppearances = {}, factionWins = {}, skipped = [];
const roseUsage = { appearances: 0, neverUsed: 0, unusedChargesAtEnd: 0, firstUseTurnTotal: 0 };
const urgentLove = { burns: 0, self: 0, oneBlackElsewhere: 0 };
const blackTargets = Object.fromEntries(['英雄本色', '密令', '血染玫瑰'].map(skill => [skill, { ally: 0, rival: 0, soy: 0 }]));
const maBlackReceipts = { games: 0, received: 0, fromSoy: 0 };
const dispatchFinishers = { opportunities: 0, sole: 0, gaveAwayLast: 0 };
function tallyBlackIntel(match, lineup) {
    const ma = match.players.find(p => lineup[p.i] === '小馬哥' && D.campColors[p.role]);
    if (ma) maBlackReceipts.games++;
    for (const e of match.events) {
        if (ma && e.kind === 'intel' && e.seat === ma.i && e.color === '黑') {
            maBlackReceipts.received++;
            if (match.players[e.from]?.role === '打醬油') maBlackReceipts.fromSoy++;
        }
        const skill = e.placing ? e.skill : match.blackOrders?.has(e.id) ? '密令' : null;
        if (!blackTargets[skill]) continue;
        const actor = match.players[e.seat], target = match.players[e.target];
        if (!D.campColors[actor.role] || !actor.ai) continue;
        const relation = target.role === actor.role ? 'ally' : D.campColors[target.role] ? 'rival' : 'soy';
        blackTargets[skill][relation]++;
    }
}
let totalTurns = 0, firstRoundWins = 0, botKillerAppearances = 0;
const opening = () => ({ strengthGap: 0, score: 0, matchupCounts: model?.rules.map(() => 0) || [] });
const openingTotals = { uniform: opening(), balanced: opening() };
function tallyOpening(total, players, lineup) {
    const [red, blue] = ['潛伏戰線', '軍情處'].map(role => players.filter(p => p.role === role).map(p => lineup[p.i]));
    const gap = factionDraftScore(red, blue, { ...model, rules: [] });
    total.strengthGap += gap;
    total.score += factionDraftScore(red, blue, model);
    model.rules.forEach((rule, i) => {
        if (factionDraftScore(red, blue, { ...model, rules: [rule] }) > gap) total.matchupCounts[i]++;
    });
}
for (let seed = firstSeed; seed < firstSeed + games; seed++) {
    const human = seed % seats.length;
    const table = humanPick ? seats.map((s, i) => i === human ? { name: '玩家', ai: false } : s) : seats;
    function deal(opening) {
        const game = new SimulationMatch(table, seed, version, opening);
        if (humanPick) {
            const hero = killer ? '職業殺手' : restricted[seed % restricted.length];
            if (!game.move(human, { hero })) throw Error('Rejected human pick at seed ' + seed);
            game.sampleSeat = human;
        }
        return game;
    }
    const match = deal(balanced ? undefined : null);
    const lineup = match.players.map(p => p.originalHero || p.hero);
    if (version >= 45 && (new Set(lineup).size !== seats.length || match.players.some(p =>
        !D.canDraftHero(match.heroes[lineup[p.i]], p, version)))) throw Error('Illegal draft at seed ' + seed);
    botKillerAppearances += match.players.filter(p => p.ai && lineup[p.i] === '職業殺手').length;
    if (model && balanced) {
        // Pool picks replace the roles as well as the heroes. Rebuild the uniform control from the seed.
        const control = match.opening ? deal(null) : match;
        tallyOpening(openingTotals.uniform, control.players, control.uniformLineup);
        tallyOpening(openingTotals.balanced, match.players, lineup);
    }
    while (!match.winner && match.prompt && match.actions.length < maxSteps) {
        if (!match.move(match.prompt.seat, match.bot())) throw Error('Invalid BOT move at seed ' + seed);
    }
    if (!match.winner) {
        skipped.push({ seed, turn: match.turnNo, steps: match.actions.length });
        continue;
    }
    tallyBlackIntel(match, lineup);
    if (match.dispatchFinishers)
        for (const key of Object.keys(dispatchFinishers)) dispatchFinishers[key] += match.dispatchFinishers[key];
    const rose = match.players.find(p => lineup[p.i] === '黑玫瑰');
    if (rose && version >= 45) {
        roseUsage.appearances++;
        const first = match.events.find(e => e.seat === rose.i && e.kind === 'skill' &&
            e.skill === '血染玫瑰' && e.card != null && (version >= 59 ? e.placing : !e.placing));
        if (first) roseUsage.firstUseTurnTotal += first.turnNo;
        else roseUsage.neverUsed++;
        if (rose.roseUsesLeft > 0) roseUsage.unusedChargesAtEnd++;
    }
    for (const burn of match.urgentLove || []) {
        urgentLove.burns++;
        if (burn.self) urgentLove.self++;
        else if (burn.targetBlack === 1) urgentLove.oneBlackElsewhere++;
    }
    totalTurns += match.turnNo;
    if (match.roundNo === 1) firstRoundWins++;
    factionWins[match.winner] = (factionWins[match.winner] || 0) + 1;
    for (const p of match.players) {
        const hero = lineup[p.i];
        if (!D.campColors[p.role]) {
            neutralAppearances[hero] = (neutralAppearances[hero] || 0) + 1;
        } else if (mode !== 'human-only' || p.i === match.sampleSeat) {
            const row = heroes[hero] ||= { wins: 0, games: 0 };
            row.games++;
            if (p.role === match.winner) row.wins++;
        }
    }
}
for (const row of Object.values(heroes)) row.winRate = 100 * row.wins / row.games;
console.log(JSON.stringify({ mode, version, firstSeed, games, maxSteps, completed: games - skipped.length,
    skipped, heroes, neutralAppearances, botKillerAppearances, factionWins, totalTurns, firstRoundWins, blackTargets, maBlackReceipts,
    ...(version >= 45 ? { roseUsage, urgentLove } : {}), ...(version >= 47 ? { dispatchFinishers } : {}),
    ...(balanced && model ? { openingTotals } : {}) }, null, 2));
