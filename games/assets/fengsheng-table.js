(() => {
    'use strict';
    const D = window.FengshengData,
        F = window.Fengsheng;
    const $ = (id) => document.getElementById(id);
    const esc = (s) =>
        String(s ?? '').replace(
            /[&<>"']/g,
            (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
        );
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const majorActionSeconds = [4, 5];
    const briefEvents = new Set(['turn', 'draw', 'MustAccept', 'acceptIntent', 'deal', 'shuffle']);
    const resultEvents = new Set(['reject', 'probe', 'lure', 'lock', 'intercept', 'decrypt', 'zhenwei', 'counterResult', 'cardMiss', 'redirect']);
    const laneEvents = new Set(['card', 'response', 'transmit', 'swap', 'intel', 'burn']);
    const draftPacks = ['全部', '公開特工', '潛伏特工'];
    function agentArt(h) {
        if (!h) return '';
        const x = ((h.i % 4) * 100) / 3;
        const y = (Math.floor(h.i / 4) * 100) / 3;
        return '--ax:' + x + '%;--ay:' + y + '%';
    }

    function roleBadge(role, fallback = '未知身分') {
        const camp = role ? D.camps[role] || '' : '未知';
        return (
            '<span class="identity" data-camp="' +
            esc(camp) +
            '">' +
            esc(role || fallback) +
            '</span>'
        );
    }

    function skillList(names, descriptions, mission = '', highlightMission = false) {
        return (
            names.map((k) => '<p><b>' + esc(k) + '</b>' + esc(descriptions[k] || '') + '</p>').join('') +
            (mission
                ? '<p class="secret-mission' +
                  (highlightMission ? ' is-mine-mission' : '') +
                  '"><b>機密任務</b>（打醬油專屬）' +
                  esc(mission) +
                  '</p>'
                : '')
        );
    }

    function renderPhases(current, responsePhase, version) {
        const el = $('phaseStrip');
        if (!el) return;
        const phases = version >= 5 ? [...D.phases.slice(0, 3), '爭奪', ...D.phases.slice(3)] : D.phases;
        el.replaceChildren(
            ...phases.flatMap((p) => p === responsePhase ? [p, '回應'] : [p]).map((p) => {
                const span = document.createElement('span');
                span.textContent = p;
                if (p === current) {
                    span.className = 'is-phase-active';
                    span.setAttribute('aria-current', 'step');
                }
                return span;
            })
        );
    }

    function renderResponseOrder(order) {
        const box = $('responseOrder');
        box.hidden = !order?.length;
        box.textContent = order?.length ? '結算順序（先 → 後）　' + order.join(' → ') : '';
    }

    function cardNode(c, { delivery, compact = false, status = '', inspect = false } = {}) {
        const id = c?.id;
        const interactive = c && (status || inspect);
        const el = document.createElement(interactive ? 'button' : 'span');
        el.className = compact ? 'fs-card compact-card' : 'fs-card';
        if (!c) {
            el.classList.add('cipher-back');
            el.setAttribute('aria-label', [delivery, '未公開的情報'].filter(Boolean).join('，'));
            el.innerHTML = '<b>' + esc(delivery || '情報') + '</b><small>未公開</small>';
            return el;
        }

        el.dataset.color = c.color;
        el.dataset.action = c.name;
        el.dataset.delivery = c.delivery;
        if (interactive) el.type = 'button';
        if (inspect) el.dataset.inspectCard = id;
        if (status) {
            el.classList.add('sg-handcard');
            el.dataset.card = id;
        }
        const color = D.colorLabel(c.color);
        const truth = c.color === '黑' ? '假情報' : '真情報';
        el.innerHTML = `
            <span class="fs-card-head">
                <span><strong class="fs-color-name">${esc(color)}</strong><small>${truth}</small></span>
                <span><b class="fs-delivery-badge">${esc(c.delivery)}</b><small>${esc(c.deliveryShort)}</small></span>
            </span>
            <span class="fs-art" aria-hidden="true"></span>
            <span class="fs-card-body">
                <strong class="fs-card-title">${esc(c.name)}</strong>
                <small class="fs-card-timing">${esc(c.timing)}</small>
                <span class="fs-card-sub">${esc(c.shortRule)}</span>
            </span>`;
        if (status) {
            const foot = document.createElement('span');
            foot.className = 'fs-card-foot';
            foot.textContent = status;
            el.append(foot);
        }
        const summary = [color, c.delivery, c.deliveryShort, c.name, c.timing, c.shortRule, status].filter(Boolean).join('，');
        el.setAttribute('aria-label', summary);
        return el;
    }

    function seatHtml(p, v, me, isTarget) {
        const h = D.heroes[p.hero];
        const isActive = v.active === p.i && p.alive && !v.over;
        const isResponding = v.turn.includes(p.i) && v.active !== p.i && p.alive && !v.over;
        const locked = v.lockedSeats?.includes(p.i);
        const lured = v.luredSeats?.includes(p.i);
        const wanted = D.campColors[p.role];
        const statusText = !p.alive || v.over
            ? ''
            : isTarget
              ? '點此指定'
              : v.transit?.holder === p.i
                ? '情報在面前'
                : isResponding
                  ? '電訊回應中…'
                  : isActive
                    ? '發報回合…'
                    : '';

        const cls = [
            'seat',
            isActive ? 'active' : '',
            isResponding ? 'responding' : '',
            isTarget ? 'target' : '',
            p.alive ? '' : 'dead',
            p.concealed ? 'concealed-agent' : ''
        ]
            .filter(Boolean)
            .join(' ');

        return (
            '<button type="button" class="' +
            cls +
            '" data-seat="' +
            p.i +
            '" data-camp="' +
            esc(p.camp || '') +
            '">' +
            '<span class="seat-avatar"><span class="agent-portrait" style="' +
            agentArt(h) +
            '"></span></span>' +
            '<span class="seat-main">' +
            '<span class="seat-top">' +
            roleBadge(p.role) +
            '<span class="stealth-pill' +
            (p.concealed ? '' : ' is-open') +
            '">' +
            (p.concealed ? '潛伏' : '亮出') +
            '</span>' +
            '</span>' +
            '<span class="seat-title"><strong>' +
            esc(p.hero || p.name) +
            '</strong><small>' +
            esc(p.i === me ? '你 · ' : '') +
            '手牌 ' +
            p.handCount +
            '</small></span>' +
            '<span class="intel-meters">' +
            '<i class="intel-pill red' +
            (wanted === '紅' && p.counts.紅 >= 2 ? ' is-near' : '') +
            '">紅 ' +
            p.counts.紅 +
            '/3</i>' +
            '<i class="intel-pill blue' +
            (wanted === '藍' && p.counts.藍 >= 2 ? ' is-near' : '') +
            '">藍 ' +
            p.counts.藍 +
            '/3</i>' +
            '<i class="intel-pill black' +
            (p.counts.黑 >= 2 ? ' is-near' : '') +
            '">黑 ' +
            p.counts.黑 +
            '/3</i>' +
            '</span>' +
            (locked || lured
                ? '<span class="seat-flags">' +
                  (locked ? '<i class="flag-pill">鎖定必收</i>' : '') +
                  (lured ? '<i class="flag-pill lure">調虎跳過</i>' : '') +
                  '</span>'
                : '') +
            '</span>' +
            (statusText ? '<span class="seat-status">' + esc(statusText) + '</span>' : '') +
            (!p.alive ? '<span class="seal">暴露陣亡</span>' : '') +
            '</button>'
        );
    }

    class Table {
        constructor() {
            this.seat = 0;
            this.epoch = 0;
            this.items = [];
            this.majorSeconds = 4;
            this.pack = '全部';
            this.pending = false;
            this.detailSeat = null;
            this.online = !!window.RoomTable;
            try {
                const seconds = Number(localStorage.getItem('fengsheng-major-action-seconds'));
                if (majorActionSeconds.includes(seconds)) this.majorSeconds = seconds;
            } catch {}
            $('majorActionSeconds').value = String(this.majorSeconds);
            this.bind();
            if (this.online) {
                $('newBtn').hidden = true;
                window.RoomTable.mount(this);
            } else {
                this.start();
            }
        }

        clearPlayback() {
            this.epoch++;
            clearTimeout(this.botTimer);
            $('fxLayer').replaceChildren();
            for (const animation of $('eventProgress').getAnimations()) animation.cancel();
            this.items = [];
            this.running = false;
        }

        reset() {
            this.clearPlayback();
            this.lastId = 0;
            this.presentedId = 0;
            this.lastShownAt = null;
            this.intervals = new Map();
            this.lane = [];
            $('notice').textContent = '';
            $('actionInterval').hidden = true;
            $('currentUse').hidden = true;
            $('history').replaceChildren();
            this.renderLane();
            this.scored = false;
            this.selected = null;
            this.detailSeat = null;
            this.pending = false;
            this.role = null;
            this.hero = null;
            this.pack = '全部';
            this.boardReady = false;
            this.view = null;
            this.undoStack = [];
            if ($('undoBtn')) $('undoBtn').disabled = true;
            document.querySelectorAll('dialog[open]').forEach((d) => d.close());
        }

        start(seed) {
            if (this.match) window.GameRecorder?.end();
            this.reset();
            this.seat = 0;
            this.match = new F.Match(
                Array.from({ length: D.roles.length }, (_, i) => ({ ai: i > 0, name: i ? 'BOT ' + (i + 1) : '玩家 1' })),
                seed
            );
            window.GameRecorder?.begin(() => this.match.record());
            this.refresh(this.match.view(0));
        }

        syncRoom(view, seat) {
            const fresh = this.roomRound !== view.round;
            if (fresh) {
                this.reset();
                this.roomRound = view.round;
            }
            this.seat = seat;
            this.refresh(view, fresh && view.phase !== '選將');
        }

        refresh(v, rejoining = false) {
            this.view = v;
            const version = v.rulesVersion ?? 1;
            if (this.rulesVersion !== version) {
                this.rulesVersion = version;
                const legacy = version < 3;
                this.legacy = legacy;
                this.cards = D.cardsForVersion(version);
                this.skillDescriptions = D.skillsForVersion(version);
                $('cardOrderRules').hidden = version !== 4;
                $('simpleCardRules').hidden = version < 5;
                this.tableTitle = (legacy ? '五人' : '六人') + '暗身分局';
                document.title = '風聲｜' + this.tableTitle;
                $('roleHeading').textContent = '你的秘密身分（' + (legacy ? '兩紅兩藍一醬油' : '三紅三藍') + '）';
                $('setupRules').textContent = legacy
                    ? '五人各自暗發身分，兩名潛伏戰線、兩名軍情處與一名打醬油。'
                    : '六人各自暗發身分，三名潛伏戰線（紅方）與三名軍情處（藍方）。';
                $('winRules').textContent = legacy
                    ? '紅、藍方任一存活成員集滿 3 張己方情報，或敵對勢力全員陣亡，即可獲勝。打醬油依所選特工的機密任務獲勝。'
                    : '任一存活成員集滿 3 張己方顏色的情報，或對方陣營全員陣亡，該陣營獲勝。';
                const count = (field, value) => this.cards.filter((c) => c[field] === value).length;
                const deliveries = ['密電', '直達', '文本'].map((d) => d + ' ' + count('delivery', d)).join('、');
                const colors = ['紅', '藍', '黑'].map((c) => c + ' ' + count('color', c)).join('、');
                $('deckRules').textContent = '全副 ' + this.cards.length + ' 張（' + deliveries + '，' + colors +
                    '），其中有 ' + count('name', '試探') + ' 張【試探】。';
            }
            this.pending = false;
            this.selected = null;
            if ($('detailDialog').open && this.detailSeat != null) this.detail(this.detailSeat);
            if (v.phase === '選將') {
                this.renderDraft();
                return;
            }
            this.boardReady = true;
            $('draft').hidden = true;
            $('battle').hidden = false;
            const freshEvents = v.events.filter((e) => e.id > this.lastId);
            this.lastId = v.events.at(-1)?.id || 0;
            if (rejoining) {
                this.items = [];
                const recent = [];
                for (let i = v.events.length - 1; i >= 0 && recent.length < 4; i--) {
                    const ev = v.events[i];
                    if (ev.kind === 'turn') break;
                    if (laneEvents.has(ev.kind)) recent.unshift(ev);
                }
                this.lane = recent;
                this.renderLane();
                const latest = v.events.at(-1);
                this.presentedId = latest?.id || 0;
                $('notice').textContent = latest?.text || '';
            } else {
                this.items.push(...freshEvents);
            }
            this.renderBoard();
            if (!this.running) this.drain();
        }

        choose(move) {
            if (
                this.pending ||
                this.running ||
                !this.view ||
                this.view.over ||
                !this.view.turn.includes(this.seat)
            )
                return;
            this.pending = true;
            if (this.online) {
                const decision = this.view.decision;
                Promise.resolve(window.RoomTable.move(move)).finally(() => {
                    if (this.view?.decision === decision) {
                        this.pending = false;
                        this.renderCurrent();
                    }
                });
            } else {
                const isDraft = this.view.phase === '選將';
                const hadCancel = this.view.options.some((o) => o.key === 'cancel');
                const beforeLen = this.match.actions.length;
                const ok = this.match.move(0, move);
                this.pending = false;
                if (ok) {
                    if (!isDraft) {
                        if (move.key === 'cancel') {
                            if (hadCancel && this.undoStack.length) this.undoStack.pop();
                        } else if (!hadCancel) {
                            this.undoStack.push(beforeLen);
                        }
                    }
                    this.refresh(this.match.view(0));
                }
            }
        }

        async chooseCardTarget(cardKey, targetKey) {
            if (
                this.pending ||
                this.running ||
                !this.view ||
                this.view.over ||
                !this.view.turn.includes(this.seat)
            )
                return;
            if (this.online) {
                this.pending = true;
                try {
                    await window.RoomTable.move({ key: cardKey });
                    if (
                        this.view &&
                        this.view.turn.includes(this.seat) &&
                        this.view.options.some((o) => o.key === targetKey && o.target === Number(targetKey))
                    ) {
                        await window.RoomTable.move({ key: targetKey });
                    }
                } finally {
                    this.pending = false;
                    this.renderCurrent();
                }
            } else {
                const beforeLen = this.match.actions.length;
                const ok = this.match.move(0, { key: cardKey });
                if (ok) this.undoStack.push(beforeLen);
                if (
                    ok &&
                    this.match.prompt?.seat === 0 &&
                    this.match.prompt.options.some((o) => o.key === targetKey && o.target === Number(targetKey))
                ) {
                    this.match.move(0, { key: targetKey });
                }
                if (ok) this.refresh(this.match.view(0));
            }
        }

        async switchHandCard(id) {
            if (this.pending || this.running || !this.view) return;
            if (this.online) {
                this.pending = true;
                try {
                    await window.RoomTable.move({ key: 'cancel' });
                } finally {
                    this.pending = false;
                }
                if (this.view?.options.some((o) => o.card === id)) {
                    this.selected = id;
                    this.renderBoard();
                }
            } else if (this.match.move(0, { key: 'cancel' })) {
                if (this.undoStack.length) this.undoStack.pop();
                this.view = this.match.view(0);
                this.selected = this.view.options.some((o) => o.card === id) ? id : null;
                this.renderBoard();
            }
        }

        undo() {
            if (this.online || !this.match || !this.undoStack?.length) return;
            const wasOver = this.scored || !!this.match.winner;
            const targetLen = this.undoStack.pop();
            this.clearPlayback();
            this.pending = false;
            this.selected = null;
            this.scored = false;
            if ($('scoreDialog')?.open) $('scoreDialog').close();
            if ($('detailDialog')?.open) $('detailDialog').close();
            const seats = this.match.players.map(({ name, ai }) => ({ name, ai }));
            const next = new F.Match(seats, this.match.seed, this.match.rulesVersion);
            for (const a of this.match.actions.slice(0, targetLen)) next.move(a.seat, a);
            this.match = next;
            if (wasOver) window.GameRecorder?.reopen?.();
            this.lastId = 0;
            this.refresh(this.match.view(0), true);
            $('notice').textContent = wasOver ? '已撤銷結算並悔牌，回到上一步決策之前' : '已悔牌，回到上一步決策之前';
        }

        directSelectedOption() {
            const v = this.view;
            if (!v || this.selected == null) return null;
            const uses = v.options.filter((o) => o.card === this.selected);
            return uses.length === 1 && uses[0].directTargets?.length ? uses[0] : null;
        }

        botFlow() {
            clearTimeout(this.botTimer);
            if (
                this.online ||
                this.running ||
                document.querySelector('dialog[open]:not(#logDialog)') ||
                !this.match?.prompt ||
                this.match.winner ||
                this.match.prompt.seat === 0
            )
                return;
            const g = this.match;
            this.botTimer = setTimeout(() => {
                if (this.match !== g || !g.prompt || g.prompt.seat === 0) return;
                g.move(g.prompt.seat, g.bot());
                this.refresh(g.view(0));
            }, 0);
        }

        eventDurationMs(kind) {
            if (briefEvents.has(kind)) return 500;
            if (resultEvents.has(kind)) return 2000;
            return this.majorSeconds * 1000;
        }

        async animateEvent(e) {
            const layer = $('fxLayer');
            if (!layer || !this.view) return;
            const seatEl = (i) =>
                i === this.seat
                    ? $('self').querySelector('.seat')
                    : $('rivals').querySelector('.seat[data-seat="' + i + '"]');
            if (e.kind === 'skill' || e.kind === 'reveal') {
                const anchor = seatEl(e.seat);
                if (!anchor) return;
                const fBox = $('field').getBoundingClientRect(),
                    sBox = anchor.getBoundingClientRect();
                const banner = document.createElement('span');
                banner.className = 'fx-skill-banner';
                banner.textContent = e.skill ? '【' + e.skill + '】' : e.text;
                banner.style.left = sBox.left - fBox.left + sBox.width / 2 + 'px';
                banner.style.top = sBox.top - fBox.top + sBox.height * 0.4 + 'px';
                layer.append(banner);
                await banner
                    .animate(
                        [
                            { opacity: 0, transform: 'translate(-50%, -50%) scale(1.4)' },
                            { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.25 },
                            { opacity: 1, offset: 0.78 },
                            { opacity: 0, transform: 'translate(-50%, -65%) scale(0.96)' }
                        ],
                        { duration: 520 }
                    )
                    .finished.catch(() => {});
                banner.remove();
            } else if (e.kind === 'card' || e.kind === 'transmit' || e.kind === 'response' || e.kind === 'swap') {
                const fromEl = seatEl(e.seat);
                const toEl = e.target != null ? seatEl(e.target) : $('center').parentElement;
                if (!fromEl || !toEl) return;
                const fBox = $('field').getBoundingClientRect(),
                    a = fromEl.getBoundingClientRect(),
                    b = toEl.getBoundingClientRect();
                const flyer = cardNode(e.kind === 'transmit' && !e.faceUp ? null : this.cards[e.card], { compact: true, delivery: e.delivery });
                flyer.style.position = 'absolute';
                flyer.style.left = a.left - fBox.left + a.width * 0.25 + 'px';
                flyer.style.top = a.top - fBox.top + a.height * 0.2 + 'px';
                const dx = b.left - a.left + (b.width - a.width) * 0.3;
                const dy = b.top - a.top + (b.height - a.height) * 0.3;
                layer.append(flyer);
                await flyer
                    .animate(
                        [
                            { transform: 'translate(0, 0) scale(0.88)', opacity: 0.9 },
                            { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(1)', opacity: 1, offset: 0.75 },
                            { transform: 'translate(' + dx + 'px, ' + dy + 'px) scale(0.95)', opacity: 0 }
                        ],
                        { duration: 480 }
                    )
                    .finished.catch(() => {});
                flyer.remove();
            }
        }

        async drain() {
            const token = this.epoch;
            this.running = true;
            this.renderActions();
            try {
                while (this.items.length && this.epoch === token) {
                    const e = this.items.shift();
                    this.present(e);
                    if (laneEvents.has(e.kind)) this.pushLane(e);
                    if (e.kind === 'turn') {
                        this.lane = [];
                        this.renderLane();
                        $('currentUse').hidden = true;
                    }
                    const duration = this.eventDurationMs(e.kind);
                    $('eventProgress').animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], duration);
                    await Promise.all([this.animateEvent(e), wait(duration)]);
                }
            } finally {
                if (this.epoch === token) {
                    this.running = false;
                    this.renderBoard();
                    if (this.view.over && !this.scored) {
                        this.scored = true;
                        if (!this.online) window.GameRecorder?.end();
                        if (!$('logDialog').open) this.score();
                    }
                    this.botFlow();
                }
            }
        }

        present(e) {
            const now = performance.now();
            if (this.lastShownAt != null) {
                const seconds = (now - this.lastShownAt) / 1000;
                this.intervals.set(e.id, seconds);
                $('actionInterval').textContent = '間隔 ' + seconds.toFixed(1) + ' 秒';
                $('actionInterval').hidden = false;
            }
            this.lastShownAt = now;
            this.presentedId = e.id;
            renderResponseOrder(e.responseOrder);
            if (e.phase) renderPhases(e.phase, e.responsePhase, this.rulesVersion);
            $('notice').textContent = e.text;
            $('decision').textContent = e.text;
            if (e.kind === 'card' || e.kind === 'transmit' || e.kind === 'response' || e.kind === 'swap') {
                $('currentUse').hidden = false;
                $('useText').textContent = e.text;
            }
            $('round').textContent = e.turnNo ? '第 ' + e.turnNo + ' 回合' : '開局';
            if (e.kind === 'turn') $('statusLine').textContent = this.tableTitle + ' · ' + this.view.players[e.seat].hero + '回合';
            if (e.kind === 'deal') $('statusLine').textContent = this.tableTitle;
            if ($('logDialog').open) {
                const history = $('history');
                history.querySelector('[aria-current]')?.removeAttribute('aria-current');
                if (!history.querySelector('.history-row')) history.replaceChildren();
                history.prepend(this.historyRow(e));
            }
        }

        pushLane(e) {
            this.lane.push(e);
            if (this.lane.length > 4) this.lane = this.lane.slice(-4);
            this.renderLane();
        }

        renderLane() {
            const el = $('center');
            const ps = this.view?.players || [];
            const nodes = this.lane.slice().reverse().map((e, idx) => {
                const wrap = document.createElement('div');
                wrap.className = 'lane-item' + (idx ? ' is-past' : '');
                const visibleCard = e.kind === 'transmit' && !e.faceUp ? null : e.card;
                const card = cardNode(this.cards[visibleCard], { compact: true, inspect: true, delivery: e.delivery });
                const stamp = document.createElement('span');
                stamp.className = 'lane-stamp';
                const who = document.createElement('b');
                who.textContent = e.seat != null ? ps[e.seat]?.hero || '' : '';
                const what = document.createElement('small');
                if (e.kind === 'transmit') what.textContent = e.locked ? '鎖定直達' : '傳出' + e.delivery;
                else if (e.kind === 'swap') what.textContent = '調包換入暗牌';
                else if (e.kind === 'intel') what.textContent = '收下情報';
                else if (e.kind === 'burn') what.textContent = '燒毀情報';
                else if (e.kind === 'response') what.textContent = e.respondsTo ? '回應' + e.respondsTo : '打出識破';
                else if (e.target != null && ps[e.target]) what.textContent = '對' + ps[e.target].hero;
                else what.textContent = e.as || '打出功能';
                stamp.append(who, what);
                wrap.append(card, stamp);
                return wrap;
            });
            el.replaceChildren(...nodes);
        }

        renderDraft() {
            const v = this.view,
                me = v.players[this.seat],
                mine = !!v.draft;
            const ready = v.players.filter((p) => p.ready && !p.ai).length,
                humans = v.players.filter((p) => !p.ai).length;
            $('draft').hidden = false;
            $('battle').hidden = true;
            $('statusLine').textContent = this.tableTitle + ' · 挑選特工';
            $('draftSeats').innerHTML = v.players
                .map((p) => {
                    const fallback = p.ready ? '已選角 · 暗置' : p.ai ? 'BOT · 暗置' : '待選角 · 暗置';
                    return (
                        '<li data-draft-seat="' +
                        p.i +
                        '"><span>' +
                        esc(p.name) +
                        (p.i === this.seat ? '（你）' : '') +
                        '</span>' +
                        roleBadge(p.role, fallback) +
                        '</li>'
                    );
                })
                .join('');
            $('draftStatus').textContent = mine
                ? '已暗發你的秘密身分，請自行選擇要扮演的特工角色（其他人的身分對彼此保密）。'
                : me.ready
                  ? '已選 ' + me.hero + '（秘密身分：' + me.role + '）。等候其他玩家選角（' + ready + '/' + humans + '）。'
                  : '等候' + (v.players[v.turn[0]]?.name || '其他玩家') + '先選擇特工角色。';

            const available = v.draft?.heroes || [];
            this.role = me.role;
            if (mine) {
                if (!available.includes(this.hero)) this.hero = available[0];
            } else {
                this.hero = me.hero || available[0] || D.agents[0].name;
            }
            $('roles').innerHTML =
                '<div class="secret-role-banner" data-camp="' +
                esc(me.camp || '') +
                '"><span>本局暗發給你的身分（僅你可見）：</span>' +
                roleBadge(me.role) +
                '</div>';
            $('roleGoal').textContent = me.role === '打醬油'
                ? '達成所選特工的機密任務即可獨自獲勝。'
                : '你是' + me.camp + '。任一存活隊員集齊 3 張' + D.campColors[me.role] + '情報，或敵對勢力全員陣亡，即可獲勝。';
            $('filters').innerHTML = draftPacks
                .map(
                    (k) =>
                        '<button type="button" data-pack="' +
                        k +
                        '" aria-pressed="' +
                        (k === this.pack) +
                        '">' +
                        k +
                        '</button>'
                )
                .join('');
            const list = this.pack === '全部' ? D.agents : D.agents.filter((a) => a.pack === this.pack);
            $('generals').innerHTML = list
                .map(
                    (a) =>
                        '<button type="button" class="hero-tile" data-hero="' +
                        esc(a.name) +
                        '" aria-pressed="' +
                        (a.name === this.hero) +
                        '" ' +
                        (!mine || !available.includes(a.name) ? 'disabled' : '') +
                        '><span class="agent-portrait" style="' +
                        agentArt(a) +
                        '"></span>' +
                        (a.stealth ? '<span class="stealth-tag">潛伏</span>' : '') +
                        '<strong>' +
                        esc(a.name) +
                        '</strong></button>'
                )
                .join('');
            const h = D.heroes[this.hero];
            $('draftPortrait').className = 'large-portrait' + (h ? ' agent-portrait' : '');
            $('draftPortrait').style = h ? agentArt(h) : '';
            $('heroOrigin').textContent = h ? h.pack + ' · ' + h.gender : '';
            $('heroName').textContent = h?.name || '等候派遣';
            $('heroMeta').textContent = h
                ? h.stealth
                    ? '開局蓋伏潛伏，發動潛伏技時翻開亮出'
                    : '開局公開亮出，技能隨時生效'
                : '';
            $('heroDetail').innerHTML = h ? skillList(h.skills, this.skillDescriptions, this.legacy && D.legacy.secretMissions[h.name], me.role === '打醬油') : '';
            $('confirmDraft').disabled = !mine || !h || this.pending;
        }

        renderCurrent() {
            if (this.view?.phase === '選將') this.renderDraft();
            else if (this.view) this.renderBoard();
        }

        renderSeats() {
            const v = this.view;
            if (!this.boardReady || !v) return;
            const ps = v.players;
            const directOpt = !this.running ? this.directSelectedOption() : null;
            const isTarget = (i) =>
                !this.running &&
                (v.options.some((o) => o.key === String(i) && o.target === i) ||
                    !!directOpt?.directTargets?.includes(i));
            const n = ps.length;
            const rivalOffsets = Array.from({ length: n - 1 }, (_, k) => n - 1 - k);
            $('field').classList.toggle('is-targeting', ps.some((p) => isTarget(p.i)));
            $('rivals').innerHTML = rivalOffsets
                .map((off) => seatHtml(ps[(this.seat + off) % n], v, this.seat, isTarget((this.seat + off) % n)))
                .join('');
            $('self').innerHTML = seatHtml(ps[this.seat], v, this.seat, isTarget(this.seat));
        }

        renderTransit() {
            const v = this.view;
            const box = $('transitPanel');
            // Room updates can already contain a later holder. Keep the current event's card visible until playback catches up.
            if (!v?.transit || v.over || this.running || this.items.length) {
                box.hidden = true;
                box.replaceChildren();
                return;
            }
            const tr = v.transit;
            const sender = v.players[tr.sender],
                holder = v.players[tr.holder];
            box.hidden = false;
            const cEl = cardNode(this.cards[tr.cardId], { compact: true, inspect: true, delivery: tr.delivery });
            const info = document.createElement('div');
            info.className = 'transit-info';
            const title = document.createElement('strong');
            title.textContent = tr.awaitingReceipt ? (this.rulesVersion >= 5 ? '待收情報 · 爭奪中' : '已宣告收下 · 等待回應') : tr.faceUp ? '公開傳遞中' : '暗中傳遞';
            if (tr.swappedBy != null) title.textContent += ' · 已調包';
            if (!tr.faceUp && tr.cardId != null) title.textContent += ' · 你已知牌面';
            const detail = document.createElement('small');
            detail.textContent =
                (sender?.hero || '') +
                ' 發出 → 目前在 ' +
                (holder?.hero || '') +
                ' 面前' +
                (tr.delivery !== '直達' ? '（' + (tr.dir > 0 ? '逆時針' : '反方向') + '）' : '');
            info.append(title, detail);
            box.replaceChildren(cEl, info);
        }

        renderBoard() {
            const v = this.view;
            if (!v || v.phase === '選將') return;
            if ($('undoBtn')) $('undoBtn').disabled = this.online || !this.undoStack?.length;
            const me = v.players[this.seat];
            this.renderSeats();
            this.renderTransit();
            if (!this.running && !this.items.length) {
                $('statusLine').textContent = v.winner
                    ? this.tableTitle + ' · ' + v.winner + '獲勝'
                    : this.tableTitle + ' · ' + (v.players[v.active]?.hero || '') + '回合';
                $('round').textContent = v.turnNo ? '第 ' + v.turnNo + ' 回合' : '開局';
            }
            if (this.rulesVersion < 4 || (!this.running && !this.items.length)) renderPhases(v.over ? '' : v.phase, v.responsePhase, this.rulesVersion);
            $('deck').textContent = '牌庫 ' + v.deck + '　棄牌 ' + v.discard;
            $('myRole').textContent =
                me.hero +
                ' · 你的身分：' +
                (me.role || '未知') +
                (me.role === '打醬油' && me.secretMission ? '（任務：' + me.secretMission + '）' : '');
            $('handCount').textContent = me.handCount + (this.rulesVersion >= 5 ? ' / ' + D.handLimit + ' 張' : ' 張');

            const hand = $('hand');
            const focused = document.activeElement.closest('#hand [data-card]')?.dataset.card;
            hand.replaceChildren(
                ...(me.hand || []).map((id) => {
                    const uses = v.options.filter((o) => o.card === id);
                    const canAction = uses.some((o) => o.mode === 'action');
                    const canSend = uses.some((o) => o.mode === 'send');
                    let status = uses.length ? '可選擇' : '查看牌面';
                    if (canSend) status = this.cards[id].locksOnSend ? '鎖定直達 · 指定必收' : canAction ? '可發動功能／傳情報' : '可傳情報';
                    else if (canAction) status = '可發動功能';
                    const b = cardNode(this.cards[id], { status });
                    b.setAttribute('aria-pressed', String(this.selected === id));
                    if (!uses.length) b.classList.add('inactive');
                    return b;
                })
            );
            if (focused) hand.querySelector('[data-card="' + focused + '"]')?.focus({ preventScroll: true });
            this.renderActions();
        }

        renderActions() {
            const v = this.view;
            if (!v || v.phase === '選將') return;
            const me = v.players[this.seat],
                actor = v.players[v.turn[0]];
            const directOpt = this.directSelectedOption();
            $('phaseTag').textContent = this.running ? '播放中' : v.phase;
            const selectedUses =
                this.selected != null ? v.options.filter((o) => o.card === this.selected) : [];
            let selectedGuide = '';
            if (v.phase === '佈局' && !v.responseOrder?.length && selectedUses.length) {
                let instruction = '選擇下方的出牌方式';
                if (directOpt) instruction = this.cards[this.selected].locksOnSend ?
                    '點選發亮的角色，他必須收下這張情報' : '點選發亮的角色直接送出';
                else if (selectedUses.some((o) => o.key.startsWith('sendLocked/'))) instruction = '可依牌面傳遞，或用技能當作鎖定直達';
                selectedGuide = '已選' + F.cardSummary(this.selected, this.cards) + ' → ' + instruction;
            }
            if (!this.running) {
                if (!this.items.length) renderResponseOrder(v.responseOrder);
                $('decision').textContent = v.winner
                    ? v.winReason
                    : selectedGuide || v.prompt ||
                      (!me.alive ? '你已暴露陣亡，繼續觀戰隊友。' : '等候 ' + (actor?.hero || '其他特工') + ' 操作…');
            }

            const host = $('actions');
            host.replaceChildren();
            if (this.running || this.pending || !v.turn.includes(this.seat) || v.over) {
                if (v.over && !this.running) host.innerHTML = '<button type="button" data-score>查看結算</button>';
                return;
            }

            let opts = v.options;
            if (this.selected != null && selectedUses.length) {
                opts = opts.filter((o) => o.card === this.selected || o.key === 'pass');
            } else if (v.phase === '佈局' && opts.some((o) => o.mode === 'send')) {
                // Keep only character active skills in the bar until a hand card is clicked
                opts = opts.filter((o) => o.card == null || !(me.hand || []).includes(o.card));
            } else if (opts.some((o) => o.target != null && o.key === String(o.target))) {
                // Target step: seats glow on board; keep cancel/pass in button bar
                opts = opts.filter((o) => o.target == null || o.key !== String(o.target));
            }

            const frag = document.createDocumentFragment();
            for (const o of opts) {
                const b = document.createElement('button');
                b.type = 'button';
                b.dataset.choice = o.key;
                b.textContent = o.label;
                if (o.mode === 'action' || o.skill) b.className = 'action-play';
                if (o.mode === 'send' || o.key === 'accept' || o.key === 'yes') b.className = 'confirm';
                frag.append(b);
            }
            if (this.selected != null) {
                const b = document.createElement('button');
                b.type = 'button';
                b.textContent = '取消選牌';
                b.dataset.clear = '';
                frag.append(b);
            }
            host.append(frag);
        }

        detail(i) {
            const p = this.view?.players[i],
                h = D.heroes[p?.hero];
            if (!p || !h) return;
            this.detailSeat = i;
            const roleText = p.role ? p.role + '（' + p.camp + '）' : '未知身分（暗置）';
            $('detailTitle').textContent = h.name + ' · ' + roleText;
            const gallery = document.createElement('div');
            gallery.className = 'intel-gallery';
            for (const cid of p.intel) gallery.append(cardNode(this.cards[cid]));
            $('detail').innerHTML =
                '<div class="hero-panel">' +
                '<div class="large-portrait agent-portrait" style="' +
                agentArt(h) +
                '"></div>' +
                '<div><small>' +
                esc(p.name) +
                ' · ' +
                esc(h.pack) +
                ' · ' +
                (p.concealed ? '潛伏蓋伏中' : '已亮出') +
                '</small><h3>' +
                esc(h.name) +
                '</h3><span>紅 ' +
                p.counts.紅 +
                '/3 · 藍 ' +
                p.counts.藍 +
                '/3 · 黑 ' +
                p.counts.黑 +
                '/3　手牌 ' +
                p.handCount +
                ' 張</span></div></div>' +
                '<div class="skill-list">' +
                skillList(h.skills, this.skillDescriptions, p.secretMission, p.i === this.seat && p.role === '打醬油') +
                '</div>' +
                '<h4>面前已收情報（' +
                p.intel.length +
                ' 張）</h4>';
            if (p.intel.length) $('detail').append(gallery);
            else {
                const empty = document.createElement('p');
                empty.textContent = '目前尚無已收情報。';
                $('detail').append(empty);
            }
            this.open('detailDialog');
        }

        historyRow(e) {
            const row = document.createElement('div');
            row.className = 'history-row';
            row.dataset.eventId = e.id;
            if (e.id === this.presentedId) row.setAttribute('aria-current', 'step');
            const meta = document.createElement('small');
            const round = e.turnNo ? '第 ' + e.turnNo + ' 回合' : '開局';
            const seconds = this.intervals.get(e.id);
            meta.textContent = [round, seconds == null ? '' : '距上個動作 ' + seconds.toFixed(1) + ' 秒']
                .filter(Boolean)
                .join(' · ');
            row.append(meta, document.createTextNode(e.text));
            return row;
        }

        openHistory() {
            const history = $('history');
            const events = (this.view?.events || []).filter((e) => e.id <= this.presentedId);
            history.replaceChildren(...events.reverse().map((e) => this.historyRow(e)));
            if (!events.length) history.textContent = '等待派遣特工。';
            this.open('logDialog');
            history.scrollTop = 0;
        }

        score() {
            const v = this.view;
            if (!v) return;
            $('scores').innerHTML =
                '<div class="score-banner"><strong>' +
                esc(v.winner) +
                (v.winner === '打醬油' ? '獨自獲勝' : '陣營獲勝') +
                '</strong><p style="margin:4px 0 0">' +
                esc(v.winReason) +
                '</p></div><ul class="score-list">' +
                v.players
                    .map(
                        (p) =>
                            '<li><div><strong>' +
                            esc(p.hero) +
                            '</strong> · ' +
                            esc(p.name) +
                            ' ' +
                            roleBadge(p.role) +
                            (p.alive ? '' : ' <small>（陣亡）</small>') +
                            '</div><span>紅 ' +
                            p.counts.紅 +
                            ' · 藍 ' +
                            p.counts.藍 +
                            ' · 黑 ' +
                            p.counts.黑 +
                            '</span></li>'
                    )
                    .join('') +
                '</ul>';
            if ($('undoScoreBtn')) $('undoScoreBtn').hidden = this.online || !this.undoStack?.length;
            $('nextBtn').hidden = this.online && this.seat !== 0;
            this.open('scoreDialog');
        }

        open(id) {
            const d = $(id);
            if (d && !d.open) {
                if (id !== 'logDialog') clearTimeout(this.botTimer);
                d.showModal();
            }
        }

        inspectCard(id) {
            this.detailSeat = null;
            $('detailTitle').textContent = F.cardSummary(id, this.cards);
            const gallery = document.createElement('div');
            gallery.className = 'intel-gallery card-inspection';
            gallery.append(cardNode(this.cards[id]));
            $('detail').replaceChildren(gallery);
            this.open('detailDialog');
        }

        bind() {
            $('center').parentElement.onclick = (e) => {
                const b = e.target.closest('[data-inspect-card]');
                if (b) this.inspectCard(Number(b.dataset.inspectCard));
            };
            $('rulesBtn').onclick = () => this.open('rulesDialog');
            if ($('undoBtn')) $('undoBtn').onclick = () => this.undo();
            if ($('undoScoreBtn')) $('undoScoreBtn').onclick = () => this.undo();
            $('newBtn').onclick = () => this.open('newDialog');
            $('restart').onclick = () => this.start();
            $('nextBtn').onclick = () => (this.online ? window.RoomTable.next() : this.start());
            $('confirmDraft').onclick = () => this.choose({ hero: this.hero });
            $('generals').onclick = (e) => {
                const b = e.target.closest('[data-hero]');
                if (!b || b.disabled) return;
                this.hero = b.dataset.hero;
                this.renderDraft();
            };
            $('filters').onclick = (e) => {
                const b = e.target.closest('[data-pack]');
                if (!b) return;
                this.pack = b.dataset.pack;
                this.renderDraft();
            };
            $('hand').onclick = (e) => {
                const b = e.target.closest('[data-card]');
                if (!b || !this.view) return;
                const id = Number(b.dataset.card);
                if (this.running || this.pending) return this.inspectCard(id);
                const uses = this.view.options.filter((o) => o.card === id);
                if (uses.length) {
                    if (this.selected === id) {
                        if (uses.length === 1 && !uses[0].directTargets?.length) {
                            return this.choose({ key: uses[0].key });
                        }
                        this.selected = null;
                    } else {
                        this.selected = id;
                    }
                    this.renderBoard();
                } else if (
                    this.view.turn?.includes(this.seat) &&
                    this.view.options.some((o) => o.key === 'cancel')
                ) {
                    this.switchHandCard(id);
                } else {
                    this.inspectCard(id);
                }
            };
            const clickSeat = (e) => {
                const b = e.target.closest('[data-seat]');
                if (!b || !this.view) return;
                const seatIdx = Number(b.dataset.seat);
                const key = b.dataset.seat;
                if (!this.running && this.view.options.some((o) => o.key === key && o.target === seatIdx)) {
                    this.choose({ key });
                } else if (!this.running && this.directSelectedOption()?.directTargets?.includes(seatIdx)) {
                    this.chooseCardTarget(this.directSelectedOption().key, key);
                } else {
                    this.detail(seatIdx);
                }
            };
            $('rivals').onclick = clickSeat;
            $('self').onclick = clickSeat;
            $('inspectBtn').onclick = () => this.detail(this.seat);
            $('actions').onclick = (e) => {
                const b = e.target.closest('button');
                if (!b) return;
                if (b.hasAttribute('data-score')) return this.score();
                if (b.hasAttribute('data-clear')) {
                    this.selected = null;
                    this.renderBoard();
                } else if (b.dataset.choice != null) {
                    this.choose({ key: b.dataset.choice });
                }
            };
            $('logBtn').onclick = () => this.openHistory();
            $('majorActionSeconds').onchange = (e) => {
                const seconds = Number(e.target.value);
                if (!majorActionSeconds.includes(seconds)) return;
                this.majorSeconds = seconds;
                try {
                    localStorage.setItem('fengsheng-major-action-seconds', String(seconds));
                } catch {}
            };
            for (const b of document.querySelectorAll('[data-close]')) {
                b.onclick = () => b.closest('dialog').close();
            }
            document.addEventListener('close', () => this.botFlow(), true);
        }
    }

    window.game = new Table();
})();
