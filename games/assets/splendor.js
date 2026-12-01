// Base-game development and noble values adapted from domdomegg/splendor (MIT).
// Copyright (c) 2026 Adam Jones. Full notice in credits.txt. Color order: white, blue, green, red, black.
(function (root) {
    'use strict';

    // Tier, permanent gem, prestige, purchase price.
    const cards = [
        [1, 0, 0, [0, 0, 0, 2, 1]],
        [1, 0, 0, [0, 1, 1, 1, 1]],
        [1, 0, 0, [0, 1, 2, 1, 1]],
        [1, 0, 0, [0, 2, 0, 0, 2]],
        [1, 0, 0, [0, 2, 2, 0, 1]],
        [1, 0, 0, [0, 3, 0, 0, 0]],
        [1, 0, 0, [3, 1, 0, 0, 1]],
        [1, 0, 1, [0, 0, 4, 0, 0]],
        [1, 1, 0, [0, 0, 0, 0, 3]],
        [1, 1, 0, [0, 0, 2, 0, 2]],
        [1, 1, 0, [0, 1, 3, 1, 0]],
        [1, 1, 0, [1, 0, 0, 0, 2]],
        [1, 1, 0, [1, 0, 1, 1, 1]],
        [1, 1, 0, [1, 0, 1, 2, 1]],
        [1, 1, 0, [1, 0, 2, 2, 0]],
        [1, 1, 1, [0, 0, 0, 4, 0]],
        [1, 2, 0, [0, 0, 0, 3, 0]],
        [1, 2, 0, [0, 1, 0, 2, 2]],
        [1, 2, 0, [0, 2, 0, 2, 0]],
        [1, 2, 0, [1, 1, 0, 1, 1]],
        [1, 2, 0, [1, 1, 0, 1, 2]],
        [1, 2, 0, [1, 3, 1, 0, 0]],
        [1, 2, 0, [2, 1, 0, 0, 0]],
        [1, 2, 1, [0, 0, 0, 0, 4]],
        [1, 3, 0, [0, 2, 1, 0, 0]],
        [1, 3, 0, [1, 0, 0, 1, 3]],
        [1, 3, 0, [1, 1, 1, 0, 1]],
        [1, 3, 0, [2, 0, 0, 2, 0]],
        [1, 3, 0, [2, 0, 1, 0, 2]],
        [1, 3, 0, [2, 1, 1, 0, 1]],
        [1, 3, 0, [3, 0, 0, 0, 0]],
        [1, 3, 1, [4, 0, 0, 0, 0]],
        [1, 4, 0, [0, 0, 1, 3, 1]],
        [1, 4, 0, [0, 0, 2, 1, 0]],
        [1, 4, 0, [0, 0, 3, 0, 0]],
        [1, 4, 0, [1, 1, 1, 1, 0]],
        [1, 4, 0, [1, 2, 1, 1, 0]],
        [1, 4, 0, [2, 0, 2, 0, 0]],
        [1, 4, 0, [2, 2, 0, 1, 0]],
        [1, 4, 1, [0, 4, 0, 0, 0]],
        [2, 0, 1, [0, 0, 3, 2, 2]],
        [2, 0, 1, [2, 3, 0, 3, 0]],
        [2, 0, 2, [0, 0, 0, 5, 0]],
        [2, 0, 2, [0, 0, 0, 5, 3]],
        [2, 0, 2, [0, 0, 1, 4, 2]],
        [2, 0, 3, [6, 0, 0, 0, 0]],
        [2, 1, 1, [0, 2, 2, 3, 0]],
        [2, 1, 1, [0, 2, 3, 0, 3]],
        [2, 1, 2, [0, 5, 0, 0, 0]],
        [2, 1, 2, [2, 0, 0, 1, 4]],
        [2, 1, 2, [5, 3, 0, 0, 0]],
        [2, 1, 3, [0, 6, 0, 0, 0]],
        [2, 2, 1, [2, 3, 0, 0, 2]],
        [2, 2, 1, [3, 0, 2, 3, 0]],
        [2, 2, 2, [0, 0, 5, 0, 0]],
        [2, 2, 2, [0, 5, 3, 0, 0]],
        [2, 2, 2, [4, 2, 0, 0, 1]],
        [2, 2, 3, [0, 0, 6, 0, 0]],
        [2, 3, 1, [0, 3, 0, 2, 3]],
        [2, 3, 1, [2, 0, 0, 2, 3]],
        [2, 3, 2, [0, 0, 0, 0, 5]],
        [2, 3, 2, [1, 4, 2, 0, 0]],
        [2, 3, 2, [3, 0, 0, 0, 5]],
        [2, 3, 3, [0, 0, 0, 6, 0]],
        [2, 4, 1, [3, 0, 3, 0, 2]],
        [2, 4, 1, [3, 2, 2, 0, 0]],
        [2, 4, 2, [0, 0, 5, 3, 0]],
        [2, 4, 2, [0, 1, 4, 2, 0]],
        [2, 4, 2, [5, 0, 0, 0, 0]],
        [2, 4, 3, [0, 0, 0, 0, 6]],
        [3, 0, 3, [0, 3, 3, 5, 3]],
        [3, 0, 4, [0, 0, 0, 0, 7]],
        [3, 0, 4, [3, 0, 0, 3, 6]],
        [3, 0, 5, [3, 0, 0, 0, 7]],
        [3, 1, 3, [3, 0, 3, 3, 5]],
        [3, 1, 4, [6, 3, 0, 0, 3]],
        [3, 1, 4, [7, 0, 0, 0, 0]],
        [3, 1, 5, [7, 3, 0, 0, 0]],
        [3, 2, 3, [5, 3, 0, 3, 3]],
        [3, 2, 4, [0, 7, 0, 0, 0]],
        [3, 2, 4, [3, 6, 3, 0, 0]],
        [3, 2, 5, [0, 7, 3, 0, 0]],
        [3, 3, 3, [3, 5, 3, 0, 3]],
        [3, 3, 4, [0, 0, 7, 0, 0]],
        [3, 3, 4, [0, 3, 6, 3, 0]],
        [3, 3, 5, [0, 0, 7, 3, 0]],
        [3, 4, 3, [3, 3, 5, 3, 0]],
        [3, 4, 4, [0, 0, 0, 7, 0]],
        [3, 4, 4, [0, 0, 3, 6, 3]],
        [3, 4, 5, [0, 0, 0, 7, 3]],
    ].map(([tier, color, points, cost], id) => ({id, tier, color, points, cost}));

    const nobles = [
        [4, 4, 0, 0, 0],
        [0, 4, 4, 0, 0],
        [0, 0, 4, 4, 0],
        [0, 0, 0, 4, 4],
        [4, 0, 0, 0, 4],
        [3, 3, 3, 0, 0],
        [0, 3, 3, 3, 0],
        [0, 0, 3, 3, 3],
        [3, 0, 0, 3, 3],
        [3, 3, 0, 0, 3],
    ].map((need, id) => ({id, need, points: 3}));

    const GOLD = 5;
    const colors = [0, 1, 2, 3, 4];
    const sum = values => values.reduce((a, b) => a + b, 0);
    const seat = state => state.turn % state.players.length;
    const current = state => state.players[seat(state)];

    // Match the reference model's action order: singles, pairs, then triples.
    const distinct = colors.map(c => [c]);
    for (const a of colors) for (const b of colors.slice(a + 1)) distinct.push([a, b]);
    for (const a of colors) for (const b of colors.slice(a + 1)) {
        for (const c of colors.slice(b + 1)) distinct.push([a, b, c]);
    }

    function createGame(count = 4, seed = Math.floor(Math.random() * 2 ** 32)) {
        if (![2, 3, 4].includes(count)) throw new RangeError('A table needs two to four players');
        let rng = seed >>> 0;
        function shuffle(list) {
            for (let i = list.length - 1; i > 0; i--) {
                rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
                const j = Math.floor(rng / 2 ** 32 * (i + 1));
                [list[i], list[j]] = [list[j], list[i]];
            }
            return list;
        }
        const decks = [1, 2, 3].map(t => shuffle(cards.filter(c => c.tier === t).map(c => c.id)));
        const market = decks.map(deck => Array.from({length: 4}, () => deck.pop()));
        const gems = [4, 5, 7][count - 2];
        return {
            seed: seed >>> 0, decks, market, nobles: shuffle(nobles.map(n => n.id)).slice(0, count + 1),
            bank: [...Array(5).fill(gems), 5],
            players: Array.from({length: count}, () => ({
                tokens: Array(6).fill(0), bonuses: Array(5).fill(0), owned: [], reserved: [], nobles: [], points: 0
            })),
            turn: 0, phase: 'play', finalRound: false, log: []
        };
    }

    function quote(player, id) {
        const cost = cards[id].cost.map((price, c) => Math.max(0, price - player.bonuses[c]));
        const pay = cost.map((price, c) => Math.min(price, player.tokens[c]));
        pay.push(sum(cost) - sum(pay));
        return {cost, pay, missing: Math.max(0, pay[GOLD] - player.tokens[GOLD])};
    }

    function validPayment(player, cost, pay) {
        return Array.isArray(pay) && pay.length === 6 &&
            player.tokens.every((held, c) => Number.isInteger(pay[c]) && pay[c] >= 0 && pay[c] <= held) &&
            cost.every((price, c) => pay[c] <= price) && sum(pay) === sum(cost);
    }

    function eligibleNobles(state) {
        const player = current(state);
        return state.nobles.filter(id => nobles[id].need.every((n, c) => player.bonuses[c] >= n));
    }

    // Every index is unique within a position. Slot indices stay fixed when a pile runs out.
    function legalActions(state) {
        const p = current(state);
        if (state.phase === 'over') return [];
        if (state.phase === 'discard') return p.tokens.flatMap((n, color) =>
            n ? [{index: 60 + color, type: 'discard', color}] : []);
        if (state.phase === 'noble') return eligibleNobles(state).map(id => ({index: 66 + id, type: 'noble', noble: id}));

        const actions = [];
        const available = colors.filter(c => state.bank[c] > 0);
        const needed = Math.min(3, available.length);
        distinct.forEach((group, index) => {
            if (group.length === needed && group.every(c => state.bank[c] > 0)) {
                actions.push({index, type: 'take', colors: group});
            }
        });
        for (const c of colors) if (state.bank[c] >= 4) actions.push({index: 25 + c, type: 'take', colors: [c, c]});
        const canReserve = p.reserved.length < 3;
        state.market.forEach((row, tier) => {
            row.forEach((id, slot) => {
                if (id === null) return;
                const position = tier * 4 + slot;
                if (canReserve) actions.push({index: 30 + position, type: 'reserve', tier, slot, card: id});
                if (!quote(p, id).missing) actions.push({index: 45 + position, type: 'buy', tier, slot, card: id});
            });
            if (canReserve && state.decks[tier].length) actions.push({index: 42 + tier, type: 'blind', tier});
        });
        p.reserved.forEach(({id}, reserved) => {
            if (!quote(p, id).missing) actions.push({index: 57 + reserved, type: 'buy', reserved, card: id});
        });
        if (!actions.length) actions.push({index: 76, type: 'pass'});
        return actions;
    }

    function awardNoble(state, id) {
        const player = current(state);
        state.nobles.splice(state.nobles.indexOf(id), 1);
        player.nobles.push(id);
        player.points += nobles[id].points;
    }

    function endTurn(state) {
        if (current(state).points >= 15) state.finalRound = true;
        state.turn++;
        state.phase = state.finalRound && seat(state) === 0 ? 'over' : 'play';
    }

    function finishAction(state, entry) {
        if (sum(current(state).tokens) > 10) {
            state.phase = 'discard';
            return;
        }
        const eligible = eligibleNobles(state);
        if (eligible.length > 1) {
            state.phase = 'noble';
            return;
        }
        if (eligible.length) {
            entry.visit = eligible[0];
            awardNoble(state, entry.visit);
        }
        endTurn(state);
    }

    // Validate the entire move before changing the table, including voluntary gold substitution.
    function play(state, index, payment) {
        const action = legalActions(state).find(a => a.index === index);
        if (!action) return false;
        const p = current(state);
        const entry = {...action, turn: state.turn, seat: seat(state)};
        if (action.type === 'buy') {
            const bill = quote(p, action.card);
            const pay = payment === undefined ? bill.pay : payment;
            if (!validPayment(p, bill.cost, pay)) return false;
            entry.payment = pay.slice();
            pay.forEach((n, c) => { p.tokens[c] -= n; state.bank[c] += n; });
            if (action.reserved !== undefined) p.reserved.splice(action.reserved, 1);
            p.owned.push(action.card);
            p.bonuses[cards[action.card].color]++;
            p.points += cards[action.card].points;
        } else if (action.type === 'take') {
            for (const c of action.colors) { state.bank[c]--; p.tokens[c]++; }
        } else if (action.type === 'reserve' || action.type === 'blind') {
            const blind = action.type === 'blind';
            const id = blind ? state.decks[action.tier].pop() : action.card;
            p.reserved.push({id, blind});
            entry.gold = state.bank[GOLD] > 0;
            if (entry.gold) { state.bank[GOLD]--; p.tokens[GOLD]++; }
        } else if (action.type === 'discard') {
            p.tokens[action.color]--;
            state.bank[action.color]++;
        } else if (action.type === 'noble') {
            awardNoble(state, action.noble);
        }
        if (action.slot !== undefined) state.market[action.tier][action.slot] = state.decks[action.tier].pop() ?? null;
        state.log.push(entry);
        if (action.type === 'noble') endTurn(state);
        else finishAction(state, entry);
        return true;
    }

    function winners(state) {
        if (state.phase !== 'over') return [];
        const high = Math.max(...state.players.map(p => p.points));
        const leaders = state.players.map((p, i) => i).filter(i => state.players[i].points === high);
        const fewest = Math.min(...leaders.map(i => state.players[i].owned.length));
        return leaders.filter(i => state.players[i].owned.length === fewest);
    }

    // Evaluate a visible development using the discounts and nobles it helps unlock.
    function cardValue(state, p, id) {
        const card = cards[id], color = card.color;
        let nobleGain = 0;
        for (const n of state.nobles) {
            const need = nobles[n].need;
            if (need[color] <= p.bonuses[color]) continue;
            const left = sum(need.map((cost, c) => Math.max(0, cost - p.bonuses[c])));
            nobleGain = Math.max(nobleGain, 4 / left);
        }
        return 2.5 + 1.5 / (1 + p.bonuses[color]) + card.points * 2.8 + nobleGain;
    }

    function chooseMove(state) {
        const legal = legalActions(state);
        if (legal.length <= 1) return legal[0] ?? null;
        const p = current(state);
        if (state.phase === 'noble') return legal[0];
        const targets = state.market.flat().filter(id => id !== null).concat(p.reserved.map(r => r.id));
        const plans = targets.map(id => {
            const bill = quote(p, id);
            const gaps = bill.cost.map((cost, c) => Math.max(0, cost - p.tokens[c]));
            const value = cardValue(state, p, id);
            const blocked = sum(gaps.map((n, c) => Math.max(0, n - state.bank[c])));
            return {id, gaps, cost: bill.cost, missing: bill.missing, value,
                priority: value / (1 + bill.missing + Math.max(0, blocked - p.tokens[GOLD]) * 2)};
        }).sort((a, b) => b.priority - a.priority);
        const goal = plans[0];
        const demand = colors.map(c => plans.slice(0, 4).reduce((n, plan, rank) =>
            n + Math.min(2, plan.gaps[c]) / (rank + 1), 0));
        function rating(a) {
            if (a.type === 'buy') {
                const bill = quote(p, a.card);
                return 100 + cardValue(state, p, a.card) - sum(bill.pay) * .24 - bill.pay[GOLD] * .45;
            }
            if (a.type === 'discard') {
                if (a.color === GOLD) return -100;
                const c = a.color, spare = p.tokens[c] - (goal ? goal.cost[c] : 0);
                return (spare > 0 ? 4 : 0) + p.tokens[c] * .65 - demand[c] - (goal?.gaps[c] || 0);
            }
            if (a.type === 'take') {
                const added = colors.map(c => a.colors.filter(g => g === c).length);
                const progress = goal ? sum(added.map((n, c) => Math.min(n, goal.gaps[c]))) : 0;
                return progress * 3 + sum(added.map((n, c) => n * (.5 + demand[c] * .4 - p.tokens[c] * .15)))
                    - Math.max(0, sum(p.tokens) + a.colors.length - 10) * .65;
            }
            if (a.type === 'reserve' && state.bank[GOLD] && goal?.id === a.card) {
                return goal.missing === 1 ? 6 : 2.2;
            }
            return -10;
        }
        return legal.reduce((best, a) => rating(a) > rating(best) ? a : best);
    }

    const api = {cards, nobles, GOLD, colors, sum, seat, current, createGame, quote, legalActions, play, winners, chooseMove};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.Splendor = api;
})(globalThis);
