'use strict';
const {pageRules, check, ids, face, playingCard, group, perspective} = require('./rules.cjs');

function bigTwo(players) {
    const {BigTwo, BigTwoApp} = pageRules('bigtwo', 'BigTwo, BigTwoApp');
    const app = Object.create(BigTwoApp.prototype);
    Object.assign(app, {stats: {totals: [0, 0, 0, 0], history: [], played: 0}, roundNumber: 0, roomPlayers: players});
    const name = i => players[i].name;
    return {
        start() { app.round = new BigTwo.Round(); app.roundNumber++; app.result = null; },
        advance() {
            const r = app.round;
            while (!r.over && players[r.turn].ai) {
                const cards = BigTwo.chooseMove(r.hands[r.turn], r.lastPlay, {round: r, seat: r.turn});
                const out = cards ? r.play(r.turn, cards) : r.pass(r.turn);
                if (!out.ok) throw new Error(out.error);
            }
            if (r.over && !app.result) {
                app.result = r.scoreRound();
                app.stats.totals = app.stats.totals.map((n, i) => n + app.result.deltas[i]);
                app.stats.played++;
                app.stats.history.push({number: app.roundNumber, winner: r.winner, deltas: app.result.deltas});
                app.stats.history = app.stats.history.slice(-30);
            }
        },
        view(seat) {
            const r = app.round, active = !r.over && r.turn === seat;
            const {index, order} = perspective(seat, players.length);
            const action = a => a && {type: a.type, seat: index(a.seat), cards: a.cards && ids(a.cards)};
            return {
                round: app.roundNumber, turn: r.over ? [] : [r.turn], over: r.over,
                native: {
                    hands: order(r.hands.map((h, i) => i === seat || r.over ? ids(h) : h.length)),
                    turn: index(r.turn), winner: index(r.winner), opening: r.opening,
                    passed: order(r.passed), passes: r.passes, lastPlay: action(r.lastPlay), actions: r.actions.map(action),
                    stats: {totals: order(app.stats.totals), played: app.stats.played, history: app.stats.history.map(h =>
                        ({number: h.number, winner: index(h.winner), deltas: order(h.deltas)}))},
                    result: app.result && {deltas: order(app.result.deltas), multipliers: order(app.result.multipliers)},
                },
                decision: active ? String(r.turnCount) : null,
                stats: r.hands.map((h, i) => '剩 ' + h.length + ' 張 · 累計 ' + app.stats.totals[i] + ' 分'),
                status: r.over ? name(r.winner) + '率先出完手牌，獲勝' : r.opening ? '首手須包含 ♣3'
                    : r.lastPlay ? '桌面牌型 · ' + r.lastPlay.combo.name : '新一輪，可自由領出',
                groups: r.lastPlay ? [group(name(r.lastPlay.seat) + '出的牌', r.lastPlay.cards.map(face))] : [],
                history: r.actions.filter(a => a.type !== 'reset').map(a => name(a.seat) + '　' +
                    (a.type === 'pass' ? '不出' : a.cards.map(face).join(' '))),
                hand: r.hands[seat].map(c => playingCard(c, active)),
                multi: true, buttons: active && r.lastPlay ? [{key: 'pass', label: '不出'}] : [],
            };
        },
        move(seat, m) {
            const r = app.round;
            const before = r.actions.length;
            const out = m.key === 'pass' ? r.pass(seat) : r.play(seat, m.cards);
            check(out.ok, out.error);
            if (m.hint === true) r.actions[before].hint = true;
        },
        record: () => app.getRecord(),
    };
}

function paiPai(players) {
    const {PaiPai: P, PaiPaiApp} = pageRules('paipaizhan', 'PaiPai, PaiPaiApp');
    const app = Object.create(PaiPaiApp.prototype);
    Object.assign(app, {level: 'normal', roomPlayers: players, matchNumber: 1, roundNumber: 0,
        stats: {totals: [0, 0, 0, 0], history: [], played: 0, wins: [0, 0, 0, 0]}});
    const name = i => players[i].name;
    const hintedPicks = new Set();
    return {
        start() {
            hintedPicks.clear();
            if (app.matchOver) {
                app.matchNumber++; app.roundNumber = 0; app.matchOver = false;
                app.stats.totals.fill(0); app.stats.history = []; app.stats.played = 0;
            }
            app.roundNumber++;
            const r = app.round = new P.Round();
            app.dealt = {hands: r.hands.map(ids), rows: r.rows.map(row => row[0].id)};
            app.result = null;
        },
        advance() {
            const r = app.round;
            while (!r.over) {
                if (r.phase === 'choose') {
                    players.forEach((p, i) => {
                        if (p.ai && !r.picks[i]) r.choose(i, P.chooseCard(r.viewOf(i), {level: app.level}));
                    });
                    if (!r.ready) return;
                    r.reveal();
                    for (const p of r.plays) if (hintedPicks.has(p.seat)) p.hint = true;
                    hintedPicks.clear();
                } else if (r.phase === 'take') {
                    if (!players[r.waiting].ai) return;
                    r.takeRow(r.waiting, P.chooseRow(r.rows));
                } else r.place();
            }
            app.settle();
        },
        view(seat) {
            const r = app.round, choose = r.phase === 'choose', take = r.phase === 'take';
            const turn = r.over ? [] : take ? [r.waiting] : players.flatMap((_, i) => r.picks[i] ? [] : [i]);
            const active = turn.includes(seat);
            const {index, order} = perspective(seat, players.length);
            const play = p => ({seat: index(p.seat), card: p.card.id, row: p.row, trick: p.trick,
                took: p.took && {...p.took, cards: ids(p.took.cards)}});
            const status = r.over ? app.matchOver ? app.result.winners.map(name).join('、') + '獲勝' : '本局結算'
                : take ? name(r.waiting) + '的牌比所有排尾都小，請選一排收走' : '請各家同時蓋一張牌';
            return {
                round: app.roundNumber, over: r.over, turn, status: '第 ' + Math.min(10, r.trick + 1) + ' 手 · ' + status,
                native: {
                    hands: order(r.hands.map((h, i) => i === seat ? ids(h) : h.length)),
                    picks: order(r.picks.map((c, i) => !c ? null : i === seat ? c.id : true)),
                    rows: r.rows.map(ids), taken: order(r.taken.map(ids)), penalty: order(r.penalty),
                    trick: r.trick, placed: r.placed, waiting: index(r.waiting), plays: r.plays.map(play), actions: r.actions.map(play),
                    matchNumber: app.matchNumber, matchOver: !!app.matchOver,
                    stats: {totals: order(app.stats.totals), wins: order(app.stats.wins), played: app.stats.played,
                        history: app.stats.history.map(h => ({number: h.number, penalty: order(h.penalty), totals: order(h.totals)}))},
                    result: app.result && {winners: app.result.winners.map(index)},
                },
                decision: active ? [r.trick, r.phase, r.placed].join('-') : null,
                stats: players.map((_, i) => '本局 ' + r.penalty[i] + ' 分 · 累計 ' + app.stats.totals[i] + ' 分'),
                groups: r.rows.map((row, i) => group('第 ' + (i + 1) + ' 排 · ' + P.rowPoints(row) + ' 分', ids(row)))
                    .concat(!choose && !r.over ? [group('本手翻牌', r.plays.map(p => name(p.seat) + ' ' + p.card.id))]
                        : [group('本手蓋牌', players.map((_, i) => name(i) + ' ' +
                            (!r.picks[i] ? '—' : i === seat ? r.picks[i].id : '已蓋')))]),
                history: r.actions.map(a => name(a.seat) + '　' + a.card.id + ' → 第 ' + (a.row + 1) + ' 排' +
                    (a.took ? '，罰 ' + a.took.points + ' 分' : '')),
                hand: r.hands[seat].filter(c => c !== r.picks[seat]).map(c => ({id: c.id,
                    label: c.id, note: c.points + ' 分', enabled: active && choose})),
                buttons: active && take ? r.rows.map((_, i) => ({key: String(i), label: '收第 ' + (i + 1) + ' 排'})) : [],
            };
        },
        move(seat, m) {
            const r = app.round;
            if (r.phase === 'take') {
                check(['0', '1', '2', '3'].includes(m.key));
                check(r.takeRow(seat, Number(m.key)).ok);
                if (m.hint === true) r.actions.at(-1).rowHint = true;
            } else {
                check(r.choose(seat, r.hands[seat].find(c => c.id === m.card)).ok);
                if (m.hint === true) hintedPicks.add(seat);
            }
        },
        record: () => app.getRecord(),
    };
}

function gongZhu(players) {
    const {game: g, flush} = pageRules('gongzhu', 'game');
    let useModel, botRequest;
    g.executeAITurn = () => {
        if (useModel) botRequest = {seat: g.currentTurn, record: g.roundSoFar()};
        else g.playComputerCard(g.currentTurn, null);
    };
    const seats = g.SEAT_ORDER, names = seats.map((k, i) => {
        Object.assign(g.PLAYERS[k], {isAI: players[i].ai, label: players[i].name, name: players[i].name});
        return players[i].name;
    });
    const describe = tr => tr.map(t => g.PLAYERS[t.seat].label + ' ' + face(t.card));
    g.roundNumber = 0;
    return {
        start() { g.roundNumber++; g.startRound(); },
        advance(model) {
            useModel = model;
            flush();
            return botRequest;
        },
        answerBot(answer, model) {
            g.playComputerCard(botRequest.seat, answer, model);
            botRequest = null;
        },
        view(seat) {
            const p = g.PLAYERS[seats[seat]], turn = seats.indexOf(g.currentTurn);
            const active = !g.roundOver && turn === seat;
            const legal = active ? ids(g.getLegalCards(seats[seat])) : [];
            const scores = g.calculateRoundScores();
            const pos = perspective(seat, seats.length), local = s => pos.key(s, seats);
            const trick = plays => plays.map(({seat, card}) => ({seat: local(seat), card}));
            return {
                round: g.roundNumber, over: g.roundOver, turn: g.roundOver ? [] : [turn],
                native: {
                    players: pos.order(seats.map((s, i) => {
                        const p = g.PLAYERS[s];
                        return {hand: i === seat ? p.hand : p.hand.length, captured: p.captured, totalScore: p.totalScore,
                            totalBeforeSettlement: p.totalBeforeSettlement};
                    })),
                    currentTurn: local(g.currentTurn), trickNumber: g.trickNumber, leadSuit: g.leadSuit,
                    currentTrick: trick(g.currentTrick), trickHistory: g.trickHistory.map(trick),
                    roundHistory: g.roundHistory.map(h => ({round: h.round, scores: pos.keyed(h.scores, seats)})),
                },
                decision: active ? g.trickNumber + '-' + g.currentTrick.length : null,
                status: g.roundOver ? '計分牌已收齊，本局結算' : '第 ' + g.trickNumber + ' 墩 · ' +
                    (g.leadSuit ? '跟出' + g.SUITS[g.leadSuit].name : names[turn] + '領出'),
                stats: seats.map(k => scores[k].score + ' 牌分 · 累計 ' + g.PLAYERS[k].totalScore),
                groups: [group('本墩出牌', describe(g.currentTrick)),
                    ...seats.filter(k => g.PLAYERS[k].captured.length).map(k => group(
                        g.PLAYERS[k].label + '收下的計分牌', g.PLAYERS[k].captured.map(face)))],
                history: g.trickHistory.map((tr, i) => '第 ' + (i + 1) + ' 墩　' + describe(tr).join('　')),
                hand: p.hand.map(c => playingCard(c, legal.includes(c.id))),
            };
        },
        move(seat, m) {
            const key = seats[seat];
            check(g.getLegalCards(key).some(c => c.id === m.card));
            g.playCardFromSeat(key, m.card, m.hint === true);
        },
        record: () => g.getRecord(),
    };
}
module.exports = {bigtwo: bigTwo, paipaizhan: paiPai, gongzhu: gongZhu};
