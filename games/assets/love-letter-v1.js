// Replay support for deals recorded before rulesVersion 2.
// Live tables always use the current deck and never select this module.
(() => {
    'use strict';
    const seats = [0, 1, 2, 3], ranks = [1, 2, 3, 4, 5, 6, 7, 8], vault = 4;
    const pack = [1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 4, 5, 5, 6, 6, 7, 7, 8];
    const distance = (rank, moon) => Math.abs(rank - moon);

    function forced(hand, moon) {
        return hand.includes(8) && hand.includes(moon) && moon !== 8;
    }

    function options(board, seat, hand) {
        const targets = seats.filter(i => i !== seat && board.alive[i] && !board.wards[i]);
        const moves = [];
        for (const card of forced(hand, board.moon) ? [8] : new Set(hand)) {
            if (![1, 2, 4, 5, 6].includes(card) || !targets.length) moves.push({card});
            else for (const target of targets) {
                if (card === 1 || card === 6) {
                    for (const guess of card === 1 ? ranks : [1, 0]) moves.push({card, target, guess});
                } else moves.push({card, target});
            }
        }
        return moves;
    }

    function resolve(board, held, seat, draw, move, tell) {
        const {card, target, guess} = move, moon = board.moon;
        const e = {seat, ...move, moon};
        if (held[seat] === card) held[seat] = draw;
        const out = i => {
            e.out = i;
            e.revealed = held[i];
            held[i] = null;
            board.alive[i] = false;
        };
        if (target !== undefined) {
            const mine = held[seat], theirs = held[target];
            switch (card) {
            case 1:
                if (guess === theirs) out(target);
                else tell(target, {who: seat, rank: mine});
                break;
            case 2:
                tell(seat, {who: target, rank: theirs, vault: held[vault]});
                break;
            case 4: {
                const diff = distance(mine, moon) - distance(theirs, moon);
                if (diff) out(diff > 0 ? seat : target);
                else {
                    tell(seat, {who: target, tie: distance(mine, moon)});
                    tell(target, {who: seat, tie: distance(theirs, moon)});
                }
                break;
            }
            case 5:
                held[seat] = theirs;
                held[target] = held[vault];
                held[vault] = mine;
                tell(seat, {received: theirs, vault: mine});
                tell(target, {received: held[target], who: seat, rank: theirs});
                break;
            case 6:
                out(theirs % 2 === guess ? target : seat);
                break;
            }
        } else if (card === 3) board.wards[seat] = true;
        else if (card === 7) {
            board.moon = e.newMoon = held[seat];
            held[seat] = moon;
        } else if (card === 8) {
            [held[seat], held[vault]] = [held[vault], held[seat]];
            tell(seat, {received: held[seat], vault: held[vault]});
        }
        return e;
    }

    const legacy = {
        version: 1, pack, goal: 3, reserve: 0, options, resolve,
        deal(pile, board) {
            const held = pile.splice(0, 5);
            board.moon = pile.pop();
            return held;
        },
        reveal(result, held) { result.vault = held[vault]; }
    };
    if (typeof module === 'object' && module.exports) module.exports = legacy;
    else window.MoonLettersV1 = legacy;
})();
