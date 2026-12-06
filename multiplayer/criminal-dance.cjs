'use strict';
const {Match, botMove} = require('../games/assets/criminal-dance.js');
const {check} = require('./rules.cjs');

module.exports = function criminalDanceTable(players) {
    let match;
    return {
        start() { match = match ? match.nextRound() : new Match(players); },
        advance() {
            for (;;) {
                const bot = match.waiting().find(i => players[i].ai);
                if (bot === undefined) return;
                check(match.move(bot, botMove(match.view(bot))));
            }
        },
        move(seat, move) { check(match.move(seat, move)); },
        view(seat) { return match.view(seat); },
        record() { return match.record(); }
    };
};
