'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Draft, heroes, byId, defaultBotHeroes } = require('../games/assets/sanguosha-ol-draft.js');
const classicData = require('../games/assets/sanguosha-data.js');
const { index } = require('../games/assets/sanguosha-ol-search.js');
const editions = require('../vendor/noname/editions.json');
const text = require('../vendor/noname/skills.json');

test('search finds individual editions by name and skill across Chinese scripts', () => {
    const search = index(heroes);
    const ids = (query, pack) => search(query, pack).map((h) => h.id);
    assert.deepEqual(ids('赵云'), ids('趙雲'));
    assert.deepEqual(ids(' 神 赵云 龙魂 '), [207]);
    assert.deepEqual(ids('ＳＰ・赵云'), [108]);
    assert.deepEqual(ids('刘焉 图射'), [634]);
    assert.deepEqual(ids('龙魂', '標準'), []);
    assert.deepEqual(ids('张昭张弘'), [55]);
    for (const h of heroes) assert.ok(ids(h.name, h.pack).includes(h.id), h.name);
});

test('every identity edition has its own upstream character and executable skill IDs', () => {
    assert.equal(heroes.length, 591);
    assert.equal(byId.size, 591);
    assert.equal(new Set(Object.values(editions).map(([code]) => code)).size, 591);
    assert.equal(
        heroes.reduce((n, h) => n + h.skills.length, 0),
        1204
    );
    for (const h of heroes) {
        assert.notEqual(h.pack, '國戰');
        assert.equal(editions[h.id].length - 1, h.skills.length, h.name);
        assert.equal(text[h.id].length, h.skills.length, h.name);
        assert.ok(text[h.id].every(Boolean), h.name);
    }
    assert.deepEqual(editions[47], ['menghuo', 'huoshou', 'zaiqixx']);
    assert.deepEqual(editions[492], ['re_menghuo', 'huoshou', 'rezaiqi']);
    assert.deepEqual(editions[207], ['shen_zhaoyun', 'xinjuejing', 'relonghun']);
    assert.equal(byId.get(224).hp, 3);
    assert.equal(byId.get(224).max, 6);
});

test('humans draft before bots, draft picks are private and the roles are public', () => {
    const d = new Draft(['human', 'bot', 'human', 'bot']);
    assert.equal(d.view(0).heroes.length, 591);
    assert.equal(d.view(2).heroes.length, 0);
    assert.equal(d.choose(2, { id: 224, role: '主公' }), false);
    assert.equal(d.choose(0, { id: 224, role: '主公', faction: '未知' }), false);
    assert.equal(d.choose(0, { id: 224, role: '主公', faction: '吳' }), true);
    assert.equal(d.actor(), 2);
    assert.equal(d.view(2).players[0].role, '主公');
    assert.equal(d.view(2).players[0].id, null);
    assert.equal(d.view(0).players[0].id, 224);
    assert.ok(d.seats[1].id === null && d.seats[3].id === null);
    assert.equal(d.choose(2, { id: 224, role: '忠臣' }), false);
    assert.equal(d.choose(2, { id: 634, role: '主公' }), false);
    assert.equal(d.choose(2, { id: 634, role: '忠臣' }), true);
    assert.deepEqual(d.seats.map((p) => p.role).sort(), ['主公', '忠臣', '反賊', '反賊'].sort());
    assert.equal(new Set(d.seats.map((p) => p.id)).size, 4);
    assert.equal(d.seats[0].faction, '吳');
    assert.ok(defaultBotHeroes.includes(d.seats[1].id) && defaultBotHeroes.includes(d.seats[3].id));
});

test('BOT allowed pool defaults to the non-OL Standard generals and accepts player additions', () => {
    const nonOlStandardNames = classicData.generals
        .filter((g) => g.pack === '標準')
        .map((g) => g.name)
        .sort();
    const defaultNames = defaultBotHeroes.map((id) => byId.get(id).name).sort();
    assert.equal(defaultBotHeroes.length, 27);
    assert.deepEqual(defaultNames, nonOlStandardNames);

    // Custom BOT pool passed via seat 0's draft confirmation
    const custom = [207, 634, 492];
    const d = new Draft(['human', 'bot', 'bot', 'bot']);
    assert.equal(d.choose(0, { id: 1, role: '主公', botPool: custom }), true);
    const botIds = d.seats.slice(1).map((p) => p.id).sort((a, b) => a - b);
    assert.deepEqual(botIds, [207, 492, 634]);
});
