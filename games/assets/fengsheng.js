// Five-player hidden-identity The Message (風聲 · 兩紅兩藍一醬油) rules engine and clue-based BOT AI.
(() => {
    'use strict';
    const D = typeof module === 'object' ? require('./fengsheng-data.js') : window.FengshengData;
    const { cards, heroes, agents, roles, camps, campColors, probeKinds, secretMissions, colorLabel } = D;

    const choice = (key, label, score = 0, detail = {}) => ({ key: String(key), label, score, ...detail });
    const cardSummary = (id) => {
        const c = cards[id];
        return '【' + (c.probeTitle || c.name) + '】(' + colorLabel(c.color) + '·' + c.delivery + ')';
    };

    class Match {
        constructor(seats, seed = (Math.random() * 0x100000000) >>> 0) {
            if (seats.length !== 5) throw Error('風聲須五個座位');
            this.seed = seed >>> 0;
            this.rng = this.seed || 1;
            const dealtRoles = this.shuffle(roles.slice());
            this.players = seats.map((s, i) => ({
                i,
                name: s.name,
                ai: !!s.ai,
                role: dealtRoles[i],
                camp: camps[dealtRoles[i]],
                hero: null,
                female: false,
                concealed: false,
                hand: [],
                intel: [],
                kills: [],
                usedQizu: false,
                usedOnce: {},
                usedTurn: {},
                alive: true
            }));
            this.publicClues = seats.map(() => ({
                confirmed: null,
                excluded: new Set(),
                tookColor: { 紅: 0, 藍: 0, 黑: 0 },
                deniedColor: { 紅: 0, 藍: 0 },
                rejectedOpen: { 紅: 0, 藍: 0 },
                hostile: new Array(5).fill(0),
                helpful: new Array(5).fill(0),
                sentColorTo: seats.map(() => ({ 紅: 0, 藍: 0 }))
            }));
            this._inferCacheKey = '';
            this._inferCache = [null, null, null, null, null];
            this.pile = this.shuffle(cards.map((c) => c.id));
            this.discard = [];
            this.events = [];
            this.actions = [];
            this.serial = 0;
            this.sequence = 0;
            this.currentUseId = null;
            this.phase = '選將';
            this.turn = 0;
            this.turnNo = 0;
            this.transit = null;
            this.lockedSeats = new Set();
            this.luredSeats = new Set();
            this.winner = null;
            this.winReason = '';
            this.prompt = null;
            this.draftSeat = this.nextHuman();
            if (this.draftSeat < 0) this.launch();
        }

        random() {
            this.rng = (Math.imul(1664525, this.rng) + 1013904223) >>> 0;
            return this.rng / 4294967296;
        }

        shuffle(xs) {
            for (let i = xs.length - 1; i > 0; i--) {
                const j = Math.floor(this.random() * (i + 1));
                [xs[i], xs[j]] = [xs[j], xs[i]];
            }
            return xs;
        }

        nextHuman() {
            return this.players.findIndex((p) => !p.ai && !p.hero);
        }

        available() {
            return {
                heroes: agents.filter((a) => !this.players.some((p) => p.hero === a.name)).map((a) => a.name)
            };
        }

        assignHero(p, hero) {
            const h = heroes[hero];
            p.hero = hero;
            p.female = h.female;
            p.concealed = !!h.stealth;
        }

        launch() {
            const a = this.available();
            this.shuffle(a.heroes);
            for (const p of this.players) {
                if (!p.hero) this.assignHero(p, a.heroes.pop());
            }
            this.event('deal', this.players[0], '五人暗身分就位（兩紅、兩藍、一醬油），每人配發 3 張起始手牌');
            for (const p of this.players) this.draw(p, 3, true);
            this.turn = 0;
            this.driver = this.run();
            this.resume();
        }

        move(seat, m) {
            if (!m || typeof m !== 'object' || this.winner) return false;
            if (this.phase === '選將' && !this.driver) {
                const a = this.available();
                if (seat !== this.draftSeat || !a.heroes.includes(m.hero))
                    return false;
                this.assignHero(this.players[seat], m.hero);
                this.actions.push({ seat, hero: m.hero });
                this.serial++;
                this.draftSeat = this.nextHuman();
                if (this.draftSeat < 0) this.launch();
                return true;
            }
            if (!this.prompt || seat !== this.prompt.seat) return false;
            if (!this.prompt.options.some((o) => o.key === m.key)) return false;
            this.actions.push({ seat, key: m.key });
            this.serial++;
            this.resume(m.key);
            return true;
        }

        resume(key) {
            this.prompt = null;
            const step = this.driver.next(key);
            if (!step.done && !this.winner) this.prompt = step.value;
        }

        tieHash(extra = 0) {
            let h =
                (this.seed ^
                    Math.imul(this.serial + 1, 0x9e3779b1) ^
                    Math.imul((this.prompt?.seat ?? 0) + 1, 0x85ebca6b) ^
                    Math.imul(extra + 1, 0xc2b2ae35)) >>>
                0;
            h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
            h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
            return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
        }

        bot() {
            const opts = this.prompt.options;
            let bestScore = -Infinity;
            for (const o of opts) {
                if (o.score > bestScore) bestScore = o.score;
            }
            let pick = opts[0];
            let bestKey = -Infinity;
            for (let i = 0; i < opts.length; i++) {
                const o = opts[i];
                if (o.score >= bestScore - 0.15) {
                    const k = o.score + this.tieHash(i) * 0.2;
                    if (k > bestKey) {
                        bestKey = k;
                        pick = o;
                    }
                }
            }
            return { key: pick.key };
        }

        *ask(p, text, options, extra = {}) {
            if (!p?.alive || this.winner || !options.length) return null;
            return yield { seat: p.i, text, options, ...extra };
        }

        event(kind, p, text, detail = {}) {
            const id = ++this.sequence;
            if (kind === 'card' || kind === 'transmit') this.currentUseId = id;
            this.events.push({
                id,
                turnNo: this.turnNo,
                useId: this.currentUseId,
                kind,
                seat: p?.i ?? null,
                text,
                ...detail
            });
            return id;
        }

        heroCollectsColorAsBystander(hero, color) {
            if (color === '紅') {
                return ['老槍', '老鬼', '情報處長', '閃靈', '老金', '六姐', '致命香水'].includes(hero);
            }
            if (color === '藍') {
                return ['譯電員', '情報處長', '老鬼', '閃靈', '老金', '六姐', '致命香水'].includes(hero);
            }
            return false;
        }

        inferRoles(viewer) {
            const n = this.players.length;
            const aliveMask = this.players.map((p) => (p.alive ? '1' : '0')).join('');
            const cacheKey = this.sequence + ':' + aliveMask + ':' + (this.winner || '');
            if (this._inferCacheKey !== cacheKey) {
                this._inferCacheKey = cacheKey;
                this._inferCache = [null, null, null, null, null];
            }
            if (this._inferCache[viewer.i]) return this._inferCache[viewer.i];

            const basePool = { 潛伏戰線: 2, 軍情處: 2, 打醬油: 1 };
            const fixed = new Array(n).fill(null);
            for (let i = 0; i < n; i++) {
                const q = this.players[i];
                if (i === viewer.i || !q.alive || this.winner) fixed[i] = q.role;
                else if (this.publicClues[i]?.confirmed) fixed[i] = this.publicClues[i].confirmed;
                if (fixed[i] && basePool[fixed[i]] > 0) basePool[fixed[i]]--;
            }

            const unknownSeats = [];
            for (let i = 0; i < n; i++) {
                if (!fixed[i]) unknownSeats.push(i);
            }

            const totalPool = basePool.潛伏戰線 + basePool.軍情處 + basePool.打醬油;
            if (totalPool < unknownSeats.length) basePool.打醬油 += unknownSeats.length - totalPool;

            const allAssignments = [];
            const strictAssignments = [];
            const cur = fixed.slice();
            const dfs = (idx) => {
                if (idx === unknownSeats.length) {
                    const snap = cur.slice();
                    allAssignments.push(snap);
                    let ok = true;
                    for (const u of unknownSeats) {
                        if (this.publicClues[u]?.excluded.has(snap[u])) {
                            ok = false;
                            break;
                        }
                    }
                    if (ok) strictAssignments.push(snap);
                    return;
                }
                const seat = unknownSeats[idx];
                for (const r of ['潛伏戰線', '軍情處', '打醬油']) {
                    if (basePool[r] > 0) {
                        basePool[r]--;
                        cur[seat] = r;
                        dfs(idx + 1);
                        basePool[r]++;
                    }
                }
            };
            dfs(0);

            const candidates = strictAssignments.length ? strictAssignments : allAssignments;
            const weighted = [];
            let sumW = 0;

            for (const R of candidates) {
                let logW = 0;
                for (let i = 0; i < n; i++) {
                    const ri = R[i];
                    const pi = this.players[i];
                    const cl = this.publicClues[i];
                    if (!cl) continue;
                    const myCol = campColors[ri];
                    for (const col of ['紅', '藍']) {
                        const took = cl.tookColor?.[col] || 0;
                        const rej = cl.rejectedOpen?.[col] || 0;
                        const den = cl.deniedColor?.[col] || 0;
                        if (myCol === col) {
                            logW += 1.6 * took - 1.5 * rej - 0.2 * den;
                        } else if (ri === '打醬油') {
                            if (this.heroCollectsColorAsBystander(pi.hero, col)) {
                                logW += 0.85 * took - 0.55 * rej + 0.35 * den;
                            } else {
                                logW += -0.25 * took + 0.2 * rej + 0.45 * den;
                            }
                        } else {
                            logW += -0.95 * took + 0.35 * rej + 0.45 * den;
                        }
                    }
                    const redI = this.intelCount(pi, '紅');
                    const blueI = this.intelCount(pi, '藍');
                    if (redI >= 2 && blueI === 0 && ri === '潛伏戰線') logW += 0.65;
                    if (blueI >= 2 && redI === 0 && ri === '軍情處') logW += 0.65;

                    for (let j = 0; j < n; j++) {
                        if (i === j) continue;
                        const rj = R[j];
                        const pj = this.players[j];
                        const host = cl.hostile?.[j] || 0;
                        const help = cl.helpful?.[j] || 0;
                        if (ri !== '打醬油' && ri === rj) {
                            logW += 1.6 * help - 1.4 * host;
                        } else if (
                            ri === '打醬油' &&
                            rj !== '打醬油' &&
                            ((pi.hero === '禮服蒙面人' && pj.female) || (pi.hero === '大美女' && !pj.female))
                        ) {
                            logW += 1.1 * help - 0.9 * host;
                        } else {
                            logW += 0.3 * host - 0.75 * help;
                        }
                        const sent = cl.sentColorTo?.[j];
                        if (sent) {
                            for (const col of ['紅', '藍']) {
                                const sc = sent[col] || 0;
                                if (!sc) continue;
                                if (ri !== '打醬油' && ri === rj && campColors[ri] === col) logW += 1.45 * sc;
                                else if (campColors[rj] === col && ri !== rj) logW -= 1.0 * sc;
                            }
                        }
                    }
                }
                if (logW > 12) logW = 12;
                if (logW < -12) logW = -12;
                const w = Math.exp(logW);
                weighted.push({ roles: R, weight: w });
                sumW += w;
            }

            const probs = Array.from({ length: n }, () => ({ 潛伏戰線: 0, 軍情處: 0, 打醬油: 0 }));
            if (sumW > 0) {
                for (const item of weighted) {
                    item.weight /= sumW;
                    for (let i = 0; i < n; i++) {
                        probs[i][item.roles[i]] += item.weight;
                    }
                }
            }
            const res = { probs, weighted };
            this._inferCache[viewer.i] = res;
            return res;
        }

        roleProbs(viewer) {
            return this.inferRoles(viewer).probs;
        }

        jointProb(viewer, predicate) {
            const { weighted } = this.inferRoles(viewer);
            let s = 0;
            for (const item of weighted) {
                if (predicate(item.roles)) s += item.weight;
            }
            return s;
        }

        knownRoleOf(viewer, q) {
            if (!viewer || !q) return null;
            if (viewer.i === q.i || !q.alive || this.winner) return q.role;
            const clue = this.publicClues[q.i];
            if (clue?.confirmed) return clue.confirmed;
            const pr = this.roleProbs(viewer)[q.i];
            for (const r of ['潛伏戰線', '軍情處', '打醬油']) {
                if (pr[r] > 0.999) return r;
            }
            return null;
        }

        coWinSupport(p, q) {
            if (!p || !q || p.i === q.i || p.role !== '打醬油' || !q.alive) return 0;
            if (
                p.hero === '禮服蒙面人' &&
                q.female &&
                this.players.some((x) => x.i !== p.i && x.alive && x.female)
            ) {
                return 0.85;
            }
            if (
                p.hero === '大美女' &&
                !q.female &&
                this.intelCount(p, '黑') <= 1 &&
                this.players.some((x) => x.i !== p.i && x.alive && !x.female)
            ) {
                return 0.85;
            }
            return 0;
        }

        allyProb(p, q) {
            if (!p || !q) return 0;
            if (p.i === q.i) return 1;
            if (p.role === '打醬油') return this.coWinSupport(p, q);
            return this.roleProbs(p)[q.i][p.role] || 0;
        }

        ally(p, q) {
            if (!p || !q) return false;
            if (p.i === q.i) return true;
            return this.allyProb(p, q) >= 0.65;
        }

        ownColor(p) {
            if (!p) return null;
            if (campColors[p.role]) return campColors[p.role];
            if (p.role === '打醬油') {
                if (p.hero === '老槍') return '紅';
                if (p.hero === '譯電員') return '藍';
                if (p.hero === '情報處長') {
                    return this.intelCount(p, '藍') >= 2 ? '藍' : this.intelCount(p, '紅') > this.intelCount(p, '藍') ? '紅' : '藍';
                }
                if (p.hero === '致命香水') {
                    if (this.intelCount(p, '紅') === 0) return '紅';
                    if (this.intelCount(p, '藍') === 0) return '藍';
                    if (this.intelCount(p, '黑') === 0) return '黑';
                    return this.intelCount(p, '紅') <= this.intelCount(p, '藍') ? '紅' : '藍';
                }
                if (['閃靈', '老金', '老鬼', '六姐'].includes(p.hero)) {
                    return this.intelCount(p, '紅') <= this.intelCount(p, '藍') ? '紅' : '藍';
                }
            }
            return null;
        }

        suspectedOwnColor(viewer, q) {
            if (!q) return null;
            const pr = this.roleProbs(viewer)[q.i];
            if (pr.潛伏戰線 >= 0.6 && pr.潛伏戰線 > pr.軍情處) return '紅';
            if (pr.軍情處 >= 0.6 && pr.軍情處 > pr.潛伏戰線) return '藍';
            const red = this.intelCount(q, '紅'),
                blue = this.intelCount(q, '藍');
            if (red >= 1 && red > blue && pr.潛伏戰線 >= pr.軍情處) return '紅';
            if (blue >= 1 && blue > red && pr.軍情處 >= pr.潛伏戰線) return '藍';
            return null;
        }

        bystanderDangerScore(q) {
            const r = this.intelCount(q, '紅'),
                u = this.intelCount(q, '藍'),
                b = this.intelCount(q, '黑'),
                tot = q.intel.length;
            const redDead = this.players.filter((x) => !x.alive && x.role === '潛伏戰線').length;
            const blueDead = this.players.filter((x) => !x.alive && x.role === '軍情處').length;
            const othersDead = this.players.filter((x) => !x.alive && x.i !== q.i).length;
            switch (q.hero) {
                case '老槍':
                    return r >= 2 ? 15 : r === 1 ? 5 : 1;
                case '譯電員':
                    return u >= 2 ? 15 : u === 1 ? 5 : 1;
                case '情報處長':
                    return u >= 2 || r + u >= 3 ? 15 : r + u === 2 ? 6 : 1;
                case '老鬼':
                    return r + u >= 3 ? 15 : b >= 2 && q.hand.length >= 3 ? 9 : r + u === 2 ? 5 : 1;
                case '閃靈':
                    return (redDead >= 1 && this.players.some((x) => x.alive && this.intelCount(x, '黑') >= 2)) ||
                        (r + u >= 3 && r >= 1 && u >= 1)
                        ? 14
                        : redDead >= 1 || r + u >= 2
                          ? 6
                          : 1;
                case '老金':
                    return q.usedQizu && r + u >= 1 ? 15 : q.usedQizu || (r + u >= 3 && r >= 1 && u >= 1) ? 10 : 2;
                case '六姐':
                    return tot >= 4 && b < 2 ? 16 : tot === 3 ? 7 : 2;
                case '致命香水':
                    return tot >= 3 && (r >= 1) + (u >= 1) + (b >= 1) >= 2 ? 15 : tot >= 2 ? 5 : 1;
                case '怪盜九九':
                    return q.hand.length >= 7 ? 16 : q.hand.length === 6 ? 10 : q.hand.length >= 5 ? 4 : 1;
                case '貝雷帽':
                    return q.hand.length >= 5 ? 11 : q.hand.length === 4 ? 5 : 1;
                case '黑玫瑰':
                    return othersDead >= 1 ? 9 : 2;
                case '小馬哥':
                case '刀鋒':
                    return redDead >= 1 || blueDead >= 1 ? 9 : 2;
                case '職業殺手':
                    return this.players.some((x) => x.alive && x.i !== q.i && this.intelCount(x, '黑') >= 2) ? 11 : 3;
                case '禮服蒙面人':
                    return this.players.some(
                        (x) => x.alive && x.i !== q.i && x.female && (this.intelCount(x, '紅') >= 2 || this.intelCount(x, '藍') >= 2)
                    )
                        ? 12
                        : 2;
                case '大美女':
                    return b <= 1 &&
                        this.players.some(
                            (x) => x.alive && x.i !== q.i && !x.female && (this.intelCount(x, '紅') >= 2 || this.intelCount(x, '藍') >= 2)
                        )
                        ? 12
                        : 2;
                default:
                    return r + u >= 3 ? 14 : 2;
            }
        }

        doesCampWinBeatViewer(viewer, winnerSeat, campRole) {
            if (viewer.role === campRole) return false;
            if (viewer.role === '打醬油') {
                if (viewer.hero === '禮服蒙面人' && winnerSeat.female) return false;
                if (viewer.hero === '大美女' && !winnerSeat.female && this.intelCount(viewer, '黑') <= 1) return false;
            }
            return true;
        }

        playerWinDanger(viewer, q) {
            if (!q || !q.alive || q.i === viewer.i) return 0;
            const pr = this.roleProbs(viewer)[q.i];
            const r = this.intelCount(q, '紅'),
                u = this.intelCount(q, '藍');
            let danger = 0;
            if (this.doesCampWinBeatViewer(viewer, q, '潛伏戰線')) {
                if (r >= 2) danger += pr.潛伏戰線 * 16;
                else if (r === 1) danger += pr.潛伏戰線 * 3.5;
            }
            if (this.doesCampWinBeatViewer(viewer, q, '軍情處')) {
                if (u >= 2) danger += pr.軍情處 * 16;
                else if (u === 1) danger += pr.軍情處 * 3.5;
            }
            if (pr.打醬油 > 0) {
                danger += pr.打醬油 * this.bystanderDangerScore(q);
            }
            return danger;
        }

        bystanderIntelValue(p, color) {
            const r = this.intelCount(p, '紅'),
                u = this.intelCount(p, '藍'),
                b = this.intelCount(p, '黑'),
                tot = p.intel.length;
            if (color === '黑' && b >= 2) {
                if (p.hero === '老鬼' && p.hand.filter((id) => cards[id].color === '紅').length >= 3) return 28;
                return -42;
            }
            const nr = r + (color === '紅' ? 1 : 0),
                nu = u + (color === '藍' ? 1 : 0),
                nb = b + (color === '黑' ? 1 : 0),
                ntot = tot + 1;
            switch (p.hero) {
                case '老槍':
                    if (nr >= 3) return 28;
                    return color === '紅' ? 14 + r * 4 : color === '黑' ? -10 : 2.5;
                case '譯電員':
                    if (nu >= 3) return 28;
                    return color === '藍' ? 14 + u * 4 : color === '黑' ? -10 : 2.5;
                case '情報處長':
                    if (nu >= 3 || nr + nu >= 4) return 28;
                    return color === '藍' ? 14 + u * 4 : color === '紅' ? 11.5 + (r + u) * 2.5 : -10;
                case '老鬼':
                    if (nr + nu >= 4) return 28;
                    return color !== '黑' ? 13 + (r + u) * 3 : -10;
                case '閃靈':
                    if (nr >= 2 && nu >= 2) return 28;
                    if (color === '紅') return r < 2 ? 13.5 + (u >= 1 ? 2 : 0) : 3.5;
                    if (color === '藍') return u < 2 ? 13.5 + (r >= 1 ? 2 : 0) : 3.5;
                    return -11;
                case '老金':
                    if ((p.usedQizu && nr + nu >= 2) || (nr >= 2 && nu >= 2)) return 28;
                    if (p.usedQizu) return color !== '黑' ? 16 : -11;
                    if (color === '紅') return r < 2 ? 13 + (u >= 1 ? 2 : 0) : 3.5;
                    if (color === '藍') return u < 2 ? 13 + (r >= 1 ? 2 : 0) : 3.5;
                    return -11;
                case '六姐':
                    if (nb < 3 && ntot >= 5) return 28;
                    return color !== '黑' ? 13 + tot * 2.5 : b === 0 ? 7 + tot * 1.8 : tot >= 3 ? 5 : -4;
                case '致命香水':
                    if (nb < 3 && nr >= 1 && nu >= 1 && nb >= 1 && ntot >= 4) return 28;
                    if (color === '黑') return b === 0 ? 14 : -15;
                    if (color === '紅') return r === 0 ? 14.5 : tot < 4 ? 10.5 : 3.5;
                    return u === 0 ? 14.5 : tot < 4 ? 10.5 : 3.5;
                case '大美女': {
                    const hasMale = this.players.some((x) => x.i !== p.i && x.alive && !x.female);
                    if (!hasMale) {
                        if (nr + nu >= 3) return 28;
                        return color !== '黑' ? 13 + (r + u) * 3 : -12;
                    }
                    return color === '黑' ? (b === 0 ? -9 : -24) : 3;
                }
                case '怪盜九九':
                    return color === '黑' ? (b === 0 ? 4.5 : -10) : 3;
                case '禮服蒙面人':
                    return color === '黑' ? (b === 0 ? 1.5 : -9) : 3;
                default:
                    return color === '黑' ? -10.5 : 3;
            }
        }

        selfIntelValue(p, color) {
            if (p.role === '打醬油') return this.bystanderIntelValue(p, color);
            const myCol = campColors[p.role];
            const b = this.intelCount(p, '黑');
            if (color === myCol) {
                const cnt = this.intelCount(p, myCol);
                if (cnt >= 2) return 28;
                return 13.5 + cnt * 4.5;
            }
            if (color === '黑') {
                if (b >= 2) return -40;
                const heroBonus = this.hasSkill(p, '英雄') ? 4.5 : 0;
                return (b === 0 ? -8.5 : -15) + heroBonus;
            }
            const oppCnt = this.intelCount(p, color);
            return oppCnt === 0 ? 3.6 : 1.8;
        }

        handKeepValue(p, cardId, forAction = false) {
            const c = cards[cardId];
            let keep = 0;
            if (p.role === '打醬油') {
                if (p.hero === '怪盜九九' && forAction) {
                    keep += p.hand.length >= 5 ? 3.6 : 1.8;
                } else if (p.hero === '貝雷帽') {
                    const rH = p.hand.filter((id) => cards[id].color === '紅').length;
                    const uH = p.hand.filter((id) => cards[id].color === '藍').length;
                    if (c.color === '紅' && rH <= 2) keep += 4.2;
                    if (c.color === '藍' && uH <= 2) keep += 4.2;
                } else if (p.hero === '老鬼' && c.color === '紅' && this.intelCount(p, '黑') >= 1) {
                    const rH = p.hand.filter((id) => cards[id].color === '紅').length;
                    if (rH <= 3) keep += 2.8;
                }
            }
            if (c.name === '識破') {
                const cnt = p.hand.filter((id) => cards[id].name === '識破').length;
                keep += cnt <= 1 ? 2.2 : 1.0;
            } else if (c.name === '燒毀') {
                keep += this.intelCount(p, '黑') >= 1 ? 2.0 : 0.8;
            } else if (c.name === '破譯') {
                keep += 1.0;
            } else if (c.name === '鎖定') {
                const cnt = p.hand.filter((id) => cards[id].name === '鎖定').length;
                keep += cnt <= 1 ? 0.9 : 0.3;
            } else if (c.name === '截獲') {
                keep += 0.8;
            } else if (c.name === '調虎離山' || c.name === '退回') {
                keep += 0.4;
            }
            if (forAction) {
                const myCol = this.ownColor(p);
                if (myCol && myCol !== '黑' && c.color === myCol) {
                    const ownCnt = p.hand.filter((id) => cards[id].color === myCol).length;
                    keep += ownCnt <= 1 ? 2.1 : 0.7;
                }
            }
            return keep;
        }

        bystanderWouldWinWith(q, color) {
            const r = this.intelCount(q, '紅') + (color === '紅' ? 1 : 0);
            const u = this.intelCount(q, '藍') + (color === '藍' ? 1 : 0);
            const b = this.intelCount(q, '黑') + (color === '黑' ? 1 : 0);
            const tot = q.intel.length + 1;
            if (b >= 3) return false;
            switch (q.hero) {
                case '老槍':
                    return r >= 3;
                case '譯電員':
                    return u >= 3;
                case '情報處長':
                    return u >= 3 || r + u >= 4;
                case '老鬼':
                    return r + u >= 4;
                case '閃靈':
                    return r >= 2 && u >= 2;
                case '老金':
                    return (q.usedQizu && r + u >= 2) || (r >= 2 && u >= 2);
                case '六姐':
                    return tot >= 5;
                case '致命香水':
                    return r >= 1 && u >= 1 && b >= 1 && tot >= 4;
                default:
                    return false;
            }
        }

        attackTargetScore(actor, q, { lethalBonus = true, checkJiuji = false } = {}) {
            if (!q || !q.alive || q.i === actor.i) return -30;
            const pr = this.roleProbs(actor)[q.i];
            const pAlly = this.allyProb(actor, q);
            if (pAlly >= 0.72) return -22;
            const qBlack = this.intelCount(q, '黑');
            const danger = this.playerWinDanger(actor, q);
            let score = 0;

            if (actor.role === '打醬油') {
                if (this.coWinSupport(actor, q) >= 0.5) return -18;
                score = 4.5 + danger * 0.7;
                const redDead = this.players.filter((x) => !x.alive && x.role === '潛伏戰線').length;
                const blueDead = this.players.filter((x) => !x.alive && x.role === '軍情處').length;
                if (actor.hero === '閃靈') score += pr.潛伏戰線 * 5;
                if (actor.hero === '小馬哥' || actor.hero === '刀鋒') {
                    if (redDead === 0 && blueDead >= 1) score += pr.潛伏戰線 * 5;
                    else if (blueDead === 0 && redDead >= 1) score += pr.軍情處 * 5;
                    else score += 2.5;
                }
                if (actor.hero === '黑玫瑰') score += 3.5;
                if (actor.hero === '職業殺手' || actor.hero === '刀鋒') {
                    if (qBlack >= 2 && lethalBonus) score += 9;
                    else if (qBlack === 1) score += 3.2;
                } else if (qBlack >= 2 && lethalBonus) {
                    score += 4.0;
                } else if (qBlack === 1 && danger >= 6) {
                    score += 1.5;
                }
            } else {
                const oppRole = actor.role === '潛伏戰線' ? '軍情處' : '潛伏戰線';
                const pOpp = pr[oppRole] || 0;
                const pBys = pr.打醬油 || 0;
                score = pOpp * 8.0 + pBys * 4.8 - pAlly * 12.0 + danger * 0.75;
                // Only focus-fire high-black targets once they are likely enemies or actively dangerous;
                // never dogpile an unexposed player (pAlly >= 0.18, low danger) just because they took 1 Black earlier!
                if (pAlly <= 0.14 || danger >= 8) {
                    if (qBlack >= 2 && lethalBonus) score += 6.5;
                    else if (qBlack === 1) score += 2.2;
                } else {
                    if (qBlack >= 2) score -= 4.5;
                    else if (qBlack === 1) score -= 0.8;
                }
            }

            if (checkJiuji && q.concealed && this.hasSkill(q, '就計') && qBlack < 2 && danger < 10) {
                score -= 1.8;
            }
            if (
                qBlack < 2 &&
                (this.hasSkill(q, '英雄') || this.hasSkill(q, '英雄本色') || this.hasSkill(q, '陽謀'))
            ) {
                score -= 1.4;
            }
            score += Math.min(q.hand.length, 5) * 0.12;
            return score;
        }

        recipientOutcomeValue(sender, q, color) {
            if (q.i === sender.i) return this.selfIntelValue(sender, color);
            const pr = this.roleProbs(sender)[q.i];
            const pAlly = this.allyProb(sender, q);
            if (color === '黑') {
                if (pr.打醬油 >= 0.15 && this.bystanderWouldWinWith(q, '黑')) {
                    return -32 * pr.打醬油;
                }
                return this.attackTargetScore(sender, q, { lethalBonus: true });
            }
            if (pr.打醬油 >= 0.12 && this.bystanderWouldWinWith(q, color)) {
                if (pr.打醬油 >= 0.35) return -34;
            }
            const campOfCol = color === '紅' ? '潛伏戰線' : '軍情處';
            const qColCnt = this.intelCount(q, color);
            let val = 0;
            if (!this.doesCampWinBeatViewer(sender, q, campOfCol)) {
                const pPartner = sender.role === '打醬油' ? pr[campOfCol] : pAlly;
                if (qColCnt >= 2) val += pPartner * 22;
                else val += pPartner * (9.5 + qColCnt * 5.0);
                const oppCamp = campOfCol === '潛伏戰線' ? '軍情處' : '潛伏戰線';
                val += pr[oppCamp] * 0.4;
            } else {
                if (qColCnt >= 2 && pr[campOfCol] > 0.04) return -38;
                val -= pr[campOfCol] * (6.0 + qColCnt * 4.5);
                val += pAlly * 1.2;
            }
            if (pr.打醬油 > 0 && this.heroCollectsColorAsBystander(q.hero, color)) {
                const bysPen = this.bystanderWouldWinWith(q, color)
                    ? 30
                    : this.bystanderDangerScore(q) >= 12
                      ? 14
                      : 3.5;
                val -= pr.打醬油 * bysPen;
            }
            return val;
        }

        lockTargetScore(p, q, remainingHand) {
            if (!q || !q.alive || q.i === p.i || this.lockedSeats.has(q.i)) return -30;
            const nxt = this.nextSeat(p.i, 1, (x) => x.i === p.i || !this.luredSeats.has(x.i));
            const hasBlackDirect = remainingHand.some((id) => cards[id].color === '黑' && cards[id].delivery === '直達');
            const hasBlackOpen = remainingHand.some((id) => cards[id].color === '黑' && cards[id].delivery === '文本');
            const hasBlackCipher = remainingHand.some((id) => cards[id].color === '黑' && cards[id].delivery === '密電');

            let best = -20;
            // Plan A: Offensive lock with Black follow-up
            if (hasBlackDirect || hasBlackOpen || (hasBlackCipher && nxt?.i === q.i)) {
                const reachWeight = hasBlackDirect || hasBlackOpen ? 1.0 : 0.85;
                best = Math.max(best, 3.6 + reachWeight * this.attackTargetScore(p, q, { lethalBonus: true, checkJiuji: true }));
            } else if (hasBlackCipher) {
                best = Math.max(best, 1.4 + 0.55 * this.attackTargetScore(p, q, { lethalBonus: true, checkJiuji: true }));
            }

            // Plan B: Escort lock on teammate / co-winner to guarantee delivery & immunize against 調虎離山
            const pAlly = this.allyProb(p, q);
            const prQ = this.roleProbs(p)[q.i];
            if (pAlly >= 0.6 && this.intelCount(q, '黑') < 2 && (prQ.打醬油 || 0) * this.bystanderDangerScore(q) < 6) {
                for (const col of ['紅', '藍']) {
                    const campOfCol = col === '紅' ? '潛伏戰線' : '軍情處';
                    if (this.doesCampWinBeatViewer(p, q, campOfCol)) continue;
                    const pFit = p.role === '打醬油' ? prQ[campOfCol] : pAlly;
                    if (pFit < 0.6) continue;
                    const hasDirectCol = remainingHand.some((id) => cards[id].color === col && cards[id].delivery === '直達');
                    const hasNextCol = nxt?.i === q.i && remainingHand.some((id) => cards[id].color === col);
                    if (!hasDirectCol && !hasNextCol) continue;
                    const qCnt = this.intelCount(q, col);
                    const escort =
                        qCnt >= 2
                            ? 16.0 * pFit
                            : hasNextCol && !hasDirectCol
                              ? (10.8 + qCnt * 2.5) * pFit
                              : qCnt === 1
                                ? 10.2 * pFit
                                : 6.5 * pFit;
                    best = Math.max(best, escort);
                }
            }
            return best;
        }

        probeTargetScore(p, q, spec) {
            if (!q || !q.alive || q.i === p.i) return -30;
            const pr = this.roleProbs(p)[q.i];
            const pHit = pr[spec.targetRole] || 0;
            const alreadyConfirmed = !!this.publicClues[q.i]?.confirmed || pHit > 0.999;
            const alreadyExcluded = !!this.publicClues[q.i]?.excluded.has(spec.targetRole) || pHit < 0.001;
            const jiujiPen = q.concealed && this.hasSkill(q, '就計') ? -1.6 : 0;
            const kaowenBonus = this.hasSkill(p, '拷問') && q.hand.length > 0 && this.allyProb(p, q) < 0.35 ? 2.8 : 0;

            if (alreadyExcluded) {
                return kaowenBonus > 0 ? 4.5 + kaowenBonus + jiujiPen : -8;
            }
            if (alreadyConfirmed) {
                const pAlly = this.allyProb(p, q);
                if (spec.effect === 'draw') {
                    return pAlly >= 0.7 ? 7.8 + kaowenBonus : -9;
                }
                if (q.hand.length === 0) return -6;
                return pAlly <= 0.25
                    ? 7.5 + (q.hand.length <= 2 ? 1.5 : 0) + this.playerWinDanger(p, q) * 0.2 + kaowenBonus + jiujiPen
                    : -9;
            }

            // Genuinely uncertain seat for spec.targetRole: high info gain!
            const infoGain = 4 * pHit * (1 - pHit); // peaks at 1.0 when pHit = 0.5
            const targetIsMyCamp = p.role !== '打醬油' && spec.targetRole === p.role;
            let score = 7.4 + infoGain * 2.2 + kaowenBonus + jiujiPen;
            if (spec.effect === 'draw') {
                score += targetIsMyCamp ? 1.8 : -1.2 - this.playerWinDanger(p, q) * 0.15;
            } else {
                if (q.hand.length === 0) score -= 1.2;
                score += targetIsMyCamp ? (q.hand.length >= 3 ? 0.2 : -1.0) : 1.6 + this.playerWinDanger(p, q) * 0.15;
            }
            return score;
        }

        burnTargetScore(actor, q) {
            if (!q || !q.alive || this.intelCount(q, '黑') <= 0) return -30;
            const b = this.intelCount(q, '黑');
            if (q.i === actor.i) {
                if (actor.role === '打醬油' && actor.hero === '致命香水' && b === 1) return -8;
                if (actor.role === '打醬油' && actor.hero === '大美女') return 14 + b * 4;
                return b >= 2 ? 16.5 : 10.2;
            }
            const pAlly = this.allyProb(actor, q);
            if (pAlly >= 0.6) {
                return (b >= 2 ? 15.5 : 9.5) * pAlly;
            }
            return -14;
        }

        directSendTargetScore(p, q, cardId) {
            if (!q || !q.alive || q.i === p.i) return -35;
            const c = cards[cardId];
            const col = c.color;
            const keepPen = this.handKeepValue(p, cardId, false) * 0.45;
            const locked = this.lockedSeats.has(q.i);

            if (col === '黑') {
                if (this.allyProb(p, q) >= 0.6) return -28;
                if (locked) {
                    return 9.2 + this.attackTargetScore(p, q, { lethalBonus: true }) - keepPen;
                }
                const selfVal = this.selfIntelValue(p, '黑');
                if (selfVal <= -30) return -32;
                const qBlack = this.intelCount(q, '黑');
                const suyiRisk = q.concealed && this.hasSkill(q, '速譯') ? 0.85 : 0;
                const pAccept = suyiRisk ? 0.05 : qBlack >= 2 ? 0.08 : qBlack === 1 ? 0.22 : 0.35;
                const hitVal = this.attackTargetScore(p, q, { lethalBonus: true });
                return pAccept * hitVal + (1 - pAccept) * selfVal - keepPen;
            }

            const targetVal = this.recipientOutcomeValue(p, q, col);
            if (locked) return targetVal - keepPen;
            if (targetVal <= -30) return -32;
            const selfVal = this.selfIntelValue(p, col);
            const pAlly = this.allyProb(p, q);
            const qBlack = this.intelCount(q, '黑');
            const pAccept =
                pAlly >= 0.6 && qBlack < 2 ? 0.72 : qBlack >= 2 ? 0.12 : qBlack === 1 ? 0.24 : 0.34;
            return pAccept * targetVal + (1 - pAccept) * selfVal - keepPen;
        }

        ringSendScore(p, cardId) {
            const c = cards[cardId];
            const col = c.color;
            const faceUp = c.delivery === '文本';
            const keepPen = this.handKeepValue(p, cardId, false) * 0.45;
            const probs = this.roleProbs(p);
            const ring = this.orderFrom(p.i, 1).filter((q) => q.i !== p.i && !this.luredSeats.has(q.i));

            let reach = 1.0;
            let ev = 0;
            for (const q of ring) {
                if (reach < 0.01) break;
                let pTake = 0;
                if (this.lockedSeats.has(q.i)) {
                    pTake = 1.0;
                } else if (faceUp) {
                    if (col === '黑') {
                        pTake = q.hero === '致命香水' && this.intelCount(q, '黑') === 0 ? 0.25 : 0.02;
                    } else {
                        const campOfCol = col === '紅' ? '潛伏戰線' : '軍情處';
                        const pWants =
                            probs[q.i][campOfCol] +
                            probs[q.i].打醬油 * (this.heroCollectsColorAsBystander(q.hero, col) ? 0.75 : 0.15);
                        const someoneThreatens = this.alivePlayers().some(
                            (x) => x.i !== q.i && this.intelCount(x, col) >= 2
                        );
                        const pDeny = (1 - probs[q.i][campOfCol]) * (someoneThreatens ? 0.85 : 0.35);
                        pTake = Math.min(0.95, pWants * 0.92 + pDeny);
                    }
                } else {
                    const qb = this.intelCount(q, '黑');
                    pTake = qb >= 2 ? 0.08 : qb === 1 ? 0.24 : 0.4;
                }
                ev += reach * pTake * this.recipientOutcomeValue(p, q, col);
                reach *= 1 - pTake;
            }
            if (reach > 0) {
                ev += reach * this.selfIntelValue(p, col);
            }
            return ev - keepPen;
        }

        evaluateActionForResponder(viewer, actor, cardId, actionLabel, target) {
            const c = cards[cardId];
            // Positive = original action is GOOD for viewer; Negative = original action HURTS viewer.
            if (c?.name === '試探' || actionLabel.startsWith('試探')) {
                const spec = probeKinds[c?.probe] || probeKinds.redDiscard;
                if (!target) return 0.5;
                if (target.i === viewer.i) {
                    if (viewer.role !== spec.targetRole) return 0.6;
                    if (spec.effect === 'draw') return 2.8;
                    if (viewer.role === '打醬油') return 0.5;
                    return viewer.hand.length <= 2 ? -2.2 : -1.2;
                }
                const prT = this.roleProbs(viewer)[target.i];
                const pHit = prT[spec.targetRole] || 0;
                const pAllyT = this.allyProb(viewer, target);
                if (spec.effect === 'draw') {
                    return pHit * (pAllyT >= 0.5 ? 2.5 : -1.6) + 0.4;
                }
                return pHit * (pAllyT >= 0.5 ? -2.2 : 2.0) + 0.5;
            }

            if (actionLabel === '鎖定') {
                if (!target) return 0;
                const tBlack = this.intelCount(target, '黑');
                if (target.i === viewer.i) {
                    const pActorAlly = this.allyProb(viewer, actor);
                    if (pActorAlly >= 0.7 && tBlack < 2) return 4.5;
                    if (tBlack >= 2) return -15.0;
                    if (tBlack === 1) return -7.5;
                    return this.hasSkill(viewer, '英雄') ? -2.2 : -4.6;
                }
                const pAllyT = this.allyProb(viewer, target);
                if (pAllyT >= 0.55) {
                    if (tBlack >= 2) return -14.0 * pAllyT;
                    if (tBlack === 1) return -7.2 * pAllyT;
                    return -4.2 * pAllyT;
                }
                // Target is likely an enemy or unknown: check if actor might be escorting target for a 3rd-intel win!
                for (const col of ['紅', '藍']) {
                    const campOfCol = col === '紅' ? '潛伏戰線' : '軍情處';
                    if (this.doesCampWinBeatViewer(viewer, target, campOfCol) && this.intelCount(target, col) >= 2) {
                        const pSameEnemy = this.jointProb(
                            viewer,
                            (R) => R[actor.i] === campOfCol && R[target.i] === campOfCol
                        );
                        if (pSameEnemy >= 0.2) return -12.5 * Math.min(1, pSameEnemy * 2);
                    }
                }
                // Otherwise actor is probably locking an enemy to feed them Black -> good or neutral for viewer!
                return (0.5 - pAllyT) * 3.5;
            }

            if (actionLabel === '燒毀') {
                if (!target) return 0;
                const tBlack = this.intelCount(target, '黑');
                if (target.i === viewer.i) return 10 + tBlack * 4;
                const pAllyT = this.allyProb(viewer, target);
                if (pAllyT >= 0.55) return (8 + tBlack * 4) * pAllyT;
                const dangerT = this.playerWinDanger(viewer, target);
                if (pAllyT <= 0.2) {
                    return tBlack >= 2 ? -8.5 - dangerT * 0.25 : -3.2 - dangerT * 0.2;
                }
                return -1.5;
            }

            if (actionLabel === '調虎離山') {
                const tr = this.transit;
                if (!tr || !target) return 0;
                const knows = tr.faceUp || tr.sender === viewer.i || tr.knownTo.includes(viewer.i);
                const col = knows ? cards[tr.cardId].color : null;
                if (col && col !== '黑') {
                    const outForTarget = this.recipientOutcomeValue(viewer, target, col);
                    return -outForTarget * 0.5;
                }
                if (col === '黑') {
                    const pAllyT = this.allyProb(viewer, target);
                    return pAllyT >= 0.6 && !tr.faceUp ? 5.0 : -1.2;
                }
                if (target.i === viewer.i || this.allyProb(viewer, target) >= 0.65) {
                    const pSenderAlly = this.allyProb(viewer, this.players[tr.sender]);
                    if (pSenderAlly >= 0.65) return -5.8;
                }
                const senderP = this.players[tr.sender];
                if (tr.delivery === '直達' && senderP && this.playerWinDanger(viewer, senderP) >= 10) {
                    return -8.0;
                }
                return -1.0;
            }

            if (actionLabel === '截獲') {
                const tr = this.transit;
                if (!tr) return -2;
                const knows = tr.faceUp || tr.sender === viewer.i || tr.knownTo.includes(viewer.i);
                const col = knows ? cards[tr.cardId].color : null;
                if (col) {
                    return this.recipientOutcomeValue(viewer, actor, col) * 0.85;
                }
                const dangerActor = this.playerWinDanger(viewer, actor);
                const pAllyActor = this.allyProb(viewer, actor);
                if (pAllyActor >= 0.65) return 4.5;
                if (dangerActor >= 10) return -11.5;
                return -3.2;
            }

            if (actionLabel === '退回') {
                const tr = this.transit;
                if (!tr) return -1.5;
                const senderP = this.players[tr.sender];
                const knows = tr.faceUp || tr.sender === viewer.i || tr.knownTo.includes(viewer.i);
                const col = knows ? cards[tr.cardId].color : null;
                if (col === '黑' && tr.sender === viewer.i) {
                    return this.intelCount(viewer, '黑') >= 2 ? -14.0 : -6.5;
                }
                if (senderP && this.playerWinDanger(viewer, senderP) >= 10 && col !== '黑') {
                    return -9.5;
                }
                return -1.8;
            }

            if (actionLabel === '破譯') {
                const tr = this.transit;
                if (!tr) return -1;
                if (this.playerWinDanger(viewer, actor) >= 11) return -5.8;
                return -1.4;
            }

            if (actionLabel === '真偽莫辨') {
                if (this.intelCount(viewer, '黑') >= 2) return -10.5;
                if (this.alivePlayers().some((q) => q.i !== viewer.i && this.allyProb(viewer, q) >= 0.65 && this.intelCount(q, '黑') >= 2)) {
                    return -8.5;
                }
                if (this.alivePlayers().some((q) => this.playerWinDanger(viewer, q) >= 11)) {
                    return -8.0;
                }
                return this.allyProb(viewer, actor) >= 0.6 ? 2.5 : -1.5;
            }

            return this.allyProb(viewer, actor) >= 0.6 ? 2 : -2;
        }

        intelCount(p, color) {
            return color ? p.intel.filter((id) => cards[id].color === color).length : 0;
        }

        hasSkill(p, skill) {
            return !!(p && p.alive && heroes[p.hero]?.skills.includes(skill));
        }

        alivePlayers() {
            return this.players.filter((p) => p.alive);
        }

        orderFrom(start, dir = 1) {
            const out = [],
                n = this.players.length;
            for (let k = 0; k < n; k++) {
                const idx = (start + k * dir + n * 4) % n;
                if (this.players[idx].alive) out.push(this.players[idx]);
            }
            return out;
        }

        nextSeat(from, dir = 1, predicate = () => true) {
            const n = this.players.length;
            for (let step = 1; step <= n; step++) {
                const idx = (from + step * dir + n * 4) % n;
                const q = this.players[idx];
                if (q.alive && predicate(q)) return q;
            }
            return null;
        }

        takeFromPile() {
            if (!this.pile.length && this.discard.length) {
                this.pile = this.shuffle(this.discard.splice(0));
                this.event('shuffle', null, '牌庫抽盡，重洗棄牌堆共 ' + this.pile.length + ' 張牌');
            }
            return this.pile.length ? this.pile.pop() : null;
        }

        draw(p, count = 1, opening = false) {
            if (!p?.alive || count <= 0) return [];
            const got = [];
            for (let k = 0; k < count; k++) {
                const id = this.takeFromPile();
                if (id == null) break;
                p.hand.push(id);
                got.push(id);
            }
            if (got.length && !opening) {
                this.event('draw', p, p.hero + '摸了 ' + got.length + ' 張牌', { count: got.length });
                this.checkVictory();
            }
            return got;
        }

        discardHandCard(p, id) {
            const idx = p.hand.indexOf(id);
            if (idx < 0) return false;
            p.hand.splice(idx, 1);
            this.discard.push(id);
            return true;
        }

        removeIntelCard(p, id, toDiscard = true) {
            const idx = p.intel.indexOf(id);
            if (idx < 0) return false;
            p.intel.splice(idx, 1);
            if (toDiscard) this.discard.push(id);
            return true;
        }

        revealHero(p, skillName) {
            if (!p.concealed) return;
            p.concealed = false;
            this.event('reveal', p, p.hero + '翻開角色牌，發動【' + skillName + '】', { skill: skillName });
        }

        concealHero(p, skillName) {
            if (p.concealed) return;
            p.concealed = true;
            this.event('conceal', p, p.hero + '發動【' + skillName + '】，重新蓋回潛伏狀態', { skill: skillName });
        }

        declareBystanderWin(b, extraReason = '') {
            this.winner = '打醬油';
            this.winReason =
                b.hero +
                '（打醬油）達成機密任務' +
                (extraReason ? '（' + extraReason + '）' : '：' + (secretMissions[b.hero] || '')) +
                '，獨自獲勝！';
            this.event('victory', b, this.winReason, { winner: this.winner });
            return true;
        }

        bystanderMissionMet(b) {
            if (!b || b.role !== '打醬油' || !b.alive) return false;
            const redI = this.intelCount(b, '紅'),
                blueI = this.intelCount(b, '藍'),
                blackI = this.intelCount(b, '黑');
            const redDead = this.players.filter((q) => !q.alive && q.role === '潛伏戰線').length;
            const blueDead = this.players.filter((q) => !q.alive && q.role === '軍情處').length;
            const othersDead = this.players.filter((q) => !q.alive && q.i !== b.i).length;
            switch (b.hero) {
                case '老鬼':
                    return redI + blueI >= 4;
                case '老槍':
                    return redI >= 3;
                case '閃靈':
                    return (
                        !this.players.some((q) => q.alive && q.role === '潛伏戰線') ||
                        (redI >= 2 && blueI >= 2)
                    );
                case '黑玫瑰':
                    return othersDead >= 2;
                case '禮服蒙面人':
                    return !this.players.some((q) => q.i !== b.i && q.female) && othersDead >= 2;
                case '大美女':
                    return !this.players.some((q) => q.i !== b.i && !q.female) && redI + blueI >= 3;
                case '小馬哥':
                    return redDead >= 1 && blueDead >= 1;
                case '刀鋒':
                    return (redDead >= 1 && blueDead >= 1) || b.kills.length >= 1;
                case '職業殺手':
                    return b.kills.length >= 1;
                case '怪盜九九':
                    return b.hand.length >= 8;
                case '貝雷帽': {
                    const rHand = b.hand.filter((id) => cards[id].color === '紅').length;
                    const uHand = b.hand.filter((id) => cards[id].color === '藍').length;
                    return rHand >= 2 && uHand >= 2 && b.hand.length >= 5;
                }
                case '情報處長':
                    return blueI >= 3 || redI + blueI >= 4;
                case '譯電員':
                    return blueI >= 3;
                case '六姐':
                    return b.intel.length >= 5 && blackI < 3;
                case '致命香水':
                    return redI >= 1 && blueI >= 1 && blackI >= 1 && b.intel.length >= 4;
                case '老金':
                    return (b.usedQizu && redI + blueI >= 2) || (redI >= 2 && blueI >= 2);
                default:
                    return redI + blueI >= 4;
            }
        }

        checkVictory() {
            if (this.winner) return true;
            const bystander = this.players.find((p) => p.role === '打醬油');
            if (bystander && this.bystanderMissionMet(bystander)) {
                return this.declareBystanderWin(bystander);
            }
            for (const p of this.players) {
                if (!p.alive || p.role === '打醬油') continue;
                const wanted = campColors[p.role];
                if (wanted && this.intelCount(p, wanted) >= 3) {
                    if (bystander?.alive) {
                        if (bystander.hero === '禮服蒙面人' && p.female) {
                            return this.declareBystanderWin(bystander, p.hero + '達成陣營勝利條件');
                        }
                        if (bystander.hero === '大美女' && !p.female && this.intelCount(bystander, '黑') <= 1) {
                            return this.declareBystanderWin(bystander, p.hero + '達成陣營勝利且自身黑情報不超過 1 張');
                        }
                    }
                    this.winner = p.role;
                    this.winReason = p.hero + '湊齊 3 張' + colorLabel(wanted) + '，' + p.role + '獲勝！';
                    this.event('victory', p, this.winReason, { winner: this.winner });
                    return true;
                }
            }
            const redAlive = this.players.some((p) => p.alive && p.role === '潛伏戰線');
            const blueAlive = this.players.some((p) => p.alive && p.role === '軍情處');
            const bystanderAlive = !!(bystander && bystander.alive);
            if (!redAlive && !bystanderAlive && blueAlive) {
                this.winner = '軍情處';
                this.winReason = '敵對勢力全員出局，軍情處獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
                return true;
            }
            if (!blueAlive && !bystanderAlive && redAlive) {
                this.winner = '潛伏戰線';
                this.winReason = '敵對勢力全員出局，潛伏戰線獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
                return true;
            }
            if (!redAlive && !blueAlive && bystanderAlive) {
                return this.declareBystanderWin(bystander, '潛伏戰線與軍情處全員陣亡');
            }
            return false;
        }

        *putBackToTop(p, count) {
            for (let k = 0; k < count && p.alive && p.hand.length && !this.winner; k++) {
                const opts = p.hand.map((id) =>
                    choice(
                        String(id),
                        '放回牌頂 · ' + cardSummary(id),
                        6 - this.handKeepValue(p, id, true) + (cards[id].color === '黑' ? 1.2 : 0),
                        { card: id }
                    )
                );
                const pick = Number(
                    yield* this.ask(
                        p,
                        '請選擇第 ' + (k + 1) + '/' + count + ' 張手牌放回牌庫頂',
                        opts
                    )
                );
                const idx = p.hand.indexOf(pick);
                if (idx >= 0) {
                    p.hand.splice(idx, 1);
                    this.pile.push(pick);
                    this.event('skill', p, p.hero + '將 1 張手牌放回牌庫頂');
                }
            }
        }

        // Ask around the table for 【識破】 counter-chain (supports counter-識破).
        *askNullify(actor, cardId, actionLabel, target = null) {
            let negated = false;
            let lastActor = actor;
            let lastLabel = actionLabel;
            for (let depth = 0; depth < 8 && !this.winner; depth++) {
                let countered = false;
                for (const responder of this.orderFrom(lastActor.i, 1)) {
                    const shipoIds = responder.hand.filter((id) => cards[id].name === '識破');
                    if (!shipoIds.length) continue;
                    const originalVal = this.evaluateActionForResponder(
                        responder,
                        actor,
                        cardId,
                        actionLabel,
                        target
                    );
                    const aiGain = negated ? originalVal : -originalVal;
                    const reserveThreshold =
                        (shipoIds.length <= 1 ? 5.2 : 3.5) +
                        (responder.role === '打醬油' && responder.hero === '怪盜九九' ? 2.5 : 0);
                    const opts = shipoIds.map((id) => {
                        const keepPen = this.handKeepValue(responder, id, true) - 2.0;
                        return choice('shipo/' + id, '識破 · ' + cardSummary(id), aiGain - Math.max(0, keepPen), {
                            card: id
                        });
                    });
                    opts.push(choice('pass', '不識破', reserveThreshold));
                    const promptText =
                        lastActor.hero +
                        (target && depth === 0 ? '對' + target.hero : '') +
                        '打出【' +
                        lastLabel +
                        '】，是否打出【識破】抵銷？';
                    const ans = yield* this.ask(responder, promptText, opts);
                    if (ans && ans.startsWith('shipo/')) {
                        const usedId = Number(ans.split('/')[1]);
                        this.discardHandCard(responder, usedId);
                        if (depth === 0) {
                            if (actionLabel === '鎖定' && target && responder.i !== target.i && target.i !== actor.i) {
                                this.publicClues[responder.i].helpful[target.i] += 0.8;
                                this.publicClues[responder.i].hostile[actor.i] += 0.6;
                            } else if (actionLabel === '燒毀' && target && responder.i !== target.i) {
                                this.publicClues[responder.i].hostile[target.i] += 1.4;
                            }
                        }
                        negated = !negated;
                        this.event(
                            'response',
                            responder,
                            responder.hero + '打出【識破】' + (negated ? '抵銷了' : '反制識破，恢復') + '【' + actionLabel + '】',
                            { card: usedId, as: '識破', target: lastActor.i, targets: [lastActor.i] }
                        );
                        lastActor = responder;
                        lastLabel = '識破';
                        countered = true;
                        break;
                    }
                }
                if (!countered) break;
            }
            if (negated && actor.alive && actor.concealed && this.hasSkill(actor, '棄卒保帥')) {
                const ans = yield* this.ask(actor, '你的【' + actionLabel + '】被識破，是否翻開角色發動【棄卒保帥】（摸五回二）？', [
                    choice('yes', '發動【棄卒保帥】', 9),
                    choice('pass', '略過', 0)
                ]);
                if (ans === 'yes') {
                    actor.usedQizu = true;
                    this.revealHero(actor, '棄卒保帥');
                    this.draw(actor, 5);
                    yield* this.putBackToTop(actor, 2);
                    this.checkVictory();
                }
            }
            return negated;
        }

        *triggerJiuji(target, triggerName) {
            if (!target.alive || !target.concealed || !this.hasSkill(target, '就計') || this.winner) return;
            const ans = yield* this.ask(
                target,
                '你成為【' + triggerName + '】目標，是否亮出角色發動【就計】摸兩張牌？',
                [choice('yes', '亮出並發動【就計】', 9), choice('pass', '維持潛伏', 0)]
            );
            if (ans === 'yes') {
                this.revealHero(target, '就計');
                this.draw(target, 2);
            }
        }

        *triggerPerfume(actor, actionName) {
            if (!actor.alive || !this.hasSkill(actor, '攻守兼備') || this.winner) return;
            const ans = yield* this.ask(
                actor,
                '【' + actionName + '】結算完成，是否發動【攻守兼備】（摸兩張牌，放回一張至牌頂）？',
                [choice('yes', '發動【攻守兼備】', 7), choice('pass', '略過', 0)]
            );
            if (ans === 'yes') {
                this.event('skill', actor, actor.hero + '發動【攻守兼備】', { skill: '攻守兼備' });
                this.draw(actor, 2);
                yield* this.putBackToTop(actor, 1);
            }
        }

        *stealRandomHand(actor, skillName, preferredEnemy = true) {
            const candidates = this.alivePlayers().filter((q) => q.i !== actor.i && q.hand.length > 0);
            if (!candidates.length || !actor.alive || this.winner) return;
            const opts = candidates.map((q) => {
                const pAlly = this.allyProb(actor, q);
                const s = preferredEnemy
                    ? (1 - pAlly) * 6.5 - pAlly * 9.0 + this.playerWinDanger(actor, q) * 0.35 + Math.min(q.hand.length, 4) * 0.35
                    : 2;
                return choice(
                    String(q.i),
                    q.hero + '（手牌 ' + q.hand.length + '）',
                    s,
                    { target: q.i }
                );
            });
            opts.push(choice('pass', '不發動', 0.5));
            const ans = yield* this.ask(actor, '是否發動【' + skillName + '】抽取一名其他角色的一張手牌？', opts);
            if (!ans || ans === 'pass') return;
            const victim = this.players[Number(ans)];
            if (!victim || !victim.hand.length) return;
            const idx = Math.floor(this.random() * victim.hand.length);
            const stolen = victim.hand.splice(idx, 1)[0];
            actor.hand.push(stolen);
            this.event('skill', actor, actor.hero + '發動【' + skillName + '】，抽取了' + victim.hero + ' 1 張手牌', {
                skill: skillName,
                target: victim.i,
                targets: [victim.i]
            });
            this.checkVictory();
        }

        *receiveIntel(recipient, cardId, sender = null) {
            if (!recipient.alive || this.winner) return;
            const prevPhase = this.phase;
            const trSnap = this.transit;
            this.phase = '結算';
            this.transit = null;
            const c = cards[cardId];

            // Record public behavioral clues before mutating board intel counts
            if (trSnap) {
                if (c.color === '紅' || c.color === '藍') {
                    const someoneHadTwo = this.alivePlayers().some(
                        (q) => q.i !== recipient.i && this.intelCount(q, c.color) >= 2
                    );
                    for (const rj of trSnap.rejectedAfterKnown || []) {
                        if (!this.alivePlayers().some((q) => q.i !== rj && this.intelCount(q, c.color) >= 2)) {
                            this.publicClues[rj].rejectedOpen[c.color] += 1.25;
                        }
                    }
                    if (trSnap.voluntaryAccept && trSnap.wasFaceUpOrDecrypted) {
                        if (someoneHadTwo) {
                            this.publicClues[recipient.i].deniedColor[c.color] += 0.85;
                            this.publicClues[recipient.i].tookColor[c.color] += 0.35;
                        } else {
                            this.publicClues[recipient.i].tookColor[c.color] += 1.5;
                        }
                    } else if (trSnap.intercepted && recipient.i !== sender?.i && trSnap.faceUp) {
                        const prevH = trSnap.prevHolder != null ? this.players[trSnap.prevHolder] : null;
                        if (prevH && this.intelCount(prevH, c.color) >= 2) {
                            this.publicClues[recipient.i].deniedColor[c.color] += 1.2;
                            if (prevH.i !== recipient.i) this.publicClues[recipient.i].hostile[prevH.i] += 1.0;
                        } else {
                            this.publicClues[recipient.i].tookColor[c.color] += 1.6;
                        }
                    }
                }
                if (
                    trSnap.voluntaryAccept &&
                    !trSnap.wasFaceUpOrDecrypted &&
                    sender &&
                    sender.i !== recipient.i &&
                    this.intelCount(sender, '紅') < 2 &&
                    this.intelCount(sender, '藍') < 2
                ) {
                    this.publicClues[recipient.i].helpful[sender.i] += 0.35;
                }
            }
            if (sender && sender.i !== recipient.i) {
                if (c.color === '黑') {
                    if (!trSnap || this.lockedSeats.has(recipient.i) || trSnap.delivery === '直達') {
                        this.publicClues[sender.i].hostile[recipient.i] += 1.25;
                    }
                } else if (this.lockedSeats.has(recipient.i) || trSnap?.delivery === '直達') {
                    this.publicClues[sender.i].sentColorTo[recipient.i][c.color] += 1.0;
                }
            }

            recipient.intel.push(cardId);
            this.event(
                'intel',
                recipient,
                recipient.hero +
                    '獲得了' +
                    (sender && sender !== recipient ? sender.hero + '傳出的' : '') +
                    '【' +
                    colorLabel(c.color) +
                    ' · ' +
                    c.name +
                    '】',
                { card: cardId, color: c.color, from: sender?.i ?? null }
            );

            // Check 3 black intel -> death (with 禮服蒙面人【救美】 rescue window)
            if (this.intelCount(recipient, '黑') >= 3) {
                for (const savior of this.orderFrom(recipient.i, 1)) {
                    if (
                        recipient.female &&
                        this.hasSkill(savior, '救美') &&
                        !savior.usedOnce.救美
                    ) {
                        const pAlly = this.allyProb(savior, recipient);
                        const score = pAlly >= 0.45 ? 16 * pAlly : -10;
                        const ans = yield* this.ask(
                            savior,
                            recipient.hero + '集滿 3 張黑情報瀕臨陣亡，是否發動限定技【救美】燒毀其 2 張黑情報？',
                            [choice('yes', '發動【救美】救援' + recipient.hero, score), choice('pass', '不救援', 0)]
                        );
                        if (ans === 'yes') {
                            savior.usedOnce.救美 = true;
                            if (savior.i !== recipient.i) this.publicClues[savior.i].helpful[recipient.i] += 2.0;
                            const blacks = recipient.intel.filter((id) => cards[id].color === '黑').slice(0, 2);
                            for (const bid of blacks) this.removeIntelCard(recipient, bid, true);
                            this.event(
                                'skill',
                                savior,
                                savior.hero + '發動【救美】，燒毀了' + recipient.hero + '面前 2 張黑情報！',
                                { skill: '救美', target: recipient.i, targets: [recipient.i] }
                            );
                            break;
                        }
                    }
                }
            }

            if (this.intelCount(recipient, '黑') >= 3) {
                yield* this.handleDeath(recipient, sender);
                this.phase = prevPhase;
                return;
            }

            if (this.checkVictory()) return;

            // Post-receive triggers when c.color === '黑'
            if (c.color === '黑') {
                if (this.hasSkill(recipient, '英雄')) {
                    const ans = yield* this.ask(recipient, '獲得黑情報，是否發動【英雄】摸兩張牌？', [
                        choice('yes', '發動【英雄】（摸兩張牌）', 9),
                        choice('pass', '略過', 0)
                    ]);
                    if (ans === 'yes') {
                        this.event('skill', recipient, recipient.hero + '發動【英雄】摸了 2 張牌', { skill: '英雄' });
                        this.draw(recipient, 2);
                    }
                }
                if (sender && sender.i !== recipient.i && this.hasSkill(recipient, '英雄本色')) {
                    const ans = yield* this.ask(recipient, '獲得他人傳出的黑情報，是否發動【英雄本色】？', [
                        choice('yes', '發動【英雄本色】', 8),
                        choice('pass', '略過', 0)
                    ]);
                    if (ans === 'yes') {
                        this.event('skill', recipient, recipient.hero + '發動【英雄本色】', { skill: '英雄本色' });
                        this.draw(recipient, 1);
                        const blackHand = recipient.hand.filter((id) => cards[id].color === '黑');
                        const others = this.alivePlayers().filter((q) => q.i !== recipient.i);
                        if (blackHand.length && others.length) {
                            const opts = [];
                            for (const bid of blackHand) {
                                const keepPen = this.handKeepValue(recipient, bid, true) * 0.4;
                                for (const q of others) {
                                    const s = this.attackTargetScore(recipient, q, { lethalBonus: true }) - keepPen;
                                    opts.push(
                                        choice(
                                            bid + ':' + q.i,
                                            '置入' + q.hero + '情報區 · ' + cardSummary(bid),
                                            s,
                                            { card: bid, target: q.i }
                                        )
                                    );
                                }
                            }
                            opts.push(choice('pass', '不置入黑情報', 1.5));
                            const pick = yield* this.ask(
                                recipient,
                                '【英雄本色】可將一張黑色手牌置入一名其他角色的情報區',
                                opts
                            );
                            if (pick && pick !== 'pass') {
                                const [bidStr, tiStr] = pick.split(':');
                                const bid = Number(bidStr),
                                    q = this.players[Number(tiStr)];
                                const hIdx = recipient.hand.indexOf(bid);
                                if (hIdx >= 0 && q?.alive) {
                                    recipient.hand.splice(hIdx, 1);
                                    this.event(
                                        'skill',
                                        recipient,
                                        recipient.hero + '以【英雄本色】將黑情報置於' + q.hero + '面前',
                                        { skill: '英雄本色', target: q.i, targets: [q.i], card: bid }
                                    );
                                    yield* this.receiveIntel(q, bid, recipient);
                                    if (this.winner) return;
                                }
                            }
                        }
                    }
                }
                if (sender && sender.i !== recipient.i && this.hasSkill(recipient, '陽謀')) {
                    yield* this.stealRandomHand(recipient, '陽謀');
                }
                if (sender && sender.i !== recipient.i && sender.alive) {
                    if (this.hasSkill(sender, '陰謀')) {
                        yield* this.stealRandomHand(sender, '陰謀');
                    }
                    if (this.hasSkill(sender, '偷天') && recipient.alive) {
                        const trueIntels = recipient.intel.filter((id) => cards[id].color !== '黑');
                        if (trueIntels.length) {
                            const receivers = this.alivePlayers();
                            const opts = [];
                            for (const tid of trueIntels) {
                                const col = cards[tid].color;
                                const stripVal = -this.recipientOutcomeValue(sender, recipient, col);
                                for (const dest of receivers) {
                                    const pAllyD = this.allyProb(sender, dest);
                                    let destGain = dest.i === sender.i ? 4.5 : pAllyD >= 0.6 ? 5.5 * pAllyD : -6.5;
                                    if (dest.i === sender.i && sender.role === '打醬油' && sender.hero === '貝雷帽') {
                                        const cnt = sender.hand.filter((id) => cards[id].color === col).length;
                                        destGain += cnt < 2 ? 7 : 2;
                                    }
                                    opts.push(
                                        choice(
                                            tid + ':' + dest.i,
                                            '取走【' + colorLabel(col) + '·' + cards[tid].name + '】交給' + dest.hero,
                                            stripVal * 0.55 + destGain,
                                            { card: tid, target: dest.i }
                                        )
                                    );
                                }
                            }
                            opts.push(choice('pass', '不發動【偷天】', 1.0));
                            const pick = yield* this.ask(
                                sender,
                                '是否發動【偷天】，將' + recipient.hero + '面前一張真情報收入任一角色手牌？',
                                opts
                            );
                            if (pick && pick !== 'pass') {
                                const [tidStr, diStr] = pick.split(':');
                                const tid = Number(tidStr),
                                    dest = this.players[Number(diStr)];
                                if (this.removeIntelCard(recipient, tid, false) && dest?.alive) {
                                    dest.hand.push(tid);
                                    this.event(
                                        'skill',
                                        sender,
                                        sender.hero + '發動【偷天】，取走' + recipient.hero + '的' + colorLabel(cards[tid].color) + '交給' + dest.hero,
                                        { skill: '偷天', target: recipient.i, targets: [recipient.i, dest.i], card: tid }
                                    );
                                    this.checkVictory();
                                }
                            }
                        }
                    }
                    if (this.hasSkill(sender, '連擊') && recipient.alive) {
                        const blackHand = sender.hand.filter((id) => cards[id].color === '黑');
                        if (blackHand.length) {
                            const targetVal = this.attackTargetScore(sender, recipient, { lethalBonus: true });
                            const opts = blackHand.map((bid) =>
                                choice(
                                    'lianji/' + bid,
                                    '發動【連擊】追置 · ' + cardSummary(bid),
                                    targetVal + 2.5 - this.handKeepValue(sender, bid, true) * 0.4,
                                    { card: bid }
                                )
                            );
                            opts.push(choice('pass', '不發動【連擊】', 1.0));
                            const pick = yield* this.ask(
                                sender,
                                '是否發動【連擊】，在' + recipient.hero + '面前再置入一張黑情報？',
                                opts
                            );
                            if (pick && pick.startsWith('lianji/')) {
                                const bid = Number(pick.split('/')[1]);
                                const hIdx = sender.hand.indexOf(bid);
                                if (hIdx >= 0) {
                                    sender.hand.splice(hIdx, 1);
                                    this.event(
                                        'skill',
                                        sender,
                                        sender.hero + '發動【連擊】，在' + recipient.hero + '面前追加 1 張黑情報！',
                                        { skill: '連擊', target: recipient.i, targets: [recipient.i], card: bid }
                                    );
                                    yield* this.receiveIntel(recipient, bid, sender);
                                    if (this.winner) return;
                                }
                            }
                        }
                    }
                }
            }
            this.phase = prevPhase;
        }

        *handleDeath(victim, killer = null) {
            victim.alive = false;
            victim.concealed = false;
            if (killer && killer.i !== victim.i) killer.kills.push(victim.i);
            this.event(
                'death',
                victim,
                victim.hero + '累積 3 張黑情報，暴露陣亡！亮出身分為【' + victim.role + '】',
                { role: victim.role, killer: killer?.i ?? null }
            );
            if (
                victim.role === '打醬油' &&
                victim.hero === '老鬼' &&
                victim.hand.filter((id) => cards[id].color === '紅').length >= 3
            ) {
                this.declareBystanderWin(victim, '陣亡時展示手牌擁有 3 張以上紅情報牌');
                this.discard.push(...victim.hand.splice(0));
                return;
            }
            if (this.checkVictory()) {
                this.discard.push(...victim.hand.splice(0));
                return;
            }

            // 老鬼【遺志】：可將至多兩張手牌直接置入一名存活角色的情報區
            if (heroes[victim.hero]?.skills.includes('遺志') && victim.hand.length) {
                const survivors = this.alivePlayers();
                for (let n = 0; n < 2 && victim.hand.length && survivors.length && !this.winner; n++) {
                    const opts = [];
                    for (const cid of victim.hand) {
                        for (const q of survivors) {
                            if (!q.alive) continue;
                            const col = cards[cid].color;
                            const s = this.recipientOutcomeValue(victim, q, col);
                            opts.push(
                                choice(
                                    cid + ':' + q.i,
                                    '遺志置入' + q.hero + ' · ' + cardSummary(cid),
                                    s,
                                    { card: cid, target: q.i }
                                )
                            );
                        }
                    }
                    opts.push(choice('pass', '結束【遺志】', 2.0));
                    // Temporarily allow dead 老鬼 to answer her death trigger
                    const step = !this.winner && opts.length ? yield { seat: victim.i, text: '【遺志】可將手牌直接置為一名存活角色的情報', options: opts } : null;
                    if (!step || step === 'pass') break;
                    const [cidStr, qiStr] = step.split(':');
                    const cid = Number(cidStr),
                        q = this.players[Number(qiStr)];
                    const idx = victim.hand.indexOf(cid);
                    if (idx >= 0 && q?.alive) {
                        victim.hand.splice(idx, 1);
                        this.event('skill', victim, victim.hero + '發動【遺志】，將 1 張情報託付至' + q.hero + '面前', {
                            skill: '遺志',
                            target: q.i,
                            targets: [q.i],
                            card: cid
                        });
                        yield* this.receiveIntel(q, cid, null);
                    }
                }
            }

            const leftover = victim.hand.splice(0);
            this.discard.push(...leftover);
            if (this.checkVictory()) return;

            for (const p of this.orderFrom(victim.i, 1)) {
                if (!p.alive || this.winner) continue;
                if (this.hasSkill(p, '嗜血')) {
                    this.event('skill', p, p.hero + '發動【嗜血】摸了 4 張牌', { skill: '嗜血' });
                    this.draw(p, 4);
                    const teammates = this.alivePlayers().filter((q) => q.i !== p.i);
                    if (p.hand.length && teammates.length) {
                        const opts = [];
                        for (const cid of p.hand) {
                            for (const q of teammates) {
                                const pAlly = this.allyProb(p, q);
                                const susp = this.suspectedOwnColor(p, q);
                                const goodCard = susp && cards[cid].color === susp ? 4.5 : cards[cid].color !== '黑' ? 2.5 : 0.5;
                                opts.push(
                                    choice(
                                        cid + ':' + q.i,
                                        '交給' + q.hero + ' · ' + cardSummary(cid),
                                        pAlly >= 0.58 ? pAlly * 8 + goodCard - this.handKeepValue(p, cid, true) * 0.5 : -6,
                                        { card: cid, target: q.i }
                                    )
                                );
                            }
                        }
                        opts.push(choice('pass', '不分牌', 2.0));
                        const ans = yield* this.ask(p, '【嗜血】可將一張手牌交給另一名存活角色', opts);
                        if (ans && ans !== 'pass') {
                            const [cidStr, qiStr] = ans.split(':');
                            const cid = Number(cidStr),
                                q = this.players[Number(qiStr)];
                            const idx = p.hand.indexOf(cid);
                            if (idx >= 0 && q?.alive) {
                                p.hand.splice(idx, 1);
                                q.hand.push(cid);
                                this.event('skill', p, p.hero + '將 1 張手牌交給' + q.hero, {
                                    skill: '嗜血',
                                    target: q.i,
                                    targets: [q.i]
                                });
                            }
                        }
                    }
                }
                if (this.hasSkill(p, '搜取')) {
                    this.event('skill', p, p.hero + '發動【搜取】摸了 2 張牌', { skill: '搜取' });
                    this.draw(p, 2);
                }
            }
        }

        // Execute 燒毀 (burn 1 black intel on any player)
        *playBurn(actor, cardId) {
            const withBlack = this.alivePlayers().filter((q) => this.intelCount(q, '黑') > 0);
            if (!withBlack.length) return false;
            const targetOpts = withBlack.map((q) =>
                choice(
                    String(q.i),
                    q.hero + '（黑情報 ×' + this.intelCount(q, '黑') + '）',
                    this.burnTargetScore(actor, q),
                    { target: q.i }
                )
            );
            targetOpts.push(choice('cancel', '取消出牌', -100));
            const pick = yield* this.ask(actor, '【燒毀】請選擇要燒毀誰面前的黑情報', targetOpts);
            if (!pick || pick === 'cancel') return false;
            const target = this.players[Number(pick)];
            this.discardHandCard(actor, cardId);
            this.event('card', actor, actor.hero + '對' + target.hero + '打出【燒毀】', {
                card: cardId,
                as: '燒毀',
                target: target.i,
                targets: [target.i]
            });
            if (actor.i !== target.i) this.publicClues[actor.i].helpful[target.i] += 1.7;
            if (yield* this.askNullify(actor, cardId, '燒毀', target)) return true;
            const blackId = target.intel.find((id) => cards[id].color === '黑');
            if (blackId != null) {
                this.removeIntelCard(target, blackId, true);
                this.event('burn', actor, actor.hero + '燒毀了' + target.hero + '面前的 1 張黑情報', {
                    card: blackId,
                    target: target.i,
                    targets: [target.i]
                });
            }
            return true;
        }

        *playBurnDirect(actor, cardId, targetSeat) {
            const target = this.players[targetSeat];
            if (!target?.alive || this.intelCount(target, '黑') <= 0) return false;
            this.discardHandCard(actor, cardId);
            this.event('card', actor, actor.hero + '對' + target.hero + '打出【燒毀】', {
                card: cardId,
                as: '燒毀',
                target: target.i,
                targets: [target.i]
            });
            if (actor.i !== target.i) this.publicClues[actor.i].helpful[target.i] += 1.7;
            if (yield* this.askNullify(actor, cardId, '燒毀', target)) return true;
            const blackId = target.intel.find((id) => cards[id].color === '黑');
            if (blackId != null) {
                this.removeIntelCard(target, blackId, true);
                this.event('burn', actor, actor.hero + '燒毀了' + target.hero + '面前的 1 張黑情報', {
                    card: blackId,
                    target: target.i,
                    targets: [target.i]
                });
            }
            return true;
        }

        sniperCardBurnScore(actor, target, id) {
            const col = cards[id].color;
            const pAlly = this.allyProb(actor, target);
            if (col === '黑') {
                return pAlly >= 0.58 ? (this.intelCount(target, '黑') >= 2 ? 14 : 8) * pAlly : -12;
            }
            if (pAlly >= 0.6) return -10;
            return Math.max(0, -this.recipientOutcomeValue(actor, target, col) * 0.7) + 1.5;
        }

        sniperTargetScore(actor, q) {
            if (!q || !q.alive || q.i === actor.i || !q.intel.length) return -20;
            const cardScores = q.intel
                .map((id) => this.sniperCardBurnScore(actor, q, id))
                .filter((s) => s > 2)
                .sort((a, b) => b - a);
            if (!cardScores.length) return -8;
            return (cardScores[0] || 0) + (cardScores[1] || 0) * 0.65;
        }

        // 閃靈【狙擊】：亮出並燒毀一名其他角色至多兩張任意情報
        *playSniper(actor) {
            const targets = this.alivePlayers().filter((q) => q.i !== actor.i && q.intel.length > 0);
            if (!targets.length || !actor.concealed) return false;
            const tOpts = targets.map((q) =>
                choice(
                    String(q.i),
                    q.hero + '（情報 ' + q.intel.length + ' 張）',
                    this.sniperTargetScore(actor, q),
                    { target: q.i }
                )
            );
            tOpts.push(choice('cancel', '取消', -100));
            const tPick = yield* this.ask(actor, '【狙擊】選擇要燒毀情報的目標角色', tOpts);
            if (!tPick || tPick === 'cancel') return false;
            const target = this.players[Number(tPick)];
            this.revealHero(actor, '狙擊');
            for (let k = 0; k < 2 && target.intel.length && !this.winner; k++) {
                const cOpts = target.intel.map((id) => {
                    const col = cards[id].color;
                    return choice(
                        String(id),
                        '燒毀【' + colorLabel(col) + '·' + cards[id].name + '】',
                        this.sniperCardBurnScore(actor, target, id),
                        { card: id }
                    );
                });
                if (k > 0) cOpts.push(choice('done', '結束燒毀', 2.5));
                const cPick = yield* this.ask(
                    actor,
                    '【狙擊】選擇要燒毀' + target.hero + '的第 ' + (k + 1) + ' 張情報',
                    cOpts
                );
                if (!cPick || cPick === 'done') break;
                const remId = Number(cPick);
                const burnedCol = cards[remId]?.color;
                if (this.removeIntelCard(target, remId, true)) {
                    if (actor.i !== target.i) {
                        if (burnedCol === '黑') this.publicClues[actor.i].helpful[target.i] += 1.5;
                        else this.publicClues[actor.i].hostile[target.i] += 1.6;
                    }
                    this.event(
                        'burn',
                        actor,
                        actor.hero + '以【狙擊】燒毀了' + target.hero + '面前的【' + colorLabel(burnedCol) + '】',
                        { card: remId, target: target.i, targets: [target.i] }
                    );
                }
            }
            return true;
        }

        *resolveLock(actor, cardId, target, viaSkill = '') {
            if (viaSkill === '換日') actor.usedTurn.換日 = true;
            this.discardHandCard(actor, cardId);
            this.event(
                'card',
                actor,
                actor.hero + (viaSkill ? '以【' + viaSkill + '】' : '') + '對' + target.hero + '打出【鎖定】',
                { card: cardId, as: '鎖定', skill: viaSkill || undefined, target: target.i, targets: [target.i] }
            );
            yield* this.triggerJiuji(target, '鎖定');
            if (this.winner || !target.alive) return;
            if (yield* this.askNullify(actor, cardId, '鎖定', target)) return;
            this.lockedSeats.add(target.i);
            this.luredSeats.delete(target.i);
            this.event('lock', actor, target.hero + '本回合已被【鎖定】，情報傳至面前時必須接收', {
                target: target.i,
                targets: [target.i]
            });
            yield* this.triggerPerfume(actor, '鎖定');
        }

        *resolveProbe(actor, cardId, target) {
            const c = cards[cardId];
            const spec = probeKinds[c.probe] || probeKinds.redDiscard;
            this.discardHandCard(actor, cardId);
            this.event('card', actor, actor.hero + '對' + target.hero + '打出【' + spec.title + '】', {
                card: cardId,
                as: '試探',
                target: target.i,
                targets: [target.i]
            });
            yield* this.triggerJiuji(target, '試探');
            if (this.winner || !target.alive) return;
            const hitsTarget = target.role === spec.targetRole;
            if (yield* this.askNullify(actor, cardId, spec.title, target)) return;

            if (!target.concealed && this.hasSkill(target, '城府')) {
                const ans = yield* this.ask(
                    target,
                    '【城府】你可以無視試探限制，選擇摸一張牌或略過',
                    [choice('draw', '【城府】摸一張牌', 8), choice('skip', '【城府】略過不動作', 1)]
                );
                if (ans === 'draw') {
                    this.event('skill', target, target.hero + '發動【城府】，從容摸了 1 張牌', { skill: '城府' });
                    this.draw(target, 1);
                } else {
                    this.event('skill', target, target.hero + '發動【城府】，略過本次試探', { skill: '城府' });
                }
            } else if (hitsTarget) {
                this.publicClues[target.i].confirmed = spec.targetRole;
                if (spec.effect === 'draw') {
                    this.draw(target, 1);
                    this.event('probe', target, target.hero + '符合【' + spec.targetRole + '】試探條件，摸了 1 張牌', {
                        target: target.i
                    });
                } else if (target.hand.length > 0) {
                    const dOpts = target.hand.map((id) =>
                        choice(
                            String(id),
                            '棄置 · ' + cardSummary(id),
                            5 - this.handKeepValue(target, id, true) + (cards[id].color === '黑' ? 1.5 : 0),
                            { card: id }
                        )
                    );
                    const dropId = Number(
                        yield* this.ask(target, '你身為' + target.role + '，須依試探棄置 1 張手牌', dOpts)
                    );
                    if (this.discardHandCard(target, dropId)) {
                        this.event('probe', target, target.hero + '符合【' + spec.targetRole + '】試探條件，棄置了 1 張手牌', { target: target.i });
                    }
                } else {
                    this.event('probe', target, target.hero + '符合【' + spec.targetRole + '】試探條件，但沒有手牌可棄置');
                }
            } else {
                this.publicClues[target.i].excluded.add(spec.targetRole);
                this.event('probe', target, target.hero + '不符【' + spec.targetRole + '】試探條件，無反應');
            }

            if (this.hasSkill(actor, '拷問') && target.alive && target.hand.length > 0) {
                const ans = yield* this.ask(
                    actor,
                    '是否發動【拷問】抽取' + target.hero + '一張手牌？',
                    [
                        choice('yes', '發動【拷問】抽牌', this.allyProb(actor, target) >= 0.62 ? -4 : 8),
                        choice('pass', '略過', 0)
                    ]
                );
                if (ans === 'yes' && target.hand.length > 0) {
                    const idx = Math.floor(this.random() * target.hand.length);
                    const stolen = target.hand.splice(idx, 1)[0];
                    actor.hand.push(stolen);
                    this.event('skill', actor, actor.hero + '發動【拷問】，抽取了' + target.hero + ' 1 張手牌', {
                        skill: '拷問',
                        target: target.i,
                        targets: [target.i]
                    });
                    this.checkVictory();
                }
            }

            for (const listener of this.orderFrom(actor.i, 1)) {
                if (!this.hasSkill(listener, '隔牆有耳') || !listener.alive || this.winner) continue;
                const ans = yield* this.ask(
                    listener,
                    '場上結算了【試探】，是否發動【隔牆有耳】（摸一張牌，再棄一張手牌）？',
                    [choice('yes', '發動【隔牆有耳】', 6), choice('pass', '略過', 0)]
                );
                if (ans === 'yes') {
                    this.event('skill', listener, listener.hero + '發動【隔牆有耳】', { skill: '隔牆有耳' });
                    this.draw(listener, 1);
                    if (listener.hand.length > 0) {
                        const opts = listener.hand.map((id) =>
                            choice(
                                'drop/' + id,
                                '棄置手牌 · ' + cardSummary(id),
                                5 - this.handKeepValue(listener, id, true) + (cards[id].color === '黑' ? 1.5 : 0),
                                { card: id }
                            )
                        );
                        const wrongTrue = listener.intel.filter(
                            (id) => cards[id].color !== '黑' && cards[id].color !== this.ownColor(listener)
                        );
                        const burnScore = listener.role === '打醬油' ? -10 : 7.5;
                        for (const wid of wrongTrue) {
                            opts.push(
                                choice('burn/' + wid, '燒毀面前異色情報 · ' + colorLabel(cards[wid].color), burnScore, {
                                    card: wid
                                })
                            );
                        }
                        const pick = yield* this.ask(listener, '【隔牆有耳】請棄置一張手牌或燒毀一張自身真情報', opts);
                        if (pick?.startsWith('burn/')) {
                            this.removeIntelCard(listener, Number(pick.split('/')[1]), true);
                        } else if (pick?.startsWith('drop/')) {
                            this.discardHandCard(listener, Number(pick.split('/')[1]));
                        }
                    }
                }
            }
        }

        *resolveZhenwei(actor, cardId) {
            this.discardHandCard(actor, cardId);
            this.event('card', actor, actor.hero + '打出【真偽莫辨】！', { card: cardId, as: '真偽莫辨' });
            if (yield* this.askNullify(actor, cardId, '真偽莫辨', null)) return;
            const order = this.orderFrom(actor.i, 1);
            const pool = [];
            for (let k = 0; k < order.length; k++) {
                const top = this.takeFromPile();
                if (top != null) pool.push(top);
            }
            this.shuffle(pool);
            this.event('zhenwei', actor, '【真偽莫辨】翻出 ' + pool.length + ' 張牌，依逆時針序成為各家情報');
            for (const recipient of order) {
                if (!pool.length || this.winner) break;
                if (!recipient.alive) continue;
                const dealt = pool.pop();
                yield* this.receiveIntel(recipient, dealt, actor);
            }
            this.discard.push(...pool);
        }

        // Intervention window before current holder acts on the in-transit intel.
        *transitIntervene() {
            const tr = this.transit;
            if (!tr || this.winner) return 'none';
            const sender = this.players[tr.sender];
            for (const responder of this.orderFrom(tr.holder, 1)) {
                if (!responder.alive || this.winner) continue;
                const opts = [];
                const holderP = this.players[tr.holder];
                const knownCol =
                    tr.faceUp || tr.sender === responder.i || tr.knownTo.includes(responder.i)
                        ? cards[tr.cardId].color
                        : null;

                // 截獲 (only when responder !== sender and responder !== current forced intercept owner)
                if (responder.i !== tr.sender && !(tr.holder === responder.i && tr.intercepted)) {
                    for (const id of responder.hand.filter((cid) => cards[cid].name === '截獲')) {
                        let s = -4;
                        if (responder.i === tr.holder) {
                            // Already in front of responder: never waste 截獲 when holderDecide can accept for free!
                            s = -20;
                        } else if (knownCol) {
                            const myVal = this.selfIntelValue(responder, knownCol);
                            const holderImpact = holderP ? this.recipientOutcomeValue(responder, holderP, knownCol) : 0;
                            s = myVal - Math.min(0, holderImpact) * 0.45 - this.handKeepValue(responder, id, true) - 2.2;
                            if (
                                knownCol === '黑' &&
                                holderP &&
                                (this.lockedSeats.has(holderP.i) || tr.forced) &&
                                this.allyProb(responder, holderP) >= 0.72 &&
                                this.intelCount(holderP, '黑') >= 2 &&
                                this.intelCount(responder, '黑') < 2
                            ) {
                                s = Math.max(s, 10.5);
                            }
                        } else if (holderP && this.intelCount(responder, '黑') < 2) {
                            const holderDanger = this.playerWinDanger(responder, holderP);
                            const holderMust = this.lockedSeats.has(holderP.i) || holderP.i === sender.i || tr.forced;
                            const pSameEnemy = this.jointProb(
                                responder,
                                (R) => R[sender.i] === R[holderP.i] && R[holderP.i] !== '打醬油'
                            );
                            if (holderDanger >= 11 && (holderMust || pSameEnemy >= 0.3)) {
                                s = 9.8 - this.handKeepValue(responder, id, true) * 0.5;
                            } else if (
                                holderMust &&
                                this.allyProb(responder, holderP) >= 0.75 &&
                                this.intelCount(holderP, '黑') >= 2 &&
                                this.allyProb(responder, sender) <= 0.25
                            ) {
                                s = 10.0 - this.handKeepValue(responder, id, true) * 0.5;
                            }
                        }
                        opts.push(choice('intercept/' + id, '截獲 · ' + cardSummary(id), s, { card: id }));
                    }
                }

                // 調虎離山 (can skip current holder if holder !== sender and !locked and !tr.forced)
                if (
                    holderP?.alive &&
                    tr.holder !== tr.sender &&
                    !this.lockedSeats.has(tr.holder) &&
                    !tr.forced
                ) {
                    for (const id of responder.hand.filter((cid) => cards[cid].name === '調虎離山')) {
                        let s = -4;
                        if (responder.i === tr.holder) {
                            // Unlocked holder can reject for free in holderDecide without spending 調虎離山!
                            s = -20;
                        } else if (knownCol) {
                            if (knownCol !== '黑') {
                                const holderOut = this.recipientOutcomeValue(responder, holderP, knownCol);
                                if (tr.delivery === '直達') {
                                    const senderOut = this.recipientOutcomeValue(responder, sender, knownCol);
                                    s = senderOut * 0.75 - holderOut * 0.85 - this.handKeepValue(responder, id, true) - 2.0;
                                } else {
                                    const nxtAfter =
                                        this.nextSeat(
                                            holderP.i,
                                            tr.dir,
                                            (q) => q.i === sender.i || !this.luredSeats.has(q.i)
                                        ) || sender;
                                    const nxtOut = this.recipientOutcomeValue(responder, nxtAfter, knownCol);
                                    s = nxtOut * 0.55 - holderOut * 0.85 - this.handKeepValue(responder, id, true) - 1.8;
                                }
                            } else if (
                                !tr.faceUp &&
                                this.allyProb(responder, holderP) >= 0.68 &&
                                !tr.knownTo.includes(holderP.i) &&
                                this.intelCount(holderP, '黑') >= 1
                            ) {
                                s = 8.0 - this.handKeepValue(responder, id, true);
                            }
                        } else {
                            const holderDanger = this.playerWinDanger(responder, holderP);
                            if (
                                holderDanger >= 11 &&
                                (tr.delivery !== '直達' || this.playerWinDanger(responder, sender) < 9)
                            ) {
                                s = 8.8 - this.handKeepValue(responder, id, true) * 0.6;
                            }
                        }
                        opts.push(
                            choice(
                                'lure/' + id + '/' + tr.holder,
                                '調虎離山跳過' + holderP.hero + ' · ' + cardSummary(id),
                                s,
                                { card: id, target: tr.holder }
                            )
                        );
                    }
                }

                // 燒毀 (save self/ally if holding 2 black intel)
                const urgentTargets = this.alivePlayers().filter((q) => this.intelCount(q, '黑') >= 2);
                if (urgentTargets.length) {
                    for (const id of responder.hand.filter((cid) => cards[cid].name === '燒毀')) {
                        for (const q of urgentTargets) {
                            const s = this.burnTargetScore(responder, q) - this.handKeepValue(responder, id, true) * 0.3;
                            opts.push(
                                choice('burn/' + id + '/' + q.i, '燒毀' + q.hero + '黑情報 · ' + cardSummary(id), s, {
                                    card: id,
                                    target: q.i
                                })
                            );
                        }
                    }
                }
                if (!opts.length) continue;
                opts.push(choice('pass', '不干預', 3.5));
                const ans = yield* this.ask(
                    responder,
                    '情報正傳至' + holderP.hero + '面前，是否打出【截獲】／【調虎離山】／【燒毀】？',
                    opts
                );
                if (!ans || ans === 'pass') continue;
                if (ans.startsWith('burn/')) {
                    const [, idStr, tiStr] = ans.split('/');
                    yield* this.playBurnDirect(responder, Number(idStr), Number(tiStr));
                    continue;
                }
                if (ans.startsWith('lure/')) {
                    const [, idStr, tiStr] = ans.split('/');
                    const cid = Number(idStr),
                        target = this.players[Number(tiStr)];
                    this.discardHandCard(responder, cid);
                    this.event('card', responder, responder.hero + '對' + target.hero + '打出【調虎離山】', {
                        card: cid,
                        as: '調虎離山',
                        target: target.i,
                        targets: [target.i]
                    });
                    if (!(yield* this.askNullify(responder, cid, '調虎離山', target))) {
                        this.luredSeats.add(target.i);
                        this.event('lure', responder, target.hero + '被【調虎離山】，本回合略過情報傳遞', {
                            target: target.i,
                            targets: [target.i]
                        });
                        yield* this.triggerPerfume(responder, '調虎離山');
                        return 'lured';
                    }
                }
                if (ans.startsWith('intercept/')) {
                    const cid = Number(ans.split('/')[1]);
                    this.discardHandCard(responder, cid);
                    this.event('card', responder, responder.hero + '打出【截獲】攔截傳遞中的情報！', {
                        card: cid,
                        as: '截獲'
                    });
                    if (!(yield* this.askNullify(responder, cid, '截獲', null))) {
                        tr.prevHolder = tr.holder;
                        tr.holder = responder.i;
                        tr.forced = true;
                        tr.intercepted = true;
                        this.event('intercept', responder, responder.hero + '成功【截獲】情報，移至自己面前！', {
                            target: responder.i
                        });
                        return 'intercepted';
                    }
                }
            }
            return 'none';
        }

        *transmitIntel(sender, cardId, directTarget = null) {
            const idx = sender.hand.indexOf(cardId);
            if (idx < 0) return false;
            sender.hand.splice(idx, 1);
            const c = cards[cardId];
            const delivery = c.delivery;
            const faceUp = delivery === '文本';
            let dir = 1;
            let initialHolder;
            let forced = false;
            if (delivery === '直達') {
                initialHolder = directTarget;
            } else {
                const nextP = this.nextSeat(
                    sender.i,
                    dir,
                    (q) => q.i === sender.i || !this.luredSeats.has(q.i)
                );
                initialHolder = nextP ? nextP.i : sender.i;
                if (initialHolder === sender.i) forced = true;
            }
            this.transit = {
                cardId,
                sender: sender.i,
                holder: initialHolder,
                prevHolder: null,
                dir,
                delivery,
                faceUp,
                forced,
                intercepted: false,
                voluntaryAccept: false,
                wasFaceUpOrDecrypted: faceUp,
                decryptedBy: [],
                rejectedAfterKnown: [],
                knownTo: [sender.i]
            };
            this.phase = '傳遞';
            this.event(
                'transmit',
                sender,
                sender.hero +
                    (delivery === '直達'
                        ? '向' + this.players[initialHolder].hero + '發送【直達情報】'
                        : '發出【' + (faceUp ? colorLabel(c.color) + '·文本' : '密電') + '情報】'),
                {
                    card: faceUp ? cardId : null,
                    delivery,
                    faceUp,
                    target: initialHolder,
                    targets: [initialHolder]
                }
            );

            const visited = new Set();
            let steps = 0;
            while (this.transit && !this.winner && steps++ < 20) {
                const tr = this.transit;
                if (!this.players[tr.holder]?.alive) {
                    tr.holder = sender.alive ? sender.i : this.alivePlayers()[0]?.i ?? 0;
                    tr.forced = true;
                }
                this.phase = '傳遞';
                const intervene = yield* this.transitIntervene();
                if (this.winner || !this.transit) return true;
                if (intervene === 'intercepted') {
                    // Allow one more pass in case another player has 截上截
                    continue;
                }
                if (intervene === 'lured') {
                    if (tr.delivery === '直達') {
                        tr.holder = sender.i;
                        tr.forced = true;
                    } else {
                        visited.add(tr.holder);
                        const nxt = this.nextSeat(
                            tr.holder,
                            tr.dir,
                            (q) => q.i === sender.i || (!this.luredSeats.has(q.i) && !visited.has(q.i))
                        );
                        tr.holder = nxt ? nxt.i : sender.i;
                        if (tr.holder === sender.i) tr.forced = true;
                    }
                    continue;
                }

                const holder = this.players[tr.holder];
                const mustTake = tr.forced || holder.i === sender.i || this.lockedSeats.has(holder.i);
                if (mustTake) {
                    const reason = tr.intercepted
                        ? '截獲強制收下'
                        : this.lockedSeats.has(holder.i) && holder.i !== sender.i
                          ? '受【鎖定】影響必須收下'
                          : '退回原主強制收下';
                    this.event('MustAccept', holder, holder.hero + reason + '該情報');
                    yield* this.receiveIntel(holder, cardId, sender);
                    return true;
                }

                // Holder can inspect/decide in 接收 phase
                this.phase = '接收';
                const decided = yield* this.holderDecide(holder, sender, visited);
                if (this.winner || !this.transit) return true;
                if (decided === 'accepted') {
                    tr.voluntaryAccept = true;
                    tr.wasFaceUpOrDecrypted = tr.faceUp || tr.decryptedBy.includes(holder.i);
                    yield* this.receiveIntel(holder, cardId, sender);
                    return true;
                }
                if (decided === 'returned') {
                    if (tr.delivery === '直達') {
                        tr.holder = sender.i;
                        tr.forced = true;
                    } else {
                        tr.dir = -tr.dir;
                        visited.clear();
                        visited.add(holder.i);
                        const nxt = this.nextSeat(
                            holder.i,
                            tr.dir,
                            (q) => q.i === sender.i || (!this.luredSeats.has(q.i) && !visited.has(q.i))
                        );
                        tr.holder = nxt ? nxt.i : sender.i;
                        if (tr.holder === sender.i) tr.forced = true;
                    }
                    continue;
                }
                // rejected
                if (tr.faceUp || tr.decryptedBy.includes(holder.i)) {
                    if (!tr.rejectedAfterKnown.includes(holder.i)) tr.rejectedAfterKnown.push(holder.i);
                }
                if (tr.delivery === '直達') {
                    this.event('reject', holder, holder.hero + '拒收直達情報，退回給' + sender.hero);
                    tr.holder = sender.i;
                    tr.forced = true;
                } else {
                    visited.add(holder.i);
                    const nxt = this.nextSeat(
                        holder.i,
                        tr.dir,
                        (q) => q.i === sender.i || (!this.luredSeats.has(q.i) && !visited.has(q.i))
                    );
                    const dest = nxt || sender;
                    this.event(
                        'reject',
                        holder,
                        holder.hero + '拒收情報，繼續傳往' + dest.hero
                    );
                    tr.holder = dest.i;
                    if (dest.i === sender.i) tr.forced = true;
                }
            }
            if (this.transit && !this.winner) {
                const fallback = this.players[this.transit.holder] || sender;
                yield* this.receiveIntel(fallback, cardId, sender);
            }
            return true;
        }

        *holderDecide(holder, sender, visited = new Set()) {
            const tr = this.transit;
            while (this.transit === tr && holder.alive && !this.winner) {
                const knows = tr.faceUp || tr.knownTo.includes(holder.i);
                const trueColor = cards[tr.cardId].color;
                const opts = [];
                const holderBlack = this.intelCount(holder, '黑');
                const myCol = this.ownColor(holder);
                const fwdNxt =
                    tr.delivery === '直達'
                        ? sender
                        : this.nextSeat(
                              holder.i,
                              tr.dir,
                              (q) => q.i === sender.i || (!this.luredSeats.has(q.i) && !visited.has(q.i))
                          ) || sender;

                // AI score for accepting vs rejecting
                let acceptScore = 0;
                let rejectScore = 4.8;
                if (knows) {
                    acceptScore = this.selfIntelValue(holder, trueColor);
                    if (tr.delivery === '直達') {
                        rejectScore = this.recipientOutcomeValue(holder, sender, trueColor);
                    } else if (trueColor === '黑') {
                        const savingLockedAlly =
                            fwdNxt.i !== holder.i &&
                            this.lockedSeats.has(fwdNxt.i) &&
                            this.allyProb(holder, fwdNxt) >= 0.72 &&
                            this.intelCount(fwdNxt, '黑') >= 2 &&
                            holderBlack < 2;
                        rejectScore = savingLockedAlly ? -16 : 9.5;
                    } else {
                        const campOfCol = trueColor === '紅' ? '潛伏戰線' : '軍情處';
                        const passWinsForAlly =
                            fwdNxt.i !== holder.i &&
                            !this.doesCampWinBeatViewer(holder, fwdNxt, campOfCol) &&
                            this.roleProbs(holder)[fwdNxt.i][campOfCol] >= 0.75 &&
                            this.intelCount(fwdNxt, trueColor) >= 2 &&
                            (tr.faceUp || this.lockedSeats.has(fwdNxt.i));
                        if (passWinsForAlly) {
                            rejectScore = 24;
                        } else {
                            // Check remaining path back to sender for any enemy at 2 of trueColor!
                            const remSeats = [];
                            let cur = holder.i;
                            const seen = new Set(visited);
                            seen.add(holder.i);
                            for (let step = 0; step < 5; step++) {
                                const nx =
                                    this.nextSeat(
                                        cur,
                                        tr.dir,
                                        (q) => q.i === sender.i || (!this.luredSeats.has(q.i) && !seen.has(q.i))
                                    ) || sender;
                                remSeats.push(nx);
                                if (nx.i === sender.i || this.lockedSeats.has(nx.i)) break;
                                seen.add(nx.i);
                                cur = nx.i;
                            }
                            const enemyWinsIfPassed = remSeats.some(
                                (q) =>
                                    this.doesCampWinBeatViewer(holder, q, campOfCol) &&
                                    this.intelCount(q, trueColor) >= 2 &&
                                    this.roleProbs(holder)[q.i][campOfCol] > 0.08
                            );
                            if (enemyWinsIfPassed) {
                                rejectScore = -24;
                            } else if (this.doesCampWinBeatViewer(holder, sender, campOfCol) && (tr.faceUp || fwdNxt.i === sender.i)) {
                                // Denying enemy color when open or right before returning to sender
                                rejectScore = 2.2;
                            } else {
                                rejectScore = 4.2;
                            }
                        }
                    }
                } else {
                    const pSenderAlly = this.allyProb(holder, sender);
                    const senderBlack = this.intelCount(sender, '黑');
                    const senderDanger = this.playerWinDanger(holder, sender);
                    const lockedDownstream = [...this.lockedSeats].find((si) => si !== holder.i && si !== sender.i);

                    if (lockedDownstream != null) {
                        const lockedP = this.players[lockedDownstream];
                        if (
                            lockedP &&
                            this.allyProb(holder, lockedP) >= 0.72 &&
                            this.intelCount(lockedP, '黑') >= 2 &&
                            holderBlack < 2 &&
                            pSenderAlly <= 0.25
                        ) {
                            acceptScore = 9.2;
                        } else {
                            // Let torpedo hit the locked downstream seat!
                            acceptScore = -8;
                        }
                    } else {
                        let pBlack = 0.3;
                        if (pSenderAlly >= 0.58) pBlack = 0.12;
                        else if (senderDanger >= 11) pBlack = 0.2;
                        else if (senderBlack >= 2) pBlack = 0.08;
                        else if (tr.delivery === '直達') pBlack = 0.42;

                        const pMy = (1 - pBlack) * (pSenderAlly >= 0.58 ? 0.8 : 0.48);
                        const pOther = 1 - pBlack - pMy;
                        const colA = myCol && myCol !== '黑' ? myCol : '紅';
                        const colB = colA === '紅' ? '藍' : '紅';

                        acceptScore =
                            pMy * this.selfIntelValue(holder, colA) +
                            pOther * this.selfIntelValue(holder, colB) +
                            pBlack * this.selfIntelValue(holder, '黑');

                        if (holderBlack < 2) {
                            if (senderDanger >= 11) {
                                acceptScore += tr.delivery === '直達' || fwdNxt.i === sender.i ? 11.5 : 7.5;
                            } else if (
                                tr.delivery !== '直達' &&
                                fwdNxt.i === sender.i &&
                                holderBlack === 0 &&
                                pSenderAlly <= 0.22
                            ) {
                                acceptScore += 2.8;
                            }
                            if (
                                holderBlack === 0 &&
                                sender.i !== holder.i &&
                                (this.hasSkill(holder, '英雄本色') || this.hasSkill(holder, '陽謀'))
                            ) {
                                acceptScore += pBlack * 6.5;
                            }
                        }
                    }
                }

                // Optional 破譯 or 譯電員【速譯】 when unknown
                if (!knows) {
                    if (holder.concealed && this.hasSkill(holder, '速譯')) {
                        opts.push(choice('suyi', '發動【速譯】（亮出摸 1 張並檢視情報）', Math.max(12.5, acceptScore + 3.0)));
                    }
                    const pSenderAlly = this.allyProb(holder, sender);
                    const senderDanger = this.playerWinDanger(holder, sender);
                    const maxTableDanger = Math.max(
                        senderDanger,
                        ...this.alivePlayers().map((q) => this.playerWinDanger(holder, q))
                    );
                    const myNearWin = myCol && myCol !== '黑' && this.intelCount(holder, myCol) >= 2 ? 3.2 : 0;
                    const urgency =
                        myNearWin +
                        (maxTableDanger >= 11 ? 3.2 : 0) +
                        (tr.delivery === '直達' ? 1.2 : 0) +
                        (holderBlack === 1 ? 1.0 : 0);
                    const verifyBeforeBlindTake =
                        acceptScore > rejectScore && (pSenderAlly < 0.8 || holderBlack >= 1 || senderDanger >= 8)
                            ? acceptScore + 2.2
                            : 0;
                    for (const pid of holder.hand.filter((id) => cards[id].name === '破譯')) {
                        const score =
                            Math.max(8.4 + urgency, verifyBeforeBlindTake) -
                            this.handKeepValue(holder, pid, true) * 0.65;
                        opts.push(choice('poyi/' + pid, '破譯檢視 · ' + cardSummary(pid), score, { card: pid }));
                    }
                }

                opts.push(
                    choice(
                        'accept',
                        knows ? '收下情報（已知：' + colorLabel(trueColor) + '）' : '收下情報',
                        acceptScore
                    )
                );
                opts.push(
                    choice(
                        'reject',
                        tr.delivery === '直達' ? '拒收（退回' + sender.hero + '）' : '拒收（傳給下一家）',
                        rejectScore
                    )
                );

                if (!this.lockedSeats.has(holder.i)) {
                    const revNxt =
                        tr.delivery === '直達'
                            ? sender
                            : this.nextSeat(holder.i, -tr.dir, (q) => q.i === sender.i || !this.luredSeats.has(q.i)) || sender;
                    for (const rid of holder.hand.filter((id) => cards[id].name === '退回')) {
                        let rScore = -6;
                        if (tr.delivery === '直達') {
                            // Free reject already returns 直達 to sender!
                            rScore = -18;
                        } else if (knows) {
                            const revOut = this.recipientOutcomeValue(holder, revNxt, trueColor);
                            const fwdOut = this.recipientOutcomeValue(holder, fwdNxt, trueColor);
                            if (trueColor === '黑' && !tr.faceUp && revNxt.i === sender.i && this.allyProb(holder, sender) <= 0.25) {
                                rScore = 10.5 - this.handKeepValue(holder, rid, true);
                            } else if (revOut - fwdOut >= 8) {
                                rScore = Math.max(acceptScore, rejectScore) + 1.5 - this.handKeepValue(holder, rid, true);
                            }
                        }
                        opts.push(choice('tuihui/' + rid, '退回反傳 · ' + cardSummary(rid), rScore, { card: rid }));
                    }
                }

                const hint = knows
                    ? '情報傳至你面前（你已知為【' + colorLabel(trueColor) + '】），請選擇接收或拒收'
                    : sender.hero + '傳來【' + tr.delivery + '情報】，請選擇接收、拒收或破譯';
                const ans = yield* this.ask(holder, hint, opts);
                if (!ans || ans === 'reject') return 'rejected';
                if (ans === 'accept') return 'accepted';
                if (ans === 'suyi') {
                    this.revealHero(holder, '速譯');
                    this.draw(holder, 1);
                    if (!tr.knownTo.includes(holder.i)) tr.knownTo.push(holder.i);
                    if (!tr.decryptedBy.includes(holder.i)) tr.decryptedBy.push(holder.i);
                    this.event('skill', holder, holder.hero + '以【速譯】檢視了面前情報', { skill: '速譯' });
                    continue;
                }
                if (ans.startsWith('poyi/')) {
                    const pid = Number(ans.split('/')[1]);
                    this.discardHandCard(holder, pid);
                    this.event('card', holder, holder.hero + '打出【破譯】檢視面前情報', {
                        card: pid,
                        as: '破譯'
                    });
                    if (!(yield* this.askNullify(holder, pid, '破譯', null))) {
                        if (!tr.knownTo.includes(holder.i)) tr.knownTo.push(holder.i);
                        if (!tr.decryptedBy.includes(holder.i)) tr.decryptedBy.push(holder.i);
                        this.event('decrypt', holder, holder.hero + '成功破譯並檢視了面前情報');
                        for (const dy of this.orderFrom(holder.i, 1)) {
                            if (dy.alive && !dy.concealed && this.hasSkill(dy, '洞悉')) {
                                const cAns = yield* this.ask(
                                    dy,
                                    '場上結算了【破譯】，是否發動【洞悉】重新蓋回潛伏狀態？',
                                    [choice('yes', '發動【洞悉】蓋伏', 7), choice('pass', '保持亮出', 0)]
                                );
                                if (cAns === 'yes') this.concealHero(dy, '洞悉');
                            }
                        }
                    }
                    continue;
                }
                if (ans.startsWith('tuihui/')) {
                    const rid = Number(ans.split('/')[1]);
                    this.discardHandCard(holder, rid);
                    this.event('card', holder, holder.hero + '打出【退回】，令情報反向傳回！', {
                        card: rid,
                        as: '退回'
                    });
                    if (!(yield* this.askNullify(holder, rid, '退回', null))) {
                        return 'returned';
                    }
                    continue;
                }
            }
            return 'rejected';
        }

        // Build all Play-Phase (佈局階段) options for active player p
        buildPlayOptions(p) {
            const opts = [];
            const others = this.alivePlayers().filter((q) => q.i !== p.i);
            const lockCandidates = others.filter((q) => !this.lockedSeats.has(q.i));
            const lockTargets = lockCandidates.map((q) => q.i);
            const burnPlayers = this.alivePlayers().filter((q) => this.intelCount(q, '黑') > 0);
            const burnTargets = burnPlayers.map((q) => q.i);
            const alreadyLocked = this.lockedSeats.size > 0;

            // Precompute raw send value of every hand card so layout actions account for send opportunity cost!
            const rawSendById = new Map();
            let bestRawSend = -Infinity;
            for (const id of p.hand) {
                const c = cards[id];
                const raw =
                    c.delivery === '直達'
                        ? others.length
                            ? Math.max(...others.map((q) => this.directSendTargetScore(p, q, id)))
                            : -10
                        : this.ringSendScore(p, id);
                rawSendById.set(id, raw);
                if (raw > bestRawSend) bestRawSend = raw;
            }
            const sendLossWhenUsing = (usedId) => {
                const remaining = p.hand.filter((cid) => cid !== usedId);
                if (!remaining.length) return 6.0;
                const bestAfter = Math.max(...remaining.map((cid) => rawSendById.get(cid)));
                return Math.max(0, bestRawSend - bestAfter);
            };

            const scoreLockOption = (id, bonus = 0) => {
                const remaining = p.hand.filter((cid) => cid !== id);
                if (!remaining.length || !lockCandidates.length) return -15;
                const bestLock = Math.max(...lockCandidates.map((q) => this.lockTargetScore(p, q, remaining)));
                // If current best unlocked send is terrible (e.g. all-Black hand), locking someone saves us from self-harm!
                const rescueFromBadSend = bestRawSend < 0 ? Math.min(5.0, -bestRawSend * 0.5) : 0;
                return (
                    bestLock +
                    bonus +
                    rescueFromBadSend -
                    sendLossWhenUsing(id) * 0.85 -
                    this.handKeepValue(p, id, true) * 0.5 -
                    (alreadyLocked ? 10.0 : 0)
                );
            };

            // 1. Functional card options from hand (threshold to act before sending = 7.0)
            for (const id of p.hand) {
                const c = cards[id];
                const remaining = p.hand.filter((cid) => cid !== id);
                const oppLoss = sendLossWhenUsing(id);
                if (c.name === '鎖定' && lockTargets.length) {
                    opts.push(
                        choice('use/鎖定/' + id, '功能 · 鎖定', scoreLockOption(id, 0.4), {
                            card: id,
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (c.name === '試探' && others.length) {
                    const spec = probeKinds[c.probe] || probeKinds.redDiscard;
                    const bestProbe = Math.max(...others.map((q) => this.probeTargetScore(p, q, spec)));
                    const probeScore =
                        bestProbe -
                        oppLoss * 0.85 -
                        this.handKeepValue(p, id, true) * 0.55 -
                        (remaining.length === 0 ? 4.5 : 0);
                    opts.push(
                        choice('use/試探/' + id, '功能 · ' + spec.title, probeScore, {
                            card: id,
                            mode: 'action',
                            directTargets: others.map((q) => q.i)
                        })
                    );
                }
                if (c.name === '燒毀' && burnTargets.length) {
                    const bestBurn = Math.max(...burnPlayers.map((q) => this.burnTargetScore(p, q)));
                    opts.push(
                        choice(
                            'use/燒毀/' + id,
                            '功能 · 燒毀黑情報',
                            bestBurn - oppLoss * 0.5 - this.handKeepValue(p, id, true) * 0.35,
                            {
                                card: id,
                                mode: 'action',
                                directTargets: burnTargets
                            }
                        )
                    );
                }
                if (c.name === '真偽莫辨') {
                    let zwScore = 2.0;
                    const riskySelfOrAlly =
                        this.intelCount(p, '黑') >= 2 ||
                        others.some((q) => this.allyProb(p, q) >= 0.65 && this.intelCount(q, '黑') >= 2);
                    const enemyNearWin = others.some((q) => this.playerWinDanger(p, q) >= 11);
                    if (riskySelfOrAlly || enemyNearWin) {
                        zwScore = -12;
                    } else if (
                        p.role === '打醬油' &&
                        ['六姐', '老鬼', '情報處長', '致命香水'].includes(p.hero)
                    ) {
                        zwScore = 9.0 - oppLoss * 0.7 - this.handKeepValue(p, id, true) * 0.4;
                    } else if (this.intelCount(p, '黑') === 0 && bestRawSend < 6.0) {
                        zwScore = 7.6 - oppLoss * 0.7 - this.handKeepValue(p, id, true) * 0.5;
                    }
                    opts.push(
                        choice('use/真偽莫辨/' + id, '功能 · 真偽莫辨', zwScore, {
                            card: id,
                            mode: 'action'
                        })
                    );
                }
                // Skill conversions to 鎖定: 刀鋒【亮劍】, 職業殺手【預謀】, 貝雷帽【換日】
                if (
                    lockTargets.length &&
                    this.hasSkill(p, '亮劍') &&
                    (c.name === '試探' || c.name === '退回')
                ) {
                    opts.push(
                        choice('skillLock/亮劍/' + id, '亮劍 · 當【鎖定】', scoreLockOption(id, 0), {
                            card: id,
                            skill: '亮劍',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (lockTargets.length && this.hasSkill(p, '預謀') && c.name === '識破') {
                    opts.push(
                        choice('skillLock/預謀/' + id, '預謀 · 當【鎖定】', scoreLockOption(id, -0.3), {
                            card: id,
                            skill: '預謀',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (
                    lockTargets.length &&
                    this.hasSkill(p, '換日') &&
                    !p.usedTurn.換日 &&
                    c.color === '黑' &&
                    c.name !== '鎖定'
                ) {
                    opts.push(
                        choice('skillLock/換日/' + id, '換日 · 當【鎖定】', scoreLockOption(id, 0.3), {
                            card: id,
                            skill: '換日',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
            }

            // 2. Active character skills in Play Phase
            if (p.concealed && this.hasSkill(p, '狙擊') && others.some((q) => q.intel.length > 0)) {
                const bestSniper = Math.max(...others.map((q) => this.sniperTargetScore(p, q)));
                opts.push(
                    choice('skill/狙擊', '技能 · 亮出【狙擊】', bestSniper >= 10.5 ? bestSniper + 1.5 : 1.0, {
                        skill: '狙擊'
                    })
                );
            }
            if (p.concealed && this.hasSkill(p, '血染玫瑰') && others.length) {
                const blackCount = p.hand.filter((id) => cards[id].color === '黑').length;
                const bestRose = Math.max(...others.map((q) => this.attackTargetScore(p, q, { lethalBonus: true })));
                const roseScore =
                    blackCount >= 1 && bestRose >= 6.0
                        ? 4.8 + bestRose + Math.min(blackCount, 2) * 1.8
                        : 2.0;
                opts.push(
                    choice('skill/血染玫瑰', '技能 · 亮出【血染玫瑰】', roseScore, {
                        skill: '血染玫瑰'
                    })
                );
            }
            if (this.hasSkill(p, '愛情') && !p.usedOnce.愛情 && burnTargets.length) {
                const bestLove = Math.max(...burnPlayers.map((q) => this.burnTargetScore(p, q)));
                opts.push(
                    choice('skill/愛情', '限定技 · 【愛情】燒毀黑情報', bestLove >= 13 ? bestLove : -3, {
                        skill: '愛情'
                    })
                );
            }
            if (
                !p.concealed &&
                this.hasSkill(p, '合謀') &&
                !p.usedTurn.合謀 &&
                this.intelCount(p, '黑') < 2 &&
                p.hand.some((id) => cards[id].color === '黑')
            ) {
                opts.push(
                    choice(
                        'skill/合謀',
                        '技能 · 【合謀】自置黑情報摸二並蓋伏',
                        p.hand.length >= 2 ? 9.2 : 5.5,
                        { skill: '合謀' }
                    )
                );
            }
            if (
                this.hasSkill(p, '調度') &&
                !p.usedTurn.調度 &&
                p.hand.length > 0 &&
                others.length > 0
            ) {
                const bestAlly = Math.max(...others.map((q) => this.allyProb(p, q)));
                opts.push(
                    choice(
                        'skill/調度',
                        '技能 · 【調度】遞牌並摸一',
                        bestAlly >= 0.58 && p.hand.length >= 2 ? 9.0 : -1.5,
                        { skill: '調度' }
                    )
                );
            }

            // 3. Transmit Intel options: anchored at 7.0 for best send so worthwhile layout actions (>7.0) run first
            for (const id of p.hand) {
                const c = cards[id];
                const sendScore = 7.0 - (bestRawSend - rawSendById.get(id));
                if (c.delivery === '直達') {
                    opts.push(
                        choice(
                            'send/' + id,
                            '傳出情報 · 直達（' + colorLabel(c.color) + '）',
                            sendScore,
                            {
                                card: id,
                                mode: 'send',
                                delivery: c.delivery,
                                directTargets: others.map((q) => q.i)
                            }
                        )
                    );
                } else {
                    opts.push(
                        choice(
                            'send/' + id,
                            '傳出情報 · ' + c.delivery + '（' + colorLabel(c.color) + '）',
                            sendScore,
                            { card: id, mode: 'send', delivery: c.delivery }
                        )
                    );
                }
            }
            return opts;
        }

        *chooseTargetFor(p, promptText, candidates, scorer) {
            const opts = candidates.map((q) => {
                const known = this.knownRoleOf(p, q);
                const tag = known ? '（' + known + '）' : '';
                return choice(String(q.i), q.hero + tag, scorer(q), { target: q.i });
            });
            opts.push(choice('cancel', '取消選牌', -100));
            const ans = yield* this.ask(p, promptText, opts);
            if (!ans || ans === 'cancel') return null;
            return this.players[Number(ans)] || null;
        }

        *runTurn(p) {
            this.turn = p.i;
            this.turnNo++;
            p.usedTurn = {};
            this.lockedSeats.clear();
            this.luredSeats.clear();
            this.transit = null;

            // 1. 摸牌階段
            this.phase = '摸牌';
            this.event('turn', p, p.hero + '的回合開始');
            const drawCount = this.hasSkill(p, '精明') ? 3 : 2;
            if (drawCount === 3) {
                this.event('skill', p, p.hero + '發動【精明】摸 3 張牌', { skill: '精明' });
            }
            this.draw(p, drawCount);

            // 2. 佈局與發送情報階段
            let sentIntel = false;
            while (p.alive && !this.winner && !sentIntel) {
                this.phase = '佈局';
                if (!p.hand.length) {
                    this.draw(p, 1);
                    if (!p.hand.length) break;
                }
                const opts = this.buildPlayOptions(p);
                const ans = yield* this.ask(
                    p,
                    '佈局階段：可先打出功能牌或技能，再選 1 張手牌傳出情報',
                    opts
                );
                if (!ans) break;

                if (ans.startsWith('use/鎖定/')) {
                    const cid = Number(ans.split('/')[2]);
                    const remaining = p.hand.filter((id) => id !== cid);
                    const targets = this.alivePlayers().filter(
                        (q) => q.i !== p.i && !this.lockedSeats.has(q.i)
                    );
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【鎖定】請點選要強制接收情報的角色',
                        targets,
                        (q) => this.lockTargetScore(p, q, remaining)
                    );
                    if (target) yield* this.resolveLock(p, cid, target);
                    continue;
                }
                if (ans.startsWith('skillLock/')) {
                    const [, skillName, cidStr] = ans.split('/');
                    const cid = Number(cidStr);
                    const remaining = p.hand.filter((id) => id !== cid);
                    const targets = this.alivePlayers().filter(
                        (q) => q.i !== p.i && !this.lockedSeats.has(q.i)
                    );
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【' + skillName + ' · 鎖定】請點選要鎖定的目標角色',
                        targets,
                        (q) => this.lockTargetScore(p, q, remaining)
                    );
                    if (target) yield* this.resolveLock(p, cid, target, skillName);
                    continue;
                }
                if (ans.startsWith('use/試探/')) {
                    const cid = Number(ans.split('/')[2]);
                    const spec = probeKinds[cards[cid].probe] || probeKinds.redDiscard;
                    const targets = this.alivePlayers().filter((q) => q.i !== p.i);
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【' + spec.title + '】請點選試探目標（' + spec.summary + '）',
                        targets,
                        (q) => this.probeTargetScore(p, q, spec)
                    );
                    if (target) yield* this.resolveProbe(p, cid, target);
                    continue;
                }
                if (ans.startsWith('use/燒毀/')) {
                    const cid = Number(ans.split('/')[2]);
                    yield* this.playBurn(p, cid);
                    continue;
                }
                if (ans.startsWith('use/真偽莫辨/')) {
                    const cid = Number(ans.split('/')[2]);
                    yield* this.resolveZhenwei(p, cid);
                    continue;
                }
                if (ans === 'skill/狙擊') {
                    yield* this.playSniper(p);
                    continue;
                }
                if (ans === 'skill/愛情') {
                    const targets = this.alivePlayers().filter((q) => this.intelCount(q, '黑') > 0);
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【愛情】請選擇要燒毀 1 張黑情報的角色',
                        targets,
                        (q) => this.burnTargetScore(p, q)
                    );
                    if (target) {
                        p.usedOnce.愛情 = true;
                        if (p.i !== target.i) this.publicClues[p.i].helpful[target.i] += 1.8;
                        const bid = target.intel.find((id) => cards[id].color === '黑');
                        if (bid != null) {
                            this.removeIntelCard(target, bid, true);
                            this.event('skill', p, p.hero + '發動【愛情】，燒毀了' + target.hero + '面前 1 張黑情報', {
                                skill: '愛情',
                                target: target.i,
                                targets: [target.i]
                            });
                        }
                    }
                    continue;
                }
                if (ans === 'skill/血染玫瑰') {
                    const targets = this.alivePlayers().filter((q) => q.i !== p.i);
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【血染玫瑰】請選擇目標角色',
                        targets,
                        (q) => this.attackTargetScore(p, q, { lethalBonus: true })
                    );
                    if (target) {
                        this.revealHero(p, '血染玫瑰');
                        const top = this.takeFromPile();
                        if (top != null) {
                            const isBlack = cards[top].color === '黑';
                            this.event(
                                'skill',
                                p,
                                p.hero + '對' + target.hero + '發動【血染玫瑰】，翻出【' + colorLabel(cards[top].color) + '·' + cards[top].name + '】！',
                                { skill: '血染玫瑰', card: top, target: target.i, targets: [target.i] }
                            );
                            if (isBlack) {
                                yield* this.receiveIntel(target, top, p);
                            } else {
                                this.discard.push(top);
                            }
                            const limit = isBlack ? 2 : 1;
                            for (let k = 0; k < limit && target.alive && !this.winner; k++) {
                                const bHand = p.hand.filter((id) => cards[id].color === '黑');
                                if (!bHand.length) break;
                                const bOpts = bHand.map((id) =>
                                    choice(
                                        String(id),
                                        '置入黑情報 · ' + cardSummary(id),
                                        10 - this.handKeepValue(p, id, true) * 0.4,
                                        { card: id }
                                    )
                                );
                                bOpts.push(choice('done', '結束置入', 0));
                                const bPick = yield* this.ask(
                                    p,
                                    '【血染玫瑰】可將手牌中的黑情報置入' + target.hero + '面前',
                                    bOpts
                                );
                                if (!bPick || bPick === 'done') break;
                                const bid = Number(bPick);
                                const hIdx = p.hand.indexOf(bid);
                                if (hIdx >= 0) {
                                    p.hand.splice(hIdx, 1);
                                    yield* this.receiveIntel(target, bid, p);
                                }
                            }
                        }
                    }
                    continue;
                }
                if (ans === 'skill/合謀') {
                    const bHand = p.hand.filter((id) => cards[id].color === '黑');
                    if (bHand.length) {
                        const bOpts = bHand.map((id) =>
                            choice(
                                String(id),
                                '自置黑情報 · ' + cardSummary(id),
                                8 - this.handKeepValue(p, id, true),
                                { card: id }
                            )
                        );
                        bOpts.push(choice('cancel', '取消', -100));
                        const bPick = yield* this.ask(p, '【合謀】選擇一張黑色手牌置入自己情報區', bOpts);
                        if (bPick && bPick !== 'cancel') {
                            const bid = Number(bPick);
                            const hIdx = p.hand.indexOf(bid);
                            if (hIdx >= 0) {
                                p.usedTurn.合謀 = true;
                                p.hand.splice(hIdx, 1);
                                this.concealHero(p, '合謀');
                                yield* this.receiveIntel(p, bid, p);
                                if (!this.winner && p.alive) {
                                    const alive = this.alivePlayers();
                                    const dOpts = alive.map((q) => {
                                        const pAlly = this.allyProb(p, q);
                                        const s = q.i === p.i ? 8.5 : pAlly >= 0.7 ? 9.5 * pAlly : -5;
                                        return choice(
                                            String(q.i),
                                            q.hero + (q.i === p.i ? '（自己）' : ''),
                                            s,
                                            { target: q.i }
                                        );
                                    });
                                    const dPick = yield* this.ask(p, '【合謀】請選擇一名存活角色摸兩張牌', dOpts);
                                    const drawTarget = this.players[Number(dPick)] || p;
                                    this.draw(drawTarget, 2);
                                }
                            }
                        }
                    }
                    continue;
                }
                if (ans === 'skill/調度') {
                    const others = this.alivePlayers().filter((q) => q.i !== p.i);
                    if (others.length && p.hand.length) {
                        const dest = yield* this.chooseTargetFor(
                            p,
                            '【調度】請選擇要遞交手牌的目標角色',
                            others,
                            (q) => {
                                const pAlly = this.allyProb(p, q);
                                return pAlly >= 0.55 ? pAlly * 10 : -5;
                            }
                        );
                        if (dest && p.hand.length) {
                            const susp = this.suspectedOwnColor(p, dest);
                            const gOpts = p.hand.map((id) => {
                                const col = cards[id].color;
                                const fit = susp && col === susp ? 5 : col !== '黑' ? 2.5 : 0.5;
                                return choice(
                                    String(id),
                                    '交給' + dest.hero + ' · ' + cardSummary(id),
                                    4 + fit - this.handKeepValue(p, id, true) * 0.5,
                                    { card: id }
                                );
                            });
                            gOpts.push(choice('cancel', '取消', -100));
                            const gPick = yield* this.ask(p, '【調度】選擇一張手牌交給' + dest.hero, gOpts);
                            if (gPick && gPick !== 'cancel') {
                                const gid = Number(gPick);
                                const hIdx = p.hand.indexOf(gid);
                                if (hIdx >= 0) {
                                    p.usedTurn.調度 = true;
                                    p.hand.splice(hIdx, 1);
                                    dest.hand.push(gid);
                                    this.publicClues[p.i].helpful[dest.i] += 0.8;
                                    this.event('skill', p, p.hero + '發動【調度】，將 1 張手牌交給' + dest.hero + '並摸 1 張牌', {
                                        skill: '調度',
                                        target: dest.i,
                                        targets: [dest.i]
                                    });
                                    this.draw(p, 1);
                                    this.checkVictory();
                                }
                            }
                        }
                    }
                    continue;
                }
                if (ans.startsWith('send/')) {
                    const cid = Number(ans.split('/')[1]);
                    const c = cards[cid];
                    if (!c || !p.hand.includes(cid)) continue;
                    if (c.delivery === '直達') {
                        const others = this.alivePlayers().filter((q) => q.i !== p.i);
                        const target = yield* this.chooseTargetFor(
                            p,
                            '【直達情報】請點選要將這份情報直達給哪位角色',
                            others,
                            (q) => this.directSendTargetScore(p, q, cid)
                        );
                        if (!target) continue;
                        yield* this.transmitIntel(p, cid, target.i);
                        sentIntel = true;
                    } else {
                        yield* this.transmitIntel(p, cid, null);
                        sentIntel = true;
                    }
                }
            }
        }

        *run() {
            let cursor = 0;
            while (!this.winner && this.turnNo < 100) {
                const p = this.players[cursor];
                if (p.alive) {
                    yield* this.runTurn(p);
                }
                cursor = (cursor + 1) % this.players.length;
            }
            if (!this.winner) {
                // Tie-break after 100 turns so matches always settle cleanly
                const redScore = this.players
                    .filter((p) => p.alive && p.role === '潛伏戰線')
                    .reduce((s, p) => s + this.intelCount(p, '紅') * 3 - this.intelCount(p, '黑'), 0);
                const blueScore = this.players
                    .filter((p) => p.alive && p.role === '軍情處')
                    .reduce((s, p) => s + this.intelCount(p, '藍') * 3 - this.intelCount(p, '黑'), 0);
                this.winner = redScore >= blueScore ? '潛伏戰線' : '軍情處';
                this.winReason = '牌局屆滿，依情報優勢由' + this.winner + '獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
            }
        }

        view(seat) {
            const drafting = this.phase === '選將';
            const turn = drafting
                ? this.draftSeat >= 0
                    ? [this.draftSeat]
                    : []
                : this.prompt && !this.winner
                  ? [this.prompt.seat]
                  : [];
            const myTurn = turn.includes(seat);
            let transitView = null;
            if (this.transit) {
                const tr = this.transit;
                const canSee = tr.faceUp || tr.sender === seat || tr.knownTo.includes(seat);
                transitView = {
                    sender: tr.sender,
                    holder: tr.holder,
                    dir: tr.dir,
                    delivery: tr.delivery,
                    faceUp: tr.faceUp,
                    forced: tr.forced,
                    intercepted: tr.intercepted,
                    cardId: canSee ? tr.cardId : null
                };
            }
            return {
                native: true,
                phase: this.phase,
                active: this.turn,
                turnNo: this.turnNo,
                turn,
                over: !!this.winner,
                winner: this.winner,
                winReason: this.winReason,
                deck: this.pile.length,
                discard: this.discard.length,
                currentUseId: this.currentUseId,
                lockedSeats: [...this.lockedSeats],
                luredSeats: [...this.luredSeats],
                transit: transitView,
                draft: drafting && myTurn ? this.available() : null,
                decision: myTurn && !this.winner ? String(this.serial) : null,
                prompt: !drafting && myTurn && this.prompt ? this.prompt.text : '',
                options:
                    !drafting && myTurn && this.prompt
                        ? this.prompt.options.map(({ score, ...rest }) => rest)
                        : [],
                players: this.players.map((p) => {
                    const roleVisible = p.i === seat || !p.alive || !!this.winner;
                    const showHero = !drafting || p.i === seat;
                    const entry = {
                        i: p.i,
                        name: p.name,
                        ai: p.ai,
                        ready: !!p.hero,
                        role: roleVisible ? p.role : null,
                        camp: roleVisible ? p.camp : null,
                        hero: showHero ? p.hero : null,
                        female: showHero ? p.female : false,
                        concealed: showHero ? p.concealed : false,
                        skills: showHero && p.hero ? heroes[p.hero].skills : [],
                        secretMission: showHero && p.hero ? secretMissions[p.hero] : null,
                        usedOnce: { ...p.usedOnce },
                        alive: p.alive,
                        handCount: p.hand.length,
                        intel: p.intel.slice(),
                        counts: {
                            紅: this.intelCount(p, '紅'),
                            藍: this.intelCount(p, '藍'),
                            黑: this.intelCount(p, '黑')
                        }
                    };
                    if (p.i === seat) entry.hand = p.hand.slice();
                    return entry;
                }),
                events: this.events
            };
        }

        static replay(record) {
            const indices = Object.keys(record.players)
                .map(Number)
                .sort((a, b) => a - b);
            const seats = indices.map((i) => ({
                name: record.players[i].name,
                ai: record.players[i].ai
            }));
            const match = new Match(seats, record.seed);
            for (const move of record.actions) {
                if (!match.move(move.seat, move)) {
                    throw Error('無法重播第 ' + (match.actions.length + 1) + ' 個動作');
                }
            }
            return match;
        }

        record() {
            return {
                finished: !!this.winner,
                seed: this.seed,
                winner: this.winner,
                winReason: this.winReason,
                turnNo: this.turnNo,
                players: Object.fromEntries(
                    this.players.map((p) => [
                        p.i,
                        {
                            name: p.name,
                            ai: p.ai,
                            role: p.role,
                            hero: p.hero
                        }
                    ])
                ),
                actions: this.actions
            };
        }
    }

    const exported = { Match, cardSummary };
    if (typeof module === 'object') module.exports = exported;
    else window.Fengsheng = exported;
})();
