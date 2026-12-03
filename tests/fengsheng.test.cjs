'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../games/assets/fengsheng-data.js');
const { Match } = require('../games/assets/fengsheng.js');
const { startTable } = require('../multiplayer/table.cjs');

const botSeats = () =>
    Array.from({ length: 5 }, (_, i) => ({ ai: true, name: 'BOT ' + (i + 1) }));

function findCard(predicate, used = new Set()) {
    const c = D.cards.find((card) => !used.has(card.id) && predicate(card));
    assert.ok(c, 'expected matching card in 81-card deck');
    used.add(c.id);
    return c.id;
}

test('classic 81-card deck has 32/32/17 deliveries, balanced 25/25/31 colors, 5 roles (2紅2藍1醬油) and 16 agents with secret missions', () => {
    assert.equal(D.cards.length, 81);
    const byDelivery = { 密電: 0, 直達: 0, 文本: 0 };
    const byColor = { 紅: 0, 藍: 0, 黑: 0 };
    for (const c of D.cards) {
        byDelivery[c.delivery]++;
        byColor[c.color]++;
    }
    assert.deepEqual(byDelivery, { 密電: 32, 直達: 32, 文本: 17 });
    assert.deepEqual(byColor, { 紅: 25, 藍: 25, 黑: 31 });
    assert.deepEqual(D.roles.slice().sort(), ['潛伏戰線', '潛伏戰線', '軍情處', '軍情處', '打醬油'].sort());
    assert.equal(D.agents.length, 16);
    for (const a of D.agents) {
        assert.ok(a.skills.length >= 1);
        assert.ok(a.secretMission, 'missing secretMission for ' + a.name);
        for (const s of a.skills) assert.ok(D.skills[s], 'missing skill description for ' + s);
    }
});

test('5-player hidden identities: each player sees only their own secret role while freely choosing their agent', () => {
    const seats = [
        { ai: false, name: '玩家 1' },
        { ai: true, name: 'BOT 2' },
        { ai: false, name: '玩家 3' },
        { ai: true, name: 'BOT 4' },
        { ai: true, name: 'BOT 5' }
    ];
    const g = new Match(seats, 42);
    const allDealtRoles = g.players.map((p) => p.role).sort();
    assert.deepEqual(allDealtRoles, ['潛伏戰線', '潛伏戰線', '軍情處', '軍情處', '打醬油'].sort());

    // During draft, seat 0 sees ONLY seat 0's role; seats 1..4 are hidden (null)
    const draftV0 = g.view(0);
    assert.deepEqual(draftV0.turn, [0]);
    assert.equal(draftV0.players[0].role, g.players[0].role);
    for (let i = 1; i < 5; i++) assert.equal(draftV0.players[i].role, null);

    // Out-of-turn choice rejected; free hero choice accepted
    assert.equal(g.move(2, { hero: '老鬼' }), false);
    assert.equal(g.move(0, { hero: '老鬼' }), true);

    // Seat 2 drafts next; seat 0's role is STILL hidden from seat 2!
    const draftV2 = g.view(2);
    assert.deepEqual(draftV2.turn, [2]);
    assert.equal(draftV2.players[0].role, null);
    assert.equal(draftV2.players[2].role, g.players[2].role);
    // Contested hero rejected
    assert.equal(g.move(2, { hero: '老鬼' }), false);
    assert.equal(g.move(2, { hero: '禮服蒙面人' }), true);

    // Battle starts; each of the 5 seats sees ONLY their own hand and ONLY their own role!
    assert.notEqual(g.view(0).phase, '選將');
    for (let s = 0; s < 5; s++) {
        const vs = g.view(s);
        assert.equal(vs.players.length, 5);
        assert.ok(Array.isArray(vs.players[s].hand));
        assert.equal(vs.players[s].role, g.players[s].role);
        for (let other = 0; other < 5; other++) {
            if (other !== s) {
                assert.equal(vs.players[other].hand, undefined);
                assert.equal(vs.players[other].role, null, 'living rival role must stay hidden');
            }
        }
    }
});

test('密電 and 直達 hide card identity in transit until decrypted with 破譯 or 速譯', () => {
    const g = new Match(
        Array.from({ length: 5 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        7
    );
    g.move(0, { hero: '刀鋒' });
    g.move(1, { hero: '譯電員' });
    g.move(2, { hero: '大美女' });
    g.move(3, { hero: '情報處長' });
    g.move(4, { hero: '老槍' });

    const used = new Set();
    const cipherRed = findCard((c) => c.delivery === '密電' && c.color === '紅', used);
    const poyiCard = findCard((c) => c.name === '破譯', used);
    const safeCard = () => findCard((c) => c.name === '鎖定', used);
    g.players[0].hand = [cipherRed, safeCard()];
    g.players[1].hand = [poyiCard];
    g.players[2].hand = [safeCard()];
    g.players[3].hand = [safeCard()];
    g.players[4].hand = [safeCard()];
    g.prompt.options = g.buildPlayOptions(g.players[0]);

    assert.equal(g.move(0, { key: 'send/' + cipherRed }), true);
    assert.equal(g.view(0).transit.cardId, cipherRed);
    assert.equal(g.view(1).transit.cardId, null);
    assert.equal(g.view(2).transit.cardId, null);

    assert.equal(g.move(1, { key: 'suyi' }), true);
    assert.equal(g.players[1].concealed, false);
    assert.equal(g.view(1).transit.cardId, cipherRed);
    assert.equal(g.view(2).transit.cardId, null);
});

test('鎖定 overrides 調虎離山 and forces acceptance, while 識破 can counter and 反識破 restores', () => {
    const g = new Match(
        Array.from({ length: 5 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        11
    );
    g.move(0, { hero: '小馬哥' });
    g.move(1, { hero: '老金' });
    g.move(2, { hero: '六姐' });
    g.move(3, { hero: '怪盜九九' });
    g.move(4, { hero: '貝雷帽' });

    const used = new Set();
    const lockId = findCard((c) => c.name === '鎖定', used);
    const blackDirect = findCard((c) => c.delivery === '直達' && c.color === '黑' && c.name === '燒毀', used);
    const shipo1 = findCard((c) => c.name === '識破', used);
    const shipo2 = findCard((c) => c.name === '識破', used);
    const filler = () => findCard((c) => c.name === '試探', used);

    g.players[0].hand = [lockId, blackDirect];
    g.players[1].hand = [shipo1];
    g.players[2].hand = [shipo2];
    g.players[3].hand = [filler()];
    g.players[4].hand = [filler()];
    g.luredSeats.add(1);
    g.prompt.options = g.buildPlayOptions(g.players[0]);

    assert.equal(g.move(0, { key: 'use/鎖定/' + lockId }), true);
    assert.ok(g.view(0).options.some((o) => o.key === 'cancel'));
    assert.equal(g.move(0, { key: '1' }), true);

    assert.equal(g.prompt.seat, 1);
    assert.equal(g.move(1, { key: 'shipo/' + shipo1 }), true);
    assert.equal(g.prompt.seat, 2);
    assert.equal(g.move(2, { key: 'shipo/' + shipo2 }), true);

    assert.ok(g.lockedSeats.has(1));
    assert.ok(!g.luredSeats.has(1));

    assert.equal(g.move(0, { key: 'send/' + blackDirect }), true);
    assert.equal(g.move(0, { key: '1' }), true);
    assert.ok(g.players[1].intel.includes(blackDirect));
});

test('death reveals hidden identity, 救美 rescues female, and 打醬油 wins via character secret mission', () => {
    const g = new Match(
        Array.from({ length: 5 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        19
    );
    // Set explicit roles to test deterministic Red, Blue, and 打醬油 interactions
    const explicitRoles = ['潛伏戰線', '軍情處', '潛伏戰線', '軍情處', '打醬油'];
    explicitRoles.forEach((r, i) => {
        g.players[i].role = r;
        g.players[i].camp = D.camps[r];
    });
    g.move(0, { hero: '職業殺手' });
    g.move(1, { hero: '六姐' });
    g.move(2, { hero: '小馬哥' });
    g.move(3, { hero: '禮服蒙面人' });
    g.move(4, { hero: '怪盜九九' });

    const used = new Set();
    const reds = [1, 2, 3].map(() => findCard((c) => c.color === '紅' && c.delivery === '直達', used));
    const blacks = [1, 2, 3, 4].map(() => findCard((c) => c.color === '黑' && c.delivery === '直達', used));
    const filler = () => findCard((c) => c.name === '試探', used);
    for (const p of g.players) p.hand = [filler()];

    // Enemy-color intel does not win
    g.players[1].intel = reds.slice();
    assert.equal(g.checkVictory(), false);
    g.players[1].intel = [];

    // Female seat 1 gets 3rd black -> seat 3 (禮服蒙面人) rescues with 救美; seat 1 stays alive & role stays hidden!
    g.players[1].intel = [blacks[0], blacks[1]];
    g.players[0].hand = [blacks[2]];
    g.lockedSeats.add(1);
    g.prompt.options = g.buildPlayOptions(g.players[0]);
    assert.equal(g.move(0, { key: 'send/' + blacks[2] }), true);
    assert.equal(g.move(0, { key: '1' }), true);
    assert.equal(g.prompt.seat, 3);
    assert.equal(g.move(3, { key: 'yes' }), true);
    assert.equal(g.players[1].alive, true);
    assert.equal(g.view(0).players[1].role, null, 'rescued player role remains hidden');

    // Now suppose male seat 2 gets 3 black intel and dies -> role is revealed to EVERYONE!
    g.players[2].intel = [blacks[0], blacks[1]];
    const curSeat = g.prompt.seat;
    g.players[curSeat].hand = [blacks[3]];
    g.lockedSeats.add(2);
    g.prompt.options = g.buildPlayOptions(g.players[curSeat]);
    assert.equal(g.move(curSeat, { key: 'send/' + blacks[3] }), true);
    assert.equal(g.move(curSeat, { key: '2' }), true);
    assert.equal(g.players[2].alive, false);
    assert.equal(g.view(0).players[2].role, '潛伏戰線', 'dead player role is revealed publicly');

    // Now test 打醬油 (seat 4, 怪盜九九) completing secret mission (>= 8 hand cards) -> 打醬油 solo victory & reveals all roles!
    while (g.players[4].hand.length < 8) g.players[4].hand.push(filler());
    assert.equal(g.checkVictory(), true);
    assert.equal(g.winner, '打醬油');
    for (let i = 0; i < 5; i++) {
        assert.equal(g.view(0).players[i].role, explicitRoles[i], 'settlement reveals all 5 roles');
    }
});

test('all 16 agents play complete seeded 5-player matches, all three factions win, and action logs replay identically', () => {
    const seenHeroes = new Set();
    const winners = new Set();
    for (let seed = 1; seed <= 45; seed++) {
        const g = new Match(botSeats(), seed);
        for (const p of g.players) seenHeroes.add(p.hero);
        let steps = 0;
        while (!g.winner) {
            assert.ok(++steps < 1000, 'seed ' + seed + ' must finish');
            assert.ok(g.prompt, 'active prompt expected');
            assert.equal(g.move(g.prompt.seat, g.bot()), true);
        }
        winners.add(g.winner);
        const rec = g.record();
        assert.equal(rec.finished, true);

        const replay = Match.replay(rec);
        assert.equal(replay.winner, g.winner);
        assert.equal(replay.events.length, g.events.length);
    }
    assert.equal(seenHeroes.size, 16, 'all 16 classic agents appeared across seeded matches');
    assert.deepEqual([...winners].sort(), ['打醬油', '潛伏戰線', '軍情處'].sort());
});

test('multiplayer 5-player fengsheng table keeps identities hidden, enforces turns and starts a new round', () => {
    const table = startTable('fengsheng', ['human', 'bot', 'human', 'bot', 'bot']);
    let state = table.start();
    assert.ok(state.views[0].decision);
    assert.equal(state.views[2].decision, null);
    // Seat 0 sees own role, not seat 2's role
    assert.ok(state.views[0].players[0].role);
    assert.equal(state.views[0].players[2].role, null);

    state = table.command({
        action: 'move',
        seat: 0,
        decision: state.views[0].decision,
        move: { hero: '老鬼' }
    });
    assert.ok(state.views[2].decision);
    assert.equal(state.views[2].players[0].role, null);
    state = table.command({
        action: 'move',
        seat: 2,
        decision: state.views[2].decision,
        move: { hero: '情報處長' }
    });

    let steps = 0;
    while (!state.views[0].over) {
        assert.ok(++steps < 1000);
        const seat = state.views.findIndex((v) => v?.decision != null);
        assert.notEqual(seat, -1);
        const v = state.views[seat];
        const move = { key: v.options[0].key };
        state = table.command({ action: 'move', seat, decision: v.decision, move });
    }
    assert.equal(state.record.finished, true);
    assert.ok(['潛伏戰線', '軍情處', '打醬油'].includes(state.record.winner));

    state = table.command({ action: 'next', seat: 0, decision: state.views[0].decision });
    assert.equal(state.views[0].phase, '選將');
});
