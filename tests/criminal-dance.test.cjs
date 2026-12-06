'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {Match, cards, botMove} = require('../games/assets/criminal-dance.js');
const {startTable} = require('../multiplayer/table.cjs');

const players = Array.from({length: 4}, (_, i) => ({name: '玩家 ' + (i + 1), ai: false}));
function position(hands, seed = 1) {
    const m = new Match(players, {seed});
    m.hands = hands;
    m.actor = 0;
    m.turnNo = 1;
    return m;
}
const play = (card, target) => target === undefined ? {type: 'play', card} : {type: 'play', card, target};
const give = card => ({type: 'give', card});
const privateEvents = (m, i, kind) => m.view(i).events.filter(e => e.type === kind);

test('deal sixteen cards from the basic pack, guarantee the five cards, force the finder to open', () => {
    assert.equal(Object.values(cards).reduce((n, c) => n + c.count, 0), 32);
    const used = new Set();
    for (let seed = 0; seed < 160; seed++) {
        const m = new Match(players, {seed}), deck = m.hands.flat();
        assert.deepEqual(m.hands, new Match(players, {seed}).hands);
        assert.deepEqual(m.hands.map(h => h.length), [4, 4, 4, 4]);
        for (const [id, c] of Object.entries(cards)) {
            assert.ok(deck.filter(k => k === id).length <= c.count);
            if (deck.includes(id)) used.add(id);
        }
        for (const c of ['finder', 'culprit', 'detective', 'alibi', 'accomplice']) assert.ok(deck.includes(c));
        const opener = m.actor;
        assert.deepEqual(m.options(opener), [play('finder')]);
        assert.equal(m.move((opener + 1) % 4, play('finder')), false);
        assert.ok(m.move(opener, play('finder')));
        assert.equal(m.actor, (opener + 1) % 4);
    }
    assert.equal(used.size, 11);
});

test('detective at four cannot accuse, culprit must be alone, an alibi leaves the same public answer as a miss', () => {
    const full = position([['detective', 'alibi', 'civilian', 'culprit'], ['rumor'], [], []]);
    assert.ok(!full.options(0).some(m => m.card === 'culprit'));
    assert.ok(!full.move(0, play('detective', 1)));
    assert.ok(full.move(0, play('detective')));
    assert.deepEqual(full.view(1).events.map(e => e.type), ['play']);
    const a = position([['detective'], ['alibi', 'culprit'], ['civilian'], []]);
    const b = position([['detective'], ['civilian', 'alibi'], ['culprit'], []]);
    for (const m of [a, b]) {
        assert.ok(m.move(0, play('detective', 1)));
        assert.equal(m.result, null);
    }
    assert.deepEqual(a.view(0), b.view(0));
    assert.deepEqual(a.hands[1], ['alibi', 'culprit']);
});

test('only the witness receives a permanent snapshot, never exposed by options or later mutations', () => {
    const m = position([['witness', 'civilian'], ['trade', 'culprit'], ['alibi'], ['detective']]);
    assert.ok(m.move(0, play('witness', 1)));
    assert.deepEqual(privateEvents(m, 0, 'sight')[0].cards, ['trade', 'culprit']);
    assert.ok(m.move(1, play('trade', 2)));
    assert.ok(m.move(2, give('alibi')));
    assert.ok(m.move(1, give('culprit')));
    for (const i of [1, 2, 3]) assert.equal(privateEvents(m, i, 'sight').length, 0);
    assert.deepEqual(privateEvents(m, 0, 'sight')[0].cards, ['trade', 'culprit']);
    assert.deepEqual(privateEvents(m, 0, 'sent'), []);
    assert.deepEqual(privateEvents(m, 3, 'received'), []);
    assert.ok(m.view(3).players.every(p => !('hand' in p)));
    for (const field of ['seed', 'hands', 'actions', 'picks', 'random']) assert.ok(!(field in m.view(3)));
});

test('trade commits are private, cannot be altered or repeated, and resolve together', () => {
    const m = position([['trade', 'dog', 'culprit'], ['witness', 'alibi'], [], ['detective']]);
    for (const target of [0, 2, 9, '1']) assert.equal(m.move(0, play('trade', target)), false);
    assert.ok(m.move(0, play('trade', 1)));
    const before = m.hands.map(h => h.slice()), decision = m.view(1).decision;
    assert.ok(m.move(0, give('culprit')));
    assert.deepEqual(m.hands, before);
    assert.equal(m.view(0).submitted, 'culprit');
    assert.equal(m.view(1).submitted, null);
    assert.equal(m.view(1).decision, decision);
    assert.ok(!JSON.stringify(m.view(3)).includes('culprit'));
    assert.ok(!m.move(0, give('dog')) && !m.move(1, give('dog')) && !m.move(2, give('alibi')));
    assert.ok(m.move(1, give('alibi')));
    assert.deepEqual(m.hands, [['dog', 'alibi'], ['witness', 'culprit'], [], ['detective']]);
    assert.equal(m.actor, 1);
    assert.equal(privateEvents(m, 1, 'received')[0].card, 'culprit');
    const last = position([['trade'], ['culprit'], [], []]);
    assert.deepEqual(last.options(0), [play('trade')]);
    assert.ok(last.move(0, play('trade')));
    assert.equal(last.pending, null);
});

test('group transfers use original hands, include empty neighbors and skip empty turns', () => {
    for (const card of ['exchange', 'rumor']) {
        const m = position([[card], [], ['culprit'], ['alibi']]);
        assert.ok(m.move(0, play(card)));
        if (card === 'exchange') {
            assert.deepEqual(m.waiting(), [2, 3]);
            const token = m.view(2).decision;
            assert.ok(m.move(3, give('alibi')));
            assert.equal(m.view(2).decision, token);
            assert.equal(m.view(3).decision, null);
            assert.ok(m.move(2, give('culprit')));
        }
        assert.deepEqual(m.hands, [['alibi'], [], [], ['culprit']]);
        assert.deepEqual(m.waiting(), [3]);
        assert.equal(privateEvents(m, 3, 'received')[0].card, 'culprit');
        assert.deepEqual(privateEvents(m, 1, 'received'), []);
    }
});

test('a dog hit bypasses alibi, a miss discards just the exposed card and hands the dog over', () => {
    const m = position([['dog'], ['accomplice'], ['culprit'], []]);
    assert.ok(m.move(0, play('dog', 1)));
    assert.deepEqual(m.hands[1], ['dog']);
    assert.ok(!m.accomplices[1]);
    assert.equal(m.view(0).events.at(-1).card, 'accomplice');
    assert.ok(m.move(1, play('dog', 2)));
    assert.deepEqual(m.result.points, [1, 3, 0, 1]);
    const outcomes = new Set();
    for (let seed = 0; seed < 30; seed++) {
        const a = position([['dog'], ['culprit', 'alibi'], [], []], seed);
        assert.ok(a.move(0, play('dog', 1)));
        outcomes.add(a.result?.reason ?? 'miss');
        if (!a.result) assert.deepEqual(a.hands[1], ['culprit', 'dog']);
    }
    assert.deepEqual(outcomes, new Set(['dog', 'miss']));
});

test('score the actual culprit and declared accomplices; carry scores until the five-point series ends', () => {
    const m = position([['accomplice'], ['culprit'], ['accomplice'], ['dog']]);
    assert.ok(m.move(0, play('accomplice')));
    assert.ok(m.move(1, play('culprit')));
    assert.deepEqual(m.result.points, [2, 2, 0, 0]);
    const next = m.nextRound();
    assert.deepEqual(next.startScores, [2, 2, 0, 0]);
    assert.equal(next.round, 2);
    assert.deepEqual(next.accomplices, [false, false, false, false]);
    const d = position([['detective'], ['alibi'], [], ['culprit']]);
    d.accomplices[1] = true;
    d.startScores = [3, 4, 4, 0];
    assert.ok(d.move(0, play('detective', 3)));
    assert.deepEqual(d.result.points, [2, 0, 1, 0]);
    assert.deepEqual(d.result.champions, [0, 2]);
    const fresh = d.nextRound();
    assert.equal(fresh.round, 1);
    assert.deepEqual(fresh.startScores, [0, 0, 0, 0]);
});

test('bots settle every seed, full records reproduce every hidden choice, table views reject stale moves', () => {
    const outcomes = new Set();
    for (let seed = 0; seed < 500; seed++) {
        const m = new Match(players, {seed});
        while (!m.result) {
            assert.ok(m.actions.length < 80);
            const i = m.waiting()[0];
            assert.ok(m.move(i, botMove(m.view(i))));
        }
        assert.ok(m.turnNo <= 16);
        outcomes.add(m.result.reason);
        const record = m.record(), replay = new Match(players, {seed: record.seed});
        for (const a of record.actions) assert.ok(replay.move(a.seat, a));
        assert.deepEqual(replay.result, record.result);
        assert.deepEqual(replay.hands, m.hands);
        assert.deepEqual(replay.events, m.events);
    }
    assert.deepEqual(outcomes, new Set(['detective', 'dog', 'escape']));
    for (let mask = 0; mask < 8; mask++) {
        const seats = players.map((_, i) => i === 0 || (mask & (1 << (i - 1))) ? 'human' : 'bot');
        const table = startTable('criminal-dance', seats);
        let state = table.start();
        while (!state.record.finished) {
            const i = state.views.findIndex(v => v?.options.length);
            const v = state.views[i], cmd = {action: 'move', seat: i, decision: v.decision, move: botMove(v)};
            state = table.command(cmd);
            assert.throws(() => table.command(cmd));
        }
        assert.deepEqual(state.views.map(v => v ? 'human' : 'bot'), seats);
        const next = table.command({action: 'next', seat: 0, decision: state.views[0].decision});
        assert.equal(next.record.round, 2);
        assert.deepEqual(next.record.startScores, state.record.result.scores);
    }
});
