'use strict';
const {pageRules, check, group, perspective} = require('./rules.cjs');

module.exports = function mahjongTable(slug, players) {
    const {game: g, tileName, MahjongAI, flush} = pageRules(slug, 'game, tileName, MahjongAI');
    g.players.forEach((p, i) => Object.assign(p, {isAI: players[i].ai, name: players[i].name, short: players[i].name}));
    const name = i => players[i].name;
    let pending = new Map(), decision = 0, settledRecord;
    let playNumber = 0, capturedAt = -1;
    const frames = [];
    const hints = new Set();
    const log = g.log.bind(g);
    g.log = (seat, action, tile, more) => {
        log(seat, action, tile, more);
        if (action !== 'draw' && action !== 'flower' && hints.delete(seat)) g.actionLog.at(-1).hint = true;
    };
    // The standalone game records the settlement before rotating the dealer and winds.
    g.recordEnd = () => {
        if (g.phase === 'end' && settledRecord?.round !== g.handNo) settledRecord = g.getRecord();
    };

    function finishClaims() {
        if (pending.size) return;
        if (g.phase !== 'rob') return g.resolveClaims();
        const {seat, tile, order, responses} = g.claim;
        const winners = order.filter(q => responses.get(q) === 'win');
        if (winners.length) g.robKong(winners, seat, tile);
        else g.completeAddedKong(seat, tile);
    }
    function ask(phase, seat, tile, order, optionsFor) {
        decision++;
        hints.clear();
        pending = new Map();
        g.phase = phase;
        g.claim = {seat, tile, order, responses: new Map()};
        for (const q of order) {
            const opt = optionsFor(q);
            if (!opt) continue;
            if (players[q].ai) {
                g.claim.responses.set(q, phase === 'rob' ? 'win' : MahjongAI.decideClaim(g, q, opt, tile, g.settings.difficulty));
            } else pending.set(q, opt);
        }
        finishClaims();
    }
    g.startClaims = (seat, tile) => {
        capturePlay();
        ask('claim', seat, tile, [1, 2, 3].map(k => (seat + k) % 4), q => g.claimOptions(q, seat, tile));
    };
    // A meld is fully applied at render time, before the caller's next discard.
    g.render = capturePlay;
    g.offerRob = (order, seat, tile) => ask('rob', seat, tile, order, () => ({win: true, chows: []}));

    function buttons(seat) {
        const opt = pending.get(seat);
        if (opt) {
            const choices = [];
            if (opt.win) choices.push({key: 'win', label: g.phase === 'rob' ? '搶槓胡' : '胡牌'});
            if (opt.pung) choices.push({key: 'pung', label: '碰'});
            if (opt.kong) choices.push({key: 'kong', label: '槓'});
            opt.chows.forEach((combo, i) => choices.push({key: 'chow-' + i, label: '吃 · ' + combo.map(tileName).join(' ')}));
            return choices.concat({key: 'pass', label: '過'});
        }
        if (g.phase !== 'turn' || g.turn !== seat) return [];
        const opts = g.selfOptions(seat);
        const choices = opts.kongs.map(k => ({key: k.kind + '-' + k.tile,
            label: (k.kind === 'added' ? '加槓' : '暗槓') + ' ' + tileName(k.tile)}));
        if (opts.win) choices.unshift({key: 'self', label: '自摸'});
        return choices;
    }
    function nativeView(seat, playback = false) {
        const {index, order} = perspective(seat, players.length);
        const result = r => r && {...r, dealer: index(r.dealer), payer: index(r.payer),
            winds: order(r.winds), delta: order(r.delta), totals: order(r.totals), notes: order(r.notes),
            wins: r.wins?.map(w => ({...w, winner: index(w.winner)}))};
        const over = g.phase === 'end', show = i => i === seat || (over && (g.lastResult.type === 'draw'
            || g.lastResult.wins.some(w => w.winner === i)));
        // A called tile leaves the river. Keep its public face attributed to
        // the discarder even when a BOT claims and discards in the same update.
        const lastDiscards = players.map(() => null);
        for (const {s, a, t, from} of g.actionLog) {
            if (a === 'discard') lastDiscards[s] = {tile: t};
            else if (['chow', 'pung', 'kong'].includes(a) && lastDiscards[from]?.tile === t) lastDiscards[from].called = a;
        }
        if (over && g.lastResult.type === 'win' && !g.lastResult.selfDraw && g.lastResult.winTile != null
            && !g.actionLog.at(-1)?.robbed) {
            const last = lastDiscards[g.lastResult.payer];
            if (last?.tile === g.lastResult.winTile) last.called = 'win';
        }
        return {
            players: order(g.players.map((p, i) => ({
                hand: show(i) ? p.hand : p.hand.length, drawn: i === seat ? p.drawn : null,
                melds: p.melds.map(m => ({...m, from: index(m.from), tiles: m.concealed && !show(i) ? [null, null, null, null] : m.tiles})),
                flowers: p.flowers, discards: p.discards, score: p.score, stats: p.stats,
            }))),
            dealer: index(over ? g.lastResult.dealer : g.dealer), firstDealer: index(g.firstDealer),
            dealerStreak: over ? g.lastResult.dealerStreak : g.dealerStreak,
            roundWind: over ? settledRecord.roundWind : g.roundWind, jiang: over ? settledRecord.jiang : g.jiang,
            turn: index(g.turn), remaining: g.remaining(), turnFlags: g.turnFlags, phase: playback ? 'idle' : g.phase,
            lastDiscard: g.lastDiscard && {...g.lastDiscard, seat: index(g.lastDiscard.seat)},
            lastDiscards: order(lastDiscards),
            claim: !playback && g.claim ? {seat: index(g.claim.seat), tile: g.claim.tile, humanOpt: pending.get(seat)} : null,
            ...(playback ? {} : {history: g.history.map(result)}),
        };
    }
    function capturePlay() {
        const action = g.actionLog?.at(-1)?.a;
        if (g.phase === 'end' || capturedAt === g.actionLog?.length ||
            !['discard', 'chow', 'pung', 'kong', 'addedKong', 'concealedKong'].includes(action)) return;
        capturedAt = g.actionLog.length;
        playNumber++;
        frames.push(players.map((p, i) => p.ai ? null : structuredClone(nativeView(i, true))));
        if (frames.length > 8) frames.shift();
    }
    return {
        start() {
            frames.length = 0;
            playNumber = 0;
            capturedAt = -1;
            pending.clear();
            hints.clear();
            if (!g.handNo) g.newMatch(); else g.startHand();
        },
        advance: flush,
        view(seat) {
            const over = g.phase === 'end', myTurn = g.phase === 'turn' && g.turn === seat;
            const turn = g.phase === 'turn' ? [g.turn] : pending.has(seat) ? [seat] : [];
            const active = turn.includes(seat);
            const p = g.players[seat], result = g.lastResult;
            const meld = (m, owner) => m.concealed && seat !== owner ? '暗槓' :
                ({chow: '吃', pung: '碰', kong: m.concealed ? '暗槓' : '槓'}[m.type]) + ' ' + m.tiles.map(tileName).join(' ');
            const status = over ? result.type === 'draw' ? '流局' :
                result.wins.map(w => name(w.winner) + (result.selfDraw ? '自摸' : '胡牌') + ' ' + w.tai.tai + ' 台').join('、')
                : g.claim ? name(g.claim.seat) + (g.phase === 'rob' ? '加槓 ' : '打出 ') + tileName(g.claim.tile) + '，等待回應'
                : name(g.turn) + '出牌 · 牌牆可摸 ' + g.drawable() + ' 張';
            return {
                round: g.handNo, over, turn, native: nativeView(seat), status: (over ? result.label : g.roundLabel()) + ' · ' + status,
                playNumber, playback: frames.map(f => f[seat]),
                decision: active ? [g.phase, decision, g.phase === 'turn' ? g.actionLog.length : ''].join('-') : null,
                stats: g.players.map(q => '東南西北'[over ? result.winds[q.seat] : g.seatWind(q.seat)] +
                    (q.seat === (over ? result.dealer : g.dealer) ? '（莊）' : '家') + ' · ' + q.score + ' 分'),
                groups: g.players.flatMap((q, i) => {
                    const exposed = q.melds.map(m => meld(m, i)).concat(q.flowers.map(tileName));
                    return [group(name(i) + '的牌河', q.discards.map(tileName)),
                        ...(exposed.length ? [group(name(i) + '的副露與花牌', exposed)] : [])];
                }),
                hand: p.hand.map((t, i) => ({id: t, label: tileName(t), enabled: myTurn,
                    note: i === p.hand.length - 1 && p.drawn === t ? '摸入' : ''})),
                buttons: buttons(seat),
            };
        },
        move(seat, m) {
            frames.length = 0;
            if (m.card !== undefined) {
                check(g.phase === 'turn' && g.turn === seat && g.players[seat].hand.includes(m.card));
                if (m.hint === true) hints.add(seat);
                g.discard(seat, m.card);
                return;
            }
            check(buttons(seat).some(b => b.key === m.key));
            if (m.hint === true) hints.add(seat);
            const opt = pending.get(seat);
            if (opt) {
                const {tile, seat: from, responses} = g.claim;
                const response = m.key.startsWith('chow-') ? {type: 'chow', combo: opt.chows[Number(m.key.slice(5))]} : m.key;
                responses.set(seat, response);
                if (response === 'pass') g.log(seat, 'pass', tile, {from, ...(g.phase === 'rob' ? {rob: true} : {})});
                pending.delete(seat);
                finishClaims();
            } else if (m.key === 'self') g.selfWin(seat);
            else {
                const [kind, tile] = m.key.split('-');
                g.declareKong(seat, kind, Number(tile));
            }
        },
        record: () => g.phase === 'end' ? settledRecord : g.getRecord(),
    };
};
