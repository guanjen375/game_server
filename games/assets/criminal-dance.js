(() => {
    'use strict';
    const cards = {
        finder: {name: '第一發現者', count: 1, mark: '現', group: '開場', text: '拿到這張牌的人先手，第一手必須打出它。'},
        culprit: {name: '犯人', count: 1, mark: '犯', group: '身分', text: '只剩這一張時才能打出。逃脫成功，你和已亮牌的共犯各得 2 分。'},
        detective: {name: '偵探', count: 4, mark: '探', group: '調查', text: '手牌剩三張以內（含此牌）可指認一人。對方持有犯人且沒有不在場證明，就破案得 2 分。四張時打出沒有效果。'},
        alibi: {name: '不在場證明', count: 5, mark: '證', group: '身分', text: '和犯人同在手中時，可以避開偵探的指認。打出後失去保護。'},
        accomplice: {name: '共犯', count: 2, mark: '共', group: '身分', text: '打出後，本局一直是共犯。犯人逃脫時一起得分，被捕時一起得 0 分。'},
        witness: {name: '目擊者', count: 3, mark: '目', group: '調查', text: '選一人，私下察看對方現在的全部手牌。可以在自己的線索簿重看。'},
        dog: {name: '神犬', count: 1, mark: '犬', group: '調查', text: '從一人手中隨機翻出一張牌。翻到犯人得 3 分，否則棄掉翻出的牌，對方接走神犬。'},
        trade: {name: '交易', count: 4, mark: '易', group: '換手', text: '選一名有牌的人。雙方各暗選一張手牌，同時交給對方。手上已經沒有牌時略過。'},
        exchange: {name: '情報交換', count: 4, mark: '遞', group: '換手', text: '每人暗選一張原有手牌，同時交給左手邊。空手的人仍可以收牌。'},
        rumor: {name: '謠言', count: 5, mark: '聞', group: '換手', text: '每人從右手邊隨機抽一張原有手牌。大家同時換手，空手的人仍可以抽牌。'},
        civilian: {name: '普通人', count: 2, mark: '民', group: '市民', text: '打出後，直接輪到下一位有手牌的人。'}
    };
    const required = ['finder', 'culprit', 'detective', 'alibi', 'accomplice'];
    const seats = [0, 1, 2, 3];
    const left = seat => (seat + 1) % 4;
    const goal = 5;

    function randomSource(seed) {
        let state = seed >>> 0;
        return () => {
            state = (state + 0x6d2b79f5) >>> 0;
            let n = Math.imul(state ^ state >>> 15, 1 | state);
            n ^= n + Math.imul(n ^ n >>> 7, 61 | n);
            return ((n ^ n >>> 14) >>> 0) / 4294967296;
        };
    }
    function shuffle(items, random) {
        for (let i = items.length - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1));
            [items[i], items[j]] = [items[j], items[i]];
        }
        return items;
    }
    function deal(random) {
        const extra = [];
        for (const [kind, card] of Object.entries(cards)) {
            const count = card.count - Number(required.includes(kind));
            extra.push(...Array(count).fill(kind));
        }
        const pack = shuffle(required.concat(shuffle(extra, random).slice(0, 11)), random);
        return seats.map(i => pack.slice(4 * i, 4 * i + 4));
    }

    class Match {
        constructor(players, {seed = Math.floor(Math.random() * 4294967296), round = 1, scores = [0, 0, 0, 0]} = {}) {
            if (players.length !== 4) throw Error('犯人在跳舞需要四席');
            this.seed = seed;
            this.random = randomSource(seed);
            this.players = players;
            this.hands = deal(this.random);
            this.round = round;
            this.startScores = scores.slice();
            this.accomplices = seats.map(() => false);
            this.actor = this.hands.findIndex(hand => hand.includes('finder'));
            this.turnNo = 0;
            this.pending = null;
            this.result = null;
            this.events = [];
            this.actions = [];
        }

        nextRound() {
            if (!this.result) throw Error('本局仍在進行');
            return new Match(this.players, this.result.champions.length ? {} :
                {round: this.round + 1, scores: this.result.scores});
        }

        waiting() {
            if (this.result) return [];
            if (!this.pending) return [this.actor];
            return this.pending.givers.filter(i => this.pending.picks[i] === undefined);
        }

        options(seat) {
            if (!this.waiting().includes(seat)) return [];
            const hand = this.hands[seat];
            if (this.pending) return [...new Set(hand)].map(card => ({type: 'give', card}));
            if (this.turnNo === 0) return [{type: 'play', card: 'finder'}];
            const others = seats.filter(i => i !== seat);
            const moves = [];
            for (const card of new Set(hand)) {
                if (card === 'culprit' && hand.length !== 1) continue;
                let targets = [];
                if (card === 'witness' || (card === 'detective' && hand.length <= 3)) targets = others;
                if (card === 'dog' || (card === 'trade' && hand.length > 1)) targets = others.filter(i => this.hands[i].length);
                if (targets.length) {
                    for (const target of targets) moves.push({type: 'play', card, target});
                } else moves.push({type: 'play', card});
            }
            return moves;
        }

        event(type, fields = {}, only = null) {
            this.events.push({turnNo: this.turnNo, type, ...fields, only});
        }

        move(seat, input) {
            if (!input || typeof input !== 'object') return false;
            const move = this.options(seat).find(m => m.type === input.type && m.card === input.card && m.target === input.target);
            if (!move) return false;
            this.actions.push({seat, ...move});
            if (move.type === 'give') {
                this.pending.picks[seat] = move.card;
                if (!this.waiting().length) this.exchange();
                return true;
            }
            const {card, target} = move;
            const hand = this.hands[seat];
            hand.splice(hand.indexOf(card), 1);
            this.turnNo++;
            this.event('play', {seat, card, ...(target === undefined ? {} : {target})});
            switch (card) {
            case 'culprit':
                this.finish('escape', seat, seat);
                break;
            case 'accomplice':
                this.accomplices[seat] = true;
                break;
            case 'detective':
                if (target !== undefined) {
                    const suspect = this.hands[target];
                    if (suspect.includes('culprit') && !suspect.includes('alibi')) this.finish(card, seat, target);
                    else this.event('miss', {target});
                }
                break;
            case 'witness':
                if (target !== undefined) this.event('sight', {target, cards: this.hands[target].slice()}, seat);
                break;
            case 'dog':
                if (target !== undefined) {
                    const suspect = this.hands[target];
                    const [discard] = suspect.splice(Math.floor(this.random() * suspect.length), 1);
                    this.event('sniff', {target, card: discard});
                    if (discard === 'culprit') this.finish(card, seat, target);
                    else suspect.push('dog');
                }
                break;
            case 'trade':
                if (target !== undefined) this.pending = {card, givers: [seat, target], picks: {}};
                break;
            case 'exchange':
            case 'rumor': {
                const givers = seats.filter(i => this.hands[i].length);
                this.pending = {card, givers, picks: {}};
                if (card === 'rumor') {
                    for (const i of givers) {
                        const h = this.hands[i];
                        this.pending.picks[i] = h[Math.floor(this.random() * h.length)];
                    }
                    this.exchange();
                    return true;
                }
                break;
            }
            }
            if (!this.result && !this.pending) this.endTurn();
            return true;
        }

        exchange() {
            const {card, givers, picks} = this.pending;
            // Take from every original hand before delivering anything, including to empty seats.
            for (const i of givers) this.hands[i].splice(this.hands[i].indexOf(picks[i]), 1);
            this.event('swapped', {card, seats: givers.slice()});
            for (const i of givers) {
                const target = card === 'trade' ? givers.find(other => other !== i) : left(i);
                this.hands[target].push(picks[i]);
                this.event('sent', {target, card: picks[i]}, i);
                this.event('received', {target: i, card: picks[i]}, target);
            }
            this.pending = null;
            this.endTurn();
        }

        endTurn() {
            do { this.actor = left(this.actor); } while (!this.hands[this.actor].length);
        }

        finish(reason, actor, culprit) {
            const escaped = reason === 'escape';
            const points = seats.map(i => {
                if (i === culprit || this.accomplices[i]) return escaped ? 2 : 0;
                if (escaped) return 0;
                return i === actor ? (reason === 'dog' ? 3 : 2) : 1;
            });
            const scores = this.startScores.map((value, i) => value + points[i]);
            const top = Math.max(...scores);
            const champions = top >= goal ? seats.filter(i => scores[i] === top) : [];
            this.result = {reason, actor, culprit, points, scores, champions};
        }

        view(seat) {
            const turn = this.waiting();
            const options = this.options(seat);
            const pending = this.pending;
            const recipient = pending?.givers.includes(seat) ?
                (pending.card === 'trade' ? pending.givers.find(i => i !== seat) : left(seat)) : null;
            return {
                native: true, round: this.round, over: !!this.result, seat, actor: this.actor,
                turnNo: this.turnNo, turn, decision: options.length ? this.turnNo + '/' + (pending?.card || 'play') : null,
                phase: pending?.card || 'play', recipient, submitted: pending?.picks[seat] ?? null,
                hand: this.hands[seat].slice(), options, result: this.result,
                players: this.players.map((p, i) => ({
                    name: p.name, ai: p.ai, count: this.hands[i].length, accomplice: this.accomplices[i],
                    score: (this.result?.scores || this.startScores)[i]
                })),
                events: this.events.filter(e => e.only === null || e.only === seat).map(({only, ...e}) => e)
            };
        }

        record() {
            return {
                rulesVersion: 1, finished: !!this.result, seed: this.seed, round: this.round,
                startScores: this.startScores, result: this.result,
                players: Object.fromEntries(this.players.map((p, i) => [i, {name: p.name, ai: p.ai}])),
                actions: this.actions
            };
        }
    }

    // Use only this seat's observations. A hidden transfer can invalidate an earlier sighting.
    function suspicion(view) {
        const odds = seats.map(() => 1);
        for (const e of view.events) {
            if (e.type === 'swapped') {
                for (const i of e.seats) {
                    odds[i] = 1;
                    if (e.card !== 'trade') odds[left(i)] = 1;
                }
            } else if (e.type === 'sight') odds[e.target] = e.cards.includes('culprit') ? 9 : 0;
            else if (e.type === 'sent' && e.card === 'culprit') odds[e.target] = 9;
            else if (e.type === 'miss') odds[e.target] *= 0.5;
        }
        return odds;
    }

    function botMove(view) {
        const {seat, hand, options} = view;
        if (options.length < 2) return options[0];
        const ally = view.players[seat].accomplice, holds = hand.includes('culprit');
        const odds = suspicion(view);
        function value({type, card, target}) {
            if (type === 'give') {
                if (card === 'culprit') return ally || hand.includes('alibi') || hand.length <= 2 ? -7 : 4;
                if (card === 'alibi') return holds ? -6 : 1;
                return ({civilian: 5, accomplice: ally ? 5 : 2, rumor: 3, exchange: 3, trade: 2, witness: 1, dog: -3, detective: -3})[card] ?? 0;
            }
            const count = view.players[target]?.count || 0;
            const chance = !count || holds ? 0 : odds[target];
            switch (card) {
            case 'culprit': return 100;
            case 'detective': return target === undefined ? -3 : (ally ? 2 - chance * 2 : 1 + chance * 3);
            case 'dog': return ally ? 1 - chance : 2 + 6 * chance / Math.max(1, count);
            case 'accomplice': return ally ? 2 : holds || view.players.some((p, i) => p.count === 1 && odds[i] > 1) ? 12 : 0;
            case 'witness': return 5 + count / 2;
            case 'trade': return holds && hand.length === 2 ? 0 : 3 + chance / 2;
            case 'exchange': case 'rumor': return holds && hand.length <= 2 ? -2 : 3;
            case 'alibi': return holds && hand.length > 2 ? -4 : 2;
            default: return 2;
            }
        }
        // Seat-relative order breaks ties without giving earlier seats a permanent bias.
        const order = m => m.target === undefined ? 0 : (m.target - seat + 4) % 4;
        return options.slice().sort((a, b) => value(b) - value(a) || order(a) - order(b))[0];
    }

    const api = {cards, goal, Match, botMove};
    if (typeof module === 'object' && module.exports) module.exports = api;
    else window.CriminalDance = api;
})();
