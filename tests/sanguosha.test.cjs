'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const D = require('../games/assets/sanguosha-data.js');
const { Match } = require('../games/assets/sanguosha.js');
const { startTable } = require('../multiplayer/table.cjs');

const seats = (kinds) => kinds.map((kind, i) => ({ ai: kind === 'bot', name: '座' + i }));
const cardIds = (match) => [
    ...match.pile,
    ...match.discard,
    ...match.table,
    ...match.players.flatMap((p) => [
        ...p.hand,
        ...Object.values(p.equip),
        ...p.judges.map((j) => j.id),
        ...p.scars,
        ...p.field,
        ...p.stars
    ])
];

test('all humans choose before any BOT, including a human behind a BOT, with contested choices and stale requests rejected', () => {
    const table = startTable('sanguosha', ['human', 'bot', 'human', 'bot']);
    let { views } = table.start();
    assert.deepEqual(views[0].draft.roles, D.roles);
    assert.equal(views[0].draft.heroes.length, 65);
    assert.equal(views[2].decision, null);
    const original = views[0].decision;
    const draft = (seat, role, hero, decision = views[seat].decision) =>
        table.command({ action: 'move', seat, decision, move: { role, hero } });
    ({ views } = draft(0, '忠臣', '劉備'));
    assert.throws(() => draft(0, '主公', '曹操', original));
    assert.equal(views[2].players[1].ready, false);
    assert.equal(views[2].players[0].hero, null);
    assert.equal(views[2].players[0].role, '忠臣');
    assert.equal(views[2].players[1].role, null);
    assert.equal(views[2].players[0].max, 0);
    assert.throws(() => draft(2, '忠臣', '張飛'));
    assert.throws(() => draft(2, '反賊', '劉備'));
    ({ views } = draft(2, '主公', '張飛'));
    assert.equal(views[2].active, 2);
    assert.equal(views[2].players[2].max, 4);
    for (const view of [views[0], views[2]]) {
        assert.deepEqual(
            view.players.map((p) => p.role),
            ['忠臣', '反賊', '主公', '反賊']
        );
    }
    assert.equal(views[0].players[1].hand, undefined);
    assert.equal(views[2].players[2].hand.length, 6);
    assert.equal(new Set(views[2].players.map((p) => p.hero)).size, 4);
    assert.deepEqual(views[0].options, []);
});

test('all four seats see both camps from the opening turn and bots recognize their allies', () => {
    const g = new Match(seats(['human', 'bot', 'bot', 'bot']), 7);
    assert.ok(g.move(0, { hero: '張飛', role: '主公' }));
    const roles = g.players.map((p) => p.role);
    for (const player of g.players) {
        const view = g.view(player.i);
        assert.deepEqual(
            view.players.map((p) => p.role),
            roles
        );
        for (const other of g.players) {
            assert.equal(g.friendly(player, other), (player.role === '反賊') === (other.role === '反賊') ? 1 : -1);
            if (other !== player) assert.equal(view.players[other.i].hand, undefined);
        }
    }
});

test('all 65 classic generals play, both sides can win and the complete public action sequence can be replayed', () => {
    assert.deepEqual(
        Object.values(D.packs).map((p) => p.length),
        [25, 10, 10, 10, 10]
    );
    assert.equal(D.cards.length, 160);
    const layout = seats(Array(4).fill('human')),
        results = new Set();
    for (let i = 0; i < D.generals.length; i++) {
        const g = new Match(layout, 177 + i);
        for (let j = 0; j < 4; j++)
            assert.ok(g.move(j, { role: D.roles[(i + j) % 4], hero: D.generals[(i + 17 * j) % 65].name }));
        while (!g.winner) {
            assert.ok(g.prompt && g.actions.length < 4000, 'stuck ' + D.generals[i].name);
            assert.ok(g.move(g.prompt.seat, g.bot()));
        }
        assert.equal(new Set(cardIds(g)).size, 160);
        assert.equal(cardIds(g).length, 160);
        results.add(g.winner);
        if (i % 8 === 0) {
            const record = g.record(),
                replay = new Match(layout, record.seed);
            for (const action of record.actions) assert.ok(replay.move(action.seat, action));
            assert.deepEqual(replay.record(), record);
            assert.deepEqual(replay.events, g.events);
        }
    }
    assert.deepEqual(results, new Set(['反賊', '主忠']));
});

test('a public card is animated once, with private hands and rescue choices visible only to their owners', () => {
    const g = new Match(seats(Array(4).fill('human')), 16);
    for (const [i, hero] of ['張飛', '周瑜', '關羽', '甘寧'].entries()) g.move(i, { hero, role: D.roles[i] });
    const [source, victim] = g.players;
    const slash = D.cards.findIndex((c) => c.name === '殺'),
        peach = D.cards.findIndex((c) => c.name === '桃');
    for (const p of g.players) p.hand = [];
    g.pile = D.cards.map((_, i) => i).filter((i) => i !== slash && i !== peach);
    g.table = [];
    g.discard = [];
    source.hand = [slash];
    victim.hand = [peach];
    victim.hp = 1;
    g.driver = g.playPhase(source);
    g.resume();
    const play = g.prompt.options.find((o) => o.card === slash && !o.skill);
    g.move(0, { key: play.key });
    g.move(0, { key: '1' });
    assert.equal(victim.hp, 0);
    assert.equal(g.prompt.seat, 1);
    const rescue = g.prompt.options.find((o) => o.card === peach);
    assert.ok(rescue);
    assert.deepEqual(g.view(0).options, []);
    assert.equal(g.view(0).players[1].hand, undefined);
    g.move(1, { key: rescue.key });
    assert.equal(victim.hp, 1);
    assert.ok(victim.alive);
    assert.deepEqual(
        g.events
            .filter((e) => ['card', 'damage', 'dying', 'response', 'heal'].includes(e.kind))
            .map((e) => e.kind),
        ['card', 'damage', 'dying', 'response', 'heal']
    );
    assert.equal(new Set(cardIds(g)).size, 160);
});

test('target hand choices expose opaque backs and emotes cannot advance the game or replay a stale decision', () => {
    const g = new Match(seats(Array(4).fill('human')), 14);
    for (const [i, h] of ['張飛', '夏侯惇', '關羽', '周瑜'].entries()) g.move(i, { hero: h, role: D.roles[i] });
    const [p, q] = g.players,
        before = q.hand.slice();
    g.driver = g.zone(p, q, '順手牽羊');
    g.resume();
    assert.equal(g.view(0).options.length, before.length);
    assert.ok(g.view(0).options.every((o) => o.back && o.card === undefined));
    assert.equal(g.view(1).panel, null);
    assert.equal(g.move(1, { target: 0, effect: 'rose' }), false);
    assert.ok(g.move(0, { target: 1, effect: 'rose' }));
    assert.equal(g.move(0, { target: 1, effect: 'rose' }), false);
    assert.deepEqual(q.hand, before);
    assert.ok(g.move(0, { key: g.prompt.options[0].key }));
    assert.equal(q.hand.length, before.length - 1);
});

function collateralTable({
    heroes = ['張飛', '周瑜', '呂蒙', '甘寧'],
    hands = [],
    equipment = [],
    issuer = 0
} = {}) {
    const g = new Match(seats(Array(4).fill('human')), 16);
    heroes.forEach((hero, i) => g.move(i, { hero, role: D.roles[i] }));
    g.pile = D.cards.map((_, id) => id);
    const take = (name) => {
        const i = g.pile.findIndex((id) => D.cards[id].name === name);
        assert.ok(i >= 0, name);
        return g.pile.splice(i, 1)[0];
    };
    for (const p of g.players) {
        p.hand = (hands[p.i] || (p.i === issuer ? ['借刀殺人'] : [])).map(take);
        p.equip = {};
        for (const name of equipment[p.i] || []) p.equip[D.slot(name)] = take(name);
    }
    g.phase = '出牌';
    g.turn = issuer;
    g.driver = g.playPhase(g.players[issuer]);
    g.resume();
    return g;
}

function playCollateral(g) {
    const seat = g.prompt.seat;
    const id = g.players[seat].hand.find((card) => D.cards[card].name === '借刀殺人');
    const option = g.view(seat).options.find((o) => o.card === id && !o.skill);
    assert.ok(option);
    assert.ok(g.move(seat, { key: option.key }));
}

test('collateral requires another equipped weapon; both target steps are cancellable before payment', () => {
    const unarmed = collateralTable({ hands: [undefined, ['麒麟弓']], equipment: [['青釭劍'], ['赤兔']] });
    assert.ok(!unarmed.view(0).options.some((o) => o.card === unarmed.players[0].hand[0]));

    const g = collateralTable({ equipment: [[], [], ['諸葛連弩']] });
    const card = g.players[0].hand[0];
    playCollateral(g);
    assert.deepEqual(
        g
            .view(0)
            .options.filter((o) => o.target != null)
            .map((o) => o.target),
        [2]
    );
    assert.equal(g.move(0, { key: '0' }), false);
    assert.ok(g.move(0, { key: 'cancel' }));
    playCollateral(g);
    assert.ok(g.move(0, { key: '2' }));
    const victims = g
        .view(0)
        .options.filter((o) => o.target != null)
        .map((o) => o.target);
    assert.deepEqual(new Set(victims), new Set([1, 3]));
    assert.equal(g.move(0, { key: '0' }), false);
    assert.ok(g.move(0, { key: 'cancel' }));
    assert.deepEqual(g.players[0].hand, [card]);
    assert.ok(!g.discard.length && !g.table.length);
});

test('compelled slash can target the trick user and ignores the wielder’s ordinary slash quota', () => {
    const g = collateralTable({ hands: [undefined, ['雷殺']], equipment: [[], ['青釭劍']] });
    const [issuer, wielder] = g.players;
    const weapon = wielder.equip.武器,
        hp = issuer.hp;
    wielder.slashCount = 1;
    playCollateral(g);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(0, { key: '0' }));
    assert.deepEqual(g.view(0).options, []);
    const answer = g.view(1).options.find((o) => o.card === wielder.hand[0]);
    assert.ok(answer && g.move(1, { key: answer.key }));
    assert.equal(issuer.hp, hp - 1);
    assert.equal(wielder.equip.武器, weapon);
    assert.equal(wielder.slashCount, 1);
    assert.equal(g.events.filter((e) => e.kind === 'damage').at(-1).nature, '雷');
    assert.equal(new Set(cardIds(g)).size, 160);
});

test('declining or lacking a slash transfers the equipped weapon into the issuer’s hand exactly once', () => {
    for (const hasSlash of [true, false]) {
        const g = collateralTable({ hands: [undefined, hasSlash ? ['殺'] : []], equipment: [[], ['青釭劍']] });
        const [issuer, wielder, victim] = g.players,
            weapon = wielder.equip.武器;
        playCollateral(g);
        assert.ok(g.move(0, { key: '1' }) && g.move(0, { key: '2' }));
        if (hasSlash) {
            assert.match(g.view(1).options.find((o) => o.key === 'pass').label, /交出青釭劍/);
            assert.ok(g.move(1, { key: 'pass' }));
        }
        assert.deepEqual(issuer.hand, [weapon]);
        assert.equal(wielder.equip.武器, undefined);
        assert.equal(victim.hp, victim.max);
        assert.equal(g.events.filter((e) => e.kind === 'gain' && e.card === weapon && e.source === 1).length, 1);
        assert.equal(cardIds(g).length, 160);
        assert.equal(new Set(cardIds(g)).size, 160);
    }
});

test('nullifying collateral prevents both the slash and the weapon transfer', () => {
    const g = collateralTable({ hands: [undefined, [], [], ['無懈可擊']], equipment: [[], ['青釭劍']] });
    const weapon = g.players[1].equip.武器;
    playCollateral(g);
    assert.ok(g.move(0, { key: '1' }) && g.move(0, { key: '2' }));
    assert.equal(g.prompt.seat, 3);
    assert.ok(g.move(3, { key: g.view(3).options.find((o) => o.card === g.players[3].hand[0]).key }));
    assert.equal(g.players[1].equip.武器, weapon);
    assert.deepEqual(g.players[0].hand, []);
    assert.ok(!g.events.some((e) => e.kind === 'damage' || e.kind === 'gain'));
});

test('empty fortress, trick immunity, and the range of an equipped weapon spent as a slash are respected', () => {
    const g = collateralTable({
        heroes: ['諸葛亮', '關羽', '賈詡', '呂蒙'],
        equipment: [[], ['麒麟弓'], ['青釭劍']]
    });
    playCollateral(g);
    assert.equal(g.move(0, { key: '2' }), false); // 賈詡 cannot be the target of the black trick.
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.move(0, { key: '0' }), false); // Playing this final hand card activates 空城.
    assert.ok(g.view(0).options.some((o) => o.target === 2)); // 賈詡 can still be targeted by the slash.
    const weapon = g.players[1].equip.武器;
    assert.ok(g.move(0, { key: '3' })); // Would be out of range if 關羽 spent the bow as 武聖.
    assert.deepEqual(g.players[0].hand, [weapon]);
});

test('an armed 劉備 can answer collateral with a Shu ally’s slash and retain his weapon', () => {
    const g = collateralTable({
        heroes: ['劉備', '周瑜', '張飛', '呂蒙'],
        issuer: 1,
        hands: [[], ['借刀殺人'], ['雷殺']],
        equipment: [['青釭劍']]
    });
    const [lord, , ally, victim] = g.players;
    const weapon = lord.equip.武器,
        slash = ally.hand[0];
    playCollateral(g);
    assert.ok(g.move(1, { key: '0' }) && g.move(1, { key: '3' }));
    assert.ok(g.move(0, { key: '技/激將' }));
    assert.ok(g.move(2, { key: g.view(2).options.find((o) => o.card === slash).key }));
    assert.equal(lord.equip.武器, weapon);
    assert.equal(victim.hp, victim.max - 1);
    assert.ok(!ally.hand.includes(slash) && g.discard.includes(slash));
    const damage = g.events.find((e) => e.kind === 'damage');
    assert.equal(damage.nature, '雷');
    assert.equal(damage.source, lord.i);
});

test('龍魂 cannot pay both the weapon and offensive horse when together they would put the victim out of reach', () => {
    const g = collateralTable({
        heroes: ['張飛', '神趙雲', '呂蒙', '甘寧'],
        hands: [undefined, ['朱雀羽扇']],
        equipment: [[], ['方天畫戟', '紫騂']]
    });
    const wielder = g.players[1],
        victim = g.players[3];
    const weapon = wielder.equip.武器,
        horse = wielder.equip.進攻馬,
        hand = wielder.hand[0];
    playCollateral(g);
    assert.ok(g.move(0, { key: '1' }) && g.move(0, { key: '3' }));
    assert.ok(g.move(1, { key: g.view(1).options.find((o) => o.skill === '龍魂♦').key }));
    assert.ok(g.move(1, { key: String(weapon) }));
    assert.deepEqual(
        g.view(1).options.map((o) => o.card),
        [hand]
    );
    assert.equal(g.move(1, { key: String(horse) }), false);
    assert.ok(g.move(1, { key: String(hand) }));
    assert.equal(wielder.equip.進攻馬, horse);
    assert.equal(victim.hp, victim.max - 1);
    assert.ok(g.discard.includes(weapon) && g.discard.includes(hand));
    assert.equal(new Set(cardIds(g)).size, 160);
});

test('a duel against a player holding only 閃 reports the required 殺 and who caused the damage', () => {
    const g = collateralTable({
        heroes: ['賈詡', '神曹操', '呂蒙', '甘寧'],
        hands: [['決鬥'], ['閃']]
    });
    const [, victim] = g.players;
    const dodge = victim.hand[0];
    const start = g.events.length;
    assert.ok(g.move(0, { key: g.view(0).options.find((o) => o.card === g.players[0].hand[0]).key }));
    assert.ok(g.move(0, { key: '1' }));
    const [use, missed, damage] = g.events.slice(start);
    assert.equal(use.kind, 'card');
    assert.match(use.text, /^賈詡對神曹操使用了【決鬥】/);
    assert.deepEqual(use.targets, [1]);
    assert.equal(missed.text, '神曹操未對賈詡的【決鬥】打出【殺】');
    assert.equal(damage.text, '賈詡以【決鬥】對神曹操造成 1 點傷害');
    assert.equal(damage.source, 0);
    assert.equal(damage.target, 1);
    for (const event of [use, missed, damage]) {
        assert.equal(event.useId, use.id);
        assert.equal(event.turnNo, g.turnNo);
    }
    assert.ok(victim.hand.includes(dodge));
    assert.equal(g.view(0).players[1].hand, undefined);
    assert.equal(missed.card, undefined);
});

test('both clients see the card awaiting a response, including a slash nested inside collateral', () => {
    const g = collateralTable({ hands: [undefined, ['雷殺'], ['閃']], equipment: [[], ['青釭劍']] });
    const start = g.events.length;
    playCollateral(g);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.events.length, start);
    assert.ok(g.move(0, { key: '2' }));
    const loan = g.events.at(-1);
    assert.match(loan.text, /^張飛對周瑜使用了【借刀殺人】.*指定周瑜對呂蒙出【殺】$/);
    assert.equal(loan.forcedTarget, 2);
    assert.equal(g.view(0).currentUseId, loan.id);
    assert.equal(g.view(1).currentUseId, loan.id);
    assert.ok(g.move(1, { key: g.view(1).options.find((o) => o.card === g.players[1].hand[0]).key }));
    const slash = g.events.at(-1);
    assert.match(slash.text, /^周瑜對呂蒙使用了【雷殺】/);
    assert.equal(g.view(0).currentUseId, slash.id);
    assert.equal(g.view(2).currentUseId, slash.id);
    assert.ok(g.move(2, { key: g.view(2).options.find((o) => o.card === g.players[2].hand[0]).key }));
    const dodge = g.events.at(-1);
    assert.equal(dodge.text, '呂蒙打出【閃】回應周瑜的【雷殺】');
    assert.equal(dodge.useId, slash.id);
    assert.equal(g.players[2].hp, g.players[2].max);
    assert.equal(g.view(0).currentUseId, null);
});

test('area tricks name every target, and nullification identifies precisely whose effect was cancelled', () => {
    const g = collateralTable({ hands: [['萬箭齊發'], [], ['無懈可擊']] });
    const id = g.players[0].hand[0],
        cancel = g.players[2].hand[0];
    assert.ok(g.move(0, { key: g.view(0).options.find((o) => o.card === id).key }));
    const arrow = g.events.at(-1);
    assert.match(arrow.text, /^張飛對周瑜、呂蒙、甘寧使用了【萬箭齊發】/);
    assert.ok(g.move(2, { key: g.view(2).options.find((o) => o.card === cancel).key }));
    const block = g.events.find((e) => e.kind === 'response' && e.useId === arrow.id);
    assert.equal(block.text, '呂蒙打出【無懈可擊】回應張飛的【萬箭齊發】（對象為周瑜）');
    assert.equal(g.events.find((e) => e.kind === 'nullified').text, '【無懈可擊】抵銷了【萬箭齊發】對周瑜的效果');
    assert.equal(g.players[1].hp, g.players[1].max);
});
