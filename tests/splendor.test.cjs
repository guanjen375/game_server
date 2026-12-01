'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../games/assets/splendor.js');
const policy = require('../games/assets/splendor-policy.js');

function give(s, pieces) {
    pieces.forEach((n, c) => { s.bank[c] -= n; S.current(s).tokens[c] += n; });
}
function inventory(s) {
    const ids = s.decks.flat().concat(s.market.flat().filter(id => id !== null));
    for (const p of s.players) {
        ids.push(...p.owned, ...p.reserved.map(r => r.id));
        assert.ok(p.reserved.length <= 3);
        assert.ok(p.tokens.every(n => Number.isInteger(n) && n >= 0));
        assert.ok(S.sum(p.tokens) <= 10 || (s.phase === 'discard' && S.current(s) === p));
        assert.deepEqual(p.bonuses, S.colors.map(c => p.owned.filter(id => S.cards[id].color === c).length));
        assert.equal(p.points, S.sum(p.owned.map(id => S.cards[id].points)) + 3 * p.nobles.length);
    }
    assert.deepEqual(ids.sort((a, b) => a - b), S.cards.map(c => c.id));
    assert.ok(s.bank.every(n => n >= 0));
    assert.deepEqual(s.bank.map((n, c) => n + S.sum(s.players.map(p => p.tokens[c]))),
        [...Array(5).fill([4, 5, 7][s.players.length - 2]), 5]);
    const nobles = s.nobles.concat(s.players.flatMap(p => p.nobles));
    assert.equal(nobles.length, s.players.length + 1);
    assert.equal(new Set(nobles).size, nobles.length);
}

test('classic card and noble distribution, table sizes, seed and starting supplies', () => {
    assert.equal(S.cards.length, 90);
    for (const [tier, perColor] of [[1, 8], [2, 6], [3, 4]]) {
        for (const color of S.colors) assert.equal(S.cards.filter(c => c.tier === tier && c.color === color).length, perColor);
    }
    assert.equal(S.nobles.length, 10);
    assert.ok(S.nobles.every(n => n.points === 3 && [8, 9].includes(S.sum(n.need))));
    for (const count of [2, 3, 4]) {
        const s = S.createGame(count, 15);
        assert.deepEqual(s, S.createGame(count, 15));
        assert.notDeepEqual(s.market, S.createGame(count, 17).market);
        assert.deepEqual(s.decks.map(d => d.length), [36, 26, 16]);
        assert.ok(s.market.every((row, t) => row.length === 4 && row.every(id => S.cards[id].tier === t + 1)));
        assert.equal(s.nobles.length, count + 1);
        inventory(s);
    }
});

test('taking distinct colors, double at four, scarcity, gold and illegal moves', () => {
    const s = S.createGame(2, 2);
    const initial = structuredClone(s);
    assert.equal(S.play(s, 0), false);
    assert.equal(S.play(s, 76), false);
    assert.deepEqual(s, initial);
    assert.equal(S.legalActions(s).filter(a => a.type === 'take').length, 15);
    assert.equal(S.play(s, 25), true);
    assert.deepEqual(s.players[0].tokens, [2, 0, 0, 0, 0, 0]);
    s.bank = [0, 2, 0, 3, 0, 5];
    const takes = () => S.legalActions(s).filter(a => a.type === 'take').map(a => a.colors);
    assert.deepEqual(takes(), [[1, 3]]);
    s.bank[1] = 0;
    assert.deepEqual(takes(), [[3]]);
    s.bank[3] = 4;
    assert.deepEqual(takes(), [[3], [3, 3]]);
    s.bank[3] = 0;
    assert.deepEqual(takes(), []);
});

test('over ten, return any pieces including newly taken pieces and gold before the next player', () => {
    const s = S.createGame(4, 9);
    give(s, [0, 2, 2, 2, 2, 1]);
    assert.ok(S.play(s, 15)); // white, blue, green
    assert.equal(s.phase, 'discard');
    assert.equal(S.sum(s.players[0].tokens), 12);
    assert.equal(S.play(s, 30), false);
    assert.ok(S.play(s, 60)); // the white just taken
    assert.equal(s.turn, 0);
    assert.ok(S.play(s, 65)); // old gold
    assert.equal(s.turn, 1);
    assert.equal(s.phase, 'play');
    inventory(s);
});

test('open and blind reservations, same-slot refill, no gold, hand cap and empty deck', () => {
    const s = S.createGame(2, 42);
    const original = s.market[0].slice(), replacement = s.decks[0].at(-1);
    assert.ok(S.play(s, 31));
    assert.deepEqual(s.market[0], [original[0], replacement, ...original.slice(2)]);
    assert.deepEqual(s.players[0].reserved, [{id: original[1], blind: false}]);
    assert.equal(s.players[0].tokens[5], 1);
    const hidden = s.decks[1].at(-1), row = s.market[1].slice();
    assert.ok(S.play(s, 43));
    assert.deepEqual(s.market[1], row);
    assert.deepEqual(s.players[1].reserved, [{id: hidden, blind: true}]);
    assert.equal(s.log.at(-1).card, undefined);
    inventory(s);
    s.bank[5] = 0;
    s.players[0].reserved.push({id: s.decks[0].pop(), blind: true});
    s.decks[0].length = 0;
    assert.equal(S.play(s, 42), false);
    assert.ok(S.play(s, 30));
    assert.equal(s.market[0][0], null);
    assert.equal(s.players[0].tokens[5], 1);
    assert.ok(S.play(s, 25));
    assert.equal(S.play(s, 43), false);
    assert.ok(S.legalActions(s).every(a => a.type !== 'reserve'));
});

test('discounted purchases, voluntary gold while holding the color, exact payment and buying from hand', () => {
    const s = S.createGame(2, 7), p = s.players[0];
    s.market[0][0] = 0; // white development, price two red and one black
    give(s, [0, 0, 0, 2, 1, 1]);
    assert.deepEqual(S.quote(p, 0).pay, [0, 0, 0, 2, 1, 0]);
    const before = structuredClone(s);
    for (const pay of [null, [0, 0, 0, 2, 1], [0, 0, 0, 1, 1, 0], [1, 0, 0, 1, 1, 0], [0, 0, 0, .5, 1, 1.5], [0, 0, 0, 2, 0, 2]]) {
        assert.equal(S.play(s, 45, pay), false);
        assert.deepEqual(s, before);
    }
    assert.ok(S.play(s, 45, [0, 0, 0, 1, 1, 1]));
    assert.deepEqual(p.tokens, [0, 0, 0, 1, 0, 0]);
    assert.deepEqual(p.bonuses, [1, 0, 0, 0, 0]);
    assert.deepEqual(s.log[0].payment, [0, 0, 0, 1, 1, 1]);
    assert.equal(s.bank[5], 5);
    const other = S.current(s);
    other.reserved.push({id: 31, blind: true}); // one point, price four white
    other.bonuses[0] = 5;
    const bank = s.bank.slice(), market = structuredClone(s.market);
    assert.deepEqual(S.quote(other, 31).cost, [0, 0, 0, 0, 0]);
    assert.ok(S.play(s, 57));
    assert.equal(other.points, 1);
    assert.equal(other.reserved.length, 0);
    assert.deepEqual(other.owned, [31]);
    assert.deepEqual(s.bank, bank);
    assert.deepEqual(s.market, market);
});

test('nobles require bonuses, resolve after discards and award only one chosen visitor per turn', () => {
    const s = S.createGame(4, 7), p = s.players[0];
    s.nobles = [0, 1, 2];
    give(s, [4, 4, 0, 0, 1, 0]);
    assert.ok(S.play(s, 42));
    assert.deepEqual(p.nobles, []); // the four white and four blue pieces do not count
    s.turn = 4;
    p.bonuses = [4, 4, 4, 0, 0];
    assert.ok(S.play(s, 43));
    assert.equal(s.phase, 'discard');
    assert.deepEqual(p.nobles, []);
    assert.ok(S.play(s, 65));
    assert.equal(s.phase, 'noble');
    assert.deepEqual(S.legalActions(s).map(a => a.noble), [0, 1]);
    assert.equal(S.play(s, 68), false);
    assert.ok(S.play(s, 67));
    assert.equal(s.turn, 5);
    assert.deepEqual(p.nobles, [1]);
    assert.equal(p.points, 3);
    s.turn = 8;
    assert.ok(S.play(s, 44));
    assert.ok(S.play(s, 65));
    assert.deepEqual(p.nobles, [1, 0]);
    assert.equal(s.log.at(-1).visit, 0);
    assert.equal(p.points, 6);
});

test('a 15-point visit triggers equal turns, a later player can win, then fewest purchases breaks ties', () => {
    for (const count of [2, 3, 4]) {
        const s = S.createGame(count, 3);
        s.nobles = [0, 2];
        s.players[0].points = 12;
        s.players[0].bonuses = [4, 4, 0, 0, 0];
        s.players[count - 1].points = 13;
        s.players[count - 1].bonuses = [0, 0, 4, 4, 0];
        assert.ok(S.play(s, 42));
        assert.equal(s.players[0].points, 15);
        assert.equal(s.finalRound, true);
        assert.deepEqual(S.winners(s), []);
        while (s.turn < count) assert.ok(S.play(s, 42));
        assert.equal(s.phase, 'over');
        assert.deepEqual(S.winners(s), [count - 1]);
        assert.deepEqual(S.legalActions(s), []);
        s.players[count - 1].points = 15;
        s.players[0].owned.push(1);
        assert.deepEqual(S.winners(s), [count - 1]);
        s.players[count - 1].owned.push(2);
        assert.deepEqual(S.winners(s), [0, count - 1]);
    }
});

test('model sees visible cards and its own hand, never a blind opponent card or deck order', () => {
    const s = S.createGame(2, 98);
    assert.ok(S.play(s, 42)); // 0 reserves blind, 1 to play
    const encoded = policy.observation(s);
    assert.equal(encoded.length, 267);
    s.players[0].reserved[0].id = (s.players[0].reserved[0].id + 1) % 40;
    s.decks[1].reverse();
    assert.deepEqual(policy.observation(s), encoded);
    s.players[0].reserved[0].blind = false;
    assert.notDeepEqual(policy.observation(s), encoded);
    assert.throws(() => policy.observation(S.createGame(3, 1)), RangeError);
});

test('seeded games finish and replay exactly with both bots, conserving every card and piece', () => {
    const file = fs.readFileSync(path.join(__dirname, '../games/assets/splendor-policy.bin'));
    const trained = policy.fromBuffer(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    for (const count of [2, 3, 4]) for (let seed = 0; seed < 30; seed++) {
        const s = S.createGame(count, seed);
        while (s.phase !== 'over' && s.log.length < 450) {
            const bot = count === 2 && seed % 3 === 0 && S.seat(s) === 1 ? trained : S.chooseMove;
            const action = bot(s);
            assert.ok(S.play(s, action.index));
            inventory(s);
        }
        assert.equal(s.phase, 'over');
        assert.equal(s.turn % count, 0);
        assert.ok(Math.max(...s.players.map(p => p.points)) >= 15);
        const replay = S.createGame(count, seed);
        for (const a of s.log) assert.ok(S.play(replay, a.index, a.payment));
        assert.deepEqual(replay, s);
    }
});
