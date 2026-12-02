'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {startTable} = require('../multiplayer/table.cjs');
const S = require('../games/assets/splendor.js');
const {seatLayouts} = require('./rooms-seat-layouts.cjs');

function choose(game, v) {
    if (v.board) return v.board.legal[0];
    if (v.market) {
        const s = {...v.market, decks: v.market.deckSizes.map(n => Array(n))};
        return {index: S.chooseMove(s).index};
    }
    const hand = v.hand.filter(c => c.enabled);
    if (game === 'bigtwo') {
        if (v.buttons.length) return {key: 'pass'};
        return {cards: [hand.find(c => c.id === 'C3')?.id || hand[0].id]};
    }
    const choice = v.buttons?.find(b => ['win', 'self', 'pass'].includes(b.key));
    if (choice) return {key: choice.key};
    if (hand.length) return {card: hand[0].id};
    return {key: v.buttons[0].key};
}

function checkRound(game, seats) {
    test(game + ' ' + seats.join('/') + ' settles, records the players and deals again', () => {
        const table = startTable(game, seats);
        let state = table.start(), steps = 0;
        const humanMoves = new Set();
        while (!state.views[0].over) {
            assert.ok(++steps < 1500, 'match must finish');
            const seat = state.views.findIndex(v => v?.decision != null);
            assert.notEqual(seat, -1, 'at least one player can act');
            const v = state.views[seat];
            if (steps === 1 && v.hand) {
                const guest = state.views.find((other, i) => i !== seat && other !== null);
                if (!game.startsWith('mahjong')) assert.ok(!v.hand.some(c => guest.hand.some(gc => gc.id === c.id)));
                for (const key of ['hands', 'wall', 'record', 'dealt']) assert.ok(!(key in guest));
            }
            if (v.market) assert.ok(!('decks' in v.market || 'seed' in v.market));
            const cmd = {action: 'move', seat, decision: v.decision, move: choose(game, v)};
            state = table.command(cmd);
            assert.throws(() => table.command(cmd), /更新/);
            humanMoves.add(seat);
            if (game.startsWith('mahjong') && state.record) {
                const latest = seats.map(() => null);
                for (const a of state.record.actions) if (a.a === 'discard') latest[a.s] = a.t;
                for (const [viewer, view] of state.views.entries()) if (view) {
                    assert.deepEqual(Array.from(view.native.lastDiscards, d => d?.tile ?? null),
                        latest.map((_, i) => latest[(viewer + i) % seats.length]));
                    for (const frame of view.playback) {
                        assert.equal(frame.phase, 'idle');
                        assert.equal(frame.claim, null);
                        for (const p of frame.players.slice(1)) {
                            assert.equal(typeof p.hand, 'number');
                            assert.equal(p.drawn, null);
                            assert.ok(p.melds.every(m => !m.concealed || m.tiles.every(t => t === null)));
                        }
                    }
                }
            }
        }
        assert.ok(humanMoves.size >= 1);
        assert.ok(state.record.finished);
        const players = Object.values(state.record.players);
        assert.equal(players.filter(p => !p.ai).length, seats.filter(k => k === 'human').length);
        const decision = state.views[0].decision;
        assert.throws(() => table.command({action: 'next', seat: 1, decision}));
        const next = table.command({action: 'next', seat: 0, decision});
        assert.equal(next.views[0].over, false);
        assert.throws(() => table.command({action: 'next', seat: 0, decision}));
    });
}

for (const game of ['reversi', 'banqi', 'xiangqi', 'bigtwo', 'gongzhu', 'paipaizhan', 'mahjong', 'mahjong-me', 'splendor']) {
    const counts = game === 'splendor' ? [2, 3, 4] : ['reversi', 'banqi', 'xiangqi'].includes(game) ? [2] : [4];
    for (const seats of counts.flatMap(seatLayouts)) {
        if (seats.slice(1).includes('human')) checkRound(game, seats);
    }
}

test('simultaneous cards stay private and another seat can submit its original choice', () => {
    const table = startTable('paipaizhan', ['human', 'human', 'human', 'human']);
    const {views} = table.start();
    const submit = i => table.command({action: 'move', seat: i, decision: views[i].decision, move: {card: views[i].hand[0].id}});
    const after = submit(0);
    assert.equal(after.views[0].decision, null);
    assert.ok(after.views[1].groups.at(-1).items.includes('玩家 1 已蓋'));
    assert.equal(after.views[1].native.picks[3], true);
    assert.equal(after.views[0].native.picks[0], views[0].hand[0].id);
    assert.throws(() => submit(0));
    assert.throws(() => table.command({action: 'move', seat: 1, decision: views[1].decision, move: {card: views[0].hand[0].id}}));
    submit(1); submit(2);
    const reveal = submit(3);
    assert.notEqual(reveal.views[0].decision, views[0].decision);
});

test('native tables rotate each private hand to the bottom and send only counts for opponents', () => {
    for (const game of ['bigtwo', 'paipaizhan', 'gongzhu', 'mahjong', 'mahjong-me']) {
        const {views} = startTable(game, Array(4).fill('human')).start();
        for (const [mine, v] of views.entries()) {
            const hands = v.native.hands || v.native.players.map(p => p.hand);
            const ids = hand => Array.from(hand, c => c?.id ?? c);
            assert.deepEqual(ids(hands[0]), Array.from(v.hand, c => c.id), game);
            for (let i = 1; i < 4; i++) assert.equal(hands[i], views[(mine + i) % 4].hand.length, game);
            if (game.startsWith('mahjong')) {
                assert.ok(v.native.players.slice(1).every(p => p.drawn === null));
                for (const key of ['wall', 'dealt', 'actionLog']) assert.ok(!(key in v.native));
            }
        }
    }
    const dark = startTable('banqi', ['human', 'human']).start().views[1].native;
    assert.equal(dark.turn, 'north');
    assert.ok(!('hiddenLayout' in dark));
});

for (const slug of ['mahjong', 'mahjong-me']) {
    test(slug + ' keeps the public discard with its owner after another player calls it', () => {
        const table = startTable(slug, Array(4).fill('human'));
        let {views} = table.start();
        for (let step = 0; step < 80 && !views[0].over; step++) {
            const from = views.findIndex(v => v.decision && v.hand.some(c => c.enabled));
            assert.ok(from >= 0);
            const v = views[from];
            const pair = v.hand.find(c => views.some((other, i) => i !== from &&
                other.hand.filter(h => h.id === c.id).length >= 2));
            const tile = (pair || v.hand[0]).id;
            ({views} = table.command({action: 'move', seat: from, decision: v.decision, move: {card: tile}}));
            let claim;
            while (views[0].native.phase === 'claim') {
                const i = views.findIndex(s => s.decision);
                const respond = views[i];
                const called = !claim && respond.buttons.find(b => b.key === 'pung' || b.key.startsWith('chow-'));
                if (called) claim = {seat: i, kind: called.key.split('-')[0]};
                ({views} = table.command({action: 'move', seat: i, decision: respond.decision, move: {key: called?.key || 'pass'}}));
            }
            if (!claim) continue;
            for (const [mine, state] of views.entries()) {
                const n = state.native, owner = (from - mine + 4) % 4, caller = (claim.seat - mine + 4) % 4;
                assert.equal(n.lastDiscards[owner].tile, tile);
                assert.equal(n.lastDiscards[owner].called, claim.kind);
                assert.equal(n.players[caller].melds.at(-1).claimed, tile);
            }
            return;
        }
        assert.fail('expected a public chow or pung');
    });
}
