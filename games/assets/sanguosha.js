// All decisions, including responses during someone else's turn, suspend the same match.
(() => {
    'use strict';
    const D = typeof module === 'object' ? require('./sanguosha-data.js') : window.SanguoshaData;
    const { cards, heroes, generals, roles, red, slashes, basics, delayed } = D;
    const choice = (key, label, score = 0, detail = {}) => ({ key: String(key), label, score, ...detail });
    const pass = () => choice('pass', '略過', 0);
    const recastLabel = '重鑄（摸一張牌）';
    const canRecast = (f) => f.name === '鐵索連環' && f.ids.length === 1 && (!f.skill || f.skill === '連環');
    const dragonEffects = {
        火殺: '傷害加一',
        桃: '回復加一',
        閃: '棄當前回合角色一張牌',
        無懈可擊: '棄當前回合角色一張牌'
    };
    function formChoice(f, score) {
        let label = f.recast ? recastLabel : f.name === '鐵索連環' ? '鐵索連環（指定角色）' : f.name;
        if (f.dragonCount) label += f.dragonCount === 1 ? '（單張）' : '（雙張，' + dragonEffects[f.name] + '）';
        return choice(f.key, (f.skill ? f.skill + ' · ' : '') + label, score, {
            card: f.ids[0],
            skill: f.skill || undefined
        });
    }
    const cardLabel = (id) => cards[id].suit + D.rank(cards[id].rank) + ' ' + cards[id].name;
    const maximumHp = (hero, role, rulesVersion) => hero.hp + (role === '主公' && rulesVersion >= 3 ? 1 : 0);
    const startingHp = (hero, role, rulesVersion) => maximumHp(hero, role, rulesVersion) - (hero.hp - (hero.initialHp ?? hero.hp));
    const forbiddenForms =
        '護駕 激將 救援 黃天 頌威 暴虐 血裔 制霸 若愚 鑿險 志繼 魂姿 拜印 涅槃 亂武 業炎 化身 新生 狂暴 武魂 忍戒 七星'.split(
            ' '
        );
    const allZones = (p) => [...p.hand, ...Object.values(p.equip), ...p.judges.map((j) => j.id)];
    class Match {
        constructor(seats, seed = (Math.random() * 0x100000000) >>> 0, rulesVersion = 4) {
            if (seats.length !== 4) throw Error('三國殺須四個座位');
            this.seed = seed >>> 0;
            this.rulesVersion = rulesVersion;
            this.generals = generals.filter((h) => !h.since || h.since <= rulesVersion);
            this.rng = this.seed;
            this.players = seats.map((s, i) => ({
                i,
                name: s.name,
                ai: s.ai,
                hero: null,
                role: null,
                hand: [],
                equip: {},
                judges: [],
                field: [],
                stars: [],
                scars: [],
                forms: [],
                stolenSkills: [],
                marks: {},
                used: {},
                hp: 0,
                max: 0,
                alive: true,
                faceDown: false,
                chained: false
            }));
            this.pile = this.shuffle(cards.map((_, i) => i));
            this.discard = [];
            this.table = [];
            this.events = [];
            this.actions = [];
            this.serial = 0;
            this.sequence = 0;
            this.currentUseId = null;
            this.phase = '選將';
            this.turn = null;
            this.turnNo = 0;
            this.extra = [];
            this.afterLoss = [];
            this.winner = null;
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
            const r = roles.slice();
            for (const p of this.players) if (p.role) r.splice(r.indexOf(p.role), 1);
            return {
                roles: r,
                heroes: this.generals.filter((h) => !this.players.some((p) => p.hero === h.name)).map((h) => h.name)
            };
        }
        assign(p, role, hero) {
            const h = heroes[hero];
            const hp = startingHp(h, role, this.rulesVersion);
            Object.assign(p, { role, hero, hp, max: maximumHp(h, role, this.rulesVersion), faction: h.faction, female: h.female });
        }
        launch() {
            const a = this.available();
            this.shuffle(a.roles);
            this.shuffle(a.heroes);
            for (const p of this.players) if (!p.hero) this.assign(p, a.roles.pop(), a.heroes.pop());
            this.lord = this.players.find((p) => p.role === '主公').i;
            this.turn = this.lord;
            this.driver = this.run();
            this.resume();
        }
        move(seat, m) {
            if (!m || typeof m !== 'object' || this.winner) return false;
            if (this.phase === '選將' && !this.driver) {
                const a = this.available();
                if (seat !== this.draftSeat || !a.roles.includes(m.role) || !a.heroes.includes(m.hero))
                    return false;
                this.assign(this.players[seat], m.role, m.hero);
                this.actions.push({ seat, role: m.role, hero: m.hero });
                this.serial++;
                this.draftSeat = this.nextHuman();
                if (this.draftSeat < 0) this.launch();
                return true;
            }
            if (!this.prompt || seat !== this.prompt.seat) return false;
            if (m.effect) {
                const q = this.players[m.target];
                if (
                    !Number.isInteger(m.target) ||
                    !q?.alive ||
                    q.i === seat ||
                    !['rose', 'bottle', 'firework', 'egg'].includes(m.effect) ||
                    this.prompt.emoted
                )
                    return false;
                this.prompt.emoted = true;
                this.serial++;
                this.actions.push({ seat, target: q.i, effect: m.effect });
                this.event(
                    'emote',
                    this.players[seat],
                    this.players[seat].hero +
                        '向' +
                        q.hero +
                        { rose: '贈花', bottle: '舉杯', firework: '放爆竹', egg: '投擲雞蛋' }[m.effect],
                    { target: q.i, effect: m.effect }
                );
                return true;
            }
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
        bot() {
            const opts = this.prompt.options;
            return { key: opts.reduce((a, b) => (b.score > a.score ? b : a)).key };
        }
        *ask(p, text, options, panel = null) {
            if (!p?.alive || this.winner || !options.length) return null;
            return yield { seat: p.i, text, options, panel };
        }
        *yes(p, skill, score = 2) {
            return (
                (yield* this.ask(p, '是否發動' + skill + '？', [choice('yes', '發動' + skill, score), pass()])) ===
                'yes'
            );
        }
        event(kind, p, text, detail = {}) {
            const id = ++this.sequence;
            this.events.push({
                id,
                turnNo: this.turnNo,
                useId: kind === 'card' || kind === 'delay' ? id : this.currentUseId,
                kind,
                seat: p?.i ?? null,
                text,
                ...detail
            });
            return id;
        }
        targetNames(p, targets) {
            return targets.map((q) => (q === p ? '自己' : q.hero)).join('、');
        }
        skill(p, key, ...targets) {
            const to = targets.length ? '對' + this.targetNames(p, targets) : '';
            this.event('skill', p, p.hero + to + '發動【' + key + '】', {
                skill: key,
                target: targets[0]?.i,
                targets: targets.map((q) => q.i)
            });
        }
        has(p, key) {
            return !!(
                p &&
                !p.silenced &&
                (heroes[p.hero]?.skills.includes(key) ||
                    p.stolenSkills.includes(key) ||
                    p.formSkill === key ||
                    p.temp?.includes(key))
            );
        }
        lordHas(p, key) {
            return p.role === '主公' && this.has(p, key);
        }
        alive() {
            return this.players.filter((p) => p.alive);
        }
        order(start = this.turn) {
            return Array.from({ length: 4 }, (_, i) => this.players[(start + i) % 4]).filter((p) => p.alive);
        }
        others(p) {
            return this.order((p.i + 1) % 4).filter((q) => q !== p);
        }
        friendly(p, q) {
            return D.camps[p.role] === D.camps[q.role] ? 1 : -1;
        }
        aggression(p, q) {
            return (
                4 -
                this.friendly(p, q) * (6 + (q.max - q.hp) * 0.7) +
                (q.role === '主公' && p.role === '反賊' ? 3 : 0)
            );
        }
        suit(p, id) {
            return this.has(p, '紅顏') && cards[id].suit === '♠' ? '♥' : cards[id].suit;
        }
        name(p, id) {
            return this.has(p, '武神') && p.hand.includes(id) && this.suit(p, id) === '♥' ? '殺' : cards[id].name;
        }
        value(id) {
            return (
                { 桃: 9, 閃: 6, 無懈可擊: 7, 酒: 5, 殺: 3, 火殺: 4, 雷殺: 4, 閃電: 1, 無中生有: 8 }[
                    cards[id].name
                ] ?? 4
            );
        }
        range(p, excluded = []) {
            return excluded.includes(p.equip.武器) ? 1 : D.weapon[cards[p.equip.武器]?.name] || 1;
        }
        distance(p, q, excluded = []) {
            if (p === q) return 0;
            const a = this.alive(),
                d = Math.abs(a.indexOf(p) - a.indexOf(q));
            return Math.max(
                1,
                Math.min(d, a.length - d) -
                    (p.equip.進攻馬 != null && !excluded.includes(p.equip.進攻馬)) -
                    (this.has(p, '馬術') ? 1 : 0) -
                    (this.has(p, '屯田') ? p.field.length : 0) +
                    (q.equip.防禦馬 != null) +
                    (this.has(q, '飛影') ? 1 : 0)
            );
        }
        *target(p, text, targets, scorer = (q) => this.aggression(p, q), optional = false) {
            const opts = targets.map((q) => choice(q.i, q.hero, scorer(q), { target: q.i }));
            if (!opts.length) return null;
            if (optional) opts.push(optional === true ? pass() : optional);
            const pick = yield* this.ask(p, text, opts);
            return this.players[pick] || null;
        }
        *pick(p, text, ids, score = (id) => 10 - this.value(id), optional = false) {
            const opts = ids.map((id) => choice(id, cardLabel(id), score(id), { card: id }));
            if (!opts.length) return null;
            if (optional) opts.push(pass());
            const k = yield* this.ask(p, text, opts);
            return k == null || k === 'pass' ? null : Number(k);
        }
        *many(p, text, candidates, min, max, score = (id) => 10 - this.value(id), canComplete = null) {
            const selected = [];
            while (selected.length < max) {
                const rest = candidates.filter(
                    (id) => !selected.includes(id) && (!canComplete || canComplete([...selected, id]))
                );
                if (!rest.length) break;
                const id = yield* this.pick(
                    p,
                    text + '（已選 ' + selected.length + ' 張）',
                    rest,
                    score,
                    selected.length >= min
                );
                if (id === null) break;
                selected.push(id);
            }
            return selected;
        }
        take(n) {
            const xs = [];
            while (xs.length < n) {
                if (!this.pile.length) {
                    if (!this.discard.length) break;
                    this.pile = this.shuffle(this.discard.splice(0));
                }
                xs.push(this.pile.pop());
            }
            return xs;
        }
        draw(p, n) {
            if (!p?.alive || n <= 0) return [];
            const xs = this.take(n);
            p.hand.push(...xs);
            if (xs.length)
                this.event('draw', p, p.hero + '摸了 ' + xs.length + ' 張牌', {
                    count: xs.length,
                    opening: this.phase === '開局'
                });
            return xs;
        }
        recover(p, n = 1) {
            if (!p?.alive || p.hp >= p.max) return;
            const prev = p.hp;
            p.hp = Math.min(p.max, p.hp + n);
            while (p.scars.length > Math.max(0, 1 - p.hp)) this.discard.push(p.scars.pop());
            this.event('heal', p, p.hero + '回復 ' + (p.hp - prev) + ' 點體力', { amount: p.hp - prev });
        }
        flip(p) {
            p.faceDown = !p.faceDown;
            this.event('flip', p, p.hero + (p.faceDown ? '翻至背面' : '翻回正面'));
        }
        lose(p, ids) {
            const before = p.hand.length;
            let equipment = 0,
                lion = false;
            for (const id of ids) {
                const i = p.hand.indexOf(id);
                if (i >= 0) {
                    p.hand.splice(i, 1);
                    continue;
                }
                const s = Object.keys(p.equip).find((k) => p.equip[k] === id);
                if (s) {
                    delete p.equip[s];
                    equipment++;
                    if (cards[id].name === '白銀獅子') lion = true;
                    continue;
                }
                const j = p.judges.findIndex((c) => c.id === id);
                if (j >= 0) {
                    p.judges.splice(j, 1);
                    continue;
                }
                for (const z of [p.field, p.stars]) {
                    const idx = z.indexOf(id);
                    if (idx >= 0) {
                        z.splice(idx, 1);
                        break;
                    }
                }
            }
            if (ids.length && p.alive)
                this.afterLoss.push({
                    p,
                    empty: before > 0 && !p.hand.length,
                    equipment,
                    lion,
                    off: p.i !== this.turn
                });
        }
        *losses() {
            while (this.afterLoss.length && !this.winner) {
                const { p, empty, equipment, lion, off } = this.afterLoss.shift();
                if (!p.alive) continue;
                if (lion) this.recover(p);
                if (empty && this.has(p, '連營') && (yield* this.yes(p, '連營'))) {
                    this.skill(p, '連營');
                    this.draw(p, 1);
                }
                for (let i = 0; i < equipment; i++)
                    if (this.has(p, '梟姬') && (yield* this.yes(p, '梟姬'))) {
                        this.skill(p, '梟姬');
                        this.draw(p, 2);
                    }
                if (off && this.has(p, '屯田') && (yield* this.yes(p, '屯田'))) {
                    this.skill(p, '屯田');
                    yield* this.judge(p, '屯田', (id, s) => (s !== '♥' ? 'field' : null));
                }
            }
        }
        trash(p, ids) {
            this.lose(p, ids);
            this.discard.push(...ids);
        }
        give(p, q, ids, skill) {
            this.lose(p, ids);
            q.hand.push(...ids);
            if (skill)
                this.event(
                    'transfer',
                    p,
                    p.hero + '以【' + skill + '】將 ' + ids.length + ' 張手牌交給' + q.hero,
                    { target: q.i }
                );
        }
        reclaim(ids, to) {
            for (const id of ids) {
                const idx = this.table.indexOf(id);
                if (idx >= 0) {
                    this.table.splice(idx, 1);
                    to.push(id);
                }
            }
        }
        *toss(p, n, handOnly = false) {
            const pool = handOnly ? p.hand.slice() : [...p.hand, ...Object.values(p.equip)];
            const ids = pool.length <= n ? pool : yield* this.many(p, '選擇要棄置的牌', pool, n, n);
            this.trash(p, ids);
            yield* this.losses();
            return ids;
        }
        *zone(p, q, text, take = true, judges = true) {
            const options = [];
            const backs = p === q ? [] : this.shuffle(q.hand.slice());
            for (let i = 0; i < backs.length; i++)
                options.push(choice('hand/' + i, '手牌 ' + (i + 1), 5, { back: true }));
            for (const id of [
                ...(p === q ? q.hand : []),
                ...Object.values(q.equip),
                ...(judges ? q.judges.map((j) => j.id) : [])
            ])
                options.push(
                    choice(id, cardLabel(id), p === q ? -this.value(id) : cards[id].slot ? 7 : 1, { card: id })
                );
            if (!options.length) return null;
            const k = yield* this.ask(p, text + ' · ' + q.hero, options, { title: text, owner: q.i });
            if (k === null) return null;
            const id = k.startsWith('hand/') ? backs[Number(k.slice(5))] : Number(k);
            if (take) this.give(q, p, [id]);
            else this.trash(q, [id]);
            const description = take && k.startsWith('hand/') ? '一張手牌' : '【' + cardLabel(id) + '】';
            this.event(
                take ? 'transfer' : 'discard',
                p,
                p.hero + (take ? '獲得' : '棄置') + q.hero + '的' + description,
                { target: q.i }
            );
            yield* this.losses();
            return id;
        }
        *judge(p, reason, keep) {
            let id = this.take(1)[0];
            if (id == null) return null;
            this.event('judge', p, p.hero + '進行【' + reason + '】判定，翻出' + cardLabel(id), {
                card: id,
                skill: reason
            });
            for (const q of this.order()) {
                let skill = this.has(q, '鬼才')
                    ? '鬼才'
                    : this.has(q, '鬼道')
                      ? '鬼道'
                      : this.has(q, '極略') && q.marks.忍
                        ? '極略'
                        : null;
                if (!skill) continue;
                const ids =
                    skill === '鬼道'
                        ? [...q.hand, ...Object.values(q.equip)].filter((c) => !red(this.suit(q, c)))
                        : q.hand;
                const alt = yield* this.pick(q, skill + ' · 可更改' + reason + '判定', ids, () => -1, true);
                if (alt === null) continue;
                if (skill === '極略') q.marks.忍--;
                this.lose(q, [alt]);
                (skill === '鬼道' ? q.hand : this.discard).push(id);
                id = alt;
                this.skill(q, skill);
                this.event('judge', p, q.hero + '將' + p.hero + '的【' + reason + '】判定改為' + cardLabel(id), {
                    card: id,
                    skill: reason,
                    source: q.i
                });
            }
            const suit = this.suit(p, id),
                place = keep?.(id, suit);
            if (place === 'field') p.field.push(id);
            else if (place === 'hand' || (this.has(p, '天妒') && (yield* this.yes(p, '天妒')))) p.hand.push(id);
            else this.discard.push(id);
            const lord = this.players[this.lord];
            if (
                p !== lord &&
                lord.alive &&
                this.lordHas(lord, '頌威') &&
                p.faction === '魏' &&
                !red(suit) &&
                (yield* this.yes(p, '頌威', this.friendly(p, lord)))
            )
                this.draw(lord, 1);
            yield* this.losses();
            return { id, suit, rank: cards[id].rank };
        }
        *pindian(p, q, collect = false) {
            if (p === q || !p.hand.length || !q.hand.length) return false;
            const a = yield* this.pick(p, '拼點 · 暗選一張牌', p.hand, (id) => cards[id].rank);
            const b = yield* this.pick(q, '與' + p.hero + '拼點 · 暗選一張牌', q.hand, (id) => cards[id].rank);
            this.lose(p, [a]);
            this.lose(q, [b]);
            this.table.push(a, b);
            this.event('pindian', p, p.hero + '與' + q.hero + '拼點', { target: q.i, card: a, second: b });
            if (collect && cards[b].rank >= cards[a].rank && (yield* this.yes(q, '制霸')))
                this.reclaim([a, b], q.hand);
            this.reclaim([a, b], this.discard);
            yield* this.losses();
            return cards[a].rank > cards[b].rank;
        }
        *loseHp(p, n = 1) {
            if (!p?.alive || this.winner) return;
            p.hp -= n;
            this.event('loss', p, p.hero + '失去 ' + n + ' 點體力', { amount: n });
            if (p.hp < 1) yield* this.dying(p, null);
        }
        *dying(p, source) {
            if (this.has(p, '不屈') && (yield* this.yes(p, '不屈'))) {
                p.scars.push(...this.take(Math.max(0, 1 - p.hp - p.scars.length)));
                if (
                    p.scars.length === 1 - p.hp &&
                    new Set(p.scars.map((id) => cards[id].rank)).size === p.scars.length
                ) {
                    this.skill(p, '不屈');
                    return;
                }
            }
            this.event('dying', p, p.hero + '瀕死');
            if (this.has(p, '涅槃') && !p.marks.涅槃 && (yield* this.yes(p, '涅槃'))) {
                p.marks.涅槃 = 1;
                this.skill(p, '涅槃');
                this.trash(p, allZones(p));
                p.chained = p.faceDown = false;
                this.draw(p, 3);
                this.recover(p, Math.min(3, p.max) - p.hp);
                yield* this.losses();
                return;
            }
            for (const q of this.order()) {
                if (q !== p && q.i !== this.turn && this.has(this.players[this.turn], '完殺')) continue;
                while (p.hp < 1 && q.alive) {
                    const legal = this.responseOptions(q, '桃');
                    if (q === p) legal.push(...this.responseOptions(q, '酒'));
                    if (!legal.length) break;
                    const use = yield* this.chooseResponse(
                        q,
                        legal,
                        '救援' + p.hero,
                        this.friendly(q, p) >= 0 ? 12 : -4,
                        { rescue: p }
                    );
                    if (!use) break;
                    yield* this.tushe(q, 1);
                    this.recover(
                        p,
                        1 +
                            Number(use.dragonCount === 2) +
                            (q !== p && q.faction === '吳' && this.lordHas(p, '救援') ? 1 : 0)
                    );
                }
            }
            if (p.hp < 1) yield* this.die(p, source);
        }
        *die(p, source) {
            if (!p.alive) return;
            p.alive = false;
            this.event('death', p, p.hero + '陣亡 · ' + p.role, { role: p.role, source: source?.i });
            if (source) {
                source.kills = (source.kills || 0) + 1;
                source.killedThisTurn = true;
                this.event('streak', source, source.hero + '完成第 ' + source.kills + ' 破', {
                    count: source.kills
                });
            }
            if (!this.players[this.lord].alive || !this.alive().some((q) => q.role === '反賊')) {
                this.winner = this.players[this.lord].alive ? '主忠' : '反賊';
                this.phase = '結算';
                this.event('victory', null, this.winner + '陣營獲勝');
                return;
            }
            if (this.has(p, '斷腸') && source) source.silenced = true;
            for (const q of this.alive())
                if (
                    this.has(q, '行殤') &&
                    (p.hand.length || Object.keys(p.equip).length) &&
                    (yield* this.yes(q, '行殤'))
                ) {
                    this.skill(q, '行殤', p);
                    this.give(p, q, [...p.hand, ...Object.values(p.equip)]);
                    break;
                }
            this.trash(p, allZones(p));
            for (const z of [p.field, p.stars, p.scars]) this.discard.push(...z.splice(0));
            if (source?.alive) {
                if (p.role === '反賊') this.draw(source, 3);
                if (p.role === '忠臣' && source.i === this.lord)
                    this.trash(source, [...source.hand, ...Object.values(source.equip)]);
            }
            if (this.has(p, '武魂')) {
                const xs = this.alive().filter((q) => q.marks.夢魘 > 0);
                const max = Math.max(0, ...xs.map((q) => q.marks.夢魘));
                if (xs.length) {
                    const best = xs.filter((q) => q.marks.夢魘 === max);
                    let q = best[0];
                    if (best.length > 1) {
                        const key = yield {
                            seat: p.i,
                            text: '武魂 · 選擇判定者',
                            options: best.map((t) => choice(t.i, t.hero))
                        };
                        q = this.players[key];
                    }
                    const j = yield* this.judge(q, '武魂');
                    if (j && !['桃', '桃園結義'].includes(cards[j.id].name)) yield* this.die(q, null);
                }
            }
            yield* this.losses();
        }
        *damage(source, p, n = 1, nature = '', ids = [], cause = '', spread = false, armorOff = false) {
            if (!p?.alive || this.winner) return;
            if (p.fog != null && nature !== '雷') {
                this.event('prevent', p, '【大霧】防止了' + p.hero + '將受到的傷害', { target: p.i });
                return;
            }
            if (nature === '火') {
                if (p.wind != null) n++;
                if (!armorOff && cards[p.equip.防具]?.name === '藤甲') n++;
            }
            if (!armorOff && cards[p.equip.防具]?.name === '白銀獅子') n = Math.min(n, 1);
            if (this.has(p, '天香') && p.hand.some((c) => this.suit(p, c) === '♥')) {
                const cost = yield* this.pick(
                    p,
                    '天香 · 棄紅桃轉移傷害',
                    p.hand.filter((c) => this.suit(p, c) === '♥'),
                    () => 5,
                    true
                );
                if (cost !== null) {
                    const to = yield* this.target(p, '天香 · 選擇承受者', this.others(p));
                    this.trash(p, [cost]);
                    this.skill(p, '天香', to);
                    yield* this.losses();
                    yield* this.damage(source, to, n, nature, ids, cause, spread);
                    if (to.alive) this.draw(to, Math.max(0, to.max - to.hp));
                    return;
                }
            }
            if (source?.alive && this.has(p, '耀武') && slashes.includes(cause) && ids.length === 1 &&
                red(this.suit(source, ids[0]))) {
                this.skill(p, '耀武', source);
                const heal = source.hp < source.max && (yield* this.ask(source, '耀武 · 選擇效果', [
                    choice('heal', '回復一點體力', 3), choice('draw', '摸一張牌', 2)
                ])) === 'heal';
                if (heal) this.recover(source);
                else this.draw(source, 1);
            }
            const linked = !!nature && p.chained;
            const chain = linked && !spread ? this.order().filter((q) => q !== p && q.chained) : [];
            const close = source && this.distance(source, p) <= 1;
            if (linked) p.chained = false;
            p.hp -= n;
            const from = (source?.hero || '') + (cause ? (source ? '以' : '') + '【' + cause + '】' : '');
            const amount = n + ' 點' + (nature || '') + '傷害';
            const damageText = from
                ? from + (spread ? '經鐵索連環' : '') + '對' + p.hero + '造成 ' + amount
                : p.hero + '受到 ' + amount;
            this.event('damage', p, damageText, {
                source: source?.i,
                target: p.i,
                cause,
                spread,
                nature,
                amount: n
            });
            if (source) {
                if (this.has(source, '狂暴')) source.marks.暴怒 += n;
                if (this.has(p, '武魂')) source.marks.夢魘 = (source.marks.夢魘 || 0) + n;
            }
            if (this.has(p, '狂暴')) p.marks.暴怒 += n;
            if (this.has(p, '忍戒')) p.marks.忍 = (p.marks.忍 || 0) + n;
            if (p.hp < 1) yield* this.dying(p, source);
            if (this.winner) return;
            if (source?.alive) {
                if (close && this.has(source, '狂骨')) this.recover(source, n);
                const lord = this.players[this.lord];
                if (
                    source !== lord &&
                    source.faction === '群' &&
                    this.lordHas(lord, '暴虐') &&
                    (yield* this.yes(source, '暴虐', this.friendly(source, lord)))
                ) {
                    if ((yield* this.judge(source, '暴虐'))?.suit === '♠') this.recover(lord);
                }
                if (
                    source !== p &&
                    p.alive &&
                    source.hand.length &&
                    p.hand.length &&
                    slashes.includes(cause) &&
                    this.has(source, '烈刃') &&
                    (yield* this.yes(source, '烈刃')) &&
                    (yield* this.pindian(source, p))
                )
                    yield* this.zone(source, p, '烈刃', true, false);
            }
            if (p.alive) yield* this.hurtSkills(p, source, n, ids);
            if (p.alive && slashes.includes(cause))
                for (const q of this.order())
                    if (this.has(q, '悲歌')) {
                        const cost = yield* this.pick(
                            q,
                            '悲歌 · 棄牌令' + p.hero + '判定',
                            [...q.hand, ...Object.values(q.equip)],
                            () => this.friendly(q, p) * 2,
                            true
                        );
                        if (cost === null) continue;
                        this.trash(q, [cost]);
                        this.skill(q, '悲歌', p);
                        const j = yield* this.judge(p, '悲歌');
                        if (!j) continue;
                        if (j.suit === '♥') this.recover(p);
                        if (j.suit === '♦') this.draw(p, 2);
                        if (j.suit === '♣' && source?.alive) yield* this.toss(source, 2);
                        if (j.suit === '♠' && source?.alive) this.flip(source);
                    }
            for (const q of chain)
                if (q.alive && q.chained && !this.winner)
                    yield* this.damage(source, q, n, nature, ids, cause, true);
        }
        *hurtSkills(p, source, n, ids) {
            if (this.has(p, '奸雄') && ids.some((id) => this.table.includes(id)) && (yield* this.yes(p, '奸雄'))) {
                this.skill(p, '奸雄');
                this.reclaim(ids, p.hand);
            }
            if (this.has(p, '反饋') && source?.alive && allZones(source).length && (yield* this.yes(p, '反饋'))) {
                this.skill(p, '反饋', source);
                yield* this.zone(p, source, '反饋', true, false);
            }
            if (this.has(p, '剛烈') && source?.alive && (yield* this.yes(p, '剛烈'))) {
                this.skill(p, '剛烈', source);
                const j = yield* this.judge(p, '剛烈');
                if (j && j.suit !== '♥') {
                    const drop =
                        source.hand.length >= 2 &&
                        (yield* this.ask(source, '剛烈 · 棄兩張手牌或受傷', [
                            choice('discard', '棄兩張手牌', source.hp < 3 ? 4 : 0),
                            choice('hurt', '承受傷害', 1)
                        ])) === 'discard';
                    if (drop) yield* this.toss(source, 2, true);
                    else yield* this.damage(p, source, 1, '', [], '剛烈');
                }
            }
            const exile = this.has(p, '放逐') ? '放逐' : this.has(p, '極略') && p.marks.忍 ? '極略' : null;
            if (exile) {
                const to = yield* this.target(
                    p,
                    '放逐 · 選擇翻面角色',
                    this.others(p),
                    (q) => (q.faceDown ? this.friendly(p, q) : this.aggression(p, q) - (p.max - p.hp)),
                    true
                );
                if (to) {
                    if (exile === '極略') p.marks.忍--;
                    this.skill(p, '放逐', to);
                    this.draw(to, p.max - p.hp);
                    this.flip(to);
                }
            }
            for (let i = 0; i < n && p.alive && !this.winner; i++) {
                if (this.has(p, '遺計') && (yield* this.yes(p, '遺計'))) {
                    this.skill(p, '遺計');
                    const gained = this.draw(p, 2);
                    for (const c of gained) {
                        const to = yield* this.target(
                            p,
                            '遺計 · 分配' + cardLabel(c),
                            this.others(p),
                            (q) => this.friendly(p, q) - 2,
                            true
                        );
                        if (to) this.give(p, to, [c], '遺計');
                    }
                    yield* this.losses();
                }
                if (this.has(p, '節命')) {
                    const to = yield* this.target(
                        p,
                        '節命 · 選擇補牌角色',
                        this.alive(),
                        (q) => (Math.min(5, q.max) - q.hand.length) * (this.friendly(p, q) + 0.3),
                        true
                    );
                    if (to) {
                        this.skill(p, '節命', to);
                        this.draw(to, Math.min(5, to.max) - to.hand.length);
                    }
                }
                if (this.has(p, '歸心') && (yield* this.yes(p, '歸心', p.faceDown ? 10 : 3))) {
                    this.skill(p, '歸心');
                    for (const q of this.others(p)) yield* this.zone(p, q, '歸心');
                    this.flip(p);
                }
                if (this.has(p, '新生') && (yield* this.yes(p, '新生'))) {
                    this.skill(p, '新生');
                    this.addForms(p, 1);
                }
            }
        }
        offers(p, request = null) {
            const out = [],
                accept = (name) => !request || (request === '殺' ? slashes.includes(name) : request === name);
            const add = (name, ids, skill = '', pool = null, count = 0, dragonCount = 0) => {
                if (!accept(name)) return;
                const key = [name, skill, ...ids].join('/') + (dragonCount === 2 ? '/雙張' : '');
                const form = { name, ids, skill, pool, count, key, dragonCount };
                out.push(form);
                if (!request && canRecast(form)) out.push({ ...form, key: '重鑄/' + ids[0], recast: true });
            };
            for (const id of [...p.hand, ...Object.values(p.equip)]) {
                const hand = p.hand.includes(id),
                    s = this.suit(p, id),
                    r = red(s),
                    n = this.name(p, id);
                if (hand) add(n, [id]);
                if (!request && s === '♦' && this.has(p, '立牧')) add('樂不思蜀', [id], '立牧');
                const convert = (skill, test, name) => {
                    if (test && this.has(p, skill) && (!hand || n !== name)) add(name, [id], skill);
                };
                convert('武聖', r, '殺');
                convert('龍膽', hand && n === '閃', '殺');
                convert('龍膽', hand && slashes.includes(n), '閃');
                convert('傾國', hand && !r, '閃');
                convert('急救', p.i !== this.turn && r, '桃');
                convert('酒池', hand && s === '♠', '酒');
                convert('國色', s === '♦', '樂不思蜀');
                convert('奇襲', !r, '過河拆橋');
                convert('看破', hand && !r, '無懈可擊');
                convert('火計', hand && r, '火攻');
                convert('連環', hand && s === '♣', '鐵索連環');
                convert('斷糧', !r && ['基本', '裝備'].includes(cards[id].type), '兵糧寸斷');
                convert('雙雄', hand && p.duelColor != null && r !== p.duelColor, '決鬥');
            }
            if (this.has(p, '急襲')) for (const id of p.field) add('順手牽羊', [id], '急襲');
            if (p.hand.length >= 2 && cards[p.equip.武器]?.name === '丈八蛇矛')
                add('殺', [], '丈八蛇矛', p.hand, 2);
            for (const [s, n] of Object.entries({ '♥': '桃', '♦': '火殺', '♣': '閃', '♠': '無懈可擊' })) {
                const h = p.hand.filter((id) => this.suit(p, id) === s),
                    z = [...h, ...Object.values(p.equip).filter((id) => this.suit(p, id) === s)];
                if (this.has(p, '龍魂') && accept(n)) {
                    if (this.rulesVersion < 2) {
                        const cost = Math.max(1, p.hp);
                        if (z.length >= cost) add(n, [], '龍魂' + s, z, cost);
                    } else {
                        for (const id of z) {
                            add(n, [id], '龍魂' + s, null, 0, 1);
                            if (z.length > 1)
                                add(
                                    n,
                                    [id],
                                    '龍魂' + s,
                                    z.filter((other) => other !== id),
                                    1,
                                    2
                                );
                        }
                    }
                }
                if (this.has(p, '亂擊') && h.length >= 2) add('萬箭齊發', [], '亂擊' + s, h, 2);
            }
            if (this.has(p, '蠱惑') && p.hand.length) {
                const names = request
                    ? [request]
                    : [
                          ...basics,
                          ...Object.keys(D.faces).filter(
                              (n) => !basics.includes(n) && !D.slot(n) && !delayed.includes(n)
                          )
                      ];
                for (const n of names) add(n, [], '蠱惑', p.hand, 1);
            }
            return out;
        }
        responseOptions(p, name) {
            return this.offers(p, name);
        }
        *completeDragonPair(p, f, eligible) {
            const pool = eligible ? f.pool.filter(eligible) : f.pool;
            const id = yield* this.pick(p, f.skill + ' · 已選' + cardLabel(f.ids[0]) + '，再選一張同花色牌', pool);
            return id == null ? null : { ...f, ids: [f.ids[0], id], pool: null };
        }
        *payForm(p, f) {
            const ids = f.pool
                ? yield* this.many(
                      p,
                      f.skill + ' · 選擇用牌',
                      f.pool.slice(),
                      f.count,
                      f.count,
                      (id) => (f.skill === '蠱惑' && this.name(p, id) === f.name ? 15 : 10 - this.value(id)),
                      f.canComplete
                  )
                : f.ids.slice();
            const honest =
                f.skill === '蠱惑' &&
                (this.name(p, ids[0]) === f.name || (f.name === '殺' && slashes.includes(this.name(p, ids[0]))));
            const suit = ids.length === 1 || f.dragonCount === 2 ? this.suit(p, ids[0]) : null;
            this.lose(p, ids);
            this.table.push(...ids);
            if (f.dragonCount) {
                const effect = f.dragonCount === 2 ? '，' + dragonEffects[f.name] : '';
                this.event(
                    'skill',
                    p,
                    p.hero + '以 ' + ids.length + ' 張' + suit + '牌發動【龍魂】轉化為【' + f.name + '】' + effect,
                    { skill: '龍魂' }
                );
            } else if (f.skill) this.skill(p, f.skill.replace(/[♥♦♣♠]/g, ''));
            if (f.skill === '蠱惑') {
                const challengers = [];
                for (const q of this.others(p))
                    if (
                        q.hp > 0 &&
                        (yield* this.ask(q, p.hero + '蠱惑宣告' + f.name, [
                            choice(
                                'doubt',
                                '質疑',
                                this.friendly(q, p) < 1 && this.random() < (f.name === '無中生有' ? 0.48 : 0.2)
                                    ? 2
                                    : -1
                            ),
                            pass()
                        ])) === 'doubt'
                    )
                        challengers.push(q);
                for (const q of challengers) {
                    if (honest) yield* this.loseHp(q);
                    else this.draw(q, 1);
                }
                if (challengers.length && (!honest || suit !== '♥')) {
                    this.reclaim(ids, this.discard);
                    yield* this.losses();
                    return null;
                }
            }
            return { ids, suit };
        }
        *trickPlayed(p) {
            if (this.has(p, '無謀')) {
                if (
                    p.marks.暴怒 &&
                    (yield* this.ask(p, '無謀 · 使用錦囊的代價', [
                        choice('mark', '移去暴怒', 3),
                        choice('hp', '失去體力')
                    ])) === 'mark'
                )
                    p.marks.暴怒--;
                else yield* this.loseHp(p);
            }
            if (
                p.alive &&
                (this.has(p, '集智') || (this.has(p, '極略') && p.marks.忍)) &&
                (yield* this.yes(p, '集智'))
            ) {
                if (!this.has(p, '集智')) p.marks.忍--;
                this.skill(p, '集智');
                this.draw(p, 1);
            }
        }
        dragonScore(p, f, rescue = null, attacking = false) {
            if (f.dragonCount !== 2) return 0;
            if (f.name === '火殺') return attacking ? 2 : -2;
            if (f.name === '桃') return (rescue || p).max - (rescue || p).hp >= 2 ? 2 : -2;
            const actor = this.players[this.turn];
            return actor?.alive &&
                (actor.hand.length || Object.keys(actor.equip).length) &&
                this.friendly(p, actor) < 0
                ? 2
                : -2;
        }
        *chooseForm(p, forms, text, score, rescue = null, attacking = false) {
            if (!forms.length) return null;
            const opts = forms.map((f) =>
                formChoice(
                    f,
                    score +
                        this.dragonScore(p, f, rescue, attacking) -
                        (f.ids.length ? this.value(f.ids[0]) * 0.1 : 1) -
                        (f.skill === '蠱惑' ? 2 : 0)
                )
            );
            opts.push(pass());
            const key = yield* this.ask(p, text, opts);
            return forms.find((f) => f.key === key);
        }
        responseEvent(p, name, ids, context, armor = false) {
            const { from, cause, affected, forPlayer, rescue } = context || {};
            let text =
                p.hero +
                (forPlayer ? '替' + forPlayer.hero : '') +
                (armor ? '以八卦陣視為' : '打出') +
                '【' +
                name +
                '】';
            if (rescue) text += '救援' + (rescue === p ? '自己' : rescue.hero);
            else if (cause)
                text +=
                    '回應' +
                    (from ? from.hero + '的' : '') +
                    '【' +
                    cause +
                    '】' +
                    (affected ? '（對象為' + affected.hero + '）' : '');
            this.event('response', p, text, {
                as: name,
                card: ids[0],
                cards: ids,
                target: (rescue || from)?.i,
                cause,
                affected: affected?.i,
                forSeat: forPlayer?.i
            });
        }
        unanswered(p, from, cause, need, ordinal = '') {
            this.event(
                'unanswered',
                p,
                p.hero + '未對' + from.hero + '的【' + cause + '】打出' + ordinal + '【' + need + '】',
                {
                    target: from.i,
                    cause,
                    need
                }
            );
        }
        *chooseResponse(p, forms, text, score = 6, context = null) {
            let f = yield* this.chooseForm(p, forms, text, score, context?.rescue);
            if (f?.dragonCount === 2) f = yield* this.completeDragonPair(p, f);
            if (!f) return null;
            const paid = yield* this.payForm(p, f);
            if (!paid) return null;
            this.responseEvent(p, f.name, paid.ids, context);
            if (f.dragonCount === 2 && !red(paid.suit)) {
                const actor = this.players[this.turn];
                if (actor?.alive) yield* this.zone(p, actor, '龍魂 · 棄置當前回合角色一張牌', false, false);
            }
            if (f.name === '無懈可擊') yield* this.trickPlayed(p);
            if (slashes.includes(f.name) && this.turn === p.i && this.phase === '出牌') p.usedSlash = true;
            this.reclaim(paid.ids, this.discard);
            yield* this.losses();
            if (f.name === '閃') yield* this.thunder(p);
            return f;
        }
        *thunder(p) {
            if (!this.has(p, '雷擊')) return;
            const to = yield* this.target(
                p,
                '雷擊 · 選擇判定者',
                this.alive(),
                (q) => this.aggression(p, q),
                true
            );
            if (to) {
                this.skill(p, '雷擊', to);
                if ((yield* this.judge(to, '雷擊'))?.suit === '♠') yield* this.damage(p, to, 2, '雷', [], '雷擊');
            }
        }
        *respond(p, name, text, score = 7, armor = true, delegate = true, context = null) {
            if (
                name === '閃' &&
                armor &&
                (cards[p.equip.防具]?.name === '八卦陣' || (p.equip.防具 == null && this.has(p, '八陣'))) &&
                (yield* this.yes(p, '八卦陣', score))
            ) {
                if (red((yield* this.judge(p, '八卦陣'))?.suit)) {
                    this.responseEvent(p, '閃', [], context, true);
                    yield* this.thunder(p);
                    return true;
                }
            }
            const skill = name === '閃' ? '護駕' : name === '殺' ? '激將' : null;
            if (delegate && skill && this.lordHas(p, skill)) {
                const helpers = this.others(p).filter((q) => q.faction === (name === '閃' ? '魏' : '蜀'));
                if (helpers.length && (yield* this.yes(p, skill)))
                    for (const q of helpers)
                        if (
                            yield* this.respond(
                                q,
                                name,
                                skill + ' · 代' + p.hero + '出' + name,
                                this.friendly(q, p) * 8,
                                true,
                                false,
                                { ...context, forPlayer: p }
                            )
                        )
                            return true;
            }
            return !!(yield* this.chooseResponse(p, this.responseOptions(p, name), text, score, context));
        }
        *nullified(p, q, name) {
            let negate = false,
                from = p,
                cause = name,
                start = this.turn;
            for (;;) {
                let changed = false;
                for (const r of this.order(start)) {
                    const opts = this.responseOptions(r, '無懈可擊');
                    if (!opts.length) continue;
                    const good = ['無中生有', '五穀豐登', '桃園結義', '鐵索解連'].includes(name);
                    const rel = this.friendly(r, q),
                        score = (good ? -1 : 1) * (negate ? -1 : 1) * rel * 5 - 1;
                    if (
                        yield* this.chooseResponse(
                            r,
                            opts,
                            '無懈可擊 · ' + (negate ? '反制無懈' : '取消' + name) + '（' + q.hero + '）',
                            score,
                            { from, cause, affected: q }
                        )
                    ) {
                        negate = !negate;
                        from = r;
                        cause = '無懈可擊';
                        changed = true;
                        start = (r.i + 1) % 4;
                        break;
                    }
                }
                if (!changed) {
                    if (negate)
                        this.event('nullified', q, '【無懈可擊】抵銷了【' + name + '】對' + q.hero + '的效果', {
                            target: q.i,
                            cause: name
                        });
                    return negate;
                }
            }
        }
        limuReaches(p, q, excluded = []) {
            return p !== q && p.judges.length > 0 && this.has(p, '立牧') && this.distance(p, q, excluded) <= this.range(p, excluded);
        }
        canSlash(p, q, free = false, ignoreDistance = false, excluded = []) {
            return (
                q !== p &&
                q.alive &&
                !(this.has(q, '空城') && !q.hand.length) &&
                !this.others(p).some((r) => r !== q && this.has(r, '同疾') && r.hand.length > r.hp &&
                    this.distance(p, r, excluded) <= this.range(p, excluded)) &&
                (ignoreDistance || p.tianyi === 1 || this.distance(p, q, excluded) <= this.range(p, excluded)) &&
                (free || (p.tianyi !== -1 && this.limuReaches(p, q, excluded)) ||
                    (p.tianyi !== -1 &&
                        (this.has(p, '咆哮') ||
                            cards[p.equip.武器]?.name === '諸葛連弩' ||
                            p.slashCount < 1 + (p.tianyi === 1))))
            );
        }
        collateralVictims(user, wielder, form) {
            // If this is the user's last hand card, 空城 takes effect before the compelled 殺.
            const last =
                user.hand.length === 1 &&
                this.has(user, '空城') &&
                (form.ids.includes(user.hand[0]) || (form.pool?.length === 1 && form.pool[0] === user.hand[0]));
            return this.others(wielder).filter((q) => !(last && q === user) && this.canSlash(wielder, q, true));
        }
        slashPayment(p, f, targets, free) {
            // A weapon or offensive horse spent on a slash must already be excluded from its range.
            const unlimited = this.has(p, '武神') && f.ids.length === 1 && this.suit(p, f.ids[0]) === '♥';
            const reaches = (cost) => targets.every((q) => this.canSlash(p, q, free, unlimited, cost));
            const gear = [p.equip.武器, p.equip.進攻馬].filter((id) => id != null && f.pool?.includes(id));
            if (!gear.length) return reaches(f.ids) ? () => true : null;
            let combinations = [[]];
            for (const id of gear) combinations = combinations.concat(combinations.map((cost) => [...cost, id]));
            const safeCount = f.pool.length - gear.length;
            const legal = combinations.filter(
                (cost) =>
                    cost.length <= f.count && f.count - cost.length <= safeCount && reaches([...f.ids, ...cost])
            );
            if (!legal.length) return null;
            return (selected) => {
                const spentGear = selected.filter((id) => gear.includes(id));
                return legal.some(
                    (cost) =>
                        spentGear.every((id) => cost.includes(id)) &&
                        selected.length - spentGear.length <= f.count - cost.length
                );
            };
        }
        targets(p, f, free = false) {
            if (f.skill === '立牧') return p.judges.some((j) => j.name === '樂不思蜀') || this.has(p, '謙遜') ? [] : [p];
            const n = f.name,
                c = f.ids[0],
                s = c != null ? this.suit(p, c) : null;
            if (slashes.includes(n)) return this.others(p).filter((q) => this.slashPayment(p, f, [q], free));
            const xs = this.others(p).filter((q) => !(this.has(q, '帷幕') && s && !red(s)));
            switch (n) {
                case '決鬥':
                    return xs.filter((q) => !this.has(q, '空城') || q.hand.length);
                case '火攻':
                    return [...xs, p].filter((q) => q.hand.length > (q === p ? 1 : 0));
                case '順手牽羊':
                    return xs.filter(
                        (q) =>
                            !this.has(q, '謙遜') &&
                            allZones(q).length &&
                            (this.has(p, '奇才') || this.limuReaches(p, q, f.ids) || this.distance(p, q, f.ids) <= 1)
                    );
                case '過河拆橋':
                    return xs.filter((q) => allZones(q).length);
                case '借刀殺人':
                    return xs.filter((q) => q.equip.武器 != null && this.collateralVictims(p, q, f).length > 0);
                case '樂不思蜀':
                case '兵糧寸斷':
                    return xs.filter(
                        (q) =>
                            !q.judges.some((j) => j.name === n) &&
                            (n === '樂不思蜀'
                                ? !this.has(q, '謙遜')
                                : this.has(p, '奇才') ||
                                  this.limuReaches(p, q, f.ids) ||
                                  this.distance(p, q, f.ids) <= (this.has(p, '斷糧') ? 2 : 1))
                    );
                case '鐵索連環':
                    return [...xs, p].filter((q) => !(this.has(q, '帷幕') && s && !red(s)));
                case '閃電':
                    return p.judges.some((j) => j.name === n) || (this.has(p, '帷幕') && s && !red(s)) ? [] : [p];
                default:
                    return [p];
            }
        }
        playable(p, f) {
            const n = f.name;
            if (f.recast) return true;
            if (n === '閃' || n === '無懈可擊' || (n === '桃' && p.hp >= p.max) || (n === '酒' && p.used.酒))
                return false;
            return this.targets(p, f).length > 0;
        }
        chainScore(p, q) {
            return this.friendly(p, q) * (q.chained ? 3 : -1);
        }
        playScore(p, f) {
            const n = f.name;
            if (f.skill === '立牧') return p.hp < p.max ? 14 : p.hand.filter((id) => slashes.includes(cards[id].name)).length > 1 ? 7 : -1;
            if (n === '桃') return 18;
            if (D.slot(n)) return p.equip[D.slot(n)] == null ? 12 : this.has(p, '梟姬') ? 5 : -2;
            if (n === '無中生有')
                return (
                    (p.hand.length < 6 ? 16 : 4) -
                    (f.skill === '蠱惑' && !p.hand.some((id) => cards[id].name === n) ? 8 : 0)
                );
            if (n === '閃電') return -2;
            if (n === '酒') return this.offers(p, '殺').some((x) => this.playable(p, x)) ? 10 : -2;
            if (n === '桃園結義')
                return this.alive().reduce((s, q) => s + (q.hp < q.max ? this.friendly(p, q) * 3 : 0), 0);
            if (n === '鐵索連環') {
                const usefulTarget = this.targets(p, f).some((q) => this.chainScore(p, q) > 0);
                if (f.recast) return usefulTarget ? 1 : 2;
                return usefulTarget ? 2 : -1;
            }
            if (n === '五穀豐登') return 4;
            return (
                Math.max(0, ...this.targets(p, f).map((q) => this.aggression(p, q))) +
                (slashes.includes(n) ? 0 : 1) -
                (f.skill === '蠱惑' ? 5 : 0)
            );
        }
        *slash(p, q, n, ids, amount = 1, allowRedirect = true) {
            if (!p.alive || !q?.alive || this.winner) return;
            let off = cards[p.equip.武器]?.name === '青釭劍' || p.armorOff?.includes(q.i);
            if (allowRedirect && this.has(q, '流離')) {
                const targets = this.others(q).filter(
                    (t) =>
                        t !== p && this.distance(q, t) <= this.range(q) && !(this.has(t, '空城') && !t.hand.length)
                );
                if (targets.length) {
                    const id = yield* this.pick(
                        q,
                        '流離 · 棄牌轉移殺',
                        [...q.hand, ...Object.values(q.equip)].filter((id) =>
                            targets.some(
                                (t) =>
                                    this.distance(q, t) + (id === q.equip.進攻馬 ? 1 : 0) <=
                                    (id === q.equip.武器 ? 1 : this.range(q))
                            )
                        ),
                        () => 4,
                        true
                    );
                    if (id !== null) {
                        this.trash(q, [id]);
                        const to = yield* this.target(
                            q,
                            '流離 · 選擇新目標',
                            targets.filter((t) => this.distance(q, t) <= this.range(q))
                        );
                        yield* this.losses();
                        if (to) {
                            this.skill(q, '流離', to);
                            return yield* this.slash(p, to, n, ids, amount, false);
                        }
                    }
                }
            }
            if (this.has(q, '享樂')) {
                const pay = yield* this.pick(
                    p,
                    '享樂 · 棄一張基本牌使殺生效',
                    p.hand.filter((id) => cards[id].type === '基本'),
                    () => 5,
                    true
                );
                if (pay === null) return;
                this.trash(p, [pay]);
                yield* this.losses();
            }
            const armor = off ? null : cards[q.equip.防具]?.name;
            let w = cards[p.equip.武器]?.name;
            const suit = ids.length === 1 ? this.suit(p, ids[0]) : null;
            if ((armor === '仁王盾' && suit && !red(suit)) || (armor === '藤甲' && n === '殺')) {
                this.skill(q, armor);
                return;
            }
            let forced = '';
            if (this.has(p, '鐵騎') && (yield* this.yes(p, '鐵騎')) && red((yield* this.judge(p, '鐵騎'))?.suit))
                forced = '鐵騎';
            if (
                this.has(p, '烈弓') &&
                this.turn === p.i &&
                this.phase === '出牌' &&
                (q.hand.length >= p.hp || q.hand.length <= this.range(p)) &&
                (yield* this.yes(p, '烈弓'))
            )
                forced = '烈弓';
            if (forced)
                this.event(
                    'skill',
                    p,
                    p.hero + '對' + q.hero + '發動【' + forced + '】，' + q.hero + '不能出【閃】',
                    { skill: forced, target: q.i }
                );
            if (w === '雌雄雙股劍' && p.female !== q.female && (yield* this.yes(p, w))) {
                const cost = yield* this.pick(
                    q,
                    '雌雄雙股劍 · 棄牌或讓對方摸一張',
                    q.hand,
                    () => (q.hand.length > 2 ? 2 : -1),
                    true
                );
                if (cost !== null) this.trash(q, [cost]);
                else this.draw(p, 1);
                yield* this.losses();
            }
            const doubles =
                this.has(p, '無雙') || (this.has(p, '肉林') && q.female) || (this.has(q, '肉林') && p.female);
            let dodged = !forced;
            for (let i = 0; dodged && i < (doubles ? 2 : 1); i++) {
                dodged = yield* this.respond(
                    q,
                    '閃',
                    '回應' + p.hero + '的' + n + (doubles ? ' · 第 ' + (i + 1) + ' 張閃' : ' · 請出閃'),
                    10,
                    !off,
                    true,
                    { from: p, cause: n }
                );
                if (!dodged) this.unanswered(q, p, n, '閃', doubles ? '第 ' + (i + 1) + ' 張' : '');
            }
            w = cards[p.equip.武器]?.name;
            if (dodged) {
                if (this.has(p, '猛進') && (yield* this.yes(p, '猛進')))
                    yield* this.zone(p, q, '猛進', false, false);
                if (w === '貫石斧') {
                    const pool = [...p.hand, ...Object.values(p.equip)].filter((id) => id !== p.equip.武器);
                    if (pool.length >= 2 && (yield* this.yes(p, w, q.hp <= 1 ? 6 : -1))) {
                        const ids = yield* this.many(p, '貫石斧 · 棄兩張牌', pool, 2, 2);
                        this.trash(p, ids);
                        yield* this.losses();
                        this.skill(p, w, q);
                        dodged = false;
                    }
                }
                if (dodged && w === '青龍偃月刀') yield* this.forcedSlash(p, q, '青龍偃月刀');
            }
            if (!dodged && q.alive) {
                if (w === '寒冰劍' && allZones(q).length && (yield* this.yes(p, w, q.hp <= 2 ? -1 : 1))) {
                    yield* this.zone(p, q, w, false, false);
                    yield* this.zone(p, q, w, false, false);
                    return;
                }
                if (w === '麒麟弓') {
                    const mounts = [q.equip.防禦馬, q.equip.進攻馬].filter((id) => id != null);
                    const id = yield* this.pick(p, '麒麟弓 · 棄對方一匹馬', mounts, () => 4, true);
                    if (id != null) this.trash(q, [id]);
                }
                yield* this.damage(
                    p,
                    q,
                    amount + (w === '古錠刀' && !q.hand.length ? 1 : 0),
                    n === '火殺' ? '火' : n === '雷殺' ? '雷' : '',
                    ids,
                    n,
                    false,
                    off
                );
            }
        }
        *rallySlash(lord, victim, free) {
            for (const ally of this.others(lord).filter((q) => q.faction === '蜀')) {
                if (!lord.alive || !victim?.alive || this.winner) return false;
                const form = yield* this.chooseForm(
                    ally,
                    this.offers(ally, '殺'),
                    '激將 · 代' + lord.hero + '出殺',
                    this.friendly(ally, lord) * 6,
                    null,
                    true
                );
                if (form && (yield* this.use(lord, form, [victim], free, ally))) return true;
            }
            return false;
        }
        *forcedSlash(p, q, why, allowRally = true) {
            if (!p.alive || !q?.alive) return false;
            const collateral = why === '借刀殺人';
            const forms = this.offers(p, '殺').filter((f) => this.slashPayment(p, f, [q], true));
            const rally =
                collateral &&
                allowRally &&
                this.lordHas(p, '激將') &&
                this.canSlash(p, q, true) &&
                this.others(p).some((ally) => ally.faction === '蜀');
            if (!forms.length && !rally) return false;
            const weapon = cards[p.equip.武器];
            const key = yield* this.ask(p, why + ' · 對' + q.hero + '用殺', [
                ...forms.map((f) => formChoice(f, this.aggression(p, q) + this.dragonScore(p, f, null, true))),
                ...(rally ? [choice('技/激將', '激將 · 請蜀勢力代出殺', this.aggression(p, q) - 1)] : []),
                collateral && weapon ? choice('pass', '交出' + weapon.name) : pass()
            ]);
            if (key === '技/激將') {
                this.skill(p, '激將', q);
                if (yield* this.rallySlash(p, q, true)) return true;
                return yield* this.forcedSlash(p, q, why, false);
            }
            const f = forms.find((f) => f.key === key);
            if (!f) return false;
            return yield* this.use(p, f, [q], true);
        }
        *duel(p, q, ids, boost = 0) {
            const first = p;
            while (p.alive && q.alive && !this.winner) {
                let answered = true;
                for (let i = 0; i < (this.has(p, '無雙') ? 2 : 1); i++)
                    if (
                        !(yield* this.respond(q, '殺', '決鬥 · 對' + p.hero + '打出殺', 7, true, true, {
                            from: p,
                            cause: '決鬥'
                        }))
                    ) {
                        this.unanswered(q, p, '決鬥', '殺', this.has(p, '無雙') ? '第 ' + (i + 1) + ' 張' : '');
                        answered = false;
                        break;
                    }
                if (!answered) {
                    yield* this.damage(p, q, 1 + (first === p ? boost : 0), '', ids, '決鬥');
                    return;
                }
                [p, q] = [q, p];
            }
        }
        *chainTargets(p, f, group) {
            const score = (q) => this.chainScore(p, q);
            const options = group.map((q) => choice(q.i, q.hero, score(q), { target: q.i }));
            // Earlier records use "pass" at the first target to recast, and at the second to keep one target.
            if (canRecast(f)) options.push(choice('pass', recastLabel));
            options.push(choice('cancel', '取消出牌', -100));
            const key = yield* this.ask(p, '鐵索連環 · 選擇第一名角色', options);
            if (key === 'pass') return [];
            const first = this.players[key];
            if (!first) return null;
            const next = yield* this.target(
                p,
                '鐵索連環 · 可再指定一名角色',
                group.filter((q) => q !== first),
                score,
                choice('pass', '只指定' + first.hero)
            );
            return next ? [first, next] : [first];
        }
        *use(p, f, fixed = null, free = false, provider = p) {
            const n = f.name;
            if (f.dragonCount === 2) {
                const reachable = (id) => {
                    const targets = this.targets(p, { ...f, ids: [f.ids[0], id], pool: null }, free);
                    return fixed ? fixed.every((q) => targets.includes(q)) : targets.length > 0;
                };
                f = yield* this.completeDragonPair(
                    provider,
                    f,
                    provider === p && slashes.includes(n) ? reachable : null
                );
                if (!f) return false;
            }
            const area = ['南蠻入侵', '萬箭齊發', '五穀豐登', '桃園結義'].includes(n);
            const group = area
                ? this.order(p.i).filter((q) => !['南蠻入侵', '萬箭齊發'].includes(n) || q !== p)
                : this.targets(p, f, free);
            let targets = f.recast ? [] : fixed,
                borrow = null;
            if (!targets) {
                if (n === '借刀殺人') {
                    const cancel = choice('cancel', '取消出牌', -100);
                    const wielder = yield* this.target(
                        p,
                        '借刀殺人 · 先選一名已裝備武器的其他角色',
                        group,
                        undefined,
                        cancel
                    );
                    if (!wielder) return false;
                    borrow = yield* this.target(
                        p,
                        '借刀殺人 · 選擇要讓' + wielder.hero + '攻擊的角色',
                        this.collateralVictims(p, wielder, f),
                        undefined,
                        cancel
                    );
                    if (!borrow) return false;
                    targets = [wielder];
                } else if (n === '鐵索連環') {
                    targets = yield* this.chainTargets(p, f, group);
                    if (!targets) return false;
                } else if (area || (group.length === 1 && group[0] === p)) targets = group;
                else {
                    const q = yield* this.target(
                        p,
                        n + ' · 選擇目標',
                        group,
                        undefined,
                        !fixed && !free && provider === p ? choice('cancel', '取消出牌', -100) : false
                    );
                    if (!q) return false;
                    targets = [q];
                }
                if (slashes.includes(n)) {
                    let extra =
                        (p.tianyi === 1 ? 1 : 0) +
                        (cards[p.equip.武器]?.name === '方天畫戟' && p.hand.every((id) => f.ids.includes(id))
                            ? 2
                            : 0);
                    while (extra-- > 0) {
                        const t = yield* this.target(
                            p,
                            '可增加殺的目標',
                            group.filter(
                                (q) => !targets.includes(q) && this.slashPayment(p, f, [...targets, q], free)
                            ),
                            (q) => this.aggression(p, q),
                            true
                        );
                        if (!t) break;
                        targets.push(t);
                    }
                }
            }
            if (provider === p && f.pool && slashes.includes(n)) {
                const canComplete = this.slashPayment(p, f, targets, free);
                if (!canComplete) return false;
                f = { ...f, canComplete };
            }
            const paid = yield* this.payForm(provider, f);
            if (!paid) return false;
            const { ids, suit } = paid;
            const recast = n === '鐵索連環' && !targets.length;
            const used = yield* this.cardAction(
                p,
                n,
                targets,
                ids,
                this.resolveCard(
                    p,
                    n,
                    targets,
                    borrow,
                    ids,
                    suit,
                    free,
                    recast,
                    Number(f.dragonCount === 2 && red(suit))
                ),
                { provider, borrow, recast }
            );
            if (used && f.skill === '立牧') this.recover(p);
            return used;
        }
        *tushe(p, count) {
            if (count && this.has(p, '圖射') && !p.hand.some((id) => basics.includes(this.name(p, id))) &&
                (yield* this.yes(p, '圖射'))) {
                this.skill(p, '圖射');
                this.draw(p, count);
            }
        }
        *cardAction(p, n, targets, ids, resolution, { provider = p, borrow = null, recast = false } = {}) {
            const pip = ids.length === 1 ? '（' + cards[ids[0]].suit + D.rank(cards[ids[0]].rank) + '）' : '';
            const announcement = recast
                ? p.hero + (cards[ids[0]].name === n ? '' : '以【連環】') + '重鑄【' + cards[ids[0]].name + '】'
                : p.hero + '對' + this.targetNames(p, targets) + '使用了【' + n + '】';
            const parent = this.currentUseId;
            this.currentUseId = this.event(
                'card',
                p,
                announcement + pip + (borrow ? '，指定' + targets[0].hero + '對' + borrow.hero + '出【殺】' : ''),
                {
                    card: ids[0],
                    as: n,
                    cards: ids,
                    targets: targets.map((q) => q.i),
                    ...(recast ? { recast: true } : {}),
                    ...(borrow ? { forcedTarget: borrow.i } : {}),
                    ...(provider === p ? {} : { providedBy: provider.i })
                }
            );
            try {
                if (!recast && !D.slot(n)) yield* this.tushe(p, targets.length);
                return yield* resolution;
            } finally {
                this.currentUseId = parent;
            }
        }
        *resolveCard(p, n, targets, borrow, ids, suit, free, recast, redBonus) {
            if (recast) {
                this.reclaim(ids, this.discard);
                yield* this.losses();
                this.draw(p, 1);
                return true;
            }
            yield* this.losses();
            if (this.winner) return true;
            if (D.slot(n)) {
                const slot = D.slot(n);
                if (p.equip[slot] != null) this.trash(p, [p.equip[slot]]);
                this.reclaim(ids, []);
                p.equip[slot] = ids[0];
                yield* this.losses();
                return true;
            }
            if (n === '桃') {
                this.recover(p, 1 + redBonus);
                this.reclaim(ids, this.discard);
                return true;
            }
            if (n === '酒') {
                p.used.酒 = true;
                p.drunk = 1;
                this.reclaim(ids, this.discard);
                return true;
            }
            if (delayed.includes(n)) {
                this.reclaim(ids, []);
                targets[0].judges.push({ id: ids[0], name: n, source: p.i });
                return true;
            }
            const instant = !basics.includes(n);
            if (instant) yield* this.trickPlayed(p);
            let boost = p.naked ? 1 : 0;
            if (slashes.includes(n)) {
                if (!free) p.slashCount++;
                if (this.turn === p.i) p.usedSlash = true;
                boost += (p.drunk || 0) + redBonus;
                p.drunk = 0;
                if (n === '殺' && cards[p.equip.武器]?.name === '朱雀羽扇' && (yield* this.yes(p, '朱雀羽扇')))
                    n = '火殺';
            }
            if (
                (n === '決鬥' || (slashes.includes(n) && red(suit))) &&
                this.has(p, '激昂') &&
                (yield* this.yes(p, '激昂'))
            )
                this.draw(p, 1);
            const offer = n === '五穀豐登' ? this.take(targets.length) : [];
            if (offer.length) {
                this.table.push(...offer);
                this.harvest = offer.slice();
                this.event('harvest', p, p.hero + '以【五穀豐登】亮出 ' + offer.length + ' 張牌', {
                    cards: offer.slice()
                });
            }
            for (const q of targets) {
                if (!q.alive || this.winner) continue;
                if (
                    (n === '決鬥' || (slashes.includes(n) && red(suit))) &&
                    q !== p &&
                    this.has(q, '激昂') &&
                    (yield* this.yes(q, '激昂'))
                )
                    this.draw(q, 1);
                if (slashes.includes(n)) {
                    yield* this.slash(p, q, n, ids, 1 + boost);
                    continue;
                }
                let immune;
                if (this.has(q, '帷幕') && suit && !red(suit)) immune = '帷幕';
                else if (n === '南蠻入侵' && this.has(q, '禍首')) immune = '禍首';
                else if (n === '南蠻入侵' && this.has(q, '巨象')) immune = '巨象';
                else if ((n === '南蠻入侵' || n === '萬箭齊發') && cards[q.equip.防具]?.name === '藤甲')
                    immune = '藤甲';
                if (immune) {
                    this.event(
                        'prevent',
                        q,
                        q.hero + '因【' + immune + '】免受' + p.hero + '的【' + n + '】影響',
                        { target: q.i, cause: n }
                    );
                    continue;
                }
                if (yield* this.nullified(p, q, n)) continue;
                switch (n) {
                    case '決鬥':
                        yield* this.duel(p, q, ids, boost);
                        break;
                    case '南蠻入侵':
                    case '萬箭齊發': {
                        const need = n === '南蠻入侵' ? '殺' : '閃';
                        if (
                            !(yield* this.respond(
                                q,
                                need,
                                '回應' + p.hero + '的' + n + ' · 請出' + need,
                                7,
                                true,
                                true,
                                { from: p, cause: n }
                            ))
                        ) {
                            this.unanswered(q, p, n, need);
                            const src = n === '南蠻入侵' ? this.alive().find((t) => this.has(t, '禍首')) || p : p;
                            yield* this.damage(src, q, 1, '', ids, n);
                        }
                        break;
                    }
                    case '五穀豐登': {
                        const id = yield* this.pick(q, '五穀豐登 · 選取一張', this.harvest, (id) =>
                            this.value(id)
                        );
                        if (id != null) {
                            this.reclaim([id], q.hand);
                            this.harvest.splice(this.harvest.indexOf(id), 1);
                            this.event('gain', q, q.hero + '獲得' + cardLabel(id), { card: id });
                        }
                        break;
                    }
                    case '桃園結義':
                        this.recover(q);
                        break;
                    case '無中生有':
                        this.draw(q, 2);
                        break;
                    case '順手牽羊':
                    case '過河拆橋':
                        yield* this.zone(p, q, n, n === '順手牽羊');
                        break;
                    case '借刀殺人':
                        if (
                            !(yield* this.forcedSlash(q, borrow, n)) &&
                            p.alive &&
                            q.alive &&
                            q.equip.武器 != null
                        ) {
                            const weapon = q.equip.武器;
                            this.give(q, p, [weapon]);
                            this.event('gain', p, q.hero + '將' + cards[weapon].name + '交給' + p.hero, {
                                card: weapon,
                                source: q.i
                            });
                            yield* this.losses();
                        }
                        break;
                    case '鐵索連環':
                        q.chained = !q.chained;
                        this.event('chain', q, q.hero + (q.chained ? '橫置' : '解除連環'));
                        break;
                    case '火攻': {
                        const shown = yield* this.pick(q, '火攻 · 展示一張手牌', q.hand);
                        if (shown == null) break;
                        this.event('show', q, q.hero + '展示' + cardLabel(shown), { card: shown });
                        const id = yield* this.pick(
                            p,
                            '火攻 · 棄一張同花色手牌',
                            p.hand.filter((id) => this.suit(p, id) === this.suit(q, shown)),
                            () => 6,
                            true
                        );
                        if (id != null) {
                            this.trash(p, [id]);
                            yield* this.losses();
                            yield* this.damage(p, q, 1, '火', ids, n);
                        }
                        break;
                    }
                }
            }
            if (n === '南蠻入侵') {
                const elephant = this.alive().find((q) => q !== p && this.has(q, '巨象'));
                if (elephant) this.reclaim(ids, elephant.hand);
            }
            if (n === '五穀豐登') {
                this.reclaim(offer, this.discard);
                this.harvest = null;
            }
            this.reclaim(ids, this.discard);
            return true;
        }
        activeSkills(p) {
            const others = this.others(p),
                all = [...p.hand, ...Object.values(p.equip)],
                male = others.filter((q) => !q.female);
            const list = [];
            const add = (k, legal, score, once = true, granted = false) => {
                if (legal && (granted || this.has(p, k)) && (!once || !p.used[k]))
                    list.push(choice('技/' + k, k, score, { skill: k }));
            };
            const wounded = this.alive().some((q) => q.hp < q.max);
            add('仁德', p.hand.length, p.hand.length > 1 && p.hp < p.max && !(p.given >= 2) ? 7 : -1, false);
            add('制衡', all.length, 8);
            add('苦肉', p.hp > 0, p.hp > 2 && p.hand.length < 5 ? 10 : -3, false);
            add('反間', p.hand.length, 8);
            add('結姻', p.hand.length >= 2 && male.some((q) => q.hp < q.max), p.hp < p.max ? 13 : 2);
            add(
                '青囊',
                p.hand.length && wounded,
                this.alive().some((q) => q.hp < q.max && this.friendly(p, q) > 0) ? 15 : -2
            );
            add('離間', all.length && male.length >= 2, 11);
            add(
                '強襲',
                others.some((q) => this.distance(p, q) <= this.range(p)),
                p.hp > 2 || p.equip.武器 != null ? 10 : -1
            );
            add(
                '驅虎',
                p.hand.length && others.some((q) => q.hp > p.hp && q.hand.length),
                p.hand.some((id) => cards[id].rank > 9) ? 10 : 1
            );
            add(
                '天義',
                p.hand.length && others.some((q) => q.hand.length),
                p.hand.some((id) => cards[id].rank > 8) ? 13 : 2
            );
            add(
                '締盟',
                others.some((q) =>
                    others.some((t) => t !== q && Math.abs(q.hand.length - t.hand.length) <= all.length)
                ),
                7
            );
            add('亂武', !p.marks.亂武, p.hp > 1 ? 8 : 2);
            add(
                '挑釁',
                others.some((q) => this.distance(q, p) <= this.range(q)),
                p.hand.some((id) => cards[id].name === '閃') ? 9 : 3
            );
            add(
                '直諫',
                p.hand.some((id) => cards[id].slot && others.some((q) => q.equip[cards[id].slot] == null)),
                8,
                false
            );
            add(
                '攻心',
                others.some((q) => q.hand.length),
                10
            );
            add(
                '無前',
                p.marks.暴怒 >= 2,
                p.hand.some((id) => slashes.includes(cards[id].name)) && !p.armorOff?.length ? 9 : -1,
                false
            );
            add('神憤', p.marks.暴怒 >= 6, 16);
            add('業炎', !p.marks.業炎, 10);
            add('極略制衡', p.marks.忍 > 0 && all.length, 8, true, this.has(p, '極略'));
            add(
                '極略完殺',
                p.marks.忍 > 0 && !this.has(p, '完殺'),
                others.some((q) => q.hp < 2) ? 9 : -2,
                true,
                this.has(p, '極略')
            );
            const lord = this.players[this.lord];
            add(
                '黃天',
                p !== lord &&
                    p.faction === '群' &&
                    this.lordHas(lord, '黃天') &&
                    p.hand.some((id) => ['閃', '閃電'].includes(cards[id].name)),
                this.friendly(p, lord) * 5,
                true,
                true
            );
            add(
                '制霸',
                p !== lord &&
                    p.faction === '吳' &&
                    lord.hand.length &&
                    p.hand.length &&
                    this.lordHas(lord, '制霸'),
                4,
                true,
                true
            );
            add(
                '激將',
                this.others(p).some((q) => q.faction === '蜀') && this.others(p).some((q) => this.canSlash(p, q)),
                p.used.激將失敗 ? -2 : 2,
                false,
                this.lordHas(p, '激將')
            );
            return list;
        }
        *active(p, k) {
            const others = this.others(p),
                all = [...p.hand, ...Object.values(p.equip)],
                male = others.filter((q) => !q.female);
            p.used[k] = true;
            let q, t, id, ids;
            switch (k) {
                case '仁德': {
                    q = yield* this.target(
                        p,
                        '仁德 · 贈予誰',
                        others,
                        (q) => this.friendly(p, q) * 3 - q.hand.length / 10
                    );
                    this.skill(p, k, q);
                    ids = yield* this.many(p, '仁德 · 選擇手牌', p.hand.slice(), 1, p.hand.length, (id) =>
                        p.given >= 2 ? -1 : 1 - this.value(id) * 0.1
                    );
                    this.give(p, q, ids);
                    const before = p.given;
                    p.given += ids.length;
                    if (before < 2 && p.given >= 2) this.recover(p);
                    break;
                }
                case '制衡':
                case '極略制衡':
                    this.skill(p, k);
                    if (k === '極略制衡') p.marks.忍--;
                    ids = yield* this.many(p, k + ' · 選擇棄牌', all, 1, all.length, (id) => 4.5 - this.value(id));
                    this.trash(p, ids);
                    yield* this.losses();
                    this.draw(p, ids.length);
                    break;
                case '極略完殺':
                    this.skill(p, k);
                    p.marks.忍--;
                    p.temp.push('完殺');
                    break;
                case '苦肉':
                    this.skill(p, k);
                    yield* this.loseHp(p);
                    this.draw(p, 2);
                    break;
                case '反間': {
                    q = yield* this.target(p, '反間 · 選擇對手', others);
                    this.skill(p, k, q);
                    const s = yield* this.ask(
                        q,
                        '反間 · 猜花色',
                        ['♥', '♦', '♣', '♠'].map((x) => choice(x, x))
                    );
                    id = p.hand[Math.floor(this.random() * p.hand.length)];
                    this.give(p, q, [id]);
                    this.event('show', q, q.hero + '因【反間】展示' + cardLabel(id), { card: id });
                    if (this.suit(q, id) !== s) yield* this.damage(p, q, 1, '', [], k);
                    break;
                }
                case '結姻':
                    q = yield* this.target(
                        p,
                        '結姻 · 選擇受傷男性',
                        male.filter((q) => q.hp < q.max),
                        (q) => this.friendly(p, q)
                    );
                    this.skill(p, k, p, q);
                    ids = yield* this.many(p, '結姻 · 棄兩張手牌', p.hand, 2, 2);
                    this.trash(p, ids);
                    this.recover(p);
                    this.recover(q);
                    break;
                case '青囊':
                    q = yield* this.target(
                        p,
                        '青囊 · 選擇回復者',
                        this.alive().filter((q) => q.hp < q.max),
                        (q) => this.friendly(p, q) * 4 - q.hp
                    );
                    this.skill(p, k, q);
                    id = yield* this.pick(p, '青囊 · 棄一張手牌', p.hand);
                    this.trash(p, [id]);
                    this.recover(q);
                    break;
                case '離間':
                    id = yield* this.pick(p, '離間 · 棄一張牌', all);
                    q = yield* this.target(p, '離間 · 先出殺的男性', male);
                    t = yield* this.target(
                        p,
                        '離間 · 發起決鬥的男性',
                        male.filter((t) => t !== q)
                    );
                    this.skill(p, k, t, q);
                    this.trash(p, [id]);
                    yield* this.cardAction(t, '決鬥', [q], [], this.duel(t, q, []));
                    break;
                case '強襲': {
                    const w = all.filter(
                        (id) =>
                            cards[id].slot === '武器' &&
                            (id !== p.equip.武器 || others.some((q) => this.distance(p, q) <= 1))
                    );
                    const cost = yield* this.ask(p, '強襲 · 選擇代價', [
                        ...w.map((id) => choice(id, cardLabel(id), 5, { card: id })),
                        choice('hp', '失去一點體力', 1)
                    ]);
                    q = yield* this.target(
                        p,
                        '強襲 · 選擇目標',
                        others.filter(
                            (q) => this.distance(p, q) <= (cost === String(p.equip.武器) ? 1 : this.range(p))
                        )
                    );
                    this.skill(p, k, q);
                    if (cost === 'hp') yield* this.loseHp(p);
                    else this.trash(p, [Number(cost)]);
                    if (!this.winner) yield* this.damage(p, q, 1, '', [], k);
                    break;
                }
                case '驅虎':
                    q = yield* this.target(
                        p,
                        '驅虎 · 選擇拼點者',
                        others.filter((q) => q.hp > p.hp && q.hand.length)
                    );
                    this.skill(p, k, q);
                    if (yield* this.pindian(p, q)) {
                        t = yield* this.target(
                            p,
                            '驅虎 · 由' + q.hero + '造成傷害',
                            this.others(q).filter((t) => this.distance(q, t) <= this.range(q))
                        );
                        if (t) yield* this.damage(q, t, 1, '', [], k);
                    } else yield* this.damage(q, p, 1, '', [], k);
                    break;
                case '天義':
                    q = yield* this.target(
                        p,
                        '天義 · 選擇拼點者',
                        others.filter((q) => q.hand.length)
                    );
                    this.skill(p, k, q);
                    p.tianyi = (yield* this.pindian(p, q)) ? 1 : -1;
                    break;
                case '黃天':
                    id = yield* this.pick(
                        p,
                        '黃天 · 交給主公',
                        p.hand.filter((id) => ['閃', '閃電'].includes(cards[id].name))
                    );
                    this.skill(p, k, this.players[this.lord]);
                    this.give(p, this.players[this.lord], [id]);
                    break;
                case '制霸':
                    q = this.players[this.lord];
                    this.skill(p, k, q);
                    if (!q.marks.魂姿 || (yield* this.yes(q, '制霸'))) yield* this.pindian(p, q, true);
                    break;
                case '激將':
                    p.used.激將失敗 = true;
                    q = yield* this.target(
                        p,
                        '激將 · 指定殺的目標',
                        others.filter((q) => this.canSlash(p, q))
                    );
                    this.skill(p, k, q);
                    if (this.rulesVersion >= 2) {
                        p.used.激將失敗 = !(yield* this.rallySlash(p, q, false));
                        break;
                    }
                    for (const helper of others.filter((t) => t.faction === '蜀')) {
                        if (
                            yield* this.respond(
                                helper,
                                '殺',
                                '激將 · 代出殺',
                                this.friendly(helper, p) * 6,
                                true,
                                false,
                                { forPlayer: p, from: p, cause: k, affected: q }
                            )
                        ) {
                            p.used.激將失敗 = false;
                            p.slashCount++;
                            p.usedSlash = true;
                            yield* this.cardAction(
                                p,
                                '殺',
                                [q],
                                [],
                                this.slash(p, q, '殺', [], 1 + (p.drunk || 0) + (p.naked ? 1 : 0))
                            );
                            p.drunk = 0;
                            break;
                        }
                    }
                    break;
                case '締盟': {
                    const eligible = (q, t) => q !== t && Math.abs(q.hand.length - t.hand.length) <= all.length;
                    q = yield* this.target(
                        p,
                        '締盟 · 第一名角色',
                        others.filter((q) => others.some((t) => eligible(q, t))),
                        (q) => this.aggression(p, q) * q.hand.length
                    );
                    t = yield* this.target(
                        p,
                        '締盟 · 交換手牌的對象',
                        others.filter((t) => eligible(q, t)),
                        (t) => this.friendly(p, t) * (q.hand.length - t.hand.length)
                    );
                    this.skill(p, k, q, t);
                    const n = Math.abs(q.hand.length - t.hand.length);
                    ids = yield* this.many(p, '締盟 · 支付差額', all, n, n);
                    this.trash(p, ids);
                    const a = q.hand.slice(),
                        b = t.hand.slice();
                    this.lose(q, a);
                    this.lose(t, b);
                    q.hand.push(...b);
                    t.hand.push(...a);
                    break;
                }
                case '亂武':
                    this.skill(p, k, ...others);
                    p.marks.亂武 = 1;
                    for (const r of others) {
                        if (!r.alive || this.winner) continue;
                        const rest = this.others(r),
                            d = Math.min(...rest.map((t) => this.distance(r, t)));
                        t = yield* this.target(
                            r,
                            '亂武 · 對距離最近者用殺，或略過失去體力',
                            rest.filter((t) => this.distance(r, t) === d && this.canSlash(r, t, true)),
                            (t) => this.aggression(r, t),
                            true
                        );
                        if (!t || !(yield* this.forcedSlash(r, t, '亂武'))) yield* this.loseHp(r);
                    }
                    break;
                case '挑釁':
                    q = yield* this.target(
                        p,
                        '挑釁 · 選擇對手',
                        others.filter((q) => this.distance(q, p) <= this.range(q))
                    );
                    this.skill(p, k, q);
                    if (!(yield* this.forcedSlash(q, p, '挑釁'))) yield* this.zone(p, q, '挑釁', false, false);
                    break;
                case '直諫':
                    id = yield* this.pick(
                        p,
                        '直諫 · 選擇裝備',
                        p.hand.filter(
                            (id) => cards[id].slot && others.some((q) => q.equip[cards[id].slot] == null)
                        )
                    );
                    q = yield* this.target(
                        p,
                        '直諫 · 選擇裝備者',
                        others.filter((q) => q.equip[cards[id].slot] == null),
                        (t) => this.friendly(p, t)
                    );
                    this.skill(p, k, q);
                    this.lose(p, [id]);
                    q.equip[cards[id].slot] = id;
                    this.draw(p, 1);
                    break;
                case '攻心':
                    q = yield* this.target(
                        p,
                        '攻心 · 查看誰的手牌',
                        others.filter((q) => q.hand.length)
                    );
                    this.skill(p, k, q);
                    this.reveal = { seat: p.i, cards: q.hand.slice() };
                    id = yield* this.pick(
                        p,
                        '攻心 · 選擇紅桃，或略過',
                        q.hand.filter((id) => this.suit(q, id) === '♥'),
                        (id) => this.value(id),
                        true
                    );
                    if (!q.hand.some((id) => this.suit(q, id) === '♥'))
                        yield* this.ask(p, '攻心 · 已看完手牌', [choice('ok', '確定')]);
                    this.reveal = null;
                    if (id != null) {
                        const act = yield* this.ask(p, '攻心 · 如何處理' + cardLabel(id), [
                            choice('discard', '棄置', 1),
                            choice('top', '置於牌頂')
                        ]);
                        this.lose(q, [id]);
                        (act === 'top' ? this.pile : this.discard).push(id);
                    }
                    break;
                case '無前':
                    p.marks.暴怒 -= 2;
                    p.temp.push('無雙');
                    q = yield* this.target(p, '無前 · 使防具失效', others);
                    this.skill(p, k, q);
                    p.armorOff.push(q.i);
                    break;
                case '神憤':
                    this.skill(p, k, ...others);
                    p.marks.暴怒 -= 6;
                    for (const t of others) yield* this.damage(p, t, 1, '', [], k);
                    for (const t of others) if (t.alive) this.trash(t, Object.values(t.equip));
                    yield* this.losses();
                    for (const t of others) if (t.alive) yield* this.toss(t, 4, true);
                    this.flip(p);
                    break;
                case '業炎': {
                    p.marks.業炎 = 1;
                    const suits = ['♥', '♦', '♠', '♣'];
                    const big =
                        suits.every((s) => p.hand.some((id) => this.suit(p, id) === s)) &&
                        (yield* this.ask(p, '業炎 · 選擇規模', [
                            choice('small', '小業炎', 1),
                            choice('big', '大業炎', p.hp > 3 ? 2 : 0)
                        ])) === 'big';
                    if (big) {
                        ids = [];
                        for (const s of suits)
                            ids.push(
                                yield* this.pick(
                                    p,
                                    '業炎 · 棄' + s,
                                    p.hand.filter((id) => this.suit(p, id) === s)
                                )
                            );
                        q = yield* this.target(p, '承受至少兩點火焰傷害', this.alive());
                        t = yield* this.target(
                            p,
                            '分配第三點（可與前者相同）',
                            this.alive(),
                            (q) => this.aggression(p, q),
                            true
                        );
                        this.skill(p, k, ...new Set([q, t].filter(Boolean)));
                        this.trash(p, ids);
                        yield* this.loseHp(p, 3);
                        yield* this.damage(p, q, 2 + (q === t), '火', [], k);
                        if (t && t !== q) yield* this.damage(p, t, 1, '火', [], k);
                    } else {
                        const ts = [];
                        for (let i = 0; i < 3; i++) {
                            q = yield* this.target(
                                p,
                                '小業炎 · 選擇目標',
                                this.alive().filter((t) => !ts.includes(t)),
                                (q) => this.aggression(p, q),
                                i > 0
                            );
                            if (!q) break;
                            ts.push(q);
                        }
                        this.skill(p, k, ...ts);
                        for (const t of ts) yield* this.damage(p, t, 1, '火', [], k);
                    }
                    break;
                }
            }
            yield* this.losses();
        }
        addForms(p, n) {
            const taken = new Set(this.players.flatMap((q) => [q.hero, ...q.forms]));
            const pool = this.shuffle(
                this.generals.filter((h) => h.faction !== '神' && !taken.has(h.name)).map((h) => h.name)
            );
            p.forms.push(...pool.slice(0, n));
        }
        *form(p, first = false) {
            const opts = [];
            for (const n of p.forms)
                for (const k of heroes[n].skills)
                    if (!forbiddenForms.includes(k))
                        opts.push(choice(n + '/' + k, n + ' · ' + k, 3, { skill: k }));
            if (!opts.length) return;
            if (!first) opts.push(pass());
            const key = yield* this.ask(p, '化身 · 選擇武將與技能', opts);
            if (key !== 'pass' && key) {
                const [n, k] = key.split('/');
                p.form = n;
                p.formSkill = k;
                p.faction = heroes[n].faction;
                p.female = heroes[n].female;
                this.skill(p, '化身');
            }
        }
        *stars(p) {
            if (!p.stars.length || !p.hand.length) return;
            const count = Math.min(p.hand.length, p.stars.length);
            const out = yield* this.many(p, '七星 · 選擇要換入手牌的星', p.stars, 0, count, (id) =>
                p.hand.some((c) => this.value(c) + 2 < this.value(id)) ? 3 : -1
            );
            if (out.length) {
                const hand = yield* this.many(p, '七星 · 選擇等量手牌', p.hand, out.length, out.length);
                this.lose(p, hand);
                this.lose(p, out);
                p.stars.push(...hand);
                p.hand.push(...out);
                this.skill(p, '七星');
                yield* this.losses();
            }
        }
        *guanxing(p) {
            const top = this.take(Math.min(5, this.alive().length)),
                above = [],
                below = [];
            while (top.length) {
                const opts = top.flatMap((id) => [
                    choice('上' + id, '牌頂 · ' + cardLabel(id), this.value(id), { card: id }),
                    choice('下' + id, '牌底 · ' + cardLabel(id), 5 - this.value(id), { card: id })
                ]);
                const k = yield* this.ask(p, '觀星 · 依抽牌順序安排牌頂或牌底', opts);
                const id = Number(k.slice(1));
                (k[0] === '上' ? above : below).push(id);
                top.splice(top.indexOf(id), 1);
            }
            this.pile.unshift(...below.reverse());
            this.pile.push(...above.reverse());
        }
        awaken(p, k, skills = [], delta = -1) {
            this.skill(p, k);
            p.marks[k] = 1;
            p.max += delta;
            p.hp = Math.min(p.hp, p.max);
            p.stolenSkills.push(...skills);
        }
        *startPhase(p) {
            if (p.role === '主公') {
                for (const q of this.order(p.i)) {
                    if (this.has(q, '妄尊') && (yield* this.yes(q, '妄尊'))) {
                        this.skill(q, '妄尊', p);
                        this.draw(q, 1);
                        p.used.妄尊 = (p.used.妄尊 || 0) + 1;
                    }
                }
            }
            if (this.has(p, '化身') && p.forms.length) yield* this.form(p);
            if (this.has(p, '鑿險') && !p.marks.鑿險 && p.field.length >= 3) this.awaken(p, '鑿險', ['急襲']);
            if (this.lordHas(p, '若愚') && !p.marks.若愚 && this.alive().every((q) => q.hp >= p.hp)) {
                this.awaken(p, '若愚', ['激將'], 1);
                this.recover(p);
            }
            if (this.has(p, '魂姿') && !p.marks.魂姿 && p.hp === 1) this.awaken(p, '魂姿', ['英姿', '英魂']);
            if (this.has(p, '拜印') && !p.marks.拜印 && p.marks.忍 >= 4) this.awaken(p, '拜印', ['極略']);
            if (this.has(p, '志繼') && !p.marks.志繼 && !p.hand.length) {
                const k = yield* this.ask(p, '志繼 · 選擇覺醒效果', [
                    choice('draw', '摸兩張', 2),
                    choice('heal', '回復一點', p.hp < p.max ? 3 : 0)
                ]);
                if (k === 'draw') this.draw(p, 2);
                else this.recover(p);
                this.awaken(p, '志繼', ['觀星']);
            }
            if (this.has(p, '觀星') && (yield* this.yes(p, '觀星'))) {
                this.skill(p, '觀星');
                yield* this.guanxing(p);
            }
            if (this.has(p, '洛神'))
                while (p.alive && (yield* this.yes(p, '洛神'))) {
                    this.skill(p, '洛神');
                    const j = yield* this.judge(p, '洛神', (id, s) => (!red(s) ? 'hand' : null));
                    if (!j || red(j.suit)) break;
                }
            if (this.has(p, '英魂') && p.hp < p.max) {
                const x = p.max - p.hp;
                const q = yield* this.target(
                    p,
                    '英魂 · 選擇一名角色',
                    this.others(p),
                    (q) => Math.abs(this.friendly(p, q)) + 1,
                    true
                );
                if (q) {
                    this.skill(p, '英魂', q);
                    const mode = yield* this.ask(p, '英魂 · 選擇效果', [
                        choice('gain', '摸 ' + x + ' 棄一', this.friendly(p, q)),
                        choice('lose', '摸一棄 ' + x, -this.friendly(p, q))
                    ]);
                    this.draw(q, mode === 'gain' ? x : 1);
                    yield* this.toss(q, mode === 'gain' ? 1 : x);
                }
            }
        }
        *stealHands(p, why) {
            const selected = [];
            while (selected.length < 2) {
                const q = yield* this.target(
                    p,
                    why + ' · 選擇一名有手牌的對手',
                    this.others(p).filter((t) => t.hand.length && !selected.includes(t)),
                    (q) => this.aggression(p, q),
                    selected.length > 0
                );
                if (!q) break;
                selected.push(q);
            }
            for (const q of selected)
                if (q.hand.length) {
                    this.give(q, p, [q.hand[Math.floor(this.random() * q.hand.length)]]);
                    this.event('transfer', p, p.hero + '以【' + why + '】獲得' + q.hero + '的一張手牌', {
                        target: q.i
                    });
                    yield* this.losses();
                }
        }
        *skip(p, phase) {
            if (!this.has(p, '巧變') || !p.hand.length) return false;
            const id = yield* this.pick(
                p,
                '巧變 · 棄手牌跳過' + phase,
                p.hand,
                () =>
                    (phase === '判定' && p.judges.length) || (phase === '棄牌' && p.hand.length > p.hp + 1)
                        ? 3
                        : -1,
                true
            );
            if (id == null) return false;
            this.trash(p, [id]);
            this.skill(p, '巧變');
            yield* this.losses();
            if (phase === '摸牌') yield* this.stealHands(p, '巧變');
            if (phase === '出牌') {
                const opts = [];
                for (const q of this.alive())
                    for (const t of this.others(q)) {
                        for (const [slot, id] of Object.entries(q.equip))
                            if (t.equip[slot] == null) opts.push({ q, t, id, slot });
                        for (const j of q.judges)
                            if (
                                !t.judges.some((c) => c.name === j.name) &&
                                !(this.has(t, '謙遜') && j.name === '樂不思蜀') &&
                                !(this.has(t, '帷幕') && !red(this.suit(q, j.id)))
                            )
                                opts.push({ q, t, id: j.id, j });
                    }
                if (opts.length) {
                    const k = yield* this.ask(p, '巧變 · 移動場上一張牌', [
                        ...opts.map((x, i) =>
                            choice(i, x.q.hero + '的' + cardLabel(x.id) + ' → ' + x.t.hero, 2, {
                                card: x.id,
                                target: x.t.i
                            })
                        ),
                        pass()
                    ]);
                    if (k !== 'pass') {
                        const x = opts[k];
                        this.lose(x.q, [x.id]);
                        if (x.slot) x.t.equip[x.slot] = x.id;
                        else x.t.judges.push(x.j);
                        this.event(
                            'transfer',
                            p,
                            p.hero + '以【巧變】將' + x.q.hero + '的【' + cards[x.id].name + '】移給' + x.t.hero,
                            { target: x.t.i }
                        );
                        yield* this.losses();
                    }
                }
            }
            return true;
        }
        *delays(p) {
            for (const j of p.judges.slice().reverse()) {
                if (!p.alive || this.winner) break;
                const parent = this.currentUseId;
                this.currentUseId = this.event('delay', p, p.hero + '開始結算判定區的【' + j.name + '】', {
                    targets: [p.i],
                    as: j.name
                });
                try {
                    yield* this.resolveDelay(p, j);
                } finally {
                    this.currentUseId = parent;
                }
            }
        }
        *resolveDelay(p, j) {
            this.lose(p, [j.id]);
            this.table.push(j.id);
            const nullified = yield* this.nullified(this.players[j.source], p, j.name);
            let transfer = false;
            if (!nullified) {
                const r = yield* this.judge(p, j.name);
                if (r) {
                    if (j.name === '樂不思蜀' && r.suit !== '♥') p.skipPlay = true;
                    if (j.name === '兵糧寸斷' && r.suit !== '♣') p.skipDraw = true;
                    if (j.name === '閃電') {
                        if (r.suit === '♠' && r.rank >= 2 && r.rank <= 9)
                            yield* this.damage(null, p, 3, '雷', [j.id], '閃電');
                        else transfer = true;
                    }
                }
            }
            if (j.name === '閃電' && (transfer || nullified)) {
                const next = this.others(p).find(
                    (q) =>
                        !q.judges.some((z) => z.name === '閃電') &&
                        !(this.has(q, '帷幕') && !red(cards[j.id].suit))
                );
                if (next) {
                    this.reclaim([j.id], []);
                    next.judges.push(j);
                    this.event('transfer', p, '【閃電】由' + p.hero + '移至' + next.hero + '的判定區', {
                        target: next.i
                    });
                }
            }
            this.reclaim([j.id], this.discard);
            yield* this.losses();
        }
        *drawPhase(p) {
            if (this.has(p, '突襲') && this.others(p).some((q) => q.hand.length) && (yield* this.yes(p, '突襲'))) {
                this.skill(p, '突襲');
                yield* this.stealHands(p, '突襲');
                return;
            }
            if (this.has(p, '涉獵') && (yield* this.yes(p, '涉獵'))) {
                this.skill(p, '涉獵');
                const ids = this.take(5);
                this.event('harvest', p, '涉獵亮牌', { cards: ids.slice() });
                const suits = [...new Set(ids.map((id) => cards[id].suit))];
                for (const s of suits) {
                    const id = yield* this.pick(
                        p,
                        '涉獵 · 選取' + s,
                        ids.filter((id) => cards[id].suit === s),
                        (id) => this.value(id)
                    );
                    p.hand.push(id);
                    ids.splice(ids.indexOf(id), 1);
                }
                this.discard.push(...ids);
                return;
            }
            if (this.has(p, '雙雄') && (yield* this.yes(p, '雙雄', p.hand.length > 1 ? 3 : -1))) {
                this.skill(p, '雙雄');
                const r = yield* this.judge(p, '雙雄', () => 'hand');
                if (r) p.duelColor = red(r.suit);
                return;
            }
            if (this.has(p, '再起') && p.hp < p.max && (yield* this.yes(p, '再起', p.max - p.hp >= 2 ? 3 : -1))) {
                this.skill(p, '再起');
                const xs = this.take(p.max - p.hp);
                this.event('harvest', p, '再起亮牌', { cards: xs });
                for (const id of xs) {
                    if (cards[id].suit === '♥') {
                        this.recover(p);
                        this.discard.push(id);
                    } else p.hand.push(id);
                }
                return;
            }
            let n = 2;
            if (this.has(p, '英姿') && (yield* this.yes(p, '英姿'))) {
                this.skill(p, '英姿');
                n++;
            }
            if (
                this.has(p, '裸衣') &&
                (yield* this.yes(p, '裸衣', p.hand.some((id) => slashes.includes(cards[id].name)) ? 3 : -1))
            ) {
                this.skill(p, '裸衣');
                n--;
                p.naked = true;
            }
            if (this.has(p, '絕境')) n += p.max - p.hp;
            const charity = this.has(p, '好施') && (yield* this.yes(p, '好施', p.hand.length <= 1 ? 5 : 1));
            if (charity) {
                n += 2;
                this.skill(p, '好施');
            }
            this.draw(p, n);
            if (charity && p.hand.length > 5) {
                const others = this.others(p),
                    min = Math.min(...others.map((q) => q.hand.length)),
                    n = Math.floor(p.hand.length / 2);
                const to = yield* this.target(
                    p,
                    '好施 · 選擇受贈者',
                    others.filter((q) => q.hand.length === min),
                    (q) => this.friendly(p, q)
                );
                const ids = yield* this.many(p, '好施 · 贈出一半手牌', p.hand, n, n);
                this.give(p, to, ids, '好施');
                yield* this.losses();
            }
        }
        *playPhase(p) {
            while (p.alive && !this.winner) {
                const fs = this.offers(p).filter((f) => this.playable(p, f));
                const opts = fs.map((f) => {
                    const area = ['南蠻入侵', '萬箭齊發', '五穀豐登', '桃園結義'].includes(f.name);
                    const group = f.recast
                        ? []
                        : area
                          ? this.order(p.i).filter((q) => !['南蠻入侵', '萬箭齊發'].includes(f.name) || q !== p)
                          : this.targets(p, f);
                    const directTargets =
                        !f.recast && f.dragonCount !== 2 && !area && !(group.length === 1 && group[0] === p)
                            ? group.map((q) => q.i)
                            : undefined;
                    return {
                        ...formChoice(f, this.playScore(p, f) + this.dragonScore(p, f, null, true)),
                        ...(directTargets ? { directTargets } : {})
                    };
                });
                opts.push(...this.activeSkills(p), choice('end', '結束出牌', 0.2));
                const k = yield* this.ask(p, '出牌階段 · 選手牌或武將技', opts);
                if (k === 'end' || k === null) break;
                if (k.startsWith('技/')) yield* this.active(p, k.slice(2));
                else
                    yield* this.use(
                        p,
                        fs.find((f) => f.key === k)
                    );
            }
        }
        limit(p) {
            return (
                Math.max(0, p.hp) - (p.i === this.turn ? (p.used.妄尊 || 0) : 0) +
                (this.has(p, '絕境') ? 2 : 0) +
                (this.lordHas(p, '血裔') ? 2 * this.others(p).filter((q) => q.faction === '群').length : 0)
            );
        }
        *discardPhase(p) {
            if (this.has(p, '克己') && !p.usedSlash && (yield* this.yes(p, '克己'))) return;
            const n = p.hand.length - this.limit(p);
            if (n <= 0) return;
            const dropped = yield* this.toss(p, n, true);
            this.event('discard', p, p.hero + '棄置 ' + dropped.length + ' 張牌', { cards: dropped.slice() });
            if (this.has(p, '忍戒')) p.marks.忍 = (p.marks.忍 || 0) + dropped.length;
            if (this.has(p, '琴音') && dropped.length >= 2) {
                const k = yield* this.ask(p, '琴音 · 選擇全場效果', [
                    choice('heal', '所有人回復一點', 1),
                    choice('lose', '所有人失去一點', p.hp > 1 ? 2 : -2),
                    pass()
                ]);
                if (k !== 'pass')
                    for (const q of this.order())
                        if (k === 'heal') this.recover(q);
                        else yield* this.loseHp(q);
            }
            for (const q of this.others(p))
                if (this.has(q, '固政') && p.alive) {
                    const rest = dropped.filter((id) => this.discard.includes(id));
                    const id = yield* this.pick(
                        q,
                        '固政 · 歸還一張，其餘可收下',
                        rest,
                        () => (rest.length > 1 ? 3 : -1),
                        true
                    );
                    if (id == null) continue;
                    this.discard.splice(this.discard.indexOf(id), 1);
                    p.hand.push(id);
                    if (yield* this.yes(q, '固政'))
                        for (const c of rest.filter((c) => c !== id)) {
                            this.discard.splice(this.discard.indexOf(c), 1);
                            q.hand.push(c);
                        }
                }
        }
        *endPhase(p) {
            if (this.has(p, '閉月') && (yield* this.yes(p, '閉月'))) {
                this.skill(p, '閉月');
                this.draw(p, 1);
            }
            if (this.has(p, '據守') && (yield* this.yes(p, '據守', p.hand.length < 3 ? 3 : -1))) {
                this.skill(p, '據守');
                this.draw(p, 3);
                this.flip(p);
            }
            if (this.has(p, '崩壞') && this.alive().some((q) => q.hp < p.hp)) {
                const k = yield* this.ask(p, '崩壞 · 選擇代價', [
                    choice('hp', '失去一點體力', p.hp > 3 ? 4 : 0),
                    choice('max', '減一點體力上限', 1)
                ]);
                if (k === 'hp') yield* this.loseHp(p);
                else {
                    p.max--;
                    p.hp = Math.min(p.hp, p.max);
                    if (p.max <= 0) yield* this.die(p, null);
                }
            }
            if (this.has(p, '狂風') && p.stars.length) {
                const q = yield* this.target(
                    p,
                    '狂風 · 棄一枚星指定目標',
                    this.alive(),
                    (q) => this.aggression(p, q) - 7,
                    true
                );
                if (q) {
                    const id = yield* this.pick(p, '狂風 · 選擇星', p.stars);
                    this.trash(p, [id]);
                    q.wind = p.i;
                    this.skill(p, '狂風', q);
                }
            }
            if (this.has(p, '大霧')) {
                const selected = [];
                while (p.stars.length) {
                    const q = yield* this.target(
                        p,
                        '大霧 · 棄星保護角色',
                        this.alive().filter((q) => !selected.includes(q)),
                        (q) => this.friendly(p, q) * 4 - 2,
                        true
                    );
                    if (!q) break;
                    const id = yield* this.pick(p, '大霧 · 選擇星', p.stars);
                    this.trash(p, [id]);
                    q.fog = p.i;
                    selected.push(q);
                    this.skill(p, '大霧', q);
                }
            }
            if (this.has(p, '化身')) yield* this.form(p);
        }
        *run() {
            this.phase = '開局';
            this.event('deal', null, '亮將，分發起手牌');
            for (const p of this.order()) {
                if (p.faction === '神') {
                    const k = yield* this.ask(
                        p,
                        '神將 · 選擇本局勢力',
                        ['魏', '蜀', '吳', '群'].map((s) => choice(s, s))
                    );
                    p.faction = k;
                }
                this.draw(p, 4);
                if (this.has(p, '狂暴')) p.marks.暴怒 = 2;
                if (this.has(p, '七星')) {
                    p.stars = this.take(7);
                    yield* this.stars(p);
                }
                if (this.has(p, '化身')) {
                    this.addForms(p, 2);
                    yield* this.form(p, true);
                }
            }
            let normal = this.lord;
            while (!this.winner) {
                const extra = this.extra.shift(),
                    i = extra ?? normal,
                    p = this.players[i];
                if (extra == null) normal = (normal + 1) % 4;
                if (!p.alive) continue;
                this.turn = i;
                this.turnNo++;
                for (const q of this.players) {
                    q.killedThisTurn = false;
                    if (q.wind === i) delete q.wind;
                    if (q.fog === i) delete q.fog;
                }
                Object.assign(p, {
                    used: {},
                    temp: [],
                    armorOff: [],
                    naked: false,
                    usedSlash: false,
                    slashCount: 0,
                    tianyi: 0,
                    given: 0,
                    drunk: 0,
                    duelColor: null,
                    skipDraw: false,
                    skipPlay: false
                });
                this.event('turn', p, '輪到' + p.hero);
                if (p.faceDown) {
                    this.flip(p);
                    continue;
                }
                this.phase = '準備';
                yield* this.startPhase(p);
                if (!p.alive || this.winner) continue;
                let quick = this.has(p, '神速') && (yield* this.yes(p, '神速一', p.judges.length ? 5 : -1));
                if (quick) {
                    const q = yield* this.target(
                        p,
                        '神速 · 跳過判定及摸牌，指定殺的目標',
                        this.others(p).filter((t) => this.canSlash(p, t, true, true))
                    );
                    if (q) {
                        this.skill(p, '神速', q);
                        yield* this.cardAction(p, '殺', [q], [], this.slash(p, q, '殺', []));
                    } else quick = false;
                }
                this.phase = '判定';
                if (!quick && p.alive && !(yield* this.skip(p, '判定'))) yield* this.delays(p);
                if (!p.alive || this.winner) continue;
                this.phase = '摸牌';
                if (!quick && !p.skipDraw && !(yield* this.skip(p, '摸牌'))) {
                    yield* this.drawPhase(p);
                    if (this.has(p, '七星')) yield* this.stars(p);
                }
                this.phase = '出牌';
                let delegate = false;
                if (!p.skipPlay && p.alive && !this.winner) {
                    if (this.has(p, '神速')) {
                        const id = yield* this.pick(
                            p,
                            '神速二 · 棄裝備跳過出牌',
                            [...p.hand, ...Object.values(p.equip)].filter((c) => cards[c].slot),
                            () => -2,
                            true
                        );
                        if (id != null) {
                            const q = yield* this.target(
                                p,
                                '神速 · 指定殺的目標',
                                this.others(p).filter((t) => this.canSlash(p, t, true, true))
                            );
                            if (q) {
                                this.trash(p, [id]);
                                this.skill(p, '神速', q);
                                yield* this.cardAction(p, '殺', [q], [], this.slash(p, q, '殺', []));
                                p.skipPlay = true;
                            }
                        }
                    }
                    if (!p.skipPlay && this.has(p, '放權'))
                        delegate = yield* this.yes(p, '放權', p.hand.length < 2 ? -1 : 0);
                    if (!p.skipPlay && !delegate && !(yield* this.skip(p, '出牌'))) yield* this.playPhase(p);
                }
                if (!p.alive || this.winner) continue;
                this.phase = '棄牌';
                if (!(yield* this.skip(p, '棄牌'))) yield* this.discardPhase(p);
                this.phase = '結束';
                if (p.alive && !this.winner) yield* this.endPhase(p);
                if (delegate && p.alive && p.hand.length) {
                    const id = yield* this.pick(p, '放權 · 棄手牌交出額外回合', p.hand, () => 3, true);
                    if (id != null) {
                        const q = yield* this.target(p, '放權 · 誰進行額外回合', this.others(p), (q) =>
                            this.friendly(p, q)
                        );
                        this.trash(p, [id]);
                        this.extra.push(q.i);
                    }
                }
                for (const q of this.alive())
                    if (q.killedThisTurn && this.has(q, '連破') && (yield* this.yes(q, '連破')))
                        this.extra.push(q.i);
                yield* this.losses();
                p.temp = [];
                p.armorOff = [];
                p.naked = false;
                p.drunk = 0;
            }
        }
        view(seat) {
            const draft = !this.driver,
                p = this.players[seat],
                actor = draft ? this.draftSeat : this.prompt?.seat;
            const options = actor === seat && this.prompt ? this.prompt.options.map(({ score, ...o }) => o) : [];
            return {
                native: true,
                rulesVersion: this.rulesVersion,
                over: !!this.winner,
                turn: actor != null && !this.winner ? [actor] : [],
                decision: actor === seat && !this.winner ? String(this.serial) : null,
                phase: draft ? '選將' : this.winner ? '結算' : this.phase,
                draft: draft && actor === seat ? this.available() : null,
                active: this.turn,
                turnNo: this.turnNo,
                currentUseId: this.currentUseId,
                prompt: actor === seat ? this.prompt?.text : null,
                options,
                deck: this.pile.length,
                discard: this.discard.length,
                winner: this.winner,
                players: this.players.map((q) => ({
                    i: q.i,
                    name: q.name,
                    ai: q.ai,
                    ready: !!q.hero,
                    hero: draft && q !== p ? null : q.hero,
                    role: q.role,
                    faction: draft ? null : q.faction,
                    hp: draft && q !== p ? 0 : q.hp,
                    max: draft && q !== p ? 0 : q.max,
                    alive: q.alive,
                    handCount: q.hand.length,
                    hand: q === p ? q.hand.slice() : undefined,
                    equip: { ...q.equip },
                    judges: q.judges.slice(),
                    faceDown: q.faceDown,
                    chained: q.chained,
                    marks: draft ? {} : { ...q.marks },
                    stars: q.stars.length,
                    field: q.field.slice(),
                    scars: q.scars.slice(),
                    form: q.form,
                    formSkill: q.formSkill,
                    fog: q.fog != null,
                    wind: q.wind != null,
                    skills:
                        draft || !q.hero || q.silenced
                            ? []
                            : [...heroes[q.hero].skills, ...q.stolenSkills, ...(q.formSkill ? [q.formSkill] : [])]
                })),
                panel: actor === seat ? this.prompt?.panel : null,
                revealed: this.reveal?.seat === seat ? this.reveal.cards.slice() : null,
                harvest: this.harvest?.slice(),
                canEmote: actor === seat && !!this.prompt && !this.prompt.emoted,
                events: this.events.slice()
            };
        }
        static replay(record) {
            const seats = record.players.map(({ name, ai }) => ({ name, ai }));
            const match = new Match(seats, record.seed, record.rulesVersion ?? 1);
            for (const move of record.actions)
                if (!match.move(move.seat, move))
                    throw Error('無法重播第 ' + (match.actions.length + 1) + ' 個動作');
            return match;
        }
        record() {
            if (!this.actions.length) return null;
            return {
                ...(this.rulesVersion >= 2 ? { rulesVersion: this.rulesVersion } : {}),
                finished: !!this.winner,
                seed: this.seed,
                players: this.players.map(({ name, ai, hero, role }) => ({ name, ai, hero, role })),
                actions: this.actions.slice(),
                result: this.winner ? { winner: this.winner, turns: this.turnNo } : null
            };
        }
    }
    const S = { Match, cardLabel, startingHp, maximumHp };
    if (typeof module === 'object') module.exports = S;
    else window.Sanguosha = S;
})();
