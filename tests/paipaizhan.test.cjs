'use strict';
// 排排站 (games/paipaizhan.html): the rules, the computer players, and the page's round flow, take-backs and automatic records.
// The rules and the computers run straight from the page's first <script>. The page itself is loaded the way
// tests/records.test.cjs loads the other games: a stand-in DOM, a clock that only moves when a timer is run,
// and a recorder that keeps whatever the page hands over.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'games', 'paipaizhan.html'), 'utf8');
const SCRIPTS = [...HTML.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]);
const rng = seed => () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const clone = value => (value == null ? null : JSON.parse(JSON.stringify(value)));

assert.equal(SCRIPTS.length, 2, 'the page has two inline scripts: the rules with the computers, then the table');
vm.runInThisContext(SCRIPTS[0], { filename: 'paipaizhan.html#rules' });
const P = globalThis.PaiPai;
const ids = cards => cards.map(card => card.id);
const cards = text => text.split(' ').filter(Boolean).map(id => {
    assert.ok(P.cardOf(id), 'unknown card ' + id);
    return P.cardOf(id);
});

// A deal with the given row cards and the first cards of each hand; the rest of the deck fills the hands in order.
function deal(rows, starts = ['', '', '', ''], seed = 0) {
    starts = starts.concat(['', '', '', '']).slice(0, 4);
    const fixed = new Set(ids(cards(rows)).concat(starts.flatMap(text => ids(cards(text)))));
    let rest = P.createDeck().filter(card => !fixed.has(card.id));
    if (seed) {
        const random = rng(seed);
        rest = rest.map(card => [random(), card]).sort((a, b) => a[0] - b[0]).map(pair => pair[1]);
    }
    const hands = starts.map(text => {
        const hand = cards(text);
        while (hand.length < P.HAND_SIZE) hand.push(rest.shift());
        return hand;
    });
    return new P.Round({ hands, rows: cards(rows) });
}

// Everyone picks, the picks are turned over, and the cards are placed; `choose` answers for a low card.
function trick(round, picks, choose = () => { throw new Error('unexpected low card'); }) {
    picks.forEach((id, seat) => assert.ok(round.choose(seat, P.cardOf(id)).ok, `seat ${seat} cannot pick ${id}`));
    assert.ok(round.reveal().ok);
    const events = [];
    for (;;) {
        let out = round.place();
        assert.ok(out.ok);
        if (out.need !== undefined) out = round.takeRow(out.need, choose(out.need, round));
        events.push(out.play);
        if (out.last) return events;
    }
}

function everyCard(round) {
    return round.hands.flat().concat(round.rows.flat(), round.taken.flat(), round.plays.slice(round.placed).map(play => play.card));
}

// Independent reference for scoring a captured row or replaying a saved deal.
function worth(list) {
    return list.reduce((sum, id) => {
        if (id === '55') return sum + 7;
        if (['11', '22', '33', '44', '66', '77', '88', '99'].includes(id)) return sum + 5;
        if (id.endsWith('0')) return sum + 3;
        if (id.endsWith('5')) return sum + 2;
        return sum + 1;
    }, 0);
}

test('the deck contains each number from 1 to 104 once and sorts numerically', () => {
    const deck = P.createDeck();
    assert.deepEqual(deck.map(card => card.value), Array.from({ length: 104 }, (_, i) => i + 1));
    assert.deepEqual(ids(deck), deck.map(card => String(card.value)));
    assert.deepEqual(ids(P.sortCards(cards('104 10 1 99 2'))), ['1', '2', '10', '99', '104']);
    assert.equal(P.cardOf(104), deck[103]);
    assert.equal(P.cardOf(0), null);
    assert.equal(P.cardOf(105), null);
    const round = new P.Round({ random: rng(4) });
    const starts = round.rows.flat();
    starts[2] = round.hands[1][0];
    assert.throws(() => new P.Round({ hands: round.hands, rows: starts }), /distinct/);
});

test('every card scores its printed penalty, with 55 taking precedence and no row modifiers', () => {
    const deck = P.createDeck();
    for (const card of deck) assert.equal(card.points, worth([card.id]), card.id);
    assert.deepEqual([1, 2, 3, 5, 7].map(p => deck.filter(c => c.points === p).length), [76, 9, 10, 8, 1]);
    assert.equal(P.rowPoints(deck), 171);
    assert.equal(P.rowPoints(cards('5 10 11 55 104')), 18);
    assert.equal(P.rowPoints(cards('21 22 23 24 25')), 10);
});

test('a card joins the row with the largest tail strictly below its number', () => {
    const round = deal('53 8 90 24');
    assert.deepEqual(round.rows.map(ids), [['8'], ['24'], ['53'], ['90']]);
    for (const [value, row] of [[1, -1], [9, 0], [23, 0], [25, 1], [89, 2], [104, 3]]) {
        assert.equal(round.targetRow(P.cardOf(value)), row);
    }
});

test('25 fills the fifth slot before 26 takes 21–25 for ten points and starts the new row', () => {
    const round = deal('21 40 60 80', ['22 26', '23 25', '24 61', '41 81']);
    trick(round, ['22', '23', '24', '41']);
    assert.deepEqual(ids(round.rows[0]), ['21', '22', '23', '24']);

    assert.ok(round.choose(0, P.cardOf(26)).ok);
    assert.equal(round.choose(0, round.hands[0][0]).ok, false, 'a face-down pick stays committed');
    assert.equal(round.reveal().ok, false, 'all four must have picked');
    assert.equal(round.plays.length, round.placed, 'nothing from this hand is face up yet');
    [25, 61, 81].forEach((value, i) => assert.ok(round.choose(i + 1, P.cardOf(value)).ok));
    assert.ok(round.reveal().ok);
    assert.deepEqual(round.plays.map(play => play.card.value), [25, 26, 61, 81]);
    const first = round.place().play;
    assert.equal(first.seat, 1);
    assert.equal(first.took, null);
    assert.deepEqual(ids(round.rows[0]), ['21', '22', '23', '24', '25']);
    const sixth = round.place().play;
    assert.deepEqual([sixth.seat, sixth.row, sixth.took.low, sixth.took.points], [0, 0, false, 10]);
    assert.deepEqual(ids(sixth.took.cards), ['21', '22', '23', '24', '25']);
    assert.deepEqual(ids(round.taken[0]), ids(sixth.took.cards));
    assert.deepEqual(round.penalty, [10, 0, 0, 0]);
    assert.deepEqual(ids(round.rows[0]), ['26']);
    round.place();
    assert.ok(round.place().last);
    assert.deepEqual(round.rows.map(ids), [['26'], ['40', '41'], ['60', '61'], ['80', '81']]);
});

test('a low card waits for its owner to choose any row, and later plays use the new tail', () => {
    const round = deal('11 20 55 72', ['1', '2', '21', '73']);
    [1, 2, 21, 73].forEach((id, seat) => round.choose(seat, P.cardOf(id)));
    round.reveal();
    assert.equal(round.place().need, 0);
    assert.equal(round.phase, 'take');
    assert.equal(round.place().need, 0, 'nothing advances during the choice');
    assert.equal(round.takeRow(1, 2).ok, false, 'only the owner chooses');
    assert.equal(round.choose(1, round.hands[1][0]).ok, false);
    assert.equal(round.takeRow(0, 4).need, 0, 'invalid row leaves the choice open');
    assert.equal(P.chooseRow(round.rows), 3, '72 would cost only one point');
    const out = round.takeRow(0, 2);
    assert.deepEqual([ids(out.play.took.cards), out.play.took.points, out.play.took.low], [['55'], 7, true]);
    assert.deepEqual(round.penalty, [7, 0, 0, 0]);
    const next = round.place().play;
    assert.deepEqual([next.card.id, next.row, next.took], ['2', 2, null]);
    round.place();
    round.place();
    assert.deepEqual(round.rows.map(ids), [['11'], ['20', '21'], ['1', '2'], ['72', '73']]);
});

test('ten tricks use the same 44 distinct cards throughout and score only captured cards', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
        const random = rng(seed), round = new P.Round({ random });
        const inPlay = new Set(everyCard(round));
        assert.equal(inPlay.size, 44);
        assert.deepEqual(round.hands.map(hand => hand.length), [10, 10, 10, 10]);
        const expected = [0, 0, 0, 0];
        for (let n = 0; n < 10; n++) {
            assert.equal(round.over, false);
            const picks = round.hands.map(hand => hand[Math.floor(random() * hand.length)].id);
            for (const play of trick(round, picks, () => Math.floor(random() * 4))) {
                if (!play.took) continue;
                expected[play.seat] += worth(ids(play.took.cards));
                assert.ok(play.took.low || play.took.cards.length === 5);
            }
            assert.deepEqual(new Set(everyCard(round)), inPlay);
            assert.equal(everyCard(round).length, 44);
            for (const row of round.rows) {
                assert.ok(row.length >= 1 && row.length <= 5);
                assert.deepEqual(ids(row), ids(P.sortCards(row)));
            }
        }
        assert.equal(round.phase, 'over');
        assert.equal(round.choose(0, P.cardOf(1)).ok, false);
        assert.deepEqual(round.penalty, expected);
        assert.deepEqual(round.taken.map(pile => worth(ids(pile))), expected);
        assert.equal(round.actions.length, 40);
        assert.equal(round.rows.flat().length + round.taken.flat().length, 44);
    }
});

test('hidden opponent hands, face-down picks and the 60 unused cards are indistinguishable to a seat', () => {
    const mine = '2 13 27 34 48 57 68 79 98 104';
    const a = deal('1 25 50 75', [mine]), b = deal('1 25 50 75', [mine], 77);
    assert.notDeepEqual(new Set(a.hands.slice(1).flat()), new Set(b.hands.slice(1).flat()));
    const view = a.viewOf(0);
    assert.deepEqual(view, b.viewOf(0));
    assert.equal(view.unseen.length, 90);
    assert.equal(view.unseen.filter(card => !everyCard(a).includes(card)).length, 60);
    a.choose(1, a.hands[1][0]);
    assert.deepEqual(a.viewOf(0), view);
    for (const seat of [0, 2, 3]) a.choose(seat, a.hands[seat][0]);
    a.reveal();
    assert.equal(a.viewOf(0).unseen.length, 87);
    assert.equal(a.viewOf(0).hand.length, 9);
    assert.ok(a.plays.every(play => !a.viewOf(0).unseen.includes(play.card)));
    for (const level of ['normal', 'advanced', 'strong']) {
        assert.equal(P.chooseCard(view, { level, random: rng(9) }).id,
            P.chooseCard(b.viewOf(0), { level, random: rng(9) }).id);
    }
});

test('clone() preserves face-down picks and is independent when the original continues', () => {
    const round = deal('21 40 60 80', ['22 26', '23 25', '24 61', '41 81']);
    trick(round, ['22', '23', '24', '41']);
    round.choose(1, P.cardOf(25));
    const copy = round.clone(), before = clone(copy);
    assert.deepEqual(clone(round), before);
    assert.ok(copy instanceof P.Round);
    for (const [seat, value] of [[0, 26], [2, 61], [3, 81]]) round.choose(seat, P.cardOf(value));
    round.reveal();
    round.place();
    round.place();
    assert.deepEqual(clone(copy), before);
    assert.equal(copy.phase, 'choose');
    assert.equal(copy.picks[1].id, '25');
});

// Give the simulated opponents three hands' worth of candidates plus the 60 unused cards.
function view(rows, hand) {
    const mine = cards(hand), table = rows.map(cards);
    const used = new Set([...mine, ...table.flat()]);
    const rest = P.createDeck().filter(card => !used.has(card)), need = mine.length * 3 + 60;
    const unseen = Array.from({ length: need }, (_, i) => rest[Math.floor(i * rest.length / need)]);
    assert.equal(new Set(unseen).size, need);
    return { seat: 0, hand: mine, rows: table, unseen };
}

test('all three BOTs avoid a costly full row when adjacent safe plays are available', () => {
    const position = view(['21 22 23 24 55', '60', '80', '100'], '56 61 81 101');
    assert.deepEqual(P.prices(position), [15, 0, 0, 0]);
    for (const level of ['normal', 'advanced', 'strong']) {
        for (let seed = 1; seed <= 12; seed++) {
            const pick = P.chooseCard(position, { level, random: rng(seed) });
            assert.ok(ids(position.hand).includes(pick.id));
            assert.notEqual(pick.id, '56', level + ' seed ' + seed);
        }
    }
    const ranked = P.analyse(position, { samples: 60, random: rng(3) });
    const risky = ranked.find(entry => entry.card.id === '56');
    assert.equal(risky.take, 1);
    assert.equal(risky.now, 15);
    assert.ok(risky.mean > ranked[0].mean);
});

test('coach simulation scores the 25/26 collision only when 25 is actually dealt', () => {
    const position = view(['21 22 23 24', '40', '60', '80'], '26');
    const three = cards('25 61 81'), spare = P.cardOf(82);
    position.unseen = three.concat(spare, position.unseen.filter(card => !three.includes(card) && card !== spare)).slice(0, 63);
    const evaluate = () => {
        const [entry] = P.analyse(position, { samples: 1, random: () => 0 });
        return [entry.take, entry.now, entry.mean];
    };
    assert.deepEqual(evaluate(), [1, 10, 10]);
    [position.unseen[0], position.unseen[3]] = [position.unseen[3], position.unseen[0]];
    assert.deepEqual(evaluate(), [0, 0, 0], '25 stays among the 60 undealt cards this time');
});

test('a low BOT or coach pick minimizes positive penalties and favors the longest equal-cost row', () => {
    const position = view(['11', '20', '55', '72'], '1');
    assert.equal(P.chooseRow(position.rows), 3);
    const [entry] = P.analyse(position, { samples: 24, random: rng(4) });
    assert.deepEqual([entry.take, entry.now, entry.mean], [1, 1, 1]);
    assert.equal(P.chooseRow([cards('5'), cards('12 13'), cards('30'), cards('41 42')]), 1);
    assert.equal(P.chooseRow([cards('55'), cards('11'), cards('10'), cards('5')]), 3);
});

test('three strengths: the normal one goes by this trick alone, the others look further ahead', () => {
    assert.deepEqual(Object.keys(P.LEVELS), ['normal', 'advanced', 'strong']);
    assert.equal(P.LEVELS.normal.foresight, undefined);
    assert.ok(P.LEVELS.advanced.foresight > 0 && P.LEVELS.advanced.foresight < P.LEVELS.strong.foresight);
    assert.ok(P.LEVELS.advanced.lapse > 0 && P.LEVELS.advanced.lapse < 1);
    assert.deepEqual([P.LEVELS.strong.foresight, P.LEVELS.strong.lapse], [1, undefined]);
    // The normal one needs no dealing of imaginary hands, so it never asks for a random number to deal them.
    const position = view(['3', '29', '55', '79'], '15 31 67 99'), costs = P.prices(position);
    let calls = 0;
    const pick = P.chooseCard(position, { level: 'normal', random: () => { calls++; return 0; } });
    assert.equal(calls, 1, 'one random number: which of the nearly equal cards');
    assert.ok(costs[ids(P.sortCards(position.hand)).indexOf(pick.id)] <= Math.min(...costs) + P.LEVELS.normal.margin);
    // All strengths face the same shuffled deals and opponent choices. Rotate the BOT
    // seat so that the comparison also covers each seat's hands.
    for (const level of ['normal', 'advanced', 'strong']) {
        let mine = 0, theirs = 0;
        const deals = 32;
        for (let n = 0; n < deals; n++) {
            const bot = n % 4, others = rng(10331 + n), random = rng(20711 + n);
            const round = new P.Round({ random: rng(21 + n * 7919) });
            while (!round.over) {
                const picks = round.hands.map((hand, seat) => (seat === bot ? P.chooseCard(round.viewOf(bot), { level, random })
                    : hand[Math.floor(others() * hand.length)]).id);
                trick(round, picks, (seat, state) => P.chooseRow(state.rows));
            }
            mine += round.penalty[bot];
            theirs += round.penalty.reduce((sum, p, seat) => sum + (seat === bot ? 0 : p), 0) / 3;
        }
        assert.ok(mine / deals + 3 < theirs / deals, `${level}: ${mine / deals} against ${theirs / deals} points a round`);
    }
});

// ───────── The page ─────────

// Stands in for every DOM object: any property is another stand-in and any call returns one.
function nothing() {
    const kept = {};
    const self = new Proxy(function () {}, {
        get(_, key) {
            if (key === Symbol.toPrimitive) return hint => (hint === 'number' ? 0 : '');
            if (key === Symbol.iterator) return function* () {};
            if (key === 'then' || key === 'toJSON') return undefined;
            if (key === 'length') return 0;
            return key in kept ? kept[key] : self;
        },
        set(_, key, value) { kept[key] = value; return true; },
        apply: () => self,
        construct: () => self
    });
    return self;
}

// Loads the page minus the screen. Time only moves when step() runs a timer.
function open(seed = 1, stored = {}) {
    const timers = [];
    let now = 0, serial = 0;
    const recorder = {
        current: null, rounds: [], begun: 0,
        begin(snapshot) { this.current = snapshot; this.begun++; },
        end() {
            if (!this.current) return;
            const record = clone(this.current());
            this.current = null;
            if (record) this.rounds.push(record);
        },
        peek() { return this.current ? clone(this.current()) : null; }    // what leaving the page now would save
    };
    const document = nothing(), element = nothing(), coach = { textContent: '' }, toast = { textContent: '', hidden: true };
    document.getElementById = id => (id === 'coachAdvice' ? coach : id === 'toast' ? toast : element);
    const saved = { ...stored };
    const sandbox = {
        document, console, navigator: { userAgent: 'node' },
        localStorage: { getItem: key => (key in saved ? saved[key] : null), setItem(key, value) { saved[key] = String(value); }, removeItem(key) { delete saved[key]; } },
        Math: Object.assign(Object.create(Math), { random: rng(seed) }),
        setTimeout(fn, delay) { timers.push({ id: ++serial, at: now + (delay || 0), fn }); return serial; },
        clearTimeout(id) { const i = timers.findIndex(timer => timer.id === id); if (i >= 0) timers.splice(i, 1); },
        matchMedia: () => nothing(), addEventListener() {}, GameRecorder: recorder
    };
    sandbox.window = sandbox;
    const context = vm.createContext(sandbox);
    SCRIPTS.forEach((code, i) => vm.runInContext(code, context, { filename: `paipaizhan.html#${i}` }));
    const env = {
        recorder, coach, toast, saved, random: rng(seed * 7919 + 13),
        api: expression => vm.runInContext(expression, context),
        step() {
            if (!timers.length) return false;
            timers.sort((a, b) => a.at - b.at || a.id - b.id);
            const timer = timers.shift();
            now = timer.at;
            timer.fn();
            return true;
        }
    };
    env.game = env.api('game');
    env.game.soundOn = false;
    env.game.botSamples = 6;    // the computers' strength is not what these tests are about
    env.game.hintSamples = 12;
    return env;
}

const settled = game => game.round.over && !!game.result;
const myTurn = game => game.canPick() || game.choosingRow();

// Runs timers until the player has to decide (true) or the round has been settled (false).
function wait(env) {
    for (let guard = 0; !settled(env.game); guard++) {
        assert.ok(guard < 5000, 'the round never comes back to the player');
        if (myTurn(env.game)) return true;
        assert.ok(env.step(), 'nothing is scheduled but the round is not over');
    }
    return false;
}

// Lets the three computers finish picking, so that a take-back has their face-down cards to keep.
function waitForPicks(env) {
    for (let guard = 0; !env.game.round.picks.slice(1).every(Boolean); guard++) {
        assert.ok(guard < 50 && env.step());
    }
}

function act(env, hint = false) {
    const game = env.game;
    if (hint) game.hint();
    if (game.choosingRow()) return game.takeRow(hint ? game.hintRow : Math.floor(env.random() * 4));
    const hand = game.handCards();
    if (!hint) game.pick(hand[Math.floor(env.random() * hand.length)].id);
    game.playSelected();
}

function playRound(env, hintChance = 0) {
    for (let guard = 0; wait(env); guard++) {
        assert.ok(guard < 200, 'the round does not end');
        act(env, env.random() < hintChance);
    }
}

// The round as the page holds it (copied out of the page's own realm).
const stateOf = env => clone({
    trick: env.game.round.trick, phase: env.game.round.phase, waiting: env.game.round.waiting,
    hands: env.game.round.hands.map(ids), rows: env.game.round.rows.map(ids), taken: env.game.round.taken.map(ids),
    penalty: env.game.round.penalty, picks: env.game.round.picks.map(card => card && card.id),
    plays: env.game.round.plays.map(play => [play.seat, play.card.id]), placed: env.game.round.placed,
    totals: env.game.stats.totals
});

// Rebuilds a round from nothing but its record, checking every step against the rules written out again here.
function replay(record) {
    const rows = record.rows.map(id => [id]), hands = record.hands.map(hand => hand.slice());
    assert.equal(new Set(hands.flat().concat(record.rows)).size, 44);
    assert.ok(hands.flat().concat(record.rows).every(id => Number.isInteger(Number(id)) && Number(id) >= 1 && Number(id) <= 104 && String(Number(id)) === id));
    hands.forEach(hand => assert.equal(hand.length, 10));
    assert.deepEqual(record.rows, record.rows.slice().sort((a, b) => Number(a) - Number(b)));
    assert.deepEqual(record.players.map(player => player.ai), [false, true, true, true]);
    const penalty = [0, 0, 0, 0], taken = [[], [], [], []];
    let waiting = null;
    record.tricks.forEach((trick, n) => {
        assert.equal(waiting, null, 'nothing follows a card that is still waiting for its row');
        assert.equal(trick.plays.length, 4);
        trick.plays.forEach((id, seat) => {
            assert.ok(hands[seat].includes(id), `trick ${n + 1}: seat ${seat} plays ${id} without holding it`);
            hands[seat].splice(hands[seat].indexOf(id), 1);
        });
        if (trick.hint !== undefined) assert.equal(trick.hint, true);
        const takes = trick.takes.slice();
        for (const seat of [0, 1, 2, 3].sort((a, b) => Number(trick.plays[a]) - Number(trick.plays[b]))) {
            const card = trick.plays[seat];
            let row = -1;
            rows.forEach((list, i) => {
                const tail = Number(list[list.length - 1]);
                if (tail < Number(card) && (row < 0 || tail > Number(rows[row][rows[row].length - 1]))) row = i;
            });
            const low = row < 0;
            if (low || rows[row].length === 5) {
                const take = takes.shift();
                if (!take) {    // the record stops while this card is waiting for its row
                    assert.equal(record.finished, false);
                    assert.equal(n, record.tricks.length - 1);
                    waiting = seat;
                    break;
                }
                assert.equal(take.seat, seat);
                assert.equal(take.low === true, low);
                if (low) assert.ok(Number.isInteger(take.row) && take.row >= 0 && take.row < 4);
                else assert.equal(take.row, row);
                if (take.hint !== undefined) assert.ok(take.hint === true && seat === 0 && low, 'only the player can follow the coach to a row');
                row = take.row;
                assert.deepEqual(take.cards, rows[row]);
                assert.equal(take.points, worth(rows[row]));
                taken[seat].push(...rows[row]);
                penalty[seat] += take.points;
                rows[row] = [card];
            } else {
                rows[row].push(card);
            }
        }
        if (waiting === null) assert.equal(takes.length, 0, 'every recorded take happened');
    });
    if (record.finished) {
        assert.equal(record.tricks.length, 10);
        assert.ok(hands.every(hand => !hand.length));
        assert.deepEqual(record.result.penalty, penalty);
        assert.deepEqual(record.result.taken, taken);
        assert.deepEqual(record.result.rows, rows);
        assert.deepEqual(record.result.totals, record.totals.map((n, seat) => n + penalty[seat]));
    } else {
        assert.equal(record.result, null);
    }
    return { rows, hands, penalty, taken, waiting };
}

// What a replay must agree on with the page when the page is waiting for the player or has settled the round.
function agrees(record, env) {
    const rebuilt = replay(record), state = stateOf(env);
    assert.deepEqual(rebuilt.rows, state.rows);
    assert.deepEqual(rebuilt.penalty, state.penalty);
    assert.deepEqual(rebuilt.taken, state.taken);
    const pending = state.plays.slice(state.placed).map(play => play[1]);
    assert.deepEqual(rebuilt.hands.map(hand => hand.slice().sort()), state.hands.map((hand, seat) =>
        hand.concat(state.plays.slice(state.placed).filter(play => play[0] === seat && rebuilt.waiting === null).map(play => play[1])).sort()));
    if (rebuilt.waiting !== null) assert.equal(state.waiting, rebuilt.waiting);
    return pending;
}

test('page: every finished round is recorded once and can be replayed from its own record', () => {
    const env = open(3), game = env.game;
    let hinted = 0, plain = 0;
    for (let round = 1; round <= 4; round++) {
        playRound(env, 0.3);
        assert.equal(env.recorder.rounds.length, round, 'one record per finished round');
        assert.equal(env.recorder.begun, round, 'one begin() per round');
        assert.equal(env.recorder.peek(), null, 'a finished round is closed: nothing more is saved for it');
        const record = env.recorder.rounds[round - 1];
        assert.equal(record.finished, true);
        assert.deepEqual(record.settings, { limit: 66, level: 'normal' });
        assert.ok(record.result);
        agrees(record, env);
        assert.deepEqual(record.result.totals, clone(game.stats.totals));
        hinted += record.tricks.filter(trick => trick.hint).length;
        plain += record.tricks.filter(trick => !trick.hint).length;
        game.nextRound();
    }
    assert.ok(hinted > 3 && plain > 3, 'some tricks followed the coach and some did not');
    // Round numbers run within a match; a new match starts when somebody has reached the limit.
    const numbers = env.recorder.rounds.map(record => [record.match, record.round]);
    env.recorder.rounds.forEach((record, i) => {
        const previous = env.recorder.rounds[i - 1];
        if (!previous || previous.result.matchOver) {
            assert.equal(record.round, 1);
            assert.deepEqual(record.totals, [0, 0, 0, 0]);
            assert.equal(record.match, previous ? previous.match + 1 : 1);
        } else {
            assert.deepEqual([record.match, record.round], [previous.match, previous.round + 1], JSON.stringify(numbers));
            assert.deepEqual(record.totals, previous.result.totals);
        }
        assert.equal(record.result.matchOver, record.result.totals.some(total => total >= 66));
    });
});

test('page: an unfinished round is kept when the player leaves or deals again, and replays too', () => {
    const env = open(8), game = env.game;
    assert.ok(wait(env));
    assert.equal(env.recorder.peek(), null, 'nothing to save before any card has been turned over');
    game.redeal();
    assert.equal(env.recorder.rounds.length, 0, 'dealing again before playing leaves no record');
    assert.equal(env.recorder.begun, 2);
    assert.equal(game.modal, null, 'and does not ask first');
    assert.ok(wait(env));
    for (let i = 0; i < 4; i++) {
        act(env);
        assert.ok(wait(env));
    }
    const left = env.recorder.peek();
    assert.ok(left, 'leaving the page saves the round so far');
    assert.equal(left.finished, false);
    assert.ok(left.tricks.length >= 1 && left.tricks.length <= 4);
    agrees(left, env);

    const dealt = stateOf(env).hands[0];
    game.redeal();
    assert.ok(game.modal, 'dealing again in the middle of a round asks first');
    assert.equal(env.recorder.rounds.length, 0);
    game.closeDialog();
    assert.deepEqual(stateOf(env).hands[0], dealt, 'and changes nothing when the player backs out');
    game.redeal();
    game.confirmYes();
    assert.equal(env.recorder.rounds.length, 1, 'the round that was given up is kept');
    assert.deepEqual(env.recorder.rounds[0], left, 'as it stood');
    assert.equal(game.roundNumber, 1);
    assert.ok(wait(env));
    assert.equal(env.recorder.peek(), null, 'the new round starts empty');
    playRound(env);
    assert.equal(env.recorder.rounds.length, 2);
    assert.equal(env.recorder.rounds[1].finished, true);
    assert.equal(env.recorder.rounds[1].round, 1);
    agrees(env.recorder.rounds[1], env);
});

test('page: a record taken while the cards are being placed stops where the table stood', () => {
    let checked = 0;
    for (let seed = 1; seed <= 6; seed++) {
        const env = open(seed), game = env.game;
        for (let guard = 0; guard < 4000 && !settled(game); guard++) {
            if (myTurn(game)) act(env);
            else assert.ok(env.step());
            const record = env.recorder.peek();
            if (!record) continue;
            const rebuilt = replay(record);
            // Whatever the screen shows, the cards on the table and in the piles are never ahead of the record.
            const state = stateOf(env);
            assert.ok(rebuilt.taken.flat().length >= state.taken.flat().length);
            checked++;
        }
    }
    assert.ok(checked > 500);
});

test('page: taking back restores the round exactly and leaves no trace in the record', () => {
    const env = open(5), game = env.game;
    for (let n = 0; n < 6; n++) {
        assert.ok(wait(env));
        if (!game.canPick()) { act(env); continue; }    // a row choice: the take-back of those is checked below
        waitForPicks(env);
        const before = stateOf(env), recorded = env.recorder.peek(), stack = game.undoStack.length;
        assert.deepEqual(before.picks.slice(1).filter(Boolean).length, 3);
        act(env);
        assert.equal(game.undoStack.length, stack + 1);
        const more = wait(env);
        if (!more) break;
        assert.notDeepEqual(stateOf(env), before);
        while (game.undoStack.length > stack) game.undo();
        assert.deepEqual(stateOf(env), before, 'the hands, the rows and the computers\' face-down cards are as they were');
        assert.deepEqual(env.recorder.peek(), recorded, 'the record forgets what was taken back');
        assert.ok(wait(env));
        assert.deepEqual(stateOf(env), before, 'the computers do not pick again');
        act(env);
    }
    assert.ok(game.undoStack.length > 0);
    playRound(env);
    agrees(env.recorder.rounds[0], env);
    const settledState = stateOf(env);
    assert.equal(wait(env), false);
    for (let guard = 0; !game.modal; guard++) assert.ok(guard < 20 && env.step(), 'the score board opens by itself');
    game.undo();
    game.closeDialog();
    game.undo();
    assert.deepEqual(stateOf(env), settledState, 'a settled round cannot be taken back');
    assert.match(env.toast.textContent, /已經結算/);
});

// Finds a deal in which the player holds a card lower than every row, and plays it: the page then waits for a row.
function lowCard(seedFrom) {
    for (let seed = seedFrom; seed < seedFrom + 60; seed++) {
        const env = open(seed), game = env.game;
        assert.ok(wait(env));
        const lowest = game.handCards()[0];
        if (game.round.targetRow(lowest) >= 0) continue;
        waitForPicks(env);
        const before = stateOf(env);
        game.playCard(lowest);
        assert.ok(wait(env));
        if (game.choosingRow()) return { env, game, before, card: lowest.id };
    }
    assert.fail('no deal gave the player a card lower than every row');
}

test('page: a card lower than every row waits for the player to choose, and that choice can be taken back too', () => {
    const { env, game, before, card } = lowCard(1);
    const waiting = stateOf(env);
    assert.equal(waiting.phase, 'take');
    assert.equal(waiting.waiting, 0);
    assert.equal(waiting.plays[waiting.placed][1], card, 'the lowest card of the trick is placed first');
    assert.equal(env.step(), false, 'the table waits: nothing is scheduled');
    const offered = env.recorder.peek();
    assert.equal(replay(offered).waiting, 0, 'a record saved now ends at the card that is waiting');
    game.pick(game.handCards()[0].id);
    game.playSelected();
    assert.deepEqual(stateOf(env), waiting, 'no card can be played while a row has to be chosen');

    game.takeRow(2);
    assert.ok(wait(env) || settled(game));
    const record = env.recorder.peek();
    const take = record.tricks[0].takes[0];
    assert.deepEqual([take.seat, take.row, take.low], [0, 2, true]);
    assert.deepEqual(take.cards, waiting.rows[2]);
    assert.equal(take.hint, undefined);
    assert.equal(stateOf(env).rows[2][0], card);

    game.undo();
    assert.deepEqual(stateOf(env), waiting, 'back to choosing a row');
    assert.deepEqual(env.recorder.peek(), offered);
    game.undo();
    assert.deepEqual(stateOf(env), before, 'and back to before the card was played');
    assert.equal(env.recorder.peek(), null);
    game.undo();
    assert.deepEqual(stateOf(env), before);
    assert.match(env.toast.textContent, /還沒出過牌/);
});

test('page: the coach picks a card or a row, and only what follows the coach is marked', () => {
    const { env, game } = lowCard(100);
    game.hint();
    assert.match(env.coach.textContent, /^教練建議　收第 \d 排/);
    const row = game.hintRow;
    assert.equal(row, env.api('PaiPai').chooseRow(game.round.rows));
    game.takeRow(row);
    assert.ok(wait(env));
    let record = env.recorder.peek();
    assert.equal(record.tricks[0].hint, undefined, 'the card itself was the player\'s own idea');
    assert.equal(record.tricks[0].takes[0].hint, true);
    assert.equal(env.coach.textContent, '', 'the advice is cleared once it has been used');

    // Second trick: the coach picks the card; asking again offers the next best one.
    game.hint();
    assert.match(env.coach.textContent, /^教練建議　出 /);
    const first = game.selected;
    assert.ok(first);
    game.hint();
    assert.match(env.coach.textContent, /^其他選擇（第 2 順位）　出 /);
    assert.notEqual(game.selected, first);
    game.playSelected();
    assert.ok(wait(env));
    record = env.recorder.peek();
    assert.equal(record.tricks[1].hint, true);

    // Third trick: no coach, no mark; and the mark of the second trick does not spread.
    if (game.choosingRow()) game.takeRow(0);
    assert.ok(wait(env));
    if (game.canPick()) {
        act(env);
        wait(env);
        record = env.recorder.peek() || env.recorder.rounds[0];
        assert.equal(record.tricks[2].hint, undefined);
        assert.equal(record.tricks[1].hint, true);
    }
    for (const trick of record.tricks) {
        for (const take of trick.takes) if (take.seat !== 0) assert.equal(take.hint, undefined, 'the computers never carry the mark');
    }
});

test('page: a second click on the selected card plays it, and nothing can be played out of turn', () => {
    const env = open(4), game = env.game;
    assert.ok(wait(env));
    const hand = game.handCards().map(card => card.id);
    game.pick(hand[3]);
    assert.equal(game.selected, hand[3]);
    assert.equal(game.round.picks[0], null, 'the first click only selects');
    game.pick(hand[5]);
    assert.equal(game.selected, hand[5]);
    assert.equal(game.round.picks[0], null);
    game.pick(hand[5]);
    assert.ok(game.round.picks[0] && game.round.picks[0].id === hand[5] || game.round.plays.some(play => play.seat === 0 && play.card.id === hand[5]));
    assert.equal(game.handCards().some(card => card.id === hand[5]), false, 'the card has left the hand');
    const after = stateOf(env);
    game.pick(hand[0]);
    game.playSelected();
    assert.equal(game.playCard(game.handCards()[0]), false);
    assert.deepEqual(stateOf(env), after, 'one card a trick');
});

test('page: the tenth hand settles exactly once, 65 continues and exactly 66 awards both lowest seats', () => {
    for (const previous of [48, 49]) {
        const env = open(4), game = env.game, api = env.api('PaiPai');
        const hands = [
            [22, 26, 27, 28, 29, 30, 31, 32, 33, 34],
            [23, 25, 42, 43, 44, 45, 46, 47, 48, 49],
            [24, 61, 62, 63, 64, 65, 66, 67, 68, 69],
            [41, 81, 82, 83, 84, 85, 86, 87, 88, 89]
        ].map(hand => hand.map(api.cardOf));
        const rows = [21, 40, 60, 80].map(api.cardOf);
        game.round = new api.Round({ hands, rows });
        game.dealt = { rows: ids(rows), hands: hands.map(ids) };
        game.stats.totals[0] = previous;
        for (let i = 0; i < 10; i++) {
            for (let seat = 1; seat < 4; seat++) assert.ok(game.round.choose(seat, hands[seat][i]).ok);
            assert.ok(game.playCard(hands[0][i]));
            while (game.round.trick === i) assert.ok(env.step());
            if (i === 9) break;
            assert.equal(game.result, null);
            assert.equal(game.matchOver, false);
            assert.equal(game.stats.totals[0], previous);
            assert.equal(env.recorder.rounds.length, 0);
            if (i === 6) assert.equal(game.stats.totals[0] + game.round.penalty[0], previous + 17);
        }
        assert.deepEqual(clone(game.result.penalty), [17, 11, 7, 7]);
        assert.deepEqual(clone(game.result.totals), [previous + 17, 11, 7, 7]);
        assert.equal(game.matchOver, previous === 49);
        assert.deepEqual(clone(game.result.winners), previous === 49 ? [2, 3] : []);
        game.settle();
        assert.equal(game.stats.played, 1);
        assert.equal(env.recorder.rounds.length, 1);
        agrees(env.recorder.rounds[0], env);
    }
});

test('page: the match ends when somebody reaches the limit, and the next one starts from zero', () => {
    const env = open(6, { 'paipaizhan-limit': '30', 'paipaizhan-level': 'advanced' }), game = env.game;
    assert.equal(env.api('PaiPai.MATCH_LIMIT'), 66, 'an old target stored on the device is ignored');
    assert.equal(game.level, 'advanced');
    assert.equal(open(6, { 'paipaizhan-limit': '31', 'paipaizhan-level': 'easy' }).game.level, 'normal', 'a level this version does not know falls back');
    let rounds = 0;
    while (!game.matchOver) {
        assert.ok(++rounds <= 12, 'somebody reaches 66 points');
        playRound(env);
        const record = env.recorder.rounds[rounds - 1];
        assert.deepEqual(record.settings, { limit: 66, level: 'advanced' });
        assert.deepEqual([record.match, record.round], [1, rounds]);
        if (!game.matchOver) {
            assert.ok(record.result.totals.every(total => total < 66));
            assert.deepEqual(record.result.winners, []);
            game.nextRound();
        }
    }
    const last = env.recorder.rounds[rounds - 1].result;
    assert.equal(last.matchOver, true);
    assert.ok(last.totals.some(total => total >= 66));
    const least = Math.min(...last.totals);
    assert.deepEqual(last.winners, last.totals.flatMap((total, seat) => (total === least ? [seat] : [])), 'the fewest points win');
    assert.deepEqual(clone(game.stats.wins), [0, 1, 2, 3].map(seat => (last.winners.includes(seat) ? 1 : 0)));

    game.nextRound();
    assert.equal(game.matchOver, false);
    assert.deepEqual([game.matchNumber, game.roundNumber], [2, 1]);
    assert.deepEqual(clone(game.stats.totals), [0, 0, 0, 0]);
    playRound(env);
    const record = env.recorder.rounds[rounds];
    assert.deepEqual([record.match, record.round, record.totals], [2, 1, [0, 0, 0, 0]]);

    // Starting the whole match over wipes the totals and the round number, and keeps the round given up as unfinished.
    game.nextRound();
    assert.ok(wait(env));
    act(env);
    assert.ok(wait(env));
    const given = [game.matchNumber, game.roundNumber], totals = clone(game.stats.totals);
    game.confirm('restart');
    game.confirmYes();
    assert.equal(env.recorder.rounds.length, rounds + 2);
    const abandoned = env.recorder.rounds[rounds + 1];
    assert.equal(abandoned.finished, false);
    assert.deepEqual([abandoned.match, abandoned.round, abandoned.totals], [...given, totals], 'saved as it stood, before the scores were wiped');
    assert.deepEqual([game.matchNumber, game.roundNumber], [given[0] + 1, 1], 'a match started over counts as a new one');
    assert.deepEqual(clone(game.stats.totals), [0, 0, 0, 0]);
    assert.deepEqual(clone(game.stats.history), []);
});
