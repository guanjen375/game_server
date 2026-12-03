'use strict';
const { Match } = require('../games/assets/fengsheng.js');
const { check } = require('./rules.cjs');

module.exports = function fengshengTable(players) {
    let match,
        round = 0;
    return {
        start() {
            match = new Match(players);
            round++;
        },
        advance() {
            while (match.prompt && players[match.prompt.seat].ai && !match.winner) {
                check(match.move(match.prompt.seat, match.bot()));
            }
        },
        move(seat, move) {
            check(match.move(seat, move));
        },
        view(seat) {
            return { ...match.view(seat), round };
        },
        record() {
            return match.record();
        }
    };
};
