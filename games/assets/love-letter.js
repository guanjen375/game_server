(() => {
    'use strict';
    const cards = [
        null,
        {name: '追影人', count: 4, target: true, text: '猜一人的角色。猜中讓對方出局，猜錯就讓對方看你的留牌。'},
        {name: '占星師', count: 2, target: true, text: '私下查看一人的留牌和密匣裡的牌。'},
        {name: '霧術師', count: 2, text: '直到你的下回合開始，沒人能指定你。'},
        {name: '劍士', count: 3, target: true, text: '與一人比劍。留牌點數離月令較遠者出局，平手則都留下。'},
        {name: '雙燕信使', count: 2, target: true, text: '拿走一人的留牌。對方拿密匣的牌，你的留牌放進密匣。'},
        {name: '賭徒', count: 2, target: true, text: '猜一人的留牌是單數或雙數。猜中對方出局，猜錯自己出局。'},
        {name: '薔薇夫人', count: 2, text: '將留牌與月令交換，兩張牌都公開。'},
        {name: '星后', count: 1, text: '與密匣暗換留牌。另一張牌與月令同點時，必須打出星后。'}
    ];
    const seats = [0, 1, 2, 3], ranks = [1, 2, 3, 4, 5, 6, 7, 8];
    const pack = ranks.flatMap(rank => Array(cards[rank].count).fill(rank));
    const vault = 4, goal = 3, odd = 0xaa, even = 0x154, all = odd | even;
    const bit = rank => 1 << rank;
    const distance = (rank, moon) => Math.abs(rank - moon);
    const title = rank => rank + ' ' + cards[rank].name;

    function rng(seed) {
        let state = seed >>> 0;
        return () => {
            state = (state + 0x6d2b79f5) >>> 0;
            let n = Math.imul(state ^ state >>> 15, 1 | state);
            n ^= n + Math.imul(n ^ n >>> 7, 61 | n);
            return ((n ^ n >>> 14) >>> 0) / 4294967296;
        };
    }

    function shuffle(array, random) {
        for (let i = array.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [array[i], array[j]] = [array[j], array[i]];
        }
        return array;
    }

    function forced(hand, moon) {
        return hand.includes(8) && hand.includes(moon) && moon !== 8;
    }

    function options(board, seat, hand) {
        const targets = seats.filter(i => i !== seat && board.alive[i] && !board.wards[i]);
        const moves = [];
        for (const card of forced(hand, board.moon) ? [8] : new Set(hand)) {
            if (!cards[card].target || !targets.length) moves.push({card});
            else for (const target of targets) {
                if (card === 1 || card === 6) {
                    for (const guess of card === 1 ? ranks : [1, 0]) moves.push({card, target, guess});
                } else moves.push({card, target});
            }
        }
        return moves;
    }

    function nextSeat(board, seat) {
        do { seat = (seat + 1) % 4; } while (!board.alive[seat]);
        return seat;
    }

    // The vault is a fifth hidden slot. Only the public event leaves this function.
    // Private observations are passed separately to the seats who earned them.
    function resolve(board, held, seat, draw, move, tell) {
        const {card, target, guess} = move, moon = board.moon;
        const e = {seat, ...move, moon};
        if (held[seat] === card) held[seat] = draw;
        const out = i => {
            e.out = i;
            e.revealed = held[i];
            held[i] = null;
            board.alive[i] = false;
        };
        if (target !== undefined) {
            const mine = held[seat], theirs = held[target];
            switch (card) {
            case 1:
                if (guess === theirs) out(target);
                else tell(target, {who: seat, rank: mine});
                break;
            case 2:
                tell(seat, {who: target, rank: theirs, vault: held[vault]});
                break;
            case 4: {
                const diff = distance(mine, moon) - distance(theirs, moon);
                if (diff) out(diff > 0 ? seat : target);
                else {
                    tell(seat, {who: target, tie: distance(mine, moon)});
                    tell(target, {who: seat, tie: distance(theirs, moon)});
                }
                break;
            }
            case 5:
                held[seat] = theirs;
                held[target] = held[vault];
                held[vault] = mine;
                tell(seat, {received: theirs, vault: mine});
                tell(target, {received: held[target], who: seat, rank: theirs});
                break;
            case 6:
                out(theirs % 2 === guess ? target : seat);
                break;
            }
        } else if (card === 3) board.wards[seat] = true;
        else if (card === 7) {
            board.moon = e.newMoon = held[seat];
            held[seat] = moon;
        } else if (card === 8) {
            [held[seat], held[vault]] = [held[vault], held[seat]];
            tell(seat, {received: held[seat], vault: held[vault]});
        }
        return e;
    }

    function winner(board, held, first) {
        let best;
        for (let n = 0; n < 4; n++) {
            const i = (first + n) % 4;
            if (board.alive[i] && (best === undefined || held[i] > held[best])) best = i;
        }
        return best;
    }

    const copyBoard = b => ({alive: b.alive.slice(), wards: b.wards.slice(), moon: b.moon});

    class Match {
        constructor(players, {seed = Math.floor(Math.random() * 4294967296), round = 1,
                              wins = [0, 0, 0, 0], first} = {}) {
            if (players.length !== 4) throw Error('月下情書需要四席');
            this.players = players.map(({name, ai}) => ({name, ai}));
            this.seed = seed;
            const random = rng(seed);
            this.pile = shuffle(pack.slice(), random);
            this.first = first ?? Math.floor(random() * 4);
            this.actor = this.first;
            this.round = round;
            this.wins = wins.slice();
            this.held = this.pile.splice(0, 5);
            this.board = {alive: seats.map(() => true), wards: seats.map(() => false), moon: this.pile.pop()};
            this.draw = this.pile.pop();
            this.events = [];
            this.notes = seats.map(() => []);
            this.result = null;
        }

        waiting() { return this.result ? [] : [this.actor]; }

        hand(seat) {
            if (!this.board.alive[seat]) return [];
            return seat === this.actor && !this.result ? [this.held[seat], this.draw] : [this.held[seat]];
        }

        options(seat) {
            return this.result || seat !== this.actor ? [] : options(this.board, seat, this.hand(seat));
        }

        move(seat, input) {
            if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
            const move = this.options(seat).find(m =>
                m.card === input.card && m.target === input.target && m.guess === input.guess);
            if (!move) return false;
            const event = resolve(this.board, this.held, seat, this.draw, move,
                (i, note) => this.notes[i].push({turn: this.events.length + 1, ...note}));
            this.events.push(event);
            const survivor = this.board.alive.filter(Boolean).length === 1;
            if (survivor || !this.pile.length) {
                const best = winner(this.board, this.held, this.first);
                const wins = this.wins.map((n, i) => n + Number(i === best));
                this.result = {winner: best, wins, finished: wins[best] === goal,
                    reason: survivor ? 'survivor' : 'reveal',
                    letters: this.held.slice(0, 4), vault: this.held[vault]};
                this.draw = null;
            } else {
                this.actor = nextSeat(this.board, seat);
                this.board.wards[this.actor] = false;
                this.draw = this.pile.pop();
            }
            return true;
        }

        nextRound() {
            if (!this.result) throw Error('本局尚未結束');
            return new Match(this.players, this.result.finished ? {} :
                {round: this.round + 1, first: (this.first + 1) % 4, wins: this.result.wins});
        }

        view(seat) {
            const moves = this.options(seat);
            return {
                native: true, round: this.round, first: this.first, seat, actor: this.actor,
                players: this.players.map((p, i) => ({...p, wins: (this.result?.wins || this.wins)[i]})),
                turn: this.waiting(), turnNo: this.events.length, over: !!this.result,
                decision: moves.length ? String(this.events.length) : null,
                board: copyBoard(this.board), remaining: this.pile.length,
                hand: this.hand(seat), options: moves, result: this.result,
                events: this.events.map(e => ({...e})), notes: this.notes[seat].map(n => ({...n}))
            };
        }

        record() {
            return {
                rulesVersion: 1, finished: !!this.result, seed: this.seed, first: this.first, round: this.round,
                wins: this.wins.slice(), result: this.result,
                players: Object.fromEntries(this.players.map((p, i) => [i, {...p}])),
                actions: this.events.map(({seat, card, target, guess}) => ({seat, card,
                    ...(target === undefined ? {} : {target}), ...(guess === undefined ? {} : {guess})}))
            };
        }

        static replay(record) {
            const match = new Match(seats.map(i => record.players[i]), record);
            for (const move of record.actions) {
                if (!match.move(move.seat, move)) throw Error('出牌紀錄不符');
            }
            return match;
        }
    }

    const unknown = () => ({mask: all, prior: 0, age: 0});
    const within = (moon, predicate) => ranks.reduce((mask, n) =>
        predicate(distance(n, moon)) ? mask | bit(n) : mask, 0);

    // Track possible ranks for four hands and the vault. If the played rank
    // could be the old card, the replacement is unknown. A repeated rank is
    // possible, so the old evidence becomes a preference, never a certainty.
    function observe(memory, e, observer, note) {
        const {seat, card, target, guess, moon, out} = e;
        const old = memory[seat];
        memory[seat] = old.mask & bit(card) ?
            {mask: all, prior: old.mask === all ? 0 : old.mask, age: old.age + 1} : {...old, age: old.age + 1};
        if (card === moon && card !== 8) memory[seat].mask &= ~bit(8);
        if (card === 1 && target !== undefined && out === undefined) memory[target].mask &= ~bit(guess);
        if (card === 4 && out !== undefined) {
            const other = seat === out ? target : seat;
            memory[other].mask &= within(moon, d => d < distance(e.revealed, moon));
        }
        if (card === 6 && target !== undefined && out === seat)
            memory[target].mask &= guess === 1 ? even : odd;
        if (card === 5 && target !== undefined)
            [memory[seat], memory[target], memory[vault]] = [memory[target], memory[vault], memory[seat]];
        if (card === 7) memory[seat] = {mask: bit(moon), prior: 0, age: 0};
        if (card === 8) [memory[seat], memory[vault]] = [memory[vault], memory[seat]];
        if (note?.rank) memory[note.who].mask = bit(note.rank);
        if (note?.vault) memory[vault].mask = bit(note.vault);
        if (note?.received) memory[observer].mask = bit(note.received);
        if (note?.tie != null) memory[note.who].mask &= within(moon, d => d === note.tie);
        if (out !== undefined) memory[out].mask = 0;
    }

    function clues(view, publicOnly = false) {
        const memory = Array.from({length: 5}, unknown);
        const notes = new Map(publicOnly ? [] : view.notes.map(n => [n.turn, n]));
        view.events.forEach((e, i) => observe(memory, e, view.seat, notes.get(i + 1)));
        return memory;
    }

    function leftAfter(left, event) {
        left[event.card]--;
        if (event.revealed) left[event.revealed]--;
        if (event.newMoon) {
            left[event.moon]++;
            left[event.newMoon]--;
        }
    }

    function remainingCounts(view) {
        const left = cards.map(c => c?.count || 0);
        left[view.events[0]?.moon ?? view.board.moon]--;
        for (const event of view.events) leftAfter(left, event);
        return left;
    }

    // Enumerate hidden hands subject to all observations. Each physical copy
    // contributes to the probability. Leave the undealt cards unordered.
    function distributions(view, memory, left) {
        const counts = left.slice();
        for (const rank of view.hand) counts[rank]--;
        const slots = seats.filter(i => i !== view.seat && view.board.alive[i]).concat(vault);
        const held = Array(5).fill(null), worlds = [];
        held[view.seat] = view.hand[0];
        let total = 0;
        function visit(n, weight) {
            if (n === slots.length) {
                total += weight;
                worlds.push({held: held.slice(), weight, upto: total});
                return;
            }
            const i = slots[n], {mask, prior, age} = memory[i];
            for (const rank of ranks) {
                if (!counts[rank] || !(mask & bit(rank))) continue;
                const copies = counts[rank]--;
                held[i] = rank;
                const retention = 1 + Math.min(2, age) * (rank - 3) * 0.085 + Number(!!(prior & bit(rank)));
                visit(n + 1, weight * copies * retention);
                counts[rank]++;
            }
        }
        visit(0, 1);
        return {worlds, total};
    }

    // Estimate the continuation from the acting seat's own two cards, the
    // remaining copies and its clues. No opponent hand is passed to this policy.
    function rolloutMove(board, seat, hand, remaining, memory, left, players, random) {
        const moves = options(board, seat, hand);
        if (moves.length === 1) return moves[0];
        const odds = [];
        function chance(i) {
            if (odds[i]) return odds[i];
            const p = Array(9).fill(0);
            let total = 0;
            for (const r of ranks) {
                if (!(memory[i].mask & bit(r))) continue;
                const n = left[r] - Number(hand[0] === r) - Number(hand[1] === r);
                p[r] = n * (1 + Math.min(2, memory[i].age) * r * 0.07);
                total += p[r];
            }
            for (const r of ranks) p[r] /= total || 1;
            odds[i] = p;
            return p;
        }
        const expected = i => chance(i).reduce((sum, p, n) => sum + p * n, 0);
        const ending = remaining < board.alive.filter(Boolean).length;
        const moon = board.moon;
        let best = -Infinity, choice;
        for (const m of moves) {
            const {card, target, guess} = m;
            let keep = hand[0] === card ? hand[1] : hand[0], value = 0;
            if (target !== undefined) {
                const p = chance(target);
                const threat = 1 + players[target].wins * 0.13;
                if (card === 1) value = 8 * threat * p[guess] - 0.7;
                if (card === 2) value = ending ? 0 : 1.8 * (1 - Math.max(...p));
                if (card === 4 || card === 6) {
                    let win = 0, loss = 0;
                    for (const rank of ranks) {
                        const result = card === 4 ? distance(rank, moon) - distance(keep, moon) :
                            rank % 2 === guess ? 1 : -1;
                        if (result > 0) win += p[rank];
                        if (result < 0) loss += p[rank];
                    }
                    value = 7 * threat * win - 11 * loss;
                }
                if (card === 5) {
                    keep = expected(target);
                    value = threat * (keep - expected(vault)) * 0.44;
                }
            }
            if (card === 3) value = remaining ? 2.4 : 0;
            if (card === 7) { keep = moon; value = remaining ? -1 : 0; }
            if (card === 8) keep = expected(vault);
            value += keep * (ending ? 0.93 : 0.47) + random() * 0.75;
            if (value > best) { best = value; choice = m; }
        }
        return choice;
    }

    function utility(board, held, view) {
        const win = winner(board, held, view.first);
        const endsMatch = view.players[win].wins + 1 >= goal;
        if (win === view.seat) return endsMatch ? 3 : 1;
        return (endsMatch ? -1.5 : -0.08 * view.players[win].wins) - (board.alive[view.seat] ? 0 : 0.06);
    }

    function simulate(view, world, future, memory, publicMemory, left, move, seed) {
        const board = copyBoard(view.board), held = world.held.slice();
        const random = rng(seed);
        // The other seats start with public clues. Only the recipient of each
        // new private observation gets to use it on subsequent simulated turns.
        const knowledge = seats.map(i => (i === view.seat ? memory : publicMemory).map(c => ({...c})));
        const counts = left.slice(), notes = [];
        let actor = view.seat, alive = board.alive.filter(Boolean).length;
        for (let t = 0; ; t++) {
            const draw = t ? future[t - 1] : view.hand[1];
            if (t) move = rolloutMove(board, actor, [held[actor], draw], future.length - t,
                knowledge[actor], counts, view.players, random);
            notes.length = 0;
            const event = resolve(board, held, actor, draw, move, (i, note) => { notes[i] = note; });
            if (event.out !== undefined) alive--;
            if (t === future.length || alive === 1) break;
            for (const i of seats) if (board.alive[i]) observe(knowledge[i], event, i, notes[i]);
            leftAfter(counts, event);
            actor = nextSeat(board, actor);
            board.wards[actor] = false;
        }
        return utility(board, held, view);
    }

    function botMove(view) {
        if (view.options.length < 2) return view.options[0] ?? null;
        const memory = clues(view), publicMemory = clues(view, true);
        const left = remainingCounts(view);
        const {worlds, total} = distributions(view, memory, left);
        if (!worlds.length) throw Error('找不到符合已知線索的留牌組合');
        const possible = seats.map(() => 0);
        for (const {held} of worlds) for (const i of seats) if (held[i]) possible[i] |= bit(held[i]);
        const moves = view.options.filter(({card, target, guess}) => {
            if (guess === undefined) return true;
            const mask = card === 1 ? bit(guess) : guess ? odd : even;
            return possible[target] & mask;
        });
        const values = moves.map(() => 0);
        // Pair all actions with the same unknown cards and policy tie-breaks.
        // Never use the actual shuffle seed or inspect the real pile.
        let hash = view.hand[0] + 31 * view.hand[1] + view.round * 997;
        for (const e of view.events) hash = (Math.imul(hash, 31) + e.card + 1) >>> 0;
        const random = rng(hash);
        const samples = 56;
        let index = 0;
        for (let n = 0; n < (view.remaining ? samples : worlds.length); n++) {
            if (!view.remaining) {
                // On the final turn, resolve every feasible allocation exactly.
                const world = worlds[n];
                for (const [j, move] of moves.entries()) {
                    const held = world.held.slice(), board = copyBoard(view.board);
                    resolve(board, held, view.seat, view.hand[1], move, () => {});
                    values[j] += world.weight * utility(board, held, view);
                }
                continue;
            }
            const threshold = (n + random()) * total / samples;
            while (index + 1 < worlds.length && worlds[index].upto < threshold) index++;
            const world = worlds[index];
            const counts = left.slice(), future = [];
            for (const rank of world.held) if (rank) counts[rank]--;
            counts[view.hand[1]]--;
            for (const rank of ranks) for (let i = 0; i < counts[rank]; i++) future.push(rank);
            shuffle(future, random);
            const seed = Math.floor(random() * 4294967296);
            for (const [j, move] of moves.entries())
                values[j] += simulate(view, world, future, memory, publicMemory, left, move, seed);
        }
        const best = Math.max(...values);
        const ties = moves.filter((_, i) => values[i] >= best - 1e-9);
        return ties[Math.floor(random() * ties.length)];
    }

    const api = {cards, ranks, goal, vault, title, forced, clues, remainingCounts, Match, botMove};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else window.MoonLetters = api;
})();
