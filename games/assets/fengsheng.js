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
            this.publicClues = seats.map(() => ({ confirmed: null, excluded: new Set() }));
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

        bot() {
            const opts = this.prompt.options;
            return { key: opts.reduce((a, b) => (b.score > a.score ? b : a)).key };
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

        knownRoleOf(viewer, q) {
            if (!viewer || !q) return null;
            if (viewer.i === q.i || !q.alive || this.winner) return q.role;
            const clue = this.publicClues[q.i];
            if (clue?.confirmed) return clue.confirmed;
            if (clue?.excluded.has('潛伏戰線') && clue.excluded.has('軍情處')) return '打醬油';
            return null;
        }

        ally(p, q) {
            if (!p || !q) return false;
            if (p.i === q.i) return true;
            if (p.role === '打醬油') return false;
            const known = this.knownRoleOf(p, q);
            if (known) return known === p.role;
            if (this.publicClues[q.i]?.excluded.has(p.role)) return false;
            const myCol = campColors[p.role];
            const oppCol = myCol === '紅' ? '藍' : '紅';
            return this.intelCount(q, myCol) >= 2 && this.intelCount(q, oppCol) === 0;
        }

        ownColor(p) {
            if (!p) return null;
            if (campColors[p.role]) return campColors[p.role];
            if (p.role === '打醬油') {
                if (p.hero === '老槍') return '紅';
                if (p.hero === '譯電員' || p.hero === '情報處長') return '藍';
                if (['閃靈', '老金', '老鬼', '六姐', '致命香水'].includes(p.hero)) {
                    return this.intelCount(p, '紅') <= this.intelCount(p, '藍') ? '紅' : '藍';
                }
            }
            return null;
        }

        suspectedOwnColor(viewer, q) {
            if (!q) return null;
            const known = this.knownRoleOf(viewer, q);
            if (known && campColors[known]) return campColors[known];
            const red = this.intelCount(q, '紅'),
                blue = this.intelCount(q, '藍');
            if (red >= 2 && red > blue) return '紅';
            if (blue >= 2 && blue > red) return '藍';
            return null;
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
                        cards[id].color === '黑' ? 3 : cards[id].color === this.ownColor(p) ? 1 : 2,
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
        *askNullify(actor, cardId, actionLabel, target = null, impactForAlly = 0) {
            let negated = false;
            let lastActor = actor;
            let lastCard = cardId;
            let lastLabel = actionLabel;
            for (let depth = 0; depth < 8 && !this.winner; depth++) {
                let countered = false;
                for (const responder of this.orderFrom(lastActor.i, 1)) {
                    const shipoIds = responder.hand.filter((id) => cards[id].name === '識破');
                    if (!shipoIds.length) continue;
                    // Evaluate AI desire to counter the current active step:
                    // When depth === 0, countering cancels actor's action (impactForAlly > 0 means good for actor's camp).
                    const sameSideAsOriginal = this.ally(responder, actor);
                    const originalGoodForResponder = sameSideAsOriginal ? impactForAlly : -impactForAlly;
                    // If negated === false, playing 識破 negates original -> desirable when originalGoodForResponder < 0.
                    // If negated === true, playing 識破 restores original -> desirable when originalGoodForResponder > 0.
                    const aiGain = negated ? originalGoodForResponder : -originalGoodForResponder;
                    const opts = shipoIds.map((id) => {
                        const keepOwnTrue = cards[id].color === this.ownColor(responder) ? -1.5 : 0;
                        return choice('shipo/' + id, '識破 · ' + cardSummary(id), aiGain + keepOwnTrue, {
                            card: id
                        });
                    });
                    opts.push(choice('pass', '不識破', 1.2));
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
                        negated = !negated;
                        this.event(
                            'response',
                            responder,
                            responder.hero + '打出【識破】' + (negated ? '抵銷了' : '反制識破，恢復') + '【' + actionLabel + '】',
                            { card: usedId, as: '識破', target: lastActor.i, targets: [lastActor.i] }
                        );
                        lastActor = responder;
                        lastCard = usedId;
                        lastLabel = '識破';
                        countered = true;
                        break;
                    }
                }
                if (!countered) break;
            }
            if (negated && actor.alive && actor.concealed && this.hasSkill(actor, '棄卒保帥')) {
                const ans = yield* this.ask(actor, '你的【' + actionLabel + '】被識破，是否翻開角色發動【棄卒保帥】（摸五回二）？', [
                    choice('yes', '發動【棄卒保帥】', 8),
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
            const opts = candidates.map((q) =>
                choice(
                    String(q.i),
                    q.hero + '（手牌 ' + q.hand.length + '）',
                    this.ally(actor, q) ? (preferredEnemy ? -3 : 1) : 6,
                    { target: q.i }
                )
            );
            opts.push(choice('pass', '不發動', 0));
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
            this.phase = '結算';
            this.transit = null;
            recipient.intel.push(cardId);
            const c = cards[cardId];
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
                        const score = this.ally(savior, recipient) ? 15 : -10;
                        const ans = yield* this.ask(
                            savior,
                            recipient.hero + '集滿 3 張黑情報瀕臨陣亡，是否發動限定技【救美】燒毀其 2 張黑情報？',
                            [choice('yes', '發動【救美】救援' + recipient.hero, score), choice('pass', '不救援', 0)]
                        );
                        if (ans === 'yes') {
                            savior.usedOnce.救美 = true;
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
                                for (const q of others) {
                                    const s = this.ally(recipient, q)
                                        ? -12
                                        : 6 + this.intelCount(q, '黑') * 5;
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
                            opts.push(choice('pass', '不置入黑情報', 1));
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
                                for (const dest of receivers) {
                                    const enemyLoss = !this.ally(sender, recipient) && cards[tid].color === this.suspectedOwnColor(sender, recipient) ? 7 : 2;
                                    const allyGain = this.ally(sender, dest) ? 4 : -6;
                                    opts.push(
                                        choice(
                                            tid + ':' + dest.i,
                                            '取走【' + colorLabel(cards[tid].color) + '·' + cards[tid].name + '】交給' + dest.hero,
                                            enemyLoss + allyGain,
                                            { card: tid, target: dest.i }
                                        )
                                    );
                                }
                            }
                            opts.push(choice('pass', '不發動【偷天】', 0));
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
                            const baseScore = this.ally(sender, recipient)
                                ? -15
                                : 8 + this.intelCount(recipient, '黑') * 6;
                            const opts = blackHand.map((bid) =>
                                choice('lianji/' + bid, '發動【連擊】追置 · ' + cardSummary(bid), baseScore, {
                                    card: bid
                                })
                            );
                            opts.push(choice('pass', '不發動【連擊】', 0));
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
                            let s = -4;
                            if (this.ally(victim, q) && col === this.ownColor(q))
                                s = 12 + this.intelCount(q, col) * 6;
                            else if (!this.ally(victim, q) && col === '黑')
                                s = 10 + this.intelCount(q, '黑') * 6;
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
                    opts.push(choice('pass', '結束【遺志】', 1));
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
                                const goodCard = cards[cid].color === this.ownColor(q) ? 5 : 2;
                                opts.push(
                                    choice(
                                        cid + ':' + q.i,
                                        '交給' + q.hero + ' · ' + cardSummary(cid),
                                        this.ally(p, q) ? 6 + goodCard : -5,
                                        { card: cid, target: q.i }
                                    )
                                );
                            }
                        }
                        opts.push(choice('pass', '不分牌', 0));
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
                    this.ally(actor, q) ? 8 + this.intelCount(q, '黑') * 5 : -12,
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
            const impact = this.ally(actor, target) ? 8 + this.intelCount(target, '黑') * 4 : -8;
            if (yield* this.askNullify(actor, cardId, '燒毀', target, impact)) return true;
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
            const impact = this.ally(actor, target) ? 8 + this.intelCount(target, '黑') * 4 : -8;
            if (yield* this.askNullify(actor, cardId, '燒毀', target, impact)) return true;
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

        // 閃靈【狙擊】：亮出並燒毀一名其他角色至多兩張任意情報
        *playSniper(actor) {
            const targets = this.alivePlayers().filter((q) => q.i !== actor.i && q.intel.length > 0);
            if (!targets.length || !actor.concealed) return false;
            const tOpts = targets.map((q) => {
                const suspCol = this.suspectedOwnColor(actor, q);
                const enemyTrue = !this.ally(actor, q) && suspCol ? this.intelCount(q, suspCol) : 0;
                const allyBlack = this.ally(actor, q) ? this.intelCount(q, '黑') : 0;
                return choice(
                    String(q.i),
                    q.hero + '（情報 ' + q.intel.length + ' 張）',
                    enemyTrue * 7 + allyBlack * 6 - 2,
                    { target: q.i }
                );
            });
            tOpts.push(choice('cancel', '取消', -100));
            const tPick = yield* this.ask(actor, '【狙擊】選擇要燒毀情報的目標角色', tOpts);
            if (!tPick || tPick === 'cancel') return false;
            const target = this.players[Number(tPick)];
            this.revealHero(actor, '狙擊');
            for (let k = 0; k < 2 && target.intel.length && !this.winner; k++) {
                const suspCol = this.suspectedOwnColor(actor, target);
                const cOpts = target.intel.map((id) => {
                    const col = cards[id].color;
                    let s = 1;
                    if (!this.ally(actor, target) && col !== '黑' && (!suspCol || col === suspCol)) s = 10;
                    else if (this.ally(actor, target) && col === '黑') s = 10;
                    else if (!this.ally(actor, target) && col === '黑') s = -8;
                    return choice(String(id), '燒毀【' + colorLabel(col) + '·' + cards[id].name + '】', s, {
                        card: id
                    });
                });
                if (k > 0) cOpts.push(choice('done', '結束燒毀', 2));
                const cPick = yield* this.ask(
                    actor,
                    '【狙擊】選擇要燒毀' + target.hero + '的第 ' + (k + 1) + ' 張情報',
                    cOpts
                );
                if (!cPick || cPick === 'done') break;
                const remId = Number(cPick);
                if (this.removeIntelCard(target, remId, true)) {
                    this.event(
                        'burn',
                        actor,
                        actor.hero + '以【狙擊】燒毀了' + target.hero + '面前的【' + colorLabel(cards[remId].color) + '】',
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
            const impact = this.ally(actor, target) ? 3 : 7;
            if (yield* this.askNullify(actor, cardId, '鎖定', target, impact)) return;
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
            const impact = spec.effect === 'draw' ? 4 : 5;
            if (yield* this.askNullify(actor, cardId, spec.title, target, impact)) return;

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
                            cards[id].color === this.ownColor(target) ? -2 : 4,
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
                        choice('yes', '發動【拷問】抽牌', this.ally(actor, target) ? -2 : 8),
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
                    [choice('yes', '發動【隔牆有耳】', 5), choice('pass', '略過', 0)]
                );
                if (ans === 'yes') {
                    this.event('skill', listener, listener.hero + '發動【隔牆有耳】', { skill: '隔牆有耳' });
                    this.draw(listener, 1);
                    if (listener.hand.length > 0) {
                        const opts = listener.hand.map((id) =>
                            choice(
                                'drop/' + id,
                                '棄置手牌 · ' + cardSummary(id),
                                cards[id].color === this.ownColor(listener) ? 0 : 4,
                                { card: id }
                            )
                        );
                        const wrongTrue = listener.intel.filter(
                            (id) => cards[id].color !== '黑' && cards[id].color !== this.ownColor(listener)
                        );
                        for (const wid of wrongTrue) {
                            opts.push(
                                choice('burn/' + wid, '燒毀面前異色情報 · ' + colorLabel(cards[wid].color), 6, {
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
            if (yield* this.askNullify(actor, cardId, '真偽莫辨', null, 4)) return;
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
                // 截獲 (only when responder !== sender and responder !== current forced intercept owner)
                if (responder.i !== tr.sender && !(tr.holder === responder.i && tr.intercepted)) {
                    for (const id of responder.hand.filter((cid) => cards[cid].name === '截獲')) {
                        const knownCol = tr.faceUp || tr.knownTo.includes(responder.i) ? cards[tr.cardId].color : null;
                        let s = -2;
                        if (knownCol === this.ownColor(responder)) s = 11;
                        else if (knownCol === '黑') s = -15;
                        else if (this.ally(responder, sender) && tr.holder !== responder.i && !this.ally(responder, this.players[tr.holder]))
                            s = 4;
                        opts.push(choice('intercept/' + id, '截獲 · ' + cardSummary(id), s, { card: id }));
                    }
                }
                // 調虎離山 (can skip current holder if holder !== sender and !locked and !tr.forced)
                const holderP = this.players[tr.holder];
                if (
                    holderP?.alive &&
                    tr.holder !== tr.sender &&
                    !this.lockedSeats.has(tr.holder) &&
                    !tr.forced
                ) {
                    for (const id of responder.hand.filter((cid) => cards[cid].name === '調虎離山')) {
                        const knownCol = tr.faceUp || tr.knownTo.includes(responder.i) ? cards[tr.cardId].color : null;
                        let s = -2;
                        if (knownCol === this.suspectedOwnColor(responder, holderP) && !this.ally(responder, holderP)) s = 9;
                        else if (knownCol === '黑' && this.ally(responder, holderP)) s = 8;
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
                            const s = this.ally(responder, q) ? 12 : -15;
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
                opts.push(choice('pass', '不干預', 2));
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
                    const impact = this.ally(responder, target) ? 4 : 6;
                    if (!(yield* this.askNullify(responder, cid, '調虎離山', target, impact))) {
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
                    if (!(yield* this.askNullify(responder, cid, '截獲', null, 7))) {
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
                dir,
                delivery,
                faceUp,
                forced,
                intercepted: false,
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
                const decided = yield* this.holderDecide(holder, sender);
                if (this.winner || !this.transit) return true;
                if (decided === 'accepted') {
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

        *holderDecide(holder, sender) {
            const tr = this.transit;
            while (this.transit === tr && holder.alive && !this.winner) {
                const knows = tr.faceUp || tr.knownTo.includes(holder.i);
                const trueColor = cards[tr.cardId].color;
                const opts = [];

                // Optional 破譯 or 譯電員【速譯】 when unknown
                if (!knows) {
                    if (holder.concealed && this.hasSkill(holder, '速譯')) {
                        opts.push(choice('suyi', '發動【速譯】（亮出摸 1 張並檢視情報）', 9));
                    }
                    for (const pid of holder.hand.filter((id) => cards[id].name === '破譯')) {
                        const score = this.intelCount(holder, '黑') >= 1 || !this.ally(holder, sender) ? 6 : 3;
                        opts.push(choice('poyi/' + pid, '破譯檢視 · ' + cardSummary(pid), score, { card: pid }));
                    }
                }

                // AI score for accepting vs rejecting vs returning
                let acceptScore = 0;
                let rejectScore = 2;
                if (knows) {
                    if (trueColor === this.ownColor(holder)) {
                        acceptScore = 14 + this.intelCount(holder, trueColor) * 5;
                        rejectScore = -8;
                    } else if (trueColor === '黑') {
                        acceptScore = this.intelCount(holder, '黑') >= 2 ? -30 : -9;
                        rejectScore = 10;
                    } else {
                        // Enemy's true intel: taking it denies enemy without hurting our black count!
                        acceptScore = 4;
                        rejectScore = this.ally(holder, sender) ? 2 : 5;
                    }
                } else if (this.ally(holder, sender)) {
                    // Sent by teammate!
                    if (tr.delivery === '直達') {
                        acceptScore = this.intelCount(holder, '黑') >= 2 ? 1 : 9;
                    } else {
                        acceptScore = this.intelCount(holder, '黑') >= 2 ? -2 : 5;
                    }
                } else {
                    // Sent by enemy!
                    acceptScore = tr.delivery === '直達' ? -8 : -3;
                    rejectScore = 8;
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
                    for (const rid of holder.hand.filter((id) => cards[id].name === '退回')) {
                        const rScore =
                            knows && trueColor === '黑' && !this.ally(holder, sender) ? 11 : -2;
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
                    if (!(yield* this.askNullify(holder, pid, '破譯', null, 5))) {
                        if (!tr.knownTo.includes(holder.i)) tr.knownTo.push(holder.i);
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
                    if (!(yield* this.askNullify(holder, rid, '退回', null, 6))) {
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
            const lockTargets = others.filter((q) => !this.lockedSeats.has(q.i)).map((q) => q.i);
            const burnTargets = this.alivePlayers()
                .filter((q) => this.intelCount(q, '黑') > 0)
                .map((q) => q.i);
            const myCol = this.ownColor(p);
            const hasOwnTrueInHand = p.hand.some((id) => cards[id].color === myCol);
            const hasBlackInHand = p.hand.some((id) => cards[id].color === '黑');

            // 1. Functional card options from hand
            for (const id of p.hand) {
                const c = cards[id];
                const keepOwnPenalty = c.color === myCol ? -2.5 : 0;
                if (c.name === '鎖定' && lockTargets.length) {
                    const bestEnemy = others.some((q) => !this.ally(p, q) && !this.lockedSeats.has(q.i));
                    opts.push(
                        choice('use/鎖定/' + id, '功能 · 鎖定', (bestEnemy && hasBlackInHand ? 7 : 2) + keepOwnPenalty, {
                            card: id,
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (c.name === '試探' && others.length) {
                    const spec = probeKinds[c.probe] || probeKinds.redDiscard;
                    const unknownExist = others.some((q) => !this.knownRoleOf(p, q));
                    const goodKnown = others.some((q) => {
                        const kr = this.knownRoleOf(p, q);
                        return spec.effect === 'draw'
                            ? this.ally(p, q) && kr === spec.targetRole
                            : !this.ally(p, q) && kr === spec.targetRole && q.hand.length > 0;
                    });
                    opts.push(
                        choice(
                            'use/試探/' + id,
                            '功能 · ' + spec.title,
                            (goodKnown ? 7 : unknownExist ? 4.5 : -1) + keepOwnPenalty,
                            { card: id, mode: 'action', directTargets: others.map((q) => q.i) }
                        )
                    );
                }
                if (c.name === '燒毀' && burnTargets.length) {
                    const allyNeedsBurn = this.alivePlayers().some(
                        (q) => this.ally(p, q) && this.intelCount(q, '黑') > 0
                    );
                    opts.push(
                        choice('use/燒毀/' + id, '功能 · 燒毀黑情報', (allyNeedsBurn ? 9 : -6) + keepOwnPenalty, {
                            card: id,
                            mode: 'action',
                            directTargets: burnTargets
                        })
                    );
                }
                if (c.name === '真偽莫辨') {
                    opts.push(
                        choice('use/真偽莫辨/' + id, '功能 · 真偽莫辨', 4 + keepOwnPenalty, {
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
                        choice('skillLock/亮劍/' + id, '亮劍 · 當【鎖定】', (hasBlackInHand ? 5.5 : 1) + keepOwnPenalty, {
                            card: id,
                            skill: '亮劍',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (lockTargets.length && this.hasSkill(p, '預謀') && c.name === '識破') {
                    opts.push(
                        choice('skillLock/預謀/' + id, '預謀 · 當【鎖定】', (hasBlackInHand ? 5 : 0.5) + keepOwnPenalty, {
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
                        choice('skillLock/換日/' + id, '換日 · 當【鎖定】', 5.5, {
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
                const urgent = others.some(
                    (q) =>
                        (!this.ally(p, q) && (this.intelCount(q, '紅') >= 2 || this.intelCount(q, '藍') >= 2)) ||
                        (this.ally(p, q) && this.intelCount(q, '黑') >= 2)
                );
                opts.push(choice('skill/狙擊', '技能 · 亮出【狙擊】', urgent ? 11 : 3, { skill: '狙擊' }));
            }
            if (p.concealed && this.hasSkill(p, '血染玫瑰') && others.length) {
                const blackCount = p.hand.filter((id) => cards[id].color === '黑').length;
                opts.push(
                    choice('skill/血染玫瑰', '技能 · 亮出【血染玫瑰】', blackCount >= 1 ? 8.5 : 3, {
                        skill: '血染玫瑰'
                    })
                );
            }
            if (this.hasSkill(p, '愛情') && !p.usedOnce.愛情 && burnTargets.length) {
                const allyBlack = this.alivePlayers().some(
                    (q) => this.ally(p, q) && this.intelCount(q, '黑') >= 2
                );
                opts.push(choice('skill/愛情', '限定技 · 【愛情】燒毀黑情報', allyBlack ? 11 : -3, { skill: '愛情' }));
            }
            if (
                !p.concealed &&
                this.hasSkill(p, '合謀') &&
                !p.usedTurn.合謀 &&
                this.intelCount(p, '黑') < 2 &&
                p.hand.some((id) => cards[id].color === '黑')
            ) {
                opts.push(choice('skill/合謀', '技能 · 【合謀】自置黑情報摸二並蓋伏', 6, { skill: '合謀' }));
            }
            if (
                this.hasSkill(p, '調度') &&
                !p.usedTurn.調度 &&
                p.hand.length > 0 &&
                others.length > 0
            ) {
                const hasKnownAlly = others.some((q) => this.ally(p, q));
                opts.push(choice('skill/調度', '技能 · 【調度】遞牌並摸一', hasKnownAlly ? 5.5 : 1.5, { skill: '調度' }));
            }

            // 3. Transmit Intel options (every card in hand can be sent as Intel to advance the turn!)
            for (const id of p.hand) {
                const c = cards[id];
                let score = 1;
                if (c.delivery === '直達') {
                    const hasLivingAlly = others.some((q) => this.ally(p, q));
                    if (c.color === myCol && hasLivingAlly) score = 8.5;
                    else if (c.color === '黑') {
                        const lockedEnemy = others.some((q) => !this.ally(p, q) && this.lockedSeats.has(q.i));
                        score = lockedEnemy ? 9.5 : 3.5;
                    } else score = 2;
                    opts.push(
                        choice(
                            'send/' + id,
                            '傳出情報 · 直達（' + colorLabel(c.color) + '）',
                            score,
                            {
                                card: id,
                                mode: 'send',
                                delivery: c.delivery,
                                directTargets: others.map((q) => q.i)
                            }
                        )
                    );
                } else {
                    const nxt = this.nextSeat(p.i, 1, (q) => q.i === p.i || !this.luredSeats.has(q.i));
                    if (c.color === myCol) {
                        score = nxt && this.ally(p, nxt) ? 8 : hasOwnTrueInHand ? 4.5 : 3;
                    } else if (c.color === '黑') {
                        score = nxt && !this.ally(p, nxt) ? 6.5 : 2.5;
                    } else {
                        score = 3;
                    }
                    opts.push(
                        choice(
                            'send/' + id,
                            '傳出情報 · ' + c.delivery + '（' + colorLabel(c.color) + '）',
                            score,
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
                    const targets = this.alivePlayers().filter(
                        (q) => q.i !== p.i && !this.lockedSeats.has(q.i)
                    );
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【鎖定】請點選要強制接收情報的角色',
                        targets,
                        (q) => (this.ally(p, q) ? -2 : 6 + this.intelCount(q, '黑') * 3)
                    );
                    if (target) yield* this.resolveLock(p, cid, target);
                    continue;
                }
                if (ans.startsWith('skillLock/')) {
                    const [, skillName, cidStr] = ans.split('/');
                    const cid = Number(cidStr);
                    const targets = this.alivePlayers().filter(
                        (q) => q.i !== p.i && !this.lockedSeats.has(q.i)
                    );
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【' + skillName + ' · 鎖定】請點選要鎖定的目標角色',
                        targets,
                        (q) => (this.ally(p, q) ? -2 : 6 + this.intelCount(q, '黑') * 3)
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
                        (q) => {
                            const kr = this.knownRoleOf(p, q);
                            if (!kr) return spec.effect === 'discard' ? 6 : 3;
                            if (spec.effect === 'draw')
                                return this.ally(p, q) && kr === spec.targetRole ? 8 : -5;
                            return !this.ally(p, q) && kr === spec.targetRole ? 8 : -5;
                        }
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
                        (q) => (this.ally(p, q) ? 10 : -10)
                    );
                    if (target) {
                        p.usedOnce.愛情 = true;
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
                        (q) => (this.ally(p, q) ? -20 : 8 + this.intelCount(q, '黑') * 5)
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
                                    choice(String(id), '置入黑情報 · ' + cardSummary(id), 10, { card: id })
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
                            choice(String(id), '自置黑情報 · ' + cardSummary(id), 6, { card: id })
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
                                    const dOpts = alive.map((q) =>
                                        choice(
                                            String(q.i),
                                            q.hero + (q.i === p.i ? '（自己）' : ''),
                                            q.i === p.i ? 8 : this.ally(p, q) ? 9 : -4,
                                            { target: q.i }
                                        )
                                    );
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
                            (q) => (this.ally(p, q) ? 8 : 1)
                        );
                        if (dest && p.hand.length) {
                            const gOpts = p.hand.map((id) =>
                                choice(
                                    String(id),
                                    '交給' + dest.hero + ' · ' + cardSummary(id),
                                    this.ally(p, dest) && cards[id].color === this.ownColor(p) ? 8 : 3,
                                    { card: id }
                                )
                            );
                            gOpts.push(choice('cancel', '取消', -100));
                            const gPick = yield* this.ask(p, '【調度】選擇一張手牌交給' + dest.hero, gOpts);
                            if (gPick && gPick !== 'cancel') {
                                const gid = Number(gPick);
                                const hIdx = p.hand.indexOf(gid);
                                if (hIdx >= 0) {
                                    p.usedTurn.調度 = true;
                                    p.hand.splice(hIdx, 1);
                                    dest.hand.push(gid);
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
                            (q) => {
                                if (c.color === this.ownColor(p)) {
                                    return this.ally(p, q)
                                        ? 12 + this.intelCount(q, c.color) * 5
                                        : -10;
                                }
                                if (c.color === '黑') {
                                    return this.ally(p, q)
                                        ? -15
                                        : 8 +
                                              (this.lockedSeats.has(q.i) ? 8 : 0) +
                                              this.intelCount(q, '黑') * 5;
                                }
                                return this.ally(p, q) ? 2 : -4;
                            }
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
