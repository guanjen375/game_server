'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Match, cards, ranks, vault, goal, botMove, clues, remainingCounts} = require('../games/assets/love-letter.js');
const {startTable} = require('../multiplayer/table.cjs');

const players = Array.from({length: 4}, (_, i) => ({name: 'P' + i, ai: false}));
const deck = ranks.flatMap(i => Array(cards[i].count).fill(i));

// Supply the four retained cards, the vault, the moon and the first few draws.
// Fill in the rest from the real deck so impossible test deals fail immediately.
function deal(held, hidden, moon, ...draws) {
    const m = new Match(players, {first: 0}), rest = deck.slice();
    assert.equal(held.length, 4);
    assert.ok(draws.length);
    for (const id of [...held, hidden, moon, ...draws]) {
        const i = rest.indexOf(id);
        assert.notEqual(i, -1, 'Not enough copies of ' + id);
        rest.splice(i, 1);
    }
    m.held = held.concat(hidden);
    m.board.moon = moon;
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
    assert.equal(deck.length, 18);
    const m = deal([1, 2, 3, 4], 5, 6, 1, 7);
    const before = m.view(0);
    assert.deepEqual(before.hand, [1, 1]);
    assert.equal(before.remaining, 11);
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
    const m = deal([1, 4, 5, 2], 7, 3, 8, 1);
    const e = play(m, 1, 1, 6);
    assert.deepEqual(e, {seat: 0, card: 1, target: 1, guess: 6, moon: 3});
    assert.deepEqual(m.view(1).notes, [{turn: 1, who: 0, rank: 8}]);
    assert.equal(clues(m.view(1))[0].mask, 1 << 8);
    for (const i of [0, 2, 3]) {
        assert.deepEqual(m.view(i).notes, []);
        assert.equal(clues(m.view(i))[1].mask & 1 << 6, 0);
    }
    assert.equal(play(m, 1, 0, 8).out, 0);
    assert.equal(m.view(0).options.length, 0);
});

test('private viewing follows cards through an exchange, including the hidden vault', () => {
    const m = deal([2, 5, 4, 6], 7, 1, 3, 2);
    play(m, 2, 2);
    assert.deepEqual(m.view(0).notes, [{turn: 1, who: 2, rank: 4, vault: 7}]);
    assert.deepEqual(m.view(2).notes, []);
    const e = play(m, 5, 2);
    assert.deepEqual(e, {seat: 1, card: 5, target: 2, moon: 1});
    assert.deepEqual(m.held, [3, 4, 7, 6, 2]);
    assert.deepEqual(m.view(1).notes, [{turn: 2, received: 4, vault: 2}]);
    assert.deepEqual(m.view(2).notes, [{turn: 2, received: 7, who: 1, rank: 4}]);
    assert.deepEqual(m.view(3).notes, []);
    const memory = clues(m.view(0));
    assert.equal(memory[1].mask, 1 << 4);
    assert.equal(memory[2].mask, 1 << 7);
    assert.notEqual(memory[vault].mask, 1 << 2);
    assert.equal(clues(m.view(1))[vault].mask, 1 << 2);
});

test('a matching discard can be a second copy, while playing a different rank preserves a private read', () => {
    for (const card of [4, 3]) {
        const m = deal([2, 4, 1, 5], 7, 1, 6, 3);
        play(m, 2, 1);
        if (card === 4) play(m, 4, 3);
        else play(m, 3);
        const clue = clues(m.view(0))[1];
        if (card === 4) {
            assert.ok(clue.mask & (1 << 3));
            assert.ok(clue.mask & (1 << 4));
        } else assert.equal(clue.mask, 1 << 4);
    }
});

test('wards last one circuit and targeting is skipped when every surviving opponent is protected', () => {
    const m = deal([3, 3, 1, 4], 2, 5, 8, 6, 4, 1, 7);
    play(m, 3);
    assert.equal(m.move(1, {card: 6, target: 0, guess: 0}), false);
    play(m, 3);
    play(m, 1, 3, 4);
    assert.equal(m.actor, 0);
    assert.deepEqual(m.board.wards, [false, true, false, false]);
    const two = deal([3, 1, 2, 4], 7, 5, 8, 6);
    two.board.alive[2] = two.board.alive[3] = false;
    two.held[2] = two.held[3] = null;
    play(two, 3);
    assert.deepEqual(two.view(1).options, [{card: 1}, {card: 6}]);
    play(two, 6);
    assert.equal(two.actor, 0);
    assert.equal(two.board.wards[0], false);
    assert.equal(two.held[1], 1);
});

test('duels use distance to the moon, expose only the loser, and give ties a private clue', () => {
    const m = deal([4, 8, 2, 1], 7, 4, 3);
    assert.deepEqual(play(m, 4, 1), {seat: 0, card: 4, target: 1, moon: 4, out: 1, revealed: 8});
    assert.ok(!(clues(m.view(2))[0].mask & 1 << 8));
    const loss = deal([4, 3, 2, 1], 7, 4, 6);
    assert.equal(play(loss, 4, 1).out, 0);
    const tie = deal([4, 5, 2, 1], 7, 4, 3);
    assert.equal(play(tie, 4, 1).out, undefined);
    assert.deepEqual(tie.view(1).notes, [{turn: 1, who: 0, tie: 1}]);
    assert.equal(clues(tie.view(0))[1].mask, 1 << 3 | 1 << 5);
    assert.deepEqual(tie.view(2).notes, []);
});

test('a parity bet accepts zero for even and a miss eliminates the acting seat', () => {
    const m = deal([6, 4, 2, 1], 7, 4, 8);
    assert.equal(play(m, 6, 1, 0).out, 1);
    const loss = deal([6, 4, 2, 1], 7, 4, 8);
    assert.equal(play(loss, 6, 1, 1).out, 0);
    assert.equal(loss.actor, 1);
    assert.equal(clues(loss.view(3))[1].mask, 0x154);
});

test('the public moon exchange changes the counts and the known hand', () => {
    const m = deal([7, 2, 6, 1], 5, 3, 4);
    const before = remainingCounts(m.view(1));
    const e = play(m, 7);
    assert.equal(e.newMoon, 4);
    assert.equal(m.board.moon, 4);
    assert.equal(m.held[0], 3);
    assert.equal(clues(m.view(2))[0].mask, 1 << 3);
    before[3]++;
    before[4]--;
    before[7]--;
    assert.deepEqual(remainingCounts(m.view(1)), before);
});

test('a moon match forces the queen, but the vault exchange is always private', () => {
    for (const hand of [[8, 4], [4, 8]]) {
        const m = deal([hand[0], 2, 1, 3], 6, 4, hand[1]);
        assert.deepEqual(m.view(0).options, [{card: 8}]);
        assert.equal(m.move(0, {card: 4, target: 1}), false);
        assert.deepEqual(play(m, 8), {seat: 0, card: 8, moon: 4});
        assert.deepEqual(m.view(0).notes, [{turn: 1, received: 6, vault: 4}]);
        assert.deepEqual(m.view(1).notes, []);
        assert.equal(m.held[0], 6);
        assert.equal(m.held[vault], 4);
    }
    const free = deal([8, 2, 1, 3], 6, 4, 5);
    assert.deepEqual(free.view(0).options.map(o => o.card), [8, 5, 5, 5]);
});

test('the last card still resolves, with ties broken in play order from the opener', () => {
    const tie = new Match(players, {seed: 3});
    for (const action of [[1,1,1], [1,1,6], [1,3,4], [8], [3], [2,1], [6,3,1], [1,0,4], [2,0], [6,1,0], [7]])
        play(tie, ...action);
    assert.equal(tie.pile.length, 0);
    assert.equal(tie.result, null);
    play(tie, 7);
    assert.equal(tie.result.reason, 'reveal');
    assert.deepEqual(tie.result.letters, [5, null, 5, null]);
    assert.equal(tie.first, 2);
    assert.equal(tie.result.winner, 2);
    const m = new Match(players, {seed: 57});
    for (const action of [[1,3,5], [1,0,4], [4,3], [3], [3], [8], [7], [2,1], [1,0,4], [6,0,1], [5,3], [5,1]])
        play(m, ...action);
    assert.deepEqual(m.result.letters, [null, 6, null, 4]);
    assert.equal(m.result.winner, 1);
});

test('BOT deduces a guaranteed knockout from a public exchange and ends the match immediately', () => {
    const m = new Match(players, {seed: 13, wins: [0, 1, goal - 1, 0]});
    for (const action of [[3], [1,1,4], [1,3,4], [6,3,1], [6,0,0], [7]]) play(m, ...action);
    assert.equal(m.actor, 2);
    const move = botMove(m.view(2));
    assert.deepEqual(move, {card: 1, target: 1, guess: 4});
    assert.ok(m.move(2, move));
    assert.ok(m.pile.length > 0);
    assert.equal(m.result.reason, 'survivor');
    assert.equal(m.result.finished, true);
    assert.equal(m.result.winner, 2);
    assert.equal(m.result.wins[2], goal);
    assert.deepEqual(m.waiting(), []);
    assert.equal(m.move(2, move), false);
    const next = m.nextRound();
    assert.equal(next.round, 1);
    assert.deepEqual(next.wins, [0, 0, 0, 0]);
});

test('BOT choices are independent of opponents’ actual hands, vault, pile order and seed', () => {
    const m = deal([1, 2, 3, 4], 6, 5, 7);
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
                for (const [index, card] of m.held.entries()) {
                    if (card) assert.ok(known[index].mask & (1 << card));
                    else assert.equal(known[index].mask, 0);
                }
            }
            const left = remainingCounts(v);
            for (const card of [...m.held, m.draw, ...m.pile]) if (card) left[card]--;
            assert.ok(left.every(n => n === 0));
            const move = botMove(v);
            assert.ok(v.options.includes(move));
            assert.ok(m.move(m.actor, move));
        }
        assert.ok(m.events.length <= 12);
        const replay = Match.replay(JSON.parse(JSON.stringify(m.record())));
        for (const i of players.keys()) assert.deepEqual(replay.view(i), m.view(i));
        const next = m.nextRound();
        assert.equal(next.first, (m.first + 1) % 4);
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
