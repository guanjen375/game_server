/* The table owns UI choices. Only Splendor.play commits an action to the game. */
(() => {
    'use strict';
    const S = window.Splendor;
    const $ = id => document.getElementById(id);
    const gemNames = ['白鑽', '藍寶石', '祖母綠', '紅寶石', '縞瑪瑙', '黃金'];
    const short = ['白', '藍', '綠', '紅', '黑', '金'];
    const merchants = ['您', '青石商會', '赤銅商會', '墨玉商會'];
    const sites = [
        ['白崖石場', '潮汐岩洞', '翠河礦場', '紅谷梯田', '黑嶺礦場'],
        ['晶石作坊', '藍窯工坊', '綠渠商行', '赤銅鑄坊', '烏木工坊'],
        ['白庭宮苑', '青港船塢', '翡翠花廳', '赭石拱市', '暮色會館']
    ];
    const patrons = ['銀冠夫人', '海港伯爵', '翠庭侯爵', '赤岩公爵', '霧嶺夫人', '白橋侯爵', '長河伯爵', '松庭夫人', '石城公爵', '藍灣侯爵'];
    const tiers = ['I', 'II', 'III'];
    const cardName = id => sites[S.cards[id].tier - 1][S.cards[id].color];
    const facet = c => `<i class="facet g${c}" aria-hidden="true"></i>`;
    const artStyle = c => `--art-x:${c.color * 25}%;--art-y:${(c.tier - 1) * 50}%`;
    const counters = list => list.map((n, c) => n ? `<span class="counter" title="${gemNames[c]} ${n}" aria-label="${gemNames[c]} ${n}">${facet(c)}${n}</span>` : '').join('');
    const costWords = list => list.map((n, c) => n ? gemNames[c] + n : '').filter(Boolean).join('、') || '0 枚';

    function marketCard(id, cell, canBuy, hint) {
        const c = S.cards[id];
        return `<button type="button" class="dev-card${canBuy ? ' affordable' : ''}${hint ? ' is-hint' : ''}" data-card="${id}" data-game-choice="true" data-key-cell="${cell}" aria-label="${cardName(id)}，${c.points} 聲望，永久${gemNames[c.color]}折扣，價格${costWords(c.cost)}${canBuy ? '，可以購買' : ''}">
            <span class="art card-scene" style="${artStyle(c)}">${c.points ? `<span class="prestige">★ ${c.points}</span>` : ''}
            <span class="bonus">${facet(c.color)}${short[c.color]}</span><span class="card-name">${cardName(id)}</span></span>
            <span class="prices">${counters(c.cost)}${canBuy ? '<span class="buy-mark" title="可以購買" aria-hidden="true">✓</span>' : ''}</span></button>`;
    }
    function nobleTile(id, choice, hint) {
        return `<button type="button" class="noble-tile${hint ? ' is-hint' : ''}" data-${choice ? 'visit' : 'noble'}="${id}" aria-label="${choice ? '邀請' : '查看'}${patrons[id]}，要求${costWords(S.nobles[id].need)}折扣">
            <span class="seal" aria-hidden="true">${patrons[id][0]}</span><strong>${patrons[id]}</strong>
            <span class="prices">${counters(S.nobles[id].need)}</span></button>`;
    }
    function ledger(p) {
        return `<div class="ledger" aria-label="持有的寶石與永久折扣"><span></span>
            ${gemNames.map((name, c) => `<span class="gem-label" title="${name}">${facet(c)}${short[c]}</span>`).join('')}
            <span class="row-label">寶石</span>${p.tokens.map(n => `<b>${n}</b>`).join('')}
            <span class="row-label">折扣</span>${p.bonuses.map(n => `<b>${n}</b>`).join('')}<span>–</span></div>`;
    }
    function describe(a) {
        let text;
        switch (a.type) {
        case 'take': text = '拿取' + a.colors.map(c => short[c]).join('、'); break;
        case 'reserve': text = '預留' + cardName(a.card); break;
        case 'blind': text = '從第 ' + tiers[a.tier] + ' 階盲抽預留'; break;
        case 'buy': text = '購買' + cardName(a.card) + '（' + S.cards[a.card].points + ' 聲望）'; break;
        case 'discard': text = '退回一枚' + gemNames[a.color]; break;
        case 'noble': text = '迎接' + patrons[a.noble]; break;
        default: text = '略過回合';
        }
        if (a.gold) text += '，領取黃金';
        if (a.visit !== undefined) text += '，' + patrons[a.visit] + '來訪';
        return text;
    }

    class SplendorTable {
        constructor() {
            this.policy = null;
            this.timer = null;
            this.mySeat = 0;
            this.online = !!(window.RoomTable || window.RoomMarket);
            this.bind();
            if (window.RoomTable) {
                $('newBtn').hidden = true;
                window.RoomTable.mount(this);
            } else if (this.online) {
                const room = window.parent.roomMarket;
                if (!room) { location.replace('/splendor'); return; }
                $('newBtn').hidden = true;
                room.connect((view, seat, seats) => this.syncRoom(view, seat, seats));
            } else this.start(window.RoomSoloSeats || 4);
        }

        syncRoom(view, seat, seats, showResult = open => open()) {
            this.mySeat = seat;
            this.roomSeats = seats;
            seats.forEach((kind, i) => {
                merchants[i] = (kind === 'bot' ? 'BOT ' : '玩家 ') + (i + 1) + (i === seat ? '（您）' : '');
            });
            const s = view.market;
            const fresh = !this.state || this.roomRound !== view.round;
            const ended = view.over && (fresh || this.state.phase !== 'over');
            const acted = !fresh && s.log.slice(this.state.log.length).some(a => a.seat === seat);
            this.roomRound = view.round;
            this.state = {...s, decks: s.deckSizes.map(n => new Array(n))};
            this.picked = [];
            this.advice = null;
            $('coach').textContent = '';
            const dialog = document.querySelector('dialog[open]');
            if (fresh) this.pendingDialog = null;
            if (fresh || (acted && ['cardDialog', 'nobleDialog'].includes(dialog?.id))) dialog?.close();
            this.render();
            if (dialog?.open) {
                switch (dialog.id) {
                case 'cardDialog': this.inspectCard(this.inspected, this.deck); break;
                case 'seatDialog': this.showSeat(this.inspectedSeat); break;
                case 'nobleDialog': this.showNoble(this.inspectedNoble); break;
                case 'recordDialog': this.records(); break;
                case 'scoreDialog': this.score(); break;
                }
            }
            if (ended) showResult(() => {
                if (!$('scoreDialog').open) {
                    this.pendingDialog = 'score';
                    this.showPendingDialog();
                }
            });
            else if (this.isHuman && s.phase === 'noble' && !$('nobleDialog').open) {
                this.pendingDialog = 'noble';
                this.showPendingDialog();
            }
        }

        showPendingDialog() {
            if (!this.pendingDialog || document.querySelector('dialog[open]')) return;
            const pending = this.pendingDialog;
            this.pendingDialog = null;
            if (pending === 'score' && this.state.phase === 'over') this.score();
            if (pending === 'noble' && this.isHuman && this.state.phase === 'noble') this.showNoble();
        }

        bind() {
            $('rulesBtn').onclick = () => this.open('rulesDialog');
            $('recordBtn').onclick = $('lastMove').onclick = () => this.records();
            $('scoreBtn').onclick = () => this.score();
            $('newBtn').onclick = $('nextGame').onclick = () => {
                if (this.online) return (window.RoomTable || window.parent.roomMarket).next();
                $('playerCount').value = this.state.players.length;
                this.open('setupDialog');
            };
            $('startBtn').onclick = () => this.start(Number($('playerCount').value));
            $('hintBtn').onclick = () => this.hint();
            $('undoBtn').onclick = $('undoScoreBtn').onclick = () => this.undo();
            $('bank').onclick = event => {
                const button = event.target.closest('[data-gem]');
                if (button) this.pickGem(Number(button.dataset.gem));
            };
            $('clearBtn').onclick = () => { this.picked = []; this.renderBank(); };
            $('takeBtn').onclick = () => {
                const take = this.selectedTake();
                if (take) this.humanMove(take.index);
            };
            $('passBtn').onclick = () => this.humanMove(76);
            for (const host of [$('market'), $('reserved')]) host.onclick = event => {
                const button = event.target.closest('button');
                if (!button) return;
                if (button.dataset.card !== undefined) this.inspectCard(Number(button.dataset.card));
                if (button.dataset.deck !== undefined) this.inspectCard(null, Number(button.dataset.deck));
            };
            $('buyBtn').onclick = () => this.humanMove(this.buy?.index, this.payment);
            $('reserveBtn').onclick = () => this.humanMove(this.reserve?.index);
            $('cardDetail').onclick = event => {
                const button = event.target.closest('[data-pay]');
                if (!button) return;
                const c = Number(button.dataset.pay), d = Number(button.dataset.change);
                const next = this.payment.slice();
                next[c] += d;
                next[S.GOLD] -= d;
                const p = this.state.players[this.mySeat];
                if (next[c] < 0 || next[c] > p.tokens[c] || next[c] > S.quote(p, this.inspected).cost[c] ||
                    next[S.GOLD] < 0 || next[S.GOLD] > p.tokens[S.GOLD]) return;
                this.payment = next;
                this.cardDetail(true);
                $('cardDetail').querySelector(`[data-pay="${c}"][data-change="${d}"]:enabled`)?.focus({preventScroll: true});
            };
            const nobleClick = event => {
                const button = event.target.closest('button');
                if (!button) return;
                if (button.dataset.visit !== undefined) this.humanMove(66 + Number(button.dataset.visit));
                else if (button.dataset.noble !== undefined) this.showNoble(Number(button.dataset.noble));
            };
            $('nobles').onclick = $('nobleDetail').onclick = nobleClick;
            $('seats').onclick = event => {
                const button = event.target.closest('[data-seat]');
                if (button) this.showSeat(Number(button.dataset.seat));
            };
            for (const button of document.querySelectorAll('[data-close]')) button.onclick = () => button.closest('dialog').close();
            for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('close', () => {
                if (this.online) this.showPendingDialog();
                else this.flow();
            });
            document.addEventListener('keydown', event => {
                if (event.key.toLowerCase() === 'h' && !event.altKey && !event.ctrlKey && !event.metaKey &&
                    !event.repeat && !document.querySelector('dialog[open], .table-menu[open]')) this.hint();
            });
        }

        start(count, seed) {
            clearTimeout(this.timer);
            document.querySelector('dialog[open]')?.close();
            if (this.state) window.GameRecorder?.end();
            this.state = S.createGame(count, seed);
            this.undoStack = [];
            this.picked = [];
            this.advice = null;
            this.announced = false;
            $('coach').textContent = '';
            if (count === 2 && !this.policy) window.SplendorPolicy.load().then(policy => { this.policy = policy; });
            window.GameRecorder?.begin(() => this.getRecord());
            this.render();
            this.flow();
        }

        open(id) {
            clearTimeout(this.timer);
            const previous = document.querySelector('dialog[open]');
            if (previous === $(id)) return;
            previous?.close();
            $(id).showModal();
        }
        get isHuman() { return this.state.phase !== 'over' && S.seat(this.state) === this.mySeat; }

        flow() {
            if (this.online) return;
            clearTimeout(this.timer);
            const state = this.state;
            if (!state || document.querySelector('dialog[open]') || state.phase === 'over' || this.isHuman) return;
            this.timer = setTimeout(() => {
                if (state !== this.state || this.isHuman || document.querySelector('dialog[open]')) return;
                const trained = state.players.length === 2 && this.policy;
                const move = trained ? trained(state) : S.chooseMove(state);
                if (move) this.commit(move.index, undefined, trained ? 'domdomegg/splendor' : null);
            }, 580);
        }

        humanMove(index, pay) {
            if (!this.isHuman) return;
            if (window.RoomTable) window.RoomTable.move({index, payment: pay, hint: !!this.advice});
            else if (this.online) window.parent.roomMarket.move(index, pay, !!this.advice);
            else {
                const snap = structuredClone(this.state);
                if (this.commit(index, pay)) this.undoStack.push(snap);
            }
        }
        undo() {
            if (this.online || !this.undoStack?.length) return;
            clearTimeout(this.timer);
            const wasOver = this.announced || this.state?.phase === 'over';
            document.querySelector('dialog[open]')?.close();
            this.state = this.undoStack.pop();
            this.picked = [];
            this.advice = null;
            this.announced = false;
            if (wasOver) window.GameRecorder?.reopen?.();
            this.render();
            $('coach').textContent = wasOver ? '已撤銷結算並悔步，回到上一步操作之前。' : '已悔步，回到上一步操作之前。';
            if (this.isHuman && this.state.phase === 'noble') this.showNoble();
        }
        commit(index, pay, bot) {
            if (!S.play(this.state, index, pay)) return false;
            const entry = this.state.log.at(-1);
            if (this.advice && entry.seat === 0) entry.hint = true;
            if (bot) entry.bot = bot;
            document.querySelector('dialog[open]')?.close();
            this.picked = [];
            this.advice = null;
            $('coach').textContent = '';
            this.render();
            if (this.state.phase === 'over' && !this.announced) {
                this.announced = true;
                window.GameRecorder?.end();
                this.score();
            } else if (this.isHuman && this.state.phase === 'noble') this.showNoble();
            else this.flow();
            return true;
        }

        render() {
            const s = this.state, ended = s.phase === 'over', count = s.players.length;
            this.legal = this.online && !this.isHuman ? [] : S.legalActions(s);
            const round = ended ? s.turn / count : Math.floor(s.turn / count) + 1;
            $('roundInfo').textContent = `第 ${round} 輪 · ${count} 人桌${s.finalRound && !ended ? ' · 最後一輪' : ''}`;
            $('turnText').textContent = ended ? '本局結束' : this.isHuman
                ? ({play: '輪到您', discard: '請退回寶石', noble: '請選一位貴族'}[s.phase]) : merchants[S.seat(s)] + '行動中';
            $('hintBtn').disabled = !this.isHuman;
            $('undoBtn').disabled = this.online || !this.undoStack?.length;
            this.renderMarket();
            this.renderBank();
            const p = s.players[this.mySeat];
            $('myScore').textContent = '★ ' + p.points + ' 聲望';
            $('wallet').innerHTML = ledger(p);
            $('reserveCount').textContent = p.reserved.length + ' / 3';
            $('reserved').innerHTML = p.reserved.map(({id}) => `<button type="button" class="reserved-card${this.advice?.card === id ? ' is-hint' : ''}" data-card="${id}" aria-label="${cardName(id)}，${S.cards[id].points} 聲望，價格${costWords(S.cards[id].cost)}">${facet(S.cards[id].color)}${cardName(id)} · ★ ${S.cards[id].points}</button>`).join('') || '<small class="help">尚無預留牌</small>';
            const recent = [];
            if (this.online) {
                for (const action of s.log) {
                    if (recent[action.seat]?.turn !== action.turn) recent[action.seat] = {turn: action.turn, moves: []};
                    recent[action.seat].moves.push(describe(action));
                }
            }
            $('seats').innerHTML = s.players.map((player, i) => {
                const role = i === 0 ? '先手' : this.online ? (this.roomSeats[i] === 'bot' ? 'BOT' : '玩家') : 'BOT ' + i;
                const action = recent[i] ? ' · ' + recent[i].moves.join('、') : '';
                return `<button type="button" class="seat-line${!ended && S.seat(s) === i ? ' active' : ''}" data-seat="${i}">
                    <strong>${merchants[i]}</strong><small>${role} · ${player.owned.length} 張發展${action}</small><b>★ ${player.points}</b></button>`;
            }).join('');
            const last = s.log.at(-1);
            $('lastMove').textContent = last ? merchants[last.seat] + ' · ' + describe(last) + ' ›' : '尚無行動紀錄';
        }
        renderMarket() {
            const s = this.state, hint = this.advice;
            const buyable = new Set(this.isHuman ? this.legal.filter(a => a.type === 'buy').map(a => a.card) : []);
            $('marketHelp').textContent = buyable.size ? '✓ 可購買 · 點牌查看價格' : '點牌查看價格或預留';
            const choices = this.isHuman && s.phase === 'noble' ? this.legal.map(a => a.noble) : [];
            $('nobles').style.setProperty('--nobles', Math.max(1, s.nobles.length));
            $('nobles').innerHTML = s.nobles.map(id => nobleTile(id, choices.includes(id), hint?.noble === id)).join('') || '<small class="help">所有貴族都已來訪。</small>';
            $('market').innerHTML = [2, 1, 0].map(t => {
                const blind = this.isHuman && this.legal.some(a => a.type === 'blind' && a.tier === t);
                const cell = (2 - t) * 5;
                return `<div class="tier-row tier-${t + 1}"><button type="button" class="deck${hint?.type === 'blind' && hint.tier === t ? ' is-hint' : ''}" data-deck="${t}" data-key-cell="${cell}" data-game-choice="${blind}" ${blind ? '' : 'disabled'} aria-label="第 ${tiers[t]} 階牌堆，剩 ${s.decks[t].length} 張，盲抽預留"><b>${tiers[t]}</b><em>牌堆</em><small>餘 ${s.decks[t].length}</small></button>
                    ${s.market[t].map((id, i) => id === null ? '<span class="empty-slot">售罄</span>' : marketCard(id, cell + i + 1, buyable.has(id), hint?.card === id)).join('')}</div>`;
            }).join('');
        }

        selectedTake() {
            const wanted = this.picked.slice().sort().join(',');
            return this.legal.find(a => a.type === 'take' && a.colors.join(',') === wanted);
        }
        pickGem(c) {
            if (!this.isHuman) return;
            if (this.state.phase === 'discard') return this.humanMove(60 + c);
            if (this.state.phase !== 'play' || c === S.GOLD || !this.state.bank[c]) return;
            if (this.picked.includes(c)) {
                if (this.picked.length === 1 && this.state.bank[c] >= 4) this.picked.push(c);
                else this.picked = this.picked.filter(g => g !== c);
            } else if (new Set(this.picked).size === 1 && this.picked.length === 2) this.picked = [c];
            else if (this.picked.length < 3) this.picked.push(c);
            this.renderBank();
        }
        renderBank() {
            const s = this.state, p = s.players[this.mySeat], discard = this.isHuman && s.phase === 'discard';
            const canTake = this.isHuman && s.phase === 'play';
            const focus = $('bank').contains(document.activeElement) ? document.activeElement.dataset.gem : undefined;
            $('bankTitle').textContent = discard ? '退回寶石' : '寶石供應';
            $('bankLabel').textContent = discard ? '持有 ' + S.sum(p.tokens) + ' / 10' : '餘 ' + S.sum(s.bank) + ' 枚';
            const distinctCount = Math.min(3, s.bank.slice(0, 5).filter(Boolean).length);
            $('bankHelp').textContent = discard ? `請從手上退回 ${S.sum(p.tokens) - 10} 枚，點一下退一枚。`
                : canTake ? (distinctCount ? `選 ${distinctCount} 色各一枚，或連點供應達四枚的同色拿兩枚。` : '寶石供應已空，可以查看購買或預留的牌。')
                : s.phase === 'over' ? '本局已結算。' : this.isHuman ? '選一位符合折扣條件的貴族。' : '其他商會行動中，您仍可查看牌面。';
            const pool = discard ? p.tokens : s.bank;
            $('bank').innerHTML = pool.map((n, c) => {
                const selected = this.picked.filter(g => g === c).length;
                const enabled = n > 0 && (discard || (canTake && c !== S.GOLD));
                const hint = discard && this.advice?.color === c;
                return `<button type="button" class="gem-button g${c}${hint ? ' is-hint' : ''}" data-gem="${c}" ${enabled ? '' : 'disabled'}
                    aria-label="${discard ? '退回' : '選取'}${gemNames[c]}，${n} 枚${selected ? '，已選 ' + selected + ' 枚' : ''}" aria-pressed="${Boolean(selected)}" ${selected ? `data-n="+${selected}"` : ''}>
                    <span class="coin">${facet(c)}</span><small>${short[c]} ${n}</small></button>`;
            }).join('');
            if (focus !== undefined) $('bank').querySelector(`[data-gem="${focus}"]:enabled`)?.focus({preventScroll: true});
            $('takeActions').hidden = !canTake || !distinctCount;
            $('takeBtn').disabled = !this.selectedTake();
            $('clearBtn').disabled = !this.picked.length;
            $('passBtn').hidden = !(canTake && this.legal.some(a => a.type === 'pass'));
        }

        inspectCard(id, deck) {
            this.inspected = id;
            this.deck = deck;
            this.buy = this.isHuman && this.legal.find(a => a.type === 'buy' && a.card === id);
            this.reserve = this.isHuman && this.legal.find(a => id === null ? a.type === 'blind' && a.tier === deck : a.type === 'reserve' && a.card === id);
            this.payment = id === null ? null : S.quote(this.state.players[this.mySeat], id).pay;
            this.cardDetail(false);
            this.open('cardDialog');
        }
        cardDetail(editing) {
            const p = this.state.players[this.mySeat], id = this.inspected;
            const gold = this.state.bank[S.GOLD] > 0;
            $('reserveBtn').hidden = !this.reserve;
            $('reserveBtn').textContent = (id === null ? '盲抽預留' : '預留') + (gold ? '並領黃金' : '（黃金已空）');
            $('buyBtn').hidden = id === null;
            $('buyBtn').disabled = !this.buy;
            if (id === null) {
                $('cardTitle').textContent = '第 ' + tiers[this.deck] + ' 階牌堆';
                $('cardDetail').innerHTML = `<p class="detail-copy">從剩餘 ${this.state.decks[this.deck].length} 張牌的頂端取一張，放入您的預留手牌。</p>`;
                return;
            }
            const card = S.cards[id], bill = S.quote(p, id);
            $('cardTitle').textContent = cardName(id) + ' · 第 ' + tiers[card.tier - 1] + ' 階';
            const changes = S.colors.filter(c => this.buy && p.tokens[S.GOLD] && bill.cost[c] && p.tokens[c]);
            let html = `<div class="detail-art art" style="${artStyle(card)}"></div>
                <div class="bill-line"><small>購入獲得</small><strong>★ ${card.points} 聲望</strong><span class="counter">${facet(card.color)}${gemNames[card.color]}折扣 +1</span></div>
                <div class="bill-line"><small>原價</small><span class="prices">${counters(card.cost)}</span></div>
                <div class="bill-line"><small>折扣後</small><span class="prices">${counters(bill.cost) || '免費'}</span></div>`;
            if (bill.missing) html += `<p class="help">用上手中黃金後，還缺 ${bill.missing} 枚寶石。</p>`;
            else html += `<div class="bill-line"><small>實際付款</small><strong class="prices" id="payTotal">${counters(this.payment) || '免費'}</strong></div>`;
            if (changes.length) {
                html += `<details ${editing ? 'open' : ''}><summary>調整黃金代付</summary>${changes.map(c => `<div class="payment-row"><span>${facet(c)} ${gemNames[c]}支付 ${this.payment[c]} 枚</span><span class="payment-controls">
                    <button type="button" data-pay="${c}" data-change="-1" ${this.payment[c] && this.payment[S.GOLD] < p.tokens[S.GOLD] ? '' : 'disabled'}>改用黃金</button>
                    <button type="button" data-pay="${c}" data-change="1" ${this.payment[S.GOLD] && this.payment[c] < Math.min(p.tokens[c], bill.cost[c]) ? '' : 'disabled'}>改用寶石</button></span></div>`).join('')}</details>`;
            }
            if (p.reserved.length === 3 && !p.reserved.some(r => r.id === id)) html += '<p class="help">預留手牌已滿三張。</p>';
            if (!this.state.market.some(row => row.includes(id)) && !p.reserved.some(r => r.id === id)) {
                html += '<p class="help">這張牌已離開市場。</p>';
            }
            $('cardDetail').innerHTML = html;
        }

        showNoble(id) {
            this.inspectedNoble = id;
            if (this.isHuman && this.state.phase === 'noble') {
                $('nobleDetail').innerHTML = '<p class="detail-copy">您的永久折扣符合多位貴族的要求，請選一位來訪。</p><div class="choice-list">'
                    + this.legal.map(a => nobleTile(a.noble, true, this.advice?.noble === a.noble)).join('') + '</div>';
            } else {
                const p = this.state.players[this.mySeat], n = S.nobles[id];
                const need = n.need.map((k, c) => Math.max(0, k - p.bonuses[c]));
                $('nobleDetail').innerHTML = `<h3>${patrons[id]} · 3 聲望</h3><div class="bill-line"><small>折扣要求</small><span class="prices">${counters(n.need)}</span></div>
                    <div class="bill-line"><small>您還需要</small><span class="prices">${counters(need) || '已達成'}</span></div>`;
            }
            this.open('nobleDialog');
        }
        showSeat(seat) {
            this.inspectedSeat = seat;
            const p = this.state.players[seat];
            $('seatTitle').textContent = merchants[seat] + '的資產';
            const names = p.reserved.map(r => seat === this.mySeat || !r.blind ? cardName(r.id) : '盲抽牌').join('、');
            $('seatDetail').innerHTML = `<div class="score">★ ${p.points} 聲望</div>${ledger(p)}
                <h3>已購發展牌 · ${p.owned.length} 張</h3><p class="help">${p.owned.map(cardName).join('、') || '尚無發展牌'}</p>
                <h3>預留手牌 · ${p.reserved.length} 張</h3><p class="help">${names || '尚無預留牌'}</p>
                <h3>來訪貴族</h3><p class="help">${p.nobles.map(id => patrons[id]).join('、') || '尚無貴族來訪'}</p>`;
            this.open('seatDialog');
        }
        hint() {
            if (!this.isHuman) return;
            const a = S.chooseMove(this.state);
            this.advice = a;
            const notes = {take: '已選好顏色，您可以調整後確認。', buy: '這張牌已付得起，購買後能增加永久折扣。', reserve: '先保留目標牌，若有黃金也能補足往後的付款。',
                discard: '優先留下能支付市場目標牌的顏色。', noble: '這位貴族可為您增加 3 聲望。', blind: '可從同階牌堆頂端預留一張。', pass: '目前沒有其他合法行動。'};
            this.picked = a.type === 'take' ? a.colors.slice() : [];
            this.render();
            $('coach').textContent = '教練建議　' + describe(a) + '。' + notes[a.type];
        }
        records() {
            const s = this.state;
            $('recordList').innerHTML = [...s.log].reverse().map(a => `<div class="log-line"><small>第 ${Math.floor(a.turn / s.players.length) + 1} 輪</small>
                <span><b>${merchants[a.seat]}</b>　${describe(a)}${a.payment ? '，支付' + costWords(a.payment) : ''}</span></div>`).join('') || '<p class="help">尚無行動紀錄。</p>';
            this.open('recordDialog');
        }
        score() {
            const s = this.state, over = s.phase === 'over';
            $('scoreTitle').textContent = over ? '本局結算' : '計分板';
            const winners = S.winners(s);
            $('scores').innerHTML = (over ? `<p class="winner-text">${winners.map(i => merchants[i]).join('、')}${winners.length > 1 ? '並列獲勝' : '獲勝'}</p>` : '')
                + s.players.map((p, i) => `<div class="score-line"><strong>${merchants[i]}</strong>${p.owned.length} 張發展 · ${p.nobles.length} 位貴族 <b>★ ${p.points}</b></div>`).join('')
                + '<p class="help">同聲望時，比較誰用較少發展牌達成。</p>';
            $('undoScoreBtn').hidden = !over || this.online || !this.undoStack?.length;
            $('nextGame').hidden = !over || (this.online && this.mySeat !== 0);
            this.open('scoreDialog');
        }
        getRecord() {
            const s = this.state;
            if (!s.log.length) return null;
            const finished = s.phase === 'over';
            return {
                finished, seed: s.seed, players: s.players.map((p, i) => ({name: merchants[i], ai: i !== 0})),
                actions: s.log.slice(), result: finished ? {turns: s.turn, points: s.players.map(p => p.points),
                    owned: s.players.map(p => p.owned.slice()), nobles: s.players.map(p => p.nobles.slice()), winners: S.winners(s)} : null
            };
        }
    }
    window.game = new SplendorTable();
})();
