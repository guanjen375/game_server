'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../games/assets/fengsheng-data.js');
const { Match, currentRulesVersion, factionDraftScore, openingSourceHash, openingBand } = require('../games/assets/fengsheng.js');
const { startTable } = require('../multiplayer/table.cjs');
const { HandPressure, withinHandLimits } = require('./fengsheng-opening-pool.cjs');

const tacticalRoles = ['潛伏戰線', '軍情處', '潛伏戰線', '軍情處', '軍情處', '潛伏戰線'];
const botSeats = (count = 6) =>
    Array.from({ length: count }, (_, i) => ({ ai: true, name: 'BOT ' + (i + 1) }));

// Historical fixtures also exercise the six printed 破譯 cards in the 75-card editions.
function findCard(predicate, used = new Set(), cards = D.cardsForVersion(21)) {
    const c = cards.find((card) => !used.has(card.id) && predicate(card));
    assert.ok(c, 'expected matching card in the deck');
    used.add(c.id);
    return c.id;
}

const chainCard = (predicate, used) => findCard(predicate, used, D.cardsForVersion(4));
const chainTable = (revealed) => tacticalTable(revealed, undefined, 4);

function tacticalTable(revealed = [], lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'], version = 14, roles = tacticalRoles) {
    const g = new Match(lineup.map((name) => ({ name, ai: false })), 53, version);
    roles.forEach((role, i) => {
        g.players[i].role = role;
        g.players[i].camp = D.camps[role];
        if (revealed.includes(i)) g.publicClues[i].confirmed = role;
    });
    lineup.forEach((hero, i) => assert.ok(g.move(i, { hero })));
    for (const p of g.players) p.hand = [];
    return g;
}

function startPlay(g, key) {
    g.prompt.options = g.buildPlayOptions(g.players[0]);
    assert.ok(g.move(0, { key }));
}

function eightSeatSolo(seed = 5) {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, seed, 15);
    assert.ok(g.move(0, { hero: '黑玫瑰' }));
    return g;
}

function passOptionalSkills(effect) {
    for (let step = effect.next(); !step.done; step = effect.next('pass')) {
        assert.ok(step.value.options.some((o) => o.key === 'pass'), step.value.text);
    }
}

function skillTable(version, ...heroes) {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 53, version);
    const lineup = [...new Set([...heroes, '大美女', '黑玫瑰', '老鬼', '老槍', '六姐', '致命香水', '情報處長', '禮服蒙面人'])];
    g.players.forEach((p, i) => g.assignHero(p, lineup[i]));
    g.phase = '佈局';
    // Draws in these positions cannot introduce an unplanned contest or rescue card.
    g.pile = D.cards.filter((c) => c.name === '直達情報').map((c) => c.id);
    return g;
}

function beginEffect(g, effect) {
    g.driver = effect;
    g.resume();
}

function choose(g, actor, key) {
    assert.ok(g.move(actor.i, { key: String(key) }), actor.hero + ' playing ' + key + ' at ' + g.prompt?.text);
}

function factionTable(version, ...heroes) {
    const g = skillTable(version, ...heroes);
    const roles = ['潛伏戰線', '潛伏戰線', '軍情處', '軍情處', '打醬油', '潛伏戰線', '軍情處', '打醬油'];
    g.players.forEach((p, i) => {
        p.role = roles[i];
        p.camp = D.camps[p.role];
        g.publicClues[i].confirmed = p.role;
    });
    g.pile = [];
    return g;
}

test('v48 黑玫瑰 keeps both charges after probing only 刀鋒 in the reported opening', () => {
    for (const version of [47, 48]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 2684115760, version);
        assert.ok(g.move(0, { showAllFactions: true }));
        assert.ok(g.move(0, { hero: '老槍' }));
        const [gun, , , , rose, , , blade] = g.players;
        choose(g, rose, 'use/試探/71');
        choose(g, rose, blade.i);
        assert.equal(rose.probeResults.has(gun.i), false);
        assert.equal(g.roleProbs(rose)[gun.i].軍情處, 0.75);
        if (version === 47) {
            for (const key of ['skill/血染玫瑰', String(gun.i), '72', '58']) {
                assert.equal(g.bot().key, key);
                choose(g, rose, key);
            }
            assert.equal(g.intelCount(gun, '黑'), 2);
        } else {
            assert.equal(g.bot().key, 'send/64');
            choose(g, rose, g.bot().key);
            assert.equal(rose.roseUsesLeft, 2);
            assert.equal(gun.intel.length, 0);
            assert.ok(g.events.some(e => e.kind === 'transmit' && e.seat === rose.i));
            gun.intel.push(findCard(c => c.color === '藍'));
            assert.equal(g.roseOpportunity(rose, gun), null, 'seat composition alone is still insufficient');
            gun.intel.push(findCard(c => c.color === '藍', new Set(gun.intel)));
            assert.equal(g.roseOpportunity(rose, gun), 'threat', 'a probable opponent now needs only one more');
        }
    }
});

test('v48 血染玫瑰 weighs enemy progress, the last charge and who can actually win', () => {
    const g = factionTable(48, '黑玫瑰', '老槍', '六姐', '致命香水', '譯電員');
    const [rose, ally, rival, , neutral] = g.players;
    const deck = D.cardsForVersion(48);
    rose.hand = deck.filter(c => c.name === '直達情報' && c.color === '黑').slice(0, 2).map(c => c.id);
    const blue = deck.filter(c => c.color === '藍').slice(0, 2).map(c => c.id);
    const red = deck.find(c => c.color === '紅').id;
    const score = target => g.roseUseScores(rose, [target]).get(target.i);
    assert.equal(score(rival), -Infinity, 'a verified enemy without intel can be left alone');
    for (const other of [[], [red]]) {
        rival.intel = [...other, ...D.blackMarkers[rival.i].slice(0, 2)];
        assert.equal(score(rival), -Infinity, 'an easy elimination with no opposing progress can wait');
    }
    rival.intel = blue.slice(0, 1);
    assert.ok(score(rival) > 7);
    rose.roseUsesLeft = 1;
    assert.equal(score(rival), -Infinity, 'keep the last charge for a threat or a meaningful elimination');
    rival.intel.push(D.blackMarkers[rival.i][0]);
    assert.ok(score(rival) > 7, 'two black cards can finish a verified opposing collector');
    rose.hand.pop();
    assert.equal(score(rival), -Infinity, 'one card can no longer finish this target');
    rival.intel.push(blue[1]);
    assert.ok(score(rival) > 7);
    for (const target of [ally, neutral]) {
        target.intel = blue.slice();
        assert.equal(score(target), -Infinity);
    }
    rival.intel = D.blackMarkers[rival.i].slice(0, 2);
    for (const p of g.players.filter(p => p !== rival && p.role === rival.role)) p.alive = false;
    g.policyRevision++;
    assert.ok(score(rival) > 7, 'eliminating the last opposing seat wins even with no true intel');
});

test('v48 independent 黑玫瑰 only spends to hinder a plausible winning faction', () => {
    const g = factionTable(48, '六姐', '老槍', '致命香水', '譯電員', '黑玫瑰');
    const [collector, , offColor, , rose] = g.players;
    const red = D.cardsForVersion(48).filter(c => c.color === '紅').slice(0, 2).map(c => c.id);
    rose.hand = [findCard(c => c.name === '直達情報' && c.color === '黑')];
    collector.intel = red.slice(0, 1);
    assert.equal(g.roseOpportunity(rose, collector), null);
    collector.intel = [...red, ...D.blackMarkers[collector.i].slice(0, 2)];
    offColor.intel = collector.intel.slice();
    assert.ok(g.roseUseScores(rose, [collector]).get(collector.i) > 7);
    assert.equal(g.roseOpportunity(rose, offColor), null);
});

test('v47 a trusted sealed 亮劍 supports the named seat, including when somebody else intercepts', () => {
    const g = factionTable(47, '大美女', '刀鋒', '老槍', '六姐');
    const [observer, blade, address, interceptor] = g.players;
    g.publicClues.forEach(c => { c.confirmed = null; });
    g.publicClues[blade.i].confirmed = blade.role;
    const used = new Set();
    const card = predicate => findCard(predicate, used, D.cardsForVersion(47));
    const side = blade.role;
    const belief = (viewer, target) => g.roleProbs(viewer)[target.i][side];
    const before = belief(observer, address);
    const send = conversion => {
        const id = conversion ? card(c => c.name === '試探') : card(c => c.name === '直達情報' && c.color === '黑');
        blade.hand = [id];
        beginEffect(g, g.transmitIntel(blade, id, address.i, conversion));
        choose(g, blade, 'seal');
    };
    send(null);
    assert.equal(belief(observer, address), before, 'ordinary direct intel need not be the sender’s color');
    const senderRead = belief(blade, address);
    interceptor.hand = [card(c => c.name === '截獲')];
    send('亮劍');
    const once = belief(observer, address);
    assert.ok(once > before);
    assert.equal(belief(blade, address), senderRead, 'the sender cannot learn from their own choice');
    choose(g, interceptor, 'intercept/' + interceptor.hand[0]);
    assert.equal(belief(observer, address), once);
    assert.equal(g.intelCount(interceptor, '紅'), 1);
    send('亮劍');
    assert.ok(belief(observer, address) > once);
    observer.probeResults.set(address.i, { role: '軍情處' });
    assert.equal(belief(observer, address), 0, 'a private probe takes precedence');
});

test('v47 an ordinary 密令 gives no color evidence until the card is public', () => {
    for (const color of ['紅', '藍', '黑']) {
        const g = factionTable(47, '大美女', '刀鋒', '老槍', '六姐');
        const [observer, blade, address, interceptor] = g.players;
        g.publicClues.forEach(c => { c.confirmed = null; });
        g.publicClues[blade.i].confirmed = blade.role;
        const read = () => g.roleProbs(observer)[address.i][blade.role];
        const before = read();
        blade.hand = [findCard(c => c.name === '直達情報' && c.color === color, new Set(), D.cardsForVersion(47))];
        interceptor.hand = [findCard(c => c.name === '截獲', new Set(), D.cardsForVersion(47))];
        beginEffect(g, g.transmitIntel(blade, blade.hand[0], address.i));
        choose(g, blade, 'seal');
        assert.equal(read(), before);
        choose(g, interceptor, 'pass');
        assert.equal(read() > before, color === '紅');
    }
});

test('v47 collecting true intel alone cannot justify a winning swap, but a private ally read can', () => {
    const g = factionTable(47, '六姐', '大美女', '怪盜九九', '老槍', '致命香水');
    const actor = g.players[2], collector = g.players[4];
    g.publicClues.forEach(c => { c.confirmed = null; });
    const used = new Set();
    const card = predicate => findCard(predicate, used, D.cardsForVersion(47));
    collector.intel = [card(c => c.color === '藍'), card(c => c.color === '藍')];
    const swap = card(c => c.color === '藍' && c.name === '調包');
    const tr = { sender: actor.i, holder: collector.i, cardId: card(c => c.color === '紅'),
        knownTo: [actor.i], faceUp: true, delivery: '文本' };
    const policy = require('../games/assets/fengsheng-policy.js');
    const observation = { actor: collector.i, collecting: true,
        rows: [{ seat: collector.i, byRole: [[0.001], [1], [0.001]] }] };
    policy.apply(g, observation, row => row[0]);
    assert.ok(g.roleProbs(actor)[collector.i][actor.role] > 0.65);
    assert.ok(g.swapValue(actor, tr, swap) < 0);
    const existing = { ...tr, cardId: card(c => c.color === '藍') };
    assert.ok(g.swapValue(actor, existing, card(c => c.name === '調包' && c.color === '紅')) < 0);
    actor.probeResults.set(collector.i, { role: actor.role });
    assert.ok(g.swapValue(actor, tr, swap) > 900);
    actor.probeResults.set(collector.i, { role: '打醬油' });
    assert.ok(g.swapValue(actor, tr, swap) < 0);
});

test('v47 returning black to an independent prices the follow-up against the actual board', () => {
    const g = factionTable(47, '大美女', '老槍', '六姐', '刀鋒', '小馬哥');
    const [beauty, ally, rival, , ma] = g.players;
    const used = new Set();
    const card = color => findCard(c => c.color === color, used, D.cardsForVersion(47));
    ally.intel = ['紅', '紅', '黑', '黑'].map(card);
    assert.ok(g.blackReceiptValue(beauty, ma, ma) < -75);
    assert.equal(g.blackReceiptValue(beauty, ma, ma, undefined, true), 0);
    ally.intel = [];
    rival.intel = ['藍', '藍', '黑', '黑'].map(card);
    assert.ok(g.blackReceiptValue(beauty, ma, ma) > 75);
    const maskGame = factionTable(47, '大美女', '老槍', '六姐', '刀鋒', '禮服蒙面人');
    const mask = maskGame.players[4];
    mask.hand = ['黑', '黑', '紅', '紅', '藍', '藍', '黑'].map(card);
    const maskedReturn = () => maskGame.blackReceiptValue(maskGame.players[0], mask, mask);
    assert.equal(maskedReturn(), -4);
    mask.hand.push(card('藍'));
    assert.equal(maskedReturn(), 0);
    const thiefGame = factionTable(47, '大美女', '老槍', '六姐', '刀鋒', '怪盜九九');
    const [victim, , , , thief] = thiefGame.players;
    victim.hand = [card('紅')];
    assert.ok(thiefGame.blackReceiptValue(victim, thief, thief) < 0);
    victim.hand = [];
    assert.equal(thiefGame.blackReceiptValue(victim, thief, thief), 0);
});

test('v47 愛情 always burns for a recognized teammate and ranks the targets by the current stakes', () => {
    const g = factionTable(47, '大美女', '老槍', '六姐', '老金', '貝雷帽', '閃靈');
    const [beauty, gun, , , independent, sniper] = g.players;
    beauty.ai = true;
    g.turn = beauty.i;
    beauty.hand = [findCard(c => c.name === '直達情報', new Set(), D.cardsForVersion(47))];
    beauty.intel = D.blackMarkers[beauty.i].slice(0, 2);
    gun.intel = [D.blackMarkers[gun.i][0]];
    sniper.intel = [D.blackMarkers[sniper.i][0]];
    independent.intel = D.blackMarkers[independent.i].slice(0, 2);
    const opts = g.buildPlayOptions(beauty);
    const burn = opts.find(o => o.key === 'skill/愛情');
    assert.ok(burn.score > 7);
    assert.equal(opts.find(o => o.key === 'skill/愛情/摸牌').score, -Infinity);
    beginEffect(g, g.playLove(beauty));
    assert.equal(g.bot().key, String(sniper.i), 'remaining shots make the sniper more valuable on an even board');
    choose(g, beauty, 'cancel');
    gun.intel.push(...D.cardsForVersion(47).filter(c => c.color === '紅').slice(0, 2).map(c => c.id));
    beginEffect(g, g.playLove(beauty));
    assert.equal(g.bot().key, String(gun.i), 'one intel from winning now outranks the unused shots');
    choose(g, beauty, g.bot().key);
    assert.equal(g.intelCount(gun, '黑'), 0);
    sniper.intel = [];
    assert.ok(g.loveChoices(beauty).draw(gun) > 0, 'drawing is available again when only self and independents have black');
});

test('v47 faction 刀鋒 lets an ally build up, keeps a personal win, and seals an allied winning third', () => {
    for (const personalWin of [false, true]) {
        const g = factionTable(47, '刀鋒', '老槍', '六姐', '老金');
        const [blade, ally, rival] = g.players, sender = g.players[7];
        blade.ai = true;
        const used = new Set();
        const card = predicate => findCard(predicate, used, D.cardsForVersion(47));
        const red = () => card(c => c.color === '紅');
        blade.intel = personalWin ? [red(), red()] : [];
        ally.intel = [red()];
        sender.hand = [card(c => c.delivery === '文本' && c.color === '紅')];
        beginEffect(g, g.transmitIntel(sender, sender.hand[0]));
        assert.equal(g.prompt.seat, blade.i);
        assert.equal(g.bot().key, personalWin ? 'accept' : 'reject');
        if (personalWin) {
            choose(g, blade, 'accept');
            assert.ok(g.winner);
            continue;
        }
        choose(g, blade, 'reject');
        assert.equal(g.prompt.seat, ally.i);
        choose(g, ally, 'accept');
        assert.equal(g.intelCount(ally, '紅'), 2);
        const probe = card(c => c.name === '試探');
        blade.hand = [probe];
        assert.ok(g.directSendTargetScore(blade, ally, probe, new Map(), '亮劍') >
            g.directSendTargetScore(blade, rival, probe, new Map(), '亮劍'));
        beginEffect(g, g.transmitIntel(blade, probe, ally.i, '亮劍'));
        assert.equal(g.bot().key, 'seal');
        choose(g, blade, 'seal');
        assert.ok(g.winner);
    }
});

// Stop just after the opening deal, before a hero's first-turn skill can change a hand.
class OpeningDeal extends Match {
    *run() {}
}

test('v44 scores both complete faction lineups with additive, symmetric matchup penalties', () => {
    const model = D.draftBalanceForVersion(44);
    const current = D.draftBalanceForVersion(currentRulesVersion);
    assert.equal(current?.rulesVersion, currentRulesVersion,
        'Remeasure faction win rates and retain the previous draft snapshot when the rules change');
    assert.equal(D.draftBalanceForVersion(43), null);
    assert.deepEqual(Object.keys(current.strength).sort(), Object.keys(D.heroesForVersion(currentRulesVersion)).sort());
    assert.ok(Object.values(current.strength).every(p => p >= 0 && p <= 100));
    assert.ok(current.rules.every(rule => rule.penalty > 0));
    const red = ['老鬼', '大美女', '線報員'], blue = ['譯電員', '六姐', '老金'];
    const gap = Math.abs(red.reduce((s, h) => s + model.strength[h], 0) -
        blue.reduce((s, h) => s + model.strength[h], 0));
    assert.equal(factionDraftScore(red, blue, model), gap + model.rules[0].penalty);
    const flat = { ...model, strength: Object.fromEntries(Object.keys(model.strength).map(h => [h, 50])) };
    const [ghost, killer, trio] = model.rules.map(r => r.penalty);
    const check = (a, b, expected) => {
        assert.equal(factionDraftScore(a, b, flat), expected);
        assert.equal(factionDraftScore(b, a, flat), expected);
    };
    check(red, blue, ghost);
    for (const counter of ['閃靈', '貝雷帽', '職業殺手', '刀鋒']) check(red, [counter, ...blue.slice(1)], 0);
    check(['老鬼', '職業殺手', '大美女'], blue, ghost + killer);
    check(['職業殺手', '老槍', '老金'], ['大美女', '六姐', '譯電員'], 0);
    check(['致命香水', '情報處長', '閃靈'], blue, trio);
    check(['致命香水', '情報處長', '老槍'], ['閃靈', ...blue.slice(1)], 0);
});

test('v44 preserves the identity deal, first seat, hands, player choices and random independent heroes', () => {
    const picks = ['偽造師', '老鬼', '千面人', '黑玫瑰', '小馬哥', '刀鋒'];
    for (let humans = 0; humans <= 6; humans++) {
        const seats = botSeats(8).map((s, i) => ({ ...s, ai: i < 1 || i > humans }));
        for (const seed of [2, 431, 60293]) {
            const games = [43, 44].map(v => new OpeningDeal(seats, seed, v));
            for (let seat = 1; seat <= humans; seat++) {
                assert.deepEqual(games[0].view(seat).draft, games[1].view(seat).draft);
                for (const g of games) {
                    assert.ok(g.players.filter(p => p.ai).every(p => p.hero === null));
                    assert.ok(g.move(seat, { hero: picks[seat - 1] }));
                }
            }
            const [old, game] = games;
            assert.equal(game.turn, old.turn);
            assert.equal(game.rng, old.rng);
            assert.deepEqual(game.pile, old.pile);
            assert.equal(new Set(game.players.map(p => p.hero)).size, 8);
            for (const p of game.players) {
                assert.equal(p.role, old.players[p.i].role);
                assert.deepEqual(p.hand, old.players[p.i].hand);
                if (!p.ai) assert.equal(p.hero, picks[p.i - 1]);
                else assert.ok(!game.heroes[p.hero].special && !D.humanOnlyClassicHeroes(44).includes(p.hero));
                if (p.role === '打醬油') {
                    assert.ok(p.ai && p.hero !== '刀鋒');
                    assert.equal(p.hero, old.players[p.i].hero);
                }
            }
        }
    }
});

test('v44 still deals unavoidable matchups and can choose distinct finalists with different scores', () => {
    const seats = botSeats(8); seats[0].ai = false;
    const g = new Match(seats, 60429, 44);
    const red = g.players.filter(p => p.role === '潛伏戰線'), blue = g.players.filter(p => p.role === '軍情處');
    red.forEach((p, i) => g.assignHero(p, ['職業殺手', '老鬼', '老金'][i]));
    blue.slice(0, 2).forEach((p, i) => g.assignHero(p, ['線報員', '六姐'][i]));
    const pool = ['老槍', '禮服蒙面人'];
    const model = D.draftBalanceForVersion(44);
    const scores = pool.map(hero => factionDraftScore(red.map(p => p.hero), [blue[0].hero, blue[1].hero, hero], model));
    assert.notEqual(scores[0], scores[1]);
    const choices = new Set();
    for (let seed = 1; seed <= 64; seed++) {
        g.rng = seed;
        choices.add(g.factionBotRoster(pool, [blue[2]])[0]);
        assert.equal(g.rng, seed);
    }
    assert.deepEqual(choices, new Set(pool));
    assert.deepEqual(g.factionBotRoster([pool[0]], [blue[2]]), [pool[0]]);
    // Only faction seats can supply a counter or contribute strength.
    const blockers = g.players.filter(p => g.isBlocker(p));
    const options = [...pool, '怪盜九九', '情報處長', '譯電員', '貝雷帽', '刀鋒'];
    const before = g.factionBotRoster(options, [blue[2]]);
    g.assignHero(blockers[0], '大美女');
    g.assignHero(blockers[1], '閃靈');
    assert.deepEqual(g.factionBotRoster(options, [blue[2]]), before);
});

test('v44 seeded openings reduce strength gaps and matchup penalties while allowing rivals to be teammates', () => {
    const model = D.draftBalanceForVersion(44), seats = botSeats(8);
    const stats = [43, 44].map(version => ({ version, gap: 0, penalty: 0, same: 0, opposite: 0 }));
    for (const row of stats) {
        for (let seed = 81500; seed < 82000; seed++) {
            const g = new OpeningDeal(seats, seed, row.version);
            const [red, blue] = ['潛伏戰線', '軍情處'].map(r => g.players.filter(p => p.role === r).map(p => p.hero));
            const gap = factionDraftScore(red, blue, { ...model, rules: [] });
            row.gap += gap;
            row.penalty += factionDraftScore(red, blue, model) - gap;
            if ([...red, ...blue].includes('職業殺手') && [...red, ...blue].includes('大美女')) {
                if (red.includes('職業殺手') === red.includes('大美女')) row.same++;
                else row.opposite++;
            }
        }
    }
    assert.ok(stats[1].gap < stats[0].gap);
    assert.ok(stats[1].penalty < stats[0].penalty);
    assert.ok(stats[1].same > 0 && stats[1].opposite > 0);
});

test('v44 public views, reports and BOT faction beliefs see only an ordinary deal of the same heroes', () => {
    const seats = botSeats(8); seats[0].ai = false;
    const current = new OpeningDeal(seats, 48, 44);
    assert.ok(current.move(0, { hero: '老鬼' }));
    class SameLineup extends OpeningDeal {
        factionBotRoster(_, vacancies) { return vacancies.map(p => current.players[p.i].hero); }
    }
    const control = new SameLineup(seats, 48, 43);
    assert.ok(control.move(0, { hero: '老鬼' }));
    assert.deepEqual(current.events, control.events);
    assert.deepEqual(current.record(), { ...control.record(), rulesVersion: 44 });
    for (const p of current.players) {
        assert.deepEqual(current.view(p.i), { ...control.view(p.i), rulesVersion: 44 });
        assert.deepEqual(current.roleProbs(p, false), control.roleProbs(control.players[p.i], false));
        assert.equal(current.view(p.i).players.filter(q => q.role).length, 1);
    }
    assert.deepEqual(current.roleProbs(null), control.roleProbs(null));
});

test('v44 replays a balanced deal and v43 replays an original recorded opening', () => {
    const allBots = new OpeningDeal(botSeats(8), 61083, 44);
    assert.deepEqual(allBots.players.map(p => p.hero), ['貝雷帽', '老槍', '職業殺手', '致命香水', '閃靈', '刀鋒', '六姐', '情報處長']);
    const seats = botSeats(8); seats[3].ai = false;
    const players = Object.fromEntries(seats.map((p, i) => [i, p]));
    const recorded = [[1, 'send/50'], [1, '3'], [3, 'reject'], [2, 'pass'], [3, 'pass'], [5, 'pass'],
        [6, 'pass'], [7, 'pass'], [1, 'pass'], [1, 'pass'], [2, 'use/試探/71'], [2, '4']];
    const old = Match.replay({ rulesVersion: 43, seed: 60429, players, actions: [
        { seat: 3, hero: '攝影師' }, ...recorded.map(([seat, key]) => ({ seat, key }))
    ] });
    assert.deepEqual(old.players.map(p => p.hero), ['貝雷帽', '閃靈', '情報處長', '攝影師', '六姐', '老槍', '老鬼', '大美女']);
    assert.equal(old.prompt.seat, 4);
    assert.equal(old.prompt.text, '請為【試探】棄置一張手牌');
    assert.equal(old.rng, 869634024);
    const game = new Match(seats, 60429, 44);
    assert.ok(game.move(3, { hero: '攝影師' }));
    for (let i = 0; i < 65 && game.prompt; i++) assert.ok(game.move(game.prompt.seat, game.bot()));
    const replay = Match.replay(game.record());
    assert.deepEqual(replay.record(), game.record());
    assert.deepEqual(replay.view(3), game.view(3));
    assert.equal(replay.rng, game.rng);
});

const poolRow = {
    roles: ['打醬油', '潛伏戰線', '潛伏戰線', '軍情處', '打醬油', '潛伏戰線', '軍情處', '軍情處'],
    heroes: ['老鬼', '閃靈', '黑玫瑰', '小馬哥', '老槍', '六姐', '貝雷帽', '刀鋒'],
    firstSeat: 7
};
class SingleOpening extends OpeningDeal {
    pickOpening() { return super.pickOpening({ rulesVersion: 64, openings: [poolRow] }); }
}

test('v64 rotates the whole table and its starter through all eight seats, swapping only red and blue', () => {
    const seen = new Set();
    for (let seed = 1; seed <= 64; seed++) {
        const g = new SingleOpening(botSeats(8), seed, 64);
        const shift = g.players.findIndex(p => p.hero === poolRow.heroes[0]);
        const swap = g.players[g.turn].role === '潛伏戰線';
        seen.add([shift, swap].join('/'));
        assert.equal(g.turn, (poolRow.firstSeat + shift) % 8);
        assert.equal(g.events[0].seat, g.turn);
        for (const [i, role] of poolRow.roles.entries()) {
            const p = g.players[(i + shift) % 8];
            assert.equal(p.hero, poolRow.heroes[i]);
            assert.equal(p.role, swap ? { 潛伏戰線: '軍情處', 軍情處: '潛伏戰線', 打醬油: '打醬油' }[role] : role);
            assert.equal(p.camp, D.camps[p.role]);
            assert.ok(D.canDraftHero(g.heroes[p.hero], p, 64));
        }
    }
    assert.equal(seen.size, 16);
});

test('v64 waits for all nonadjacent human picks and matches their factions as well as their heroes', () => {
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: ![1, 4, 5].includes(i) }));
    const g = new SingleOpening(seats, 1, 64);
    assert.equal(g.view(1).active, null);
    assert.deepEqual(g.view(1).players.filter(p => p.role).map(p => p.i), [1, 4, 5]);
    assert.deepEqual(g.players.filter(p => !p.ai).map(p => p.role), ['潛伏戰線', '軍情處', '軍情處']);
    assert.ok(g.move(1, { hero: '貝雷帽' }));
    assert.ok(g.move(4, { hero: '閃靈' }));
    assert.ok(g.players.every(p => !p.ai || !p.hero));
    assert.ok(g.move(5, { hero: '黑玫瑰' }));
    assert.deepEqual(g.record().opening, {
        roles: ['軍情處', '潛伏戰線', '潛伏戰線', '打醬油', '軍情處', '軍情處', '潛伏戰線', '打醬油'],
        heroes: ['六姐', '貝雷帽', '刀鋒', '老鬼', '閃靈', '黑玫瑰', '小馬哥', '老槍'],
        firstSeat: 2
    });
    assert.equal(g.players[4].sniperUsesLeft, 2);
    assert.equal(g.players[5].roseUsesLeft, 3);
    assert.equal(g.turn, 2);
});

test('v64 preserves the v63 deal and RNG when the pool is missing, a hero is absent or one faction conflicts', () => {
    class NoPool extends OpeningDeal {
        pickOpening() { return super.pickOpening(null); }
    }
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: ![1, 4, 5].includes(i) }));
    for (const [Table, seed, last] of [[NoPool, 1, '黑玫瑰'], [SingleOpening, 1, '職業殺手'], [SingleOpening, 5, '黑玫瑰']]) {
        const old = new OpeningDeal(seats, seed, 63);
        const g = new Table(seats, seed, 64);
        for (const game of [old, g]) {
            for (const [seat, hero] of [[1, '貝雷帽'], [4, '閃靈'], [5, last]]) assert.ok(game.move(seat, { hero }));
        }
        assert.ok(!('opening' in old.record()));
        assert.equal(g.record().opening, null);
        assert.deepEqual(g.players, old.players);
        assert.deepEqual(g.pile, old.pile);
        assert.equal(g.turn, old.turn);
        assert.equal(g.rng, old.rng);
    }
});

test('v64 uses the same seed reproducibly and replays both selected and fallback deals without consulting the pool', t => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const games = [new Match(botSeats(8), 42, 64), new Match(seats, 132, 64), new Match(seats, 132, 64, null)];
    for (const g of games.slice(1)) assert.ok(g.move(0, { hero: '老鬼' }));
    assert.ok(games[0].record().opening);
    assert.ok(games[1].record().opening);
    assert.equal(games[2].record().opening, null);
    const repeat = new Match(seats, 132, 64);
    assert.ok(repeat.move(0, { hero: '老鬼' }));
    assert.deepEqual(repeat.record(), games[1].record());
    assert.deepEqual(repeat.players, games[1].players);
    t.mock.method(Match.prototype, 'pickOpening', () => assert.fail('replay consulted the pool'));
    for (const g of games) {
        while (!g.winner && g.prompt && g.actions.length < 2000) assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.ok(g.winner);
        const record = JSON.parse(JSON.stringify(g.record()));
        const replay = Match.replay(record);
        assert.deepEqual(replay.record(), record);
        assert.deepEqual(replay.view(0), g.view(0));
        assert.deepEqual(replay.pile, g.pile);
        assert.equal(replay.rng, g.rng);
    }
});

test('the optional opening pool must meet admission criteria or fall back to the ordinary dealer', () => {
    const file = __dirname + '/../games/assets/fengsheng-openings-v' + currentRulesVersion + '.js';
    const pool = require('node:fs').existsSync(file) ? require(file) : null;
    if (!pool || pool.sourceHash !== openingSourceHash()) {
        const g = new Match(botSeats(8), 42, currentRulesVersion);
        assert.equal(g.openingStatus, pool ? 'stale' : 'missing');
        assert.ok(!g.opening);
        return;
    }
    assert.equal(pool.rulesVersion, currentRulesVersion);
    assert.equal(pool.sourceHash, openingSourceHash(), 'Run node tests/fengsheng-opening-pool.cjs --ensure');
    assert.equal(pool.openings.length, 3000);
    assert.equal(pool.perBand, 1000);
    for (const band of [50, 55, 60]) assert.equal(pool.openings.filter(r => openingBand(r) === band).length, 1000);
    assert.equal(new Set(pool.openings.map(row => row.seed)).size, pool.openings.length);
    assert.ok(pool.screenGames >= 100 && pool.gamesPerOpening >= 200);
    for (const row of pool.openings) {
        assert.ok(Number.isInteger(row.firstSeat) && row.firstSeat >= 0 && row.firstSeat < D.roles.length);
        assert.deepEqual(row.roles.slice().sort(), D.roles.slice().sort());
        assert.equal(new Set(row.heroes).size, 8);
        assert.ok(row.heroes.every((hero, i) => D.canDraftHero(D.heroes[hero], { ai: true, role: row.roles[i] }, currentRulesVersion)));
        assert.equal(D.hasMaRosePair(row), false);
        assert.ok(row.games * 10 >= 9 * pool.gamesPerOpening);
        assert.ok(openingBand(row));
        assert.ok(row.eliminationWins >= 0 && row.eliminationWins <= row.games);
        if (currentRulesVersion >= 94) assert.ok(withinHandLimits(row, pool.gamesPerOpening), 'hand pressure at seed ' + row.seed);
    }
});

const testPool = { rulesVersion: 65, sourceHash: openingSourceHash(), openings: [poolRow] };
function draftWithPool(pool, picks, seed = 1, version = 65) {
    class CustomPool extends Match {
        pickOpening() { return super.pickOpening(pool); }
    }
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: ![1, 4, 5].includes(i) }));
    const g = new CustomPool(seats, seed, version);
    for (const [i, seat] of [1, 4, 5].entries()) assert.ok(g.move(seat, { hero: picks[i] }));
    return g;
}

test('the current version identifies stale and missing pools and replays the original status even after replacement', () => {
    const picks = ['貝雷帽', '閃靈', '黑玫瑰'];
    const current = { ...testPool, rulesVersion: currentRulesVersion, openings: [{ ...poolRow, redWins: 50, games: 100 }] };
    for (const [pool, status] of [[null, 'missing'], [{ ...current, sourceHash: 'older BOT' }, 'stale'],
        [{ ...current, rulesVersion: 64 }, 'stale'], [{ ...current, openings: [] }, 'missing'], [current, 'pool']]) {
        const g = draftWithPool(pool, picks, 1, currentRulesVersion);
        assert.equal(g.view(1).openingStatus, status);
        assert.equal(g.record().openingStatus, status);
        assert.equal(!!g.opening, status === 'pool');
        assert.deepEqual(Match.replay(g.record()).view(1), g.view(1));
    }
    const old = new Match(botSeats(8), 42, 64);
    assert.ok(old.opening);
    assert.ok(!('openingStatus' in old.record()));
    assert.deepEqual(Match.replay(old.record()).events, old.events);
});

test('v115 classifies either stronger camp by completed games with no rounding across gaps', () => {
    for (const [wins, band] of [[100, 50], [104, 50], [105, null], [106, 55], [114, 55], [115, null],
        [116, 60], [124, 60], [125, null]]) {
        for (const redWins of [wins, 200 - wins]) assert.equal(openingBand({ redWins, games: 200 }), band);
    }
    assert.equal(openingBand({ redWins: 100, games: 180 }), 55);
    assert.equal(openingBand({ redWins: 0, games: 0 }), null);
    assert.equal(openingBand(poolRow), null);
});

const difficultyPool = { ...testPool, rulesVersion: 115,
    openings: [60, 55, 50, 45, 40].map((redWins, firstSeat) => ({ ...poolRow, redWins, games: 100, firstSeat })) };
class DifficultyMatch extends Match {
    pickOpening() { return super.pickOpening(difficultyPool); }
}

test('v115 solo keeps the chosen hero on the intended side through seat rotation, color swap and replay', () => {
    const seats = botSeats(8);
    seats[5].ai = false;
    const colors = new Set();
    for (const seed of [1, 2, 3, 4, 5, 6]) {
        for (const index of [1, 3]) for (const rate of [60, 55, 50, 45, 40]) {
            const g = new DifficultyMatch(seats, seed, 115);
            const role = g.players[5].role, rng = g.rng, hero = poolRow.heroes[index];
            colors.add(role);
            assert.equal(g.view(5).difficulty, 50);
            assert.ok(g.view(5).canChooseDifficulty);
            assert.ok(g.move(5, { difficulty: rate }));
            assert.equal(g.view(5).active, null);
            assert.equal(g.rng, rng);
            assert.ok(g.move(5, { hero }));
            const redRate = index === 1 ? rate : 100 - rate;
            const original = difficultyPool.openings.find(row => row.redWins === redRate);
            assert.equal(g.openingStatus, 'pool');
            assert.equal(g.opening.firstSeat, (original.firstSeat + 5 - index + 8) % 8);
            assert.equal(g.players[5].role, role);
            assert.equal(g.players[5].hero, hero);
            assert.equal(g.view(5).canChooseDifficulty, false);
            assert.equal(g.move(5, { difficulty: 55 }), false);
            assert.deepEqual(Match.replay(g.record()).view(5), g.view(5));
        }
    }
    assert.equal(colors.size, 2);
});

test('v115 only the sole human can set a valid difficulty while drafting, and multiplayer only uses the 50% pool', () => {
    const seats = botSeats(8);
    seats[1].ai = false;
    const solo = new DifficultyMatch(seats, 1, 115);
    for (const difficulty of ['55', 59, 65, -1, null, false]) assert.ok(!solo.move(1, { difficulty }));
    assert.ok(!solo.move(0, { difficulty: 60 }));
    assert.ok(!solo.move(1, { difficulty: 40, hero: '閃靈' }));
    assert.equal(solo.actions.length, 0);
    const legacy = new Match(seats, 1, 114);
    assert.equal(legacy.view(1).difficulty, undefined);
    assert.ok(!legacy.move(1, { difficulty: 60 }));
    for (const seat of [4, 5]) seats[seat].ai = false;
    const g = new DifficultyMatch(seats, 1, 115);
    for (const [seat, hero] of [[1, '貝雷帽'], [4, '閃靈'], [5, '黑玫瑰']]) {
        assert.ok(!g.view(seat).canChooseDifficulty);
        assert.equal(g.view(seat).difficulty, 50);
        assert.ok(!g.move(seat, { difficulty: 55 }));
        assert.ok(g.move(seat, { hero }));
    }
    assert.equal(g.openingStatus, 'pool');
    assert.equal(g.opening.firstSeat, (2 + 1 - 6 + 8) % 8);
    const adapted = draftWithPool(difficultyPool, ['貝雷帽', '老金', '黑玫瑰'], 1, 115);
    assert.equal(adapted.openingStatus, 'adapted');
    assert.equal(adapted.opening.firstSeat, g.opening.firstSeat);
});

test('v115 falls back to a labeled strength estimate for missing, unmatched and special solo openings', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    for (const [pool, hero, status] of [[null, '閃靈', 'missing'], [difficultyPool, '千面人', 'unmatched'],
        [{ ...difficultyPool, openings: difficultyPool.openings.slice(0, 1) }, '閃靈', 'unmatched']]) {
        class WithPool extends Match {
            pickOpening() { return super.pickOpening(pool); }
        }
        const g = new WithPool(seats, 13, 115);
        assert.ok(g.move(0, { difficulty: 40 }) && g.move(0, { hero }));
        assert.equal(g.opening, null);
        assert.equal(g.openingStatus, status);
        assert.match(g.events[0].text, /估配「困難」.*未實測/);
        assert.equal(g.players[0].hero, hero);
        assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    }
    class Estimate extends OpeningDeal {
        pickOpening() { return null; }
    }
    const strength = D.draftBalanceForVersion(115).strength;
    const totals = [60, 55, 50, 45, 40].map(difficulty => {
        let advantage = 0;
        for (let seed = 1; seed <= 40; seed++) {
            const g = new Estimate(seats, seed, 115);
            assert.ok(g.move(0, { difficulty }) && g.move(0, { hero: '刀鋒' }));
            for (const p of g.players) if (p.role !== '打醬油')
                advantage += strength[p.hero] * (p.role === g.players[0].role ? 1 : -1);
        }
        return advantage;
    });
    assert.ok(totals.slice(1).every((v, i) => v < totals[i]), totals.join(', '));
});

test('v65 prioritizes an exact match, otherwise changes just one human hero without moving the starter or BOTs', () => {
    const picks = ['貝雷帽', '老金', '黑玫瑰'];
    const adapted = draftWithPool(testPool, picks);
    assert.equal(adapted.openingStatus, 'adapted');
    assert.equal(adapted.events[0].seat, 2);
    assert.match(adapted.events[0].text, /相近開局.*未單獨模擬/);
    assert.deepEqual(adapted.players.map(p => p.hero), ['六姐', '貝雷帽', '刀鋒', '老鬼', '老金', '黑玫瑰', '小馬哥', '老槍']);
    assert.deepEqual(adapted.opening.heroes, adapted.players.map(p => p.hero));
    assert.deepEqual(adapted.opening.roles, adapted.players.map(p => p.role));
    assert.equal(poolRow.heroes[1], '閃靈');
    for (let i = 0; i < 40 && adapted.prompt; i++) assert.ok(adapted.move(adapted.prompt.seat, adapted.bot()));
    const replay = Match.replay(JSON.parse(JSON.stringify(adapted.record())));
    assert.deepEqual(replay.view(4), adapted.view(4));
    assert.equal(replay.rng, adapted.rng);
    const exact = { ...poolRow, heroes: poolRow.heroes.map(h => h === '閃靈' ? '老金' : h), firstSeat: 0 };
    for (const openings of [[poolRow, exact], [exact, poolRow]]) {
        const g = draftWithPool({ ...testPool, openings }, picks);
        assert.equal(g.openingStatus, 'pool');
        assert.equal(g.opening.firstSeat, 3);
    }
});

test('v65 never adapts two heroes, a human-only pick, duplicate, conflicting faction or same-team 小馬哥 and 黑玫瑰', () => {
    for (const picks of [['貝雷帽', '老金', '譯電員'], ['貝雷帽', '千面人', '黑玫瑰'], ['貝雷帽', '老鬼', '黑玫瑰']]) {
        const g = draftWithPool(testPool, picks);
        assert.equal(g.openingStatus, 'unmatched');
        assert.equal(g.opening, null);
        assert.deepEqual(g.players.filter(p => !p.ai).map(p => p.hero), picks);
    }
    assert.equal(draftWithPool(testPool, ['貝雷帽', '閃靈', '黑玫瑰'], 5).opening, null);
    const row = { ...poolRow, heroes: poolRow.heroes.map(h => h === '黑玫瑰' ? '致命香水' : h) };
    const g = draftWithPool({ ...testPool, openings: [row] }, ['黑玫瑰', '閃靈', '致命香水']);
    assert.equal(g.openingStatus, 'unmatched');
    const forced = draftWithPool(testPool, ['貝雷帽', '小馬哥', '黑玫瑰']);
    assert.equal(forced.openingStatus, 'unmatched');
    assert.equal(forced.players[4].role, forced.players[5].role);
    assert.deepEqual(forced.players.slice(4, 6).map(p => p.hero), ['小馬哥', '黑玫瑰']);
});

test('v65 ordinary deals cannot pair a BOT with 小馬哥 or 黑玫瑰 on the same faction', () => {
    const seats = botSeats(8);
    for (const hero of [null, '小馬哥', '黑玫瑰']) {
        seats[0].ai = !hero;
        for (let seed = 1; seed <= 80; seed++) {
            const g = new OpeningDeal(seats, seed, 65, null);
            if (hero) assert.ok(g.move(0, { hero }));
            assert.equal(new Set(g.players.map(p => p.hero)).size, 8);
            for (const role of ['軍情處', '潛伏戰線']) {
                const team = g.players.filter(p => p.role === role).map(p => p.hero);
                assert.ok(!team.includes('小馬哥') || !team.includes('黑玫瑰'));
            }
        }
    }
});

test('v43 deals and replenishes the same 63 faces, leaving the six printed burns in historical decks', () => {
    const old = D.cardsForVersion(42), current = D.cardsForVersion(43);
    assert.equal(old.length, 69);
    assert.equal(current.length, 63);
    assert.deepEqual(current, old.filter(c => c.name !== '燒毀'));
    for (const [color, count] of [['紅', 19], ['藍', 19], ['黑', 25]]) {
        assert.equal(old.filter(c => c.name === '燒毀' && c.color === color).length, 2);
        assert.equal(current.filter(c => c.color === color).length, count);
    }
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 132, 43);
    const ids = current.map(c => c.id);
    assert.deepEqual(g.pile.slice().sort((a, b) => a - b), ids);
    g.discard.push(...g.pile.splice(0));
    const first = g.takeFromPile(), fresh = [first, ...g.pile];
    assert.equal(g.discard.length, 63);
    assert.deepEqual(fresh.map(id => g.cards[id].originalFace).sort((a, b) => a - b), ids);
    for (const version of [42, 43]) {
        const match = new Match(botSeats(8), 60317, version);
        for (let i = 0; i < 60 && match.prompt; i++) choose(match, match.players[match.prompt.seat], match.bot().key);
        const replay = Match.replay(match.record());
        assert.deepEqual(replay.view(0), match.view(0));
    }
});

test('v43 a third black settles immediately after the sniper window, including protected 擊殺', () => {
    const burn = D.cardsForVersion(42).find(c => c.name === '燒毀').id;
    const incoming = D.cards.find(c => c.color === '黑').id;
    for (const decision of ['shoot', 'pass', 'protected']) {
        const g = factionTable(43, '貝雷帽', '閃靈', '職業殺手'), [holder, sniper, killer] = g.players;
        holder.intel = [D.blackMarkers[holder.i][0], D.killMarkers[holder.i][0]];
        // Even a historical face injected into a hand cannot open the retired rescue window.
        holder.hand = [burn];
        g.turn = killer.i;
        const card = decision === 'protected' ? D.killMarkers[holder.i][1] : incoming;
        beginEffect(g, g.receiveIntel(holder, card, killer));
        if (decision !== 'protected') {
            assert.equal(g.prompt.seat, sniper.i);
            if (decision === 'shoot') {
                choose(g, sniper, 'skill/狙擊');
                choose(g, sniper, holder.i);
                choose(g, sniper, card);
            }
            choose(g, sniper, 'pass');
        }
        assert.equal(g.prompt, null);
        assert.equal(holder.alive, decision === 'shoot');
        if (holder.alive) assert.equal(g.intelCount(holder, '黑'), 2);
        else assert.equal(g.view(sniper.i).players[holder.i].role, holder.role);
        assert.ok(!g.events.some(e => e.kind === 'dying' || e.text.includes('求援')));
        assert.equal(sniper.sniperUsesLeft, decision === 'shoot' ? 1 : 2);
    }
});

test('v43 英雄, 陽謀 and 英雄本色 still resolve twice and burn only the first receipt in the round', () => {
    for (const [hero, skill] of [['禮服蒙面人', '英雄'], ['怪盜九九', '陽謀'], ['小馬哥', '英雄本色']]) {
        const g = factionTable(43, hero, '貝雷帽', '六姐'), [actor,, rival] = g.players;
        rival.hand = D.cards.filter(c => c.color === '紅').slice(0, 2).map(c => c.id);
        const blacks = D.cards.filter(c => c.color === '黑').slice(0, 2).map(c => c.id);
        for (const id of blacks) {
            beginEffect(g, g.receiveIntel(actor, id, rival));
            choose(g, actor, skill === '英雄' ? 'yes' : rival.i);
        }
        assert.deepEqual(actor.intel, [blacks[1]]);
        assert.equal(actor.usedRoundBurn, skill);
        assert.deepEqual(g.events.filter(e => e.seat === actor.i && e.kind === 'receiptResult').map(e => e.burned), [true, false]);
    }
});

test('v43 prices a possible hostile black swap without looking at other hands or returning a rival’s winning direct', () => {
    function blindChoice(faces, atMatchPoint) {
        const g = factionTable(43, '大美女', '貝雷帽', '六姐'), [holder,, sender] = g.players;
        g.publicClues.forEach(c => { c.confirmed = null; });
        holder.probeResults.set(sender.i, { role: null, excluded: [holder.role] });
        const packet = D.cards.find(c => c.name === '直達情報' && c.color === '藍').id;
        sender.hand = [packet];
        g.turn = sender.i;
        if (atMatchPoint) sender.intel = D.cards.filter(c => c.color === '藍' && c.id !== packet && c.name === '退回').slice(0, 2).map(c => c.id);
        else g.shownSends[sender.i] = Array.from({ length: 7 }, () => ({ delivery: '直達', target: holder.i, locked: false, color: 0 }));
        if (faces) {
            const stock = D.cards.filter(c => c.id !== packet && !sender.intel.includes(c.id));
            if (faces === 'reverse') stock.reverse();
            for (const p of g.players.slice(1)) p.hand.push(...stock.splice(0, 4).map(c => c.id));
        }
        beginEffect(g, g.transmitIntel(sender, packet, holder.i));
        return { choice: g.bot().key, score: g.prompt.options.find(o => o.key === 'accept').score };
    }
    const exposed = blindChoice('forward', false), empty = blindChoice(null, false);
    assert.deepEqual(exposed, blindChoice('reverse', false));
    assert.ok(exposed.score < empty.score);
    assert.equal(exposed.choice, 'reject');
    assert.equal(blindChoice('forward', true).choice, 'accept');
});

test('v43 the cost of persistent black changes a voluntary blind receipt without suppressing a rewarding receipt', () => {
    const direct = D.cards.find(c => c.name === '直達情報').id;
    for (const version of [42, 43]) {
        const g = factionTable(version, '大美女', '老金', '六姐'), [beauty,, sender] = g.players;
        // Beauty was forced to discard on a probe. She can exclude a teammate, even without knowing which other camp.
        g.publicClues.forEach(c => { c.confirmed = null; });
        beauty.probeResults.set(sender.i, { role: null, excluded: [beauty.role] });
        g.shownSends[sender.i] = Array.from({ length: 3 }, () => ({ delivery: '直達', target: beauty.i, locked: false, color: 0 }));
        sender.hand = [direct];
        const stock = D.cardsForVersion(version).filter(c => c.id !== direct);
        for (const p of g.players.slice(1)) p.hand.push(...stock.splice(0, 3).map(c => c.id));
        g.turn = sender.i;
        beginEffect(g, g.transmitIntel(sender, direct, beauty.i));
        assert.equal(g.transitColor(g.transit, beauty.i), null);
        assert.equal(g.bot().key, version === 43 ? 'reject' : 'accept');
    }
    const g = factionTable(43, '禮服蒙面人', '老金'), [mask, sender] = g.players;
    assert.ok(g.recipientOutcomeValue(mask, mask, '黑', sender) > 0);
    mask.usedRoundBurn = '英雄';
    assert.ok(g.recipientOutcomeValue(mask, mask, '黑', sender) < 0);
});

test('v43 a bypassed teammate discounts an unswapped blind direct even after rejection, but can take a visible win', () => {
    for (const version of [42, 43]) for (const color of ['紅', '藍']) {
        const g = factionTable(version, '老金', '大美女', '六姐'), [sender, collector,,, neutral] = g.players;
        const direct = D.cards.find(c => c.name === '直達情報' && c.color === color).id;
        collector.intel = D.cards.filter(c => c.color === '紅' && c.id !== direct).slice(0, 2).map(c => c.id);
        collector.hand = [D.cards.find(c => c.name === '截獲').id];
        sender.hand = [direct];
        g.turn = sender.i;
        beginEffect(g, g.transmitIntel(sender, direct, neutral.i));
        choose(g, neutral, 'reject');
        assert.equal(g.transit.holder, sender.i);
        assert.equal(g.prompt.seat, collector.i);
        assert.equal(g.transitColor(g.transit, collector.i), null);
        assert.equal(g.bot().key, version === 43 ? 'pass' : 'intercept/' + collector.hand[0]);
        if (version === 43 && color === '紅') {
            g.transit.knownTo.push(collector.i);
            const intercept = g.responseOptions(collector, [{ actor: sender, label: '收件' }], g.transit).find(o => o.key.startsWith('intercept/'));
            assert.ok(intercept.score > 0);
        }
    }
});

test('v43 values a blind intercept differently when opponents can contest again or the original addressee could also win', () => {
    for (const [opponentsHaveCards, anotherWinningAlly, expected] of [[false, false, true], [true, false, false], [true, true, true]]) {
        const g = factionTable(43, '貝雷帽', '大美女', '六姐', '老金', '老槍', '刀鋒');
        const [sender, collector,,, neutral, teammate] = g.players;
        const addressed = anotherWinningAlly ? teammate : neutral;
        const packet = D.cards.find(c => c.name === '直達情報' && c.color === '紅').id;
        const reds = D.cards.filter(c => c.color === '紅' && c.id !== packet).map(c => c.id);
        collector.intel = reds.splice(0, 2);
        if (anotherWinningAlly) teammate.intel = reds.splice(0, 2);
        const intercept = D.cards.find(c => c.name === '截獲' && ![...collector.intel, ...teammate.intel].includes(c.id)).id;
        collector.hand = [intercept];
        sender.hand = [packet];
        g.turn = sender.i;
        if (opponentsHaveCards) {
            const stock = D.cards.filter(c => ['試探', '退回', '直達情報'].includes(c.name) &&
                ![packet, ...collector.intel, ...teammate.intel].includes(c.id));
            for (const p of g.players.slice(2)) p.hand = stock.splice(0, 3).map(c => c.id);
        }
        g.shownSends[sender.i] = Array.from({ length: 8 }, () => ({ delivery: '直達', target: addressed.i, locked: false, color: 0 }));
        beginEffect(g, g.transmitIntel(sender, packet, addressed.i));
        choose(g, addressed, 'reject');
        assert.equal(g.prompt.seat, collector.i);
        assert.equal(g.bot().key, expected ? 'intercept/' + intercept : 'pass');
    }
});

test('v43 retains the winning swap for the forced return and protects it against a second swap', () => {
    for (const version of [42, 43]) {
        const g = factionTable(version, '大美女', '貝雷帽', '六姐'), [actor,, rival,, neutral] = g.players;
        const win = D.cards.find(c => c.name === '調包' && c.color === '紅').id;
        const other = D.cards.find(c => c.name === '直達情報' && c.color === '藍').id;
        actor.intel = D.cards.filter(c => c.color === '紅' && c.id !== win).slice(0, 2).map(c => c.id);
        actor.hand = [win, other];
        rival.hand = D.cards.filter(c => c.name === '調包' && c.color !== '紅').slice(0, 2).map(c => c.id);
        g.turn = actor.i;
        const sends = g.buildPlayOptions(actor).filter(o => o.key.startsWith('send/')).sort((a, b) => b.score - a.score);
        assert.equal(sends[0].key, 'send/' + (version === 43 ? other : win));
        if (version < 43) continue;
        beginEffect(g, g.transmitIntel(actor, other, neutral.i));
        choose(g, neutral, 'reject');
        assert.equal(g.prompt.seat, actor.i);
        assert.equal(g.bot().key, 'swap/' + win);
        choose(g, actor, 'swap/' + win);
        assert.equal(g.winner, actor.role);
        assert.equal(g.events.filter(e => e.kind === 'swap').length, 1);
        assert.equal(rival.hand.length, 2);
    }
});

test('v43 a third-party 譯電員 keeps the last swap on an ordinary allied direct', () => {
    for (const version of [42, 43]) {
        const g = factionTable(version, '貝雷帽', '老槍', '六姐', '老金', '大美女', '譯電員');
        const [sender, holder,,,, translator] = g.players;
        const packet = D.cards.find(c => c.name === '直達情報' && c.color === '紅').id;
        const swap = D.cards.find(c => c.name === '調包' && c.color === '紅').id;
        sender.hand = [packet];
        translator.hand = [swap];
        g.turn = sender.i;
        beginEffect(g, g.transmitIntel(sender, packet, holder.i));
        choose(g, holder, 'accept');
        assert.equal(g.prompt.seat, translator.i);
        assert.equal(g.transitColor(g.transit, translator.i), null);
        assert.equal(g.bot().key, version === 43 ? 'pass' : 'swap/' + swap);
    }
});

test('v43 the holder protects a known winning color when opponents could replace it and keeps the card for a routine delivery', () => {
    const redSwap = D.cards.find(c => c.name === '調包' && c.color === '紅').id;
    const redText = D.cards.find(c => c.delivery === '文本' && c.color === '紅' && c.id !== redSwap).id;
    const otherSwap = D.cards.find(c => c.name === '調包' && c.color === '黑').id;
    for (const [score, enemyCards, shouldSwap] of [[2, 1, true], [2, 0, false], [0, 1, false]]) {
        const g = factionTable(43, '貝雷帽', '大美女', '六姐'), [sender, holder, rival] = g.players;
        sender.hand = [redText];
        holder.hand = [redSwap];
        holder.intel = D.cards.filter(c => c.color === '紅' && c.id !== redSwap && c.id !== redText).slice(0, score).map(c => c.id);
        rival.hand = [otherSwap].slice(0, enemyCards);
        g.turn = sender.i;
        beginEffect(g, g.transmitIntel(sender, redText));
        choose(g, holder, 'accept');
        assert.equal(g.prompt.seat, holder.i);
        assert.equal(g.bot().key, shouldSwap ? 'swap/' + redSwap : 'pass');
    }
});

test('v43 愛情 uses the value of remaining shots, black-receipt rewards and existing danger to choose a teammate', () => {
    for (const [hero, spent, full, favored] of [
        ['閃靈', false, false, true], ['閃靈', true, false, false],
        ['怪盜九九', true, false, true], ['怪盜九九', true, true, false]
    ]) {
        const g = factionTable(43, '大美女', hero, '六姐', '老金', '職業殺手', '貝雷帽');
        const [beauty, ally, rival,,, other] = g.players;
        g.turn = beauty.i;
        ally.intel = [D.blackMarkers[ally.i][0]];
        other.intel = [D.blackMarkers[other.i][0]];
        rival.hand = [D.cards[0].id];
        if (full) ally.hand = D.cards.slice(0, g.handLimit).map(c => c.id);
        if (hero === '閃靈') ally.sniperUsesLeft = spent ? 0 : 2;
        else if (spent) ally.usedRoundBurn = '陽謀';
        const value = () => g.burnTargetScore(beauty, ally, '愛情');
        const baseline = g.burnTargetScore(beauty, other, '愛情');
        if (favored) {
            assert.ok(value() > baseline);
            if (hero === '怪盜九九') {
                const alreadyBurned = value();
                ally.usedRoundBurn = null;
                assert.ok(value() < alreadyBurned);
                ally.usedRoundBurn = '陽謀';
            }
            const options = g.buildPlayOptions(beauty);
            assert.ok(options.find(o => o.key === 'skill/愛情').score > options.find(o => o.key === 'skill/愛情/摸牌').score);
            beginEffect(g, g.playLove(beauty));
            assert.equal(g.bot().key, String(ally.i));
            choose(g, beauty, g.bot().key);
            assert.deepEqual(ally.intel, []);
            assert.equal(other.intel.length, 1);
        } else assert.equal(value(), baseline);
    }
});

test('v42 admits 閃靈 to all three BOT camps while v41 keeps three own-turn shots', () => {
    const bots = botSeats(8), camps = new Set();
    for (let seed = 1; seed <= 32; seed++) {
        const g = new Match(bots, seed, 42);
        assert.ok(g.players.every(p => !['小馬哥', '黑玫瑰'].includes(p.hero) && !g.heroes[p.hero].special));
        const sniper = g.players.find(p => p.hero === '閃靈');
        if (sniper) {
            assert.equal(sniper.sniperUsesLeft, 2);
            camps.add(sniper.role);
        }
    }
    assert.deepEqual(camps, new Set(['潛伏戰線', '軍情處', '打醬油']));
    const old = factionTable(41, '老金', '閃靈', '貝雷帽');
    old.turn = 0;
    beginEffect(old, old.receiveIntel(old.players[2], 0));
    assert.equal(old.prompt, null);
    assert.equal(old.players[1].sniperUsesLeft, 3);
    assert.match(D.skillsForVersion(41).狙擊, /每局可用三次/);
    assert.match(D.skillsForVersion(42).狙擊, /每局可用兩次/);
});

test('v42 an off-turn sniper can break a revealed winning receipt and shares two shots with her own layout', () => {
    const g = factionTable(42, '老金', '閃靈', '貝雷帽'), [sender, sniper, rival] = g.players;
    g.turn = sender.i;
    const blues = D.cards.filter(c => c.color === '藍' && c.delivery === '直達').slice(0, 5).map(c => c.id);
    rival.intel = blues.slice(0, 2);
    sender.hand = [blues[2]];
    sniper.hand = [findCard(c => c.name === '截獲', new Set(blues), D.cards)];
    beginEffect(g, g.transmitIntel(sender, blues[2], rival.i));
    choose(g, rival, 'accept');
    assert.equal(g.phase, '爭奪');
    assert.equal(g.move(sniper.i, { key: 'skill/狙擊' }), false);
    choose(g, sniper, 'pass');
    assert.equal(g.phase, '結算');
    assert.equal(g.winner, null);
    assert.equal(g.intelCount(rival, '藍'), 3);
    assert.equal(g.bot().key, 'skill/狙擊');
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, 'cancel');
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, rival.i);
    assert.deepEqual(g.prompt.options.filter(o => o.label.includes('剛收下')).map(o => o.card), [blues[2]]);
    choose(g, sniper, 'cancel');
    assert.ok(sniper.concealed);
    assert.equal(sniper.sniperUsesLeft, 2);
    choose(g, sniper, g.bot().key);
    assert.equal(g.bot().key, String(rival.i));
    choose(g, sniper, rival.i);
    choose(g, sniper, blues[2]);
    assert.equal(g.bot().key, 'pass');
    choose(g, sniper, 'pass');
    assert.deepEqual(rival.intel, blues.slice(0, 2));
    assert.equal(g.winner, null);
    assert.equal(g.publicClues[rival.i].excluded.has(rival.role), false);
    assert.equal(g.view(sender.i).players[sniper.i].sniperUsesLeft, 1);

    beginEffect(g, g.runTurn(sniper));
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, rival.i);
    choose(g, sniper, blues[0]);
    assert.equal(g.move(sniper.i, { key: 'skill/狙擊' }), false);
    assert.equal(sniper.sniperUsesLeft, 0);
    beginEffect(g, g.receiveIntel(rival, blues[3], sender));
    beginEffect(g, g.receiveIntel(rival, blues[4], sender));
    assert.equal(g.winner, rival.role);
});

test('v42 狙擊 can save a teammate before a third black settles, while 擊殺 bypasses that window', () => {
    const g = factionTable(42, '禮服蒙面人', '閃靈', '職業殺手'), [ally, sniper, killer] = g.players;
    g.turn = killer.i;
    const oldBlack = D.blackMarkers[ally.i][0], protectedBlack = D.killMarkers[ally.i][0];
    const incoming = findCard(c => c.color === '黑', new Set(), D.cards);
    ally.intel = [oldBlack, protectedBlack];
    beginEffect(g, g.receiveIntel(ally, incoming, killer));
    assert.equal(g.bot().key, 'skill/狙擊');
    choose(g, sniper, g.bot().key);
    choose(g, sniper, ally.i);
    assert.equal(g.move(sniper.i, { key: String(protectedBlack) }), false);
    choose(g, sniper, oldBlack);
    choose(g, sniper, 'pass');
    assert.match(g.prompt.text, /發動【英雄】/);
    choose(g, ally, 'yes');
    assert.deepEqual(ally.intel, [protectedBlack, incoming]);
    assert.equal(ally.hand.length, 3);
    assert.ok(!g.events.some(e => e.kind === 'dying'));
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    choose(g, killer, ally.i);
    assert.equal(ally.alive, false);
    assert.equal(sniper.sniperUsesLeft, 1);
});

test('v42 two shots in one settlement can burn different seats before a copied sniper and the recipient respond', () => {
    const g = factionTable(42, '禮服蒙面人', '閃靈', '千面人', '老金'), [hero, sniper, mask, sender] = g.players;
    g.turn = mask.i;
    g.roundNo = 1;
    beginEffect(g, g.playSpecialSkill(mask, '易容'));
    choose(g, mask, sniper.i);
    const blacks = D.cards.filter(c => c.color === '黑').slice(0, 2).map(c => c.id);
    const blue = findCard(c => c.color === '藍', new Set(), D.cards);
    sender.intel = [blue, D.blackMarkers[sender.i][0]];
    g.turn = sender.i;
    beginEffect(g, g.receiveIntel(hero, blacks[0], sender));
    for (const [target, card] of [[hero, blacks[0]], [sender, blue]]) {
        choose(g, sniper, 'skill/狙擊');
        choose(g, sniper, target.i);
        assert.equal(g.prompt.options.some(o => o.label.includes('剛收下')), target === hero);
        choose(g, sniper, card);
    }
    choose(g, mask, 'pass');
    choose(g, hero, 'yes');
    assert.equal(sniper.sniperUsesLeft, 0);
    assert.equal(mask.sniperUsesLeft, 2);
    assert.deepEqual(hero.intel, []);
    assert.equal(hero.hand.length, 3);
    assert.ok(!hero.usedRoundBurn);
    assert.equal(g.discard.filter(id => id === blacks[0]).length, 1);
    beginEffect(g, g.receiveIntel(hero, blacks[1], sender));
    choose(g, mask, 'pass');
    choose(g, hero, 'yes');
    assert.equal(hero.usedRoundBurn, '英雄');
    assert.deepEqual(hero.intel, []);
});

test('v42 BOT 狙擊 weighs mixed true intel, wild black and the recipient’s likely camp', () => {
    for (const [hero, seat, held, color, decision] of [
        ['線報員', 2, ['紅', '藍'], '紅', 'skill/狙擊'],
        ['偽造師', 2, ['藍', '黑'], '黑', 'skill/狙擊'],
        ['線報員', 0, ['紅', '藍'], '紅', 'pass'],
        ['貝雷帽', 2, ['紅', '紅'], '紅', 'pass'],
        ['老金', 4, ['藍', '藍'], '藍', 'pass'],
        ['貝雷帽', 2, [], '藍', 'pass']
    ]) {
        const g = factionTable(42, '老槍', '閃靈', '老鬼', '大美女', '六姐');
        const target = g.players[seat], sniper = g.players[1];
        g.assignHero(target, hero);
        g.turn = 3;
        const used = new Set(), card = color => findCard(c => c.color === color, used, D.cards);
        target.intel = held.map(card);
        beginEffect(g, g.receiveIntel(target, card(color)));
        assert.equal(g.bot().key, decision);
        choose(g, sniper, 'pass');
        const wins = target.role !== '打醬油' && g.winningProgress(target, target.role) >= g.victoryThreshold(target);
        assert.equal(g.winner, wins ? target.role : null);
    }
});

test('v42 replay restores an off-turn 狙擊 at the card choice and after the burn', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 6, 42), sniper = g.players[0];
    assert.ok(g.move(0, { hero: '閃靈' }));
    while (!(g.phase === '結算' && g.prompt?.options.some(o => o.skill === '狙擊'))) {
        assert.ok(g.prompt && g.actions.length < 200);
        choose(g, g.players[g.prompt.seat], g.bot().key);
    }
    assert.notEqual(g.turn, sniper.i);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, g.prompt.options.find(o => o.target != null).target);
    const replay = Match.replay(g.record()), card = g.prompt.options.find(o => o.card != null).card;
    assert.deepEqual(replay.view(0), g.view(0));
    choose(g, sniper, card);
    choose(replay, replay.players[0], card);
    assert.equal(sniper.sniperUsesLeft, 1);
    assert.deepEqual(replay.view(0), g.view(0));
});

test('v41 愛情 can draw for self or another seat with no black intel, and replays from the target prompt', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const draw = 'skill/愛情/摸牌';
    for (const targetSeat of [0, 1]) {
        const g = new Match(seats, 11, 41), beauty = g.players[0], target = g.players[targetSeat];
        assert.ok(g.move(beauty.i, { hero: '大美女' }));
        assert.ok(g.players.every(p => !p.intel.length));
        assert.ok(!g.prompt.options.some(o => o.key === 'skill/愛情'));
        choose(g, beauty, draw);
        assert.deepEqual(g.prompt.options.filter(o => o.target != null).map(o => o.target), g.players.map(p => p.i));
        choose(g, beauty, 'cancel');
        assert.ok(!beauty.usedTurn.愛情);
        choose(g, beauty, draw);
        const replay = Match.replay(g.record());
        const before = g.players.map(p => p.hand.slice()), top = g.pile.slice(-2).reverse();
        choose(g, beauty, target.i);
        choose(replay, replay.players[0], target.i);
        assert.deepEqual(g.players.map(p => p.hand), before.map((hand, i) => i === targetSeat ? [...hand, ...top] : hand));
        assert.deepEqual(replay.view(0), g.view(0));
        assert.ok(g.view(0).players[0].usedLove);
        assert.ok(!g.prompt.options.some(o => o.skill === '愛情'));
        const use = g.events.find(e => e.skill === '愛情');
        assert.equal(use.target, targetSeat);
        assert.equal(use.drawCount, 2);
        assert.equal(use.card, undefined);
        assert.equal(g.events.find(e => e.kind === 'draw' && e.id > use.id).count, 2);
    }
    const old = new Match(seats, 11, 40);
    assert.ok(old.move(0, { hero: '大美女' }));
    assert.equal(old.move(0, { key: draw }), false);
    assert.doesNotMatch(D.skillsForVersion(40).愛情, /摸兩張/);
});

test('v41 愛情 shares its use between drawing and burning 擊殺 and respects the eight-card hand limit', () => {
    for (const handSize of [7, 8]) {
        const g = factionTable(41, '大美女', '職業殺手', '貝雷帽', '老金');
        const [beauty, , target, dead] = g.players;
        const marker = D.killMarkers[target.i][0];
        target.intel = [marker];
        target.hand = D.cards.slice(0, handSize).map(c => c.id);
        dead.alive = false;
        beginEffect(g, g.runTurn(beauty));
        choose(g, beauty, 'skill/愛情/摸牌');
        assert.equal(g.move(beauty.i, { key: String(dead.i) }), false);
        choose(g, beauty, target.i);
        const draw = g.events.at(-1);
        assert.deepEqual([draw.kind, draw.seat, draw.count], ['draw', target.i, 8 - handSize]);
        assert.equal(target.hand.length, 8);
        assert.deepEqual(target.intel, [marker]);
        assert.equal(g.move(beauty.i, { key: 'skill/愛情' }), false);
        beginEffect(g, g.runTurn(beauty));
        choose(g, beauty, 'skill/愛情');
        choose(g, beauty, target.i);
        assert.deepEqual(target.intel, []);
        assert.equal(target.hand.length, 8);
        assert.equal(g.move(beauty.i, { key: 'skill/愛情/摸牌' }), false);
    }
});

test('v41 BOT 愛情 compares a teammate’s black danger with the number of cards a recipient can use', () => {
    for (const urgent of [true, false]) {
        const g = factionTable(41, '老金', '大美女', '貝雷帽', '職業殺手');
        const [ally, beauty, rival] = g.players;
        g.publicClues.forEach((clue, i) => { if (i !== ally.i && i !== rival.i) clue.confirmed = null; });
        assert.ok(g.roleProbs(null)[beauty.i].打醬油 > 0);
        const directs = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
        beauty.hand = directs.slice(0, 5);
        g.pile = directs.slice(5);
        g.players[5].hand = D.cards.filter(c => c.name === '試探').slice(0, 5).map(c => c.id);
        ally.intel = [D.killMarkers[ally.i][0]];
        if (urgent) ally.intel.push(D.blackMarkers[ally.i][0]);
        rival.intel = D.killMarkers[rival.i].slice(0, 2);
        beginEffect(g, g.runTurn(beauty));
        assert.equal(beauty.hand.length, 8);
        assert.equal(g.bot().key, urgent ? 'skill/愛情' : 'skill/愛情/摸牌');
        choose(g, beauty, g.bot().key);
        assert.equal(g.bot().key, String(ally.i));
        choose(g, beauty, g.bot().key);
        if (urgent) {
            assert.equal(g.bot().key, String(D.killMarkers[ally.i][0]));
            choose(g, beauty, g.bot().key);
            assert.deepEqual(ally.intel, [D.blackMarkers[ally.i][0]]);
        } else {
            assert.equal(ally.hand.length, 2);
            assert.deepEqual(ally.intel, [D.killMarkers[ally.i][0]]);
        }
        assert.equal(g.intelCount(rival, '黑'), 2);
        assert.equal(g.roleProbs(null)[beauty.i][ally.role], 1);
    }
});

test('v41 an independent beauty draws her last available card before sending and keeps the skill when only rivals have space', () => {
    const g = factionTable(41, '老槍', '老鬼', '貝雷帽', '老金', '大美女');
    const beauty = g.players[4];
    const directs = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    beauty.hand = directs.slice(0, 4);
    g.pile = directs.slice(4);
    beginEffect(g, g.runTurn(beauty));
    assert.equal(beauty.hand.length, 7);
    assert.equal(g.bot().key, 'skill/愛情/摸牌');
    choose(g, beauty, g.bot().key);
    assert.equal(g.bot().key, String(beauty.i));
    choose(g, beauty, g.bot().key);
    assert.equal(beauty.hand.length, 8);
    beginEffect(g, g.runTurn(beauty));
    assert.equal(g.prompt.options.find(o => o.key === 'skill/愛情/摸牌').score, -Infinity);
    assert.match(g.bot().key, /^send\//);
});

test('v39 閃靈 saves shots in a quiet contest and spends one to break an opponent’s pair', () => {
    const g = factionTable(39, '老槍', '閃靈', '老鬼', '大美女', '六姐');
    const [ally, sniper, rival, , neutral] = g.players;
    const used = new Set(), card = rule => findCard(rule, used, D.cards);
    const blue = () => card(c => c.color === '藍');
    ally.intel = [blue(), card(c => c.color === '黑')];
    rival.intel = [blue()];
    neutral.intel = [blue()];
    g.turn = sniper.i;
    const sent = card(c => c.name === '直達情報' && c.color === '紅');
    sniper.hand = [sent];
    assert.equal(g.sniperOption(sniper).score, -Infinity);
    beginEffect(g, g.transmitIntel(sniper, sent, ally.i));
    choose(g, ally, 'accept');
    assert.equal(g.prompt.seat, sniper.i);
    assert.ok(g.prompt.options.some(o => o.key === 'skill/狙擊'));
    assert.equal(g.bot().key, 'pass');
    choose(g, sniper, 'pass');
    assert.equal(sniper.sniperUsesLeft, 3);
    assert.ok(ally.intel.includes(sent));

    rival.intel.push(blue());
    const scores = [3, 2, 1].map(left => {
        sniper.sniperUsesLeft = left;
        return g.sniperOption(sniper).score;
    });
    assert.ok(scores[0] > scores[1] && scores[1] > scores[2] && scores[2] > 0);
    sniper.sniperUsesLeft = 3;
    beginEffect(g, g.playSniper(sniper));
    assert.equal(g.bot().key, String(rival.i));
    choose(g, sniper, rival.i);
    choose(g, sniper, g.bot().key);
    assert.equal(g.intelCount(rival, '藍'), 1);
    assert.equal(sniper.sniperUsesLeft, 2);
    assert.equal(g.sniperOption(sniper).score, -Infinity);
});

test('v39 閃靈 can spend the last shot to save a teammate from a visible third black', () => {
    const g = factionTable(39, '老槍', '閃靈', '老鬼');
    const [ally, sniper, sender] = g.players;
    ally.intel = [D.blackMarkers[ally.i][0], D.killMarkers[ally.i][0]];
    g.turn = sniper.i;
    sniper.sniperUsesLeft = 1;
    g.transit = { holder: ally.i, sender: sender.i, cardId: findCard(c => c.color === '黑'), knownTo: [sender.i], faceUp: false };
    assert.ok(g.sniperOption(sniper).score < 0);
    g.transit.faceUp = true;
    assert.ok(g.sniperOption(sniper).score > 0);
    assert.equal(g.sniperCardBurnScore(sniper, ally, ally.intel[1]), -Infinity);
});

test('v39 a probed BOT learns from its own draw or discard and keeps the deduction private', () => {
    const lineup = ['老槍', '閃靈', '致命香水', '老金', '貝雷帽', '大美女', '禮服蒙面人', '怪盜九九'];
    for (const [actorSeat, targetSeat, handSize, feedback] of [
        [0, 1, 1, 'draw'], [2, 1, 1, 'discard'], [4, 1, 1, 'discard'],
        [2, 4, 1, null], [0, 1, 8, null], [2, 1, 0, null], [1, 0, 1, null]
    ]) {
        const g = factionTable(39, ...lineup);
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        const actor = g.players[actorSeat], target = g.players[targetSeat], spectator = g.players[5];
        const prior = g.roleProbs(spectator)[actor.i];
        const deck = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
        target.hand = deck.slice(0, handSize);
        g.pile = deck.slice(handSize);
        const count = feedback === 'draw' ? 3 : 1;
        const probes = D.cards.filter(c => c.name === '試探').slice(0, count).map(c => c.id);
        actor.hand = probes.slice();
        for (const id of probes) {
            beginEffect(g, g.useFunctionCard(actor, id, g.resolveProbe(actor, id, target)));
            if (g.prompt) choose(g, target, target.hand[0]);
            assert.equal(g.prompt, null);
        }
        assert.equal(g.knownRoleOf(actor, target), target.role);
        const reverse = target.probeResults.get(actor.i);
        if (feedback === 'draw') {
            assert.equal(reverse.history.length, 3);
            assert.equal(g.roleProbs(target)[actor.i][target.role], 1);
            actor.intel = D.cards.filter(c => c.color === '藍').slice(0, 2).map(c => c.id);
            g.turn = target.i;
            assert.equal(g.sniperOption(target).score, -Infinity);
        } else if (feedback === 'discard') {
            assert.equal(reverse.role, null);
            assert.deepEqual(reverse.excluded, [target.role]);
            const odds = g.roleProbs(target)[actor.i];
            assert.equal(odds[target.role], 0);
            assert.ok(odds.軍情處 > 0 && odds.打醬油 > 0);
        } else {
            assert.equal(reverse, undefined);
        }
        assert.ok(!g.observedProbes[target.i].has(actor.i));
        assert.deepEqual(g.roleProbs(spectator)[actor.i], prior);
        assert.equal(g.view(spectator.i).players[actor.i].probeResult, undefined);
        assert.ok(g.view(target.i).events.filter(e => e.kind === 'probe').every(e => e.text === '對' + target.hero + '的【試探】已結算'));
    }
});

test('v39 public predictions model both possible probe outcomes without revealing which one happened', () => {
    const policy = require('../games/assets/fengsheng-policy.js');
    const readings = [true, false].map(allied => {
        const g = factionTable(39, '大美女', '閃靈', '老槍', '致命香水', '黑玫瑰', '貝雷帽', '老金', '小馬哥');
        const [, target, actor, , , other] = g.players;
        if (allied) {
            [actor.role, other.role] = [other.role, actor.role];
            for (const p of [actor, other]) p.camp = D.camps[p.role];
        }
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        const probe = findCard(c => c.name === '試探');
        actor.hand = [probe];
        target.hand = [findCard(c => c.color === '黑' && c.name === '直達情報')];
        beginEffect(g, g.useFunctionCard(actor, probe, g.resolveProbe(actor, probe, target)));
        if (!allied) choose(g, target, target.hand[0]);
        assert.equal(target.probeResults.get(actor.i).role, allied ? target.role : null);
        const { rows } = policy.measure(g, target, [actor], model => {
            const clue = model.probeResults?.get(actor.i);
            return [Number(clue?.role === model.role), Number(!!clue?.excluded?.includes(model.role))];
        });
        assert.deepEqual(rows.map(row => row.seat), [target.i]);
        const chances = rows[0].byRole;
        for (const camp of [0, 1]) assert.ok(chances[camp].every(p => p > 0 && p < 1));
        assert.deepEqual(chances[2], [0, 0]);
        return chances;
    });
    assert.deepEqual(readings[0], readings[1]);
});

test('v39 the opening BOT 擊殺 can pass and uses private or public evidence among eligible BOTs', () => {
    for (const evidence of ['none', 'ineligible', 'private', 'public']) {
        const g = factionTable(39, '貝雷帽', '職業殺手', '老槍', '大美女', '老金');
        const [human, killer, rival, humanRival, neutral, ally] = g.players;
        g.roundNo = 1;
        humanRival.ai = false;
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        if (evidence === 'ineligible') {
            g.publicClues[humanRival.i].confirmed = humanRival.role;
            g.publicClues[neutral.i].confirmed = neutral.role;
            g.publicClues[ally.i].confirmed = ally.role;
            humanRival.intel = [D.blackMarkers[humanRival.i][0], D.blackMarkers[humanRival.i][1]];
            ally.intel = [D.blackMarkers[ally.i][0]];
            g.players.filter(p => p.ai && p !== killer && p !== ally && p !== neutral).forEach(p => { p.alive = false; });
        }
        if (evidence === 'private') killer.probeResults.set(rival.i, { role: rival.role });
        if (evidence === 'public') g.publicClues[rival.i].confirmed = rival.role;
        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        for (const p of [human, humanRival, killer]) {
            assert.ok(!g.prompt.options.some(o => o.target === p.i));
            assert.equal(g.move(killer.i, { key: String(p.i) }), false);
        }
        const attacks = evidence === 'private' || evidence === 'public';
        assert.equal(g.bot().key, attacks ? String(rival.i) : 'pass');
        choose(g, killer, g.bot().key);
        assert.deepEqual(rival.intel, attacks ? [D.killMarkers[rival.i][0]] : []);
        assert.equal(g.events.some(e => e.skill === '擊殺'), attacks);
    }
});

test('v38 密令 forces receipt and protects ordinary and 亮劍 intel through successive intercepts', () => {
    for (const conversion of [null, '亮劍']) {
        const g = factionTable(38, '刀鋒', '老槍', '老鬼', '大美女');
        const [blade, holder, first, second] = g.players;
        g.publicClues[blade.i].confirmed = null;
        const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(38));
        const sent = card(c => c.name === (conversion ? '試探' : '直達情報') && c.color === '黑');
        const face = g.sendFace(blade, sent, conversion).id;
        blade.hand = [sent];
        const intercepts = [first, second].map(p => {
            p.hand = ['截獲', '調包', '調虎離山'].map(name => card(c => c.name === name));
            return p.hand[0];
        });
        beginEffect(g, g.transmitIntel(blade, sent, holder.i, conversion));
        assert.equal(g.prompt.seat, blade.i);
        assert.deepEqual(g.view(holder.i).options, []);
        assert.equal(g.view(holder.i).prompt, '');
        assert.deepEqual(blade.hand, [sent]);
        choose(g, blade, 'seal');
        assert.ok(!g.events.some(e => e.kind === 'acceptIntent' || e.kind === 'reject'));
        assert.match(g.events.find(e => e.kind === 'MustAccept').text, /接到【密令】，不能拒收/);
        assert.equal(g.move(holder.i, { key: 'reject' }), false);
        for (const [i, p] of [first, second].entries()) {
            const v = g.view(p.i), tr = v.transit;
            assert.ok(tr.interceptOnly && tr.protectedFromSwap && tr.forced);
            assert.equal(tr.holder, i === 0 ? holder.i : first.i);
            assert.equal(tr.cardId, null);
            assert.equal(tr.publicColor, undefined);
            assert.equal(tr.nextOnReject, undefined);
            assert.equal(g.view(blade.i).transit.cardId, face);
            assert.deepEqual(v.options.map(o => o.key), ['intercept/' + intercepts[i], 'pass']);
            for (const action of ['調包', '調虎離山']) assert.match(D.contestRestriction(action, tr, p.i, false), /密令/);
            assert.equal(g.move(p.i, { key: 'swap/' + p.hand[1] }), false);
            assert.equal(g.move(p.i, { key: 'lure/' + p.hand[2] + '/' + tr.holder }), false);
            g.swapIntel(p, p.hand[1], g.transit).next();
            choose(g, p, 'intercept/' + intercepts[i]);
        }
        assert.deepEqual(second.intel, [face]);
        assert.deepEqual(holder.intel, []);
        assert.deepEqual(first.intel, []);
        assert.ok([first, second].every(p => p.hand.length === 2));
        assert.equal(g.lockedSeats.size, 0);
        assert.equal(g.publicClues[blade.i].confirmed, conversion ? blade.role : null);
    }
});

test('v38 密令 only awards the third true intel to the final recipient after the intercept window', () => {
    for (const intercepted of [false, true]) {
        const g = factionTable(38, '刀鋒', '老槍', '大美女');
        const [blade, ally, rival] = g.players;
        const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(38));
        const sent = card(c => c.name === '直達情報' && c.color === '紅');
        const intercept = card(c => c.name === '截獲');
        const prior = [card(c => c.color === '紅'), card(c => c.color === '紅')];
        ally.intel = prior.slice();
        blade.hand = [sent];
        rival.hand = [intercept];
        beginEffect(g, g.transmitIntel(blade, sent, ally.i));
        choose(g, blade, 'seal');
        assert.ok(!g.winner);
        assert.deepEqual(ally.intel, prior);
        choose(g, rival, intercepted ? 'intercept/' + intercept : 'pass');
        assert.deepEqual(ally.intel, intercepted ? prior : [...prior, sent]);
        assert.deepEqual(rival.intel, intercepted ? [sent] : []);
        assert.equal(g.winner, intercepted ? null : ally.role);
    }
});

test('v38 密令 can be declined on each direct and never applies to another sender or a ring', () => {
    const g = factionTable(38, '刀鋒', '老槍', '大美女');
    const [blade, holder, other] = g.players;
    const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(38));
    const direct = () => card(c => c.name === '直達情報' && c.color === '紅');
    const first = direct(), printed = direct(), converted = card(c => c.name === '退回');
    const ring = card(c => c.delivery === '文本');
    blade.hand = [first, printed, converted, ring];
    beginEffect(g, g.transmitIntel(blade, first, holder.i));
    choose(g, blade, 'seal');
    assert.deepEqual(holder.intel, [first]);
    assert.equal(g.lockedSeats.size, 0);
    other.hand = ['調包', '調虎離山'].map(name => card(c => c.name === name));
    for (const [id, skill] of [[printed, null], [converted, '亮劍']]) {
        beginEffect(g, g.transmitIntel(blade, id, holder.i, skill));
        choose(g, blade, 'unlocked');
        assert.ok(g.view(holder.i).options.some(o => o.key === 'reject'));
        choose(g, holder, 'accept');
        const keys = g.view(other.i).options.map(o => o.key);
        assert.equal(keys.some(k => k.startsWith('swap/')), !skill);
        assert.ok(keys.some(k => k.startsWith('lure/')));
        choose(g, other, 'pass');
    }
    // Use a fresh position so an earlier third red intel cannot end the ring scenario.
    for (const ringSend of [true, false]) {
        const fresh = factionTable(38, '刀鋒', '老槍', '大美女');
        const sender = fresh.players[ringSend ? 0 : 1], target = fresh.players[2];
        sender.hand = [ringSend ? ring : first];
        beginEffect(fresh, fresh.transmitIntel(sender, sender.hand[0], ringSend ? null : target.i));
        assert.ok(fresh.prompt.options.some(o => o.key === 'reject'));
        assert.ok(!fresh.transit.interceptOnly);
    }
});

test('v38 BOT seals lethal black but keeps a winning return possible on its own color', () => {
    for (const color of ['黑', '紅']) {
        const g = factionTable(38, '刀鋒', '老槍', '老鬼');
        const [blade, , rival] = g.players;
        const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(38));
        const sent = card(c => c.name === '直達情報' && c.color === color);
        (color === '黑' ? rival : blade).intel = [card(c => c.color === color), card(c => c.color === color)];
        blade.hand = [sent];
        beginEffect(g, g.transmitIntel(blade, sent, rival.i));
        const best = g.bot().key;
        assert.equal(best, color === '黑' ? 'seal' : 'unlocked');
        assert.equal(g.directSendTargetScore(blade, rival, sent, new Map()), g.prompt.options.find(o => o.key === best).score);
    }
});

test('the v38 send, target and lock choices cancel and replay from seed, while v37 keeps its original direct', () => {
    for (const version of [37, 38]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 11, version), blade = g.players[0];
        assert.ok(g.move(0, { hero: '刀鋒' }));
        const send = g.prompt.options.find(o => o.mode === 'send' && o.delivery === '直達' && !o.skill);
        const target = g.players[1];
        const sendToTarget = () => { choose(g, blade, send.key); choose(g, blade, target.i); };
        const hand = blade.hand.slice();
        sendToTarget();
        if (version === 38) {
            assert.deepEqual(g.playerSkills(blade), ['亮劍', '密令']);
            assert.match(g.prompt.text, /密令/);
            assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
            choose(g, blade, 'cancel');
            assert.ok(g.prompt.options.some(o => o.key === send.key));
            assert.deepEqual(blade.hand, hand);
            assert.equal(g.events.filter(e => e.kind === 'transmit').length, 0);
            sendToTarget();
            choose(g, blade, 'seal');
            assert.ok(g.events.some(e => e.kind === 'transmit' && e.interceptOnly));
        } else {
            assert.deepEqual(g.playerSkills(blade), ['亮劍']);
            assert.ok(g.view(target.i).options.some(o => o.key === 'reject'));
        }
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.view(target.i), g.view(target.i));
    }
});

test('v37 leaves a blind direct with the rival who intercepted 九九’s send to 小馬哥', () => {
    let blindScores;
    for (const color of ['黑', '紅']) {
        const g = factionTable(37, '怪盜九九', '小馬哥', '刀鋒', '老鬼', '老金', '閃靈');
        const [sender, ally, rival, , , defender] = g.players;
        const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(37));
        const sent = card(c => c.name === '直達情報' && c.color === color);
        const first = card(c => c.name === '截獲'), second = card(c => c.name === '截獲');
        sender.hand = [sent];
        rival.hand = [first];
        rival.intel = [card(c => c.color === '黑'), card(c => c.color === '藍')];
        defender.hand = [second];
        defender.intel = [card(c => c.color === '紅')];
        beginEffect(g, g.transmitIntel(sender, sent, ally.i));
        choose(g, sender, 'pass');
        choose(g, ally, 'accept');
        choose(g, rival, 'intercept/' + first);
        assert.equal(g.prompt.seat, defender.i);
        assert.equal(g.transitColor(g.transit, defender.i), null);
        const scores = g.prompt.options.map(o => [o.key, o.score]);
        if (blindScores) assert.deepEqual(scores, blindScores);
        blindScores = scores;
        assert.equal(g.bot().key, 'pass');
        choose(g, defender, g.bot().key);
        assert.ok(rival.intel.includes(sent));
        assert.deepEqual(defender.hand, [second]);
    }
});

test('v37 saves its last 截獲 or 調虎離山 on a routine text and uses it against the rival’s third intel', () => {
    for (const action of ['截獲', '調虎離山']) {
        const g = factionTable(37, '老鬼', '老槍', '刀鋒', '情報處長');
        const [defender, sender, rival, next] = g.players;
        const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(37));
        const defense = card(c => c.name === action);
        const ordinary = card(c => c.delivery === '文本' && c.color === '紅');
        const winning = card(c => c.delivery === '文本' && c.color === '藍');
        sender.hand = [ordinary];
        defender.hand = [defense];

        beginEffect(g, g.transmitIntel(sender, ordinary));
        choose(g, rival, 'accept');
        assert.equal(g.prompt.seat, defender.i);
        assert.equal(g.bot().key, 'pass');
        choose(g, defender, g.bot().key);
        assert.deepEqual(defender.hand, [defense]);
        assert.ok(rival.intel.includes(ordinary));

        rival.intel.push(card(c => c.color === '藍'), card(c => c.color === '藍'));
        sender.hand.push(winning);
        beginEffect(g, g.transmitIntel(sender, winning));
        choose(g, rival, 'accept');
        assert.equal(g.prompt.seat, defender.i);
        const expected = action === '截獲' ? 'intercept/' + defense : 'lure/' + defense + '/' + rival.i;
        assert.equal(g.bot().key, expected);
        choose(g, defender, g.bot().key);
        if (action === '調虎離山') choose(g, next, 'accept');
        assert.ok((action === '截獲' ? defender : next).intel.includes(winning));
        assert.equal(g.intelCount(rival, '藍'), 2);
        assert.equal(g.winner, null);
    }
});

test('v37 intercepts a potentially winning hidden send even at two black, but never lures it to a second winning rival', () => {
    for (const delivery of ['直達', '密電', '文本']) {
        let blindScores;
        for (const color of (delivery === '文本' ? ['藍'] : ['黑', '藍'])) {
            const g = factionTable(37, '六姐', '老鬼', '老槍', '刀鋒', '貝雷帽', '情報處長');
            const [, , sender, rival, , defender] = g.players;
            const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(37));
            const sent = card(c => c.delivery === delivery && c.color === color && !c.locksOnSend);
            const intercept = card(c => c.name === '截獲'), lure = card(c => c.name === '調虎離山');
            for (const q of [sender, rival]) q.intel = [card(c => c.color === '藍'), card(c => c.color === '藍')];
            defender.intel = [card(c => c.color === '黑'), card(c => c.color === '黑')];
            defender.hand = [intercept, lure];
            sender.hand = [sent];
            // On the ring, all seats after this claimant have already been skipped.
            if (delivery !== '直達') for (const p of g.players) if (p !== sender && p !== rival) g.luredSeats.add(p.i);
            beginEffect(g, g.transmitIntel(sender, sent, delivery === '直達' ? rival.i : null));
            choose(g, rival, 'accept');
            assert.equal(g.prompt.seat, defender.i);
            const opts = g.prompt.options, scores = opts.map(o => [o.key, o.score]);
            if (blindScores) assert.deepEqual(scores, blindScores);
            blindScores = scores;
            assert.ok(opts.find(o => o.key.startsWith('lure/')).score < 0);
            assert.equal(g.bot().key, 'intercept/' + intercept);
            choose(g, defender, g.bot().key);
            assert.ok(g.events.some(e => e.kind === 'intel' && e.seat === defender.i && e.card === sent));
            assert.equal(g.winner, null);
        }
    }
});

test('v37 counter-intercepts for an enemy’s winning third or an ally’s lethal black, and lets an ally win', () => {
    for (const situation of ['rival wins', 'ally dies', 'ally wins']) {
        const g = factionTable(37, '貝雷帽', '老槍', '刀鋒', '六姐', '情報處長', '閃靈');
        const [sender, ally, rival, , , defender] = g.players;
        const claimant = situation === 'rival wins' ? rival : ally;
        const address = claimant === rival ? ally : rival;
        const color = situation === 'ally dies' ? '黑' : D.campColors[claimant.role];
        const used = new Set(), card = rule => findCard(rule, used, D.cardsForVersion(37));
        const first = card(c => c.name === '截獲'), second = card(c => c.name === '截獲');
        const skill = situation === 'ally dies' ? '換日' : null;
        const sent = card(c => c.delivery === (skill ? '文本' : '直達') && c.color === color && !c.locksOnSend);
        claimant.hand = [first];
        claimant.intel = [card(c => c.color === color), card(c => c.color === color)];
        defender.hand = [second];
        sender.hand = [sent];
        beginEffect(g, g.transmitIntel(sender, sent, address.i, skill));
        choose(g, address, 'accept');
        if (g.prompt.seat === defender.i) choose(g, defender, 'pass');
        choose(g, claimant, 'intercept/' + first);
        assert.equal(g.prompt.seat, defender.i);
        assert.equal(g.transitColor(g.transit, defender.i), skill ? '黑' : null);
        assert.equal(g.bot().key, situation === 'ally wins' ? 'pass' : 'intercept/' + second);
        choose(g, defender, g.bot().key);
        assert.ok((situation === 'ally wins' ? ally : defender).intel.includes(sent));
        assert.ok(ally.alive);
        assert.equal(g.winner, situation === 'ally wins' ? ally.role : null);
    }
});

test('v36 draws and transfers use the eighth slot and preserve the source when full', () => {
    const g = skillTable(36, '老槍'), [player, other] = g.players;
    g.draw(player, 6);
    const hand = player.hand.slice();
    assert.equal(g.drawableCount(player, 3), 2);
    assert.equal(g.draw(player, 3).length, 2);
    assert.equal(player.hand.length, 8);
    assert.match(g.events.at(-1).text, /摸了 2 張牌（手牌已滿八張）/);
    const stock = g.pile.slice();
    assert.deepEqual(g.draw(player, 1), []);
    assert.deepEqual(g.pile, stock);
    g.draw(other, 2);
    other.intel.push(other.hand.pop());
    for (const source of [other.hand, other.intel]) {
        const before = source.slice();
        assert.equal(g.moveToHand(player, source, before[0]), false);
        assert.deepEqual(source, before);
        assert.ok(g.discardHandCard(player, hand.shift()));
        assert.ok(g.moveToHand(player, source, before[0]));
        assert.equal(player.hand.length, 8);
        assert.ok(!source.includes(before[0]));
    }
});

test('v36 棄卒保帥 and 悼亡 refill to eight while v35 refills to six', () => {
    for (const [version, limit, label] of [[35, 6, '六張'], [36, 8, '八張']]) {
        const g = skillTable(version, '老金', '致命香水', '黑玫瑰', '禮服蒙面人', '職業殺手');
        const [jin, perfume, victim, mask, killer] = g.players;
        const direct = findCard(c => c.name === '直達情報'), swap = findCard(c => c.name === '調包');
        jin.hand = [direct];
        perfume.hand = [swap];
        g.draw(mask, 2);
        beginEffect(g, g.transmitIntel(jin, direct, victim.i));
        choose(g, victim, 'accept');
        choose(g, perfume, 'swap/' + swap);
        assert.equal(jin.hand.length, limit);
        victim.intel = D.cards.filter(c => c.color === '黑').slice(0, 2).map(c => c.id);
        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        choose(g, killer, victim.i);
        assert.equal(victim.alive, false);
        assert.equal(mask.hand.length, limit);
        assert.equal(g.events.findLast(e => e.kind === 'draw' && e.seat === mask.i).count, limit - 2);
        for (const skill of ['棄卒保帥', '悼亡']) assert.ok(D.skillsForVersion(version)[skill].endsWith('補至' + label + '。'));
    }
});

test('v35 攻守兼備 draws on each successful interference with either sender, including the owner’s turn', () => {
    for (const version of [34, 35]) {
        const g = skillTable(version, '致命香水', '黑玫瑰');
        const [perfume, holder] = g.players;
        const direct = findCard(c => c.name === '直達情報');
        const swap = findCard(c => c.name === '調包');
        const lure = findCard(c => c.name === '調虎離山');
        g.turn = perfume.i;
        perfume.hand = [direct, lure, swap];
        beginEffect(g, g.transmitIntel(perfume, direct, holder.i));
        choose(g, holder, 'accept');
        assert.equal(g.interferenceDrawValue(perfume, g.transit, '調包'), version === 35 ? 6 : 0);
        choose(g, perfume, 'lure/' + lure + '/' + holder.i);
        choose(g, perfume, 'swap/' + swap);
        const draws = g.events.filter(e => e.kind === 'draw' && e.seat === perfume.i).map(e => e.count);
        assert.deepEqual(draws, version === 35 ? [2, 2] : []);
        assert.deepEqual(perfume.intel, [swap]);
    }
    const g = skillTable(35, '老金', '致命香水', '黑玫瑰');
    const [sender, perfume, holder] = g.players;
    const direct = findCard(c => c.name === '直達情報'), swap = findCard(c => c.name === '調包');
    g.turn = sender.i; sender.hand = [direct]; perfume.hand = [swap];
    beginEffect(g, g.transmitIntel(sender, direct, holder.i));
    choose(g, holder, 'accept');
    choose(g, perfume, 'swap/' + swap);
    assert.equal(perfume.hand.length, 2);
    assert.equal(sender.hand.length, 6);
    assert.deepEqual(g.events.filter(e => e.kind === 'skill').map(e => e.skill), ['攻守兼備', '棄卒保帥']);
});

test('v35 捷報 wins on the third true intel, with mixed colors, matching previews and BOT threat estimates', () => {
    for (const colors of [['紅', '藍', '紅'], ['藍', '藍', '藍'], ['紅', '紅', '紅']]) {
        const g = factionTable(35, '線報員', '老鬼', '職業殺手');
        const [courier, ally, enemy] = g.players, used = new Set();
        const card = color => findCard(c => c.color === color, used, D.cards);
        courier.intel = [card('黑'), card(colors[0])];
        assert.equal(g.receiptCount(courier, colors[1], courier.i).consequence, '');
        assert.ok(!g.rivalCollectors(enemy).includes(courier));
        beginEffect(g, g.receiveIntel(courier, card(colors[1]), enemy));
        assert.equal(g.winner, null);
        assert.equal(g.intelCount(courier, '黑'), 1);
        assert.ok(g.rivalCollectors(enemy).includes(courier));
        assert.equal(g.blockerProgress(courier), 2);
        assert.ok(g.settledIntelValue(enemy, courier, colors[2]) <= -1000);
        assert.ok(g.settledIntelValue(ally, courier, colors[2]) >= 1000);
        assert.match(g.receiptCount(courier, colors[2], courier.i).consequence, /獲勝/);
        beginEffect(g, g.receiveIntel(courier, card(colors[2]), enemy));
        assert.equal(g.winner, courier.role);
        assert.match(g.winReason, /3 張真情報/);
    }
    assert.match(D.skillsForVersion(34).捷報, /兩張/);
    assert.match(D.skillsForVersion(35).捷報, /三張/);
});

test('v35 draft faction display is private to the opt-in seat and replays without changing BOT choices', () => {
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: i >= 2 }));
    const g = new Match(seats, 37, 35), hidden = new Match(seats, 37, 35);
    const visible = (game, seat) => game.view(seat).players.filter(p => p.role).length;
    assert.equal(visible(g, 0), 1);
    assert.equal(new Match(seats, 37, 34).move(0, { showAllFactions: true }), false);
    assert.equal(g.move(1, { showAllFactions: true }), false);
    for (const show of [true, false, true]) {
        assert.ok(g.move(0, { showAllFactions: show }));
        assert.equal(visible(g, 0), show ? 8 : 1);
        assert.equal(visible(g, 1), 1);
        assert.equal(g.draftSeat, 0);
    }
    for (const game of [g, hidden]) {
        assert.ok(game.move(0, { hero: '線報員' }));
        assert.ok(game.move(1, { hero: '攝影師' }));
    }
    assert.ok(g.view(0).players.every((p, i) => p.role === g.players[i].role && p.camp === g.players[i].camp));
    assert.ok(g.view(0).players.slice(1).every(p => !('hand' in p)));
    assert.equal(g.move(0, { showAllFactions: false }), false);
    for (let i = 0; i < 25 && g.prompt; i++) {
        assert.equal(g.bot().key, hidden.bot().key);
        for (const game of [g, hidden]) choose(game, game.players[game.prompt.seat], game.bot().key);
    }
    assert.deepEqual(g.events, hidden.events);
    assert.deepEqual(g.view(0).roleProbs, hidden.view(0).roleProbs);
    assert.deepEqual(g.view(1), hidden.view(1));
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
});

test('v35 each exhausted 69-card deck opens a complete independent deck with working 亮劍 and 復寫 faces', () => {
    const seats = botSeats(8); seats[0].ai = false;
    const g = new Match(seats, 81, 35), base = D.cardsForVersion(35).map(c => c.id);
    const held = g.takeFromPile(), field = g.takeFromPile();
    g.players[0].hand = [held];
    g.players[1].intel = [field];
    const copy = g.copyCard(field);
    g.players[2].intel = [copy];
    while (g.pile.length > 1) g.discard.push(g.takeFromPile());
    const discarded = g.discard.slice(), last = g.pile[0];
    const drawn = g.draw(g.players[0], 2, true);
    assert.equal(drawn[0], last);
    assert.ok(!base.includes(drawn[1]));
    assert.equal(g.pile.length, 68);
    assert.deepEqual(g.discard, discarded);
    const secondDeck = [drawn[1], ...g.pile];
    assert.deepEqual(secondDeck.map(id => g.cards[id].originalFace).sort((a, b) => a - b), base);
    for (const id of secondDeck.filter(id => ['試探', '退回'].includes(g.cards[id].name))) {
        const owner = g.players[0];
        const face = g.sendFace(owner, id, '亮劍');
        assert.equal(face.printedId, id);
        const mirror = g.copyCard(face.id);
        assert.equal(g.cards[mirror].color, face.color);
        assert.notEqual(g.cards[mirror].printedId, id);
    }
    for (let i = 0; i < 68; i++) g.discard.push(g.takeFromPile());
    assert.equal(g.pile.length, 69);
    const all = [...base, copy, ...secondDeck, ...g.pile];
    assert.equal(new Set(all).size, all.length);
    assert.deepEqual(g.players[1].intel, [field]);
    assert.ok(g.players[0].hand.includes(held) && g.players[2].intel.includes(copy));
    assert.equal(g.events.filter(e => e.kind === 'shuffle').length, 2);
    const rebuilt = D.facesForVersion(35).slice();
    for (const original of g.view(0).intelCopies) D.appendIntelCopy(rebuilt, original);
    assert.deepEqual(rebuilt, g.cards);
    const old = new Match(seats, 81, 34);
    old.pile = [];
    old.discard = [held];
    assert.equal(old.takeFromPile(), held);
    assert.deepEqual(old.discard, []);
    assert.equal(old.takeFromPile(), null);
});

test('v35 真偽莫辨 deals to all eight seats across an empty discard and the last card of a deck', () => {
    const g = skillTable(35, '老槍', '老鬼', '六姐', '閃靈', '刀鋒', '大美女', '情報處長', '老金');
    const last = D.cards.find(c => c.name === '直達情報').id;
    g.pile = [last];
    const used = D.cardsForVersion(35).find(c => c.name === '真偽莫辨').id;
    beginEffect(g, g.resolveZhenwei(g.players[0], used));
    assert.ok(g.players.every(p => p.intel.length === 1));
    const dealt = g.players.map(p => p.intel[0]);
    assert.ok(dealt.includes(last));
    assert.equal(dealt.filter(id => g.cards[id].originalFace != null).length, 7);
    assert.equal(new Set(dealt).size, 8);
    assert.equal(g.pile.length, 62);
    assert.deepEqual(g.discard, []);
});

test('v34 英雄本色 leaves an empty 線報員 alone and still acts when one true intel puts them at match point', () => {
    for (const version of [33, 34]) {
        for (const hasTrueIntel of [false, true]) {
            const g = factionTable(version, '線報員', '老槍', '情報處長', '六姐', '小馬哥');
            const courier = g.players[0], ma = g.players[4];
            g.publicClues.forEach(clue => { clue.confirmed = null; });
            ma.intel = [findCard(c => c.color === '黑', new Set(), D.cards)];
            if (hasTrueIntel) courier.intel = [findCard(c => c.color === '藍', new Set(), D.cards)];
            const odds = g.roleProbs(ma)[courier.i];
            assert.equal(odds.潛伏戰線, odds.軍情處);
            if (version === 34) {
                const ordinaryFirst = g.blockerIntelValue(ma, g.players[1], '紅');
                const incoming = g.blockerIntelValue(ma, courier, '紅');
                if (hasTrueIntel) assert.ok(incoming < -100);
                else assert.equal(incoming, ordinaryFirst);
            }
            beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
            assert.ok(g.prompt.options.some(o => o.key === String(courier.i)));
            const expected = version === 34 && !hasTrueIntel ? 'pass' : String(courier.i);
            assert.equal(g.bot().key, expected);
            choose(g, ma, expected);
            assert.equal(g.intelCount(courier, '黑'), expected === 'pass' ? 0 : 1);
        }
    }
});

test('v34 a faction 小馬哥 needs evidence to single out a seat with no true intel', () => {
    for (const probed of [false, true]) {
        const g = factionTable(34, '線報員', '老槍', '小馬哥');
        const courier = g.players[0], ma = g.players[2];
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        ma.intel = [D.blackMarkers[ma.i][0]];
        if (probed) ma.probeResults.set(courier.i, { role: courier.role });
        beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
        assert.equal(g.bot().key, probed ? String(courier.i) : 'pass');
        assert.ok(g.prompt.options.some(o => o.key === String(courier.i)));
    }
});

test('v34 a lethal black swap weighs an uncertain ally, a verified enemy and an imminent win', () => {
    const blue = findCard(c => c.name === '直達情報' && c.color === '藍', new Set(), D.cards);
    const black = findCard(c => c.name === '直達情報' && c.color === '黑', new Set(), D.cards);
    const swap = findCard(c => c.name === '調包' && c.color === '黑', new Set(), D.cards);
    for (const [version, probed, nearWin, shouldSwap] of [
        [33, false, false, true], [34, false, false, false],
        [34, true, false, true], [34, false, true, true]
    ]) {
        const g = factionTable(version, '線報員', '六姐', '老鬼');
        const courier = g.players[0], ghost = g.players[2];
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        if (probed) ghost.probeResults.set(courier.i, { role: courier.role });
        courier.intel = D.blackMarkers[courier.i].slice(0, 2);
        if (nearWin) courier.intel.push(findCard(c => c.color === '紅', new Set(), D.cards));
        ghost.hand = [swap];
        const tr = { sender: courier.i, holder: courier.i, cardId: blue, knownTo: [courier.i, ghost.i], faceUp: false, delivery: '直達' };
        const odds = g.roleProbs(ghost)[courier.i];
        assert.ok(probed ? odds.潛伏戰線 === 1 : odds.潛伏戰線 > 0.5 && odds.潛伏戰線 < 2 / 3);
        assert.equal(g.swapValue(ghost, tr, swap) > 0, shouldSwap);
        if (!nearWin) {
            tr.knownTo = [courier.i];
            const hiddenScore = g.swapValue(ghost, tr, swap);
            assert.equal(hiddenScore > 0, shouldSwap);
            tr.cardId = black;
            assert.equal(g.swapValue(ghost, tr, swap), hiddenScore);
        }
    }
});

test('v34 調虎離山 leaves a blind direct in place when an unverified sender could die on return', () => {
    for (const version of [33, 34]) {
        const g = factionTable(version, '線報員', '禮服蒙面人', '情報處長');
        const [sender, holder, mover] = g.players;
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        g.publicClues[sender.i].roleEvidence.潛伏戰線 = Math.log(1.25);
        const card = findCard(c => c.delivery === '直達' && c.color === '藍', new Set(), D.cards);
        const lure = findCard(c => c.name === '調虎離山', new Set(), D.cards);
        sender.intel = D.blackMarkers[sender.i].slice(0, 2);
        sender.hand = [card];
        mover.hand = [lure];
        beginEffect(g, g.transmitIntel(sender, card, holder.i));
        choose(g, holder, 'accept');
        assert.equal(g.prompt.seat, mover.i);
        assert.equal(g.transitColor(g.transit, mover.i), null);
        assert.ok(g.roleProbs(mover)[sender.i].潛伏戰線 < 2 / 3);
        const key = g.bot().key;
        assert.equal(key, version === 33 ? 'lure/' + lure + '/' + holder.i : 'pass');
        choose(g, mover, key);
        assert.ok((version === 33 ? sender : holder).intel.includes(card));
    }
});

test('v33 offers four human-only agents with a separate roster and keeps v32 drafts reproducible', () => {
    const names = ['攝影師', '偽造師', '線報員', '千面人'];
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: i >= 4 }));
    const g = new Match(seats, 61, 33);
    const old = new Match(seats, 61, 32);
    assert.deepEqual(D.agents.filter(a => a.pack === '特殊角色').map(a => a.name), names);
    assert.equal(old.available().heroes.length, 16);
    assert.equal(old.move(0, { hero: names[0] }), false);
    for (const [seat, hero] of names.entries()) {
        assert.ok(g.view(seat).draft.heroes.includes(hero));
        assert.equal(g.move(7, { hero }), false);
        assert.ok(g.move(seat, { hero }));
        if (seat < 3) {
            const other = g.view(seat + 1).players[seat];
            assert.equal(other.hero, null);
            assert.equal(other.originalHero, undefined);
            assert.equal(other.counts.己色, undefined);
            assert.deepEqual(other.skills, []);
        }
    }
    assert.deepEqual(g.players.slice(0, 4).map(p => p.hero), names);
    assert.ok(g.players.filter(p => p.ai).every(p => !g.heroes[p.hero].special));
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
});

test('復寫 replaces the area once on the owner’s turn and copies printed cards, 亮劍 faces and protected markers independently', () => {
    const g = factionTable(33, '攝影師', '刀鋒'), [camera, blade, receiver, dead] = g.players;
    const printed = D.cards.find(c => c.name === '試探' && c.color === '黑');
    const face = D.bladeFace(printed.id, '紅');
    const blue = D.cards.find(c => c.color === '藍').id;
    const retired = D.cards.find(c => c.color === '黑' && c.name === '調包').id;
    const sealed = D.killMarkers[blade.i][0];
    blade.intel = [face, blue, sealed];
    camera.intel = [retired];
    camera.hand = [D.cards.find(c => c.name === '直達情報').id];
    dead.alive = false;
    g.turn = blade.i;
    assert.ok(!g.buildPlayOptions(camera).some(o => o.skill === '復寫'));
    const sharedFaces = D.facesForVersion(33);
    beginEffect(g, g.runTurn(camera));
    choose(g, camera, 'skill/復寫');
    assert.ok(!g.prompt.options.some(o => o.target === camera.i || o.target === dead.i));
    choose(g, camera, 'cancel');
    assert.equal(camera.usedOnce.復寫, undefined);
    choose(g, camera, 'skill/復寫');
    choose(g, camera, blade.i);
    assert.deepEqual(camera.intel.map(id => g.cards[id].originalFace), blade.intel);
    assert.ok(camera.intel.every(id => id >= sharedFaces.length));
    assert.ok(g.discard.includes(retired));
    assert.equal(g.view(camera.i).players[camera.i].usedOnce.復寫, true);
    assert.ok(!g.prompt.options.some(o => o.skill === '復寫'));
    assert.ok(!g.removeIntelCard(camera, camera.intel[2], true, '狙擊'));
    assert.ok(g.removeIntelCard(camera, camera.intel[2], true, '愛情'));
    const [transformed, separateBlue] = camera.intel;
    assert.ok(g.moveToHand(receiver, camera.intel, transformed));
    const copy = g.cards[receiver.hand[0]];
    assert.equal(copy.originalFace, printed.id);
    assert.notEqual(copy.id, printed.id);
    assert.equal(g.sendFace(receiver, copy.id, '亮劍').printedId, copy.id);
    assert.ok(g.removeIntelCard(camera, separateBlue));
    assert.ok(g.discard.includes(separateBlue));
    assert.deepEqual(blade.intel, [face, blue, sealed]);
    const restoredFaces = sharedFaces.slice();
    for (const original of g.view(camera.i).intelCopies) D.appendIntelCopy(restoredFaces, original);
    assert.deepEqual(restoredFaces, g.cards);
});

test('復寫 can copy an empty zone or win immediately from a snapshot without firing receipt skills', () => {
    for (const cards of [[], D.cards.filter(c => c.color === '紅').slice(0, 3).map(c => c.id)]) {
        const g = factionTable(33, '攝影師', '譯電員', '六姐'), [camera, , blueSeat] = g.players;
        camera.intel = [D.killMarkers[0][0]];
        blueSeat.intel = cards.slice();
        g.turn = 0;
        beginEffect(g, g.playSpecialSkill(camera, '復寫'));
        choose(g, camera, blueSeat.i);
        assert.equal(camera.intel.length, cards.length);
        assert.deepEqual(blueSeat.intel, cards);
        assert.equal(g.winner, cards.length ? camera.role : null);
        assert.equal(g.events.filter(e => e.kind === 'intel').length, 0);
    }
});

test('以假亂真 counts black toward either faction, including 擊殺, without dying or disclosing the hidden faction', () => {
    for (const [seat, color] of [[0, '紅'], [2, '藍']]) {
        for (const starters of [[color, color], ['黑', '黑']]) {
            const lineup = seat === 0 ? ['偽造師', '六姐', '職業殺手'] : ['六姐', '職業殺手', '偽造師'];
            const g = factionTable(33, ...lineup), owner = g.players[seat], rival = g.players[seat === 0 ? 2 : 0];
            const used = new Set();
            owner.intel = starters.map(tone => findCard(c => c.color === tone, used, D.cards));
            g.publicClues[seat].confirmed = null;
            const before = g.receiptCount(owner, '黑', rival.i, false, D.killMarkers[seat][0]);
            assert.match(before.consequence, starters[0] === '黑' ? /所屬陣營獲勝/ : /若收件人/);
            assert.equal(g.view(rival.i).players[seat].role, null);
            assert.equal(g.intelCount(owner, '黑'), 0);
            assert.deepEqual(g.burnableIntel(owner, '黑', '愛情'), []);
            assert.deepEqual(g.transferableTrueIntel(owner), owner.intel);
            g.publicClues[seat].confirmed = owner.role;
            g._inferCacheKey = '';
            assert.ok(g.attackTargetScore(rival, owner, { kill: true }) < -100);
            beginEffect(g, g.receiveIntel(owner, D.killMarkers[seat][0], rival));
            assert.equal(g.winner, owner.role);
            assert.equal(owner.alive, true);
            assert.ok(!g.events.some(e => e.kind === 'dying' || e.kind === 'death'));
            assert.equal(g.view(seat).players[seat].counts.己色, starters.filter(c => c === '黑').length + 1);
        }
    }
    const g = factionTable(33, '偽造師'), p = g.players[0];
    p.intel = D.cards.filter(c => c.color === '藍').slice(0, 2).map(c => c.id);
    beginEffect(g, g.receiveIntel(p, D.blackMarkers[0][0]));
    assert.equal(g.winner, null);
    assert.equal(g.winningProgress(p, p.role), 1);
});

test('捷報 counts two true intel of any combination for its holder’s faction and ignores black', () => {
    for (const [first, second] of [['紅', '藍'], ['紅', '紅'], ['藍', '藍']]) {
        const g = factionTable(33, '線報員', '老鬼', '職業殺手'), [courier, ally, rival] = g.players;
        const used = new Set();
        const card = color => findCard(c => c.color === color, used, D.cards);
        ally.intel = [card('紅'), card('紅')];
        courier.intel = [card('黑'), card(first)];
        assert.ok(!g.checkVictory());
        assert.ok(g.settledIntelValue(rival, courier, second) <= -1000);
        assert.ok(g.settledIntelValue(ally, courier, second) >= 1000);
        beginEffect(g, g.receiveIntel(courier, card(second), rival));
        assert.equal(g.winner, courier.role);
        assert.match(g.winReason, /2 張真情報/);
    }
});

test('易容 preserves the player’s cards, intel and probes, refreshes the new hero, and runs opening skills on time', () => {
    const g = factionTable(33, '千面人', '老鬼', '閃靈', '職業殺手'), [mask, ghost, sniper, killer] = g.players;
    const held = D.cards.find(c => c.name === '直達情報').id, field = D.killMarkers[0][0];
    mask.hand = [held];
    mask.intel = [field];
    mask.probeResults.set(killer.i, { role: killer.role });
    ghost.usedOnce.鬼手 = true;
    ghost.concealed = false;
    sniper.sniperUsesLeft = 1;
    g.roundNo = 1;
    beginEffect(g, g.runTurn(mask));
    choose(g, mask, 'skill/易容');
    choose(g, mask, 'cancel');
    choose(g, mask, 'skill/易容');
    choose(g, mask, ghost.i);
    assert.deepEqual([mask.hero, mask.female, mask.concealed, mask.role], ['老鬼', true, true, '潛伏戰線']);
    assert.deepEqual(mask.hand, [held]);
    assert.deepEqual(mask.intel, [field]);
    assert.deepEqual(mask.probeResults.get(killer.i), { role: killer.role });
    assert.ok(g.prompt.options.some(o => o.skill === '鬼手'));
    assert.ok(!g.prompt.options.some(o => o.skill === '易容'));
    assert.equal(ghost.usedOnce.鬼手, true);
    assert.deepEqual(g.view(0).players[0].skills, ['易容', '鬼手', '城府']);
    const first = g.events.find(e => e.skill === '易容');
    mask.usedOnce.鬼手 = true;
    for (const target of [sniper, sniper, killer]) {
        g.roundNo++;
        beginEffect(g, g.runTurn(mask));
        choose(g, mask, 'skill/易容');
        choose(g, mask, target.i);
        assert.equal(mask.hero, target.hero);
        assert.ok(!g.hasSkill(mask, '鬼手'));
        assert.deepEqual(mask.usedOnce, {});
        if (target === sniper) {
            assert.equal(mask.sniperUsesLeft, 3);
            mask.sniperUsesLeft = 0;
        }
    }
    assert.equal(sniper.sniperUsesLeft, 1);
    assert.match(g.prompt.text, /【擊殺】/);
    assert.deepEqual(mask.intel, [field]);
    const states = g.view(0).publicSeatHistory[0];
    assert.equal(states.findLast(s => s.id <= first.id).hero, '老鬼');
    assert.equal(states.at(-1).hero, '職業殺手');
});

test('易容 applies a copied victory condition immediately and retains its own next-round ability after copying 復寫', () => {
    const g = factionTable(33, '千面人', '攝影師', '線報員'), [mask, camera, courier] = g.players;
    const used = new Set(), card = tone => findCard(c => c.color === tone, used, D.cards);
    courier.intel = [card('紅')];
    mask.intel = [card('黑')];
    camera.usedOnce.復寫 = true;
    g.roundNo = 1;
    beginEffect(g, g.runTurn(mask));
    choose(g, mask, 'pass');
    choose(g, mask, 'skill/易容');
    choose(g, mask, camera.i);
    choose(g, mask, 'skill/復寫');
    choose(g, mask, courier.i);
    assert.deepEqual(mask.intel.map(id => g.cards[id].originalFace), courier.intel);
    assert.equal(g.view(0).players[0].usedDisguise, true);
    assert.equal(g.canDisguise(mask), false);
    mask.intel.push(card('藍'));
    g.roundNo++;
    g.turn = courier.i;
    assert.ok(!g.canDisguise(mask));
    beginEffect(g, g.runTurn(mask));
    choose(g, mask, 'skill/易容');
    choose(g, mask, courier.i);
    assert.equal(g.winner, mask.role);
    assert.match(g.winReason, /捷報|2 張真情報/);
});

test('復寫 and 易容 remain available at the end of the owner’s turn even with an empty hand', () => {
    for (const [hero, skill] of [['攝影師', '復寫'], ['千面人', '易容']]) {
        const g = factionTable(33, hero, '大美女'), [actor, target] = g.players;
        g.turn = actor.i;
        beginEffect(g, g.endTurnDiscard(actor, 2));
        choose(g, actor, 'skill/' + skill);
        choose(g, actor, target.i);
        assert.equal(g.events.at(-1).skill, skill);
        assert.equal(g.prompt, null);
    }
});

test('a disguised 禮服蒙面人 and the original each resolve 悼亡 from an independent hand', () => {
    const g = factionTable(33, '千面人', '禮服蒙面人', '六姐'), [mimic, mourner, victim] = g.players;
    g.turn = mimic.i;
    beginEffect(g, g.playSpecialSkill(mimic, '易容'));
    choose(g, mimic, mourner.i);
    g.pile = D.cards.slice(0, 16).map(c => c.id);
    beginEffect(g, g.handleDeath(victim));
    assert.deepEqual([mimic.hand.length, mourner.hand.length], [6, 6]);
    assert.deepEqual(g.events.filter(e => e.skill === '悼亡').map(e => e.seat), [mimic.i, mourner.i]);
});

test('a v33 game replays the same copied cards, private hands and disguises from draft to victory', () => {
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: i >= 4 }));
    const g = new Match(seats, 60000, 33);
    ['攝影師', '偽造師', '線報員', '千面人'].forEach((hero, i) => assert.ok(g.move(i, { hero })));
    for (let step = 0; !g.winner && step < 2000; step++) {
        const { seat, text, options } = g.prompt;
        let key;
        if (seat === 0 && options.some(o => o.skill === '復寫') && g.players.some(p => p.i !== seat && p.alive && p.intel.length))
            key = 'skill/復寫';
        else if (seat === 3 && options.some(o => o.skill === '易容')) key = 'skill/易容';
        else if (text.startsWith('【復寫】選擇要複製')) {
            const targets = options.filter(o => o.target != null);
            key = (targets.find(o => g.players[o.target].intel.length) || targets[0]).key;
        }
        else if (text.startsWith('【易容】選擇要化身')) key = options.find(o => o.target === 0).key;
        else key = g.bot().key;
        choose(g, g.players[seat], key);
    }
    assert.ok(g.winner && g.intelCopies.length);
    assert.ok(g.events.some(e => e.skill === '易容'));
    const record = g.record();
    assert.equal(record.players[3].hero, '千面人');
    assert.equal(record.players[3].activeHero, '攝影師');
    const replay = Match.replay(JSON.parse(JSON.stringify(record)));
    for (const seat of [0, 3]) assert.deepEqual(replay.view(seat), g.view(seat));
    assert.deepEqual(replay.cards, g.cards);
});

test('v32 gives all twelve probes the same rule and preserves the v31 faces for replays', () => {
    const rule = '指定一名其他存活角色，私下查看他的陣營（潛伏戰線、軍情處或打醬油）。若他和你同陣營，他摸一張牌；否則他棄一張手牌。';
    const probes = D.cardsForVersion(32).filter(c => c.name === '試探');
    const old = D.cardsForVersion(31).filter(c => c.name === '試探');
    assert.equal(probes.length, 12);
    assert.equal(new Set(old.map(c => c.probeTitle)).size, 4);
    assert.deepEqual(probes.map(c => [c.id, c.color, c.delivery]), old.map(c => [c.id, c.color, c.delivery]));
    for (const c of probes) {
        assert.equal(c.shortRule, rule);
        assert.equal(c.probeTitle, null);
        assert.equal(c.probe, null);
        assert.equal(c, D.facesForVersion(32)[c.id]);
        assert.equal(D.facesForVersion(31)[c.id].probeTitle, D.probeKinds[D.facesForVersion(31)[c.id].probe].title);
        for (const color of ['紅', '藍']) {
            const converted = D.facesForVersion(32)[D.bladeFace(c.id, color)];
            assert.deepEqual([converted.printedId, converted.color, converted.delivery], [c.id, color, '直達']);
            assert.match(converted.shortRule, /亮劍|轉為刀鋒/);
        }
    }
});

test('v32 only the probing seat learns the exact faction, including on an empty discard or full draw', () => {
    const lineup = ['致命香水', '老金', '譯電員', '貝雷帽', '怪盜九九', '小馬哥', '禮服蒙面人', '大美女'];
    // Red ally, blue ally, rival, neutral target, neutral actor facing each faction and another neutral.
    for (const [actorSeat, targetSeat, draw, handSize] of [
        [1, 0, true, 2], [3, 2, true, 2], [1, 2, false, 2], [1, 4, false, 2],
        [4, 1, false, 2], [4, 2, false, 2], [4, 7, false, 2], [1, 0, true, 6], [1, 4, false, 0]
    ]) {
        const g = factionTable(32, ...lineup);
        g.publicClues.forEach(clue => { clue.confirmed = null; });
        const actor = g.players[actorSeat], target = g.players[targetSeat], observer = g.players[5];
        const oldOdds = g.roleProbs(observer)[target.i];
        const card = findCard(c => c.name === '試探');
        const cards = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
        actor.hand = [card, cards[0]];
        target.hand = cards.slice(1, 1 + handSize);
        g.pile = cards.slice(8);
        const before = target.hand.slice(), next = g.pile.at(-1);
        beginEffect(g, g.useFunctionCard(actor, card, g.resolveProbe(actor, card, target)));
        if (!draw && handSize) {
            assert.match(g.view(target.i).prompt, /請為【試探】棄置一張手牌/);
            assert.equal(g.view(actor.i).prompt, '');
            assert.equal(g.move(actor.i, { key: String(before[1]) }), false);
            choose(g, target, before[1]);
            assert.deepEqual(target.hand, before.filter(id => id !== before[1]));
            assert.ok(g.discard.includes(before[1]));
        } else {
            assert.deepEqual(target.hand, draw && handSize < 6 ? [...before, next] : before);
            assert.equal(g.pile.includes(next), !draw || handSize === 6);
        }
        assert.equal(g.prompt, null);
        assert.ok(g.discard.includes(card));
        assert.equal(g.knownRoleOf(actor, target), target.role);
        assert.equal(g.view(actor.i).players[target.i].probeResult.role, target.role);
        assert.equal(g.roleProbs(actor)[target.i][target.role], 1);
        assert.equal(g.observedProbes[actor.i].get(target.i), true);
        assert.deepEqual(g.roleProbs(observer)[target.i], oldOdds);
        assert.equal(g.publicClues[target.i].confirmed, null);
        const privateResult = g.view(actor.i).events.find(e => e.kind === 'probe');
        assert.ok(privateResult.text.includes('【' + target.role + '】'));
        const publicResult = g.events.find(e => e.kind === 'probe');
        for (const seat of [-1, ...g.players.filter(p => p !== actor).map(p => p.i)]) {
            const view = g.view(seat);
            assert.equal(view.players[target.i].probeResult, undefined);
            assert.deepEqual(view.events.find(e => e.kind === 'probe'), publicResult);
            assert.equal(publicResult.text, '對' + target.hero + '的【試探】已結算');
            assert.equal(view.events.find(e => e.as === '試探').effect, undefined);
        }
    }
});

test('v32 resolves 城府, the chosen discard, 拷問 then 隔牆有耳, and refreshes the listener on the next player turn', () => {
    const g = factionTable(32, '六姐', '情報處長', '老鬼', '致命香水', '貝雷帽');
    const [six, chief, ghost, next] = g.players;
    const probes = D.cards.filter(c => c.name === '試探').map(c => c.id);
    g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    g.turn = six.i;
    g.turnNo = 10;
    six.hand = probes.slice(0, 2);
    const startHand = g.pile.slice(-2).reverse();
    beginEffect(g, g.useFunctionCard(six, probes[0], g.resolveProbe(six, probes[0], ghost)));
    assert.deepEqual(ghost.hand, startHand);
    choose(g, ghost, startHand[1]);
    assert.match(g.prompt.text, /拷問/);
    assert.deepEqual(ghost.hand, [startHand[0]]);
    choose(g, six, 'yes');
    assert.deepEqual(ghost.hand, []);
    assert.equal(six.hand[1], startHand[0]);
    assert.equal(six.hand.length, 5);
    assert.deepEqual(g.events.filter(e => e.kind === 'probe' || e.skill).map(e => e.skill || e.kind),
        ['城府', 'probe', '拷問', '隔牆有耳']);
    beginEffect(g, g.useFunctionCard(six, probes[1], g.resolveProbe(six, probes[1], next)));
    assert.equal(chief.hand.length, 1);
    g.turn = next.i;
    g.turnNo++;
    next.hand = [probes[2]];
    beginEffect(g, g.useFunctionCard(next, probes[2], g.resolveProbe(next, probes[2], six)));
    choose(g, six, six.hand[0]);
    assert.deepEqual(g.events.filter(e => e.skill === '隔牆有耳').map(e => e.turnNo), [10, 11]);
    assert.equal(chief.hand.length, 2);
});

test('v32 bots weigh missing faction information and the actual gain or discard, and use verified roles afterward', () => {
    const g = factionTable(32, '致命香水', '譯電員', '老金', '貝雷帽', '小馬哥', '怪盜九九');
    const [actor, ally, rival, unknown, blocker] = g.players;
    for (const seat of [unknown.i, 5, 6, 7]) g.publicClues[seat].confirmed = null;
    const cards = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    g.pile = cards.slice(7);
    ally.hand = cards.slice(0, 6);
    rival.hand = [];
    const emptyRival = g.probeTargetScore(actor, rival), fullAlly = g.probeTargetScore(actor, ally);
    assert.ok(g.probeTargetScore(actor, unknown) > emptyRival);
    assert.equal(g.probeTargetScore(blocker, unknown), g.probeTargetScore(blocker, rival));
    rival.hand = [cards[6]];
    ally.hand.pop();
    assert.ok(g.probeTargetScore(actor, rival) > emptyRival);
    assert.ok(g.probeTargetScore(actor, ally) > fullAlly);
    assert.ok(g.probeTargetScore(blocker, rival) > g.probeTargetScore(blocker, unknown));
    const before = g.probeTargetScore(actor, unknown);
    const other = g.players[7];
    [unknown.role, other.role] = [other.role, unknown.role];
    assert.equal(g.probeTargetScore(actor, unknown), before);
    beginEffect(g, g.resolveProbe(actor, findCard(c => c.name === '試探'), unknown));
    assert.equal(g.knownRoleOf(actor, unknown), unknown.role);
    assert.equal(g.inquiryTargetScore(actor, unknown), 0);
    assert.equal(g.allyProb(actor, unknown), Number(actor.role === unknown.role));
});

test('v32 observers model a BOT’s exact private checks without seeing their results', () => {
    for (const alsoCheckAnother of [false, true]) {
        const forecasts = [];
        for (const secret of ['軍情處', '打醬油']) {
            const g = skillTable(32, '小馬哥', '情報處長', '老金', '大美女');
            const [observer, actor, target, other] = g.players;
            actor.role = '潛伏戰線';
            target.role = secret;
            for (const q of alsoCheckAnother ? [other, target] : [target]) {
                beginEffect(g, g.resolveProbe(actor, findCard(c => c.name === '試探'), q));
                assert.equal(g.knownRoleOf(actor, q), q.role);
                assert.equal(g.knownRoleOf(observer, q), null);
            }
            const before = g.roleProbs(observer)[target.i];
            g.observeSupport(actor, target, '調度');
            const after = g.roleProbs(observer)[target.i];
            assert.notDeepEqual(after, before);
            forecasts.push(after);
        }
        assert.deepEqual(forecasts[0], forecasts[1]);
    }
});

test('v32 sending a probe via 亮劍 does not read the recipient or trigger 隔牆有耳', () => {
    const g = factionTable(32, '刀鋒', '情報處長');
    const [blade, chief] = g.players;
    const probe = findCard(c => c.name === '試探' && c.color === '黑');
    blade.hand = [probe];
    beginEffect(g, g.runTurn(blade));
    choose(g, blade, 'sendDirect/' + probe);
    choose(g, blade, chief.i);
    assert.equal(g.view(chief.i).transit.protectedFromSwap, true);
    choose(g, chief, 'accept');
    assert.equal(g.cards[chief.intel[0]].printedId, probe);
    assert.deepEqual(chief.hand, []);
    assert.equal(blade.probeResults.size, 0);
    assert.ok(!g.events.some(e => e.kind === 'probe' || e.skill === '隔牆有耳'));
});

test('v31 retains partial probe misses and triggers the listener after each probe in one turn', () => {
    const g = factionTable(31, '老金', '情報處長', '小馬哥');
    const [actor, chief, rival] = g.players;
    g.publicClues.forEach(clue => { clue.confirmed = null; });
    g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    const probes = D.cardsForVersion(31).filter(c => c.probe === 'redDraw').slice(0, 2);
    actor.hand = probes.map(c => c.id);
    for (const c of probes) beginEffect(g, g.useFunctionCard(actor, c.id, g.resolveProbe(actor, c.id, rival)));
    assert.equal(chief.hand.length, 2);
    assert.equal(rival.hand.length, 0);
    assert.equal(actor.probeResults.get(rival.i).role, null);
    assert.deepEqual(actor.probeResults.get(rival.i).excluded, ['潛伏戰線']);
    assert.equal(g.events.filter(e => e.skill === '隔牆有耳').length, 2);
});

test('v31 only 愛情 can burn a 擊殺 marker, with a cancellable choice when two blacks are present', () => {
    for (const burnMarker of [false, true]) {
        const g = factionTable(31, '大美女', '老金', '職業殺手', '閃靈'), [beauty, ally, killer, flash] = g.players;
        const ordinary = D.cards.find(c => c.color === '黑' && c.name === '退回').id;
        const burn = D.cardsForVersion(g.rulesVersion).find(c => c.name === '燒毀').id;
        const marker = D.killMarkers[ally.i][0];
        beauty.hand = [burn];
        ally.intel = [marker];
        assert.equal(g.burnableIntel(ally, '黑').length, 0);
        assert.equal(g.removeIntelCard(ally, marker), false);
        assert.equal(g.sniperTargets(flash).includes(ally), false);
        beginEffect(g, g.runTurn(beauty));
        assert.ok(!g.prompt.options.some(o => o.key === 'use/燒毀/' + burn));
        choose(g, beauty, 'skill/愛情');
        choose(g, beauty, 'cancel');
        ally.intel.unshift(ordinary);
        choose(g, beauty, 'skill/愛情');
        choose(g, beauty, ally.i);
        assert.deepEqual(g.view(beauty.i).options.map(o => o.card).filter(id => id != null), [ordinary, marker]);
        assert.ok(!g.move(beauty.i, { key: String(D.killMarkers[killer.i][0]) }));
        choose(g, beauty, 'cancel');
        assert.ok(!beauty.usedTurn.愛情);
        assert.deepEqual(ally.intel, [ordinary, marker]);
        choose(g, beauty, 'skill/愛情');
        choose(g, beauty, ally.i);
        choose(g, beauty, burnMarker ? marker : ordinary);
        assert.equal(beauty.usedTurn.愛情, true);
        assert.deepEqual(ally.intel, [burnMarker ? ordinary : marker]);
        assert.equal(g.discard.includes(ordinary), !burnMarker);
        assert.ok(!g.discard.includes(marker));
        const event = g.events.find(e => e.skill === '愛情');
        assert.equal(event.card, burnMarker ? marker : ordinary);
        assert.ok(event.text.includes(burnMarker ? '【擊殺】' : '【退回】'));
        assert.ok(!g.move(beauty.i, { key: 'skill/愛情' }));
    }
});

test('v31 BOT 愛情 weighs the holder’s danger and removes the protected black first', () => {
    const g = factionTable(31, '大美女', '老金', '職業殺手'), [beauty, ally, enemy, , neutral] = g.players;
    beauty.ai = true;
    beauty.intel = [D.blackMarkers[beauty.i][0]];
    const ordinary = D.blackMarkers[ally.i][0];
    ally.intel = [ordinary, D.killMarkers[ally.i][0]];
    for (const p of [enemy, neutral]) p.intel = D.killMarkers[p.i].slice(0, 2);
    beginEffect(g, g.runTurn(beauty));
    for (const expected of ['skill/愛情', String(ally.i), String(ally.intel[1])]) {
        assert.equal(g.bot().key, expected);
        choose(g, beauty, expected);
    }
    assert.deepEqual(ally.intel, [ordinary]);
    beauty.intel = [D.killMarkers[beauty.i][0]];
    ally.intel = [];
    beginEffect(g, g.runTurn(beauty));
    choose(g, beauty, g.bot().key);
    assert.equal(g.bot().key, String(beauty.i));
    choose(g, beauty, g.bot().key);
    assert.deepEqual(beauty.intel, []);
    beginEffect(g, g.runTurn(beauty));
    assert.equal(g.bot().key, 'pass');
    assert.ok(!beauty.usedTurn.愛情);

    const independent = factionTable(31, '老金', '小馬哥', '六姐', '職業殺手', '大美女');
    const neutralBeauty = independent.players[4];
    neutralBeauty.intel = [D.killMarkers[4][0]];
    independent.players[0].intel = D.killMarkers[0].slice(0, 2);
    beginEffect(independent, independent.runTurn(neutralBeauty));
    choose(independent, neutralBeauty, independent.bot().key);
    assert.equal(independent.bot().key, String(neutralBeauty.i));

    beauty.intel = D.killMarkers[beauty.i].slice(0, 2);
    enemy.ai = false;
    beginEffect(g, g.placeBlackIntel(enemy, '擊殺'));
    choose(g, enemy, beauty.i);
    assert.ok(!beauty.alive);
    assert.equal(g.intelCount(beauty, '黑'), 3);
});

test('v31 BOTs slightly favor hostile 大美女 across black intel, theft and denial, with the largest preference for 職業殺手', () => {
    const g = factionTable(31, '職業殺手', '怪盜九九', '大美女', '情報處長', '貝雷帽', '閃靈');
    const [killer, thief, beauty, rival, blocker, flash] = g.players;
    const black = D.cards.find(c => c.color === '黑' && c.delivery === '直達').id;
    const blue = D.cards.filter(c => c.color === '藍').map(c => c.id);
    beauty.intel = [blue[0]];
    rival.intel = [blue[1]];
    const killerBonus = g.attackTargetScore(killer, beauty, { kill: true }) - g.attackTargetScore(killer, rival, { kill: true });
    const ordinaryBonus = g.attackTargetScore(thief, beauty) - g.attackTargetScore(thief, rival);
    assert.ok(killerBonus > ordinaryBonus && ordinaryBonus > 0);
    assert.ok(g.lockedIntelScore(thief, beauty, black) > g.lockedIntelScore(thief, rival, black));
    const swap = D.cards.find(c => c.name === '調包' && c.color === '黑').id;
    const replacing = target => ({ sender: killer.i, holder: target.i, faceUp: true, knownTo: [], cardId: blue[4] });
    assert.ok(g.swapValue(thief, replacing(beauty), swap) > g.swapValue(thief, replacing(rival), swap));
    assert.ok(g.sniperCardBurnScore(flash, beauty, blue[0]) > g.sniperCardBurnScore(flash, rival, blue[1]));
    assert.ok(g.trueIntelRemovalValue(blocker, beauty, '藍') > g.trueIntelRemovalValue(blocker, rival, '藍'));
    beauty.hand = [blue[2]];
    rival.hand = [blue[3]];
    assert.ok(g.probeTargetScore(thief, beauty, D.probeKinds.blueDiscard) > g.probeTargetScore(thief, rival, D.probeKinds.blueDiscard));
    beginEffect(g, g.stealRandomHand(thief, '陰謀'));
    assert.equal(g.bot().key, String(beauty.i));

    g.roundNo = 2;
    killer.ai = true;
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    assert.equal(g.bot().key, String(beauty.i));
    rival.intel.push(...D.blackMarkers[rival.i].slice(0, 2));
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    assert.equal(g.bot().key, String(rival.i));
    assert.equal(g.loveThreat(rival, beauty), 0);
    assert.equal(g.loveThreat(thief, beauty, '打醬油'), 0);
    const neutral = factionTable(31, '職業殺手', '六姐', '情報處長', '怪盜九九', '大美女');
    assert.equal(neutral.loveThreat(neutral.players[0], neutral.players[4]), 0);
    assert.ok(neutral.attackTargetScore(neutral.players[0], neutral.players[4], { kill: true }) < 0);
    const hidden = skillTable(31, '職業殺手', '大美女');
    const [observer, unknown] = hidden.players;
    assert.equal(hidden.loveThreat(observer, unknown), 0);
    unknown.role = '打醬油';
    assert.equal(hidden.loveThreat(observer, unknown), 0);
});

test('a first-round BOT 擊殺 draws only from other living BOTs, without targeting evidence or hero preferences', () => {
    for (const [version, roll, expected] of [[30, 0, 2], [30, 0.99, 5], [31, 0, 2], [31, 0.99, 5]]) {
        const g = factionTable(version, '老金', '刀鋒', '小馬哥', '職業殺手');
        const killer = g.players[3];
        g.roundNo = 1;
        g.players.forEach(p => { p.ai = [2, 3, 5, 7].includes(p.i); });
        g.players[7].alive = false;
        g.random = () => roll;
        g.attackTargetScore = () => assert.fail('a blind shot must not score targets');

        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        assert.equal(g.prompt, null);
        const shot = g.events.find(e => e.skill === '擊殺');
        assert.equal(shot.target, expected);
        assert.ok(shot.text.includes('以【擊殺】將黑情報置於' + g.players[expected].hero + '面前'));
        assert.deepEqual(g.players[expected].intel, [D.killMarkers[expected][0]]);
        assert.ok(g.publicClues[killer.i].hostile.every(score => score === 0));

        for (const i of [2, 5]) g.players[i].alive = false;
        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        assert.equal(g.prompt, null);
        assert.equal(g.events.filter(e => e.skill === '擊殺').length, 1);
    }
});

test('human killers, later rounds and v29 replays keep the ordinary 擊殺 choices', () => {
    for (const [version, round, bot] of [[30, 1, false], [30, 2, true], [29, 1, true]]) {
        const g = skillTable(version, '老金', '職業殺手', '小馬哥'), [, killer, human] = g.players;
        g.roundNo = round;
        killer.ai = bot;
        human.ai = false;
        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        assert.ok(g.prompt.options.some(o => o.key === 'pass'));
        assert.ok(g.prompt.options.some(o => o.target === killer.i));
        choose(g, killer, human.i);
        assert.deepEqual(human.intel, [D.killMarkers[human.i][0]]);
        assert.doesNotMatch(g.events.find(e => e.skill === '擊殺').text, /盲打/);
        assert.ok(g.publicClues[killer.i].hostile[human.i] > 0);
    }
});

test('v30 a mixed table replays the opening blind shot and the second-round targeted shot', () => {
    const humans = [[0, '老鬼'], [3, '刀鋒'], [6, '禮服蒙面人']];
    const seats = botSeats(8);
    for (const [seat] of humans) seats[seat].ai = false;
    const g = new Match(seats, 4, 30);
    for (const [seat, hero] of humans) assert.ok(g.move(seat, { hero }));
    for (let step = 0; g.prompt && g.roundNo <= 2 && step < 500; step++) {
        assert.ok(g.move(g.prompt.seat, g.bot()));
    }
    const shots = g.events.filter(e => e.skill === '擊殺');
    assert.deepEqual(shots.map(e => [e.roundNo, seats[e.target].ai]), [[1, true], [2, false]]);
    const replay = Match.replay(g.record());
    assert.deepEqual(replay.events, g.events);
    assert.equal(replay.rng, g.rng);
});

test('v29 reports which swapped black 英雄 burned, which it kept, and a later hand-card burn', () => {
    const g = skillTable(29, '六姐', '禮服蒙面人', '小馬哥'), [sender, mask, swapper] = g.players;
    const held = findCard(c => c.color === '黑' && c.name === '退回');
    const swaps = D.cards.filter(c => c.color === '黑' && c.name === '調包').slice(0, 2).map(c => c.id);
    mask.intel = [held];
    mask.hand = g.pile.splice(0, 2);
    for (const swap of swaps) {
        const card = g.pile.shift();
        sender.hand = [card];
        swapper.hand = [swap];
        beginEffect(g, g.transmitIntel(sender, card, mask.i));
        choose(g, mask, 'accept');
        choose(g, swapper, 'swap/' + swap);
        choose(g, mask, 'yes');
    }
    const events = g.view(sender.i).events;
    const results = events.filter(e => e.kind === 'receiptResult');
    assert.deepEqual(results.map(e => [e.seat, e.card, e.burned]), [[mask.i, swaps[0], true], [mask.i, swaps[1], false]]);
    assert.match(results[0].text, /【英雄】自動燒毀剛收到的【調包】，現有 1 張黑情報/);
    assert.match(results[1].text, /【英雄】本輪已用過自動燒毀，保留【調包】，現有 2 張黑情報/);
    assert.deepEqual(events.filter(e => e.kind === 'draw' && e.seat === mask.i).map(e => e.count), [3, 1]);
    assert.deepEqual(mask.intel, [held, swaps[1]]);

    const manual = findCard(c => c.name === '燒毀');
    mask.hand[0] = manual;
    beginEffect(g, g.playBurnDirect(mask, manual, mask.i));
    choose(g, mask, swaps[1]);
    assert.equal(g.events.at(-1).kind, 'burn');
    assert.equal(g.events.filter(e => e.kind === 'receiptResult').length, 2);
    assert.deepEqual(mask.intel, [held]);
    assert.equal(mask.usedRoundBurn, '英雄');
});

test('v28 each ordinary black offers the main skill again, but only the first successful burn removes a card', () => {
    const blacks = D.cards.filter(c => c.color === '黑' && c.name !== '直達情報').slice(0, 4).map(c => c.id);
    for (const [hero, skill] of [['小馬哥', '英雄本色'], ['怪盜九九', '陽謀'], ['禮服蒙面人', '英雄']]) {
        const g = skillTable(28, hero, '老金', '刀鋒'), [actor, target, heir] = g.players;
        if (hero === '怪盜九九') target.hand = g.pile.splice(0, 3);
        const activate = hero === '禮服蒙面人' ? 'yes' : target.i;
        beginEffect(g, g.receiveIntel(actor, blacks[0]));
        choose(g, actor, 'pass');
        assert.deepEqual(actor.intel, [blacks[0]]);
        assert.equal(actor.usedRoundBurn, undefined);

        beginEffect(g, g.receiveIntel(actor, blacks[1]));
        assert.ok(g.prompt.text.includes(D.blackReceiptBurnHint));
        choose(g, actor, activate);
        assert.deepEqual(actor.intel, [blacks[0]]);
        assert.deepEqual(g.discard, [blacks[1]]);
        assert.equal(g.view(target.i).players[actor.i].usedRoundBurn, skill);
        assert.equal(actor.usedRoundSkill, undefined);

        g.turn = target.i;
        beginEffect(g, g.receiveIntel(actor, blacks[2]));
        assert.match(g.prompt.text, /本輪自動燒毀已用/);
        choose(g, actor, activate);
        assert.deepEqual(actor.intel, [blacks[0], blacks[2]]);
        assert.deepEqual(g.view(actor.i).publicSeatHistory[actor.i].at(-1).intel, actor.intel);
        if (hero === '小馬哥') assert.equal(g.intelCount(target, '黑'), 2);
        if (hero === '怪盜九九') assert.deepEqual([actor.hand.length, target.hand.length], [2, 1]);
        if (hero === '禮服蒙面人') assert.equal(actor.hand.length, 6);

        beginEffect(g, g.receiveIntel(actor, blacks[3]));
        choose(g, actor, hero === '怪盜九九' ? target.i : heir.i);
        assert.equal(actor.alive, false);
        assert.deepEqual(actor.intel, [blacks[0], blacks[2], blacks[3]]);
        assert.equal(g.events.filter(e => e.kind === 'skill' && e.skill === skill).length, 3);
        if (hero === '小馬哥') assert.equal(g.intelCount(heir, '黑'), 1);
        if (hero === '怪盜九九') assert.deepEqual(target.hand, []);
        if (hero === '禮服蒙面人') assert.equal(heir.hand.length, 3);
    }
});

for (const version of [28, 29]) test('v' + version + ' nested receipts track the two recipients’ burns independently from their skills', () => {
    const g = skillTable(version, '小馬哥', '禮服蒙面人'), [ma, mask, addressee] = g.players;
    const first = findCard(c => c.name === '截獲' && c.color === '黑');
    const returning = findCard(c => c.name === '直達情報' && c.color === '黑');
    g.pile = g.pile.filter(id => id !== returning);
    for (let i = 0; i < 2; i++) {
        if (i === 0) beginEffect(g, g.receiveIntel(ma, first));
        else {
            ma.hand.push(returning);
            beginEffect(g, g.transmitIntel(ma, returning, addressee.i));
            choose(g, addressee, 'reject');
        }
        choose(g, ma, mask.i);
        assert.equal(Boolean(ma.usedRoundBurn), i > 0);
        assert.equal(g.view(mask.i).players[ma.i].usedRoundBurn, ma.usedRoundBurn);
        choose(g, mask, 'yes');
        assert.equal(ma.usedRoundBurn, '英雄本色');
        assert.equal(mask.usedRoundBurn, '英雄');
        assert.equal(g.intelCount(mask, '黑'), i);
        assert.equal(g.intelCount(ma, '黑'), i);
        assert.equal(mask.hand.length, 3 * (i + 1));
    }
    assert.deepEqual(ma.intel, [returning]);
    assert.deepEqual(g.discard, [first]);
    const manualBurn = findCard(c => c.name === '燒毀');
    mask.hand[0] = manualBurn;
    beginEffect(g, g.playBurnDirect(mask, manualBurn, mask.i));
    assert.deepEqual(mask.intel, []);
    assert.equal(mask.usedRoundBurn, '英雄');
    if (version >= 29) {
        const results = g.events.filter(e => e.kind === 'receiptResult');
        assert.deepEqual(results.map(e => [e.seat, e.burned]), [[mask.i, true], [ma.i, true], [mask.i, false], [ma.i, false]]);
    }
});

test('v28 擊殺 and an ordinary third black rescued by 燒毀 leave the automatic burn available', () => {
    const g = skillTable(28, '小馬哥', '職業殺手', '老金'), [ma, killer, helper] = g.players;
    const black = D.cards.filter(c => c.name === '截獲' && c.color === '黑').map(c => c.id);
    const burns = D.cardsForVersion(g.rulesVersion).filter(c => c.name === '燒毀').slice(0, 2).map(c => c.id);
    helper.hand = burns.slice();
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    choose(g, killer, ma.i);
    assert.equal(g.prompt, null);
    assert.equal(ma.usedRoundBurn, undefined);
    ma.intel.push(black[0]);
    beginEffect(g, g.receiveIntel(ma, black[1]));
    choose(g, helper, 'rescue/' + burns[0]);
    choose(g, ma, killer.i);
    assert.ok(ma.alive);
    assert.equal(ma.usedRoundBurn, undefined);
    assert.deepEqual(ma.intel, [D.killMarkers[ma.i][0], black[0]]);
    beginEffect(g, g.playBurnDirect(helper, burns[1], ma.i));
    beginEffect(g, g.receiveIntel(ma, black[2]));
    choose(g, ma, killer.i);
    assert.deepEqual(ma.intel, [D.killMarkers[ma.i][0]]);
    assert.equal(ma.usedRoundBurn, '英雄本色');
});

test('v28 BOT receipt values retain the skill benefit and price the black that will remain', () => {
    const g = factionTable(28, '老金', '禮服蒙面人'), [viewer, mask] = g.players;
    g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    mask.intel = [D.blackMarkers[mask.i][0]];
    const black = findCard(c => c.color === '黑' && c.delivery === '文本');
    for (const tr of [null, { sender: mask.i, holder: mask.i, cardId: black, delivery: '文本', faceUp: true, knownTo: [mask.i] }]) {
        g.transit = tr;
        delete mask.usedRoundBurn;
        const first = g.blackReceiptValue(viewer, mask, mask);
        mask.usedRoundBurn = '英雄';
        const later = g.blackReceiptValue(viewer, mask, mask);
        const protectedValue = g.blackReceiptValue(viewer, mask, mask, undefined, true);
        assert.ok(first > later && later > protectedValue);
    }
});

test('v27 black receipt skills spend their round only on use, including a lethal receipt', () => {
    const blacks = D.cards.filter(c => c.color === '黑').slice(0, 4).map(c => c.id);
    for (const [hero, skill] of [['小馬哥', '英雄本色'], ['怪盜九九', '陽謀'], ['禮服蒙面人', '英雄']]) {
        const g = skillTable(27, hero, '老金'), [actor, target] = g.players;
        target.hand = [g.pile.shift(), g.pile.shift()];
        beginEffect(g, g.receiveIntel(actor, blacks[0]));
        choose(g, actor, 'pass');
        assert.equal(actor.usedRoundSkill, undefined);
        beginEffect(g, g.receiveIntel(actor, blacks[1]));
        choose(g, actor, hero === '禮服蒙面人' ? 'yes' : target.i);
        assert.equal(g.view(target.i).players[actor.i].usedRoundSkill, skill);
        assert.deepEqual(actor.intel, [blacks[0]]);
        if (hero === '怪盜九九') {
            beginEffect(g, g.stealRandomHand(actor, '陰謀'));
            choose(g, actor, target.i);
            assert.equal(actor.usedRoundSkill, skill);
        }
        g.turn = target.i;
        for (const id of blacks.slice(2)) {
            beginEffect(g, g.receiveIntel(actor, id));
            assert.equal(g.prompt, null);
        }
        assert.equal(actor.alive, false);
        assert.equal(g.events.filter(e => e.kind === 'skill' && e.skill === skill).length, 1);

        const fresh = skillTable(27, hero, '老金'), [victim, heir] = fresh.players;
        heir.hand = [fresh.pile.shift()];
        victim.intel = blacks.slice(0, 2);
        beginEffect(fresh, fresh.receiveIntel(victim, blacks[2]));
        choose(fresh, victim, heir.i);
        assert.equal(victim.usedRoundSkill, skill);
        assert.equal(victim.alive, false);
        assert.deepEqual(victim.intel, blacks.slice(0, 3));
    }
});

for (const version of [27, 28, 29]) test('v' + version + ' the round refreshes at the original starting seat, even after that seat dies', () => {
    const g = skillTable(version, '小馬哥', '老金'), [ma, target] = g.players;
    const spent = version === 27 ? 'usedRoundSkill' : 'usedRoundBurn';
    const incoming = findCard(c => c.color === '黑');
    g.turn = 5;
    g.runTurn = function* (p) {
        this.turn = p.i;
        this.turnNo++;
        this.event('turn', p, p.hero + '的回合開始');
        if (this.turnNo === 1) {
            yield* this.receiveIntel(ma, incoming);
            p.alive = false;
        }
        yield* this.ask(p, '結束回合', [{ key: 'end' }]);
    };
    beginEffect(g, g.run());
    choose(g, ma, target.i);
    for (const seat of [6, 7, 0, 1, 2, 3, 4]) {
        assert.equal(g.prompt.seat, seat);
        assert.equal(ma[spent], '英雄本色');
        assert.equal(g.canUseReceiptSkill(ma, '英雄本色'), version >= 28);
        choose(g, g.players[seat], 'end');
    }
    assert.equal(g.prompt.seat, 6);
    if (version >= 29) {
        assert.deepEqual(g.events.filter(e => e.kind === 'turn').map(e => e.roundNo), [1, 1, 1, 1, 1, 1, 1, 1, 2]);
        assert.equal(g.view(ma.i).roundNo, 2);
    }
    assert.equal(g.canUseReceiptSkill(ma, '英雄本色'), true);
    const history = g.view(ma.i).publicSeatHistory[ma.i];
    assert.equal(history.at(-2)[spent], '英雄本色');
    assert.equal(history.at(-1)[spent], undefined);
    beginEffect(g, g.receiveIntel(ma, incoming));
    choose(g, ma, target.i);
    assert.equal(g.intelCount(target, '黑'), 2);
    assert.deepEqual(ma.intel, []);
});

test('v27 擊殺 suppresses receipt and rescue on all three blacks but a living 悼亡 resolves before victory', () => {
    const rescue = findCard(c => c.name === '燒毀');
    for (const hero of ['小馬哥', '怪盜九九', '禮服蒙面人']) {
        const g = factionTable(27, '職業殺手', hero === '禮服蒙面人' ? '老金' : '禮服蒙面人', hero);
        const [killer, witness, victim] = g.players;
        for (const p of g.players) p.alive = p.i <= victim.i;
        g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
        victim.hand = [rescue];
        killer.hand = [g.pile.shift()];
        for (let n = 1; n <= 3; n++) {
            beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
            const preview = g.prompt.options.find(o => o.target === victim.i).receiptCount;
            assert.equal(preview.after, n);
            if (n === 3) assert.equal(preview.consequence, '直接陣亡');
            choose(g, killer, victim.i);
            assert.equal(g.prompt, null);
            assert.deepEqual(victim.intel, D.killMarkers[victim.i].slice(0, n));
            assert.equal(victim.alive, n < 3);
        }
        assert.equal(g.events.some(e => e.kind === 'dying' || ['英雄本色', '英雄', '陽謀'].includes(e.skill)), false);
        assert.equal(g.events.findLast(e => e.kind === 'intel').text.includes('直接陣亡'), true);
        assert.deepEqual(killer.kills, [victim.i]);
        assert.equal(g.winner, killer.role);
        if (witness.hero === '禮服蒙面人') {
            assert.equal(witness.hand.length, 6);
            assert.ok(g.events.find(e => e.skill === '悼亡').id < g.events.find(e => e.kind === 'victory').id);
        }
    }
});

test('v27 an ordinary black sent by 職業殺手 can still be rescued over two permanent 擊殺 markers', () => {
    const g = skillTable(27, '職業殺手', '小馬哥', '老金'), [killer, ma, target] = g.players;
    const incoming = findCard(c => c.color === '黑' && c.delivery === '直達' && !c.locksOnSend);
    const rescue = findCard(c => c.name === '燒毀');
    killer.hand = [incoming];
    ma.hand = [rescue];
    ma.intel = D.killMarkers[ma.i].slice(0, 2);
    beginEffect(g, g.transmitIntel(killer, incoming, ma.i));
    choose(g, ma, 'accept');
    while (g.prompt && !g.events.some(e => e.kind === 'intel')) choose(g, g.players[g.prompt.seat], 'pass');
    choose(g, ma, 'rescue/' + rescue);
    choose(g, ma, target.i);
    assert.ok(ma.alive);
    assert.deepEqual(ma.intel, D.killMarkers[ma.i].slice(0, 2));
    assert.equal(ma.usedRoundSkill, '英雄本色');
    assert.equal(g.intelCount(target, '黑'), 1);
});

test('v27 burning, 狙擊 and 愛情 can only select removable intel', () => {
    const g = skillTable(27, '閃靈', '大美女', '老金', '六姐'), [flash, beauty, holder, other] = g.players;
    const marker = D.killMarkers[holder.i][0], otherMarker = D.killMarkers[other.i][0];
    const black = D.blackMarkers[holder.i][0], red = findCard(c => c.color === '紅');
    const burn = findCard(c => c.name === '燒毀');
    flash.hand = [burn];
    holder.intel = [marker];
    other.intel = [otherMarker];
    g.turn = flash.i;
    assert.equal(g.sniperOption(flash), null);
    assert.equal(g.buildPlayOptions(flash).some(o => o.key === 'use/燒毀/' + burn), false);
    assert.equal(g.removeIntelCard(holder, marker), false);
    assert.equal(g.moveToHand(flash, holder.intel, marker), false);
    holder.intel.push(red, black);
    beginEffect(g, g.playSniper(flash));
    assert.deepEqual(g.prompt.options.map(o => o.key), [String(holder.i), 'cancel']);
    choose(g, flash, holder.i);
    assert.equal(g.move(flash.i, { key: String(marker) }), false);
    assert.equal(flash.sniperUsesLeft, 3);
    choose(g, flash, red);
    assert.equal(flash.sniperUsesLeft, 2);
    const responses = g.responseOptions(flash, [{ label: '收件' }], null);
    assert.deepEqual(responses.filter(o => o.blackId != null).map(o => o.blackId), [black]);
    beginEffect(g, g.playBurn(flash, burn));
    assert.deepEqual(g.prompt.options.map(o => o.key), [String(holder.i), 'cancel']);
    choose(g, flash, holder.i);
    assert.deepEqual(holder.intel, [marker]);
    holder.intel.push(black);
    beginEffect(g, g.runTurn(beauty));
    choose(g, beauty, 'skill/愛情');
    assert.equal(g.move(beauty.i, { key: String(other.i) }), false);
    choose(g, beauty, holder.i);
    assert.deepEqual(holder.intel, [marker]);
    assert.deepEqual(other.intel, [otherMarker]);
    assert.equal(beauty.usedTurn.愛情, true);
    assert.equal(D.facesForVersion(26)[marker].protectedIntel, undefined);
});

test('v27 六姐 can spend a 退回 during play to privately identify any faction and draw three', () => {
    const back = findCard(c => c.name === '退回');
    for (const role of new Set(D.roles)) {
        const g = skillTable(27, '六姐', '老鬼', '情報處長'), [six, ghost, chief] = g.players;
        const target = g.players.find(p => p !== six && p.role === role);
        const other = g.players.find(p => p !== six && p !== target);
        const dead = g.players.find(p => ![six, target, ghost, chief, other].includes(p));
        dead.alive = false;
        six.hand = [back];
        beginEffect(g, g.runTurn(six));
        assert.ok(g.prompt.options.some(o => o.key === 'send/' + back));
        const inquiry = 'use/探底/' + back;
        const targets = g.prompt.options.find(o => o.key === inquiry).directTargets;
        assert.deepEqual(targets, g.alivePlayers().filter(p => p !== six).map(p => p.i));
        choose(g, six, inquiry);
        assert.equal(g.move(six.i, { key: String(six.i) }), false);
        assert.equal(g.move(six.i, { key: String(dead.i) }), false);
        choose(g, six, 'cancel');
        assert.ok(six.hand.includes(back));
        assert.equal(six.probeResults.size, 0);
        const hand = six.hand.filter(id => id !== back);
        const expectedDraw = g.pile.slice(-3).reverse();
        choose(g, six, inquiry);
        choose(g, six, target.i);
        assert.deepEqual(six.hand, [...hand, ...expectedDraw]);
        assert.deepEqual(g.discard, [back]);
        assert.deepEqual(ghost.hand, []);
        assert.deepEqual(chief.hand, []);
        assert.deepEqual(target.hand, []);
        assert.equal(g.events.some(e => e.as === '試探' || ['拷問', '城府', '隔牆有耳'].includes(e.skill)), false);
        const action = g.events.find(e => e.skill === '探底');
        assert.equal(action.card, back);
        assert.equal(action.target, target.i);
        const mine = g.view(six.i), theirs = g.view(other.i);
        assert.equal(mine.players[target.i].probeResult.role, role);
        assert.equal(mine.players[target.i].probeResult.id, action.id);
        assert.ok(mine.roleProbs[target.i][role] > 0.999999);
        assert.ok(mine.events.find(e => e.id === action.id).text.includes('【' + role + '】'));
        assert.equal(theirs.players[target.i].probeResult, undefined);
        assert.equal(theirs.players[target.i].role, null);
        assert.equal(theirs.events.find(e => e.id === action.id).text, action.text);
        assert.doesNotMatch(action.text, /潛伏戰線|軍情處|打醬油/);
    }
});

test('v27 探底 obeys the hand limit, keeps its cost out of the draw and informs the BOT', () => {
    const g = skillTable(27, '老鬼', '六姐', '老金'), [other, six, target] = g.players;
    const back = findCard(c => c.name === '退回');
    six.hand = [back, ...g.pile.splice(0, 3)];
    const unknown = g.inquiryTargetScore(six, target);
    assert.ok(unknown > 0);
    beginEffect(g, g.runTurn(six));
    assert.equal(six.hand.length, 6);
    const paid = 'use/探底/' + back;
    choose(g, six, paid);
    choose(g, six, target.i);
    assert.equal(six.hand.length, 6);
    assert.equal(g.events.at(-1).count, 1);
    assert.equal(g.knownRoleOf(six, target), target.role);
    assert.ok(g.inquiryTargetScore(six, target) < 1e-9);
    assert.ok(g.inquiryTargetScore(six, other) > g.inquiryTargetScore(six, target));
    assert.deepEqual(g.observedProbes[six.i].get(target.i), g.factions.map(() => [0, 0]));
    assert.equal(g.knownRoleOf(other, target), null);
    assert.deepEqual(D.heroesForVersion(26).六姐.skills, ['拷問']);

    const empty = skillTable(27, '六姐', '老鬼'), [actor, reader] = empty.players;
    const kept = empty.pile.pop();
    actor.hand = [back, kept];
    empty.pile = [];
    beginEffect(empty, empty.runTurn(actor));
    choose(empty, actor, paid);
    choose(empty, actor, reader.i);
    assert.deepEqual(actor.hand, [kept]);
    assert.deepEqual(empty.discard, [back]);
    assert.equal(empty.knownRoleOf(actor, reader), reader.role);
});

test('v26 only an activated black receipt skill burns the received card, after its effect', () => {
    const black = D.cards.filter(c => c.color === '黑' && c.name === '截獲').map(c => c.id);
    const gift = findCard(c => c.name === '直達情報');
    for (const [hero, skill] of [['小馬哥', '英雄本色'], ['怪盜九九', '陽謀'], ['禮服蒙面人', '英雄']]) {
        for (const [version, use] of [[26, true], [26, false], [25, true]]) {
            const g = skillTable(version, hero, '老金', '刀鋒'), [actor, target] = g.players;
            actor.intel = [black[0]];
            target.hand = [gift];
            g.pile = [10, 11, 12];
            g.view(actor.i);
            beginEffect(g, g.receiveIntel(actor, black[1]));
            assert.match(g.prompt.text, new RegExp(skill));
            assert.equal(g.prompt.text.includes(D.blackReceiptBurnHint), version === 26);
            assert.equal(D.skillsForVersion(version)[skill].includes(D.blackReceiptBurnHint), version === 26);
            assert.equal(g.intelCount(actor, '黑'), 2);
            choose(g, actor, use ? hero === '禮服蒙面人' ? 'yes' : target.i : 'pass');
            assert.equal(g.prompt, null);
            const burns = version === 26 && use;
            assert.deepEqual(actor.intel, burns ? [black[0]] : black.slice(0, 2));
            assert.equal(g.discard.includes(black[1]), burns);
            assert.equal(g.events.filter(e => e.skill === skill).length, Number(use));
            assert.deepEqual(g.view(actor.i).publicSeatHistory[actor.i].at(-1).intel, actor.intel);
            assert.ok(!g.events.some(e => e.kind === 'burn'));
            if (hero === '小馬哥') assert.equal(g.intelCount(target, '黑'), Number(use));
            if (hero === '怪盜九九') assert.deepEqual(actor.hand, use ? [gift] : []);
            if (hero === '禮服蒙面人') assert.deepEqual(actor.hand, use ? [12, 11, 10] : []);
        }
    }
    const g = skillTable(26, '職業殺手', '小馬哥', '老金'), [killer, ma, target] = g.players;
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    choose(g, killer, ma.i);
    choose(g, ma, target.i);
    assert.deepEqual(ma.intel, []);
    assert.equal(g.intelCount(target, '黑'), 1);
    assert.ok(!g.discard.some(id => g.cards[id].marker));
});

test('v26 the third black always needs rescue, including a fatal or rescued 陽謀, 英雄本色 or 英雄', () => {
    const black = D.cards.filter(c => c.color === '黑' && c.name === '截獲').map(c => c.id);
    const rescue = findCard(c => c.name === '燒毀'), gift = findCard(c => c.name === '直達情報');
    for (const hero of ['小馬哥', '怪盜九九', '禮服蒙面人']) {
        for (const save of [false, true]) {
            const g = skillTable(26, hero, '老金', '刀鋒'), [actor, target, helper] = g.players;
            actor.intel = black.slice(0, 2);
            target.hand = [gift];
            if (save) helper.hand = [rescue];
            beginEffect(g, g.receiveIntel(actor, black[2], target));
            if (save) choose(g, helper, 'rescue/' + rescue);
            assert.doesNotMatch(g.prompt.text, /自動燒毀/);
            choose(g, actor, hero === '禮服蒙面人' && save ? 'yes' : target.i);
            assert.equal(g.prompt, null);
            assert.equal(actor.alive, save);
            assert.deepEqual(actor.intel, black.slice(0, save ? 2 : 3));
            assert.equal(g.events.filter(e => e.kind === 'dying').length, 1);
            assert.equal(g.events.filter(e => e.kind === 'death').length, Number(!save));
            if (hero === '怪盜九九') {
                assert.deepEqual(target.hand, []);
                assert.deepEqual(actor.hand, save ? [gift] : []);
            }
        }
    }
});

test('v26 陰謀 triggers once on dispatch of any color, independently of a returned black triggering 陽謀', () => {
    for (const color of ['紅', '藍', '黑']) {
        const g = skillTable(26, '怪盜九九', '老金', '刀鋒'), [thief, holder, donor] = g.players;
        const card = findCard(c => c.color === color && c.delivery === '直達');
        const gifts = D.cards.filter(c => c.name === '直達情報' && c.id !== card).slice(0, 2).map(c => c.id);
        const oldBlack = findCard(c => c.name === '截獲' && c.color === '黑');
        thief.intel = [oldBlack];
        thief.hand = [card];
        donor.hand = gifts.slice();
        beginEffect(g, g.transmitIntel(thief, card, holder.i));
        assert.match(g.prompt.text, /陰謀/);
        assert.doesNotMatch(g.prompt.text, /自動燒毀/);
        assert.ok(!g.events.some(e => e.kind === 'intel'));
        choose(g, thief, donor.i);
        assert.deepEqual(thief.intel, [oldBlack]);
        choose(g, holder, 'reject');
        if (color === '黑') {
            assert.match(g.prompt.text, /陽謀/);
            choose(g, thief, donor.i);
        }
        assert.equal(g.prompt, null);
        assert.equal(g.events.filter(e => e.skill === '陰謀').length, 1);
        assert.equal(g.events.filter(e => e.skill === '陽謀').length, Number(color === '黑'));
        assert.deepEqual(thief.intel, color === '黑' ? [oldBlack] : [oldBlack, card]);
    }
    for (const action of ['截獲', '退回']) {
        const g = skillTable(26, '怪盜九九', '大美女', '老鬼', '老金'), [thief, holder, interceptor, donor] = g.players;
        const direct = action === '截獲';
        const sent = findCard(c => c.color === '紅' && c.delivery === (direct ? '直達' : '文本'));
        const played = findCard(c => c.name === action);
        thief.hand = [sent];
        donor.hand = D.cards.filter(c => c.name === '直達情報' && c.id !== sent).slice(0, 2).map(c => c.id);
        (direct ? interceptor : holder).hand = [played];
        beginEffect(g, g.transmitIntel(thief, sent, direct ? holder.i : null));
        choose(g, thief, donor.i);
        if (direct) {
            choose(g, holder, 'accept');
            choose(g, interceptor, 'intercept/' + played);
        } else {
            choose(g, holder, 'tuihui/' + played);
        }
        assert.equal(g.prompt, null);
        assert.deepEqual((direct ? interceptor : thief).intel, [sent]);
        assert.equal(g.events.filter(e => e.skill === '陰謀').length, 1);
    }
    const g = skillTable(26, '怪盜九九', '老金', '刀鋒'), [thief, holder, donor] = g.players;
    const reds = D.cards.filter(c => c.color === '紅').map(c => c.id);
    donor.hand = [reds[0]];
    g.pile = reds.slice(1, 3);
    beginEffect(g, g.resolveZhenwei(thief, findCard(c => c.name === '真偽莫辨')));
    for (let n = 0; n < 2; n++) {
        assert.match(g.prompt.text, /陰謀/);
        assert.equal(g.events.filter(e => e.kind === 'intel').length, n);
        choose(g, thief, 'pass');
    }
    assert.equal(g.prompt, null);
    beginEffect(g, g.receiveIntel(holder, reds[3], thief)); // Direct placement is not dispatch.
    assert.equal(g.prompt, null);
});

test('v26 亮劍 keeps its original card through intercept and lure, and ordinary transmissions still allow a swap', () => {
    for (const [conversion, action] of [['試探', 'intercept'], ['退回', 'lure'], [null, 'swap']]) {
        const g = skillTable(26, '刀鋒', '老金', '大美女'), [blade, holder, responder] = g.players;
        const card = findCard(c => c.name === (conversion || '直達情報'));
        const swap = findCard(c => c.name === '調包'), intercept = findCard(c => c.name === '截獲');
        const lure = findCard(c => c.name === '調虎離山');
        blade.hand = [card];
        responder.hand = [swap, intercept, lure];
        beginEffect(g, g.transmitIntel(blade, card, holder.i, conversion && '亮劍'));
        const view = g.view(holder.i).transit;
        assert.equal(!!view.protectedFromSwap, !!conversion);
        assert.equal(!!D.contestRestriction('調包', view, responder.i, false), !!conversion);
        assert.equal(view.cardId, null);
        choose(g, holder, 'accept');
        assert.equal(g.prompt.options.some(o => o.key === 'swap/' + swap), !conversion);
        assert.ok(g.prompt.options.some(o => o.key === 'intercept/' + intercept));
        const lureKey = g.prompt.options.find(o => o.key.startsWith('lure/')).key;
        if (conversion) {
            assert.equal(g.move(responder.i, { key: 'swap/' + swap }), false);
            g.swapIntel(responder, swap, g.transit).next();
            assert.deepEqual(responder.hand, [swap, intercept, lure]);
        }
        choose(g, responder, action === 'lure' ? lureKey : action + '/' + (action === 'swap' ? swap : intercept));
        while (g.prompt) {
            assert.ok(g.prompt.options.some(o => o.key === 'pass'));
            if (conversion) assert.ok(!g.prompt.options.some(o => o.key.startsWith('swap/')));
            choose(g, g.players[g.prompt.seat], 'pass');
        }
        const recipient = action === 'lure' ? blade : action === 'intercept' ? responder : holder;
        assert.deepEqual(recipient.intel, [conversion ? D.bladeFace(card, D.campColors[blade.role]) : swap]);
    }
});

test('v26 拷問 steals before drawing three, and 合謀 offers two to self or three to someone else', () => {
    for (const kept of [0, 4]) {
        const g = skillTable(26, '六姐', '老金'), [sister, target] = g.players;
        const probe = findCard(c => c.probe && D.probeKinds[c.probe].targetRole !== target.role);
        const gift = findCard(c => c.name === '直達情報');
        const initial = [15, 16, 17, 18].slice(0, kept);
        sister.hand = [...initial, probe];
        target.hand = [gift];
        g.pile = [0, 1, 2, 3];
        beginEffect(g, g.useFunctionCard(sister, probe, g.resolveProbe(sister, probe, target)));
        choose(g, sister, 'yes');
        assert.deepEqual(sister.hand, [...initial, gift, ...[3, 2, 1].slice(0, Math.min(3, 5 - kept))]);
        assert.deepEqual(target.hand, []);
    }
    for (const self of [false, true]) {
        const g = skillTable(26, '老槍', '老金'), [gun, other] = g.players;
        const target = self ? gun : other;
        beginEffect(g, g.runTurn(gun));
        assert.match(g.prompt.text, /其他.*三張.*自己.*兩張/);
        const before = target.hand.length;
        choose(g, gun, target.i);
        assert.equal(target.hand.length, before + (self ? 2 : 3));
    }
});

test('v26 愛情 refreshes every own turn and canceling does not spend the use', () => {
    const g = skillTable(26, '大美女', '老金'), [beauty, target] = g.players;
    target.intel = D.cards.filter(c => c.color === '黑').slice(0, 2).map(c => c.id);
    g.turn = target.i;
    assert.ok(!g.buildPlayOptions(beauty).some(o => o.skill === '愛情'));
    for (let turn = 0; turn < 2; turn++) {
        beginEffect(g, g.runTurn(beauty));
        assert.ok(!g.view(beauty.i).players[beauty.i].usedLove);
        choose(g, beauty, 'skill/愛情');
        choose(g, beauty, 'cancel');
        choose(g, beauty, 'skill/愛情');
        choose(g, beauty, target.i);
        assert.equal(target.intel.length, 1 - turn);
        assert.equal(g.view(beauty.i).players[beauty.i].usedLove, true);
        assert.deepEqual(beauty.usedOnce, {});
        assert.equal(g.move(beauty.i, { key: 'skill/愛情' }), false);
    }
});

test('v26 悼亡 refills a living mask to six on each actual death, even the last opponent’s', () => {
    const g = factionTable(26, '禮服蒙面人', '老金', '刀鋒', '怪盜九九'), [mask, , victim, other] = g.players;
    const blacks = D.cards.filter(c => c.color === '黑' && c.name === '截獲').map(c => c.id);
    const stock = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    for (const q of g.players) q.alive = [mask, victim, other].includes(q);
    mask.hand = [stock[0]];
    g.pile = stock.slice(1, 6);
    victim.intel = blacks.slice(0, 2);
    beginEffect(g, g.receiveIntel(victim, blacks[2], mask));
    assert.equal(mask.hand.length, 6);
    assert.ok(!g.winner);
    mask.hand.splice(0, 2);
    other.hand = stock.slice(6, 8);
    other.intel = blacks.slice(0, 2);
    beginEffect(g, g.receiveIntel(other, blacks[2], mask));
    choose(g, other, 'pass'); // Lethal 陽謀 still gets its choice.
    assert.equal(mask.hand.length, 6);
    assert.equal(g.winner, mask.role);
    assert.equal(g.events.filter(e => e.skill === '悼亡').length, 2);
    assert.ok(g.events.findLast(e => e.skill === '悼亡').id < g.events.find(e => e.kind === 'victory').id);
    assert.deepEqual(D.heroesForVersion(25).禮服蒙面人.skills, ['英雄']);
    assert.deepEqual(D.heroesForVersion(26).禮服蒙面人.skills, ['英雄', '悼亡']);
});

test('v25 a BOT burning black for publicly red identifies the helper; a human burn stays conservative', () => {
    for (const bot of [true, false]) {
        const g = skillTable(25, '大美女', '老金', '情報處長');
        const actor = g.players[bot ? 1 : 0], target = g.players[2], observer = g.players[3];
        g.publicClues[target.i].confirmed = target.role = '潛伏戰線';
        actor.role = '潛伏戰線';
        observer.role = '軍情處';
        const id = findCard(c => c.name === '燒毀'), black = D.killMarkers[target.i][0];
        target.intel = [black];
        actor.hand = [id];
        const prior = g.roleProbs(observer, false)[actor.i];
        beginEffect(g, g.playBurnDirect(actor, id, target.i));
        assert.deepEqual(target.intel, []);
        const seen = g.roleProbs(observer, false)[actor.i];
        if (bot) assert.deepEqual(seen, { 潛伏戰線: 1, 軍情處: 0, 打醬油: 0 });
        else assert.ok(seen.潛伏戰線 > prior.潛伏戰線 && seen.潛伏戰線 < 0.8);
    }
});

test('v25 a BOT changes its actual play after identifying the helper as a teammate', () => {
    const g = skillTable(25, '老鬼', '老金', '六姐', '情報處長');
    const [, helper, knownRed, dispatcher] = g.players;
    helper.role = dispatcher.role = knownRed.role = '潛伏戰線';
    g.publicClues[knownRed.i].confirmed = knownRed.role;
    knownRed.hand = [21, 22, 23, 24, 25, 26]; // The publicly red seat cannot receive another card.
    knownRed.intel = [D.killMarkers[knownRed.i][0]];
    helper.hand = [findCard(c => c.name === '燒毀')];
    dispatcher.hand = [1, 2];
    g.pile = [];
    g.turn = dispatcher.i;
    const choiceAtTable = () => {
        g.prompt = { seat: dispatcher.i, options: g.buildPlayOptions(dispatcher) };
        return g.bot().key;
    };
    assert.notEqual(choiceAtTable(), 'skill/調度');
    beginEffect(g, g.playBurnDirect(helper, helper.hand[0], knownRed.i));
    while (g.prompt) choose(g, g.players[g.prompt.seat], 'pass');
    assert.equal(g.roleProbs(dispatcher)[helper.i].潛伏戰線, 1);
    assert.equal(choiceAtTable(), 'skill/調度');
});

test('v25 dispatch follows the public read, excludes the independent and leaves an unprobed addressee alone', () => {
    const g = skillTable(25, '六姐', '情報處長', '老金');
    const [observer, actor, target] = g.players;
    g.publicClues[target.i].roleEvidence.軍情處 = Math.log(10);
    actor.role = '軍情處';
    g.pile = [];
    actor.hand = [1, 2];
    const before = g.roleProbs(observer, false);
    beginEffect(g, g.runTurn(actor));
    choose(g, actor, 'skill/調度');
    assert.equal(g.bot().key, String(target.i));
    choose(g, actor, target.i);
    choose(g, actor, 1);
    const after = g.roleProbs(observer, false);
    assert.ok(after[actor.i].軍情處 > after[actor.i].潛伏戰線);
    assert.equal(after[actor.i].打醬油, 0);
    assert.deepEqual(after[target.i], before[target.i]);
    assert.deepEqual(g.view(observer.i).rolePredictions.at(-1).probs, after);
});

test('v25 a hidden swap changes only its actor; the replacement waits for a legitimate reveal', () => {
    const states = [];
    for (const color of ['紅', '黑']) {
        const g = skillTable(25, '情報處長', '老槍', '六姐', '閃靈');
        const [observer, actor, holder, sender] = g.players;
        g.publicClues[holder.i].roleEvidence.軍情處 = Math.log(4);
        const cid = findCard(c => c.name === '調包' && c.color === color);
        actor.hand = [cid];
        const tr = g.transit = { sender: sender.i, holder: holder.i, intended: holder.i, directTarget: holder.i,
            cardId: 1, delivery: '直達', knownTo: [sender.i], receiptClues: [], colorClues: [], visited: new Set() };
        const before = g.roleProbs(observer, false);
        beginEffect(g, g.swapIntel(actor, cid, tr));
        const hidden = g.roleProbs(observer, false);
        assert.deepEqual(hidden[holder.i], before[holder.i]);
        g.recordRevealedIntel(tr);
        const final = g.roleProbs(observer, false);
        assert.deepEqual(final[holder.i], before[holder.i]);
        assert.notDeepEqual(final[actor.i], before[actor.i]);
        states.push({ hidden, final });
    }
    assert.deepEqual(states[0].hidden, states[1].hidden);
    assert.notDeepEqual(states[0].final, states[1].final);
});

test('v25 only a completed private probe allows an action to supply evidence about its target', () => {
    const seen = [];
    for (const secret of ['軍情處', '打醬油']) {
        const g = skillTable(25, '六姐', '情報處長', '老金');
        const [observer, actor, target] = g.players;
        actor.role = '軍情處';
        target.role = secret;
        g.probeEvent('probe', actor, target, 'private result', {}, secret === '軍情處' ? null : '軍情處');
        const before = g.roleProbs(observer, false)[target.i];
        g.observeSupport(actor, target, '調度');
        const after = g.roleProbs(observer, false)[target.i];
        assert.notDeepEqual(after, before);
        seen.push(after);
    }
    assert.deepEqual(seen[0], seen[1], 'the same public probe and gift cannot disclose which private result was dealt');
});

test('v25 a blind acceptance at two blue and two black identifies the willing camp regardless of the hidden card', () => {
    const outcomes = [];
    for (const id of [findCard(c => c.name === '直達情報' && c.color === '紅'), findCard(c => c.name === '直達情報' && c.color === '黑')]) {
        const g = skillTable(25, '禮服蒙面人', '老金', '六姐');
        const [observer, actor, sender] = g.players;
        g.publicClues[sender.i].confirmed = sender.role = '軍情處';
        actor.intel = [4, 5, ...D.killMarkers[actor.i].slice(0, 2)];
        sender.hand = [id, 7];
        beginEffect(g, g.transmitIntel(sender, id, actor.i));
        assert.equal(g.transitColor(g.transit, actor.i), null);
        // Another responder keeps the card face down while the public prediction is checked.
        g.players[3].hand = [findCard(c => c.name === '截獲')];
        const before = g.roleProbs(observer, false)[actor.i];
        choose(g, actor, 'accept');
        assert.ok(g.transit && !g.transit.faceUp);
        const after = g.roleProbs(observer, false)[actor.i];
        assert.ok(after.軍情處 > before.軍情處 && after.軍情處 > after.潛伏戰線 && after.軍情處 > after.打醬油);
        outcomes.push(after);
    }
    assert.deepEqual(outcomes[0], outcomes[1]);
});

test('v25 偷天 values the chosen intel and the hand recipient, and repeated BOT decisions have no odds cap', () => {
    function take(sourceColor, giveToAlly) {
        const g = skillTable(25, '老鬼', '貝雷帽', '小馬哥', '閃靈');
        const [observer, actor, source, dest] = g.players;
        g.publicClues[source.i].roleEvidence.潛伏戰線 = Math.log(8);
        g.publicClues[dest.i].roleEvidence.軍情處 = Math.log(8);
        const id = findCard(c => c.color === sourceColor);
        source.intel = [id, findCard(c => c.color === sourceColor, new Set([id]))];
        actor.hand = [1, 2, 3, 6, 7];
        const before = g.roleProbs(observer, false);
        g.transferTrueIntel(actor, source, giveToAlly ? dest : actor, id);
        const after = g.roleProbs(observer, false);
        assert.deepEqual(after[source.i], before[source.i]);
        assert.deepEqual(after[dest.i], before[dest.i]);
        return after[actor.i].軍情處;
    }
    assert.notEqual(take('紅', true), take('藍', true));
    assert.notEqual(take('紅', true), take('紅', false));

    const g = skillTable(25, '老金', '情報處長', '六姐');
    const [observer, actor, target] = g.players;
    g.publicClues[target.i].roleEvidence.軍情處 = Math.log(12);
    let last = 0;
    for (let i = 0; i < 8; i++) {
        g.observeSupport(actor, target, '調度');
        const row = g.roleProbs(observer, false)[actor.i];
        const odds = row.軍情處 / row.潛伏戰線;
        assert.ok(odds > last);
        last = odds;
    }
    assert.ok(last > 4);
});

test('v25 hidden intercepts and lures are evidence at declaration and cannot disclose the card or the unprobed holder', () => {
    for (const action of ['截獲', '調虎離山']) {
        const observations = [];
        for (const color of ['紅', '黑']) {
            const g = skillTable(25, '六姐', '老金', '情報處長', '小馬哥');
            const [observer, actor, holder, sender] = g.players;
            g.publicClues[sender.i].confirmed = sender.role = '潛伏戰線';
            sender.intel = [1, 2];
            g.publicClues[holder.i].roleEvidence.軍情處 = Math.log(4);
            const id = findCard(c => c.name === '直達情報' && c.color === color);
            g.transit = { cardId: id, holder: action === '截獲' ? sender.i : holder.i, sender: sender.i, intended: holder.i,
                delivery: '直達', directTarget: holder.i, knownTo: [sender.i], forced: true, colorClues: [], visited: new Set() };
            const before = g.roleProbs(observer, false);
            g.event('card', actor, action, { as: action, target: g.transit.holder });
            const after = g.roleProbs(observer, false);
            assert.notDeepEqual(after[actor.i], before[actor.i]);
            assert.deepEqual(after[holder.i], before[holder.i]);
            observations.push(after);
        }
        assert.deepEqual(observations[0], observations[1]);
    }
});

test('the Fengsheng simulator skips capped seeds and excludes their partial predictions and hero results', () => {
    const { execFileSync } = require('node:child_process');
    const result = JSON.parse(execFileSync(process.execPath, [require.resolve('./fengsheng-sim.cjs'), '2', '60629', '25', '1']));
    assert.equal(result.completed, 0);
    assert.deepEqual(result.skipped.map(s => [s.seed, s.steps]), [[60629, 1], [60630, 1]]);
    assert.deepEqual(result.counts, {});
});

test('v25 狙擊 uses public odds for a privately inspected card and identifies a BOT who burned both faction colors', () => {
    const reads = [];
    for (const incoming of ['紅', '黑']) {
        const g = skillTable(25, '老金', '閃靈', '六姐', '貝雷帽');
        const [observer, sniper, red, blue] = g.players;
        red.intel = [1, 2];
        blue.intel = [4, 5];
        g.transit = { cardId: findCard(c => c.name === '直達情報' && c.color === incoming), sender: blue.i,
            holder: red.i, intended: red.i, directTarget: red.i, delivery: '直達', knownTo: [blue.i, sniper.i],
            colorClues: [], receiptClues: [], visited: new Set() };
        g.observeSupport(sniper, red, '狙擊', 1);
        const first = g.roleProbs(observer, false)[sniper.i];
        assert.equal(first.潛伏戰線, 0);
        reads.push(first);
        g.observeSupport(sniper, blue, '狙擊', 4);
        assert.deepEqual(g.roleProbs(observer, false)[sniper.i], { 潛伏戰線: 0, 軍情處: 0, 打醬油: 1 });
    }
    assert.deepEqual(reads[0], reads[1]);
});

test('v24 keeps an intercepted direct away from a rival at two, even when the card is probably black', () => {
    for (const version of [23, 24]) {
        let blindScores;
        for (const color of ['藍', '黑']) {
            const g = factionTable(version, '情報處長', '老金', '六姐');
            const [ally, defender, sender] = g.players;
            const card = findCard((c) => c.name === '直達情報' && c.color === color);
            const intercept = findCard((c) => c.name === '截獲'), lure = findCard((c) => c.name === '調虎離山');
            sender.hand = [card];
            sender.intel = [4, 5, D.killMarkers[sender.i][0]];
            defender.hand = [lure];
            defender.intel = D.killMarkers[defender.i].slice(0, 2);
            ally.hand = [intercept];
            ally.intel = [D.killMarkers[ally.i][0]];
            beginEffect(g, g.transmitIntel(sender, card, defender.i));
            assert.equal(g.bot().key, 'accept');
            // Recreate the recorded refusal even though this BOT now wants to block it.
            choose(g, defender, 'reject');
            assert.equal(g.transit.holder, sender.i);
            if (version >= 24) assert.equal(g.bot().key, 'intercept/' + intercept);
            choose(g, ally, 'intercept/' + intercept);
            assert.equal(g.transit.holder, ally.i);
            assert.equal(g.prompt.seat, defender.i);
            assert.equal(g.transitColor(g.transit, defender.i), null);
            assert.ok(g.hiddenColorWeights(defender, sender, '直達', null, defender)[2] > 0.8);
            const lureOption = g.prompt.options.find((o) => o.card === lure);
            assert.equal(lureOption.nextRecipient, sender.i);
            const scores = g.prompt.options.map((o) => o.score);
            if (blindScores) assert.deepEqual(scores, blindScores);
            blindScores = scores;
            assert.equal(g.bot().key, version === 23 ? lureOption.key : 'pass');
            choose(g, defender, g.bot().key);
            assert.ok((version === 23 ? sender : ally).intel.includes(card));
            assert.equal(g.winner, version === 23 && color === '藍' ? sender.role : null);
        }
    }
});

test('v24 a direct lure can rescue a claimant from known black or return a winning color to an ally', () => {
    const lure = findCard((c) => c.name === '調虎離山'), intercept = findCard((c) => c.name === '截獲');
    for (const skill of ['換日', '亮劍']) {
        const rescue = skill === '換日';
        const g = factionTable(24, '刀鋒', '老金', '貝雷帽', '情報處長');
        const [red, mover, blue, observer] = g.players;
        const sender = rescue ? blue : red;
        const claimant = rescue ? red : observer;
        const address = rescue ? mover : blue;
        const card = findCard((c) => c.delivery === '文本' && c.color === '黑' && c.name === '退回');
        sender.hand = [card];
        sender.intel = rescue ? [4, 5] : [1, 2];
        mover.hand = [lure];
        claimant.hand = [intercept];
        claimant.intel = D.killMarkers[claimant.i].slice(0, 2);
        beginEffect(g, g.transmitIntel(sender, card, address.i, skill));
        choose(g, address, rescue ? 'reject' : 'accept');
        choose(g, claimant, 'intercept/' + intercept);
        assert.equal(g.transitColor(g.transit, mover.i), rescue ? '黑' : '紅');
        assert.equal(g.prompt.seat, mover.i);
        assert.equal(g.bot().key, 'lure/' + lure + '/' + claimant.i);
        choose(g, mover, g.bot().key);
        assert.equal(g.events.findLast((e) => e.kind === 'intel').seat, sender.i);
        assert.equal(g.intelCount(claimant, '黑'), 2);
        assert.ok(claimant.alive);
        assert.equal(g.winner, rescue ? null : sender.role);
    }
});

test('v24 leaves a voluntarily accepted direct in place using the mover’s evidence about the sender', () => {
    let blindScore;
    for (const swapHiddenRoles of [false, true]) {
        const g = factionTable(24, '情報處長', '老金', '六姐');
        const [claimant, mover, sender, , , other] = g.players;
        if (swapHiddenRoles) [sender.role, other.role] = [other.role, sender.role];
        for (const p of [sender, other]) {
            p.camp = D.camps[p.role];
            g.publicClues[p.i].confirmed = null;
        }
        g.publicClues[sender.i].roleEvidence.軍情處 = Math.log(3);
        sender.hand = [3];
        sender.intel = [4, 5];
        claimant.intel = D.killMarkers[claimant.i].slice(0, 2);
        mover.hand = [findCard((c) => c.name === '調虎離山')];
        beginEffect(g, g.transmitIntel(sender, 3, claimant.i));
        choose(g, claimant, 'accept');
        assert.equal(g.prompt.seat, mover.i);
        assert.equal(g.transit.intercepted, false);
        const enemyChance = g.roleProbs(mover)[sender.i].軍情處;
        assert.ok(enemyChance > 0.5 && enemyChance < 0.9);
        const score = g.prompt.options.find((o) => o.key.startsWith('lure/')).score;
        if (swapHiddenRoles) assert.equal(score, blindScore);
        blindScore = score;
        assert.equal(g.bot().key, 'pass');
        choose(g, mover, g.bot().key);
        assert.ok(claimant.intel.includes(3));
    }
});

test('v23 accepts a blind direct that could give the rival a third, including at two black', () => {
    for (const black of [0, 1, 2]) {
        let blindScores;
        for (const color of ['藍', '黑']) {
            const g = factionTable(23, '老鬼', '六姐', '大美女');
            const [holder, , sender] = g.players;
            for (const p of [sender, g.players[5]]) g.publicClues[p.i].confirmed = null;
            g.publicClues[sender.i].roleEvidence.軍情處 = Math.log(8);
            sender.intel = [4, 5];
            holder.intel = D.killMarkers[holder.i].slice(0, black);
            const card = findCard((c) => c.name === '直達情報' && c.color === color);
            sender.hand = [card];
            beginEffect(g, g.transmitIntel(sender, card, holder.i));
            const rival = g.roleProbs(holder)[sender.i].軍情處;
            assert.ok(rival >= 0.8 && rival < 1);
            assert.equal(g.transitColor(g.transit, holder.i), null);
            const scores = g.prompt.options.map((o) => o.score);
            if (blindScores) assert.deepEqual(scores, blindScores);
            blindScores = scores;
            assert.equal(g.bot().key, 'accept');
            choose(g, holder, g.bot().key);
            assert.ok(g.events.some((e) => e.kind === 'intel' && e.seat === holder.i && e.card === card));
            assert.equal(holder.alive, color !== '黑' || black < 2);
            assert.equal(g.winner, null);
        }
    }
    const old = factionTable(22, '老鬼', '六姐', '大美女'), [holder, , sender] = old.players;
    sender.intel = [4, 5];
    sender.hand = [3];
    holder.intel = D.killMarkers[holder.i].slice(0, 2);
    beginEffect(old, old.transmitIntel(sender, 3, holder.i));
    assert.equal(old.bot().key, 'reject');
    choose(old, holder, old.bot().key);
    assert.equal(old.winner, sender.role);
});

test('v23 distinguishes known black, an allied winning return and loss of the last faction member', () => {
    for (const scenario of ['known black', 'ally', 'last member']) {
        const g = factionTable(23, '老鬼', '六姐', '貝雷帽');
        const [holder, ally, rival] = g.players;
        const sender = scenario === 'ally' ? ally : rival;
        const card = scenario === 'ally' ? 0 : 6;
        sender.intel = scenario === 'ally' ? [1, 2] : [4, 5];
        holder.intel = D.killMarkers[holder.i].slice(0, 2);
        sender.hand = [card];
        if (scenario === 'last member') {
            for (const p of g.players) if (p !== holder && p.role === holder.role) p.alive = false;
            // The recipient has seen this sender repeatedly address them with black.
            g.shownSends[sender.i] = Array.from({ length: 8 }, () => ({ target: holder.i, delivery: '直達', locked: false, color: 2 }));
        }
        beginEffect(g, g.transmitIntel(sender, card, holder.i, scenario === 'known black' ? '換日' : null));
        assert.equal(g.transitColor(g.transit, holder.i), scenario === 'known black' ? '黑' : null);
        assert.equal(g.bot().key, 'reject', scenario);
        choose(g, holder, g.bot().key);
        assert.equal(g.winner, scenario === 'ally' ? holder.role : null);
    }
});

test('v23 does not bet on a lone rival voluntarily sending lethal black when a return of their color wins', () => {
    for (const duel of [false, true]) {
        const g = factionTable(23, '老鬼', '六姐', '大美女'), [holder, , sender] = g.players;
        for (const p of g.players) {
            if ((p !== sender && p.role === sender.role) || (duel && p !== holder && p.role === holder.role)) p.alive = false;
        }
        sender.intel = [4, 5, ...D.killMarkers[sender.i].slice(0, 2)];
        holder.intel = D.killMarkers[holder.i].slice(0, 2);
        sender.hand = [3, 0, 1, 2, 6, 7];
        // Three black sends to this same address predate the lethal return.
        g.shownSends[sender.i] = Array.from({ length: 3 }, () => ({ target: holder.i, delivery: '直達', locked: false, color: 2 }));
        beginEffect(g, g.transmitIntel(sender, 3, holder.i));
        assert.equal(g.transitColor(g.transit, holder.i), null);
        assert.equal(g.bot().key, 'accept');
        choose(g, holder, g.bot().key);
        assert.equal(g.winner, null);
        assert.ok(holder.intel.includes(3));
        assert.equal(g.shownSends[sender.i].at(-1).winOrDieReturn, true);
    }
});

test('v23 keeps 鬼手 for a decisive placement, then plays the winning card through the normal turn', () => {
    for (const [seat, count] of [[1, 0], [1, 1], [1, 2], [0, 2]]) {
        const g = factionTable(23, '老鬼', '六姐'), ghost = g.players[0], recipient = g.players[seat];
        ghost.hand = [0, 3];
        recipient.intel = [1, 2].slice(0, count);
        g.players[2].hand = [51]; // The opposing 調包 could contest a normal send.
        beginEffect(g, g.runTurn(ghost));
        assert.ok(g.prompt.options.some((o) => o.key === 'skill/鬼手'));
        if (count < 2) {
            assert.notEqual(g.bot().key, 'skill/鬼手');
            continue;
        }
        for (const expected of ['skill/鬼手', String(seat), '0']) {
            assert.equal(g.bot().key, expected);
            choose(g, ghost, g.bot().key);
        }
        assert.ok(ghost.usedOnce.鬼手);
        assert.equal(g.winner, ghost.role);
        assert.ok(!g.events.some((e) => e.kind === 'transmit' || e.kind === 'swap'));
    }
});

test('v23 老鬼 lets a teammate’s open black text return to 小馬哥 for 英雄本色', () => {
    const g = factionTable(23, '小馬哥', '老鬼', '職業殺手'), [ma, ghost, rival] = g.players;
    const card = findCard((c) => c.delivery === '文本' && c.color === '黑');
    ma.hand = [card];
    ma.intel = [6];
    rival.intel = D.killMarkers[rival.i].slice(0, 2);
    beginEffect(g, g.transmitIntel(ma, card));
    assert.equal(g.prompt.seat, ghost.i);
    assert.equal(g.bot().key, 'reject');
    choose(g, ghost, g.bot().key);
    while (g.prompt?.options.some((o) => o.key === 'reject')) choose(g, g.players[g.prompt.seat], 'reject');
    assert.match(g.prompt.text, /英雄本色/);
    assert.equal(g.intelCount(ma, '黑'), 2);
    assert.equal(g.bot().key, String(rival.i));
    choose(g, ma, g.bot().key);
    assert.equal(rival.alive, false);
    assert.deepEqual(ghost.intel, []);
});

test('v23 a BOT respects an ally choosing safe black and still swaps to prevent death or win immediately', () => {
    const cases = [
        ['小馬哥', 'accepted', 'pass'], ['禮服蒙面人', 'accepted', 'pass'], ['怪盜九九', 'accepted', 'pass'],
        ['小馬哥', 'lethal', 'swap'], ['小馬哥', 'winning', 'swap'], ['禮服蒙面人', 'full', 'swap'],
        ['怪盜九九', 'no donor', 'swap'], ['禮服蒙面人', 'forced', 'swap']
    ];
    for (const [hero, situation, expected] of cases) {
        const g = factionTable(23, hero, '職業殺手');
        const [holder, killer, rival] = g.players, sender = g.players[7];
        const card = findCard((c) => c.delivery === '文本' && c.color === '黑');
        const swap = findCard((c) => c.name === '調包' && c.color === '紅');
        sender.hand = [card];
        killer.hand = [swap];
        if (situation !== 'no donor') rival.hand = [5];
        g.pile = [6, 7, 8];
        holder.intel = D.killMarkers[holder.i].slice(0, situation === 'lethal' ? 2 : 1);
        if (situation === 'winning') holder.intel.push(1, 2);
        if (situation === 'full') holder.hand = [0, 1, 2, 3, 4, 9];
        if (situation === 'forced') g.lockedSeats.add(holder.i);
        beginEffect(g, g.transmitIntel(sender, card));
        if (situation !== 'forced') choose(g, holder, 'accept');
        assert.equal(g.prompt.seat, killer.i);
        assert.ok(g.prompt.options.some((o) => o.key === 'swap/' + swap));
        assert.equal(g.bot().key, expected === 'pass' ? 'pass' : 'swap/' + swap, hero + ' ' + situation);
        choose(g, killer, g.bot().key);
        if (situation === 'winning') assert.equal(g.winner, holder.role);
        if (situation === 'lethal') assert.ok(holder.alive && holder.intel.includes(swap));
        if (hero === '小馬哥' && situation === 'accepted') assert.match(g.prompt.text, /英雄本色/);
    }
});

test('v23 accepting visible true intel does not invite a teammate to swap in black for 英雄本色', () => {
    const g = factionTable(23, '小馬哥', '職業殺手');
    const [ma, killer] = g.players, sender = g.players[7];
    const card = findCard((c) => c.delivery === '文本' && c.color === '紅');
    sender.hand = [card];
    killer.hand = D.cards.filter((c) => c.name === '調包' && c.color === '黑').slice(0, 2).map((c) => c.id);
    beginEffect(g, g.transmitIntel(sender, card));
    choose(g, ma, 'accept');
    assert.equal(g.prompt.seat, killer.i);
    assert.ok(g.prompt.options.some((o) => o.key.startsWith('swap/')));
    assert.equal(g.bot().key, 'pass');
    choose(g, killer, g.bot().key);
    assert.deepEqual(ma.intel, [card]);
});

test('v22 譯電員 privately views the intel and draws once per receipt or replacement without a 破譯 card', () => {
    const g = skillTable(22, '譯電員', '大美女', '黑玫瑰', '六姐');
    const [reader, sender, swapper, observer] = g.players;
    const direct = D.cards.find((c) => c.name === '直達情報' && c.color === '藍').id;
    const swap = D.cards.find((c) => c.name === '調包').id;
    sender.hand = [direct];
    swapper.hand = [swap];
    g.pile = [1, 0];
    beginEffect(g, g.transmitIntel(sender, direct, reader.i));
    assert.match(D.skillsForVersion(22).速譯, /查看這張情報並摸一張牌/);
    assert.doesNotMatch(D.skillsForVersion(22).速譯, /破譯/);
    assert.match(D.skillsForVersion(21).速譯, /【破譯】/);
    for (const card of [direct, swap]) {
        assert.equal(g.view(reader.i).transit.cardId, null);
        assert.equal(g.view(reader.i).options.find((o) => o.key === 'suyi').label, '【速譯】查看這張情報');
        choose(g, reader, 'suyi');
        const event = g.events.findLast((e) => e.skill === '速譯');
        assert.match(event.text, /查看這張情報/);
        assert.equal(g.view(reader.i).intelHistory.find((f) => f.id === event.id).transit.cardId, card);
        assert.equal(g.move(reader.i, { key: 'suyi' }), false);
        if (card === direct) {
            assert.equal(g.view(observer.i).transit.cardId, null);
            assert.deepEqual(reader.hand, [0]);
            choose(g, reader, 'accept');
            choose(g, swapper, 'swap/' + swap);
        }
    }
    assert.deepEqual(reader.hand, [0, 1]);
    assert.deepEqual(reader.intel, [swap]);
    assert.equal(g.events.filter((e) => e.skill === '速譯').length, 2);
});

test('v21 independent 閃靈 reserves charges for collectors and pays for revealing a second color', () => {
    const g = skillTable(21);
    const sniper = g.players.find((p) => g.isBlocker(p));
    const red = g.players.find((p) => p.role === '潛伏戰線'), blue = g.players.find((p) => p.role === '軍情處');
    g.assignHero(sniper, '閃靈');
    g.turn = sniper.i;
    g.publicClues[red.i].confirmed = red.role;
    g.publicClues[blue.i].confirmed = blue.role;
    const ids = (color) => D.cards.filter((c) => c.color === color && c.delivery === '文本').map((c) => c.id);
    const reds = ids('紅'), blues = ids('藍');
    red.intel = [reds[0]];
    blue.intel = [blues[0]];
    assert.ok(g.sniperOption(sniper).score < 0);
    red.intel.push(reds[1]);
    assert.ok(g.sniperOption(sniper).score > 0);
    beginEffect(g, g.playSniper(sniper));
    assert.equal(g.bot().key, String(red.i));
    choose(g, sniper, red.i);
    choose(g, sniper, reds[1]);
    assert.equal(sniper.sniperUsesLeft, 2);
    assert.ok(g.sniperOption(sniper).score < 0);

    red.intel.push(reds[1]);
    blue.intel.push(blues[1]);
    const same = g.sniperCardBurnScore(sniper, red, reds[1]);
    assert.ok(g.sniperCardBurnScore(sniper, blue, blues[1]) < same);
    sniper.sniperUsesLeft = 1;
    assert.ok(g.sniperCardBurnScore(sniper, red, reds[1]) < same);
    g.transit = { holder: blue.i, sender: sniper.i, cardId: blues[2], faceUp: true, knownTo: [] };
    assert.ok(g.sniperCardBurnScore(sniper, blue, blues[1]) > same);
});

test('v21 a BOT sniper burning both true colors is strong evidence once, including burns on self', () => {
    for (const human of [false, true]) {
        const g = skillTable(21);
        const sniper = human ? g.players[0] : g.players.find((p) => g.isBlocker(p));
        const observer = g.players.find((p) => p !== sniper && !g.isBlocker(p));
        g.assignHero(sniper, '閃靈');
        g.turn = sniper.i;
        const cards = D.cards.filter((c) => c.color === '紅').slice(0, 2).map((c) => c.id);
        cards.push(findCard((c) => c.color === '藍'));
        sniper.intel = cards.slice();
        const burn = (id) => {
            beginEffect(g, g.playSniper(sniper));
            choose(g, sniper, sniper.i);
            choose(g, sniper, id);
            return g.roleProbs(observer)[sniper.i].打醬油;
        };
        const first = burn(cards[0]);
        assert.ok(first < 0.9);
        assert.equal(burn(cards[1]), first);
        const mixed = burn(cards[2]);
        if (human) assert.equal(mixed, 0);
        else assert.ok(mixed > 0.95 && mixed < 1);
        assert.equal(g.view(observer.i).players[sniper.i].role, null);
    }
});

test('v21 擊殺 prefers a faction opponent and passes over a near-certain independent even at two black', () => {
    for (const enemyAlive of [true, false]) {
        const g = skillTable(21, '職業殺手'), [killer] = g.players;
        const other = g.players.find((p) => g.isBlocker(p));
        const rival = g.players.find((p) => !g.isBlocker(p) && p.role !== killer.role);
        g.publicClues[other.i].roleEvidence.打醬油 = Math.log(500);
        for (const p of g.players) {
            if (p === other || p === killer) continue;
            if (!g.isBlocker(p) && p.role === killer.role) g.publicClues[p.i].confirmed = p.role;
            else if (p !== rival || !enemyAlive) p.alive = false;
        }
        other.intel = D.killMarkers[other.i].slice(0, 2);
        assert.ok(g.likelyIndependent(killer, other));
        if (enemyAlive) assert.ok(g.roleProbs(killer)[other.i].打醬油 < 1);
        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        assert.ok(g.prompt.options.some((o) => o.target === other.i));
        assert.equal(g.bot().key, enemyAlive ? String(rival.i) : 'pass');
    }
});

test('v21 偷天 skips irrelevant intel, denies a potential third and accounts for the upcoming draw', () => {
    const g = skillTable(21, '貝雷帽'), [beret] = g.players;
    const ally = g.players.find((p) => p !== beret && p.role === beret.role);
    const enemy = g.players.find((p) => !g.isBlocker(p) && p.role !== beret.role);
    const neutral = g.players.find((p) => g.isBlocker(p));
    for (const p of g.players) {
        g.publicClues[p.i].confirmed = p.role;
        p.hand = [0, 1, 2, 3, 4, 5];
    }
    beret.hand = [0, 1, 2, 3];
    const color = D.campColors[enemy.role];
    const ids = D.cards.filter((c) => c.color === color && c.id > 5).map((c) => c.id);
    neutral.intel = ids.slice(0, 2);
    ally.intel = [ids[2]]; // This color cannot win for its holder.
    beginEffect(g, g.takeTableIntel(beret));
    assert.equal(g.bot().key, 'pass');
    choose(g, beret, 'pass');
    enemy.intel = ids.slice(3, 5);
    ally.hand = [];
    beginEffect(g, g.takeTableIntel(beret));
    assert.equal(g.bot().key, String(enemy.i));
    choose(g, beret, enemy.i);
    choose(g, beret, enemy.intel[0]);
    assert.equal(g.bot().key, String(ally.i));
    choose(g, beret, ally.i);
    assert.equal(g.intelCount(enemy, color), 1);
    assert.equal(ally.hand.length, 1);
    assert.equal(g.tableIntelHandValue(beret, beret), 0);
    g.pile = [];
    assert.ok(g.tableIntelHandValue(beret, beret) > 0);
});

test('v20 a lethal 擊殺 lets 小馬哥 use or pass 英雄本色 before victory', () => {
    for (const use of [true, false]) {
        const g = skillTable(20, '小馬哥', '黑玫瑰', '職業殺手'), [ma, , killer] = g.players;
        assert.notEqual(ma.role, killer.role);
        for (const p of g.players) p.alive = p === ma || p === killer;
        const black = D.cards.filter((c) => c.color === '黑' && c.name !== '直達情報').map((c) => c.id);
        ma.intel = black.slice(0, 2);
        killer.intel = black.slice(2, 4);
        beginEffect(g, g.runTurn(killer));
        choose(g, killer, ma.i);

        const view = g.view(ma.i);
        assert.equal(view.players[ma.i].alive, false);
        assert.equal(view.over, false);
        assert.deepEqual(view.turn, [ma.i]);
        assert.match(view.prompt, /陣亡.*英雄本色/);
        assert.deepEqual(view.options.map((o) => o.key), [String(killer.i), 'pass']);
        choose(g, ma, use ? killer.i : 'pass');

        const events = g.events.filter((e) => e.skill || e.kind === 'death' || e.kind === 'victory');
        assert.deepEqual(events.map((e) => e.skill || e.kind), use ?
            ['擊殺', 'death', '英雄本色', 'death', 'victory'] : ['擊殺', 'death', 'victory']);
        assert.equal(g.winner, killer.role);
        assert.equal(g.intelCount(killer, '黑'), use ? 3 : 2);
        assert.ok(!g.events.some((e) => e.kind === 'draw' && e.seat === ma.i));
    }
});

test('v20 英雄本色 also triggers once after a 擊殺 rescue and retains the v19 replay timing', () => {
    for (const version of [19, 20]) {
        const g = skillTable(version, '小馬哥', '職業殺手', '黑玫瑰'), [ma, killer, target] = g.players;
        ma.intel = D.cards.filter((c) => c.color === '黑' && c.name === '退回').map((c) => c.id);
        const burn = findCard((c) => c.name === '燒毀');
        ma.hand = [burn];
        beginEffect(g, g.runTurn(killer));
        choose(g, killer, ma.i);
        assert.match(g.prompt.text, /燒毀.*自救/);
        choose(g, ma, 'rescue/' + burn);
        assert.ok(ma.alive);
        assert.equal(g.intelCount(ma, '黑'), 2);
        if (version === 20) {
            assert.equal(g.prompt.seat, ma.i);
            assert.match(g.prompt.text, /英雄本色/);
            choose(g, ma, target.i);
            assert.deepEqual(target.intel, [D.blackMarkers[target.i][0]]);
        }
        assert.equal(g.prompt.seat, killer.i);
        assert.equal(g.events.filter((e) => e.skill === '英雄本色').length, version === 20 ? 1 : 0);
        assert.ok(!g.events.some((e) => e.kind === 'draw' && e.seat === ma.i));
    }
});

test('v20 英雄本色 checks the color of intel placed by 鬼手', () => {
    for (const color of ['紅', '藍', '黑']) {
        const g = skillTable(20, '小馬哥', '老鬼'), [ma, ghost] = g.players;
        const card = findCard((c) => c.color === color && c.name === '退回');
        g.turn = ghost.i;
        ghost.hand = [card];
        beginEffect(g, g.playGhostHand(ghost));
        choose(g, ghost, ma.i);
        choose(g, ghost, card);
        assert.deepEqual(ma.intel, [card]);
        if (color === '黑') {
            assert.match(g.view(ma.i).prompt, /英雄本色/);
            choose(g, ma, ghost.i);
            assert.deepEqual(ghost.intel, [D.blackMarkers[ghost.i][0]]);
        }
        assert.equal(g.prompt, null);
        assert.deepEqual(ma.hand, []);
    }
});

test('v19 any of the eight seats can open without moving players or changing draft order', () => {
    for (const humanSeats of [[0], [0, 2, 5]]) {
        const seats = botSeats(8).map((p, i) => ({ ...p, ai: !humanSeats.includes(i) }));
        const starters = new Set();
        for (let sample = 0; sample < 32; sample++) {
            const g = new Match(seats, 1 + sample * 9973, 19);
            const starter = g.view(0).active;
            starters.add(starter);
            for (const [i, seat] of humanSeats.entries()) {
                const view = g.view(seat);
                assert.equal(view.active, starter);
                assert.deepEqual(view.turn, [seat]);
                assert.ok(g.move(seat, { hero: ['黑玫瑰', '老鬼', '六姐'][i] }));
            }
            assert.deepEqual(g.players.map(({ name, ai }) => ({ name, ai })), seats);
            const deal = g.events.find((e) => e.kind === 'deal');
            assert.equal(deal.seat, starter);
            assert.ok(deal.text.includes('由 ' + (starter + 1) + ' 號先行'));
            assert.equal(g.events.find((e) => e.kind === 'turn').seat, starter);
        }
        assert.deepEqual([...starters].sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
    }
});

test('v19 play wraps from seat eight to one and restores its starter when replaying either rules version', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 11, 19);
    assert.equal(g.view(0).active, 7);
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    assert.ok(g.move(0, { hero: '黑玫瑰' }));
    assert.equal(g.prompt.seat, 7);
    assert.deepEqual(g.players.map((p) => p.hand.length), [3, 3, 3, 3, 3, 3, 3, 5]);
    const opening = structuredClone(g.record());
    while (g.turnNo < 3) {
        assert.ok(g.prompt && g.actions.length < 100);
        choose(g, g.players[g.prompt.seat], g.bot().key);
    }
    assert.deepEqual(g.events.filter((e) => e.kind === 'turn').map((e) => e.seat), [7, 0, 1]);
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    assert.equal(Match.replay(opening).turn, 7);
    const previous = new Match(seats, 11, 18);
    assert.ok(previous.move(0, { hero: '黑玫瑰' }));
    assert.equal(previous.turn, 0);
    assert.deepEqual(Match.replay(previous.record()).view(0), previous.view(0));
});

test('v18 狙擊 spends one of three uses per burn across layout, contest and later turns', () => {
    const g = skillTable(18, '閃靈', '黑玫瑰', '大美女'), [sniper, a, b, dead] = g.players;
    const [red, blue] = ['紅', '藍'].map((color) => findCard((c) => c.name === '退回' && c.color === color));
    const marker = D.blackMarkers[0][0];
    sniper.intel = [marker];
    a.intel = [red, blue];
    dead.alive = false;
    dead.intel = [20];
    beginEffect(g, g.runTurn(sniper));
    choose(g, sniper, 'skill/狙擊');
    assert.deepEqual(g.prompt.options.filter((o) => o.target != null).map((o) => o.target), [sniper.i, a.i]);
    choose(g, sniper, 'cancel');
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, a.i);
    choose(g, sniper, 'cancel');
    assert.ok(sniper.concealed && sniper.sniperUsesLeft === 3);

    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, sniper.i);
    choose(g, sniper, marker);
    assert.deepEqual(sniper.intel, []);
    assert.ok(!sniper.concealed && !g.discard.includes(marker));
    assert.equal(g.view(a.i).players[sniper.i].sniperUsesLeft, 2);
    const send = sniper.hand[0];
    choose(g, sniper, 'send/' + send);
    choose(g, sniper, b.i);
    choose(g, b, 'accept');
    assert.equal(g.phase, '爭奪');
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, a.i);
    choose(g, sniper, red);
    choose(g, sniper, 'pass');
    if (g.prompt) choose(g, sniper, 'pass'); // End-of-turn discard.
    assert.deepEqual(b.intel, [send]);
    assert.deepEqual(a.intel, [blue]);

    beginEffect(g, g.runTurn(b));
    assert.equal(g.sniperOption(sniper), null);
    assert.equal(g.move(sniper.i, { key: 'skill/狙擊' }), false);
    beginEffect(g, g.runTurn(sniper));
    assert.equal(sniper.sniperUsesLeft, 1);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, a.i);
    choose(g, sniper, blue);
    assert.deepEqual(a.intel, []);
    assert.ok(g.discard.includes(red) && g.discard.includes(blue));
    assert.equal(g.move(sniper.i, { key: 'skill/狙擊' }), false);
    const burns = g.events.filter((e) => e.kind === 'burn');
    const history = g.view(sniper.i).publicSeatHistory[sniper.i];
    assert.deepEqual(burns.map((e) => [e.target, history.findLast((s) => s.id <= e.id).sniperUsesLeft]),
        [[sniper.i, 2], [a.i, 1], [a.i, 0]]);
});

test('v18 keeps 狙擊 hidden during the draft and restores its remaining uses and pending choice on replay', () => {
    const seats = botSeats(8);
    seats[0].ai = seats[1].ai = false;
    const g = new Match(seats, 50, 18);
    const sniper = g.players[0];
    assert.ok(g.move(0, { hero: '閃靈' }));
    assert.equal(g.view(1).players[0].sniperUsesLeft, undefined);
    assert.ok(g.move(1, { hero: '黑玫瑰' }));
    while (g.prompt && !g.prompt.options.some((o) => o.skill === '狙擊')) {
        assert.ok(g.actions.length < 200);
        choose(g, g.players[g.prompt.seat], g.bot().key);
    }
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, sniper.i);
    choose(g, sniper, sniper.intel[0]);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, g.prompt.options.find((o) => o.target != null).target);
    const replay = Match.replay(g.record());
    assert.equal(replay.view(1).players[0].sniperUsesLeft, 2);
    assert.deepEqual(replay.view(0).options, g.view(0).options);
    const card = g.prompt.options.find((o) => o.card != null).card;
    choose(g, sniper, card);
    choose(replay, replay.players[0], card);
    assert.equal(sniper.sniperUsesLeft, 1);
    assert.deepEqual(replay.view(0), g.view(0));
});

test('v18 攻守兼備 draws two after each successful interference, up to six in hand', () => {
    const g = skillTable(18, '大美女', '致命香水'), [sender, perfume] = g.players;
    const [text, reverse, intercept, swap] = ['真偽莫辨', '退回', '截獲', '調包'].map((name) => findCard((c) => c.name === name));
    sender.hand = [text];
    perfume.hand = [reverse, intercept, swap, 12];
    beginEffect(g, g.transmitIntel(sender, text));
    choose(g, perfume, 'tuihui/' + reverse);
    assert.equal(perfume.hand.length, 5);
    choose(g, perfume, 'intercept/' + intercept);
    assert.equal(perfume.hand.length, 6);
    choose(g, perfume, 'swap/' + swap);
    assert.equal(perfume.hand.length, 6);
    assert.deepEqual(g.events.filter((e) => e.kind === 'draw' && e.seat === perfume.i).map((e) => e.count), [2, 2, 1]);
    assert.match(D.skillsForVersion(17).攻守兼備, /摸三張牌/);
    assert.match(D.skillsForVersion(18).攻守兼備, /摸兩張牌/);
});

test('v17 英雄本色 offers one free placement without drawing, including a return, a random deal and death', () => {
    for (const source of ['send', 'return', 'deal', 'lethal', 'skip', 'placement']) {
        const g = skillTable(17, '小馬哥', '黑玫瑰', '大美女', '老槍', '六姐', '閃靈', '情報處長', '老鬼');
        const [ma, sender, target] = g.players;
        const black = findCard((c) => c.name === '直達情報' && c.color === '黑');
        ma.hand = [18];
        g.pile = [0, 1];
        if (source === 'deal') {
            const deals = D.cards.filter((c) => c.color === '黑').slice(0, 8).map((c) => c.id);
            g.pile.push(...deals);
            beginEffect(g, g.resolveZhenwei(sender, findCard((c) => c.name === '真偽莫辨')));
        } else if (source === 'placement') {
            beginEffect(g, g.receiveIntel(ma, black, sender));
            assert.equal(g.prompt, null);
        } else if (source === 'return') {
            ma.hand.push(black);
            beginEffect(g, g.transmitIntel(ma, black, sender.i));
            choose(g, sender, 'reject');
        } else {
            if (source === 'lethal') ma.intel = [7, 8];
            sender.hand = [black];
            beginEffect(g, g.transmitIntel(sender, black, ma.i));
            choose(g, ma, 'accept');
        }
        if (source !== 'placement') {
            assert.match(g.prompt.text, /英雄本色/);
            assert.deepEqual(ma.hand, [18]);
            assert.equal(ma.alive, source !== 'lethal');
            choose(g, ma, source === 'skip' ? 'pass' : target.i);
        }
        const placed = source !== 'placement' && source !== 'skip';
        assert.equal(target.intel.filter((id) => g.cards[id].marker).length, Number(placed));
        assert.equal(g.events.filter((e) => e.skill === '英雄本色').length, Number(placed));
        assert.ok(!g.events.some((e) => e.kind === 'draw' && e.seat === ma.i));
        assert.deepEqual(g.pile, [0, 1]);
        assert.deepEqual(ma.hand, source === 'lethal' ? [] : [18]);
    }
    assert.match(D.skillsForVersion(16).英雄本色, /摸一張牌/);
    assert.doesNotMatch(D.skillsForVersion(17).英雄本色, /摸/);
});

test('v17 拷問 steals the probe target’s card first, then draws up to two within the hand limit', () => {
    for (const [kept, action] of [[0, 'yes'], [4, 'yes'], [5, 'yes'], [0, 'pass'], [0, 'empty']]) {
        const g = skillTable(17, '六姐', '黑玫瑰', '大美女', '老鬼', '老槍', '閃靈', '小馬哥', '怪盜九九');
        const [sister, target, observer] = g.players;
        const hit = action === 'empty';
        const role = hit ? target.role : ['潛伏戰線', '軍情處'].find((r) => r !== target.role);
        const probe = findCard((c) => D.probeKinds[c.probe]?.targetRole === role && D.probeKinds[c.probe].effect === 'discard');
        const stolen = findCard((c) => c.name === '破譯');
        const keptCards = [18, 19, 20, 21, 22].slice(0, kept);
        sister.hand = [...keptCards, probe];
        target.hand = [stolen];
        g.pile = [0, 1, 2];
        beginEffect(g, g.useFunctionCard(sister, probe, g.resolveProbe(sister, probe, target)));
        if (hit) choose(g, target, stolen); // The probe itself discards the target's last card.
        else {
            assert.match(g.prompt.text, /隨機抽取.*再從牌庫摸牌/);
            choose(g, sister, action);
        }
        assert.equal(g.prompt, null);
        const activated = action === 'yes';
        const draws = activated ? [2, 1].slice(0, Math.min(2, 5 - kept)) : [];
        assert.deepEqual(sister.hand, activated ? [...keptCards, stolen, ...draws] : keptCards);
        assert.deepEqual(target.hand, action === 'pass' ? [stolen] : []);
        assert.deepEqual(g.pile, [0, 1, 2].slice(0, 3 - draws.length));
        const skill = g.events.find((e) => e.skill === '拷問');
        assert.equal(!!skill, activated);
        if (skill) {
            assert.ok(skill.id > g.events.find((e) => e.kind === 'probe').id);
            assert.equal(skill.target, target.i);
            assert.equal(skill.card, undefined);
            assert.equal(g.events.find((e) => e.id === skill.id + 1).count, draws.length);
            assert.equal(g.view(observer.i).players[sister.i].hand, undefined);
        }
    }
    assert.deepEqual(D.heroesForVersion(17).六姐.skills, ['拷問']);
});

test('v17 狙擊 can burn one intel apiece from A and B in the contest even when A still holds another intel', () => {
    const g = skillTable(17, '閃靈', '黑玫瑰', '大美女'), [sniper, a, b] = g.players;
    const send = 0;
    sniper.hand = [send];
    a.intel = [18, 19];
    b.intel = [21];
    beginEffect(g, g.transmitIntel(sniper, send, a.i));
    choose(g, a, 'accept');
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, a.i);
    choose(g, sniper, 18);
    assert.match(g.prompt.text, /第二張可換人/);
    assert.deepEqual(g.prompt.options.filter((o) => o.target != null).map((o) => o.target), [a.i, b.i]);
    choose(g, sniper, b.i);
    choose(g, sniper, 21);
    assert.deepEqual(a.intel, [19, send]);
    assert.deepEqual(b.intel, []);
    assert.deepEqual(g.events.filter((e) => e.kind === 'burn').map((e) => [e.target, e.card]), [[a.i, 18], [b.i, 21]]);
    assert.ok(sniper.usedOnce.狙擊 && !g.sniperOption(sniper));
});

test('v16 鬼手 may target its owner and replays both the pending card choice and the spent skill', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 50, 16);
    g.move(0, { hero: '老鬼' });
    const ghost = g.players[0], id = ghost.hand[0];
    assert.deepEqual(g.view(0).players[0].skills, ['鬼手', '城府']);
    choose(g, ghost, 'skill/鬼手');
    choose(g, ghost, 0);
    assert.equal(g.view(0).options.find((o) => o.card === id).preview.holder, 0);
    const pending = Match.replay(g.record());
    choose(g, ghost, 'cancel');
    assert.deepEqual(ghost.usedOnce, {});
    choose(g, ghost, 'skill/鬼手');
    choose(g, ghost, 0);
    choose(g, ghost, id);
    choose(pending, pending.players[0], id);
    assert.deepEqual(ghost.intel, [id]);
    assert.ok(!ghost.hand.includes(id) && ghost.usedOnce.鬼手);
    assert.deepEqual(pending.players, g.players);
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    assert.ok(!g.buildPlayOptions(ghost).some((o) => o.skill === '鬼手'));
});

test('v16 城府 draws on targeting, 拷問 draws from the deck on hit or miss, and 隔牆有耳 is automatic', () => {
    for (const hit of [true, false]) {
        const g = skillTable(16, '六姐', '老鬼', '情報處長'), [sister, ghost, chief] = g.players;
        const role = hit ? ghost.role : ['潛伏戰線', '軍情處'].find((r) => r !== ghost.role);
        const id = findCard((c) => D.probeKinds[c.probe]?.targetRole === role && D.probeKinds[c.probe].effect === 'discard');
        sister.hand = [id];
        chief.intel = [findCard((c) => c.name === '退回' && c.color === '紅')];
        beginEffect(g, g.useFunctionCard(sister, id, g.resolveProbe(sister, id, ghost)));
        assert.equal(ghost.hand.length, 2);
        assert.ok(!ghost.concealed && !ghost.usedOnce.鬼手);
        if (hit) choose(g, ghost, ghost.hand[0]);
        const targetHand = ghost.hand.slice();
        assert.match(g.prompt.text, /拷問/);
        choose(g, sister, 'yes');
        assert.equal(g.prompt, null);
        assert.equal(sister.hand.length, 2);
        assert.deepEqual(ghost.hand, targetHand);
        assert.equal(chief.hand.length, 1);
        assert.equal(chief.intel.length, 1);
        assert.deepEqual(g.events.filter((e) => e.kind === 'skill').map((e) => e.skill), ['城府', '拷問', '隔牆有耳']);
        assert.equal(sister.probeResults.get(ghost.i).role, hit ? ghost.role : null);
        assert.equal(g.view(chief.i).players[ghost.i].probeResult, undefined);
    }
    const g = skillTable(16, '情報處長', '六姐'), [chief, other] = g.players;
    passOptionalSkills(g.resolveProbe(chief, findCard((c) => c.probe === 'redDraw'), other));
    assert.equal(chief.hand.length, 1);
    assert.deepEqual(g.heroes.六姐.skills, ['拷問']);
});

test('v16 合謀 can choose self every turn and 英雄 draws three for a survivor or a dying agent’s beneficiary', () => {
    const gunGame = skillTable(16, '老槍'), gun = gunGame.players[0];
    for (const target of [gun, gunGame.players[1]]) {
        beginEffect(gunGame, gunGame.runTurn(gun));
        assert.match(gunGame.prompt.text, /合謀/);
        const before = target.hand.length;
        choose(gunGame, gun, target.i);
        assert.equal(target.hand.length, Math.min(6, before + 2));
    }
    for (const dies of [false, true]) {
        const g = skillTable(16, '禮服蒙面人'), [mask, other] = g.players;
        const black = D.cards.filter((c) => c.color === '黑' && c.name === '截獲').map((c) => c.id);
        if (dies) mask.intel = black.slice(0, 2);
        beginEffect(g, g.receiveIntel(mask, black[2], other));
        assert.equal(mask.alive, !dies);
        assert.match(g.prompt.text, /英雄/);
        choose(g, mask, dies ? other.i : 'yes');
        assert.equal((dies ? other : mask).hand.length, 3);
    }
});

test('v16 狙擊 is one own-turn activation with independent targets, cancellable before the first burn', () => {
    for (const second of ['same', 'other', 'stop']) {
        const g = skillTable(16, '閃靈'), [sniper, a, b] = g.players;
        const [red, blue, black] = ['紅', '藍', '黑'].map((color) => findCard((c) => c.color === color && c.name === '退回'));
        a.intel = [red, black];
        b.intel = [blue];
        beginEffect(g, g.runTurn(sniper));
        choose(g, sniper, 'skill/狙擊');
        choose(g, sniper, a.i);
        choose(g, sniper, 'cancel');
        assert.deepEqual(sniper.usedOnce, {});
        choose(g, sniper, 'skill/狙擊');
        choose(g, sniper, a.i);
        choose(g, sniper, red);
        assert.ok(g.view(b.i).players[sniper.i].usedOnce.狙擊);
        assert.deepEqual(a.intel, [black]);
        if (second === 'stop') choose(g, sniper, 'done');
        else {
            choose(g, sniper, second === 'same' ? a.i : b.i);
            choose(g, sniper, second === 'same' ? black : blue);
        }
        assert.deepEqual(a.intel, second === 'same' ? [] : [black]);
        assert.deepEqual(b.intel, second === 'other' ? [] : [blue]);
        assert.equal(g.move(sniper.i, { key: 'skill/狙擊' }), false);
        beginEffect(g, g.runTurn(sniper));
        assert.ok(!g.prompt.options.some((o) => o.skill === '狙擊'));
    }
});

test('v16 亮劍 converts each probe to camp-colored direct intel and restores the printed card when it leaves play', () => {
    const g = skillTable(16, '刀鋒'), [blade, target] = g.players;
    for (const c of D.cardsForVersion(16).filter((c) => c.name === '試探' || c.name === '退回')) {
        assert.equal(g.directSendSkill(blade, c), '亮劍');
        for (const color of ['紅', '藍']) {
            const face = g.cards[D.bladeFace(c.id, color)];
            assert.deepEqual([face.color, face.delivery, face.printedId], [color, '直達', c.id]);
        }
    }
    const probe = findCard((c) => c.probe && c.color === '黑');
    blade.hand = [probe];
    beginEffect(g, g.runTurn(blade));
    choose(g, blade, 'sendDirect/' + probe);
    choose(g, blade, target.i);
    assert.equal(g.view(target.i).transit.cardId, null);
    choose(g, target, 'reject');
    const [face] = blade.intel;
    assert.equal(g.cards[face].color, D.campColors[blade.role]);
    assert.ok(g.moveToHand(target, blade.intel, face));
    assert.deepEqual(target.hand, [probe]);
    assert.ok(!g.events.some((e) => e.kind === 'probe'));
});

test('v16 擊殺 places a free, burnable black before drawing, with receipt skills, rescue and death', () => {
    for (const result of ['receive', 'rescue', 'death', 'self']) {
        const g = skillTable(16, '職業殺手', '怪盜九九'), [killer, thief, other] = g.players;
        const target = result === 'self' ? killer : thief;
        const reserve = findCard((c) => c.name === '破譯');
        other.hand = [reserve];
        if (result !== 'receive') target.intel = D.cards.filter((c) => c.name === '退回' && c.color === '黑').slice(0, 2).map((c) => c.id);
        const rescue = findCard((c) => c.name === '燒毀');
        if (result === 'rescue') target.hand = [rescue];
        beginEffect(g, g.runTurn(killer));
        assert.match(g.prompt.text, /擊殺/);
        assert.deepEqual(killer.hand, []);
        choose(g, killer, target.i);
        const marker = g.events.find((e) => e.placing).card;
        assert.ok(g.cards[marker].marker && g.cards[marker].name === '擊殺');
        if (result === 'rescue') choose(g, target, 'rescue/' + rescue);
        if (['receive', 'rescue'].includes(result)) {
            assert.match(g.prompt.text, /陽謀/);
            choose(g, thief, other.i);
            assert.deepEqual(thief.hand, [reserve]);
        }
        assert.equal(target.intel.includes(marker), result !== 'rescue');
        assert.equal(target.alive, ['receive', 'rescue'].includes(result));
        assert.ok(!g.discard.includes(marker) && !g.pile.includes(marker));
        assert.equal(killer.hand.length, result === 'self' ? 0 : 2);
        assert.ok(!g.events.some((e) => e.kind === 'transmit' || e.skill === '連擊'));
    }
});

test('v16 陽謀 works on a returned send and senderless black, while 陰謀 needs a black send to another seat', () => {
    const g = skillTable(16, '怪盜九九'), [thief, receiver, source] = g.players;
    const [first, second, third] = D.cards.filter((c) => c.name === '截獲' && c.color === '黑').map((c) => c.id);
    const direct = findCard((c) => c.name === '直達情報' && c.color === '黑');
    source.hand = D.cardsForVersion(16).filter((c) => c.probe && c.color === '紅').map((c) => c.id);
    thief.hand = [direct];
    beginEffect(g, g.transmitIntel(thief, direct, receiver.i));
    choose(g, receiver, 'reject');
    assert.match(g.prompt.text, /陽謀/);
    choose(g, thief, source.i);
    beginEffect(g, g.receiveIntel(thief, first));
    assert.match(g.prompt.text, /陽謀/);
    choose(g, thief, 'pass');
    beginEffect(g, g.receiveIntel(receiver, second, thief));
    assert.equal(g.prompt, null);
    beginEffect(g, g.receiveIntel(receiver, third, thief, { dealtRandomly: true }));
    assert.match(g.prompt.text, /陰謀/);
    choose(g, thief, source.i);
    assert.deepEqual(g.events.filter((e) => e.kind === 'skill').map((e) => e.skill), ['陽謀', '陰謀']);
});

test('v16 偷天 moves one true intel to any living hand with room before the normal draw', () => {
    const g = skillTable(16, '貝雷帽'), [beret, owner, receiver, full, dead] = g.players;
    const printed = findCard((c) => c.probe && c.color === '黑');
    const converted = D.bladeFace(printed, '紅');
    const blue = findCard((c) => c.name === '破譯' && c.color === '藍');
    owner.intel = [converted, blue];
    beret.intel = [findCard((c) => c.name === '退回' && c.color === '藍')];
    receiver.intel = [findCard((c) => c.name === '退回' && c.color === '黑')];
    full.hand = [12, 13, 14, 15, 16, 17];
    dead.alive = false;
    beginEffect(g, g.runTurn(beret));
    assert.deepEqual(g.prompt.options.filter((o) => o.target != null).map((o) => o.target), [beret.i, owner.i]);
    choose(g, beret, owner.i);
    assert.deepEqual(g.prompt.options.filter((o) => o.card != null).map((o) => o.card), [converted, blue]);
    choose(g, beret, converted);
    assert.ok(!g.prompt.options.some((o) => o.target === full.i || o.target === dead.i));
    choose(g, beret, receiver.i);
    assert.deepEqual(receiver.hand, [printed]);
    assert.deepEqual(owner.intel, [blue]);
    assert.equal(beret.hand.length, 2);
    assert.equal(g.events.filter((e) => e.kind === 'draw').length, 1);
    beginEffect(g, g.runTurn(beret));
    const [own] = beret.intel;
    choose(g, beret, beret.i);
    choose(g, beret, beret.i);
    assert.ok(beret.hand.includes(own));
    assert.deepEqual(beret.intel, []);
});

test('v16 every successful interference with another sender rewards 香水 and 老金, including three on the same intel', () => {
    const g = skillTable(16, '老金', '致命香水'), [jin, perfume] = g.players;
    const text = findCard((c) => c.name === '真偽莫辨');
    const reverse = findCard((c) => c.name === '退回');
    const intercept = findCard((c) => c.name === '截獲');
    const swap = findCard((c) => c.name === '調包');
    jin.hand = [text];
    perfume.hand = [reverse, intercept, swap];
    beginEffect(g, g.transmitIntel(jin, text));
    choose(g, perfume, 'tuihui/' + reverse);
    assert.deepEqual([perfume.hand.length, jin.hand.length], [5, 6]);
    choose(g, perfume, 'intercept/' + intercept);
    assert.equal(perfume.hand.length, 6);
    choose(g, perfume, 'swap/' + swap);
    assert.equal(perfume.hand.length, 6);
    assert.deepEqual(jin.usedOnce, {});
    assert.deepEqual(perfume.intel, [swap]);
    assert.deepEqual(g.events.filter((e) => e.kind === 'skill').map((e) => e.skill),
        ['攻守兼備', '棄卒保帥', '攻守兼備', '棄卒保帥', '攻守兼備', '棄卒保帥']);

    const next = skillTable(16, '老金', '大美女', '致命香水'), [sender, holder, actor] = next.players;
    const lure = findCard((c) => c.name === '調虎離山');
    sender.hand = [0];
    actor.hand = [lure];
    beginEffect(next, next.transmitIntel(sender, 0, holder.i));
    choose(next, holder, 'accept');
    choose(next, actor, 'lure/' + lure + '/' + holder.i);
    assert.deepEqual([actor.hand.length, sender.hand.length], [3, 6]);
    assert.deepEqual(sender.intel, [0]);
});

test('v16 refusing, decrypting and changing one’s own send do not trigger interference rewards', () => {
    for (const hero of ['老金', '致命香水']) {
        const g = skillTable(16, hero, '黑玫瑰'), [sender, holder] = g.players;
        const swap = findCard((c) => c.name === '調包' && c.color === '藍');
        const decrypt = findCard((c) => c.name === '破譯');
        sender.hand = [0, swap];
        holder.hand = [decrypt];
        beginEffect(g, g.transmitIntel(sender, 0, holder.i));
        choose(g, holder, 'poyi/' + decrypt);
        choose(g, holder, 'reject');
        choose(g, sender, 'swap/' + swap);
        assert.deepEqual(sender.hand, []);
        assert.deepEqual(sender.intel, [swap]);
        assert.ok(!g.events.some((e) => e.skill === '棄卒保帥' || e.skill === '攻守兼備'));
    }
});

test('seeded eight-seat games conserve every physical card and replay both recycled and newly issued decks', () => {
    for (const [version, seed] of [[16, 4], [34, 17], [35, 4], [35, 17], [36, 4], [36, 17], [37, 4], [37, 17]]) {
        const g = new Match(botSeats(8), seed, version);
        while (!g.winner) {
            assert.ok(g.prompt && g.actions.length < 1200);
            assert.ok(g.prompt.options.every((o) => !Number.isNaN(o.score)));
            choose(g, g.players[g.prompt.seat], g.bot().key);
            assert.ok(g.players.every((p) => p.hand.length <= D.handLimitForVersion(version)));
        }
        const intel = g.players.flatMap((p) => p.intel);
        assert.equal(new Set(intel).size, intel.length);
        const printed = intel.filter((id) => !g.cards[id].marker).map((id) => g.cards[id].printedId ?? id);
        const cards = [...g.pile, ...g.discard, ...g.players.flatMap((p) => p.hand), ...printed];
        const base = D.cardsForVersion(version);
        const extra = g.cards.slice(D.facesForVersion(version).length).filter(c => !c.marker && c.printedId == null);
        const issued = version >= 35 ? 1 + g.events.filter(e => e.kind === 'shuffle').length : 1;
        assert.equal(cards.length, base.length * issued);
        assert.deepEqual(cards.sort((a, b) => a - b), [...base, ...extra].map(c => c.id));
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.view(0), g.view(0));
        assert.deepEqual(replay.cards, g.cards);
    }
});

test('v15 deals three of each camp and two independent BOTs, with ordinary skills and hidden hands', () => {
    const neutralSeats = new Set(), humanRoles = new Set();
    for (let seed = 1; seed <= 12; seed++) {
        const g = eightSeatSolo(seed);
        assert.deepEqual(g.players.map((p) => p.role).sort(), D.roles.slice().sort());
        assert.equal(g.turn, 0);
        humanRoles.add(g.players[0].role);
        assert.equal(g.players[0].hand.length, 5);
        assert.ok(g.players.slice(1).every((p) => p.ai && p.hand.length === 3));
        assert.equal(new Set(g.players.map((p) => p.hero)).size, 8);
        const [a, b] = g.players.filter((p) => g.isBlocker(p));
        for (const p of [a, b]) {
            neutralSeats.add(p.i);
            assert.ok(p.ai && p.hero !== '刀鋒' && g.heroes[p.hero].skills.length);
            assert.equal(g.ownColor(p), null);
            assert.ok(g.view(p.i).players.every((q) => !('secretMission' in q) &&
                (q.i === p.i || (q.role === null && !q.hand))));
        }
        const odds = g.roleProbs(a);
        assert.ok(odds[b.i].打醬油 > 0 && odds[b.i].打醬油 < 1);
        assert.equal(g.allyProb(a, b), 0);
        const blade = g.players.find((p) => p.hero === '刀鋒');
        if (blade) assert.equal(odds[blade.i].打醬油, 0);
        for (const role of g.factions) {
            assert.ok(Math.abs(odds.reduce((sum, row) => sum + row[role], 0) - g.roleCounts[role]) < 1e-10);
        }
    }
    assert.deepEqual([...humanRoles].sort(), ['潛伏戰線', '軍情處'].sort());
    assert.ok(neutralSeats.size > 2);
    const fullRoom = new Match(botSeats(8).map((seat, i) => ({ ...seat, ai: i >= 6 })), 17);
    const [a, b] = fullRoom.players.slice(6);
    for (const [viewer, other] of [[a, b], [b, a]]) {
        assert.equal(fullRoom.knownRoleOf(viewer, other), null);
        assert.ok(fullRoom.roleProbs(viewer)[other.i].打醬油 < 1);
        assert.equal(fullRoom.view(viewer.i).players[other.i].role, null);
    }
    // Human observers can still deduce the two BOTs' roles from this room's seating.
    assert.equal(fullRoom.knownRoleOf(fullRoom.players[0], b), '打醬油');
});

test('v15 private probe misses exclude only the named camp and accumulate in event order', () => {
    const g = eightSeatSolo(), [actor, target, observer] = g.players;
    assert.ok(g.isBlocker(target));
    for (const p of g.players) p.hand = [];
    for (const probe of ['redDraw', 'blueDraw']) {
        const id = findCard((c) => c.probe === probe);
        passOptionalSkills(g.resolveProbe(actor, id, target));
        assert.equal(g.publicClues[target.i].confirmed, null);
        assert.equal(g.view(observer.i).players[target.i].probeResult, undefined);
        const result = g.view(actor.i).players[target.i].probeResult;
        const row = g.roleProbs(actor)[target.i];
        assert.equal(result.role, null);
        assert.equal(row.潛伏戰線, 0);
        assert.ok(row.打醬油 > 0);
        if (probe === 'redDraw') {
            assert.ok(row.軍情處 > 0);
            assert.equal(g.knownRoleOf(actor, target), null);
        } else {
            assert.equal(row.軍情處, 0);
            assert.deepEqual(result.history.map((h) => h.excluded), [['潛伏戰線'], ['潛伏戰線', '軍情處']]);
            assert.equal(g.knownRoleOf(actor, target), '打醬油');
        }
        const publicRow = g.roleProbs(observer)[target.i];
        assert.ok(Object.values(publicRow).every((chance) => chance > 0));
        assert.doesNotMatch(g.view(actor.i).events.at(-1).text, /確認為/);
    }
});

test('v15 neither true intel nor a legacy death mission gives an independent a win', () => {
    for (const camp of ['潛伏戰線', '軍情處']) {
        const g = eightSeatSolo();
        const [neutral, survivor] = g.players.filter((p) => g.isBlocker(p));
        g.assignHero(neutral, '老鬼');
        for (const p of g.players) p.hand = [];
        const used = new Set();
        const take = (color) => findCard((c) => c.color === color, used);
        for (const color of ['紅', '藍']) {
            for (let n = 0; n < 3; n++) assert.ok(g.receiveIntel(neutral, take(color)).next().done);
            assert.equal(g.winner, null);
        }
        neutral.hand = [take('紅'), take('紅'), take('紅')];
        neutral.intel.push(take('黑'), take('黑'));
        passOptionalSkills(g.receiveIntel(neutral, take('黑')));
        assert.ok(!neutral.alive && survivor.alive);
        assert.equal(g.view(0).players[neutral.i].role, '打醬油');
        assert.equal(g.winner, null);
        g.players.filter((p) => p.role !== camp && !g.isBlocker(p)).forEach((p) => { p.alive = false; });
        assert.ok(g.checkVictory());
        assert.equal(g.winner, camp);

        const intelWin = eightSeatSolo();
        const collector = intelWin.players.find((p) => p.role === camp);
        collector.intel = [take(D.campColors[camp]), take(D.campColors[camp]), take(D.campColors[camp])];
        assert.ok(intelWin.checkVictory());
        assert.equal(intelWin.winner, camp);
    }
});

test('v15 independents take either true color, intercept a winning third and address their own sends away from progress', () => {
    for (const color of ['紅', '藍']) {
        const g = eightSeatSolo(), [sender, neutral, collector, safe] = g.players;
        assert.ok(g.isBlocker(neutral));
        const used = new Set();
        const take = (predicate) => findCard(predicate, used);
        for (const p of g.players) p.hand = [];
        const open = take((c) => c.color === color && c.delivery === '文本');
        const direct = take((c) => c.color === color && c.delivery === '直達');
        const intercept = take((c) => c.name === '截獲');
        const swap = take((c) => c.name === '調包' && c.color === '黑');
        neutral.intel = Array.from({ length: 3 }, () => take((c) => c.color === color));
        neutral.hand = [direct, intercept, swap];
        collector.intel = [take((c) => c.color === color)];
        const safeSend = g.directSendTargetScore(neutral, safe, direct);
        const second = g.directSendTargetScore(neutral, collector, direct);
        assert.ok(safeSend > second);
        collector.intel.push(take((c) => c.color === color));
        assert.ok(second > g.directSendTargetScore(neutral, collector, direct));
        sender.hand = [open];
        startPlay(g, 'send/' + open);
        assert.equal(g.prompt.seat, neutral.i);
        assert.equal(g.bot().key, 'accept');
        // Force a refusal so the BOT also has to evaluate an off-turn contest.
        assert.ok(g.move(neutral.i, { key: 'reject' }));
        assert.ok(g.move(collector.i, { key: 'accept' }));
        assert.equal(g.prompt.seat, neutral.i);
        for (const key of ['intercept/' + intercept, 'swap/' + swap]) {
            assert.ok(g.prompt.options.find((o) => o.key === key).score > g.prompt.options.find((o) => o.key === 'pass').score);
        }
        assert.match(g.bot().key, /^(intercept|swap)\//);
        assert.ok(g.move(neutral.i, g.bot()));
        assert.equal(g.intelCount(collector, color), 2);
        assert.equal(g.winner, null);
        const observer = g.players[4];
        assert.equal(g.publicClues[neutral.i].confirmed, null);
        assert.ok(Object.values(g.roleProbs(observer)[neutral.i]).every((chance) => chance > 0));
    }
});

test('v15 replays the same deal, decisions and private predictions through the final result', () => {
    const g = eightSeatSolo(9);
    const opening = structuredClone(g.record());
    while (g.prompt) {
        assert.ok(g.actions.length < 1000);
        assert.ok(g.prompt.options.every((o) => !Number.isNaN(o.score)));
        assert.ok(g.move(g.prompt.seat, g.bot()));
    }
    assert.ok(['潛伏戰線', '軍情處'].includes(g.winner));
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    const restored = Match.replay(opening);
    assert.deepEqual(restored.record(), opening);
    assert.equal(restored.prompt.seat, 0);
});

test('v22 removes only the six printed 破譯 cards and keeps earlier decks and card IDs intact', () => {
    const previous = D.cardsForVersion(21);
    assert.equal(D.cardsForVersion(22).length, 69);
    assert.equal(previous.length, 75);
    assert.deepEqual(D.cardsForVersion(22), previous.filter((c) => c.name !== '破譯'));
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 11);
    assert.deepEqual(g.pile.slice().sort((a, b) => a - b), D.cards.map((c) => c.id));
    assert.equal(g.decryptRate, 0);
    assert.equal(D.facesForVersion(), g.cards);
    for (const c of D.cards) assert.equal(g.cards[c.id], c);
    const old = D.cardsForVersion(4);
    assert.equal(old.length, previous.length);
    for (const [i, c] of previous.entries()) {
        assert.equal(c.id, i);
        assert.equal(c.color, old[i].color);
        assert.equal(c.delivery, old[i].delivery);
        assert.equal(c.name, ({ 識破: '調包', 鎖定: '直達情報' })[old[i].name] || old[i].name);
    }
    assert.equal(D.cards.filter((c) => c.name === '直達情報').length, 12);
    assert.equal(D.cards.some((c) => c.locksOnSend || c.shortRule.includes('鎖定')), false);
    assert.equal(D.cardsForVersion(6).filter((c) => c.locksOnSend).length, 12);
    assert.deepEqual(D.heroes.職業殺手.skills, ['擊殺']);
    assert.deepEqual(D.heroesForVersion(15).職業殺手.skills, ['連擊']);
    assert.deepEqual(D.heroesForVersion(6).職業殺手.skills, ['預謀', '連擊']);
    assert.ok(Object.values(D.skillsForVersion(37)).every(text => !text.includes('鎖定')));
    assert.ok(Object.values(D.skills).every(text => !text.includes('【鎖定】')));
    assert.equal(D.cardsForVersion(22).filter((c) => c.name === '調包').length, 14);
    assert.deepEqual(D.cardsForVersion(3).filter((c) => !c.probe), D.legacy.cards.filter((c) => !c.probe));
    for (const color of ['紅', '藍', '黑']) {
        const printed = D.cardsForVersion(22).filter((c) => c.color === color && c.probe).map((c) => c.probe).sort();
        assert.deepEqual(printed, Object.keys(D.probeKinds).sort());
    }
    assert.equal(D.legacy.cards.length, 81);
    const byDelivery = { 密電: 0, 直達: 0, 文本: 0 };
    const byColor = { 紅: 0, 藍: 0, 黑: 0 };
    for (const c of D.cardsForVersion(22)) {
        byDelivery[c.delivery]++;
        byColor[c.color]++;
    }
    assert.deepEqual(byDelivery, { 密電: 20, 直達: 32, 文本: 17 });
    assert.deepEqual(byColor, { 紅: 21, 藍: 21, 黑: 27 });
    assert.deepEqual(D.sixSeatRoles.slice().sort(), tacticalRoles.slice().sort());
    assert.deepEqual(D.roles.slice().sort(), [...tacticalRoles, '打醬油', '打醬油'].sort());
    assert.equal(Object.keys(D.heroesForVersion(32)).length, 16);
    assert.equal(D.agents.length, 20);
    for (const a of D.agents) {
        assert.ok(a.skills.length >= 1);
        assert.equal(a.secretMission, undefined);
        for (const s of a.skills) assert.ok(D.skills[s], 'missing skill description for ' + s);
    }
});

test('6-player hidden identities: each player sees only their own secret role while freely choosing their agent', () => {
    const seats = [
        { ai: false, name: '玩家 1' },
        { ai: true, name: 'BOT 2' },
        { ai: false, name: '玩家 3' },
        { ai: true, name: 'BOT 4' },
        { ai: true, name: 'BOT 5' },
        { ai: true, name: 'BOT 6' }
    ];
    const g = new Match(seats, 42, 14);
    const allDealtRoles = g.players.map((p) => p.role).sort();
    assert.deepEqual(allDealtRoles, tacticalRoles.slice().sort());

    // During draft, seat 0 sees ONLY seat 0's role; seats 1..5 are hidden (null)
    const draftV0 = g.view(0);
    assert.deepEqual(draftV0.turn, [0]);
    assert.equal(draftV0.players[0].role, g.players[0].role);
    for (let i = 1; i < 6; i++) assert.equal(draftV0.players[i].role, null);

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

    // Battle starts; each of the 6 seats sees ONLY their own hand and ONLY their own role!
    assert.notEqual(g.view(0).phase, '選將');
    for (let s = 0; s < 6; s++) {
        const vs = g.view(s);
        assert.equal(vs.players.length, 6);
        assert.ok(vs.players.every((p) => !('secretMission' in p)));
        assert.ok(Array.isArray(vs.players[s].hand));
        assert.equal(vs.players[s].role, g.players[s].role);
        for (let other = 0; other < 6; other++) {
            if (other !== s) {
                assert.equal(vs.players[other].hand, undefined);
                assert.equal(vs.players[other].role, null, 'living rival role must stay hidden');
            }
        }
    }
});

test('密電 and 直達 hide card identity in transit until decrypted with 破譯 or 速譯', () => {
    const g = new Match(
        Array.from({ length: 6 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        7, 14
    );
    g.move(0, { hero: '刀鋒' });
    g.move(1, { hero: '譯電員' });
    g.move(2, { hero: '大美女' });
    g.move(3, { hero: '情報處長' });
    g.move(4, { hero: '老槍' });

    g.move(5, { hero: '閃靈' });
    g.players[5].hand = [];
    const used = new Set();
    const cipherRed = findCard((c) => c.delivery === '密電' && c.color === '紅', used);
    const poyiCard = findCard((c) => c.name === '破譯', used);
    const safeCard = () => findCard((c) => c.name === '直達情報', used);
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

test('v4 鎖定 overrides 調虎離山 and forces acceptance, while 識破 can counter and 反識破 restores', () => {
    const g = new Match(
        Array.from({ length: 6 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        11, 4
    );
    g.move(0, { hero: '小馬哥' });
    g.move(1, { hero: '老金' });
    g.move(2, { hero: '六姐' });
    g.move(3, { hero: '怪盜九九' });
    g.move(4, { hero: '貝雷帽' });

    g.move(5, { hero: '閃靈' });
    g.players[5].hand = [];
    const used = new Set();
    const lockId = chainCard((c) => c.name === '鎖定', used);
    const blackDirect = chainCard((c) => c.delivery === '直達' && c.color === '黑' && c.name === '燒毀', used);
    const shipo1 = chainCard((c) => c.name === '識破', used);
    const shipo2 = chainCard((c) => c.name === '識破', used);
    const filler = () => chainCard((c) => c.name === '試探', used);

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
    assert.match(g.prompt.text, /棄卒保帥/);
    assert.ok(g.move(1, { key: 'pass' }));

    assert.ok(g.lockedSeats.has(1));
    assert.ok(!g.luredSeats.has(1));

    assert.equal(g.move(0, { key: 'send/' + blackDirect }), true);
    assert.equal(g.move(0, { key: '1' }), true);
    assert.ok(g.players[1].intel.includes(blackDirect));
});

test('v6 a lone 鎖定直達 delivers the winning third intel, with no separate lock, refusal or lure', () => {
    const g = tacticalTable([0, 1, 2, 3, 4, 5], undefined, 6);
    const used = new Set();
    const lock = findCard((c) => c.locksOnSend && c.color === '紅', used, g.cards);
    const lure = findCard((c) => c.name === '調虎離山', used);
    const ally = g.players[2];
    ally.intel = [0, 1].map(() => findCard((c) => c.color === '紅', used));
    g.players[0].hand = [lock];
    g.players[3].hand = [lure];
    const opts = g.buildPlayOptions(g.players[0]);
    assert.deepEqual(opts.filter((o) => o.card === lock).map((o) => o.key), ['send/' + lock]);
    startPlay(g, 'send/' + lock);
    assert.equal(g.bot().key, '2');
    assert.ok(g.move(0, { key: '2' }));
    assert.equal(g.winner, ally.role);
    assert.deepEqual(g.players[0].hand, []);
    assert.equal(ally.intel.at(-1), lock);
    assert.deepEqual(g.players[3].hand, [lure]);
    assert.equal(g.events.find((e) => e.kind === 'transmit').locked, true);
    assert.ok(g.events.some((e) => e.kind === 'MustAccept' && e.seat === ally.i));
    assert.ok(!g.events.some((e) => ['card', 'response', 'reject', 'acceptIntent'].includes(e.kind)));
});

test('v6 亮劍、預謀 and 換日 can transmit the same physical hand card as locked direct intel', () => {
    for (const [hero, skill, filter] of [
        ['刀鋒', '亮劍', (c) => c.name === '退回'],
        ['職業殺手', '預謀', (c) => c.name === '調包'],
        ['貝雷帽', '換日', (c) => c.delivery === '文本' && c.color === '黑']
    ]) {
        const g = tacticalTable([], undefined, 6);
        const sender = g.players[0];
        g.assignHero(sender, hero);
        const payload = findCard(filter, new Set(), g.cards);
        const swap = findCard((c) => c.name === '調包' && c.id !== payload);
        sender.hand = [payload];
        g.players[4].hand = [swap];
        assert.ok(g.buildPlayOptions(sender).some((o) => o.key === 'send/' + payload));
        startPlay(g, 'sendLocked/' + payload);
        assert.ok(g.move(0, { key: '2' }));
        assert.equal(g.transit.delivery, '直達');
        assert.equal(g.view(2).transit.cardId, null);
        assert.equal(g.events.find((e) => e.kind === 'transmit').skill, skill);
        assert.ok(g.lockedSeats.has(2));
        if (skill === '換日') assert.equal(sender.usedTurn.換日, true);
        assert.ok(g.move(4, { key: 'pass' }));
        assert.ok(g.players[2].intel.includes(payload));
        assert.ok(!g.discard.includes(payload));
    }
});

test('every printed 直達 lets either camp refuse for free, even with 退回 in hand', () => {
    for (const card of D.cardsForVersion(14).filter((c) => c.delivery === '直達')) {
        for (const seat of [1, 2]) {
            const g = tacticalTable();
            const sender = g.players[0], holder = g.players[seat];
            const reverse = findCard((c) => c.name === '退回');
            sender.hand = [card.id];
            holder.hand = [reverse];
            startPlay(g, 'send/' + card.id);
            const prompt = g.view(sender.i).prompt;
            assert.match(prompt, /只有你知道情報顏色，收件人看不到/);
            assert.match(prompt, /拒收退回給你/);
            assert.equal(g.view(holder.i).prompt, '');
            assert.ok(g.move(0, { key: String(seat) }));
            assert.equal(g.prompt.seat, seat);
            assert.deepEqual(g.view(seat).options.map((o) => [o.key, o.label]), [
                ['accept', '收下（進入爭奪）'], ['reject', '拒收，收件人從' + holder.hero + '改為刀鋒（發報者）']
            ]);
            assert.equal(g.view(seat).transit.cardId, null);
            assert.equal(g.view(seat).transit.publicColor, undefined);
            assert.equal(g.lockedSeats.size, 0);
            assert.equal(g.move(seat, { key: 'tuihui/' + reverse }), false);
            assert.ok(g.move(seat, { key: 'reject' }));
            assert.deepEqual(sender.intel, [card.id]);
            assert.ok(holder.hand.includes(reverse));
            assert.ok(!g.discard.includes(reverse));
            assert.deepEqual(g.events.filter((e) => e.kind === 'MustAccept').map((e) => e.seat), [sender.i]);
            assert.equal(g.events.filter((e) => e.kind === 'intel' && e.card === card.id).length, 1);
        }
    }
});

test('a third friendly direct intel wins only after the contest, and a lure returns it to the sender for a fresh contest', () => {
    for (const intervene of [false, true]) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]);
        const used = new Set();
        const red = findCard((c) => c.name === '直達情報' && c.color === '紅', used);
        const lure = findCard((c) => c.name === '調虎離山', used);
        const intercept = findCard((c) => c.name === '截獲', used);
        const sender = g.players[0], ally = g.players[2];
        ally.intel = [0, 1].map(() => findCard((c) => c.color === '紅', used));
        sender.hand = [red];
        g.players[3].hand = [lure];
        g.players[4].hand = [intercept];
        startPlay(g, 'send/' + red);
        assert.ok(g.move(sender.i, { key: String(ally.i) }));
        assert.equal(g.move(3, { key: 'lure/' + lure + '/2' }), false);
        assert.ok(g.move(ally.i, { key: 'accept' }));
        assert.equal(g.winner, null);
        assert.equal(ally.intel.length, 2);
        assert.equal(g.view(3).transit.awaitingReceipt, true);
        assert.equal(g.view(3).transit.cardId, null);
        const option = g.view(3).options.find((o) => o.key === 'lure/' + lure + '/2');
        assert.match(option.label, /收件人從老金改為刀鋒（發報者）/);
        assert.deepEqual([option.preview.previousHolder, option.preview.holder], [ally.i, sender.i]);
        assert.equal(option.preview.count, undefined);
        assert.deepEqual(g.view(0).transit.count, { color: '紅', before: 2, after: 3, consequence: '紅方獲勝' });
        if (intervene) {
            assert.ok(g.move(3, { key: option.key }));
            assert.equal(g.transit.holder, sender.i);
            assert.equal(sender.intel.length, 0);
            assert.equal(g.view(4).transit.awaitingReceipt, true);
            const frames = g.view(0).intelHistory;
            const lureEvent = g.events.find((e) => e.kind === 'lure');
            assert.match(lureEvent.text, /收件人從老金改為刀鋒（發報者）/);
            const rerouted = frames.find((step) => step.id === lureEvent.id).transit;
            assert.equal(rerouted.previousHolder, ally.i);
            assert.equal(rerouted.holder, sender.i);
            assert.deepEqual(rerouted.count, { color: '紅', before: 0, after: 1, consequence: '' });
            assert.ok(g.move(4, { key: 'intercept/' + intercept }));
            assert.equal(g.winner, null);
            assert.equal(ally.intel.length, 2);
            assert.deepEqual(g.players[4].intel, [red]);
            assert.deepEqual(g.events.filter((e) => e.kind === 'MustAccept').map((e) => e.seat), [0, 4]);
        } else {
            assert.ok(g.move(3, { key: 'pass' }));
            assert.ok(g.move(4, { key: 'pass' }));
            assert.equal(g.winner, ally.role);
            const order = g.events.filter((e) => ['acceptIntent', 'intel', 'victory'].includes(e.kind));
            assert.deepEqual(order.map((e) => e.kind), ['acceptIntent', 'intel', 'victory']);
            assert.equal(order[0].phase, '爭奪');
        }
    }
});

test('v11 亮劍 and 換日 change only the route; their target can refuse and the BOT prices the return', () => {
    for (const [hero, skill, filter] of [
        ['刀鋒', '亮劍', (c) => c.name === '試探' && c.color === '黑'],
        ['刀鋒', '亮劍', (c) => c.name === '退回' && c.color === '黑'],
        ['貝雷帽', '換日', (c) => c.delivery === '文本' && c.color === '黑']
    ]) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5], undefined, 11);
        const sender = g.players[0], holder = g.players[2];
        g.assignHero(sender, hero);
        g.assignHero(holder, '老鬼');
        const used = new Set();
        const id = findCard(filter, used);
        const native = findCard((c) => c.name === '直達情報' && c.color === '黑', used);
        sender.intel = [0, 1].map(() => findCard((c) => c.color === '黑', used));
        sender.hand = [id, native];
        const handSends = g.scoreHandSends(sender);
        const bestDirect = Math.max(...g.players.slice(1).map((p) => g.directSendTargetScore(sender, p, id, undefined, skill)));
        assert.deepEqual(handSends.directSends.get(id), { skill, value: bestDirect });
        assert.ok(bestDirect < 0);
        const opts = g.buildPlayOptions(sender);
        assert.ok(opts.some((o) => o.key === 'send/' + id));
        assert.ok(!opts.some((o) => o.key === 'sendDirect/' + native || o.key.startsWith('sendLocked/')));
        startPlay(g, 'sendDirect/' + id);
        assert.match(g.view(sender.i).prompt, skill === '換日' ? /所有人都知道這是黑情報/ : /只有你知道情報顏色，收件人看不到/);
        assert.ok(g.move(0, { key: 'cancel' }));
        assert.equal(sender.usedTurn.換日, undefined);
        assert.ok(g.move(0, { key: 'sendDirect/' + id }));
        assert.ok(g.move(0, { key: String(holder.i) }));
        const tr = g.view(holder.i).transit;
        assert.equal(tr.delivery, '直達');
        assert.equal(tr.cardId, null);
        assert.equal(tr.publicColor, skill === '換日' ? '黑' : undefined);
        assert.equal(g.events.find((e) => e.kind === 'transmit').skill, skill);
        assert.equal(g.prompt.seat, holder.i);
        assert.ok(g.view(holder.i).options.some((o) => o.key === 'reject'));
        assert.equal(g.lockedSeats.size, 0);
        assert.ok(!g.events.some((e) => e.skill === '就計'));
        if (skill === '換日') {
            assert.equal(sender.usedTurn.換日, true);
            assert.match(g.prompt.text, /換日.*黑情報/);
            assert.deepEqual(g.hiddenColorWeights(holder, sender, '直達', null, holder), [0, 0, 1]);
        }
        assert.ok(g.move(holder.i, { key: 'reject' }));
        assert.equal(sender.alive, false);
    }
});

test('v11 a public black 換日 keeps its face private and a subsequent 調包 conceals the new color', () => {
    const g = tacticalTable([], undefined, 11);
    const sender = g.players[0];
    g.assignHero(sender, '貝雷帽');
    const black = findCard((c) => c.delivery === '文本' && c.color === '黑');
    const swap = findCard((c) => c.name === '調包' && c.color === '藍');
    const intercept = findCard((c) => c.name === '截獲');
    sender.hand = [black];
    g.players[3].hand = [swap];
    g.players[4].hand = [intercept];
    startPlay(g, 'sendDirect/' + black);
    assert.ok(g.move(0, { key: '2' }));
    assert.equal(g.view(4).transit.publicColor, '黑');
    assert.equal(g.view(4).transit.cardId, null);
    assert.deepEqual(g.view(4).transit.count, { color: '黑', before: 0, after: 1, consequence: '' });
    assert.match(g.events.find((e) => e.kind === 'transmit').text, /黑情報（假情報）.*老金：黑 0 → 1/);
    assert.ok(g.move(2, { key: 'accept' }));
    assert.equal(g.view(3).options.find((o) => o.card === swap).label,
        '【調包】原情報：黑情報（假情報） → 換入你的藍情報，仍由老金待收');
    assert.ok(g.move(3, { key: 'swap/' + swap }));
    assert.equal(g.view(4).transit.publicColor, undefined);
    assert.equal(g.view(4).transit.cardId, null);
    assert.equal(g.view(4).transit.previousColor, '黑');
    assert.equal(g.view(4).transit.count, undefined);
    assert.equal(g.view(3).transit.cardId, swap);
    assert.deepEqual(g.shownSends[0], []);
    assert.deepEqual(g.blindReceipts[2], []);
    assert.ok(g.move(4, { key: 'pass' }));
    assert.deepEqual(g.players[2].intel, [swap]);
});

test('調包 replaces intel once, clears earlier knowledge, keeps its sender and can still be intercepted', () => {
    const g = tacticalTable();
    const used = new Set();
    const original = findCard((c) => c.name === '燒毀' && c.color === '紅', used);
    const decrypt = findCard((c) => c.name === '破譯', used);
    const swap = findCard((c) => c.name === '調包' && c.color === '藍', used);
    const readerSwap = findCard((c) => c.name === '調包' && c.color === '藍', used);
    const otherSwap = findCard((c) => c.name === '調包' && c.color === '黑', used);
    const intercept = findCard((c) => c.name === '截獲', used);
    g.players[0].hand = [original];
    g.players[1].hand = [decrypt, readerSwap];
    g.players[2].hand = [swap];
    g.players[4].hand = [intercept];
    g.players[5].hand = [otherSwap];
    g.pile = g.pile.filter((id) => !used.has(id));
    startPlay(g, 'send/' + original);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.view(1).options.find((o) => o.card === decrypt).label, '【破譯】私下看牌，再決定收下或拒收');
    assert.ok(g.move(1, { key: 'poyi/' + decrypt }));
    const snapshot = (seat, kind) => g.view(seat).intelHistory.find((entry) => entry.id === g.events.find((e) => e.kind === kind).id).transit;
    assert.doesNotMatch(g.events.find((e) => e.kind === 'decrypt').text, /當前情報|紅|藍|黑情報/);
    assert.equal(snapshot(1, 'transmit').count, undefined);
    assert.equal(snapshot(1, 'decrypt').count.color, '紅');
    assert.equal(snapshot(2, 'decrypt').count, undefined);
    assert.equal(g.view(1).transit.cardId, original);
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(g.view(1).options.find((o) => o.card === readerSwap).label,
        '【調包】原情報：紅情報（真情報）【燒毀】 → 換入你的藍情報，仍由黑玫瑰待收');
    assert.ok(g.move(1, { key: 'pass' }));
    const { label, preview } = g.view(2).options.find((opt) => opt.card === swap);
    assert.equal(label, '【調包】原情報：顏色未知 → 換入你的藍情報，仍由黑玫瑰待收');
    assert.equal(preview.previousColor, null);
    assert.deepEqual(preview.count, { color: '藍', before: 0, after: 1, consequence: '' });
    assert.ok(g.move(2, { key: 'swap/' + swap }));
    assert.equal(g.transit.holder, 1);
    assert.equal(g.transit.sender, 0);
    assert.equal(g.transit.delivery, '直達');
    assert.equal(g.transit.faceUp, false);
    assert.deepEqual(g.players.map((p) => g.view(p.i).transit.cardId), [null, null, swap, null, null, null]);
    const event = g.events.find((e) => e.kind === 'swap');
    assert.equal(event.discarded, original);
    assert.equal(event.card, undefined);
    assert.match(event.text, /原情報：紅情報（真情報）【燒毀】（牌面直達，公開棄置）/);
    assert.ok(!event.text.includes('藍'));
    for (const p of g.players) {
        const tr = snapshot(p.i, 'swap');
        assert.equal(tr.previousColor, '紅'); // the discarded original is now public
        assert.equal(tr.holder, 1);
        assert.equal(tr.previousHolder, undefined);
        assert.equal(tr.cardId, p.i === 2 ? swap : null);
        assert.equal(tr.count?.color, p.i === 2 ? '藍' : undefined);
    }
    assert.deepEqual(g.players[2].hand, []);
    assert.ok(g.discard.includes(original) && !g.discard.includes(swap));
    assert.ok(g.move(4, { key: 'intercept/' + intercept }));
    assert.deepEqual(g.players[4].intel, [swap]);
    assert.deepEqual(g.players[5].hand, [otherSwap]);
    assert.equal(g.events.filter((e) => e.kind === 'swap').length, 1);
    assert.equal(g.events.find((e) => e.kind === 'intel' && e.card === swap).from, 0);
    for (const p of g.players) {
        const take = snapshot(p.i, 'intercept');
        assert.deepEqual([take.previousHolder, take.holder], [1, 4]);
        assert.equal(take.previousColor, undefined);
        assert.equal(take.count?.color, p.i === 2 ? '藍' : undefined);
        const received = snapshot(p.i, 'intel');
        assert.ok(received.received);
        assert.deepEqual(received.count, { color: '藍', before: 0, after: 1, consequence: '' });
    }
    assert.match(g.events.find((e) => e.kind === 'intel').text, /藍情報（真情報）.*小馬哥：藍 0 → 1/);
    assert.deepEqual(g.shownSends[0].map((send) => send.color), [0]);
});

test('a known third intel uses the current recipient, public role and live rescue window; burning recalculates it', () => {
    const g = tacticalTable();
    const used = new Set();
    const black = findCard((c) => c.delivery === '文本' && c.color === '黑', used);
    const burn = findCard((c) => c.name === '燒毀', used);
    const intercept = findCard((c) => c.name === '截獲', used);
    const holder = g.players[1];
    holder.intel = [0, 1].map(() => findCard((c) => c.color === '黑', used));
    g.players[0].hand = [black];
    holder.hand = [burn];
    g.players[4].hand = [intercept];
    startPlay(g, 'send/' + black);
    const third = { color: '黑', before: 2, after: 3, consequence: '瀕死，可用【燒毀】求援' };
    assert.deepEqual(g.view(1).transit.count, third);
    assert.match(g.events.find((e) => e.kind === 'transmit').text, /黑玫瑰：黑 2 → 3（瀕死，可用【燒毀】求援）/);
    g.assignHero(g.players[5], '禮服蒙面人');
    assert.deepEqual(g.view(1).transit.count, third);
    assert.ok(g.move(1, { key: 'accept' }));
    const burned = holder.intel[0];
    assert.ok(g.move(1, { key: 'burn/' + burn + '/1/' + burned }));
    const frame = g.view(1).intelHistory.find((e) => e.id === g.events.find((ev) => ev.kind === 'burn').id).transit;
    assert.deepEqual(frame.count, { color: '黑', before: 1, after: 2, consequence: '' });
    const changing = g.view(4).options.find((o) => o.card === intercept).preview;
    assert.deepEqual([changing.previousHolder, changing.holder], [1, 4]);
    assert.equal(changing.count.before, 0);

    const red = findCard((c) => c.color === '紅' && c.delivery === '文本', used);
    const ally = g.players[2];
    ally.intel = [0, 1].map(() => findCard((c) => c.color === '紅', used));
    g.transit.cardId = red;
    g.transit.holder = ally.i;
    assert.match(g.view(0).transit.count.consequence, /若收件人是紅方/);
    assert.equal(g.view(2).transit.count.consequence, '紅方獲勝');
    ally.role = '軍情處';
    assert.match(g.view(0).transit.count.consequence, /若收件人是紅方/);
    assert.equal(g.view(2).transit.count.consequence, '');
});

test('a swapped open intel stays face down on its original ring after 調虎離山', () => {
    const g = tacticalTable();
    const original = findCard((c) => c.delivery === '文本' && c.color === '紅');
    const swap = findCard((c) => c.name === '調包' && c.color === '藍');
    const lure = findCard((c) => c.name === '調虎離山' && c.id !== original);
    const otherSwap = findCard((c) => c.name === '調包' && c.color === '紅');
    g.players[0].hand = [original, swap];
    g.players[3].hand = [lure, otherSwap];
    startPlay(g, 'send/' + original);
    assert.equal(g.view(5).transit.cardId, original);
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(g.view(3).options.find((o) => o.card === otherSwap).label,
        '【調包】原情報：紅情報（真情報）【' + g.cards[original].name + '】 → 換入你的紅情報，仍由黑玫瑰待收');
    assert.ok(g.move(3, { key: 'pass' }));
    assert.ok(g.move(0, { key: 'swap/' + swap }));
    assert.ok(g.move(3, { key: 'lure/' + lure + '/1' }));
    assert.equal(g.transit.holder, 2);
    assert.equal(g.transit.delivery, '文本');
    assert.equal(g.view(2).transit.cardId, null);
    assert.equal(g.view(0).transit.cardId, swap);
    assert.ok(g.move(2, { key: 'accept' }));
    assert.deepEqual(g.players[2].intel, [swap]);
});

test('named receipt changes use the actual ring, including dead seats and a reversal past the lured seat', () => {
    const g = tacticalTable();
    const used = new Set();
    const intel = findCard((c) => c.delivery === '文本' && c.color === '藍', used);
    const lure = findCard((c) => c.name === '調虎離山', used);
    const reverse = findCard((c) => c.name === '退回', used);
    g.players[0].hand = [intel];
    g.players[3].hand = [lure];
    g.players[5].hand = [reverse];
    g.players[4].alive = false;
    startPlay(g, 'send/' + intel);
    assert.ok(g.move(1, { key: 'reject' }));
    assert.ok(g.move(2, { key: 'accept' }));
    const change = g.view(3).options.find((o) => o.card === lure);
    assert.deepEqual([change.preview.previousHolder, change.preview.holder], [2, 3]);
    assert.ok(g.move(3, { key: change.key }));
    assert.equal(g.view(3).transit.nextOnReject, 5);
    assert.ok(g.move(3, { key: 'reject' }));
    const back = g.view(5).options.find((o) => o.card === reverse);
    assert.deepEqual([back.preview.previousHolder, back.preview.holder, back.preview.dir, back.preview.nextOnReject], [5, 3, -1, 1]);
    assert.ok(g.move(5, { key: back.key }));
    assert.match(g.events.find((e) => e.kind === 'redirect').text, /收件人從閃靈改為六姐/);
    assert.deepEqual([g.transit.holder, g.view(3).transit.nextOnReject], [3, 1]);
    assert.ok(g.move(3, { key: 'reject' }));
    assert.equal(g.transit.holder, 1);
    assert.equal(g.view(1).transit.count.color, '藍');
});

test('連擊 previews its own placement and seat counters change only when each black intel is received', () => {
    const g = tacticalTable(), used = new Set();
    g.assignHero(g.players[0], '職業殺手');
    const first = findCard((c) => c.name === '直達情報' && c.color === '黑', used);
    const second = findCard((c) => c.name === '直達情報' && c.color === '黑', used);
    g.players[0].hand = [first, second];
    g.players[1].intel = [findCard((c) => c.color === '黑', used)];
    startPlay(g, 'send/' + first);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    const opt = g.view(0).options.find((o) => o.key === 'lianji/' + second);
    assert.deepEqual(opt.preview.count, { color: '黑', before: 2, after: 3, consequence: '瀕死，可用【燒毀】求援' });
    assert.ok(g.move(0, { key: opt.key }));
    const skill = g.events.find((e) => e.skill === '連擊');
    const intel = g.events.find((e) => e.kind === 'intel' && e.card === second);
    const death = g.events.find((e) => e.kind === 'death');
    const v = g.view(1);
    assert.match(skill.text, /黑情報（假情報）.*黑 2 → 3（瀕死，可用【燒毀】求援）/);
    const placed = v.intelHistory.find((entry) => entry.id === skill.id).transit;
    assert.equal(placed.placing, true);
    assert.equal(placed.cardId, second);
    const seatAt = (e) => v.publicSeatHistory[1].findLast((entry) => entry.id <= e.id);
    assert.equal(seatAt(skill).intel.length, 2);
    assert.equal(seatAt(intel).intel.length, 3);
    assert.equal(seatAt(intel).role, null);
    assert.equal(seatAt(death).role, g.players[1].role);
});

test('hands stop at six during draws and transfers, without touching undrawn or untransferred cards', () => {
    const g = tacticalTable();
    const p = g.players[0];
    p.hand = [0, 1, 2, 3, 4];
    g.pile = [10, 11];
    assert.deepEqual(g.draw(p, 5), [11]);
    assert.equal(p.hand.length, 6);
    assert.deepEqual(g.pile, [10]);
    assert.match(g.events.at(-1).text, /摸了 1 張.*已滿六張/);
    g.pile = [];
    g.discard = [12, 13];
    const rng = g.rng;
    assert.deepEqual(g.draw(p, 4), []);
    assert.equal(g.rng, rng);
    assert.deepEqual(g.discard, [12, 13]);
    const other = g.players[1];
    other.hand = [14]; other.intel = [15];
    for (const source of [other.hand, other.intel]) {
        const copy = source.slice();
        assert.equal(g.moveToHand(p, source, source[0]), false);
        assert.deepEqual(source, copy);
    }
    assert.ok(g.stealRandomHand(p, '陰謀').next().done);
    assert.deepEqual(other.hand, [14]);
    assert.ok(g.discardHandCard(p, 0));
    assert.ok(g.moveToHand(p, other.intel, 15));
    assert.equal(p.hand.length, 6);
    assert.deepEqual(other.intel, []);
    const old = chainTable();
    old.players[0].hand = [0, 1, 2, 3, 4, 5];
    old.pile = [10, 11];
    assert.deepEqual(old.draw(old.players[0], 2), [11, 10]);
});

test('only the active player can discard zero to all hand cards after receipt; partial discards replay', () => {
    const seats = botSeats();
    seats[0].ai = false;
    const g = new Match(seats, 53, 11);
    assert.ok(g.move(0, { hero: '刀鋒' }));
    while (g.turnNo === 1 && g.phase !== '棄牌') assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.equal(g.phase, '棄牌');
    assert.equal(g.transit, null);
    assert.ok(g.events.some((e) => e.kind === 'intel'));
    const hand = g.players[0].hand.slice(), pile = g.pile.slice();
    assert.ok(hand.length >= 3 && hand.length < 6);
    const prefix = structuredClone(g.record());
    const keepAll = Match.replay(prefix);
    assert.ok(keepAll.move(0, { key: 'pass' }));
    assert.deepEqual(keepAll.players[0].hand, hand);
    assert.equal(keepAll.turnNo, 2);
    assert.equal(Match.replay({ ...prefix, rulesVersion: 10 }).turnNo, 2);

    const discard = (id) => ({ key: 'discard/' + id });
    assert.deepEqual(g.view(1).options, []);
    assert.equal(g.move(1, discard(hand[0])), false);
    assert.equal(g.move(0, discard(g.players[1].hand[0])), false);
    assert.ok(g.move(0, discard(hand[0])));
    assert.equal(g.move(0, discard(hand[0])), false);
    assert.deepEqual(g.players[0].hand, hand.slice(1));
    assert.equal(g.discard.at(-1), hand[0]);
    assert.deepEqual(g.pile, pile);
    assert.equal(g.phase, '棄牌');
    const event = g.view(1).events.at(-1);
    assert.equal(event.kind, 'discard');
    assert.equal(event.card, undefined);
    assert.equal(g.view(1).players[0].handCount, hand.length - 1);
    const partial = Match.replay(g.record());
    assert.deepEqual(partial.view(0), g.view(0));
    assert.ok(partial.move(0, { key: 'pass' }));
    assert.deepEqual(partial.players[0].hand, hand.slice(1));
    for (const id of hand.slice(1)) assert.ok(g.move(0, discard(id)));
    assert.equal(g.turnNo, 2);
    assert.deepEqual(g.players[0].hand, []);
    assert.deepEqual(g.discard.slice(-hand.length), hand);
});

test('the BOT makes space for its next draw and keeps its last contest cards', () => {
    const g = tacticalTable(), p = g.players[0];
    const used = new Set();
    const card = (name, color) => findCard((c) => c.name === name && (!color || c.color === color), used);
    const sent = card('直達情報', '紅'), spare = card('直達情報', '藍');
    p.hand = [sent, spare, card('直達情報', '紅'), card('截獲'), card('調包'), card('調虎離山')];
    startPlay(g, 'send/' + sent);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    while (g.phase === '爭奪') assert.ok(g.move(g.prompt.seat, { key: 'pass' }));
    assert.equal(p.hand.length, 5);
    assert.deepEqual(g.bot(), { key: 'discard/' + spare });
    assert.ok(g.move(0, g.bot()));
    assert.deepEqual(g.bot(), { key: 'pass' });
    assert.equal(g.handSpace(p), 2);
});

test('v11 老金 reaches exactly six before returning two when another player swaps a direct intel', () => {
    const g = tacticalTable([], undefined, 11);
    const sender = g.players[0];
    g.assignHero(sender, '老金');
    const intel = findCard((c) => c.name === '直達情報' && c.color === '紅');
    const swap = findCard((c) => c.name === '調包' && c.color === '藍');
    const extras = g.cards.filter((c) => c.name === '退回').slice(0, 5).map((c) => c.id);
    sender.hand = [intel, ...extras];
    g.players[2].hand = [swap];
    g.pile = [68, 69, 70];
    startPlay(g, 'send/' + intel);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.ok(g.move(2, { key: 'swap/' + swap }));
    assert.match(g.prompt.text, /棄卒保帥.*可摸 1 張，再放回 2 張/);
    assert.equal(g.bot().key, 'pass');
    assert.ok(g.move(0, { key: 'yes' }));
    assert.deepEqual(sender.hand, [...extras, 70]);
    assert.deepEqual(g.pile, [68, 69]);
    assert.ok(g.move(0, { key: String(extras[0]) }));
    assert.equal(sender.hand.length, 5);
    assert.ok(g.move(0, { key: String(extras[1]) }));
    assert.equal(sender.hand.length, 4);
    assert.equal(sender.usedQizu, true);
    assert.deepEqual(g.players[1].intel, [swap]);
});

test('調度 only offers seats with space, then draws the giver back up to six', () => {
    const g = tacticalTable();
    const giver = g.players[0];
    g.assignHero(giver, '情報處長');
    giver.hand = [0, 1, 2, 3, 4, 5];
    for (const q of g.players.slice(1)) q.hand = g.cards.slice(6 * q.i, 6 * q.i + 6).map((c) => c.id);
    assert.ok(!g.buildPlayOptions(giver).some((o) => o.skill === '調度'));
    g.players[2].hand.pop();
    g.pile = [74];
    startPlay(g, g.buildPlayOptions(giver).find((o) => o.skill === '調度').key);
    assert.deepEqual(g.prompt.options.filter((o) => o.target != null).map((o) => o.target), [2]);
    assert.equal(g.move(0, { key: '1' }), false);
    assert.ok(g.move(0, { key: '2' }));
    assert.ok(g.move(0, { key: '0' }));
    assert.deepEqual(giver.hand, [1, 2, 3, 4, 5, 74]);
    assert.equal(g.players[2].hand.length, 6);
    assert.equal(g.players[2].hand.at(-1), 0);
    assert.deepEqual(g.pile, []);
});

test('a supply probe still confirms a full target without taking a card from the deck', () => {
    const g = tacticalTable();
    const actor = g.players[0], target = g.players[3];
    const probe = findCard((c) => c.probe === 'blueDraw');
    actor.hand = [probe, 0];
    target.hand = [1, 2, 3, 4, 5, 6];
    const pile = g.pile.slice();
    startPlay(g, 'use/試探/' + probe);
    assert.ok(g.move(0, { key: String(target.i) }));
    assert.deepEqual(target.hand, [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(g.pile, pile);
    assert.equal(g.view(0).players[target.i].probeResult.role, target.role);
    assert.match(g.view(0).events.find((e) => e.kind === 'probe').text, /確認為軍情處.*手牌已滿六張/);
    assert.equal(g.view(1).players[target.i].role, null);
    assert.equal(g.view(1).players[target.i].probeResult, undefined);
});

test('a functional probe hides its condition and result from every other seat, for either outcome and effect', () => {
    for (const spec of Object.keys(D.probeKinds)) {
        for (const targetSeat of [1, 2]) {
            const g = tacticalTable();
            const [user] = g.players, target = g.players[targetSeat];
            const card = findCard((c) => c.probe === spec);
            user.hand = [card, findCard((c) => c.name === '直達情報')];
            const spare = findCard((c) => c.name === '退回');
            target.hand = [spare];
            const prior = g.roleProbs(g.players[4])[targetSeat];
            startPlay(g, 'use/試探/' + card);
            assert.ok(g.move(0, { key: String(targetSeat) }));
            const hits = D.probeKinds[spec].targetRole === target.role;
            const draws = D.probeKinds[spec].effect === 'draw';
            if (hits && !draws) {
                assert.match(g.view(targetSeat).prompt, /為【試探】棄置/);
                assert.ok(g.move(targetSeat, { key: String(spare) }));
            }
            assert.equal(target.hand.length, hits ? (draws ? 2 : 0) : 1);
            const played = g.view(0).events.find((e) => e.as === '試探');
            assert.equal(played.card, card);
            assert.ok(played.text.includes(D.probeKinds[spec].title));
            assert.ok(g.view(0).events.find((e) => e.kind === 'probe').text.includes(target.role));
            assert.equal(g.knownRoleOf(user, target), target.role);
            assert.equal(g.knownRoleOf(g.assumedPlayer(user, user.role), target), null);
            assert.equal(g.knownRoleOf(user, target), target.role);
            assert.equal(g.publicClues[targetSeat].confirmed, null);
            assert.equal(g.publicClues[targetSeat].excluded.size, 0);
            assert.deepEqual(g.roleProbs(g.players[4])[targetSeat], prior);
            for (const seat of [-1, 1, 2, 3, 4, 5]) {
                const view = g.view(seat);
                const use = view.events.find((e) => e.as === '試探');
                assert.equal(use.card, undefined);
                assert.equal(use.effect, undefined);
                assert.equal(use.text, user.hero + '對' + target.hero + '使用【試探】');
                assert.equal(view.events.find((e) => e.kind === 'probe').text, '對' + target.hero + '的【試探】已結算');
                assert.equal(view.players[targetSeat].probeResult, undefined);
            }
        }
    }
});

test('v11 城府 can override a private probe and the subsequent 拷問 and 隔牆有耳 still trigger', () => {
    const g = tacticalTable([], ['六姐', '老鬼', '情報處長', '老金', '刀鋒', '閃靈'], 11);
    const card = findCard((c) => c.probe === 'blueDraw');
    g.players[0].hand = [card, 0];
    g.players[1].hand = [1];
    startPlay(g, 'use/試探/' + card);
    assert.ok(g.move(0, { key: '1' }));
    assert.match(g.prompt.text, /就計/);
    assert.ok(g.move(1, { key: 'yes' }));
    assert.match(g.prompt.text, /城府/);
    assert.ok(g.move(1, { key: 'skip' }));
    assert.equal(g.knownRoleOf(g.players[0], g.players[1]), null);
    assert.equal(g.view(0).players[1].probeResult, undefined);
    assert.match(g.prompt.text, /拷問/);
    assert.ok(g.move(0, { key: 'yes' }));
    assert.match(g.prompt.text, /隔牆有耳/);
});

test('replay restores the probing seat’s private result in v9 and the public reveal in v8', () => {
    const lineup = ['刀鋒', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈'];
    for (const version of [8, 9]) {
        const g = new Match(lineup.map((name) => ({ name, ai: false })), 53, version);
        lineup.forEach((hero, i) => assert.ok(g.move(i, { hero })));
        const before = structuredClone(g.record());
        const card = g.players[0].hand.find((id) => g.cards[id].probe === 'blueDraw');
        assert.ok(g.move(0, { key: 'use/試探/' + card }));
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.events.some((e) => e.kind === 'probe'));
        const replay = Match.replay(g.record());
        for (const seat of [0, 1, 2, -1]) assert.deepEqual(replay.view(seat), g.view(seat));
        const observer = replay.view(2);
        assert.equal(observer.players[1].role, version === 8 ? '潛伏戰線' : null);
        assert.equal(observer.events.find((e) => e.as === '試探').card, version === 8 ? card : undefined);
        assert.equal(replay.view(0).players[1].probeResult?.role, version === 9 ? '潛伏戰線' : undefined);
        assert.equal(Match.replay(before).view(0).players[1].probeResult, undefined);
    }
});

test('偷天 cannot remove intel for a full hand and can fill the sixth slot of another hand', () => {
    const g = tacticalTable();
    const sender = g.players[0], holder = g.players[2];
    g.assignHero(sender, '貝雷帽');
    const black = findCard((c) => c.name === '直達情報' && c.color === '黑');
    const red = findCard((c) => c.color === '紅' && c.name === '破譯');
    sender.hand = [black];
    g.pile = [20, 21];
    holder.intel = [red];
    g.players[4].hand = [0, 1, 2, 3, 4, 5];
    g.players[5].hand = [7, 8, 9, 10, 11];
    startPlay(g, 'send/' + black);
    assert.ok(g.move(0, { key: String(holder.i) }));
    assert.ok(g.move(holder.i, { key: 'accept' }));
    assert.match(g.prompt.text, /偷天/);
    assert.equal(g.move(0, { key: red + ':4' }), false);
    assert.deepEqual(holder.intel, [red, black]);
    assert.ok(g.move(0, { key: red + ':5' }));
    assert.deepEqual(holder.intel, [black]);
    assert.deepEqual(g.players[5].hand, [7, 8, 9, 10, 11, red]);
    assert.deepEqual(sender.hand, [21, 20]);
});

test('v12 英雄 and 偷天 both resolve on the last opposing seat’s lethal receipt before scoring', () => {
    const g = tacticalTable(), [beret, target, ally] = g.players;
    g.assignHero(beret, '貝雷帽');
    g.assignHero(target, '禮服蒙面人');
    const black = D.cards.filter((c) => c.name === '直達情報' && c.color === '黑').map((c) => c.id);
    const red = findCard((c) => c.name === '退回' && c.color === '紅');
    for (const p of g.players) if (p.role === target.role && p !== target) p.alive = false;
    beret.hand = [black[2]];
    target.intel = [red, ...black.slice(0, 2)];
    g.pile = [0, 1, 2, 3];
    startPlay(g, 'send/' + black[2]);
    assert.ok(g.move(beret.i, { key: String(target.i) }));
    assert.ok(g.move(target.i, { key: 'accept' }));
    assert.equal(target.alive, false);
    assert.match(g.prompt.text, /英雄/);
    assert.ok(g.move(target.i, { key: String(ally.i) }));
    assert.equal(g.winner, null);
    assert.match(g.prompt.text, /偷天/);
    assert.ok(g.prompt.options.every((o) => o.target !== target.i));
    assert.ok(g.move(beret.i, { key: red + ':' + ally.i }));
    assert.deepEqual(ally.hand, [3, 2, red]);
    assert.deepEqual(beret.hand, [1, 0]);
    assert.equal(g.winner, beret.role);
});

test('the third black offers one burn rescue in seat order before death or revealing the role', () => {
    function askForRescue(version, withSkill = false) {
        const g = tacticalTable([0, 2, 5], undefined, version), used = new Set();
        const [sender, dying, rival, ally] = g.players;
        const black = findCard((c) => c.color === '黑' && c.name === '直達情報', used);
        dying.intel = [0, 1].map(() => findCard((c) => c.color === '黑', used));
        const burns = [dying, rival, ally, g.players[5]].map((p) => {
            const id = findCard((c) => c.name === '燒毀', used);
            p.hand = [id];
            return id;
        });
        if (withSkill) g.assignHero(g.players[4], '禮服蒙面人');
        sender.hand = [black];
        startPlay(g, 'send/' + black);
        assert.ok(g.move(sender.i, { key: String(dying.i) }));
        assert.ok(g.move(dying.i, { key: 'accept' }));
        while (g.phase === '爭奪') assert.ok(g.move(g.prompt.seat, { key: 'pass' }));
        return { g, dying, burns, black };
    }

    const { g, dying, burns, black } = askForRescue(8);
    assert.equal(g.intelCount(dying, '黑'), 3);
    assert.ok(dying.alive);
    assert.equal(g.view(0).players[dying.i].role, null);
    assert.equal(g.view(0).options.length, 0);
    assert.equal(g.prompt.seat, 2);
    assert.ok(g.prompt.options.some((o) => o.key === 'rescue/' + burns[1]), 'even an opponent can choose to help');
    assert.equal(g.move(dying.i, { key: 'rescue/' + burns[0] }), false);
    assert.equal(g.bot().key, 'pass');
    assert.ok(g.move(2, g.bot()));
    assert.equal(g.prompt.seat, 3);
    assert.equal(g.bot().key, 'rescue/' + burns[2]);
    assert.ok(g.move(3, g.bot()));
    assert.ok(dying.alive);
    assert.equal(g.intelCount(dying, '黑'), 2);
    assert.equal(g.view(0).players[dying.i].role, null);
    assert.deepEqual(g.players[5].hand, [burns[3]]);
    for (const id of [black, burns[2]]) assert.equal(g.discard.filter((card) => card === id).length, 1);
    assert.ok(!g.events.some((e) => e.kind === 'death'));

    const declined = askForRescue(8);
    for (const seat of [2, 3, 5]) assert.ok(declined.g.move(seat, { key: 'pass' }));
    assert.equal(declined.dying.alive, false);
    assert.equal(declined.g.view(0).players[1].role, declined.dying.role);

    const skill = askForRescue(8, true);
    assert.match(skill.g.prompt.text, /救美/);
    assert.ok(skill.g.move(4, { key: 'yes' }));
    assert.equal(skill.g.intelCount(skill.dying, '黑'), 1);
    assert.deepEqual(skill.g.players[3].hand, [skill.burns[2]]);

    const old = askForRescue(7);
    assert.equal(old.dying.alive, false);
    assert.ok(!old.g.events.some((e) => e.kind === 'dying'));

    const prior = askForRescue(13);
    assert.equal(prior.g.prompt.seat, 2);
    assert.equal(prior.g.move(prior.dying.i, { key: 'rescue/' + prior.burns[0] }), false);

    const self = askForRescue(14);
    assert.equal(self.g.prompt.seat, self.dying.i);
    assert.match(self.g.prompt.text, /自救/);
    assert.deepEqual(self.g.view(2).options, []);
    assert.equal(self.g.bot().key, 'rescue/' + self.burns[0]);
    assert.ok(self.g.move(self.dying.i, self.g.bot()));
    assert.ok(self.dying.alive);
    assert.equal(self.g.intelCount(self.dying, '黑'), 2);
    assert.ok(!self.dying.intel.includes(self.black));
    assert.equal(self.g.view(0).players[self.dying.i].role, null);
    for (const id of [self.black, self.burns[0]]) assert.equal(self.g.discard.filter((cid) => cid === id).length, 1);
    assert.deepEqual(self.g.players[2].hand, [self.burns[1]]);

    for (const save of [false, true]) {
        const next = askForRescue(14);
        assert.ok(next.g.move(next.dying.i, { key: 'pass' }));
        assert.ok(next.g.move(2, { key: 'pass' }));
        assert.ok(next.g.move(3, { key: save ? 'rescue/' + next.burns[2] : 'pass' }));
        if (!save) assert.ok(next.g.move(5, { key: 'pass' }));
        assert.equal(next.dying.alive, save);
        assert.equal(next.g.intelCount(next.dying, '黑'), save ? 2 : 3);
    }
});

test('death reveals hidden identity, 救美 rescues female, and 打醬油 wins via character secret mission', () => {
    const g = new Match(
        Array.from({ length: 5 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        19, 2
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

function judgeRose(seed, target = 1) {
    const lineup = ['黑玫瑰', '閃靈', '禮服蒙面人', '譯電員', '大美女'];
    const g = new Match(lineup.map((name) => ({ name, ai: false })), seed, 2);
    lineup.forEach((hero, i) => assert.ok(g.move(i, { hero })));
    const hand = g.players[0].hand.slice();
    const pile = g.pile.slice();
    const top = pile.at(-1);
    assert.ok(g.move(0, { key: 'skill/血染玫瑰' }));
    assert.equal(g.move(0, { key: '0' }), false);
    assert.ok(g.move(0, { key: String(target) }));
    assert.equal(g.players[0].concealed, false);
    assert.deepEqual(g.pile, pile);
    assert.deepEqual(g.players[target].intel, []);
    assert.deepEqual(g.players[0].hand, hand);
    assert.ok(g.view(target).events.some((e) => e.skill === '血染玫瑰' && e.card === top && e.target === target));
    return { g, hand, top, blacks: hand.filter((id) => D.legacy.cards[id].color === '黑') };
}

test('血染玫瑰 black judgment permits three hand cards, even when 救美 keeps the target alive', () => {
    const { g, top, blacks } = judgeRose(189);
    assert.equal(D.legacy.cards[top].color, '黑');
    assert.equal(blacks.length, 4);
    for (const id of blacks.slice(0, 3)) assert.ok(g.move(0, { key: String(id) }));
    assert.deepEqual(g.players[1].intel, blacks.slice(0, 3));
    assert.ok(g.move(2, { key: 'yes' }));
    assert.ok(g.players[1].alive);
    assert.equal(g.move(0, { key: String(blacks[3]) }), false);
    assert.ok(g.players[0].hand.includes(blacks[3]));
    assert.equal(g.pile.at(-1), top);
    assert.ok(!g.discard.includes(top));
    assert.deepEqual(Match.replay(g.record()).events, g.events);
});

test('血染玫瑰 red and blue judgments each permit just one black hand card', () => {
    for (const [seed, color] of [[32, '紅'], [3, '藍']]) {
        const { g, hand, top, blacks } = judgeRose(seed);
        assert.equal(D.legacy.cards[top].color, color);
        assert.equal(blacks.length, 2);
        assert.equal(g.move(0, { key: String(hand.find((id) => D.legacy.cards[id].color !== '黑')) }), false);
        assert.ok(g.move(0, { key: String(blacks[0]) }));
        assert.equal(g.move(0, { key: String(blacks[1]) }), false);
        assert.deepEqual(g.players[1].intel, [blacks[0]]);
        assert.deepEqual(g.players[0].hand, hand.filter((id) => id !== blacks[0]));
        assert.equal(g.pile.at(-1), top);
        assert.ok(!g.discard.includes(top));
    }
});

test('血染玫瑰 can place zero, and a draw triggered by the first placement takes the returned card', () => {
    for (const seed of [6, 82]) {
        const { g, hand, top, blacks } = judgeRose(seed);
        assert.equal(D.legacy.cards[top].color, '黑');
        if (blacks.length) assert.ok(g.move(0, { key: 'done' }));
        assert.ok(g.prompt.options.some((o) => o.mode === 'send'));
        assert.deepEqual(g.players[1].intel, []);
        assert.deepEqual(g.players[0].hand, hand);
        assert.equal(g.pile.at(-1), top);
    }

    const { g, top, blacks } = judgeRose(6, 2);
    const held = g.players[2].hand.length;
    assert.ok(g.move(0, { key: String(blacks[0]) }));
    assert.ok(g.move(2, { key: 'yes' })); // 英雄 draws two.
    assert.equal(g.players[2].hand[held], top);
    assert.ok(g.move(0, { key: 'done' }));
    assert.deepEqual(g.players[2].intel, [blacks[0]]);
});

test('血染玫瑰 stops offering cards if an earlier placement kills the target', () => {
    const { g, top, blacks } = judgeRose(189);
    const existing = g.pile.filter((id) => id !== top && D.legacy.cards[id].color === '黑').slice(0, 2);
    g.players[1].intel.push(...existing);
    g.pile = g.pile.filter((id) => !existing.includes(id));
    assert.ok(g.move(0, { key: String(blacks[0]) }));
    assert.ok(g.move(2, { key: 'pass' })); // Decline 救美.
    assert.equal(g.players[1].alive, false);
    assert.equal(g.move(0, { key: String(blacks[1]) }), false);
    assert.ok(g.players[0].hand.includes(blacks[1]));
    assert.equal(g.pile.at(-1), top);
});

test('unversioned 血染玫瑰 recordings replay the original judgment', () => {
    for (const seed of [6, 32]) {
        const { g, top } = judgeRose(seed);
        const { rulesVersion, ...oldRecord } = g.record();
        assert.equal(rulesVersion, 2);
        const old = Match.replay(oldRecord);
        assert.ok(!old.pile.includes(top));
        if (D.legacy.cards[top].color === '黑') assert.deepEqual(old.players[1].intel, [top]);
        else assert.ok(old.discard.includes(top));
        assert.deepEqual(old.record(), oldRecord);
    }
});

test('all 14 BOT-eligible agents play complete seeded six-player matches, both camps win, and action logs replay identically', () => {
    const seenHeroes = new Set();
    const winners = new Set();
    for (let seed = 1; seed <= 45; seed++) {
        const g = new Match(botSeats(), seed, 14);
        for (const p of g.players) seenHeroes.add(p.hero);
        let steps = 0;
        while (!g.winner) {
            assert.ok(++steps < 1000, 'seed ' + seed + ' must finish');
            assert.ok(g.prompt, 'active prompt expected');
            assert.equal(g.lockedSeats.size, 0);
            assert.equal(g.move(g.prompt.seat, g.bot()), true);
            assert.ok(g.players.every((p) => p.hand.length <= 6), 'hand limit at seed ' + seed + ', step ' + steps);
        }
        const offBoard = [...g.pile, ...g.discard, ...g.players.flatMap((p) => p.hand)];
        const printedIds = D.cardsForVersion(g.rulesVersion).map((c) => c.id);
        assert.ok(offBoard.every((id) => printedIds.includes(id)), 'only printed cards can enter a hand or pile');
        const intel = g.players.flatMap((p) => p.intel);
        assert.equal(new Set(intel).size, intel.length);
        const zones = offBoard.concat(intel.filter((id) => !g.cards[id].marker).map((id) => g.cards[id].printedId ?? id));
        assert.deepEqual(zones.sort((a, b) => a - b), printedIds, 'each printed card ends in one zone at seed ' + seed);
        winners.add(g.winner);
        const rec = g.record();
        assert.equal(rec.finished, true);

        const replay = Match.replay(rec);
        assert.equal(replay.winner, g.winner);
        assert.deepEqual(replay.events, g.events);
    }
    assert.deepEqual([...seenHeroes].sort(), Object.keys(D.heroesForVersion(14)).filter(name => !['黑玫瑰', '六姐'].includes(name)).sort());
    assert.deepEqual([...winners].sort(), ['潛伏戰線', '軍情處'].sort());
});

test('eight-seat room keeps both humans in the two camps, enforces turns and starts a new round', () => {
    const table = startTable('fengsheng', ['human', 'bot', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    assert.equal(state.views[0].active, null);
    assert.equal(state.views[2].active, null);
    assert.ok(state.views[0].decision);
    assert.equal(state.views[2].decision, null);
    // Human seats enable showAllFactions by default in v50, and each seat can opt out privately during draft.
    assert.equal(state.views[0].showAllFactions, true);
    assert.equal(state.views[2].showAllFactions, true);
    for (const seat of [0, 2]) {
        assert.deepEqual(state.views[seat].players.filter(p => p.role).map(p => p.i), [0, 2]);
    }
    const humanRoles = [0, 2].map(i => state.views[i].players[i].role);
    state = table.command({
        action: 'move',
        seat: 0,
        decision: state.views[0].decision,
        move: { showAllFactions: false }
    });
    assert.ok(state.views[0].players[0].role);
    assert.equal(state.views[0].players[2].role, null);
    assert.ok(state.views[2].players[0].role);
    for (const seat of [0, 2]) {
        const v = state.views[seat];
        const [prior] = v.rolePredictions;
        const ownRole = v.players[seat].role;
        assert.equal(prior.id, 0);
        for (const p of v.players) {
            assert.ok(Math.abs(prior.probs[p.i].打醬油 - (p.ai ? 2 / 6 : 0)) < 1e-12);
            const own = p.i === seat ? 1 : p.ai ? (4 / 6) * (2 / 5) : 2 / 5;
            assert.ok(Math.abs(prior.probs[p.i][ownRole] - own) < 1e-12);
        }
    }

    state = table.command({
        action: 'move',
        seat: 0,
        decision: state.views[0].decision,
        move: { hero: '老鬼' }
    });
    assert.ok(state.views[2].decision);
    assert.ok(state.views[2].players[0].role);
    state = table.command({
        action: 'move',
        seat: 2,
        decision: state.views[2].decision,
        move: { showAllFactions: false }
    });
    assert.equal(state.views[2].players[0].role, null);
    state = table.command({
        action: 'move',
        seat: 2,
        decision: state.views[2].decision,
        move: { hero: '情報處長' }
    });
    const starter = state.views[0].events.find(e => e.kind === 'deal').seat;
    for (const seat of [0, 2]) assert.equal(state.views[seat].events.find((e) => e.kind === 'turn').seat, starter);
    assert.deepEqual([0, 2].map(i => state.views[i].players[i].role), humanRoles);
    if (state.record.opening) assert.equal(state.record.opening.firstSeat, starter);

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
    assert.ok(['潛伏戰線', '軍情處', '平手'].includes(state.record.winner));

    state = table.command({ action: 'next', seat: 0, decision: state.views[0].decision });
    assert.equal(state.views[0].phase, '選將');
    assert.deepEqual(state.views[0].rolePredictions.map((p) => p.id), [0]);
});

test('each private prediction uses the BOT model at its public event, through a probe, replay and undo', () => {
    const seats = botSeats();
    seats[0].ai = seats[2].ai = false;
    const g = new Match(seats, 53, 14);
    assert.ok(g.move(0, { hero: '刀鋒' }));
    assert.ok(g.move(2, { hero: '老金' }));
    const prefix = structuredClone(g.record());
    const before = [0, 2].map((seat) => structuredClone(g.view(seat).rolePredictions));
    for (const [i, seat] of [0, 2].entries()) {
        assert.deepEqual(before[i].at(-1).probs, g.roleProbs(g.players[seat]));
    }
    assert.notDeepEqual(before[0], before[1]);
    const probe = findCard((c) => c.probe === (g.players[1].role === '潛伏戰線' ? 'blueDraw' : 'redDraw'));
    g.players[0].hand = [probe];
    g.assignHero(g.players[1], '黑玫瑰');
    startPlay(g, 'use/試探/' + probe);
    assert.ok(g.move(0, { key: '1' }));
    const reveal = g.events.find((e) => e.kind === 'probe');
    for (const [i, seat] of [0, 2].entries()) {
        const history = g.view(seat).rolePredictions;
        assert.deepEqual(history.filter((step) => step.id < reveal.id), before[i]);
        assert.deepEqual(history.at(-1).probs, g.roleProbs(g.players[seat]));
        if (seat === 0) {
            assert.equal(history.at(-1).id, reveal.id);
            assert.ok(Math.abs(history.at(-1).probs[1][g.players[1].role] - 1) < 1e-12);
        } else {
            assert.deepEqual(history, before[i]);
        }
    }
    assert.ok(g.events.every((e) => !('rolePredictions' in e) && !('probs' in e)));
    assert.ok(!('rolePredictions' in g.record()));
    assert.equal(g.view(-1).rolePredictions, undefined);

    const restored = Match.replay(prefix);
    for (const [i, seat] of [0, 2].entries()) assert.deepEqual(restored.view(seat).rolePredictions, before[i]);
    while (restored.prompt) assert.ok(restored.move(restored.prompt.seat, restored.bot()));
    assert.ok(restored.winner);
    const replay = Match.replay(restored.record());
    for (const seat of [0, 2]) {
        const history = replay.view(seat).rolePredictions;
        assert.deepEqual(history, restored.view(seat).rolePredictions);
        assert.deepEqual(history.at(-1).probs, restored.roleProbs(restored.players[seat]));
    }
});

function predictionAt(g, kind, seat) {
    const event = g.events.findLast((e) => e.kind === kind);
    assert.ok(event, kind);
    return g.view(seat).rolePredictions.findLast((step) => step.id <= event.id).probs;
}

test('v13 a black burn and 調度 give weak evidence, including when several seats repeat the same read', () => {
    const g = tacticalTable([0], ['情報處長', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈']);
    const [actor, target, , observer] = g.players;
    const odds = (p) => p / (1 - p);
    const before = odds(g.roleProbs(observer)[target.i].潛伏戰線);
    const actorRead = g.roleProbs(actor);
    const used = new Set();
    const burn = findCard((c) => c.name === '燒毀', used);
    const gift = findCard((c) => c.name === '直達情報', used);
    actor.hand = [burn, gift, findCard((c) => c.name === '直達情報', used)];
    target.intel = [findCard((c) => c.color === '黑', used)];
    startPlay(g, 'use/燒毀/' + burn);
    assert.ok(g.move(actor.i, { key: String(target.i) }));
    const afterBurn = odds(predictionAt(g, 'burn', observer.i)[target.i].潛伏戰線);
    assert.ok(afterBurn / before > 1.4 && afterBurn / before < 1.7);
    startPlay(g, 'skill/調度');
    assert.ok(g.move(actor.i, { key: String(target.i) }));
    assert.ok(g.move(actor.i, { key: String(gift) }));
    const afterGift = odds(predictionAt(g, 'skill', observer.i)[target.i].潛伏戰線);
    assert.ok(afterGift / afterBurn > 1.1 && afterGift / afterBurn < 1.3);
    assert.deepEqual(g.roleProbs(actor), actorRead);

    for (const group of [[0, 1, 2], [3, 4, 5]]) {
        for (const i of group) for (const j of group) if (i !== j) g.publicClues[i].helpful[j] += 50;
    }
    const inferred = g.inferRoles(observer, false);
    const weights = inferred.weighted.map((entry) => entry.weight);
    assert.ok(Math.max(...weights) > Math.min(...weights));
    assert.ok(Math.max(...weights) / Math.min(...weights) <= 4 + 1e-10);
    g.publicClues[actor.i].helpful[observer.i] += 50;
    assert.deepEqual(g.roleProbs(observer, false), inferred.probs);
});

test('v13 a colored 狙擊 points to the sniper’s camp regardless of who held the card', () => {
    for (const [color, expected] of [['紅', '軍情處'], ['藍', '潛伏戰線'], ['黑', null]]) {
        const g = tacticalTable([], ['閃靈', '黑玫瑰', '老金', '六姐', '小馬哥', '刀鋒']);
        const [sniper, target] = g.players;
        sniper.hand = [0, 1];
        const card = findCard((c) => c.color === color && c.id > 1);
        target.intel = [card];
        startPlay(g, 'skill/狙擊');
        assert.ok(g.move(sniper.i, { key: String(target.i) }));
        assert.ok(g.move(sniper.i, { key: 'cancel' }));
        assert.ok(Math.abs(g.roleProbs(null)[sniper.i].潛伏戰線 - 0.5) < 1e-10);
        startPlay(g, 'skill/狙擊');
        assert.ok(g.move(sniper.i, { key: String(target.i) }));
        assert.ok(g.move(sniper.i, { key: String(card) }));
        const publicRead = g.roleProbs(null)[sniper.i];
        if (expected) {
            assert.ok(publicRead[expected] > 0.9 && publicRead[expected] < 1);
            assert.ok(predictionAt(g, 'burn', target.i)[sniper.i][expected] > 0.9);
            assert.equal(g.knownRoleOf(target, sniper), null);
        } else {
            assert.ok(Math.abs(publicRead.潛伏戰線 - 0.5) < 1e-10);
        }
    }
});

test('a returned direct send updates predictions about its chosen address only when the original is revealed', () => {
    function send(color) {
        const g = tacticalTable([0]);
        const card = findCard((c) => c.delivery === '直達' && c.color === color);
        g.players[0].hand = [card];
        startPlay(g, 'send/' + card);
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.move(1, { key: 'reject' }));
        assert.ok(g.players[0].intel.includes(card));
        return g;
    }
    const red = send('紅'), black = send('黑');
    for (const kind of ['transmit', 'reject', 'MustAccept']) {
        assert.deepEqual(predictionAt(red, kind, 3), predictionAt(black, kind, 3));
    }
    const before = predictionAt(red, 'reject', 3)[1].潛伏戰線;
    assert.ok(predictionAt(red, 'intel', 3)[1].潛伏戰線 > before);
    assert.ok(predictionAt(black, 'intel', 3)[1].潛伏戰線 < before);
    assert.equal(red.view(3).players[1].role, null);
    assert.deepEqual(predictionAt(red, 'intel', 0), predictionAt(black, 'intel', 0));
});

test('a swapped card identifies tendencies of the swapper and original holder, even after someone else intercepts', () => {
    function swap(color, intercept, confirmed) {
        const g = tacticalTable([confirmed]);
        const used = new Set();
        const original = findCard((c) => c.delivery === '密電' && c.color === '紅', used);
        const replacement = findCard((c) => c.name === '調包' && c.color === color, used);
        const catchCard = findCard((c) => c.name === '截獲', used);
        g.players[0].hand = [original];
        g.players[2].hand = [replacement];
        g.players[4].hand = [catchCard];
        startPlay(g, 'send/' + original);
        assert.ok(g.move(1, { key: 'accept' }));
        assert.ok(g.move(2, { key: 'swap/' + replacement }));
        assert.ok(g.move(4, { key: intercept ? 'intercept/' + catchCard : 'pass' }));
        assert.ok(g.players[intercept ? 4 : 1].intel.includes(replacement));
        return g;
    }
    const black = swap('黑', true, 2), blue = swap('藍', true, 2);
    const before = predictionAt(black, 'swap', 3);
    for (const kind of ['acceptIntent', 'swap', 'intercept']) {
        assert.deepEqual(predictionAt(black, kind, 3), predictionAt(blue, kind, 3));
    }
    const after = predictionAt(black, 'intel', 3);
    assert.ok(after[1].軍情處 > before[1].軍情處 + 0.05); // a known red swapper attacked the holder
    assert.ok(Math.abs(after[4].軍情處 - after[5].軍情處) < 1e-10); // the eventual interceptor was not that target
    assert.deepEqual(after, predictionAt(swap('黑', false, 2), 'intel', 3));
    assert.deepEqual(after, black.roleProbs(black.players[3]));
    assert.equal(black.view(3).players[1].role, null);

    const knownHolder = swap('黑', true, 1);
    assert.ok(predictionAt(knownHolder, 'intel', 3)[2].潛伏戰線 > predictionAt(knownHolder, 'swap', 3)[2].潛伏戰線 + 0.05);
    assert.equal(knownHolder.view(3).players[2].role, null);
});

test('v13 a self-swap reveals its direction to a private reader before the other seats learn it', () => {
    function swap(oldColor, newColor, delivery) {
        const g = tacticalTable([], ['刀鋒', '黑玫瑰', '老金', '六姐', '譯電員', '閃靈']);
        const [sender, swapper, , observer, reader, last] = g.players;
        const used = new Set();
        const old = findCard((c) => c.delivery === delivery && c.color === oldColor, used);
        const replacement = findCard((c) => c.name === '調包' && c.color === newColor, used);
        const intercept = findCard((c) => c.name === '截獲', used);
        sender.hand = [old];
        swapper.hand = [replacement];
        reader.hand = [intercept];
        last.hand = [findCard((c) => c.name === '截獲', used)];
        g.pile = [findCard((c) => c.name === '直達情報', used)];
        startPlay(g, 'send/' + old);
        assert.ok(g.move(swapper.i, { key: 'accept' }));
        const prior = g.roleProbs(observer)[swapper.i];
        assert.ok(g.move(swapper.i, { key: 'swap/' + replacement }));
        assert.ok(g.move(reader.i, { key: 'intercept/' + intercept }));
        const hidden = g.roleProbs(observer);
        const beforeRead = g.roleProbs(reader);
        assert.ok(g.move(reader.i, { key: 'suyi' }));
        const read = g.roleProbs(reader);
        assert.deepEqual(g.roleProbs(g.assumedPlayer(reader, reader.role)), beforeRead);
        assert.deepEqual(g.roleProbs(observer), hidden);
        assert.deepEqual(predictionAt(g, 'skill', reader.i), read);
        assert.ok(g.move(last.i, { key: 'pass' }));
        assert.ok(reader.intel.includes(replacement));
        const revealed = predictionAt(g, 'intel', observer.i);
        const camp = newColor === '藍' ? '軍情處' : '潛伏戰線';
        const odds = (row) => row[camp] / (1 - row[camp]);
        assert.equal(g.knownRoleOf(observer, swapper), null);
        assert.ok(Math.abs(read[swapper.i][camp] - g.roleProbs(reader)[swapper.i][camp]) < 1e-10);
        return { hidden, read: read[swapper.i], factor: odds(revealed[swapper.i]) / odds(prior) };
    }
    for (const [old, replacement] of [['紅', '藍'], ['藍', '紅']]) {
        const deliberate = swap(old, replacement, '文本');
        const same = swap(old, old, '文本');
        assert.deepEqual(deliberate.hidden, same.hidden);
        assert.notDeepEqual(deliberate.read, same.read);
        assert.ok(deliberate.factor > 15 && deliberate.factor < 25);
        const blind = swap(old, replacement, '密電');
        assert.ok(blind.factor > 7 && blind.factor < deliberate.factor);
    }
});

test('an inspected receipt is evidence about the current card even for a confirmed teammate', () => {
    function offer(color, take) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]), used = new Set();
        const [sender, holder, , ally] = g.players;
        const cipher = findCard((c) => c.delivery === '密電' && c.color === color, used);
        const decrypt = findCard((c) => c.name === '破譯', used);
        const swap = findCard((c) => c.name === '調包', used);
        sender.hand = [cipher];
        holder.hand = [decrypt];
        ally.hand = [swap];
        g.players[4].hand = [findCard((c) => c.name === '截獲', used)];
        const weights = () => g.hiddenColorWeights(ally, sender, '密電', null, g.players[g.transit.holder]);
        startPlay(g, 'send/' + cipher);
        const before = weights();
        assert.ok(g.move(holder.i, { key: 'poyi/' + decrypt }));
        assert.deepEqual(weights(), before);
        assert.ok(g.move(holder.i, { key: take ? 'accept' : 'reject' }));
        assert.equal(g.view(ally.i).transit.cardId, null);
        const after = weights();
        if (take) {
            assert.equal(g.prompt.seat, ally.i);
            assert.ok(g.move(ally.i, { key: 'swap/' + swap }));
            assert.deepEqual(g.hiddenColorWeights(holder, sender, '密電', null, holder), g.swapColorRates);
        }
        return { before, after };
    }
    const took = offer('藍', true), passed = offer('藍', false);
    assert.ok(took.after[2] < took.before[2] && passed.after[2] > passed.before[2]);
    assert.deepEqual(offer('黑', true), took, 'the same observed choice gives the same odds for either hidden card');
});

test('an interceptor evaluates a direct send using its original address after it moves', () => {
    const g = tacticalTable([0, 1, 2, 3, 4, 5]), used = new Set();
    const [sender, , first, , catcher, last] = g.players;
    const direct = findCard((c) => c.name === '直達情報', used);
    const intercept = findCard((c) => c.name === '截獲', used);
    sender.hand = [direct];
    catcher.hand = [intercept];
    last.hand = [findCard((c) => c.name === '調包', used)];
    startPlay(g, 'send/' + direct);
    assert.ok(g.move(sender.i, { key: String(first.i) }));
    const before = g.hiddenColorWeights(catcher, sender, '直達', null, first);
    assert.ok(g.move(first.i, { key: 'accept' }));
    assert.ok(g.move(catcher.i, { key: 'intercept/' + intercept }));
    assert.equal(g.transit.holder, catcher.i);
    assert.deepEqual(g.hiddenColorWeights(catcher, sender, '直達', null, catcher), before);
    assert.equal(g.view(catcher.i).transit.cardId, null);
});

test('an informed sender luring a cipher to a teammate at two is a color clue before it is revealed', () => {
    function redirected(color) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]), used = new Set();
        const [sender, first, ally] = g.players;
        const intel = findCard((c) => c.delivery === '密電' && c.color === color, used);
        const lure = findCard((c) => c.name === '調虎離山', used);
        sender.hand = [intel, lure];
        ally.intel = [0, 1].map(() => findCard((c) => c.color === '紅', used));
        startPlay(g, 'send/' + intel);
        const prior = () => g.hiddenColorWeights(ally, sender, '密電', null, g.players[g.transit.holder]);
        assert.ok(g.move(first.i, { key: 'accept' }));
        const before = prior();
        assert.ok(g.move(sender.i, { key: 'lure/' + lure + '/' + first.i }));
        assert.equal(g.prompt.seat, ally.i);
        assert.equal(g.view(ally.i).transit.cardId, null);
        assert.ok(prior()[0] > before[0]);
        assert.equal(g.bot().key, 'accept');
        return g.prompt.options;
    }
    assert.deepEqual(redirected('紅'), redirected('黑'));
});

test('choosing face-up intel updates the public forecast at send, without counting the same card on receipt', () => {
    for (const version of [8, 9]) {
        const g = tacticalTable([1], undefined, version), observer = 3;
        const open = findCard((c) => c.delivery === '文本' && c.color === '紅');
        g.players[0].hand = [open, findCard((c) => c.color === '黑')];
        const before = g.roleProbs(g.players[observer]);
        startPlay(g, 'send/' + open);
        const sent = predictionAt(g, 'transmit', observer);
        assert.notEqual(sent[0].潛伏戰線, before[0].潛伏戰線);
        if (version === 8) assert.ok(sent[0].潛伏戰線 > before[0].潛伏戰線);
        assert.ok(g.move(1, { key: 'accept' }));
        assert.deepEqual(predictionAt(g, 'intel', observer), sent);
    }
});

test('a third red intel without victory rules out red, while even a strong guess cannot confirm a target', () => {
    const g = tacticalTable(), [sender, holder, observer] = g.players;
    g.publicClues[holder.i].roleEvidence.軍情處 += 9;
    g._inferCacheKey = '';
    assert.ok(g.roleProbs(observer)[holder.i].軍情處 > 0.999);
    assert.equal(g.knownRoleOf(observer, holder), null);
    const used = new Set();
    const third = findCard((c) => c.color === '紅' && c.delivery === '直達', used);
    holder.intel = [0, 1].map(() => findCard((c) => c.color === '紅', used));
    sender.hand = [third];
    startPlay(g, 'send/' + third);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(g.winner, null);
    assert.equal(g.roleProbs(observer)[holder.i].潛伏戰線, 0);
    assert.equal(predictionAt(g, 'intel', observer.i)[holder.i].潛伏戰線, 0);
    assert.equal(g.view(observer.i).players[holder.i].role, null);
    g.removeIntelCard(holder, third, true);
    assert.equal(g.knownRoleOf(observer, holder), '軍情處');
});

test('a randomly dealt black intel provides no evidence that the player using 真偽莫辨 targeted its recipient', () => {
    const g = tacticalTable();
    const card = findCard((c) => c.name === '真偽莫辨');
    g.players[0].hand = [card];
    g.pile = g.cards.filter((c) => c.color === '黑' && c.id !== card).slice(0, 6).map((c) => c.id);
    const prior = g.roleProbs(g.players[3]);
    startPlay(g, 'use/真偽莫辨/' + card);
    assert.match(g.prompt.text, /英雄本色/);
    assert.ok(g.move(g.prompt.seat, { key: 'pass' }));
    const deals = g.events.filter((e) => e.kind === 'intel');
    assert.equal(deals.length, 6);
    assert.ok(deals.some((e) => e.seat !== 0 && e.color === '黑'));
    assert.deepEqual(predictionAt(g, 'intel', 3), prior);
});

test('BOT role inference never peeks at unrevealed roles or hands, and deduces teammates by elimination', () => {
    const g1 = new Match(botSeats(), 101, 14);
    const g2 = new Match(botSeats(), 101, 14);
    const active = g1.prompt.seat;

    // Swap two other living players' secret roles and secret hand cards (preserving hand counts)
    const others = [0, 1, 2, 3, 4, 5].filter((i) => i !== active);
    const a = others[0];
    const b = others.find((i) => g2.players[i].role !== g2.players[a].role);
    [g2.players[a].role, g2.players[b].role] = [g2.players[b].role, g2.players[a].role];
    [g2.players[a].camp, g2.players[b].camp] = [g2.players[b].camp, g2.players[a].camp];
    [g2.players[a].hand, g2.players[b].hand] = [g2.players[b].hand, g2.players[a].hand];
    g2._inferCacheKey = '';

    const opts1 = g1.buildPlayOptions(g1.players[active]);
    const opts2 = g2.buildPlayOptions(g2.players[active]);
    assert.deepEqual(
        opts1.map((o) => ({ key: o.key, score: +o.score.toFixed(6) })),
        opts2.map((o) => ({ key: o.key, score: +o.score.toFixed(6) })),
        'BOT scores must be invariant to hidden opponent roles and hidden hand cards'
    );

    // Elimination: if viewer is 潛伏戰線 and 3 other players are excluded from 潛伏戰線, both remaining seats are allies!
    g1.players[0].role = '潛伏戰線';
    g1.players[1].role = '軍情處';
    g1.players[2].role = '軍情處';
    g1.players[3].role = '軍情處';
    g1.players[5].role = '潛伏戰線';
    g1.players[4].role = '潛伏戰線';
    for (const s of [1, 2, 3]) g1.publicClues[s].excluded.add('潛伏戰線');
    g1._inferCacheKey = '';
    assert.equal(g1.knownRoleOf(g1.players[0], g1.players[4]), '潛伏戰線');
    assert.ok(g1.allyProb(g1.players[0], g1.players[4]) > 0.999);
});

test('v4 BOT saves a marginal opening probe, avoids unlocked self-black sends, and escorts winning teammate intel', () => {
    const g = new Match(
        Array.from({ length: 6 }, (_, i) => ({ ai: true, name: 'BOT ' + (i + 1) })),
        17, 4
    );
    const explicitRoles = tacticalRoles;
    explicitRoles.forEach((r, i) => {
        g.players[i].role = r;
        g.players[i].camp = D.camps[r];
    });
    g._inferCacheKey = '';

    const used = new Set();
    const probeBlue = chainCard((c) => c.name === '試探' && c.probe === 'blueDiscard' && c.color === '黑', used);
    const lockCard = chainCard((c) => c.name === '鎖定' && c.color === '黑', used);
    const blackOpen = chainCard((c) => c.delivery === '文本' && c.color === '黑', used);
    const redCipher = chainCard((c) => c.delivery === '密電' && c.color === '紅', used);
    const redDirect = chainCard((c) => c.delivery === '直達' && c.color === '紅', used);
    const r1 = chainCard((c) => c.color === '紅', used);
    const r2 = chainCard((c) => c.color === '紅', used);

    // With four cards, exposing an uncertain seat does not justify losing a card before sending.
    const p0 = g.players[0];
    p0.hand = [lockCard, probeBlue, blackOpen, redCipher];
    g.prompt = { seat: 0, text: '佈局', options: g.buildPlayOptions(p0) };
    assert.equal(g.bot().key, 'send/' + redCipher);

    // 2. Without 鎖定, holding 黑文本 + 紅密電: BOT sends 紅密電 instead of feeding itself open Black!
    p0.hand = [blackOpen, redCipher];
    g.prompt = { seat: 0, text: '佈局', options: g.buildPlayOptions(p0) };
    assert.equal(g.bot().key, 'send/' + redCipher);

    // 3. Confirmed teammate (seat 2) has 2 Red intel: BOT uses 鎖定 on teammate first to escort winning 3rd Red!
    g.publicClues[2].confirmed = '潛伏戰線';
    g.players[2].intel = [r1, r2];
    g._inferCacheKey = '';
    p0.hand = [lockCard, redDirect];
    g.prompt = { seat: 0, text: '佈局', options: g.buildPlayOptions(p0) };
    assert.equal(g.bot().key, 'use/鎖定/' + lockCard);
    const lockTargetScore2 = g.lockTargetScore(p0, g.players[2], [redDirect]);
    const lockTargetScore1 = g.lockTargetScore(p0, g.players[1], [redDirect]);
    assert.ok(lockTargetScore2 > lockTargetScore1, 'escort-locking 2-intel teammate outranks enemy when holding only Red');
});

test('BOT decrypts unknown ciphers with 破譯 and blocks 2-intel sender from bouncing winning intel back', () => {
    const g = new Match(
        Array.from({ length: 6 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        23, 14
    );
    const explicitRoles = ['軍情處', '軍情處', '潛伏戰線', '軍情處', '潛伏戰線', '潛伏戰線'];
    explicitRoles.forEach((r, i) => {
        g.players[i].role = r;
        g.players[i].camp = D.camps[r];
    });
    g.move(0, { hero: '刀鋒' });
    g.move(1, { hero: '老槍' });
    g.move(2, { hero: '大美女' });
    g.move(3, { hero: '小馬哥' });
    g.move(4, { hero: '怪盜九九' });

    g.move(5, { hero: '閃靈' });
    g.players[5].hand = [];
    const used = new Set();
    const b1 = findCard((c) => c.color === '藍', used);
    const b2 = findCard((c) => c.color === '藍', used);
    const blueCipher = findCard((c) => c.delivery === '密電' && c.color === '藍', used);
    const poyiCard = findCard((c) => c.name === '破譯' && c.color === '黑', used);
    const safeFiller = () => findCard((c) => c.name === '直達情報', used);

    // Sender (seat 0, Blue) already has 2 Blue intel and sends an unlocked 密電!
    g.players[0].intel = [b1, b2];
    g.publicClues[0].confirmed = '軍情處';
    g._inferCacheKey = '';
    g.players[0].hand = [blueCipher, safeFiller()];
    g.players[1].hand = [safeFiller()];
    g.players[2].hand = [safeFiller()];
    g.players[3].hand = [safeFiller()];
    g.players[4].hand = [safeFiller()];
    g.players[5].hand = [poyiCard];
    g.prompt.options = g.buildPlayOptions(g.players[0]);

    assert.equal(g.move(0, { key: 'send/' + blueCipher }), true);
    // The first four seats pass. Seat 5 can inspect before deciding whether to return it.
    for (const seat of [1, 2, 3, 4]) assert.ok(g.move(seat, { key: 'reject' }));
    assert.equal(g.prompt.seat, 5);
    assert.equal(g.bot().key, 'poyi/' + poyiCard);
    assert.equal(g.move(5, g.bot()), true);
    assert.equal(g.prompt.seat, 5);
    assert.equal(g.bot().key, 'accept');
});

test('v4 BOT reserves 識破 for consequential actions, uses 破譯, and varies target seats', () => {
    const g = new Match(
        Array.from({ length: 6 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        31, 4
    );
    tacticalRoles.forEach((r, i) => { g.players[i].role = r; g.players[i].camp = D.camps[r]; });
    g.move(0, { hero: '貝雷帽' });
    g.move(1, { hero: '刀鋒' });
    g.move(2, { hero: '小馬哥' });
    g.move(3, { hero: '大美女' });
    g.move(4, { hero: '老槍' });

    g.move(5, { hero: '閃靈' });
    g.players[5].hand = [];
    const used = new Set();
    g.publicClues[1].confirmed = '軍情處';
    g.publicClues[0].confirmed = '潛伏戰線';
    g._inferCacheKey = '';
    const probeId = chainCard((c) => c.probe === 'redDiscard', used);
    const lockId = chainCard((c) => c.name === '鎖定', used);
    const shipo1 = chainCard((c) => c.name === '識破', used);
    const shipo2 = chainCard((c) => c.name === '識破', used);
    const k1 = chainCard((c) => c.color === '黑', used);
    const k2 = chainCard((c) => c.color === '黑', used);
    const filler = () => chainCard((c) => c.name === '退回', used);

    g.players[0].hand = [probeId, lockId, filler()];
    g.players[1].hand = [shipo1, filler()];
    g.players[2].hand = [shipo2, filler()];
    g.players[3].hand = [filler()];
    g.players[4].hand = [filler()];
    g.prompt.options = g.buildPlayOptions(g.players[0]);

    assert.equal(g.move(0, { key: 'use/試探/' + probeId }), true);
    assert.equal(g.move(0, { key: '1' }), true);
    // Seat 1 & Seat 2 pass on a probe whose public miss is already certain.
    while (g.prompt && g.prompt.options.some((o) => o.key.startsWith('shipo/'))) {
        assert.equal(g.bot().key, 'pass', 'BOT should not waste 識破 on a known miss');
        g.move(g.prompt.seat, g.bot());
    }
    // Resolve any post-probe triggers (e.g. discard or 拷問) until Seat 0 returns to main 佈局 options
    while (g.prompt && !g.prompt.options.some((o) => o.mode === 'send')) {
        g.move(g.prompt.seat, g.bot());
    }

    // Now give Seat 1 two Black intel and lock Seat 1: Seat 1 MUST use 識破 to save itself!
    g.players[1].intel = [k1, k2];
    g._inferCacheKey = '';
    assert.equal(g.move(0, { key: 'use/鎖定/' + lockId }), true);
    assert.equal(g.move(0, { key: '1' }), true);
    assert.equal(g.prompt.seat, 1);
    assert.ok(g.bot().key.startsWith('shipo/'), 'BOT at 2 Black must counter 鎖定 on itself');

    // Count contested probes once, even when several players counter in the same chain.
    const locks = Array(6).fill(0);
    const probes = Array(6).fill(0);
    let poyiUsed = 0;
    let contestedProbes = 0;
    for (let seed = 1; seed <= 60; seed++) {
        const m = new Match(botSeats(), seed, 4);
        while (!m.winner) m.move(m.prompt.seat, m.bot());
        const contested = new Set();
        for (const ev of m.events) {
            if (ev.kind === 'card' && ev.as === '鎖定' && ev.target != null) locks[ev.target]++;
            if (ev.kind === 'card' && ev.as === '試探' && ev.target != null) probes[ev.target]++;
            if (ev.kind === 'card' && ev.as === '破譯') poyiUsed++;
            if (ev.kind === 'response' && ev.as === '識破' && ev.text.includes('試探')) contested.add(ev.useId);
        }
        contestedProbes += contested.size;
    }
    const totalLocks = locks.reduce((a, b) => a + b, 0);
    const totalProbes = probes.reduce((a, b) => a + b, 0);
    assert.ok(locks[0] < totalLocks * 0.3, 'Seat 0 lock share must stay balanced: ' + locks.join(','));
    assert.ok(probes[0] < totalProbes * 0.3, 'Seat 0 probe share must stay balanced: ' + probes.join(','));
    assert.ok(locks[5] > totalLocks * 0.08, 'The sixth seat must also be targeted: ' + locks.join(','));
    assert.ok(poyiUsed >= 50, 'BOTs must actively use 破譯 across matches: ' + poyiUsed);
    assert.ok(contestedProbes > 0 && contestedProbes < totalProbes, 'some probes merit a counter: ' + contestedProbes);
});

test('v4 a hidden target counters a probe that would expose it and strip a card', () => {
    const g = chainTable([0]);
    const probe = chainCard((c) => c.probe === 'blueDiscard');
    const counter = chainCard((c) => c.name === '識破');
    g.players[0].hand = [probe];
    g.players[1].hand = [counter, chainCard((c) => c.name === '鎖定')];
    startPlay(g, 'use/試探/' + probe);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.prompt.seat, 1);
    assert.equal(g.bot().key, 'shipo/' + counter);
    assert.ok(g.move(1, g.bot()));
    assert.equal(g.publicClues[1].confirmed, null);
    assert.equal(g.players[1].hand.length, 1);
});

test('情報處長 spends a probe on a threatening hand only when it can afford the follow-up send', () => {
    const g = tacticalTable([1]);
    const actor = g.players[0];
    g.assignHero(actor, '情報處長');
    const probe = findCard((c) => c.probe === 'blueDiscard' && c.color === '黑');
    actor.hand = [probe, findCard((c) => c.name === '截獲' && c.color === '黑')];
    g.players[1].hand = [findCard((c) => c.name === '退回' && c.color === '藍')];
    g.players[1].intel = D.cards.filter((c) => c.color === '藍').slice(0, 2).map((c) => c.id);
    g.prompt.options = g.buildPlayOptions(actor);
    assert.ok(g.bot().key.startsWith('send/'));

    for (const name of ['破譯', '調虎離山', '退回']) actor.hand.push(findCard((c) => c.name === name && c.color === '紅'));
    g.prompt.options = g.buildPlayOptions(actor);
    assert.equal(g.bot().key, 'use/試探/' + probe);
    assert.ok(g.move(0, g.bot()));
    assert.equal(g.bot().key, '1');
});

test('direct send prefers a teammate to a return, and the blind target weighs denial against black risk', () => {
    const used = new Set();
    const red = findCard((c) => c.name === '燒毀' && c.color === '紅', used);
    const black = findCard((c) => c.name === '燒毀' && c.color === '黑', used);
    const blackIntel = [1, 2].map(() => findCard((c) => c.color === '黑', used));
    function offer(id, blackCount) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]);
        g.players[0].hand = [id];
        g.players[1].intel = blackIntel.slice(0, blackCount);
        startPlay(g, 'send/' + id);
        if (id === red && blackCount === 1) assert.ok(['2', '5'].includes(g.bot().key));
        assert.ok(g.move(0, { key: '1' })); // A human deliberately addresses the opposing seat.
        assert.equal(g.view(1).transit.cardId, null);
        return g;
    }
    const ordinary = offer(red, 1);
    const disguised = offer(black, 1);
    assert.deepEqual(ordinary.prompt.options, disguised.prompt.options);
    assert.equal(ordinary.bot().key, 'reject');
    assert.ok(ordinary.move(1, ordinary.bot()));
    assert.ok(ordinary.players[0].intel.includes(red));
    assert.equal(offer(red, 2).bot().key, 'reject');
});

test('the BOT blocks an open rival color even at opening stakes; v7 kept passing it', () => {
    const used = new Set();
    const open = findCard((c) => c.color === '紅' && c.delivery === '文本', used);
    const reds = [1, 2].map(() => findCard((c) => c.color === '紅', used));
    const quiet = tacticalTable([0, 1, 2, 3, 4, 5], undefined, 7);
    quiet.players[0].hand = [open];
    startPlay(quiet, 'send/' + open);
    assert.equal(quiet.bot().key, 'reject');
    assert.ok(quiet.move(1, quiet.bot()));
    assert.equal(quiet.prompt.seat, 2);
    assert.equal(quiet.bot().key, 'accept');
    assert.ok(quiet.move(2, quiet.bot()));
    assert.ok(quiet.players[2].intel.includes(open));

    const opening = tacticalTable([0, 1, 2, 3, 4, 5]);
    opening.players[0].hand = [open];
    startPlay(opening, 'send/' + open);
    assert.equal(opening.bot().key, 'accept');

    const block = tacticalTable([2]);
    block.players[0].hand = [open];
    block.players[2].intel = reds;
    startPlay(block, 'send/' + open);
    const redBefore = block.roleProbs(block.players[3])[1].潛伏戰線;
    assert.equal(block.bot().key, 'accept');
    assert.ok(block.move(1, block.bot()));
    assert.ok(block.players[1].intel.includes(open));
    assert.ok(block.roleProbs(block.players[3])[1].潛伏戰線 <= redBefore);
});

function offerForDecryption(g, color, delivery = '密電', seat = 1) {
    const used = new Set(g.players.flatMap((p) => p.intel));
    const intel = findCard((c) => c.delivery === delivery && c.color === color, used);
    const decrypt = findCard((c) => c.name === '破譯', used);
    g.players[0].hand = [intel];
    g.players[seat].hand = [decrypt];
    startPlay(g, 'send/' + intel);
    if (delivery === '直達') assert.ok(g.move(0, { key: String(seat) }));
    assert.equal(g.view(seat).transit.cardId, null);
    return { intel, decrypt };
}

test('after 破譯 either camp denies a reachable rival its second or winning third intel', () => {
    for (const color of ['紅', '藍']) {
        for (const count of [1, 2]) {
            const g = tacticalTable();
            if (color === '藍') {
                for (const p of g.players) {
                    p.role = p.role === '軍情處' ? '潛伏戰線' : '軍情處';
                    p.camp = D.camps[p.role];
                }
            }
            const holder = g.players[1], rival = g.players[2], observer = g.players[3];
            g.publicClues[rival.i].confirmed = rival.role;
            rival.intel = g.cards.filter((c) => c.name === '直達情報' && c.color === color).slice(0, count).map((c) => c.id);
            const { intel, decrypt } = offerForDecryption(g, color);
            assert.equal(g.bot().key, 'poyi/' + decrypt);
            assert.ok(g.move(holder.i, g.bot()));
            assert.equal(g.view(rival.i).transit.cardId, null);
            assert.equal(g.bot().key, 'accept');
            const before = g.roleProbs(observer)[holder.i][rival.role];
            assert.ok(g.move(holder.i, g.bot()));
            assert.deepEqual(holder.intel, [intel]);
            assert.equal(g.intelCount(rival, color), count);
            assert.equal(g.winner, null);
            assert.ok(g.roleProbs(observer)[holder.i][rival.role] <= before + 1e-9);
        }
    }
});

test('BOT spends 破譯 to defend against a confirmed near-win and can save it against an opening intel', () => {
    for (const count of [0, 2]) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]);
        g.players[2].intel = g.cards.filter((c) => c.name === '直達情報' && c.color === '紅').slice(0, count).map((c) => c.id);
        const { decrypt } = offerForDecryption(g, '紅');
        assert.equal(g.bot().key, count ? 'poyi/' + decrypt : 'reject');
    }
});

test('only inspection distinguishes an enemy-colored cipher from lethal black intel', () => {
    function offer(color, swapHiddenRoles) {
        const g = tacticalTable([2]);
        if (swapHiddenRoles) {
            const [a, b] = [g.players[3], g.players[5]];
            [a.role, b.role] = [b.role, a.role];
            [a.camp, b.camp] = [b.camp, a.camp];
        }
        for (const [seat, col] of [[1, '黑'], [2, '紅']]) {
            g.players[seat].intel = g.cards.filter((c) => c.name === '直達情報' && c.color === col).slice(0, 2).map((c) => c.id);
        }
        const { decrypt } = offerForDecryption(g, color);
        const blind = g.prompt.options;
        assert.ok(g.move(1, { key: 'poyi/' + decrypt }));
        return { blind, informed: g.prompt.options, choice: g.bot().key };
    }
    const red = offer('紅', false), black = offer('黑', false);
    assert.deepEqual(red.blind, black.blind);
    assert.equal(red.choice, 'accept');
    assert.equal(black.choice, 'reject');
    assert.deepEqual(offer('紅', true), red);
});

test('after 破譯 a direct refusal prices only the sender, even with a rival at match point elsewhere', () => {
    for (const seat of [1, 2]) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]);
        const color = seat === 1 ? '紅' : '藍';
        const collector = seat === 1 ? g.players[0] : g.players[3];
        collector.intel = g.cards.filter((c) => c.name === '直達情報' && c.color === color).slice(0, 2).map((c) => c.id);
        const { intel, decrypt } = offerForDecryption(g, color, '直達', seat);
        assert.ok(g.move(seat, { key: 'poyi/' + decrypt }));
        const defend = collector.i === 0;
        assert.equal(g.bot().key, defend ? 'accept' : 'reject');
        assert.ok(g.move(seat, g.bot()));
        assert.ok(g.players[defend ? seat : 0].intel.includes(intel));
        assert.equal(g.intelCount(collector, color), 2);
    }
});

test('v4 the sender and its teammate can each restore a converted lock for a black follow-up', () => {
    for (const restoringSeat of [0, 2]) {
        const g = chainTable([0, 1, 2, 3, 4, 5]);
        const probe = chainCard((c) => c.name === '試探');
        const black = chainCard((c) => c.name === '燒毀' && c.color === '黑');
        const counter = chainCard((c) => c.name === '識破' && c.color === '黑');
        const restore = chainCard((c) => c.name === '識破' && c.color === '藍');
        g.players[0].hand = [probe, black];
        g.players[1].hand = [counter];
        g.players[restoringSeat].hand.push(restore);
        startPlay(g, 'skillLock/亮劍/' + probe);
        assert.ok(g.move(0, { key: '1' }));
        assert.equal(g.prompt.seat, 1);
        assert.ok(g.move(1, { key: 'shipo/' + counter }));
        assert.equal(g.prompt.seat, restoringSeat);
        assert.equal(g.bot().key, 'shipo/' + restore);
        assert.ok(g.move(restoringSeat, g.bot()));
        assert.ok(g.lockedSeats.has(1));
        assert.ok(g.move(0, { key: 'send/' + black }));
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.players[1].intel.includes(black));
    }
});

test('v4 the sender saves 識破 when spending it would consume the only black follow-up', () => {
    const g = chainTable([0, 1, 2, 3, 4, 5]);
    const lock = chainCard((c) => c.name === '鎖定' && c.color === '紅');
    const payload = chainCard((c) => c.name === '識破' && c.color === '黑');
    const counter = chainCard((c) => c.name === '識破' && c.color === '藍');
    g.players[0].hand = [lock, payload];
    g.players[1].hand = [counter];
    startPlay(g, 'use/鎖定/' + lock);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.prompt.seat, 1);
    assert.ok(g.move(1, { key: 'shipo/' + counter }));
    assert.equal(g.prompt.seat, 0);
    assert.equal(g.bot().key, 'pass');
});

test('v4 識破 protects ordinary teammate intel from 截獲 and allows a beneficial diversion', () => {
    for (const color of ['紅', '黑']) {
        const g = chainTable([0, 1, 2, 3, 4, 5]);
        const intel = chainCard((c) => c.name === '燒毀' && c.color === color);
        const counter = chainCard((c) => c.name === '識破' && c.color === '藍');
        const intercept = chainCard((c) => c.name === '截獲');
        g.players[0].hand = [intel, counter];
        g.players[3].hand = [intercept];
        startPlay(g, 'send/' + intel);
        assert.ok(g.move(0, { key: '2' }));
        assert.ok(g.move(2, { key: 'accept' }));
        assert.equal(g.view(3).transit.cardId, null);
        assert.ok(g.move(3, { key: 'intercept/' + intercept }));
        assert.equal(g.prompt.seat, 0);
        assert.equal(g.bot().key, color === '紅' ? 'shipo/' + counter : 'pass');
        assert.ok(g.move(0, g.bot()));
        assert.ok(g.players[color === '紅' ? 2 : 3].intel.includes(intel));
    }
});

test('v4 direct refusal bypasses 調虎離山 and the sender can defend the forced return from 截獲', () => {
    const g = chainTable([0, 1, 2, 3, 4, 5]);
    const intel = chainCard((c) => c.name === '燒毀' && c.color === '紅');
    const counter = chainCard((c) => c.name === '識破' && c.color === '藍');
    const lure = chainCard((c) => c.name === '調虎離山');
    const intercept = chainCard((c) => c.name === '截獲');
    g.players[0].intel = [chainCard((c) => c.name === '鎖定' && c.color === '紅')];
    g.players[0].hand = [intel, counter];
    g.players[3].hand = [lure];
    g.players[4].hand = [intercept];
    startPlay(g, 'send/' + intel);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.prompt.seat, 1);
    assert.ok(g.move(1, { key: 'reject' }));
    assert.equal(g.transit.holder, 0);
    assert.equal(g.prompt.seat, 4);
    assert.deepEqual(g.players[3].hand, [lure]);
    assert.ok(g.move(4, { key: 'intercept/' + intercept }));
    assert.equal(g.prompt.seat, 0);
    assert.equal(g.bot().key, 'shipo/' + counter);
    assert.ok(g.move(0, g.bot()));
    assert.ok(g.players[0].intel.includes(intel));
});

test('v4 competing 截獲 resolve newest first, and 識破 can restore the earlier claim', () => {
    for (const counterLatest of [false, true]) {
        const g = chainTable();
        const used = new Set();
        const intel = chainCard((c) => c.delivery === '直達' && c.color === '紅', used);
        const [first, last] = [1, 2].map(() => chainCard((c) => c.name === '截獲', used));
        const counter = chainCard((c) => c.name === '識破', used);
        const decrypt = chainCard((c) => c.name === '破譯', used);
        g.players[0].hand = [intel];
        g.players[1].hand = [decrypt];
        g.players[3].hand = [first];
        g.players[4].hand = [last];
        if (counterLatest) g.players[5].hand = [counter];
        startPlay(g, 'send/' + intel);
        assert.ok(g.move(0, { key: '1' }));
        assert.equal(g.move(3, { key: 'intercept/' + first }), false);
        assert.ok(g.move(1, { key: 'poyi/' + decrypt }));
        if (counterLatest) assert.ok(g.move(5, { key: 'pass' }));
        assert.equal(g.view(1).transit.cardId, intel);
        assert.equal(g.view(3).transit.cardId, null);
        assert.ok(g.move(1, { key: 'accept' }));
        assert.ok(g.move(3, { key: 'intercept/' + first }));
        assert.equal(g.transit.holder, 1);
        assert.ok(g.players.every((p) => !p.intel.includes(intel)));
        assert.ok(g.move(4, { key: 'intercept/' + last }));
        if (counterLatest) {
            assert.deepEqual(g.view(5).responseOrder, ['小馬哥的【截獲】', '六姐的【截獲】', '黑玫瑰收件']);
            assert.equal(g.view(5).transit.cardId, null);
            assert.ok(g.move(5, { key: 'shipo/' + counter }));
        }
        const winner = counterLatest ? 3 : 4;
        assert.deepEqual(g.events.filter((e) => e.kind === 'intercept').map((e) => e.seat), [winner]);
        assert.deepEqual(g.events.filter((e) => e.kind === 'intel' && e.card === intel).map((e) => [e.seat, e.from]), [[winner, 0]]);
        assert.equal(g.events.filter((e) => e.kind === 'cardMiss').length, counterLatest ? 0 : 1);
        assert.ok(g.players[winner].intel.includes(intel));
    }
});

test('v4 receipt responses follow a reversed route and only the first valid relocation takes effect', () => {
    for (const playLure of [true, false]) {
        const g = chainTable();
        const used = new Set();
        const intel = chainCard((c) => c.delivery === '密電' && c.color === '藍', used);
        const back = chainCard((c) => c.name === '退回', used);
        const intercept = chainCard((c) => c.name === '截獲', used);
        const lure = chainCard((c) => c.name === '調虎離山', used);
        g.players[0].hand = [intel];
        g.players[2].hand = [back];
        g.players[3].hand = [intercept];
        g.players[5].hand = [lure];
        startPlay(g, 'send/' + intel);
        assert.ok(g.move(1, { key: 'reject' }));
        assert.ok(g.move(2, { key: 'tuihui/' + back }));
        assert.equal(g.transit.dir, -1);
        assert.ok(g.move(1, { key: 'accept' }));
        assert.equal(g.prompt.seat, 5, 'the next eligible seat on the reversed route goes first');
        assert.ok(g.move(5, { key: playLure ? 'lure/' + lure + '/1' : 'pass' }));
        assert.ok(g.move(3, { key: 'intercept/' + intercept }));
        if (playLure) {
            assert.equal(g.events.find((e) => e.kind === 'cardMiss')?.seat, 5);
            assert.ok(g.players[3].intel.includes(intel));
        } else {
            // A previously passed seat can respond to a new card. It can also wait for the new receipt.
            assert.equal(g.prompt.seat, 5);
            assert.ok(g.move(5, { key: 'pass' }));
            assert.equal(g.transit.holder, 3);
            assert.ok(g.move(5, { key: 'lure/' + lure + '/3' }));
            assert.equal(g.transit.holder, 1);
            assert.ok(g.prompt.options.some((o) => o.key === 'reject'));
            assert.ok(g.move(1, { key: 'reject' }));
            assert.ok(g.players[0].intel.includes(intel));
        }
        assert.equal(g.events.filter((e) => e.kind === 'intel' && e.card === intel).length, 1);
    }
});

test('v4 burns bind to the declared black intel and resolve before the card they answered', () => {
    for (const sameTarget of [true, false]) {
        const g = chainTable();
        const used = new Set();
        const [a, b] = [1, 2].map(() => chainCard((c) => c.name === '燒毀', used));
        const [one, two] = [1, 2].map(() => chainCard((c) => c.color === '黑', used));
        g.players[0].hand = [a, chainCard((c) => c.name === '退回', used)];
        g.players[1].hand = [b];
        g.players[3].intel = [one, two];
        startPlay(g, 'use/燒毀/' + a);
        assert.ok(g.move(0, { key: '3' }));
        assert.ok(g.move(0, { key: String(one) }));
        assert.ok(!g.discard.includes(a));
        assert.ok(g.move(1, { key: 'burn/' + b + '/3/' + (sameTarget ? one : two) }));
        assert.deepEqual(g.players[3].intel, sameTarget ? [two] : []);
        assert.deepEqual(g.events.filter((e) => ['burn', 'cardMiss'].includes(e.kind)).map((e) => [e.kind, e.seat]),
            [['burn', 1], [sameTarget ? 'cardMiss' : 'burn', 0]]);
    }
});

test('v4 a counter to a burn above 識破 cancels only that burn', () => {
    const g = chainTable();
    const used = new Set();
    const lock = chainCard((c) => c.name === '鎖定', used);
    const [first, last] = [1, 2].map(() => chainCard((c) => c.name === '識破', used));
    const burn = chainCard((c) => c.name === '燒毀', used);
    const black = chainCard((c) => c.color === '黑', used);
    g.players[0].hand = [lock, chainCard((c) => c.name === '退回', used)];
    g.players[1].hand = [first];
    g.players[2].hand = [burn];
    g.players[4].hand = [last];
    g.players[3].intel = [black];
    startPlay(g, 'use/鎖定/' + lock);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'shipo/' + first }));
    assert.ok(g.move(2, { key: 'burn/' + burn + '/3/' + black }));
    assert.ok(g.move(4, { key: 'shipo/' + last }));
    assert.equal(g.prompt.seat, 2);
    assert.match(g.prompt.text, /棄卒保帥/);
    assert.ok(g.move(2, { key: 'pass' }));
    assert.deepEqual(g.events.filter((e) => e.kind === 'counterResult').map((e) => e.as), ['燒毀', '鎖定']);
    assert.deepEqual(g.players[3].intel, [black]);
    assert.ok(!g.lockedSeats.has(1));
});

test('v4 long 識破 chains can counter only the latest other card and settle the root exactly once', () => {
    for (const length of [9, 10]) {
        const g = chainTable();
        const lock = chainCard((c) => c.name === '鎖定');
        const ids = D.cardsForVersion(4).filter((c) => c.name === '識破').slice(0, length).map((c) => c.id);
        g.players[0].hand = [lock, chainCard((c) => c.name === '退回')];
        ids.forEach((id, i) => g.players[(i + 1) % 2].hand.push(id));
        startPlay(g, 'use/鎖定/' + lock);
        assert.ok(g.move(0, { key: '1' }));
        for (const [i, id] of ids.entries()) {
            const seat = (i + 1) % 2;
            assert.equal(g.prompt.seat, seat);
            if (i === 0) assert.ok(g.prompt.options.filter((o) => o.card != null).every((o) => o.label.includes(g.cards[o.card].color + '色手牌')));
            assert.equal(g.move(1 - seat, { key: 'shipo/' + id }), false);
            assert.ok(g.move(seat, { key: 'shipo/' + id }));
        }
        assert.equal(g.lockedSeats.has(1), length % 2 === 0);
        assert.equal(g.events.filter((e) => e.kind === 'lock').length, length % 2 === 0 ? 1 : 0);
        assert.deepEqual(g.discard.slice(-(length + 1)), [...ids].reverse().concat(lock));
        assert.equal(g.events.filter((e) => e.kind === 'response').at(-1).responseOrder.length, length + 1);
        assert.equal(g.view(0).responseOrder, undefined);
    }
});

test('an unresolved 真偽莫辨 cannot be shuffled back in and dealt as its own intel', () => {
    const g = tacticalTable();
    const card = findCard((c) => c.name === '真偽莫辨');
    g.players[0].hand = [card, findCard((c) => c.name === '退回')];
    g.pile = [];
    g.discard = [];
    startPlay(g, 'use/真偽莫辨/' + card);
    assert.ok(g.players.every((p) => !p.intel.includes(card)));
    assert.deepEqual(g.discard, [card]);
});

test('v4 replaying to a pending response restores the order, private views and next legal action', () => {
    const g = new Match(botSeats(), 1, 4);
    while (g.prompt && (g.view(0).responseOrder?.length ?? 0) < 2) {
        assert.ok(g.move(g.prompt.seat, g.bot()));
    }
    assert.ok(g.prompt);
    const prefix = structuredClone(g.record());
    const seat = g.prompt.seat, move = g.bot();
    const views = structuredClone(g.players.map((p) => g.view(p.i)));
    assert.ok(g.move(seat, move));
    const restored = Match.replay(prefix);
    assert.deepEqual(restored.players.map((p) => restored.view(p.i)), views);
    assert.ok(restored.move(seat, move));
    assert.deepEqual(restored.events, g.events);
    assert.deepEqual(restored.discard, g.discard);
});

test('replaying an outstanding 調包 restores each private hand, the face-down intel and the next decision', () => {
    const g = new Match(botSeats(), 1, 14);
    while (g.prompt && g.transit?.swappedBy == null) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.ok(g.prompt && g.transit.swappedBy != null);
    const seat = g.prompt.seat, move = g.bot();
    const restored = Match.replay(structuredClone(g.record()));
    assert.deepEqual(restored.players.map((p) => restored.view(p.i)), g.players.map((p) => g.view(p.i)));
    for (const match of [g, restored]) assert.ok(match.move(seat, move));
    assert.deepEqual(restored.events, g.events);
    assert.deepEqual(restored.transit, g.transit);
    assert.deepEqual(restored.discard, g.discard);
});

test('replaying a pending burn rescue preserves the responder, the third black and the following move', () => {
    const g = new Match(botSeats(), 1, 8);
    while (g.prompt && !g.prompt.options.some((o) => o.key.startsWith('rescue/'))) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.ok(g.prompt);
    const { seat, options } = g.prompt;
    const rescue = options.find((o) => o.key.startsWith('rescue/'));
    const restored = Match.replay(g.record());
    assert.deepEqual(restored.view(seat), g.view(seat));
    for (const match of [g, restored]) {
        assert.equal(match.intelCount(match.players[rescue.target], '黑'), 3);
        assert.ok(match.move(seat, { key: rescue.key }));
        assert.equal(match.intelCount(match.players[rescue.target], '黑'), 2);
    }
    assert.deepEqual(restored.events, g.events);
    assert.deepEqual(restored.record(), g.record());
});

test('v14 replay resumes a self-rescue or a receipt skill in the middle of 真偽莫辨', () => {
    for (const seed of [311, 1]) {
        const g = new Match(botSeats(), seed, 14);
        while (g.prompt) {
            const selfRescue = g.prompt.options.some((o) => o.key.startsWith('rescue/') && o.target === g.prompt.seat);
            const dealing = g.events.some((e) => e.kind === 'zhenwei' && e.useId === g.currentUseId);
            if (seed === 311 ? selfRescue : dealing && g.prompt.text.includes('英雄本色')) break;
            assert.ok(g.move(g.prompt.seat, g.bot()));
        }
        assert.ok(g.prompt);
        const restored = Match.replay(g.record());
        assert.deepEqual(restored.view(g.prompt.seat), g.view(g.prompt.seat));
        while (g.prompt) {
            const seat = g.prompt.seat, move = g.bot();
            assert.deepEqual(restored.bot(), move);
            for (const match of [g, restored]) assert.ok(match.move(seat, move));
        }
        assert.ok(g.winner);
        assert.deepEqual(restored.events, g.events);
        assert.deepEqual(restored.record(), g.record());
    }
});

test('打醬油 BOT pursues character secret mission (救美 co-win rescue, 隔牆有耳 intel retention, 致命香水 1st Black)', () => {
    const g = new Match(
        Array.from({ length: 5 }, (_, i) => ({ ai: false, name: 'P' + (i + 1) })),
        41, 2
    );
    const explicitRoles = ['潛伏戰線', '軍情處', '潛伏戰線', '打醬油', '軍情處'];
    explicitRoles.forEach((r, i) => {
        g.players[i].role = r;
        g.players[i].camp = D.camps[r];
    });
    g.move(0, { hero: '職業殺手' });
    g.move(1, { hero: '六姐' }); // female camp player
    g.move(2, { hero: '情報處長' });
    g.move(3, { hero: '禮服蒙面人' }); // 打醬油: wins when a female camp player wins!
    g.move(4, { hero: '致命香水' });

    const used = new Set();
    const blacks = [1, 2, 3].map(() => findCard((c) => c.color === '黑' && c.delivery === '直達', used));
    const reds = [1, 2].map(() => findCard((c) => c.color === '紅', used));
    const filler = () => findCard((c) => c.name === '試探', used);
    for (const p of g.players) p.hand = [filler()];

    // 1. Female camp player (seat 1) gets 3rd Black -> 打醬油 禮服蒙面人 (seat 3) rescues her with 救美!
    g.players[1].intel = [blacks[0], blacks[1]];
    g.players[0].hand = [blacks[2]];
    g.lockedSeats.add(1);
    g.prompt.options = g.buildPlayOptions(g.players[0]);
    assert.equal(g.move(0, { key: 'send/' + blacks[2] }), true);
    assert.equal(g.move(0, { key: '1' }), true);
    assert.equal(g.prompt.seat, 3);
    assert.equal(g.bot().key, 'yes', '打醬油 禮服蒙面人 should rescue female camp player to keep co-win alive');
    assert.equal(g.move(3, g.bot()), true);
    assert.equal(g.players[1].alive, true);

    // 2. 致命香水 as 打醬油 with 1紅 + 2藍 + 0黑 wants 1st Black intel to win!
    g.players[3].role = '軍情處';
    g.players[3].camp = D.camps['軍情處'];
    g.players[4].role = '打醬油';
    g.players[4].camp = D.camps['打醬油'];
    const blue1 = findCard((c) => c.color === '藍', used);
    const blue2 = findCard((c) => c.color === '藍', used);
    g.players[4].intel = [reds[0], blue1, blue2];
    assert.ok(g.selfIntelValue(g.players[4], '黑') > 20, '致命香水 at 1紅2藍0黑 values 1st Black as winning card');

    // 3. 情報處長 as 打醬油 values both 紅 and 藍 toward 4-intel mission
    g.players[4].role = '軍情處';
    g.players[2].role = '打醬油';
    g.players[2].camp = D.camps['打醬油'];
    assert.ok(g.selfIntelValue(g.players[2], '紅') > 10, '情報處長 打醬油 values Red intel toward 4-intel mission');
});

test('v4 six-seat camps are exact, a resolved miss is public, and canceled or overridden probes reveal nothing', () => {
    const probe = chainCard((c) => c.probe === 'redDraw');
    const g = chainTable();
    const viewer = g.players[0];
    const inference = g.inferRoles(viewer);
    assert.equal(inference.weighted.length, 10);
    assert.ok(inference.weighted.every(({ roles }) => roles.filter((r) => r === '潛伏戰線').length === 3 &&
        roles.filter((r) => r === '軍情處').length === 3));
    assert.ok(Math.abs(inference.probs[1].潛伏戰線 - 2 / 5) < 1e-10);
    viewer.hand = [probe];
    startPlay(g, 'use/試探/' + probe);
    assert.ok(g.move(0, { key: '1' }));
    for (const p of g.players) {
        assert.equal(g.knownRoleOf(p, g.players[1]), '軍情處');
        assert.equal(g.view(p.i).players[1].role, '軍情處');
    }

    for (const override of [true, false]) {
        const m = chainTable();
        m.players[0].hand = [probe];
        if (override) {
            m.assignHero(m.players[1], '老鬼');
            m.players[1].concealed = false;
        } else {
            m.players[1].hand = [chainCard((c) => c.name === '識破')];
        }
        startPlay(m, 'use/試探/' + probe);
        assert.ok(m.move(0, { key: '1' }));
        const key = override ? 'skip' : 'shipo/' + m.players[1].hand[0];
        assert.ok(m.move(1, { key }));
        assert.equal(m.view(0).players[1].role, null);
        assert.equal(m.publicClues[1].excluded.size, 0);
    }
});

test('only a living three-intel collector or eliminating the entire opposing camp wins, including beyond turn 100', () => {
    const g = tacticalTable();
    const reds = D.cards.filter((c) => c.color === '紅').slice(0, 3).map((c) => c.id);
    g.assignHero(g.players[0], '怪盜九九');
    g.players[0].hand = D.cards.filter((c) => c.delivery === '直達').slice(0, 6).map((c) => c.id);
    assert.equal(g.checkVictory(), false);
    g.turnNo = 100;
    startPlay(g, 'send/' + reds[0]);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(g.phase, '棄牌');
    assert.ok(g.move(0, { key: 'pass' }));
    assert.equal(g.turnNo, 101);
    assert.equal(g.winner, null);
    g.players[2].intel = reds;
    g.players[2].alive = false;
    assert.equal(g.checkVictory(), false);
    g.players[2].alive = true;
    assert.ok(g.checkVictory());
    assert.equal(g.winner, '潛伏戰線');

    for (const losingCamp of ['潛伏戰線', '軍情處']) {
        const m = tacticalTable();
        const losers = m.players.filter((p) => p.role === losingCamp);
        losers[0].alive = losers[1].alive = false;
        assert.equal(m.checkVictory(), false);
        losers[2].alive = false;
        assert.ok(m.checkVictory());
        assert.equal(m.winner, losingCamp === '潛伏戰線' ? '軍情處' : '潛伏戰線');
    }
});

test('an enemy cipher or direct card from 職業殺手 is risky even at zero black, and looking changes the decision', () => {
    const all = [0, 1, 2, 3, 4, 5];
    for (const delivery of ['密電', '直達']) {
        const g = tacticalTable(all);
        const [sender, holder] = g.players;
        g.assignHero(sender, '職業殺手');
        const black = findCard((c) => c.color === '黑' && c.delivery === delivery);
        sender.hand = [black, ...D.cards.filter((c) => c.name === '退回').slice(0, 3).map((c) => c.id)];
        startPlay(g, 'send/' + black);
        if (delivery === '直達') assert.ok(g.move(0, { key: '1' }));
        assert.equal(g.view(1).transit.cardId, null);
        assert.equal(g.intelCount(holder, '黑'), 0);
        assert.equal(g.prompt.seat, 1);
        assert.equal(g.bot().key, 'reject');
        const danger = g.recipientOutcomeValue(holder, holder, '黑', sender);
        g.assignHero(sender, '老槍');
        assert.ok(danger < g.recipientOutcomeValue(holder, holder, '黑', sender));
        assert.ok(g.move(1, { key: 'reject' }));
        assert.equal(g.blindReceipts[1][0].took, false);
    }

    const g = tacticalTable(all);
    const intel = findCard((c) => c.color === '藍' && c.delivery === '直達');
    const decrypt = findCard((c) => c.name === '破譯');
    g.players[0].hand = [intel];
    g.players[1].hand = [decrypt];
    startPlay(g, 'send/' + intel);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'poyi/' + decrypt }));
    assert.equal(g.view(1).transit.cardId, intel);
    assert.equal(g.bot().key, 'accept');
});

test('an unknown sender is treated cautiously; only a publicly settled card updates its color history', () => {
    const g = tacticalTable();
    const [sender, holder] = g.players;
    const black = findCard((c) => c.color === '黑' && c.delivery === '直達');
    sender.hand = [black];
    const estimatedBlack = () => g.hiddenColorWeights(holder, sender, '直達', null, holder)[2];
    const before = estimatedBlack();
    startPlay(g, 'send/' + black);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.bot().key, 'reject');
    assert.equal(g.shownSends[0].length, 0);
    assert.equal(estimatedBlack(), before);
    assert.ok(g.move(1, g.bot()));
    assert.ok(g.players[0].intel.includes(black));
    assert.ok(estimatedBlack() > before);
});

test('BOT mixes comparable sends throughout the game and keeps decisive winning and black attacks', () => {
    const colors = ['紅', '藍', '黑'];
    const hand = colors.map((color) => findCard((c) => c.color === color && c.name === '直達情報'));
    function sampledSends(g, turn) {
        g.turnNo = turn;
        g.players[0].hand = hand.slice();
        g.prompt.options = g.buildPlayOptions(g.players[0]);
        const selected = new Set();
        const rng = g.rng;
        for (let seed = 1; seed <= 128; seed++) {
            g.seed = seed;
            const move = g.bot();
            assert.deepEqual(g.bot(), move);
            selected.add(move.key);
        }
        assert.equal(g.rng, rng);
        return selected;
    }
    const unknown = tacticalTable();
    for (const turn of [1, 21]) assert.deepEqual(sampledSends(unknown, turn), new Set(hand.map((id) => 'send/' + id)));

    const known = tacticalTable([0, 1, 2, 3, 4, 5]);
    const [sender, rival] = known.players;
    sender.intel = D.cards.filter((c) => c.color === '紅' && c.name === '退回').slice(0, 2).map((c) => c.id);
    assert.deepEqual(sampledSends(known, 21), new Set(['send/' + hand[0]]));
    sender.intel = [];
    rival.intel = D.cardsForVersion(known.rulesVersion).filter((c) => c.color === '黑' && c.name === '燒毀').slice(0, 2).map((c) => c.id);
    rival.intel.push(findCard((c) => c.color === '藍' && c.name === '退回'));
    known.blindReceipts[1] = Array.from({ length: 8 }, () => ({ sender: 0, delivery: '直達', took: true }));
    assert.deepEqual(sampledSends(known, 21), new Set(['send/' + hand[2]]));
    assert.ok(known.move(0, known.bot()));
    assert.deepEqual(known.bot(), { key: '1' });
    assert.ok(known.move(0, known.bot()));
    assert.equal(known.view(1).transit.cardId, null);
});

test('a risky black direct address and a red counter to a two-blue return replay through the normal prompts', () => {
    const seats = botSeats();
    seats[0].ai = false;
    for (const version of [9, 10]) {
        const g = new Match(seats, 1772966936, version);
        const play = (...keys) => {
            for (const key of keys) assert.ok(g.move(g.prompt.seat, { key }), key);
        };
        assert.ok(g.move(0, { hero: '大美女' }));
        play('send/49', '1', 'accept', 'pass', 'pass', 'pass', 'pass', 'pass', 'use/真偽莫辨/60', 'yes');
        const [, sender, blade,,, chief] = g.players;
        assert.equal(g.intelCount(blade, '藍'), 1);
        assert.equal(g.intelCount(chief, '藍'), 0);
        const odds = g.roleProbs(sender);
        assert.ok(odds[blade.i].軍情處 > 0.64);
        assert.equal(odds[blade.i].軍情處, odds[chief.i].軍情處);
        assert.deepEqual(g.bot(), { key: 'send/11' }); // black direct
        if (version >= 10) {
            const colors = new Set(), seed = g.seed;
            for (let i = 1; i <= 128; i++) {
                g.seed = i;
                colors.add(g.cards[Number(g.bot().key.split('/')[1])].color);
            }
            g.seed = seed;
            assert.deepEqual(colors, new Set(['黑', '紅']));
        }
        play('send/11');
        assert.equal(g.bot().key, String(version === 9 ? blade.i : chief.i));

        // Continue along the recorded branch: the blue swap advanced 刀鋒 to two.
        play('2', 'accept', 'pass', 'pass', 'swap/53', 'pass', 'pass', 'pass', 'pass');
        assert.equal(g.intelCount(blade, '藍'), 2);
        assert.equal(g.cards[Number(g.bot().key.split('/')[1])].color, '藍');
        play('send/5', '5', 'reject', 'pass', 'pass', 'pass');
        assert.equal(g.prompt.seat, 0);
        assert.equal(g.view(0).transit.cardId, null);
        assert.ok(g.prompt.options.every((o) => !o.key.startsWith('lure/')));
        const passed = Match.replay(g.record());
        assert.ok(passed.move(0, { key: 'pass' }));
        assert.equal(passed.winner, '軍情處');
        assert.deepEqual(g.bot(), { key: 'swap/56' });
        play('swap/56', 'pass', 'pass');
        assert.equal(g.turnNo, 4);
        assert.equal(g.winner, null);
        assert.deepEqual(blade.intel.map((id) => g.cards[id].color), ['藍', '藍', '黑']);
    }
});

test('contest forecasts distinguish stopping an original card from moving an already swapped one', () => {
    const g = tacticalTable([0, 1, 2, 3, 4, 5]);
    const [sender, rival, ally] = g.players;
    rival.intel = [findCard((c) => c.color === '藍')];
    const stop = [{ player: rival, chance: [1, 1, 1] }];
    const forecast = (canLure, canSwap) =>
        g.contestedSendValues(sender, stop, '直達', canLure, canSwap, g.sendContestModel(sender), [0, 0, 0]);
    const empty = forecast(false, false);
    assert.equal(empty[2], 0); // no one can replace the black
    const blueSwap = findCard((c) => c.name === '調包' && c.color === '藍');
    rival.hand = [blueSwap];
    const unprotected = forecast(false, false);
    assert.ok(unprotected[2] < empty[2]);
    rival.hand = [findCard((c) => c.name === '退回')]; // same publicly visible hand size
    assert.deepEqual(forecast(false, false), unprotected);
    ally.hand = [blueSwap]; // unknown friendly cards may allow a relocation
    const covered = forecast(false, false);
    assert.ok(covered[2] > unprotected[2]);
    const ownSwap = forecast(false, true);
    assert.ok(ownSwap[1] > covered[1]);
    assert.equal(ownSwap[2], covered[2]); // a second swap is prohibited
    assert.ok(forecast(true, false)[2] > covered[2]);
});

test('both camps avoid sending a third rival intel even directly to a teammate when another seat can intercept', () => {
    for (const rivalColor of ['藍', '紅']) {
        const roles = rivalColor === '藍' ? tacticalRoles : tacticalRoles.map((role) => role === '軍情處' ? '潛伏戰線' : '軍情處');
        const g = tacticalTable([0, 1, 2, 3, 4, 5], undefined, undefined, roles);
        const sender = g.players[0], ally = g.players[2], rival = g.players[4];
        const used = new Set();
        const card = (name, color) => findCard((c) => c.name === name && (!color || c.color === color), used);
        rival.intel = [card('退回', rivalColor), card('退回', rivalColor)];
        const risky = card('直達情報', rivalColor), safe = card('直達情報', '黑');
        sender.hand = [risky, safe];
        const empty = g.directSendTargetScore(sender, ally, risky);
        const intercept = card('截獲');
        rival.hand = [intercept, card('直達情報'), card('直達情報')];
        const threatened = g.directSendTargetScore(sender, ally, risky);
        assert.ok(threatened < empty);
        rival.hand[0] = card('退回');
        assert.equal(g.directSendTargetScore(sender, ally, risky), threatened);
        rival.hand[0] = intercept;
        g.prompt.options = g.buildPlayOptions(sender);
        for (let seed = 1; seed <= 64; seed++) {
            g.seed = seed;
            assert.deepEqual(g.bot(), { key: 'send/' + safe });
        }
        // Play the unsafe alternative: the named ally actually accepts and the other camp still wins.
        for (const [seat, key] of [[0, 'send/' + risky], [0, String(ally.i)], [ally.i, 'accept'], [rival.i, 'intercept/' + intercept]]) {
            assert.ok(g.move(seat, { key }), key);
        }
        assert.equal(g.winner, rival.role);
        assert.equal(g.prompt, null);
    }
});

test('a rival at two can take a black direct and swap it; the BOT chooses another address', () => {
    const g = tacticalTable([0, 1, 2, 3, 4, 5]);
    const sender = g.players[0], rival = g.players[4], otherRival = g.players[3];
    const black = findCard((c) => c.name === '直達情報' && c.color === '黑');
    const swap = findCard((c) => c.name === '調包' && c.color === '藍');
    rival.intel = D.cards.filter((c) => c.name === '退回' && c.color === '藍').slice(0, 2).map((c) => c.id);
    sender.hand = [black];
    rival.hand = [swap];
    startPlay(g, 'send/' + black);
    const score = (p) => g.prompt.options.find((o) => o.target === p.i).score;
    assert.ok(score(otherRival) > score(rival));
    assert.notEqual(g.bot().key, String(rival.i));
    assert.ok(g.move(0, { key: String(rival.i) }));
    assert.ok(g.move(rival.i, { key: 'accept' }));
    assert.ok(g.move(rival.i, { key: 'swap/' + swap }));
    assert.equal(g.winner, rival.role);
});

test('an off-route rival needs its own intercept and a separate matching swap to win with a replacement', () => {
    const g = tacticalTable([0, 2]);
    const [sender, rival, ally, helper] = g.players;
    rival.intel = D.cards.filter((c) => c.name === '退回' && c.color === '藍').slice(0, 2).map((c) => c.id);
    const stop = [{ player: ally, chance: [1, 1, 1] }];
    const forecast = (delivery = '直達', canSwap = false) =>
        g.contestedSendValues(sender, stop, delivery, false, canSwap, g.sendContestModel(sender), [0, 0, 0]);
    helper.hand = [findCard((c) => c.name === '調包' && c.color === '藍')];
    assert.deepEqual(forecast(), [0, 0, 0]);
    rival.hand = helper.hand.splice(0, 1);
    const single = forecast();
    assert.ok(single[1] < 0);
    assert.equal(single[2], 0);
    assert.ok(forecast('文本')[1] < single[1]);
    helper.hand = [findCard((c) => c.name === '截獲')];
    const pair = forecast();
    assert.ok(pair[2] < 0 && pair[0] < 0);
    assert.ok(forecast('直達', true)[1] > pair[1]);
    assert.equal(forecast('直達', true)[2], pair[2]);
    const hiddenAlly = g.players[5];
    [rival.role, hiddenAlly.role] = [hiddenAlly.role, rival.role];
    assert.deepEqual(forecast(), pair);
});

test('a compulsory send picks a legal recipient even when every address risks an immediate loss', () => {
    const g = tacticalTable([0, 1, 2, 3, 4, 5]);
    const [sender, rival] = g.players;
    for (const p of g.players.slice(2)) p.alive = false;
    sender.hand = [findCard((c) => c.name === '直達情報' && c.color === '藍')];
    rival.intel = D.cards.filter((c) => c.name === '退回' && c.color === '藍').slice(0, 2).map((c) => c.id);
    rival.hand = D.cards.filter((c) => c.name === '直達情報' && c.color !== '藍').slice(0, 6).map((c) => c.id);
    startPlay(g, 'send/' + sender.hand[0]);
    assert.deepEqual(g.bot(), { key: String(rival.i) });
    assert.ok(g.move(sender.i, g.bot()));
    assert.ok(g.move(rival.i, { key: 'accept' }));
    assert.equal(g.winner, rival.role);
});

test('at two black the sender accounts for free refusals on both delivery routes and avoids a lethal return', () => {
    for (const delivery of ['密電', '直達']) {
        const g = tacticalTable([0, 1, 2, 3, 4, 5]);
        const p = g.players[0];
        g.assignHero(p, '職業殺手');
        p.intel = D.cards.filter((c) => c.color === '黑').slice(0, 2).map((c) => c.id);
        const black = findCard((c) => c.color === '黑' && c.delivery === delivery && ['截獲', '燒毀'].includes(c.name));
        const safe = findCard((c) => c.color === '紅' && c.name === '退回');
        p.hand = [black, safe];
        const route = delivery === '直達' ? [g.players[1], p] : g.routeAfter(p, p, delivery);
        assert.ok(g.sendScore(p, black, route) < 0);
        g.prompt.options = g.buildPlayOptions(p);
        // 燒毀 may also remove a black before sending.
        assert.ok(['send/' + safe, 'use/燒毀/' + black].includes(g.bot().key));
    }
});

test('v11 老槍 avoids a second black as camp leader, and can use 合謀 when short of cards', () => {
    const g = tacticalTable([0, 1, 2, 3, 4, 5], undefined, 11);
    const p = g.players[0];
    g.assignHero(p, '老槍');
    p.concealed = false;
    const used = new Set();
    const black = findCard((c) => c.color === '黑' && c.name === '截獲', used);
    const safe = findCard((c) => c.color === '紅' && c.name === '退回', used);
    const heldBlack = findCard((c) => c.color === '黑', used);
    const lead = [1, 2].map(() => findCard((c) => c.color === '紅', used));
    p.hand = [black, safe];
    const skill = () => g.buildPlayOptions(p).find((o) => o.key === 'skill/合謀').score;
    assert.ok(skill() > 7, 'can replenish an empty hand at low risk');
    p.intel = [heldBlack];
    const secondBlack = skill();
    p.intel.push(...lead);
    const onlyLeader = skill();
    assert.ok(onlyLeader < secondBlack && secondBlack < 7);
    g.players[2].intel = [1, 2].map(() => findCard((c) => c.color === '紅', used));
    assert.ok(skill() > onlyLeader);
});

test('v4 老槍 still reserves a black follow-up for a resolved lock on either delivery route', () => {
    for (const delivery of ['密電', '直達']) {
        const g = chainTable([0, 1, 2, 3, 4, 5]);
        const [sender, target] = g.players;
        g.assignHero(sender, '老槍');
        sender.concealed = false;
        const used = new Set();
        const black = chainCard((c) => c.color === '黑' && c.delivery === delivery && ['截獲', '燒毀'].includes(c.name), used);
        const safe = chainCard((c) => c.name === '退回' && c.color === '紅', used);
        const lock = chainCard((c) => c.name === '鎖定', used);
        const danger = [0, 1].map(() => chainCard((c) => c.color === '黑', used));
        const route = delivery === '直達' ? [target, sender] : g.routeAfter(sender, sender, delivery);
        sender.hand = [black, safe];
        sender.intel = danger;
        const unlocked = g.sendScore(sender, black, route);
        sender.intel = [];
        const conspiracy = () => g.buildPlayOptions(sender).find((o) => o.key === 'skill/合謀').score;
        assert.ok(conspiracy() > 7);
        sender.hand.push(lock);
        startPlay(g, 'use/鎖定/' + lock);
        assert.ok(g.move(sender.i, { key: String(target.i) }));
        assert.ok(g.lockedSeats.has(target.i));
        assert.ok(conspiracy() < 7);
        sender.intel = danger;
        assert.ok(g.sendScore(sender, black, route) > Math.max(unlocked + 15, 0));
    }
});

test('v4 識破 prices 潛伏老金 drawing five and returning two, but still stops a lethal enemy lock', () => {
    function response(concealed, action) {
        const g = chainTable([0, 1, 2, 3, 4, 5]);
        const [jin, rival] = g.players;
        g.assignHero(jin, '老金');
        jin.concealed = concealed;
        const used = new Set();
        const blacks = [1, 2].map(() => chainCard((c) => c.color === '黑', used));
        const card = chainCard((c) => c.name === action, used);
        const shipo = chainCard((c) => c.name === '識破', used);
        const target = action === '鎖定' ? rival : jin;
        target.intel = blacks;
        jin.hand = [card, chainCard((c) => c.color === '黑', used)];
        rival.hand = [shipo];
        startPlay(g, 'use/' + action + '/' + card);
        assert.ok(g.move(0, { key: String(target.i) }));
        if (action === '燒毀') assert.ok(g.move(0, { key: String(blacks[0]) }));
        assert.equal(g.prompt.seat, rival.i);
        return g.bot().key;
    }
    assert.equal(response(true, '燒毀'), 'pass');
    assert.match(response(false, '燒毀'), /^shipo\//);
    assert.match(response(true, '鎖定'), /^shipo\//);
});

test('v40 reserves 小馬哥, 閃靈 and 黑玫瑰 for human picks and replays earlier draft pools', () => {
    const bots = botSeats(8);
    const humanOnly = ['小馬哥', '閃靈', '黑玫瑰'];
    const seen = new Set();
    for (let seed = 1; seed <= 12; seed++) {
        const current = new Match(bots, seed, 40);
        current.players.forEach((p) => seen.add(p.hero));
        const prior = new Match(bots, seed, 15);
        assert.ok(prior.players.every((p) => !['黑玫瑰', '六姐'].includes(p.hero)));
    }
    assert.deepEqual([...seen].sort(), D.agents.filter(a => !a.special && !humanOnly.includes(a.name)).map(a => a.name).sort());
    for (const humans of [1, 2]) {
        for (const pick of [...humanOnly, '六姐', '老槍']) {
            const g = new Match(botSeats(8).map((s, i) => ({ ...s, ai: i >= humans })), 23, 40);
            for (let i = 0; i < humans; i++) {
                assert.ok(humanOnly.every(name => g.view(i).draft.heroes.includes(name)));
                assert.ok(g.move(i, { hero: i === humans - 1 ? pick : '老鬼' }));
            }
            assert.ok(g.players.filter(p => p.ai).every(p => !humanOnly.includes(p.hero) && !g.heroes[p.hero].special));
            assert.equal(new Set(g.players.map(p => p.hero)).size, 8);
            assert.equal(g.players[humans - 1].hero, pick);
            assert.equal(g.turn, g.events.find((e) => e.kind === 'deal').seat);
            assert.deepEqual(Match.replay(g.record()).players, g.players);
        }
    }
    const previous = new Match(bots, 9, 39);
    assert.deepEqual(previous.players.map(p => p.hero), ['六姐', '貝雷帽', '閃靈', '致命香水', '怪盜九九', '小馬哥', '老槍', '禮服蒙面人']);
    assert.deepEqual(Match.replay(previous.record()).players, previous.players);
    const seats = botSeats().slice(0, 5);
    const old = new Match(seats, 3, 2);
    assert.deepEqual(old.players.map((p) => p.hero), ['黑玫瑰', '小馬哥', '致命香水', '貝雷帽', '情報處長']);
    assert.deepEqual(Match.replay(old.record()).players, old.players);
});

test('v12 鬼手 places one hand card without a contest; cancellation, replay and spent state follow the choice', () => {
    const g = new Match(botSeats().map((p, i) => ({ ...p, ai: i > 0 })), 50, 14);
    assert.ok(g.move(0, { hero: '老鬼' }));
    const target = g.players[1], card = g.players[0].hand[0];
    const before = g.players[0].hand.slice();
    const move = (key) => assert.ok(g.move(0, { key }));
    assert.deepEqual(g.view(0).players[0].skills, ['鬼手']);
    move('skill/鬼手');
    assert.equal(g.move(0, { key: '0' }), false);
    move('1');
    move('cancel');
    assert.deepEqual(g.players[0].usedOnce, {});
    assert.deepEqual(g.players[0].hand, before);
    move('skill/鬼手');
    move('1');
    const pending = Match.replay(g.record());
    assert.deepEqual(pending.view(0).options, g.view(0).options);
    assert.equal(g.view(0).options.find((o) => o.card === card).preview.holder, target.i);
    move(String(card));
    assert.ok(pending.move(0, { key: String(card) }));
    assert.deepEqual(pending.events, g.events);
    assert.deepEqual(target.intel, [card]);
    assert.equal(g.players[0].hand.length, before.length - 1);
    assert.equal(g.view(1).players[0].usedOnce.鬼手, true);
    assert.equal(g.events.some((e) => e.kind === 'transmit'), false);
    assert.equal(g.move(0, { key: 'skill/鬼手' }), false);
});

test('v12 合謀 is compulsory on each own turn and offers only other living seats', () => {
    const g = tacticalTable([], ['老槍', '黑玫瑰', '老金', '六姐', '小馬哥', '閃靈']);
    const [gun, target] = g.players;
    assert.match(g.prompt.text, /合謀/);
    assert.deepEqual(g.prompt.options.map((o) => o.key), ['1', '2', '3', '4', '5']);
    target.hand = [0, 1, 2, 3, 4];
    gun.hand = [18, 19];
    assert.equal(g.move(0, { key: 'pass' }), false);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(target.hand.length, 6);
    assert.deepEqual(gun.hand, [18, 19]);
    assert.deepEqual(gun.intel, []);
    assert.ok(g.prompt.options.every((o) => o.skill !== '合謀'));
    g.players[3].alive = false;
    const next = g.runTurn(gun).next().value;
    assert.match(next.text, /合謀/);
    assert.deepEqual(next.options.map((o) => o.key), ['1', '2', '4', '5']);
});

test('v12 狙擊 burns exactly one chosen intel of any color, and 愛情 keeps its own-turn limit', () => {
    for (const color of ['紅', '藍', '黑']) {
        const g = tacticalTable(), [actor, target] = g.players;
        g.assignHero(actor, '閃靈');
        actor.hand = [18];
        const cards = ['紅', '藍', '黑'].map((c) => findCard((card) => card.color === c));
        target.intel = cards.slice();
        const id = cards.find((cid) => g.cards[cid].color === color);
        startPlay(g, 'skill/狙擊');
        assert.equal(g.move(0, { key: '0' }), false);
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.move(0, { key: String(id) }));
        assert.deepEqual(target.intel, cards.filter((cid) => cid !== id));
        assert.ok(g.discard.includes(id));
        assert.equal(g.view(1).players[0].usedOnce.狙擊, true);
        assert.equal(g.move(0, { key: 'skill/狙擊' }), false);
    }
    const g = tacticalTable(), beauty = g.players[2];
    g.assignHero(beauty, '大美女');
    g.players[1].intel = [findCard((c) => c.color === '黑')];
    beauty.hand = [18];
    assert.ok(!g.buildPlayOptions(beauty).some((o) => o.skill === '愛情'));
    const turn = g.runTurn(beauty);
    assert.ok(turn.next().value.options.some((o) => o.skill === '愛情'));
    assert.equal(beauty.hand.length, 4);
    turn.next('skill/愛情');
    assert.ok(!turn.next('1').value.options.some((o) => o.skill === '愛情'));
    assert.equal(g.view(0).players[2].usedOnce.愛情, true);
});

test('v12 閃靈 can save 狙擊 for the contest on her own turn and cancel before burning', () => {
    const g = tacticalTable([], ['閃靈', '黑玫瑰', '老金', '六姐', '小馬哥', '刀鋒']);
    const [sniper, target] = g.players;
    const send = findCard((c) => c.name === '直達情報' && c.color === '紅');
    const blue = findCard((c) => c.name === '截獲' && c.color === '藍');
    sniper.hand = [send];
    target.intel = [blue];
    startPlay(g, 'send/' + send);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(g.phase, '爭奪');
    assert.equal(g.move(1, { key: 'skill/狙擊' }), false);
    const choose = (key) => assert.ok(g.move(0, { key }));
    choose('skill/狙擊');
    choose('1');
    choose('cancel');
    assert.deepEqual(target.intel, [blue]);
    assert.equal(sniper.usedOnce.狙擊, undefined);
    choose('skill/狙擊');
    choose('1');
    choose(String(blue));
    assert.deepEqual(target.intel, [send]);
    assert.ok(g.discard.includes(blue));
    assert.equal(g.view(1).players[0].usedOnce.狙擊, true);
    assert.ok(g.events.find((e) => e.kind === 'burn').id < g.events.find((e) => e.kind === 'intel').id);

    const otherTurn = tacticalTable();
    const offTurnSniper = otherTurn.players[5];
    otherTurn.players[0].hand = [send];
    otherTurn.players[1].intel = [findCard((c) => c.color === '黑')];
    offTurnSniper.hand = [findCard((c) => c.name === '燒毀')];
    startPlay(otherTurn, 'send/' + send);
    assert.ok(otherTurn.move(0, { key: '1' }));
    assert.ok(otherTurn.move(1, { key: 'accept' }));
    assert.equal(otherTurn.prompt.seat, offTurnSniper.i);
    assert.equal(otherTurn.move(offTurnSniper.i, { key: 'skill/狙擊' }), false);
});

test('v12 a skill placement preserves 怪盜九九’s 陽謀 without chaining transmission skills', () => {
    const g = tacticalTable([], ['老鬼', '怪盜九九', '職業殺手', '小馬哥', '貝雷帽', '譯電員']);
    const [ghost, thief, source] = g.players;
    const black = findCard((c) => c.name === '直達情報' && c.color === '黑');
    const spare = findCard((c) => c.name === '破譯' && c.color === '藍');
    ghost.hand = [black, 0];
    source.hand = [spare];
    startPlay(g, 'skill/鬼手');
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(0, { key: String(black) }));
    assert.match(g.prompt.text, /陽謀/);
    assert.ok(g.move(thief.i, { key: String(source.i) }));
    assert.deepEqual(thief.hand, [spare]);
    assert.deepEqual(thief.intel, [black]);
    assert.deepEqual(source.hand, []);
});

test('v12 職業殺手 has one follow-up per transmitted black even with another black in hand', () => {
    const g = tacticalTable(), [killer, target] = g.players;
    g.assignHero(killer, '職業殺手');
    const [first, second, third] = D.cards.filter((c) => c.name === '直達情報' && c.color === '黑').map((c) => c.id);
    killer.hand = [first, second, third];
    startPlay(g, 'send/' + first);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.ok(g.move(0, { key: 'lianji/' + second }));
    assert.equal(g.move(0, { key: 'lianji/' + third }), false);
    assert.deepEqual(killer.hand, [third]);
    assert.deepEqual(target.intel, [first, second]);
    assert.equal(g.events.filter((e) => e.skill === '連擊').length, 1);
});

test('v12 英雄 offers the survivor a draw, or lets the dead recipient choose a living beneficiary', () => {
    const black = D.cards.filter((c) => c.name === '直達情報' && c.color === '黑').map((c) => c.id);
    for (const dies of [false, true]) {
        const g = tacticalTable(), [sender, mask, beneficiary] = g.players;
        g.assignHero(mask, '禮服蒙面人');
        sender.hand = [black[0], 18];
        if (dies) mask.intel = black.slice(1, 3);
        startPlay(g, 'send/' + black[0]);
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.move(1, { key: 'accept' }));
        assert.equal(mask.alive, !dies);
        assert.match(g.prompt.text, /英雄/);
        assert.equal(g.prompt.seat, mask.i);
        assert.ok(!g.prompt.options.some((o) => o.target === mask.i));
        assert.ok(g.move(mask.i, { key: dies ? String(beneficiary.i) : 'yes' }));
        assert.equal((dies ? beneficiary : mask).hand.length, 2);
        assert.ok(!g.events.some((e) => e.skill === '救美'));
    }
});

test('v12 英雄本色 draws on receipt and can place a free, burnable black intel even in death', () => {
    for (const fatal of [false, true]) {
        const g = tacticalTable(), [sender, ma, target] = g.players;
        g.assignHero(ma, '小馬哥');
        g.assignHero(g.players[3], '大美女');
        const black = D.cards.filter((c) => c.name === '直達情報' && c.color === '黑').map((c) => c.id);
        g.pile = [30, 0];
        sender.hand = [black[0], 18];
        if (fatal) ma.intel = black.slice(1, 3);
        startPlay(g, 'send/' + black[0]);
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.move(1, { key: 'accept' }));
        assert.equal(ma.alive, !fatal);
        assert.ok(g.events.some((e) => e.kind === 'draw' && e.seat === ma.i && e.count === 1));
        assert.match(g.prompt.text, /英雄本色/);
        assert.equal(g.move(ma.i, { key: String(ma.i) }), false);
        assert.ok(g.move(ma.i, { key: String(target.i) }));
        const [id] = target.intel;
        assert.equal(g.cards[id].marker, true);
        assert.equal(g.intelCount(target, '黑'), 1);
        assert.deepEqual(ma.hand, fatal ? [] : [0]);
        assert.deepEqual(g.pile, [30]);
        g.burnIntel(sender, target, id);
        assert.deepEqual(target.intel, []);
        assert.ok(!g.discard.includes(id));
    }
});

test('v13 英雄本色 also triggers once on 小馬哥’s own returned black intel, even when lethal', () => {
    const black = D.cards.filter((c) => c.name === '直達情報' && c.color === '黑').map((c) => c.id);
    for (const version of [12, 13]) {
        assert.equal(D.skillsForVersion(version).英雄本色.includes('包含自己'), version === 13);
        for (const lethal of [false, true]) {
            const g = tacticalTable([], ['小馬哥', '黑玫瑰', '老金', '六姐', '刀鋒', '閃靈'], version);
            const [ma, target] = g.players;
            assert.equal(g.blackReceiptValue(ma, ma, ma) === g.blackReceiptValue(ma, ma, target), version === 13);
            ma.hand = [black[0], 18];
            g.pile = [30, 0];
            if (lethal) ma.intel = black.slice(1, 3);
            startPlay(g, 'send/' + black[0]);
            const sent = g.sequence;
            assert.ok(g.move(ma.i, { key: String(target.i) }));
            assert.ok(g.move(target.i, { key: 'reject' }));
            const draws = g.events.filter((e) => e.id > sent && e.kind === 'draw' && e.seat === ma.i);
            assert.deepEqual(draws.map((e) => e.count), version === 13 ? [1] : []);
            assert.equal(ma.alive, !lethal);
            if (version === 12) {
                assert.ok(!g.events.some((e) => e.skill === '英雄本色'));
                continue;
            }
            assert.match(g.prompt.text, /英雄本色/);
            assert.equal(g.move(ma.i, { key: String(ma.i) }), false);
            assert.ok(g.move(ma.i, { key: String(target.i) }));
            assert.equal(g.intelCount(target, '黑'), 1);
            assert.ok(g.cards[target.intel[0]].marker);
            assert.deepEqual(ma.hand, lethal ? [] : [18, 0]);
        }
    }
});

test('v13 a 鬼手 placement on 小馬哥 does not count as receiving a transmitted card', () => {
    const g = tacticalTable([], ['老鬼', '小馬哥', '老金', '六姐', '刀鋒', '閃靈']);
    const [ghost, ma] = g.players;
    const card = findCard((c) => c.color === '黑');
    ghost.hand = [card, 18];
    startPlay(g, 'skill/鬼手');
    assert.ok(g.move(ghost.i, { key: String(ma.i) }));
    assert.ok(g.move(ghost.i, { key: String(card) }));
    assert.deepEqual(ma.intel, [card]);
    assert.deepEqual(ma.hand, []);
    assert.ok(!g.events.some((e) => e.skill === '英雄本色'));
});

test('v14 真偽莫辨 triggers 小馬哥 and 禮服蒙面人 on a black receipt, including self-deals, rescue and death', () => {
    for (const [version, maSeat, color, third, save] of [
        [13, 1, '黑', false, false], [14, 0, '黑', false, false], [14, 1, '黑', false, false],
        [14, 1, '黑', true, true], [14, 1, '黑', true, false], [14, 1, '紅', false, false], [14, 1, '藍', false, false]
    ]) {
        const lineup = ['刀鋒', '黑玫瑰', '禮服蒙面人', '大美女', '老金', '閃靈'];
        lineup[maSeat] = '小馬哥';
        const g = tacticalTable([], lineup, version);
        const ma = g.players[maSeat], [caster, , mask, , , target] = g.players;
        const used = new Set(), use = findCard((c) => c.name === '真偽莫辨', used);
        caster.hand = [use, findCard((c) => c.name === '直達情報', used)];
        if (third) ma.intel = [0, 1].map(() => findCard((c) => c.color === '黑', used));
        const burn = findCard((c) => c.name === '燒毀', used);
        if (save) ma.hand = [burn];
        const deals = Array.from({ length: 6 }, () => findCard((c) => c.color === color, used));
        const draws = Array.from({ length: 3 }, () => findCard((c) => c.name === '直達情報', used));
        g.pile = [...draws, ...deals];
        startPlay(g, 'use/真偽莫辨/' + use);
        if (save) {
            assert.equal(g.prompt.seat, ma.i);
            assert.match(g.prompt.text, /自救/);
            assert.ok(g.move(ma.i, { key: 'rescue/' + burn }));
        }
        if (version >= 14 && color === '黑') {
            assert.equal(ma.alive, !third || save);
            assert.equal(g.prompt.seat, ma.i);
            assert.match(g.prompt.text, /英雄本色/);
            const maDraws = g.events.filter((e) => e.kind === 'draw' && e.seat === ma.i && e.count === 1);
            assert.equal(maDraws.length, 1);
            assert.ok(g.move(ma.i, { key: String(target.i) }));
            assert.ok(g.cards[target.intel[0]].marker);
        } else {
            assert.ok(!g.events.some((e) => e.skill === '英雄本色'));
        }
        if (color === '黑') {
            assert.equal(g.prompt.seat, mask.i);
            assert.match(g.prompt.text, /【英雄】/);
            assert.ok(g.move(mask.i, { key: 'yes' }));
            assert.equal(mask.hand.length, 2);
            assert.ok(mask.hand.every((id) => draws.includes(id)));
        } else {
            assert.deepEqual(mask.hand, []);
        }
        const dealt = g.events.filter((e) => e.kind === 'intel' && deals.includes(e.card));
        assert.deepEqual(dealt.map((e) => e.seat), [0, 1, 2, 3, 4, 5]);
        assert.equal(new Set(dealt.map((e) => e.card)).size, 6);
    }
});

test('v14 職業殺手 can use 連擊 once per other survivor dealt black by 真偽莫辨', () => {
    for (const version of [13, 14]) {
        const g = tacticalTable([], ['職業殺手', '黑玫瑰', '刀鋒', '大美女', '老金', '閃靈'], version);
        const [killer, target, dying] = g.players, used = new Set();
        const use = findCard((c) => c.name === '真偽莫辨', used);
        const black = () => findCard((c) => c.color === '黑', used);
        const extra = black(), other = black();
        killer.hand = [use, extra, other];
        dying.intel = [black(), black()];
        g.pile = Array.from({ length: 6 }, black);
        startPlay(g, 'use/真偽莫辨/' + use);
        const prompted = [];
        while (g.prompt?.options.some((o) => o.key.startsWith('lianji/'))) {
            assert.equal(g.prompt.seat, killer.i);
            prompted.push(g.events.findLast((e) => e.kind === 'intel').seat);
            assert.ok(g.move(killer.i, { key: prompted.length === 1 ? 'lianji/' + extra : 'pass' }));
        }
        assert.equal(dying.alive, false);
        assert.deepEqual(prompted, version === 14 ? [1, 3, 4, 5] : []);
        assert.equal(g.intelCount(target, '黑'), version === 14 ? 2 : 1);
        assert.equal(g.events.filter((e) => e.skill === '連擊').length, version === 14 ? 1 : 0);
    }
});

test('v14 貝雷帽 and 怪盜九九 can use their sender skills on a normal or lethal 真偽莫辨 deal', () => {
    for (const hero of ['貝雷帽', '怪盜九九']) {
        for (const lethal of [false, true]) {
            const g = tacticalTable([], [hero, '黑玫瑰', '刀鋒', '大美女', '老金', '閃靈']);
            const [actor, target, donor] = g.players, used = new Set();
            const use = findCard((c) => c.name === '真偽莫辨', used);
            actor.hand = [use, findCard((c) => c.name === '直達情報', used)];
            const intel = findCard((c) => c.color === '紅', used);
            const gift = findCard((c) => c.color === '藍', used);
            target.intel = [intel];
            donor.hand = [gift];
            const black = () => findCard((c) => c.color === '黑', used);
            if (lethal) target.intel.push(black(), black());
            const draws = [0, 1].map(() => findCard((c) => c.name === '直達情報', used));
            g.pile = [...draws, ...Array.from({ length: 6 }, black)];
            startPlay(g, 'use/真偽莫辨/' + use);
            assert.equal(g.prompt.seat, actor.i);
            assert.equal(target.alive, !lethal);
            if (hero === '貝雷帽') {
                assert.match(g.prompt.text, /偷天/);
                assert.ok(g.move(actor.i, { key: intel + ':' + donor.i }));
                assert.deepEqual(donor.hand, [gift, intel]);
                assert.ok(draws.every((id) => actor.hand.includes(id)));
                assert.ok(!target.intel.includes(intel));
            } else {
                assert.match(g.prompt.text, /陰謀/);
                assert.ok(g.move(actor.i, { key: String(donor.i) }));
                assert.ok(actor.hand.includes(gift));
                assert.deepEqual(donor.hand, []);
            }
            assert.equal(g.events.filter((e) => e.kind === 'intel').length, 6);
        }
    }
});

test('怪盜九九 can use 陽謀 when surviving another player’s 真偽莫辨 black intel', () => {
    const g = tacticalTable([], ['刀鋒', '怪盜九九', '老金', '大美女', '黑玫瑰', '閃靈']);
    const [actor, thief, donor] = g.players, used = new Set();
    const use = findCard((c) => c.name === '真偽莫辨', used);
    actor.hand = [use, findCard((c) => c.name === '直達情報', used)];
    const gift = findCard((c) => c.color === '紅', used);
    donor.hand = [gift];
    g.pile = Array.from({ length: 6 }, () => findCard((c) => c.color === '黑', used));
    startPlay(g, 'use/真偽莫辨/' + use);
    assert.match(g.prompt.text, /陽謀/);
    assert.ok(g.move(thief.i, { key: String(donor.i) }));
    assert.deepEqual(thief.hand, [gift]);
    assert.deepEqual(donor.hand, []);
});

test('v12 the last 小馬哥 can retaliate after death and the first camp eliminated still loses', () => {
    const g = tacticalTable(), [sender, ma] = g.players;
    g.assignHero(sender, '禮服蒙面人');
    g.assignHero(ma, '小馬哥');
    for (const p of g.players.slice(2)) p.alive = false;
    const black = D.cards.filter((c) => c.color === '黑' && c.name === '直達情報').map((c) => c.id);
    sender.intel = black.slice(0, 2);
    ma.intel = black.slice(2, 4);
    sender.hand = [black[4]];
    g.pile = [0];
    startPlay(g, 'send/' + black[4]);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(ma.alive, false);
    assert.equal(g.winner, null);
    assert.ok(g.move(1, { key: '0' }));
    assert.equal(sender.alive, false);
    assert.deepEqual(g.events.filter((e) => e.kind === 'death').map((e) => e.seat), [ma.i, sender.i]);
    assert.equal(g.winner, sender.role);
    assert.equal(g.events.filter((e) => e.kind === 'victory').length, 1);
    assert.equal(g.prompt, null);
});

test('v12 亮劍 converts only 退回 to the sender’s camp color through refusal, scoring and swap', () => {
    for (const role of ['潛伏戰線', '軍情處']) {
        const roles = tacticalRoles.slice();
        if (role !== roles[0]) [roles[0], roles[1]] = [roles[1], roles[0]];
        const g = tacticalTable([], undefined, 12, roles), [blade] = g.players;
        const color = D.campColors[role], ret = findCard((c) => c.name === '退回' && c.color === '黑');
        const probe = findCard((c) => c.probe);
        blade.hand = [ret, probe];
        blade.intel = D.cards.filter((c) => c.color === color && c.name === '直達情報').slice(0, 2).map((c) => c.id);
        const opts = g.buildPlayOptions(blade);
        assert.ok(!opts.some((o) => o.key === 'sendDirect/' + probe));
        assert.match(opts.find((o) => o.key === 'sendDirect/' + ret).label, new RegExp(color + '情報'));
        startPlay(g, 'sendDirect/' + ret);
        assert.equal(g.view(0).options.find((o) => o.target === 1).receiptCount.color, color);
        assert.ok(g.move(0, { key: '1' }));
        assert.equal(g.view(1).transit.cardId, null);
        assert.equal(g.view(2).players[0].role, null);
        assert.equal(g.cards[g.view(0).transit.cardId].color, color);
        assert.ok(g.move(1, { key: 'reject' }));
        assert.equal(g.winner, role);
        assert.equal(g.cards[blade.intel.at(-1)].printedId, ret);
    }
    const g = tacticalTable(), [blade, holder, swapper] = g.players;
    const ret = findCard((c) => c.name === '退回' && c.color === '黑');
    const swap = findCard((c) => c.name === '調包' && c.color === '藍');
    blade.hand = [ret, 18];
    swapper.hand = [swap];
    startPlay(g, 'sendDirect/' + ret);
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.ok(g.move(2, { key: 'swap/' + swap }));
    assert.deepEqual(holder.intel, [swap]);
    assert.deepEqual(g.discard, [ret]);
    assert.equal(g.intelCount(holder, '藍'), 1);
});

test('v12 速譯 works on open intel, a swapped replacement and a compulsory return without spending a card', () => {
    const g = tacticalTable(), [sender, reader, swapper] = g.players;
    g.assignHero(reader, '譯電員');
    const open = findCard((c) => c.delivery === '文本' && c.color === '紅');
    const swap = findCard((c) => c.name === '調包' && c.color === '藍');
    sender.hand = [open, 0];
    swapper.hand = [swap];
    g.pile = [3, 2, 1];
    startPlay(g, 'send/' + open);
    assert.equal(reader.concealed, false);
    assert.ok(g.move(reader.i, { key: 'suyi' }));
    assert.deepEqual(reader.hand, [1]);
    assert.equal(g.move(reader.i, { key: 'suyi' }), false);
    assert.ok(g.move(reader.i, { key: 'accept' }));
    assert.ok(g.move(swapper.i, { key: 'swap/' + swap }));
    assert.equal(g.view(reader.i).transit.cardId, null);
    assert.equal(g.move(0, { key: 'suyi' }), false);
    assert.ok(g.move(reader.i, { key: 'suyi' }));
    assert.deepEqual(reader.hand, [1, 2]);
    assert.deepEqual(reader.intel, [swap]);
    assert.deepEqual(g.view(3).intelHistory.filter((f) => f.id === g.events.findLast((e) => e.skill === '速譯').id)
        .map((f) => f.transit.cardId), [null]);

    const back = tacticalTable(), [returning] = back.players;
    back.assignHero(returning, '譯電員');
    returning.hand = [0, 1];
    back.pile = [2];
    startPlay(back, 'send/0');
    assert.ok(back.move(0, { key: '1' }));
    assert.ok(back.move(1, { key: 'reject' }));
    assert.ok(back.move(0, { key: 'suyi' }));
    assert.deepEqual(returning.hand, [1, 2]);
    assert.deepEqual(returning.intel, [0]);
});

test('v12 a private 亮劍 inspection identifies 刀鋒 only to its reader until receipt, and the original hand card can be recovered', () => {
    const g = tacticalTable(), [blade, reader, observer] = g.players;
    g.assignHero(reader, '譯電員');
    const ret = findCard((c) => c.name === '退回' && c.color === '黑');
    const decrypt = findCard((c) => c.name === '破譯');
    blade.hand = [ret, 0];
    reader.hand = [decrypt];
    g.pile = [1];
    startPlay(g, 'sendDirect/' + ret);
    assert.ok(g.move(0, { key: '1' }));
    assert.equal(g.knownRoleOf(reader, blade), null);
    assert.ok(g.move(1, { key: 'poyi/' + decrypt }));
    assert.deepEqual(reader.hand, [1]);
    assert.equal(g.move(1, { key: 'suyi' }), false);
    assert.equal(g.knownRoleOf(reader, blade), blade.role);
    assert.equal(g.knownRoleOf(observer, blade), null);
    assert.ok(g.move(1, { key: 'accept' }));
    assert.equal(g.knownRoleOf(observer, blade), blade.role);
    const [id] = reader.intel;
    assert.equal(g.cards[id].color, D.campColors[blade.role]);
    assert.ok(g.moveToHand(observer, reader.intel, id));
    assert.deepEqual(observer.hand, [ret]);
    assert.equal(g.cards[ret].color, '黑');
});

test('v12 攻守兼備 draws three immediately and gives one chosen hand card privately', () => {
    const g = tacticalTable(), [sender, , perfume, receiver] = g.players;
    g.assignHero(perfume, '致命香水');
    const lure = findCard((c) => c.name === '調虎離山');
    sender.hand = [0, 1];
    perfume.hand = [lure];
    g.players[4].hand = [6, 7, 8, 9, 10, 11];
    g.pile = [5, 4, 3, 2];
    startPlay(g, 'send/0');
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.ok(g.move(2, { key: 'lure/' + lure + '/1' }));
    assert.deepEqual(perfume.hand, [2, 3, 4]);
    assert.ok(g.prompt.options.every((o) => ![2, 4].includes(o.target)));
    assert.ok(g.move(2, { key: String(receiver.i) }));
    assert.ok(g.move(2, { key: '3' }));
    assert.deepEqual(perfume.hand, [2, 4]);
    assert.deepEqual(receiver.hand, [3]);
    assert.deepEqual(g.pile, [5]);
    const transfer = g.view(4).events.findLast((e) => e.skill === '攻守兼備');
    assert.equal(transfer.target, receiver.i);
    assert.equal(transfer.card, undefined);
});

test('v12 棄卒保帥 is optional once on an opponent’s swap, fills to six and gifts exactly three to one seat', () => {
    const swap = findCard((c) => c.name === '調包');
    for (const cancelGift of [true, false]) {
        const g = tacticalTable(), [jin, , swapper, receiver] = g.players;
        g.assignHero(jin, '老金');
        jin.hand = [0];
        g.players[4].hand = [11, 12, 13, 14];
        swapper.hand = [swap];
        g.pile = [10, 9, 8, 7, 6, 5];
        startPlay(g, 'send/0');
        assert.ok(g.move(0, { key: '1' }));
        assert.ok(g.move(1, { key: 'accept' }));
        assert.ok(g.move(2, { key: 'swap/' + swap }));
        assert.match(g.prompt.text, /可摸 6 張/);
        assert.ok(g.move(0, { key: 'yes' }));
        const six = [5, 6, 7, 8, 9, 10];
        assert.deepEqual(jin.hand, six);
        assert.ok(g.view(1).players[0].usedOnce.棄卒保帥);
        assert.ok(!g.prompt.options.some((o) => o.target === 0 || o.target === 4));
        assert.ok(g.move(0, { key: String(receiver.i) }));
        assert.ok(g.move(0, { key: '5' }));
        assert.equal(g.move(0, { key: '5' }), false);
        assert.ok(g.move(0, { key: '8' }));
        assert.deepEqual(receiver.hand, []);
        assert.ok(g.move(0, { key: cancelGift ? 'cancel' : '6' }));
        assert.deepEqual(receiver.hand, cancelGift ? [] : [5, 8, 6]);
        assert.deepEqual(jin.hand, cancelGift ? six : [7, 9, 10]);
        assert.deepEqual(g.pile, []);
        assert.ok(g.triggerQizu(jin, '調包').next().done);
    }
    const g = tacticalTable(), [jin] = g.players;
    g.assignHero(jin, '老金');
    jin.hand = [0, swap, 1];
    startPlay(g, 'send/0');
    assert.ok(g.move(0, { key: '1' }));
    assert.ok(g.move(1, { key: 'accept' }));
    assert.ok(g.move(0, { key: 'swap/' + swap }));
    assert.equal(jin.usedOnce.棄卒保帥, undefined);
    assert.deepEqual(g.players[1].intel, [swap]);
    g.turn = 1;
    assert.ok(g.triggerQizu(jin, '調包').next().done);
});

class UniformOpening extends OpeningDeal {
    factionBotRoster(shuffled) { return shuffled; }
}

test('v45 shares the 20/15/15 draft pools across humans, neutral BOTs and faction BOTs', () => {
    const reserved = ['職業殺手', '攝影師', '偽造師', '線報員', '千面人'];
    const roster = Object.keys(D.heroesForVersion(45));
    for (const chosen of reserved) {
        const seats = botSeats(8);
        seats[0].ai = seats[2].ai = false;
        const g = new OpeningDeal(seats, 132, 45);
        assert.deepEqual(g.view(0).draft.heroes, roster);
        assert.equal(roster.length, 20);
        for (const bot of [g.players.find(p => p.ai && !D.campColors[p.role]), g.players.find(p => p.ai && D.campColors[p.role])]) {
            assert.deepEqual(g.available(bot).heroes, roster.filter(h => !reserved.includes(h)));
            for (const hero of reserved) {
                assert.equal(g.assignHero(bot, hero), false);
                assert.equal(g.move(bot.i, { hero }), false);
                assert.equal(bot.hero, null);
            }
        }
        assert.ok(g.move(0, { hero: chosen }));
        assert.ok(g.players.every(p => p.i === 0 || !p.hero));
        assert.ok(!g.view(2).draft.heroes.includes(chosen));
        assert.equal(g.move(2, { hero: chosen }), false);
        assert.ok(g.move(2, { hero: '老鬼' }));
        assert.equal(g.players[0].hero, chosen);
        assert.equal(new Set(g.players.map(p => p.hero)).size, 8);
        assert.ok(g.players.filter(p => p.ai).every(p => !reserved.includes(p.hero)));
    }
    for (const Table of [OpeningDeal, UniformOpening]) {
        const pools = { faction: new Set(), neutral: new Set() };
        for (let seed = 1; seed <= 96; seed++) {
            const g = new Table(botSeats(8), seed, 45);
            for (const p of g.players) pools[D.campColors[p.role] ? 'faction' : 'neutral'].add(p.hero);
            assert.equal(new Set(g.players.map(p => p.hero)).size, 8);
        }
        for (const pool of Object.values(pools)) assert.deepEqual(pool, new Set(roster.filter(h => !reserved.includes(h))));
    }
    const model = D.draftBalanceForVersion(45);
    assert.deepEqual([model.candidates, model.finalists], [8, 5]);
    assert.deepEqual(model.rules, D.draftBalanceForVersion(44).rules);
    for (const h of reserved.slice(1)) assert.equal(model.strength[h], D.draftBalanceForVersion(44).strength[h]);
});

for (const { version, restricted, seed, previousSoy } of [
    { version: 55, restricted: ['閃靈', '貝雷帽'], seed: 94, previousSoy: ['閃靈', '貝雷帽'] },
    { version: 63, restricted: ['閃靈', '貝雷帽', '黑玫瑰'], seed: 4, previousSoy: ['黑玫瑰', '譯電員'] },
    { version: 76, restricted: ['閃靈', '貝雷帽', '黑玫瑰', '致命香水'], seed: 9, previousSoy: ['致命香水', '禮服蒙面人'] }
]) test('v' + version + ' reserves ' + restricted.join('、') + ' for red and blue in drafts and predictions', () => {
    const seats = botSeats(8);
    for (const seat of seats.slice(0, restricted.length)) seat.ai = false;
    const draft = new OpeningDeal(seats, seed, version);
    const soy = draft.players.find(p => p.role === '打醬油');
    const factionPool = draft.available({ ai: true, role: '潛伏戰線' }).heroes;
    assert.equal(factionPool.length, 15);
    assert.deepEqual(draft.available(soy).heroes, factionPool.filter(hero => !restricted.includes(hero)));
    for (const hero of restricted) assert.equal(draft.assignHero(soy, hero), false);
    for (const [i, hero] of restricted.entries()) assert.ok(draft.move(i, { hero }));

    const appearances = { 潛伏戰線: new Set(), 軍情處: new Set() };
    for (let seed = 1; seed <= 32; seed++) {
        const g = new OpeningDeal(botSeats(8), seed, version, null);
        assert.equal(new Set(g.players.map(p => p.hero)).size, 8);
        const odds = g.roleProbs(null);
        for (const p of g.players.filter(p => restricted.includes(p.hero))) {
            assert.notEqual(p.role, '打醬油');
            appearances[p.role].add(p.hero);
            assert.equal(odds[p.i].打醬油, 0);
        }
    }
    for (const seen of Object.values(appearances)) assert.deepEqual(seen, new Set(restricted));

    const old = new Match(botSeats(8), seed, version - 1);
    const replay = Match.replay(old.record());
    assert.deepEqual(replay.players.filter(p => p.role === '打醬油').map(p => p.hero), previousSoy);
    assert.deepEqual(replay.events, old.events);
});

test('v112 uses the same sixteen classics for all three BOT roles and keeps specials human-only', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new OpeningDeal(seats, 1, 112, null);
    const classics = Object.values(g.heroes).filter(h => !h.special).map(h => h.name);
    assert.equal(classics.length, 16);
    assert.equal(g.available(g.players[0]).heroes.length, 20);
    assert.deepEqual(D.factionOnlyBotHeroes(112), []);
    for (const role of new Set(D.roles)) assert.deepEqual(g.available({ ai: true, role }).heroes, classics);
    for (const name of Object.keys(g.heroes)) {
        assert.equal(!!D.missionForHero(name, 112), classics.includes(name), name);
        assert.equal(!!D.missionForHero(name, 111), independentHeroes.includes(name), name);
    }
    const seen = new Set();
    for (let seed = 1; seed <= 64; seed++) {
        const deal = new OpeningDeal(botSeats(8), seed, 112, null);
        assert.equal(new Set(deal.players.map(p => p.hero)).size, 8);
        for (const p of deal.players) if (p.role === '打醬油') seen.add(p.hero);
    }
    assert.deepEqual(seen, new Set(classics));

    const row = { ...poolRow, heroes: poolRow.heroes.slice() };
    row.heroes[0] = '職業殺手';
    row.heroes[4] = '致命香水';
    const pool = { ...testPool, rulesVersion: 112, openings: [row] };
    const room = draftWithPool(pool, ['貝雷帽', '閃靈', '黑玫瑰'], 1, 112);
    assert.equal(room.openingStatus, 'pool');
    assert.deepEqual(room.players.filter(p => p.role === '打醬油').map(p => p.hero).sort(), ['職業殺手', '致命香水'].sort());
    assert.deepEqual(Match.replay(room.record()).view(1), room.view(1));
});

test('v112 a failed red probe on 閃靈 leaves blue and independent possible, whichever was dealt', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    for (const [seed, card, seat, role] of [[5, 64, 4, '軍情處'], [46, 217, 6, '打醬油']]) {
        const g = new Match(seats, seed, 112, null);
        assert.ok(g.move(0, { showAllFactions: false }));
        assert.ok(g.move(0, { hero: '老槍' }));
        const [gun] = g.players, flash = g.players[seat];
        assert.equal(flash.hero, '閃靈');
        assert.equal(flash.role, role);
        assert.ok(Math.abs(g.view(0).roleProbs[seat].打醬油 - 2 / 7) < 1e-10);
        choose(g, gun, 'pass');
        choose(g, gun, 'use/試探/' + card);
        choose(g, gun, seat);
        const view = g.view(0), odds = view.roleProbs[seat];
        assert.equal(view.players[seat].role, null);
        assert.deepEqual(view.players[seat].probeResult.excluded, ['潛伏戰線']);
        assert.equal(g.view(1).players[seat].probeResult, undefined);
        assert.equal(odds.潛伏戰線, 0);
        assert.ok(Math.abs(odds.軍情處 - 0.6) < 1e-10 && Math.abs(odds.打醬油 - 0.4) < 1e-10);
        assert.deepEqual(new Set(view.roleDeals.map(([code]) => code[seat])), new Set(['1', '2']));
        assert.deepEqual(Match.replay(g.record()).view(0), view);
    }
});

test('v112 BOT deductions about 閃靈 follow the draft rules of the recorded version', () => {
    for (const version of [111, 112]) {
        const g = probeTable80('老槍', version), flash = g.players[4], bot = g.players[6];
        g.setActiveHero(flash, '閃靈');
        g.rememberProbeClue(bot, flash, null, '潛伏戰線');
        assert.equal(g.knownRoleOf(bot, flash), version === 111 ? '軍情處' : null);
        assert.equal(g.roleProbs(bot)[flash.i].打醬油 > 0, version === 112);
    }
});

test('v45 a human can open as 職業殺手 and use 擊殺; room draft validates player order and uniqueness', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 132, 45);
    assert.ok(g.move(0, { hero: '職業殺手' }));
    assert.match(g.prompt.text, /擊殺/);
    choose(g, g.players[0], 1);
    assert.ok(g.events.some(e => e.skill === '擊殺' && e.target === 1));
    assert.ok(g.players[1].intel.some(id => g.cards[id].name === '擊殺'));
    assert.deepEqual(Match.replay(g.record()).events, g.events);

    const table = startTable('fengsheng', ['human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    const pick = (seat, hero) => table.command({ action: 'move', seat, decision: state.views[seat].decision, move: { hero } });
    assert.equal(state.views[0].draft.heroes.length, 20);
    state = pick(0, '職業殺手');
    assert.throws(() => pick(1, '職業殺手'));
    state = pick(1, '攝影師');
    const players = state.views[0].players;
    assert.deepEqual(players.slice(0, 2).map(p => p.hero), ['職業殺手', '攝影師']);
    assert.ok(players.filter(p => p.ai).every(p => D.canDraftHero(D.heroes[p.hero], p, 45)));
    assert.equal(new Set(players.map(p => p.hero)).size, 8);
});

test('v45 合謀 gives only the designated seat 4 or 3 cards, scores the actual available space', () => {
    for (const [target, before, gain] of [[0, 3, 3], [1, 2, 4], [0, 7, 1], [1, 6, 2], [1, 8, 0]]) {
        const g = factionTable(45, '老槍');
        const [gun, ally] = g.players;
        gun.hand = [0, 1, 2, 3];
        ally.hand = [4, 5];
        const dest = g.players[target];
        dest.hand = Array.from({ length: before }, (_, i) => i);
        const hands = g.players.map(p => p.hand.slice());
        beginEffect(g, g.grantDraw(gun, '合謀'));
        const option = g.prompt.options.find(o => o.target === dest.i);
        assert.match(option.label, new RegExp('可摸 ' + gain + ' 張'));
        assert.equal(option.score, g.conspireDrawValue(gun, dest, before, gain));
        assert.ok(!g.prompt.options.some(o => o.key === 'pass'));
        choose(g, gun, dest.i);
        assert.deepEqual(g.players.map(p => p.hand.length), hands.map((cards, i) => cards.length + (i === target ? gain : 0)));
        assert.equal(g.events.find(e => e.skill === '合謀' && e.target != null).target, target);
    }
    const g = factionTable(45, '老槍');
    const [gun, ally] = g.players;
    gun.hand = [0, 1, 2, 3, 4, 5];
    beginEffect(g, g.runTurn(gun));
    assert.equal(g.phase, '佈局');
    assert.match(g.prompt.text, /合謀/);
    assert.equal(gun.hand.length, 8);
    assert.equal(g.prompt.options.find(o => o.target === gun.i).score, 0);
    assert.ok(g.prompt.options.find(o => o.target === ally.i).score > 0);
    assert.notEqual(g.bot().key, String(gun.i));
});

test('v45 速譯 automatically inspects each arrival and replacement, even at seven or eight cards', () => {
    for (const start of [4, 7, 8]) {
        const g = factionTable(45, '譯電員', '六姐', '老槍');
        const [reader, sender, swapper, observer] = g.players;
        const direct = 3, swap = findCard(c => c.name === '調包' && c.color === '紅');
        reader.hand = Array.from({ length: start }, (_, i) => 4 + i);
        sender.hand = [direct];
        swapper.hand = [swap];
        g.pile = [10, 2, 1, 0, 4];
        beginEffect(g, g.transmitIntel(sender, direct, reader.i));
        for (const id of [direct, swap]) {
            const used = g.events.findLast(e => e.skill === '速譯');
            const view = g.view(reader.i);
            assert.equal(view.intelHistory.find(f => f.id === used.id).transit.cardId, id);
            assert.ok(!g.prompt?.options.some(o => o.key === 'suyi'));
            assert.equal(g.move(reader.i, { key: 'suyi' }), false);
            assert.equal(view.events.find(e => e.id === used.id).card, id);
            const publicEvent = g.view(observer.i).events.find(e => e.id === used.id);
            assert.equal(publicEvent.card, undefined);
            assert.doesNotMatch(publicEvent.text, /紅情報|藍情報|黑情報/);
            if (id === direct) {
                assert.equal(reader.hand.length, Math.min(8, start + 2));
                assert.equal(view.transit.cardId, direct);
                assert.equal(g.view(observer.i).transit.cardId, null);
                choose(g, reader, 'accept');
                choose(g, swapper, 'swap/' + swap);
            }
        }
        assert.equal(reader.hand.length, Math.min(8, start + 4));
        assert.deepEqual(g.events.filter(e => e.skill === '速譯').map(e => e.seat), [reader.i, reader.i]);
        assert.deepEqual(reader.intel, [swap]);
    }
});

test('v45 速譯 triggers on face-up text and forced receipt without a skill decision', () => {
    for (const forced of [false, true]) {
        const g = factionTable(45, '刀鋒', '譯電員');
        const [sender, reader] = g.players;
        const id = forced ? 0 : findCard(c => c.delivery === '文本' && c.color === '紅');
        sender.hand = [id];
        g.pile = [3, 2, 1];
        beginEffect(g, g.transmitIntel(sender, id, forced ? reader.i : null));
        if (forced) {
            choose(g, sender, 'seal');
            assert.deepEqual(reader.intel, [id]);
        } else {
            assert.ok(g.transit.faceUp);
            assert.equal(g.prompt.seat, reader.i);
        }
        assert.ok(!g.prompt?.options.some(o => o.key === 'suyi'));
        assert.deepEqual(reader.hand, [1, 2]);
        assert.equal(g.events.filter(e => e.skill === '速譯').length, 1);
    }
});

function roseTurn(g, top) {
    const actor = g.players[0];
    g.pile = [top, 2, 1]; // After the normal draw the judgment is the final card in this deck.
    beginEffect(g, g.runTurn(actor));
    return actor;
}

function judgeV45Rose(g, target) {
    const rose = g.players[0], pile = g.pile.slice(), uses = rose.roseUsesLeft;
    choose(g, rose, 'skill/血染玫瑰');
    assert.equal(g.move(rose.i, { key: String(rose.i) }), false);
    choose(g, rose, target.i);
    assert.deepEqual(g.pile, pile);
    assert.equal(rose.roseUsesLeft, uses - 1);
    const judgment = g.events.findLast(e => e.skill === '血染玫瑰' && e.card != null);
    assert.equal(judgment.card, pile.at(-1));
    assert.equal(judgment.target, target.i);
}

test('v45 血染玫瑰 places at most two on black, one on each true color, all on the declared target', () => {
    for (const [top, limit] of [[11, 2], [0, 1], [3, 1]]) {
        const g = factionTable(45, '黑玫瑰', '老金');
        const [rose, target] = g.players;
        rose.hand = [6, 7, 8];
        roseTurn(g, top);
        judgeV45Rose(g, target);
        for (let i = 0; i < limit; i++) {
            assert.ok(g.prompt.options.some(o => o.key === 'done'));
            assert.ok(g.prompt.options.filter(o => o.card != null).every(o => o.placeAt === target.i));
            choose(g, rose, 6 + i);
            assert.deepEqual(target.intel, [6, 7].slice(0, i + 1));
        }
        assert.equal(g.move(rose.i, { key: '8' }), false);
        assert.equal(g.events.filter(e => e.kind === 'intel' && e.seat === target.i).length, limit);
        assert.ok(g.players.every(p => p === target || !p.intel.length));
        assert.equal(rose.concealed, false);
    }
});

test('v45 血染玫瑰 spends on judgment, retains a cancelled charge, resets only the turn limit', () => {
    const g = factionTable(45, '黑玫瑰', '老金');
    const [rose, target] = g.players;
    rose.hand = [6, 7, 8];
    for (const remaining of [1, 0]) {
        roseTurn(g, 11);
        choose(g, rose, 'skill/血染玫瑰');
        choose(g, rose, 'cancel');
        assert.equal(rose.roseUsesLeft, remaining + 1);
        judgeV45Rose(g, target);
        choose(g, rose, 'done');
        assert.deepEqual(target.intel, []);
        assert.ok(!g.prompt.options.some(o => o.skill === '血染玫瑰'));
        assert.equal(g.move(rose.i, { key: 'skill/血染玫瑰' }), false);
        const v = g.view(rose.i);
        assert.equal(v.players[0].roseUsesLeft, remaining);
        assert.equal(v.players[0].usedRose, true);
        assert.equal(v.publicSeatHistory[0].at(-1).roseUsesLeft, remaining);
        choose(g, rose, 'send/1');
        choose(g, rose, target.i);
        choose(g, target, 'accept');
        if (g.prompt) choose(g, rose, 'pass');
        assert.equal(g.prompt, null);
        target.intel = [];
    }
    roseTurn(g, 11);
    assert.equal(g.move(rose.i, { key: 'skill/血染玫瑰' }), false);
    assert.equal(g.view(rose.i).players[0].usedRose, undefined);
    assert.equal(g.events.filter(e => e.kind === 'reveal' && e.skill === '血染玫瑰').length, 1);
    assert.equal(g.events.filter(e => e.text.includes('本次未置入黑情報')).length, 2);
});

test('v45 血染玫瑰 stops on the first lethal black and on a victory before the second placement', () => {
    for (const endsGame of [false, true]) {
        const g = factionTable(45, '黑玫瑰', '老金');
        const [rose, , target] = g.players;
        if (endsGame) for (const p of g.players) if (p !== target && p.role === target.role) p.alive = false;
        target.intel = [9, 10];
        rose.hand = [6, 7];
        roseTurn(g, 11);
        judgeV45Rose(g, target);
        choose(g, rose, 6);
        assert.equal(target.alive, false);
        assert.equal(Boolean(g.winner), endsGame);
        assert.ok(rose.hand.includes(7));
        assert.equal(g.events.filter(e => e.skill === '血染玫瑰' && e.text.includes('張黑情報置於')).length, 1);
        assert.ok(!g.prompt?.options.some(o => o.key === '7'));
    }
});

test('v45 newly eligible BOTs operate 英雄本色, 血染玫瑰 and neutral 刀鋒 密令', () => {
    const open = seed => {
        const g = new UniformOpening(botSeats(8), seed, 45);
        for (const p of g.players) {
            p.hand = [];
            if (p.sniperUsesLeft != null) p.sniperUsesLeft = 0;
        }
        return g;
    };
    const g = open(1), blade = g.players[4], rose = g.players[0];
    assert.equal(blade.hero, '刀鋒');
    assert.equal(blade.role, '打醬油');
    assert.equal(rose.hero, '黑玫瑰');
    assert.ok(g.roleProbs(rose)[blade.i].打醬油 > 0);
    const ret = findCard(c => c.name === '退回' && c.color === '黑');
    const probe = findCard(c => c.name === '試探' && c.delivery !== '直達');
    blade.hand = [0, ret, probe];
    for (const id of [ret, probe]) {
        assert.equal(g.directSendSkill(blade, g.cards[id]), null);
        assert.ok(g.buildPlayOptions(blade).some(o => o.key === 'send/' + id));
        assert.ok(!g.buildPlayOptions(blade).some(o => o.key === 'sendDirect/' + id));
    }
    beginEffect(g, g.transmitIntel(blade, 0, rose.i));
    assert.deepEqual(g.prompt.options.map(o => o.key), ['seal', 'unlocked', 'cancel']);
    const order = g.bot();
    assert.ok(['seal', 'unlocked'].includes(order.key));
    choose(g, blade, order.key);
    assert.ok(!g.transit.blade && !g.publicClues[blade.i].excluded.has('打醬油'));
    assert.equal(g.transit.cardId, 0);

    const rg = open(1), r = rg.players[0];
    const foe = rg.players.find(p => D.campColors[p.role] && p.role !== r.role);
    for (const p of rg.players) rg.publicClues[p.i].confirmed = p.role;
    r.hand = [6, 7];
    foe.intel = [8, 9];
    roseTurn(rg, 11);
    assert.equal(rg.bot().key, 'skill/血染玫瑰');
    choose(rg, r, rg.bot().key);
    assert.equal(rg.bot().key, String(foe.i));
    choose(rg, r, rg.bot().key);
    assert.ok(['6', '7'].includes(rg.bot().key));
    choose(rg, r, rg.bot().key);
    assert.ok(!foe.alive);

    const mg = open(2), ma = mg.players[1];
    assert.equal(ma.hero, '小馬哥');
    const enemy = mg.players.find(p => D.campColors[p.role] && p.role !== ma.role);
    for (const p of mg.players) mg.publicClues[p.i].confirmed = p.role;
    enemy.intel = [8, 9];
    beginEffect(mg, mg.receiveIntel(ma, 6, enemy));
    assert.match(mg.prompt.text, /英雄本色/);
    assert.equal(mg.bot().key, String(enemy.i));
    choose(mg, ma, mg.bot().key);
    assert.ok(!enemy.alive);
    assert.deepEqual(ma.intel, []);
});

test('v45 only a faction 亮劍 converts the card and publicly rules out a neutral blade', () => {
    for (const role of ['潛伏戰線', '軍情處', '打醬油']) {
        const g = new UniformOpening(botSeats(8), 1, 45);
        const blade = g.players.find(p => p.hero === '刀鋒');
        const target = g.players.find(p => p !== blade);
        const old = blade.role;
        const exchange = g.players.find(p => p.role === role);
        for (const [p, newRole] of [[exchange, old], [blade, role]]) {
            p.role = newRole;
            p.camp = D.camps[newRole];
        }
        const observer = g.players.find(p => p !== blade && p !== target);
        for (const p of g.players) p.hand = [];
        const id = findCard(c => c.name === '退回' && c.color === '黑');
        blade.hand = [id];
        assert.ok(g.roleProbs(observer)[blade.i].打醬油 > 0);
        if (role === '打醬油') {
            assert.equal(g.transmitIntel(blade, id, target.i, '亮劍').next().value, false);
            assert.deepEqual(blade.hand, [id]);
            continue;
        }
        assert.equal(g.directSendSkill(blade, g.cards[id]), '亮劍');
        beginEffect(g, g.transmitIntel(blade, id, target.i, '亮劍'));
        choose(g, blade, 'unlocked');
        assert.equal(g.cards[g.transit.cardId].color, D.campColors[role]);
        assert.ok(g.transit.protectedFromSwap);
        assert.equal(g.view(observer.i).transit.cardId, null);
        const beliefs = g.roleProbs(observer)[blade.i];
        assert.equal(beliefs.打醬油, 0);
        assert.ok(beliefs.潛伏戰線 > 0 && beliefs.軍情處 > 0);
    }
});

test('v45 BOT reevaluates each 血染玫瑰 placement and may choose zero, one or two', () => {
    for (const [top, opposing, count] of [[11, false, 0], [0, true, 1], [11, true, 2]]) {
        const g = new UniformOpening(botSeats(8), 1, 45);
        const rose = g.players[0];
        for (const p of g.players) {
            p.hand = [];
            g.publicClues[p.i].confirmed = p.role;
            if (p.sniperUsesLeft != null) p.sniperUsesLeft = 0;
        }
        const target = g.players.find(p => p !== rose && D.campColors[p.role] &&
            ((p.role !== rose.role) === opposing) && !['怪盜九九', '禮服蒙面人', '小馬哥'].includes(p.hero));
        rose.hand = [6, 7, 8];
        roseTurn(g, top);
        judgeV45Rose(g, target);
        while (g.prompt?.options.some(o => o.key === 'done')) choose(g, rose, g.bot().key);
        assert.equal(target.intel.length, count);
        assert.ok(target.intel.every(id => g.cards[id].color === '黑'));
    }
});

test('v45 the reader can inspect the replacement before the next responder intercepts it', () => {
    const g = factionTable(45, '譯電員', '六姐', '老槍', '大美女');
    const [reader, sender, swapper, interceptor] = g.players;
    const swap = findCard(c => c.name === '調包');
    const intercept = findCard(c => c.name === '截獲');
    sender.hand = [0];
    swapper.hand = [swap];
    interceptor.hand = [intercept];
    g.pile = [9, 8, 7, 6, 5];
    beginEffect(g, g.transmitIntel(sender, 0, reader.i));
    assert.deepEqual(reader.hand, [5, 6]);
    choose(g, reader, 'accept');
    choose(g, swapper, 'swap/' + swap);
    assert.equal(g.prompt.seat, interceptor.i);
    assert.deepEqual(reader.hand, [5, 6, 7, 8]);
    choose(g, interceptor, 'intercept/' + intercept);
    assert.deepEqual(interceptor.intel, [swap]);
    assert.deepEqual(reader.intel, []);
});

test('v45 a rose placement resolves the ordinary black skill and can draw the judged card before the next placement', () => {
    const g = factionTable(45, '黑玫瑰', '禮服蒙面人');
    const [rose, mask] = g.players;
    rose.hand = [6, 7];
    roseTurn(g, 11);
    judgeV45Rose(g, mask);
    choose(g, rose, 6);
    assert.equal(g.prompt.seat, mask.i);
    assert.ok(g.pile.includes(11));
    choose(g, mask, 'yes');
    assert.equal(mask.hand[0], 11);
    assert.deepEqual(mask.intel, []);
    assert.ok(mask.usedRoundBurn);
    choose(g, rose, 7);
    choose(g, mask, 'yes');
    assert.deepEqual(mask.intel, [7]);
    assert.equal(mask.hand.length, 6);
});

test('v45 a living 偽造師 can win from the first rose placement and the second black stays in hand', () => {
    const seats = botSeats(8);
    seats[0].ai = seats[1].ai = false;
    const g = new OpeningDeal(seats, 132, 45);
    assert.ok(g.move(0, { hero: '黑玫瑰' }));
    assert.ok(g.move(1, { hero: '偽造師' }));
    const [rose, target] = g.players;
    for (const p of g.players) {
        p.hand = [];
        if (p.sniperUsesLeft != null) p.sniperUsesLeft = 0;
    }
    target.intel = [9, 10];
    rose.hand = [6, 7];
    roseTurn(g, 11);
    judgeV45Rose(g, target);
    choose(g, rose, 6);
    assert.ok(target.alive && g.winner === target.role);
    assert.ok(rose.hand.includes(7));
    assert.deepEqual(target.intel, [9, 10, 6]);
});

test('v45 BOTs value automatic 速譯 draws from actual hand space and their view of the reader', () => {
    const g = factionTable(45, '老槍', '譯電員', '六姐');
    const [ally, reader, enemy] = g.players;
    const tr = { holder: reader.i, sender: ally.i, delivery: '直達', dir: 1, visited: new Set() };
    assert.equal(g.interferenceDrawValue(ally, tr, '調包'), 6);
    assert.equal(g.interferenceDrawValue(enemy, tr, '調包'), -6);
    reader.hand = [0, 1, 2, 3, 4, 5, 6];
    assert.equal(g.interferenceDrawValue(enemy, tr, '調包'), -3);
    reader.hand.push(7);
    assert.equal(g.interferenceDrawValue(enemy, tr, '調包'), 0);
    assert.equal(g.interferenceDrawValue(reader, tr, '截獲'), 3);
});

test('v45 draft weights use faction appearances from the matching uniform cohort', () => {
    const report = require('../reports/fengsheng/v45-simulation.json');
    const weights = D.draftBalanceForVersion(45).strength;
    const [bots, killer] = report.calibration;
    assert.equal(report.rulesVersion, 45);
    assert.equal(bots.heroes.職業殺手.appearances, 0);
    assert.equal(killer.heroes.職業殺手.appearances, killer.completed);
    for (const hero of D.agents.filter(hero => !hero.special)) {
        const cohort = D.canDraftHero(hero, { ai: true, role: '軍情處' }, 45) ? bots : killer;
        const { wins, appearances } = cohort.heroes[hero.name];
        assert.equal(weights[hero.name], 100 * wins / appearances);
    }
    const finalTrainingSeed = Math.max(...report.calibration.map(r => r.lastSeed));
    for (const cohort of report.validation) {
        assert.ok(cohort.firstSeed > finalTrainingSeed);
        assert.equal(cohort.completed + cohort.skipped.length, cohort.games);
        assert.equal(cohort.botKillerAppearances, 0);
        const rows = Object.values(cohort.heroes);
        assert.equal(rows.reduce((n, r) => n + r.appearances, 0), 6 * cohort.completed);
        assert.equal(rows.reduce((n, r) => n + r.neutralAppearances, 0), 2 * cohort.completed);
    }
});

test('v45 one vacant faction seat still draws from five finalists out of eight legal heroes', () => {
    const g = new OpeningDeal(botSeats(8), 1, 45), model = D.draftBalanceForVersion(45);
    const red = g.players.find(p => p.role === '潛伏戰線');
    for (const p of g.players) p.hero = null;
    const pool = ['老槍', '大美女', '禮服蒙面人', '譯電員', '怪盜九九', '老金', '六姐', '小馬哥'];
    const ranked = pool.slice().sort((a, b) => factionDraftScore([a], [], model) - factionDraftScore([b], [], model));
    const seen = new Set();
    for (let seed = 1; seed <= 256; seed++) {
        g.rng = seed;
        seen.add(g.factionBotRoster(pool, [red])[0]);
    }
    assert.deepEqual(seen, new Set(ranked.slice(0, 5)));
    assert.deepEqual(g.factionBotRoster(['小馬哥'], [red]), ['小馬哥']);
});

test('v49 burns one ordinary black before the owner draws, even after declining the receipt skill', () => {
    for (const [hero, skill] of [['禮服蒙面人', '英雄'], ['小馬哥', '英雄本色'], ['怪盜九九', '陽謀']]) {
        const g = factionTable(49, hero, '六姐', '老金');
        const [owner, other] = g.players;
        other.hand = [3, 4, 5];
        const [first, second] = D.cards.filter(c => c.color === '黑');
        const mark = D.killMarkers[owner.i][0];
        owner.intel = [mark];
        beginEffect(g, g.receiveIntel(owner, first.id, other));
        assert.doesNotMatch(g.prompt.text, /本輪|自動燒毀/);
        choose(g, owner, 'pass');
        assert.deepEqual(owner.intel, [mark, first.id]);
        owner.concealed = true;
        beginEffect(g, g.runTurn(other));
        assert.deepEqual(owner.intel, [mark, first.id]);
        const start = g.events.length;
        beginEffect(g, g.runTurn(owner));
        assert.deepEqual(g.events.slice(start, start + 4).map(e => e.kind), ['turn', 'reveal', 'burn', 'draw']);
        assert.equal(g.events[start + 2].skill, skill);
        assert.deepEqual(owner.intel, [mark]);
        assert.ok(g.discard.includes(first.id));

        owner.intel = [first.id, second.id];
        beginEffect(g, g.runTurn(owner));
        assert.deepEqual(owner.intel, [second.id]);
        const protectedRose = g.cards[first.id].roseId;
        owner.intel = [mark, protectedRose];
        owner.concealed = true;
        beginEffect(g, g.runTurn(owner));
        assert.equal(owner.concealed, true);
        assert.deepEqual(owner.intel, [mark, protectedRose]);
    }
});

test('v49 ordinary receipts still grant each skill, keep both blacks, and allow its ordinary death effect on the third', () => {
    for (const [hero, skill] of [['小馬哥', '英雄本色'], ['禮服蒙面人', '英雄'], ['怪盜九九', '陽謀']]) {
        const g = factionTable(49, hero, '六姐', '老金');
        const [owner, target, heir] = g.players;
        target.hand = [3, 4, 5];
        const blacks = D.cards.filter(c => c.color === '黑').slice(0, 3).map(c => c.id);
        for (const [i, id] of blacks.entries()) {
            beginEffect(g, g.receiveIntel(owner, id));
            const key = hero === '禮服蒙面人' ? (i === 2 ? heir.i : 'yes') :
                hero === '小馬哥' && i === 2 ? heir.i : target.i;
            choose(g, owner, key);
            assert.deepEqual(owner.intel, blacks.slice(0, i + 1));
            assert.equal(owner.alive, i < 2);
        }
        assert.equal(g.events.filter(e => e.kind === 'skill' && e.seat === owner.i && e.skill === skill).length, 3);
        assert.ok(!g.events.some(e => e.kind === 'receiptResult'));
    }
});

test('v49 rose uses protected physical cards, bypasses both sniper windows and receipt/death skills, and preserves bystander mourning', () => {
    for (const hero of ['禮服蒙面人', '小馬哥', '怪盜九九']) {
        const g = factionTable(49, '黑玫瑰', hero, '閃靈', '禮服蒙面人', '大美女');
        const [rose, target, flash] = g.players;
        const card = D.cards.find(c => c.color === '黑' && c.name === '退回').id;
        const other = g.copyCard(card);
        const mourner = g.players.find(p => p.hero === '禮服蒙面人' && p !== target);
        target.intel = [D.blackMarkers[target.i][0]];
        rose.hand = [other, card];
        roseTurn(g, 11);
        judgeV45Rose(g, target);
        choose(g, rose, other);
        const placed = g.cards[other].roseId;
        assert.deepEqual(target.intel, [D.blackMarkers[target.i][0], placed]);
        assert.equal(g.cards[placed].printedId, other);
        assert.equal(g.prompt.seat, rose.i);
        const preview = g.view(rose.i).options.find(o => o.card === card).preview;
        assert.equal(preview.count.consequence, '直接陣亡');
        choose(g, rose, card);
        assert.ok(!target.alive);
        assert.ok(!g.events.some(e => e.seat === target.i && ['英雄', '英雄本色', '陽謀'].includes(e.skill)));
        if (mourner) assert.equal(mourner.hand.length, 8);
        assert.equal(flash.sniperUsesLeft, 2);
        assert.equal(g.removeIntelCard(target, placed, true, '狙擊'), false);
        assert.equal(g.moveToHand(rose, target.intel, placed), false);
        assert.equal(g.removeIntelCard(target, placed, true, '愛情'), true);
        assert.ok(g.discard.includes(other));
        const protectedCopy = g.copyCard(g.cards[card].roseId);
        assert.ok(g.cards[protectedCopy].protectedIntel);
        assert.notEqual(g.cards[protectedCopy].printedId, card);
        assert.ok(target.intel.includes(g.cards[card].roseId));
    }
});

test('v49 black-receipt forecasts price only the first ordinary black for a later burn; protected rose never buys the target a receipt reward', () => {
    const g = factionTable(49, '黑玫瑰', '六姐', '禮服蒙面人', '老金');
    const [rose, , mask] = g.players;
    mask.hand = [0];
    const ordinary = () => g.blackReceiptValue(rose, mask, rose);
    const protectedBlack = () => g.rosePlacementValue(rose, mask);
    assert.ok(protectedBlack() > ordinary());
    const firstProtected = protectedBlack();
    mask.hand = Array(8).fill(0);
    assert.equal(protectedBlack(), firstProtected);
    assert.ok(protectedBlack() > ordinary(), 'cleanup still has value when the draw itself is unavailable');
    mask.intel = [D.blackMarkers[mask.i][0]];
    assert.equal(protectedBlack(), ordinary(), 'another black cannot expect a second cleanup at the next turn');
    mask.hand = [];
    assert.ok(protectedBlack() > ordinary());
});

test('v49 rose spends a last charge to pressure a progressing opponent and passes against an empty one', () => {
    const g = factionTable(49, '黑玫瑰', '六姐', '老金');
    const [rose, ally, rival, , neutral] = g.players;
    rose.hand = D.cards.filter(c => c.color === '黑' && c.name === '直達情報').slice(0, 2).map(c => c.id);
    rose.roseUsesLeft = 1;
    g.roundNo = 2;
    const blue = D.cards.find(c => c.color === '藍').id;
    const score = target => g.roseUseScores(rose, [target]).get(target.i);
    assert.equal(score(rival), -Infinity);
    rival.intel = [blue];
    assert.ok(score(rival) > 7);
    ally.intel = neutral.intel = [blue];
    assert.equal(score(ally), -Infinity);
    assert.equal(score(neutral), -Infinity);
    g.turn = rose.i;
    beginEffect(g, g.runTurn(rose));
    assert.equal(g.bot().key, 'skill/血染玫瑰');
    choose(g, rose, g.bot().key);
    assert.equal(g.bot().key, String(rival.i));
});

test('v49 beauty includes herself and sorts immediate death risk ahead of a valuable one-black ally', () => {
    const g = factionTable(49, '大美女', '閃靈', '老金', '六姐', '黑玫瑰', '怪盜九九');
    const [beauty, flash, , , , thief] = g.players;
    g.turn = beauty.i;
    beauty.intel = [D.killMarkers[beauty.i][0], D.blackMarkers[beauty.i][0]];
    flash.intel = [D.blackMarkers[flash.i][0]];
    beginEffect(g, g.playLove(beauty));
    assert.equal(g.bot().key, String(beauty.i));
    choose(g, beauty, g.bot().key);
    assert.equal(g.bot().key, String(beauty.intel[0]));
    choose(g, beauty, g.bot().key);
    assert.equal(g.intelCount(beauty, '黑'), 1);
    beauty.usedTurn = {};
    thief.intel = D.blackMarkers[thief.i].slice(0, 2);
    beginEffect(g, g.playLove(beauty));
    assert.equal(g.bot().key, String(thief.i));
});

test('v49 and v83 棄卒保帥 only trigger on the first interference by another seat during Jin’s own turn', () => {
    for (const version of [49, 83]) for (const who of ['self', 'ally', 'full']) {
        const g = factionTable(version, '老金', '六姐', '老槍', '刀鋒');
        const [jin, ally, rival, dead] = g.players;
        dead.alive = false;
        const target = who === 'self' ? jin : ally;
        jin.hand = [3, 4, 5, 6, 7, 8, 9];
        ally.hand = who === 'full' ? Array(8).fill(0) : [2];
        g.players[5].hand = Array(8).fill(1);
        const start = jin.hand.slice(), allyStart = ally.hand.slice(), discard = g.discard.slice();
        const tr = { sender: jin.i, holder: ally.i };
        g.turn = rival.i;
        beginEffect(g, g.afterInterference(rival, tr, '截獲'));
        assert.equal(g.prompt, null);
        g.turn = jin.i;
        beginEffect(g, g.afterInterference(jin, tr, '調包'));
        assert.equal(g.prompt, null);
        beginEffect(g, g.afterInterference(rival, tr, '退回'));
        assert.ok(g.prompt.options.every(o => o.target != null && o.target !== dead.i));
        if (who === 'ally') assert.equal(g.bot().key, String(ally.i));
        choose(g, jin, target.i);
        assert.equal(target.hand.length, 8);
        assert.deepEqual(jin.hand.slice(0, start.length), start);
        assert.deepEqual(ally.hand.slice(0, allyStart.length), allyStart);
        assert.deepEqual(g.discard, discard);
        assert.equal(jin.hand.length, target === jin || version === 83 ? 8 : start.length);
        assert.equal(ally.hand.length, target === ally ? 8 : allyStart.length);
        assert.ok(g.events.some(e => e.kind === 'skill' && e.skill === '棄卒保帥' && e.target === target.i));
        beginEffect(g, g.afterInterference(rival, tr, '調包'));
        assert.equal(g.prompt, null);
        g.turnNo++;
        beginEffect(g, g.afterInterference(rival, tr, '截獲'));
        assert.equal(g.prompt.seat, jin.i);
    }
});

test('v49 draft weights match red and blue appearances in the uniform all-BOT cohort', () => {
    const report = require('../reports/fengsheng/v49-simulation.json');
    const profile = D.draftBalanceForVersion(49), previous = D.draftBalanceForVersion(48);
    assert.equal(profile.strengthMeasuredVersion, 49);
    assert.equal(report.completed + report.skipped.length, report.games);
    assert.equal(report.botKillerAppearances, 0);
    assert.equal(Object.keys(report.heroes).length, 15);
    for (const hero of D.agents) {
        if (D.canDraftHero(hero, { ai: true, role: '軍情處' }, 49)) {
            const { wins, appearances } = report.heroes[hero.name];
            assert.equal(profile.strength[hero.name], 100 * wins / appearances);
        } else {
            assert.equal(profile.strength[hero.name], previous.strength[hero.name]);
        }
    }
    const measured = Object.values(report.heroes);
    assert.equal(measured.reduce((n, row) => n + row.appearances, 0), report.completed * 6);
    assert.equal(measured.reduce((n, row) => n + row.neutralAppearances, 0), report.completed * 2);
});

test('v50 enables draft faction display by default for human seats while preserving opt-out and v49 replays', () => {
    const seats = botSeats(8).map((s, i) => ({ ...s, ai: i >= 2 }));
    const g = new Match(seats, 37, 50), optOut = new Match(seats, 37, 50), v49 = new Match(seats, 37, 49);
    const visible = (game, seat) => game.view(seat).players.filter(p => p.role).length;
    assert.equal(visible(v49, 0), 1);
    assert.equal(visible(g, 0), 8);
    assert.equal(visible(g, 1), 8);
    assert.equal(g.view(0).showAllFactions, true);
    assert.equal(g.view(1).showAllFactions, true);
    assert.equal(g.view(2).showAllFactions, undefined);

    assert.ok(optOut.move(0, { showAllFactions: false }));
    assert.equal(visible(optOut, 0), 1);
    assert.equal(visible(optOut, 1), 8);
    for (const game of [g, optOut, v49]) {
        assert.ok(game.move(0, { hero: '線報員' }));
        assert.ok(game.move(1, { hero: '攝影師' }));
    }
    assert.equal(visible(g, 0), 8);
    assert.equal(visible(optOut, 0), 1);
    assert.equal(visible(optOut, 1), 8);
    assert.equal(visible(v49, 0), 1);
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    assert.deepEqual(Match.replay(optOut.record()).view(0), optOut.view(0));
    assert.deepEqual(Match.replay(v49.record()).view(0), v49.view(0));
});

test('v51 偷天 takes the chosen intel and a random hand card from the same player before drawing', () => {
    const g = factionTable(51, '貝雷帽', '老金', '六姐', '情報處長');
    const [beret, source, other, dead] = g.players;
    const [red, blue, black] = ['紅', '藍', '黑'].map(color => findCard(c => c.color === color));
    source.intel = [red, blue, black];
    const hand = D.cards.filter(c => c.name === '試探').slice(0, 3).map(c => c.id);
    source.hand = hand.slice();
    other.hand = [12];
    beret.intel = [13];
    dead.alive = false;
    dead.intel = [14];
    g.pile = [15, 16, 17];
    beginEffect(g, g.runTurn(beret));
    assert.deepEqual(g.prompt.options.map(o => o.key), [String(source.i), 'pass']);
    choose(g, beret, source.i);
    assert.deepEqual(g.prompt.options.map(o => o.key), [String(red), String(blue), 'pass']);
    assert.equal(g.move(beret.i, { key: String(black) }), false);
    g.random = () => 0.6;
    choose(g, beret, blue);
    assert.equal(g.phase, '佈局');
    assert.deepEqual(source.hand, [hand[0], hand[2]]);
    assert.deepEqual(beret.hand, [blue, hand[1], 17, 16]);
    assert.deepEqual(source.intel, [red, black]);
    assert.deepEqual(other.hand, [12]);
    const events = g.view(other.i).events.filter(e => e.skill === '偷天');
    assert.equal(events.length, 1);
    assert.equal(events[0].card, blue);
    assert.deepEqual(events[0].targets, [source.i]);
    assert.equal(g.view(other.i).players[beret.i].hand, undefined);
});

test('v51 偷天 respects remaining hand space and takes nothing when declined or cancelled', () => {
    for (const [held, hasHand] of [[0, false], [7, true], [8, true]]) {
        const g = factionTable(51, '貝雷帽', '六姐'), [beret, source] = g.players;
        beret.hand = D.cards.slice(0, held).map(c => c.id);
        const intel = findCard(c => c.color === '藍' && c.id > 10);
        source.intel = [intel];
        source.hand = hasHand ? [21] : [];
        beginEffect(g, g.takeTableIntel(beret));
        if (held < 8) choose(g, beret, source.i);
        assert.equal(g.prompt, null);
        assert.equal(beret.hand.includes(intel), held < 8);
        assert.deepEqual(source.intel, held < 8 ? [] : [intel]);
        assert.deepEqual(source.hand, hasHand ? [21] : []);
    }
    const g = factionTable(51, '貝雷帽', '六姐'), [beret, source] = g.players;
    source.intel = [0, 1];
    source.hand = [2];
    for (const pickSource of [false, true]) {
        beginEffect(g, g.takeTableIntel(beret));
        if (pickSource) choose(g, beret, source.i);
        choose(g, beret, 'pass');
        assert.equal(g.prompt, null);
        assert.deepEqual(source.intel, [0, 1]);
        assert.deepEqual(source.hand, [2]);
        assert.deepEqual(beret.hand, []);
    }
});

test('v51 each 真偽莫辨 offers 陰謀 once across all recipients, even when passed', () => {
    const g = factionTable(51, '怪盜九九', '老金', '刀鋒'), [thief, donor] = g.players;
    g.pile = D.cardsForVersion(51).filter(c => c.color === '紅').map(c => c.id);
    donor.hand = [3, 4, 5];
    const cards = D.cardsForVersion(51).filter(c => c.name === '真偽莫辨' && c.color !== '紅');
    for (const [i, key] of ['pass', donor.i].entries()) {
        beginEffect(g, g.resolveZhenwei(thief, cards[i].id));
        assert.match(g.prompt.text, /陰謀/);
        choose(g, thief, key);
        assert.equal(g.prompt, null);
        assert.ok(g.players.every(p => p.intel.length === i + 1));
    }
    assert.equal(g.events.filter(e => e.skill === '陰謀').length, 1);
    assert.equal(donor.hand.length, 2);
    assert.equal(thief.hand.length, 1);
});

test('v51 a black 真偽莫辨 receipt can still trigger 陽謀, and a later normal send can trigger 陰謀', () => {
    const g = factionTable(51, '怪盜九九', '老金', '六姐', '情報處長', '刀鋒', '黑玫瑰', '大美女', '致命香水');
    const [thief, donor] = g.players;
    g.pile = D.cardsForVersion(g.rulesVersion).filter(c => c.color === '黑' && c.name !== '真偽莫辨').map(c => c.id);
    donor.hand = [0, 1, 2];
    beginEffect(g, g.resolveZhenwei(thief, findCard(c => c.name === '真偽莫辨')));
    assert.match(g.prompt.text, /陰謀/);
    choose(g, thief, donor.i);
    assert.match(g.prompt.text, /陽謀/);
    choose(g, thief, donor.i);
    assert.equal(g.prompt, null);
    assert.ok(g.players.every(p => g.intelCount(p, '黑') === 1));
    beginEffect(g, g.transmitIntel(thief, thief.hand[0], donor.i));
    assert.match(g.prompt.text, /陰謀/);
    choose(g, thief, donor.i);
    assert.deepEqual(g.events.filter(e => e.kind === 'skill').map(e => e.skill), ['陰謀', '陽謀', '陰謀']);
});

test('v52 愛情 draws for a short-handed ally in a two-sided race and still saves an ally on two blacks', () => {
    for (const version of [51, 52]) {
        const g = factionTable(version, '大美女', '老槍', '刀鋒', '老金', '怪盜九九', '閃靈');
        const [beauty, gun, , rival, , flash] = g.players;
        beauty.ai = true;
        beauty.intel = [0, 1];
        gun.intel = [2, D.blackMarkers[gun.i][0]];
        rival.intel = [3, 4];
        flash.intel = [D.blackMarkers[flash.i][0]];
        flash.sniperUsesLeft = 1;
        beauty.hand = [5];
        gun.hand = [6];
        flash.hand = [7, 8, 9, 10, 11];
        g.pile = [12, 13, 14, 15, 16];
        beginEffect(g, g.runTurn(beauty));
        assert.equal(g.bot().key, version === 51 ? 'skill/愛情' : 'skill/愛情/摸牌');
        choose(g, beauty, g.bot().key);
        assert.equal(g.bot().key, String(gun.i));
        choose(g, beauty, g.bot().key);
        assert.equal(gun.hand.length, version === 51 ? 1 : 3);
        assert.equal(g.intelCount(gun, '黑'), version === 51 ? 0 : 1);
        if (version === 51) continue;

        gun.intel.push(D.killMarkers[gun.i][0]);
        beginEffect(g, g.runTurn(beauty));
        assert.equal(g.bot().key, 'skill/愛情');
        choose(g, beauty, g.bot().key);
        assert.equal(g.bot().key, String(gun.i));
        choose(g, beauty, g.bot().key);
        assert.equal(g.bot().key, String(D.killMarkers[gun.i][0]));
        choose(g, beauty, g.bot().key);
        assert.equal(g.intelCount(gun, '黑'), 1);
    }
});

test('v52 愛情 ranks a charged 閃靈 above one allied true intel when a rival can win on their next receipt', () => {
    const g = factionTable(52, '大美女', '老槍', '刀鋒', '老金', '怪盜九九', '閃靈');
    const [beauty, gun, , rival, neutral, flash] = g.players;
    g.turn = beauty.i;
    gun.intel = [0, D.blackMarkers[gun.i][0]];
    flash.intel = [D.blackMarkers[flash.i][0]];
    flash.sniperUsesLeft = 1;
    neutral.intel = [14, 15];
    rival.intel = [3, 1, 2]; // Two red cannot win for a blue seat.
    const burn = q => g.burnTargetScore(beauty, q, '愛情');
    assert.ok(burn(gun) > burn(flash));
    rival.intel.push(4);
    assert.ok(burn(flash) > burn(gun));
    for (const [i, q] of [beauty, gun, flash].entries()) q.hand = D.cards.slice(20 + i * 8, 28 + i * 8).map(c => c.id);
    const choices = g.loveChoices(beauty);
    assert.ok([beauty, gun, flash].every(q => choices.draw(q) === -Infinity));
    beginEffect(g, g.playLove(beauty));
    assert.equal(g.bot().key, String(flash.i));
    choose(g, beauty, 'cancel');
    flash.sniperUsesLeft = 0;
    assert.ok(burn(gun) > burn(flash));
});

test('v53 愛情 burns a first black for herself or a teammate before a rival rose can place two', () => {
    for (const seat of [0, 1]) {
        for (const [version, charges, shouldBurn] of [[52, 1, false], [53, 1, true], [53, 0, false]]) {
            const g = factionTable(version, '大美女', '六姐', '黑玫瑰', '老槍', '譯電員', '老金', '刀鋒', '怪盜九九');
            const [beauty, ally, rose] = g.players, target = g.players[seat];
            for (const p of g.players.slice(3)) p.alive = false;
            rose.roseUsesLeft = charges;
            rose.hand = D.cards.filter(c => c.color === '黑').slice(0, 6).map(c => c.id);
            target.intel = [D.blackMarkers[seat][0]];
            g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
            beginEffect(g, g.runTurn(beauty));
            const expected = shouldBurn ? 'skill/愛情' : 'skill/愛情/摸牌';
            assert.equal(g.bot().key, expected);
            const score = g.burnTargetScore(beauty, target, '愛情');
            rose.hand = D.cards.filter(c => c.color === '紅').slice(0, 6).map(c => c.id);
            assert.equal(g.burnTargetScore(beauty, target, '愛情'), score);
            choose(g, beauty, expected);
            assert.equal(g.bot().key, String(shouldBurn ? seat : ally.i));
            choose(g, beauty, g.bot().key);
            assert.equal(g.intelCount(target, '黑'), shouldBurn ? 0 : 1);
            assert.equal(beauty.usedTurn.愛情, true);
            beginEffect(g, g.runTurn(ally));
            assert.equal(g.canUseLove(beauty), false);
        }
    }
});

test('v53 counts only the owner’s draws with a rose, and on the second burns ordinary then rose before drawing', () => {
    for (const version of [52, 53]) {
        for (const [hero, skill] of [['小馬哥', '英雄本色'], ['怪盜九九', '陽謀'], ['禮服蒙面人', '英雄']]) {
            const g = factionTable(version, '黑玫瑰', hero, '大美女', '閃靈', '六姐', '老金', '老槍', '刀鋒');
            const [rose, owner, beauty, sniper] = g.players;
            const [printed, ordinary] = D.cards.filter(c => c.color === '黑').map(c => c.id);
            const copy = g.copyCard(printed), placed = g.cards[copy].roseId;
            sniper.sniperUsesLeft = 0;
            beginEffect(g, g.runTurn(owner));
            assert.ok(!owner.roseBurnPending);
            rose.hand = [copy];
            roseTurn(g, 0);
            judgeV45Rose(g, owner);
            choose(g, rose, copy);
            assert.deepEqual(owner.intel, [placed]);
            assert.ok(!owner.roseBurnPending);
            assert.ok(!g.events.some(e => e.seat === owner.i && e.skill === skill));
            beginEffect(g, g.runTurn(owner));
            assert.equal(!!owner.roseBurnPending, version === 53);
            assert.equal(!!g.view(rose.i).players[owner.i].roseBurnPending, version === 53);
            beginEffect(g, g.runTurn(beauty));
            assert.deepEqual(owner.intel, [placed]);
            assert.equal(g.removeIntelCard(owner, placed, true, skill), false);
            beginEffect(g, g.receiveIntel(owner, ordinary, rose));
            choose(g, owner, 'pass');
            const start = g.events.length;
            beginEffect(g, g.runTurn(owner));
            const beforeDraw = g.events.slice(start, g.events.findIndex((e, i) => i >= start && e.kind === 'draw'));
            assert.deepEqual(beforeDraw.filter(e => e.kind === 'burn').map(e => e.card), version === 53 ? [ordinary, placed] : [ordinary]);
            assert.deepEqual(owner.intel, version === 53 ? [] : [placed]);
            assert.equal(g.discard.includes(copy), version === 53);
            assert.ok(!owner.roseBurnPending);
            if (version === 53) {
                const history = g.view(rose.i).publicSeatHistory[owner.i];
                const progress = g.events.find(e => e.kind === 'skillProgress' && e.seat === owner.i);
                assert.equal(history.findLast(h => h.id <= progress.id).roseBurnPending, true);
                assert.ok(!history.findLast(h => h.id <= beforeDraw.at(-1).id).roseBurnPending);
            }
        }
    }
});

test('v53 burns only the oldest rose per pair of turns and clears the count when 愛情 takes the last rose', () => {
    const g = factionTable(53, '怪盜九九', '黑玫瑰', '大美女', '閃靈');
    const [owner, rose, beauty, flash] = g.players;
    const [first, second, third] = D.cardsForVersion(g.rulesVersion).filter(c => c.color === '黑').map(c => g.cards[c.id].roseId);
    const kill = D.killMarkers[owner.i][0];
    owner.intel = [first, second];
    beginEffect(g, g.runTurn(owner));
    beginEffect(g, g.runTurn(owner));
    assert.deepEqual(owner.intel, [second]);
    assert.ok(!owner.roseBurnPending);
    beginEffect(g, g.runTurn(owner));
    assert.ok(owner.roseBurnPending);
    beginEffect(g, g.runTurn(beauty));
    choose(g, beauty, 'skill/愛情');
    choose(g, beauty, owner.i);
    assert.ok(!owner.roseBurnPending);
    beginEffect(g, g.receiveIntel(owner, third, rose));
    beginEffect(g, g.receiveIntel(owner, kill, rose));
    beginEffect(g, g.runTurn(owner));
    assert.deepEqual(owner.intel, [third, kill]);
    assert.ok(owner.roseBurnPending);
    assert.equal(g.removeIntelCard(owner, third, true, '狙擊'), false);
    beginEffect(g, g.receiveIntel(owner, first, rose));
    assert.equal(owner.alive, false);
    assert.equal(flash.sniperUsesLeft, 2);
    assert.deepEqual(owner.intel, [third, kill, first]);
    assert.match(D.skillsForVersion(53).陽謀, /每滿兩次/);
    assert.doesNotMatch(D.skillsForVersion(52).陽謀, /每滿兩次/);
});

test('v53 愛情 accounts for separate black attacks before the target can clear their own intel', () => {
    const g = factionTable(53, '職業殺手', '六姐', '大美女', '怪盜九九', '老金', '刀鋒', '譯電員', '致命香水');
    const [killer, , beauty, thief, , blade, ally] = g.players;
    for (const p of g.players) p.alive = [beauty, thief, killer, blade, ally].includes(p);
    beauty.hand = [1, 2, 3, 4];
    blade.hand = D.cards.slice(0, 6).map(c => c.id);
    ally.intel = [D.blackMarkers[ally.i][0]];
    thief.intel = [D.blackMarkers[thief.i][0]];
    g.turn = beauty.i;
    const risk = target => g.lovePreventionValue(beauty, target);
    assert.equal(risk(thief), 0); // His own draw is next, before either rival has a turn.
    const combined = risk(ally);
    killer.alive = false;
    assert.ok(combined > risk(ally));
    killer.alive = true;
    beginEffect(g, g.runTurn(beauty));
    assert.equal(g.bot().key, 'skill/愛情');
    choose(g, beauty, g.bot().key);
    assert.equal(g.bot().key, String(ally.i));
});

test('v53 愛情 can protect one exposed black before a teammate who will clear both on their next draw', () => {
    const g = factionTable(53, '大美女', '怪盜九九', '黑玫瑰', '刀鋒', '譯電員', '老金', '六姐', '致命香水');
    const [beauty, thief, rose, blade] = g.players;
    const ordinary = D.cards.find(c => c.color === '黑').id;
    const roseBlack = g.cards[ordinary].roseId;
    thief.intel = [roseBlack];
    beginEffect(g, g.runTurn(thief));
    thief.intel.push(D.blackMarkers[thief.i][0]);
    beauty.intel = [D.blackMarkers[beauty.i][0]];
    for (const p of [rose, blade]) {
        p.hand = D.cards.slice(0, 6).map(c => c.id);
        g.publicClues[p.i].hostile[beauty.i] = 1.25;
    }
    beginEffect(g, g.runTurn(beauty));
    assert.equal(g.bot().key, 'skill/愛情');
    choose(g, beauty, g.bot().key);
    assert.equal(g.bot().key, String(beauty.i));
    choose(g, beauty, g.bot().key);
    beginEffect(g, g.runTurn(thief));
    assert.deepEqual(thief.intel, []);

    const kill = D.killMarkers[thief.i][0];
    thief.intel = [roseBlack, kill];
    beginEffect(g, g.runTurn(beauty));
    choose(g, beauty, 'skill/愛情');
    choose(g, beauty, thief.i);
    assert.equal(g.bot().key, String(kill));
});

test('v52 閃靈 keeps the final shot across two rival collectors and stops a sealed third at either seat', () => {
    for (const receiverSeat of [2, 3]) {
        const g = factionTable(52, '閃靈', '老槍', '六姐', '老金', '怪盜九九', '大美女', '刀鋒');
        const [flash, ally, first, second, neutral, , blade] = g.players;
        const used = new Set();
        const blue = () => findCard(c => c.color === '藍', used, D.cards);
        first.intel = [blue(), blue()];
        ally.intel = [blue(), blue()];
        neutral.intel = [blue(), blue()];
        flash.sniperUsesLeft = 1;
        g.turn = flash.i;
        assert.ok(g.sniperOption(flash).score > 10.5, 'only one opponent can win with blue');
        second.intel = [blue(), blue()];
        const score = () => g.sniperCardBurnScore(flash, first, first.intel[0]);
        const sealed = score();
        blade.alive = false;
        assert.ok(score() > sealed, 'losing the rival Blade makes the other address easier to defend');
        blade.alive = true;
        flash.sniperUsesLeft = 2;
        assert.ok(g.sniperOption(flash).score > 10.5, 'one shot can still be kept in reserve');
        flash.sniperUsesLeft = 1;
        g.pile = [0, 1, 2];
        beginEffect(g, g.runTurn(flash));
        assert.match(g.bot().key, /^send\//);
        assert.equal(flash.sniperUsesLeft, 1);

        g.turn = blade.i;
        const receiver = g.players[receiverSeat];
        const probe = findCard(c => c.name === '試探', used, D.cards);
        blade.hand = [probe];
        beginEffect(g, g.transmitIntel(blade, probe, receiver.i, '亮劍'));
        choose(g, blade, 'seal');
        assert.equal(g.phase, '結算');
        assert.equal(g.intelCount(receiver, '藍'), 3);
        assert.equal(g.bot().key, 'skill/狙擊');
        choose(g, flash, g.bot().key);
        assert.equal(g.bot().key, String(receiver.i));
        choose(g, flash, g.bot().key);
        choose(g, flash, g.bot().key);
        assert.equal(flash.sniperUsesLeft, 0);
        assert.equal(g.intelCount(receiver, '藍'), 2);
        assert.equal(g.winner, null);
    }
});

test('v54 balances five of each true color per soy seat and only real factions can end the game', () => {
    const g = factionTable(54);
    const [red, , blue, , soy, , , partner] = g.players;
    const byColor = color => D.cards.filter(c => c.color === color).map(c => c.id);
    const r = byColor('紅'), b = byColor('藍'), black = byColor('黑');
    soy.intel = r.slice(0, 4);
    partner.intel = [r[9], ...b.slice(10, 15)];
    assert.equal(g.oneFromWin(soy, soy.role, '紅'), false);
    assert.equal(g.oneFromWin(partner, partner.role, '紅'), false);
    assert.ok(g.selfIntelValue(soy, '藍') > g.selfIntelValue(soy, '紅'));

    for (const [own, other] of [[r, b], [b, r]]) {
        const color = g.cards[own[0]].color, otherColor = g.cards[other[0]].color;
        soy.intel = [...own.slice(0, 4), ...other.slice(0, 6), ...black.slice(0, 2)];
        assert.equal(g.oneFromWin(soy, soy.role, otherColor), false);
        assert.equal(g.oneFromWin(soy, soy.role, color), true);
        assert.ok(g.settledIntelValue(soy, soy, color) >= 1000);
        assert.equal(g.selfIntelValue(soy, otherColor), 0);
        beginEffect(g, g.receiveIntel(soy, own[4], partner));
        assert.equal(g.winner, null);
        assert.ok(soy.alive);
        assert.equal(g.oneFromWin(soy, soy.role, color), false);
        assert.equal(g.selfIntelValue(soy, color), 0);
        soy.intel = [...own.slice(0, 4), ...other.slice(0, 5), ...black.slice(0, 3)];
        assert.equal(g.oneFromWin(soy, soy.role, color), false);
    }
    soy.intel = [...r.slice(0, 5), ...b.slice(0, 5), ...black.slice(0, 2)];
    beginEffect(g, g.receiveIntel(soy, black[2], blue));
    assert.equal(soy.alive, false);
    assert.equal(g.winner, null);
    red.intel = r.slice(11, 13);
    beginEffect(g, g.receiveIntel(red, r[13], partner));
    assert.equal(g.winner, red.role);
    assert.equal(g.events.filter(e => e.kind === 'victory').length, 1);
});

test('v54 privately recognizes the other soy BOT through a probe, with one teammate draw or one rival discard', () => {
    const g = factionTable(54, '大美女', '老槍', '致命香水', '刀鋒', '老金', '黑玫瑰', '六姐', '閃靈');
    const [observer, red, blue, , soy, , , partner] = g.players;
    observer.showAllFactions = false;
    for (const clue of g.publicClues) clue.confirmed = null;
    const probe = D.cards.find(c => c.name === '試探').id;
    for (const [reader, other] of [[soy, partner], [partner, soy]]) {
        assert.ok(reader.ai && other.ai);
        assert.equal(g.view(reader.i).players[other.i].role, null);
        assert.ok(g.allyProb(reader, other) > 0 && g.allyProb(reader, other) < 1);
    }
    beginEffect(g, g.resolveProbe(soy, probe, partner));
    assert.equal(partner.hand.length, 1);
    assert.equal(soy.probeResults.get(partner.i).role, '打醬油');
    assert.equal(g.allyProb(soy, partner), 1);
    assert.equal(g.allyProb(partner, soy), 1);
    assert.equal(g.view(observer.i).players[partner.i].probeResult, undefined);
    assert.equal(g.publicClues[partner.i].confirmed, null);
    for (const [actor, target] of [[soy, red], [soy, blue], [red, partner]]) {
        const id = D.cards.find(c => c.name === '直達情報').id;
        target.hand = [id];
        beginEffect(g, g.resolveProbe(actor, probe, target));
        assert.equal(g.prompt.seat, target.i);
        choose(g, target, id);
        assert.equal(target.hand.length, 0);
        assert.equal(actor.probeResults.get(target.i).role, target.role);
        assert.equal(g.allyProb(actor, target), 0);
    }
    g.policyLogs[blue.i][1] += 2;
    g.policyRevision++;
    for (const viewer of [null, observer, soy, partner]) {
        const rows = g.roleProbs(viewer);
        for (const role of g.factions)
            assert.ok(Math.abs(rows.reduce((sum, row) => sum + row[role], 0) - g.roleCounts[role]) < 1e-8);
    }
});

test('v54 a known soy BOT delivering either true color supports a third-team read within the 3/3/2 roster', () => {
    const g = factionTable(54, '老金', '六姐', '大美女', '致命香水', '老鬼', '老槍', '貝雷帽', '黑玫瑰');
    const [observer, , , , sender, , other, target] = g.players;
    for (const clue of g.publicClues) clue.confirmed = null;
    g.publicClues[sender.i].confirmed = sender.role;
    const odds = q => g.roleProbs(observer)[q.i].打醬油;
    const initial = odds(target), initialOther = odds(other);
    g.recordDirectedIntel(sender.i, target.i, '藍');
    const first = odds(target);
    g.recordDirectedIntel(sender.i, target.i, '紅');
    assert.ok(initial < first && first < odds(target));
    assert.ok(odds(other) < initialOther);
    assert.equal(g.publicClues[target.i].confirmed, null);
});

test('v54 soy refuses dangerous blind directs without seeing the color and takes the missing fifth after inspection', () => {
    let blind;
    for (const inspected of [false, true]) for (const color of ['紅', '藍', '黑']) {
        const g = factionTable(54, '貝雷帽', '刀鋒', '老金', '致命香水', inspected ? '譯電員' : '大美女', '老鬼', '老槍', '黑玫瑰');
        const sender = g.players[2], soy = g.players[4];
        const sent = D.cards.find(c => c.name === '直達情報' && c.color === color).id;
        const pile = (color, n) => D.cards.filter(c => c.color === color && c.id !== sent).slice(0, n).map(c => c.id);
        soy.intel = [...pile('黑', 2), ...pile('紅', 6), ...pile('藍', inspected ? 4 : 0)];
        sender.hand = [sent];
        beginEffect(g, g.transmitIntel(sender, sent, soy.i));
        assert.equal(g.prompt.seat, soy.i);
        assert.equal(g.transitColor(g.transit, soy.i), inspected ? color : null);
        if (!inspected) {
            const scores = g.prompt.options.map(o => [o.key, o.score]);
            if (blind) assert.deepEqual(scores, blind);
            blind = scores;
        }
        const expected = inspected && color === '藍' ? 'accept' : 'reject';
        assert.equal(g.bot().key, expected);
        choose(g, soy, expected);
        assert.equal(soy.intel.includes(sent), expected === 'accept');
        assert.equal(g.winner, null);
    }
});

test('v54 soy intercepts either rival faction’s winning text and claims a tactical third of either color', () => {
    for (const color of ['紅', '藍']) for (const defend of [false, true]) {
        const g = factionTable(54, '老金', '黑玫瑰', '老鬼', '大美女', '六姐', '致命香水', '老槍', '刀鋒');
        const soy = g.players[4];
        const rival = g.players[color === '紅' ? 1 : 3], sender = g.players[rival.i - 1];
        const used = new Set(), card = f => findCard(f, used, D.cards);
        const sent = card(c => c.delivery === '文本' && c.color === color);
        const intercept = card(c => c.name === '截獲');
        const collector = defend ? rival : soy;
        collector.intel = [card(c => c.color === color), card(c => c.color === color)];
        sender.hand = [sent];
        soy.hand = [intercept];
        beginEffect(g, g.transmitIntel(sender, sent));
        choose(g, rival, 'accept');
        assert.equal(g.prompt.seat, soy.i);
        assert.equal(g.bot().key, 'intercept/' + intercept);
        choose(g, soy, g.bot().key);
        assert.ok(soy.intel.includes(sent));
        if (defend) assert.equal(g.intelCount(rival, color), 2);
        else assert.equal(g.intelCount(soy, color), 3);
        assert.equal(g.winner, null);
    }
});

test('v54 soy 老鬼 holds 鬼手 at the opening and finishes either color on self or a recognized teammate', () => {
    for (const color of ['紅', '藍']) for (const seat of [4, 7]) {
        const g = factionTable(54, '六姐', '老金', '致命香水', '老槍', '老鬼', '貝雷帽', '大美女', '刀鋒');
        const ghost = g.players[4], target = g.players[seat];
        const cards = D.cards.filter(c => c.color === color);
        const sent = cards.find(c => c.name === '直達情報').id;
        ghost.hand = [sent];
        g.turn = ghost.i;
        const option = () => g.buildPlayOptions(ghost).find(o => o.key === 'skill/鬼手');
        assert.equal(option().score, -Infinity);
        target.intel = cards.filter(c => c.id !== sent).slice(0, 2).map(c => c.id);
        assert.ok(option().score > 7);
        beginEffect(g, g.playGhostHand(ghost));
        assert.equal(g.bot().key, String(target.i));
        choose(g, ghost, g.bot().key);
        choose(g, ghost, sent);
        assert.ok(target.intel.includes(sent));
        assert.equal(g.winner, null);
    }
});

test('v54 soy support skills prioritize their recognized teammate and 狙擊 defends both colors and lethal black', () => {
    for (const hero of ['老金', '情報處長', '大美女']) {
        const g = factionTable(54, '老鬼', '老槍', '黑玫瑰', '刀鋒', hero, '六姐', '貝雷帽', '致命香水');
        const [rival, , , , actor, , , partner] = g.players;
        g.turn = actor.i;
        actor.hand = D.cards.filter(c => c.name === '直達情報').slice(0, 7).map(c => c.id);
        if (hero === '老金') beginEffect(g, g.afterInterference(rival, { sender: actor.i, holder: partner.i }, '截獲'));
        if (hero === '情報處長') {
            beginEffect(g, g.runTurn(actor));
            choose(g, actor, 'skill/調度');
        }
        if (hero === '大美女') {
            partner.intel = D.blackMarkers[partner.i].slice(0, 2);
            rival.intel = D.blackMarkers[rival.i].slice(0, 2);
            beginEffect(g, g.playLove(actor));
        }
        assert.equal(g.bot().key, String(partner.i));
        choose(g, actor, g.bot().key);
        if (hero === '老金') assert.equal(partner.hand.length, 8);
        if (hero === '情報處長') {
            choose(g, actor, g.bot().key);
            assert.equal(partner.hand.length, 1);
        }
        if (hero === '大美女') {
            choose(g, actor, g.bot().key);
            assert.equal(g.intelCount(partner, '黑'), 1);
        }
    }
    for (const [seat, color] of [[1, '紅'], [3, '藍'], [7, '黑']]) {
        const g = factionTable(54, '刀鋒', '老槍', '老金', '致命香水', '閃靈', '大美女', '六姐', '老鬼');
        const flash = g.players[4], target = g.players[seat];
        flash.sniperUsesLeft = 1;
        const cards = D.cards.filter(c => c.color === color).slice(0, 3).map(c => c.id);
        target.intel = [cards[0]];
        assert.ok(g.sniperTargetScore(flash, target) < 0);
        target.intel.push(cards[1]);
        beginEffect(g, g.receiveIntel(target, cards[2], g.players[0]));
        assert.equal(g.bot().key, 'skill/狙擊');
        choose(g, flash, g.bot().key);
        while (g.prompt && g.prompt.seat === flash.i) choose(g, flash, g.bot().key);
        assert.equal(g.intelCount(target, color), 2);
        assert.equal(flash.sniperUsesLeft, 0);
        assert.ok(target.alive);
        assert.equal(g.winner, null);
    }
});

test('v56 black-receipt heroes normally claim blind intel, but can pass a winning return or refuse a lethal black', () => {
    const direct = color => D.cards.find(c => c.name === '直達情報' && c.color === color).id;
    for (const hero of ['小馬哥', '怪盜九九', '禮服蒙面人']) {
        let blindScores;
        for (const [color, seen, black, winningPass, expected] of [
            ['紅', false, 0, false, 'accept'], ['藍', false, 0, false, 'accept'], ['黑', false, 0, false, 'accept'],
            ['黑', true, 1, false, 'accept'], ['黑', true, 2, false, 'reject'], ['紅', true, 0, true, 'reject']
        ]) {
            const g = factionTable(56, '六姐', hero, '老金', '老鬼', '情報處長', '老槍', '大美女', '刀鋒');
            const [ally, holder, rival] = g.players, sender = winningPass || black ? ally : rival;
            const id = direct(color);
            sender.hand = [id, 0, 1];
            if (winningPass) ally.intel = D.cards.filter(c => c.color === '紅' && c.id !== id).slice(0, 2).map(c => c.id);
            holder.intel = D.blackMarkers[holder.i].slice(0, black);
            beginEffect(g, g.transmitIntel(sender, id, holder.i));
            assert.equal(g.prompt.seat, holder.i);
            if (seen) {
                g.transit.knownTo.push(holder.i);
                beginEffect(g, g.holderDecide(holder, sender));
            } else {
                const scores = g.prompt.options.map(o => [o.key, o.score]);
                if (blindScores) assert.deepEqual(scores, blindScores);
                blindScores = scores;
            }
            assert.equal(g.bot().key, expected, hero + ' with ' + black + ' black receiving ' + color);
        }
    }
});

test('v56 小馬哥 takes a lethal black to eliminate the last rival and 禮服 values his death draw', () => {
    const g = factionTable(56, '六姐', '小馬哥', '老金', '老鬼', '情報處長', '老槍', '大美女', '刀鋒');
    const [sender, ma, rival] = g.players;
    for (const i of [3, 6]) g.players[i].alive = false;
    const id = D.cards.find(c => c.name === '直達情報' && c.color === '黑').id;
    ma.intel = D.blackMarkers[ma.i].slice(0, 2);
    rival.intel = D.blackMarkers[rival.i].slice(0, 2);
    sender.hand = [id];
    beginEffect(g, g.transmitIntel(sender, id, ma.i));
    g.transit.knownTo.push(ma.i);
    const decision = g.holderDecide(ma, sender).next().value;
    assert.ok(decision.options.find(o => o.key === 'accept').score > decision.options.find(o => o.key === 'reject').score);
    choose(g, ma, 'accept');
    assert.equal(ma.alive, false);
    assert.equal(g.bot().key, String(rival.i));
    choose(g, ma, g.bot().key);
    assert.equal(rival.alive, false);
    assert.equal(g.winner, sender.role);

    const other = factionTable(56, '禮服蒙面人', '老金', '六姐', '刀鋒', '老鬼', '致命香水', '大美女', '情報處長');
    const mask = other.players[0];
    mask.hand = D.cards.slice(0, 8).map(c => c.id);
    mask.intel = D.blackMarkers[mask.i].slice(0, 2);
    assert.ok(other.blackSkillBenefit(mask, mask, mask.role, true) > 0);
    assert.equal(other.blackSkillBenefit(mask, mask, mask.role), 0);
});

test('v56 a black direct is addressed to a trusted black processor and still benefits an intercepting Forger at match point', () => {
    const black = D.cards.find(c => c.name === '直達情報' && c.color === '黑').id;
    const red = D.cards.find(c => c.name === '直達情報' && c.color === '紅').id;
    for (const hero of ['小馬哥', '怪盜九九', '禮服蒙面人', '偽造師', '大美女']) {
        const g = factionTable(56, '六姐', hero, '老金', '老鬼', '情報處長', '譯電員', '老槍', '刀鋒');
        const [sender, target, rival] = g.players;
        if (hero === '偽造師') {
            target.ai = false;
            assert.ok(g.assignHero(target, hero));
        }
        const deck = D.cardsForVersion(56).filter(c => c.id !== black && c.id !== red).map(c => c.id);
        for (const p of g.players.slice(1)) p.hand = deck.splice(0, 3);
        g.pile = deck;
        sender.hand = [black, red];
        const score = () => g.directSendTargetScore(sender, target, black);
        assert.ok(score() > g.directSendTargetScore(sender, rival, black), hero);
        assert.ok(score() > g.directSendTargetScore(sender, target, red), hero);
        const collector = g.players[5];
        collector.intel = D.cards.filter(c => c.color === '紅' && c.id !== red).slice(0, 2).map(c => c.id);
        assert.ok(g.directSendTargetScore(sender, collector, red) > score(), 'a credible winning direct takes priority');
        collector.intel = [];
        beginEffect(g, g.runTurn(sender));
        choose(g, sender, 'send/' + black);
        assert.equal(g.bot().key, String(target.i), hero);
        if (hero === '偽造師') continue;
        const safe = score();
        rival.ai = false;
        g.setActiveHero(rival, '偽造師');
        rival.intel = D.cards.filter(c => c.color === '藍').slice(0, 2).map(c => c.id);
        assert.ok(score() < safe);
        assert.ok(score() < g.directSendTargetScore(sender, target, red));
        target.intel = D.blackMarkers[target.i].slice(0, 2);
        assert.ok(g.blackReceiptValue(sender, target, sender) < 0, 'ordinary third black threatens the ally');
    }
});

test('v56 an intercepted black direct to a teammate settles as black on the rival', () => {
    const g = factionTable(56, '六姐', '禮服蒙面人', '老金', '老鬼', '刀鋒', '大美女', '老槍', '情報處長');
    const [sender, ally, rival] = g.players;
    const black = D.cards.find(c => c.name === '直達情報' && c.color === '黑').id;
    const intercept = D.cards.find(c => c.name === '截獲').id;
    sender.hand = [black];
    rival.hand = [intercept];
    beginEffect(g, g.transmitIntel(sender, black, ally.i));
    choose(g, ally, 'accept');
    choose(g, rival, 'intercept/' + intercept);
    assert.deepEqual(rival.intel, [black]);
    assert.equal(g.intelCount(rival, '黑'), 1);
    assert.deepEqual(ally.intel, []);
});

test('v56 調香 on a full turn-start hand can discard zero, one or two old cards before drawing', () => {
    assert.deepEqual(D.heroesForVersion(55).致命香水.skills, ['攻守兼備']);
    assert.deepEqual(D.heroesForVersion(56).致命香水.skills, ['攻守兼備', '調香']);
    assert.match(D.skillsForVersion(56).調香, /摸牌前.*棄置/);
    for (const count of [0, 1, 2]) {
        const g = factionTable(56, '致命香水'), p = g.players[0];
        const ids = D.cards.slice(0, 11).map(c => c.id), old = ids.slice(0, 8), draws = ids.slice(8);
        p.hand = [...old];
        g.pile = [...draws].reverse();
        beginEffect(g, g.runTurn(p));
        assert.equal(g.phase, '摸牌');
        assert.match(g.prompt.text, /【調香】.*至多 2 張/);
        assert.deepEqual(g.view(1).options, []);
        assert.equal(g.move(p.i, { key: 'discard/' + draws[0] }), false);
        for (let i = 0; i < count; i++) {
            assert.equal(g.pile.at(-1), draws[0]);
            choose(g, p, 'discard/' + old[i]);
        }
        if (count < 2) choose(g, p, 'pass');
        assert.equal(g.phase, '佈局');
        assert.deepEqual(p.hand, [...old.slice(count), ...draws.slice(0, count)]);
        assert.deepEqual(g.discard, old.slice(0, count));
        assert.equal(g.events.filter(e => e.kind === 'draw').at(-1).count, count);
    }
});

test('v56 調香 covers successful interference, private allied probes, 死亡贈牌 and a refill to eight', () => {
    const g = factionTable(56, '老金', '致命香水', '禮服蒙面人'), [jin, p, mask] = g.players;
    const ids = D.cards.slice(0, 25).map(c => c.id);
    p.hand = ids.slice(0, 8);
    g.pile = ids.slice(8);
    beginEffect(g, g.afterInterference(p, { sender: mask.i }, '截獲'));
    assert.match(g.prompt.text, /【調香】.*至多 2 張/);
    choose(g, p, 'discard/' + p.hand[0]);
    choose(g, p, 'pass');
    assert.equal(p.hand.at(-1), ids[24]);
    const logStart = g.events.length;
    const probe = D.cards.find(c => c.name === '試探').id;
    beginEffect(g, g.resolveProbe(jin, probe, p));
    assert.match(g.prompt.text, /【調香】.*至多 1 張/);
    choose(g, p, 'discard/' + p.hand[0]);
    assert.equal(p.hand.at(-1), ids[23]);
    assert.ok(g.events.slice(logStart).every(e => e.skill !== '調香' && e.kind !== 'draw' && e.card == null));
    assert.equal(p.probeResults.get(jin.i).role, p.role);
    beginEffect(g, g.grantDraw(mask, '英雄', true));
    assert.ok(g.prompt.options.some(o => o.key === String(p.i)), 'a full perfume hand can receive 英雄');
    choose(g, mask, p.i);
    assert.match(g.prompt.text, /【調香】.*至多 3 張/);
    choose(g, p, 'pass');
    p.hand = p.hand.slice(0, 6);
    const old = [...p.hand], top = g.pile.slice(-4).reverse();
    g.turn = jin.i;
    g.turnNo++;
    beginEffect(g, g.triggerQizu(jin, '干擾'));
    choose(g, jin, p.i);
    for (const id of old.slice(0, 2)) choose(g, p, 'discard/' + id);
    assert.deepEqual(p.hand, [...old.slice(2), ...top]);
});

test('v56 the perfume BOT opens blocked draw slots with expendable cards and keeps its final contest card', () => {
    const g = factionTable(56, '致命香水'), p = g.players[0];
    const intercept = D.cards.find(c => c.name === '截獲').id;
    const filler = D.cards.filter(c => c.name === '直達情報').slice(0, 7).map(c => c.id);
    p.hand = [intercept, ...filler];
    beginEffect(g, g.drawCards(p, 2));
    for (let i = 0; i < 2; i++) {
        const key = g.bot().key;
        assert.ok(filler.some(id => key === 'discard/' + id));
        choose(g, p, key);
    }
    assert.equal(p.hand.length, 8);
    assert.ok(p.hand.includes(intercept));
    p.hand = [intercept];
    beginEffect(g, g.drawCards(p, 2));
    assert.equal(g.bot().key, 'pass');
    choose(g, p, 'pass');
    assert.equal(p.hand.length, 3);
});

test('v57 red and blue aim 英雄本色, black 密令 and 血染玫瑰 at a rival over a known soy seat with two black', () => {
    const black = D.cards.find(c => c.name === '直達情報' && c.color === '黑').id;
    for (const version of [56, 57]) for (const hero of ['小馬哥', '刀鋒', '黑玫瑰']) for (const blue of [false, true]) {
        const g = factionTable(version, '六姐', blue ? '老金' : hero, blue ? hero : '老金', '老鬼', '大美女', '老槍', '致命香水', '情報處長');
        const actor = g.players[blue ? 2 : 1], rival = g.players[blue ? 1 : 2], soy = g.players[4];
        actor.hand = [black];
        rival.intel = [D.cards.find(c => c.color === D.campColors[rival.role]).id];
        const benefit = g.blackSkillBenefit(actor, actor, actor.role);
        soy.intel = D.blackMarkers[soy.i].slice(0, 2);
        if (version === 57) {
            assert.equal(g.blackReceiptValue(actor, soy, actor), 0);
            assert.ok(g.attackTargetScore(actor, soy) <= 0);
            assert.equal(g.blackSkillBenefit(actor, actor, actor.role), benefit);
        }
        // 血染玫瑰 already requires a credible red or blue threat in v56.
        const target = version === 56 && hero !== '黑玫瑰' ? soy : rival;
        if (hero === '小馬哥') {
            beginEffect(g, g.placeBlackIntel(actor, '英雄本色'));
        } else {
            beginEffect(g, g.runTurn(actor));
            choose(g, actor, hero === '刀鋒' ? 'send/' + black : 'skill/血染玫瑰');
        }
        assert.equal(g.bot().key, String(target.i), hero + ' v' + version + ' ' + actor.role);
        if (hero === '刀鋒') {
            choose(g, actor, g.bot().key);
            assert.equal(g.bot().key, 'seal');
        }
    }
});

test('v57 black attacks use inferred rival odds and do not count soy collection as a threat', () => {
    const g = factionTable(57, '六姐', '小馬哥', '老金', '老鬼', '情報處長', '老槍', '致命香水', '刀鋒');
    const [, ma, hiddenRival, knownRival, hiddenSoy] = g.players;
    for (const i of [2, 4, 7]) g.publicClues[i].confirmed = null;
    for (const p of [hiddenRival, hiddenSoy, knownRival]) p.intel = D.blackMarkers[p.i].slice(0, 1);
    const odds = g.roleProbs(ma)[hiddenRival.i];
    assert.ok(odds.軍情處 > 0 && odds.軍情處 < odds.打醬油);
    assert.equal(g.attackTargetScore(ma, hiddenRival), g.attackTargetScore(ma, hiddenSoy));
    assert.ok(g.attackTargetScore(ma, hiddenRival) <= 0);
    assert.ok(g.blackReceiptValue(ma, hiddenRival, ma) > 0);
    assert.ok(g.blackReceiptValue(ma, hiddenRival, ma) < g.blackReceiptValue(ma, knownRival, ma));
    beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
    assert.equal(g.bot().key, String(knownRival.i));

    const table = factionTable(57, '六姐', '小馬哥', '老金', '老鬼', '情報處長', '老槍', '致命香水', '刀鋒');
    const [, shooter, , , collector] = table.players;
    for (const i of [0, 2, 3, 4]) table.publicClues[i].confirmed = null;
    collector.intel = [D.cards.find(c => c.color === '紅').id];
    assert.ok(table.attackTargetScore(shooter, collector) > 0);
    beginEffect(table, table.placeBlackIntel(shooter, '英雄本色'));
    assert.equal(table.prompt.options.find(o => o.key === String(collector.i)).score, 0);
});

test('v57 小馬哥 can pass when the only tempting target was privately probed as soy', () => {
    const g = factionTable(57, '六姐', '小馬哥', '老金', '老鬼', '大美女', '老槍', '致命香水', '情報處長');
    const [, ma, , , soy] = g.players;
    for (const clue of g.publicClues) clue.confirmed = null;
    ma.probeResults.set(soy.i, { role: '打醬油' });
    ma.intel = D.blackMarkers[ma.i].slice(0, 1);
    soy.intel = D.blackMarkers[soy.i].slice(0, 2);
    soy.hand = D.cards.slice(0, 5).map(c => c.id);
    assert.equal(g.blackReceiptValue(ma, soy, ma), 0);
    beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
    assert.equal(g.bot().key, 'pass');
    choose(g, ma, 'pass');
    assert.equal(g.intelCount(soy, '黑'), 2);
});

test('v57 a soy 小馬哥 still defends against either color and supports the other soy BOT', () => {
    for (const i of [1, 2]) {
        const g = factionTable(57, '六姐', '老金', '老鬼', '情報處長', '小馬哥', '老槍', '致命香水', '禮服蒙面人');
        const ma = g.players[4], partner = g.players[7], target = g.players[i];
        target.intel = D.cards.filter(c => c.color === D.campColors[target.role]).slice(0, 2).map(c => c.id);
        const black = D.cards.find(c => c.name === '直達情報' && c.color === '黑').id;
        ma.hand = [black];
        g.pile = D.cards.filter(c => c.id !== black && !target.intel.includes(c.id)).slice(0, 8).map(c => c.id);
        assert.ok(g.directSendTargetScore(ma, partner, black) > g.directSendTargetScore(ma, g.players[3], black));
        partner.intel = D.blackMarkers[partner.i].slice(0, 2);
        beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
        assert.equal(g.bot().key, String(target.i));
    }
});

test('v58 調包 prices an off-route rival who can intercept the replacement for a win', () => {
    for (const version of [57, 58]) {
        const g = factionTable(version, '刀鋒', '大美女', '致命香水', '老鬼', '小馬哥', '情報處長', '老金', '六姐');
        const [blade, ally, perfume, rival, sender] = g.players;
        const black = findCard(c => c.color === '黑' && c.delivery === '文本', new Set(), D.cards);
        const blue = findCard(c => c.color === '藍' && c.name === '調包', new Set(), D.cards);
        const red = findCard(c => c.color === '紅' && c.name === '調包', new Set(), D.cards);
        const tr = { sender: sender.i, holder: ally.i, cardId: black, delivery: '文本', faceUp: true, knownTo: [] };
        ally.intel = D.blackMarkers[ally.i].slice(0, 1);
        perfume.intel = [3, 4];
        blade.hand = [blue, red];
        const safe = g.swapValue(blade, tr, blue);
        assert.ok(safe > 0);
        perfume.hand = [12, 13, 14];
        const exposed = g.swapValue(blade, tr, blue);
        assert.equal(exposed < 0, version === 58);
        assert.ok(g.swapValue(blade, tr, red) > 0, 'another color still helps');
        perfume.hand = [26, 27, 28];
        assert.equal(g.swapValue(blade, tr, blue), exposed, 'the contents of a rival hand remain private');
        if (version === 57) continue;
        assert.equal(g.swapValue(blade, { ...tr, sender: perfume.i }, blue), safe, 'the sender cannot intercept');
        rival.intel = [5, 21];
        rival.hand = [15, 16];
        assert.ok(g.swapValue(blade, tr, blue) < exposed, 'both eligible rivals count');
        perfume.alive = rival.alive = false;
        assert.equal(g.swapValue(blade, tr, blue), safe);
    }
});

test('v58 respects a two-black ally accepting a blind direct but can still rescue a forced or known lethal receipt', () => {
    let swappedScore;
    for (const version of [57, 58]) for (const mode of ['blind', 'seen', 'forced', 'swapped']) {
        const g = factionTable(version, '大美女', '刀鋒', '黑玫瑰', '六姐', '小馬哥', '情報處長', '老金', '致命香水');
        const [beauty, blade, , , , chief] = g.players;
        for (const i of [2, 3, 4, 5, 7]) g.publicClues[i].confirmed = null;
        beauty.intel = [1, 7, 8];
        blade.intel = [9];
        blade.hand = [29];
        chief.hand = [mode === 'seen' ? 6 : 0, 18, 19];
        if (mode === 'forced') g.lockedSeats.add(beauty.i);
        beginEffect(g, g.transmitIntel(chief, chief.hand[0], beauty.i));
        if (mode !== 'forced') choose(g, beauty, 'accept');
        assert.equal(g.prompt.seat, blade.i);
        const tr = g.transit;
        if (mode === 'seen') tr.knownTo.push(blade.i);
        if (mode === 'swapped') {
            tr.cardId = 58;
            tr.swappedBy = 2;
            tr.knownTo = [2];
            delete tr.choiceEvidence;
        }
        if (mode === 'seen' || mode === 'swapped') {
            const opts = g.responseOptions(blade, [{ actor: beauty, label: '收件' }], tr);
            const score = opts.find(o => o.key === 'intercept/29').score;
            if (mode === 'seen') assert.ok(score > 0);
            else if (version === 57) swappedScore = score;
            else assert.equal(score, swappedScore, 'the voluntary claim applied to the original card only');
        } else {
            assert.equal(g.bot().key, version === 58 && mode === 'blind' ? 'pass' : 'intercept/29');
        }
    }
});

test('v58 調度 saves the last direct that can finish a teammate, including when giving to a different ally', () => {
    for (const version of [57, 58]) for (const count of [1, 2]) {
        const g = factionTable(version, '六姐', '情報處長', '黑玫瑰', '老鬼', '大美女', '老槍', '老金', '致命香水');
        const [recipient, chief, , , , collector] = g.players;
        const directs = D.cards.filter(c => c.color === '紅' && c.name === '直達情報').slice(0, count).map(c => c.id);
        chief.hand = [...directs, 7];
        collector.intel = [18, 19];
        g.pile = [22, 23, 24, 25];
        beginEffect(g, g.runTurn(chief));
        choose(g, chief, 'skill/調度');
        choose(g, chief, recipient.i);
        const gift = g.bot().key;
        assert.equal(directs.includes(Number(gift)), version === 57 || count === 2);
        choose(g, chief, gift);
        if (version === 58) {
            const send = g.bot().key;
            assert.ok(directs.some(id => send === 'send/' + id));
            choose(g, chief, send);
            assert.equal(g.bot().key, String(collector.i));
        }
    }
});

test('v58 two-black 九九 can decline a risky direct and a defensive self-swap no longer lures it to a rival finish', () => {
    for (const version of [57, 58]) for (const winningSwap of [false, true]) {
        const g = factionTable(version, '六姐', '怪盜九九', '黑玫瑰', '大美女', '老鬼', '老槍', '禮服蒙面人', '情報處長');
        const [, thief, rose, , ghost] = g.players;
        rose.intel = [3, 4, 7];
        thief.intel = [0, 1, ...D.blackMarkers[thief.i].slice(0, 2)];
        ghost.intel = [2, 5, 21, 22, 9];
        thief.hand = [51, winningSwap ? 46 : 52, 18, 19, 20, 23];
        ghost.hand = [14, 63, 64];
        rose.hand = [6];
        beginEffect(g, g.transmitIntel(rose, 6, thief.i));
        assert.equal(g.transitColor(g.transit, thief.i), null);
        assert.equal(g.bot().key, version === 58 && !winningSwap ? 'reject' : 'accept');
        // Recreate the same second decision even if the first decision has changed.
        choose(g, thief, 'accept');
        if (winningSwap) {
            assert.equal(g.bot().key, 'swap/46');
            continue;
        }
        choose(g, thief, 'swap/51');
        assert.equal(g.transitColor(g.transit, ghost.i), null);
        assert.equal(g.bot().key, version === 58 ? 'pass' : 'lure/14/' + thief.i);
        choose(g, ghost, g.bot().key);
        assert.equal(g.winner, version === 58 ? null : rose.role);
        assert.equal(g.intelCount(rose, '藍'), version === 58 ? 2 : 3);
    }
});

test('v59 小馬哥 draws once on each black send and once again if the returned black leads to a placement', () => {
    for (const version of [58, 59]) for (const skill of [true, false]) {
        const g = factionTable(version, '小馬哥', '大美女', '刀鋒');
        const [ma, ally, rival] = g.players;
        ma.hand = [11];
        g.pile = [0, 1, 2];
        beginEffect(g, g.transmitIntel(ma, 11, ally.i));
        assert.deepEqual(ma.hand, version === 59 ? [2] : []);
        choose(g, ally, 'reject');
        assert.match(g.prompt.text, /英雄本色/);
        assert.deepEqual(ma.intel, [11]);
        choose(g, ma, skill ? rival.i : 'pass');
        assert.deepEqual(rival.intel, skill ? [D.blackMarkers[rival.i][0]] : []);
        assert.deepEqual(ma.hand, version === 59 ? (skill ? [2, 1] : [2]) : []);
        assert.equal(g.events.filter(e => e.kind === 'draw' && e.seat === ma.i).length, version === 59 ? 1 + Number(skill) : 0);
    }
    for (const color of ['黑', '紅', '藍']) for (const delivery of ['直達', '密電', '文本']) {
        const g = factionTable(59, '小馬哥', '大美女');
        const [ma, ally] = g.players;
        const id = D.cards.find(c => c.color === color && c.delivery === delivery).id;
        ma.hand = [id];
        g.pile = [9];
        beginEffect(g, g.transmitIntel(ma, id, delivery === '直達' ? ally.i : null));
        assert.deepEqual(ma.hand, color === '黑' ? [9] : [], color + delivery);
        choose(g, ally, 'accept');
        assert.deepEqual(ally.intel, [id]);
        assert.deepEqual(ma.hand, color === '黑' ? [9] : []);
    }
});

test('v59 and v83 英雄本色 can still place black with a full hand or after death without drawing', () => {
    for (const version of [59, 83]) for (const lethal of [false, true]) {
        const g = factionTable(version, '小馬哥', '大美女', '刀鋒');
        const [ma, , rival] = g.players;
        ma.hand = [0, 1, 2, 3, 4, 5, 6, 7];
        if (lethal) ma.intel = [9, 10];
        g.pile = [8];
        beginEffect(g, g.receiveIntel(ma, 11, rival));
        assert.equal(ma.alive, !lethal);
        choose(g, ma, rival.i);
        assert.deepEqual(rival.intel, [D.blackMarkers[rival.i][0]]);
        assert.equal(ma.hand.length, lethal ? 0 : 8);
        assert.deepEqual(g.pile, [8]);
        if (lethal) assert.ok(!g.events.some(e => e.seat === ma.i && e.kind === 'draw'));
    }
});

test('v59 血染玫瑰 costs no card, offers one placement before drawing and spends exactly three charges', () => {
    const g = factionTable(59, '黑玫瑰', '大美女', '小馬哥', '閃靈');
    const [rose, , ma, sniper, soy] = g.players;
    g.pile = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    ma.intel = D.blackMarkers[ma.i].slice(0, 2);
    soy.intel = D.blackMarkers[soy.i].slice(0, 2);
    assert.equal(rose.roseUsesLeft, 3);
    beginEffect(g, g.runTurn(rose));
    assert.equal(g.phase, '摸牌');
    assert.equal(rose.hand.length, 0);
    assert.equal(g.bot().key, String(ma.i));
    assert.ok(g.prompt.options.some(o => o.target === rose.i));
    choose(g, rose, 'pass');
    assert.equal(rose.roseUsesLeft, 3);
    assert.equal(rose.concealed, true);
    assert.deepEqual(rose.hand, [9, 8]);
    const targets = [ma, sniper, rose];
    for (const [i, target] of targets.entries()) {
        const before = rose.hand.slice(), pile = g.pile.slice();
        beginEffect(g, g.runTurn(rose));
        assert.match(g.prompt.text, /血染玫瑰/);
        assert.deepEqual(g.pile, pile);
        choose(g, rose, target.i);
        assert.equal(rose.roseUsesLeft, 2 - i);
        assert.equal(rose.concealed, false);
        assert.equal(g.phase, '佈局');
        assert.ok(!g.prompt.options.some(o => o.key === 'skill/血染玫瑰'));
        assert.deepEqual(rose.hand, [...before, pile.pop(), pile.pop()]);
        assert.deepEqual(g.pile, pile);
        assert.equal(g.firstRoseIntel(target), D.roseMarkers[target.i][0]);
        assert.equal(g.events.filter(e => e.skill === '血染玫瑰' && e.placing).length, i + 1);
    }
    assert.equal(ma.alive, false);
    assert.equal(sniper.sniperUsesLeft, 2);
    assert.ok(!g.events.some(e => e.skill === '英雄本色'));
    assert.deepEqual(g.discard, []);
    beginEffect(g, g.runTurn(rose));
    assert.equal(g.phase, '佈局');
    assert.equal(rose.roseUsesLeft, 0);
    const old = factionTable(58, '黑玫瑰');
    beginEffect(old, old.runTurn(old.players[0]));
    assert.equal(old.players[0].roseUsesLeft, 2);
    assert.ok(old.prompt.options.some(o => o.key === 'skill/血染玫瑰'));
});

test('v59 rose markers keep their removal rules, skip ordinary triggers and stay out of the discard pile', () => {
    for (const hero of ['小馬哥', '怪盜九九', '禮服蒙面人']) {
        const g = factionTable(59, '黑玫瑰', hero, '大美女', '閃靈');
        const [rose, recipient] = g.players;
        const [a, b] = D.roseMarkers[recipient.i];
        beginEffect(g, g.receiveIntel(recipient, a, rose));
        beginEffect(g, g.receiveIntel(recipient, b, rose));
        assert.deepEqual(recipient.intel, [a, b]);
        assert.equal(g.canRemoveIntel(a, '狙擊', recipient), false);
        assert.ok(g.removeIntelCard(recipient, a, true, '愛情'));
        g.turn = recipient.i;
        g.phase = '摸牌';
        g.burnAtTurnStart(recipient);
        assert.deepEqual(recipient.intel, [b]);
        g.burnAtTurnStart(recipient);
        assert.deepEqual(recipient.intel, []);
        assert.deepEqual(g.discard, []);
        assert.equal(g.events.some(e => e.kind === 'draw'), false);
    }
});

test('v59 六姐 probes with 退回 or 試探, giving an ally two cards or making a rival choose two discards', () => {
    const g = factionTable(59, '六姐', '大美女', '刀鋒', '老金', '情報處長');
    const [six, ally, rival, other, listener] = g.players;
    assert.deepEqual(g.heroes.六姐.skills, ['拷問']);
    assert.deepEqual(D.heroesForVersion(58).六姐.skills, ['拷問', '探底']);
    assert.ok(D.skillsForVersion(58).探底 && !D.skillsForVersion(59).探底);
    g.publicClues[ally.i].confirmed = null;
    six.hand = [18, 63];
    rival.hand = [0, 5, 6];
    other.hand = [7];
    g.pile = [8, 9, 1, 2, 3, 4];
    beginEffect(g, g.runTurn(six));
    assert.ok(!g.prompt.options.some(o => o.key.startsWith('use/探底/')));
    assert.match(g.prompt.options.find(o => o.key === 'use/試探/18').label, /拷問.*退回.*試探/);
    choose(g, six, 'use/試探/18');
    choose(g, six, 'cancel');
    assert.ok(six.hand.includes(18));
    choose(g, six, 'use/試探/18');
    choose(g, six, ally.i);
    assert.deepEqual(ally.hand, [2, 1]);
    assert.deepEqual(six.hand, [63, 4, 3]);
    assert.equal(g.view(six.i).players[ally.i].probeResult.role, ally.role);
    assert.equal(g.view(other.i).players[ally.i].probeResult, undefined);
    assert.equal(g.view(other.i).events.find(e => e.as === '試探').card, undefined);
    assert.equal(g.view(six.i).events.find(e => e.as === '試探').effect, D.skillsForVersion(59).拷問);
    assert.deepEqual(listener.hand, [9]);
    choose(g, six, 'use/試探/63');
    choose(g, six, rival.i);
    assert.match(g.prompt.text, /拷問.*第 1 \/ 2 張/);
    choose(g, rival, 6);
    assert.match(g.prompt.text, /拷問.*第 2 \/ 2 張/);
    assert.deepEqual(g.prompt.options.map(o => o.card), [0, 5]);
    assert.equal(g.events.filter(e => e.kind === 'probe').length, 1);
    choose(g, rival, 0);
    assert.deepEqual(rival.hand, [5]);
    assert.deepEqual(six.hand, [4, 3]);
    assert.deepEqual(g.pile, [8]);
    assert.deepEqual(g.discard, [18, 6, 0, 63]);
    assert.equal(six.usedTurn.試探, 2);
    const results = seat => g.view(seat).events.filter(e => e.kind === 'probe').map(e => e.text);
    assert.match(results(six.i)[0], /摸了 2 張牌/);
    assert.match(results(six.i)[1], /棄置了 2 張手牌/);
    assert.doesNotMatch(results(other.i).join(''), /摸了|棄置了|查明/);
    assert.equal(six.probeResults.get(rival.i).history.length, 1);
    assert.equal(g.events.filter(e => e.skill === '隔牆有耳').length, 1);
    assert.equal(g.events.filter(e => e.skill === '拷問').length, 0);
});

test('v59 拷問 respects hand limits, reveals even empty targets privately, and does not change other players’ probes', () => {
    for (const size of [0, 1, 7, 8]) {
        const g = factionTable(59, '六姐', '大美女', '刀鋒', '老金');
        const [six, ally, rival] = g.players;
        const target = size > 1 ? ally : rival;
        g.publicClues[target.i].confirmed = null;
        target.hand = Array.from({ length: size }, (_, i) => i);
        six.hand = [18];
        g.pile = [8, 9];
        beginEffect(g, g.useFunctionCard(six, 18, g.resolveProbe(six, 18, target)));
        if (size === 1) choose(g, rival, 0);
        assert.ok(!g.prompt);
        assert.equal(six.probeResults.get(target.i).role, target.role);
        assert.equal(g.publicClues[target.i].confirmed, null);
        assert.deepEqual(six.hand, []);
        assert.equal(target.hand.length, target === ally ? 8 : 0);
        assert.equal(g.pile.length, size === 7 ? 1 : 2);
        assert.equal(g.discard.length, size === 1 ? 2 : 1);
    }
    const g = factionTable(59, '六姐', '大美女', '刀鋒');
    const [six, ally, rival] = g.players;
    ally.hand = [18, 63, 64];
    g.turn = ally.i;
    g.pile = [2, 3];
    assert.ok(!g.buildPlayOptions(ally).some(o => o.key === 'use/試探/18'));
    beginEffect(g, g.useFunctionCard(ally, 63, g.resolveProbe(ally, 63, six)));
    assert.deepEqual(six.hand, [3]);
    rival.hand = [0, 1];
    beginEffect(g, g.useFunctionCard(ally, 64, g.resolveProbe(ally, 64, rival)));
    choose(g, rival, 0);
    assert.deepEqual(rival.hand, [1]);
    assert.ok(!g.prompt);
});

test('v59 拷問 resolves 城府 first, offers one two-card 調香, and treats the two soy seats as allies', () => {
    const g = factionTable(59, '六姐', '致命香水', '老鬼', '刀鋒', '大美女', '老金', '老槍', '黑玫瑰');
    const [six, perfume, ghost] = g.players;
    six.hand = [18, 63];
    g.pile = [5, 6, 7, 8];
    perfume.hand = [0, 1];
    beginEffect(g, g.useFunctionCard(six, 18, g.resolveProbe(six, 18, perfume)));
    assert.match(g.prompt.text, /調香.*至多 2 張/);
    choose(g, perfume, 'discard/1');
    choose(g, perfume, 'discard/0');
    assert.deepEqual(perfume.hand, [8, 7]);
    beginEffect(g, g.useFunctionCard(six, 63, g.resolveProbe(six, 63, ghost)));
    assert.deepEqual(ghost.hand, [6, 5]);
    choose(g, ghost, 5);
    choose(g, ghost, 6);
    assert.deepEqual(ghost.hand, []);
    assert.deepEqual(six.hand, []);
    assert.ok(!g.prompt);

    const table = factionTable(59, '老金', '刀鋒', '老槍', '致命香水', '六姐', '老鬼', '黑玫瑰', '大美女');
    const actor = table.players[4], friend = table.players[7], rival = table.players[1];
    table.pile = [4, 5];
    actor.hand = [18, 63];
    rival.hand = [0];
    const single = table.factionProbeValue(actor, actor, rival);
    rival.hand.push(1);
    assert.ok(table.factionProbeValue(actor, actor, rival) > single);
    beginEffect(table, table.useFunctionCard(actor, 63, table.resolveProbe(actor, 63, friend)));
    assert.deepEqual(friend.hand, [5, 4]);
    beginEffect(table, table.useFunctionCard(actor, 18, table.resolveProbe(actor, 18, rival)));
    choose(table, rival, table.bot().key);
    choose(table, rival, table.bot().key);
    assert.deepEqual(rival.hand, []);
    assert.deepEqual(actor.hand, []);
});

test('v60 小馬哥 only draws for a successful 英雄本色 placement, including after his own black returns', () => {
    for (const delivery of ['直達', '密電', '文本']) {
        const g = factionTable(60, '小馬哥', '大美女');
        const [ma, ally] = g.players;
        const id = D.cards.find(c => c.delivery === delivery && c.color === '黑').id;
        ma.hand = [id];
        g.pile = [0];
        beginEffect(g, g.transmitIntel(ma, id, delivery === '直達' ? ally.i : null));
        assert.deepEqual(ma.hand, []);
        choose(g, ally, 'accept');
        assert.deepEqual(ally.intel, [id]);
        assert.deepEqual(g.pile, [0]);
        assert.ok(!g.events.some(e => e.skill === '英雄本色'));
    }
    for (const activate of [false, true]) {
        const g = factionTable(60, '小馬哥', '大美女', '刀鋒');
        const [ma, ally, rival] = g.players;
        ma.hand = [11];
        g.pile = [0, 1];
        beginEffect(g, g.transmitIntel(ma, 11, ally.i));
        choose(g, ally, 'reject');
        assert.deepEqual(ma.hand, []);
        choose(g, ma, activate ? rival.i : 'pass');
        assert.deepEqual(ma.hand, activate ? [1] : []);
        assert.equal(rival.intel.length, Number(activate));
        beginEffect(g, g.receiveIntel(ma, 10, rival));
        choose(g, ma, rival.i);
        assert.deepEqual(ma.hand, activate ? [1, 0] : [1]);
        assert.equal(rival.intel.length, Number(activate) + 1);
    }
});

test('v60 拷問 draws after both discards, shares the bonus across 試探 and 退回 and refreshes next turn', () => {
    const g = factionTable(60, '六姐', '大美女', '刀鋒', '老金', '情報處長');
    const [six, ally, rival, , listener] = g.players;
    six.hand = [18, 63, 64];
    rival.hand = [12, 13, 14];
    g.pile = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
    beginEffect(g, g.runTurn(six));
    choose(g, six, 'use/試探/18');
    choose(g, six, 'cancel');
    assert.ok(g.canDrawForInterrogation(six));
    choose(g, six, 'use/試探/63');
    choose(g, six, rival.i);
    choose(g, rival, 13);
    assert.deepEqual(six.hand, [18, 64, 0, 1]);
    assert.equal(g.view(six.i).players[six.i].usedTurnSkill, undefined);
    choose(g, rival, 12);
    assert.deepEqual(rival.hand, [14]);
    assert.deepEqual(six.hand, [18, 64, 0, 1, 2]);
    assert.deepEqual(listener.hand, [3]);
    assert.equal(g.view(six.i).players[six.i].usedTurnSkill, '拷問');
    assert.deepEqual(g.events.filter(e => e.kind === 'probe' || e.skill).map(e => e.skill || e.kind),
        ['probe', '拷問', '隔牆有耳']);
    choose(g, six, 'use/試探/18');
    choose(g, six, ally.i);
    assert.deepEqual(ally.hand, [4, 5]);
    assert.deepEqual(six.hand, [64, 0, 1, 2]);
    assert.equal(g.events.filter(e => e.skill === '拷問').length, 1);
    beginEffect(g, g.runTurn(six));
    assert.equal(g.view(six.i).players[six.i].usedTurnSkill, undefined);
    choose(g, six, 'use/試探/64');
    choose(g, six, ally.i);
    assert.deepEqual(ally.hand, [4, 5, 8, 9]);
    assert.deepEqual(six.hand, [0, 1, 2, 6, 7, 10]);
    assert.deepEqual(listener.hand, [3, 11]);
    assert.equal(g.events.filter(e => e.skill === '拷問').length, 2);
});

test('v60 拷問 rewards a completed private check even when no cards can move, only on 六姐’s own turn', () => {
    for (const ownTurn of [false, true]) for (const sameCamp of [false, true]) {
        const g = factionTable(60, '六姐', '大美女', '刀鋒', '老金');
        const [six, ally, rival] = g.players, target = sameCamp ? ally : rival;
        g.turn = ownTurn ? six.i : ally.i;
        g.turnNo = 10;
        six.hand = [18, 63, 0, 1, 2, 3, 4, 5];
        ally.hand = [10, 11, 12, 13, 14, 15, 16, 17];
        g.pile = [7, 6];
        const before = g.factionProbeValue(six, six, target);
        beginEffect(g, g.useFunctionCard(six, 18, g.resolveProbe(six, 18, target)));
        assert.equal(six.probeResults.get(target.i).role, target.role);
        assert.equal(six.hand.length, ownTurn ? 8 : 7);
        assert.equal(before > g.factionProbeValue(six, six, target), ownTurn);
        beginEffect(g, g.useFunctionCard(six, 63, g.resolveProbe(six, 63, target)));
        assert.equal(six.probeResults.get(target.i).history.length, 2);
        assert.deepEqual(g.pile, ownTurn ? [7] : [7, 6]);
    }
});

test('英雄本色 draws only on placement, subject to available space and the recorded version', () => {
    for (const [version, count] of [[61, 2], [62, 2], [63, 3], [82, 3], [83, 1]]) for (const held of [0, 6, 7, 8]) {
        const g = factionTable(version, '小馬哥', '大美女', '刀鋒');
        const [ma, ally, rival] = g.players;
        ma.hand = Array.from({ length: held }, (_, i) => i);
        g.pile = [12, 13, 14, 15];
        const original = ma.hand.slice();
        if (!held) {
            ma.hand.push(11);
            beginEffect(g, g.transmitIntel(ma, 11, ally.i));
            assert.deepEqual(ma.hand, []);
            choose(g, ally, 'reject');
        } else beginEffect(g, g.receiveIntel(ma, 11, rival));
        assert.deepEqual(ma.hand, original);
        assert.equal(g.heroicDrawCount, count);
        assert.match(g.prompt.text, new RegExp('英雄本色.*摸' + ['', '一', '兩', '三'][count] + '張牌'));
        assert.ok(!g.prompt.options.some(o => o.target === ma.i));
        choose(g, ma, rival.i);
        const drawn = [15, 14, 13].slice(0, count);
        assert.deepEqual(ma.hand, [...original, ...drawn].slice(0, 8));
        assert.equal(rival.intel.length, 1);
        const after = ma.hand.slice();
        beginEffect(g, g.receiveIntel(ma, 10, rival));
        choose(g, ma, 'pass');
        assert.deepEqual(ma.hand, after);
        if (version === 83) {
            g.burnAtTurnStart(ma);
            assert.deepEqual(ma.intel, [10]);
        }
    }
});

test('v61 探底 plays 試探 as 退回 with the regular route and no probe triggers', () => {
    for (const delivery of ['密電', '文本', '直達']) {
        const g = factionTable(61, '大美女', '六姐', '情報處長');
        const [sender, six, chief] = g.players;
        const id = D.cards.find(c => c.delivery === delivery && c.id !== 63 && c.id !== 18).id;
        sender.hand = [id];
        six.hand = [18, 63];
        beginEffect(g, g.transmitIntel(sender, id, delivery === '直達' ? six.i : null));
        const options = g.view(six.i).options;
        const back = options.find(o => o.key === 'tuihui/18');
        const converted = options.find(o => o.key === 'tuihui/63');
        if (delivery === '直達') {
            assert.ok(!back && !converted);
            continue;
        }
        assert.match(converted.label, /探底.*試探.*退回/);
        assert.deepEqual(converted.preview, back.preview);
        assert.equal(converted.preview.dir, -1);
        choose(g, six, converted.key);
        assert.deepEqual(sender.intel, [id]);
        assert.deepEqual(six.hand, [18]);
        assert.deepEqual(g.discard, [63]);
        assert.equal(g.events.find(e => e.kind === 'card' && e.card === 63).as, '退回');
        assert.equal(six.probeResults.size, 0);
        assert.deepEqual(chief.hand, []);
        assert.equal(g.events.some(e => e.kind === 'probe' || e.skill === '拷問'), false);
    }
    for (const [version, hero] of [[60, '六姐'], [61, '刀鋒']]) {
        const g = factionTable(version, '大美女', hero);
        const [sender, holder] = g.players;
        sender.hand = [12];
        holder.hand = [63];
        beginEffect(g, g.transmitIntel(sender, 12));
        assert.ok(!g.prompt.options.some(o => o.key === 'tuihui/63'));
    }
});

test('v61 六姐 probes normally with either card, then may take two from that target after their discard', () => {
    const g = factionTable(61, '六姐', '大美女', '刀鋒', '老金', '情報處長');
    const [six, ally, rival, other, chief] = g.players;
    assert.deepEqual(g.heroes.六姐.skills, ['探底', '拷問']);
    assert.deepEqual(D.heroesForVersion(60).六姐.skills, ['拷問']);
    for (const q of [ally, rival]) g.publicClues[q.i].confirmed = null;
    six.hand = [18, 63, 19];
    rival.hand = [12, 13, 14, 15, 16];
    other.hand = [10, 11];
    g.pile = [0, 1, 2, 3, 4, 5];
    beginEffect(g, g.runTurn(six));
    assert.ok(!g.prompt.options.some(o => o.key.startsWith('use/探底/')));
    assert.equal(g.prompt.options.find(o => o.key === 'use/試探/18').skill, '探底');
    choose(g, six, 'use/試探/18');
    choose(g, six, ally.i);
    assert.deepEqual(ally.hand, [3]);
    assert.deepEqual(six.hand, [63, 19, 5, 4]);
    assert.equal(g.bot().key, 'pass');
    assert.equal(g.view(six.i).players[ally.i].probeResult.role, ally.role);
    assert.equal(g.view(other.i).players[ally.i].probeResult, undefined);
    assert.equal(g.view(other.i).events.find(e => e.as === '試探').card, undefined);
    assert.equal(g.view(six.i).events.find(e => e.as === '試探').effect, D.actionDescriptionsForVersion(61).試探);
    choose(g, six, 'pass');
    assert.deepEqual(chief.hand, [2]);
    choose(g, six, 'use/試探/63');
    choose(g, six, rival.i);
    choose(g, rival, 14);
    assert.deepEqual(rival.hand, [12, 13, 15, 16]);
    assert.match(g.prompt.text, /拷問.*刀鋒.*2 張手牌/);
    assert.deepEqual(g.prompt.options.map(o => o.key), ['yes', 'pass']);
    assert.equal(g.bot().key, 'yes');
    choose(g, six, 'yes');
    assert.equal(rival.hand.length, 2);
    assert.deepEqual([...six.hand.slice(-2), ...rival.hand].sort(), [12, 13, 15, 16]);
    assert.deepEqual(other.hand, [10, 11]);
    assert.deepEqual(g.pile, [0, 1]);
    choose(g, six, 'use/試探/19');
    choose(g, six, rival.i);
    choose(g, rival, rival.hand[0]);
    assert.match(g.prompt.text, /拷問.*1 張手牌/);
    choose(g, six, 'yes');
    assert.deepEqual(rival.hand, []);
    assert.equal(g.events.filter(e => e.skill === '拷問').length, 2);
    assert.equal(g.events.filter(e => e.skill === '隔牆有耳').length, 1);
    assert.equal(g.events.some(e => e.seat === six.i && e.kind === 'draw' && e.count === 1), false);
    assert.equal(g.view(six.i).players[six.i].usedTurnSkill, undefined);
});

test('v61 拷問 respects the hand limit and skips empty targets without drawing from the deck', () => {
    for (const size of [0, 1, 3]) {
        const g = factionTable(61, '六姐', '大美女', '刀鋒', '老金');
        const [six, , rival] = g.players;
        six.hand = [63, 0, 1, 2, 3, 4, 5, 6];
        rival.hand = [7, 8, 9].slice(0, size);
        g.pile = [10];
        beginEffect(g, g.useFunctionCard(six, 63, g.resolveProbe(six, 63, rival)));
        if (size) choose(g, rival, 7);
        if (size === 3) {
            assert.match(g.prompt.text, /拷問.*1 張手牌/);
            choose(g, six, 'yes');
        }
        assert.ok(!g.prompt);
        assert.equal(six.hand.length, size === 3 ? 8 : 7);
        assert.deepEqual(g.pile, [10]);
    }
});

test('v62 拷問 is once per target per own turn across 試探 and 探底, without limiting probes', () => {
    const g = factionTable(62, '六姐', '大美女', '刀鋒', '老金');
    const [six, , rival, other] = g.players;
    six.hand = [63, 18, 64, 19];
    rival.hand = [10, 11, 12, 13, 14, 15, 16, 17];
    other.hand = [20, 21, 22];
    g.pile = [0, 1, 2, 3, 4, 5];
    const probe = (id, target) => {
        choose(g, six, 'use/試探/' + id);
        choose(g, six, target.i);
        choose(g, target, target.hand[0]);
    };
    beginEffect(g, g.runTurn(six));
    probe(63, rival);
    choose(g, six, 'yes');
    assert.equal(rival.hand.length, 5);
    assert.equal(g.canInterrogate(six, rival), false);
    assert.equal(g.view(six.i).players[rival.i].interrogated, true);
    assert.equal(g.view(other.i).players[rival.i].interrogated, undefined);
    probe(18, rival);
    assert.equal(rival.hand.length, 4);
    assert.equal(six.probeResults.get(rival.i).history.length, 2);
    assert.ok(g.factionProbeValue(six, six, other) > g.factionProbeValue(six, six, rival));
    probe(64, other);
    choose(g, six, 'yes');
    assert.equal(other.hand.length, 0);
    beginEffect(g, g.runTurn(six));
    assert.equal(g.view(six.i).players[rival.i].interrogated, undefined);
    probe(19, rival);
    choose(g, six, 'yes');
    assert.deepEqual(g.events.filter(e => e.skill === '拷問').map(e => e.target), [rival.i, other.i, rival.i]);
    assert.equal(rival.hand.length, 2); // Only one empty hand slot this turn.
    assert.match(D.skillsForVersion(62).拷問, /對每人限一次/);
    assert.doesNotMatch(D.skillsForVersion(61).拷問, /限一次/);
});

test('v62 empty targets and declining 拷問 leave it available for a later probe', () => {
    const g = factionTable(62, '六姐', '大美女', '刀鋒', '老金');
    const [six, ally, rival] = g.players;
    six.hand = [63, 18, 64];
    g.pile = [0, 1, 2, 3, 4, 5];
    g.turn = ally.i;
    assert.equal(g.canInterrogate(six, ally), false);
    beginEffect(g, g.runTurn(six));
    choose(g, six, 'use/試探/63');
    choose(g, six, rival.i);
    assert.ok(g.canInterrogate(six, rival));
    choose(g, six, 'use/試探/18');
    choose(g, six, ally.i);
    choose(g, six, 'pass');
    assert.ok(g.canInterrogate(six, ally));
    choose(g, six, 'use/試探/64');
    choose(g, six, ally.i);
    assert.equal(ally.hand.length, 2);
    choose(g, six, 'yes');
    assert.equal(ally.hand.length, 0);
    assert.equal(g.canInterrogate(six, ally), false);
});

test('v63 拷問 steals before drawing and spends one use across all targets until the next own turn', () => {
    const g = factionTable(63, '六姐', '大美女', '刀鋒', '老金', '老槍', '小馬哥');
    const [six, , rival, other] = g.players;
    six.hand = [18, 63, 64];
    rival.hand = [10, 11, 12];
    other.hand = [13, 14, 15];
    g.pile = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
    const probe = (id, target) => {
        choose(g, six, 'use/試探/' + id);
        choose(g, six, target.i);
        choose(g, target, target.hand[0]);
    };
    g.turn = other.i;
    assert.equal(g.canInterrogate(six, rival), false);
    beginEffect(g, g.runTurn(six));
    probe(18, rival); // 探底 converts 退回 to 試探.
    assert.match(g.prompt.text, /2 張手牌，再摸兩張牌/);
    assert.equal(g.prompt.options.find(o => o.key === 'yes').score, g.handTheftTargetValue(six, rival) * 2 + 7);
    choose(g, six, 'yes');
    assert.deepEqual(rival.hand, []);
    assert.deepEqual(six.hand.slice(4, 6).sort(), [11, 12]);
    assert.deepEqual(six.hand.slice(6), [7, 6]);
    assert.equal(g.view(six.i).players[six.i].usedTurnSkill, '拷問');
    assert.equal(g.canInterrogate(six, other), false);
    probe(63, other);
    assert.deepEqual(other.hand, [14, 15]);
    assert.equal(six.probeResults.get(other.i).history.length, 1);
    assert.equal(g.events.filter(e => e.skill === '拷問').length, 1);

    beginEffect(g, g.runTurn(six));
    assert.equal(g.view(six.i).players[six.i].usedTurnSkill, undefined);
    probe(64, other);
    assert.match(g.prompt.text, /1 張手牌/);
    const pile = g.pile.slice();
    choose(g, six, 'yes');
    assert.equal(six.hand.length, 8);
    assert.equal(six.hand.at(-1), 15);
    assert.deepEqual(g.pile, pile);
    assert.equal(g.canInterrogate(six, rival), false);
    assert.equal(D.skillsForVersion(63).拷問, '你的【試探】結算後，可隨機抽取對方兩張手牌，再摸兩張牌。每回合一次。');
});

test('v63 拷問 skips empty targets and passes without spending the use or drawing', () => {
    const g = factionTable(63, '六姐', '大美女', '刀鋒', '老金', '老槍', '小馬哥');
    const [six, ally, rival, other] = g.players;
    six.hand = [63, 18, 64];
    other.hand = [10, 11];
    g.pile = [0, 1, 2, 3, 4, 5];
    beginEffect(g, g.runTurn(six));
    choose(g, six, 'use/試探/63');
    choose(g, six, rival.i);
    assert.equal(g.canInterrogate(six, rival), true);
    assert.deepEqual(six.hand, [18, 64, 5, 4]);
    choose(g, six, 'use/試探/18');
    choose(g, six, ally.i);
    choose(g, six, 'pass');
    assert.deepEqual(ally.hand, [3]);
    assert.deepEqual(six.hand, [64, 5, 4]);
    assert.equal(g.canInterrogate(six, ally), true);
    choose(g, six, 'use/試探/64');
    choose(g, six, other.i);
    choose(g, other, 10);
    choose(g, six, 'yes');
    assert.deepEqual(six.hand, [5, 4, 11, 2, 1]);
    assert.equal(g.canInterrogate(six, other), false);
});

test('v63 拷問 uses the last slot for a partial bonus draw after taking two cards', () => {
    const g = factionTable(63, '六姐', '大美女', '刀鋒', '老金', '老槍', '小馬哥');
    const [six, , rival] = g.players;
    g.turn = six.i;
    six.hand = [63, 0, 1, 2, 3, 4];
    rival.hand = [5, 6, 7];
    g.pile = [8, 9];
    beginEffect(g, g.useFunctionCard(six, 63, g.resolveProbe(six, 63, rival)));
    choose(g, rival, 5);
    assert.equal(g.prompt.options.find(o => o.key === 'yes').score, g.handTheftTargetValue(six, rival) * 2 + 3.5);
    choose(g, six, 'yes');
    assert.deepEqual(rival.hand, []);
    assert.equal(six.hand.length, 8);
    assert.equal(six.hand.at(-1), 9);
    assert.deepEqual(g.pile, [8]);
});

test('v63 BOT values the 拷問 draw only when a card can be stolen, capped by remaining hand space', () => {
    function probeValue(version, held, targetCards) {
        const g = factionTable(version, '六姐', '大美女', '刀鋒', '老金', '老槍', '小馬哥');
        const [six, , rival] = g.players;
        g.turn = six.i;
        six.hand = [63, 0, 1, 2, 3, 4, 5, 6].slice(0, held);
        rival.hand = [10, 11, 12].slice(0, targetCards);
        return g.factionProbeValue(six, six, rival);
    }
    for (const [held, targetCards, bonus] of [[5, 3, 2], [6, 3, 1], [7, 3, 0], [6, 2, 2], [3, 1, 0]]) {
        const base = probeValue(62, held, targetCards);
        assert.equal(probeValue(63, held, targetCards), base + 3.5 * bonus);
    }
});

function threatenedTable(version = 66, black = 0) {
    const g = factionTable(version, '老鬼', '怪盜九九', '情報處長', '六姐', '老槍', '禮服蒙面人', '老金', '大美女');
    const q = g.players[2];
    q.intel = D.cards.filter(c => c.color === '藍' && c.delivery === '密電').slice(0, 2).map(c => c.id)
        .concat(D.blackMarkers[q.i].slice(0, black));
    return g;
}

const threatCard = (name, color) => findCard(c => c.name === name && (!color || c.color === color), new Set(), D.cards);

test('v66 both a rival faction and soy aim a lethal black direct at a match-point player', () => {
    for (const seat of [0, 4]) {
        const g = threatenedTable(66, 2), p = g.players[seat], target = g.players[2];
        const black = threatCard('直達情報', '黑');
        p.hand = [black, threatCard('直達情報', '紅')];
        const { rawSendById, bestRawSend } = g.scoreHandSends(p);
        assert.equal(rawSendById.get(black), bestRawSend);
        const hit = g.directSendTargetScore(p, target, black);
        for (const q of g.players) if (q !== target && q !== p) assert.ok(hit > g.directSendTargetScore(p, q, black));
        assert.equal(g.blackAttackPriority(g.players[3], target), 0);
        target.hero = '偽造師';
        assert.equal(g.blackAttackPriority(p, target), 0);
    }
});

test('v66 poisons a winning direct and the next defender leaves the replacement alone without seeing it', () => {
    for (const first of [4, 5]) {
        const g = threatenedTable(66, 2), [, , target, sender] = g.players;
        const blocker = g.players[first], helper = g.players[first === 4 ? 5 : 7];
        const feed = threatCard('直達情報', '藍'), black = threatCard('調包', '黑');
        sender.hand = [feed];
        blocker.hand = [black, threatCard('截獲'), threatCard('調虎離山'), threatCard('調包', '紅')];
        const used = new Set(blocker.hand);
        helper.hand = ['截獲', '調虎離山'].map(name => findCard(c => c.name === name, used, D.cards));
        beginEffect(g, g.transmitIntel(sender, feed, target.i));
        choose(g, target, 'accept');
        assert.equal(g.prompt.seat, blocker.i);
        assert.equal(g.bot().key, 'swap/' + black);
        choose(g, blocker, g.bot().key);
        assert.equal(g.prompt.seat, helper.i);
        const tr = g.transit;
        assert.equal(g.transitColor(tr, helper.i), null);
        assert.equal(g.bot().key, 'pass');
        const options = () => g.responseOptions(helper, [{ actor: target, label: '收件' }], tr);
        const unseen = options();
        tr.cardId = threatCard('調包', '藍');
        assert.deepEqual(options(), unseen);
        tr.knownTo.push(helper.i);
        assert.ok(options().some(o => o.score > 0));
        tr.knownTo.pop();
        tr.cardId = black;
        while (g.prompt && g.phase === '爭奪') choose(g, g.players[g.prompt.seat], g.bot().key);
        assert.ok(g.events.some(e => e.kind === 'intel' && e.seat === target.i && e.color === '黑'));
        assert.equal(target.alive, false);
    }
});

test('v66 keeps an apparent hostile direct on its addressee, but does not assume a self-swap is an attack', () => {
    for (const color of ['黑', '藍']) {
        const g = threatenedTable(), [sender, , target, , helper] = g.players;
        sender.hand = [threatCard('直達情報', color)];
        helper.hand = [threatCard('截獲'), threatCard('調虎離山'), threatCard('調包', '紅')];
        beginEffect(g, g.transmitIntel(sender, sender.hand[0], target.i));
        choose(g, target, 'accept');
        const tr = g.transit;
        assert.equal(g.prompt.seat, helper.i);
        assert.equal(g.transitColor(tr, helper.i), null);
        assert.equal(g.bot().key, 'pass');
        assert.equal(g.likelyBlackAttack(helper, tr, target), true);
        assert.equal(g.likelyBlackAttack(helper, { ...tr, intercepted: true }, target), false);
        assert.equal(g.likelyBlackAttack(helper, { ...tr, swappedBy: target.i, previousColor: '紅' }, target), false);
        assert.equal(g.likelyBlackAttack(helper, { ...tr, swappedBy: 3, previousColor: '紅' }, target), false);
        assert.equal(g.likelyBlackAttack(helper, { ...tr, swappedBy: 1, previousColor: '紅' }, target), true);
        assert.equal(g.likelyBlackAttack(helper, { ...tr, swappedBy: 1 }, target), false);
        tr.knownTo.push(helper.i);
        const moves = g.responseOptions(helper, [{ actor: target, label: '收件' }], tr);
        assert.equal(moves.some(o => o.score > 0), color === '藍');
    }
});

test('v66 a known teammate still rescues the collector from lethal black', () => {
    const g = threatenedTable(66, 2), [sender, , target, helper] = g.players;
    sender.hand = [threatCard('直達情報', '黑')];
    helper.hand = [threatCard('調包', '藍'), threatCard('截獲')];
    beginEffect(g, g.transmitIntel(sender, sender.hand[0], target.i));
    g.transit.knownTo.push(helper.i);
    choose(g, target, 'accept');
    assert.equal(g.prompt.seat, helper.i);
    assert.equal(g.bot().key, 'swap/' + helper.hand[0]);
});

test('v66 九九 and 禮服蒙面人 give a trusted 小馬哥 his safe open black return, protecting him at two black', () => {
    for (const hero of ['怪盜九九', '禮服蒙面人']) {
        for (const [version, danger, expected] of [[65, false, 'accept'], [66, false, 'reject'], [66, true, 'accept']]) {
            const g = factionTable(version, '小馬哥', hero, '老鬼', '六姐', '老槍', '老金', '情報處長', '大美女');
            const [ma, helper] = g.players;
            if (danger) ma.intel = D.blackMarkers[ma.i].slice(0, 2);
            ma.hand = [findCard(c => c.delivery === '文本' && c.color === '黑', new Set(), D.cards)];
            beginEffect(g, g.transmitIntel(ma, ma.hand[0]));
            assert.equal(g.prompt.seat, helper.i);
            assert.equal(g.bot().key, expected, hero + ' v' + version + ' danger ' + danger);
        }
    }
});

test('v66 prices the first recipient’s public win even with a weak read, and still sends when every choice is blue text', () => {
    const g = threatenedTable(), [ghost, , target] = g.players;
    g.luredSeats.add(1);
    const blue = D.cards.filter(c => c.delivery === '文本' && c.color === '藍').slice(0, 2).map(c => c.id);
    const safe = threatCard('直達情報', '黑');
    ghost.hand = [...blue, safe];
    const scores = g.scoreHandSends(ghost);
    assert.ok(scores.rawSendById.get(blue[0]) < -900);
    assert.equal(scores.rawSendById.get(safe), scores.bestRawSend);
    g.publicClues.forEach(c => { c.confirmed = null; });
    g._inferCacheKey = '';
    g.policyLogs[target.i][2] += 6;
    assert.equal(g.knownRoleOf(ghost, target), null);
    assert.ok(g.roleProbs(ghost)[target.i].打醬油 > 0.95);
    assert.ok(g.ringSendScore(ghost, blue[0]) < -100);
    assert.equal(g.scoreHandSends(ghost).bestRawSend, g.scoreHandSends(ghost).rawSendById.get(safe));
    ghost.hand = blue;
    const sends = g.buildPlayOptions(ghost).filter(o => o.mode === 'send');
    assert.equal(sends.length, 2);
    assert.equal(Math.max(...sends.map(o => o.score)), 7);
});

test('v66 values saving a black swap and does not sacrifice a certain friendly win for a black attack', () => {
    const g = threatenedTable(66, 2), [p, ally] = g.players;
    const win = threatCard('直達情報', '紅'), direct = threatCard('直達情報', '黑'), swap = threatCard('調包', '黑');
    p.hand = [swap, direct, win];
    ally.intel = D.cards.filter(c => c.color === '紅' && c.delivery === '密電').slice(0, 2).map(c => c.id);
    const { rawSendById, bestRawSend } = g.scoreHandSends(p);
    assert.equal(rawSendById.get(win), bestRawSend);
    assert.ok(g.directSendTargetScore(p, g.players[3], swap) < g.directSendTargetScore(p, g.players[3], direct));
    assert.ok(g.directSendTargetScore(p, g.players[2], swap) > g.directSendTargetScore(p, g.players[3], direct));
    // Killing the last blue ends the game against soy.
    g.players[3].alive = g.players[6].alive = false;
    assert.equal(g.blackAttackPriority(g.players[4], g.players[2]), 0);
    assert.ok(g.blackAttackPriority(p, g.players[2]) > 0);
});

function maReturn(version, interceptor = '老槍', color = '黑', prepare = () => {}) {
    const g = factionTable(version, '老鬼', '小馬哥', '情報處長', '六姐', interceptor, '老金', '大美女', '刀鋒');
    const [, ma, rival, , soy] = g.players;
    const direct = threatCard('直達情報', color);
    ma.hand = [direct];
    rival.intel = D.blackMarkers[rival.i].slice(0, 2);
    soy.hand = [threatCard('截獲')];
    prepare(g);
    beginEffect(g, g.transmitIntel(ma, direct, rival.i));
    choose(g, rival, 'reject');
    assert.equal(g.prompt.seat, soy.i);
    assert.equal(g.transit.holder, ma.i);
    return g;
}

test('v67 soy leaves the Ma return alone when 英雄本色 threatens a rival, even with a turn burn', () => {
    for (const hero of ['老槍', '怪盜九九', '禮服蒙面人']) {
        const old = maReturn(66, hero), g = maReturn(67, hero);
        const [, ma, rival, , soy] = g.players;
        const before = old.transitActionChanges(old.players[4], old.players[4], '截獲', false);
        const after = g.transitActionChanges(soy, soy, '截獲', false);
        assert.deepEqual(after.slice(0, 2), before.slice(0, 2));
        assert.ok(before[2] > 0 && after[2] < 0);
        assert.match(old.bot().key, /^intercept\//);
        assert.equal(g.bot().key, 'pass');
        choose(g, soy, 'pass');
        assert.match(g.prompt.text, /英雄本色/);
        assert.equal(g.bot().key, String(rival.i));
        choose(g, ma, g.bot().key);
        assert.equal(g.intelCount(ma, '黑'), 1);
        assert.equal(g.intelCount(soy, '黑'), 0);
        assert.equal(rival.alive, false);
    }
});

test('v67 soy sees the same blind return scores for all colors and still intercepts a potential finish', () => {
    let scores;
    for (const color of ['黑', '紅', '藍']) {
        const g = maReturn(67, '老槍', color);
        assert.equal(g.transitColor(g.transit, 4), null);
        const options = g.prompt.options.map(o => [o.key, o.score]);
        if (scores) assert.deepEqual(options, scores);
        scores = options;
    }
    for (const seat of [1, 4]) {
        const g = maReturn(67, '老槍', '紅', g => {
            g.players[seat].intel = D.cards.filter(c => c.color === '紅' && c.delivery === '密電').slice(0, 2).map(c => c.id);
        });
        assert.match(g.bot().key, /^intercept\//);
    }
});

test('v67 soy prices a likely 英雄本色 hit using its own probe without consulting Ma’s private evidence', () => {
    const g = maReturn(67, '老槍', '黑', g => {
        // Two blue seats and a soy partner look alike to the shooter. Only the
        // soy observer has probed the two-black target.
        for (const i of [2, 3, 7]) g.publicClues[i].confirmed = null;
        g.players[2].intel = [];
        g.players[7].intel = D.blackMarkers[7].slice(0, 2);
        g.players[4].probeResults.set(7, { role: '打醬油' });
    });
    const [, ma, , , soy] = g.players;
    const impact = () => g.blackSkillBenefit(soy, ma, '潛伏戰線');
    const danger = impact();
    assert.ok(danger > 0);
    assert.match(g.bot().key, /^intercept\//);
    ma.probeResults.set(7, { role: '打醬油' });
    assert.equal(impact(), danger);
    soy.probeResults.clear();
    soy.probeResults.set(3, { role: '打醬油' });
    assert.ok(impact() < 0);
});

test('v67 soy protects the last rival and counts only the cards a surviving Ma can draw', () => {
    const g = maReturn(67, '老槍', '黑', g => { g.players[3].alive = g.players[6].alive = false; });
    const [, ma, , , soy] = g.players;
    assert.match(g.bot().key, /^intercept\//);
    const lethal = g.blackSkillBenefit(soy, ma, ma.role, true);
    assert.ok(lethal > 900);
    assert.equal(g.blackSkillBenefit(soy, ma, ma.role), lethal + 12);
    ma.hand = D.cards.slice(0, 7).map(c => c.id);
    assert.equal(g.blackSkillBenefit(soy, ma, ma.role), lethal + 4);
});

test('v67 soy expects no draw if Ma will decline and stops after one predicted 英雄本色', () => {
    const g = factionTable(67, '老鬼', '小馬哥', '情報處長', '六姐', '老槍', '老金', '大美女', '刀鋒');
    const [, ma, , , soy] = g.players;
    // All five potential red/blue targets look alike. Ma has no clear rival.
    for (const i of [0, 2, 3, 5, 6]) g.publicClues[i].confirmed = null;
    assert.equal(g.blackSkillBenefit(soy, ma, ma.role), 0);
    beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
    assert.equal(g.bot().key, 'pass');

    const copied = maReturn(67, '老槍', '黑', m => {
        m.assignHero(m.players[2], '千面人');
        m.assignHero(m.players[2], '小馬哥');
    });
    const [, shooter, target, , observer] = copied.players;
    const impact = () => copied.blackSkillBenefit(observer, shooter, shooter.role);
    const first = impact();
    assert.ok(Number.isFinite(first) && first < 0);
    target.usedRoundSkill = '英雄本色';
    assert.equal(impact(), first);
});

function supportTable(version, ...heroes) {
    const g = factionTable(version, ...heroes);
    // The initial randomized soy seats can exclude a hero before factionTable
    // assigns its fixed camps. These scenarios need the specified skills.
    for (const p of g.players) if (!p.hero) g.setActiveHero(p, heroes[p.i]);
    g.turn = 0;
    return g;
}

function jinTable(version, next, later = '黑玫瑰') {
    const g = supportTable(version, '老金', next, '情報處長', '大美女', '譯電員', later, '六姐', '刀鋒');
    const [jin, early, , , , late] = g.players;
    jin.hand = D.cards.slice(0, 6).map(c => c.id);
    early.hand = [12, 13];
    late.hand = [14, 15, 16];
    return g;
}

test('v68 棄卒保帥 leaves room for normal draws and thefts, skipping dead seats across the turn boundary', () => {
    for (const version of [67, 68]) {
        const g = jinTable(version, '老槍');
        const [jin, gun, , , , later] = g.players;
        assert.equal(g.nextTurnIncome(gun, g.alivePlayers()), 4);
        beginEffect(g, g.triggerQizu(jin, '退回'));
        assert.equal(g.bot().key, String(version === 67 ? gun.i : later.i));
        if (version === 68) {
            const before = g.refillTargetScore(jin, later);
            for (let i = 1; i < later.i; i++) g.players[i].alive = false;
            assert.ok(g.refillTargetScore(jin, later) < before);
            g.players[6].alive = g.players[7].alive = false;
            assert.equal(g.refillTargetScore(later, jin), 0);
        }
    }
});

test('v68 the extra value of 鬼手 expires when spent and ignores hidden hand faces', () => {
    for (const spent of [false, true]) {
        const g = jinTable(68, '老鬼');
        const [jin, ghost, , , , later] = g.players;
        if (spent) ghost.usedOnce.鬼手 = true;
        const value = g.refillTargetScore(jin, ghost);
        ghost.hand = [threatCard('調包', '黑'), threatCard('直達情報', '黑')];
        assert.equal(g.refillTargetScore(jin, ghost), value);
        beginEffect(g, g.triggerQizu(jin, '調包'));
        assert.equal(g.bot().key, String(spent ? later.i : ghost.i));
    }
});

test('v68 refill accounts for live sources of extra cards, including 精明, 偷天 and 拷問', () => {
    const g = jinTable(68, '老槍', '貝雷帽');
    const [jin, gun, , beauty, , beret, six] = g.players;
    const alive = g.alivePlayers();
    assert.equal(g.nextTurnIncome(beauty, alive), 3);
    assert.equal(g.nextTurnIncome(beret, alive), 2);
    gun.intel = [threatCard('調包', '紅')];
    assert.equal(g.nextTurnIncome(beret, alive), 4);
    gun.hand = [];
    assert.equal(g.nextTurnIncome(beret, alive), 3);
    const withVictims = g.refillBenefit(jin, six, 4);
    for (const p of alive) p.hand = [];
    assert.equal(g.nextTurnIncome(gun, alive), 2);
    assert.ok(g.refillBenefit(jin, six, 4) > withVictims);
});

test('v68 current danger can outweigh the next draw only if a response is legal', () => {
    const g = jinTable(68, '老槍');
    const [jin, gun, , , , later] = g.players;
    gun.intel = D.blackMarkers[gun.i].slice(0, 2);
    const tr = { sender: jin.i, holder: gun.i, delivery: '直達', knownTo: [] };
    const legal = g.refillBenefit(jin, gun, g.handSpace(gun), tr);
    const sealed = g.refillBenefit(jin, gun, g.handSpace(gun), { ...tr, interceptOnly: true });
    assert.ok(legal > g.refillTargetScore(jin, later));
    assert.ok(sealed < g.refillTargetScore(jin, later));
    assert.ok(g.refillTargetScore(jin, g.players[2]) < 0);
});

function perfumeContest(version, senderHero, options = {}) {
    const g = supportTable(version, senderHero, options.responder || '致命香水', '老槍', '大美女', '譯電員', '黑玫瑰', '六姐', '刀鋒');
    const [sender, responder, rival] = g.players;
    const text = threatCard('調虎離山', options.winning ? '紅' : '藍');
    if (options.enemy) {
        [sender.role, rival.role] = [rival.role, sender.role];
        for (const p of [sender, rival]) {
            p.camp = D.camps[p.role];
            g.publicClues[p.i].confirmed = p.role;
        }
    }
    if (options.full) for (const q of g.players)
        q.hand = D.cards.filter(c => c.name === '直達情報').slice(0, 8).map(c => c.id);
    sender.hand = [text, ...sender.hand.slice(0, 7)];
    if (options.used) sender.lastQizuTurn = g.turnNo;
    responder.hand = options.hand ?? D.cardsForVersion(version).filter(c => c.name === '調包' && c.color === '藍').map(c => c.id);
    if (options.winning) {
        responder.intel = D.cards.filter(c => c.delivery === '密電' && c.color === '紅').slice(0, 2).map(c => c.id);
        responder.hand = [threatCard('調包', '紅')];
        rival.hand = [threatCard('調包', '黑')];
    }
    beginEffect(g, g.transmitIntel(sender, text));
    if (!options.returns) choose(g, responder, 'accept');
    assert.equal(g.prompt.seat, responder.i);
    return g;
}

test('v68 香水 keeps a routine same-color swap but can secure a winning receipt against a hostile swap', () => {
    assert.match(perfumeContest(67, '老鬼').bot().key, /^swap\//);
    assert.equal(perfumeContest(68, '老鬼').bot().key, 'pass');
    const g = perfumeContest(68, '老鬼', { winning: true });
    const holder = g.players[1];
    assert.match(g.bot().key, /^swap\//);
    choose(g, holder, g.bot().key);
    assert.equal(g.winner, holder.role);
});

test('v68 teammates can intentionally trigger an allied Jin with a cheap swap, just once', () => {
    for (const responder of ['致命香水', '老鬼']) {
        const g = perfumeContest(68, '老金', { responder, hand: [51, 52] });
        const [jin, actor] = g.players;
        assert.match(g.bot().key, /^swap\//);
        choose(g, actor, g.bot().key);
        if (g.prompt?.text.includes('調香')) choose(g, actor, 'pass');
        assert.equal(g.prompt.seat, jin.i);
        assert.match(g.prompt.text, /棄卒保帥/);
        choose(g, jin, jin.i);
        assert.equal(jin.hand.length, 8);
        assert.equal(g.canRefillOnInterference(jin), false);
        assert.equal(perfumeContest(68, '老金', { responder, hand: [51, 52], used: true }).bot().key, 'pass');
    }
    assert.equal(perfumeContest(68, '老金', { enemy: true, hand: [51, 52] }).bot().key, 'pass');
    assert.equal(perfumeContest(68, '老金', { full: true, hand: [51, 52, 3, 4, 5, 6, 7, 8] }).bot().key, 'pass');
});

test('v68 香水 can enable an allied Jin with a spare 退回 while keeping her only matching color', () => {
    const red = threatCard('退回', '紅'), blue = threatCard('退回', '藍');
    const options = { hand: [red, blue], returns: true };
    assert.equal(perfumeContest(68, '老金', options).bot().key, 'tuihui/' + blue);
    assert.equal(perfumeContest(68, '老金', { ...options, used: true }).bot().key, 'accept');
});

test('v68 the response to a blind direct cannot inspect its color or the sender’s hand', () => {
    const decisions = ['紅', '藍', '黑'].map(color => {
        const g = supportTable(68, '老金', '致命香水', '老槍', '大美女', '譯電員', '黑玫瑰', '六姐', '刀鋒');
        const [jin, p] = g.players;
        const direct = threatCard('直達情報', color);
        jin.hand = [direct, threatCard('退回', color)];
        p.hand = [46, 51, 56];
        beginEffect(g, g.transmitIntel(jin, direct, p.i));
        choose(g, p, 'accept');
        assert.equal(g.transitColor(g.transit, p.i), null);
        return g.prompt.options.map(o => [o.key, o.score]);
    });
    assert.deepEqual(decisions[0], decisions[1]);
    assert.deepEqual(decisions[1], decisions[2]);
});

test('v68 攻守兼備 prices only useful interference and respects a full hand across all four actions', () => {
    const g = perfumeContest(68, '老鬼');
    const [, p] = g.players;
    for (const action of ['調包', '調虎離山', '截獲', '退回']) {
        p.hand = [12, 13];
        const bonus = impact => g.interferenceDrawValue(p, g.transit, action, impact);
        assert.equal(bonus(-2), 0);
        assert.equal(bonus(0), 0);
        assert.equal(bonus(1), 1);
        assert.equal(bonus(20), 3);
        p.hand = D.cards.slice(0, 8).map(c => c.id);
        assert.equal(bonus(20), 0);
    }
});

test('v68 keeps scarce defenses and a winning direct, but a real emergency can justify spending them', () => {
    const g = perfumeContest(68, '老金', { hand: [46, 51, 56] });
    const [, perfume, rival, , , teammate] = g.players;
    perfume.intel = D.blackMarkers[perfume.i].slice(0, 2);
    teammate.intel = [18, 19];
    rival.intel = [21, 22];
    const extraCost = id => g.interferenceCardCost(perfume, id, 0) - g.handKeepValue(perfume, id, true);
    assert.ok(extraCost(46) > extraCost(51), 'red is also the only direct for a teammate at match point');
    assert.ok(extraCost(51) > 0 && extraCost(56) > 0, 'reserve a rescue and a black swap');
    for (const id of perfume.hand)
        assert.equal(g.interferenceCardCost(perfume, id, 1000), g.handKeepValue(perfume, id, true));
    perfume.hand.push(57);
    assert.equal(extraCost(56), 0, 'a second black swap can cover the same attack');
    assert.ok(g.interferenceDrawValue(perfume, g.transit, '調包', 0) > 0);
    assert.equal(g.interferenceDrawValue(perfume, g.transit, '調包', -30), 0, 'never trade a valuable delivery for a refill');
});

function uncertainSeat(g, viewer, seat, ally, rival) {
    const original = g.roleProbs.bind(g);
    g.roleProbs = player => {
        const beliefs = original(player);
        if (player !== viewer) return beliefs;
        const projected = beliefs.slice();
        projected[seat.i] = { 潛伏戰線: ally, 軍情處: rival, 打醬油: 1 - ally - rival };
        return projected;
    };
}

test('v69 閃靈 holds either shot against a single collector, then stops the sealed third in settlement', () => {
    for (const shots of [2, 1]) {
        const g = supportTable(69, '閃靈', '大美女', '老金', '刀鋒', '六姐', '老槍', '老鬼', '怪盜九九');
        const [flash, , collector, blade] = g.players;
        flash.sniperUsesLeft = shots;
        collector.intel = [3, 4];
        assert.ok(g.sniperOption(flash).score <= 0);
        flash.hand = [60, 17];
        assert.ok(g.buildPlayOptions(flash).find(o => o.key === 'skill/狙擊').score <= 0);
        flash.hand = [];
        g.turn = blade.i;
        blade.hand = [64];
        beginEffect(g, g.transmitIntel(blade, 64, collector.i, '亮劍'));
        choose(g, blade, 'seal');
        assert.equal(g.phase, '結算');
        assert.equal(g.bot().key, 'skill/狙擊');
        choose(g, flash, g.bot().key);
        assert.equal(g.bot().key, String(collector.i));
        choose(g, flash, g.bot().key);
        choose(g, flash, g.bot().key);
        assert.equal(g.intelCount(collector, '藍'), 2);
        assert.equal(flash.sniperUsesLeft, shots - 1);
        assert.equal(g.winner, null);
    }
    const old = supportTable(68, '閃靈', '大美女', '老金');
    old.players[2].intel = [3, 4];
    assert.ok(old.sniperOption(old.players[0]).score > 0);
});

test('v69 狙擊 can save the uncertain 老鬼 while refusing to rescue a likely opposing collector', () => {
    for (const [ally, rival, progress, save] of [[0.2496, 0.2314, [0], true], [0.59, 0.1, [0], true],
        [0.25, 0.65, [3, 4], false], [0.01, 0.98, [], false]]) {
        const g = supportTable(69, '閃靈', '老鬼', '禮服蒙面人', '老槍', '致命香水', '老金', '大美女', '六姐');
        const [flash, ghost, rivalSeat] = g.players;
        ghost.intel = [...progress, 6, 7];
        rivalSeat.intel = [22, 23];
        ghost.hand = [28, 18];
        uncertainSeat(g, flash, ghost, ally, rival);
        g.turn = rivalSeat.i;
        beginEffect(g, g.receiveIntel(ghost, 8, rivalSeat));
        assert.equal(g.bot().key, save ? 'skill/狙擊' : 'pass');
        if (!save) continue;
        for (let step = 0; step < 3; step++) choose(g, flash, g.bot().key);
        assert.ok(ghost.alive);
        assert.equal(g.intelCount(ghost, '黑'), 2);
        assert.equal(flash.sniperUsesLeft, 1);
    }
});

test('v69 狙擊 anticipates only the protected placements that bypass a later rescue', () => {
    const g = supportTable(69, '閃靈', '老鬼', '黑玫瑰', '偽造師', '老金', '六姐', '大美女', '老槍');
    const [flash, ally, rose, forger] = g.players;
    ally.intel = [6, 7];
    forger.intel = [3, 4];
    const score = target => g.sniperCardBurnScore(flash, target, target.intel[0]);
    assert.ok(score(ally) > 0 && score(forger) > 0);
    rose.roseUsesLeft = 0;
    assert.ok(score(ally) <= 0 && score(forger) <= 0);
    assert.equal(g.sniperCardBurnScore(flash, ally, D.roseMarkers[ally.i][0]), -Infinity);
});

test('v69 血染玫瑰 saves a scarce placement for a stronger attack and 鬼手 can still finish immediately', () => {
    const g = supportTable(69, '黑玫瑰', '老鬼', '老金', '大美女', '六姐', '老槍', '閃靈', '禮服蒙面人');
    const [rose, ghost, target] = g.players;
    const best = () => g.placeBlackIntel(rose, '血染玫瑰').next().value.options.sort((a, b) => b.score - a.score)[0];
    const early = g.limitedSkillReserve(rose, '血染玫瑰');
    assert.ok(best().score > 0 && best().key !== 'pass');
    rose.roseUsesLeft = 1;
    assert.ok(g.limitedSkillReserve(rose, '血染玫瑰') > early);
    assert.ok(g.blackPlacementScore(rose, target, true) > 0);
    assert.equal(best().key, 'pass');
    target.intel = [6, 7];
    assert.equal(best().target, target.i);
    const reserve = g.limitedSkillReserve(ghost, '鬼手');
    ghost.intel = [8, 9];
    assert.ok(g.limitedSkillReserve(ghost, '鬼手') < reserve);
    ghost.intel = [0, 1];
    ghost.hand = [2, 22];
    g.turn = ghost.i;
    assert.ok(g.buildPlayOptions(ghost).find(o => o.key === 'skill/鬼手').score > 100);
});

test('v69 愛情 weighs a two-black ally below 60% against drawing and a likely enemy against helping self', () => {
    function decide(ally, rival) {
        const g = supportTable(69, '大美女', '老鬼', '老槍', '黑玫瑰', '老金', '閃靈', '刀鋒', '六姐');
        const [beauty, target] = g.players;
        beauty.hand = [3, 4, 5, 11, 12];
        target.intel = [0, 1, 6, 7];
        target.hand = [20, 22, 26];
        uncertainSeat(g, beauty, target, ally, rival);
        const { burn, draw } = g.loveChoices(beauty);
        const options = g.buildPlayOptions(beauty);
        const score = key => options.find(o => o.key === key).score;
        assert.ok(Number.isFinite(burn(target)) && Number.isFinite(draw(beauty)));
        return { value: burn(target), save: score('skill/愛情') > score('skill/愛情/摸牌') };
    }
    const below = decide(0.59, 0.2), above = decide(0.61, 0.18);
    assert.ok(below.save && above.save);
    assert.ok(above.value > below.value && above.value - below.value < 5);
    assert.equal(decide(0.17, 0.75).save, false);
});

test('v69 密令 setup and 調度 use confidence, recipient need and the spare card at hand', () => {
    function rate(ally, size) {
        const g = supportTable(69, '刀鋒', '老鬼', '老槍', '大美女', '六姐', '情報處長', '閃靈', '老金');
        const [blade, target, , , , chief] = g.players;
        target.hand = [3, 4, 7, 8, 9, 10, 11].slice(0, size);
        target.intel = [0];
        uncertainSeat(g, blade, target, ally, 1 - ally);
        uncertainSeat(g, chief, target, ally, 1 - ally);
        const setup = g.bladeSetupValue(blade, target, '紅');
        const handoff = g.dispatchTargetScore(chief, target);
        blade.hand = [3, 4, 7, 8, 9, 10, 11, 12];
        chief.hand = [1, 2];
        g.turn = chief.i;
        const activate = g.buildPlayOptions(chief).find(o => o.key === 'skill/調度').score;
        return { setup, handoff, activate };
    }
    const below = rate(0.57, 1), above = rate(0.61, 1), wrong = rate(0.25, 1);
    assert.ok(below.setup > 0 && above.setup > below.setup && wrong.setup <= 0);
    assert.ok(below.handoff > rate(0.57, 7).handoff);
    assert.ok(below.activate > 7 && above.activate > below.activate && wrong.activate < 7);
});

test('v69 調度 keeps the only winning direct while handing off a spare', () => {
    const g = supportTable(69, '情報處長', '老鬼', '大美女', '老槍', '致命香水', '老金', '刀鋒', '六姐');
    const [chief, ghost, , , , collector] = g.players;
    chief.hand = [0, 3, 4];
    collector.intel = [18, 19];
    g.pile = [23, 24];
    beginEffect(g, g.runTurn(chief));
    choose(g, chief, 'skill/調度');
    choose(g, chief, ghost.i);
    assert.notEqual(g.bot().key, '0');
    choose(g, chief, g.bot().key);
    assert.ok(chief.hand.includes(0));
});

test('v69 near the cap, spares cost less than the last defense or a winning direct', () => {
    const g = supportTable(69, '老槍', '老鬼', '大美女', '刀鋒', '六姐', '老金', '閃靈', '怪盜九九');
    const [gun, ghost] = g.players;
    gun.hand = [0, 20, 28];
    ghost.hand = [21, 22];
    ghost.intel = [1, 2];
    const costs = () => [0, 20, 28].map(id => g.handKeepValue(gun, id, true));
    const low = costs();
    gun.hand.push(60, 61);
    const near = costs();
    ghost.hand = [];
    assert.ok(costs()[1] > near[1], 'no public source for the two extra cards');
    ghost.hand = [21, 22];
    gun.hand.push(23, 24, 25);
    const full = costs();
    assert.ok(low[1] > near[1] && near[1] > full[1]);
    assert.equal(low[2], full[2]);
    assert.equal(near[0], full[0]);
    const end = g.endTurnDiscard(gun, 2).next().value.options;
    assert.ok(end.find(o => o.key === 'discard/0').score < 0);
    assert.ok(end.find(o => o.key === 'discard/28').score < 0);
});

test('v69 刀鋒 seals a winning direct or 亮劍 and preserves a lethal black order', () => {
    for (const [id, skill] of [[0, null], [64, '亮劍'], [6, null]]) {
        const g = supportTable(69, '刀鋒', '老槍', '老鬼', '六姐', '情報處長', '老金', '黑玫瑰', '致命香水');
        const [blade, ally, rival] = g.players;
        const target = id === 6 ? rival : ally;
        ally.intel = [1, 2];
        rival.intel = [3, 4, 7, 8];
        blade.hand = [id, 60, 22];
        g.players[3].hand = [12, 26, 27, 28];
        g.players[4].hand = [29, 30, 31];
        const score = () => g.directSendScores(blade, target, id, new Map(), skill);
        const before = score();
        g.players[3].hand = [13, 14, 15, 16];
        assert.deepEqual(score(), before);
        assert.ok(before.sealed > before.open);
        beginEffect(g, g.transmitIntel(blade, id, target.i, skill));
        assert.equal(g.bot().key, 'seal');
    }
});

test('v69 刀鋒 weighs revealing a partnership on an uncertain opening, without taxing a known ally', () => {
    function exposure(version, certainty) {
        const g = supportTable(version, '刀鋒', '老槍', '老鬼', '大美女', '六姐', '老金', '黑玫瑰', '致命香水');
        const [blade, ally] = g.players;
        blade.hand = [64, 0];
        delete g.publicClues[blade.i].confirmed;
        delete g.publicClues[g.players[2].i].confirmed;
        uncertainSeat(g, blade, ally, certainty, 1 - certainty);
        const raw = g.sendScore(blade, 64, [ally], new Map(), '直達', false, '紅', { interceptOnly: true });
        const converted = g.directSendScores(blade, ally, 64, new Map(), '亮劍');
        const ordinary = g.directSendScores(blade, ally, 0, new Map());
        return { conversion: raw - converted.sealed, extra: ordinary.sealed - converted.sealed };
    }
    assert.equal(exposure(68, 0.53).conversion, 0);
    assert.equal(exposure(69, 1).conversion, 0);
    const risky = exposure(69, 0.53);
    assert.ok(risky.conversion > exposure(69, 0.8).conversion && risky.extra > 0);
});

test('v69 a match-point collector can wait for a safe receipt, but still takes known wins and can swap to finish', () => {
    function direct(version, incoming, swap, race) {
        const g = supportTable(version, '老槍', '老金', '老鬼', '六姐', '大美女', '情報處長', '刀鋒', '致命香水');
        const [collector, , sender, rival] = g.players;
        collector.intel = [1, 2, 7, 8];
        if (race) rival.intel = [3, 4];
        sender.hand = [incoming];
        collector.hand = swap ? [46] : [];
        g.turn = sender.i;
        g.hiddenColorWeights = () => [0.23, 0.25, 0.52];
        beginEffect(g, g.transmitIntel(sender, incoming, collector.i));
        const blind = g.bot().key;
        const shown = g.transit;
        shown.knownTo.push(collector.i);
        const seen = g.holderDecide(collector, sender).next().value;
        g.prompt = seen;
        return { blind, known: g.bot().key };
    }
    assert.equal(direct(68, 0).blind, 'accept');
    assert.deepEqual(direct(69, 0), { blind: 'reject', known: 'accept' });
    assert.deepEqual(direct(69, 6), { blind: 'reject', known: 'reject' });
    assert.equal(direct(69, 0, true).blind, 'accept');
    assert.equal(direct(69, 0, false, true).blind, 'accept');
});

test('v69 a possible auto-burner matters only in proportion to their chance of taking a survivable black', () => {
    const g = supportTable(69, '老槍', '怪盜九九', '老鬼', '六姐', '大美女', '老金', '刀鋒', '致命香水');
    const [holder, ally, rival] = g.players;
    holder.intel = [0, 1, 6, 7];
    const cost = chance => g.blindEliminationCost(holder, [0.4, 0.1, 0.5],
        [{ player: ally, chance: [0, 0, chance] }], 1000);
    assert.ok(cost(1) > cost(0.5) && cost(0.5) > cost(0));
    const withoutCover = cost(0);
    ally.intel = [8, 9];
    assert.equal(cost(1), withoutCover);
    rival.intel = [3, 4];
    assert.equal(cost(1), 0);
    ally.intel = [];
    assert.ok(cost(1) > 0);
    holder.intel.pop();
    assert.equal(cost(1), 0);
});

test('v69 a blind interception can leave the card with a teammate who clears black, without hiding a known win', () => {
    function response(version, id, known) {
        const g = supportTable(version, '老槍', '怪盜九九', '刀鋒', '老鬼', '大美女', '六姐', '老金', '情報處長');
        const [viewer, ally, sender] = g.players;
        viewer.intel = [1, 2, 7, 8];
        viewer.hand = [28];
        sender.hand = [id];
        g.turn = sender.i;
        g.hiddenColorWeights = () => [0.23, 0.25, 0.52];
        beginEffect(g, g.transmitIntel(sender, id, ally.i));
        choose(g, sender, 'seal');
        const tr = g.transit;
        assert.equal(tr.holder, ally.i);
        if (known) tr.knownTo.push(viewer.i);
        return g.transitActionValue(viewer, viewer, '截獲');
    }
    assert.ok(response(68, 0, false) > 0);
    assert.ok(response(69, 0, false) < 0);
    assert.equal(response(69, 0, false), response(69, 6, false));
    assert.ok(response(69, 0, true) > 0 && response(69, 6, true) < 0);
});

test('v70 a two-black collector prices a fresh hostile swap after a blind intercept using public hand sizes', () => {
    function cost(version, cards, { spent = false, protectedCard = false, cover = false } = {}) {
        const g = supportTable(version, '老槍', '老鬼', '老金', '六姐', '大美女', '情報處長', '刀鋒', '致命香水');
        const [collector, holder, sender, rival] = g.players;
        collector.intel = [0, 1, 6, 7];
        collector.hand = cover ? [28, threatCard('調包', '紅')] : [28];
        rival.hand = cards;
        g.transit = { sender: sender.i, holder: holder.i, knownTo: [], protectedFromSwap: protectedCard, swappedBy: spent ? sender.i : null };
        return g.blindEliminationCost(collector, [0.4, 0.5, 0.1], [{ player: holder, chance: [1, 1, 1] }], 1000, true);
    }
    const black = threatCard('調包', '黑');
    const baseline = cost(69, [black]);
    assert.equal(cost(70, []), baseline);
    assert.ok(cost(70, [black]) > baseline);
    assert.equal(cost(70, [black]), cost(70, [3]));
    assert.ok(cost(70, [3, 4, 5]) > cost(70, [black]));
    assert.equal(cost(70, [black], { spent: true }), baseline);
    assert.equal(cost(70, [black], { protectedCard: true }), baseline);
    assert.equal(cost(70, [black], { cover: true }), 0);
});

test('v70 soy avoids voluntarily feeding 英雄本色 but can allow a return or deliver a third black', () => {
    function send(version, black) {
        const g = supportTable(version, '老鬼', '小馬哥', '情報處長', '六姐', '老槍', '老金', '大美女', '刀鋒');
        const [, ma, rival, , soy] = g.players;
        ma.intel = [7, 8].slice(0, black);
        rival.intel = [9, 10];
        soy.hand = [6];
        g.turn = soy.i;
        g.pile = [0, 1, 2];
        return g.blackReceiptValue(soy, ma, soy);
    }
    assert.ok(send(70, 0) < send(69, 0) && send(70, 0) < 0);
    assert.equal(send(70, 2), send(69, 2));
    assert.ok(send(70, 2) > 0);
    assert.equal(maReturn(70, '怪盜九九').bot().key, 'pass');
});

test('v70 棄卒保帥 weighs the immediate discard and passive draws without inspecting other hands', () => {
    const g = supportTable(70, '老金', '老槍', '大美女', '刀鋒', '六姐', '情報處長', '閃靈', '老鬼');
    const [jin, gun, , , , chief] = g.players;
    jin.hand = [0, 1, 2, 3, 4, 5];
    gun.hand = [12, 13];
    chief.hand = [14, 15, 16];
    const self = g.refillTargetScore(jin, jin);
    const before = g.refillTargetScore(jin, chief);
    gun.hand = [67, 68];
    assert.equal(g.refillTargetScore(jin, chief), before);
    gun.hand = [];
    assert.ok(g.refillTargetScore(jin, chief) > before);
    assert.equal(g.usefulDraws(jin, gun, 8), 4);
    assert.ok(self < g.handSpace(jin));
    assert.ok(g.refillTargetScore(jin, chief) > self);
});

test('v70 調度 chooses a matching card and recipient together, keeping the winning direct', () => {
    const g = supportTable(70, '情報處長', '老金', '大美女', '老槍', '致命香水', '老鬼', '刀鋒', '六姐');
    const [chief, , , , , ghost] = g.players;
    const swap = threatCard('調包', '紅');
    chief.hand = [0, swap, 4];
    ghost.intel = [18, 19];
    g.pile = [21, 22, 23];
    beginEffect(g, g.runTurn(chief));
    choose(g, chief, 'skill/調度');
    assert.equal(g.bot().key, String(ghost.i));
    choose(g, chief, g.bot().key);
    assert.equal(g.bot().key, String(swap));
    choose(g, chief, g.bot().key);
    assert.ok(chief.hand.includes(0) && ghost.hand.includes(swap));
});

test('v70 愛情 prioritizes a lasting burn over a single black the next ally will clear', () => {
    const g = supportTable(70, '大美女', '禮服蒙面人', '老鬼', '刀鋒', '情報處長', '老金', '六姐', '致命香水');
    const [beauty, tux, , , , jin] = g.players;
    tux.intel = [6];
    jin.intel = [7];
    g.pile = [0, 1, 2];
    const { burn } = g.loveChoices(beauty);
    const ordinary = burn(tux);
    assert.ok(burn(jin) > ordinary);
    tux.intel.push(8);
    assert.ok(burn(tux) > ordinary);
    tux.intel = [D.killMarkers[tux.i][0]];
    assert.ok(burn(tux) > ordinary);
});

test('v70 刀鋒 waits on speculative first-round directs without delaying a winning one', () => {
    const g = supportTable(70, '刀鋒', '老槍', '老鬼', '大美女', '六姐', '老金', '黑玫瑰', '致命香水');
    const [blade, target] = g.players;
    blade.hand = [0, 64];
    uncertainSeat(g, blade, target, 0.53, 0.4);
    const score = round => {
        g.roundNo = round;
        return g.directSendScores(blade, target, 0, new Map());
    };
    assert.ok(score(1).open < score(2).open);
    assert.ok(score(1).sealed < score(2).sealed);
    target.intel = [1, 2];
    assert.deepEqual(score(1), score(2));
});

test('v70 血染玫瑰 accounts for automatic removal without losing an immediate elimination', () => {
    const g = supportTable(70, '黑玫瑰', '老鬼', '禮服蒙面人', '大美女', '六姐', '老槍', '閃靈', '老金');
    const [rose, , target] = g.players;
    function options() {
        return g.placeBlackIntel(rose, '血染玫瑰').next().value.options;
    }
    const score = () => options().find(o => o.target === target.i).score;
    const first = score();
    target.roseBurnPending = true;
    assert.ok(score() < first);
    target.intel = [D.roseMarkers[target.i][0], 7];
    assert.equal(options().sort((a, b) => b.score - a.score)[0].target, target.i);
});

test('v70 makes room with a useful spare and keeps the last defense when using 調香', () => {
    const g = supportTable(70, '致命香水', '禮服蒙面人', '老鬼', '老槍', '六姐', '情報處長', '刀鋒', '老金');
    const [perfume, tux] = g.players;
    tux.hand = [28, 29, 6, 7, 8, 9, 10, 11];
    assert.ok(g.interferenceCardCost(tux, 28, 6) < g.interferenceCardCost(tux, 28, 0));
    tux.hand[1] = 3;
    assert.equal(g.interferenceCardCost(tux, 28, 6), g.interferenceCardCost(tux, 28, 0));
    perfume.hand = [26, 14, 34, 44, 4, 5, 21, 22];
    g.pile = [23, 24];
    beginEffect(g, g.drawCards(perfume, 2));
    assert.ok(g.prompt.options.find(o => o.key === 'discard/14').score < 0);
    assert.ok(g.prompt.options.find(o => o.key === 'discard/4').score > 0);
    assert.equal(perfumeContest(70, '老鬼').bot().key, 'pass');
    assert.match(perfumeContest(70, '老鬼', { winning: true }).bot().key, /^swap\//);
});

test('v71 only revises the original hidden direct on its return from an allied address', () => {
    for (const version of [70, 71]) {
        const g = supportTable(version, '情報處長', '老鬼', '六姐', '大美女', '老槍', '致命香水', '刀鋒', '譯電員');
        const [sender, ally, rival, , , viewer] = g.players;
        const tr = g.transit = {
            delivery: '直達', sender: sender.i, holder: ally.i, intended: ally.i, directTarget: ally.i,
            cardId: 0, knownTo: [sender.i], colorClues: [],
            choiceEvidence: { policy: true, actor: sender.i, rows: [{ seat: sender.i, byRole: g.factions.map(() => [0.4, 0.1, 0.5]) }] }
        };
        const weights = () => g.hiddenColorWeights(viewer, sender, tr.delivery, null, g.players[tr.holder]);
        assert.equal(weights()[2], 0.5);
        tr.holder = sender.i;
        tr.forced = true;
        const blind = weights();
        if (version === 70) assert.equal(blind[2], 0.5);
        else {
            assert.ok(blind[2] < 0.1 && blind[0] > 0.4);
            const blue = threatCard('調包', '藍');
            viewer.hand = [blue];
            const score = g.swapValue(viewer, tr, blue);
            assert.ok(score < 0);
            tr.cardId = threatCard('直達情報', '黑');
            assert.deepEqual(weights(), blind);
            assert.equal(g.swapValue(viewer, tr, blue), score);
            sender.intel = D.blackMarkers[sender.i].slice(0, 2);
            tr.knownTo.push(viewer.i);
            assert.ok(g.swapValue(viewer, tr, blue) > 0);
        }
        tr.swappedBy = rival.i;
        assert.equal(weights()[2], 0.5);
        tr.swappedBy = null;
        tr.intended = tr.directTarget = rival.i;
        assert.equal(weights()[2], 0.5);
        tr.publicColor = '黑';
        assert.deepEqual(weights(), [0, 0, 1]);
    }
});

test('v71 leaves a public black for a surviving 小馬哥 to win by eliminating the last rival', () => {
    for (const version of [70, 71]) for (const black of [0, 1]) {
        const g = supportTable(version, '小馬哥', '致命香水', '老鬼', '禮服蒙面人', '六姐', '情報處長', '譯電員', '老槍');
        const [ma, ally, rival] = g.players;
        g.players[3].alive = g.players[6].alive = false;
        ma.intel = [0, 1, ...D.blackMarkers[ma.i].slice(0, black)];
        rival.intel = D.blackMarkers[rival.i].slice(0, 2);
        const cardId = D.cards.find(c => c.delivery === '文本' && c.color === '黑').id;
        const swap = threatCard('調包', '紅');
        ma.hand = [cardId];
        ally.hand = [swap];
        beginEffect(g, g.transmitIntel(ma, cardId));
        while (g.transit.holder !== ma.i) choose(g, g.players[g.prompt.seat], 'reject');
        assert.equal(g.prompt.seat, ally.i);
        const score = g.swapValue(ally, g.transit, swap);
        if (version === 70) {
            assert.ok(score > 800);
            continue;
        }
        assert.equal(g.blackSkillBenefit(ally, ma, ma.role), 1000);
        assert.ok(score < 0);
        assert.equal(g.bot().key, 'pass');
        choose(g, ally, 'pass');
        assert.equal(g.bot().key, String(rival.i));
        choose(g, ma, g.bot().key);
        assert.equal(ma.alive, true);
        assert.equal(rival.alive, false);
        assert.equal(g.winner, ma.role);
    }
});

test('v71 英雄本色 needs a vulnerable last rival and a usable skill to count as a win', () => {
    const g = supportTable(71, '小馬哥', '致命香水', '老鬼', '禮服蒙面人', '六姐', '情報處長', '譯電員', '老槍');
    const [ma, ally, rival] = g.players;
    const value = () => g.blackSkillBenefit(ally, ma, ma.role);
    rival.intel = D.blackMarkers[rival.i].slice(0, 2);
    g.players[3].alive = false;
    assert.ok(value() < 200);
    g.players[6].alive = false;
    rival.intel.pop();
    assert.ok(value() < 200);
    rival.intel.push(D.blackMarkers[rival.i][1]);
    assert.equal(value(), 1000);
    ma.usedRoundSkill = '英雄本色';
    assert.equal(value(), 0);
    ma.usedRoundSkill = null;
    g.setActiveHero(rival, '偽造師');
    assert.ok(value() < 1000);
});

test('v71 the value of an uncertain 英雄本色 finish depends on the observer’s evidence', () => {
    const g = supportTable(71, '小馬哥', '致命香水', '老鬼', '禮服蒙面人', '六姐', '情報處長', '譯電員', '老槍');
    const [ma, ally, target, , other] = g.players;
    g.players[3].alive = g.players[6].alive = false;
    target.intel = D.blackMarkers[target.i].slice(0, 2);
    g.publicClues[target.i].confirmed = g.publicClues[other.i].confirmed = null;
    g.publicClues[target.i].roleEvidence.軍情處 = Math.log(3);
    const chance = g.roleProbs(ally)[target.i].軍情處;
    assert.ok(chance > 0.5 && chance < 1);
    const value = g.blackSkillBenefit(ally, ma, ma.role);
    assert.ok(value >= chance * 1000 && value <= chance * 1000 + (1 - chance) * 150);
    [target.role, other.role] = [other.role, target.role];
    [target.camp, other.camp] = [other.camp, target.camp];
    assert.equal(g.blackSkillBenefit(ally, ma, ma.role), value);
});

test('v71 private roster weights reproduce the viewer’s odds without identifying the real deal', () => {
    const seats = botSeats(8);
    seats[0].ai = seats[1].ai = false;
    const g = new Match(seats, 132, 71);
    assert.ok(g.move(0, { showAllFactions: false }));
    assert.ok(g.move(0, { hero: '老鬼' }));
    assert.equal(g.view(0).roleDeals, undefined);
    assert.ok(g.move(1, { hero: '六姐' }));
    const hidden = g.view(0);
    assert.equal(g.view(1).roleDeals, undefined);
    assert.equal(g.view(-1).roleDeals, undefined);
    assert.ok(hidden.roleDeals.length > 1);
    const compare = (deals, probs) => {
        for (const [code] of deals) {
            assert.equal([...code].sort().join(''), '00011122');
            assert.equal(g.factions[code[0]], g.players[0].role);
            assert.notEqual(code[1], '2');
        }
        for (const [i, row] of probs.entries()) for (const role of g.factions) {
            const chance = deals.reduce((n, [code, weight]) => n + (g.factions[code[i]] === role ? weight : 0), 0);
            assert.ok(Math.abs(chance - row[role]) < 1e-12);
        }
    };
    compare(hidden.roleDeals, hidden.roleProbs);
    const history = hidden.rolePredictions.filter(p => p.deals);
    assert.ok(history.length > 0);
    for (const { deals, probs } of history) compare(deals, probs);
    assert.deepEqual(Match.replay(g.record()).view(0).roleDeals, hidden.roleDeals);
    assert.doesNotMatch(JSON.stringify(g.record()), /roleDeals|campMarks|rolePredictions/);
    // Changing two unobserved roles while keeping public facts fixed must not tell the viewer.
    const rival = g.players.find(p => p.ai && p.role !== g.players[1].role && p.role !== '打醬油');
    [rival.role, g.players[1].role] = [g.players[1].role, rival.role];
    assert.deepEqual(g.predictionFor(g.players[0], false).deals, hidden.roleDeals);
});

test('v72 攻守兼備 counts successful interference per player turn, including the sender’s own turn', () => {
    for (const version of [71, 72]) {
        const g = supportTable(version, '致命香水', '老鬼', '六姐');
        const [perfume, next] = g.players;
        perfume.hand = [0, 1, 2];
        g.pile = D.cards.slice(10, 30).map(c => c.id);
        const first = version === 72 ? 3 : 2;
        const interfere = action => beginEffect(g, g.afterInterference(perfume, { sender: g.turn }, action));
        const draws = () => g.events.filter(e => e.kind === 'draw' && e.seat === perfume.i).map(e => e.count);
        beginEffect(g, g.canceledCardSkill(perfume, '調包'));
        assert.equal(g.usedTurnSkill(perfume), undefined);
        interfere('截獲');
        assert.match(g.prompt.text, new RegExp('調香.*至多 ' + first + ' 張'));
        choose(g, perfume, 'pass');
        assert.equal(g.view(0).players[0].usedTurnSkill, version === 72 ? '攻守兼備' : undefined);
        interfere('調虎離山');
        assert.match(g.prompt.text, /調香.*至多 2 張/);
        choose(g, perfume, 'pass');
        assert.deepEqual(draws(), [first, 2]);
        beginEffect(g, g.runTurn(next));
        assert.equal(g.view(0).players[0].usedTurnSkill, undefined);
        interfere('退回');
        assert.match(g.prompt.text, new RegExp('調香.*至多 ' + first + ' 張'));
        for (let i = 0; i < first; i++) choose(g, perfume, 'discard/' + i);
        assert.deepEqual(draws(), [first, 2, first]);
        interfere('調包');
        assert.match(g.prompt.text, /調香.*至多 2 張/);
        choose(g, perfume, 'pass');
        assert.equal(perfume.hand.length, 8);
    }
});

test('v72 a capped first 攻守兼備 still consumes the bonus, independently for each copy of the skill', () => {
    const g = supportTable(72, '致命香水', '千面人', '老鬼');
    const [p, copy, sender] = g.players;
    g.setActiveHero(copy, p.hero);
    p.hand = D.cards.slice(0, 8).map(c => c.id);
    g.pile = [11, 10, 9, 8];
    beginEffect(g, g.afterInterference(p, { sender: sender.i }, '調包'));
    choose(g, p, 'pass');
    assert.equal(g.events.at(-1).count, 0);
    assert.equal(g.perfumeDrawCount(p), 2);
    beginEffect(g, g.afterInterference(copy, { sender: sender.i }, '截獲'));
    assert.deepEqual(copy.hand, [8, 9, 10]);
});

test('棄卒保帥 pays Jin after another seat refills, once per turn and subject to his own limit', () => {
    for (const [version, self, held, full, bonus] of [
        [71, false, 3, false, 0], [72, false, 3, false, 2], [72, false, 7, false, 1],
        [72, false, 8, false, 0], [72, false, 3, true, 2], [72, true, 3, false, 0],
        [82, false, 3, false, 2], [83, false, 3, false, 3], [83, false, 3, true, 3],
        [83, false, 6, false, 2], [83, false, 7, false, 1], [83, false, 8, false, 0], [83, true, 3, false, 0]
    ]) {
        const g = jinTable(version, '老鬼');
        const [jin, ally] = g.players;
        jin.hand = D.cards.slice(0, held).map(c => c.id);
        ally.hand = D.cards.slice(8, full ? 16 : 14).map(c => c.id);
        const target = self ? jin : ally;
        const deck = D.cards.slice(16, 30).map(c => c.id), start = jin.hand.slice();
        g.pile = deck.slice().reverse();
        const count = g.handSpace(target);
        const trigger = () => beginEffect(g, g.afterInterference(ally, { sender: jin.i }, '截獲'));
        trigger();
        if (version === 83) assert.match(g.prompt.text, /指定他人.*再摸三張牌.*已滿/);
        choose(g, jin, target.i);
        assert.equal(target.hand.length, 8);
        assert.deepEqual(jin.hand, start.concat(self ? deck.slice(0, count) : deck.slice(count, count + bonus)));
        assert.deepEqual(g.pile, deck.slice(count + bonus).reverse());
        trigger();
        assert.equal(g.prompt, null);
        assert.equal(g.events.filter(e => e.kind === 'skill' && e.skill === '棄卒保帥').length, 1);
        if (self) assert.deepEqual(g.events.filter(e => e.kind === 'draw').map(e => e.count), [count]);
    }
});

test('v72 調香 finishes before the bonus for 棄卒保帥 and does not consume 攻守兼備', () => {
    const g = jinTable(72, '致命香水');
    const [jin, perfume] = g.players;
    perfume.hand = [10, 11, 12, 13, 14, 15, 16];
    g.pile = [24, 23, 22, 21, 20];
    beginEffect(g, g.triggerQizu(jin));
    choose(g, jin, perfume.i);
    assert.match(g.prompt.text, /調香.*至多 1 張/);
    assert.equal(jin.hand.length, 6);
    choose(g, perfume, 'discard/10');
    assert.deepEqual(perfume.hand.slice(-2), [20, 21]);
    assert.deepEqual(jin.hand.slice(-2), [22, 23]);
    assert.equal(g.perfumeDrawCount(perfume), 3);
});

test('v72 血染玫瑰 grants one draw per placement, separate from normal draws, for three uses only', () => {
    for (const version of [71, 72]) {
        const g = supportTable(version, '黑玫瑰', '老鬼', '六姐', '大美女');
        const [rose] = g.players;
        g.pile = D.cards.slice(10, 30).map(c => c.id);
        for (const [i, key] of ['pass', '1', '2', '3', null].entries()) {
            const before = g.events.length;
            rose.hand = [];
            beginEffect(g, g.runTurn(rose));
            if (key) choose(g, rose, key);
            assert.equal(rose.roseUsesLeft, Math.max(0, 3 - i));
            assert.equal(g.phase, '佈局');
            const draws = g.events.slice(before).filter(e => e.kind === 'draw').map(e => e.count);
            assert.deepEqual(draws, version === 72 && i > 0 && i < 4 ? [1, 2] : [2]);
        }
    }
});

test('v72 BOTs count usable bonus draws without rewarding pointless interference or overflow', () => {
    const g = perfumeContest(72, '老鬼');
    const [, perfume] = g.players;
    const gain = impact => g.interferenceDrawValue(perfume, g.transit, '調包', impact);
    assert.equal(gain(0), 0);
    assert.equal(gain(20), 6);
    assert.equal(g.usedTurnSkill(perfume), undefined, 'scoring must not spend the first activation');
    perfume.lastPerfumeTurn = g.turnNo;
    assert.equal(gain(20), 3);
    const table = jinTable(72, '老鬼');
    const [jin, ally] = table.players;
    const score = () => table.refillTargetScore(jin, ally);
    const before = score();
    assert.ok(table.refillBonusValue(jin) > 0);
    jin.hand.push(30, 31);
    assert.equal(table.refillBonusValue(jin), 0);
    assert.ok(score() < before);
    const roseGame = supportTable(72, '黑玫瑰', '老鬼', '六姐');
    const [rose] = roseGame.players;
    const roseScore = () => roseGame.placeBlackIntel(rose, '血染玫瑰').next().value.options.find(o => o.target === 2).score;
    const extra = roseScore();
    rose.hand = [0, 1, 2, 3, 4, 5];
    assert.equal(extra - roseScore(), 3);
});

test('v72 a recorded game with all three draw bonuses replays the same hands and reports', () => {
    const opening = {
        roles: D.roles.slice(),
        heroes: ['黑玫瑰', '老金', '老鬼', '致命香水', '六姐', '大美女', '老槍', '情報處長'],
        firstSeat: 0
    };
    const g = new Match(botSeats(8), 4, 72, opening);
    while (g.prompt && !g.winner && g.actions.length < 2000) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.ok(g.winner);
    for (const skill of ['血染玫瑰', '攻守兼備', '棄卒保帥']) {
        assert.ok(g.events.some(e => e.kind === 'skill' && e.skill === skill &&
            (skill !== '棄卒保帥' || e.target !== e.seat)), skill);
    }
    const replay = Match.replay(g.record());
    assert.deepEqual(replay.events, g.events);
    assert.deepEqual(replay.players, g.players);
    assert.deepEqual(replay.pile, g.pile);
    assert.equal(replay.rng, g.rng);
});

test('v73 removes 真偽莫辨 and keeps three red, three blue and four black swaps across fresh decks', () => {
    const old = D.cardsForVersion(72);
    assert.equal(old.filter(c => c.name === '真偽莫辨').length, 3);
    const swaps = deck => ['紅', '藍', '黑'].map(color => deck.filter(c => c.name === '調包' && c.color === color).length);
    assert.deepEqual(swaps(old), [5, 5, 4]);
    assert.deepEqual(swaps(D.cardsForVersion(73)), [3, 3, 4]);
    assert.deepEqual(D.cardsForVersion(73), old.filter(c => c.name !== '真偽莫辨' && ![49, 50, 54, 55].includes(c.id)));
    const cards = D.cardsForVersion(73);
    assert.deepEqual(['紅', '藍', '黑'].map(color => cards.filter(c => c.color === color).length), [16, 16, 24]);
    assert.match(D.skillsForVersion(72).陰謀, /真偽莫辨/);
    assert.doesNotMatch(D.skillsForVersion(73).陰謀, /真偽莫辨/);
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 132, 73);
    const ids = cards.map(c => c.id);
    assert.equal(g.massDealRate, 0);
    assert.equal(g.swapRate, 10 / 56);
    assert.deepEqual(g.swapColorRates, [0.3, 0.3, 0.4]);
    assert.deepEqual(g.pile.slice().sort((a, b) => a - b), ids);
    g.discard.push(...g.pile.splice(0));
    const fresh = [g.takeFromPile(), ...g.pile];
    assert.deepEqual(fresh.map(id => g.cards[id].originalFace).sort((a, b) => a - b), ids);
    assert.equal(g.discard.length, 56);
});

test('v73 can replay a v72 真偽莫辨 with retired swaps and an ordinary v73 deal', () => {
    for (const version of [72, 73]) {
        const g = new Match(botSeats(8), 1, version, poolRow);
        assert.equal(g.players.some(p => p.hand.includes(49)), version === 72);
        while (g.prompt && !g.winner && g.actions.length < 100) assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.equal(g.events.some(e => e.kind === 'zhenwei'), version === 72);
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.view(0), g.view(0));
        assert.deepEqual(replay.players, g.players);
        assert.deepEqual(replay.pile, g.pile);
        assert.equal(replay.rng, g.rng);
    }
});

function swapTable(version = 73, thief = '老槍', holder = '黑玫瑰') {
    const g = supportTable(version, holder, '小馬哥', thief, '閃靈', '大美女', '禮服蒙面人', '老鬼', '情報處長');
    const [p, ally, foe] = g.players;
    p.hand = [51, 3, 4, 5, 0];
    return { g, p, ally, foe };
}

test('v73 discards the rival swap before 拷問 samples the two remaining cards, only if it can still fire', () => {
    for (const [version, status, drop] of [[72, 'ready', 6], [73, 'ready', 51], [73, 'spent', 6], [73, 'full', 6]]) {
        const { g, p, foe } = swapTable(version, '六姐');
        p.hand = [51, 3, 6];
        g.turn = foe.i;
        g.pile = [21, 22];
        if (status === 'spent') foe.lastInterrogationTurn = g.turnNo;
        if (status === 'full') foe.hand = [0, 1, 2, 7, 8, 9, 10, 11];
        beginEffect(g, g.resolveProbe(foe, 63, p));
        assert.equal(g.bot().key, String(drop), version + ' ' + status);
        choose(g, p, drop);
        if (status === 'ready') {
            assert.match(g.prompt.text, /拷問/);
            choose(g, foe, 'yes');
            assert.equal(foe.hand.includes(51), version === 72);
        }
    }
});

test('v73 voluntary discard weighs upcoming 合謀, room after drawing, competing victims and danger to allies', () => {
    function decision(change, version = 73) {
        const table = swapTable(version);
        change?.(table);
        const { g, p } = table;
        beginEffect(g, g.endTurnDiscard(p, 2));
        return g.bot().key;
    }
    assert.equal(decision(null, 72), 'pass');
    assert.equal(decision(), 'discard/51');
    assert.equal(decision(({ foe }) => { foe.hand = [6, 7, 8, 9, 10, 11]; }), 'pass');
    assert.equal(decision(({ foe }) => { foe.alive = false; }), 'pass');
    assert.equal(decision(({ g }) => { g.players[4].hand = [6, 7, 8]; }), 'pass');
    // 小馬哥 can clear an ordinary black on his turn, but cannot wait after a third.
    assert.equal(decision(({ ally }) => { ally.intel = D.blackMarkers[ally.i].slice(0, 1); }), 'discard/51');
    assert.equal(decision(({ ally }) => { ally.intel = D.blackMarkers[ally.i].slice(0, 2); }), 'pass');
    assert.equal(decision(({ g, ally }) => {
        g.setActiveHero(ally, '偽造師');
        ally.intel = D.blackMarkers[ally.i].slice(0, 2);
    }), 'discard/51');
});

test('v73 調香 protects a two-black ally and 偷天 requires transferable intel and two free slots', () => {
    for (const danger of [false, true]) {
        const { g, p, ally } = swapTable(73, '老槍', '致命香水');
        p.hand = [51, 3];
        if (danger) ally.intel = D.blackMarkers[ally.i].slice(0, 2);
        beginEffect(g, g.drawCards(p, 1));
        assert.equal(g.bot().key, danger ? 'pass' : 'discard/51');
    }
    const { g, p, foe } = swapTable(73, '貝雷帽');
    p.hand = [51, 3];
    const decision = () => {
        beginEffect(g, g.endTurnDiscard(p, 2));
        return g.bot().key;
    };
    assert.equal(decision(), 'pass');
    p.intel = [1];
    assert.equal(decision(), 'discard/51');
    foe.hand = [4, 5, 6, 7, 8, 9, 10];
    assert.equal(decision(), 'pass');
});

test('v73 only uses visible hand sizes and the holder’s own camp clues to price possible theft', () => {
    function reserve(hiddenAlly, known) {
        const { g, p, ally, foe } = swapTable();
        g.publicClues[foe.i].confirmed = g.publicClues[ally.i].confirmed = null;
        if (hiddenAlly) {
            [ally.role, foe.role] = [foe.role, ally.role];
            for (const q of [ally, foe]) q.camp = D.camps[q.role];
        }
        foe.hand = hiddenAlly ? [6, 7] : [46, 47];
        if (known) p.probeResults.set(foe.i, { role: foe.role });
        return g.discardKeepValue(p, 51);
    }
    const unknown = reserve(true, false);
    assert.equal(unknown, reserve(false, false));
    assert.ok(reserve(true, true) > unknown);
    assert.ok(reserve(false, true) < unknown);
});

test('v73 values backup answers, rival match point and a friendly 線報員 without devaluing other cards', () => {
    const { g, p, ally, foe } = swapTable();
    const keep = () => g.discardKeepValue(p, 51);
    const base = keep();
    foe.intel = [21, 22];
    assert.ok(keep() < base);
    foe.intel = [];
    g.setActiveHero(ally, '線報員');
    ally.intel = [1, 2];
    assert.ok(keep() > base);
    ally.intel = [];
    p.hand.push(56);
    const blackBackup = keep();
    p.hand[p.hand.length - 1] = 46;
    assert.ok(keep() < blackBackup);
    for (const [q, id] of [[p, 46], [p, 56], [p, 6], [ally, 51], [g.players[4], 51]]) {
        q.hand = [id];
        assert.equal(g.discardKeepValue(q, id, 2.5), g.handKeepValue(q, id, true) + 2.5);
    }
});

test('v73 a blue BOT facing a red 六姐 drops the red swap even with camps still hidden', () => {
    const g = supportTable(73, '六姐', '小馬哥', '黑玫瑰', '閃靈', '大美女', '禮服蒙面人', '老鬼', '情報處長');
    const [six, , blue] = g.players;
    for (const clue of g.publicClues) clue.confirmed = null;
    blue.hand = [46, 0, 6];
    beginEffect(g, g.resolveProbe(six, 63, blue));
    assert.equal(g.bot().key, '46');
});

test('v74 restores one red and blue swap and deals four of each color on every refill', () => {
    const deck = D.cardsForVersion(74);
    assert.deepEqual(D.cardsForVersion(79), deck);
    assert.equal(deck.length, 58);
    assert.deepEqual(deck.filter(c => !D.cardsForVersion(73).includes(c)).map(c => c.id), [49, 54]);
    assert.deepEqual(deck.filter(c => c.id !== 49 && c.id !== 54), D.cardsForVersion(73));
    assert.deepEqual(['紅', '藍', '黑'].map(color => deck.filter(c => c.color === color && c.name === '調包').length), [4, 4, 4]);
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 132, 74);
    assert.equal(g.massDealRate, 0);
    assert.equal(g.swapRate, 12 / 58);
    assert.deepEqual(g.swapColorRates, [1 / 3, 1 / 3, 1 / 3]);
    const ids = deck.map(c => c.id);
    assert.deepEqual(g.pile.slice().sort((a, b) => a - b), ids);
    g.discard.push(...g.pile.splice(0));
    const fresh = [g.takeFromPile(), ...g.pile];
    assert.deepEqual(fresh.map(id => g.cards[id].originalFace).sort((a, b) => a - b), ids);
});

function collusionTable(hand = [0, 6, 7], victim = [3, 4]) {
    const g = supportTable(74, '老槍', '大美女', '老金', '黑玫瑰', '小馬哥', '老鬼', '六姐', '禮服蒙面人');
    const [gun, , target] = g.players;
    gun.hand = hand;
    target.hand = victim;
    g.pile = [10, 11, 8, 9];
    beginEffect(g, g.runTurn(gun));
    return { g, gun, target };
}

test('v74 合謀 is optional at all six phases, cancelling and passing never spend the one use', () => {
    for (const phase of ['摸牌', '佈局', '傳遞', '爭奪', '結算', '棄牌', null]) {
        const { g, gun, target } = collusionTable();
        const seen = [];
        let used = false;
        while (g.prompt) {
            const actor = g.players[g.prompt.seat];
            if (g.prompt.options.some(o => o.key === 'skill/合謀')) {
                assert.equal(actor, gun);
                assert.equal(used, false);
                seen.push(g.phase);
                if (g.phase === phase) {
                    const rng = g.rng;
                    choose(g, gun, 'skill/合謀');
                    assert.deepEqual(g.prompt.options.map(o => o.key), ['2', 'cancel']);
                    choose(g, gun, 'cancel');
                    assert.equal(g.rng, rng);
                    assert.equal(g.view(0).players[0].usedTurnSkill, undefined);
                    choose(g, gun, 'skill/合謀');
                    choose(g, gun, target.i);
                    assert.deepEqual(target.hand, []);
                    assert.ok(gun.hand.includes(3) && gun.hand.includes(4));
                    assert.equal(g.view(0).players[0].usedTurnSkill, '合謀');
                    assert.equal(g.collusionOption(gun), null);
                    used = true;
                    continue;
                }
            }
            if (actor !== gun) choose(g, actor, 'accept');
            else if (g.phase === '佈局') choose(g, gun, g.prompt.options.some(o => o.key === 'send/0') ? 'send/0' : '2');
            else choose(g, gun, 'pass');
        }
        assert.equal(used, !!phase, phase);
        if (!phase) assert.deepEqual(seen, ['摸牌', '佈局', '傳遞', '爭奪', '結算', '棄牌']);
        assert.equal(g.events.filter(e => e.skill === '合謀' && e.target != null).length, Number(used));
        assert.deepEqual(target.intel, [0]);
    }
});

test('v74 合謀 can take a swap in 爭奪 and play it immediately on the same intel', () => {
    const { g, gun, target } = collusionTable([0, 6, 7], [51]);
    choose(g, gun, 'pass');
    choose(g, gun, 'send/0');
    choose(g, gun, target.i);
    choose(g, gun, 'pass');
    choose(g, target, 'accept');
    choose(g, target, 'pass');
    assert.equal(g.phase, '爭奪');
    choose(g, gun, 'skill/合謀');
    choose(g, gun, target.i);
    assert.equal(g.transit.cardId, 0);
    assert.equal(g.prompt.seat, gun.i);
    choose(g, gun, 'swap/51');
    assert.deepEqual(target.intel, [51]);
    assert.ok(g.discard.includes(0));
});

test('v74 a full hand can send first, then use 合謀 for the one available slot', () => {
    const { g, gun, target } = collusionTable([0, 1, 2, 6, 7, 12, 13, 14], [3, 4, 5]);
    assert.equal(g.phase, '佈局');
    assert.equal(g.move(0, { key: 'skill/合謀' }), false);
    choose(g, gun, 'send/0');
    choose(g, gun, target.i);
    assert.equal(g.phase, '傳遞');
    choose(g, gun, 'skill/合謀');
    assert.match(g.prompt.options[0].label, /可抽 1 張/);
    choose(g, gun, target.i);
    assert.equal(gun.hand.length, 8);
    assert.equal(target.hand.length, 2);
    assert.equal(g.prompt.seat, target.i);
    assert.equal(g.transit.cardId, 0);
});

test('v74 muting 合謀 prompts leaves the manual button available and resets next turn', () => {
    const { g, gun, target } = collusionTable();
    choose(g, gun, 'skip/合謀');
    assert.ok(g.prompt.options.some(o => o.key === 'skill/合謀'));
    choose(g, gun, 'send/0');
    choose(g, gun, target.i);
    assert.equal(g.prompt.seat, target.i);
    choose(g, target, 'accept');
    assert.equal(g.phase, '棄牌');
    choose(g, gun, 'skill/合謀');
    choose(g, gun, target.i);
    choose(g, gun, 'pass');
    assert.equal(g.prompt, null);
    target.hand = [5];
    beginEffect(g, g.runTurn(gun));
    assert.equal(g.phase, '摸牌');
    assert.ok(g.prompt.options.some(o => o.key === 'skill/合謀'));
    assert.equal(g.view(0).players[0].usedTurnSkill, undefined);
});

test('v74 合謀 requires an eligible hand and own turn, including when copied by 千面人', () => {
    const { g, gun, target } = collusionTable([0], []);
    assert.equal(g.phase, '佈局');
    assert.equal(g.collusionOption(gun), null);
    target.hand = [3, 4];
    target.alive = false;
    assert.equal(g.collusionOption(gun), null);
    target.alive = true;
    g.turn = target.i;
    assert.equal(g.collusionOption(gun), null);
    assert.ok(g.playSpecialSkill(gun, '合謀').next().done);
    assert.deepEqual(target.hand, [3, 4]);

    const copyGame = supportTable(74, '千面人', '老槍', '老金', '黑玫瑰', '小馬哥', '老鬼', '六姐', '禮服蒙面人');
    const [copy, original, victim] = copyGame.players;
    victim.hand = [0, 1];
    copyGame.pile = [2, 3, 4, 5];
    beginEffect(copyGame, copyGame.runTurn(copy));
    choose(copyGame, copy, 'skill/易容');
    choose(copyGame, copy, original.i);
    choose(copyGame, copy, 'skill/合謀');
    choose(copyGame, copy, victim.i);
    assert.equal(copyGame.view(0).players[0].usedTurnSkill, '合謀');
    assert.equal(copyGame.collusionOption(copy), null);
    assert.equal(copyGame.collusionOption(original), null);
});

test('v74 BOT waits for two slots and avoids stripping a confirmed teammate', () => {
    const { g, gun, target } = collusionTable([0, 1, 2, 6, 7]);
    assert.equal(g.bot().key, 'pass');
    choose(g, gun, 'pass');
    assert.equal(g.handSpace(gun), 1);
    assert.notEqual(g.bot().key, 'skill/合謀');
    choose(g, gun, 'send/0');
    choose(g, gun, target.i);
    assert.equal(g.bot().key, 'skill/合謀');
    choose(g, gun, g.bot().key);
    assert.equal(g.bot().key, String(target.i));

    const { g: other, gun: self } = collusionTable([0], []);
    other.players[1].hand = [3, 4];
    beginEffect(other, other.runTurn(self));
    assert.equal(other.bot().key, 'pass');
});

test('v74 a rival can wait for the send to steal a swap, unless 合謀 is already spent', () => {
    for (const version of [73, 74]) {
        const { g, p, foe } = swapTable(version);
        foe.hand = [6, 7, 8, 9, 10, 11, 12, 13];
        const risk = () => g.swapTheftRisk(p, foe.role, g.roleProbs(p), null, p.hand.length);
        assert.equal(risk() > 0, version === 74);
        g.turn = foe.i;
        g.phase = '佈局';
        assert.equal(risk() > 0, version === 74);
        g.phase = '傳遞';
        assert.equal(risk(), 0);
        foe.hand.pop();
        assert.equal(risk() > 0, version === 74);
        foe.lastCollusionTurn = g.turnNo;
        assert.equal(risk(), 0);
    }
});

test('v74 replay resumes a cancelled or pending 合謀 and preserves the v73 automatic target step', () => {
    const opening = { ...poolRow, heroes: ['老槍', '閃靈', '黑玫瑰', '小馬哥', '老鬼', '六姐', '貝雷帽', '刀鋒'], firstSeat: 0 };
    for (const version of [73, 74]) {
        const g = new Match(botSeats(8), 2125, version, opening);
        const gun = g.players[0];
        assert.equal(g.phase, version === 74 ? '摸牌' : '佈局');
        if (version === 73) {
            assert.ok(g.prompt.options.every(o => o.target != null));
            assert.equal(g.move(0, { key: 'pass' }), false);
        }
        const keys = version === 74 ? ['pass', 'skill/合謀', 'cancel', 'skill/合謀', '2'] : ['2'];
        for (const key of keys) {
            choose(g, gun, key);
            const replay = Match.replay(g.record());
            assert.deepEqual(replay.prompt, g.prompt);
            assert.deepEqual(replay.players, g.players);
            assert.deepEqual(replay.events, g.events);
            assert.equal(replay.rng, g.rng);
        }
        assert.equal(gun.hand.length, 7);
    }
});

function beretTable(version = 75) {
    const g = supportTable(version, '貝雷帽', '老鬼', '老金', '大美女', '怪盜九九', '黑玫瑰', '六姐', '譯電員');
    const [beret, ally, rival] = g.players;
    ally.intel = [0, 1];
    ally.hand = [12, 13];
    rival.hand = [14, 15];
    g.pile = [16, 17, 18];
    g.phase = '摸牌';
    return { g, beret, ally, rival };
}

test('v75 偷天 leaves allied intel in play and can target someone with no intel for exactly one hand card', () => {
    const { g, beret, ally, rival } = beretTable();
    const dead = g.players[3];
    dead.alive = false;
    dead.intel = [4];
    dead.hand = [19];
    beret.intel = [3];
    beginEffect(g, g.runTurn(beret));
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', 'hand', 'pass']);
    assert.equal(g.bot().key, 'hand');
    assert.equal(g.move(0, { key: '2' }), false);
    const rng = g.rng;
    choose(g, beret, 'hand');
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '2', 'cancel']);
    assert.equal(g.move(0, { key: '0' }), false);
    assert.equal(g.move(0, { key: '3' }), false);
    assert.equal(g.move(0, { key: '4' }), false);
    assert.equal(g.bot().key, '2');
    choose(g, beret, 'cancel');
    assert.equal(g.rng, rng);
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', 'hand', 'pass']);
    choose(g, beret, 'hand');
    g.random = () => 0.75;
    choose(g, beret, rival.i);
    assert.deepEqual(ally.intel, [0, 1]);
    assert.deepEqual(ally.hand, [12, 13]);
    assert.deepEqual(beret.intel, [3]);
    assert.deepEqual(rival.hand, [14]);
    assert.deepEqual(beret.hand, [15, 18, 17]);
    assert.equal(g.phase, '佈局');
    const view = g.view(ally.i);
    const events = view.events.filter(e => e.skill === '偷天');
    assert.equal(events.length, 1);
    assert.deepEqual(events[0].targets, [rival.i]);
    assert.equal(events[0].card, undefined);
    assert.equal(view.players[0].hand, undefined);
    assert.equal(g.move(0, { key: 'hand' }), false);
});

test('v75 hand-only 偷天 depends on public eligible colors, never the acting faction or hidden cards', () => {
    for (const [intel, enabled] of [[[0], true], [[3, 4], true], [[0, 3], false], [[6], false], [[], false]]) {
        const { g, beret, ally, rival } = beretTable();
        ally.intel = intel;
        rival.intel = [7];
        beginEffect(g, g.takeTableIntel(beret));
        assert.equal(!!g.prompt?.options.some(o => o.key === 'hand'), enabled, String(intel));
        if (!intel.length || intel[0] === 6) assert.equal(g.prompt, null);
    }
    const { g, beret, ally, rival } = beretTable();
    rival.intel = [3];
    beginEffect(g, g.takeTableIntel(beret));
    assert.equal(g.prompt.options.some(o => o.key === 'hand'), false);
    rival.intel = [2];
    beginEffect(g, g.takeTableIntel(beret));
    const original = g.prompt.options;
    assert.ok(original.some(o => o.key === 'hand'));
    ally.hand = [21, 22];
    rival.hand = [23, 24];
    beginEffect(g, g.takeTableIntel(beret));
    assert.deepEqual(g.prompt.options, original);
    ally.hand = rival.hand = [];
    beginEffect(g, g.takeTableIntel(beret));
    assert.equal(g.prompt.options.some(o => o.key === 'hand'), false);
});

test('v75 keeps the original same-seat pair, including the choice between multiple intel cards', () => {
    for (const version of [74, 75]) {
        const { g, beret, ally, rival } = beretTable(version);
        ally.intel = [];
        rival.intel = [3, 4];
        beginEffect(g, g.takeTableIntel(beret));
        assert.equal(g.prompt.options.some(o => o.key === 'hand'), version === 75);
        assert.equal(g.bot().key, String(rival.i));
        choose(g, beret, rival.i);
        assert.deepEqual(g.prompt.options.map(o => o.key), ['3', '4', 'pass']);
        choose(g, beret, 4);
        assert.deepEqual(rival.intel, [3]);
        assert.equal(rival.hand.length, 1);
        assert.deepEqual(ally.hand, [12, 13]);
        assert.equal(beret.hand[0], 4);
        assert.equal(beret.hand.length, 2);
        assert.equal(g.prompt, null);
    }
    assert.doesNotMatch(D.skillsForVersion(74).偷天, /只有一種顏色/);
    assert.match(D.skillsForVersion(75).偷天, /只有一種顏色/);
});

test('v75 偷天 uses the last slot for one card, can decline, and never exceeds the hand limit', () => {
    for (const key of ['hand', '1', 'pass', null]) {
        const { g, beret, ally, rival } = beretTable();
        ally.intel = [0];
        beret.hand = [20, 21, 22, 23, 24, 25, 26];
        if (!key) beret.hand.push(27);
        beginEffect(g, g.takeTableIntel(beret));
        if (key) choose(g, beret, key);
        if (key === 'hand') choose(g, beret, rival.i);
        assert.equal(g.prompt, null);
        assert.equal(beret.hand.length, key === 'pass' ? 7 : 8);
        assert.deepEqual(ally.intel, key === '1' ? [] : [0]);
        assert.deepEqual(ally.hand, [12, 13]);
        assert.equal(rival.hand.length, key === 'hand' ? 1 : 2);
    }
});

test('v75 discard risk follows the hand-only option even without intel in front of the victim', () => {
    for (const version of [74, 75]) {
        const { g, p, ally, foe } = swapTable(version, '貝雷帽');
        const risk = () => g.swapTheftRisk(p, foe.role, g.roleProbs(p), null, p.hand.length);
        foe.hand = [6, 7, 8, 9, 10, 11, 12];
        assert.equal(risk(), 0);
        ally.intel = [1];
        assert.equal(risk() > 0, version === 75);
        ally.intel.push(14);
        assert.equal(risk(), 0);
    }
});

test('v75 replays pending, cancelled and completed hand-only 偷天 with a blue ally holding the sole blue intel', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 182, 75, null);
    assert.ok(g.move(0, { hero: '貝雷帽' }));
    while (g.prompt && g.turnNo <= 2 && !g.prompt.options.some(o => o.key === 'hand'))
        assert.ok(g.move(g.prompt.seat, g.bot()));
    const [beret, , rival, , , , , ally] = g.players;
    assert.equal(beret.role, '軍情處');
    assert.equal(ally.role, beret.role);
    assert.deepEqual(ally.intel, [52]);
    for (const key of ['hand', 'cancel', 'hand', '2']) {
        choose(g, beret, key);
        const copy = Match.replay(JSON.parse(JSON.stringify(g.record())));
        assert.deepEqual(copy.view(0), g.view(0));
        assert.deepEqual(copy.players, g.players);
        assert.equal(copy.rng, g.rng);
    }
    assert.deepEqual(ally.intel, [52]);
    assert.equal(ally.hand.length, 4);
    assert.equal(rival.hand.length, 2);
});

function ghostSniperTable(version = 77, friendly = false) {
    const g = supportTable(version, '老鬼', '六姐', friendly ? '情報處長' : '閃靈', '老槍',
        '大美女', friendly ? '閃靈' : '情報處長', '老金', '禮服蒙面人');
    const [ghost, ally, , rival] = g.players;
    const flash = g.players.find(p => p.hero === '閃靈');
    const play = () => {
        g.prompt = { seat: ghost.i, options: g.buildPlayOptions(ghost) };
        return g.bot().key;
    };
    ghost.hand = [2, 4];
    return { g, ghost, ally, rival, flash, play };
}

test('v77 鬼手 waits on a hostile 狙擊 for self or an ally, unless the sniper is out of play', () => {
    for (const self of [true, false]) {
        for (const shots of [1, 2]) {
            const { ghost, ally, flash, play } = ghostSniperTable();
            (self ? ghost : ally).intel = [0, 1];
            flash.sniperUsesLeft = shots;
            assert.notEqual(play(), 'skill/鬼手');
            flash.sniperUsesLeft = 0;
            assert.equal(play(), 'skill/鬼手');
            flash.sniperUsesLeft = shots;
            flash.alive = false;
            assert.equal(play(), 'skill/鬼手');
        }
    }
    for (const [version, friendly] of [[76, false], [77, true]]) {
        const { ghost, play } = ghostSniperTable(version, friendly);
        ghost.intel = [0, 1];
        assert.equal(play(), 'skill/鬼手');
    }
});

test('v77 鬼手 uses the ghost’s evidence about 閃靈 without reading hidden roles', () => {
    const { g, ghost, flash } = ghostSniperTable();
    const other = g.players[5];
    ghost.intel = [0, 1];
    g.publicClues[flash.i].confirmed = g.publicClues[other.i].confirmed = null;
    const value = () => g.ghostCardValue(ghost, ghost, 2);
    const uncertain = value();
    [flash.role, other.role] = [other.role, flash.role];
    g.policyRevision++;
    assert.equal(value(), uncertain);
    ghost.probeResults.set(flash.i, { role: ghost.role });
    assert.ok(value() > uncertain);
    ghost.probeResults.set(flash.i, { role: other.role });
    assert.ok(value() < uncertain);
});

test('v77 鬼手 accounts for 狙擊 rescuing a two-black target including 閃靈 herself', () => {
    for (const selfSave of [false, true]) {
        const { ghost, flash, rival, play } = ghostSniperTable();
        (selfSave ? flash : rival).intel = [7, 8];
        ghost.hand = [6, 4];
        assert.notEqual(play(), 'skill/鬼手');
        flash.sniperUsesLeft = 0;
        assert.equal(play(), 'skill/鬼手');
    }
    const { ghost, rival, play } = ghostSniperTable(77, true);
    ghost.hand = [6, 4];
    rival.intel = [7, 8];
    assert.equal(play(), 'skill/鬼手');
});

function skillTargetTable(version, hero) {
    const rest = ['致命香水', '禮服蒙面人', '大美女', '六姐', '老槍', '刀鋒'].filter(h => h !== hero);
    const g = supportTable(version, '情報處長', '老金', hero, ...rest);
    const [human, rival, actor] = g.players;
    g.turn = actor.i;
    human.hand = [20, 21, 22];
    rival.hand = [23, 24, 25];
    human.intel = [7];
    rival.intel = [8];
    actor.hand = [6];
    return { g, human, rival, actor };
}

test('v86 血染玫瑰 breaks a real tie away from the human but keeps a decisive third black', () => {
    for (const version of [85, 86]) {
        const { g, human, rival, actor } = skillTargetTable(version, '黑玫瑰');
        beginEffect(g, g.placeBlackIntel(actor, '血染玫瑰'));
        const [a, b] = g.prompt.options;
        assert.ok(a.score > 0 && a.score === b.score);
        const rng = g.rng, expected = version === 85 ? human : rival;
        assert.equal(g.bot().key, String(expected.i));
        assert.equal(g.rng, rng);
        choose(g, actor, g.bot().key);
        assert.equal(g.intelCount(expected, '黑'), 2);
        assert.equal(g.intelCount(version === 85 ? rival : human, '黑'), 1);
        assert.equal(actor.roseUsesLeft, 2);
    }
    const { g, human, actor } = skillTargetTable(86, '黑玫瑰');
    human.intel.push(9);
    beginEffect(g, g.placeBlackIntel(actor, '血染玫瑰'));
    assert.equal(g.bot().key, String(human.i));
    choose(g, actor, g.bot().key);
    assert.equal(human.alive, false);
});

test('v86 compares the two skill scores by ratio and redirects only the selected BOT target', () => {
    const { g, human, rival, actor } = skillTargetTable(86, '小馬哥');
    beginEffect(g, g.placeBlackIntel(actor, '英雄本色'));
    const [first, second, ally] = g.prompt.options;
    const third = g.prompt.options.find(o => o.target === 5);
    for (const [best, next, expected] of [[100, 95.01, human], [100, 99, rival], [100, 98, human],
        [101.99, 100, rival], [102, 100, human], [204, 200, human], [96, 100, rival]]) {
        first.score = best;
        second.score = next;
        assert.equal(g.bot().key, String(expected.i), best + '/' + next);
    }
    first.score = 100;
    second.score = 99.1;
    third.score = 99.5;
    ally.score = 99.8;
    assert.equal(g.bot().key, first.key, 'never divert to an ally or skip to a lower rank');
    ally.score = 0;
    assert.equal(g.bot().key, third.key);
    g.players[third.target].ai = false;
    assert.equal(g.bot().key, third.key, 'redirect only once in multiplayer');
    human.ai = true;
    assert.equal(g.bot().key, first.key);
    human.ai = false;
    actor.ai = false;
    assert.equal(g.bot().key, first.key);
    assert.ok(g.view(actor.i).options.every(o => !('score' in o) && !('harmfulTarget' in o)));
    choose(g, actor, human.i);
    assert.equal(g.intelCount(human, '黑'), 2);
});

test('v86 uses the acting BOT’s confidence in the runner-up, never its actual camp', () => {
    const { g, human, rival, actor } = skillTargetTable(86, '黑玫瑰');
    beginEffect(g, g.placeBlackIntel(actor, '血染玫瑰'));
    const odds = g.roleProbs(actor).slice();
    g.roleProbs = viewer => {
        assert.equal(viewer, actor);
        return odds;
    };
    for (const chance of [0.6499, 0.65]) {
        odds[rival.i] = { 潛伏戰線: chance, 軍情處: 1 - chance, 打醬油: 0 };
        for (const role of ['潛伏戰線', '軍情處']) {
            rival.role = role;
            assert.equal(g.bot().key, String(chance < 0.65 ? human.i : rival.i));
        }
    }
});

test('v86 keeps a potential winning stop across hostile skills, even when the scores tie', () => {
    for (const [hero, action] of [
        ['黑玫瑰', (g, p) => g.placeBlackIntel(p, '血染玫瑰')],
        ['小馬哥', (g, p) => g.placeBlackIntel(p, '英雄本色')],
        ['老槍', (g, p) => g.stealRandomHand(p, '合謀', { count: 2 })],
        ['貝雷帽', (g, p) => g.takeTableIntel(p)],
        ['譯電員', (g, p) => g.stealRandomHand(p, '速譯', { mandatory: true })]
    ]) {
        const { g, human, rival, actor } = skillTargetTable(86, hero);
        human.intel = [0, 1];
        rival.intel = [2];
        beginEffect(g, action(g, actor));
        for (const o of g.prompt.options) o.score = [human.i, rival.i].includes(o.target) ? 100 : 0;
        assert.equal(g.bot().key, String(human.i), hero);
    }
});

test('v86 uses visible victory progress, including mixed colors, and keeps a lethal placement', () => {
    for (const [hero, intel, keep] of [
        ['情報處長', [0, 3], false], ['情報處長', [3, 4], false], ['線報員', [0, 3], true],
        ['偽造師', [0, 7], true], ['情報處長', [7, 9], true]
    ]) {
        const { g, human, rival, actor } = skillTargetTable(86, '黑玫瑰');
        g.setActiveHero(human, hero);
        human.intel = intel;
        beginEffect(g, g.placeBlackIntel(actor, '血染玫瑰'));
        g.prompt.options[0].score = 100;
        g.prompt.options[1].score = 99.5;
        assert.equal(g.bot().key, String(keep ? human.i : rival.i), hero + ' ' + intel);
    }
});

test('v86 hand theft, including both 偷天 modes, uses only other selectable victims', () => {
    for (const [hero, skill] of [['怪盜九九', '陰謀'], ['怪盜九九', '陽謀'], ['老槍', '合謀'], ['譯電員', '速譯']]) {
        const { g, human, rival, actor } = skillTargetTable(86, hero);
        const count = skill === '合謀' ? 2 : 1;
        beginEffect(g, g.stealRandomHand(actor, skill, { count, mandatory: skill === '速譯' }));
        assert.equal(g.bot().key, String(rival.i), skill);
        choose(g, actor, g.bot().key);
        assert.equal(human.hand.length, 3);
        assert.equal(rival.hand.length, 3 - count);
    }
    for (const handOnly of [true, false]) {
        const { g, human, rival, actor } = skillTargetTable(86, '貝雷帽');
        human.intel = [0];
        rival.intel = [1];
        beginEffect(g, g.takeTableIntel(actor));
        if (handOnly) choose(g, actor, 'hand');
        assert.equal(g.bot().key, String(rival.i));
        choose(g, actor, g.bot().key);
        assert.equal(rival.intel.length, Number(handOnly));
        assert.equal(rival.hand.length, 2);
        assert.equal(human.hand.length, 3);
    }
    const { g, human, rival, actor } = skillTargetTable(86, '怪盜九九');
    rival.hand = [];
    beginEffect(g, g.stealRandomHand(actor, '陰謀'));
    assert.equal(g.bot().key, String(human.i));
    g.prompt.options[0].score = -1;
    assert.equal(g.bot().key, 'pass');
});

test('v86 never divides by zero or rewards a worse negative score on compulsory 速譯', () => {
    const { g, human, rival, actor } = skillTargetTable(86, '譯電員');
    beginEffect(g, g.stealRandomHand(actor, '速譯', { mandatory: true }));
    const [a, b] = g.prompt.options;
    for (const [first, next, expected] of [[1, 0, human], [0, -1, human], [-2, -9, human], [0, 0, rival]]) {
        a.score = first;
        b.score = next;
        assert.equal(g.bot().key, String(expected.i));
    }
});

test('v86 鬼手 and 狙擊 redirect hostile placements and removals, preserving gifts and rescues', () => {
    for (const hero of ['老鬼', '閃靈']) for (const harmful of [true, false]) {
        const { g, human, rival, actor } = skillTargetTable(86, hero);
        if (hero === '老鬼') {
            if (!harmful) actor.hand = [3];
            g.ghostCardValue = (p, q) => q === human ? 100 : q === rival ? 99 : 0;
            beginEffect(g, g.playGhostHand(actor));
        } else {
            if (harmful) {
                human.intel = [0];
                rival.intel = [1];
            }
            g.sniperCardBurnScore = (p, q) => q === human ? 100 : 99;
            beginEffect(g, g.playSniper(actor));
        }
        assert.equal(g.bot().key, String(harmful ? rival.i : human.i), hero);
    }
});

test('v86 accounts for hostile 密令 and available 拷問 without changing normal transmissions or probes', () => {
    for (const [hero, action] of [['刀鋒', 'send/6'], ['六姐', 'use/試探/18']]) {
        const { g, rival, actor } = skillTargetTable(86, hero);
        actor.hand.push(18);
        beginEffect(g, g.runTurn(actor));
        choose(g, actor, action);
        assert.equal(g.bot().key, String(rival.i));
        choose(g, actor, g.bot().key);
        assert.equal(g.bot().key, hero === '刀鋒' ? 'seal' : 'yes');
    }
    for (const action of ['send/6', 'use/試探/66']) {
        const { g, human, rival, actor } = skillTargetTable(86, '老鬼');
        actor.hand.push(66);
        beginEffect(g, g.runTurn(actor));
        choose(g, actor, action);
        for (const o of g.prompt.options) o.score = o.target === human.i ? 100 : o.target === rival.i ? 99 : 0;
        assert.equal(g.bot().key, String(human.i));
    }
});

test('v86 leaves 棄卒保帥 and a 偽造師 receiving scoring black intel alone', () => {
    const { g, human, rival: jin, actor } = skillTargetTable(86, '黑玫瑰');
    g.turn = jin.i;
    g.turnNo = 1;
    g.refillTargetScore = (p, q) => q === human ? 100 : 99;
    beginEffect(g, g.triggerQizu(jin, '受到干擾'));
    assert.equal(g.bot().key, String(human.i));
    choose(g, jin, human.i);

    g.turn = actor.i;
    g.setActiveHero(human, '偽造師');
    beginEffect(g, g.placeBlackIntel(actor, '血染玫瑰'));
    g.prompt.options[0].score = 100;
    g.prompt.options[1].score = 99;
    assert.equal(g.bot().key, String(human.i));
});

test('v86 replay preserves the versioned 合謀 choice before and after a seven-way tie', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    for (const version of [85, 86]) {
        const g = new Match(seats, 32, version, null);
        assert.ok(g.move(0, { hero: '小馬哥' }));
        const gun = g.players[6];
        choose(g, gun, 'skill/合謀');
        const pending = Match.replay(g.record());
        assert.equal(g.bot().key, version === 85 ? '0' : '5');
        assert.deepEqual(pending.bot(), g.bot());
        choose(g, gun, g.bot().key);
        assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    }
});

function ghostMaTable(version, shots, selfSave = false) {
    const g = supportTable(version, '老鬼', '小馬哥', '閃靈', '老槍', '大美女', '致命香水', '刀鋒', '六姐');
    const [ghost, ma, flash, rival] = g.players;
    const target = selfSave ? flash : rival;
    ghost.hand = [6, 5];
    ma.hand = [12];
    flash.sniperUsesLeft = shots;
    target.intel = [3, 4, 7, 8];
    const play = () => {
        g.prompt = { seat: ghost.i, options: g.buildPlayOptions(ghost) };
        return g.bot().key;
    };
    return { g, ghost, ma, flash, target, play };
}

test('v85 鬼手 draws the final 狙擊 directly without placing black on allied 小馬哥', () => {
    for (const selfSave of [true, false]) for (const version of [84, 85]) {
        const { g, ghost, ma, flash, target, play } = ghostMaTable(version, 1, selfSave);
        assert.equal(play(), 'skill/鬼手');
        beginEffect(g, g.playGhostHand(ghost));
        assert.equal(g.bot().key, String(version === 84 ? ma.i : target.i));
        choose(g, ghost, g.bot().key);
        assert.equal(g.bot().key, '6');
        choose(g, ghost, g.bot().key);
        while (g.prompt) choose(g, g.players[g.prompt.seat], g.bot().key);
        assert.equal(flash.sniperUsesLeft, 0);
        assert.ok(target.alive);
        assert.equal(g.intelCount(target, '黑'), 2);
        assert.equal(g.intelCount(ma, '黑'), version === 84 ? 1 : 0);
        assert.equal(g.events.some(e => e.skill === '英雄本色' && e.placing), version === 84);
    }
});

test('v85 鬼手 prefers an immediate third black to a draw and can still wait through two 狙擊 uses', () => {
    for (const version of [84, 85]) {
        const { g, ghost, ma, target, play } = ghostMaTable(version, 0);
        target.intel = [7, 8];
        assert.equal(play(), 'skill/鬼手');
        beginEffect(g, g.playGhostHand(ghost));
        assert.equal(g.bot().key, String(version === 84 ? ma.i : target.i));
        if (version === 84) continue;
        choose(g, ghost, g.bot().key);
        choose(g, ghost, g.bot().key);
        assert.equal(target.alive, false);
        assert.equal(g.intelCount(ma, '黑'), 0);
        assert.deepEqual(ma.hand, [12]);
    }
    const { play } = ghostMaTable(85, 2, true);
    assert.notEqual(play(), 'skill/鬼手');
});

test('v85 鬼手 uses only the ghost’s evidence and leaves ordinary 英雄本色 support unchanged', () => {
    const { g, ghost, ma, target } = ghostMaTable(85, 0);
    const other = g.players[5];
    g.publicClues[target.i].confirmed = g.publicClues[other.i].confirmed = null;
    const scores = () => [ma, target].map(p => g.ghostCardValue(ghost, p, 6));
    const uncertain = scores();
    [target.role, other.role] = [other.role, target.role];
    g.policyRevision++;
    assert.deepEqual(scores(), uncertain);
    ghost.probeResults.set(target.i, { role: '軍情處' });
    const [viaMa, direct] = scores();
    assert.ok(direct > viaMa);

    for (const setup of ['oneBlack', 'independent', 'ally', 'forger']) {
        const values = [84, 85].map(version => {
            const { g, ghost, ma, target } = ghostMaTable(version, 0);
            if (setup === 'oneBlack') target.intel = [7];
            else if (setup === 'forger') g.setActiveHero(target, '偽造師');
            else {
                g.players[setup === 'independent' ? 4 : 5].intel = [7, 8];
                target.intel = [];
            }
            return [g.ghostCardValue(ghost, ma, 6), g.blackReceiptValue(ghost, ma, ghost)];
        });
        assert.deepEqual(values[1], values[0], setup);
    }
});

test('v77 鬼手 can draw the final shot while keeping a winning direct for the same turn', () => {
    const { g, ghost, ally, flash, play } = ghostSniperTable();
    ally.intel = [0, 1];
    ghost.hand = [2, 12]; // One red direct, one red text.
    assert.notEqual(play(), 'skill/鬼手');
    flash.sniperUsesLeft = 1;
    assert.equal(play(), 'skill/鬼手');
    beginEffect(g, g.playGhostHand(ghost));
    assert.equal(g.bot().key, String(ally.i));
    choose(g, ghost, g.bot().key);
    assert.equal(g.bot().key, '12');
    choose(g, ghost, g.bot().key);
    assert.equal(g.bot().key, 'skill/狙擊');
    for (let step = 0; step < 3; step++) choose(g, flash, g.bot().key);
    assert.equal(flash.sniperUsesLeft, 0);
    assert.equal(g.intelCount(ally, '紅'), 2);
    assert.deepEqual(ghost.hand, [2]);
    assert.equal(play(), 'send/2');
});

function heroDeathTable(version = 77, ally = '老鬼') {
    const g = supportTable(version, '禮服蒙面人', ally, '黑玫瑰', '六姐', '老槍', '大美女', '老金', '刀鋒');
    const [mask, heir, source] = g.players;
    mask.intel = [6, 7];
    g.pile = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21];
    g.turn = source.i;
    return { g, mask, heir, source };
}

test('v77 a living 禮服蒙面人 can choose self or a teammate on each death, including when already full', () => {
    const { g, mask, heir, source } = heroDeathTable();
    const other = g.players[3];
    g.pile = D.cards.slice(0, 22).map(c => c.id);
    mask.hand = [22, 23];
    beginEffect(g, g.handleDeath(source));
    assert.match(g.prompt.text, /悼亡.*陣亡.*可選自己/);
    assert.ok(g.prompt.options.some(o => o.target === heir.i));
    assert.equal(g.move(mask.i, { key: 'pass' }), false);
    choose(g, mask, mask.i);
    assert.equal(mask.hand.length, 8);
    assert.equal(heir.hand.length, 0);
    beginEffect(g, g.handleDeath(other));
    assert.equal(g.prompt.seat, mask.i);
    assert.equal(g.move(mask.i, { key: String(mask.i) }), false);
    choose(g, mask, heir.i);
    assert.equal(heir.hand.length, 8);
    assert.deepEqual(g.events.filter(e => e.skill === '悼亡').map(e => e.target), [mask.i, heir.i]);
    assert.equal(g.winner, null);
});

test('v77 each copy of 悼亡 reacts once, and an earlier casualty never acts again', () => {
    const { g, mask, heir: copy, source } = heroDeathTable(77, '千面人');
    g.turn = copy.i;
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, mask.i);
    g.pile = D.cards.slice(0, 25).map(c => c.id);
    beginEffect(g, g.handleDeath(mask));
    choose(g, mask, copy.i);
    assert.equal(copy.hand.length, 8);
    assert.equal(g.move(copy.i, { key: String(copy.i) }), false);
    choose(g, copy, source.i);
    beginEffect(g, g.handleDeath(source));
    assert.equal(g.prompt.seat, copy.i);
    choose(g, copy, 5);
    assert.deepEqual(g.events.filter(e => e.skill === '悼亡').map(e => e.seat), [mask.i, copy.i, copy.i]);
});

test('v77 悼亡 offers exactly one refill only after death, even from 擊殺 or 血染玫瑰', () => {
    for (const [id, held] of [[8, 0], [D.blackMarkers[0][0], 2], [D.killMarkers[0][0], 4], [D.roseMarkers[0][0], 7]]) {
        const { g, mask, heir, source } = heroDeathTable();
        const [, , , full, dead] = g.players;
        full.hand = [0, 1, 2, 3, 4, 5, 9, 10];
        dead.alive = false;
        heir.hand = [22, 23, 24, 25, 26, 27, 28].slice(0, held);
        beginEffect(g, g.receiveIntel(mask, id, source));
        assert.equal(mask.alive, false);
        assert.equal(g.prompt.seat, mask.i);
        assert.match(g.prompt.text, /悼亡.*已陣亡.*補至八張/);
        assert.ok(g.prompt.options.some(o => o.target === heir.i && o.label.includes('可補 ' + (8 - held) + ' 張')));
        for (const p of [mask, full, dead]) assert.equal(g.move(mask.i, { key: String(p.i) }), false);
        assert.equal(g.move(source.i, { key: String(heir.i) }), false);
        choose(g, mask, heir.i);
        assert.equal(heir.hand.length, 8);
        assert.equal(g.pile.length, 10 - (8 - held));
        assert.equal(mask.hand.length, 0);
        const gifts = g.events.filter(e => e.skill === '悼亡');
        assert.ok(!g.events.some(e => e.skill === '英雄'));
        assert.equal(gifts.length, 1);
        assert.ok(g.events.findIndex(e => e.kind === 'death') < g.events.indexOf(gifts[0]));
        assert.equal(gifts[0].target, heir.i);
        assert.match(gifts[0].text, /補至八張/);
        assert.equal(g.pendingDeathSkills, 0);
    }
});

test('v77 a 狙擊 rescue keeps the ordinary three-card 英雄 draw and never offers the death refill', () => {
    const { g, mask, heir: flash, source } = heroDeathTable(77, '閃靈');
    beginEffect(g, g.receiveIntel(mask, 8, source));
    assert.equal(g.prompt.seat, flash.i);
    assert.ok(mask.alive);
    assert.equal(g.bot().key, 'skill/狙擊');
    for (let step = 0; step < 3; step++) choose(g, flash, g.bot().key);
    if (g.prompt?.seat === flash.i) choose(g, flash, 'pass');
    assert.ok(mask.alive);
    assert.match(g.prompt.text, /英雄.*摸 3 張/);
    choose(g, mask, 'yes');
    assert.equal(mask.hand.length, 3);
    assert.equal(flash.hand.length, 0);
    assert.ok(!g.events.some(e => e.kind === 'death' || e.skill === '悼亡'));
});

test('v77 protected black needs a death for 悼亡 and a full table has no refill', () => {
    for (const id of [D.killMarkers[0][0], D.roseMarkers[0][0]]) {
        const { g, mask, source } = heroDeathTable();
        mask.intel = [6];
        beginEffect(g, g.receiveIntel(mask, id, source));
        assert.ok(mask.alive && !g.prompt);
        assert.equal(mask.hand.length, 0);
    }
    {
        const { g, mask, source } = heroDeathTable();
        for (const p of g.players.slice(1)) p.hand = [0, 1, 2, 3, 4, 5, 9, 10];
        beginEffect(g, g.receiveIntel(mask, 8, source));
        assert.ok(!g.prompt && !mask.alive);
        assert.equal(g.pile.length, 10);
        assert.ok(!g.events.some(e => e.skill === '英雄' || e.skill === '悼亡'));
    }
});

test('v77 悼亡 fills the remaining space after 調香, with no extra draw for the deceased', () => {
    const { g, mask, heir, source } = heroDeathTable(77, '致命香水');
    heir.hand = [0, 1, 2, 3, 4, 5, 9];
    beginEffect(g, g.receiveIntel(mask, D.roseMarkers[0][0], source));
    choose(g, mask, heir.i);
    choose(g, heir, 'discard/0');
    assert.deepEqual(heir.hand, [1, 2, 3, 4, 5, 9, 21, 20]);
    assert.equal(mask.hand.length, 0);
});

test('v77 the 悼亡 BOT values actual hand space and resolves the gift before the last survivor wins', () => {
    const { g, mask, heir, source } = heroDeathTable();
    for (const p of g.players.slice(1)) if (p !== heir) p.hand = [0, 1, 2, 3, 4, 5, 9];
    const benefit = lethal => g.blackSkillBenefit(source, mask, mask.role, lethal);
    assert.equal(benefit(true), 32);
    assert.equal(benefit(false), 12);
    beginEffect(g, g.receiveIntel(mask, 8, source));
    assert.equal(g.bot().key, String(heir.i));
    choose(g, mask, g.bot().key);
    assert.equal(heir.hand.length, 8);
    const last = heroDeathTable();
    for (const p of last.g.players.slice(1)) if (p.role === last.mask.role) p.alive = false;
    beginEffect(last.g, last.g.receiveIntel(last.mask, D.killMarkers[0][0], last.source));
    assert.equal(last.g.winner, null);
    choose(last.g, last.mask, last.source.i);
    assert.equal(last.source.hand.length, 8);
    assert.equal(last.g.winner, last.source.role);
});

test('v76 英雄 retains the three-card death gift and both protected exclusions', () => {
    assert.match(D.skillsForVersion(76).英雄, /陣亡.*摸三張/);
    assert.doesNotMatch(D.skillsForVersion(77).英雄, /陣亡|補至/);
    assert.match(D.skillsForVersion(77).悼亡, /陣亡.*補至八張.*可選自己/);
    for (const id of [8, D.killMarkers[0][0], D.roseMarkers[0][0]]) {
        const { g, mask, heir, source } = heroDeathTable(76);
        beginEffect(g, g.receiveIntel(mask, id, source));
        if (id === 8) choose(g, mask, heir.i);
        assert.ok(!g.prompt && !mask.alive);
        assert.equal(heir.hand.length, id === 8 ? 3 : 0);
    }
});

function perfumeRoundTable(version = 78) {
    const g = supportTable(version, '致命香水', '老鬼', '六姐', '大美女', '老金', '貝雷帽', '老槍', '情報處長');
    g.pile = D.cards.slice(10, 40).map(c => c.id);
    return g;
}

test('v78 攻守兼備 counts successes across seats, including her own send, without rewarding the third', () => {
    const g = perfumeRoundTable(), [p, other, holder] = g.players;
    const tr = { sender: other.i, holder: holder.i, delivery: '直達', dir: 1 };
    const interfere = (action, sender = other) => beginEffect(g, g.afterInterference(p, { sender: sender.i }, action));
    const forecast = (cards, income, value) => {
        assert.equal(g.perfumeDrawCount(p), cards);
        assert.equal(g.nextTurnIncome(p, g.alivePlayers()), income);
        for (const action of ['截獲', '調虎離山', '調包', '退回'])
            assert.equal(g.interferenceDrawValue(p, tr, action, 20), value, action);
    };
    beginEffect(g, g.canceledCardSkill(p, '截獲'));
    beginEffect(g, g.triggerPerfume(p, '鎖定'));
    assert.equal(p.perfumeInterferences, 0);
    forecast(3, 4, 6);
    interfere('調包', p);
    assert.equal(p.hand.length, 3);
    assert.equal(g.view(0).players[0].perfumeInterferences, 1);
    assert.equal(g.view(0).players[0].usedTurnSkill, undefined);
    beginEffect(g, g.runTurn(other));
    forecast(2, 3, 3);
    interfere('截獲');
    assert.match(g.prompt.text, /調香.*至多 2 張/);
    choose(g, p, 'pass');
    assert.equal(p.hand.length, 5);
    beginEffect(g, g.runTurn(holder));
    forecast(0, 3, 0);
    const events = g.events.length, pile = g.pile.slice();
    interfere('退回');
    interfere('調虎離山');
    assert.equal(p.perfumeInterferences, 4);
    assert.equal(g.events.length, events);
    assert.deepEqual(g.pile, pile);
    assert.equal(g.prompt, null);
    const triggers = g.events.filter(e => e.skill === '攻守兼備');
    const history = g.view(0).publicSeatHistory[0];
    assert.deepEqual(triggers.map(e => history.findLast(s => s.id <= e.id).perfumeInterferences), [1, 2]);
    beginEffect(g, g.runTurn(p));
    assert.match(g.prompt.text, /調香.*至多 3 張/);
    assert.equal(g.view(0).publicSeatHistory[0].at(-1).perfumeInterferences, 0);
    forecast(3, 4, 6);
    choose(g, p, 'pass');
    assert.equal(p.hand.length, 8);
    assert.ok(!g.events.some(e => e.skill === '精明'));
});

test('v78 a third interference still resolves the winning swap without a skill event or draw', () => {
    const g = perfumeContest(78, '老鬼', { winning: true });
    const p = g.players[1];
    p.perfumeInterferences = 2;
    const id = p.hand[0], stock = g.pile.slice();
    choose(g, p, 'swap/' + id);
    assert.equal(p.perfumeInterferences, 3);
    assert.ok(p.intel.includes(id));
    assert.equal(g.winner, p.role);
    assert.deepEqual(g.pile, stock);
    assert.ok(!g.events.some(e => e.skill === '攻守兼備' || e.skill === '調香'));
});

test('v78 調香 reads the opening interval and prior round before reset even if no cards fit', () => {
    for (const opening of [false, true]) {
        const g = perfumeRoundTable(), [p, other, , beauty] = g.players;
        p.hand = D.cards.slice(0, 8).map(c => c.id);
        const capped = () => {
            beginEffect(g, g.afterInterference(p, { sender: other.i }, '退回'));
            choose(g, p, 'pass');
            assert.equal(g.events.at(-1).count, 0);
            assert.equal(g.perfumeDrawCount(p), 2);
        };
        if (opening) capped();
        for (const [turn, n] of [opening ? 3 : 4, 4, 3].entries()) {
            const old = p.hand.slice(), next = g.pile.slice(-n).reverse();
            beginEffect(g, g.runTurn(p));
            assert.equal(p.perfumeInterferences, 0);
            assert.match(g.prompt.text, new RegExp('調香.*至多 ' + n + ' 張'));
            for (const id of old.slice(0, n)) choose(g, p, 'discard/' + id);
            assert.equal(g.phase, '佈局');
            assert.deepEqual(p.hand, old.slice(n).concat(next));
            if (turn === 1) capped();
        }
        assert.ok(!g.events.some(e => e.skill === '精明'));
        assert.equal(g.nextTurnIncome(beauty, g.alivePlayers()), 3);
        beginEffect(g, g.runTurn(beauty));
        assert.equal(beauty.hand.length, 3);
        assert.equal(g.events.filter(e => e.skill === '精明').length, 1);
    }
});

test('v78 copies have independent rounds and an exhausted interference can still trigger 棄卒保帥', () => {
    const g = perfumeRoundTable(), [p, copy, , , jin] = g.players;
    g.setActiveHero(copy, '千面人');
    g.setActiveHero(copy, '致命香水');
    for (const actor of [p, p, copy]) {
        beginEffect(g, g.afterInterference(actor, { sender: actor.i }, '調包'));
        if (g.prompt) choose(g, actor, 'pass');
    }
    assert.equal(g.perfumeDrawCount(copy), 2);
    assert.equal(g.perfumeDrawCount(p), 0);
    g.turn = jin.i;
    beginEffect(g, g.afterInterference(p, { sender: jin.i }, '截獲'));
    assert.equal(g.prompt.seat, jin.i);
    assert.match(g.prompt.text, /棄卒保帥/);
    assert.equal(p.perfumeInterferences, 3);
    beginEffect(g, g.runTurn(p));
    assert.equal(g.perfumeDrawCount(p), 3);
    assert.equal(g.perfumeDrawCount(copy), 2);
});

test('v78 changes only the two perfume descriptions and preserves v77 per-turn draws and replays', () => {
    const old = D.skillsForVersion(77), current = D.skillsForVersion(78);
    assert.deepEqual(Object.keys(current).filter(k => current[k] !== old[k]), ['攻守兼備', '調香']);
    assert.match(old.攻守兼備, /每名玩家的回合首次摸三張/);
    assert.match(current.攻守兼備, /第一次摸 3 張.*第二次摸 2 張.*第三次.*不摸牌/);
    assert.match(current.調香, /摸 3 張.*沒有成功干擾.*摸 4 張/);
    const prior = perfumeRoundTable(77), [p, other] = prior.players;
    assert.equal(prior.nextTurnIncome(p, prior.players), 2);
    beginEffect(prior, prior.afterInterference(p, { sender: other.i }, '截獲'));
    assert.equal(prior.perfumeDrawCount(p), 2);
    assert.equal(prior.view(0).players[0].usedTurnSkill, '攻守兼備');
    assert.ok(!('perfumeInterferences' in prior.view(0).players[0]));
    beginEffect(prior, prior.runTurn(other));
    assert.equal(prior.perfumeDrawCount(p), 3);
    for (const version of [77, 78]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 13, version, null);
        assert.ok(g.move(0, { hero: '致命香水' }));
        let most = 0;
        while (g.prompt && !g.winner && g.actions.length < 2000) {
            assert.ok(g.move(g.prompt.seat, g.bot()));
            most = Math.max(most, g.players[0].perfumeInterferences || 0);
        }
        assert.ok(g.winner);
        if (version === 78) assert.ok(most >= 3);
        assert.ok(g.events.some(e => e.skill === '攻守兼備'));
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.view(0), g.view(0));
        assert.deepEqual(replay.players, g.players);
        assert.deepEqual(replay.pile, g.pile);
        assert.equal(replay.rng, g.rng);
    }
});

// Seats 0 and 1 are confirmed red, the sender and original recipient are blue.
// A direct is hidden from both responders. A text follows the same seats openly.
function contestedReceipt(version, id, { claim = false, ready = false, danger = false, enemyReady = false,
    hand = [28], senderCards = [], targetCards = [] } = {}) {
    const g = supportTable(version, '老鬼', '大美女', '情報處長', '老槍', '譯電員', '六姐', '禮服蒙面人', '老金');
    const [ally, actor, sender, target] = g.players;
    g.turn = sender.i;
    if (ready) actor.intel = [1, 2];
    if (danger) ally.intel = [7, 8];
    if (enemyReady) target.intel = [3, 4];
    ally.hand = claim ? [29] : [];
    actor.hand = hand;
    sender.hand = [id, ...senderCards];
    target.hand = targetCards;
    beginEffect(g, g.transmitIntel(sender, id, g.cards[id].delivery === '直達' ? target.i : null));
    choose(g, target, 'accept');
    if (claim) choose(g, ally, 'intercept/29');
    assert.equal(g.prompt.seat, actor.i);
    return g;
}

test('v79 leaves an ally’s blind intercept alone even at match point, without removing the human option', () => {
    const opts = { claim: true, ready: true };
    const old = contestedReceipt(78, 0, opts);
    assert.equal(old.bot().key, 'intercept/28');
    assert.equal(old.transit.interferenceSeats, undefined);
    let scores;
    for (const id of [0, 5, 6]) {
        const g = contestedReceipt(79, id, opts);
        const [ally, actor] = g.players;
        assert.equal(g.transitColor(g.transit, actor.i), null);
        assert.equal(g.allyProb(actor, ally), 1);
        assert.deepEqual(g.transit.interferenceSeats, [ally.i]);
        const view = g.view(actor.i);
        assert.ok(view.options.some(o => o.key === 'intercept/28'));
        assert.ok(!('interferenceSeats' in view.transit));
        const values = g.prompt.options.map(o => o.score);
        if (scores) assert.deepEqual(values, scores);
        scores = values;
        assert.equal(g.bot().key, 'pass');
        if (id === 0) {
            choose(g, actor, 'intercept/28');
            assert.equal(g.winner, actor.role);
        } else {
            choose(g, actor, 'pass');
            assert.deepEqual(actor.hand, [28]);
            assert.ok(ally.intel.includes(id));
        }
    }
});

test('v79 can take over a teammate’s intercept for a visible win or a lethal black', () => {
    for (const id of [12, 16]) {
        const g = contestedReceipt(79, id, { claim: true, ready: id === 12, danger: id === 16 });
        const [ally, actor] = g.players;
        assert.equal(g.bot().key, 'intercept/28');
        choose(g, actor, g.bot().key);
        assert.ok(ally.alive);
        assert.ok(actor.intel.includes(id));
        assert.equal(g.winner, id === 12 ? actor.role : null);
    }
});

test('v79 can lure an intercepted 亮劍 back to a winning sender', () => {
    const g = supportTable(79, '老鬼', '大美女', '情報處長', '老槍', '譯電員', '刀鋒', '禮服蒙面人', '老金');
    const [ally, actor, , target, , sender] = g.players;
    g.turn = sender.i;
    sender.intel = [0, 1];
    sender.hand = [63];
    ally.hand = [29];
    actor.hand = [13];
    beginEffect(g, g.transmitIntel(sender, 63, target.i, '亮劍'));
    choose(g, sender, 'unlocked');
    choose(g, target, 'accept');
    choose(g, ally, 'intercept/29');
    assert.equal(g.transit.publicColor, '紅');
    assert.equal(g.bot().key, 'lure/13/0');
    choose(g, actor, g.bot().key);
    assert.equal(g.winner, actor.role);
});

test('v79 does not spend a second allied intercept for a soy milestone', () => {
    for (const version of [78, 79]) {
        const g = supportTable(version, '老鬼', '大美女', '情報處長', '老槍', '六姐', '譯電員', '禮服蒙面人', '老金');
        const [, , sender, target, ally, , , actor] = g.players;
        g.turn = sender.i;
        actor.intel = [0, 1];
        ally.hand = [29];
        actor.hand = [28];
        sender.hand = [12];
        beginEffect(g, g.transmitIntel(sender, 12));
        choose(g, target, 'accept');
        choose(g, ally, 'intercept/29');
        assert.equal(g.prompt.seat, actor.i);
        assert.equal(g.bot().key, version === 78 ? 'intercept/28' : 'pass');
    }
});

test('v79 reassesses a likely lethal replacement after an ally intercepted the original', () => {
    const g = contestedReceipt(79, 12, { claim: true, danger: true, senderCards: [56] });
    const [ally, actor, sender] = g.players;
    assert.equal(g.bot().key, 'pass');
    choose(g, actor, 'pass');
    choose(g, sender, 'swap/56');
    assert.deepEqual(g.transit.interferenceSeats, [ally.i, sender.i]);
    assert.equal(g.transitColor(g.transit, actor.i), null);
    assert.ok(g.hiddenColorWeights(actor, sender, '文本', null, null)[2] > 0.9);
    assert.equal(g.bot().key, 'intercept/28');
    choose(g, actor, g.bot().key);
    assert.ok(ally.alive);
    assert.equal(g.intelCount(ally, '黑'), 2);
    assert.ok(actor.intel.includes(56));
});

test('v79 contests a rival reclaiming the winning third after a teammate already paid', () => {
    const g = contestedReceipt(79, 14, { claim: true, enemyReady: true, targetCards: [30] });
    const [ally, actor, , rival] = g.players;
    assert.equal(g.bot().key, 'pass');
    choose(g, actor, 'pass');
    choose(g, rival, 'intercept/30');
    assert.deepEqual(g.transit.interferenceSeats, [ally.i, rival.i]);
    assert.equal(g.bot().key, 'intercept/28');
    choose(g, actor, g.bot().key);
    assert.ok(actor.intel.includes(14));
    assert.equal(g.winner, null);
});

test('v79 conserves ordinary responses but commits even the last legal answer against a win', () => {
    assert.match(contestedReceipt(78, 12, { hand: [28, 30] }).bot().key, /^intercept\//);
    assert.equal(contestedReceipt(79, 12, { hand: [28, 30] }).bot().key, 'pass');
    for (const [card, key] of [[28, 'intercept/28'], [13, 'lure/13/3'], [46, 'swap/46']]) {
        const g = contestedReceipt(79, 14, { enemyReady: true, hand: [card] });
        assert.equal(g.bot().key, key);
    }
});

test('v79 prices the last defense by visible threats, substitutes, and a hostile 密令', () => {
    const g = contestedReceipt(79, 12);
    const [, actor, , rival] = g.players;
    const cost = () => g.interferenceCardCost(actor, 28, 10);
    const quiet = cost();
    rival.intel = [3, 4];
    const urgent = cost();
    assert.ok(urgent > quiet);
    actor.hand.push(46);
    assert.ok(cost() < urgent);
    const ordinary = g.handKeepValue(actor, 28);
    g.setActiveHero(rival, '刀鋒');
    const sealed = cost();
    assert.ok(sealed > urgent);
    assert.ok(g.handKeepValue(actor, 28) > ordinary, 'avoid spending the sole intercept as a send');
    actor.hand.push(51);
    assert.equal(cost(), sealed, 'a second swap cannot answer a seal');
    actor.hand.push(30);
    assert.ok(cost() < sealed);
});

test('v79 charges for prior friendly plays and the risk of another response, using only public hand sizes', () => {
    const g = contestedReceipt(79, 12, { hand: [28, 13, 46] });
    const [ally, actor, sender, holder, , , rival] = g.players;
    const tr = g.transit;
    for (const id of actor.hand) {
        const cost = () => g.interferenceCardCost(actor, id, 15);
        tr.interferenceSeats = [];
        rival.hand = [];
        const base = cost();
        tr.interferenceSeats = [sender.i];
        assert.equal(cost(), base);
        tr.interferenceSeats.push(ally.i);
        const once = cost();
        assert.ok(once > base);
        if (g.cards[id].name === '調包') {
            holder.hand = [51, 56];
            assert.equal(cost(), once, 'the holder cannot move their own card or swap a second time');
            holder.hand = [];
        }
        rival.hand = [9, 10];
        const risk = cost();
        assert.ok(risk > once);
        rival.hand = [51, 56];
        assert.equal(cost(), risk);
        tr.interferenceSeats.push(actor.i);
        assert.ok(cost() > risk);
    }
});

test('v79 recreates pending contest spending and BOT scores on replay, then clears the history on the next send', () => {
    const opening = require('../games/assets/fengsheng-openings-v78.js').openings[0];
    const g = new Match(botSeats(8), 891000, 79, opening);
    while (g.prompt && g.actions.length < 2000 && !(g.transit?.interferenceSeats?.length >= 2 &&
        g.prompt.options.some(o => /^(intercept|lure|swap)\//.test(o.key)))) assert.ok(g.move(g.prompt.seat, g.bot()));
    const tr = g.transit;
    assert.ok(tr?.interferenceSeats?.length >= 2);
    const replay = Match.replay(JSON.parse(JSON.stringify(g.record())));
    assert.deepEqual(replay.transit.interferenceSeats, tr.interferenceSeats);
    assert.deepEqual(replay.prompt.options, g.prompt.options);
    assert.deepEqual(replay.bot(), g.bot());
    while (g.prompt && g.actions.length < 2000 && (!g.transit || g.transit === tr)) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.ok(g.transit && g.transit !== tr);
    assert.equal(g.transit.interferenceSeats, undefined);
});

function probeTable80(hero = '小馬哥', version = 80) {
    const seats = botSeats(8);
    for (const i of [0, 1, 3]) seats[i].ai = false;
    const g = new Match(seats, 219, version, null);
    const roles = ['潛伏戰線', '軍情處', '打醬油', '潛伏戰線', '軍情處', '軍情處', '潛伏戰線', '打醬油'];
    const lineup = [hero, '大美女', '刀鋒', '老金', '禮服蒙面人', '黑玫瑰', '老鬼', '情報處長'];
    for (const p of g.players) {
        p.role = roles[p.i];
        p.camp = D.camps[p.role];
        p.showAllFactions = false;
        g.setActiveHero(p, lineup[p.i]);
    }
    g.turn = 0;
    g.turnNo = 1;
    g.phase = '佈局';
    g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    g.event('turn', g.players[0], '開始佈局');
    return g;
}

function playProbe80(g, id, target) {
    const actor = g.players[0];
    actor.hand.push(id);
    beginEffect(g, g.useFunctionCard(actor, id, g.resolveProbe(actor, id, target)));
}

test('v80 restores one probe of each kind per color, including fresh decks and transformed cards', () => {
    const cards = D.cardsForVersion(80);
    assert.equal(cards.length, 58);
    assert.deepEqual(cards.map(c => c.id), D.cardsForVersion(79).map(c => c.id));
    const g = probeTable80();
    g.openFreshDeck();
    for (const deck of [cards, g.pile.map(id => g.cards[id])]) {
        for (const color of ['紅', '藍', '黑']) {
            const probes = deck.filter(c => c.name === '試探' && c.color === color);
            assert.deepEqual(probes.map(c => c.probe).sort(), Object.keys(D.probeKinds).sort());
            for (const c of probes) {
                const spec = D.probeKinds[c.probe];
                assert.equal(c.probeTitle, spec.title);
                assert.ok(c.shortRule.includes(spec.targetRole));
                assert.match(c.shortRule, spec.effect === 'draw' ? /摸一張牌/ : /自選棄一張手牌/);
                assert.equal(g.cards[c.id].probe, c.probe);
                assert.equal(D.facesForVersion(79)[c.originalFace ?? c.id].probe, null);
                if (color === '黑') assert.equal(g.cards[c.roseId].printedId, c.id);
            }
        }
    }
    assert.match(D.skillsForVersion(79).隔牆有耳, /第一次/);
    assert.match(D.skillsForVersion(80).隔牆有耳, /每當/);
});

test('v80 only the actor receives the condition. The discard choice and the visible result never include the played ID', () => {
    for (const [id, seat, result] of [[63, 3, 'draw'], [64, 3, 'discard'], [65, 1, 'draw'], [66, 1, 'discard']]) {
        const g = probeTable80(), [actor, , , , bot] = g.players;
        const target = g.players[seat];
        target.hand = [9, 10];
        playProbe80(g, id, target);
        if (result === 'discard') {
            assert.equal(g.prompt.seat, seat);
            assert.deepEqual(g.view(seat).options.map(o => o.card), [9, 10]);
            assert.doesNotMatch(g.view(seat).prompt, /補給|盤查|潛伏|軍情/);
            assert.equal(g.view(0).players[seat].probeResult, undefined);
            choose(g, target, 10);
            assert.deepEqual(target.hand, [9]);
        } else assert.equal(target.hand.length, 3);
        assert.equal(g.discard.at(-1), id);
        const [play, effect] = g.events.filter(e => e.as === '試探' || e.kind === 'probe');
        assert.equal(play.text, actor.hero + '對' + target.hero + '使用【試探】');
        assert.equal(effect.text, target.hero + (result === 'draw' ? '摸了一張牌' : '棄了一張手牌'));
        assert.equal(effect.outcome, result);
        assert.equal(g.view(0).events.find(e => e.id === play.id).card, id);
        assert.ok(g.view(0).events.find(e => e.id === effect.id).text.includes('是【' + target.role + '】'));
        assert.equal(g.view(0).roleProbs[seat][target.role], 1);
        for (const i of [seat, bot.i, -1]) {
            const view = g.view(i);
            assert.deepEqual(view.events, g.events);
            assert.doesNotMatch(JSON.stringify(view.events), /補給|盤查|僅你可見|"card"\s*:|"effect"\s*:/);
            assert.ok(view.players.every(p => !p.probeResult));
        }
        assert.equal(target.probeResults.has(0), false);
        assert.equal(g.receivedProbes[seat].size, 0);
    }
});

test('v80 no reaction is identical for a miss and blocked hit, down to the other seats’ prediction histories and BOT decisions', () => {
    function blocked(id, full) {
        const g = probeTable80(), target = g.players[4];
        target.hand = full ? [0, 1, 2, 3, 4, 5, 6, 7] : [];
        playProbe80(g, id, target);
        assert.equal(g.events.find(e => e.kind === 'probe').text, target.hero + '沒有反應');
        assert.equal(g.observedProbes[0].has(4), false);
        assert.equal(g.players[7].hand.length, 1);
        return g;
    }
    for (const full of [true, false]) {
        const hit = blocked(full ? 65 : 66, full), miss = blocked(full ? 63 : 64, full);
        for (const i of [1, 3, 4, -1]) assert.deepEqual(hit.view(i), miss.view(i));
        const scores = g => {
            const bot = g.players[2];
            bot.hand = [64, 66, 19];
            return [g.roleProbs(bot), g.buildPlayOptions(bot)];
        };
        assert.deepEqual(scores(hit), scores(miss));
        assert.equal(hit.view(0).roleProbs[4].軍情處, 1);
        const odds = miss.view(0).roleProbs[4];
        assert.equal(odds.潛伏戰線, 0);
        assert.ok(odds.軍情處 > 0 && odds.打醬油 > 0);
        assert.match(miss.view(0).events.find(e => e.kind === 'probe').text, /不是【潛伏戰線】/);
        assert.deepEqual(miss.view(0).players[4].probeResult.excluded, ['潛伏戰線']);
    }
});

test('v80 public draw and discard are soft clues about the pair. No reaction leaves all three camps possible', () => {
    function observe(id) {
        const g = probeTable80(), target = g.players[4];
        target.hand = [2, 3];
        const before = g.roleProbs(g.players[1])[4];
        playProbe80(g, id, target);
        if (g.prompt) choose(g, target, 2);
        const after = g.view(1).roleProbs[4];
        assert.deepEqual(after, g.roleProbs(g.players[1])[4]);
        return { before, after, bot: g.roleProbs(g.players[2])[4] };
    }
    const draw = observe(65), discard = observe(66), none = observe(63);
    for (const { after, bot } of [draw, discard]) {
        for (const row of [after, bot]) {
            assert.equal(row.打醬油, 0);
            assert.ok(row.潛伏戰線 && row.軍情處);
        }
    }
    assert.ok(none.after.打醬油 > none.before.打醬油);
    assert.ok(none.after.潛伏戰線 && none.after.軍情處);
    assert.notDeepEqual(draw.after, discard.after);
});

test('v80 personal misses update the prediction immediately and only two exclusions identify soy', () => {
    const g = probeTable80(), [actor, , soy] = g.players;
    for (const id of [63, 64, 65, 66]) {
        playProbe80(g, id, soy);
        const v = g.view(0), probe = v.players[2].probeResult, e = g.events.findLast(e => e.kind === 'probe');
        assert.equal(e.outcome, 'none');
        assert.equal(probe.id, e.id);
        assert.equal(probe.role, id < 65 ? null : '打醬油');
        assert.deepEqual(probe.excluded, id < 65 ? ['潛伏戰線'] : ['潛伏戰線', '軍情處']);
        const row = v.roleProbs[2];
        assert.equal(row.潛伏戰線, 0);
        assert.equal(row.打醬油 === 1, id >= 65);
        assert.deepEqual(g.roleProbs(actor)[2], row);
        assert.deepEqual(v.rolePredictions.findLast(r => r.id <= e.id).probs[2], row);
        assert.ok(g.view(1).roleProbs[2].軍情處 > 0);
    }
    assert.equal(g.players[7].hand.length, 4);
    assert.equal(soy.hand.length, 0);
});

test('v80 recast is repeatable on the active layout, never a skill trigger, and cannot use a converted return', () => {
    for (const hero of ['六姐', '致命香水']) {
        const g = probeTable80(hero), [actor] = g.players;
        actor.hand = [63, 66, 18];
        g.pile = [2, 3, 4];
        const options = g.buildPlayOptions(actor);
        assert.deepEqual(options.filter(o => o.key.startsWith('recast/')).map(o => o.key), ['recast/63', 'recast/66']);
        for (const [id, label] of [[63, /潛伏補給.*潛伏戰線.*摸/], [66, /盤查軍情.*軍情處.*自選棄/]]) {
            const use = options.find(o => o.key === 'use/試探/' + id);
            assert.match(use.label, label);
            assert.deepEqual(use.directTargets, [1, 2, 3, 4, 5, 6, 7]);
            assert.ok(!options.find(o => o.key === 'recast/' + id).directTargets);
        }
        g.phase = '爭奪';
        assert.equal(g.recastProbe(actor, 63), false);
        g.phase = '佈局';
        g.turn = 2;
        assert.equal(g.recastProbe(actor, 63), false);
        g.turn = 0;
        assert.equal(g.recastProbe(actor, 18), false);
        assert.equal(g.recastProbe(actor, 64), false);
        assert.equal(g.recastProbe(actor, 63), true);
        assert.equal(g.recastProbe(actor, 66), true);
        assert.deepEqual(actor.hand, [18, 4, 3]);
        assert.deepEqual(g.discard, [63, 66]);
        assert.deepEqual(g.view(1).events.slice(1).map(e => e.text), Array(2).fill(hero + '重鑄了一張【試探】'));
        assert.ok(g.events.slice(1).every(e => e.kind === 'recast' && e.card == null && !e.as && !e.skill && e.target == null));
        assert.deepEqual(actor.usedTurn, {});
        assert.equal(g.players[7].hand.length, 0);
        assert.equal(actor.probeResults.size + g.intelChoiceEvidence.size, 0);
        assert.equal(g.prompt, null);
    }
});

test('v80 六姐 can interrogate after a miss, 城府 and 隔牆有耳 fire on every probe, and 退回 inspects even soy', () => {
    const g = probeTable80('六姐'), [six, , soy, , , , ghost, chief] = g.players;
    playProbe80(g, 65, ghost);
    assert.equal(ghost.hand.length, 2);
    assert.match(g.prompt.text, /拷問/);
    assert.equal(g.events.findLast(e => e.kind === 'probe').outcome, 'none');
    choose(g, six, 'pass');
    assert.equal(chief.hand.length, 1);
    playProbe80(g, 63, ghost);
    assert.equal(ghost.hand.length, 5);
    choose(g, six, 'pass');
    assert.equal(chief.hand.length, 2);
    soy.hand = [0, 1, 2];
    playProbe80(g, 18, soy);
    assert.match(g.prompt.text, /拷問/);
    assert.deepEqual(soy.hand, [0, 1, 2]);
    const event = g.view(1).events.at(-1);
    assert.equal(event.text, '六姐以【退回】查驗了刀鋒的陣營');
    assert.equal(event.as, '試探');
    assert.equal(event.skill, '探底');
    assert.equal(g.view(0).roleProbs[2].打醬油, 1);
    assert.ok(g.view(1).roleProbs[2].打醬油 < 1);
    assert.equal(g.view(1).players[2].probeResult, undefined);
    choose(g, six, 'yes');
    assert.equal(six.hand.length, 4);
    assert.equal(soy.hand.length, 1);
    assert.equal(chief.hand.length, 3);
    playProbe80(g, 19, ghost);
    assert.equal(ghost.hand.length, 7);
    assert.equal(chief.hand.length, 4);
    assert.equal(six.usedTurn.試探, 4);
    assert.equal(g.prompt, null);
    assert.equal(g.events.filter(e => e.kind === 'probe').length, 2);
});

test('v80 BOT recasts harmful or unusable probes and helps a known ally or strips a known rival', () => {
    for (const id of [63, 64, 65, 66]) {
        const g = probeTable80(), [actor, rival, , ally] = g.players;
        for (const p of g.players) g.publicClues[p.i].confirmed = p.role;
        g.players[6].alive = false; // No 城府 bonus on this table.
        actor.hand = [id, 2, 10, 17, 28];
        rival.hand = [5];
        const bot = () => {
            g.prompt = { seat: 0, options: g.buildPlayOptions(actor) };
            return g.bot().key;
        };
        if (id === 64 || id === 65) {
            assert.equal(bot(), 'recast/' + id);
        } else {
            assert.equal(bot(), 'use/試探/' + id);
            const spec = D.probeKinds[g.cards[id].probe];
            assert.ok(g.probeTargetScore(actor, id === 63 ? ally : rival, spec) >
                g.probeTargetScore(actor, id === 63 ? rival : ally, spec));
            ally.hand = Array.from({ length: g.handLimit }, (_, i) => i);
            rival.hand = [];
            assert.equal(bot(), 'recast/' + id);
        }
    }
});

test('v80 recast and private misses round trip and undo cleanly alongside v79 unified recordings', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    for (const version of [79, 80]) {
        const g = new Match(seats, 619, version, null);
        assert.ok(g.move(0, { showAllFactions: false }));
        assert.ok(g.move(0, { hero: '小馬哥' }));
        const start = structuredClone(g.view(0)), len = g.actions.length;
        const replay = (game, n) => {
            const record = JSON.parse(JSON.stringify(game.record()));
            if (n != null) record.actions.length = n;
            return Match.replay(record);
        };
        if (version === 80) {
            const recast = replay(g);
            assert.ok(recast.move(0, { key: 'recast/69' }));
            assert.deepEqual(replay(recast).view(0), recast.view(0));
            assert.deepEqual(replay(recast, len).view(0), start);
        } else assert.equal(g.move(0, { key: 'recast/69' }), false);
        choose(g, g.players[0], 'use/試探/69');
        choose(g, g.players[0], 1);
        if (version === 79) choose(g, g.players[1], g.players[1].hand[0]);
        const clue = g.view(0).players[1].probeResult;
        assert.equal(clue.role, version === 79 ? '打醬油' : null);
        if (version === 80) assert.deepEqual(clue.excluded, ['軍情處']);
        for (const seat of [0, 1, 3]) assert.deepEqual(replay(g).view(seat), g.view(seat));
        assert.deepEqual(replay(g, len).view(0), start);
    }
});

test('v80 reversing intel with 探底 hides the probe ID and skips probe triggers', () => {
    const g = factionTable(80, '大美女', '六姐', '情報處長');
    const [sender, six, chief] = g.players;
    sender.hand = [12];
    six.hand = [18, 63];
    beginEffect(g, g.transmitIntel(sender, 12));
    const options = g.view(six.i).options;
    const converted = options.find(o => o.key === 'tuihui/63');
    assert.equal(converted.skill, '探底');
    assert.deepEqual(converted.preview, options.find(o => o.key === 'tuihui/18').preview);
    assert.ok(!options.some(o => o.key.startsWith('recast/')));
    choose(g, six, converted.key);
    assert.deepEqual(sender.intel, [12]);
    assert.deepEqual(g.discard, [63]);
    const event = g.view(0).events.find(e => e.as === '退回');
    assert.match(event.text, /探底.*試探.*退回/);
    assert.equal(event.card, undefined);
    assert.equal(six.probeResults.size, 0);
    assert.equal(chief.hand.length, 0);
    assert.ok(!g.events.some(e => e.kind === 'probe' || e.skill === '拷問'));
});

test('v80 a full 調香 hand cannot expose a blocked supply and recasting different probes gives identical public views', () => {
    const g = probeTable80();
    const target = g.players[1];
    g.setActiveHero(target, '致命香水');
    target.hand = [1, 2, 3, 4, 5, 6, 7, 8];
    playProbe80(g, 65, target);
    assert.equal(g.prompt, null);
    assert.equal(g.events.find(e => e.kind === 'probe').outcome, 'none');
    assert.equal(g.view(0).roleProbs[1].軍情處, 1);
    const recast = id => {
        const game = probeTable80('六姐');
        game.players[0].hand = [id];
        assert.ok(game.recastProbe(game.players[0], id));
        return [game.view(1), game.view(-1), game.roleProbs(game.players[2])];
    };
    for (const id of [64, 69, 74]) assert.deepEqual(recast(id), recast(63));
});

test('v81 六姐 can interrogate distinct targets on one turn, sharing each limit with 探底 across replay and undo', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    for (const version of [80, 81]) {
        const g = new Match(seats, 98, version, null);
        assert.ok(g.move(0, { showAllFactions: false }));
        assert.ok(g.move(0, { hero: '六姐' }));
        const [six, , first, second] = g.players;
        const probe = (id, target) => {
            choose(g, six, 'use/試探/' + id);
            choose(g, six, target.i);
        };
        probe(66, first); // 盤查軍情 misses, but still allows 拷問.
        choose(g, six, 'yes');
        assert.equal(first.hand.length, 1);
        assert.equal(six.hand.length, 8);
        assert.equal(g.view(0).players[first.i].interrogated, true);
        assert.equal(g.view(second.i).players[first.i].interrogated, undefined);
        assert.equal(g.view(0).players[0].usedTurnSkill, version === 80 ? '拷問' : undefined);
        probe(18, first);
        assert.equal(g.view(0).players[first.i].probeResult.role, first.role);
        assert.equal(first.hand.length, 1);
        assert.doesNotMatch(g.prompt.text, /拷問/);

        const before = structuredClone(g.view(0)), len = g.actions.length;
        probe(19, second);
        if (version === 81) {
            assert.match(g.prompt.text, /拷問/);
            choose(g, six, 'yes');
            assert.equal(second.hand.length, 1);
            assert.equal(six.hand.length, 8);
        } else {
            assert.doesNotMatch(g.prompt.text, /拷問/);
            assert.equal(second.hand.length, 3);
        }
        const targets = version === 81 ? [first.i, second.i] : [first.i];
        assert.deepEqual(g.events.filter(e => e.skill === '拷問').map(e => e.target), targets);
        assert.deepEqual(g.view(0).players.filter(p => p.interrogated).map(p => p.i), targets);
        const record = JSON.parse(JSON.stringify(g.record()));
        assert.deepEqual(Match.replay(record).view(0), g.view(0));
        record.actions.length = len;
        assert.deepEqual(Match.replay(record).view(0), before);
    }
});

test('v81 拷問 only spends successful thefts, gives each bonus and resets per target on the next turn', () => {
    const g = factionTable(81, '六姐', '大美女', '刀鋒', '老金', '譯電員', '小馬哥', '禮服蒙面人', '黑玫瑰');
    const [six, , first, second] = g.players;
    six.hand = [18, 65, 19, 63];
    second.hand = [10];
    g.pile = [7, 6, 5, 4, 3, 2, 1, 0, 9];
    const probe = (id, q) => {
        choose(g, six, 'use/試探/' + id);
        choose(g, six, q.i);
    };
    g.turn = second.i;
    assert.equal(g.canInterrogate(six, first), false);
    beginEffect(g, g.runTurn(six));
    probe(18, first); // Empty hand.
    assert.equal(g.canInterrogate(six, first), true);
    probe(65, first); // 軍情補給 gives him a card.
    choose(g, six, 'pass');
    assert.equal(g.canInterrogate(six, first), true);
    assert.deepEqual(six.hand, [19, 63, 9, 0]);
    probe(19, first);
    choose(g, six, 'yes');
    assert.deepEqual(six.hand.slice(-3), [1, 2, 3]);
    assert.equal(g.canInterrogate(six, first), false);
    assert.equal(g.canInterrogate(six, second), true);
    probe(63, second);
    choose(g, six, 'yes');
    assert.deepEqual(six.hand.slice(-3), [10, 4, 5]);
    assert.equal(six.hand.length, 8);
    assert.equal(g.canInterrogate(six, second), false);

    beginEffect(g, g.runTurn(six));
    for (const q of [first, second]) {
        assert.equal(g.canInterrogate(six, q), true);
        assert.equal(g.view(0).players[q.i].interrogated, undefined);
    }
});

test('v81 BOT prefers an equally stocked enemy it can still interrogate', () => {
    const g = factionTable(81, '六姐', '大美女', '刀鋒', '老金');
    const [six, , first, second] = g.players;
    six.hand = [18, 66];
    first.hand = [10, 11, 12, 13, 14];
    second.hand = [15, 16, 17];
    g.pile = [0, 1, 2, 3, 4, 5];
    beginEffect(g, g.runTurn(six));
    choose(g, six, 'use/試探/18');
    choose(g, six, first.i);
    choose(g, six, 'yes');
    assert.equal(first.hand.length, second.hand.length);
    choose(g, six, 'use/試探/66');
    assert.equal(g.bot().key, String(second.i));
});

const independentHeroes = ['老鬼', '老槍', '禮服蒙面人', '大美女', '小馬哥', '刀鋒', '怪盜九九', '情報處長', '譯電員', '六姐', '老金'];
function missionTable(hero, version = 82) {
    const others = ['譯電員', '大美女', '刀鋒', '老槍', '老金', '六姐', '情報處長', '老鬼'].filter(h => h !== hero);
    others.splice(4, 0, hero);
    const g = factionTable(version, ...others.slice(0, 8));
    g.turn = 4;
    g.turnNo = 1;
    g.pile = [12, 13, 14, 15, 16, 17, 18, 19];
    return g;
}

test('v82 through v84 keep the eleven eligible heroes and preserve historical mission descriptions', () => {
    for (const version of [81, 82, 83, 84]) {
        const roster = Object.values(D.heroesForVersion(version)).filter(h =>
            D.canDraftHero(h, { ai: true, role: '打醬油' }, version)).map(h => h.name);
        assert.deepEqual(roster, independentHeroes);
    }
    for (const hero of Object.keys(D.heroes)) {
        const mission = D.missionForHero(hero, 82);
        assert.equal(D.missionForHero(hero, 83), mission);
        if (['老槍', '譯電員', '情報處長'].includes(hero))
            assert.equal(D.missionForHero(hero, 84), '面前紅藍情報合計至少 3 張，兩色各至少 1 張。');
        else if (hero === '老鬼') assert.match(D.missionForHero(hero, 84), /陣亡時手牌.*兩色各至少 1 張.*存活.*4 張/);
        else assert.equal(D.missionForHero(hero, 84), mission);
        for (const role of new Set(D.roles)) for (const ai of [false, true]) {
            const seat = { role, ai };
            assert.equal(D.canDraftHero(D.heroes[hero], seat, 83), D.canDraftHero(D.heroes[hero], seat, 82));
            assert.equal(D.canDraftHero(D.heroes[hero], seat, 84), D.canDraftHero(D.heroes[hero], seat, 83));
        }
        assert.equal(!!mission, independentHeroes.includes(hero));
        assert.equal(D.missionForHero(hero, 81), undefined);
        if (mission && !['大美女', '禮服蒙面人', '怪盜九九', '六姐', '老金'].includes(hero))
            assert.equal(mission, D.legacy.secretMissions[hero]);
    }
    assert.match(D.missionForHero('怪盜九九', 2), /手牌數達到 8 張/);
    assert.match(D.missionForHero('怪盜九九', 82), /紅藍情報合計至少 4 張/);
});

test('v112 the five newly eligible independents pursue and finish their private missions without ending play', () => {
    for (const [hero, last] of [['閃靈', 4], ['致命香水', 6]]) {
        const g = missionTable(hero, 112), p = g.players[4];
        p.intel = [0, 1, 3];
        assert.ok(g.pursuingMission(p));
        assert.ok(g.selfIntelValue(p, g.cards[last].color) > 0);
        p.intel.push(last);
        const before = g.view(0);
        assert.equal(g.checkVictory(), false);
        assert.ok(g.completedMissions.has(p.i));
        assert.deepEqual(g.view(0), before);
    }
    for (const steal of [true, false]) {
        const g = missionTable('貝雷帽', 112), p = g.players[4];
        p.hand = [0, 1, 3, 6];
        assert.ok(g.pursuingMission(p));
        if (steal) assert.ok(g.moveToHand(p, [4], 4));
        else {
            g.pile = [4];
            g.draw(p, 1, true);
        }
        assert.ok(g.discardHandCard(p, 4));
        assert.ok(g.completedMissions.has(p.i));
        assert.equal(g.winner, null);
    }
    const g = missionTable('職業殺手', 112), killer = g.players[4], rose = g.players[7];
    g.setActiveHero(rose, '黑玫瑰');
    beginEffect(g, g.useKill(killer));
    choose(g, killer, 1);
    assert.ok(g.completedMissions.has(killer.i));
    assert.ok(g.pursuingMission(rose));
    beginEffect(g, g.handleDeath(g.players[2], killer));
    assert.ok(g.completedMissions.has(rose.i));
    assert.equal(g.winner, null);
});

test('v82 private collection goals finish silently, persist through loss of intel and never count as camp wins', () => {
    for (const [hero, ids] of [
        ['老鬼', [0, 1, 3, 4]], ['老槍', [0, 1, 2]], ['譯電員', [3, 4, 5]],
        ['怪盜九九', [0, 3, 4, 5]], ['大美女', [6, 0, 3, 4]], ['六姐', [0, 1, 3, 4, 6]],
        ['情報處長', [3, 4, 5]], ['情報處長', [0, 1, 2, 3]], ['老金', [0, 1, 3, 4]]
    ]) {
        const g = missionTable(hero), p = g.players[4];
        if (hero === '怪盜九九') p.hand = [12, 13, 14, 15, 16, 17, 18, 19];
        p.intel = ids.slice(0, -1);
        assert.equal(g.bystanderMissionMet(p), false, hero);
        const col = g.cards[ids.at(-1)].color;
        assert.ok(g.selfIntelValue(p, col) > 0, hero);
        assert.equal(g.oneFromWin(p, p.role, col), false);
        p.intel.push(ids.at(-1));
        const before = structuredClone(g.view(0));
        assert.equal(g.checkVictory(), false);
        assert.deepEqual(g.view(0), before);
        assert.equal(g.completedMissions.has(p.i), true, hero);
        assert.equal(g.winner, null);
        p.intel.length = 0;
        assert.ok(g.bystanderMissionMet(p));
        assert.ok(g.selfIntelValue(p, col) <= 0);
        g.players[2].intel = [3, 4, 5];
        assert.ok(g.checkVictory());
        assert.equal(g.winner, '軍情處');
    }
});

test('v82 skill and death objectives use actual play, including a fatal 老鬼 hand before it is discarded', () => {
    {
        const g = missionTable('老鬼'), p = g.players[4];
        p.hand = [0, 1, 2];
        p.intel = [6, 7];
        assert.ok(g.selfIntelValue(p, '黑') > 0);
        beginEffect(g, g.receiveIntel(p, 8, g.players[0]));
        assert.equal(p.alive, false);
        assert.deepEqual(p.hand, []);
        assert.ok(g.bystanderMissionMet(p));
        assert.equal(g.winner, null);
    }
    {
        const g = missionTable('老金'), p = g.players[4];
        p.intel = [0, 3];
        assert.equal(g.bystanderMissionMet(p), false);
        beginEffect(g, g.triggerQizu(p, '被干擾'));
        choose(g, p, p.i);
        assert.ok(g.completedMissions.has(p.i));
        assert.equal(g.winner, null);
    }
    {
        const g = missionTable('大美女'), p = g.players[4];
        p.intel = [0, 3, 4, 6, 7];
        assert.equal(g.bystanderMissionMet(p), false);
        assert.ok(g.burnTargetScore(p, p, '愛情') > g.loveDrawScore(p, p));
        beginEffect(g, g.playLove(p));
        choose(g, p, p.i);
        if (g.prompt) choose(g, p, 6);
        assert.equal(g.intelCount(p, '黑'), 1);
        assert.ok(g.completedMissions.has(p.i));
    }
    {
        const g = missionTable('刀鋒'), p = g.players[4], victim = g.players[1];
        victim.intel = [6, 7];
        p.hand = [8];
        assert.ok(g.directSendScores(p, victim, 8).sealed > g.directSendScores(p, g.players[0], 8).sealed);
        beginEffect(g, g.transmitIntel(p, 8, victim.i));
        assert.equal(g.bot().key, 'seal');
        choose(g, p, 'seal');
        while (g.prompt) choose(g, g.players[g.prompt.seat], g.bot().key);
        assert.deepEqual(p.kills, [victim.i]);
        assert.ok(g.completedMissions.has(p.i));
    }
});

test('v82 death missions distinguish any two deaths from one of each camp and target the missing camp', () => {
    for (const name of ['禮服蒙面人', '小馬哥', '刀鋒']) {
        const g = missionTable(name), p = g.players[4];
        g.players[0].alive = false;
        assert.equal(g.bystanderMissionMet(p), false);
        const red = g.players[1], blue = g.players[2];
        if (name === '禮服蒙面人') {
            red.intel = [6, 7];
            assert.ok(g.attackTargetScore(p, red) > g.attackTargetScore(p, blue));
        } else {
            assert.ok(g.blackPlacementScore(p, blue) > g.blackPlacementScore(p, red));
        }
        red.alive = false;
        assert.equal(g.bystanderMissionMet(p), name === '禮服蒙面人');
        blue.alive = false;
        assert.equal(g.checkVictory(), false);
        assert.ok(g.bystanderMissionMet(p));
    }
});

test('v82 mixed missions favor the missing color instead of more of the same', () => {
    for (const [hero, ids, missing] of [
        ['大美女', [0, 1, 2], '藍'], ['老金', [0, 1], '藍'],
        ['六姐', [0, 1, 2, 3, 4], '黑'], ['六姐', [0, 1, 2, 6, 7], '藍']
    ]) {
        const g = missionTable(hero), p = g.players[4];
        p.intel = ids;
        if (hero === '老金') p.usedQizu = true;
        assert.equal(g.bystanderMissionMet(p), false, hero);
        assert.ok(g.selfIntelValue(p, '紅') <= 0, hero);
        assert.ok(g.selfIntelValue(p, missing) > 0, hero);
        p.intel.push(missing === '黑' ? 6 : 3);
        assert.equal(g.bystanderMissionMet(p), true, hero);
    }
});

test('v82 even a private probe of another independent never creates an ally or a scoring target', () => {
    const g = missionTable('老槍'), p = g.players[4], q = g.players[7];
    for (const player of g.players) {
        player.showAllFactions = false;
        g.publicClues[player.i].confirmed = null;
    }
    assert.equal(g.view(p.i).players[q.i].role, null);
    assert.equal(g.knownRoleOf(p, q), null);
    const chance = g.roleProbs(p)[q.i].打醬油;
    assert.ok(chance > 0 && chance < 1);
    p.probeResults.set(q.i, { role: '打醬油' });
    assert.equal(g.knownRoleOf(p, q), '打醬油');
    assert.equal(g.knownRoleOf(q, p), null);
    q.intel = [0, 1, 3, 4];
    assert.equal(g.allyProb(p, q), 0);
    assert.equal(g.credibleWinningAlly(p, q), false);
    assert.equal(g.atMatchPoint(q, q.role), false);
    for (const color of ['紅', '藍']) {
        assert.equal(g.oneFromWin(q, q.role, color), false);
        assert.ok(g.blockerIntelValue(p, q, color) <= 0);
        assert.ok(g.factionTrueIntelValue(g.players[0], q, color, 0, 1) === 0);
    }
});

test('red and blue predictions, sends and contests can run without reading other live roles or mission progress', () => {
    for (const version of [82, 87]) for (const seat of [1, 2]) {
        const g = missionTable('老槍', version), actor = g.players[seat], holder = g.players[4];
        g.turn = seat;
        actor.hand = [0, 3, 6, 26, 46, 55];
        holder.intel = [1, 2];
        for (const p of g.players) {
            g.publicClues[p.i].confirmed = null;
            if (p === actor) continue;
            for (const key of ['role', 'camp', 'probeResults'])
                Object.defineProperty(p, key, { get() { assert.fail('read private ' + key + ' at seat ' + p.i); } });
        }
        g.completedMissions.has = () => assert.fail('read private mission progress');
        g.bystanderMissionMet = () => assert.fail('evaluated another mission');
        assert.ok(g.roleProbs(actor, false)[holder.i].打醬油 > 0);
        assert.ok(g.buildPlayOptions(actor).some(o => o.key.startsWith('send/')));
        g.phase = '爭奪';
        g.transit = { sender: 7, holder: 4, intended: 4, cardId: 5, delivery: '直達',
            directTarget: 4, knownTo: [7], faceUp: false, forced: true, visited: new Set() };
        assert.ok(g.responseOptions(actor, [{ actor: holder, label: '收件' }], g.transit).length);
    }
});

test('independents intercept a winning third for either faction even when it cannot advance a mission', () => {
    for (const [version, completed, heroes] of [
        [82, true, independentHeroes], [84, true, independentHeroes], [84, false, ['老槍', '譯電員', '情報處長']],
        [87, true, independentHeroes], [87, false, ['老槍', '譯電員', '情報處長']]
    ]) for (const hero of heroes) {
        for (const [seat, intel, cardId] of [[1, [0, 1], 2], [2, [3, 4], 5]]) {
            const g = missionTable(hero, version), actor = g.players[4], holder = g.players[seat];
            if (completed) g.completedMissions.add(actor.i);
            else {
                actor.intel = intel.slice();
                assert.ok(g.pursuingMission(actor));
                assert.equal(g.valuesMissionColor(actor, g.cards[cardId].color), false);
            }
            actor.hand = [g.cards.find(c => c.name === '截獲').id];
            holder.intel = intel;
            g.transit = { sender: 3, holder: seat, intended: seat, cardId, delivery: '直達',
                directTarget: seat, knownTo: [3], forced: true, faceUp: true, visited: new Set() };
            beginEffect(g, g.contestIntel(g.transit));
            assert.equal(g.prompt.seat, actor.i);
            assert.match(g.bot().key, /^intercept\//, hero + ' vs ' + holder.role);
        }
    }
});

test('v82 two BOTs can complete their missions, keep playing and rewind across completion', () => {
    const g = new Match(botSeats(8), 8200000, 82, null);
    const completed = new Map();
    let first;
    while (!g.winner && g.prompt && g.actions.length < 2000) {
        const previous = g.actions.length;
        assert.ok(g.move(g.prompt.seat, g.bot()));
        for (const i of g.completedMissions) if (!completed.has(i)) {
            first ??= previous;
            completed.set(i, g.sequence);
            assert.equal(g.winner, null);
        }
    }
    assert.equal(completed.size, 2);
    assert.ok(D.campColors[g.winner]);
    assert.match(g.events[0].text, /各自執行角色的機密任務/);
    assert.ok(!g.events.slice(1).some(e => /任務/.test(e.text)));
    for (const [i, at] of completed) {
        const later = g.events.filter(e => e.id > at && e.seat === i);
        assert.ok(later.some(e => e.kind === 'transmit'));
        assert.ok(later.some(e => e.kind === 'intel' && e.delivery));
        assert.ok(later.some(e => ['intercept', 'swap', 'lure'].includes(e.kind)));
    }
    const record = g.record();
    assert.equal('completedMissions' in record, false);
    const rewind = Match.replay({ ...record, actions: record.actions.slice(0, first) });
    assert.equal(rewind.completedMissions.size, 0);
    assert.equal(rewind.winner, null);
    const replay = Match.replay(record);
    assert.deepEqual(replay.completedMissions, g.completedMissions);
    assert.deepEqual(replay.view(1), g.view(1));
});

test('v82 a known independent sender and recipient do not discourage a camp from intercepting its third', () => {
    for (const [seat, first] of [[1, 0], [2, 3]]) {
        const g = missionTable('老槍'), p = g.players[seat];
        g.turn = 7;
        p.intel = [first, first + 1];
        p.hand = [g.cards.find(c => c.name === '截獲').id];
        g.transit = { sender: 7, holder: 4, intended: 4, cardId: first + 2, delivery: '直達',
            directTarget: 4, knownTo: [7], forced: true, faceUp: true, visited: new Set() };
        beginEffect(g, g.contestIntel(g.transit));
        assert.equal(g.prompt.seat, p.i);
        assert.match(g.bot().key, /^intercept\//);
    }
});

test('independent recipients choose mission colors and useful black skills on a visible direct', () => {
    for (const [hero, colors, version = 82] of [
        ['老槍', '紅'], ['譯電員', '藍'], ['小馬哥', '黑'], ['大美女', '紅藍'],
        ['怪盜九九', '紅藍黑'], ['六姐', '紅藍黑'],
        ['老槍', '紅', 83], ['譯電員', '藍', 83],
        ['老槍', '紅藍', 84], ['譯電員', '紅藍', 84], ['情報處長', '紅藍', 84]
    ]) {
        for (const cardId of [0, 3, 6]) {
            const g = missionTable(hero, version), color = g.cards[cardId].color;
            g.turn = 7;
            g.phase = '傳遞';
            g.transit = { sender: 7, holder: 4, intended: 4, cardId, delivery: '直達',
                directTarget: 4, knownTo: [7], forced: false, faceUp: true, visited: new Set() };
            beginEffect(g, g.decideTransitStop(g.transit, g.players[7]));
            assert.equal(g.prompt.seat, 4);
            assert.equal(g.bot().key, colors.includes(color) ? 'accept' : 'reject', hero + ' ' + color);
        }
    }
});

test('v83 adds only eight probes, with the same deck and 亮劍 faces after each exhaustion', () => {
    const old = D.cardsForVersion(82), deck = D.cardsForVersion(83);
    assert.equal(old.length, 58);
    assert.deepEqual(deck.slice(0, old.length), old);
    assert.equal(deck.length, 66);
    assert.equal(new Set(deck.map(c => c.id)).size, 66);
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 1, 83, null);
    const counts = cards => ['紅', '藍', '黑'].map(color => cards.filter(c => c.color === color).length);
    const [blade, receiver] = g.players;
    g.setActiveHero(blade, '刀鋒');
    for (let n = 0; n < 3; n++) {
        const cards = g.pile.map(id => g.cards[id]);
        assert.deepEqual(cards.map(c => c.originalFace ?? c.id).sort((a, b) => a - b), deck.map(c => c.id));
        assert.deepEqual(counts(cards), [21, 21, 24]);
        const probes = cards.filter(c => c.name === '試探');
        assert.deepEqual(counts(probes), [8, 8, 4]);
        for (const kind of Object.keys(D.probeKinds))
            assert.deepEqual(counts(probes.filter(c => c.probe === kind)), [2, 2, 1]);
        for (const c of probes) {
            assert.equal(c.delivery, '密電');
            assert.equal(c.probeTitle, D.probeKinds[c.probe].title);
            assert.equal(g.directSendSkill(blade, c), '亮劍');
            for (const role of ['潛伏戰線', '軍情處']) {
                blade.role = role;
                const face = g.sendFace(blade, c.id, '亮劍');
                assert.deepEqual([face.color, face.delivery, face.printedId, face.probe], [D.campColors[role], '直達', c.id, null]);
                assert.ok(g.moveToHand(receiver, [face.id], face.id));
                assert.equal(receiver.hand.pop(), c.id);
            }
        }
        for (let i = 0; i < deck.length; i++) g.discard.push(g.takeFromPile());
        assert.equal(g.pile.length, 66);
        assert.equal(g.discard.length, (n + 1) * 66);
    }
    assert.deepEqual([g.probeRate, g.returnRate, g.lureRate, g.contestCardRate, g.swapRate, g.blackRate, g.blackDirectRate],
        [20 / 66, 8 / 66, 6 / 66, 14 / 66, 12 / 66, 24 / 66, 10 / 66]);
    assert.deepEqual(g.colorRates.密電, [9 / 28, 9 / 28, 10 / 28]);
});

test('v83 each extra probe supports private conditions, recasting, 城府, 拷問, 隔牆有耳 and 探底', () => {
    for (const card of D.cardsForVersion(83).slice(D.cardsForVersion(82).length)) {
        const { id, probe } = card, { effect, targetRole } = D.probeKinds[probe];
        const g = probeTable80('六姐', 83), [six, blue, , red, , , ghost, chief] = g.players;
        const target = targetRole === red.role ? red : blue;
        target.hand = [12, 13, 14];
        playProbe80(g, id, target);
        if (effect === 'discard') choose(g, target, 13);
        assert.equal(target.hand.length, effect === 'draw' ? 4 : 2);
        assert.equal(g.view(0).events.find(e => e.as === '試探').card, id);
        assert.equal(g.view(0).roleProbs[target.i][targetRole], 1);
        assert.equal(g.view(target.i).events.find(e => e.as === '試探').card, undefined);
        assert.equal(g.events.find(e => e.kind === 'probe').outcome, effect);
        assert.match(g.prompt.text, /拷問/);
        choose(g, six, 'yes');
        assert.equal(six.hand.length, 4);
        assert.equal(chief.hand.length, 1);
        assert.equal(g.canInterrogate(six, target), false);
        const recast = probeTable80('六姐', 83), [actor] = recast.players;
        actor.hand = [id];
        assert.ok(recast.buildPlayOptions(actor).some(o => o.key === 'recast/' + id));
        assert.ok(recast.recastProbe(actor, id));
        assert.deepEqual(recast.discard, [id]);
        assert.equal(actor.hand.length, 1);
        assert.deepEqual(recast.events.slice(1).map(e => e.kind), ['recast']);
        const back = supportTable(83, '大美女', '六姐', '情報處長'), [sender, holder, watcher] = back.players;
        sender.hand = [12];
        holder.hand = [id];
        beginEffect(back, back.transmitIntel(sender, 12));
        choose(back, holder, 'tuihui/' + id);
        assert.deepEqual(sender.intel, [12]);
        assert.deepEqual(back.discard, [id]);
        assert.equal(watcher.hand.length, 0);
        assert.equal(holder.probeResults.size, 0);
        if (targetRole !== ghost.role) {
            const miss = probeTable80('六姐', 83);
            playProbe80(miss, id, miss.players[ghost.i]);
            assert.equal(miss.players[ghost.i].hand.length, 2);
            assert.equal(miss.events.find(e => e.kind === 'probe').outcome, 'none');
            assert.match(miss.prompt.text, /拷問/);
        }
    }
});

test('v83 BOTs price the one available 英雄本色 draw for receiving, sending and contesting black', () => {
    const g = supportTable(83, '小馬哥', '大美女', '老金', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
    const [ma, ally, rival, , soy] = g.players;
    ally.hand = [7, 1];
    const scores = held => {
        ma.hand = Array.from({ length: held }, (_, i) => 12 + i);
        return [g.blackReceiptValue(ma, ma, ally), g.directSendTargetScore(ally, ma, 7),
            g.blackSkillBenefit(rival, ma, ma.role), g.blackSkillBenefit(soy, ma, ma.role)];
    };
    const one = scores(7), full = scores(8);
    assert.deepEqual(scores(3), one);
    assert.ok(one.every((score, i) => score > full[i]));
    assert.equal(one[2] - full[2], 4);
    const independent = missionTable('小馬哥', 83), player = independent.players[4];
    const before = independent.independentReceiptValue(player, '黑');
    player.hand = [0, 1, 2, 3, 4, 5, 6, 7];
    assert.ok(independent.independentReceiptValue(player, '黑') < before);
    assert.equal(D.skillsForVersion(83).英雄, D.skillsForVersion(82).英雄);
});

test('v83 Jin and both sides of the contest value three bonus cards only for another target', () => {
    const g = jinTable(83, '老鬼'), [jin, ally, enemy] = g.players;
    const tr = { sender: jin.i, holder: enemy.i, delivery: '直達' };
    jin.hand = [0, 1, 2];
    assert.equal(g.refillBonusValue(jin), 3);
    const score = () => [g.refillTargetScore(jin, jin), g.refillTargetScore(jin, ally),
        g.interferenceDrawValue(ally, tr, '調包'), g.interferenceDrawValue(enemy, tr, '調包')];
    const [self, other, support, cost] = score();
    // Compare with the same position and deck, changing only Jin's bonus.
    g.refillBonusCount = 2;
    const old = score();
    assert.equal(self, old[0]);
    assert.equal(other, old[1] + 1);
    assert.ok(support > old[2] && cost < old[3]);
    g.refillBonusCount = 3;
    jin.hand.push(3, 4, 5, 6);
    assert.equal(g.refillBonusValue(jin), g.refillBenefit(jin, jin, 1));
    jin.hand.push(7);
    assert.equal(g.refillBonusValue(jin), 0);
});

test('v83 replays both sides of the deck change through reshuffles and both skill bonuses', () => {
    const opening = {
        roles: D.roles.slice(),
        heroes: ['小馬哥', '老金', '大美女', '六姐', '刀鋒', '黑玫瑰', '老鬼', '情報處長'],
        firstSeat: 1
    };
    for (const version of [82, 83]) {
        const g = new Match(botSeats(8), 1, version, opening);
        while (!g.winner && g.prompt && g.actions.length < 2000) {
            assert.ok(g.move(g.prompt.seat, g.bot()));
            assert.ok(g.players.every(p => p.hand.length <= 8));
        }
        assert.ok(g.winner);
        assert.ok(g.events.some(e => e.skill === '英雄本色' && e.placing));
        assert.ok(g.events.some(e => e.skill === '棄卒保帥' && e.target !== e.seat));
        assert.ok(g.events.some(e => e.kind === 'shuffle'));
        // The pre-upgrade engine completed this v82 recording in exactly 537 actions.
        if (version === 82) assert.deepEqual([g.actions.length, g.rng], [537, 2668931360]);
        const replay = Match.replay(JSON.parse(JSON.stringify(g.record())));
        assert.equal(replay.heroicDrawCount, version === 82 ? 3 : 1);
        assert.equal(replay.refillBonusCount, version === 82 ? 2 : 3);
        assert.deepEqual(replay.events, g.events);
        assert.deepEqual(replay.players, g.players);
        assert.deepEqual(replay.pile, g.pile);
        assert.deepEqual(replay.view(0), g.view(0));
    }
});

test('v84 老槍, 譯電員 and 情報處長 value either color, favor a missing color and finish only on mixed intel', () => {
    for (const hero of ['老槍', '譯電員', '情報處長']) {
        const g = missionTable(hero, 84), p = g.players[4];
        const values = () => ['紅', '藍'].map(color => g.selfIntelValue(p, color));
        const [red, blue] = values();
        assert.ok(red === blue && red > 0);
        for (const ids of [[0], [0, 1], [0, 1, 2], [0, 3], [0, 3, 6, 7]]) {
            p.intel = ids;
            const scores = values();
            assert.equal(g.bystanderMissionMet(p), false);
            if (ids.length === 1) assert.ok(scores[1] > scores[0] && scores[0] > 0);
            if (ids.includes(1)) {
                assert.ok(!g.valuesMissionColor(p, '紅') && g.valuesMissionColor(p, '藍'));
                assert.ok(scores[0] <= 0 && scores[1] > 0);
            }
            if (ids.includes(3)) assert.ok(scores[0] === scores[1] && scores[0] > 0);
            p.intel = ids.map(id => id < 3 ? id + 3 : id < 6 ? id - 3 : id);
            assert.deepEqual(values(), scores.reverse());
            assert.equal(g.bystanderMissionMet(p), false);
        }
        for (const ids of [[0, 1, 3], [0, 3, 4], [0, 1, 2, 3], [3, 4, 5, 0], [0, 1, 3, 6, 7]]) {
            p.intel = ids;
            assert.ok(g.bystanderMissionMet(p));
        }
        const before = structuredClone(g.view(0));
        assert.equal(g.checkVictory(), false);
        assert.deepEqual(g.view(0), before);
        p.intel = [];
        assert.ok(g.completedMissions.has(p.i));
        assert.ok(values().every(v => v <= 0));
    }
});

test('v84 老鬼 keeps only cards needed for a mixed hand and checks them before discarding on death', () => {
    for (const [version, hand, completes, bonuses] of [
        [83, [0, 1, 2], true, [4, 4, 4]], [83, [0, 1, 3], false, [4, 4, 0]],
        [84, [0, 1, 2], false, [0, 0, 0]], [84, [3, 4, 5], false, [0, 0, 0]],
        [84, [0, 3, 9], false, [4, 4, 0]], [84, [0, 1, 3], true, [4, 4, 4]],
        [84, [3, 4, 0], true, [4, 4, 4]], [84, [0, 0, 0, 3], true, [0, 0, 0, 4]],
        [84, [0, 1, 3, 4], true, [0, 0, 0, 0]]
    ]) {
        const g = missionTable('老鬼', version), p = g.players[4];
        p.hand = hand.slice();
        p.intel = [6, 7];
        const keep = hand.map(id => g.handKeepValue(p, id));
        g.completedMissions.add(p.i);
        assert.deepEqual(hand.map((id, i) => keep[i] - g.handKeepValue(p, id)), bonuses);
        g.completedMissions.delete(p.i);
        assert.equal(g.selfIntelValue(p, '黑') > 0, completes);
        beginEffect(g, g.receiveIntel(p, 8, g.players[0]));
        assert.equal(p.alive, false);
        assert.deepEqual(p.hand, []);
        assert.equal(g.completedMissions.has(p.i), completes);
        assert.equal(g.winner, null);
    }
    const g = missionTable('老鬼', 84), p = g.players[4];
    p.intel = [0, 1, 3];
    assert.equal(g.bystanderMissionMet(p), false);
    p.intel.push(4);
    assert.ok(g.bystanderMissionMet(p));
});

test('v83 and v84 replay the same initial 老槍 and 譯電員 seats under their original mission rules', () => {
    for (const version of [83, 84]) {
        const g = new Match(botSeats(8), 8400047, version, null);
        assert.deepEqual(g.players.filter(p => p.role === '打醬油').map(p => p.hero), ['老槍', '譯電員']);
        while (!g.winner && g.prompt && g.actions.length < 2000) assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.ok(D.campColors[g.winner]);
        if (version === 83) assert.deepEqual([g.actions.length, g.rng], [264, 3446072606]);
        assert.equal(g.completedMissions.size, version === 83 ? 1 : 2);
        assert.ok(!g.events.slice(1).some(e => /任務/.test(e.text)));
        const replay = Match.replay(JSON.parse(JSON.stringify(g.record())));
        assert.deepEqual(replay.completedMissions, g.completedMissions);
        assert.deepEqual(replay.events, g.events);
        assert.deepEqual(replay.view(0), g.view(0));
    }
});

function contestText(g, holder, cardId) {
    g.transit = { sender: 3, holder, intended: holder, cardId, delivery: '文本', dir: 1,
        knownTo: [3], faceUp: true, visited: new Set(), colorClues: [], receiptClues: [] };
    beginEffect(g, g.contestIntel(g.transit));
}

test('v87 gives faction defenders the first play and still stops either third after they pass', () => {
    for (const [holder, defender, card, pair] of [[1, 6, 18, [0, 1]], [2, 5, 21, [3, 4]]]) {
        for (const version of [86, 87]) {
            const g = missionTable('老金', version), jin = g.players[4];
            g.players[holder].intel = pair;
            jin.hand = [28];
            g.players[defender].hand = [29];
            contestText(g, holder, card);
            assert.equal(g.prompt.seat, version === 86 ? jin.i : defender);
            if (version === 87) {
                assert.equal(g.bot().key, 'intercept/29');
                choose(g, g.players[defender], 'pass');
                assert.equal(g.prompt.seat, jin.i);
            }
            assert.equal(g.bot().key, 'intercept/28');
            choose(g, jin, g.bot().key);
            assert.equal(g.transit.holder, jin.i);
        }
    }
});

test('v87 restarts faction priority after a swap and preserves circular order within each group', () => {
    const g = missionTable('老金', 87);
    for (const i of [1, 4, 6, 7]) g.players[i].hand = [25 + i];
    g.players[5].hand = [56];
    contestText(g, 2, 21);
    choose(g, g.players[5], 'swap/56');
    for (const i of [6, 1, 7, 4]) choose(g, g.players[i], 'pass');
    assert.equal(g.prompt, null);
    assert.deepEqual(g.events.map(e => e.kind), ['swap']);
});

test('v87 private passes expose no turn, decision number, report or evidence to other seats', () => {
    const g = missionTable('老金', 87);
    const [human, red, blue] = g.players;
    human.showAllFactions = false;
    for (const clue of g.publicClues) clue.confirmed = null;
    for (const i of [0, 4, 5, 7]) g.players[i].hand = [26 + i];
    contestText(g, 2, 21);
    // Seat 0 is later in circular order than every BOT with an answer.
    assert.deepEqual(g.view(0).turn, [0]);
    choose(g, human, 'pass');
    const before = structuredClone(g.view(0));
    const beliefs = [red, blue].map(p => g.roleProbs(p, false));
    const serial = g.serial;
    assert.deepEqual(before.turn, []);
    assert.equal(before.decision, null);
    assert.equal(before.prompt, '');
    assert.deepEqual(before.options, []);
    for (const i of [5, 4, 7]) {
        assert.equal(g.prompt.seat, i);
        assert.deepEqual(g.view(0), before);
        assert.deepEqual([red, blue].map(p => g.roleProbs(p, false)), beliefs);
        choose(g, g.players[i], 'pass');
    }
    assert.equal(g.serial, serial);
    assert.equal(g.prompt, null);
    assert.deepEqual(g.events, []);
});

test('v87 老金 waits for missing mission colors to arrive instead of stealing a first or second text', () => {
    for (const [holder, card, own, other] of [[1, 18, 0, 3], [2, 21, 3, 0]]) {
        for (const version of [86, 87]) for (const count of [0, 1]) {
            const g = missionTable('老金', version), jin = g.players[4];
            jin.intel = [other];
            jin.usedQizu = true;
            jin.hand = [28, 29, 30];
            g.players[holder].intel = count ? [own] : [];
            assert.ok(g.valuesMissionColor(jin, g.cards[card].color));
            contestText(g, holder, card);
            assert.equal(g.prompt.seat, jin.i);
            if (version === 86) assert.match(g.bot().key, /^intercept\//);
            else {
                assert.equal(g.bot().key, 'pass');
                choose(g, jin, 'pass');
                g.transit.holder = jin.i;
                beginEffect(g, g.decideTransitStop(g.transit, g.players[3]));
                assert.equal(g.prompt.seat, jin.i);
                assert.equal(g.bot().key, 'accept');
            }
        }
    }
});

test('v87 a blind intercept cannot use the actual card and a known black keeps its old score', () => {
    const scores = [];
    for (const version of [86, 87]) {
        const g = missionTable('老金', version), jin = g.players[4];
        jin.intel = [0];
        jin.usedQizu = true;
        jin.hand = [28, 29, 30];
        g.transit = { sender: 3, holder: 2, intended: 2, directTarget: 2, cardId: 3, delivery: '直達',
            knownTo: [3], faceUp: false, forced: true, visited: new Set() };
        beginEffect(g, g.contestIntel(g.transit));
        const impact = () => g.transitActionValue(jin, jin, '截獲');
        const blind = impact();
        g.transit.cardId = 6;
        assert.equal(impact(), blind);
        g.transit.knownTo.push(jin.i);
        scores.push({ blind, black: impact() });
    }
    assert.ok(scores[1].blind < scores[0].blind);
    assert.equal(scores[1].black, scores[0].black);
});

test('v87 independent sends avoid a second true intel by changing cards or direct recipients', () => {
    for (const version of [86, 87]) for (const [text, first] of [[18, 0], [21, 3]]) {
        const g = missionTable('老金', version), jin = g.players[4], next = g.players[5];
        next.intel = [first];
        next.hand = [13, 14, 15, 7];
        const send = hand => {
            jin.hand = hand;
            g.prompt = { seat: jin.i, options: g.buildPlayOptions(jin).filter(o => o.mode === 'send') };
            return g.bot().key;
        };
        assert.equal(send([text, 6]), 'send/' + (version === 86 ? text : 6));
        assert.equal(send([text]), 'send/' + text);
        jin.hand = [first + 1];
        const target = q => g.directSendTargetScore(jin, q, first + 1);
        if (version === 87) assert.ok(target(g.players[6]) > target(next));
    }
});

test('v87 prices a later second on the predicted route without reading hidden camps or changing contest values', () => {
    const rows = [86, 87].map(version => {
        const g = missionTable('老金', version), jin = g.players[4], later = g.players[6];
        jin.hand = [4, 27, 56];
        later.intel = [3];
        for (const p of g.players) {
            g.publicClues[p.i].confirmed = null;
            if (p !== jin) Object.defineProperty(p, 'role', { get() { assert.fail('read a hidden camp'); } });
        }
        const send = g.ringSendScore(jin, 27);
        const riskFree = g.directSendTargetScore(jin, g.players[5], 4);
        g.phase = '爭奪';
        g.transit = { sender: 3, holder: later.i, intended: later.i, cardId: 21, delivery: '文本',
            dir: 1, knownTo: [3], faceUp: true, visited: new Set(), colorClues: [] };
        return { send, riskFree, lure: g.transitActionValue(jin, jin, '調虎離山'), swap: g.swapValue(jin, g.transit, 56) };
    });
    assert.ok(rows[1].send < rows[0].send);
    for (const key of ['riskFree', 'lure', 'swap']) assert.equal(rows[1][key], rows[0][key]);
});

test('v86 and v87 replay and rewind a human decision during a contest with the original BOT order', () => {
    for (const version of [86, 87]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 8700, version, null);
        assert.ok(g.move(0, { hero: '小馬哥' }));
        let checkpoint;
        while (g.prompt && !g.winner && g.actions.length < 2000) {
            if (!checkpoint && g.phase === '爭奪' && !g.prompt.seat)
                checkpoint = { length: g.actions.length, view: structuredClone(g.view(0)), move: g.bot() };
            assert.ok(g.move(g.prompt.seat, g.bot()));
        }
        assert.ok(g.winner && checkpoint);
        if (version === 86) assert.deepEqual([g.actions.length, g.rng], [610, 1394213193]);
        const record = JSON.parse(JSON.stringify(g.record()));
        const rewind = Match.replay({ ...record, actions: record.actions.slice(0, checkpoint.length) });
        assert.deepEqual(rewind.view(0), checkpoint.view);
        assert.deepEqual(rewind.bot(), checkpoint.move);
        const replay = Match.replay(record);
        assert.deepEqual(replay.view(0), g.view(0));
        assert.equal(replay.serial, g.serial);
    }
});

test('v88 英雄本色 places black without drawing, including on a lethal receipt, and v87 still draws one', () => {
    for (const [version, lethal, draws] of [[87, false, 1], [88, false, 0], [88, true, 0]]) {
        const g = supportTable(version, '小馬哥', '大美女', '老金', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
        const [ma, , target] = g.players;
        if (lethal) ma.intel = [7, 8];
        g.pile = [11, 12];
        beginEffect(g, g.receiveIntel(ma, 6));
        assert.match(g.prompt.text, /英雄本色/);
        if (version >= 88) assert.doesNotMatch(g.prompt.text, /再摸|摸一張/);
        choose(g, ma, target.i);
        assert.equal(ma.alive, !lethal);
        assert.equal(g.intelCount(target, '黑'), 1);
        assert.equal(g.cards[target.intel[0]].name, '英雄本色');
        assert.equal(g.pile.length, 2 - draws);
        assert.equal(ma.hand.length, draws);
        assert.equal(g.events.filter(e => e.kind === 'draw').length, draws);
    }
});

test('v88 貝雷帽 chooses the hand and intel separately, even when no true intel exists', () => {
    assert.deepEqual(D.heroesForVersion(87).貝雷帽.skills, ['偷天']);
    assert.deepEqual(D.heroesForVersion(88).貝雷帽.skills, ['妙手', '偷天']);
    for (const takeHand of [true, false]) {
        const { g, beret, ally, rival } = beretTable(88);
        ally.intel = [0, 3];
        g.random = () => 0.75;
        beginEffect(g, g.runTurn(beret));
        assert.match(g.prompt.text, /妙手/);
        assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '2', 'pass']);
        choose(g, beret, takeHand ? rival.i : 'pass');
        assert.match(g.prompt.text, /偷天/);
        assert.deepEqual(g.prompt.options.map(o => o.key), ['1', 'pass']);
        choose(g, beret, ally.i);
        choose(g, beret, 3);
        assert.equal(g.phase, '佈局');
        assert.deepEqual(ally.intel, [0]);
        assert.deepEqual(ally.hand, [12, 13]);
        assert.deepEqual(rival.hand, takeHand ? [14] : [14, 15]);
        assert.deepEqual(beret.hand, takeHand ? [15, 3, 18, 17] : [3, 18, 17]);
        const view = g.view(ally.i);
        assert.equal(view.players[0].hand, undefined);
        assert.equal(view.events.find(e => e.skill === '妙手')?.card, undefined);
    }
    const { g, beret, ally, rival } = beretTable(88);
    ally.intel = [];
    beginEffect(g, g.runTurn(beret));
    choose(g, beret, rival.i);
    assert.equal(rival.hand.length, 1);
    assert.equal(beret.hand.length, 3);
    assert.equal(g.phase, '佈局');
});

test('v88 偷天 can instead burn exactly one ordinary black of your choice, even at the hand limit', () => {
    for (const protectedId of [D.roseMarkers[0][0], D.killMarkers[0][0]]) {
        const { g, beret, ally } = beretTable(88);
        beret.hand = [20, 21, 22, 23, 24, 25, 26, 27];
        beret.intel = [protectedId, 6];
        beginEffect(g, g.runTurn(beret));
        assert.match(g.prompt.text, /偷天.*燒毀/);
        assert.deepEqual(g.prompt.options.map(o => o.key), ['0', 'pass']);
        assert.equal(g.move(beret.i, { key: String(ally.i) }), false);
        choose(g, beret, beret.i);
        assert.deepEqual(beret.intel, [protectedId]);
        assert.deepEqual(g.discard, [6]);
        assert.equal(beret.hand.length, 8);
        assert.equal(g.phase, '佈局');
        assert.equal(g.takeTableIntel(beret).next().done, true);
    }
    const { g, beret, ally, rival } = beretTable(88);
    beret.intel = [6, 7];
    beginEffect(g, g.runTurn(beret));
    choose(g, beret, rival.i);
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '0', 'pass']);
    choose(g, beret, beret.i);
    choose(g, beret, 7);
    assert.deepEqual(beret.intel, [6]);
    assert.deepEqual(ally.intel, [0, 1]);
    assert.deepEqual(g.discard, [7]);
    assert.equal(g.events.find(e => e.kind === 'burn').skill, '偷天');
    assert.equal(g.phase, '佈局');
});

test('v88 合謀 steals one at a time, allows repeats and preserves remaining uses through replay', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 3104, 88, null);
    assert.ok(g.move(0, { hero: '老槍' }));
    const [gun, first, second] = g.players;
    for (const key of ['skill/合謀', 'cancel', 'skill/合謀', '1', 'cancel', 'skill/合謀', '2', '1']) {
        choose(g, gun, key);
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.view(0), g.view(0));
        assert.equal(replay.rng, g.rng);
        const count = g.events.filter(e => e.skill === '合謀' && e.target != null).length;
        assert.equal(g.collusionLeft(gun), 3 - count);
        assert.equal(g.view(1).players[0].collusionLeft, count ? 3 - count : undefined);
        assert.ok(gun.hand.length <= 8);
    }
    assert.deepEqual([gun.hand.length, first.hand.length, second.hand.length], [8, 1, 2]);
    assert.deepEqual(g.events.filter(e => e.skill === '合謀' && e.target != null).map(e => e.target), [1, 2, 1]);
    const thefts = g.events.filter(e => e.skill === '合謀' && e.target != null);
    const history = g.view(0).publicSeatHistory[0];
    assert.deepEqual(thefts.map(e => history.find(row => row.id === e.id).collusionLeft), [2, 1, 0]);
    gun.hand.pop();
    assert.equal(g.collusionOption(gun), null);
    beginEffect(g, g.runTurn(gun));
    assert.equal(g.collusionLeft(gun), 3);
    assert.equal(g.view(0).players[0].usedTurnSkill, undefined);
});

test('v88 合謀 skips empty and dead seats and saves any uses blocked by a full hand', () => {
    const g = supportTable(88, '老槍', '大美女', '老金', '老鬼', '六姐', '小馬哥', '刀鋒', '譯電員');
    const [gun, a, b, c, dead] = g.players;
    gun.hand = [0, 1, 2, 3, 4, 5, 6];
    a.hand = [7];
    b.hand = [8];
    c.hand = [9];
    dead.alive = false;
    dead.hand = [10];
    assert.equal(g.nextTurnIncome(gun, g.alivePlayers()), 5);
    beginEffect(g, g.playSpecialSkill(gun, '合謀'));
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '2', '3', 'cancel']);
    choose(g, gun, a.i);
    assert.equal(g.prompt, null);
    assert.equal(gun.hand.length, 8);
    assert.equal(g.collusionLeft(gun), 2);
    assert.equal(g.collusionOption(gun), null);
    gun.hand.splice(0, 3);
    beginEffect(g, g.playSpecialSkill(gun, '合謀'));
    assert.deepEqual(g.prompt.options.map(o => o.key), ['2', '3', 'cancel']);
    choose(g, gun, b.i);
    choose(g, gun, c.i);
    assert.deepEqual(gun.hand.slice(-3), [7, 8, 9]);
    assert.equal(g.collusionLeft(gun), 0);
    assert.equal(g.prompt, null);
    g.turn = b.i;
    assert.equal(g.canCollude(gun), false);
});

test('v88 英雄 offers four cards to self or another survivor and can be declined independently of 悼亡', () => {
    for (const [key, held, gain] of [['0', 0, 4], ['1', 0, 4], ['1', 7, 1], ['pass', 0, 0]]) {
        const g = supportTable(88, '禮服蒙面人', '大美女', '老金', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
        const [mask, ally, dead] = g.players;
        dead.alive = false;
        if (key === '1') mask.hand = [20, 21, 22, 23, 24, 25, 26, 27];
        ally.hand = D.cards.slice(30, 30 + held).map(c => c.id);
        g.pile = [10, 11, 12, 13, 14];
        beginEffect(g, g.receiveIntel(mask, 6));
        assert.match(g.prompt.text, /英雄.*四張/);
        assert.equal(g.move(mask.i, { key: String(dead.i) }), false);
        assert.equal(g.prompt.options.some(o => o.target === mask.i), key !== '1');
        choose(g, mask, key);
        assert.equal(mask.hand.length, key === '1' ? 8 : gain);
        assert.equal(ally.hand.length, held + (key === '1' ? gain : 0));
        assert.equal(g.pile.length, 5 - gain);
        assert.deepEqual(mask.intel, [6]);
        assert.equal(g.events.find(e => e.skill === '英雄')?.target, gain ? Number(key) : undefined);
    }
    const g = supportTable(88, '禮服蒙面人', '大美女', '老金', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
    const [mask, ally] = g.players;
    beginEffect(g, g.receiveIntel(mask, D.roseMarkers[0][0]));
    assert.equal(g.prompt, null);
    mask.intel.push(7);
    beginEffect(g, g.receiveIntel(mask, 6));
    assert.equal(mask.alive, false);
    assert.match(g.prompt.text, /悼亡/);
    choose(g, mask, ally.i);
    assert.equal(ally.hand.length, 8);
    assert.equal(g.events.some(e => e.skill === '英雄'), false);
});

test('v88 棄卒保帥 refills first and subsequently steals only from the current interferer, once per incident', () => {
    const g = jinTable(88, '老鬼');
    const [jin, ally, first, second] = g.players;
    jin.hand = [0];
    first.hand = [3, 4];
    second.hand = [5, 6];
    g.pile = [30, 29, 28, 27, 26, 25, 24, 23, 22, 21, 20];
    const interfere = (who, action) => beginEffect(g, g.afterInterference(who, { sender: jin.i }, action));
    interfere(jin, '調包');
    assert.equal(g.prompt, null);
    interfere(first, '截獲');
    assert.match(g.prompt.text, /棄卒保帥.*補至八張/);
    choose(g, jin, ally.i);
    assert.equal(ally.hand.length, 8);
    assert.deepEqual(jin.hand, [0, 26, 27, 28]);
    assert.equal(jin.usedQizu, true);
    interfere(second, '調虎離山');
    assert.deepEqual(g.prompt.options.map(o => o.key), ['3', 'pass']);
    assert.equal(g.move(jin.i, { key: String(first.i) }), false);
    const rng = g.rng;
    choose(g, jin, 'pass');
    assert.equal(g.rng, rng);
    assert.deepEqual(second.hand, [5, 6]);
    for (const [who, action] of [[first, '調包'], [second, '退回'], [first, '截獲']]) {
        const hand = who.hand.slice();
        interfere(who, action);
        assert.deepEqual(g.prompt.options.map(o => o.key), [String(who.i), 'pass']);
        choose(g, jin, who.i);
        assert.equal(who.hand.length, hand.length - 1);
        assert.ok(hand.includes(jin.hand.at(-1)) && !who.hand.includes(jin.hand.at(-1)));
        assert.equal(g.events.at(-1).card, undefined);
    }
    assert.equal(jin.hand.length, 7);
    interfere(first, '截獲');
    assert.equal(g.prompt, null);
    g.turn = second.i;
    interfere(second, '截獲');
    assert.equal(g.prompt, null);
    g.turn = jin.i;
    g.turnNo++;
    interfere(second, '截獲');
    assert.match(g.prompt.text, /補至八張/);
    choose(g, jin, jin.i);
    assert.equal(jin.hand.length, 8);
    interfere(second, '截獲');
    assert.equal(g.prompt, null);
    assert.equal(second.hand.length, 1);
});

test('v88 刀鋒 draws three in his draw phase, also when copied, without changing the deal or older games', () => {
    for (const version of [87, 88]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 3104, version, null);
        assert.ok(g.move(0, { hero: '刀鋒' }));
        const [blade, other] = g.players;
        const count = version === 88 ? 3 : 2;
        assert.equal(g.drawPhaseCount(blade), count);
        assert.equal(blade.hand.length, 3 + count);
        assert.equal(other.hand.length, 3);
        assert.equal(g.events.filter(e => e.skill === '精明').length, Number(version === 88));
        assert.ok(g.hasSkill(blade, '亮劍') && g.hasSkill(blade, '密令'));
    }
    const g = supportTable(88, '千面人', '刀鋒', '老金', '大美女', '六姐', '老槍', '小馬哥', '譯電員');
    const [copy, blade] = g.players;
    beginEffect(g, g.runTurn(copy));
    choose(g, copy, 'skill/易容');
    choose(g, copy, blade.i);
    assert.equal(copy.hand.length, 3);
    assert.ok(g.hasSkill(copy, '精明'));
});

test('v88 棄卒保帥 sees the second player after a swap and intercept on one delivery', () => {
    const g = supportTable(88, '老金', '大美女', '六姐', '老鬼', '老槍', '小馬哥', '刀鋒', '怪盜九九');
    const [jin, ally, swapper, interceptor] = g.players;
    jin.hand = [0, 2];
    ally.hand = [1];
    swapper.hand = [46, 3];
    interceptor.hand = [28, 4];
    g.pile = [5, 6, 7, 8, 9, 10, 11, 18, 19, 20, 21];
    beginEffect(g, g.transmitIntel(jin, 0, ally.i));
    choose(g, ally, 'accept');
    choose(g, swapper, 'swap/46');
    choose(g, jin, ally.i);
    assert.equal(ally.hand.length, 8);
    assert.equal(jin.hand.length, 4);
    choose(g, interceptor, 'intercept/28');
    assert.deepEqual(g.view(jin.i).options.map(o => o.key), [String(interceptor.i), 'pass']);
    assert.deepEqual(g.view(swapper.i).options, []);
    choose(g, jin, interceptor.i);
    assert.deepEqual(jin.hand, [2, 8, 7, 6, 4]);
    assert.deepEqual(swapper.hand, [3]);
    assert.deepEqual(interceptor.hand, []);
    assert.deepEqual(interceptor.intel, [46]);
    assert.equal(g.prompt, null);
});

function protectedShotTable(version = 89) {
    return supportTable(version, '閃靈', '大美女', '老金', '黑玫瑰', '職業殺手', '老槍', '刀鋒', '貝雷帽');
}

test('v89 a double 狙擊 replays both the self-rescue offer and its result for both seats', () => {
    for (const hero of ['黑玫瑰', '職業殺手']) {
        const seats = botSeats(8);
        seats[0].ai = seats[1].ai = false;
        const g = new Match(seats, 2, 89, null);
        assert.ok(g.move(0, { hero }));
        assert.ok(g.move(1, { hero: '閃靈' }));
        const [sender, flash] = g.players;
        choose(g, sender, flash.i);
        assert.deepEqual(g.view(sender.i).options, []);
        assert.deepEqual(g.view(flash.i).options.map(o => o.key), ['skill/狙擊', 'pass']);
        const pending = structuredClone(g.record());
        choose(g, flash, 'skill/狙擊');
        assert.deepEqual(flash.intel, []);
        assert.equal(flash.sniperUsesLeft, 0);
        const replay = Match.replay(g.record());
        for (const seat of [0, 1]) assert.deepEqual(replay.view(seat), g.view(seat));
        const undo = Match.replay(pending);
        const sniper = undo.players[flash.i];
        assert.equal(sniper.sniperUsesLeft, 2);
        assert.equal(sniper.intel.length, 1);
        assert.equal(undo.prompt.seat, sniper.i);
        assert.match(undo.prompt.text, /消耗 2 次【狙擊】/);
    }
});

test('v89 狙擊 spends both uses on either protected black, only after the player confirms the card', () => {
    for (const id of [D.roseMarkers[1][0], D.killMarkers[1][0]]) {
        const g = protectedShotTable();
        const [flash, owner] = g.players;
        owner.intel = [6, id];
        if (g.cards[id].placedBy) owner.roseBurnPending = true;
        assert.deepEqual(g.burnableIntel(owner, '黑', '偷天'), [6]);
        assert.deepEqual(g.burnableIntel(owner, '黑', '愛情'), [6, id]);
        assert.deepEqual(g.burnableIntel(owner, '黑'), [6]);
        const select = () => {
            beginEffect(g, g.playSniper(flash));
            choose(g, flash, owner.i);
            assert.match(g.prompt.options.find(o => o.card === id).label, /消耗 2 次/);
            assert.doesNotMatch(g.prompt.options.find(o => o.card === 6).label, /消耗 2 次/);
        };
        select();
        choose(g, flash, 'cancel');
        assert.deepEqual(owner.intel, [6, id]);
        assert.equal(flash.sniperUsesLeft, 2);
        select();
        choose(g, flash, id);
        assert.deepEqual(owner.intel, [6]);
        assert.ok(!owner.roseBurnPending);
        assert.equal(flash.sniperUsesLeft, 0);
        assert.equal(g.sniperOption(flash), null);
        assert.ok(!g.discard.includes(id));
        const burn = g.events.findLast(e => e.kind === 'burn');
        assert.match(burn.text, /消耗 2 次，本局剩 0 次/);
        assert.equal(g.view(0).publicSeatHistory[0].findLast(s => s.id <= burn.id).sniperUsesLeft, 0);
    }
});

test('v89 one remaining 狙擊 can still burn ordinary intel but cannot target protected cards or spend past zero', () => {
    const g = protectedShotTable();
    const [flash, owner, other] = g.players;
    const rose = D.roseMarkers[1][0], kill = D.killMarkers[2][0];
    owner.intel = [rose, 6];
    other.intel = [kill, 7];
    beginEffect(g, g.playSniper(flash));
    choose(g, flash, owner.i);
    choose(g, flash, 6);
    assert.equal(flash.sniperUsesLeft, 1);
    assert.deepEqual(g.sniperTargets(flash).map(p => p.i), [other.i]);
    beginEffect(g, g.playSniper(flash));
    choose(g, flash, other.i);
    assert.deepEqual(g.prompt.options.map(o => o.key), ['7', 'cancel']);
    assert.equal(g.move(flash.i, { key: String(kill) }), false);
    assert.equal(g.sniperCardBurnScore(flash, owner, rose), -Infinity);
    assert.equal(g.removeIntelCard(other, kill, true, '狙擊', flash), false);
    choose(g, flash, 7);
    assert.equal(flash.sniperUsesLeft, 0);
    assert.deepEqual(owner.intel, [rose]);
    assert.deepEqual(other.intel, [kill]);
});

test('v89 a double 狙擊 can stop a lethal 擊殺 or 血染玫瑰 at placement, without a cheaper alternative', () => {
    for (const id of [D.roseMarkers[1][0], D.killMarkers[1][0]]) {
        for (const [version, shots, rescue] of [[89, 2, true], [89, 2, false], [89, 1, false], [88, 2, false]]) {
            const g = protectedShotTable(version);
            const [flash, owner, , rose, killer] = g.players;
            const sender = g.cards[id].placedBy ? rose : killer;
            g.turn = sender.i;
            flash.sniperUsesLeft = shots;
            owner.intel = [6, 7];
            beginEffect(g, g.receiveIntel(owner, id, sender));
            if (version === 89 && shots === 2) {
                assert.equal(g.prompt.seat, flash.i);
                assert.match(g.prompt.text, /消耗 2 次【狙擊】/);
                assert.deepEqual(g.prompt.options.map(o => o.key), ['skill/狙擊', 'pass']);
                assert.equal(g.move(flash.i, { key: '6' }), false);
                assert.equal(g.bot().key, 'skill/狙擊');
                choose(g, flash, rescue ? 'skill/狙擊' : 'pass');
            }
            assert.equal(g.prompt, null);
            assert.equal(owner.alive, rescue);
            assert.deepEqual(owner.intel, rescue ? [6, 7] : [6, 7, id]);
            assert.equal(flash.sniperUsesLeft, rescue ? 0 : shots);
            assert.equal(g.events.filter(e => e.kind === 'burn').length, Number(rescue));
            if (version === 88) assert.equal(g.canRemoveIntel(id, '狙擊', owner, flash), false);
        }
    }
});

test('v90 英雄本色 pressures a likely enemy with an unused 鬼手 but still takes a clear kill', () => {
    for (const version of [89, 90]) {
        const g = supportTable(version, '刀鋒', '小馬哥', '老鬼', '老金', '老槍', '譯電員', '怪盜九九', '禮服蒙面人');
        const [, ma, ghost, jin, other] = g.players;
        g.turn = ma.i;
        ghost.hand = [12, 13, 14];
        jin.hand = [15, 16, 17];
        ghost.intel = [3];
        // Three-to-two odds of blue versus independent. Jin is known blue.
        g.publicClues[ghost.i].confirmed = g.publicClues[other.i].confirmed = null;
        g.publicClues[ghost.i].roleEvidence.軍情處 = Math.log(1.5);
        beginEffect(g, g.placeBlackIntel(ma, '英雄本色'));
        assert.equal(g.bot().key, String(version === 90 ? ghost.i : jin.i));
        const score = () => g.blackPlacementScore(ma, ghost);
        const ready = score();
        ghost.hand = [0, 1, 2];
        assert.equal(score(), ready, 'hidden card colors must not affect the target');
        ghost.usedOnce.鬼手 = true;
        assert.ok(score() < g.blackPlacementScore(ma, jin));
        assert.equal(score() < ready, version === 90);
        ghost.usedOnce.鬼手 = false;
        jin.intel = [6, 7];
        assert.ok(g.blackPlacementScore(ma, jin) > score());
    }
});

test('v90 老鬼 saves 鬼手 and recasts when 譯電員 has two reds and killing 小馬哥 costs 老金', () => {
    for (const version of [89, 90]) {
        const g = supportTable(version, '刀鋒', '譯電員', '老鬼', '老金', '老槍', '小馬哥', '怪盜九九', '禮服蒙面人');
        const [, reader, ghost, jin, , ma, thief] = g.players;
        g.turn = ghost.i;
        ghost.hand = [19, 74, 26, 2];
        ghost.intel = [3];
        reader.intel = [18, 1, 4];
        ma.intel = [0, 6, 7];
        jin.intel = [8, 9];
        thief.intel = [5];
        g.prompt = { seat: ghost.i, options: g.buildPlayOptions(ghost) };
        assert.equal(g.bot().key, version === 90 ? 'recast/74' : 'skill/鬼手');
        assert.ok(g.prompt.options.some(o => o.key === 'skill/鬼手'), 'manual play stays legal');
        if (version === 89) {
            beginEffect(g, g.playGhostHand(ghost));
            assert.equal(g.bot().key, String(reader.i));
        }
    }
});

test('v90 鬼手 still plays a lethal black or a winning first black for an allied 偽造師', () => {
    for (const win of [false, true]) {
        const { g, ghost, ma: ally, target, play } = ghostMaTable(90, 0);
        if (win) {
            g.setActiveHero(ally, '偽造師');
            ally.intel = [0, 1];
        }
        assert.equal(play(), 'skill/鬼手');
        beginEffect(g, g.playGhostHand(ghost));
        for (const key of [String(win ? ally.i : target.i), '6']) {
            assert.equal(g.bot().key, key);
            choose(g, ghost, key);
        }
        if (win) assert.equal(g.winner, ghost.role);
        else assert.equal(target.alive, false);
    }
});

function oppositionTable(version, hero = '小馬哥', recipient = '譯電員') {
    const g = supportTable(version, hero, '致命香水', recipient, '大美女', '老槍', '老金', '六姐', '禮服蒙面人');
    const [actor, observer, target, spare] = g.players;
    // One undisclosed seat of each camp. The target is known blue.
    g.publicClues[actor.i].confirmed = g.publicClues[spare.i].confirmed = null;
    const red = () => g.roleProbs(observer)[actor.i].潛伏戰線;
    return { g, actor, observer, target, spare, red };
}

test('v91 香水 remembers 小馬哥 denying 譯電員 twice and giving her black, but honors a confirmed rival', () => {
    for (const [version, enemy] of [[90, false], [91, false], [91, true]]) {
        const { g, actor, observer, target, spare, red } = oppositionTable(version);
        const [, , , , , , six, address] = g.players;
        if (enemy) {
            [actor.role, spare.role] = [spare.role, actor.role];
            for (const p of [actor, spare]) p.camp = D.camps[p.role];
        }
        target.lastQuickTheftTurn = g.turnNo;
        actor.intel = [21];
        six.hand = [4];
        actor.hand = [13];
        beginEffect(g, g.transmitIntel(six, 4, target.i));
        choose(g, target, 'accept');
        choose(g, actor, 'lure/13/2');
        const lured = red();

        beginEffect(g, g.placeBlackIntel(actor, '英雄本色'));
        choose(g, actor, target.i);
        const attacked = red();
        target.hand = [5];
        actor.hand = [29];
        beginEffect(g, g.transmitIntel(target, 5, address.i));
        choose(g, address, 'reject');
        choose(g, actor, 'intercept/29');
        assert.equal(g.intelCount(actor, '藍'), 2);
        if (version === 91) {
            assert.ok(lured > 0.5 && attacked > 0.85 && red() > attacked && red() < 1);
        } else assert.equal(red(), attacked);

        if (enemy) observer.probeResults.set(actor.i, { role: actor.role });
        const card = enemy ? 3 : 6;
        actor.hand = [card, 1, 2];
        observer.hand = [28, 30];
        beginEffect(g, g.transmitIntel(actor, card, address.i));
        choose(g, address, 'reject');
        assert.equal(g.prompt.seat, observer.i);
        assert.equal(g.transitColor(g.transit, observer.i), null);
        if (enemy || version === 90) assert.match(g.bot().key, /^intercept\//);
        else {
            assert.equal(g.bot().key, 'pass');
            choose(g, observer, 'pass');
            assert.match(g.prompt.text, /英雄本色/);
        }
    }
});

test('v91 deliberate black is strong, bounded evidence for human and BOT actors and updates on later probes', () => {
    for (const ai of [false, true]) {
        const { g, actor, observer, target, red } = oppositionTable(91);
        actor.ai = ai;
        g.publicClues[target.i].confirmed = g.publicClues[5].confirmed = null;
        beginEffect(g, g.placeBlackIntel(actor, '英雄本色'));
        choose(g, actor, target.i);
        assert.equal(red(), 0.5, 'opposition alone cannot identify a color');
        const before = g.roleProbs(null);
        observer.probeResults.set(target.i, { role: '軍情處' });
        assert.ok(red() > 0.9 && red() < 1);
        observer.probeResults.set(target.i, { role: '潛伏戰線' });
        assert.ok(red() < 0.1 && red() > 0);
        assert.deepEqual(g.roleProbs(null), before, 'the private result stays private');
        for (let i = 0; i < 20; i++) g.recordBlackAttack(actor, target);
        assert.ok(red() > 0.01, 'repeated attacks cannot prove a camp');
        observer.probeResults.set(actor.i, { role: '潛伏戰線' });
        assert.equal(red(), 1);
    }
});

test('v91 discounts black that can help its recipient and ignores random placements', () => {
    for (const [hero, skill] of [['職業殺手', '擊殺'], ['黑玫瑰', '血染玫瑰']]) {
        for (const recipient of ['譯電員', '小馬哥', '偽造師']) {
            const { g, actor, target, red } = oppositionTable(91, hero, recipient);
            beginEffect(g, g.placeBlackIntel(actor, skill));
            choose(g, actor, target.i);
            if (recipient === '譯電員') assert.ok(red() > 0.8 && red() < 1);
            if (recipient === '小馬哥') assert.ok(red() < 0.7);
            if (recipient === '偽造師') assert.equal(red(), 0.5);
        }
    }
    const { g, actor, target, red } = oppositionTable(91);
    beginEffect(g, g.receiveIntel(target, 6, actor, { dealtRandomly: true }));
    assert.equal(red(), 0.5);
});

test('v91 a lone forced gift from an unverified sender carries less weight than a corroborated gift', () => {
    for (const version of [90, 91]) {
        const { g, actor, target, red } = oppositionTable(version, '小馬哥', '刀鋒');
        g.publicClues[target.i].confirmed = g.publicClues[5].confirmed = null;
        g.publicClues[target.i].roleEvidence.軍情處 = Math.log(20);
        const before = red();
        g.recordDirectedIntel(target.i, actor.i, '藍');
        assert.ok(red() < before);
        assert.equal(red() > 0.5, version === 91);
        g.recordDirectedIntel(target.i, actor.i, '藍');
        assert.ok(red() < 0.25);
    }
});

test('v91 a black 密令 points at the intended seat after reveal, even if intercepted', () => {
    const { g, actor, observer, target, spare, red } = oppositionTable(91, '刀鋒', '情報處長');
    actor.hand = [6];
    spare.hand = [28];
    beginEffect(g, g.transmitIntel(actor, 6, target.i));
    choose(g, actor, 'seal');
    assert.equal(g.transitColor(g.transit, observer.i), null);
    assert.equal(red(), 0.5);
    choose(g, spare, 'intercept/28');
    assert.deepEqual(spare.intel, [6]);
    assert.ok(red() > 0.8 && red() < 1);
    assert.ok(g.intelChoiceEvidence.get('0/2').opposition > 1);
    assert.ok(!g.intelChoiceEvidence.has('0/3') && !g.intelChoiceEvidence.has('3/2'));
});

test('v91 a blind 截獲 is evaluated once the original is exposed, independently of a later 調包', () => {
    for (const id of [3, 6]) {
        const { g, actor, observer, target, red } = oppositionTable(91, '小馬哥', '情報處長');
        const sender = g.players[6], swapper = g.players[5];
        sender.hand = [id];
        actor.hand = [29];
        swapper.hand = [52];
        beginEffect(g, g.transmitIntel(sender, id, target.i));
        choose(g, target, 'accept');
        choose(g, actor, 'intercept/29');
        assert.equal(g.transitColor(g.transit, observer.i), null);
        assert.equal(red(), 0.5);
        choose(g, swapper, 'swap/52');
        assert.deepEqual(actor.intel, [52]);
        assert.ok(Math.abs(red() - (id === 3 ? 0.6 : 0.5)) < 1e-8);
    }
});

function blackDirectTable(version, hero = '老金') {
    const g = supportTable(version, hero, '小馬哥', '六姐', '譯電員', '老鬼', '老槍', '職業殺手', '大美女');
    const [sender, ma, six, reader, soy, ally] = g.players;
    sender.ai = true;
    sender.hand = [6, 2];
    const reach = q => g.routeOutcomes(sender, sender, '直達', [q, sender]).at(-1).chance[2];
    const score = (q, id = 6, cache = new Map()) => g.directSendScores(sender, q, id, cache).open;
    return { g, sender, ma, six, reader, soy, ally, reach, score };
}

test('v92 scales black focus by acceptance, including cached routes, 速譯 and compulsory 密令', () => {
    const scores = [91, 92].map(version => {
        const { g, sender, six, reader, score, reach } = blackDirectTable(version, '刀鋒');
        six.intel = [4, 5];
        reader.intel = [21, 22];
        const cache = new Map();
        const direct = target => {
            score(target, 2, cache); // A different color can populate the route first.
            const { open, sealed } = g.directSendScores(sender, target, 6, cache);
            assert.equal(open, score(target));
            return { open, sealed, reach: reach(target) };
        };
        return { informed: direct(reader), blind: direct(six) };
    });
    const [old, now] = scores;
    assert.equal(now.informed.reach, 0);
    assert.ok(old.informed.open > 0 && now.informed.open < 0);
    assert.equal(now.informed.sealed, old.informed.sealed);
    assert.ok(now.blind.reach > 0 && now.blind.reach < 1);
    const full = old.informed.open - now.informed.open;
    assert.ok(Math.abs(old.blind.open - now.blind.open - full * (1 - now.blind.reach)) < 1e-8);
});

test('v92 Jin keeps a winning swap and draws an enemy interception instead of losing it to 速譯', () => {
    for (const version of [91, 92]) {
        const { g, sender, ma, six, reader } = blackDirectTable(version);
        sender.hand = [];
        sender.intel = [0, 1];
        reader.intel = [3, 4];
        reader.hand = [34, 35, 36, 37];
        six.hand = [28, 29, 30, 31];
        g.pile = [2, 5, 7, 8, 9, 10, 11, 46, 6];
        beginEffect(g, g.runTurn(sender));
        assert.equal(g.bot().key, 'send/6');
        choose(g, sender, 'send/6');
        assert.equal(g.bot().key, String(version === 91 ? reader.i : ma.i));
        if (version === 91) continue;
        choose(g, sender, ma.i);
        assert.equal(g.bot().key, 'reject');
        choose(g, ma, 'reject');
        assert.equal(g.bot().key, 'swap/46');
        choose(g, sender, 'swap/46');
        assert.match(g.bot().key, /^intercept\//);
        choose(g, six, g.bot().key);
        assert.equal(g.prompt.seat, sender.i);
        assert.match(g.prompt.text, /棄卒保帥/);
        choose(g, sender, g.bot().key);
        assert.equal(sender.hand.length, 3);
        assert.ok(g.players.some(q => q !== sender && q.hand.length === 8));
    }
});

test('v92 Jin values a credible hidden return using only public opposing hand sizes and the unused refill', () => {
    const { g, sender, six, reader, ally, score } = blackDirectTable(92);
    sender.intel = [0, 1];
    sender.hand = [6];
    const bonus = q => {
        const total = score(q);
        sender.lastQizuTurn = g.turnNo;
        const spent = score(q);
        delete sender.lastQizuTurn;
        return total - spent;
    };
    assert.equal(bonus(ally), 0);
    ally.hand = [28, 29];
    assert.equal(bonus(ally), 0);
    ally.hand = [];
    six.hand = [28, 29];
    const bait = bonus(ally);
    assert.ok(bait > 0);
    assert.equal(bonus(reader), 0);
    six.hand = [4, 5];
    assert.equal(bonus(ally), bait);
    six.hand = [28, 29];
    beginEffect(g, g.transmitIntel(sender, 6, ally.i));
    assert.equal(g.bot().key, 'reject');
    choose(g, ally, 'reject');
    assert.match(g.bot().key, /^intercept\//);
    choose(g, six, g.bot().key);
    assert.match(g.prompt.text, /棄卒保帥/);
});

test('v92 a second black creates a finish without match point, weighted by the chance of landing it', () => {
    const [old, now] = [91, 92].map(version => {
        const { g, sender, six, reach } = blackDirectTable(version, '刀鋒');
        six.intel = [7, 8];
        assert.equal(g.atMatchPoint(six, six.role), false);
        return { ...g.directSendScores(sender, six, 6, new Map()), reach: reach(six) };
    });
    assert.ok(now.sealed > old.sealed && now.open > old.open);
    assert.ok(Math.abs(now.open - old.open - now.reach * (now.sealed - old.sealed)) < 1e-8);
});

test('v92 a teammate at match point can send Ma a blind black to finish 六姐 and still get a known winner back', () => {
    for (const version of [91, 92]) {
        const { g, sender, ma, six, score, reach } = blackDirectTable(version, '情報處長');
        sender.intel = [0, 1];
        sender.hand = [6];
        six.intel = [7, 8];
        ma.intel = [9];
        const known = g.routeOutcomes(sender, sender, '直達', [ma, sender], [ma.i]).at(-1);
        assert.equal(known.chance[0], 0);
        assert.equal(known.chance[2], 1);
        const best = g.scoreHandSends(sender).bestRawSend;
        assert.equal(score(ma) === best, version === 92);
        assert.equal(reach(ma) > 0.5, version === 92);
        beginEffect(g, g.transmitIntel(sender, 6, ma.i));
        assert.equal(g.transitColor(g.transit, ma.i), null);
        assert.equal(g.bot().key, version === 92 ? 'accept' : 'reject');
        if (version === 91) continue;
        choose(g, ma, 'accept');
        assert.equal(g.bot().key, String(six.i));
        choose(g, ma, six.i);
        assert.equal(g.intelCount(ma, '黑'), 2);
        assert.equal(six.alive, false);
    }
});

test('v92 Ma needs a safe, available shot at a likely opponent for a relay', () => {
    for (const reason of ['spent', 'lethal', 'forger', 'ally', 'soy', 'rival Ma']) {
        const { g, sender, ma, six, reader, ally, soy, reach } = blackDirectTable(92, '情報處長');
        sender.intel = [0, 1];
        sender.hand = [6];
        const victim = reason === 'ally' ? ally : reason === 'soy' ? soy : six;
        victim.intel = [7, 8];
        if (reason === 'spent') ma.usedRoundSkill = '英雄本色';
        if (reason === 'lethal') ma.intel = [9, 10];
        if (reason === 'forger') g.setActiveHero(six, '偽造師');
        if (reason === 'rival Ma') {
            g.setActiveHero(ma, '老金');
            g.setActiveHero(reader, '小馬哥');
            assert.equal(g.heroicRelayPriority(sender, reader), 0);
            continue;
        }
        assert.equal(g.heroicRelayPriority(sender, ma), 0, reason);
        assert.ok(reach(ma) < 0.5, reason);
    }
});

function interceptorTable(version = 93, hero = '黑玫瑰') {
    const g = supportTable(version, '刀鋒', '老金', hero, '致命香水', '情報處長', '怪盜九九', '大美女', '老鬼');
    const [, jin, actor, ally, director, thief] = g.players;
    g.turn = actor.i;
    g.roundNo = 4;
    actor.intel = [3, 4];
    jin.intel = [6, 7];
    jin.hand = [19, 20, 21, 22, 23, 24];
    director.intel = [8, 9];
    director.hand = [12, 13, 14, 15, 16, 17, 18];
    thief.intel = [10, 1];
    g.pile = [25, 11, 46];
    const intercept = (p, card = 26) => {
        const tr = { holder: 7, cardId: 0, faceUp: true };
        g.event('card', p, '打出【截獲】', { as: '截獲', card });
        g.recordMoveColorClue(tr, p, '截獲');
        g.recordRevealedIntel(tr);
    };
    return { g, jin, actor, ally, director, thief, intercept };
}

test('v93 血染玫瑰 removes an active interceptor before an idle two-black rival or a self-burner', () => {
    for (const version of [92, 93]) for (const last of [false, true]) {
        const { g, jin, actor, ally, director, thief, intercept } = interceptorTable(version);
        intercept(director);
        actor.roseUsesLeft = last ? 1 : 2;
        if (last) {
            jin.alive = false;
            jin.hand = [];
            ally.intel = [5, 14];
            director.hand = [12, 13, 15, 16, 17, 18, 19, 20];
            for (const card of [27, 28, 29]) intercept(director, card);
        }
        assert.equal(g.roleProbs(actor)[director.i].打醬油, 1);
        beginEffect(g, g.placeBlackIntel(actor, '血染玫瑰'));
        const target = version === 93 ? director : last ? thief : jin;
        assert.equal(g.bot().key, String(target.i));
        choose(g, actor, target.i);
        assert.equal(director.alive, version === 92);
        assert.equal(g.intelCount(director, '黑'), version === 93 ? 3 : 2);
    }
});

test('v93 a credible teammate alone can justify the third black, but a color pair or a past play alone cannot', () => {
    const { g, jin, actor, ally, director, intercept } = interceptorTable();
    const score = () => g.blackPlacementScore(actor, director, true);
    assert.ok(score() < 0, 'a large hand alone is not a demonstrated threat');
    intercept(jin);
    assert.ok(score() < 0, 'history belongs to the acting seat');
    intercept(director, 27);
    const ready = score();
    assert.ok(ready > 0, 'a soy player with no true intel can still block a win');
    actor.intel = [];
    assert.ok(score() < 0);
    jin.intel.push(3, 4);
    assert.ok(score() < 0, 'a red seat with two blue intel is not a blue collector');
    jin.intel.splice(2);
    ally.intel = [3, 4];
    assert.equal(score(), ready);
    director.intel.pop();
    assert.ok(score() < 0, 'one more black must be lethal');
    director.intel.push(9);
    director.hand.length = 2;
    assert.ok(score() > 0 && score() < ready);
    director.hand = [];
    assert.ok(score() < 0);
});

test('v93 interception pressure uses visible plays and unknown cards, never a private hand or mission state', () => {
    const { g, actor, director, intercept } = interceptorTable();
    intercept(director);
    const score = () => g.attackTargetScore(actor, director, { kill: true });
    const value = score();
    director.hand = [27, 28, 29, 30, 31, 32, 33];
    g.completedMissions.add(director.i);
    assert.equal(score(), value);
    director.hand = [12, 13, 14, 15, 16, 17, 18];
    for (const card of [27, 28, 29, 30, 31, 32]) intercept(director, card);
    assert.ok(score() > 0 && score() < value, 'fewer unseen intercepts reduce the threat');
    actor.hand = [33];
    assert.ok(score() < 0, 'the only remaining copy is in our own hand');
});

test('v93 intercepting black to rescue someone is not evidence of stopping a win, even after a swap', () => {
    for (const [original, replacement] of [[3, 56], [6, 52]]) {
        const { g, actor, target } = oppositionTable(93, '刀鋒', '情報處長');
        const sender = g.players[6], swapper = g.players[5];
        sender.hand = [original];
        actor.hand = [29];
        swapper.hand = [replacement];
        beginEffect(g, g.transmitIntel(sender, original, target.i));
        choose(g, target, 'accept');
        choose(g, actor, 'intercept/29');
        assert.ok(!g.publicClues[actor.i].interceptedTrue, 'the intercepted card is still hidden');
        choose(g, swapper, 'swap/' + replacement);
        assert.deepEqual(actor.intel, [replacement]);
        assert.equal(!!g.publicClues[actor.i].interceptedTrue, original === 3);
    }
    const { g, actor, director } = interceptorTable();
    const tr = { holder: actor.i, cardId: 3, faceUp: true };
    g.recordMoveColorClue(tr, director, '調虎離山');
    g.recordRevealedIntel(tr);
    assert.ok(g.blackPlacementScore(actor, director, true) < 0, 'a lure is not an intercept');
});

test('v93 a possible teammate is not a safe shot, and black still follows the special 偽造師 rules', () => {
    const { g, actor, director, jin, intercept } = interceptorTable();
    // Both 情報處長 and 大美女 can be drafted by either of the remaining roles.
    g.publicClues[director.i].confirmed = g.publicClues[6].confirmed = null;
    intercept(director);
    assert.equal(g.allyProb(actor, director), 0.5);
    assert.ok(g.blackPlacementScore(actor, director, true) < 0);
    g.setActiveHero(jin, '偽造師');
    intercept(jin, 27);
    assert.equal(g.blackPlacementScore(actor, jin, true), g.specialIntelValue(actor, jin, '黑'));
});

test('v93 both camps value proven interceptors, keep allies safe and take a faction win first', () => {
    for (const [hero, skill] of [['小馬哥', '英雄本色'], ['職業殺手', '擊殺']]) {
        const { g, jin, actor, ally, director, thief, intercept } = interceptorTable(93, hero);
        // Make the attacker red for the second case, keeping the same public information.
        if (hero === '職業殺手') {
            for (const p of g.players) {
                if (p.role === '打醬油') continue;
                p.role = p.role === '軍情處' ? '潛伏戰線' : '軍情處';
                p.camp = D.camps[p.role];
                g.publicClues[p.i].confirmed = p.role;
            }
            actor.intel = [0, 2];
        }
        const score = p => g.blackPlacementScore(actor, p, skill === '擊殺');
        ally.hand = [47, 48, 49, 51, 52, 53, 54];
        ally.intel = D.blackMarkers[ally.i].slice(0, 2);
        intercept(ally);
        intercept(director, 27);
        assert.ok(score(ally) < 0);
        beginEffect(g, g.placeBlackIntel(actor, skill));
        assert.equal(g.bot().key, String(director.i));
        const ordinary = score(jin);
        intercept(jin, 28);
        assert.ok(score(jin) > ordinary, 'a faction opponent also gains interception priority');
        jin.hand = [];
        thief.alive = g.players[0].alive = false;
        assert.ok(score(jin) > score(director), 'eliminating the last enemy immediately wins');
    }
});

function probeDecision(version, id, swap = false) {
    const g = supportTable(version, '大美女', '譯電員', '老金', '刀鋒', '老槍', '禮服蒙面人', '致命香水', '怪盜九九');
    const [first, actor, second] = g.players;
    if (swap) {
        [first.role, second.role] = [second.role, first.role];
        for (const p of [first, second]) p.camp = D.camps[p.role];
    }
    g.publicClues[first.i].confirmed = g.publicClues[second.i].confirmed = null;
    first.hand = [10, 11, 12];
    second.hand = [13, 14, 16];
    actor.hand = [id, 2, 9];
    g.pile = [5, 4, 6, 27, 15];
    g.turn = actor.i;
    beginEffect(g, g.runTurn(actor));
    return { g, first, second, actor };
}

test('v93 a BOT probes uncertain seats even with its own 盤查 or the other camp’s 補給', () => {
    for (const [id, effect] of [[64, 'discard'], [65, 'draw']]) {
        assert.equal(probeDecision(92, id).g.bot().key, 'recast/' + id);
        const targets = new Set(), outcomes = new Set();
        for (const swap of [true, false]) {
            const { g, actor } = probeDecision(93, id, swap);
            assert.equal(g.bot().key, 'use/試探/' + id);
            choose(g, actor, g.bot().key);
            const q = g.players[g.bot().key];
            targets.add(q.i);
            assert.equal(g.allyProb(actor, q), 0.5);
            choose(g, actor, q.i);
            if (g.prompt.seat === q.i) choose(g, q, g.bot().key);
            const result = g.events.find(e => e.kind === 'probe');
            outcomes.add(result.outcome);
            if (result.outcome !== 'none') {
                assert.equal(q.role === actor.role, effect === 'discard');
                const publicRead = g.roleProbs(null)[q.i];
                assert.ok(publicRead.軍情處 > 0 && publicRead.潛伏戰線 > 0);
            }
            assert.equal(g.roleProbs(actor)[q.i][q.role], 1);
            assert.equal(g.view(q.i).events.find(e => e.as === '試探').card, undefined);
            // The first probe resolved the last two seats. A second copy can be recast.
            actor.hand.push(id + 4);
            g.prompt = { seat: actor.i, options: g.buildPlayOptions(actor) };
            assert.equal(g.bot().key, 'recast/' + (id + 4));
        }
        assert.equal(targets.size, 1, 'the private deal cannot influence the target');
        assert.deepEqual(outcomes, new Set([effect, 'none']));
    }
});

test('v93 a blocked effect can still identify a seat, and a human may still choose to recast', () => {
    for (const id of [64, 65]) {
        const { g, actor, first, second } = probeDecision(93, id);
        first.hand = id === 64 ? [] : [10, 11, 12, 17, 18, 19, 20, 21];
        const spec = D.probeKinds[g.cards[id].probe];
        assert.ok(g.probeTargetScore(actor, first, spec) > g.probeTargetScore(actor, second, spec));
        choose(g, actor, 'use/試探/' + id);
        assert.equal(g.bot().key, String(first.i));
        choose(g, actor, first.i);
        assert.equal(g.events.find(e => e.kind === 'probe').outcome, 'none');
        assert.equal(g.roleProbs(actor)[first.i][first.role], 1);

        const manual = probeDecision(93, id);
        manual.actor.ai = false;
        assert.ok(manual.g.view(manual.actor.i).options.some(o => o.key === 'recast/' + id));
        choose(manual.g, manual.actor, 'recast/' + id);
        assert.ok(manual.g.events.some(e => e.kind === 'recast'));
    }
});

test('v93 uncertainty is specific to the camp printed on the probe, not the color of the intel', () => {
    const { g, actor, first, second } = probeDecision(93, 64);
    // Two seats could be blue or soy. Neither could be red.
    g.publicClues[first.i].confirmed = first.role;
    g.publicClues[4].confirmed = null;
    g.policyRevision++;
    actor.hand.push(65);
    const recasts = () => g.buildPlayOptions(actor).filter(o => o.key.startsWith('recast/') && o.score > 0).map(o => o.card);
    assert.equal(g.roleProbs(actor)[second.i].軍情處, 0.5);
    assert.deepEqual(recasts(), [64]);
    g.rememberProbeClue(actor, second, '軍情處');
    assert.deepEqual(recasts(), [64, 65]);
});

test('v93 recast becomes available to the BOT as reads firm up, even without a direct confirmation', () => {
    for (const id of [64, 65]) {
        const { g, actor, first } = probeDecision(93, id);
        for (const confidence of [0.85, 0.95]) {
            g.publicClues[first.i].roleEvidence.潛伏戰線 = Math.log(confidence / (1 - confidence));
            g.policyRevision++;
            g.prompt.options = g.buildPlayOptions(actor);
            assert.equal(g.bot().key === 'recast/' + id, confidence === 0.95);
        }
    }
});

test('v94 draft calibration keeps the old strengths for replays and measures all 20 heroes', () => {
    const report = require('../reports/fengsheng/v94-simulation.json');
    assert.equal(D.draftBalanceForVersion(93).strengthMeasuredVersion, 49);
    const profile = D.draftBalanceForVersion(94);
    assert.equal(profile.strengthMeasuredVersion, 94);
    const seen = new Set();
    for (const sample of report.calibration) {
        let total = 0;
        for (const [name, { wins, games }] of Object.entries(sample.heroes)) {
            assert.ok(!seen.has(name));
            seen.add(name);
            assert.equal(profile.strength[name], 100 * wins / games);
            total += games;
        }
        assert.equal(total, sample.completed * (sample.mode === 'random' ? 6 : 1));
    }
    assert.deepEqual([...seen].sort(), Object.keys(D.heroes).sort());
});

function balanceTable(version, ...heroes) {
    return supportTable(version, ...new Set([...heroes, '六姐', '老槍', '老鬼', '小馬哥', '禮服蒙面人', '怪盜九九', '刀鋒', '老金']));
}

test('v94 empty-hand relief applies only at the normal draw, after start-of-turn thefts', () => {
    for (const [version, n, expected] of [[93, 0, 2], [94, 0, 3], [94, 1, 3]]) {
        const g = balanceTable(version, '小馬哥', '刀鋒', '致命香水');
        const [ma, blade, perfume] = g.players;
        ma.hand = [0].slice(0, n);
        beginEffect(g, g.runTurn(ma));
        assert.equal(ma.hand.length, expected);
        assert.equal(g.events.some(e => /空手/.test(e.text)), version === 94 && n === 0);
        assert.equal(g.drawPhaseCount(blade), 3);
        assert.equal(g.drawPhaseCount(perfume), 4);
        perfume.perfumeInterferences = 1;
        assert.equal(g.drawPhaseCount(perfume), 3);
        ma.hand = [];
        assert.equal(g.drawCards(ma, 1).next().value.length, 1);
    }
    const g = balanceTable(94, '貝雷帽', '小馬哥', '六姐');
    const [beret, , victim] = g.players;
    victim.hand = [0, 1];
    beginEffect(g, g.runTurn(beret));
    choose(g, beret, victim.i);
    assert.equal(victim.hand.length, 1);
    assert.equal(beret.hand.length, 3, 'one theft followed by the normal two cards');
    assert.equal(g.events.find(e => e.kind === 'draw').count, 2);
});

test('v94 愛情 keeps both cards for a depleted seat and forecasts the actual count', () => {
    for (const [v, n, draw] of [[93, 4, 2], [94, 0, 2], [94, 1, 2], [94, 2, 1], [94, 6, 1], [94, 8, 0]]) {
        const g = balanceTable(v, '大美女', '六姐');
        const [beauty, ally] = g.players;
        ally.hand = D.cards.slice(0, n).map(c => c.id);
        assert.equal(g.loveDrawCount(ally), draw || 1);
        assert.equal(g.loveDrawScore(beauty, ally) > 0, !!draw && n < 6, 'the next player can already fill their own hand at six');
        beginEffect(g, g.playLove(beauty, true));
        choose(g, beauty, ally.i);
        assert.equal(ally.hand.length, n + draw);
        assert.equal(beauty.usedTurn.愛情, true);
        assert.equal(g.events.find(e => e.skill === '愛情').drawCount, draw || 1);
    }
    assert.match(D.skillsForVersion(93).愛情, /讓該角色摸兩張/);
    assert.match(D.skillsForVersion(94).愛情, /摸一張牌.*改摸兩張/);
});

test('v94 妙手 and 速譯 leave the last card in hand, without changing other thefts or v93', () => {
    for (const skill of ['妙手', '速譯', '合謀', '拷問', '陰謀', '陽謀']) {
        for (const version of [93, 94]) {
            const g = balanceTable(version, '貝雷帽', '小馬哥', '六姐');
            const [actor, one, two] = g.players;
            one.hand = [0];
            two.hand = [1, 2];
            const protect = version === 94 && ['妙手', '速譯'].includes(skill);
            assert.deepEqual(g.handTheftOptions(actor, 1, skill).map(o => o.target), protect ? [two.i] : [one.i, two.i]);
            g.stealHandCards(actor, one, skill, 1);
            assert.equal(one.hand.length, Number(protect));
        }
    }
});

test('v94 速譯 inspects every card, taking at most one per turn, even if the first check has no victim', () => {
    const g = balanceTable(94, '譯電員', '六姐', '小馬哥');
    const [reader, sender, other] = g.players;
    const inspect = id => {
        const tr = { cardId: id, sender: sender.i, holder: reader.i, knownTo: [sender.i], delivery: '直達' };
        assert.ok(g.autoQuickDecrypt(reader, tr).next().done);
        assert.ok(tr.knownTo.includes(reader.i));
    };
    other.hand = [7];
    assert.equal(g.quickDecryptHandValue(sender, reader), 0);
    inspect(0);
    other.hand.push(8, 9);
    inspect(1);
    assert.equal(other.hand.length, 3);
    g.turnNo++;
    assert.ok(g.quickDecryptHandValue(sender, reader) > 0);
    inspect(2);
    inspect(3);
    assert.equal(other.hand.length, 2);
    assert.equal(reader.hand.length, 1);
    assert.equal(reader.probeEvents.size, 4);
    g.turnNo++;
    inspect(4);
    assert.equal(other.hand.length, 1);
});

test('v94 偷天 excludes only the previous round’s victim and still permits burning or skipping', () => {
    for (const version of [93, 94]) {
        const g = balanceTable(version, '貝雷帽', '小馬哥', '六姐', '大美女');
        const [actor, , six, other] = g.players;
        actor.intel = [6];
        six.intel = [0, 1];
        other.intel = [3];
        g.roundNo = 3;
        beginEffect(g, g.takeTableIntel(actor));
        choose(g, actor, six.i);
        choose(g, actor, 0);
        assert.deepEqual(six.intel, [1]);
        g.roundNo++;
        beginEffect(g, g.takeTableIntel(actor));
        const targets = g.prompt.options.map(o => o.key);
        assert.equal(targets.includes(String(six.i)), version < 94);
        assert.ok(targets.includes(String(other.i)) && targets.includes('pass'));
        if (version === 94) assert.equal(g.move(actor.i, { key: String(six.i) }), false);
        choose(g, actor, actor.i);
        assert.deepEqual(actor.intel, []);
        g.roundNo++;
        beginEffect(g, g.takeTableIntel(actor));
        choose(g, actor, six.i);
        assert.deepEqual(actor.hand, [0, 1]);
    }
});

function exposedText(version, color = '藍') {
    const g = balanceTable(version, '六姐', '小馬哥', '貝雷帽', '大美女', '禮服蒙面人', '致命香水', '譯電員', '怪盜九九');
    const [holder, , rival, , sender] = g.players;
    holder.intel = [0, 3, 4, 5, 6, 7];
    rival.hand = [8, 9, 10, 11, 12, 13];
    const cardId = D.cards.find(c => c.delivery === '文本' && c.color === color).id;
    g.transit = { sender: sender.i, holder: holder.i, intended: holder.i, cardId, delivery: '文本',
        dir: 1, faceUp: true, knownTo: [sender.i], visited: new Set(), colorClues: [], receiptClues: [] };
    const downstream = p => [{ player: p, chance: [1, 1, 1] }];
    const policy = (next = sender) => g.receiptPolicy(holder, sender, '文本', downstream(next));
    const decide = () => {
        beginEffect(g, g.holderDecide(holder, sender));
        return g.bot().key;
    };
    return { g, holder, rival, sender, policy, decide };
}

test('v94 六姐 with two blacks declines a surplus blue text at risk of a lethal swap', () => {
    for (const v of [93, 94]) {
        const { g, holder, policy, decide } = exposedText(v);
        assert.equal(holder.hand.length, 0);
        const { take, pass } = policy();
        if (v === 93) assert.equal(take[1], 0.25);
        else assert.ok(take[1] < pass[1]);
        assert.equal(decide(), v === 94 ? 'reject' : 'accept');
        assert.ok(g.prompt.options.some(o => o.key === 'accept'), 'manual receipt stays legal');
    }
});

test('v94 lethal swap risk uses public cards and hand sizes, respects protections and never looks at a rival hand', () => {
    const { g, holder, rival, policy } = exposedText(94);
    const score = () => policy().take[1];
    const danger = score();
    assert.ok(danger < 0);
    const hand = rival.hand;
    rival.hand = new Proxy(hand, { get(target, key) {
        if (key !== 'length') throw new Error('private hand');
        return target.length;
    } });
    assert.equal(score(), danger);
    rival.hand = [threatCard('調包', '黑')];
    assert.ok(score() > danger && score() < 0);
    rival.hand = [];
    assert.equal(score(), 0.25);
    rival.hand = hand;
    for (const key of ['protectedFromSwap', 'interceptOnly']) {
        g.transit[key] = true;
        assert.equal(score(), 0.25);
        delete g.transit[key];
    }
    const original = [-1, 1, -88], values = original.slice();
    g.transit.swappedBy = 0;
    g.priceLethalSwap(holder, g.players[4], values);
    assert.deepEqual(values, original);
    delete g.transit.swappedBy;
    holder.hand = [threatCard('調包', '紅')];
    assert.ok(score() > danger);
    holder.hand = [];
    holder.intel.pop();
    assert.equal(score(), 0.25);
    holder.intel.push(7);
    for (const c of D.cards.filter(c => c.name === '調包' && c.color === '黑'))
        g.event('card', rival, '已使用調包', { card: c.id });
    assert.equal(score(), 0.25, 'all black replacements are accounted for');
});

test('v94 taking a winning third, stopping a rival win and the 偽造師 exception remain available', () => {
    const { holder, policy, decide } = exposedText(94, '紅');
    holder.intel.push(1);
    assert.ok(policy().take[0] > policy().pass[0]);
    assert.equal(decide(), 'accept');
    const block = exposedText(94);
    block.rival.intel = [3, 4];
    const { take, pass } = block.policy(block.rival);
    assert.ok(take[1] > pass[1], 'deny the winning delivery even with a possible replacement');
    block.g.setActiveHero(block.holder, '偽造師');
    const values = [1, 2, -80];
    block.g.priceLethalSwap(block.holder, block.sender, values);
    assert.deepEqual(values, [1, 2, -80]);
});

test('v94 separates sustained shortages, a full collapse, and consecutive empty starts by seat', () => {
    const h = new HandPressure();
    const ps = D.roles.map((role, i) => ({role, i, alive: true, hand: Array(i < 3 ? 1 : 4)}));
    h.end(ps);
    h.end(ps);
    assert.deepEqual(h.short, [false, false]);
    ps[1].hand = [1, 2];
    h.end(ps);
    ps[1].hand = [1];
    h.end(ps);
    assert.deepEqual(h.short, [false, false]);
    h.end(ps);
    h.end(ps);
    assert.deepEqual(h.short, [true, false]);
    assert.deepEqual(h.allEmpty, [false, false]);
    for (const p of ps) p.hand = Array(p.i < 3 ? 4 : 0);
    ps[4].alive = ps[5].alive = false;
    h.end(ps);
    assert.equal(h.short[1], false);
    ps[4].alive = true;
    h.end(ps);
    assert.equal(h.short[1], true);
    assert.deepEqual(h.allEmpty, [false, true]);
    h.start(ps[3]);
    h.start(ps[4]);
    h.start(ps[6]);
    h.start(ps[6]);
    assert.ok(h.repeated.every(x => !x));
    h.start(ps[3]);
    assert.equal(h.repeated[3], true);
    ps[4].hand.push(1);
    h.start(ps[4]);
    ps[4].hand.pop();
    h.start(ps[4]);
    assert.equal(h.repeated[4], false);
    const row = { teamShortages: [15, 0], repeatEmpty: [30, 0, 0, 0, 0, 0, 0, 0] };
    assert.ok(withinHandLimits(row, 100));
    assert.ok(!withinHandLimits({ ...row, teamShortages: [0, 16] }, 100));
    assert.ok(!withinHandLimits({ ...row, repeatEmpty: [31, 0, 0, 0, 0, 0, 0, 0] }, 100));
    assert.ok(!withinHandLimits({}, 100));
});

function maContest(version, prior) {
    const g = supportTable(version, '小馬哥', '致命香水', '大美女', '譯電員', '怪盜九九', '六姐', '貝雷帽', '禮服蒙面人');
    const [ma, , beauty, reader, thief] = g.players;
    ma.intel = [0, 1];
    beauty.intel = D.blackMarkers[beauty.i].slice(0, 2);
    const swaps = D.cards.filter(c => c.name === '調包' && c.color === '黑');
    beauty.hand = [swaps[0].id, threatCard('截獲'), threatCard('退回')];
    reader.hand = [swaps[1].id];
    // A direct sent to an independent has been diverted back to its sender.
    const tr = g.transit = {
        delivery: '直達', sender: ma.i, holder: ma.i, intended: thief.i, directTarget: thief.i,
        cardId: threatCard('直達情報', '藍'), knownTo: [ma.i], forced: true, colorClues: [],
        dir: 1, visited: new Set([thief.i]), receiptClues: [],
        choiceEvidence: { policy: true, actor: ma.i, rows: [{ seat: ma.i, byRole: g.factions.map(() => prior) }] }
    };
    const choices = actor => g.responseOptions(actor, [{ actor: ma, label: '收件' }], tr);
    return { g, ma, beauty, reader, tr, choices };
}

test('v94 intercepts instead of handing 小馬哥 a fatal shot at the two-black responder', () => {
    for (const v of [93, 94]) {
        const { g, ma, beauty, tr, choices } = maContest(v, [0.18, 0.08, 0.74]);
        const before = choices(beauty);
        const score = key => before.find(o => o.key.startsWith(key)).score;
        assert.ok(score('intercept/') > 0);
        assert.equal(score('intercept/') > score('swap/'), v === 94);
        assert.equal(g.blackAttackPriority(beauty, ma) === 0, v === 94);
        tr.cardId = threatCard('直達情報', '紅');
        assert.deepEqual(choices(beauty), before, 'the original color is hidden');
    }
});

test('v94 declines another blind black swap after a diversion puts an ally back in danger', () => {
    const { beauty, reader, choices, tr } = maContest(94, [0.14, 0.24, 0.62]);
    beauty.hand = beauty.hand.slice(0, 1);
    assert.ok(choices(beauty)[0].score < 0);
    assert.ok(choices(reader)[0].score < 0, 'only the teammate has two black');
    tr.cardId = threatCard('直達情報', '紅');
    tr.knownTo.push(reader.i);
    assert.ok(choices(reader)[0].score > 0, 'stop a known win');
    tr.knownTo.pop();
    beauty.intel.pop();
    assert.ok(choices(reader)[0].score > 0, 'no longer a fatal shot');
});

test('v94 can still trade with 小馬哥 to prevent a likely third red', () => {
    const { ma, reader, choices } = maContest(94, [0.68, 0.28, 0.04]);
    ma.intel.push(...D.blackMarkers[ma.i].slice(0, 2));
    reader.intel = D.blackMarkers[reader.i].slice(0, 2);
    assert.ok(choices(reader)[0].score > 0);
});

test('v94 六姐 banks her probes when full, still disarms a known collector and can interrogate again with space', () => {
    for (const version of [93, 94]) {
        const g = balanceTable(version, '六姐', '小馬哥', '大美女');
        const [six, , rival] = g.players;
        rival.hand = [2, 3, 4, 5];
        six.hand = [21, 66, 69, 67, 70, 56, 28, 29];
        const decision = () => {
            g.prompt = { seat: six.i, options: g.buildPlayOptions(six) };
            return g.bot().key;
        };
        assert.match(decision(), version === 94 ? /^send\// : /^use\/試探\//);
        if (version === 93) continue;
        assert.ok(g.prompt.options.some(o => o.key === 'recast/66'));
        assert.ok(g.prompt.options.some(o => o.key === 'use/試探/21'));
        rival.intel = [51, 52];
        assert.match(decision(), /^use\/試探\//);
        rival.lastInterrogatedTurn = g.turnNo;
        assert.match(decision(), /^send\//);
        rival.intel = [];
        delete rival.lastInterrogatedTurn;
        six.hand = [69, 56, 28, 29];
        six.usedTurn.試探 = 1;
        assert.equal(decision(), 'use/試探/69', 'a known miss can still open 拷問');
    }
});

test('v94 end-turn discards make room for draws and skills without losing the last probe or defense', () => {
    const run = (hero, hand, version = 94) => {
        const g = balanceTable(version, hero, '小馬哥', '大美女');
        const [p, , rival] = g.players;
        p.hand = hand;
        rival.hand = [0, 1, 2, 3];
        beginEffect(g, g.endTurnDiscard(p, 2));
        while (g.prompt && g.bot().key !== 'pass') {
            const key = g.bot().key;
            assert.match(key, /^discard\//);
            choose(g, p, key);
        }
        return p.hand;
    };
    const deal = () => [46, 56, 21, 22, 23, 24];
    assert.equal(run('貝雷帽', deal(), 93).length, 6);
    const beret = run('貝雷帽', deal());
    assert.equal(beret.length, 3);
    assert.ok(beret.includes(46) && beret.includes(56));
    const six = run('六姐', [56, 28, 16, 67, 68, 69, 70]);
    assert.equal(six.length, 4);
    assert.ok([56, 28, 16].every(id => six.includes(id)));
    assert.ok(six.some(id => D.cards[id].name === '試探'));
});

test('v94 貝雷帽 reserves the final slot for 偷天, unless that collector is ineligible', () => {
    for (const blocked of [false, true]) {
        const g = balanceTable(94, '貝雷帽', '小馬哥', '大美女');
        const [beret, , collector] = g.players;
        beret.hand = [46, 56, 18, 19, 22, 23, 24];
        collector.hand = [0, 1, 2];
        collector.intel = [21, 51];
        if (blocked) {
            beret.lastTheftRound = g.roundNo - 1;
            beret.lastTheftTarget = collector.i;
        }
        beginEffect(g, g.runTurn(beret));
        assert.match(g.prompt.text, /妙手/);
        assert.equal(g.bot().key, blocked ? String(collector.i) : 'pass');
        assert.ok(g.prompt.options.some(o => o.target === collector.i), 'manual 妙手 remains legal');
        if (blocked) continue;
        choose(g, beret, 'pass');
        assert.equal(g.bot().key, String(collector.i));
        choose(g, beret, collector.i);
        assert.equal(g.bot().key, '51', 'prefer 調包 to 退回 for the same setback');
        choose(g, beret, g.bot().key);
        assert.deepEqual(collector.intel, [21]);
        assert.equal(beret.hand.length, 8);
    }
});

test('v94 all twenty roles shed excess 退回 even with spare slots and no scheduled overflow', () => {
    for (const hero of Object.keys(D.heroes)) {
        const g = balanceTable(94, hero);
        const p = g.players[0];
        assert.equal(p.hero, hero);
        p.hand = [18, 21, 22, 24];
        assert.ok(p.hand.length + g.drawPhaseCount(p) <= g.handLimit);
        beginEffect(g, g.endTurnDiscard(p, 2));
        while (g.prompt && g.bot().key.startsWith('discard/')) choose(g, p, g.bot().key);
        assert.ok(p.hand.length >= 1 && p.hand.length <= 2, hero + ' kept ' + p.hand.length);
        assert.ok(p.hand.includes(18), hero + ' should prefer the red copy');
    }
});

test('v94 ordinary seats ditch surplus directs while retaining a defensive return, interference and a winning send', () => {
    const g = balanceTable(94, '閃靈', '小馬哥');
    const [actor, ally] = g.players;
    ally.intel = [1, 2];
    actor.hand = [3, 0, 21, 28, 16];
    beginEffect(g, g.endTurnDiscard(actor, 2));
    assert.equal(g.bot().key, 'discard/3', 'spare blue direct is dead even before closing the draw slots');
    choose(g, actor, 'discard/3');
    assert.equal(g.bot().key, 'pass');
    assert.deepEqual(actor.hand, [0, 21, 28, 16]);
    assert.ok(g.prompt.options.some(o => o.key === 'discard/0'), 'manual discard stays legal');
});

test('v94 restores three 真偽莫辨 texts in every deck without changing retired or replay faces', () => {
    const deck = D.cardsForVersion(94);
    const restored = deck.filter(c => c.name === '真偽莫辨');
    assert.equal(deck.length, 69);
    assert.deepEqual(deck.filter(c => c.name !== '真偽莫辨'), D.cardsForVersion(93));
    assert.deepEqual(restored.map(c => [c.id, c.delivery, c.color]), [[60, '文本', '紅'], [61, '文本', '藍'], [62, '文本', '黑']]);
    assert.ok(restored.every(c => c.shortRule === D.actionDescriptionsForVersion(94).真偽莫辨 && c.shortRule.includes('只可發動【狙擊】')));
    assert.match(D.facesForVersion(72)[60].shortRule, /由你傳出/);
    const g = balanceTable(94, '小馬哥');
    g.openFreshDeck();
    assert.deepEqual(g.pile.map(id => g.cards[id].originalFace).sort((a, b) => a - b), deck.map(c => c.id));
    assert.deepEqual([g.blackRate, g.swapRate, g.probeRate], [25 / 69, 12 / 69, 20 / 69]);
});

function dealZhenwei(g, ids, remaining = [27]) {
    const actor = g.players[0];
    const card = g.rulesVersion >= 107 ? 62 : 60;
    actor.hand.push(card);
    g.pile = [...remaining, ...ids];
    g.shuffle = cards => cards;
    beginEffect(g, g.useFunctionCard(actor, card, g.resolveZhenwei(actor, card)));
}

test('v94 真偽莫辨 skips 陰謀, 陽謀, 英雄, 英雄本色 and 悼亡, even for lethal deals', () => {
    for (const version of [94, 101]) for (const victim of [1, 2]) {
        const g = balanceTable(version, '怪盜九九', '小馬哥', '禮服蒙面人', '譯電員');
        const [thief, ma, mask, reader] = g.players;
        g.players[victim].intel = [10, 11];
        g.players[victim].hand = [15, 16];
        reader.hand = [17, 18];
        g.players[6].alive = false;
        dealZhenwei(g, [6, 7, 8, 9, 0, 3, 4]);
        assert.equal(g.prompt, null);
        assert.deepEqual(g.events.filter(e => e.kind === 'intel').map(e => e.seat), [0, 1, 2, 3, 4, 5, 7]);
        assert.ok(!g.events.some(e => e.kind === 'skill'));
        assert.equal(g.players[victim].alive, false);
        assert.equal(g.events.find(e => e.kind === 'death').role, g.players[victim].role);
        assert.deepEqual(g.discard, [15, 16, 60]);
        assert.deepEqual(thief.hand, []);
        assert.deepEqual(reader.hand, [17, 18]);
        assert.equal(ma.intel.at(-1), 7);
        assert.equal(mask.intel.at(-1), 8);
        assert.deepEqual(g.publicClues[thief.i].hostile, Array(8).fill(0));
    }
});

test('v94 真偽莫辨 permits 狙擊 before death or victory and does not suppress later ordinary skills', () => {
    for (const version of [94, 101]) for (const lethal of [true, false]) {
        const g = supportTable(version, '小馬哥', '閃靈', '老槍', '老鬼', '老金', '六姐', '怪盜九九', '刀鋒');
        const [ma, flash] = g.players;
        const id = lethal ? 6 : 0;
        ma.intel = lethal ? [10, 11] : [12, 13];
        flash.sniperUsesLeft = 1;
        dealZhenwei(g, [id, 1, 3, 4, 2, 5, 7, 8]);
        assert.equal(g.prompt.seat, flash.i);
        assert.equal(g.winner, null);
        assert.equal(ma.alive, true);
        for (const key of ['skill/狙擊', ma.i, id]) choose(g, flash, key);
        assert.equal(g.prompt, null);
        assert.equal(flash.sniperUsesLeft, 0);
        assert.equal(g.winner, null);
        assert.equal(ma.alive, true);
        assert.ok(!ma.intel.includes(id));
        assert.deepEqual(g.players[7].intel, [8]);
        beginEffect(g, g.receiveIntel(ma, 9, flash));
        assert.match(g.prompt.text, /英雄本色/);
    }
});

test('v94 真偽莫辨 stops at the first win and discards the unassigned cards', () => {
    const g = balanceTable(94, '小馬哥', '線報員');
    g.players[1].intel = [12, 14];
    dealZhenwei(g, [6, 3, 1, 2, 4, 5, 8, 9]);
    assert.equal(g.winner, g.players[1].role);
    assert.deepEqual(g.players[2].intel, []);
    assert.deepEqual(g.discard.sort((a, b) => a - b), [1, 2, 4, 5, 8, 9, 60]);
});

test('v94 only the BOT activation of 真偽莫辨 is vetoed by an inferred rival finish', () => {
    for (const [hero, intel] of [['六姐', [3, 4]], ['線報員', [0, 3]], ['偽造師', [3, 6]]]) {
        const g = balanceTable(94, '小馬哥', '閃靈', hero);
        const [ma, flash, rival] = g.players;
        ma.hand = [60, 16];
        ma.intel = [12, 13];
        flash.intel = [1, 2];
        rival.intel = intel;
        const options = g.buildPlayOptions(ma);
        const use = options.find(o => o.key === 'use/真偽莫辨/60');
        assert.equal(use.score, -Infinity, hero);
        assert.ok(options.some(o => o.key === 'send/60' && Number.isFinite(o.score)));
        beginEffect(g, g.ask(ma, '佈局', options));
        assert.notEqual(g.bot().key, use.key);
        choose(g, ma, use.key);
        rival.alive = false;
        assert.ok(Number.isFinite(g.zhenweiScore(ma, g.alivePlayers().slice(1), 8, 0)));
    }
});

test('v94 真偽莫辨 distinguishes allied, wrong-color and soy collectors and handles both dangers for soy', () => {
    const g = balanceTable(94, '老金', '小馬哥', '六姐');
    const [jin, ally, rival, , soy] = g.players;
    jin.hand = [60, 16];
    jin.intel = [12, 13];
    ally.intel = [3, 4];
    rival.intel = [0, 1];
    soy.intel = [14, 15];
    const value = p => g.zhenweiScore(p, g.alivePlayers().filter(q => p !== q), 8, 0);
    beginEffect(g, g.ask(jin, '佈局', g.buildPlayOptions(jin)));
    assert.equal(g.bot().key, 'use/真偽莫辨/60');
    assert.equal(value(soy), -Infinity, 'red is ready');
    jin.intel = [];
    assert.ok(Number.isFinite(value(soy)));
    rival.intel = [3, 4];
    assert.equal(value(soy), -Infinity, 'blue is ready');
    assert.ok(Number.isFinite(value(rival)), 'the same two blues are not a rival threat to blue');
});

test('v94 真偽莫辨 uses plausible lineups, never the actual hidden role or hand', () => {
    const g = balanceTable(94, '老金', '小馬哥', '六姐');
    const [jin, left, right] = g.players;
    left.intel = [3, 4];
    for (const p of [left, right]) g.publicClues[p.i].confirmed = null;
    const score = () => g.zhenweiScore(jin, g.alivePlayers().slice(1), 5, 0);
    assert.equal(score(), -Infinity);
    [left.role, right.role] = [right.role, left.role];
    left.hand = [22, 28, 30];
    g._inferCacheKey = '';
    assert.equal(score(), -Infinity);
    g.publicClues[right.i].confirmed = '軍情處';
    g._inferCacheKey = '';
    assert.ok(Number.isFinite(score()), 'the last unrevealed seat must be allied');
});

test('v94 真偽莫辨 combines mutually exclusive threats and revisits the decision after a burn', () => {
    const g = balanceTable(94, '老金', '小馬哥', '六姐');
    const [jin, a, likelyBlue, , , b] = g.players;
    // Exactly one of these seats is blue. The two less likely candidates
    // together cross the veto threshold even though neither does alone.
    for (const q of [a, likelyBlue, b]) g.publicClues[q.i].confirmed = null;
    g.publicClues[likelyBlue.i].roleEvidence.軍情處 = Math.log(14);
    g.policyRevision++;
    const score = () => g.zhenweiScore(jin, g.alivePlayers().slice(1), 5, 0);
    a.intel = [3, 4];
    b.intel = [14, 15];
    for (const q of [a, b]) assert.ok(Math.abs(g.rivalFinishChance(jin, q) - 1 / 16) < 1e-8);
    assert.equal(score(), -Infinity);
    b.intel.pop();
    assert.ok(Number.isFinite(score()));
    likelyBlue.intel = [0, 1];
    assert.ok(Number.isFinite(score()), 'red does not advance a blue seat');
    likelyBlue.intel = [5, 23];
    assert.equal(score(), -Infinity);
});

test('v95 lets red and blue BOTs draft 職業殺手, keeps eleven soy heroes and spares humans the opening shot', () => {
    assert.deepEqual(D.humanOnlyClassicHeroes(94), ['職業殺手']);
    assert.deepEqual(D.humanOnlyClassicHeroes(95), []);
    assert.deepEqual(D.factionOnlyBotHeroes(95), [...D.factionOnlyBotHeroes(94), '職業殺手']);
    for (const [version, faction] of [[94, false], [95, true]]) {
        const killer = D.heroesForVersion(version).職業殺手;
        for (const role of ['潛伏戰線', '軍情處']) {
            assert.equal(D.canDraftHero(killer, { ai: true, role }, version), faction);
            assert.equal(D.canDraftHero(killer, { ai: false, role }, version), true);
        }
        assert.equal(D.canDraftHero(killer, { ai: true, role: '打醬油' }, version), false);
        assert.equal(D.missionForHero('職業殺手', version), undefined);
        assert.deepEqual(Object.values(D.heroesForVersion(version)).filter(h =>
            D.canDraftHero(h, { ai: true, role: '打醬油' }, version)).map(h => h.name), independentHeroes);
        const seats = [];
        for (let seed = 1; seed <= 80; seed++)
            seats.push(...new UniformOpening(botSeats(8), seed, version, null).players.filter(p => p.hero === '職業殺手'));
        assert.equal(seats.length > 20, faction);
        assert.ok(seats.every(p => D.campColors[p.role]));
    }
    for (const round of [1, 2]) {
        const g = skillTable(95, '老金', '職業殺手', '小馬哥'), [human, killer] = g.players;
        g.roundNo = round;
        beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
        assert.match(g.prompt.text, /^【擊殺】選一人.*新增一張黑情報（進階）。$/);
        assert.equal(g.prompt.options.some(o => o.target === human.i), round === 2);
        assert.equal(g.prompt.options.some(o => o.target === killer.i), round === 2);
        assert.equal(/可選自己/.test(g.prompt.text), round === 2);
    }
});

test('v95 老鬼 has 鬼手 alone, so a probe no longer draws two cards for her', () => {
    assert.deepEqual(D.heroesForVersion(94).老鬼.skills, ['鬼手', '城府']);
    assert.deepEqual(D.heroesForVersion(95).老鬼.skills, ['鬼手']);
    assert.deepEqual(D.heroes.老鬼, { ...D.heroesForVersion(94).老鬼, skills: ['鬼手'] });
    assert.ok(D.skillsForVersion(94).城府);
    assert.equal(D.skills.城府, undefined);
    assert.equal(D.skillsForVersion(95).鬼手, D.skillsForVersion(94).鬼手);
    assert.ok(Object.values(D.heroes).every(h => !h.skills.includes('城府')));
    for (const [version, drawn] of [[94, 2], [95, 0]]) {
        const g = probeTable80('小馬哥', version), [ma, , , , , , ghost] = g.players;
        assert.equal(g.hasSkill(ghost, '城府'), version === 94);
        playProbe80(g, 65, ghost);
        assert.equal(ghost.hand.length, drawn);
        assert.equal(g.events.some(e => e.skill === '城府'), version === 94);
        ghost.hand = [0];
        g.turn = ghost.i;
        beginEffect(g, g.playGhostHand(ghost));
        choose(g, ghost, ma.i);
        choose(g, ghost, 0);
        assert.deepEqual(ma.intel, [0]);
        assert.equal(ghost.usedOnce.鬼手, true);
    }
});

test('v95 英雄本色 draws two after a placement while alive, never on a pass or a lethal receipt', () => {
    for (const [version, key, lethal, draws] of [[94, 2, false, 0], [95, 2, false, 2], [95, 'pass', false, 0], [95, 2, true, 0],
        [100, 2, false, 2], [101, 2, false, 0], [101, 2, true, 0], [101, 'pass', false, 0]]) {
        const g = supportTable(version, '小馬哥', '大美女', '老金', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
        const [ma, , target] = g.players;
        if (lethal) ma.intel = [7, 8];
        g.pile = [11, 12, 13];
        beginEffect(g, g.receiveIntel(ma, 6));
        assert.equal(/再摸兩張牌/.test(g.prompt.text), version >= 95 && version <= 100 && !lethal);
        choose(g, ma, key);
        assert.equal(ma.alive, !lethal);
        assert.equal(g.intelCount(target, '黑'), Number(key !== 'pass'));
        assert.equal(ma.hand.length, draws);
        assert.equal(g.pile.length, 3 - draws);
        assert.equal(g.events.filter(e => e.kind === 'draw').length, Number(draws > 0));
    }
    const g = supportTable(95, '小馬哥', '大美女', '老金', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
    const [ma, , target] = g.players;
    ma.hand = [20, 21, 22, 23, 24, 25, 26];
    g.pile = [11, 12, 13];
    beginEffect(g, g.receiveIntel(ma, 6));
    choose(g, ma, target.i);
    assert.deepEqual(ma.hand.slice(-1), [13]);
    assert.equal(ma.hand.length, 8);
    assert.equal(g.heroicDrawCount, 2);
    assert.match(D.skillsForVersion(95).英雄本色, /再摸兩張牌.*陣亡時仍可新增，但不摸牌/);
    assert.doesNotMatch(D.skills.英雄本色, /再摸/);
    assert.doesNotMatch(D.skillsForVersion(94).英雄本色, /再摸/);
});

test('v95 攻守兼備 draws four then three in a round and leaves 調香 and v94 unchanged', () => {
    assert.deepEqual(D.perfumeDrawsForVersion(94).interference, [3, 2]);
    assert.deepEqual(D.perfumeDrawsForVersion(95).interference, [4, 3]);
    assert.deepEqual(D.perfumeDraws, D.perfumeDrawsForVersion(94));
    assert.match(D.skillsForVersion(122).攻守兼備, /第一次摸 4 張，第二次摸 3 張/);
    assert.match(D.skillsForVersion(94).攻守兼備, /第一次摸 3 張，第二次摸 2 張/);
    assert.equal(D.skills.調香, D.skillsForVersion(94).調香);
    for (const [version, first, second] of [[94, 3, 2], [95, 4, 3]]) {
        const g = perfumeRoundTable(version), [p, other, holder] = g.players;
        const tr = { sender: other.i, holder: holder.i, delivery: '直達', dir: 1 };
        const interfere = action => {
            beginEffect(g, g.afterInterference(p, { sender: other.i }, action));
            if (g.prompt) choose(g, p, 'pass');
        };
        assert.equal(g.perfumeDrawCount(p), first);
        // The first card replaces the one spent on the interference.
        assert.equal(g.interferenceDrawValue(p, tr, '截獲', 20), 3 * (first - 1));
        interfere('截獲');
        assert.equal(p.hand.length, first);
        assert.equal(g.perfumeDrawCount(p), second);
        interfere('調包');
        assert.equal(p.hand.length, first + second);
        assert.equal(g.perfumeDrawCount(p), 0);
        const pile = g.pile.length;
        interfere('退回');
        assert.equal(g.pile.length, pile);
        assert.equal(p.perfumeInterferences, 3);
        assert.equal(g.drawPhaseCount(p), 3);
        beginEffect(g, g.runTurn(p));
        assert.match(g.prompt.text, /調香.*至多 3 張/);
        assert.equal(g.perfumeDrawCount(p), first);
        const fresh = perfumeRoundTable(version);
        assert.equal(fresh.drawPhaseCount(fresh.players[0]), 4);
    }
});

test('v95 棄卒保帥 names one seat per interference on Jin’s own turn, each seat once per round, for six cards up to the hand limit', () => {
    const g = jinTable(95, '老鬼');
    const [jin, ally, first, second, , late] = g.players;
    jin.hand = [0];
    first.hand = [3, 4];
    second.hand = D.cards.slice(40, 48).map(c => c.id);
    g.pile = D.cards.slice(0, 40).map(c => c.id).reverse();
    const interfere = (who, action) => beginEffect(g, g.afterInterference(who, { sender: jin.i }, action));
    const seats = () => g.prompt.options.map(o => o.key);
    interfere(jin, '調包');
    assert.equal(g.prompt, null, 'his own swap is not an interference');
    interfere(first, '截獲');
    assert.match(g.prompt.text, /^【棄卒保帥】你傳出的情報被情報處長【截獲】。可指定一人摸六張牌（可選自己），每人每輪限一次。$/);
    assert.deepEqual(seats(), ['0', '1', '2', '4', '5', '6', '7', 'pass'], 'a full hand cannot be named');
    assert.equal(g.prompt.options[4].targetHint, '可摸 5 張');
    assert.equal(g.move(jin.i, { key: String(second.i) }), false);
    assert.equal(jin.usedQizu, false);
    choose(g, jin, 'pass');
    assert.equal(g.prompt, null);
    assert.equal(jin.usedQizu, false);
    assert.equal(g.view(1).players[0].refilledSeats, undefined);
    assert.equal(g.view(1).players[0].usedTurnSkill, undefined);
    interfere(second, '調虎離山');
    choose(g, jin, late.i);
    assert.equal(late.hand.length, 8);
    assert.equal(g.pile.length, 35);
    assert.equal(jin.hand.length, 1, 'no bonus draw');
    assert.equal(jin.usedQizu, true);
    assert.match(g.events.findLast(e => e.skill === '棄卒保帥').text, /^老金發動【棄卒保帥】，指定黑玫瑰摸六張牌$/);
    for (const [who, action, target, drawn] of [[first, '調包', jin, 6], [second, '退回', ally, 6]]) {
        interfere(who, action);
        assert.ok(!seats().includes(String(late.i)) && seats().includes(String(target.i)));
        const size = target.hand.length;
        choose(g, jin, target.i);
        assert.equal(target.hand.length, size + drawn);
        assert.equal(g.events.at(-1).card, undefined);
    }
    assert.match(g.events.findLast(e => e.skill === '棄卒保帥' && e.target === jin.i).text, /指定自己摸六張牌/);
    assert.deepEqual(jin.refilledSeats, [late.i, jin.i, ally.i]);
    assert.deepEqual(g.view(3).players[0].refilledSeats, [late.i, jin.i, ally.i]);
    assert.equal(g.view(3).players[0].usedTurnSkill, '棄卒保帥');
    const named = g.events.filter(e => e.skill === '棄卒保帥' && e.target != null);
    const history = g.view(0).publicSeatHistory[0];
    assert.deepEqual(named.map(e => history.findLast(row => row.id <= e.id).refilledSeats.length), [1, 2, 3]);
    g.turn = second.i;
    interfere(second, '截獲');
    assert.equal(g.prompt, null, 'only on his own turn');
    g.turn = jin.i;
    first.hand = [];
    interfere(first, '截獲');
    assert.deepEqual(seats(), ['2', '4', '6', '7', 'pass'], 'named seats stay unavailable for the rest of this round');
    for (const p of [first, g.players[4], g.players[6]]) {
        choose(g, jin, p.i);
        interfere(first, '截獲');
    }
    choose(g, jin, 7);
    assert.equal(g.canRefillOnInterference(jin), false);
    interfere(first, '截獲');
    assert.equal(g.prompt, null, 'the full-handed seat is the only one left');
    second.hand.pop();
    assert.equal(g.canRefillOnInterference(jin), true);
    second.alive = false;
    assert.equal(g.canRefillOnInterference(jin), false);
    // His next turn is a new round. Every seat that can draw may be named again.
    g.turnNo += 8;
    assert.equal(g.view(3).players[0].refilledSeats, undefined);
    assert.equal(g.view(3).players[0].usedTurnSkill, undefined);
    assert.equal(g.view(0).publicSeatHistory[0].at(-1).refilledSeats.length, 7);
    jin.hand = [0];
    ally.hand = [1, 2];
    interfere(first, '截獲');
    assert.deepEqual(seats(), ['0', '1', '2', '4', '6', '7', 'pass']);
    choose(g, jin, ally.i);
    assert.equal(ally.hand.length, 8);
    assert.deepEqual(jin.refilledSeats, [ally.i]);
    assert.deepEqual(g.view(3).players[0].refilledSeats, [ally.i]);
});

test('v95 棄卒保帥 fires on each real interference of one delivery and replays the named seats', () => {
    const g = supportTable(95, '老金', '大美女', '六姐', '老鬼', '老槍', '小馬哥', '刀鋒', '怪盜九九');
    const [jin, ally, swapper, interceptor] = g.players;
    jin.hand = [0, 2];
    ally.hand = [1];
    swapper.hand = [46, 3];
    interceptor.hand = [28, 4];
    const deck = D.cardsForVersion(g.rulesVersion);
    g.pile = deck.slice(60).concat(deck.slice(5, 28)).map(c => c.id);
    beginEffect(g, g.transmitIntel(jin, 0, ally.i));
    choose(g, ally, 'accept');
    choose(g, swapper, 'swap/46');
    assert.equal(g.prompt.seat, jin.i);
    assert.deepEqual(g.view(swapper.i).options, []);
    choose(g, jin, ally.i);
    assert.equal(ally.hand.length, 7);
    assert.equal(jin.hand.length, 1);
    choose(g, interceptor, 'intercept/28');
    assert.ok(!g.view(jin.i).options.some(o => o.key === String(ally.i)));
    choose(g, jin, jin.i);
    assert.equal(jin.hand.length, 7);
    assert.deepEqual(interceptor.hand, [4], 'no theft from the interferer');
    assert.equal(swapper.hand.length, 1);
    assert.deepEqual(jin.refilledSeats, [ally.i, jin.i]);
    const seats = botSeats(8);
    seats[0].ai = false;
    const live = new Match(seats, 1, 95, null);
    assert.ok(live.move(0, { hero: '老金' }));
    for (let step = 0; step < 4000 && live.prompt && !live.winner && !(live.players[0].refilledSeats?.length > 1); step++)
        assert.ok(live.move(live.prompt.seat, live.bot()));
    assert.equal(live.players[0].refilledSeats?.length, 2, 'the BOT names two seats in this seed');
    const replay = Match.replay(JSON.parse(JSON.stringify(live.record())));
    assert.deepEqual(replay.players[0].refilledSeats, live.players[0].refilledSeats);
    assert.deepEqual(replay.view(0), live.view(0));
    assert.equal(replay.rng, live.rng);
});

test('v95 Jin’s BOT names the teammate who can use six cards, then moves on to seats not yet named this round', () => {
    const g = jinTable(95, '老鬼');
    const [jin, ally, rival, , , late] = g.players;
    const ask = () => {
        beginEffect(g, g.triggerQizu(jin, '你傳出的情報被情報處長【截獲】', rival));
        return g.bot().key;
    };
    assert.equal(ask(), String(ally.i), 'six cards for the emptier teammate');
    assert.ok(g.prompt.options.filter(o => D.campColors[g.players[o.target]?.role] === '藍').every(o => o.score < 0));
    choose(g, jin, ally.i);
    assert.equal(ally.hand.length, 8);
    assert.equal(ask(), String(late.i), 'the other teammate still has five slots');
    choose(g, jin, late.i);
    assert.equal(ask(), String(jin.i));
    choose(g, jin, jin.i);
    assert.equal(ask(), 'pass', 'only rivals and independents are left this round');
    choose(g, jin, 'pass');
    g.turnNo += 8;
    ally.hand.length = 2;
    assert.equal(ask(), String(ally.i), 'a new round restores every seat');
    const soy = missionTable('老金', 95), solo = soy.players[4];
    solo.hand = D.cards.slice(0, 7).map(c => c.id);
    soy.turn = solo.i;
    beginEffect(soy, soy.triggerQizu(solo, '你傳出的情報被老槍【截獲】', soy.players[3]));
    assert.equal(soy.bot().key, String(solo.i), 'an independent Jin still needs one use for his mission');
    choose(soy, solo, solo.i);
    assert.equal(solo.usedQizu, true);
    beginEffect(soy, soy.triggerQizu(solo, '你傳出的情報被老槍【截獲】', soy.players[3]));
    assert.equal(soy.bot().key, 'pass', 'an independent never supplies either faction');
});

test('v95 other BOTs price Jin’s remaining seats, including his option to decline', () => {
    const g = supportTable(95, '老金', '致命香水', '老槍', '大美女', '譯電員', '黑玫瑰', '六姐', '刀鋒');
    const [jin, friend, rival, , soy, other] = g.players;
    jin.hand = [threatCard('調虎離山', '藍'), 20, 21];
    for (const p of g.players.slice(1)) p.hand = [30 + p.i, 40 + p.i];
    const tr = { sender: jin.i, holder: friend.i, delivery: '文本', dir: 1, knownTo: [] };
    const value = who => g.refillInterferenceValue(who, jin, 0, tr, 5);
    assert.ok(value(friend) > 0 && value(rival) < 0 && value(soy) < 0);
    const first = value(rival);
    const name = seats => {
        jin.refilledSeats = seats;
        jin.lastQizuTurn = g.turnNo;
    };
    name([other.i]);
    assert.ok(value(rival) < 0 && value(rival) >= first, 'the best remaining seat is no better');
    name([jin.i, friend.i, other.i]);
    assert.equal(g.canRefillOnInterference(jin), true);
    for (const who of [friend, rival, soy]) assert.equal(value(who), 0, 'Jin would rather decline than supply a rival');
    name(g.players.map(p => p.i));
    assert.equal(g.canRefillOnInterference(jin), false);
    assert.equal(g.interferenceDrawValue(rival, tr, '調包', 5), 0);
    assert.equal(g.canStealOnInterference(jin, rival), false);
    g.turnNo += 8;
    assert.equal(g.canRefillOnInterference(jin), true, 'the seats return on his next turn');
    assert.equal(value(rival), first);
    const old = supportTable(94, '老金', '致命香水', '老槍', '大美女', '譯電員', '黑玫瑰', '六姐', '刀鋒');
    old.players[0].lastQizuTurn = old.turnNo;
    assert.equal(old.canStealOnInterference(old.players[0], old.players[2], 2), true);
});

test('v95 千面人 starts 棄卒保帥 afresh each time she copies 老金', () => {
    const g = supportTable(95, '千面人', '老金', '六姐', '大美女', '老鬼', '老槍', '小馬哥', '譯電員');
    const [copy, jin, rival] = g.players;
    g.pile = D.cards.slice(0, 40).map(c => c.id);
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, jin.i);
    beginEffect(g, g.afterInterference(rival, { sender: copy.i }, '截獲'));
    choose(g, copy, copy.i);
    assert.deepEqual(copy.refilledSeats, [copy.i]);
    assert.equal(jin.refilledSeats, undefined);
    assert.deepEqual(g.view(0).players[0].refilledSeats, [copy.i]);
    g.roundNo++;
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, rival.i);
    assert.equal(copy.refilledSeats, undefined);
    assert.equal(g.view(0).players[0].refilledSeats, undefined);
});

test('v95 擊殺 and 血染玫瑰 place the same advanced black, with one name, one count and one set of answers', () => {
    const faces = D.facesForVersion(95), old = D.facesForVersion(94);
    for (const seat of D.roles.keys()) {
        for (const id of [...D.killMarkers[seat], ...D.roseMarkers[seat]]) {
            const { id: faceId, ...face } = faces[id];
            const { id: firstId, ...first } = faces[D.killMarkers[0][0]];
            assert.deepEqual(face, first);
            assert.equal(faceId, id);
            assert.equal(face.name, '黑情報（進階）');
            assert.equal(face.advanced, D.advancedTag);
            assert.equal(face.placedBy, undefined);
            assert.match(face.shortRule, /【愛情】一次、【狙擊】兩次可燒毀，【偷天】不能燒毀。小馬哥、怪盜九九和禮服蒙面人每兩次摸牌前/);
        }
        assert.deepEqual(faces[D.blackMarkers[seat][0]], old[D.blackMarkers[seat][0]]);
    }
    assert.equal(old[D.killMarkers[0][0]].name, '擊殺');
    assert.equal(old[D.roseMarkers[0][0]].placedBy, '血染玫瑰');
    assert.deepEqual(faces.filter(c => !c.marker), old.filter(c => !c.marker));
    for (const skill of ['擊殺', '血染玫瑰', '狙擊', '愛情', '偷天', '英雄', '陽謀', '英雄本色']) {
        assert.match(D.skillsForVersion(95)[skill], /黑情報（進階）/);
        assert.doesNotMatch(D.skillsForVersion(95)[skill], /玫瑰黑|【擊殺】|【血染玫瑰】/);
        assert.doesNotMatch(D.skillsForVersion(94)[skill], /進階/);
    }
    for (const [hero, skill] of [['職業殺手', '擊殺'], ['黑玫瑰', '血染玫瑰']]) {
        const g = supportTable(95, hero, '大美女', '閃靈', '小馬哥', '老金', '老槍', '刀鋒', '貝雷帽');
        const [actor, target, flash] = g.players;
        flash.sniperUsesLeft = 1;
        g.pile = [11, 12];
        beginEffect(g, g.placeBlackIntel(actor, skill));
        assert.match(g.prompt.text, new RegExp('^【' + skill + '】選一人（可選自己），新增一張黑情報（進階）'));
        choose(g, actor, target.i);
        assert.equal(g.prompt, null, 'one shot cannot answer advanced black');
        assert.equal(g.cards[target.intel[0]].name, '黑情報（進階）');
        const [placed, receipt] = [g.events.find(e => e.placing), g.events.findLast(e => e.kind === 'intel')];
        assert.match(placed.text, new RegExp('^' + hero + '以【' + skill + '】將黑情報（進階）置於大美女面前.*。大美女：黑 0 → 1。$'));
        assert.equal(receipt.text, '大美女收下黑情報（進階）。大美女：黑 0 → 1。');
        assert.equal(g.cardSummary(target.intel[0]), '【黑情報（進階）】');
        assert.equal(g.blackIntelLabel(target, target.intel[0]), '第 1 張黑情報【進階】（置入，共 1 張）');
        assert.equal(actor.hand.length, Number(skill === '血染玫瑰'));
    }
});

test('v95 advanced black from either skill burns on every second draw of 小馬哥, 怪盜九九 and 禮服蒙面人', () => {
    for (const [hero, skill] of [['小馬哥', '英雄本色'], ['怪盜九九', '陽謀'], ['禮服蒙面人', '英雄']]) {
        for (const version of [94, 95]) {
            const g = supportTable(version, hero, '大美女', '閃靈', '黑玫瑰', '職業殺手', '老槍', '刀鋒', '貝雷帽');
            const [owner, , flash, rose, killer] = g.players;
            const kill = D.killMarkers[owner.i][0], mark = D.roseMarkers[owner.i][0];
            flash.sniperUsesLeft = 0;
            g.turn = killer.i;
            beginEffect(g, g.receiveIntel(owner, kill, killer));
            assert.equal(g.prompt, null, 'no receipt skill');
            const turns = [];
            for (let turn = 0; turn < 2; turn++) {
                beginEffect(g, g.runTurn(owner));
                turns.push(owner.intel.slice());
            }
            // Before v95 only rose intel was counted, so 擊殺 stayed for good.
            assert.deepEqual(turns, version === 95 ? [[kill], []] : [[kill], [kill]]);
            if (version === 94) continue;
            assert.ok(!owner.roseBurnPending);
            assert.match(g.events.find(e => e.kind === 'skillProgress').text, /已累計一次，下次摸牌前可燒一張黑情報（進階）。$/);
            assert.equal(g.events.find(e => e.kind === 'burn').text, hero + '於回合開始以【' + skill + '】自動燒毀黑情報（進階）。');
            // The oldest advanced black goes first, whichever skill placed it. An ordinary black still burns every turn.
            owner.intel = [mark, kill, 6];
            beginEffect(g, g.runTurn(owner));
            assert.deepEqual(owner.intel, [mark, kill]);
            assert.equal(owner.roseBurnPending, true);
            assert.equal(g.view(0).players[0].roseBurnPending, true);
            beginEffect(g, g.runTurn(owner));
            assert.deepEqual(owner.intel, [kill]);
            assert.ok(!owner.roseBurnPending, 'the count restarts after each burn');
            beginEffect(g, g.runTurn(owner));
            assert.deepEqual(owner.intel, [kill]);
            assert.equal(owner.roseBurnPending, true);
            assert.equal(g.removeIntelCard(owner, kill, true, '偷天'), false);
            assert.equal(g.removeIntelCard(owner, kill, true, '愛情'), true);
            assert.ok(!owner.roseBurnPending, 'the count clears with the last advanced black');
        }
    }
});

test('v95 advanced black costs 閃靈 two shots, one 愛情, and stays out of reach of 偷天', () => {
    for (const source of ['killMarkers', 'roseMarkers']) {
        const g = supportTable(95, '貝雷帽', '大美女', '閃靈', '黑玫瑰', '職業殺手', '老槍', '刀鋒', '小馬哥');
        const [beret, beauty, flash] = g.players;
        const [first, second] = D[source][beret.i];
        beret.hand = D.cards.slice(20, 28).map(c => c.id);
        beret.intel = [first, second, 6];
        assert.deepEqual(g.burnableIntel(beret, '黑', '偷天'), [6]);
        assert.deepEqual(g.burnableIntel(beret, '黑', '愛情'), [first, second, 6]);
        assert.deepEqual(g.burnableIntel(beret, '黑'), [6]);
        beginEffect(g, g.runTurn(beret));
        assert.match(g.prompt.text, /^【偷天】/);
        choose(g, beret, beret.i);
        assert.deepEqual(beret.intel, [first, second], 'only the ordinary black can go');
        assert.ok(!beret.roseBurnPending);
        g.turn = beauty.i;
        g.phase = '佈局';
        beginEffect(g, g.playLove(beauty));
        choose(g, beauty, beret.i);
        assert.deepEqual(g.prompt.options.map(o => o.label), [
            '第 1 張黑情報【進階】（置入，共 2 張）', '第 2 張黑情報【進階】（置入，共 2 張）', '取消發動']);
        assert.deepEqual(g.prompt.options.slice(0, 2).map(o => o.score), [1, 1], 'neither source is preferred');
        choose(g, beauty, second);
        assert.equal(g.events.at(-1).text, '大美女發動【愛情】，燒毀了貝雷帽面前的【黑情報（進階）】');
        g.turn = flash.i;
        beginEffect(g, g.playSniper(flash));
        choose(g, flash, beret.i);
        assert.equal(g.prompt.options[0].label, '燒毀【黑情報（進階）】（消耗 2 次）');
        choose(g, flash, first);
        assert.deepEqual(beret.intel, []);
        assert.equal(flash.sniperUsesLeft, 0);
        assert.match(g.events.at(-1).text, /以【狙擊】燒毀了貝雷帽面前的【黑情報（進階）】（消耗 2 次，本局剩 0 次）$/);
    }
    const g = supportTable(95, '閃靈', '大美女', '老金', '黑玫瑰', '職業殺手', '老槍', '刀鋒', '貝雷帽');
    const [flash, owner, , , killer] = g.players;
    owner.intel = [6, 7];
    g.turn = killer.i;
    beginEffect(g, g.receiveIntel(owner, D.killMarkers[owner.i][0], killer));
    assert.equal(g.prompt.text, '大美女的情報區新增了黑情報（進階）。要消耗 2 次【狙擊】燒毀它嗎？');
    choose(g, flash, 'skill/狙擊');
    assert.equal(owner.alive, true);
    assert.deepEqual(owner.intel, [6, 7]);
});

test('v95 a BOT 職業殺手 discounts self-burners and prefers a rival who keeps every advanced black', () => {
    for (const version of [94, 95]) {
        const g = supportTable(version, '職業殺手', '老金', '怪盜九九', '六姐', '老鬼', '老槍', '小馬哥', '譯電員');
        const [killer, , burner, keeper] = g.players;
        g.roundNo = 2;
        const scores = () => {
            beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
            return Object.fromEntries(g.prompt.options.map(o => [o.key, o.score]));
        };
        const base = scores();
        assert.ok(base[burner.i] > 0 && base[keeper.i] > 0);
        if (version === 95) assert.equal(g.bot().key, String(keeper.i));
        const ratio = base[burner.i] / g.blackPlacementScore(killer, burner, true);
        assert.ok(Math.abs(ratio - (version === 95 ? 0.6 : 1)) < 1e-9);
        assert.equal(base[keeper.i], g.blackPlacementScore(killer, keeper, true));
        burner.intel = [D.killMarkers[burner.i][0]];
        burner.roseBurnPending = version === 95;
        const pending = scores()[burner.i] / g.blackPlacementScore(killer, burner, true);
        assert.ok(Math.abs(pending - (version === 95 ? 0.25 : 1)) < 1e-9);
        burner.intel.push(D.killMarkers[burner.i][1]);
        assert.equal(scores()[burner.i], g.blackPlacementScore(killer, burner, true), 'a third black is never discounted');
    }
});

for (const version of [95, 96, 97]) test('v' + version + ' draft calibration matches the measured BOT roster and keeps earlier strengths for replays', () => {
    const report = require('../reports/fengsheng/v' + version + '-simulation.json');
    const previous = D.draftBalanceForVersion(version - 1), profile = D.draftBalanceForVersion(version);
    assert.equal(previous.strengthMeasuredVersion, version - 1);
    assert.equal(profile.strengthMeasuredVersion, version);
    assert.equal(report.version, version);
    assert.deepEqual(profile.rules, previous.rules);
    const seen = new Set();
    for (const sample of report.calibration) {
        let total = 0;
        for (const [name, { wins, games }] of Object.entries(sample.heroes)) {
            assert.ok(!seen.has(name));
            seen.add(name);
            assert.equal(profile.strength[name], 100 * wins / games);
            assert.equal(D.canDraftHero(D.heroes[name], { ai: true, role: '軍情處' }, version), sample.mode === 'random', name);
            total += games;
        }
        assert.equal(sample.completed + sample.skipped.length, sample.games);
        assert.equal(total, sample.completed * (sample.mode === 'random' ? 6 : 1));
    }
    assert.deepEqual([...seen].sort(), Object.keys(D.heroes).sort());
    assert.equal(previous.strength.職業殺手, { 95: 100 * 177 / 288, 96: 100 * 1022 / 1719, 97: 100 * 1033 / 1720 }[version]);
});

test('v96 棄卒保帥 draws six for another seat first and three for Jin, only on a valid choice', () => {
    const g = jinTable(96, '老鬼');
    const [jin, ally, other, full] = g.players;
    jin.hand = [0, 1, 2];
    ally.hand = [];
    other.hand = [3, 4, 5, 6];
    full.hand = D.cardsForVersion(g.rulesVersion).slice(-8).map(c => c.id);
    g.pile = D.cards.slice(19, 39).map(c => c.id).reverse();
    const order = [...g.pile].reverse();
    const trigger = () => beginEffect(g, g.afterInterference(other, { sender: jin.i }, '調包'));
    trigger();
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '2', '4', '5', '6', '7', 'pass']);
    assert.equal(g.move(jin.i, { key: '0' }), false);
    assert.equal(g.move(jin.i, { key: String(full.i) }), false);
    choose(g, jin, 'pass');
    assert.equal(jin.usedQizu, false);
    assert.equal(jin.hand.length, 3);
    trigger();
    choose(g, jin, ally.i);
    assert.deepEqual(ally.hand, order.slice(0, 6));
    assert.deepEqual(jin.hand, [0, 1, 2, ...order.slice(6, 9)]);
    trigger();
    assert.equal(g.move(jin.i, { key: String(ally.i) }), false);
    choose(g, jin, other.i);
    assert.deepEqual(other.hand, [3, 4, 5, 6, ...order.slice(9, 13)]);
    assert.deepEqual(jin.hand.slice(6), order.slice(13, 15));
    assert.deepEqual(g.view(3).players[0].refilledSeats, [ally.i, other.i]);
    for (const p of g.players.slice(1)) p.hand = full.hand.slice();
    jin.hand = [];
    trigger();
    assert.equal(g.prompt, null, 'no legal target, even with an empty hand of his own');
    assert.deepEqual(jin.hand, []);
});

function readerTable(version = 96) {
    const g = supportTable(version, '譯電員', '老鬼', '六姐', '大美女', '老槍', '黑玫瑰', '刀鋒', '情報處長');
    const [reader, next, swapper, observer, , , , sender] = g.players;
    g.turn = sender.i;
    swapper.hand = [56]; // black 調包
    const send = (id = 3, target = reader) => {
        sender.hand = [id];
        beginEffect(g, g.transmitIntel(sender, id, target.i));
    };
    return { g, reader, next, swapper, observer, sender, send };
}

test('v96 速譯 privately rechecks a voluntary receipt and the BOT declines a lethal direct swap', () => {
    const { g, reader, swapper, observer, sender, send } = readerTable();
    reader.intel = [6, 7];
    observer.hand = [0, 1, 2];
    send();
    assert.equal(observer.hand.length, 2);
    assert.equal(g.view(reader.i).transit.cardId, 3);
    choose(g, reader, 'accept');
    assert.match(g.prompt.options.find(o => o.key === 'swap/56').effect, /譯電員可查看後改為拒收/);
    choose(g, swapper, 'swap/56');
    const mine = g.view(reader.i);
    assert.deepEqual(mine.options.map(o => o.key), ['accept', 'reject']);
    assert.equal(mine.options[1].nextRecipient, sender.i);
    assert.match(mine.prompt, /換入黑情報/);
    assert.equal(mine.transit.cardId, 56);
    assert.equal(mine.events.findLast(e => e.skill === '速譯').card, 56);
    assert.equal(observer.hand.length, 2, 'only the first inspection steals a hand card');
    assert.equal(reader.hand.length, 1);
    assert.equal(g.view(swapper.i).transit.cardId, 56);
    for (const p of [observer, sender]) {
        const outside = g.view(p.i);
        assert.equal(outside.transit.cardId, null);
        assert.deepEqual(outside.options, []);
        assert.equal(outside.prompt, '');
        assert.ok(!outside.events.some(e => e.card === 56 || e.text.includes('換入黑情報')));
        assert.equal(g.move(p.i, { key: 'accept' }), false);
    }
    assert.equal(g.bot().key, 'reject');
    choose(g, reader, 'reject');
    assert.deepEqual(reader.intel, [6, 7]);
    assert.deepEqual(sender.intel, [56]);
    assert.ok(g.discard.includes(3));
    assert.equal(g.events.findLast(e => e.kind === 'reject').nextRecipient, sender.i);
});

test('v96 改為拒收 skips the reader like 調虎離山 even after 退回, without counting a second interference', () => {
    for (const original of [12, 63]) { // 文本 and 密電
        const { g, reader, next, swapper, sender, send } = readerTable();
        reader.hand = [18];
        next.hand = [19];
        send(original);
        choose(g, reader, 'accept');
        choose(g, swapper, 'swap/56');
        assert.deepEqual(g.prompt.options.map(o => o.key), ['accept', 'reject']);
        assert.equal(g.prompt.options[1].nextRecipient, next.i);
        assert.equal(g.move(reader.i, { key: 'tuihui/18' }), false);
        choose(g, reader, 'reject');
        assert.equal(g.prompt.seat, next.i);
        assert.equal(g.transit.cardId, 56);
        assert.equal(g.view(next.i).transit.cardId, null);
        assert.equal(g.transit.dir, 1);
        assert.deepEqual(g.transit.interferenceSeats, [swapper.i]);
        assert.deepEqual(g.view(next.i).luredSeats, [reader.i]);
        assert.equal(g.prompt.options.find(o => o.key === 'tuihui/19').nextRecipient, sender.i);
        choose(g, next, 'tuihui/19');
        assert.deepEqual(sender.intel, [56]);
        assert.deepEqual(reader.hand, [18]);
        assert.ok(!g.events.some(e => e.as === '調虎離山'));
    }
});

test('v96 a real swap triggers Jin once before the reader can pass on the replacement', () => {
    const seats = botSeats(8);
    for (const p of seats.slice(0, 4)) p.ai = false;
    const g = new Match(seats, 53, 96, null);
    const lineup = ['老金', '譯電員', '老鬼', '六姐', '大美女', '老槍', '黑玫瑰', '刀鋒'];
    g.players.forEach((p, i) => g.setActiveHero(p, lineup[i]));
    const [jin, reader, next, swapper] = g.players;
    g.turn = jin.i;
    jin.hand = [63];
    swapper.hand = [56];
    g.pile = [9, 8, 7, 6, 5, 4, 3, 2, 1, 0];
    beginEffect(g, g.transmitIntel(jin, 63));
    choose(g, reader, 'accept');
    assert.match(g.view(swapper.i).options.find(o => o.key === 'swap/56').effect, /可查看後改為拒收/);
    choose(g, swapper, 'swap/56');
    assert.equal(g.prompt.seat, jin.i);
    assert.equal(g.view(reader.i).transit.cardId, null, 'the new card remains hidden until 速譯');
    choose(g, jin, next.i);
    assert.deepEqual(next.hand, [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(jin.hand, [6, 7, 8]);
    assert.equal(g.view(reader.i).transit.cardId, 56);
    for (const p of [jin, next]) {
        const view = g.view(p.i);
        assert.ok(!view.intelHistory.some(frame => frame.transit?.cardId === 56));
        assert.equal(view.transit.cardId, null);
        assert.equal(view.prompt, '');
    }
    choose(g, reader, 'reject');
    assert.equal(g.prompt.seat, next.i);
    assert.equal(g.view(next.i).transit.cardId, null);
    choose(g, next, 'accept');
    assert.deepEqual(next.intel, [56]);
    assert.equal(g.events.filter(e => e.kind === 'skill' && e.skill === '棄卒保帥').length, 1);
});

test('v96 keeping the replacement resumes the contest without allowing another swap', () => {
    const { g, reader, swapper, observer, send } = readerTable();
    observer.hand = [28];
    g.players[5].hand = [51];
    send();
    choose(g, reader, 'accept');
    choose(g, swapper, 'swap/56');
    choose(g, reader, 'accept');
    assert.equal(g.phase, '爭奪');
    assert.ok(!g.luredSeats.has(reader.i));
    assert.equal(g.prompt.seat, observer.i);
    choose(g, observer, 'intercept/28');
    assert.deepEqual(observer.intel, [56]);
    assert.deepEqual(reader.intel, []);
    assert.equal(g.prompt, null);
});

test('v96 速譯 cannot revoke a self-swap, a forced receipt, or an ordinary v95 acceptance', () => {
    for (const scenario of ['self', 'locked', 'intercepted', 'returned', 'legacy', 'ordinary']) {
        const { g, reader, next, swapper, sender, send } = readerTable(scenario === 'legacy' ? 95 : 96);
        if (scenario === 'locked') g.lockedSeats.add(reader.i);
        if (scenario === 'self') {
            reader.hand = swapper.hand;
            swapper.hand = [];
        }
        if (scenario === 'intercepted') reader.hand = [28];
        if (scenario === 'returned') {
            g.turn = reader.i;
            reader.hand = [3];
            beginEffect(g, g.transmitIntel(reader, 3, sender.i));
            choose(g, sender, 'reject');
        } else {
            send(3, ['intercepted', 'ordinary'].includes(scenario) ? next : reader);
            if (scenario !== 'locked') choose(g, g.players[g.prompt.seat], 'accept');
            if (scenario === 'intercepted') choose(g, reader, 'intercept/28');
        }
        choose(g, scenario === 'self' ? reader : swapper, 'swap/56');
        assert.equal(g.prompt, null, scenario);
        assert.deepEqual((scenario === 'ordinary' ? next : reader).intel, [56], scenario);
        assert.equal(g.luredSeats.size, 0);
    }
});

test('v96 replays the new reader decision and both parts of Jin’s draw', () => {
    for (const hero of ['譯電員', '老金']) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 1, 96, null);
        assert.ok(g.move(0, { hero }));
        const ready = () => g.prompt?.seat === 0 && (hero === '譯電員' ?
            g.prompt.text.includes('你還要收下嗎') : g.prompt.text.startsWith('【棄卒保帥】') && g.bot().key !== 'pass');
        for (let step = 0; step < 500 && g.prompt && !ready(); step++)
            assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.ok(ready(), hero);
        const pending = Match.replay(JSON.parse(JSON.stringify(g.record())));
        assert.deepEqual(pending.view(0), g.view(0));
        const decision = g.bot();
        if (hero === '老金') assert.notEqual(decision.key, '0');
        assert.ok(g.move(0, decision));
        const replay = Match.replay(JSON.parse(JSON.stringify(g.record())));
        assert.deepEqual(replay.view(0), g.view(0));
        assert.equal(replay.rng, g.rng);
    }
});

test('v97 zero likelihood at the actor or a probed target never removes a possible faction', () => {
    const policy = require('../games/assets/fengsheng-policy.js');
    const g = skillTable(97, '小馬哥', '老金', '老鬼');
    const [viewer, actor, target] = g.players;
    const observation = { actor: actor.i, rows: [
        { seat: actor.i, byRole: [[0], [1], [0]] },
        { seat: target.i, byRole: [[1], [0], [0]] }
    ] };
    policy.apply(g, observation, row => row[0]);
    assert.ok(g.policyLogs[actor.i].every(Number.isFinite));
    assert.ok(g.probedBehavior[actor.i].get(target.i).every(Number.isFinite));
    const inference = g.inferRoles(viewer);
    for (const table of [inference.probs, inference.nonCollectionProbs]) {
        for (const p of [actor, target]) assert.ok(Object.values(table[p.i]).every(v => v > 0 && v < 1));
        assert.ok(table[actor.i].軍情處 > table[actor.i].潛伏戰線);
        assert.ok(table[target.i].潛伏戰線 > table[target.i].軍情處);
    }
    viewer.probeResults.set(actor.i, { role: '打醬油' });
    viewer.probeResults.set(target.i, { excluded: ['潛伏戰線'] });
    assert.equal(g.roleProbs(viewer)[actor.i].打醬油, 1);
    assert.equal(g.roleProbs(viewer)[target.i].潛伏戰線, 0);
    assert.ok(g.roleProbs(viewer)[target.i].軍情處 < 1);
});

test('v97 keeps the legal 3/3/2 deals after Jin refills another seat in the reported v96 game', () => {
    const old = require('./fixtures/fengsheng-beret.cjs')();
    assert.equal(old.turnNo, 27);
    assert.equal(old.winner, '潛伏戰線');
    assert.equal(old.actions[302].key, '0');
    assert.equal(old.actions[335].key, 'accept');
    const g = Match.replay({ ...old.record(), rulesVersion: 97, actions: [] });
    const [ma, beret, tux, jin] = g.players;
    const actual = old.opening.roles.map(r => g.factions.indexOf(r)).join('');
    const checkReading = view => {
        assert.equal(view.turnNo, 20);
        assert.equal(view.roleDeals.length, 12);
        assert.ok(view.roleDeals.every(([, w]) => w > 0 && Number.isFinite(w)));
        assert.ok(view.roleDeals.some(([code]) => code === actual));
        assert.equal(view.roleProbs[1].打醬油, 0, '貝雷帽 is faction-only');
        assert.equal(view.roleProbs[3].潛伏戰線, 0, 'three red intel without a win');
        for (const p of [view.roleProbs[1].軍情處, view.roleProbs[3].打醬油]) assert.ok(p > 0.5 && p < 1);
        const marked = view.roleDeals.filter(([code]) => code[4] === '0' && code[5] === '2');
        assert.ok(marked.some(([code]) => code[2] === '0') && marked.some(([code]) => code[2] === '2'));
    };
    // Force the same actions even when v97 would play differently.
    for (const [i, move] of old.actions.entries()) {
        if (i === 193 || i === 215) {
            assert.ok(g.allyProb(beret, ma) > 0.9);
            assert.equal(g.intelCount(ma, '黑'), 0);
            assert.ok(g.canUseReceiptSkill(ma, '英雄本色'));
        }
        if (i === 250) {
            assert.equal(jin.usedQizu, true);
            assert.ok(g.policyLogs[jin.i].every(Number.isFinite));
        }
        if (i === 291) {
            checkReading(g.view(0));
            checkReading(Match.replay({ ...old.record(), actions: old.actions.slice(0, i) }).view(0));
            assert.equal(g.knownRoleOf(ma, beret), null);
            assert.equal(g.knownRoleOf(ma, jin), null);
            assert.ok(g.allyProb(beret, ma) > 0.5);
            assert.ok(g.roleProbs(beret)[jin.i].打醬油 > 0.5);
        }
        if (i === 293) {
            assert.equal(g.knownRoleOf(ma, beret), '軍情處');
            assert.equal(beret.probeResults.has(ma.i), false, 'the target sees the draw, not the probe condition');
            assert.equal(g.knownRoleOf(beret, ma), null);
        }
        if (i === 302) {
            assert.equal(g.turnNo, 21);
            assert.match(g.prompt.text, /偷天/);
            assert.equal(g.bot().key, String(beret.i), 'burn the ordinary black');
            const score = p => g.prompt.options.find(o => o.target === p.i).score;
            assert.ok(score(tux) > score(ma));
        }
        if (i === 335) {
            assert.equal(g.turnNo, 23);
            assert.equal(g.intelCount(beret, '黑'), 2);
            assert.ok(g.shownSends[jin.i].some(s => s.target === beret.i && s.delivery === '直達' && s.color === 2));
            assert.equal(g.bot().key, 'reject');
        }
        assert.ok(g.move(move.seat, move), 'decision ' + i);
    }
    assert.equal(g.winReason, old.winReason);
    assert.equal(g.rng, old.rng);
});

test('v97 a guessed ally cannot justify a blind lethal direct, but inspection and a winning swap still work', () => {
    const record = require('./fixtures/fengsheng-beret.cjs')(335).record();
    const g = Match.replay({ ...record, rulesVersion: 97 });
    const [, beret, , jin] = g.players;
    const decide = () => {
        g.prompt = g.holderDecide(beret, jin).next().value;
        return g.bot().key;
    };
    // Stress both softmax stages. Even an extreme behavioral read leaves
    // every legal deal possible and cannot count as a private confirmation.
    g.addIntelChoiceEvidence({ actor: jin.i, target: beret.i }, [0, 0, 0, 0, 1000, 0, 0, 0, 0]);
    g.policyLogs[jin.i][2] -= 1000;
    g.policyRevision++;
    const read = g.inferRoles(beret);
    assert.ok(read.weighted.every(d => d.weight > 0 && Number.isFinite(d.weight)));
    assert.ok(read.probs[jin.i].軍情處 > 0.999 && read.probs[jin.i].軍情處 < 1);
    assert.equal(g.knownRoleOf(beret, jin), null);
    assert.equal(decide(), 'reject');
    const blue = g.cards.find(c => c.name === '調包' && c.color === '藍').id;
    const black = g.transit.cardId;
    g.transit.cardId = blue;
    assert.equal(decide(), 'reject', 'unseen card color cannot affect the choice');
    g.transit.cardId = black;
    beret.hand.push(blue);
    assert.equal(decide(), 'accept');
    beret.hand.pop();
    beret.probeResults.set(jin.i, { role: '軍情處' });
    assert.equal(g.knownRoleOf(beret, jin), '軍情處');
    assert.equal(decide(), 'accept');
    beret.probeResults.clear();
    g.transit.knownTo.push(beret.i);
    assert.equal(decide(), 'reject');
    g.transit.cardId = blue;
    assert.equal(decide(), 'accept');
});

function scentTable(version = 97, second = '小馬哥') {
    const g = supportTable(version, '致命香水', second, '老槍', '職業殺手', '六姐', '大美女', '老鬼', '刀鋒');
    g.players[0].intel = D.blackMarkers[0].slice(0, 2);
    return g;
}

test('v97 餘香 waits for 狙擊 and a confirmed death, then lets only the fallen seat act', () => {
    for (const save of [true, false]) {
        const g = scentTable(97, '閃靈');
        const [perfume, flash, target, killer] = g.players;
        const shot = D.killMarkers[0][0];
        target.intel = [3];
        delete g.publicClues[0].confirmed;
        assert.equal(g.removeIntelCard(target, 3, true, '餘香', perfume), false);
        beginEffect(g, g.receiveIntel(perfume, shot, killer));
        assert.equal(g.prompt.seat, flash.i);
        assert.equal(perfume.alive, true);
        assert.equal(g.view(flash.i).players[0].role, null);
        assert.equal(g.move(perfume.i, { key: String(target.i) }), false);
        choose(g, flash, save ? 'skill/狙擊' : 'pass');
        assert.equal(perfume.alive, save);
        assert.equal(g.intelCount(perfume, '黑'), save ? 2 : 3);
        if (save) {
            assert.equal(g.prompt, null);
            assert.deepEqual(target.intel, [3]);
            assert.ok(!g.events.some(e => e.kind === 'death' || e.skill === '餘香'));
            continue;
        }
        assert.equal(g.events.at(-1).kind, 'death');
        assert.equal(g.view(flash.i).players[0].role, perfume.role);
        assert.deepEqual(g.view(flash.i).options, []);
        assert.match(g.view(0).prompt, /【餘香】你已陣亡/);
        assert.deepEqual(g.view(0).options.map(o => o.key), ['2', 'pass']);
        assert.equal(g.move(0, { key: '0' }), false);
        choose(g, perfume, target.i);
        assert.equal(g.prompt, null);
        assert.deepEqual(target.intel, []);
        assert.deepEqual(g.discard, [3]);
        assert.equal(g.events.at(-1).skill, '餘香');
        assert.equal(g.events.at(-1).target, target.i);
        assert.ok(perfume.intel.includes(shot));
    }
});

test('v97 餘香 can burn exactly one public intel of any color or pass at either step', () => {
    const advanced = D.roseMarkers[1][0];
    const cards = [0, 3, 6, advanced];
    for (const pick of [null, 'pass', ...cards]) {
        const g = scentTable();
        const [perfume, ally, dead, killer] = g.players;
        ally.intel = cards.slice();
        ally.roseBurnPending = true;
        dead.alive = false;
        dead.intel = [1];
        beginEffect(g, g.receiveIntel(perfume, 7, killer));
        assert.deepEqual(g.view(0).options.map(o => o.key), ['1', 'pass']);
        assert.equal(g.move(0, { key: String(dead.i) }), false);
        choose(g, perfume, pick == null ? 'pass' : ally.i);
        if (pick != null) {
            assert.deepEqual(g.view(0).options.map(o => o.key), [...cards.map(String), 'pass']);
            assert.equal(g.move(0, { key: '7' }), false);
            choose(g, perfume, pick);
        }
        assert.equal(g.prompt, null);
        assert.equal(g.pendingDeathSkills, 0);
        assert.deepEqual(ally.intel, cards.filter(id => id !== pick));
        assert.deepEqual(g.discard, [0, 3, 6].includes(pick) ? [pick] : []);
        assert.equal(!!ally.roseBurnPending, pick !== advanced);
        assert.equal(g.events.filter(e => e.skill === '餘香').length, Number(cards.includes(pick)));
        assert.equal(g.intelCount(perfume, '黑'), 3);
    }
});

test('v97 餘香 and 悼亡 both finish before the last member of a camp loses', () => {
    const g = scentTable(97, '禮服蒙面人');
    const [perfume, tux, target, killer] = g.players;
    // Move the surviving mourner to blue and eliminate the two other red seats.
    for (const p of [tux, target]) {
        p.role = p === tux ? '軍情處' : '潛伏戰線';
        p.camp = D.camps[p.role];
        g.publicClues[p.i].confirmed = p.role;
    }
    target.alive = g.players[5].alive = false;
    killer.intel = [3, 4];
    g.pile = [9, 10, 11, 12, 13, 14, 15, 16];
    beginEffect(g, g.receiveIntel(perfume, 6, killer));
    assert.equal(perfume.alive, false);
    assert.match(g.prompt.text, /【悼亡】/);
    choose(g, tux, tux.i);
    assert.equal(tux.hand.length, 8);
    assert.ok(!g.winner);
    assert.match(g.prompt.text, /【餘香】/);
    choose(g, perfume, killer.i);
    choose(g, perfume, 3);
    assert.equal(g.winner, '軍情處');
    assert.deepEqual(g.events.filter(e => e.kind === 'death' || e.kind === 'victory' ||
        ['悼亡', '餘香'].includes(e.skill)).map(e => e.skill || e.kind), ['death', '悼亡', '餘香', 'victory']);
});

test('v97 餘香 never triggers on another death, an empty table, 真偽莫辨 or a historical receipt', () => {
    for (const mode of ['other', 'empty', 'deal', 'v96']) {
        const g = scentTable(mode === 'v96' ? 96 : 97, '情報處長');
        const [perfume, ally, target, killer] = g.players;
        assert.equal(g.hasSkill(perfume, '餘香'), mode !== 'v96');
        const victim = mode === 'other' ? ally : perfume;
        if (victim === ally) ally.intel = D.blackMarkers[1].slice(0, 2);
        if (mode !== 'empty') target.intel = [3];
        beginEffect(g, g.receiveIntel(victim, 6, killer, { dealtRandomly: mode === 'deal' }));
        assert.equal(victim.alive, false);
        assert.equal(g.prompt, null);
        assert.ok(!g.events.some(e => e.skill === '餘香'));
    }
});

test('v97 餘香 BOT removes a rival match point, saves an ally or passes when burning would hurt', () => {
    for (const plan of ['stop', 'help', 'pass']) {
        const g = scentTable();
        const [perfume, ally, rival, killer] = g.players;
        const advanced = D.killMarkers[1][0];
        ally.intel = plan === 'pass' ? [0] : [0, 6, advanced];
        rival.intel = plan === 'stop' ? [3, 4, 7] : [7];
        beginEffect(g, g.receiveIntel(perfume, 8, killer));
        assert.equal(g.bot().key, plan === 'stop' ? '2' : plan === 'help' ? '1' : 'pass');
        while (g.prompt) choose(g, perfume, g.bot().key);
        assert.equal(g.intelCount(rival, '藍'), plan === 'stop' ? 1 : 0);
        assert.equal(ally.intel.includes(advanced), plan === 'stop');
        assert.deepEqual(ally.intel.filter(id => id === 0), [0]);
        assert.ok(rival.intel.includes(7));
    }
});

test('v97 only the fallen copy gets 餘香 and may remove a 偽造師 scoring black', () => {
    const g = supportTable(97, '千面人', '致命香水', '偽造師', '職業殺手', '六姐', '大美女', '老鬼', '刀鋒');
    const [copy, perfume, forger, killer] = g.players;
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, perfume.i);
    copy.intel = [6, 7];
    forger.intel = [D.killMarkers[2][0]];
    beginEffect(g, g.receiveIntel(copy, 8, killer));
    assert.equal(g.prompt.seat, copy.i);
    assert.equal(g.move(perfume.i, { key: '2' }), false);
    choose(g, copy, forger.i);
    assert.deepEqual(forger.intel, []);
    assert.equal(g.prompt, null);
    assert.ok(perfume.alive);
});

test('v97 replays the two 餘香 decisions and the public burn after 悼亡', () => {
    const g = new Match(botSeats(8), 36, 97, null);
    while (g.prompt && !g.prompt.text.startsWith('【餘香】') && g.actions.length < 300) {
        assert.ok(g.move(g.prompt.seat, g.bot()));
    }
    for (const stage of ['你已陣亡', '選擇貝雷帽']) {
        assert.ok(g.prompt.text.includes(stage));
        const seat = g.prompt.seat;
        assert.equal(g.players[seat].alive, false);
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.view(seat), g.view(seat));
        assert.ok(g.move(seat, g.bot()));
    }
    const burn = g.events.findLast(e => e.skill === '餘香');
    assert.equal(burn.kind, 'burn');
    assert.ok(!g.players[burn.target].intel.includes(burn.card));
    assert.deepEqual(Match.replay(g.record()).view(burn.target), g.view(burn.target));
});

test('v98 血染玫瑰 requires a black hand card before drawing and commits it only after picking a living target', () => {
    const g = supportTable(98, '黑玫瑰', '大美女', '小馬哥', '閃靈', '六姐', '譯電員', '老鬼', '老槍');
    const [rose, beauty, ma, flash, dead] = g.players;
    dead.alive = false;
    flash.sniperUsesLeft = 1;
    rose.hand = [0, 3];
    rose.intel = [6];
    beauty.hand = [7];
    g.pile = [12, 13, 14, 15, 16, 71];
    beginEffect(g, g.runTurn(rose));
    assert.equal(g.phase, '佈局');
    assert.deepEqual(rose.hand, [0, 3, 71, 16]);
    assert.equal(rose.roseUsesLeft, undefined);
    beginEffect(g, g.runTurn(rose));
    const before = g.view(rose.i);
    assert.match(before.prompt, /黑色手牌.*黑情報（進階）/);
    assert.deepEqual(before.options.map(o => o.key), ['71', '16', 'pass']);
    assert.deepEqual(g.view(beauty.i).options, []);
    for (const key of ['0', '3', '6', '7']) assert.equal(g.move(rose.i, { key }), false);
    choose(g, rose, 71);
    assert.ok(g.prompt.options.some(o => o.target === rose.i));
    assert.equal(g.move(rose.i, { key: String(dead.i) }), false);
    choose(g, rose, 'cancel');
    assert.deepEqual(g.view(rose.i).options, before.options);
    choose(g, rose, 'pass');
    assert.equal(rose.concealed, true);
    assert.equal(rose.usedTurn.血染玫瑰, undefined);
    assert.deepEqual(rose.hand, [0, 3, 71, 16, 15, 14]);

    beginEffect(g, g.placeBlackIntel(rose, '血染玫瑰'));
    choose(g, rose, 71);
    choose(g, rose, ma.i);
    assert.equal(g.prompt, null);
    assert.deepEqual(rose.hand, [0, 3, 16, 15, 14, 13]);
    assert.deepEqual(rose.intel, [6]);
    assert.equal(g.view(beauty.i).players[0].usedRose, true);
    assert.equal(rose.concealed, false);
    assert.deepEqual(ma.intel, [g.cards[71].roseId]);
    const face = g.cards[ma.intel[0]];
    assert.equal(face.name, D.advancedBlack);
    assert.equal(face.printedId, 71);
    assert.equal(face.sniperCost, 2);
    assert.equal(g.canRemoveIntel(face.id, '偷天', ma), false);
    assert.equal(g.removeIntelCard(ma, face.id, true, '愛情', beauty), true);
    assert.deepEqual(g.discard, [71]);
    assert.ok(g.placeBlackIntel(rose, '血染玫瑰').next().done);
});

test('v98 血染玫瑰 is available once on each own turn even after the third use', () => {
    const g = supportTable(98, '黑玫瑰', '大美女', '小馬哥', '老金', '六姐', '譯電員', '老鬼', '老槍');
    const [rose, other] = g.players;
    rose.hand = [6, 7, 8, 9, 10];
    g.pile = D.cards.filter(c => c.color !== '黑').map(c => c.id);
    g.turn = other.i;
    assert.ok(g.placeBlackIntel(rose, '血染玫瑰').next().done);
    for (const target of g.players.slice(0, 4)) {
        beginEffect(g, g.runTurn(rose));
        assert.match(g.prompt.text, /【血染玫瑰】.*每回合限一次/);
        assert.equal(g.view(0).players[0].usedRose, undefined);
        const card = 6 + target.i;
        choose(g, rose, card);
        choose(g, rose, target.i);
        assert.equal(g.phase, '佈局');
        assert.deepEqual(target.intel, [g.cards[card].roseId]);
        assert.equal(g.view(0).publicSeatHistory[0].at(-1).usedRose, true);
        assert.ok(g.placeBlackIntel(rose, '血染玫瑰').next().done);
    }
    assert.equal(g.events.filter(e => e.placing).length, 4);
    assert.ok(!g.events.some(e => e.text.includes('本局剩')));
});

test('v98 a third 血染玫瑰 costs two 狙擊 or kills without 英雄本色, while 悼亡 still resolves', () => {
    for (const save of [true, false]) {
        const g = supportTable(98, '黑玫瑰', '禮服蒙面人', '小馬哥', '閃靈', '六姐', '譯電員', '老鬼', '老槍');
        const [rose, tux, ma, flash] = g.players;
        const copy = g.copyCard(6);
        rose.hand = [copy];
        ma.intel = [7, 8];
        g.pile = [0, 1, 2, 3, 4, 5, 10, 11, 12];
        beginEffect(g, g.placeBlackIntel(rose, '血染玫瑰'));
        assert.equal(g.bot().key, String(copy));
        assert.match(g.view(0).options[0].receiptCounts[ma.i].consequence, /2 次【狙擊】/);
        choose(g, rose, copy);
        assert.equal(g.bot().key, String(ma.i));
        choose(g, rose, ma.i);
        assert.deepEqual(rose.hand, [12]);
        assert.equal(g.prompt.seat, flash.i);
        const face = ma.intel.at(-1);
        assert.equal(g.cards[face].printedId, copy);
        assert.equal(g.cards[g.copyCard(face)].advanced, D.advancedTag);
        choose(g, flash, save ? 'skill/狙擊' : 'pass');
        assert.equal(ma.alive, save);
        assert.equal(flash.sniperUsesLeft, save ? 0 : 2);
        assert.deepEqual(ma.intel, save ? [7, 8] : [7, 8, face]);
        if (save) assert.deepEqual(g.discard, [copy]);
        else {
            assert.match(g.prompt.text, /【悼亡】/);
            choose(g, tux, rose.i);
        }
        assert.equal(g.prompt, null);
        assert.ok(!g.events.some(e => e.skill === '英雄本色'));
    }
});

test('v98 擊殺 is optional once per game, bypasses all intel and sniper reactions and reveals the victim', () => {
    const g = supportTable(98, '職業殺手', '大美女', '偽造師', '閃靈', '六姐', '小馬哥', '老鬼', '老槍');
    const [killer, , target, flash, dead] = g.players;
    dead.alive = false;
    target.hand = [1, 2];
    g.pile = [3, 4, 5, 6, 7];
    beginEffect(g, g.runTurn(killer));
    assert.ok(g.prompt.options.some(o => o.target === killer.i));
    assert.equal(g.move(killer.i, { key: String(dead.i) }), false);
    choose(g, killer, 'pass');
    assert.equal(killer.usedOnce.擊殺, undefined);
    beginEffect(g, g.runTurn(killer));
    assert.ok(g.view(0).options.every(o => !o.receiptCount));
    choose(g, killer, target.i);
    assert.equal(g.phase, '佈局');
    assert.equal(target.alive, false);
    assert.deepEqual(target.intel, []);
    assert.deepEqual(g.discard, [1, 2]);
    assert.equal(flash.sniperUsesLeft, 2);
    assert.deepEqual(killer.kills, [target.i]);
    assert.equal(g.view(flash.i).players[0].usedOnce.擊殺, true);
    assert.equal(g.view(flash.i).players[target.i].role, target.role);
    assert.ok(!g.events.some(e => e.placing || e.kind === 'intel'));
    const death = g.events.find(e => e.kind === 'death');
    assert.match(death.text, /【擊殺】.*直接陣亡/);
    assert.doesNotMatch(death.text, /黑情報/);
    beginEffect(g, g.runTurn(killer));
    assert.equal(g.phase, '佈局');
});

test('v98 擊殺 lets 悼亡 and the victim’s 餘香 finish before declaring victory', () => {
    const g = supportTable(98, '職業殺手', '禮服蒙面人', '致命香水', '閃靈', '六姐', '小馬哥', '老鬼', '老槍');
    const [killer, tux, perfume, flash] = g.players;
    flash.alive = g.players[6].alive = false;
    killer.intel = [0];
    perfume.hand = [6];
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    choose(g, killer, perfume.i);
    assert.equal(perfume.alive, false);
    assert.equal(g.winner, null);
    assert.match(g.prompt.text, /【悼亡】/);
    choose(g, tux, tux.i);
    assert.equal(g.winner, null);
    assert.match(g.view(perfume.i).prompt, /【餘香】/);
    choose(g, perfume, killer.i);
    assert.deepEqual(killer.intel, []);
    assert.equal(g.winner, killer.role);
    assert.deepEqual(g.events.filter(e => e.skill || ['death', 'victory'].includes(e.kind)).map(e => e.skill || e.kind),
        ['擊殺', 'death', '悼亡', '餘香', 'victory']);
});

test('v98 a BOT killer can pass, spares humans in round one and can directly stop a rival with zero black', () => {
    const g = supportTable(98, '老金', '職業殺手', '偽造師', '小馬哥', '六姐', '老鬼', '閃靈', '老槍');
    const [human, killer, rival] = g.players;
    g.turn = killer.i;
    g.roundNo = 1;
    rival.intel = [3, 4];
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    assert.ok(!g.prompt.options.some(o => [human.i, killer.i].includes(o.target)));
    assert.equal(g.bot().key, String(rival.i));
    choose(g, killer, 'pass');
    g.roundNo++;
    beginEffect(g, g.placeBlackIntel(killer, '擊殺'));
    assert.ok(g.prompt.options.some(o => o.target === human.i));
    choose(g, killer, g.bot().key);
    assert.equal(rival.alive, false);
    assert.equal(g.protectedPlacementChance(killer), 0);
    assert.ok(g.placeBlackIntel(killer, '擊殺').next().done);
});

test('v98 易容 cannot restore a spent 擊殺 and does not spend the original killer’s use', () => {
    const g = supportTable(98, '千面人', '職業殺手', '小馬哥', '老金', '六姐', '老鬼', '閃靈', '老槍');
    const [copy, killer, ma, jin] = g.players;
    for (const target of [killer, jin, killer]) {
        g.roundNo++;
        beginEffect(g, g.playSpecialSkill(copy, '易容'));
        choose(g, copy, target.i);
        if (g.roundNo === 1) {
            beginEffect(g, g.placeBlackIntel(copy, '擊殺'));
            choose(g, copy, ma.i);
            assert.equal(g.prompt, null, 'direct death is not a black receipt');
        }
    }
    assert.equal(copy.usedOnce.擊殺, true);
    assert.equal(killer.usedOnce.擊殺, undefined);
    assert.ok(g.placeBlackIntel(copy, '擊殺').next().done);
});

test('replays preserve the v98 rose hand selection between the v97 and v99 marker skills', () => {
    for (const hero of ['黑玫瑰', '職業殺手']) for (const version of [97, 98, 99]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 464, version, null);
        assert.ok(g.move(0, { hero }));
        const [actor, target] = g.players;
        if (hero === '黑玫瑰' && version === 98) {
            choose(g, actor, 73);
            assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
        }
        choose(g, actor, target.i);
        assert.equal(target.alive, version < 98 || hero === '黑玫瑰');
        if (version === 97 || (hero === '黑玫瑰' && version === 99)) assert.ok(g.cards[target.intel[0]].marker);
        else if (hero === '黑玫瑰') assert.equal(g.cards[target.intel[0]].printedId, 73);
        else assert.deepEqual(target.intel, []);
        assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    }
});

// These hands and the first player's turn must stay fixed when a new opening pool goes live.
function useOrdinaryRoomDeal(t) {
    t.mock.method(Math, 'random', () => 2 / 2 ** 32);
    t.mock.method(Match.prototype, 'pickOpening', () => null);
}

// Set up a normal third black before the first turn, without relying on
// the removed opening kill. Replays run through the same setup.
function startRoomWithThirdBlack(t, seat) {
    const run = Match.prototype.run;
    t.mock.method(Match.prototype, 'run', function* () {
        const target = this.players[seat];
        target.intel.push(...D.blackMarkers[seat]);
        this.phase = '結算';
        yield* this.handleDeath(target, this.players[0]);
        yield* run.call(this);
    });
}

// 血染玫瑰 starts at zero energy from v123. Charge it so the first turn can use it.
function chargeRoomRose(t) {
    const run = Match.prototype.run;
    return t.mock.method(Match.prototype, 'run', function* () {
        for (const p of this.players) if (p.roseEnergy != null) p.roseEnergy = D.roseEnergyCost;
        yield* run.call(this);
    });
}

test('rooms offer a free rose placement and prompt the fallen mourner after an ordinary third black', t => {
    useOrdinaryRoomDeal(t);
    const charged = chargeRoomRose(t);
    for (const hero of ['黑玫瑰', '職業殺手']) {
        if (hero === '職業殺手') {
            // Two mocks of one method restore in creation order and would leave the first behind.
            charged.mock.restore();
            startRoomWithThirdBlack(t, 1);
        }
        const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
        let state = table.start();
        const move = (seat, move) => {
            state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
        };
        move(0, { hero });
        move(1, { hero: hero === '黑玫瑰' ? '小馬哥' : '禮服蒙面人' });
        move(2, { hero: '攝影師' });
        if (hero === '黑玫瑰') {
            const hand = state.views[0].players[0].hand;
            assert.equal(hand.length, 3);
            assert.ok(state.views[0].options.every(o => o.target != null || o.key === 'pass'));
            assert.deepEqual(state.views[1].options, []);
            move(0, { key: '1' });
            assert.deepEqual(state.views[1].players[1].intel, [D.roseMarkers[1][0]]);
            assert.match(state.views[1].prompt, /英雄本色/);
            move(1, { key: 'pass' });
            assert.deepEqual(state.views[0].players[0].hand.slice(0, 3), hand);
            assert.equal(state.views[1].players[0].handCount, 5);
            assert.equal(state.views[1].players[0].usedRose, true);
            assert.equal(state.views[1].players[0].roseEnergy, 1);
            assert.equal(state.views[1].players[0].hand, undefined);
        } else {
            assert.equal(state.views[1].players[1].alive, false);
            assert.match(state.views[1].prompt, /【悼亡】/);
            assert.deepEqual(state.views[0].options, []);
            move(1, { key: '2' });
            assert.equal(state.views[2].players[2].hand.length, 8);
        }
        assert.deepEqual(state.views[0].turn, [0]);
        assert.equal(state.views[0].phase, '佈局');
    }
});

test('v116 room offers 擊殺 once per original receipt, including a nested 英雄本色, and replays both choices', t => {
    useOrdinaryRoomDeal(t);
    chargeRoomRose(t);
    const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    function move(seat, move) {
        state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
    }
    ['黑玫瑰', '小馬哥', '職業殺手'].forEach((hero, seat) => move(seat, { hero }));
    const hand = state.views[2].players[2].hand;
    move(0, { key: '1' });
    assert.match(state.views[1].prompt, /英雄本色/);
    assert.equal(state.views[1].players[1].hand.length, 5);
    move(1, { key: '3' });
    for (const seat of [3, 1]) {
        const [rose, ma, killer] = state.views;
        assert.deepEqual(rose.options, []);
        assert.deepEqual(ma.options, []);
        assert.match(killer.prompt, /【擊殺】/);
        assert.deepEqual(killer.options.map(o => o.key), ['skill/擊殺', 'pass']);
        assert.equal(killer.options[0].placeAt, seat);
        assert.equal(killer.options[0].preview.count.after, 2);
        assert.throws(() => move(2, { key: '0' }));
        move(2, { key: 'skill/擊殺' });
        assert.equal(state.views[0].players[seat].counts.黑, 2);
    }
    assert.deepEqual(state.views[2].players[2].hand, hand);
    assert.equal(state.views[1].players[1].hand.length, 5);
    assert.equal(state.views[0].phase, '佈局');
    const replay = Match.replay(state.record);
    assert.equal(replay.events.filter(e => e.skill === '擊殺').length, 2);
    assert.deepEqual(replay.view(2).players, state.views[2].players);
    assert.deepEqual(replay.players[1].intel, [D.roseMarkers[1][0], D.killMarkers[1][0]]);
    assert.deepEqual(replay.players[3].intel, [D.blackMarkers[3][0], D.killMarkers[3][0]]);
});

test('v116 a friendly killer can follow Ma’s counter and an opposing killer can punish his returned black', () => {
    for (const allied of [true, false]) {
        const g = supportTable(116, '小馬哥', '職業殺手', '老槍', '刀鋒', '六姐', '老金', '譯電員', '情報處長');
        const [ma, killer, enemy, other] = g.players;
        if (!allied) {
            [killer.role, other.role] = [other.role, killer.role];
            for (const p of [killer, other]) {
                p.camp = D.camps[p.role];
                g.publicClues[p.i].confirmed = p.role;
            }
        }
        ma.hand = [11];
        g.pile = [0, 1, 2, 3, 4, 5];
        if (!allied) ma.intel = [7];
        beginEffect(g, g.transmitIntel(ma, 11, enemy.i));
        choose(g, enemy, 'reject');
        assert.match(g.prompt.text, /英雄本色/);
        choose(g, ma, allied ? enemy.i : 'pass');
        assert.equal(g.bot().key, 'skill/擊殺');
        choose(g, killer, g.bot().key);
        if (allied) {
            assert.deepEqual(enemy.intel, [D.blackMarkers[enemy.i][0], D.killMarkers[enemy.i][0]]);
            assert.equal(g.bot().key, 'pass');
            choose(g, killer, 'pass');
            assert.deepEqual(ma.intel, [11]);
        } else {
            assert.equal(ma.alive, false);
            assert.deepEqual(killer.kills, [ma.i]);
        }
        assert.equal(g.prompt, null);
        assert.equal(g.events.filter(e => e.skill === '不屈').length, 1);
        assert.ok(!killer.usedOnce.擊殺);
    }
});

test('v116 真偽莫辨 resolves normal black responses and offers 擊殺 after each one, without chaining', () => {
    const g = balanceTable(116, '職業殺手', '小馬哥', '禮服蒙面人', '怪盜九九');
    const [killer, ma, mask, thief] = g.players;
    dealZhenwei(g, [1, 7, 8, 9, 0, 3, 4, 5], [22, 23, 24, 25, 26, 27]);
    for (const [target, skill] of [[ma, '英雄本色'], [mask, '英雄'], [thief, '陽謀']]) {
        assert.match(g.prompt.text, new RegExp(skill));
        choose(g, target, 'pass');
        assert.equal(g.prompt.options[0].placeAt, target.i);
        choose(g, killer, 'skill/擊殺');
        const id = D.killMarkers[target.i][0];
        assert.equal(g.intelCount(target, '黑'), 2);
        assert.ok(g.burnableIntel(target, '黑').includes(id));
        assert.ok(!g.cards[id].advanced && !g.cards[id].protectedIntel);
    }
    assert.equal(g.prompt, null);
    assert.deepEqual([ma.hand.length, mask.hand.length, thief.hand.length], [2, 0, 0]);
    assert.deepEqual(g.events.filter(e => e.kind === 'skill').map(e => e.skill), ['不屈', '擊殺', '擊殺', '擊殺']);
    assert.deepEqual(g.players.map(p => p.intel.length), [1, 2, 2, 2, 1, 1, 1, 1]);
});

test('v116 one 狙擊 can save a third black from 擊殺 without triggering 不屈 or a counter', () => {
    const g = balanceTable(116, '職業殺手', '小馬哥', '閃靈', '老槍');
    const [killer, ma, sniper] = g.players, id = D.killMarkers[ma.i][0];
    ma.intel = [6, 7];
    sniper.sniperUsesLeft = 1;
    g.pile = [8, 9];
    beginEffect(g, g.resolveBlackPlacement(killer, '擊殺', ma, id));
    assert.match(g.prompt.text, /【擊殺】.*追加.*【狙擊】/);
    assert.doesNotMatch(g.events.at(-1).text, /收下/);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, ma.i);
    assert.match(g.prompt.options.find(o => o.card === id).label, /剛追加/);
    choose(g, sniper, id);
    assert.equal(sniper.sniperUsesLeft, 0);
    assert.deepEqual(ma.intel, [6, 7]);
    assert.deepEqual(ma.hand, []);
    assert.equal(g.prompt, null);
    assert.ok(ma.alive && !g.discard.includes(id));
});

test('v116 advanced black costs two burns except for 愛情 and the added ordinary black costs one', () => {
    const g = supportTable(116, '小馬哥', '閃靈', '職業殺手', '大美女', '貝雷帽', '致命香水', '黑玫瑰', '六姐');
    const [ma, flash, killer, beauty, beret, perfume] = g.players;
    const advanced = D.roseMarkers[ma.i][0], added = D.killMarkers[ma.i][0];
    ma.intel = [advanced];
    perfume.alive = false;
    flash.sniperUsesLeft = 2;
    assert.ok(g.canRemoveIntel(advanced, '狙擊', ma, flash));
    assert.ok(g.canRemoveIntel(advanced, '愛情', ma, beauty));
    assert.ok(!g.canRemoveIntel(advanced, '餘香', ma, perfume));
    assert.ok(!g.canRemoveIntel(advanced, '偷天', beret, beret));
    flash.sniperUsesLeft = 1;
    assert.ok(!g.canRemoveIntel(advanced, '狙擊', ma, flash));
    beginEffect(g, g.resolveBlackPlacement(killer, '擊殺', ma, added));
    choose(g, flash, 'pass');
    assert.equal(g.prompt, null);
    assert.deepEqual(g.burnableIntel(ma, '黑', '狙擊', flash), [added]);
    assert.deepEqual(g.burnableIntel(ma, '黑', '餘香', perfume), [added]);
    g.phase = '摸牌';
    g.burnAtTurnStart(ma);
    assert.deepEqual(ma.intel, [advanced]);
    assert.ok(ma.roseBurnPending);
    g.burnAtTurnStart(ma);
    assert.deepEqual(ma.intel, []);
});

test('v116 真偽莫辨, 進階黑 and 擊殺 all permit 悼亡 and the victim’s 傳譯 or 餘香', () => {
    for (const source of ['真偽莫辨', '血染玫瑰', '擊殺']) for (const hero of ['譯電員', '致命香水']) {
        const g = supportTable(116, '職業殺手', '禮服蒙面人', hero, '黑玫瑰', '六姐', '老金', '刀鋒', '情報處長');
        const [killer, mask, victim, rose, six] = g.players;
        victim.intel = [6, 7];
        mask.intel = [D.roseMarkers[mask.i][0]];
        rose.intel = [D.roseMarkers[rose.i][0], 0];
        g.pile = [12, 13, 14, 15, 16, 17, 18, 19];
        if (source === '真偽莫辨') beginEffect(g, g.receiveIntel(victim, 8, rose, { dealtRandomly: true }));
        else if (source === '血染玫瑰') beginEffect(g, g.resolveBlackPlacement(rose, source, victim, D.roseMarkers[victim.i][0]));
        else beginEffect(g, g.resolveBlackPlacement(killer, source, victim, D.killMarkers[victim.i][0]));
        assert.equal(victim.alive, false);
        assert.match(g.prompt.text, /悼亡/);
        choose(g, mask, mask.i);
        assert.equal(mask.hand.length, 8);
        if (hero === '譯電員') {
            assert.match(g.prompt.text, /傳譯/);
            choose(g, victim, mask.i);
            assert.ok(g.hasSkill(mask, '速譯'));
        } else {
            assert.match(g.prompt.text, /餘香/);
            assert.deepEqual(g.prompt.options.map(o => o.key), [String(rose.i), 'pass']);
            choose(g, victim, rose.i);
            assert.deepEqual(rose.intel, [D.roseMarkers[rose.i][0]]);
        }
        assert.equal(g.prompt, null);
        assert.equal(g.placementSkill(six), '搜取');
    }
});

test('v116 擊殺 never fires on a true intel, dead recipient, dead killer or a forbidden soy target', () => {
    const g = supportTable(116, '老槍', '六姐', '刀鋒', '老金', '職業殺手', '情報處長', '譯電員', '貝雷帽');
    const [red, , blue, , killer, , , soy] = g.players;
    beginEffect(g, g.receiveIntel(soy, 0, blue));
    assert.equal(g.prompt, null);
    for (const p of [red, blue]) {
        beginEffect(g, g.receiveIntel(p, 6));
        assert.equal(g.prompt, null);
    }
    beginEffect(g, g.receiveIntel(soy, 8));
    assert.equal(g.prompt.seat, killer.i);
    choose(g, killer, 'pass');
    soy.intel.push(9);
    beginEffect(g, g.receiveIntel(soy, 10));
    assert.ok(!soy.alive && !g.prompt);
    killer.alive = false;
    beginEffect(g, g.receiveIntel(red, 11));
    assert.equal(g.prompt, null);
});

test('v116 BOTs account for normal 真偽莫辨 responses and the additional risk from an opposing killer', () => {
    const g = supportTable(116, '大美女', '老槍', '職業殺手', '禮服蒙面人', '六姐', '老金', '刀鋒', '譯電員');
    const [beauty, ally, killer, mask] = g.players;
    ally.intel = [6];
    const risk = () => g.lovePreventionValue(beauty, ally);
    const higher = risk();
    g.setActiveHero(killer, '情報處長');
    assert.ok(higher > risk());
    const deal = () => g.zhenweiScore(beauty, [mask], 0, 0);
    const withDraw = deal();
    g.setActiveHero(mask, '貝雷帽');
    assert.ok(withDraw < deal());
});

test('v116 removes the start-of-turn kill without changing v115 direct-kill replays', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    for (const version of [115, 116]) {
        const g = new Match(seats, 464, version, null);
        assert.ok(g.move(0, { hero: '職業殺手' }));
        assert.equal(g.turn, 0);
        if (version === 115) {
            assert.match(g.prompt.text, /擊殺.*直接陣亡/);
            choose(g, g.players[0], '1');
            assert.equal(g.players[1].alive, false);
        } else {
            assert.equal(g.phase, '佈局');
            assert.ok(g.players.every(p => p.alive));
            assert.ok(g.placeBlackIntel(g.players[0], '擊殺').next().done);
        }
        assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
    }
});

test('v117 room 鬼手 excludes self from choices, rejects a forged self choice and replays an actual placement', t => {
    useOrdinaryRoomDeal(t);
    const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    const move = (seat, move) => {
        state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
    };
    ['老鬼', '六姐', '攝影師'].forEach((hero, i) => move(i, { hero }));
    const hand = state.views[0].players[0].hand;
    const id = hand.find(id => D.facesForVersion(117)[id].color !== '黑');
    move(0, { key: 'skill/鬼手' });
    assert.match(state.views[0].prompt, /其他存活角色/);
    assert.deepEqual(state.views[0].options.map(o => o.key), ['1', '2', '3', '4', '5', '6', '7', 'cancel']);
    assert.throws(() => move(0, { key: '0' }));
    move(0, { key: '1' });
    assert.equal(state.views[0].options.find(o => o.card === id).preview.holder, 1);
    move(0, { key: 'cancel' });
    assert.deepEqual(state.views[0].players[0].hand, hand);
    move(0, { key: 'skill/鬼手' });
    move(0, { key: '1' });
    move(0, { key: String(id) });
    for (const view of state.views.slice(0, 3)) {
        assert.deepEqual(view.players[0].intel, []);
        assert.deepEqual(view.players[1].intel, [id]);
        assert.equal(view.players[0].usedOnce.鬼手, true);
    }
    assert.deepEqual(Match.replay(state.record).players[1].intel, [id]);
});

test('v117 鬼手 cannot finish on self, but BOT can still win through another living ally', () => {
    for (const version of [116, 117]) {
        const g = supportTable(version, '老鬼', '老槍', '譯電員', '六姐', '老金', '刀鋒', '情報處長', '貝雷帽');
        const [ghost, ally, dead] = g.players;
        dead.alive = false;
        ghost.hand = [0];
        ghost.intel = [1, 2];
        const score = () => g.buildPlayOptions(ghost).find(o => o.key === 'skill/鬼手').score;
        assert.equal(score() > 100, version === 116);
        if (version === 117) ally.intel = [12, 13];
        assert.ok(score() > 100);
        beginEffect(g, g.playGhostHand(ghost));
        assert.equal(g.prompt.options.some(o => o.target === dead.i), false);
        if (version === 117) assert.equal(g.move(ghost.i, { key: '0' }), false);
        assert.equal(g.bot().key, version === 116 ? '0' : '1');
        choose(g, ghost, g.bot().key);
        choose(g, ghost, 0);
        assert.equal(g.winner, ghost.role);
    }
});

test('v117 allies build a second intel for another collector and still send a winning third to 老鬼', () => {
    for (const count of [1, 2]) {
        const g = supportTable(117, '六姐', '老鬼', '譯電員', '老金', '貝雷帽', '情報處長', '大美女', '老槍');
        const [six, ghost, , , , collector] = g.players;
        ghost.intel = [12, 13].slice(0, count);
        collector.intel = [18];
        six.hand = [0, 1];
        g.pile = [3, 4];
        beginEffect(g, g.runTurn(six));
        choose(g, six, 'send/0');
        const expected = count === 1 ? collector : ghost;
        assert.equal(g.bot().key, String(expected.i));
        choose(g, six, expected.i);
        assert.equal(g.bot().key, 'accept');
    }
});

test('v117 老鬼 lets an ally collect the second intel, but takes her own win and stops deferring after 鬼手', () => {
    for (const [version, count, spent, decision] of [[116, 1, false, 'accept'], [117, 1, false, 'reject'],
        [117, 2, false, 'accept'], [117, 1, true, 'accept']]) {
        const g = supportTable(version, '六姐', '老鬼', '譯電員', '老金', '貝雷帽', '情報處長', '大美女', '老槍');
        const [six, ghost] = g.players;
        six.intel = [18];
        six.hand = [0];
        ghost.intel = [12, 13].slice(0, count);
        ghost.hand = [5];
        ghost.usedOnce.鬼手 = spent;
        beginEffect(g, g.transmitIntel(six, 0, ghost.i));
        assert.equal(g.prompt.seat, ghost.i);
        assert.equal(g.bot().key, decision);
    }
});

test('v117 刀鋒 never passes a winning text by counting 密令 and 鬼手 as two separate finishes', () => {
    const g = supportTable(117, '六姐', '老鬼', '譯電員', '老金', '貝雷帽', '刀鋒', '大美女', '老槍');
    const [six, , , , , blade] = g.players;
    six.intel = [12];
    blade.intel = [13, 18];
    const policy = g.receiptPolicy(blade, six, '文本', [{ player: six, chance: [1, 1, 1] }]);
    assert.ok(policy.take[0] > policy.pass[0]);
});

test('v117 collector preference uses evidence and an available 鬼手, never hidden roles or hand colors', () => {
    const g = supportTable(117, '六姐', '老鬼', '譯電員', '老金', '貝雷帽', '情報處長', '大美女', '老槍');
    const [six, ghost, rival, , , collector] = g.players;
    collector.intel = [12];
    ghost.intel = [13];
    const score = () => g.recipientOutcomeValue(six, collector, '紅', six);
    const base = g.recipientOutcomeValue(six, ghost, '紅', six);
    ghost.hand = [0];
    const supported = score();
    assert.ok(supported > base);
    ghost.hand = [6];
    assert.equal(score(), supported);
    ghost.alive = false;
    assert.equal(score(), base);
    ghost.alive = true;
    g.publicClues[ghost.i].confirmed = g.publicClues[rival.i].confirmed = null;
    g._inferCacheKey = '';
    assert.equal(score(), base);
    [ghost.role, rival.role] = [rival.role, ghost.role];
    g._inferCacheKey = '';
    assert.equal(score(), base);
});

test('v117 independent 鬼手 needs a confirmed other independent, while 搜取 can still target self', () => {
    const g = missionTable('老鬼', 117);
    const ghost = g.players[4], other = g.players[7];
    ghost.hand = [0];
    const offered = () => g.buildPlayOptions(ghost).some(o => o.key === 'skill/鬼手');
    assert.ok(offered());
    beginEffect(g, g.playGhostHand(ghost));
    assert.deepEqual(g.prompt.options.map(o => o.key), ['7', 'cancel']);
    choose(g, ghost, 'cancel');
    other.alive = false;
    assert.ok(!offered());
    assert.ok(g.playGhostHand(ghost).next().done);
    other.alive = true;
    for (const q of g.players) g.publicClues[q.i].confirmed = null;
    g._inferCacheKey = '';
    assert.ok(!offered());
    const h = missionTable('六姐', 117), six = h.players[4];
    h.players[1].alive = false;
    six.hand = [0];
    beginEffect(h, h.playGhostHand(six));
    choose(h, six, six.i);
    choose(h, six, 0);
    assert.deepEqual(six.intel, [0]);
});

test('v117 keeps v116 鬼手 self-placement replays and skill descriptions intact', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 464, 116, null);
    assert.ok(g.move(0, { hero: '老鬼' }));
    const ghost = g.players[0], id = ghost.hand.find(id => g.cards[id].color !== '黑');
    for (const key of ['skill/鬼手', '0', id]) choose(g, ghost, key);
    assert.deepEqual(Match.replay(g.record()).players[0].intel, [id]);
    assert.match(D.skillsForVersion(116).鬼手, /自己或他人/);
    assert.match(D.skills.鬼手, /其他存活角色/);
});

test('v99 血染玫瑰 works empty-handed every own turn, even after three uses, without changing the normal draw', () => {
    const g = supportTable(99, '黑玫瑰', '大美女', '小馬哥', '老金', '六姐', '譯電員', '老鬼', '老槍');
    const [rose, beauty] = g.players;
    g.turn = beauty.i;
    assert.ok(g.placeBlackIntel(rose, '血染玫瑰').next().done);
    assert.equal(g.protectedPlacementChance(rose), 1);
    g.pile = D.cards.filter(c => c.color !== '黑').map(c => c.id);
    g.turn = rose.i;
    beginEffect(g, g.placeBlackIntel(rose, '血染玫瑰'));
    choose(g, rose, 'pass');
    assert.ok(rose.concealed);
    assert.equal(rose.usedTurn.血染玫瑰, undefined);
    for (const target of g.players.slice(0, 4)) {
        const before = rose.hand.slice();
        const stock = g.pile.length;
        beginEffect(g, g.runTurn(rose));
        assert.match(g.prompt.text, /血染玫瑰.*每回合限一次.*不消耗手牌.*不額外摸牌/);
        assert.ok(g.prompt.options.some(o => o.target === rose.i));
        choose(g, rose, target.i);
        assert.deepEqual(rose.hand.slice(0, before.length), before);
        assert.equal(g.pile.length, stock - Math.min(8 - before.length, before.length ? 2 : 3));
        assert.deepEqual(target.intel, [D.roseMarkers[target.i][0]]);
        assert.ok(g.view(0).players[0].usedRose);
        assert.ok(g.placeBlackIntel(rose, '血染玫瑰').next().done);
    }
    assert.equal(g.events.filter(e => e.placing).length, 4);
    assert.ok(!g.events.some(e => /本局剩|undefined/.test(e.text)));
    assert.ok(g.removeIntelCard(beauty, beauty.intel[0], true, '愛情', beauty));
    assert.deepEqual(g.discard, []);
});

function roseOpening(seed, version = 113) {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, seed, version, null);
    assert.ok(g.move(0, { showAllFactions: false }));
    assert.ok(g.move(0, { hero: '老槍' }));
    assert.equal(g.players[g.turn].hero, '黑玫瑰');
    return g;
}

test('v113 an independent Rose cannot place black on either faction or identify the other independent by the menu', () => {
    const g = roseOpening(45), rose = g.players[1];
    assert.equal(rose.role, '打醬油');
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', 'pass']);
    assert.equal(g.bot().key, 'pass');
    for (const p of g.players) if (p !== rose) assert.equal(g.move(rose.i, { key: String(p.i) }), false);
    assert.equal(g.resolveBlackPlacement(rose, '血染玫瑰', g.players[0], D.roseMarkers[0][0]).next().value, false);
    assert.ok(!rose.usedTurn.血染玫瑰 && rose.concealed);
    choose(g, rose, 'pass');
    assert.ok(g.players.every(p => !p.intel.length));
    assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));

    const old = roseOpening(45, 112);
    choose(old, old.players[1], 0);
    assert.deepEqual(old.players[0].intel, [D.roseMarkers[0][0]]);
    assert.ok(old.view(0).roleProbs[1].打醬油 > 0);
    assert.deepEqual(Match.replay(old.record()).view(0), old.view(0));
});

test('v113 Rose can place on herself or a confirmed independent, keeping the probe private', () => {
    for (const seat of [1, 6]) {
        const g = roseOpening(45), rose = g.players[1], other = g.players[6];
        assert.equal(other.role, '打醬油');
        g.rememberProbeClue(rose, other, null, '潛伏戰線');
        assert.equal(g.canTargetWithSkill(rose, other, '血染玫瑰'), false);
        g.rememberProbeClue(rose, other, null, '軍情處');
        beginEffect(g, g.placeBlackIntel(rose, '血染玫瑰'));
        assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '6', 'pass']);
        choose(g, rose, seat);
        assert.deepEqual(g.players[seat].intel, [D.roseMarkers[seat][0]]);
        assert.ok(rose.usedTurn.血染玫瑰);
        const view = g.view(0);
        assert.equal(view.players[other.i].probeResult, undefined);
        assert.ok(view.roleProbs[rose.i].打醬油 > 0);
        assert.ok(view.roleProbs[other.i].打醬油 < 1);
    }
});

test('v113 red and blue Rose retain all targets and only public placements constrain possible deals', () => {
    for (const [seed, role, seat] of [[15, '潛伏戰線', 0], [38, '軍情處', 1]]) {
        const g = roseOpening(seed), rose = g.players[g.turn], target = g.players[seat];
        assert.equal(rose.role, role);
        assert.equal(g.prompt.options.filter(o => o.target != null).length, 8);
        assert.ok(g.roleProbs(target)[rose.i].打醬油 > 0);
        choose(g, rose, seat);
        assert.equal(g.roleProbs(target)[rose.i].打醬油, 0);
        const view = g.view(0);
        assert.ok(view.roleDeals.every(([code]) => code[rose.i] !== '2' || code[seat] === '2'));
        assert.equal(view.roleProbs[rose.i].打醬油 > 0, seat !== 0);
        assert.deepEqual(Match.replay(g.record()).view(0), view);
    }
});

test('v113 愛情 distinguishes an independent Rose’s ordinary black send from a forbidden placement', () => {
    for (const version of [112, 113]) {
        const g = missionTable('黑玫瑰', version), [ally, beauty] = g.players;
        ally.intel = [6, 7];
        g.blackDirectRate = g.swapRate = g.massDealRate = 0;
        assert.equal(g.lovePreventionValue(beauty, ally) > 0, version === 112);
        g.blackDirectRate = 1;
        assert.ok(g.lovePreventionValue(beauty, ally) > 0);
    }
});

function reportedSniperDeal(version = 114) {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 977353165, version, null);
    assert.ok(g.move(0, { showAllFactions: false }));
    assert.ok(g.move(0, { hero: '小馬哥' }));
    assert.equal(g.players[7].hero, '閃靈');
    assert.equal(g.players[7].role, '打醬油');
    return g;
}

test('v114 independent 閃靈 cannot block the reported blue victory or rescue the third black', () => {
    // Use the original printed faces of the second and third decks in turns 13 and 31.
    for (const [seat, pair, third] of [[5, [52, 54], 22], [6, [17, 57], 56]]) {
        const g = reportedSniperDeal(), flash = g.players[7], target = g.players[seat];
        assert.equal(target.role, '軍情處');
        target.intel = pair;
        if (seat === 6) {
            flash.sniperUsesLeft = 1;
            g.rememberProbeClue(flash, target, target.role);
        }
        const shots = flash.sniperUsesLeft;
        assert.equal(g.knownRoleOf(flash, target), seat === 5 ? null : target.role);
        assert.equal(g.burnWithSniper(flash, target, pair[0]), false);
        assert.equal(g.sniperCardBurnScore(flash, target, third), -Infinity);
        beginEffect(g, g.receiveIntel(target, third, g.players[0], { dealtRandomly: seat === 5 }));
        assert.equal(flash.sniperUsesLeft, shots);
        assert.ok(flash.concealed);
        assert.ok(target.intel.includes(third));
        if (seat === 5) assert.equal(g.winner, '軍情處');
        else assert.equal(target.alive, false);
    }
    for (const version of [112, 113]) {
        const g = reportedSniperDeal(version);
        g.players[5].intel = [52, 54];
        beginEffect(g, g.receiveIntel(g.players[5], 22, g.players[0], { dealtRandomly: true }));
        assert.equal(g.bot().key, 'skill/狙擊');
        assert.ok(g.sniperTargets(g.players[7]).includes(g.players[5]));
    }
});

test('v114 independent skill menus hide unknown seats and preserve private probes and self rescue', () => {
    const g = reportedSniperDeal(), [red, , , , other, blue, , flash] = g.players;
    for (const p of [red, other, blue, flash]) p.intel = [6 + p.i % 6];
    const targets = () => g.sniperTargets(flash).map(p => p.i);
    assert.deepEqual(targets(), [7]);
    g.rememberProbeClue(flash, other, null, '潛伏戰線');
    assert.deepEqual(targets(), [7]);
    g.rememberProbeClue(flash, other, null, '軍情處');
    assert.deepEqual(targets(), [4, 7]);
    g.turn = flash.i;
    g.phase = '佈局';
    beginEffect(g, g.playSniper(flash));
    for (const q of [red, blue]) assert.equal(g.move(flash.i, { key: String(q.i) }), false);
    choose(g, flash, other.i);
    choose(g, flash, other.intel[0]);
    assert.deepEqual(other.intel, []);
    const view = g.view(red.i);
    assert.equal(view.players[other.i].probeResult, undefined);
    assert.ok(view.roleProbs[flash.i].打醬油 > 0 && view.roleProbs[other.i].打醬油 < 1);
    assert.ok(view.roleDeals.every(([code]) => code[flash.i] !== '2' || code[other.i] === '2'));
    flash.intel = [6, 7];
    beginEffect(g, g.receiveIntel(flash, 8, red));
    assert.equal(g.bot().key, 'skill/狙擊');
    choose(g, flash, 'skill/狙擊');
    choose(g, flash, flash.i);
    choose(g, flash, 8);
    assert.equal(flash.sniperUsesLeft, 0);
    assert.ok(flash.alive);
});

test('v114 all sixteen independent heroes keep their own skill limits on living and posthumous targets', () => {
    const classics = Object.values(D.heroesForVersion(114)).filter(h => !h.special);
    assert.equal(classics.length, 16);
    const cases = [
        ['老鬼', g => g.playGhostHand(g.players[4]), [4, 7]],
        ['六姐', g => g.playGhostHand(g.players[4]), [4, 7]],
        ['黑玫瑰', g => g.placeBlackIntel(g.players[4], '血染玫瑰'), [4, 7]],
        ['職業殺手', g => g.useKill(g.players[4]), [4, 7]],
        ['小馬哥', g => g.placeBlackIntel(g.players[4], '英雄本色'), [7]],
        ['小馬哥', g => g.placeBlackIntel(g.players[4], '英雄本色'), [7], true],
        ['禮服蒙面人', g => g.grantDraw(g.players[4], '英雄'), [4, 7]],
        ['禮服蒙面人', g => g.mourn(g.players[4], g.players[4]), [7], true],
        ['大美女', g => g.playLove(g.players[4]), [4, 7]],
        ['大美女', g => g.playLove(g.players[4], true), [7]],
        ['貝雷帽', g => g.takeTableIntel(g.players[4]), [4, 7]],
        ['致命香水', g => g.lingeringScent(g.players[4]), [7], true],
        ['老金', g => g.triggerQizu(g.players[4], '調包'), [7]],
        ['譯電員', g => g.passQuickDecrypt(g.players[4]), [7], true]
    ];
    for (const [hero, effect, expected, dead] of cases) {
        const g = missionTable(hero, 114), actor = g.players[4];
        assert.equal(actor.hero, hero);
        g.roundNo = 2;
        g.players[3].alive = false;
        for (const p of g.players) p.intel = [0, 6];
        actor.hand = [3, 4, 5];
        if (dead) actor.alive = false;
        beginEffect(g, effect(g));
        const targets = g.prompt.options.filter(o => o.target != null).map(o => o.target).sort();
        assert.deepEqual(targets, expected, hero + ' ' + g.prompt.text);
        for (const p of g.players.filter(p => p.role !== '打醬油'))
            assert.equal(g.move(actor.i, { key: String(p.i) }), false, g.prompt.text);
    }
    for (const hero of classics) {
        const g = missionTable(hero.name, 114), actor = g.players[4];
        assert.equal(actor.hero, hero.name);
        assert.deepEqual(g.skillTargets(actor).map(q => q.i), [4, 7]);
        for (const p of [g.players[0], g.players[2]]) assert.equal(g.skillTargets(p).length, 8);
    }
});

test('v114 every hand theft skips faction seats, including forced 速譯 and the second 陰謀 pick', () => {
    for (const [hero, skill] of [['老槍', '合謀'], ['怪盜九九', '陰謀'], ['怪盜九九', '陽謀'],
        ['譯電員', '速譯'], ['貝雷帽', '妙手'], ['六姐', '拷問']]) {
        const g = missionTable(hero, 114), actor = g.players[4], other = g.players[7];
        for (const p of g.players) p.hand = [p.i, p.i + 10];
        for (const q of [g.players[0], g.players[2]]) {
            assert.equal(g.stealHandCards(actor, q, skill, 1), false);
            assert.deepEqual(q.hand, [q.i, q.i + 10]);
        }
        assert.deepEqual(g.handTheftOptions(actor, 1, skill).map(o => o.target), [7]);
        if (skill === '陰謀') {
            beginEffect(g, g.stealRandomHand(actor, skill));
            choose(g, actor, 7);
            assert.deepEqual(g.prompt.options.map(o => o.key), ['7', 'one', 'cancel']);
            choose(g, actor, 7);
            assert.equal(other.hand.length, 0);
        } else if (skill === '拷問') {
            assert.ok(!g.canInterrogate(actor, g.players[0]));
            assert.ok(g.canInterrogate(actor, other));
        }
        other.alive = false;
        const hands = g.players.map(p => p.hand.slice());
        if (skill === '速譯') {
            const tr = { holder: actor.i, knownTo: [], cardId: 3 };
            assert.ok(g.autoQuickDecrypt(actor, tr).next().done);
            assert.ok(tr.knownTo.includes(actor.i) && tr.suyiUsed);
        } else assert.ok(g.stealRandomHand(actor, skill).next().done, skill);
        assert.deepEqual(g.players.map(p => p.hand), hands);
    }
});

test('v114 no target skips dispatch, refill and death skills without consuming or revealing them', () => {
    for (const hero of ['情報處長', '老金', '大美女', '小馬哥', '致命香水', '譯電員', '禮服蒙面人']) {
        const g = missionTable(hero, 114), actor = g.players[4], other = g.players[7];
        actor.hand = [0, 1, 2];
        g.players[1].intel = [6];
        g.players[2].intel = [7];
        if (hero === '情報處長' || hero === '大美女')
            assert.ok(g.buildPlayOptions(actor).some(o => o.key === (hero === '大美女' ? 'skill/愛情/調度' : 'skill/調度')));
        other.alive = false;
        if (hero === '情報處長' || hero === '大美女') {
            assert.ok(!g.buildPlayOptions(actor).some(o => ['愛情', '調度'].includes(o.skill)));
        } else if (hero === '老金') {
            assert.ok(g.triggerQizu(actor, '調包').next().done);
            assert.ok(!actor.usedQizu);
        } else {
            actor.alive = false;
            const effects = {
                小馬哥: () => g.placeBlackIntel(actor, '英雄本色'),
                致命香水: () => g.lingeringScent(actor),
                譯電員: () => g.passQuickDecrypt(actor),
                禮服蒙面人: () => g.mourn(actor, actor)
            };
            assert.ok(effects[hero]().next().done, hero);
        }
        assert.deepEqual(actor.hand, [0, 1, 2]);
        assert.ok(!g.events.some(e => e.kind === 'skill' && e.seat === actor.i));
    }
});

test('v114 independent 刀鋒 can still send a normal direct to a faction but cannot seal it', () => {
    for (const seat of [1, 2, 7]) {
        const g = missionTable('刀鋒', 114), blade = g.players[4], target = g.players[seat];
        blade.hand = [0];
        const { open, sealed } = g.directSendScores(blade, target, 0, new Map());
        assert.ok(Number.isFinite(open));
        assert.equal(Number.isFinite(sealed), seat === 7);
        beginEffect(g, g.transmitIntel(blade, 0, seat));
        if (seat === 7) choose(g, blade, 'seal');
        else {
            assert.equal(g.move(blade.i, { key: 'seal' }), false);
            assert.ok(g.prompt.options.some(o => o.key === 'reject'));
        }
        const send = g.events.find(e => e.kind === 'transmit');
        assert.equal(send.target, seat);
        assert.equal(!!send.interceptOnly, seat === 7);
        assert.deepEqual([...(g.publicClues[blade.i].skillTargets || [])], seat === 7 ? [7] : []);
    }
});

test('v114 only actual skill targets constrain a public deal and the third black preview protects private clues', () => {
    const g = reportedSniperDeal(), [human, mask, , , other, , , flash] = g.players;
    assert.ok(g.roleProbs(human)[mask.i].打醬油 > 0);
    beginEffect(g, g.grantDraw(mask, '英雄'));
    choose(g, mask, human.i);
    assert.equal(g.roleProbs(human)[mask.i].打醬油, 0);
    assert.ok(g.roleProbs(human)[mask.i].軍情處 > 0);
    flash.sniperUsesLeft = 1;
    other.intel = [6, 7];
    const preview = () => g.receiptCount(other, '黑', human.i, false, D.roseMarkers[other.i][0]);
    const before = preview();
    assert.equal(g.burnableIntel(other, '黑', '狙擊', flash).length, 0);
    g.rememberProbeClue(flash, other, '打醬油');
    assert.deepEqual(g.burnableIntel(other, '黑', '狙擊', flash), [6, 7]);
    assert.deepEqual(preview(), before);
});

test('v99 a free third rose still costs two 狙擊 and suppresses 英雄本色 even on death', () => {
    for (const save of [false, true]) {
        const g = supportTable(99, '黑玫瑰', '大美女', '小馬哥', '閃靈', '六姐', '譯電員', '老鬼', '老槍');
        const [rose, , ma, flash] = g.players;
        rose.hand = [6];
        ma.intel = [7, 8];
        g.pile = [1, 2, 3];
        beginEffect(g, g.placeBlackIntel(rose, '血染玫瑰'));
        assert.equal(g.bot().key, String(ma.i));
        assert.match(g.view(0).options.find(o => o.target === ma.i).receiptCount.consequence, /2 次【狙擊】/);
        choose(g, rose, ma.i);
        assert.equal(g.cards[ma.intel.at(-1)].advanced, D.advancedTag);
        choose(g, flash, save ? 'skill/狙擊' : 'pass');
        assert.equal(flash.sniperUsesLeft, save ? 0 : 2);
        assert.equal(ma.alive, save);
        assert.deepEqual(rose.hand, [6]);
        assert.deepEqual(g.pile, [1, 2, 3]);
        assert.ok(!g.events.some(e => e.skill === '英雄本色'));
    }
});

test('v99 精明 adds one to the normal or empty-hand draw for both heroes, never to separate draws', () => {
    for (const hero of ['大美女', '刀鋒']) for (const version of [98, 99]) for (const empty of [true, false]) {
        const g = balanceTable(version, hero);
        const [p] = g.players;
        p.hand = empty ? [] : [0];
        g.pile = [1, 2, 3, 4, 5, 6];
        const count = version === 99 && empty ? 4 : 3;
        assert.equal(g.nextTurnIncome(p, g.alivePlayers()), count);
        assert.equal(g.drawPhaseCount(g.assumedPlayer(p, p.role)), count);
        beginEffect(g, g.runTurn(p));
        assert.equal(p.hand.length, count + Number(!empty));
        assert.equal(g.events.filter(e => e.skill === '精明').length, 1);
        assert.equal(g.events.some(e => /空手/.test(e.text)), version === 99 && empty);
        assert.equal(g.drawCards(p, 1).next().value.length, 1);
    }
    assert.match(D.skillsForVersion(99).精明, /多摸一張.*空手.*四張/);
    assert.doesNotMatch(D.skillsForVersion(98).精明, /四張/);
});

test('v99 Jin avoids offering Ma the only two-black casualty in the reported third turn', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 1269701913, 98, {
        roles: ['軍情處', '軍情處', '潛伏戰線', '軍情處', '潛伏戰線', '潛伏戰線', '打醬油', '打醬油'],
        heroes: ['小馬哥', '致命香水', '黑玫瑰', '刀鋒', '貝雷帽', '老金', '六姐', '譯電員'],
        firstSeat: 3
    }, 'pool');
    g.move(0, { showAllFactions: false });
    g.move(0, { hero: '小馬哥' });
    while (g.actions.length < 29) {
        const seat = g.prompt.seat;
        assert.ok(g.move(seat, seat ? g.bot() : { key: 'pass' }));
    }
    const after = Match.replay({ ...g.record(), rulesVersion: 99 });
    for (const table of [g, after]) {
        const [ma, , rose, , , jin] = table.players;
        assert.equal(table.turnNo, 3);
        assert.equal(table.intelCount(rose, '黑'), 2);
        assert.ok(table.jointProb(jin, r => r[ma.i] === '軍情處' && r[rose.i] === '潛伏戰線') > 0.4);
        choose(table, jin, 'send/9');
        assert.equal(table.bot().key === String(ma.i), table === g);
        assert.ok(table.prompt.options.some(o => o.target === ma.i));
    }
});

function trailingDefense() {
    const { g, ma, beauty, reader, tr, choices } = maContest(99, [0.65, 0.3, 0.05]);
    beauty.alive = g.players[6].alive = false;
    const helpers = [g.players[4], g.players[7]];
    helpers.forEach((p, i) => {
        p.intel = D.blackMarkers[p.i].slice(0, 2);
        p.hand = D.cards.slice(12 + 8 * i, 20 + 8 * i).map(c => c.id);
        g.publicClues[p.i].interceptedTrue = true;
    });
    return { g, ma, reader, tr, helpers, swap: () => choices(reader).find(o => o.key.startsWith('swap/')).score };
}

test('v99 a trailing camp can wait for independent defenses on a blind Ma swap but still stops a visible win', () => {
    const { g, ma, tr, helpers, swap } = trailingDefense();
    assert.ok(swap() < 0);
    tr.cardId = threatCard('直達情報', '紅');
    assert.ok(swap() < 0, 'unknown card face cannot change the decision');
    tr.faceUp = true;
    assert.ok(swap() > 0);
    tr.faceUp = false;
    tr.interferenceSeats = [ma.i];
    assert.ok(swap() > 0, 'do not count a fresh opportunity again');
    delete tr.interferenceSeats;
    helpers.forEach(q => { q.hand = []; });
    assert.ok(swap() > 0, 'empty hands cannot intercept');
    assert.ok(g.players[0].alive);
});

test('v99 one countershot risks at most one defender, using only observable hands, skills and actions', () => {
    const { g, ma, reader, helpers: [a, b] } = trailingDefense();
    const risk = () => g.heroicCasualtyCost(reader, ma, ma.role);
    const first = risk();
    assert.ok(first > 0);
    b.intel.pop();
    assert.equal(risk(), first);
    const burn = g.burnTargetScore(reader, a), theft = g.handTheftTargetValue(reader, a);
    assert.ok(burn > 0 && !g.ally(reader, a));
    a.hand = new Proxy(a.hand, { get(hand, key) {
        if (key !== 'length') throw Error('private card');
        return hand.length;
    } });
    ma.probeResults.set(a.i, { role: ma.role });
    g.completedMissions.add(a.i);
    assert.equal(risk(), first);
    g.publicClues[a.i].interceptedTrue = false;
    assert.ok(risk() < first);
    assert.ok(g.burnTargetScore(reader, a) < burn);
    assert.ok(g.handTheftTargetValue(reader, a) > theft);
    a.hand = [1];
    assert.ok(risk() < first / 2);
    a.intel.pop();
    assert.equal(risk(), 0);
});

function independentEndgame(hero, version = 99) {
    const g = supportTable(version, '黑玫瑰', '大美女', '刀鋒', '老鬼', hero, '老金', '老槍', '譯電員');
    const [red, , blade, ghost, actor, , fallen] = g.players;
    g.turn = actor.i;
    g.roundNo = 3;
    fallen.alive = false;
    blade.intel = [3, 4, 6, 7];
    red.intel = [8, 9];
    ghost.hand = [10, 11];
    return { g, red, blade, ghost, actor };
}

test('v99 an independent Ma pressures the larger camp despite a two-black collector on the smaller side', () => {
    for (const reverse of [false, true]) {
        const { g, red, blade, actor } = independentEndgame('小馬哥');
        if (reverse) {
            for (const p of g.players) if (p.role !== '打醬油')
                g.publicClues[p.i].confirmed = p.role = p.role === '軍情處' ? '潛伏戰線' : '軍情處';
            blade.intel = [0, 1, 6, 7];
        }
        assert.ok(g.independentAttackValue(actor, blade) < 0);
        assert.equal(g.blackAttackPriority(actor, blade), 0);
        assert.ok(g.independentAttackValue(actor, red) > 0);
        beginEffect(g, g.placeBlackIntel(actor, '英雄本色'));
        assert.equal(g.bot().key, String(red.i));
        assert.ok(g.settledIntelValue(actor, blade, D.campColors[blade.role], red) < -900);
    }
});

test('v99 an independent weighs the remaining hand and unused 鬼手 before creating a one-versus-two', () => {
    const { g, blade, ghost, actor } = independentEndgame('六姐');
    g.players[5].alive = false;
    const score = () => g.independentAttackValue(actor, blade);
    const unspent = score();
    ghost.usedOnce.鬼手 = true;
    const spent = score();
    assert.ok(spent < unspent && unspent < 0);
    ghost.hand = [];
    assert.ok(score() < spent);
    ghost.alive = false;
    assert.ok(score() < -900);
});

test('v99 direct 擊殺 uses the same balance as a lethal black even with zero black', () => {
    // Construct a skill scenario without changing the normal faction-only draft restriction.
    for (const version of [98, 99]) {
        const { g, blade, actor, ghost } = independentEndgame('職業殺手', version);
        g.players[5].alive = false;
        g.setActiveHero(ghost, '小馬哥');
        assert.equal(D.canDraftHero(D.heroes.職業殺手, actor, version), false);
        beginEffect(g, g.placeBlackIntel(actor, '擊殺'));
        assert.equal(g.bot().key, version === 98 ? String(blade.i) : 'pass');
        if (version === 99) {
            blade.intel = [3, 4];
            beginEffect(g, g.placeBlackIntel(actor, '擊殺'));
            assert.equal(g.bot().key, 'pass');
        }
    }
});

test('v99 陰謀 chooses distinct living hands before either random draw and keeps 陽謀 separate', () => {
    const g = supportTable(99, '怪盜九九', '老金', '刀鋒', '大美女', '六姐', '老鬼', '黑玫瑰', '老槍');
    const [thief, holder, a, b, dead] = g.players;
    thief.hand = [6];
    a.hand = [0, 1];
    b.hand = [3, 4];
    dead.hand = [5];
    dead.alive = false;
    beginEffect(g, g.transmitIntel(thief, 6, holder.i));
    const rng = g.rng;
    const choices = () => g.view(thief.i).options.map(o => o.key);
    assert.deepEqual(choices(), ['2', '3', 'pass']);
    choose(g, thief, a.i);
    assert.deepEqual(choices(), ['3', 'cancel']);
    assert.equal(g.move(thief.i, { key: '2' }), false);
    assert.deepEqual(thief.hand, []);
    choose(g, thief, 'cancel');
    assert.equal(g.rng, rng);
    assert.deepEqual(a.hand, [0, 1]);
    choose(g, thief, b.i);
    choose(g, thief, a.i);
    assert.deepEqual([thief.hand.length, a.hand.length, b.hand.length], [2, 1, 1]);
    assert.deepEqual([...thief.hand, ...a.hand, ...b.hand].sort(), [0, 1, 3, 4]);
    assert.deepEqual(g.events.filter(e => e.skill === '陰謀').map(e => e.targets), [[b.i, a.i]]);
    choose(g, holder, 'reject');
    assert.match(g.prompt.text, /陽謀/);
    choose(g, thief, a.i);
    assert.equal(g.prompt, null);
    assert.equal(thief.hand.length, 3);
    assert.equal(b.hand.length, 1);
});

test('v99 陰謀 respects one free slot, one available victim and passing, with v98 still taking one', () => {
    for (const [version, size, hands, pass] of [[99, 7, 2], [99, 3, 1], [99, 3, 2, true], [98, 3, 2]]) {
        const g = balanceTable(version, '怪盜九九');
        const [thief, a, b] = g.players;
        thief.hand = D.cards.slice(10, 10 + size).map(c => c.id);
        a.hand = [1, 2];
        b.hand = hands === 2 ? [3] : [];
        beginEffect(g, g.stealRandomHand(thief, '陰謀'));
        choose(g, thief, pass ? 'pass' : a.i);
        assert.equal(g.prompt, null);
        assert.equal(thief.hand.length, size + Number(!pass));
        assert.equal(a.hand.length, pass ? 2 : 1);
        assert.equal(b.hand.length, hands - 1);
    }
    assert.match(D.skillsForVersion(99).陰謀, /兩名不同.*各隨機抽取一張/);
    assert.doesNotMatch(D.skillsForVersion(98).陰謀, /兩名不同/);
});

test('v99 陰謀 BOT compares the pair with passing and an independent prioritizes the larger side', () => {
    const g = supportTable(99, '老金', '怪盜九九', '刀鋒', '大美女', '六姐', '老鬼', '黑玫瑰', '老槍');
    const [ally, thief, a, b, , , fallen] = g.players;
    ally.hand = [2];
    a.hand = [3];
    beginEffect(g, g.stealRandomHand(thief, '陰謀'));
    assert.equal(g.bot().key, 'pass');
    b.hand = [4];
    beginEffect(g, g.stealRandomHand(thief, '陰謀'));
    choose(g, thief, g.bot().key);
    choose(g, thief, g.bot().key);
    assert.deepEqual(thief.hand.slice().sort(), [3, 4]);
    assert.deepEqual(ally.hand, [2]);
    fallen.alive = false;
    b.hand = [4];
    const independent = g.players[4];
    assert.ok(g.handTheftTargetValue(independent, ally) > g.handTheftTargetValue(independent, b));
});

test('room 陰謀 keeps the first choice private and supports one or two victims on replay', t => {
    useOrdinaryRoomDeal(t);
    for (const [second, hands, targets] of [['2', [6, 2, 2], [1, 2]], ['1', [6, 1, 3], [1]], ['one', [5, 2, 3], [1]]]) {
        const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
        let state = table.start();
        const move = (seat, move) => {
            state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
        };
        ['怪盜九九', '小馬哥', '攝影師'].forEach((hero, seat) => move(seat, { hero }));
        move(0, { key: 'send/7' });
        move(0, { key: '1' });
        const before = state.views[1];
        move(0, { key: '1' });
        assert.deepEqual(state.views[1], before);
        move(0, { key: second });
        for (const view of state.views.slice(0, 3)) {
            assert.deepEqual(view.players.slice(0, 3).map(p => p.handCount), hands);
            const event = view.events.find(e => e.skill === '陰謀');
            assert.deepEqual(event.targets, targets);
            assert.equal(event.card, undefined);
        }
        assert.equal(state.views[2].players[0].hand, undefined);
        assert.match(state.views[1].prompt, /收下或拒收/);
        assert.deepEqual(Match.replay(state.record).players[0].hand, state.views[0].players[0].hand);
    }
});

test('v100 deals 3 red, 5 black and 3 blue 調包 on the first deck and refills, with matching BOT odds', () => {
    const old = D.cardsForVersion(99), deck = D.cardsForVersion(100);
    const nonSwap = c => c.name !== '調包';
    const counts = cards => ['紅', '藍', '黑'].map(color =>
        cards.filter(c => c.name === '調包' && c.color === color).length);
    assert.deepEqual(counts(old), [4, 4, 4]);
    assert.deepEqual(deck.filter(nonSwap), old.filter(nonSwap));
    assert.equal(deck.length, 68);
    const ids = deck.map(c => c.id);
    assert.equal(new Set(ids).size, 68);
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 132, 100, null);
    assert.deepEqual(g.pile.slice().sort((a, b) => a - b), ids);
    assert.deepEqual(counts(g.pile.map(id => g.cards[id])), [3, 3, 5]);
    assert.equal(g.swapRate, 11 / 68);
    assert.deepEqual(g.swapColorRates, [3 / 11, 3 / 11, 5 / 11]);
    assert.equal(g.blackRate, 26 / 68);
    g.discard.push(...g.pile.splice(0));
    const fresh = [g.takeFromPile(), ...g.pile].map(id => g.cards[id]);
    assert.deepEqual(fresh.map(c => c.originalFace).sort((a, b) => a - b), ids);
    assert.deepEqual(counts(fresh), [3, 3, 5]);
});

test('v100 the fifth black 調包 can replace a delivery and is only revealed to the reader by 速譯', () => {
    const { g, reader, swapper, observer, send } = readerTable(100);
    const fifth = D.cardsForVersion(100).filter(c => c.name === '調包' && c.color === '黑')[4];
    assert.equal(fifth.delivery, '直達');
    swapper.hand = [fifth.id];
    send();
    choose(g, reader, 'accept');
    choose(g, swapper, 'swap/' + fifth.id);
    assert.equal(g.view(reader.i).transit.cardId, fifth.id);
    assert.equal(g.view(observer.i).transit.cardId, null);
    choose(g, reader, 'accept');
    assert.deepEqual(reader.intel, [fifth.id]);
    assert.equal(g.intelCount(reader, '黑'), 1);
});

test('v99 through v106 replays retain their own 調包 deck and shuffled card IDs', () => {
    for (const version of [99, 100, 101, 102, 103, 104, 105, 106]) {
        const g = new Match(botSeats(8), 24, version, null);
        for (let i = 0; i < 30 && g.prompt; i++) assert.ok(g.move(g.prompt.seat, g.bot()));
        const replay = Match.replay(g.record());
        assert.deepEqual(replay.pile, g.pile);
        assert.deepEqual(replay.view(0), g.view(0));
    }
});

test('v101 restores both fourth faction swaps and retires only the black 真偽莫辨, including on refill', () => {
    const old = D.cardsForVersion(100), deck = D.cardsForVersion(101);
    assert.equal(deck.length, 69);
    const ids = deck.map(c => c.id);
    assert.deepEqual(ids.filter(id => !old.some(c => c.id === id)), [49, 54]);
    assert.deepEqual(old.filter(c => !ids.includes(c.id)).map(c => c.id), [62]);
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 464, 101, null);
    assert.deepEqual([g.blackRate, g.swapRate, g.massDealRate], [25 / 69, 13 / 69, 2 / 69]);
    assert.deepEqual(g.swapColorRates, [4 / 13, 4 / 13, 5 / 13]);
    for (const first of [true, false]) {
        if (!first) g.openFreshDeck();
        const printed = g.pile.map(id => g.cards[id]);
        assert.deepEqual(printed.map(c => c.originalFace ?? c.id).sort((a, b) => a - b), ids);
        const texts = printed.filter(c => c.name === '真偽莫辨');
        assert.deepEqual(texts.map(c => c.color).sort(), ['紅', '藍']);
        assert.ok(texts.every(c => c.delivery === '文本' && !c.shortRule.includes('狙擊')));
    }
    assert.equal(D.facesForVersion(100)[62].color, '黑');
});

test('v101 義氣 can be cancelled and can draw for self or another seat once in each own layout', () => {
    for (const seat of [0, 1]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 464, 101, null);
        assert.ok(g.move(0, { hero: '小馬哥' }));
        const ma = g.players[0], target = g.players[seat];
        const before = target.hand.slice(), pile = g.pile.slice();
        choose(g, ma, 'skill/義氣');
        choose(g, ma, 'cancel');
        assert.deepEqual(g.pile, pile);
        assert.ok(!ma.usedTurn.義氣);
        choose(g, ma, 'skill/義氣');
        choose(g, ma, seat);
        assert.deepEqual(target.hand, before.concat(pile.slice(-2).reverse()));
        assert.equal(g.view(0).players[0].usedTurnSkill, '義氣');
        assert.equal(g.phase, '佈局');
        assert.equal(g.move(0, { key: 'skill/義氣' }), false);
        assert.deepEqual(Match.replay(g.record()).view(0), g.view(0));
        beginEffect(g, g.runTurn(ma));
        assert.ok(g.prompt.options.some(o => o.key === 'skill/義氣'));
    }
    assert.deepEqual(D.heroesForVersion(100).小馬哥.skills, ['英雄本色']);
    assert.equal(D.skillsForVersion(100).義氣, undefined);
});

test('v101 義氣 uses public hand limits and lets the BOT help an empty ally when Ma is full', () => {
    const g = supportTable(101, '小馬哥', '大美女', '六姐', '老鬼', '老槍', '禮服蒙面人', '刀鋒', '致命香水');
    const [ma, ally, enemy, dead, , limited, , perfume] = g.players;
    ma.ai = true;
    ma.hand = [0, 1, 2, 3, 4, 5, 6, 7];
    limited.hand = [8, 9, 10, 11, 12, 13, 14];
    perfume.hand = [15, 16, 17, 18, 19, 20, 21, 22];
    dead.alive = false;
    g.pile = [24, 25];
    g.turn = enemy.i;
    assert.deepEqual(g.loyaltyTargets(ma), []);
    g.turn = ma.i;
    g.phase = '爭奪';
    assert.deepEqual(g.loyaltyTargets(ma), []);
    g.phase = '佈局';
    beginEffect(g, g.playLoyalty(ma));
    const pick = p => g.prompt.options.find(o => o.target === p.i);
    assert.ok(!pick(ma) && !pick(dead) && pick(enemy) && pick(perfume));
    assert.equal(pick(limited).targetHint, '可摸 1 張');
    assert.equal(g.bot().key, String(ally.i));
    choose(g, ma, ally.i);
    assert.deepEqual(ally.hand, [25, 24]);
    assert.equal(ma.hand.length, 8);
    assert.ok(g.publicClues[ma.i].helpful[ally.i] > 0);
});

test('v101 易容 cannot refresh 義氣 by copying Ma again in the same turn', () => {
    const g = supportTable(101, '千面人', '小馬哥', '大美女', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
    const [copy, ma] = g.players;
    g.roundNo = 1;
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, ma.i);
    g.roundNo++;
    g.turnNo++;
    g.pile = [0, 1, 2, 3];
    beginEffect(g, g.playLoyalty(copy));
    choose(g, copy, copy.i);
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, ma.i);
    assert.deepEqual(g.loyaltyTargets(copy), []);
    assert.deepEqual(copy.hand, [3, 2]);
    g.turn = ma.i;
    assert.ok(g.loyaltyTargets(ma).includes(ma));
});

test('v102 不屈 draws once before the optional 英雄本色, including on a pass or a second receipt', () => {
    assert.deepEqual(D.heroes.小馬哥.skills, ['英雄本色', '不屈']);
    assert.deepEqual(D.heroesForVersion(101).小馬哥.skills, ['英雄本色', '義氣']);
    assert.equal(D.skills.義氣, undefined);
    const g = supportTable(102, '小馬哥', '老鬼', '大美女', '六姐', '老金', '老槍', '刀鋒', '譯電員');
    const [ma, other] = g.players;
    assert.ok(!g.buildPlayOptions(ma).some(o => o.key === 'skill/義氣' || o.key === 'skill/不屈'));
    g.pile = [12, 13, 14, 15, 16, 17];
    beginEffect(g, g.receiveIntel(ma, 0, other));
    assert.deepEqual(ma.hand, []);
    beginEffect(g, g.receiveIntel(ma, 6, other));
    assert.match(g.prompt.text, /【英雄本色】/);
    assert.deepEqual(ma.hand, [17, 16]);
    choose(g, ma, 'pass');
    assert.deepEqual(other.intel, []);
    beginEffect(g, g.receiveIntel(ma, 7, ma));
    assert.deepEqual(ma.hand, [17, 16, 15, 14]);
    choose(g, ma, other.i);
    assert.equal(g.intelCount(other, '黑'), 1);
    assert.deepEqual(g.pile, [12, 13]);
    beginEffect(g, g.receiveIntel(ma, 8, other));
    assert.equal(ma.alive, false);
    choose(g, ma, other.i);
    assert.equal(g.intelCount(other, '黑'), 2);
    assert.deepEqual(g.pile, [12, 13]);
    assert.equal(g.events.filter(e => e.skill === '不屈').length, 2);
});

test('v102 真偽莫辨 pays only 不屈 on a surviving black receipt and continues the original deal', () => {
    for (const lethal of [false, true]) {
        const g = balanceTable(102, '怪盜九九', '小馬哥', '禮服蒙面人');
        const [thief, ma, mask] = g.players;
        if (lethal) ma.intel = [10, 11];
        dealZhenwei(g, [6, 7, 8, 0, 3, 4, 5, 9], [26, 27]);
        assert.equal(g.prompt, null);
        assert.deepEqual(g.events.filter(e => e.kind === 'intel').map(e => e.card), [6, 7, 8, 0, 3, 4, 5, 9]);
        assert.deepEqual(g.events.filter(e => e.kind === 'skill').map(e => e.skill), lethal ? [] : ['不屈']);
        assert.equal(ma.alive, !lethal);
        assert.deepEqual(ma.hand, lethal ? [] : [27, 26]);
        assert.deepEqual(thief.hand, []);
        assert.deepEqual(mask.hand, []);
    }
});

test('v102 and v103 不屈 respect the hand limit and resolve after 狙擊 on ordinary, random and advanced black', () => {
    for (const version of [102, 103]) for (const source of ['ordinary', 'random', 'advanced']) for (const save of [true, false]) {
        const g = supportTable(version, '小馬哥', '閃靈', '黑玫瑰', '大美女', '六姐', '老鬼', '老槍', '譯電員');
        const [ma, flash, rose] = g.players;
        ma.intel = [7, 8];
        ma.hand = [12, 13, 14, 15, 16, 17, 18];
        g.pile = [19, 20, 21];
        const advanced = source === 'advanced';
        const id = advanced ? D.roseMarkers[ma.i][0] : 6;
        flash.sniperUsesLeft = advanced ? 2 : 1;
        beginEffect(g, g.receiveIntel(ma, id, rose, { dealtRandomly: source === 'random' }));
        assert.equal(g.prompt.seat, flash.i);
        assert.deepEqual(g.pile, [19, 20, 21]);
        if (save) {
            choose(g, flash, 'skill/狙擊');
            if (!advanced) for (const key of [ma.i, id]) choose(g, flash, key);
            assert.equal(flash.sniperUsesLeft, 0);
            assert.equal(ma.hand.length, 8);
            assert.equal(ma.hand.at(-1), 21);
        } else choose(g, flash, 'pass');
        assert.equal(ma.alive, save);
        assert.equal(g.events.some(e => e.skill === '不屈'), save);
        assert.equal(g.pile.length, save ? 2 : 3);
        if (source === 'ordinary') choose(g, ma, 'pass');
        assert.equal(g.prompt, null);
    }
});

test('v102 易容 copies both skills and a full hand can still counter', () => {
    const g = supportTable(102, '千面人', '小馬哥', '大美女', '老鬼', '六姐', '老槍', '刀鋒', '譯電員');
    const [copy, ma, target] = g.players;
    g.roundNo = 1;
    beginEffect(g, g.playSpecialSkill(copy, '易容'));
    choose(g, copy, ma.i);
    assert.deepEqual(g.playerSkills(copy), ['易容', '英雄本色', '不屈']);
    copy.hand = [12, 13, 14, 15, 16, 17];
    g.pile = [18, 19, 20];
    beginEffect(g, g.receiveIntel(copy, D.roseMarkers[0][0]));
    assert.deepEqual(copy.hand.slice(6), [20, 19]);
    assert.equal(g.prompt, null);
    beginEffect(g, g.receiveIntel(copy, 6));
    choose(g, copy, target.i);
    assert.equal(g.intelCount(target, '黑'), 1);
    assert.deepEqual(g.pile, [18]);
});

test('v102 BOTs value 不屈 by visible hand space and survival for advanced and random black', () => {
    const g = supportTable(102, '黑玫瑰', '老鬼', '小馬哥', '刀鋒', '大美女', '老槍', '六姐', '譯電員');
    const [rose, , ma] = g.players;
    const scores = count => {
        ma.hand = new Proxy(Array(count), { get(hand, key) {
            if (key !== 'length') throw Error('private card');
            return hand.length;
        } });
        return [g.rosePlacementValue(rose, ma), g.zhenweiScore(rose, [ma], 0, 0)];
    };
    const empty = scores(0), oneSlot = scores(7), full = scores(8);
    for (let i = 0; i < empty.length; i++) assert.ok(empty[i] < oneSlot[i] && oneSlot[i] < full[i]);
    ma.intel = [6, 7];
    assert.deepEqual(scores(0), scores(8));
});

test('v110 room draws two for 不屈 on 血染玫瑰 before a private choice of counter, preserving the v109 replay', t => {
    useOrdinaryRoomDeal(t);
    chargeRoomRose(t);
    const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    const move = (seat, move) => {
        state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
    };
    ['黑玫瑰', '小馬哥', '攝影師'].forEach((hero, seat) => move(seat, { hero }));
    const before = state.views[1].players[1].hand;
    move(0, { key: '1' });
    assert.deepEqual(state.views[1].players[1].hand.slice(0, 3), before);
    assert.equal(state.views[1].players[1].hand.length, 5);
    assert.equal(state.views[0].players[0].hand.length, 3);
    assert.match(state.views[1].prompt, /英雄本色/);
    assert.deepEqual(state.views[0].turn, [1]);
    for (const view of [state.views[0], state.views[2]]) {
        assert.equal(view.players[1].handCount, 5);
        assert.deepEqual(view.options, []);
        assert.equal(view.players[1].hand, undefined);
        assert.equal(view.events.find(e => e.skill === '不屈').seat, 1);
        assert.ok(!view.events.some(e => e.skill === '英雄本色'));
    }
    // Replay the three picks and Rose's placement. Only the v112 lineup has a sniper response.
    const old = Match.replay({ ...state.record, rulesVersion: 109, actions: state.record.actions.slice(0, 4) });
    assert.equal(old.players[1].hand.length, 6);
    assert.equal(old.prompt.seat, 0);
    move(1, { key: '2' });
    assert.equal(state.views[2].players[2].counts.黑, 1);
    assert.equal(state.views[0].players[0].hand.length, 5);
    assert.deepEqual(Match.replay(state.record).players[1].hand, state.views[1].players[1].hand);
});

test('v103 不屈 draws three before the optional counter and on 真偽莫辨, retaining the v102 count on replay', () => {
    for (const [version, count] of [[102, 2], [103, 3], [110, 2]]) {
        const g = balanceTable(version, '怪盜九九', '小馬哥', '禮服蒙面人');
        const [thief, ma] = g.players;
        assert.equal(g.maDraws(ma, false), count);
        dealZhenwei(g, [6, 7, 8, 0, 3, 4, 5, 9], [18, 19, 20, 21, 22, 23, 24]);
        assert.equal(g.prompt, null);
        assert.equal(ma.hand.length, count);
        beginEffect(g, g.receiveIntel(ma, 10, thief));
        assert.match(g.prompt.text, /英雄本色/);
        assert.equal(ma.hand.length, count * 2);
        choose(g, ma, 'pass');
        assert.deepEqual(g.events.filter(e => e.kind === 'draw' && e.seat === ma.i).map(e => e.count), [count, count]);
    }
    assert.match(D.skillsForVersion(102).不屈, /摸兩張/);
    assert.match(D.skillsForVersion(109).不屈, /摸三張/);
    assert.match(D.skills.不屈, /摸兩張/);
});

test('v103 陰謀 BOT in the three-seat endgame takes both enemy cards or just one, leaving its ally alone', () => {
    for (const size of [2, 1, 0]) {
        const g = supportTable(103, '小馬哥', '怪盜九九', '禮服蒙面人', '閃靈', '老鬼', '六姐', '老金', '刀鋒');
        const [ally, thief, enemy] = g.players;
        for (const p of g.players.slice(3)) p.alive = false;
        ally.hand = [0, 1, 2, 3, 4];
        thief.hand = [10, 11, 12, 13, 14];
        enemy.hand = [15, 16].slice(0, size);
        beginEffect(g, g.stealRandomHand(thief, '陰謀'));
        for (const key of size === 0 ? ['pass'] : ['2', size === 1 ? 'one' : '2']) {
            assert.equal(g.bot().key, key);
            choose(g, thief, key);
        }
        assert.equal(g.prompt, null);
        assert.deepEqual(ally.hand, [0, 1, 2, 3, 4]);
        assert.deepEqual(enemy.hand, []);
        assert.equal(thief.hand.length, 5 + size);
    }
});

test('v103 陰謀 allows the same hand twice only if it has two cards, with no draw until committed', () => {
    const g = balanceTable(103, '怪盜九九', '老鬼', '刀鋒');
    const [thief, a, b] = g.players;
    a.hand = [0, 1];
    b.hand = [2];
    beginEffect(g, g.stealRandomHand(thief, '陰謀'));
    const rng = g.rng;
    choose(g, thief, b.i);
    assert.equal(g.move(thief.i, {key: String(b.i)}), false);
    choose(g, thief, 'cancel');
    choose(g, thief, a.i);
    assert.deepEqual(g.prompt.options.filter(o => o.target != null).map(o => o.target), [a.i, b.i]);
    assert.equal(g.rng, rng);
    assert.deepEqual(thief.hand, []);
    choose(g, thief, a.i);
    assert.deepEqual(thief.hand.slice().sort(), [0, 1]);
    assert.deepEqual(b.hand, [2]);
    assert.equal(g.events.filter(e => e.skill === '陰謀').length, 1);
    assert.match(g.events.at(-1).text, /抽取了老鬼 2 張手牌/);
    beginEffect(g, g.stealRandomHand(thief, '陽謀'));
    choose(g, thief, b.i);
    assert.equal(g.prompt, null);
    assert.equal(thief.hand.length, 3);
});

test('v103 陰謀 also works with a single target, one remaining card, or one free hand slot', () => {
    for (const [size, room, count] of [[2, 2, 2], [1, 2, 1], [2, 1, 1], [2, 0, 0]]) {
        const g = balanceTable(103, '怪盜九九', '刀鋒');
        const [thief, target] = g.players;
        target.hand = [0, 1].slice(0, size);
        thief.hand = [2, 3, 4, 5, 6, 7, 8, 9].slice(room);
        beginEffect(g, g.stealRandomHand(thief, '陰謀'));
        for (let n = 0; n < count; n++) choose(g, thief, target.i);
        assert.equal(g.prompt, null);
        assert.equal(thief.hand.length, 8 - room + count);
        assert.equal(target.hand.length, size - count);
    }
});

test('v104 老槍 keeps both 截獲 after declining a blind direct, but contests a replacement', () => {
    for (const [version, swap] of [[103, false], [104, false], [104, true]]) {
        const g = supportTable(version, '老槍', '老鬼', '六姐', '禮服蒙面人', '大美女', '情報處長', '刀鋒', '怪盜九九');
        const [gun, , sender] = g.players;
        for (const clue of g.publicClues) delete clue.confirmed;
        gun.ai = true;
        gun.hand = [28, 29];
        gun.intel = [1, 2, 7, 8];
        sender.hand = [0, swap ? 46 : 3, 4];
        g.turn = sender.i;
        beginEffect(g, g.transmitIntel(sender, 0, gun.i));
        assert.equal(g.bot().key, 'reject');
        choose(g, gun, 'reject');
        if (swap) choose(g, sender, 'swap/46');
        assert.equal(g.prompt.seat, gun.i);
        assert.equal(g.transit.holder, sender.i);
        assert.equal(g.transitColor(g.transit, gun.i), null);
        assert.equal(g.prompt.options.filter(o => o.key.startsWith('intercept/')).length, 2);
        if (version === 103 || swap) assert.match(g.bot().key, /^intercept\//);
        else {
            assert.equal(g.bot().key, 'pass');
            choose(g, gun, 'pass');
            assert.deepEqual(gun.hand, [28, 29]);
            assert.deepEqual(sender.intel, [0]);
        }
    }
});

test('v104 a 棄卒保帥 refill cannot buy back a blind direct just refused, even with no-cost passes in between', () => {
    const g = balanceTable(104, '六姐', '老金', '禮服蒙面人');
    const [viewer, jin, other] = g.players;
    jin.hand = [0, 4];
    jin.intel = [1, 2];
    other.ai = false;
    other.hand = [27];
    viewer.hand = [28];
    g.turn = jin.i;
    beginEffect(g, g.transmitIntel(jin, 0, viewer.i));
    choose(g, viewer, 'reject');
    choose(g, other, 'pass');
    assert.equal(g.prompt.seat, viewer.i);
    assert.ok(g.interferenceDrawValue(viewer, g.transit, '截獲', 0) > 0);
    assert.equal(g.bot().key, 'pass');
    // The human's legal response is unchanged.
    choose(g, viewer, 'intercept/28');
    assert.equal(g.transit.holder, viewer.i);
});

test('v104 blind receipt and interception charge the same black swap risk without reading other hands', () => {
    const g = balanceTable(104, '六姐', '老槍', '老鬼', '禮服蒙面人');
    const [viewer, holder, sender, rival] = g.players;
    viewer.hand = [28];
    rival.hand = new Proxy(Array(8), { get(hand, key) {
        assert.equal(key, 'length');
        return hand.length;
    } });
    const tr = g.transit = { sender: sender.i, holder: holder.i, intended: holder.i, directTarget: holder.i,
        cardId: 0, delivery: '直達', knownTo: [sender.i], visited: new Set() };
    const risk = () => g.blindPoisonChance(viewer, sender, tr.delivery);
    const ordinary = risk();
    assert.ok(ordinary > 0 && ordinary < 0.1);
    for (const intel of [[], [1, 2], [1, 2, 6, 7]]) {
        viewer.intel = intel;
        if (intel.length) assert.ok(risk() > ordinary);
        const take = ['紅', '藍', '黑'].map(color => g.settledIntelValue(viewer, viewer, color, sender));
        const prior = g.hiddenColorWeights(viewer, sender, tr.delivery, null, holder);
        const accept = () => g.blindReceiptValue(viewer, sender, tr.delivery, take, prior);
        const intercept = () => g.transitActionValue(viewer, viewer, '截獲');
        const exposed = [accept(), intercept()];
        tr.protectedFromSwap = true;
        assert.equal(risk(), 0);
        const loss = accept() - exposed[0];
        assert.ok(loss > 0);
        assert.ok(Math.abs(intercept() - exposed[1] - loss) < 1e-8);
        delete tr.protectedFromSwap;
    }
    tr.swappedBy = rival.i;
    assert.equal(risk(), 0);
    delete tr.swappedBy;
    for (const card of D.cardsForVersion(104).filter(c => c.name === '調包' && c.color === '黑'))
        g.events.push({ kind: 'card', card: card.id });
    assert.equal(risk(), 0);
});

test('v104 愛情 prices redirected attacks and its next use, but still saves a winning teammate', () => {
    for (const [version, progress, shots, seat] of [[103, 0, 0, 1], [104, 0, 0, 0], [104, 1, 0, 0], [104, 2, 2, 1]]) {
        const g = supportTable(version, '大美女', '閃靈', '黑玫瑰', '小馬哥', '譯電員', '老鬼', '刀鋒', '六姐');
        const [beauty, flash] = g.players;
        beauty.intel = [6, 7];
        flash.intel = [8, 9, ...[0, 1].slice(0, progress)];
        flash.sniperUsesLeft = shots;
        for (const enemy of g.players.filter(p => p.role === '軍情處')) {
            g.publicClues[enemy.i].hostile[flash.i] = 3;
            g.publicClues[enemy.i].blackAttacks = { [flash.i]: 1 };
            enemy.hand = D.cards.slice(10 + 4 * enemy.i, 14 + 4 * enemy.i).map(c => c.id);
        }
        if (version === 104) assert.ok(g.lovePreventionValue(beauty, beauty, flash) > g.lovePreventionValue(beauty, beauty));
        beginEffect(g, g.playLove(beauty));
        assert.equal(g.bot().key, String(seat));
        choose(g, beauty, g.bot().key);
        choose(g, beauty, g.bot().key);
        assert.equal(g.intelCount(g.players[seat], '黑'), 1);
        assert.equal(g.intelCount(g.players[1 - seat], '黑'), 2);
    }
});

test('v104 調虎離山 avoids betting on a lethal black return to 六姐 while preserving a known kill', () => {
    for (const version of [103, 104]) {
        const g = supportTable(version, '六姐', '老鬼', '禮服蒙面人', '老槍', '怪盜九九', '大美女', '刀鋒', '閃靈');
        const [sender, , viewer, , thief] = g.players;
        sender.ai = true;
        g.players[1].alive = g.players[5].alive = false;
        sender.intel = [1, 2, 6, 7];
        sender.hand = [0, 3, 4, 5, 21];
        viewer.hand = [12];
        beginEffect(g, g.transmitIntel(sender, 0, thief.i));
        choose(g, thief, 'accept');
        const tr = g.transit;
        assert.equal(g.prompt.seat, viewer.i);
        assert.ok(tr.choiceEvidence.policy);
        const weights = () => g.hiddenColorWeights(viewer, sender, '直達', null, thief);
        const [red, , black] = weights();
        if (version === 103) {
            assert.ok(black > red);
            assert.match(g.bot().key, /^lure\//);
            continue;
        }
        assert.ok(black > 0 && black < 0.05 && red > black);
        assert.equal(g.bot().key, 'pass');
        const risk = g.transitActionValue(viewer, viewer, '調虎離山');
        tr.cardId = 8;
        assert.equal(g.transitActionValue(viewer, viewer, '調虎離山'), risk);
        tr.knownTo.push(viewer.i);
        assert.ok(g.transitActionValue(viewer, viewer, '調虎離山') > 0);
        tr.cardId = 0;
        assert.ok(g.transitActionValue(viewer, viewer, '調虎離山') < 0);
    }
});

test('v104 reads two-black return risk from the original unlocked direct and public alternatives at send time', () => {
    function prior(version, { remaining = 4, locked = false, black = 2 } = {}) {
        const g = balanceTable(version, '六姐', '老鬼', '禮服蒙面人', '老槍', '怪盜九九');
        const [sender, , viewer, , target] = g.players;
        sender.ai = true;
        sender.intel = [1, ...[6, 7].slice(0, black)];
        sender.hand = [0, ...[3, 4, 5, 21].slice(0, remaining)];
        viewer.hand = [28];
        if (locked) g.lockedSeats.add(target.i);
        beginEffect(g, g.transmitIntel(sender, 0, target.i));
        const weights = () => g.hiddenColorWeights(viewer, sender, '直達', locked ? target : null, target);
        const original = weights();
        sender.hand = remaining ? [] : [3, 4];
        assert.deepEqual(weights(), original);
        return original[2];
    }
    assert.ok(prior(104) < prior(103));
    for (const options of [{ remaining: 0 }, { locked: true }, { black: 1 }])
        assert.equal(prior(104, options), prior(103, options));
});

test('v105 values the two 狙擊 on turn 10 and keeps 刀鋒 alive on the reported turn 14', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const [old, g] = [104, 105].map(v => new Match(seats, 940088570, v, null, 'missing'));
    for (const game of [old, g]) {
        assert.ok(game.move(0, { showAllFactions: false }));
        assert.ok(game.move(0, { hero: '小馬哥' }));
    }
    // Human inputs plus the recorded 老鬼 send at 207. Preserve the original
    // kill and both rescues so the second comparison sees exactly the same board.
    const moves = {
        7: 'accept', 17: '7', 25: 'accept', 112: 'accept', 121: '7', 134: 'intercept/33',
        141: 'send/8', 142: '7', 148: 'swap/51', 156: 'discard/47', 163: 'lure/16/3',
        177: 'accept', 207: 'send/53', 234: 'accept', 241: '7'
    };
    const [ma, flash, killer, mask, , , , blade] = g.players;
    for (let i = 2; i < 248; i++) {
        const seat = old.prompt.seat;
        if (i === 172) {
            assert.equal(g.turnNo, 10);
            assert.equal(seat, killer.i);
            assert.equal(flash.sniperUsesLeft, 2);
            assert.equal(old.bot().key, String(mask.i));
            assert.equal(g.bot().key, String(flash.i));
        }
        const move = seat && !moves[i] ? old.bot() : { key: moves[i] || 'pass' };
        for (const game of [old, g]) assert.ok(game.move(seat, move), 'decision ' + i);
    }
    assert.equal(g.turnNo, 14);
    assert.equal(flash.sniperUsesLeft, 0);
    assert.equal(flash.hand.length, 0);
    assert.equal(g.intelCount(blade, '黑'), 2);
    assert.equal(g.intelCount(ma, '黑'), 2);
    assert.equal(old.bot().key, 'send/58');
    choose(old, blade, 'send/58');
    assert.equal(old.bot().key, String(ma.i));
    choose(old, blade, ma.i);
    assert.equal(old.bot().key, 'seal');
    assert.equal(g.blackFinishPriority(blade, ma), 0);
    assert.equal(g.bot().key, 'sendDirect/286');
    choose(g, blade, g.bot().key);
    assert.equal(g.bot().key, String(flash.i));
    for (let n = 0; g.turnNo === 14 && n < 15; n++) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.equal(g.turnNo, 15);
    assert.ok(blade.alive && flash.alive);
    assert.equal(g.intelCount(flash, '紅'), 2);
});

test('v105 擊殺 distinguishes remaining shots, a stronger hand and an immediate winning threat', () => {
    const g = supportTable(105, '職業殺手', '老鬼', '閃靈', '禮服蒙面人', '譯電員', '老槍', '六姐', '大美女');
    const [killer, , flash, mask, , , six] = g.players;
    g.roundNo = 2;
    flash.intel = [4, 7];
    flash.hand = [8];
    mask.intel = [5];
    mask.hand = [0, 1, 2, 3];
    six.hand = [6, 9];
    const pick = (shots, expected) => {
        flash.sniperUsesLeft = shots;
        beginEffect(g, g.useKill(killer));
        assert.equal(g.bot().key, String(expected.i));
        const value = g.prompt.options.find(o => o.target === flash.i).score;
        choose(g, killer, 'pass');
        return value;
    };
    const full = pick(2, flash), one = pick(1, mask), spent = pick(0, mask);
    assert.ok(full > one && one > spent);
    six.intel = [14, 15];
    pick(2, six);
    flash.alive = mask.alive = false;
    six.intel = [];
    beginEffect(g, g.useKill(killer));
    assert.equal(g.bot().key, String(six.i));
    assert.equal(g.prompt.options.find(o => o.target === six.i).score, 1000);
});

test('v105 the cost of trading with 小馬哥 depends on the remaining defender, with a winning trade still available', () => {
    const g = supportTable(105, '刀鋒', '閃靈', '小馬哥', '職業殺手', '譯電員', '禮服蒙面人', '六姐', '老鬼');
    const [blade, flash, ma, killer, , fallen, six] = g.players;
    fallen.alive = false;
    blade.intel = [3, 7, 8];
    blade.hand = [58, 24, 26];
    flash.intel = [1, 10];
    flash.sniperUsesLeft = 0;
    ma.intel = [4, 6, 9];
    ma.hand = [11, 12, 13, 14, 15, 16];
    killer.intel = [5];
    killer.hand = [17, 18];
    killer.usedOnce.擊殺 = true;
    six.hand = [19, 20, 22, 23, 25, 27, 28];
    const trade = () => g.blackReceiptValue(blade, ma, blade);
    const exposed = trade();
    assert.ok(exposed < 0);
    assert.equal(g.blackFinishPriority(blade, ma), 0);
    flash.hand = new Proxy(Array(5), { get(hand, key) {
        assert.equal(key, 'length', 'another hand stays private');
        return hand.length;
    } });
    const armed = trade();
    flash.sniperUsesLeft = 2;
    assert.ok(exposed < armed && armed < trade() && trade() > 0);
    assert.ok(g.blackFinishPriority(blade, ma) > 0 && g.blackFinishPriority(blade, ma) < 1);
    flash.hand = [];
    flash.sniperUsesLeft = 0;
    killer.alive = six.alive = false;
    assert.ok(trade() > 800);
    assert.equal(g.blackFinishPriority(blade, ma), 1);
});

test('v105 愛情 protects the more useful of two remaining teammates even under focused attacks', () => {
    const g = supportTable(105, '大美女', '閃靈', '黑玫瑰', '小馬哥', '譯電員', '老鬼', '刀鋒', '六姐');
    const [beauty, flash, rose, ma, , ghost, blade] = g.players;
    ghost.alive = false;
    beauty.intel = [6, 7];
    beauty.hand = [11, 12, 13, 14];
    flash.intel = [8, 9, 0];
    for (const enemy of [rose, ma, blade]) g.publicClues[enemy.i].hostile[flash.i] = 4;
    for (const shots of [0, 1]) {
        flash.sniperUsesLeft = shots;
        beginEffect(g, g.playLove(beauty));
        assert.equal(g.bot().key, String(beauty.i));
        choose(g, beauty, 'cancel');
    }
    flash.sniperUsesLeft = 2;
    flash.hand = [15, 16, 17, 18, 19];
    beginEffect(g, g.playLove(beauty));
    assert.equal(g.bot().key, String(flash.i));
});

test('v106 follows both reported 密電 through the contest from the original turn 3 and 19 positions', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const old = new Match(seats, 3343127858, 105, null, 'missing');
    assert.ok(old.move(0, { showAllFactions: false }));
    assert.ok(old.move(0, { hero: '老槍' }));
    // Preserve the intervening v105 choices, including the original first
    // receipt, to compare the second decision on exactly the same board.
    const human = {
        52: '2', 93: 'reject', 110: 'skill/合謀', 111: '7', 112: '7', 113: '7', 114: 'use/試探/218',
        115: '3', 116: 'use/試探/73', 117: '6', 119: 'use/試探/217', 120: '4', 122: 'send/51',
        123: '3', 130: 'swap/57', 178: 'accept', 196: '7', 200: 'reject', 211: 'reject',
        246: 'intercept/29', 258: 'skill/合謀', 259: '7', 260: '7', 261: '7', 262: 'send/252',
        263: '3', 306: 'swap/306', 308: 'lure/257/1'
    };
    for (let i = 2; i <= 324; i++) {
        const seat = old.prompt.seat;
        if (i === 34 || i === 324) {
            assert.equal(old.bot().key, 'accept');
            const g = Match.replay({ ...old.record(), rulesVersion: 106 });
            const [, , , ma, chief, beauty] = g.players;
            assert.equal(g.turnNo, i === 34 ? 3 : 19);
            assert.equal(g.prompt.seat, beauty.i);
            assert.equal(beauty.role, '打醬油');
            assert.equal(g.transit.sender, ma.i);
            assert.equal(g.transit.previousHolder, chief.i);
            assert.equal(g.transitColor(g.transit, beauty.i), null);
            assert.equal(g.bot().key, 'reject');
            const id = g.transit.cardId;
            const turn = g.turnNo;
            for (let step = 0; g.turnNo === turn && step < 60; step++) assert.ok(g.move(g.prompt.seat, g.bot()));
            assert.equal(g.turnNo, turn + 1);
            assert.equal(g.intelCount(beauty, '黑'), 0);
            assert.ok(ma.intel.includes(id));
            if (i === 324) assert.equal(chief.alive, false);
        }
        assert.ok(old.move(seat, seat ? old.bot() : { key: human[i] || 'pass' }));
    }
});

function futureReceiptTable(hero, version = 106) {
    const g = supportTable(version, '老槍', '黑玫瑰', '刀鋒', '小馬哥', hero, '六姐', '老金', '情報處長');
    const [red1, red2, , source, holder, next, other] = g.players;
    g.turn = source.i;
    source.hand = [11, 12, 13, 14];
    g.transit = { sender: source.i, holder: holder.i, intended: holder.i, delivery: '密電',
        cardId: 28, dir: 1, visited: new Set(), knownTo: [source.i], faceUp: false };
    return { g, red1, red2, source, holder, next, other };
}

test('v106 weighs the color that would actually win downstream, keeping unknown cards hidden', () => {
    for (const hero of ['大美女', '老鬼']) {
        const decide = (intel, cardId, known) => {
            const { g, source, holder, next } = futureReceiptTable(hero);
            next.intel = intel;
            g.lockedSeats.add(next.i);
            g.transit.cardId = cardId;
            if (known) g.transit.knownTo.push(holder.i);
            // Hold the evidence fixed while varying the true face and the seat beyond us.
            g.hiddenColorWeights = () => [0.31, 0.09, 0.60];
            beginEffect(g, g.holderDecide(holder, source));
            return { key: g.bot().key, scores: g.prompt.options.map(o => o.score) };
        };
        const ordinary = decide([], 28, false);
        assert.equal(ordinary.key, 'reject');
        assert.deepEqual(decide([], 26, false), ordinary);
        assert.deepEqual(decide([], 27, false), ordinary);
        assert.equal(decide([3, 4], 28, false).key, 'reject');
        assert.equal(decide([0, 1], 28, false).key, 'accept');
        assert.equal(decide([0, 1], 28, true).key, 'reject');
        assert.equal(decide([], 26, true).key, 'accept');
    }
});

test('v106 anticipates 英雄本色 on a return, including the last enemy and a dying shooter', () => {
    for (const hero of ['大美女', '老鬼']) {
        const decide = (last, lethal) => {
            const { g, red1, red2, source, holder, next } = futureReceiptTable(hero);
            next.intel = [0, 1, 8, 9];
            if (last) red1.alive = red2.alive = false;
            if (lethal) source.intel = [7, 10];
            Object.assign(g.transit, { delivery: '直達', cardId: 6, directTarget: holder.i });
            g.hiddenColorWeights = () => [0.31, 0.09, 0.60];
            beginEffect(g, g.holderDecide(holder, source));
            return g.bot().key;
        };
        assert.equal(decide(false, false), 'reject');
        assert.equal(decide(true, false), 'accept');
        assert.equal(decide(true, true), 'accept');
    }
});

test('v106 prices a winning color with the chance of acceptance by the winning camp', () => {
    const { g, source, holder, next, other } = futureReceiptTable('大美女');
    next.intel = [0, 1];
    g.publicClues[next.i].confirmed = g.publicClues[other.i].confirmed = null;
    const odds = g.roleProbs(holder)[next.i];
    assert.equal(odds.潛伏戰線, 0.5);
    const outcomes = g.routeOutcomes(holder, source, '密電', [next, source], [next.i, source.i]);
    const first = outcomes.at(-1);
    assert.ok(first.chance[0] > odds.潛伏戰線 && first.chance[0] < 1);
    // Half the deals put 六姐 on red. Every such 六姐 takes the third red.
    // Acceptance in a blue deal can never end the game on red.
    assert.equal(g.routeValues(holder, source, [first], 0, false, true)[0], -500);
    for (let i = 0; i < 3; i++) assert.ok(Math.abs(outcomes.reduce((s, o) => s + o.chance[i], 0) - 1) < 1e-9);
});

test('v106 either camp can block a likely winner and pass a visible black on the same route', () => {
    for (const seat of [5, 6]) {
        const decide = (ready, known) => {
            const { g, source } = futureReceiptTable('大美女');
            const actor = g.players[seat], rival = g.players[seat === 5 ? 6 : 5];
            const dir = seat === 5 ? 1 : -1;
            if (ready) rival.intel = seat === 5 ? [3, 4] : [0, 1];
            Object.assign(g.transit, { holder: actor.i, intended: actor.i, dir });
            if (known) g.transit.knownTo.push(actor.i);
            g.lockedSeats.add(rival.i);
            g.hiddenColorWeights = () => seat === 5 ? [0.1, 0.6, 0.3] : [0.6, 0.1, 0.3];
            beginEffect(g, g.holderDecide(actor, source));
            return g.bot().key;
        };
        assert.equal(decide(false, false), 'reject');
        assert.equal(decide(true, false), 'accept');
        assert.equal(decide(true, true), 'reject');
    }
});

test('v106 the black return estimate for 密電 depends on public alternatives and expires on replacement', () => {
    const weight = (v, { intel = [], locked = false, swapped = false, size = 4 } = {}) => {
        const { g, source, holder, next } = futureReceiptTable('大美女', v);
        source.intel = intel;
        source.hand = new Proxy(Array(size), { get(hand, key) {
            assert.equal(key, 'length', 'the observer cannot inspect another hand');
            return hand.length;
        } });
        if (swapped) g.transit.swappedBy = next.i;
        return g.hiddenColorWeights(holder, source, '密電', locked ? next : null, holder)[2];
    };
    assert.ok(weight(106) > weight(105));
    assert.ok(weight(106, { size: 5 }) > weight(106, { size: 2 }));
    for (const options of [{ intel: [3, 4] }, { intel: [6, 7] }, { locked: true }, { swapped: true }])
        assert.equal(weight(106, options), weight(105, options));
});

test('v107 deals only black 真偽莫辨 and six black 調包 on every deck, keeping older faces stable', () => {
    const old = D.cardsForVersion(106);
    assert.deepEqual(old.filter(c => c.name === '真偽莫辨').map(c => c.color), ['紅', '藍']);
    assert.equal(old.filter(c => c.name === '調包' && c.color === '黑').length, 5);
    const g = new Match([{ ai: false, name: '玩家' }, ...botSeats(7)], 464, 107, null);
    assert.deepEqual([g.blackRate, g.swapRate, g.massDealRate], [27 / 69, 14 / 69, 1 / 69]);
    assert.deepEqual(g.swapColorRates, [4 / 14, 4 / 14, 6 / 14]);
    for (const fresh of [false, true]) {
        if (fresh) g.openFreshDeck();
        const deck = g.pile.map(id => g.cards[id]);
        const counts = name => ['紅', '黑', '藍'].map(color => deck.filter(c => c.name === name && c.color === color).length);
        assert.equal(new Set(g.pile).size, 69);
        assert.deepEqual(counts('調包'), [4, 6, 4]);
        assert.deepEqual(counts('真偽莫辨'), [0, 1, 0]);
        for (const c of deck.filter(c => c.name === '調包' && c.color === '黑'))
            assert.equal(g.cards[c.roseId].printedId, c.id);
    }
});

function searchTable(...others) {
    const g = supportTable(107, ...new Set(['六姐', '老金', '老槍', ...others, '老鬼', '情報處長', '譯電員', '刀鋒', '大美女']));
    for (const p of g.players) p.hand = [];
    return g;
}

test('v107 搜取 replaces 探底, can pass both choices and never triggers on the owner’s own death', () => {
    const g = searchTable(), [six, ally, enemy, other] = g.players;
    assert.deepEqual(D.heroesForVersion(106).六姐.skills, ['探底', '拷問']);
    assert.deepEqual(g.heroes.六姐.skills, ['搜取', '拷問']);
    assert.equal(g.canExchangeProbe(six), false);
    beginEffect(g, g.handleDeath(enemy, ally, { directKill: true }));
    assert.match(g.prompt.text, /搜取/);
    assert.equal(g.move(six.i, { key: String(enemy.i) }), false);
    choose(g, six, 'pass');
    beginEffect(g, g.handleDeath(other, ally, { directKill: true }));
    choose(g, six, six.i);
    choose(g, six, 'pass');
    assert.equal(g.intelCopies?.length ?? 0, 0);
    assert.equal(g.events.filter(e => e.skill === '搜取').length, 0);
    beginEffect(g, g.handleDeath(six, ally, { directKill: true }));
    assert.equal(g.prompt, null);
    assert.equal(g.pendingDeathSkills, 0);
});

test('v107 搜取 works empty-handed on 真偽莫辨 deaths, with no 悼亡, and can complete a winning color', () => {
    const g = searchTable('禮服蒙面人'), [six, , victim] = g.players;
    victim.intel = [6, 7];
    six.intel = [0, 1];
    g.pile = [3, 4, 5];
    beginEffect(g, g.receiveIntel(victim, 8, six, { dealtRandomly: true }));
    assert.equal(victim.alive, false);
    assert.equal(g.prompt.seat, six.i);
    assert.equal(g.bot().key, String(six.i));
    choose(g, six, six.i);
    assert.deepEqual(g.prompt.options.map(o => o.key), ['紅', '藍', '黑', 'pass']);
    assert.equal(g.bot().key, '紅');
    choose(g, six, '紅');
    assert.deepEqual(six.hand, []);
    assert.deepEqual(g.pile, [3, 4, 5]);
    assert.equal(g.intelCount(six, '紅'), 3);
    assert.equal(g.winner, six.role);
    assert.equal(g.events.some(e => e.skill === '悼亡'), false);
});

test('v107 搜取 can trigger another 搜取 on a new death and can give true intel to another seat', () => {
    const g = searchTable(), [six, ally, first, second] = g.players;
    six.hand = [13, 14];
    second.intel = [6, 7];
    beginEffect(g, g.handleDeath(first, ally, { directKill: true }));
    choose(g, six, second.i);
    choose(g, six, '黑');
    assert.equal(second.alive, false);
    assert.match(g.prompt.text, /搜取/);
    choose(g, six, ally.i);
    choose(g, six, '藍');
    assert.equal(g.intelCount(ally, '藍'), 1);
    assert.deepEqual(six.hand, [13, 14]);
    assert.equal(g.events.filter(e => e.skill === '搜取').length, 2);
    assert.equal(g.pendingDeathSkills, 0);
    assert.equal(g.prompt, null);
});

test('v107 狙擊 can remove 搜取 before victory and the next receipt is ordinary black', () => {
    const g = searchTable('閃靈', '小馬哥'), [six, ally, victim, sniper, ma, other] = g.players;
    ally.intel = [0, 1];
    sniper.sniperUsesLeft = 1;
    beginEffect(g, g.handleDeath(victim, null, { directKill: true }));
    choose(g, six, ally.i);
    choose(g, six, '紅');
    const added = ally.intel.at(-1);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, ally.i);
    choose(g, sniper, added);
    assert.equal(g.intelCount(ally, '紅'), 2);
    assert.ok(!g.winner);
    g.pile = [3, 4, 5];
    beginEffect(g, g.handleDeath(other, null, { directKill: true }));
    choose(g, six, ma.i);
    choose(g, six, '黑');
    assert.equal(ma.hand.length, 3);
    assert.match(g.prompt.text, /英雄本色/);
    choose(g, ma, 'pass');
});

test('v107 愛情 draws three regardless of hand size, shares the once-per-turn burn and respects the hand limit', () => {
    for (const [seat, size] of [[0, 0], [1, 1], [1, 3], [0, 7]]) {
        const g = supportTable(107, '大美女', '老鬼', '老槍', '老金', '六姐', '刀鋒', '情報處長', '譯電員');
        const beauty = g.players[0], target = g.players[seat];
        target.hand = Array.from({ length: size }, (_, i) => 10 + i);
        g.pile = [0, 1, 2, 3];
        beginEffect(g, g.playLove(beauty, true));
        assert.match(g.prompt.text, /摸三張/);
        choose(g, beauty, seat);
        assert.equal(target.hand.length, Math.min(8, size + 3));
        assert.equal(g.events.find(e => e.skill === '愛情').drawCount, 3);
        assert.equal(g.canUseLove(beauty), false);
    }
    const g = supportTable(107, '大美女', '老鬼', '老槍', '老金', '六姐', '刀鋒', '情報處長', '譯電員'), [beauty, ally] = g.players;
    ally.intel = [0, 6, D.roseMarkers[ally.i][0]];
    beginEffect(g, g.playLove(beauty));
    choose(g, beauty, ally.i);
    assert.equal(g.move(beauty.i, { key: '0' }), false);
    choose(g, beauty, ally.intel.at(-1));
    assert.deepEqual(ally.intel, [0, 6]);
    assert.equal(g.canUseLove(beauty), false);
});

test('v107 老金 can pass with only an enemy eligible and use 6/3 on a later interference', () => {
    const g = jinTable(107, '老鬼'), [jin, ally, enemy] = g.players;
    jin.hand = [];
    for (const p of g.players.slice(1)) p.hand = p === enemy ? [] : [0, 1, 2, 3, 4, 5, 6, 7];
    g.pile = D.cards.slice(20, 40).map(c => c.id);
    const trigger = () => beginEffect(g, g.afterInterference(enemy, { sender: jin.i }, '調包'));
    trigger();
    assert.deepEqual(g.prompt.options.map(o => o.key), [String(enemy.i), 'pass']);
    assert.equal(g.bot().key, 'pass');
    choose(g, jin, 'pass');
    assert.deepEqual([jin.hand.length, enemy.hand.length, jin.usedQizu], [0, 0, false]);
    assert.deepEqual(g.namedRefillSeats(jin), []);
    ally.hand = [];
    trigger();
    choose(g, jin, ally.i);
    assert.deepEqual([jin.hand.length, ally.hand.length], [3, 6]);
});

test('v109 room 搜取 waits until 六姐’s turn, keeps the target private and replays the actual hand card', t => {
    useOrdinaryRoomDeal(t);
    startRoomWithThirdBlack(t, 2);
    const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    const move = (seat, move) => {
        state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
    };
    ['職業殺手', '六姐', '老金'].forEach((hero, seat) => move(seat, { hero }));
    assert.equal(state.views[0].players[2].alive, false);
    assert.match(state.views[0].prompt, /佈局/);
    move(0, { key: 'send/7' });
    move(0, { key: '4' });
    for (const seat of [0, 1]) move(seat, { key: 'pass' });
    assert.match(state.views[0].prompt, /【擊殺】你剛收到黑情報/);
    move(0, { key: 'pass' });
    move(0, { key: 'pass' });
    move(1, { key: 'skill/搜取' });
    const before = state.views[0], hand = state.views[1].players[1].hand;
    assert.match(state.views[1].prompt, /搜取/);
    assert.ok(!state.views[1].options.some(o => o.target === 2));
    move(1, { key: '0' });
    assert.deepEqual(state.views[0], before);
    assert.ok(!state.views[1].players[1].usedOnce.搜取);
    assert.deepEqual(state.views[1].options.filter(o => o.placeAt === 0).map(o => o.card), hand);
    const pending = Match.replay(state.record);
    assert.deepEqual(pending.view(1).options, state.views[1].options);
    const id = hand.find(id => pending.cards[id].color === '藍');
    move(1, { key: String(id) });
    assert.deepEqual(state.views[1].players[1].hand, hand.filter(card => card !== id));
    const replay = Match.replay(state.record);
    assert.deepEqual(replay.players[0].intel, [...before.players[0].intel, id]);
    assert.equal(replay.players[1].usedOnce.搜取, true);
    for (const view of state.views.slice(0, 3)) {
        assert.equal(view.players[1].usedOnce.搜取, true);
        assert.deepEqual(view.players[0].intel, replay.players[0].intel);
        assert.equal(view.events.find(e => e.skill === '搜取').card, id);
        assert.deepEqual(view.intelCopies, replay.intelCopies);
    }
    assert.equal(state.views[0].players[1].hand, undefined);
});

test('v109 搜取 unlocks only after death and can be cancelled at either step without spending a card', () => {
    assert.match(D.skillsForVersion(108).搜取, /不消耗手牌/);
    assert.match(D.skillsForVersion(109).搜取, /每局限一次.*有人陣亡後.*佈局.*一張手牌/);
    const g = supportTable(109, '六姐', '老鬼', '老槍', '老金', '情報處長', '譯電員', '刀鋒', '大美女');
    const [six, ghost, victim] = g.players;
    six.hand = [0, 3];
    const offered = () => g.buildPlayOptions(six).some(o => o.key === 'skill/搜取');
    assert.equal(g.placementSkill(ghost), '鬼手');
    assert.equal(offered(), false);
    const defense = g.publicDefense(six);
    beginEffect(g, g.handleDeath(victim, ghost, { directKill: true }));
    assert.equal(g.prompt, null);
    assert.ok(g.publicDefense(six) > defense);
    g.turn = ghost.i;
    assert.equal(offered(), false);
    g.turn = six.i;
    g.phase = '結算';
    assert.equal(offered(), false);
    g.phase = '佈局';
    six.hand = [];
    assert.equal(offered(), false);
    six.hand = [0, 3];
    for (const pickTarget of [false, true]) {
        assert.equal(offered(), true);
        beginEffect(g, g.playGhostHand(six));
        assert.equal(g.move(six.i, { key: String(victim.i) }), false);
        if (pickTarget) {
            choose(g, six, ghost.i);
            assert.equal(g.move(six.i, { key: '黑' }), false);
            assert.equal(g.move(six.i, { key: '6' }), false);
        }
        choose(g, six, 'cancel');
        assert.deepEqual(six.hand, [0, 3]);
        assert.ok(!six.usedOnce.搜取);
    }
    assert.equal(offered(), true);
});

test('v109 搜取 can win from hand in the same play phase as a 真偽莫辨 death', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const g = new Match(seats, 1412, 109, null);
    assert.ok(g.move(0, { hero: '六姐' }));
    const [six, victim] = g.players;
    six.hand = [62, 0, 4];
    six.intel = [23, 69];
    victim.intel = [6, 7];
    g.pile = g.pile.filter(id => g.cards[id].color === '黑' && id !== 62 && id > 7);
    startPlay(g, 'use/真偽莫辨/62');
    assert.equal(victim.alive, false);
    assert.equal(g.phase, '佈局');
    for (const key of ['skill/搜取', String(six.i), '4']) {
        assert.equal(g.bot().key, key);
        choose(g, six, key);
    }
    assert.deepEqual(six.hand, [0]);
    assert.equal(six.intel.at(-1), 4);
    assert.equal(six.usedOnce.搜取, true);
    assert.ok(!six.usedOnce.鬼手);
    assert.equal(g.winner, six.role);
});

test('v109 搜取 spends the original card even after 狙擊 and later deaths do not recharge it', () => {
    const g = supportTable(109, '六姐', '閃靈', '老槍', '老金', '老鬼', '譯電員', '刀鋒', '大美女');
    const [six, sniper, victim, target] = g.players;
    six.hand = [0, 6];
    sniper.sniperUsesLeft = 1;
    beginEffect(g, g.handleDeath(victim, null, { directKill: true }));
    beginEffect(g, g.playGhostHand(six));
    choose(g, six, target.i);
    choose(g, six, 6);
    assert.deepEqual(target.intel, [6]);
    assert.deepEqual(six.hand, [0]);
    assert.equal(six.usedOnce.搜取, true);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, target.i);
    choose(g, sniper, 6);
    assert.deepEqual(target.intel, []);
    assert.ok(g.discard.includes(6));
    g.roundNo++;
    beginEffect(g, g.handleDeath(target, null, { directKill: true }));
    assert.equal(g.prompt, null);
    assert.equal(g.placementSkill(six), null);
    assert.ok(!g.buildPlayOptions(six).some(o => o.skill === '搜取'));
});

test('v108 搜取 can pass either decision and spends its one use before a chain death', () => {
    assert.doesNotMatch(D.skillsForVersion(107).搜取, /每局限一次/);
    assert.match(D.skillsForVersion(108).搜取, /每局限一次/);
    const g = supportTable(108, '六姐', '老金', '老槍', '老鬼', '情報處長', '譯電員', '刀鋒', '大美女');
    const [six, ally, first, second, victim, later, , target] = g.players;
    g.turn = ally.i;
    const kill = p => beginEffect(g, g.handleDeath(p, ally, { directKill: true }));
    kill(first);
    choose(g, six, 'pass');
    kill(second);
    choose(g, six, ally.i);
    choose(g, six, 'pass');
    assert.ok(!six.usedOnce.搜取);
    victim.intel = [6, 7];
    target.intel = [9, 10];
    beginEffect(g, g.receiveIntel(victim, 8, ally, { dealtRandomly: true }));
    choose(g, six, target.i);
    choose(g, six, '黑');
    assert.equal(target.alive, false);
    assert.equal(g.prompt, null);
    assert.equal(g.pendingDeathSkills, 0);
    g.roundNo++;
    g.turnNo++;
    kill(later);
    assert.equal(g.prompt, null);
    assert.equal(g.events.filter(e => e.skill === '搜取').length, 1);
});

test('v108 burning 搜取 with 狙擊 does not refund it', () => {
    const g = supportTable(108, '六姐', '老金', '老槍', '閃靈', '老鬼', '譯電員', '刀鋒', '大美女');
    const [six, ally, first, sniper, second] = g.players;
    sniper.sniperUsesLeft = 1;
    beginEffect(g, g.handleDeath(first, ally, { directKill: true }));
    choose(g, six, six.i);
    choose(g, six, '紅');
    assert.equal(six.usedOnce.搜取, true);
    choose(g, sniper, 'skill/狙擊');
    choose(g, sniper, six.i);
    choose(g, sniper, six.intel[0]);
    assert.deepEqual(six.intel, []);
    beginEffect(g, g.handleDeath(second, ally, { directKill: true }));
    assert.equal(g.prompt, null);
});

test('v108 易容 cannot refresh 搜取 or consume the original 六姐 use', () => {
    const g = supportTable(108, '千面人', '六姐', '老槍', '老金', '老鬼', '譯電員', '刀鋒', '大美女');
    const [copy, six, victim, other] = g.players;
    const disguise = () => {
        g.roundNo++;
        g.turnNo++;
        beginEffect(g, g.playSpecialSkill(copy, '易容'));
        choose(g, copy, six.i);
    };
    disguise();
    beginEffect(g, g.handleDeath(victim, null, { directKill: true }));
    choose(g, copy, copy.i);
    choose(g, copy, '紅');
    choose(g, six, 'pass');
    disguise();
    assert.equal(copy.usedOnce.搜取, true);
    beginEffect(g, g.handleDeath(other, null, { directKill: true }));
    assert.equal(g.prompt.seat, six.i);
    choose(g, six, six.i);
    choose(g, six, '紅');
    assert.equal(g.prompt, null);
});

test('v109 易容 after the first death grants a separate 搜取 without refreshing it on a later copy', () => {
    const g = supportTable(109, '千面人', '六姐', '老槍', '老金', '老鬼', '譯電員', '刀鋒', '大美女');
    const [copy, six, victim, target] = g.players;
    copy.hand = [0, 6];
    target.intel = [7, 8];
    const disguise = () => {
        beginEffect(g, g.playSpecialSkill(copy, '易容'));
        choose(g, copy, six.i);
    };
    beginEffect(g, g.handleDeath(victim, null, { directKill: true }));
    disguise();
    beginEffect(g, g.playGhostHand(copy));
    choose(g, copy, target.i);
    choose(g, copy, 6);
    assert.equal(target.alive, false);
    assert.equal(g.prompt, null);
    g.roundNo++;
    g.turnNo++;
    disguise();
    assert.equal(g.placementSkill(copy), null);
    assert.equal(g.placementSkill(six), '搜取');
});

test('v110 拷問 takes up to two without a deck draw and still counts successful thefts per target', () => {
    const g = probeTable80('六姐', 110), [six, target, other] = g.players;
    g.setActiveHero(g.players[7], '怪盜九九'); // isolate the draw pile from 隔牆有耳
    const pile = g.pile.slice();
    target.hand = [14, 15, 16];
    other.hand = [17];
    playProbe80(g, 63, target); // 潛伏補給 misses a blue seat
    assert.match(g.prompt.text, /拷問.*2 張手牌/);
    assert.doesNotMatch(g.prompt.text, /摸/);
    choose(g, six, 'pass');
    assert.equal(g.canInterrogate(six, target), true);
    playProbe80(g, 64, target);
    choose(g, six, 'yes');
    assert.equal(six.hand.length, 2);
    assert.equal(target.hand.length, 1);
    assert.equal(g.canInterrogate(six, target), false);
    assert.equal(g.view(six.i).players[target.i].interrogated, true);
    playProbe80(g, 65, other);
    assert.match(g.prompt.text, /1 張手牌/);
    choose(g, six, 'yes');
    assert.equal(six.hand.length, 3);
    assert.deepEqual(other.hand, []);
    assert.deepEqual(g.pile, pile);
    assert.deepEqual([...six.hand, ...target.hand].sort(), [14, 15, 16, 17]);
    assert.ok(!g.events.some(e => e.kind === 'draw'));
    assert.match(D.skillsForVersion(109).拷問, /再摸兩張牌/);
    assert.doesNotMatch(D.skillsForVersion(110).拷問, /摸/);
});

test('v110 advanced black triggers 陽謀, remains protected and burns only on the second draw phase', () => {
    const g = supportTable(110, '怪盜九九', '黑玫瑰', '六姐', '老金', '老鬼', '刀鋒', '老槍', '譯電員');
    const [thief, rose] = g.players, id = D.roseMarkers[0][0];
    rose.hand = [1, 2];
    beginEffect(g, g.receiveIntel(thief, id, rose));
    assert.match(g.prompt.text, /陽謀/);
    choose(g, thief, rose.i);
    assert.equal(thief.hand.length, 1);
    assert.equal(rose.hand.length, 1);
    assert.equal(g.canRemoveIntel(id, '偷天', thief), false);
    assert.equal(g.canRemoveIntel(id, '愛情', thief), true);
    assert.equal(g.cards[id].sniperCost, 2);
    g.phase = '摸牌';
    g.burnAtTurnStart(thief);
    assert.deepEqual(thief.intel, [id]);
    assert.equal(g.view(1).players[0].roseBurnPending, true);
    g.burnAtTurnStart(thief);
    assert.deepEqual(thief.intel, []);
    assert.ok(!thief.roseBurnPending);
});

test('v110 狙擊 can wait for an advanced black before burning an older card to save a teammate', () => {
    const g = supportTable(110, '閃靈', '老鬼', '黑玫瑰', '偽造師', '老金', '六姐', '大美女', '老槍');
    const [flash, ally, rose, forger] = g.players;
    flash.sniperUsesLeft = 1;
    ally.intel = [6, 7];
    forger.intel = [3, 4];
    assert.ok(g.sniperCardBurnScore(flash, ally, 6) < 0);
    assert.ok(g.sniperCardBurnScore(flash, forger, 3) < 0);
    beginEffect(g, g.receiveIntel(ally, D.roseMarkers[ally.i][0], rose));
    assert.equal(g.bot().key, 'skill/狙擊');
    for (let i = 0; i < 3; i++) choose(g, flash, g.bot().key);
    assert.ok(ally.alive);
    assert.equal(g.intelCount(ally, '黑'), 2);
    assert.ok(ally.intel.includes(D.roseMarkers[ally.i][0]));
});

test('v110 狙擊 can burn any affordable intel on an advanced third black, then Ma responds even on death', () => {
    for (const shots of [0, 1, 2]) {
        const g = supportTable(110, '小馬哥', '閃靈', '黑玫瑰', '大美女', '六姐', '老鬼', '老槍', '譯電員');
        const [ma, flash, rose] = g.players, id = D.roseMarkers[0][0];
        flash.sniperUsesLeft = shots;
        ma.intel = [6, 7];
        g.pile = [8, 9, 10];
        beginEffect(g, g.receiveIntel(ma, id, rose));
        if (shots) {
            assert.equal(ma.hand.length, 0);
            choose(g, flash, 'skill/狙擊');
            choose(g, flash, ma.i);
            assert.equal(g.prompt.options.some(o => o.card === id), shots === 2);
            choose(g, flash, shots === 2 ? id : 6);
            assert.equal(flash.sniperUsesLeft, 0);
            assert.deepEqual(ma.intel, shots === 2 ? [6, 7] : [7, id]);
        }
        assert.equal(ma.alive, shots > 0);
        assert.deepEqual(ma.hand, shots ? [10, 9] : []);
        assert.match(g.prompt.text, /英雄本色/);
        choose(g, ma, rose.i);
        assert.equal(g.intelCount(rose, '黑'), 1);
    }
});

test('v110 英雄 grants three to self or six to another living seat, capped by hand space', () => {
    for (const advanced of [false, true]) for (const seat of [0, 1, 2, 'pass']) {
        const g = supportTable(110, '禮服蒙面人', '老鬼', '六姐', '老金', '譯電員', '刀鋒', '大美女', '怪盜九九');
        const [mask, ally, enemy, full, dead, sender] = g.players;
        enemy.hand = [0, 1, 2, 3, 4, 5, 8];
        full.hand = [9, 10, 11, 12, 13, 14, 15, 16];
        dead.alive = false;
        g.pile = [17, 18, 19, 20, 21, 22, 23];
        beginEffect(g, g.receiveIntel(mask, advanced ? D.roseMarkers[0][0] : 6, sender));
        const options = g.view(mask.i).options;
        assert.deepEqual(options.slice(0, 3).map(o => o.targetHint), ['可摸 3 張', '可摸 6 張', '可摸 1 張']);
        assert.ok(!options.some(o => o.target === full.i || o.target === dead.i));
        assert.equal(g.bot().key, String(ally.i));
        choose(g, mask, seat);
        assert.deepEqual([mask.hand.length, ally.hand.length, enemy.hand.length], [seat === 0 ? 3 : 0, seat === 1 ? 6 : 0, seat === 2 ? 8 : 7]);
        assert.equal(g.events.some(e => e.skill === '英雄'), seat !== 'pass');
        if (seat === 1) assert.match(g.events.find(e => e.skill === '英雄').text, /老鬼摸六張牌/);
    }
});

test('v110 傳譯 grants private 速譯 and the right to reject a swap, without theft or another transfer', () => {
    const { g, reader, next, swapper, observer, sender, send } = readerTable(110);
    reader.intel = [6, 7];
    observer.hand = [0, 1, 2];
    const original = g.playerSkills(next).slice();
    beginEffect(g, g.receiveIntel(reader, 8, sender));
    assert.equal(reader.alive, false);
    assert.match(g.prompt.text, /傳譯/);
    assert.deepEqual(g.prompt.options.map(o => o.key), ['1', '2', '3', '4', '5', '6', '7', 'pass']);
    assert.ok([1, 5].includes(Number(g.bot().key)));
    assert.equal(g.move(next.i, { key: '1' }), false);
    choose(g, reader, next.i);
    assert.deepEqual(g.view(observer.i).players[next.i].skills, [...original, '速譯']);
    assert.ok(!g.playerSkills(next).includes('傳譯'));
    assert.equal(g.hasSkill(g.assumedPlayer(next, next.role), '速譯'), true);
    assert.equal(g.quickDecryptHandValue(sender, next), 0);
    assert.equal(g.hasSkill(observer, '速譯'), false);
    assert.deepEqual(D.heroesForVersion(109).譯電員.skills, ['速譯']);
    send(3, next);
    assert.equal(g.view(next.i).transit.cardId, 3);
    assert.equal(g.view(observer.i).transit.cardId, null);
    choose(g, next, 'accept');
    choose(g, swapper, 'swap/56');
    assert.match(g.view(next.i).prompt, /速譯.*調包.*還要收下嗎/);
    assert.deepEqual(g.view(next.i).events.filter(e => e.skill === '速譯').map(e => e.card), [3, 56]);
    assert.equal(g.view(observer.i).transit.cardId, null);
    assert.ok(g.view(observer.i).events.filter(e => e.skill === '速譯').every(e => e.card == null));
    assert.deepEqual([next.hand, observer.hand], [[], [0, 1, 2]]);
    assert.equal(next.lastQuickTheftTurn, undefined);
    choose(g, next, 'reject');
    assert.deepEqual(sender.intel, [56]);
    beginEffect(g, g.handleDeath(next, sender, { directKill: true }));
    assert.equal(g.prompt, null);
    assert.equal(g.events.filter(e => e.skill === '傳譯').length, 1);
});

test('v110 傳譯 is optional after 擊殺 and follows the existing 真偽莫辨 death exception', () => {
    for (const random of [false, true]) {
        const { g, reader, sender } = readerTable(110);
        reader.intel = [6, 7];
        beginEffect(g, random ? g.receiveIntel(reader, 8, sender, { dealtRandomly: true }) :
            g.handleDeath(reader, sender, { directKill: true }));
        if (!random) choose(g, reader, 'pass');
        assert.equal(g.prompt, null);
        assert.ok(g.alivePlayers().every(q => !g.hasSkill(q, '速譯')));
    }
});

test('v110 愛情 requires three spaces on another seat, shares the burn and can be cancelled mid-selection', () => {
    const g = supportTable(110, '大美女', '老鬼', '六姐', '老槍', '老金', '譯電員', '刀鋒', '致命香水');
    const [beauty, ally, enemy, dead] = g.players;
    dead.alive = false;
    for (const q of g.alivePlayers().slice(1)) q.hand = [12, 13, 14, 15, 16, 17];
    beauty.hand = [0, 1, 2];
    beauty.intel = [D.roseMarkers[0][0]];
    const canGive = () => g.buildPlayOptions(beauty).some(o => o.key === 'skill/愛情/調度');
    assert.equal(canGive(), false);
    ally.hand.pop();
    beauty.hand.pop();
    assert.equal(canGive(), false);
    beauty.hand.push(2);
    assert.equal(canGive(), true);
    beginEffect(g, g.playLove(beauty, true));
    assert.deepEqual(g.prompt.options.map(o => o.key), [String(ally.i), 'cancel']);
    assert.equal(g.move(0, { key: String(enemy.i) }), false);
    assert.equal(g.move(0, { key: '0' }), false);
    choose(g, beauty, ally.i);
    choose(g, beauty, 2);
    assert.equal(g.move(0, { key: '2' }), false);
    choose(g, beauty, 1);
    choose(g, beauty, 'cancel');
    assert.deepEqual(beauty.hand, [0, 1, 2]);
    assert.equal(ally.hand.length, 5);
    assert.equal(g.canUseLove(beauty), true);
    assert.equal(g.events.some(e => e.skill === '愛情'), false);
    beginEffect(g, g.playLove(beauty));
    choose(g, beauty, beauty.i);
    assert.deepEqual(beauty.intel, []);
    assert.equal(canGive(), false);
});

test('v110 room 愛情 transfers exactly the selected three together, draws for the giver and replays mid-selection', t => {
    useOrdinaryRoomDeal(t);
    const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    const move = (seat, move) => {
        state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
    };
    ['大美女', '譯電員', '攝影師'].forEach((hero, seat) => move(seat, { hero }));
    const [hand, received] = [0, 1].map(i => state.views[i].players[i].hand);
    const gifts = [hand[2], hand[0], hand[3]];
    const draws = Match.replay(state.record).pile.slice(-3).reverse();
    const play = key => move(0, { key: String(key) });
    assert.ok(!state.views[0].options.some(o => o.key === 'skill/愛情/摸牌'));
    for (const cancel of [true, false]) {
        play('skill/愛情/調度');
        const [recipient, observer] = state.views.slice(1, 3);
        play(1);
        play(gifts[0]);
        play(gifts[1]);
        assert.deepEqual(state.views[1], recipient);
        assert.deepEqual(state.views[2], observer);
        assert.deepEqual(state.views[0].players[0].hand, hand);
        const pending = Match.replay(state.record);
        assert.deepEqual(pending.view(0).options, state.views[0].options);
        assert.equal(pending.move(0, { key: String(gifts[1]) }), false);
        if (cancel) play('cancel');
    }
    play(gifts[2]);
    const [mine, theirs, observer] = state.views;
    assert.deepEqual(mine.players[0].hand, [...hand.filter(id => !gifts.includes(id)), ...draws]);
    assert.deepEqual(theirs.players[1].hand, [...received, ...gifts]);
    // The burn stays available from v123, but nobody has black intel yet.
    assert.deepEqual([mine.players[0].usedLove, mine.players[0].usedLoveGift], [undefined, true]);
    assert.ok(!mine.options.some(o => o.skill === '愛情'));
    assert.equal(observer.players[0].hand, undefined);
    assert.equal(observer.players[1].hand, undefined);
    const gift = observer.events.find(e => e.skill === '愛情');
    assert.equal(gift.giftCount, 3);
    assert.equal(gift.card, undefined);
    assert.equal(observer.events.at(-1).kind, 'draw');
    assert.equal(observer.events.at(-1).seat, 0);
    assert.deepEqual(observer.publicSeatHistory[0].find(e => e.id === gift.id).handCount, hand.length - 3);
    assert.deepEqual(Match.replay(state.record).players[1].hand, theirs.players[1].hand);
});

test('v110 room 傳譯 lets the fallen player choose, updates the recipient’s public skills once and survives replay', t => {
    useOrdinaryRoomDeal(t);
    startRoomWithThirdBlack(t, 1);
    const table = startTable('fengsheng', ['human', 'human', 'human', 'bot', 'bot', 'bot', 'bot', 'bot']);
    let state = table.start();
    const move = (seat, move) => {
        state = table.command({ action: 'move', seat, decision: state.views[seat].decision, move });
    };
    ['職業殺手', '譯電員', '攝影師'].forEach((hero, seat) => move(seat, { hero }));
    assert.equal(state.views[1].players[1].alive, false);
    assert.match(state.views[1].prompt, /傳譯/);
    assert.equal(state.views[0].prompt, '');
    assert.deepEqual(state.views[2].options, []);
    move(1, { key: '2' });
    for (const v of state.views.slice(0, 3)) {
        const event = v.events.find(e => e.skill === '傳譯');
        assert.equal(event.target, 2);
        assert.deepEqual(v.players[2].skills, ['復寫', '速譯']);
        const history = v.publicSeatHistory[2];
        assert.ok(!history.findLast(e => e.id < event.id).skills?.includes('速譯'));
        assert.deepEqual(history.find(e => e.id === event.id).skills, v.players[2].skills);
    }
    assert.deepEqual(Match.replay(state.record).view(2).players, state.views[2].players);
});

function hiddenSwapTable({ version = 111, ready = false, hostile = true, jin = false, mine = false } = {}) {
    const g = supportTable(version, '六姐', '老槍', '老鬼', '情報處長', '刀鋒', jin ? '老金' : '大美女', '譯電員', '閃靈');
    const [me, ally, holder, rival, , sender] = g.players;
    const swapper = hostile ? ally : rival;
    g.turn = sender.i;
    if (ready) holder.intel = [3, 4];
    if (mine) me.intel = [0, 1];
    g.phase = '爭奪';
    me.hand = [26, 12];
    const tr = g.transit = { sender: sender.i, holder: holder.i, intended: holder.i, directTarget: holder.i,
        cardId: 51, delivery: '直達', dir: 1, knownTo: [swapper.i], visited: new Set(), faceUp: false,
        swappedBy: swapper.i, swapTarget: holder.i, previousColor: '黑' };
    const moves = () => g.responseOptions(me, [{ actor: holder, label: '收件' }], tr);
    const weights = () => g.hiddenColorWeights(me, sender, tr.delivery, null, holder);
    return { g, me, holder, sender, swapper, moves, weights, tr };
}

test('v111 prices the original swap address without peeking and passes both blind claims even on a personal third', () => {
    const old = hiddenSwapTable({ version: 110, mine: true });
    assert.equal(old.weights()[2], 6 / 14);
    assert.ok(old.moves().some(o => o.score > 0));
    const { g, me, holder, swapper, moves, weights, tr } = hiddenSwapTable({ mine: true });
    assert.ok(weights()[2] > 0.85 && weights()[2] < 1);
    const unseen = moves();
    assert.deepEqual(unseen.map(o => o.key.split('/')[0]), ['intercept', 'lure']);
    assert.ok(unseen.every(o => o.score < 0));
    for (const p of g.players) if (p !== me) {
        p.hand = new Proxy([66, 67], { get: (cards, key) => {
            assert.equal(key, 'length', 'only public hand counts');
            return cards.length;
        } });
    }
    for (const id of [46, 51, 56]) {
        tr.cardId = id;
        assert.deepEqual(moves(), unseen);
    }
    const prior = weights();
    tr.holder = me.i;
    delete tr.previousColor;
    assert.deepEqual(weights(), prior);
    assert.equal(tr.swapTarget, holder.i);
    // With no faction clues, swapping the actual hidden roles cannot affect this read.
    for (const c of g.publicClues) c.confirmed = null;
    g.policyRevision++;
    const unknown = weights();
    assert.ok(unknown[2] < prior[2] && unknown[2] > 6 / 14);
    [swapper.role, holder.role] = [holder.role, swapper.role];
    g.policyRevision++;
    assert.deepEqual(weights(), unknown);
});

test('v111 only spends on plausible rival winners, preserving Jin and visible same-color replacements', () => {
    const feed = hiddenSwapTable({ ready: true, hostile: false });
    assert.ok(feed.moves().every(o => o.score > 0));
    feed.tr.colorClues = [{ seat: feed.holder.i, byRole: [[1, 0, 1], [1, 0, 1], [1, 0, 1]] }];
    assert.ok(feed.moves().every(o => o.score < 0), 'the winning blue is excluded');
    const attack = hiddenSwapTable({ ready: true });
    assert.ok(attack.moves().every(o => o.score < 0), 'leave a teammate’s likely black in place');
    attack.tr.previousColor = '藍';
    attack.tr.knownTo.push(attack.me.i);
    assert.ok(attack.moves().every(o => o.score > 0), 'a seen winning blue still needs stopping');
    const jin = hiddenSwapTable({ jin: true, mine: true });
    assert.equal(jin.weights()[2], 6 / 14);
    assert.ok(jin.moves().some(o => o.score > 0));
});

test('v111 real swap records who the replacement was meant for and keeps its face private', () => {
    const { g, me, holder, swapper, tr, moves } = hiddenSwapTable({ mine: true });
    delete tr.swappedBy;
    delete tr.swapTarget;
    tr.cardId = 10;
    swapper.hand = [56];
    passOptionalSkills(g.swapIntel(swapper, 56, tr));
    assert.equal(tr.swapTarget, holder.i);
    assert.equal(g.transitColor(tr, swapper.i), '黑');
    assert.equal(g.transitColor(tr, me.i), null);
    assert.ok(moves().every(o => o.score < 0));
});

function receiptTable(hero, before, mine, ready, version = 111, delivery = '直達') {
    const g = supportTable(version, '老槍', '六姐', hero, '老鬼', '刀鋒', '情報處長', '大美女', '譯電員');
    const [mate, holder, sender] = g.players;
    g.turn = sender.i;
    holder.intel = [6, 7].slice(0, mine);
    sender.intel = [8, 9].slice(0, before);
    if (ready) mate.intel = [0, 1];
    const cardId = delivery === '文本' ? 16 : 10;
    const deck = D.cards.filter(c => c.id >= 12 && c.id !== cardId && c.name !== '退回' && c.name !== '調包').map(c => c.id);
    for (const p of g.players) p.hand = deck.splice(0, 3);
    g.pile = deck;
    g.phase = '傳遞';
    g.transit = { sender: sender.i, holder: holder.i, intended: holder.i, cardId, delivery, dir: 1,
        directTarget: delivery === '直達' ? holder.i : null, knownTo: [holder.i, sender.i],
        visited: new Set(), faceUp: delivery === '文本' };
    beginEffect(g, g.holderDecide(holder, sender));
    return { g, holder, sender };
}

function skillContest(hero, black, ready, cardId, version = 111) {
    const g = supportTable(version, '六姐', '老槍', hero, '情報處長', '刀鋒', '大美女', '譯電員', '老鬼');
    const [rival, , holder, ally, , sender] = g.players;
    g.turn = sender.i;
    holder.intel = [6, 7].slice(0, black);
    if (ready) holder.intel.push(3, 4);
    holder.hand = [66, 67];
    ally.hand = [26, 12, 47];
    rival.hand = [56, 46];
    g.phase = '爭奪';
    const tr = g.transit = { sender: sender.i, holder: holder.i, intended: holder.i, directTarget: holder.i, cardId,
        delivery: '直達', dir: 1, knownTo: [sender.i, ally.i, rival.i], visited: new Set(), faceUp: false };
    const moves = p => g.responseOptions(p, [{ actor: holder, label: '收件' }], tr);
    return { g, holder, ally, rival, tr, moves };
}
test('v111 refusing black leaves the sender exposed until their next live turn', () => {
    assert.equal(receiptTable('小馬哥', 0, 0, false, 110).g.bot().key, 'accept');
    for (const hero of ['小馬哥', '禮服蒙面人']) {
        const { g, sender } = receiptTable(hero, 0, 0, false);
        assert.equal(g.bot().key, 'reject');
        assert.equal(g.turnBurnDiscount(sender, 0, false), 1 / 8);
        g.players[3].alive = g.players[4].alive = false;
        assert.ok(Math.abs(g.turnBurnDiscount(sender, 0, false) - 1 / 6) < 1e-9);
        g.turn = sender.i - 1;
        assert.equal(g.turnBurnDiscount(sender, 0, false), 1);
        assert.equal(g.turnBurnDiscount(sender, 2, false), 0);
        assert.equal(g.turnBurnDiscount(sender, 0, true), 0);
        assert.equal(receiptTable(hero, 0, 0, true).g.bot().key, 'accept', 'deny a fresh defense against our collector');
        assert.equal(receiptTable(hero, 1, 1, true).g.bot().key, 'reject');
        assert.equal(receiptTable(hero, 2, 0, true).g.bot().key, 'reject', 'return a lethal third');
        assert.equal(receiptTable(hero, 0, 2, true).g.bot().key, 'reject', 'do not take our own third');
    }
    assert.equal(receiptTable('禮服蒙面人', 0, 1, true).g.bot().key, 'reject');
});

test('v111 the last recipient of open black text weighs the sender’s black count against a rival refill', () => {
    for (const hero of ['小馬哥', '禮服蒙面人']) {
        for (const [before, ready, action] of [[0, false, 'reject'], [0, true, 'accept'], [2, true, 'reject']]) {
            const { g, holder, sender } = receiptTable(hero, before, 0, ready, 111, '文本');
            assert.equal(g.transitColor(g.transit, holder.i), '黑');
            assert.equal(g.prompt.options.find(o => o.key === 'reject').nextRecipient, sender.i);
            assert.equal(g.bot().key, action);
        }
    }
});

test('v111 avoid funding rival receipt skills, but still stop a possible win and prefer a safe replacement', () => {
    for (const hero of ['小馬哥', '禮服蒙面人', '怪盜九九']) for (const black of [0, 1]) {
        for (const [ready, card] of [[false, 5], [true, 2]]) {
            const { moves, rival } = skillContest(hero, black, ready, card);
            assert.ok(moves(rival).find(o => o.card === 56).score < 0, 'no black against a non-winning receipt');
        }
        const { g, moves, rival, tr } = skillContest(hero, black, true, 5);
        const [poison, safe] = moves(rival);
        assert.ok(poison.score > 0 && safe.score > poison.score, hero);
        tr.knownTo = [tr.sender];
        const blind = moves(rival);
        tr.cardId = 8;
        assert.deepEqual(moves(rival), blind);
        assert.ok(g.canBlockWinningIntel(rival, tr));
    }
});

test('v111 leave useful black with teammates, but a third black can still justify an attack or a rescue', () => {
    for (const hero of ['小馬哥', '禮服蒙面人', '怪盜九九']) {
        for (const black of [0, 1]) {
            const { moves, ally } = skillContest(hero, black, true, 8);
            assert.ok(moves(ally).every(o => o.score < 0), hero);
        }
        const save = skillContest(hero, 2, false, 8);
        assert.ok(save.moves(save.ally).find(o => o.card === 26).score > 0);
        const kill = skillContest(hero, 2, false, 5);
        assert.ok(kill.moves(kill.rival).find(o => o.card === 56).score > 0);
    }
});

function handTable(hero, other = '閃靈') {
    const g = supportTable(118, hero, other, '刀鋒');
    g.players[0].hand = [0, 1, 2, 3, 4, 5, 6, 7];
    g.players[1].hand = [8, 9, 10, 11, 12, 13, 14, 15];
    g.pile = D.cards.slice(22, 44).map(c => c.id);
    return g;
}

test('v118 every seat may hold 24 during a turn, including cards stolen or given at eight', () => {
    const g = handTable('貝雷帽'), [beret, target] = g.players;
    assert.deepEqual([g.handLimit, g.endTurnHandLimit, D.handLimitForVersion(117)], [24, 8, 8]);
    target.intel = [46];
    beginEffect(g, g.stealRandomHand(beret, '妙手'));
    choose(g, beret, target.i);
    assert.equal(beret.hand.length, 9);
    beginEffect(g, g.takeTableIntel(beret));
    choose(g, beret, target.i);
    assert.equal(beret.hand.at(-1), 46);
    assert.deepEqual(target.intel, []);
    assert.equal(g.draw(beret, 13).length, 13);
    assert.ok(g.takeRandomHandCard(beret, target));
    assert.equal(beret.hand.length, 24);
    const before = target.hand.slice();
    assert.ok(!g.takeRandomHandCard(beret, target));
    assert.deepEqual(target.hand, before);
    assert.deepEqual(g.draw(beret, 4), []);
    assert.match(g.events.at(-1).text, /手牌已滿二十四張/);
    assert.equal(g.draw(target, 100).length, 24 - before.length);
    assert.equal(g.handSpace(target), 0);
});

test('v118 陰謀, 陽謀, 合謀, 拷問 and automatic 速譯 still take cards at eight', () => {
    for (const [hero, skill, count] of [['怪盜九九', '陰謀', 2], ['怪盜九九', '陽謀', 1], ['老槍', '合謀', 1],
        ['六姐', '拷問', 2], ['譯電員', '速譯', 1]]) {
        const g = handTable(hero), [actor, target] = g.players;
        if (skill === '拷問') {
            beginEffect(g, g.finishProbe(actor, target));
            choose(g, actor, 'yes');
        } else if (skill === '速譯') {
            const tr = { sender: 1, holder: 0, knownTo: [1], cardId: 51, faceUp: false };
            beginEffect(g, g.autoQuickDecrypt(actor, tr));
            assert.ok(tr.knownTo.includes(actor.i));
        } else {
            beginEffect(g, g.stealRandomHand(actor, skill, { count }));
            for (let i = 0; i < count; i++) choose(g, actor, target.i);
        }
        assert.equal(actor.hand.length, 8 + count, skill);
        assert.equal(target.hand.length, 8 - count, skill);
    }
});

test('v118 棄卒保帥, 英雄, 愛情 and 調度 can target eight, 悼亡 still stops at eight', () => {
    for (const [hero, skill] of [['老金', '棄卒保帥'], ['禮服蒙面人', '英雄'], ['大美女', '愛情'], ['情報處長', '調度']]) {
        const g = handTable(hero), [actor, target] = g.players;
        if (skill === '棄卒保帥') beginEffect(g, g.nameRefillTarget(actor, '截獲'));
        if (skill === '英雄') beginEffect(g, g.grantDraw(actor, skill));
        if (skill === '愛情') beginEffect(g, g.giveHandCards(actor, skill, 3));
        if (skill === '調度') {
            actor.hand.length = 6;
            beginEffect(g, g.runTurn(actor));
            assert.equal(actor.hand.length, 8);
            choose(g, actor, 'skill/調度');
        }
        choose(g, actor, target.i);
        if (skill === '愛情') for (const id of [2, 0, 1]) choose(g, actor, id);
        if (skill === '調度') choose(g, actor, 0);
        assert.equal(target.hand.length, skill === '愛情' ? 11 : skill === '調度' ? 9 : 14, skill);
        if (skill === '棄卒保帥') assert.equal(actor.hand.length, 11);
        if (skill === '愛情') assert.equal(actor.hand.length, 8);
    }
    const g = handTable('禮服蒙面人', '致命香水'), [mask, perfume, victim] = g.players;
    victim.alive = false;
    perfume.hand.length = 6;
    beginEffect(g, g.mourn(mask, victim));
    assert.ok(!g.prompt.options.some(o => o.target === mask.i));
    choose(g, mask, perfume.i);
    assert.equal(g.bot().key, 'pass');
    choose(g, perfume, 'discard/8');
    choose(g, perfume, 'pass');
    assert.equal(perfume.hand.length, 8);
    beginEffect(g, g.drawCards(perfume, 4));
    assert.equal(g.bot().key, 'pass');
    choose(g, perfume, 'pass');
    assert.equal(perfume.hand.length, 12);
});

test('v118 discard wraps around the table, only the active seat may go below eight, events hide faces', () => {
    const g = handTable('六姐');
    const [last, exactlyEight, , , , , first, second] = g.players;
    g.turn = first.i;
    first.hand = [18, 19, 20, 21, 22, 23, 24, 25, 26];
    second.hand = [27, 28, 29, 30, 31, 32, 33, 46, 51, 56];
    last.hand.push(52);
    beginEffect(g, g.endTurnDiscard(first, 2));
    assert.equal(g.move(first.i, { key: 'pass' }), false);
    choose(g, first, 'discard/18');
    choose(g, first, 'discard/19');
    choose(g, first, 'pass');
    for (const [p, id] of [[second, 27], [second, 28], [last, 52]]) {
        assert.equal(g.prompt.seat, p.i);
        assert.ok(g.prompt.options.every(o => o.mode === 'discard'));
        assert.equal(g.move(p.i, { key: 'pass' }), false);
        assert.equal(g.view(exactlyEight.i).options.length, 0);
        choose(g, p, 'discard/' + id);
    }
    assert.equal(g.prompt, null);
    assert.deepEqual([first, second, last, exactlyEight].map(p => p.hand.length), [7, 8, 8, 8]);
    const events = g.view(exactlyEight.i).events.filter(e => e.kind === 'discard');
    assert.deepEqual(events.map(e => e.seat), [6, 6, 7, 7, 0]);
    assert.ok(events.every(e => e.text.endsWith('棄置了 1 張手牌') && e.card == null && e.discarded == null));
});

test('v118 an off-turn discard can be rewound and replayed, v117 keeps its old discard window', () => {
    for (const version of [117, 118]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, 464, version, null);
        assert.ok(g.move(0, { hero: '情報處長' }));
        for (let step = 0; step < 150 && g.prompt; step++) {
            if (g.phase === '棄牌' && g.prompt.seat === 0 && (version === 117 || g.turn !== 0)) break;
            assert.ok(g.move(g.prompt.seat, g.bot()));
        }
        assert.equal(g.phase, '棄牌');
        assert.equal(g.prompt.seat, 0);
        assert.equal(g.prompt.options.some(o => o.key === 'pass'), version === 117);
        const before = g.view(0);
        const action = g.prompt.options.find(o => o.mode === 'discard');
        choose(g, g.players[0], action.key);
        const record = g.record();
        assert.deepEqual(Match.replay(record).view(0), g.view(0));
        assert.deepEqual(Match.replay({ ...record, actions: record.actions.slice(0, -1) }).view(0), before);
    }
});

test('v118 the soy-only display is private to one human and never enters BOT beliefs', () => {
    const seats = botSeats(8);
    seats[0].ai = seats[1].ai = false;
    const g = new Match(seats, 464, 118, null);
    assert.equal(g.move(1, { showSoyFaction: true }), false);
    assert.equal(g.move(0, { showSoyFaction: true, showAllFactions: true }), false);
    assert.ok(g.move(0, { showSoyFaction: true }));
    assert.ok(!g.view(0).showAllFactions);
    assert.equal(g.view(0).players.filter(p => p.role).length, 1);
    assert.ok(g.move(0, { hero: '老鬼' }));
    assert.ok(g.move(1, { showAllFactions: false }));
    assert.ok(g.move(1, { hero: '情報處長' }));
    const mine = g.view(0), other = g.view(1);
    const soy = g.players.filter(p => p.role === '打醬油').map(p => p.i);
    assert.equal(soy.length, 2);
    assert.deepEqual(mine.players.filter(p => p.role).map(p => p.i), [0, ...soy]);
    assert.deepEqual(other.players.filter(p => p.role).map(p => p.i), [1]);
    for (const p of g.players) {
        const prob = mine.rolePredictions.at(-1).probs[p.i];
        assert.equal(prob.打醬油, Number(soy.includes(p.i)));
        if (p.i !== 0) assert.equal(mine.players[p.i].hand, undefined);
    }
    const bot = g.players.find(p => p.ai && p.role !== '打醬油');
    assert.ok(soy.every(i => g.roleProbs(bot)[i].打醬油 < 1));
    const hidden = Match.replay({ ...g.record(), actions: g.actions.filter(a => !a.showSoyFaction) });
    assert.deepEqual(g.roleProbs(bot), hidden.roleProbs(hidden.players[bot.i]));
    assert.deepEqual(g.bot(), hidden.bot());
    assert.deepEqual(Match.replay(g.record()).view(0), mine);
    assert.equal(new Match(seats, 464, 117, null).move(0, { showSoyFaction: true }), false);
});

test('v118 deal three to everyone, then draw four each soy turn, with no stacking or hidden forecast', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const deal = new Match(seats, 464, 118, null);
    assert.ok(deal.move(0, { hero: '情報處長' }));
    assert.ok(deal.players.filter(q => q.i !== deal.turn).every(q => q.hand.length === 3));
    for (const hero of ['老鬼', '刀鋒', '致命香水']) for (const held of [0, 3]) {
        const g = supportTable(118, '老槍', '小馬哥', '六姐', '閃靈', hero, '大美女', '禮服蒙面人', '譯電員');
        const p = g.players[4];
        p.hand = [0, 1, 2].slice(0, held);
        g.pile = [3, 4, 5, 6, 7, 8];
        if (hero === '致命香水') p.perfumeInterferences = 1;
        assert.equal(g.publicDrawCount(p), hero === '致命香水' ? 3 : (held ? 2 : 3) + Number(hero === '刀鋒'));
        beginEffect(g, g.runTurn(p));
        if (hero === '致命香水' && held) choose(g, p, 'pass');
        assert.equal(p.hand.length, held + 4, hero);
        assert.equal(g.events.find(e => e.kind === 'draw').count, 4);
        assert.ok(!g.events.some(e => e.skill === '精明'));
    }
    for (const version of [117, 118]) {
        const g = supportTable(version, '老鬼', '刀鋒', '六姐', '閃靈', '大美女', '致命香水');
        assert.equal(g.drawPhaseCount(g.players[0], 3), 2);
        assert.equal(g.drawPhaseCount(g.players[1], 3), 3);
        assert.equal(g.drawPhaseCount(g.players[4], 3), version === 117 ? 3 : 4);
    }
});

function responseTable(overrides = {}) {
    const g = supportTable(118, '小馬哥', '老槍', '情報處長', '閃靈', '大美女', '六姐', '致命香水', '刀鋒');
    g.phase = '爭奪';
    g.transit = { sender: 1, holder: 0, intended: 0, directTarget: 0, cardId: 6, faceUp: false,
        delivery: '直達', dir: 1, knownTo: [1], forced: false, visited: new Set(), ...overrides };
    return g;
}

function responsePick(g, p = g.players[2]) {
    const root = { actor: g.players[g.transit.holder], label: '收件' };
    const options = g.responseOptions(p, [root], g.transit);
    g.prompt = { seat: p.i, options: [...options, { key: 'pass', score: 0 }] };
    return g.bot().key;
}

test('v118 (a) no red gift on a return to Ma, including when a two-black Flash can save herself', () => {
    const g = responseTable({ sender: 0, intended: 3, directTarget: 3, previousHolder: 3, forced: true, knownTo: [0] });
    const [ma, , chief, flash] = g.players;
    ma.intel = [0];
    chief.hand = [46];
    flash.intel = [8, 9];
    flash.sniperUsesLeft = 1;
    assert.equal(responsePick(g), 'pass');
    g.players[2].alive = g.players[6].alive = false;
    assert.equal(g.heroicFinishChance(flash, ma, ma.role), 0);
    flash.sniperUsesLeft = 0;
    assert.equal(g.heroicFinishChance(flash, ma, ma.role), 1);
    flash.hand = [46];
    g.transit.faceUp = true;
    assert.equal(responsePick(g, flash), 'swap/46');
    ma.intel.push(1);
    assert.equal(responsePick(g, flash), 'pass');
});

test('v118 (b) infer a possible follow-up from hand sizes alone, protect a useful black and skip speculative grabs', () => {
    const g = responseTable();
    const [ma, , chief, flash, , , perfume] = g.players;
    chief.hand = [26, 12];
    flash.hand = [17];
    perfume.hand = [18];
    assert.ok(g.contestColors(chief, g.transit)[2] > 0.4);
    assert.equal(g.followUpChance(chief, g.transit, '藍'), 0);
    assert.equal(responsePick(g), 'pass');
    const weak = g.prompt.options.map(o => o.score);
    g.transit.cardId = 1;
    flash.hand = [51];
    perfume.hand = [56];
    assert.equal(responsePick(g), 'pass');
    assert.deepEqual(g.prompt.options.map(o => o.score), weak);
    flash.hand = [51, 2, 3, 4, 5, 6, 7, 8];
    perfume.hand = [56, 9, 10, 11, 13, 14, 15, 16];
    assert.ok(g.followUpChance(chief, g.transit, '藍') > 0.5);
    assert.equal(responsePick(g), 'lure/12/0');
    assert.ok(g.prompt.options[0].score > weak[0]);
    const many = g.prompt.options.map(o => o.score);
    flash.hand[0] = 19;
    perfume.hand[0] = 20;
    assert.equal(responsePick(g), 'lure/12/0');
    assert.deepEqual(g.prompt.options.map(o => o.score), many);
    g.transit.swappedBy = ma.i;
    assert.equal(g.followUpChance(chief, g.transit, '藍'), 0);
});

test('v118 (c) an allied intercept opens a swap, with off-color fallback only against likely black', () => {
    const g = responseTable();
    const [ma, , chief, flash] = g.players;
    chief.hand = [46, 51, 56];
    assert.equal(responsePick(g), 'pass');
    beginEffect(g, g.settleResponse({ actor: flash, label: '截獲', effect: '接手' }, [{ actor: ma, label: '收件' }], g.transit));
    assert.equal(responsePick(g), 'swap/51');
    chief.hand = [46];
    g.transit.faceUp = true;
    assert.equal(responsePick(g), 'swap/46');
    g.transit.cardId = 3;
    assert.equal(responsePick(g), 'pass');
    g.transit.cardId = 6;
    chief.hand = [51];
    g.transit.holder = chief.i;
    assert.equal(responsePick(g), 'swap/51');
    g.transit.holder = flash.i;
    flash.hero = '禮服蒙面人';
    assert.equal(responsePick(g), 'pass');
    flash.intel = [8, 9];
    assert.equal(responsePick(g), 'swap/51');
});

test('v118 (d) follow an allied lure with black, hold it against black skills unless preventing a win', () => {
    const g = responseTable();
    const [ma, gun, chief, flash] = g.players;
    chief.hand = [56];
    const lure = { actor: flash, label: '調虎離山', target: ma, nextRecipient: gun.i, effect: '傳給老槍' };
    beginEffect(g, g.settleResponse(lure, [{ actor: ma, label: '收件' }], g.transit));
    assert.equal(g.transit.luredBy, flash.i);
    g.transit.holder = g.transit.nextRecipient;
    assert.equal(responsePick(g), 'swap/56');
    const initial = g.prompt.options[0].score;
    gun.intel = [8, 9];
    assert.equal(responsePick(g), 'swap/56');
    assert.ok(g.prompt.options[0].score > initial);
    g.transit.holder = ma.i;
    g.transit.faceUp = true;
    g.transit.cardId = 0;
    assert.equal(responsePick(g), 'pass');
    ma.intel = [1, 2];
    assert.equal(responsePick(g), 'swap/56');
});

test('v118 (e) account for the listener in 試探 scores, prefer recasting and avoid gambling a close race', () => {
    const g = responseTable(), [ma, gun, chief, , , sister] = g.players;
    g.transit = null;
    g.phase = '佈局';
    ma.hand = [63, 1, 2, 11, 12];
    const probe = () => g.probeTargetScore(ma, gun, D.probeKinds.redDraw);
    const hostile = probe();
    const plays = g.buildPlayOptions(ma);
    assert.ok(plays.find(o => o.key === 'recast/63').score > plays.find(o => o.key === 'use/試探/63').score);
    chief.hero = '老鬼';
    const neutral = probe();
    assert.ok(hostile < neutral);
    sister.hero = '情報處長';
    const friendly = probe();
    assert.ok(friendly > neutral);
    const uncertain = responseTable();
    uncertain.transit = null;
    uncertain.phase = '佈局';
    uncertain.players[0].hand = ma.hand.slice();
    uncertain.publicClues[chief.i].confirmed = uncertain.publicClues[sister.i].confirmed = null;
    const [sender, target] = uncertain.players;
    assert.equal(uncertain.roleProbs(sender)[chief.i].軍情處, 0.5);
    assert.equal(uncertain.probeTargetScore(sender, target, D.probeKinds.redDraw), (hostile + friendly) / 2);
    sister.hero = '六姐';
    chief.hero = '情報處長';
    const mass = () => g.zhenweiScore(ma, g.players.slice(1), 5, 0);
    const normal = mass();
    chief.intel = [3];
    assert.ok(mass() < normal);
    gun.intel = [0, 1];
    assert.equal(mass(), -Infinity);
});

test('v118 discount temporary surplus, keep faction and black swaps when discarding', () => {
    const contest = responseTable();
    contest.players[2].hand = [46, 47, 48, 49, 51, 52, 53, 54, 56, 57, 58, 59];
    assert.equal(responsePick(contest), 'pass');
    const g = handTable('六姐'), [p, q] = g.players;
    assert.equal(g.handGain(p, 2, 6), 2);
    assert.ok(g.handGain(p, 2) > 0 && g.handGain(p, 2) < 2);
    assert.ok(g.handGain(q, 2) < g.handGain(p, 2));
    const value = g.theftValue(p, q, 2, 5);
    p.hand.length = 6;
    assert.ok(g.theftValue(p, q, 2, 5) > value);
    p.hand = [46, 51, 56, 18, 19, 20, 21, 22, 23, 24, 25];
    beginEffect(g, g.endTurnDiscard(p, 2));
    while (p.hand.length > 8) choose(g, p, g.bot().key);
    assert.ok(p.hand.includes(46) && p.hand.includes(56));
});

test('v119 faction BOTs require 80% enemy plus independent for both the second and third black', () => {
    for (const red of [true, false]) for (const lethal of [false, true]) {
        for (const [ally, rival, expected] of [[0.2001, 0.55, 'pass'], [0.20, 0.55, 'skill/擊殺'],
            [0.1, 0.9, 'skill/擊殺'], [0.1, 0.05, 'pass']]) {
            const pair = red ? ['職業殺手', '六姐'] : ['六姐', '職業殺手'];
            const g = balanceTable(119, '老鬼', ...pair, '老槍');
            const killer = g.players[red ? 1 : 2], target = g.players[3];
            uncertainSeat(g, killer, target, red ? ally : rival, red ? rival : ally);
            if (lethal) target.intel = [7];
            beginEffect(g, g.receiveIntel(target, 6));
            assert.equal(g.prompt.seat, killer.i);
            assert.equal(g.bot().key, expected, JSON.stringify({ red, lethal, ally, rival }));
        }
    }
});

test('v119 skips five blind BOT placements after 真偽莫辨, v118 retains its choices', () => {
    for (const version of [118, 119]) {
        const g = supportTable(version, '老鬼', '職業殺手', '六姐', '刀鋒', '譯電員', '大美女', '致命香水', '老槍');
        const killer = g.players[1];
        for (const clue of g.publicClues) clue.confirmed = null;
        dealZhenwei(g, [6, 7, 8, 9, 10, 11, 0, 3]);
        for (let i = 0; i < 6; i++) {
            assert.equal(g.prompt.seat, killer.i);
            choose(g, killer, g.bot().key);
        }
        assert.equal(g.prompt, null);
        assert.equal(g.events.filter(e => e.skill === '擊殺').length, version === 118 ? 5 : 0);
    }
});

test('v119 keeps manual 擊殺 legal and still restricts an independent killer to confirmed independents', () => {
    const g = balanceTable(119, '職業殺手', '老槍');
    const [human, ally] = g.players;
    beginEffect(g, g.receiveIntel(ally, 6));
    choose(g, human, 'skill/擊殺');
    assert.equal(g.intelCount(ally, '黑'), 2);
    const h = balanceTable(119, '老槍', '六姐', '刀鋒', '老金', '職業殺手', '情報處長', '譯電員', '貝雷帽');
    beginEffect(h, h.receiveIntel(h.players[2], 6));
    assert.equal(h.prompt, null);
    beginEffect(h, h.receiveIntel(h.players[7], 7));
    assert.equal(h.prompt.seat, 4);
    choose(h, h.players[4], 'skill/擊殺');
    assert.equal(h.intelCount(h.players[7], '黑'), 2);
});

test('v120 changes only the independent turn draw to a flat three, even empty or with 精明 or 調香', () => {
    const seats = botSeats(8);
    seats[0].ai = false;
    const deal = new Match(seats, 464, 120, null);
    assert.ok(deal.move(0, { hero: '情報處長' }));
    assert.ok(deal.players.filter(p => p.i !== deal.turn).every(p => p.hand.length === 3));
    for (const hero of ['老鬼', '刀鋒', '致命香水']) for (const held of [0, 3]) {
        const g = supportTable(120, '老槍', '小馬哥', '六姐', '閃靈', hero, '大美女', '禮服蒙面人', '譯電員');
        const p = g.players[4];
        p.hand = [0, 1, 2].slice(0, held);
        g.pile = [3, 4, 5, 6, 7, 8];
        assert.equal(g.drawPhaseCount(g.players[0], 3), 2);
        assert.equal(g.drawPhaseCount(g.players[5], 3), 3);
        assert.equal(g.publicDrawCount(p), hero === '致命香水' ? 4 : (held ? 2 : 3) + Number(hero === '刀鋒'));
        beginEffect(g, g.runTurn(p));
        if (hero === '致命香水' && held) choose(g, p, 'pass');
        assert.equal(p.hand.length, held + 3, hero);
        assert.equal(g.events.find(e => e.kind === 'draw').count, 3);
        assert.ok(!g.events.some(e => e.skill === '精明'));
    }
});

test('v120 compares individual best, team own color, then all true intel, counting fallen teammates', () => {
    function settle(hands) {
        const g = balanceTable(120, '線報員', '偽造師');
        g.roundNo = 6;
        g.players[0].alive = false;
        g.players[4].intel = [18, 19, 20, 21, 22, 23];
        for (const [i, intel] of Object.entries(hands)) g.players[i].intel = intel;
        beginEffect(g, g.run());
        assert.ok(g.events.at(-1).roundLimit);
        assert.equal(g.roundNo, 6);
        return g;
    }
    // The fallen red player's two beat three blue singles.
    const best = settle({ 0: [0, 1], 2: [3], 3: [4], 6: [5] });
    assert.equal(best.winner, '潛伏戰線');
    assert.match(best.winReason, /個人最高己方色 2 比 1/);
    assert.doesNotMatch(best.winReason, /全隊/);
    // Red's extra blue intel cannot outweigh blue's own-color lead.
    const team = settle({ 0: [0, 1, 14, 15], 2: [3, 4], 6: [5] });
    assert.equal(team.winner, '軍情處');
    assert.match(team.winReason, /全隊己方色 2 比 3/);
    // Neither 線報員's other color nor 偽造師's black counts as a red card.
    const total = settle({ 0: [0, 5], 1: [1, 6], 2: [3], 3: [4] });
    assert.equal(total.winner, '潛伏戰線');
    assert.match(total.winReason, /個人最高己方色 1 比 1.*全隊己方色 2 比 2.*全隊紅藍合計 3 比 2/);
    const tie = settle({ 0: [0, 5], 1: [1, 6], 2: [3, 2], 3: [4] });
    assert.equal(tie.winner, '平手');
    assert.match(tie.winReason, /三項相同，平手/);
});

test('v120 finishes the last live turn and all discards before crossing the original first seat', () => {
    const g = balanceTable(120);
    g.roundNo = 5;
    g.turn = 3;
    g.players[3].alive = g.players[2].alive = false;
    const turns = [];
    g.runTurn = function* (p) {
        this.turn = p.i;
        turns.push([this.roundNo, p.i]);
        if (p.i === 1) {
            p.hand = [9];
            this.players[0].hand = [0, 1, 2, 3, 4, 5, 6, 7, 8];
            yield* this.endTurnDiscard(p, 2);
        }
    };
    beginEffect(g, g.run());
    assert.deepEqual(turns, [4, 5, 6, 7, 0, 1].map(i => [6, i]));
    assert.equal(g.prompt.seat, 1);
    choose(g, g.players[1], 'pass');
    assert.ok(!g.winner);
    assert.equal(g.prompt.seat, 0);
    choose(g, g.players[0], 'discard/8');
    assert.equal(g.players[0].hand.length, 8);
    assert.equal(g.winner, '平手');
    assert.equal(g.prompt, null);
    assert.deepEqual(g.events.slice(-2).map(e => e.kind), ['discard', 'victory']);
});

test('a normal win on the very last turn of round six still wins immediately', () => {
    const g = balanceTable(120);
    g.roundNo = 5;
    g.runTurn = function* (p) {
        if (p.i === 7) {
            this.players[2].intel = [3, 4, 5];
            this.checkVictory();
        }
    };
    beginEffect(g, g.run());
    assert.equal(g.winner, '軍情處');
    assert.equal(g.events.at(-1).seat, 2);
    assert.equal(g.events.some(e => e.roundLimit), false);
});

test('v120 forced discards cannot loop by opening and cancelling 合謀 instead of discarding', () => {
    const g = new Match(botSeats(8), 2, 120, null);
    while (!g.winner && g.prompt && g.actions.length < 1000) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.equal(g.winner, '軍情處');
    assert.ok(g.events.at(-1).roundLimit);
    assert.ok(g.players.every(p => p.hand.length <= 8));
});

test('v120 draws finish the game and replay, while v119 can still play beyond six rounds', () => {
    for (const [version, seed, result] of [[120, 133, '平手'], [119, 7, '軍情處']]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, seed, version, null);
        assert.ok(g.move(0, { hero: '老鬼' }));
        while (!g.winner && g.prompt && g.actions.length < 1500) assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.equal(g.winner, result);
        assert.equal(g.roundNo, version === 120 ? 6 : 11);
        assert.ok(g.view(0).over);
        assert.ok(g.view(0).players.every(p => p.role));
        const record = g.record();
        assert.ok(record.finished);
        assert.deepEqual(Match.replay(record).record(), record);
        const before = Match.replay({ ...record, actions: record.actions.slice(0, -1) });
        assert.ok(before.prompt && !before.winner);
        const last = record.actions.at(-1);
        assert.ok(before.move(last.seat, last));
        assert.equal(before.winner, result);
    }
});

test('v120 draws are completed games and never count as blue wins in opening pools', () => {
    assert.equal(openingBand({ redWins: 43, draws: 4, games: 100 }), 55);
    assert.equal(openingBand({ redWins: 53, draws: 4, games: 100 }), 55);
    assert.equal(openingBand({ redWins: 40, draws: 5, games: 100 }), null);
    assert.equal(openingBand({ redWins: 55, draws: 5, games: 100 }), null);
    assert.equal(openingBand({ redWins: 48, draws: 4, games: 100 }), 50);
    assert.equal(openingBand({ redWins: 0, draws: 100, games: 100 }), null);
    assert.equal(openingBand({ redWins: 50, draws: 51, games: 100 }), null);
    assert.equal(openingBand({ redWins: 50, draws: -1, games: 100 }), null);
});

function endgameTable(version = 121, hero = '情報處長', round = 6) {
    const g = supportTable(version, ...new Set([hero, '六姐', '老金', '譯電員', '禮服蒙面人', '刀鋒', '老鬼', '職業殺手', '致命香水']));
    for (const p of g.players) p.ai = true;
    g.firstSeat = 1;
    g.roundNo = round;
    g.turnNo = round * 8;
    g.pile = [66, 21, 24, 17, 19, 62, 36, 22, 18, 39, 29, 25];
    return g;
}

function endgameDirect(g, sender, holder, cardId, visible = true) {
    g.turn = sender;
    g.firstSeat = (sender + 1) % 8;
    g.phase = '爭奪';
    g.transit = { sender, holder, intended: holder, directTarget: holder, cardId, faceUp: visible, delivery: '直達',
        dir: 1, knownTo: [sender], forced: false, visited: new Set() };
}

test('v121 counts down only live turns from the original first seat, with no early or independent score bonus', () => {
    const swings = [];
    for (const round of [4, 5, 6]) {
        const g = endgameTable(121, '老鬼', round);
        const [p, friend, , , soy] = g.players;
        g.firstSeat = 0;
        swings.push(g.roundScoreChange(p, friend, '紅'));
        assert.equal(g.roundScoreChange(soy, p, '藍'), 0);
        assert.equal(g.roundScoreChange(p, soy, '紅'), 0);
        assert.equal(g.roundScoreChange(p, friend, '黑'), 0);
    }
    assert.ok(swings[0] === 0 && swings[1] > 0 && swings[2] > swings[1]);
    const g = endgameTable();
    g.firstSeat = 2;
    assert.ok(g.endgameWeight(g.players[0]) < 1);
    g.players[1].alive = g.players[2].alive = false;
    assert.equal(g.endgameWeight(g.players[0]), 1);
});

test('v121 scores the first differing tier, including dead seats and the other color, from either camp', () => {
    const g = endgameTable(), [red, friend, blue, other] = g.players;
    friend.intel = [0];
    blue.intel = [3];
    other.intel = [4, 1, 2];
    other.alive = false;
    // A second on the same red seat wins outright. Spreading it only ties
    // the second comparison, and the fallen blue player's reds still count.
    assert.ok(g.roundScoreChange(red, friend, '紅') > 0);
    assert.ok(g.roundScoreChange(blue, friend, '紅') < 0);
    assert.equal(g.roundScoreChange(red, red, '紅'), 0);
    assert.equal(g.roundScoreChange(red, red, '藍'), 0);
    const h = endgameTable();
    h.players[1].intel = [0];
    h.players[2].intel = [3, 1];
    assert.ok(h.roundScoreChange(h.players[0], h.players[0], '紅') > h.roundScoreChange(h.players[0], h.players[0], '藍'));
    assert.ok(h.roundScoreChange(h.players[0], h.players[0], '藍') > 0);
});

test('v121 the last send and receipt can prefer an off-color true intel over black or a return to an independent', () => {
    for (const v of [120, 121]) {
        const g = endgameTable(v, '刀鋒'), [p, , enemy] = g.players;
        p.hand = [3, 6];
        enemy.intel = [1];
        g.prompt = { seat: 0, options: g.buildPlayOptions(p) };
        assert.equal(g.bot().key, v === 121 ? 'send/3' : 'send/6');
        const h = endgameTable(v);
        endgameDirect(h, 4, 0, 3);
        beginEffect(h, h.holderDecide(h.players[0], h.players[4]));
        assert.equal(h.bot().key, v === 121 ? 'accept' : 'reject');
    }
});

test('v121 uses swaps, intercepts and lures for a score swing and leaves an already winning delivery alone', () => {
    for (const v of [120, 121]) {
        const g = endgameTable(v), [p, a, b] = g.players;
        a.intel = [0];
        b.intel = [4, 1];
        p.hand = [46];
        endgameDirect(g, 3, 1, 3);
        assert.equal(responsePick(g, p), v === 121 ? 'swap/46' : 'pass');
        const h = endgameTable(v);
        endgameDirect(h, 1, 2, 1);
        for (const [id, move] of [[12, 'lure/12/2'], [26, 'intercept/26'], [56, 'swap/56']]) {
            h.players[0].hand = [id];
            assert.equal(responsePick(h, h.players[0]), v === 121 ? move : 'pass');
        }
        const k = endgameTable(v);
        endgameDirect(k, 3, 1, 1);
        k.players[0].hand = [56, 26];
        k.players[1].intel = [0, 2];
        assert.equal(responsePick(k, k.players[0]), 'pass');
    }
});

test('v121 can concentrate a known color after an allied intercept only if that changes the comparison', () => {
    for (const v of [120, 121]) {
        const g = endgameTable(v), [p, , b, other] = g.players;
        p.intel = [0];
        b.intel = [3];
        other.intel = [4, 12, 13];
        p.hand = [26];
        endgameDirect(g, 3, 1, 1);
        g.transit.intercepted = true;
        g.transit.interferenceSeats = [1];
        assert.equal(responsePick(g, p), v === 121 ? 'intercept/26' : 'pass');
    }
});

test('v121 takes the immediate third on a swap and never trades it for an end-of-round lead', () => {
    for (const holder of [0, 1]) {
        const g = endgameTable();
        g.players[holder].intel = [0, 2];
        g.players[2].intel = [3, 4];
        g.players[0].hand = [46, 56];
        endgameDirect(g, 3, holder, 6);
        assert.equal(responsePick(g, g.players[0]), 'swap/46');
        g.transit.cardId = 1;
        assert.equal(responsePick(g, g.players[0]), 'pass');
    }
});

test('v121 貝雷帽, 閃靈 and 老鬼 can swing a tied third comparison without creating a three-card win', () => {
    for (const v of [120, 121]) {
        const s = endgameTable(v, '閃靈'), [flash, , rival] = s.players;
        rival.intel = [0];
        const receipt = { recipient: rival, card: s.cards[0] };
        for (const pending of [undefined, receipt]) assert.equal(s.sniperOption(flash, pending).score > 0, v === 121);
        const t = endgameTable(v, '貝雷帽');
        t.players[2].intel = [0];
        assert.equal(t.tableIntelTheftValue(t.players[0], t.players[2], '紅') > 0, v === 121);
        const g = endgameTable(v, '老鬼'), [ghost, , blue] = g.players;
        blue.intel = [0];
        ghost.hand = [3, 4, 5];
        g.prompt = { seat: 0, options: g.buildPlayOptions(ghost) };
        assert.equal(g.bot().key === 'skill/鬼手', v === 121);
    }
});

test('v121 compares joint possibilities without learning a hidden faction, card or hand', () => {
    const evaluate = flip => {
        const g = endgameTable(), [p, a, b] = g.players;
        g.publicClues[1].confirmed = g.publicClues[2].confirmed = null;
        if (flip) [a.role, b.role] = [b.role, a.role];
        a.hand = flip ? [51, 52] : [6, 7];
        p.hand = [26, 56];
        endgameDirect(g, 3, 1, flip ? 5 : 0, false);
        const change = role => g.roundScoreChange(p, a, '紅', 1, role);
        assert.equal(change(), 0);
        assert.ok(change('潛伏戰線') > 0 && change('軍情處') < 0);
        const pick = responsePick(g, p);
        return [pick, g.prompt.options.map(o => o.score)];
    };
    assert.deepEqual(evaluate(false), evaluate(true));
});

test('v121 真偽莫辨 compares joint color draws without consuming or reading the pile', () => {
    const g = endgameTable(), [p, ally, enemy] = g.players;
    ally.intel = [0];
    enemy.intel = [3];
    const before = g.players.map(q => q.intel.slice()), rng = g.rng;
    const red = Array(8).fill({ color: '紅' }), blue = Array(8).fill({ color: '藍' });
    assert.ok(g.zhenweiRoundValue(p, red) > 0);
    assert.ok(g.zhenweiRoundValue(p, blue) < 0);
    const mixed = red.slice(0, 4).concat(blue.slice(0, 4));
    const value = g.zhenweiRoundValue(p, mixed);
    g.pile.reverse();
    assert.equal(g.zhenweiRoundValue(p, mixed), value);
    assert.deepEqual(g.players.map(q => q.intel), before);
    assert.equal(g.rng, rng);
});

test('v121 records and replays a full sixth round with the same private decisions and public result', () => {
    const seats = botSeats(8);
    const { seed, opening } = require('./fengsheng-benchmark.cjs').trial(100);
    const g = new Match(seats, seed, 121, opening);
    while (g.prompt && !g.winner && g.actions.length < 2000) assert.ok(g.move(g.prompt.seat, g.bot()));
    assert.ok(g.winner);
    assert.equal(g.roundNo, 6);
    assert.deepEqual(Match.replay(g.record()).events, g.events);
});

test('v122 ranks personal best, fewer deaths, then total own color, counting fallen players and excluding independents', () => {
    function settle(intel, dead, version = 122) {
        const g = endgameTable(version);
        for (const [i, cards] of Object.entries(intel)) g.players[i].intel = cards;
        for (const i of dead) g.players[i].alive = false;
        beginEffect(g, g.run());
        assert.equal(g.events.at(-1).roundLimit, true);
        return g;
    }
    // Even a fallen teammate's pair beats three singles and a healthier lineup.
    const best = settle({ 0: [0, 1], 2: [3], 3: [4], 6: [5] }, [0]);
    assert.equal(best.winner, '潛伏戰線');
    assert.doesNotMatch(best.winReason, /陣亡人數/);

    const hands = { 0: [0], 1: [1], 2: [3], 5: [2] };
    const fewerDeaths = settle(hands, [5]);
    assert.equal(fewerDeaths.winner, '軍情處');
    assert.match(fewerDeaths.winReason, /個人最高己方色 1 比 1.*陣亡人數（少者勝） 1 比 0/);
    assert.doesNotMatch(fewerDeaths.winReason, /全隊己方色/);
    assert.equal(settle(hands, [5], 121).winner, '潛伏戰線');
    assert.equal(settle({ 0: [0], 2: [3], 3: [4] }, [6]).winner, '潛伏戰線');

    const totals = settle({ 0: [0], 1: [1], 2: [3, 12, 13] }, [1, 3, 4]);
    assert.equal(totals.winner, '潛伏戰線');
    assert.match(totals.winReason, /陣亡人數（少者勝） 1 比 1.*全隊己方色 2 比 1/);
    const tie = settle({ 0: [0, 4, 5], 2: [3, 6, 7], 4: [1, 2, 12] }, [4, 7]);
    assert.equal(tie.winner, '平手');
    assert.match(tie.winReason, /陣亡人數（少者勝） 0 比 0.*全隊己方色 1 比 1.*平手/);
    assert.doesNotMatch(tie.winReason, /紅藍合計/);
});

test('v122 predicts a second-tier swing only for a lethal black, including rescue and 真偽莫辨', () => {
    for (const v of [121, 122]) {
        const g = endgameTable(v, '閃靈');
        const [flash, ally, enemy, another, soy] = g.players;
        ally.intel = [6, 7];
        enemy.intel = [8, 9];
        another.intel = [10];
        soy.intel = [16, 17];
        flash.intel = [24, 25];
        assert.equal(g.roundScoreChange(flash, enemy, '黑') > 0, v === 122);
        assert.equal(g.roundScoreChange(flash, ally, '黑') < 0, v === 122);
        assert.equal(g.roundScoreChange(flash, another, '黑'), 0);
        assert.equal(g.roundScoreChange(flash, soy, '黑'), 0);
        assert.equal(g.roundScoreChange(flash, flash, '黑'), 0);
        assert.equal(g.roundScoreChange(flash, flash, '藍') > 0, v === 121);
        assert.equal(g.blackReceiptValue(flash, enemy, flash) > 200, v === 122);
        assert.equal(g.sniperRescueValue(flash, ally) > 200, v === 122);
        const z = endgameTable(v);
        z.players[2].intel = [6, 7];
        assert.equal(z.zhenweiRoundValue(z.players[0], Array(8).fill({ color: '黑' })) > 0, v === 122);
    }
});

test('v122 a weaker personal maximum cannot be offset by a kill or a larger team total', () => {
    const g = endgameTable(122);
    const [red, ally, blue, other] = g.players;
    red.intel = [0];
    ally.intel = [1];
    blue.intel = [3, 4];
    other.intel = [6, 7];
    assert.equal(g.roundScoreChange(red, other, '黑'), 0);
    assert.equal(g.roundScoreChange(red, g.players[5], '紅'), 0);
    assert.ok(g.roundScoreChange(red, ally, '紅') > 0);
});

test('v122 sixth-round replays preserve the deciding tier and positive death totals', () => {
    for (const [seed, winner, text] of [
        [5, '軍情處', /陣亡人數（少者勝） 2 比 1。軍情處/],
        [7, '軍情處', /陣亡人數（少者勝） 1 比 1，全隊己方色 3 比 4/],
        [133, '平手', /全隊己方色 3 比 3。三項相同/]
    ]) {
        const seats = botSeats(8);
        seats[0].ai = false;
        const g = new Match(seats, seed, 122, null);
        assert.ok(g.move(0, { hero: '老鬼' }));
        while (g.prompt && !g.winner && g.actions.length < 2000) assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.equal(g.winner, winner);
        assert.match(g.winReason, text);
        const record = g.record();
        const before = Match.replay({ ...record, actions: record.actions.slice(0, -1) });
        assert.ok(!before.winner && before.prompt);
        const last = record.actions.at(-1);
        assert.ok(before.move(last.seat, last));
        assert.deepEqual(before.record(), record);
    }
});

// v123: one independent goal, 血染玫瑰 on an energy counter and larger counts for the weaker heroes.
test('v123 gives every independent the same goal of five red and blue intel, in any split', () => {
    for (const hero of Object.keys(D.heroesForVersion(123)).filter(name =>
        D.canDraftHero(D.heroes[name], { ai: true, role: '打醬油' }, 123))) {
        assert.equal(D.missionForHero(hero, 123), '面前紅、藍情報合計至少 5 張。');
        for (const [ids, met] of [[[0, 1, 2, 3], false], [[0, 1, 2, 3, 6], false], [[0, 1, 2, 3, 4], true],
            [[3, 4, 5, 0, 1], true], [[0, 1, 2, 3, 4, 6, 7], true]]) {
            const g = missionTable(hero, 123), p = g.players[4];
            p.intel = ids;
            assert.equal(g.bystanderMissionMet(p), met, hero + ' ' + ids);
            g.checkVictory();
            assert.equal(g.completedMissions.has(p.i), met);
            assert.equal(g.winner, null, 'reaching the goal never ends the game');
        }
    }
    assert.notEqual(D.missionForHero('老槍', 122), D.missionForHero('老槍', 123));
});

test('v123 independents want either color equally and stop collecting at five', () => {
    for (const hero of ['大美女', '貝雷帽', '老金']) {
        const g = missionTable(hero, 123), p = g.players[4];
        const values = () => ['紅', '藍'].map(color => g.selfIntelValue(p, color));
        let prior = 0;
        for (const ids of [[], [0], [0, 1], [0, 1, 2], [0, 1, 2, 3]]) {
            p.intel = ids;
            const [red, blue] = values();
            assert.equal(red, blue);
            assert.ok(red > prior, hero + ' has a growing reason to take true intel');
            prior = red;
        }
        p.intel = [0, 1, 2, 3, 4];
        assert.ok(values().every(v => v <= 0));
    }
});

function roseTable(version = 123) {
    const g = supportTable(version, '黑玫瑰', '老鬼', '六姐', '老金', '譯電員', '刀鋒', '大美女', '怪盜九九');
    for (const p of g.players) p.hand = [];
    g.pile = D.cards.filter(c => c.name === '直達情報').map(c => c.id);
    return g;
}

test('v123 血染玫瑰 gains a point on every living turn, spends eight and keeps the rest', () => {
    const g = roseTable(), [rose, ally, enemy] = g.players;
    assert.equal(rose.roseEnergy, 0);
    const start = p => {
        beginEffect(g, g.runTurn(p));
        return g.view(1).players[rose.i].roseEnergy;
    };
    assert.deepEqual(g.players.slice(1).map(start), [1, 2, 3, 4, 5, 6, 7], 'public to every seat');
    // Her own turn is the eighth. The prompt names the price and the current total.
    assert.equal(start(rose), 8);
    assert.match(g.view(rose.i).prompt, /【血染玫瑰】.*消耗 8 點能量，目前 8 點/);
    choose(g, rose, enemy.i);
    assert.deepEqual(enemy.intel, [D.roseMarkers[enemy.i][0]]);
    assert.equal(rose.roseEnergy, 0);
    assert.match(g.events.find(e => e.skill === '血染玫瑰' && e.placing).text, /能量剩 0 點/);
    // One point short leaves the start of her turn without a prompt.
    rose.roseEnergy = 6;
    assert.equal(start(rose), 7);
    assert.doesNotMatch(g.prompt?.text || '', /血染玫瑰/);
    // Declining or having more than eight keeps the counter for later turns.
    rose.roseEnergy = 10;
    assert.equal(start(rose), 11);
    choose(g, rose, 'pass');
    assert.equal(rose.roseEnergy, 11);
    assert.equal(start(rose), 12);
    choose(g, rose, ally.i);
    assert.equal(rose.roseEnergy, 4);
    assert.doesNotMatch(g.prompt?.text || '', /血染玫瑰/, 'once a turn');
});

test('v123 deaths slow 血染玫瑰 down, a fallen or disguised 黑玫瑰 stops charging and v122 is unchanged', () => {
    const lap = dead => {
        const g = roseTable(), rose = g.players[0], turns = [];
        g.turn = 0;
        for (const i of dead) g.players[i].alive = false;
        g.runTurn = function* (p) {
            // Stop each turn after its opening bookkeeping, at the first prompt.
            const turn = Match.prototype.runTurn.call(this, p);
            turn.next();
            turns.push(p.i);
            if (turns.length === 8 - dead.length) this.winner = '平手';
        };
        beginEffect(g, g.run());
        return rose.roseEnergy;
    };
    assert.deepEqual([lap([]), lap([3]), lap([3, 4, 6])], [8, 7, 5]);
    const g = roseTable(), [rose, ghost] = g.players;
    rose.roseEnergy = 5;
    rose.alive = false;
    beginEffect(g, g.runTurn(ghost));
    assert.equal(rose.roseEnergy, 5);
    const old = roseTable(122);
    assert.equal(old.players[0].roseEnergy, undefined);
    beginEffect(old, old.runTurn(old.players[0]));
    assert.match(old.prompt.text, /【血染玫瑰】.*每回合限一次/);
    assert.equal(old.view(1).players[0].roseEnergy, undefined);
});

test('v123 易容 starts 黑玫瑰 at zero energy and drops the counter when leaving her', () => {
    const g = supportTable(123, '千面人', '黑玫瑰', '老鬼', '六姐', '老金', '譯電員', '刀鋒', '大美女');
    const [mimic, rose] = g.players;
    mimic.originalHero = '千面人';
    rose.roseEnergy = 7;
    g.setActiveHero(mimic, '黑玫瑰');
    assert.deepEqual([mimic.roseEnergy, rose.roseEnergy], [0, 7]);
    g.roundNo = 2;
    g.phase = '摸牌';
    beginEffect(g, g.playSpecialSkill(mimic, '易容'));
    choose(g, mimic, 2);
    assert.equal(mimic.hero, '老鬼');
    assert.equal(mimic.roseEnergy, undefined);
});

test('v123 BOTs read the public counter when judging the next 血染玫瑰', () => {
    const g = roseTable(), [rose, ally] = g.players;
    g.turn = 4;
    // Seats 5, 6, 7 and 0 still open a turn before her next placement.
    for (const [energy, chance] of [[0, 0], [3, 0], [4, 1], [9, 1]]) {
        rose.roseEnergy = energy;
        assert.equal(g.protectedPlacementChance(rose), chance, energy + ' energy');
    }
    g.players[6].alive = false;
    rose.roseEnergy = 4;
    assert.equal(g.protectedPlacementChance(rose), 0);
    assert.equal(g.protectedPlacementChance(ally), 0);
});

test('v123 速譯 steals on the first two views of a turn, one card each', () => {
    for (const [version, thefts] of [[122, 1], [123, 2]]) {
        const g = supportTable(version, '譯電員', '老鬼', '六姐', '大美女', '老槍', '黑玫瑰', '刀鋒', '情報處長');
        const [reader, victim] = g.players;
        victim.hand = [0, 1, 2, 3, 4, 5];
        g.turn = 7;
        g.turnNo = 9;
        const view = () => {
            const tr = { sender: 7, holder: 0, knownTo: [7], cardId: 51, faceUp: false };
            beginEffect(g, g.autoQuickDecrypt(reader, tr));
            assert.ok(tr.knownTo.includes(reader.i), 'every view still reads the card');
            return [reader.hand.length, g.view(0).players[0].usedTurnSkill];
        };
        const seen = [view(), view(), view()];
        assert.deepEqual(seen.map(([n]) => n), [1, thefts, thefts]);
        assert.deepEqual(seen.map(([, used]) => used), version === 122 ? ['速譯', '速譯', '速譯'] : [undefined, '速譯', '速譯']);
        g.turnNo++;
        assert.equal(view()[0], thefts + 1);
    }
});

test('v123 愛情 burns once and gives once each turn, in either order', () => {
    for (const giftFirst of [false, true]) {
        const g = supportTable(123, '大美女', '老鬼', '六姐', '老槍', '老金', '譯電員', '刀鋒', '致命香水');
        const [beauty, ally] = g.players;
        beauty.hand = [0, 1, 2, 9];
        ally.intel = [6, 7];
        g.pile = [12, 13, 14, 15, 16, 17];
        const keys = () => g.buildPlayOptions(beauty).map(o => o.key).filter(key => key.startsWith('skill/愛情'));
        const burn = () => {
            beginEffect(g, g.playLove(beauty));
            choose(g, beauty, ally.i);
            if (g.prompt) choose(g, beauty, 6);
        };
        const give = () => {
            beginEffect(g, g.playLove(beauty, true));
            for (const key of [ally.i, 0, 1, 2]) choose(g, beauty, key);
        };
        assert.deepEqual(keys(), ['skill/愛情', 'skill/愛情/調度']);
        (giftFirst ? give : burn)();
        assert.deepEqual(keys(), [giftFirst ? 'skill/愛情' : 'skill/愛情/調度']);
        const { usedLove, usedLoveGift } = g.view(3).players[0];
        assert.deepEqual([!!usedLove, !!usedLoveGift], [!giftFirst, giftFirst]);
        beginEffect(g, g.playLove(beauty, giftFirst));
        assert.equal(g.prompt, null, 'the same half cannot be repeated');
        (giftFirst ? burn : give)();
        assert.deepEqual(keys(), []);
        assert.equal(ally.intel.length, 1);
        assert.equal(ally.hand.length, 3);
        assert.equal(beauty.hand.length, 4);
    }
});

test('v123 英雄 draws three and may also give another living seat six', () => {
    for (const key of ['0', '1', 'pass']) {
        const g = supportTable(123, '禮服蒙面人', '老鬼', '六姐', '老金', '譯電員', '刀鋒', '大美女', '怪盜九九');
        const [mask, ally, , , , sender] = g.players;
        g.pile = Array.from({ length: 12 }, (_, i) => 12 + i);
        beginEffect(g, g.receiveIntel(mask, 6, sender));
        assert.match(g.view(mask.i).prompt, /【英雄】自己摸三張牌，並可指定一名其他存活角色摸六張牌/);
        assert.deepEqual(g.view(mask.i).options.slice(0, 2).map(o => o.targetHint), ['可摸 3 張', '可摸 6 張']);
        assert.ok(['1', '5'].includes(g.bot().key), 'the BOT names a teammate instead of drawing alone');
        choose(g, mask, key);
        assert.deepEqual([mask.hand.length, ally.hand.length], key === 'pass' ? [0, 0] : [3, key === '1' ? 6 : 0]);
        const text = g.events.find(e => e.skill === '英雄')?.text;
        if (key === '0') assert.match(text, /自己摸三張牌/);
        if (key === '1') assert.match(text, /指定老鬼摸六張牌，自己摸三張牌/);
    }
});

test('v123 raises 妙手 to two cards, 合謀 to four uses, 拷問 to three cards and 調度 to two uses', () => {
    for (const [version, counts] of [[122, [1, 3, 2, 1]], [123, [2, 4, 3, 2]]]) {
        const table = hero => {
            const g = supportTable(version, hero, ...['老鬼', '刀鋒', '老金', '小馬哥', '職業殺手', '黑玫瑰', '禮服蒙面人']);
            g.players[2].hand = [8, 9, 10, 11, 12, 13, 14, 15];
            g.pile = D.cards.slice(22, 44).map(c => c.id);
            return [g, g.players[0], g.players[2]];
        };
        let [g, actor, target] = table('貝雷帽');
        beginEffect(g, g.runTurn(actor));
        assert.match(g.prompt.text, version === 122 ? /隨機抽取一張手牌/ : /隨機抽取兩張手牌/);
        choose(g, actor, target.i);
        assert.equal(target.hand.length, 8 - counts[0]);
        assert.equal(actor.hand.length, counts[0] + 2, 'the normal draw follows');

        [g, actor, target] = table('老槍');
        for (let i = 0; i < counts[1]; i++) {
            assert.equal(g.collusionLeft(actor), counts[1] - i);
            beginEffect(g, g.playSpecialSkill(actor, '合謀'));
            choose(g, actor, target.i);
        }
        assert.equal(g.canCollude(actor), false);
        assert.equal(target.hand.length, 8 - counts[1]);

        [g, actor, target] = table('六姐');
        beginEffect(g, g.finishProbe(actor, target));
        choose(g, actor, 'yes');
        assert.equal(target.hand.length, 8 - counts[2]);
        assert.equal(g.canInterrogate(actor, target), false);

        [g, actor, target] = table('情報處長');
        actor.hand = [0, 1, 2];
        g.runTurn = Match.prototype.runTurn;
        beginEffect(g, g.runTurn(actor));
        for (let i = 0; i < counts[3]; i++) {
            const option = g.prompt.options.find(o => o.key === 'skill/調度');
            if (version === 123) assert.match(option.label, new RegExp('剩 ' + (2 - i) + ' 次'));
            choose(g, actor, 'skill/調度');
            choose(g, actor, target.i);
            choose(g, actor, i);
        }
        assert.ok(!g.prompt.options.some(o => o.key === 'skill/調度'));
        assert.equal(target.hand.length, 8 + counts[3]);
        assert.equal(actor.hand.length, 5, 'each gift draws a replacement');
    }
});

test('v123 攻守兼備 draws five, then four, then nothing until the next own turn', () => {
    for (const [version, draws] of [[122, [4, 3, 0]], [123, [5, 4, 0]]]) {
        const g = supportTable(version, '致命香水', '老鬼', '六姐', '老金', '譯電員', '刀鋒', '大美女', '怪盜九九');
        const perfume = g.players[0];
        g.pile = D.cards.slice(0, 20).map(c => c.id);
        for (const count of draws) {
            const before = perfume.hand.length;
            beginEffect(g, g.triggerPerfume(perfume, '截獲'));
            while (g.prompt) choose(g, perfume, 'pass');
            assert.equal(perfume.hand.length - before, count);
        }
    }
    assert.match(D.skills.攻守兼備, /第一次摸 5 張，第二次摸 4 張/);
    assert.match(D.skillsForVersion(122).攻守兼備, /第一次摸 4 張，第二次摸 3 張/);
});

// A delivery to the BOT in seat 0, before anyone has answered it.
function swapFirstTable(version, card, { color = '紅', role = '潛伏戰線', faceUp = false } = {}) {
    const g = supportTable(version, '刀鋒', '老鬼', '六姐', '老金', '譯電員', '大美女', '貝雷帽', '職業殺手');
    const [me, , sender] = g.players;
    if (role !== me.role) {
        [me.role, g.players[4].role] = [role, me.role];
        for (const p of [me, g.players[4]]) {
            p.camp = D.camps[p.role];
            g.publicClues[p.i].confirmed = p.role;
        }
    }
    for (const p of g.players) {
        p.ai = true;
        p.hand = p === me ? [] : [0, 1, 2, 3, 4];
    }
    const swap = g.cards.find(c => c.name === '調包' && c.color === color).id;
    me.hand = [swap];
    g.turn = sender.i;
    g.phase = '爭奪';
    g.transit = { sender: sender.i, holder: me.i, intended: me.i, cardId: card, faceUp, delivery: faceUp ? '文本' : '密電',
        dir: 1, knownTo: [sender.i], forced: false, visited: new Set() };
    g.pile = g.cards.filter(c => c.id > 40 && !c.marker && c.id !== swap).map(c => c.id);
    return { g, me, sender, swap };
}

test('v123 BOTs spend their own 調包 for the third intel or to keep a black swap off a two-black seat', () => {
    for (const version of [122, 123]) {
        // Two of three red, a red swap in hand and an unknown delivery: the swap wins at once.
        const finish = swapFirstTable(version, 3);
        finish.me.intel = [0, 1];
        // Two blacks and a known safe delivery: anyone could still swap in the third.
        const shield = swapFirstTable(version, 0, { faceUp: true });
        shield.me.intel = [6, 7];
        for (const { g, me, swap } of [finish, shield])
            assert.equal(g.factionSwapValue(me, g.transit, swap) > 0, version === 123);
        // Without either reason the card is worth keeping.
        const idle = swapFirstTable(version, 0, { faceUp: true });
        assert.ok(idle.g.factionSwapValue(idle.me, idle.g.transit, idle.swap) <= 0);
        // A black swap would kill, so it never counts as protection.
        const black = swapFirstTable(version, 0, { faceUp: true, color: '黑' });
        black.me.intel = [6, 7];
        assert.ok(black.g.factionSwapValue(black.me, black.g.transit, black.swap) <= 0);
    }
});

test('v123 BOTs accept an unknown delivery that their own 調包 can turn into the winning third', () => {
    const value = (version, change = () => {}) => {
        const setup = swapFirstTable(version, 6);
        setup.me.intel = [0, 1];
        change(setup);
        return setup.g.claimFinishValue(setup.me, setup.sender, null);
    };
    assert.equal(value(122), 0);
    assert.ok(value(123) > 0);
    assert.equal(value(123, ({ me }) => { me.intel = [0]; }), 0, 'one red is two short');
    assert.equal(value(123, ({ me }) => { me.hand = [12]; }), 0, 'needs the swap');
    assert.equal(value(123, ({ g }) => { g.transit.swappedBy = 5; }), 0, 'a delivery can only be swapped once');
    assert.equal(value(123, ({ g, me }) => { me.role = '打醬油'; me.camp = D.camps.打醬油; }), 0);
    // Projections of this seat by other players carry no hand and learn nothing from the private card.
    const { g, me, sender } = swapFirstTable(123, 6);
    me.intel = [0, 1];
    assert.equal(g.claimFinishValue(g.assumedPlayer(me, me.role), sender, null), 0);
});

test('v123 records and replays full BOT games with the new counters', () => {
    for (const seed of [12300001, 12300002]) {
        const g = new Match(botSeats(8), seed, 123, null);
        while (!g.winner && g.prompt && g.actions.length < 4000) assert.ok(g.move(g.prompt.seat, g.bot()));
        assert.ok(g.winner);
        const replay = Match.replay(JSON.parse(JSON.stringify(g.record())));
        assert.deepEqual(replay.events, g.events);
        assert.deepEqual(replay.players, g.players);
        assert.deepEqual(replay.view(0), g.view(0));
    }
});

test('v123 deals teams by the strengths measured after the skill changes', () => {
    const profile = D.draftBalanceForVersion(123), previous = D.draftBalanceForVersion(122);
    assert.equal(profile.strengthMeasuredVersion, 123);
    assert.equal(previous.strengthMeasuredVersion, 97);
    assert.deepEqual(profile.rules, previous.rules);
    // All sixteen report heroes are measured on the same deals and stay above 45%.
    const measured = Object.keys(D.heroes).filter(name => D.canDraftHero(D.heroes[name], { ai: true, role: '軍情處' }, 123));
    assert.equal(measured.length, 16);
    assert.ok(measured.every(name => profile.strength[name] >= 45 && profile.strength[name] < 54));
    // Without an opening pool the dealer reads the current table, so 六姐 no longer counts as a weak seat.
    const gap = p => p.strength.六姐 - p.strength.小馬哥;
    assert.ok(gap(previous) < 0 && gap(profile) > 0);
});
