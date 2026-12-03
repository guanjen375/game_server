(() => {
    'use strict';
    const D = window.SanguoshaData,
        S = window.Sanguosha,
        F = window.SanguoshaFx;
    const $ = (id) => document.getElementById(id);
    const esc = (s) =>
        String(s ?? '').replace(
            /[&<>"']/g,
            (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
        );
    const goal = {
        主公: '與忠臣一起消滅兩名反賊。',
        忠臣: '保護主公，消滅兩名反賊。',
        反賊: '與另一名反賊合力擊敗主公。'
    };
    const draftPacks = [...new Set(D.generals.map((h) => h.pack))];
    const searchCatalog = window.SanguoshaHeroSearch.index(D.catalog);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const actionGaps = [0.5, 1, 2, 3];
    function collateralBlock(view, seat, id) {
        if (D.cards[id]?.name !== '借刀殺人' || !view.prompt?.startsWith('出牌階段')) return '';
        if (view.options.some((o) => o.card === id && !o.skill)) return '';
        const armed = view.players.filter((p) => p.i !== seat && p.alive && p.equip.武器 != null);
        if (!armed.length) return '其他存活角色都沒有裝備武器，現在無法使用借刀殺人。';
        if (armed.every((p) => p.skills.includes('帷幕')))
            return '持武器的角色都有帷幕，不能成為這張黑色錦囊的目標。';
        return '其他持武器的角色目前都沒有能合法使用殺的對象。';
    }
    function cardNode(id, as, back = false) {
        if (back) return F.cardElement({ back: true });
        if (id != null && typeof id === 'object') return F.cardElement({ ...id, as: as || id.as });
        const c = D.cards[id];
        if (!c) return F.cardElement({ name: as || '虛擬牌', as });
        return F.cardElement({ name: c.name, suit: c.suit, rank: c.rank, red: D.red(c.suit), as });
    }
    const skillList = (keys) =>
        '<div class="skill-list">' +
        keys.map((k) => '<p><b>' + esc(k) + '</b>' + esc(D.skills[k]) + '</p>').join('') +
        '</div>';
    function roleBadge(role, pending = '待選') {
        if (!role) return '<span class="identity">' + pending + '</span>';
        const camp = D.camps[role];
        return (
            '<span class="identity" data-camp="' +
            esc(camp) +
            '" title="' +
            esc(camp) +
            '陣營">' +
            esc(role) +
            '</span>'
        );
    }
    function seatHtml(p, v, me, eligible) {
        const h = D.heroes[p.hero];
        if (!h) return '';
        const isActive = v.active === p.i && p.alive && !v.over;
        const isResponding = v.active !== p.i && v.turn?.includes(p.i) && p.alive && !v.over;
        const cls = [
            'seat',
            isActive ? 'active' : '',
            eligible ? 'target' : '',
            isResponding ? 'responding' : '',
            p.alive ? (p.hp < 1 ? 'dying' : '') : 'dead',
            p.faceDown ? 'face-down' : ''
        ].join(' ');
        const equips = Object.values(p.equip).map((id) => F.equipShort(D.cards[id].name));
        const conditions = [
            ...(p.field.length ? ['田 ' + p.field.length] : []),
            ...(p.fog ? ['大霧'] : []),
            ...(p.wind ? ['狂風'] : []),
            ...(p.form ? ['化身 ' + p.form] : [])
        ];
        const statusText = !p.alive
            ? ''
            : eligible
              ? '點此指定'
              : p.hp < 1
                ? '瀕死求桃…'
                : isResponding
                  ? '回應思考中…'
                  : isActive && v.turn?.includes(p.i)
                    ? (v.phase || '出牌') + '中…'
                    : '';
        return (
            '<button type="button" class="' +
            cls +
            '" data-seat="' +
            p.i +
            '" data-faction="' +
            esc(p.faction) +
            '" aria-label="' +
            esc(
                p.name + ' ' + p.hero + ' ' + p.role + ' 體力 ' + p.hp + '/' + p.max + (eligible ? ' 可指定' : '')
            ) +
            '">' +
            '<span class="portrait" style="' +
            F.heroArt(h) +
            '"></span><span class="seat-label"><small>' +
            esc(p.faction) +
            '</small>' +
            esc(p.hero) +
            '</span>' +
            roleBadge(p.role) +
            (p.judges.length
                ? '<span class="judge-badges" aria-label="判定區">' +
                  p.judges
                      .map((j) => '<i class="judge-pill" title="' + esc(j.name) + '">' + esc(F.judgeShort(j.name)) + '</i>')
                      .join('') +
                  '</span>'
                : '') +
            '<span class="life" aria-hidden="true">' +
            Array.from(
                { length: p.max },
                (_, i) => '<i class="jade' + (i < p.hp ? '' : ' spent') + '"></i>'
            ).join('') +
            '</span>' +
            (equips.length
                ? '<span class="equip-strip">' + equips.map((k) => '<i>' + esc(k) + '</i>').join('') + '</span>'
                : '') +
            '<span class="seat-caption"><b>' +
            esc(p.i === me ? '你' : p.name) +
            '</b><span>牌 ' +
            p.handCount +
            ' · ' +
            p.hp +
            '/' +
            p.max +
            '</span></span>' +
            (p.chained ? '<span class="linked"></span>' : '') +
            '<span class="conditions">' +
            conditions.map((k) => '<i>' + esc(k) + '</i>').join('') +
            '</span>' +
            (statusText ? '<span class="seat-thinking">' + esc(statusText) + '</span>' : '') +
            (!p.alive
                ? '<span class="seal">' + esc(p.role) + '陣亡</span>'
                : p.hp < 1
                  ? '<span class="seal">救我…</span>'
                  : p.faceDown
                    ? '<span class="seal">翻面</span>'
                    : '') +
            '</button>'
        );
    }
    class Table {
        constructor() {
            this.catalogQuery = '';
            this.seat = 0;
            this.epoch = 0;
            this.items = [];
            this.sound = false;
            this.original = false;
            this.actionGap = 1;
            this.pack = '全部';
            this.pending = false;
            this.detailSeat = null;
            this.fx = new F.Effects($('field'), $('fxLayer'), cardNode);
            this.online = !!window.RoomTable;
            try {
                this.sound = localStorage.getItem('sanguosha-fx-audio') === 'on';
                this.original = localStorage.getItem('sanguosha-fx-source') === 'original';
                const gap = Number(localStorage.getItem('sanguosha-action-gap'));
                if (actionGaps.includes(gap)) this.actionGap = gap;
            } catch {}
            $('actionGap').value = String(this.actionGap);
            $('fxSound').checked = this.sound;
            $('fxSource').value = this.original ? 'original' : 'table';
            this.bind();
            if (this.online) {
                $('newBtn').hidden = true;
                window.RoomTable.mount(this);
            } else this.start();
        }
        reset() {
            this.epoch++;
            clearTimeout(this.botTimer);
            this.fx.reset();
            this.items = [];
            this.running = false;
            this.lastId = 0;
            this.presentedId = 0;
            this.lastShownAt = null;
            this.intervals = new Map();
            this.shownTurn = null;
            this.lane = [];
            $('notice').textContent = '';
            $('actionInterval').hidden = true;
            $('currentUse').hidden = true;
            $('history').replaceChildren();
            this.showLane(null);
            this.scored = false;
            this.previewing = false;
            this.selected = null;
            this.pending = false;
            this.role = null;
            this.hero = null;
            this.pack = '全部';
            this.ghost = null;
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
            this.match = new S.Match(
                Array.from({ length: 4 }, (_, i) => ({ ai: i > 0, name: i ? 'BOT ' + (i + 1) : '玩家 1' })),
                seed
            );
            window.GameRecorder?.begin(() => this.match.record());
            this.refresh(this.match.view(0));
        }
        syncRoom(view, seat, seats) {
            const fresh = this.roomRound !== view.round;
            if (fresh) {
                this.reset();
                this.roomRound = view.round;
            }
            this.seat = seat;
            this.refresh(view, fresh && view.phase !== '選將');
        }
        refresh(v, rejoining = false) {
            const old = this.view;
            this.view = v;
            this.pending = false;
            this.selected = null;
            this.detailSeat = null;
            if ($('detailDialog').open) $('detailDialog').close();
            if (v.phase === '選將') {
                this.renderDraft();
                return;
            }
            const fresh = !this.boardReady;
            this.boardReady = true;
            $('draft').hidden = true;
            $('battle').hidden = false;
            if (this.previewing) {
                this.fx.reset();
                this.previewing = false;
            }
            const events = v.events.filter((e) => e.id > this.lastId);
            this.lastId = v.events.at(-1)?.id || 0;
            if (rejoining) {
                this.items = [];
                this.ghost = null;
                const recent = [];
                for (let i = v.events.length - 1; i >= 0 && recent.length < 4; i--) {
                    const ev = v.events[i];
                    if (ev.kind === 'turn') break;
                    if (['card', 'response', 'judge', 'pindian', 'show', 'gain'].includes(ev.kind))
                        recent.unshift(ev);
                }
                this.lane = recent;
                this.renderLane();
                const latest = v.events.at(-1);
                this.presentedId = latest?.id || 0;
                $('notice').textContent = latest?.text || '';
            } else {
                if (events.length && this.shownTurn == null) this.shownTurn = old?.active ?? v.active;
                if (!this.ghost && old?.phase !== '選將' && old) this.ghost = old.players.map((p) => ({ ...p }));
                if (fresh && !this.ghost)
                    this.ghost = v.players.map((p) => ({
                        ...p,
                        hp: S.startingHp(D.heroes[p.hero], p.role, v.rulesVersion),
                        alive: true,
                        chained: false,
                        faceDown: false,
                        handCount: 0
                    }));
                this.items.push(...events);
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
                    if (!isDraft && !move.effect) {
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
            this.epoch++;
            clearTimeout(this.botTimer);
            this.fx.reset();
            this.items = [];
            this.running = false;
            this.pending = false;
            this.previewing = false;
            this.selected = null;
            this.ghost = null;
            this.shownTurn = null;
            this.scored = false;
            if ($('scoreDialog')?.open) $('scoreDialog').close();
            if ($('detailDialog')?.open) $('detailDialog').close();
            const seats = this.match.players.map(({ name, ai }) => ({ name, ai }));
            const next = new S.Match(seats, this.match.seed, this.match.rulesVersion);
            for (const a of this.match.actions.slice(0, targetLen)) next.move(a.seat, a);
            this.match = next;
            if (wasOver) window.GameRecorder?.reopen?.();
            this.lastId = 0;
            this.refresh(this.match.view(0), true);
            $('notice').textContent = wasOver ? '已撤銷結算並悔牌，回到上一步決策之前' : '已悔牌，回到上一步決策之前';
        }
        primarySelectedOption() {
            const v = this.view;
            if (!v || this.selected == null || !v.prompt?.startsWith('出牌階段')) return null;
            const uses = v.options.filter((o) => o.card === this.selected);
            return (
                uses.find((o) => !o.skill && !o.key.startsWith('重鑄/')) ||
                (uses.length === 1 && !uses[0].key.startsWith('重鑄/') ? uses[0] : null)
            );
        }
        botFlow() {
            clearTimeout(this.botTimer);
            if (
                this.online ||
                this.running ||
                this.previewing ||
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
            }, 260);
        }
        async drain() {
            const token = this.epoch;
            this.running = true;
            this.renderActions();
            try {
                while (this.items.length && this.epoch === token) {
                    const e = this.items.shift();
                    if (this.ghost && e.seat != null) {
                        const p = this.ghost[e.seat];
                        if (e.kind === 'draw') p.handCount += e.count;
                        if (e.kind === 'gain') {
                            p.handCount++;
                            if (e.source != null) {
                                const other = this.ghost[e.source];
                                other.equip = { ...other.equip };
                                delete other.equip.武器;
                            }
                        }
                        if (e.kind === 'damage' || e.kind === 'loss') p.hp -= e.amount;
                        if (e.kind === 'heal') p.hp = Math.min(p.max, p.hp + e.amount);
                        if (e.kind === 'death') {
                            p.alive = false;
                            p.role = e.role;
                        }
                        if (e.kind === 'chain') p.chained = !p.chained;
                        if (e.kind === 'flip') p.faceDown = !p.faceDown;
                        if (e.kind === 'turn') this.shownTurn = e.seat;
                        if (e.kind === 'response' || e.kind === 'card') {
                            const payer = this.ghost[e.providedBy ?? e.seat];
                            payer.handCount = Math.max(0, payer.handCount - (e.cards?.length ?? 1));
                        }
                        this.renderSeats();
                    }
                    this.present(e);
                    if (['card', 'response', 'judge', 'pindian', 'show', 'gain'].includes(e.kind))
                        this.showLane(e);
                    if (e.kind === 'turn') this.showLane(null);
                    await Promise.all([
                        this.fx.play(e, this.view, this.seat, this.sound, this.original),
                        wait(this.actionGap * 1000)
                    ]);
                }
            } finally {
                if (this.epoch === token) {
                    this.ghost = null;
                    this.shownTurn = null;
                    this.running = false;
                    this.setCurrentUse(this.view.currentUseId);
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
        setCurrentUse(id) {
            const use = id == null ? null : this.view.events[id - 1];
            $('currentUse').hidden = !use || use.id !== id;
            if (!$('currentUse').hidden) {
                const players = this.view.players;
                const names = (use.targets || []).map((i) => players[i].hero);
                let description = players[use.seat].hero;
                if (use.kind === 'delay') description += '的判定區';
                else if (names.length) description += ' → ' + names.join('、');
                else description += '（重鑄）';
                if (use.forcedTarget != null) description += '，指定攻擊' + players[use.forcedTarget].hero;
                const name = use.recast ? D.cards[use.card].name : use.as;
                $('useText').textContent = '【' + name + '】 ' + description;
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
            this.setCurrentUse(e.useId ?? (e.kind === 'card' ? e.id : null));
            $('notice').textContent = e.text;
            if (e.turnNo) $('round').textContent = '第 ' + e.turnNo + ' 回合';
            if (e.kind === 'turn')
                $('statusLine').textContent = '四人明身分局 · ' + this.view.players[e.seat].hero + '回合';
            if ($('logDialog').open) {
                const history = $('history');
                const scroll = history.scrollTop,
                    height = history.scrollHeight;
                history.querySelector('[aria-current]')?.removeAttribute('aria-current');
                if (!history.querySelector('.history-row')) history.replaceChildren();
                history.prepend(this.historyRow(e));
                if (scroll > 0) history.scrollTop = scroll + history.scrollHeight - height;
            }
        }
        historyRow(e) {
            const row = document.createElement('div');
            row.className = 'history-row';
            row.dataset.eventId = e.id;
            if (e.id === this.presentedId) row.setAttribute('aria-current', 'step');
            const meta = document.createElement('small');
            const round = e.turnNo == null ? '' : e.turnNo ? '第 ' + e.turnNo + ' 回合' : '開局';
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
            if (!events.length) history.textContent = '等待出陣。';
            this.open('logDialog');
            history.scrollTop = 0;
        }
        showLane(e) {
            if (!e) {
                this.lane = [];
                this.renderLane();
                return;
            }
            this.lane.push(e);
            if (this.lane.length > 4) this.lane = this.lane.slice(-4);
            this.renderLane();
        }
        renderLane() {
            const el = $('center');
            const players = this.view?.players || [];
            const items = [];
            for (const e of this.lane) {
                const who = e.seat != null ? players[e.seat]?.hero || '' : '';
                if (e.kind === 'pindian') {
                    items.push({ cardEl: cardNode(e.card), who, what: '拼點' });
                    items.push({
                        cardEl: cardNode(e.second),
                        who: e.target != null ? players[e.target]?.hero || '' : '',
                        what: '拼點'
                    });
                    continue;
                }
                let verb = '',
                    what = '';
                const name = e.recast ? D.cards[e.card]?.name : e.as || D.cards[e.card]?.name || '';
                if (e.kind === 'card') {
                    if (e.recast) what = '重鑄';
                    else if (D.slot(name)) what = '裝備';
                    else if (['南蠻入侵', '萬箭齊發', '五穀豐登', '桃園結義'].includes(name)) {
                        verb = '對';
                        what = '全場';
                    } else if (e.targets?.length) {
                        if (e.targets.length === 1 && e.targets[0] === e.seat) what = '對自己';
                        else {
                            verb = '對';
                            what = e.targets.map((i) => players[i]?.hero).join('、');
                        }
                    }
                } else if (e.kind === 'response') {
                    if (e.target != null && e.target !== e.seat && players[e.target]?.hero) {
                        verb = '對';
                        what = players[e.target].hero;
                    } else what = '打出' + (e.as || '');
                } else if (e.kind === 'judge') {
                    what = (e.skill || '判定') + '判定';
                } else if (e.kind === 'gain') {
                    what = '獲得';
                } else if (e.kind === 'show') {
                    what = '展示';
                }
                items.push({ cardEl: cardNode(e.card, e.recast ? null : e.as), who, verb, what });
            }
            const visible = items.slice(-4);
            el.replaceChildren(
                ...visible.map((entry, idx) =>
                    F.laneCard({ ...entry, past: idx < visible.length - 1 })
                )
            );
        }
        renderCurrent() {
            if (this.view?.phase === '選將') this.renderDraft();
            else if (this.view) this.renderBoard();
        }
        renderCatalog() {
            const pack = $('catalogPack').value;
            const playable = $('catalogPlayable').checked;
            const available = this.view?.draft?.heroes || [];
            const matches = searchCatalog(this.catalogQuery, pack).filter((h) => !playable || D.heroes[h.name]);
            $('catalogCount').textContent = matches.length + ' 個版本，其中 ' +
                matches.filter((h) => D.heroes[h.name]).length + ' 個可在經典桌出陣';
            $('catalogList').innerHTML = matches.map((h) => {
                const stats = h.initialHp === h.hp ? h.hp : h.initialHp + '/' + h.hp;
                return '<li><div><strong>' + esc(h.name) + '</strong><small>' + esc(h.pack) + ' · ' +
                    esc(h.faction) + ' · 體力 ' + stats + '</small><span>' + esc(h.skills.join('、')) +
                    '</span></div><div><a href="https://www.sanguosha.com/hero/' + h.id +
                    '" target="_blank" rel="noopener noreferrer">官網技能</a><a href="/sanguosha-ol?solo=1&amp;hero=' + h.id + '" target="_blank" rel="noopener">OL 單人出陣</a>' +
                    (available.includes(h.name) ? '<button type="button" class="quiet" data-pick-general="' +
                        esc(h.name) + '">選將</button>' : '') + '</div></li>';
            }).join('');
        }
        renderDraft() {
            const v = this.view,
                me = v.players[this.seat],
                mine = !!v.draft;
            const ready = v.players.filter((p) => p.ready && !p.ai).length,
                humans = v.players.filter((p) => !p.ai).length;
            $('draft').hidden = false;
            $('battle').hidden = true;
            $('statusLine').textContent = '四人明身分局 · 點將';
            $('draftSeats').innerHTML = v.players
                .map(
                    (p) =>
                        '<li data-draft-seat="' +
                        p.i +
                        '"><span>' +
                        esc(p.name) +
                        (p.i === this.seat ? '（你）' : '') +
                        '</span>' +
                        roleBadge(p.role, p.ai ? '待分配' : '待選') +
                        '</li>'
                )
                .join('');
            $('draftStatus').textContent = mine
                ? '選好身分和武將後確認出陣。'
                : me.ready
                  ? '已選 ' + me.hero + ' · ' + me.role + '。等候其他玩家選將（' + ready + '/' + humans + '）。'
                  : '等候' + (v.players[v.turn[0]]?.name || '其他玩家') + '先選身分與武將。';
            const available = v.draft?.heroes || [],
                roleList = v.draft?.roles || [];
            if (mine) {
                if (!roleList.includes(this.role)) this.role = roleList[0];
                if (!available.includes(this.hero)) this.hero = available[0];
            } else {
                this.role = me.role;
                this.hero = me.hero;
            }
            $('roles').innerHTML = ['主公', '忠臣', '反賊']
                .map(
                    (r) =>
                        '<button data-role="' +
                        r +
                        '" aria-pressed="' +
                        (r === this.role) +
                        '" ' +
                        (!mine || !roleList.includes(r) ? 'disabled' : '') +
                        '>' +
                        r +
                        (r === '反賊' ? ' ×' + (mine ? roleList.filter((role) => role === r).length : 2) : '') +
                        '</button>'
                )
                .join('');
            $('roleGoal').textContent = goal[this.role] || '主公一名、忠臣一名、反賊兩名。';
            $('filters').innerHTML = ['全部', ...draftPacks]
                .map(
                    (k) =>
                        '<button data-pack="' + k + '" aria-pressed="' + (k === this.pack) + '">' + k + '</button>'
                )
                .join('');
            const heroes = this.pack === '全部' ? D.generals : D.generals.filter((h) => h.pack === this.pack);
            $('generals').innerHTML = heroes
                .map(
                    (h) =>
                        '<button type="button" class="hero-tile" data-hero="' +
                        h.name +
                        '" aria-pressed="' +
                        (h.name === this.hero) +
                        '" ' +
                        (!mine || !available.includes(h.name) ? 'disabled' : '') +
                        '><span class="portrait" style="' +
                        F.heroArt(h) +
                        '"></span><strong>' +
                        h.name +
                        '</strong></button>'
                )
                .join('');
            const h = D.heroes[this.hero];
            const hp = h && S.startingHp(h, this.role, v.rulesVersion);
            const max = h && S.maximumHp(h, this.role, v.rulesVersion);
            $('draftPortrait').className = 'large-portrait' + (h ? ' portrait' : '');
            $('draftPortrait').style = h ? F.heroArt(h) : '';
            $('heroOrigin').textContent = h ? h.pack + ' · ' + h.faction : '';
            $('heroName').textContent = h?.name || '等候選將';
            $('heroHealth').textContent = h ? '體力 ' + hp + (hp < max ? '/' + max : '') + (max > h.hp ? '（主公 +1）' : '') : '';
            $('heroDetail').innerHTML = h ? skillList(h.skills) : '';
            $('confirmDraft').disabled = !mine || !h || !this.role || this.pending;
            if ($('catalogDialog').open) this.renderCatalog();
        }
        renderSeats() {
            const v = this.view;
            if (!this.boardReady || !v) return;
            const ps = this.ghost || v.players,
                frame = this.shownTurn != null ? { ...v, active: this.shownTurn } : v;
            const primary = !this.running ? this.primarySelectedOption() : null;
            const isTarget = (i) =>
                !this.running &&
                (v.options.some((o) => o.key === String(i) && o.target === i) ||
                    !!primary?.directTargets?.includes(i));
            const anyTarget = ps.some((p) => isTarget(p.i));
            $('field').classList.toggle('is-targeting', anyTarget);
            const make = (p) => seatHtml(p, frame, this.seat, isTarget(p.i));
            $('rivals').innerHTML = [3, 2, 1].map((i) => make(ps[(this.seat + i) % 4])).join('');
            $('self').innerHTML = make(ps[this.seat]);
        }
        renderBoard() {
            const v = this.view;
            if (!v || v.phase === '選將') return;
            if ($('undoBtn')) $('undoBtn').disabled = this.online || !this.undoStack?.length;
            const me = v.players[this.seat];
            this.renderSeats();
            $('statusLine').textContent =
                !this.ghost && !this.running && v.winner
                    ? '四人明身分局 · 結算'
                    : '四人明身分局 · ' + (v.players[this.shownTurn ?? v.active]?.hero || '') + '回合';
            const presentedTurn = this.running ? v.events[this.presentedId - 1]?.turnNo : v.turnNo;
            $('round').textContent = presentedTurn ? '第 ' + presentedTurn + ' 回合' : '開局';
            F.renderPhaseBar($('phaseStrip'), v.over ? '' : v.phase);
            $('deck').textContent = '牌堆 ' + v.deck + '　棄牌 ' + v.discard;
            $('myRole').textContent = me.hero + ' · ' + me.role;
            $('handCount').textContent = '手牌 ' + me.handCount + ' 張';
            const hand = $('hand'),
                scroll = hand.scrollLeft;
            hand.replaceChildren(
                ...me.hand.map((id) => {
                    const b = document.createElement('button');
                    b.type = 'button';
                    const c = cardNode(id);
                    b.className = c.className + ' sg-handcard';
                    b.style.cssText = c.style.cssText;
                    b.append(...c.childNodes);
                    const reason = collateralBlock(v, this.seat, id);
                    b.title = reason ? S.cardLabel(id) + ' · ' + reason : S.cardLabel(id);
                    b.setAttribute('aria-label', b.title);
                    b.dataset.card = id;
                    b.setAttribute('aria-pressed', String(this.selected === id));
                    if (!v.options.some((o) => o.card === id)) b.classList.add('inactive');
                    return b;
                })
            );
            hand.scrollLeft = scroll;
            this.fitHand();
            this.renderActions();
        }
        fitHand() {
            const hand = $('hand'),
                n = hand.children.length;
            if (n < 2) return;
            const width = hand.firstElementChild.getBoundingClientRect().width;
            const gap = Math.min(2, Math.max(24 - width, (hand.clientWidth - width) / (n - 1) - width));
            hand.style.setProperty('--card-gap', gap + 'px');
        }
        renderActions() {
            const v = this.view;
            if (!v || v.phase === '選將') return;
            const me = v.players[this.seat],
                actor = v.players[v.turn[0]];
            const primary = this.primarySelectedOption();
            $('phaseTag').textContent = this.running ? '結算中' : v.phase;
            const selectedGuide =
                this.selected != null && primary
                    ? primary.directTargets
                        ? '已選【' + S.cardLabel(this.selected) + '】→ 點選上方發亮的目標武將直接出牌'
                        : '已選【' + S.cardLabel(this.selected) + '】→ 按下方「出牌」或再點一次該牌'
                    : '';
            $('decision').textContent = this.running
                ? '牌桌結算中…'
                : v.winner
                  ? v.winner + '陣營獲勝'
                  : collateralBlock(v, this.seat, this.selected) ||
                    selectedGuide ||
                    v.prompt ||
                    (!me.alive ? '你已陣亡，繼續觀戰。' : '等候' + (actor?.hero || '其他玩家') + '操作');
            const pub = $('publicCards');
            pub.replaceChildren();
            const publicIds = v.revealed || v.harvest;
            if (publicIds?.length) for (const id of publicIds) pub.append(cardNode(id));
            const panel = $('choicePanel');
            panel.replaceChildren();
            panel.hidden = this.running || !(v.panel || v.harvest?.length);
            if (!panel.hidden) {
                const heading = document.createElement('h3');
                heading.textContent = v.panel?.title || '五穀豐登';
                panel.append(heading);
                const row = document.createElement('div');
                row.className = 'fx-panel-cards';
                panel.append(row);
                const opts = v.panel
                    ? v.options
                    : v.harvest.map((id) => ({ card: id, ...v.options.find((o) => o.card === id) }));
                for (const o of opts) {
                    const b = document.createElement('button');
                    b.type = 'button';
                    b.className = 'zone-card';
                    b.disabled = o.key == null;
                    b.title = o.label || S.cardLabel(o.card);
                    b.setAttribute('aria-label', b.title);
                    if (o.key != null) b.dataset.choice = o.key;
                    b.append(cardNode(o.card, null, o.back));
                    row.append(b);
                }
            }
            const host = $('actions');
            host.replaceChildren();
            if (this.running || this.pending || !v.turn.includes(this.seat) || v.over) {
                if (v.over && !this.running) host.innerHTML = '<button data-score>查看結算</button>';
                return;
            }
            let opts = v.panel ? [] : v.options;
            const play = v.prompt?.startsWith('出牌階段');
            if (this.selected != null && opts.some((o) => o.card === this.selected)) {
                const selectedUses = opts.filter((o) => o.card === this.selected);
                opts = opts.filter(
                    (o) =>
                        (o.card === this.selected &&
                            !(
                                primary?.directTargets &&
                                !primary.skill &&
                                selectedUses.length === 1 &&
                                o.key === primary.key
                            )) ||
                        o.key === 'pass'
                );
            } else if (play) {
                opts = opts.filter((o) => o.card == null || !me.hand.includes(o.card));
            } else {
                // Target clicks happen directly on highlighted seats; keep only non-seat options in the button bar.
                opts = opts.filter((o) => o.target == null);
            }
            const frag = document.createDocumentFragment();
            for (const o of opts) {
                const b = document.createElement('button');
                b.type = 'button';
                b.dataset.choice = o.key;
                b.textContent = o.label;
                if (o.card != null && o.key.includes('/') && this.selected == null)
                    b.textContent = S.cardLabel(o.card) + ' → ' + o.label;
                else if (primary && o.key === primary.key && !o.directTargets && !o.key.includes('/雙張'))
                    b.textContent = '出牌 · ' + o.label;
                if (
                    o.key === 'end' ||
                    o.key === 'yes' ||
                    o.key === 'ok' ||
                    (primary && o.key === primary.key && !o.directTargets)
                )
                    b.className = 'confirm';
                if (o.key === 'end') b.classList.add('end-turn-btn');
                frag.append(b);
            }
            if (this.selected != null) {
                const b = document.createElement('button');
                b.textContent = '取消選牌';
                b.dataset.clear = '';
                frag.append(b);
            }
            host.append(frag);
        }
        detail(i) {
            const p = this.view.players[i],
                h = D.heroes[p.hero];
            if (!h) return;
            this.detailSeat = i;
            $('detailTitle').textContent = h.name + ' · ' + p.role;
            const restricted = p.skills.filter((k) => p.role !== '主公' && D.skills[k]?.startsWith('主公技'));
            $('detail').innerHTML =
                '<div class="hero-panel"><div class="portrait large-portrait" style="' +
                F.heroArt(h) +
                '"></div><p>' +
                esc(p.name) +
                ' · ' +
                esc(p.faction) +
                '<br>體力 ' +
                p.hp +
                ' / ' +
                p.max +
                '　手牌 ' +
                p.handCount +
                '</p></div>' +
                skillList(p.skills) +
                (restricted.length ? '<p>主公身分可發動 ' + restricted.join('、') + '。</p>' : '') +
                '<p>裝備　' +
                (Object.values(p.equip).map(S.cardLabel).join('、') || '無') +
                '<br>判定區　' +
                (p.judges.map((j) => j.name).join('、') || '無') +
                '</p>' +
                (p.field.length ? '<p>田　' + p.field.map(S.cardLabel).join('、') + '</p>' : '') +
                (p.scars.length ? '<p>不屈　' + p.scars.map(S.cardLabel).join('、') + '</p>' : '') +
                (p.stars ? '<p>星　' + p.stars + ' 枚</p>' : '') +
                Object.entries(p.marks)
                    .map(([k, n]) => '<span>' + esc(k) + ' ' + n + '　</span>')
                    .join('') +
                (this.view.canEmote && !this.running && p.i !== this.seat && p.alive
                    ? '<div class="roles"><button data-effect="rose">贈花</button><button data-effect="bottle">舉杯</button><button data-effect="firework">放爆竹</button><button data-effect="egg">投擲雞蛋</button></div>'
                    : '');
            this.open('detailDialog');
        }
        open(id) {
            document.querySelector('.table-menu')?.removeAttribute('open');
            const d = $(id);
            if (d.open) return;
            document.querySelector('dialog[open]')?.close();
            d.showModal();
            if (id === 'logDialog') this.botFlow();
            else clearTimeout(this.botTimer);
        }
        score() {
            const v = this.view;
            if (!v?.winner) return;
            $('scores').innerHTML =
                '<h3>' +
                v.winner +
                '陣營獲勝</h3>' +
                v.players
                    .map(
                        (p) =>
                            '<div class="score-row"><b>' +
                            esc(p.name) +
                            ' · ' +
                            p.hero +
                            '</b><span>' +
                            p.role +
                            '　' +
                            (p.alive ? '存活' : '陣亡') +
                            '</span></div>'
                    )
                    .join('');
            if ($('undoScoreBtn')) $('undoScoreBtn').hidden = this.online || !this.undoStack?.length;
            $('nextBtn').hidden = this.online && this.seat !== 0;
            this.open('scoreDialog');
        }
        setChapter(play = false) {
            const ch = F.chapters[Number($('chapter').value) || 0],
                v = $('reference');
            this.filmStop = ch[2];
            this.filmStart = ch[1];
            const stamp = (n) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');
            $('filmCaption').textContent = '《劉焉1k7》　' + stamp(ch[1]) + '–' + stamp(ch[2]) + ' · 原片八人局';
            $('replayFx').hidden =
                ![
                    'cutin',
                    'strike',
                    'rose',
                    'firework',
                    'bottle',
                    'egg',
                    'lightning',
                    'zone',
                    'judge',
                    'harvest',
                    'victory',
                    'card',
                    'chain',
                    'deal'
                ].includes(ch[3]) && typeof ch[3] !== 'number';
            v.muted = !this.sound;
            if (!v.getAttribute('src')) {
                v.preload = 'metadata';
                v.src = F.asset('reference.mp4');
                v.load();
            }
            const seek = () => {
                v.currentTime = ch[1];
                if (play) v.play().catch(() => {});
            };
            if (v.readyState >= 1) seek();
            else v.onloadedmetadata = seek;
        }
        async preview() {
            if (this.running || this.previewing) return;
            const ch = F.chapters[Number($('chapter').value) || 0],
                kind = ch[3];
            $('filmDialog').close();
            this.previewing = true;
            clearTimeout(this.botTimer);
            const pre = this.view.phase === '選將';
            let v = this.view,
                me = this.seat;
            if (pre) {
                const names = [
                    this.hero || '曹操',
                    ...D.generals
                        .filter((h) => h.name !== (this.hero || '曹操'))
                        .slice(4, 7)
                        .map((h) => h.name)
                ];
                v = {
                    ...v,
                    active: 0,
                    winner: '主忠',
                    players: names.map((hero, i) => {
                        const h = D.heroes[hero], role = D.roles[i];
                        const hp = S.startingHp(h, role, v.rulesVersion);
                        return { ...v.players[i], role, hero, hp, max: S.maximumHp(h, role, v.rulesVersion), faction: h.faction };
                    })
                };
                $('battle').hidden = false;
                $('draft').hidden = true;
                $('rivals').innerHTML = [3, 2, 1].map((i) => seatHtml(v.players[i], v, me, false)).join('');
                $('self').innerHTML = seatHtml(v.players[me], v, me, false);
                $('notice').textContent = ch[0];
                $('actions').replaceChildren();
                $('decision').textContent = '動畫對照 · ' + ch[0];
            }
            const other = (me + 1) % 4;
            let e = { kind, seat: me, target: other, text: ch[0], card: 1 };
            if (typeof kind === 'number') e = { kind: 'streak', count: kind };
            if (['rose', 'bottle', 'firework', 'egg'].includes(kind))
                e = { kind: 'emote', seat: me, effect: kind, target: other };
            if (kind === 'strike') e = { kind: 'damage', seat: other };
            if (kind === 'card') e = { kind: 'card', seat: me, targets: [other], card: 1, as: '殺' };
            if (kind === 'judge') e = { kind: 'judge', seat: other, card: 5, skill: '屯田' };
            if (kind === 'harvest') e = { kind, seat: me, text: '五穀豐登', cards: [10, 32, 78, 111] };
            if (kind === 'victory') e = { kind, text: (v.winner || '主忠') + '陣營獲勝' };
            if (kind === 'chain') {
                $('rivals')
                    .querySelector('.seat')
                    ?.append(Object.assign(document.createElement('span'), { className: 'linked' }));
                await wait(640);
            }
            const epoch = this.epoch;
            await this.fx.play(e, { ...v, winner: v.winner || '主忠' }, me, this.sound);
            if (epoch !== this.epoch || !this.previewing) return;
            this.previewing = false;
            if (pre) this.renderDraft();
            else this.renderBoard();
            this.open('filmDialog');
        }
        bind() {
            for (const pack of new Set(D.catalog.map((h) => h.pack))) $('catalogPack').add(new Option(pack, pack));
            $('catalogBtn').onclick = () => {
                this.renderCatalog();
                this.open('catalogDialog');
                $('catalogSearch').focus();
            };
            window.SanguoshaHeroSearch.onCommit($('catalogSearch'), (value) => {
                if (value === this.catalogQuery) return;
                this.catalogQuery = value;
                this.renderCatalog();
            });
            $('catalogPack').onchange = $('catalogPlayable').onchange = () => this.renderCatalog();
            $('catalogList').onclick = (e) => {
                const hero = e.target.closest('[data-pick-general]')?.dataset.pickGeneral;
                if (!hero || !this.view?.draft?.heroes.includes(hero)) return;
                this.hero = hero;
                this.pack = '全部';
                $('catalogDialog').close();
                this.renderDraft();
            };
            if (window.ResizeObserver) new ResizeObserver(() => this.fitHand()).observe($('hand'));
            $('rulesBtn').onclick = () => this.open('rulesDialog');
            if ($('undoBtn')) $('undoBtn').onclick = () => this.undo();
            if ($('undoScoreBtn')) $('undoScoreBtn').onclick = () => this.undo();
            $('newBtn').onclick = () => this.open('newDialog');
            $('restart').onclick = () => this.start();
            $('nextBtn').onclick = () => (this.online ? window.RoomTable.next() : this.start());
            $('confirmDraft').onclick = () => this.choose({ role: this.role, hero: this.hero });
            $('generals').onclick = (e) => {
                const b = e.target.closest('[data-hero]');
                if (!b || b.disabled) return;
                this.hero = b.dataset.hero;
                this.renderDraft();
            };
            $('roles').onclick = (e) => {
                const b = e.target.closest('[data-role]');
                if (!b || b.disabled) return;
                this.role = b.dataset.role;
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
                if (!b || this.running) return;
                const id = Number(b.dataset.card);
                const uses = this.view.options.filter((o) => o.card === id);
                if (
                    D.cards[id].name === '借刀殺人' &&
                    this.view.prompt?.startsWith('出牌階段') &&
                    uses.length === 1 &&
                    !uses[0].skill
                ) {
                    this.choose({ key: uses[0].key });
                } else if (uses.length) {
                    if (this.selected === id) {
                        const primary = this.primarySelectedOption();
                        const singleUse = !this.view.prompt?.startsWith('出牌階段') && uses.length === 1 ? uses[0] : null;
                        const commit =
                            primary && !primary.directTargets && !primary.key.includes('/雙張')
                                ? primary
                                : singleUse && !singleUse.key.includes('/雙張')
                                  ? singleUse
                                  : null;
                        if (commit) return this.choose({ key: commit.key });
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
                    $('detailTitle').textContent = S.cardLabel(id);
                    const reason = collateralBlock(this.view, this.seat, id);
                    $('detail').replaceChildren(
                        cardNode(id),
                        ...(reason
                            ? [
                                  Object.assign(document.createElement('p'), {
                                      textContent: reason,
                                      className: 'card-block-reason'
                                  })
                              ]
                            : []),
                        Object.assign(document.createElement('p'), {
                            textContent:
                                D.cards[id].type +
                                '牌 · ' +
                                (cardHelp[D.cards[id].name] || '裝備後在對應的裝備欄持續生效。')
                        })
                    );
                    this.open('detailDialog');
                }
            };
            const hitSeat = (e) => {
                const b = e.target.closest('[data-seat]');
                if (!b) return;
                const i = Number(b.dataset.seat),
                    key = String(i);
                const primary = !this.running ? this.primarySelectedOption() : null;
                if (!this.running && this.view.options.some((o) => o.key === key && o.target === i))
                    this.choose({ key });
                else if (primary?.directTargets?.includes(i))
                    this.chooseCardTarget(primary.key, key);
                else this.detail(i);
            };
            $('rivals').onclick = $('self').onclick = hitSeat;
            $('inspectBtn').onclick = () => this.detail(this.seat);
            $('choicePanel').onclick = (e) => {
                const b = e.target.closest('[data-choice]');
                if (b) this.choose({ key: b.dataset.choice });
            };
            $('actions').onclick = (e) => {
                const b = e.target.closest('button');
                if (!b) return;
                if (b.hasAttribute('data-score')) return this.score();
                if (b.hasAttribute('data-clear')) {
                    this.selected = null;
                    this.renderBoard();
                } else if (b.dataset.choice != null) this.choose({ key: b.dataset.choice });
            };
            $('detail').onclick = (e) => {
                const b = e.target.closest('[data-effect]');
                if (b) {
                    const target = this.detailSeat;
                    $('detailDialog').close();
                    this.choose({ effect: b.dataset.effect, target });
                }
            };
            $('logBtn').onclick = () => this.openHistory();
            $('actionGap').onchange = (e) => {
                const gap = Number(e.target.value);
                if (!actionGaps.includes(gap)) return;
                this.actionGap = gap;
                try {
                    localStorage.setItem('sanguosha-action-gap', String(gap));
                } catch {}
            };
            $('fxSource').onchange = (e) => {
                this.original = e.target.value === 'original';
                try {
                    localStorage.setItem('sanguosha-fx-source', e.target.value);
                } catch {}
            };
            $('fxSound').onchange = (e) => {
                this.sound = e.target.checked;
                try {
                    localStorage.setItem('sanguosha-fx-audio', this.sound ? 'on' : 'off');
                } catch {}
            };
            $('chapter').replaceChildren(...F.chapters.map((ch, i) => new Option(ch[0], i)));
            $('filmBtn').onclick = () => {
                this.open('filmDialog');
                this.setChapter();
            };
            $('chapter').onchange = () => this.setChapter(true);
            $('reference').ontimeupdate = () => {
                const v = $('reference');
                if (v.currentTime >= this.filmStop && !v.paused) v.pause();
            };
            $('reference').onplay = () => {
                const v = $('reference');
                if (v.currentTime >= this.filmStop - 0.02) v.currentTime = this.filmStart;
            };
            $('reference').onerror = () => {
                $('filmCaption').textContent = '伺服器未能讀取《劉焉1k7.mp4》。可預覽本機牌桌特效。';
            };
            $('replayFx').onclick = () => this.preview();
            for (const b of document.querySelectorAll('[data-close]'))
                b.onclick = () => b.closest('dialog').close();
            document.addEventListener(
                'close',
                (e) => {
                    if (e.target.id === 'filmDialog') $('reference').pause();
                    this.botFlow();
                },
                true
            );
        }
    }
    const cardHelp = {
        殺: '出牌階段限一次，對攻擊範圍內一人造成一點傷害。',
        火殺: '殺的傷害屬性為火焰。',
        雷殺: '殺的傷害屬性為雷電。',
        閃: '回應殺，或回應萬箭齊發。',
        桃: '回復一點體力，亦可救援瀕死角色。',
        酒: '本回合下一張殺傷害加一，或在自己瀕死時自救。',
        無懈可擊: '取消錦囊對一名目標的效果，也可反制無懈可擊。',
        兵糧寸斷: '判定不是梅花則跳過摸牌階段。',
        樂不思蜀: '判定不是紅桃則跳過出牌階段。',
        閃電: '判定為黑桃二至九時受到三點雷電傷害，其餘傳給下家。',
        無中生有: '摸兩張牌。',
        順手牽羊: '取距離一的角色區域內一張牌。',
        過河拆橋: '棄一名其他角色區域內一張牌。',
        決鬥: '輪流出殺，先不出者受一點傷害。',
        火攻: '目標展示一張手牌，可棄同花色手牌造成一點火焰傷害。',
        桃園結義: '所有角色各回復一點體力。',
        五穀豐登: '依序從翻開的牌中各取一張。',
        萬箭齊發: '其他角色須出閃，否則受一點傷害。',
        南蠻入侵: '其他角色須出殺，否則受一點傷害。',
        借刀殺人:
            '先選一名已裝備武器的其他角色，再選其攻擊範圍內的一人，可以選你自己。持武器者須對該角色使用殺，否則將武器交到你的手牌。',
        鐵索連環:
            '出牌階段可指定一至兩人，各自橫置或重置。也可直接點「重鑄（摸一張牌）」，將這張牌置入棄牌堆後摸一張。'
    };
    window.game = new Table();
})();
