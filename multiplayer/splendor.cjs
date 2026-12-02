'use strict';
const S = require('../games/assets/splendor.js');
const {check} = require('./rules.cjs');

module.exports = function splendorTable(players) {
    let state, round = 0;
    return {
        start() { state = S.createGame(players.length); round++; },
        advance() {
            while (state.phase !== 'over' && players[S.seat(state)].ai) {
                S.play(state, S.chooseMove(state).index);
            }
        },
        view(seat) {
            const over = state.phase === 'over', turn = S.seat(state);
            return {
                round, over, turn: over ? [] : [turn], decision: !over && turn === seat ? String(state.log.length) : null,
                // The regular market UI only needs deck sizes. A blind reservation is private until purchased.
                market: {turn: state.turn, market: state.market, deckSizes: state.decks.map(d => d.length),
                    bank: state.bank, nobles: state.nobles, phase: state.phase, finalRound: state.finalRound, log: state.log,
                    players: state.players.map((p, i) => ({...p, reserved: p.reserved.map(r =>
                        i === seat || !r.blind ? r : {blind: true})}))},
            };
        },
        move(seat, m) {
            check(S.seat(state) === seat && S.play(state, m.index, m.payment));
            if (m.hint === true) state.log.at(-1).hint = true;
        },
        record() {
            if (!state.log.length) return null;
            const finished = state.phase === 'over';
            return {finished, seed: state.seed, players, actions: state.log, result: finished ? {turns: state.turn,
                points: state.players.map(p => p.points), owned: state.players.map(p => p.owned),
                nobles: state.players.map(p => p.nobles), winners: S.winners(state)} : null};
        },
    };
};
