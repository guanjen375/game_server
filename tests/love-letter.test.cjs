'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Match, cards, ranks, goal, botMove, clues, handIntel, remainingCounts} = require('../games/assets/love-letter.js');
const {startTable} = require('../multiplayer/table.cjs');

const players = Array.from({length: 4}, (_, i) => ({name: 'P' + i, ai: false}));
const deck = ranks.flatMap(i => Array(cards[i].count).fill(i));

// Supply the four retained cards, and the first few draws.
// Fill in the rest from the real deck so impossible test deals fail immediately.
function deal(held, ...draws) {
    const m = new Match(players, {first: 0}), rest = deck.slice();
    assert.equal(held.length, 4);
    assert.ok(draws.length);
    for (const id of [...held, ...draws]) {
        const i = rest.indexOf(id);
        assert.notEqual(i, -1, 'Not enough copies of ' + id);
        rest.splice(i, 1);
    }
    m.held = held.slice();
    m.draw = draws.shift();
    m.pile = rest.concat(draws.reverse());
    return m;
}

function play(m, card, target, guess) {
    assert.ok(m.move(m.actor, {card, target, guess}), 'illegal play on turn ' + (m.events.length + 1));
    return m.events.at(-1);
}

test('four seats draw one, play one, and reject invalid decisions without revealing hidden cards', () => {
    assert.throws(() => new Match(players.slice(1)));
    assert.equal(deck.length, 16);
    const m = deal([1, 2, 3, 4], 1, 7);
    const before = m.view(0);
    assert.deepEqual(before.hand, [1, 1]);
    assert.equal(before.remaining, 10);
    assert.ok(!('moon' in before.board));
    assert.equal(m.record().rulesVersion, 2);
    assert.equal(before.options.length, 3 * 8);
    assert.deepEqual(m.view(1).hand, [2]);
    assert.deepEqual(m.view(1).options, []);
    for (const key of ['held', 'draw', 'pile', 'vault', 'seed']) assert.ok(!(key in before));
    assert.equal(m.move(1, {card: 2, target: 0}), false);
    for (const move of [null, [], {}, {card: 5}, {card: 1, target: 0, guess: 3}, {card: 1, target: 1},
        {card: 1, target: 2, guess: 0}, {card: 1, target: 1, guess: '2'}]) assert.equal(m.move(0, move), false);
    assert.deepEqual(m.view(0), before);
    assert.throws(() => m.nextRound());
    const e = play(m, 1, 1, 2);
    assert.equal(e.out, 1);
    assert.equal(e.revealed, 2);
    assert.deepEqual(m.hand(1), []);
    assert.deepEqual(m.hand(0), [1]);
    assert.deepEqual(m.waiting(), [2]);
    assert.deepEqual(m.hand(2), [3, 7]);
});

test('a missed guess reveals the attacker only to the target and publicly rules out the guess', () => {
    const m = deal([1, 4, 5, 2], 8, 1);
    const e = play(m, 1, 1, 6);
    assert.deepEqual(e, {seat: 0, card: 1, target: 1, guess: 6});
    assert.deepEqual(m.view(1).notes, [{turn: 1, who: 0, rank: 8}]);
    assert.equal(clues(m.view(1))[0].mask, 1 << 8);
    for (const i of [0, 2, 3]) {
        assert.deepEqual(m.view(i).notes, []);
        assert.equal(clues(m.view(i))[1].mask & 1 << 6, 0);
    }
    assert.equal(play(m, 1, 0, 8).out, 0);
    assert.equal(m.view(0).options.length, 0);
});

test('a private read follows the two hands through a direct exchange', () => {
    const m = deal([2, 5, 4, 6], 3, 2);
    play(m, 2, 2);
    assert.deepEqual(m.view(0).notes, [{turn: 1, who: 2, rank: 4}]);
    assert.deepEqual(m.view(2).notes, []);
    const e = play(m, 5, 2);
    assert.deepEqual(e, {seat: 1, card: 5, target: 2});
    assert.deepEqual(m.held, [3, 4, 2, 6]);
    assert.deepEqual(m.view(1).notes, [{turn: 2, received: 4, who: 2, rank: 2}]);
    assert.deepEqual(m.view(2).notes, [{turn: 2, received: 2, who: 1, rank: 4}]);
    assert.deepEqual(m.view(3).notes, []);
    const memory = clues(m.view(0));
    assert.equal(memory[1].mask, 1 << 4);
    assert.notEqual(memory[2].mask, 1 << 2);
    assert.equal(clues(m.view(1))[2].mask, 1 << 2);
    const intel = handIntel(m.view(0));
    assert.deepEqual(intel[1].known, {rank: 4, turn: 2, card: 5, direct: false});
    assert.equal(intel[2].known, null);
    assert.equal(intel[2].previous.turn, 1);
    assert.equal(intel[2].previous.rank, 4);
});

test('exchange knowledge is seat-specific, and matching plays retire it even if another copy remains', () => {
    for (const next of [3, 6]) {
        const m = deal([5, 2, 4, 1], 3, next);
        play(m, 5, 1);
        const seen = {rank: 3, turn: 1, card: 5, direct: true};
        assert.deepEqual(handIntel(m.view(0))[1].known, seen);
        assert.equal(handIntel(m.view(1))[0].known.rank, 2);
        for (const seat of [2, 3]) {
            assert.deepEqual(m.view(seat).notes, []);
            assert.equal(handIntel(m.view(seat))[1].known, null);
        }
        play(m, 3);
        const info = handIntel(m.view(0))[1];
        assert.equal(info.known, null);
        assert.deepEqual(info.previous, seen);
    }
});

test('a matching discard can be a second copy, while playing a different rank preserves a private read', () => {
    for (const card of [4, 3]) {
        const m = deal([2, 4, 1, 5], 6, 3);
        play(m, 2, 1);
        if (card === 4) play(m, 4, 2);
        else play(m, 3);
        const clue = clues(m.view(0))[1];
        if (card === 4) {
            assert.ok(clue.mask & (1 << 3));
            assert.ok(clue.mask & (1 << 4));
        } else assert.equal(clue.mask, 1 << 4);
    }
});

test('wards last one circuit and targeting is skipped when every surviving opponent is protected', () => {
    const m = deal([3, 3, 1, 4], 8, 6, 4, 1, 7);
    play(m, 3);
    assert.equal(m.move(1, {card: 6, target: 0, guess: 0}), false);
    play(m, 3);
    play(m, 1, 3, 4);
    assert.equal(m.actor, 0);
    assert.deepEqual(m.board.wards, [false, true, false, false]);
    const two = deal([3, 1, 2, 4], 8, 6);
    two.board.alive[2] = two.board.alive[3] = false;
    two.held[2] = two.held[3] = null;
    play(two, 3);
    assert.deepEqual(two.view(1).options, [{card: 1}, {card: 6}]);
    play(two, 6);
    assert.equal(two.actor, 0);
    assert.equal(two.board.wards[0], false);
    assert.equal(two.held[1], 1);
});

test('duels compare high cards, keep the winner private and allow ties', () => {
    const m = deal([4, 8, 2, 1], 3);
    assert.deepEqual(play(m, 4, 1), {seat: 0, card: 4, target: 1, out: 0, revealed: 3});
    assert.deepEqual(m.view(0).notes, [{turn: 1, who: 1, rank: 8, mine: 3}]);
    assert.deepEqual(m.view(2).notes, []);
    assert.equal(clues(m.view(2))[1].mask & 0x0e, 0);
    const win = deal([4, 3, 2, 1], 6);
    assert.equal(play(win, 4, 1).out, 1);
    const tie = deal([4, 5, 2, 1], 5);
    assert.equal(play(tie, 4, 1).out, undefined);
    assert.deepEqual(tie.view(1).notes, [{turn: 1, who: 0, rank: 5, mine: 5}]);
    assert.equal(clues(tie.view(0))[1].mask, 1 << 5);
    assert.deepEqual(tie.view(2).notes, []);
});

test('a parity bet accepts zero for even and a miss eliminates the acting seat', () => {
    const m = deal([6, 4, 2, 1], 8);
    assert.equal(play(m, 6, 1, 0).out, 1);
    const loss = deal([6, 4, 2, 1], 8);
    assert.equal(play(loss, 6, 1, 1).out, 0);
    assert.equal(loss.actor, 1);
    assert.equal(clues(loss.view(3))[1].mask, 0x154);
});

test('a discard does not activate a role, replaces it privately, and invalidates earlier clues', () => {
    const m = deal([2, 7, 3, 1], 5, 4, 6, 8);
    play(m, 2, 2);
    assert.equal(clues(m.view(0))[2].mask, 1 << 3);
    const before = remainingCounts(m.view(0));
    assert.deepEqual(play(m, 7, 2), {seat: 1, card: 7, target: 2, discarded: 3});
    assert.equal(m.board.wards[2], false);
    assert.deepEqual(m.board.totals, [2, 7, 3, 0]);
    assert.deepEqual(m.hand(2), [6, 8]);
    assert.deepEqual(m.view(2).notes, [{turn: 2, received: 6}]);
    assert.deepEqual(m.view(1).notes, []);
    assert.ok(clues(m.view(0))[2].mask & (1 << 6));
    assert.equal(handIntel(m.view(0))[2].known, null);
    assert.equal(handIntel(m.view(0))[2].previous.rank, 3);
    before[3]--;
    before[7]--;
    assert.deepEqual(remainingCounts(m.view(1)), before);

    const self = deal([7, 2, 3, 1], 4, 6);
    play(self, 7, 0);
    assert.equal(self.held[0], 6);
    assert.equal(self.board.totals[0], 11);
    const ward = deal([3, 7, 4, 1], 5, 6);
    play(ward, 3);
    assert.equal(ward.move(1, {card: 7, target: 0}), false);
    assert.ok(ward.options(1).some(m => m.target === 1));
});

test('playing or discarding the queen eliminates the holder without a replacement', () => {
    for (const hand of [[8, 4], [4, 8]]) {
        const m = deal([hand[0], 2, 1, 3], hand[1]);
        assert.ok(m.view(0).options.some(o => o.card === 4));
        assert.notEqual(botMove(m.view(0)).card, 8);
        assert.deepEqual(play(m, 8), {seat: 0, card: 8, out: 0, revealed: 4});
        assert.deepEqual(m.hand(0), []);
    }
    const m = deal([7, 8, 2, 1], 4, 3);
    assert.deepEqual(play(m, 7, 1), {seat: 0, card: 7, target: 1, out: 1, revealed: 8});
    assert.deepEqual(m.hand(2), [2, 3]);
    assert.equal(remainingCounts(m.view(0))[8], 0);
    const self = deal([7, 2, 3, 1], 8, 5);
    assert.notEqual(botMove(self.view(0)).target, 0);
    assert.equal(play(self, 7, 0).out, 0);
    assert.deepEqual(self.hand(1), [2, 5]);
});

test('BOT can still play when a protected opponent forces the queen out', () => {
    const m = deal([3, 7, 1, 2], 6, 8);
    m.board.alive[2] = m.board.alive[3] = false;
    m.held[2] = m.held[3] = null;
    play(m, 3);
    assert.deepEqual(m.options(1), [{card: 7, target: 1}, {card: 8}]);
    assert.ok(m.move(1, botMove(m.view(1))));
    assert.equal(m.result.winner, 0);
});

test('the last turn may use the reserved replacement, and tied hands compare discarded points', () => {
    const last = new Match(players, {seed: 2});
    for (const action of [[3], [2,2], [1,1,8], [3], [5,2], [4,0], [7,2], [2,2], [1,3,7]]) play(last, ...action);
    assert.equal(last.view(2).remaining, 0);
    assert.equal(last.result, null);
    assert.deepEqual(last.pile, [1]);
    play(last, 7, 2);
    assert.equal(last.pile.length, 0);
    assert.equal(last.result.reason, 'reveal');
    assert.deepEqual(last.result.letters, [null, 6, 1, 8]);
    assert.equal(last.result.winner, 3);
    const final = last.view(0);
    assert.equal(final.events.at(-1).before, 1);
    assert.equal(final.events.at(-1).after, 0);
    assert.equal(final.review.at(-1).kept, 1);

    const tie = new Match(players, {seed: 555});
    for (const action of [[3], [3], [2,1], [1,0,8], [1,1,4], [5,2], [1,3,2], [1,1,6], [5,2], [7,1]])
        play(tie, ...action);
    assert.deepEqual(tie.result.letters, [null, 4, 4, null]);
    assert.deepEqual(tie.board.totals, [2, 14, 12, 8]);
    assert.equal(tie.first, 2);
    assert.equal(tie.result.winner, 1);
});

test('only a finished round exposes draws, exchanges and replacements for review', () => {
    const m = new Match(players, {seed: 25});
    const actions = [[2,3], [7,3], [4,1], [1,3,5], [1,3,8], [5,2], [7,0], [1,2,2]];
    const early = [];
    for (const action of actions) {
        for (const i of players.keys()) {
            const v = m.view(i);
            assert.ok(!('review' in v));
            assert.ok(!('seed' in v));
            assert.deepEqual(v.events, m.view(0).events);
            for (const e of v.events) {
                for (const key of ['hand', 'draw', 'mine', 'rank', 'received', 'kept', 'other', 'otherKept'])
                    assert.ok(!(key in e));
            }
            early.push(v);
        }
        play(m, ...action);
    }
    assert.ok(early.every(v => !v.review));
    const v = m.view(0);
    assert.equal(v.review.length, actions.length);
    assert.deepEqual(v.review[5], {before: 5, hand: 5, draw: 2, other: 6, kept: 6, otherKept: 2, after: 4});
    assert.deepEqual(v.review[6], {before: 4, hand: 2, draw: 7, other: 6, kept: 2, otherKept: 1, after: 2});
    for (const i of players.keys()) assert.deepEqual(m.view(i).review, v.review);
    assert.ok(!('review' in m.record()));
    assert.deepEqual(Match.replay(m.record()).view(0).review, v.review);
    assert.ok(!('review' in m.nextRound().view(0)));
});

test('BOT remembers the card it handed away and takes a guaranteed knockout at match point', () => {
    const m = new Match(players, {seed: 25, wins: [goal - 1, 1, 0, 0]});
    for (const action of [[2,3], [7,3], [4,1], [1,3,5], [1,3,8], [5,2], [7,0]]) play(m, ...action);
    const move = botMove(m.view(0));
    assert.deepEqual(move, {card: 1, target: 2, guess: 2});
    assert.ok(m.move(0, move));
    assert.ok(m.remaining > 0);
    assert.equal(m.result.reason, 'survivor');
    assert.equal(m.result.finished, true);
    assert.equal(m.result.winner, 0);
    assert.equal(m.result.wins[0], goal);
    assert.deepEqual(m.waiting(), []);
    assert.equal(m.move(0, move), false);
    const next = m.nextRound();
    assert.equal(next.round, 1);
    assert.deepEqual(next.wins, [0, 0, 0, 0]);
});

test('v1 recordings retain their original shuffle, effects, private notes and tiebreak', () => {
    const record = {rulesVersion: 1, seed: 3, players, actions: []};
    for (const [card, target, guess] of [[1,1,1], [1,1,6], [1,3,4], [8], [3], [2,1],
        [6,3,1], [1,0,4], [2,0], [6,1,0], [7], [7]]) {
        const seat = Match.replay(record).actor;
        record.actions.push({seat, card, target, guess});
    }
    const old = Match.replay(record);
    assert.deepEqual(old.result.letters, [5, null, 5, null]);
    assert.equal(old.result.winner, 2);
    assert.equal(old.result.vault, 4);
    assert.ok(old.notes.flat().some(n => n.vault));
    assert.equal(old.record().rulesVersion, 1);
    assert.throws(() => Match.replay({...record, rulesVersion: 99}));
});

test('BOT choices are independent of opponents’ actual hands, pile order and seed', () => {
    const m = deal([1, 2, 3, 4], 7);
    const v = m.view(0), pick = botMove(v);
    m.held.push(m.held.splice(1, 1)[0]);
    m.pile.reverse();
    m.seed++;
    assert.deepEqual(m.view(0), v);
    assert.deepEqual(botMove(m.view(0)), pick);
    assert.ok(m.move(0, pick));
});

test('BOT deals respect every private observation, conserve the deck and replay for each seat', () => {
    for (let seed = 0; seed < 80; seed++) {
        const m = new Match(players, {seed});
        while (!m.result) {
            const v = m.view(m.actor);
            for (const i of players.keys()) {
                const known = clues(m.view(i));
                const intel = handIntel(m.view(i));
                for (const [index, card] of m.held.entries()) {
                    if (card) assert.ok(known[index].mask & (1 << card));
                    else assert.equal(known[index].mask, 0);
                    if (intel[index].known) assert.equal(intel[index].known.rank, card);
                }
            }
            const left = remainingCounts(v);
            for (const card of [...m.held, m.draw, ...m.pile]) if (card) left[card]--;
            assert.ok(left.every(n => n === 0));
            const move = botMove(v);
            assert.ok(v.options.includes(move));
            assert.ok(m.move(m.actor, move));
        }
        assert.ok(m.events.length <= 11);
        const {review} = m.view(0);
        for (const [n, step] of review.entries()) {
            assert.equal(step.before, n ? review[n - 1].after : 11);
            assert.equal(step.after, Math.max(0, step.before - 1 - Number(!!m.events[n].discarded)));
            assert.ok([step.hand, step.draw].includes(m.events[n].card));
        }
        const replay = Match.replay(JSON.parse(JSON.stringify(m.record())));
        for (const i of players.keys()) assert.deepEqual(replay.view(i), m.view(i));
        const next = m.nextRound();
        assert.equal(next.first, m.result.winner);
        assert.equal(next.round, 2);
        assert.deepEqual(next.wins, m.result.wins);
        assert.deepEqual(next.events, []);
    }
});

test('every human and BOT seat layout rejects stale moves, saves results, and restricts restart to the host', () => {
    for (let mask = 0; mask < 8; mask++) {
        const seats = players.map((_, i) => i === 0 || (mask & (1 << (i - 1))) ? 'human' : 'bot');
        const table = startTable('love-letter', seats);
        let state = table.start();
        while (!state.record.finished) {
            const seat = state.views.findIndex(v => v?.options.length);
            const view = state.views[seat];
            const cmd = {action: 'move', seat, decision: view.decision, move: botMove(view)};
            state = table.command(cmd);
            assert.throws(() => table.command(cmd));
        }
        assert.deepEqual(state.views.map(v => v ? 'human' : 'bot'), seats);
        assert.deepEqual(Match.replay(state.record).result, state.record.result);
        assert.throws(() => table.command({action: 'next', seat: 1, decision: state.views[0].decision}));
        const next = table.command({action: 'next', seat: 0, decision: state.views[0].decision});
        assert.equal(next.record.round, 2);
        assert.deepEqual(next.record.wins, state.record.result.wins);
    }
});
