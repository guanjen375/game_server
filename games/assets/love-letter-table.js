(() => {
    'use strict';
    const {Match, botMove, cards, ranks, goal, title, handIntel, remainingCounts} = window.MoonLetters;
    const $ = id => document.getElementById(id);
    const solo = Array.from({length: 4}, (_, i) => ({name: i ? 'BOT ' + (i + 1) : '玩家 1', ai: !!i}));
    const name = (v, i) => i === v.seat ? '你' : v.players[i].name;
    const turn = n => String(n).padStart(2, '0');
    function el(tag, text, cls) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (cls) node.className = cls;
        return node;
    }
    function button(label, style, action) {
        const b = el('button', label, style);
        b.type = 'button';
        b.onclick = action;
        return b;
    }
    function portrait(id, cls = 'portrait') {
        const art = el('span', null, cls);
        art.style.setProperty('--x', ((id - 1) % 4 * 100 / 3) + '%');
        art.style.setProperty('--y', Math.floor((id - 1) / 4) * 100 + '%');
        return art;
    }
    function eventText(e, v, index) {
        const a = name(v, e.seat), b = e.target == null ? '' : name(v, e.target);
        const role = cards[e.card];
        let text = a + ' 打出' + role.name;
        if (role.target && !b) return text + '，無人可指定，略過效果。';
        switch (e.card) {
        case 1:
            text += '，猜 ' + b + ' 拿著' + cards[e.guess].name;
            text += e.out == null ? '。猜錯了，' + b + ' 當時沒有' + cards[e.guess].name + '，看到了 ' + a + ' 的留牌' : '，猜中了';
            break;
        case 2: text += '，私下查看 ' + b + ' 的手牌'; break;
        case 3: {
            const next = v.events.findIndex((x, i) => i > index && x.seat === e.seat);
            text += '，受到保護，直到自己下回合開始';
            if (next >= 0 || (!v.over && v.actor === e.seat))
                text += '。第 ' + (next >= 0 ? next + 1 : v.turnNo + 1) + ' 手開始時保護解除';
            break;
        }
        case 4: text += '，與 ' + b + ' 比劍' + (e.out == null ? '。同點，兩人都留下' : ''); break;
        case 5: text += '，與 ' + b + ' 交換手牌'; break;
        case 6:
            text += '，猜 ' + b + ' 的手牌是' + (e.guess ? '單數' : '雙數');
            text += e.out === e.seat ? '，猜錯了' : '，猜中了';
            break;
        case 7:
            text += '，指定' + (e.target === e.seat ? '自己' : ' ' + b) + ' 棄掉 ' + title(e.discarded ?? e.revealed);
            if (e.discarded) text += e.before === 1 ? '，用預留牌補抽' : ' 並補抽一張';
            else text += '，無法補抽';
            break;
        }
        if (e.out != null) {
            text += '。' + name(v, e.out) + ' 出局';
            if (e.card !== 7) text += '，亮出 ' + title(e.revealed);
        }
        return text + '。';
    }

    function duelText(a, first, b, second) {
        const diff = first - second;
        const result = diff ? (diff > 0 ? '高' : '低') + ' ' + Math.abs(diff) + ' 點' : '同點';
        return a + ' 的 ' + title(first) + (diff ? ' 比 ' : ' 與 ') + b + ' 的 ' + title(second) + ' ' + result + '。';
    }

    function noteText(n, v) {
        const e = v.events[n.turn - 1];
        switch (e.card) {
        case 1: return '你看到 ' + name(v, n.who) + ' 留著 ' + title(n.rank) + '。';
        case 2: return name(v, n.who) + ' 當時拿著 ' + title(n.rank) + '。';
        case 4: return duelText('你', n.mine, name(v, n.who), n.rank);
        case 5: return '你交出 ' + title(n.rank) + '，從 ' + name(v, n.who) + ' 收到 ' + title(n.received) + '。';
        case 7: return '你補抽到 ' + title(n.received) + '。';
        }
    }

    // Only settled hands have a review. "Kept" is the hand after any swap,
    // replacement or elimination, not simply the card that was not played.
    function reviewDetail(e, s, v) {
        const a = name(v, e.seat), b = e.target == null ? '' : name(v, e.target);
        const otherCard = e.card === s.hand ? s.draw : s.hand;
        if (!b) return '';
        switch (e.card) {
        case 1: return e.out == null ? b + ' 手上是 ' + title(s.other) + '，看見 ' + a + ' 留下 ' + title(otherCard) + '。' : '';
        case 2: return a + ' 看到 ' + b + ' 持有 ' + title(s.other) + '。';
        case 4: return duelText(a, otherCard, b, s.other);
        case 5: return a + ' 交出 ' + title(otherCard) + '，' + b + ' 交出 ' + title(s.other) + '。';
        case 6: return b + ' 的手牌是 ' + title(s.other) + '。';
        case 7: return e.discarded ? b + ' 補抽到 ' + title(e.target === e.seat ? s.kept : s.otherKept) + '。' : '';
        default: return '';
        }
    }

    function historyLine(v, index, mode) {
        const e = v.events[index], n = index + 1;
        const note = v.notes.find(x => x.turn === n);
        const step = mode === 'review' ? v.review[index] : null;
        const line = el('li', null, 'entry');
        line.dataset.turn = n;
        const seq = el('span', turn(n), 'seq');
        seq.setAttribute('aria-label', '第 ' + n + ' 手');
        const content = el('div', null, 'entry-content');
        const head = el('div', null, 'entry-head');
        const role = el('strong', name(v, e.seat) + ' · ' + title(e.card), 'role');
        role.prepend(portrait(e.card));
        const deck = el('span', '牌庫 ' + e.before + ' → ' + e.after, 'remaining');
        deck.title = '本手抽牌前到效果結算後的張數';
        deck.dataset.left = e.after;
        head.append(role, deck);
        content.append(head);
        if (step) {
            const path = el('div', null, 'card-path');
            for (const [label, rank] of [['原有', step.hand], ['抽到', step.draw], ['打出', e.card], ['留下', step.kept]]) {
                const item = el('span');
                item.append(el('small', label), rank == null ? '出局' : title(rank));
                path.append(item);
            }
            content.append(path);
        }
        content.append(el('p', eventText(e, v, index)));
        const detail = step ? reviewDetail(e, step, v) : note && noteText(note, v);
        if (detail) {
            const message = el('p', detail, step ? 'revealed' : 'private');
            if (!step) message.prepend(el('strong', '私人'));
            content.append(message);
        }
        if (v.over && n === v.turnNo)
            content.append(el('p', (v.result.reason === 'survivor' ? '只剩一人在場' : '牌庫抽完，比較留牌') +
                '，' + name(v, v.result.winner) + ' 勝出。', 'conclusion'));
        line.append(seq, content);
        return line;
    }

    function discardPile(v, seat, total = false) {
        const pile = el('span', null, 'played');
        const add = (rank, forced) => {
            const chip = el('span', rank, forced ? 'discard forced' : 'discard');
            chip.title = (forced ? '被迫棄掉 ' : '打出 ') + title(rank);
            chip.setAttribute('aria-label', chip.title);
            pile.append(chip);
        };
        for (const e of v.events) {
            if (e.seat === seat) add(e.card, false);
            if (e.target === seat && e.discarded) add(e.discarded, true);
        }
        if (!pile.childElementCount) pile.textContent = '無';
        else if (total) pile.append(el('small', '共 ' + v.board.totals[seat] + ' 點'));
        pile.title = '棄牌合計 ' + v.board.totals[seat] + ' 點';
        return pile;
    }

    function hearts(count) {
        const node = el('span', '♥'.repeat(count), 'wins');
        node.dataset.count = count;
        node.setAttribute('aria-label', '已贏 ' + count + ' 局');
        node.append(el('span', '♡'.repeat(goal - count)));
        return node;
    }

    function source(info) {
        const reason = info.direct ?
            ({1: '對方猜錯', 2: '你查看手牌', 4: '與你比劍', 5: '與你換牌'})[info.card] :
            info.card === 5 ? '追蹤換牌' : '由紀錄推得';
        return '第 ' + info.turn + ' 手' + (reason || '確認');
    }

    function seatHand(v, i, info) {
        const box = el('div', null, 'seat-hand');
        const faces = el('div', null, 'miniatures'), description = el('div', null, 'hand-info');
        const out = !v.board.alive[i], own = i === v.seat;
        const count = out ? 0 : v.actor === i ? 2 : 1;
        const known = own ? v.hand : info.known ? [info.known.rank] : [];
        const summary = el('strong', '手牌 ' + count + ' 張');
        const text = el('span');
        if (out) {
            const event = v.events.find(e => e.out === i);
            text.textContent = '亮出 ' + title(event.revealed);
        } else {
            for (let k = 0; k < count; k++) {
                const rank = known[k];
                const face = rank ? portrait(rank, 'mini face') : el('span', '✦', 'mini back');
                if (rank) face.append(el('b', rank));
                face.title = rank ? title(rank) : '未知手牌';
                face.setAttribute('aria-label', face.title);
                faces.append(face);
            }
            if (own) text.textContent = known.map(title).join('、');
            else if (info.known) {
                box.classList.add('known');
                summary.textContent += count === 2 ? ' · 已知 1 張' : ' · 已知';
                text.textContent = title(known[0]);
            } else {
                text.textContent = '手牌未知';
            }
        }
        description.append(summary, text);
        if (!own && !out) {
            if (info.known) description.append(el('small', source(info.known), 'source'));
            else if (info.previous) description.append(el('small',
                '第 ' + info.previous.turn + ' 手曾持有 ' + title(info.previous.rank), 'stale'));
        }
        box.append(faces, description);
        return box;
    }

    function decisionText(v, order) {
        const r = v.result, i = r.winner, winner = name(v, i), rank = r.letters[i];
        if (r.reason === 'survivor') {
            const last = v.events.at(-1);
            return ['只剩一人在場', '第 ' + v.turnNo + ' 手，' + name(v, last.out) +
                ' 出局。' + winner + ' 是唯一留在場上的玩家，贏得本局。'];
        }
        const same = order.filter(j => r.letters[j] === rank);
        if (same.length === 1) {
            const last = v.events.at(-1), involved = last.seat === i || last.target === i;
            let why = winner + ' 持有 ' + title(rank);
            if (last.card === 5 && last.target != null && involved) {
                const other = last.seat === i ? last.target : last.seat;
                why = '第 ' + v.turnNo + ' 手，' + winner + ' 與 ' + name(v, other) + ' 換牌，拿到 ' + title(rank);
            } else if (last.discarded && last.target === i) {
                why = '第 ' + v.turnNo + ' 手，' + winner + ' 棄掉 ' + title(last.discarded) + '，補抽到 ' + title(rank);
            }
            return ['牌庫已抽完，比較最終手牌', why + '，點數最高，贏得本局。'];
        }
        const total = v.board.totals[i];
        const tied = same.filter(j => v.board.totals[j] === total);
        const points = same.map(j => name(v, j) + ' ' + v.board.totals[j] + ' 點').join('、');
        const detail = '最高留牌同為 ' + rank + ' 點，比較棄牌總和。' + points + '。';
        if (tied.length === 1) return ['牌庫已抽完，留牌同點', detail + winner + ' 的棄牌總和最高，贏得本局。'];
        return ['牌庫已抽完，比過棄牌總和仍平手', detail + '從先手 ' + name(v, v.first) +
            ' 順時針看，' + winner + ' 在平手玩家中最早行動，贏得本局。'];
    }

    function handCard(id, index, playable) {
        const card = cards[id];
        const b = button(null, 'letter', () => game.select(index));
        b.dataset.card = id;
        b.dataset.gameChoice = String(playable);
        b.disabled = !playable;
        const origin = index ? '新抽' : '留牌';
        b.setAttribute('aria-label', origin + ' ' + title(id) + '。' + card.text);
        const art = portrait(id, 'illustration');
        art.append(el('span', id, 'rank'), el('span', origin, 'origin'));
        const caption = el('span', null, 'caption');
        caption.append(el('strong', card.name), el('span', '共 ' + card.count + ' 張', 'copies'));
        b.append(art, caption, el('span', card.text, 'effect'));
        return b;
    }

    const game = {
        match: null, view: null, timer: null, dialog: null,
        selected: null, target: null, guess: null,

        deal() {
            const m = this.match ? this.match.nextRound() : new Match(solo);
            this.match = m;
            window.GameRecorder?.begin(() => m.record());
            this.localUpdate();
        },
        localUpdate() {
            clearTimeout(this.timer);
            const m = this.match;
            this.render(m.view(0));
            if (m.result) return window.GameRecorder?.end();
            if (m.actor !== 0) this.timer = setTimeout(() => {
                const actor = m.actor;
                m.move(actor, botMove(m.view(actor)));
                this.localUpdate();
            }, m.remaining <= 3 ? 1250 : 570);
        },
        syncRoom(v) { this.render(v); },
        submit(move) {
            if (window.RoomTable) window.RoomTable.move(move);
            else if (this.match.move(0, move)) this.localUpdate();
        },
        render(v) {
            const prev = this.view;
            const fresh = !prev || prev.seat !== v.seat || prev.round !== v.round || (prev.over && !v.over);
            if (fresh) {
                $('postDialog').close();
                $('dialogContent').replaceChildren();
                this.previous = prev?.seat === v.seat && prev.review ? prev : null;
                $('previousBtn').hidden = !this.previous;
            }
            if (fresh || (!prev.over && v.over)) window.scrollTo(0, 0);
            this.view = v;
            this.selected = this.target = this.guess = null;
            if (fresh || v.over !== prev.over) this.mode = v.over && v.review ? 'review' : 'live';
            const active = v.options.length > 0, last = v.events.at(-1);
            const alive = v.board.alive[v.seat], r = v.result;
            $('table').classList.toggle('settled', v.over);
            $('roundInfo').textContent = '第 ' + v.round + ' 局 · ' + name(v, v.first) + ' 先手';
            $('progress').textContent = '在場 ' + v.board.alive.filter(Boolean).length + ' 人';
            $('deck').textContent = '牌庫 ' + v.remaining + ' 張';
            $('turnTitle').textContent = v.over ? name(v, r.winner) + (r.finished ? ' 贏得本場' : ' 贏得本局') :
                active ? '輪到你出牌' : name(v, v.actor) + ' 出牌中';
            $('turnHint').textContent = v.over ? '獲得 1 顆心 · 累計 ' + r.wins[r.winner] + ' / ' + goal :
                '留牌同點時，比棄牌點數總和';
            const alert = $('deckAlert');
            alert.hidden = v.over || v.remaining > 3;
            $('turnHint').hidden = !alert.hidden;
            alert.dataset.left = v.remaining;
            alert.textContent = alert.hidden ? '' : [
                '牌庫已空，這手結算後比較留牌', '剩 1 張，下一次抽牌可能觸發結算',
                '剩 2 張，留意手上的點數', '剩 3 張，牌庫即將抽完'
            ][v.remaining];
            $('prevLabel').textContent = last ? '第 ' + turn(v.turnNo) + ' 手' : '勝利條件';
            const latest = v.notes.find(n => n.turn === v.turnNo);
            $('lastMail').textContent = last ? eventText(last, v, v.turnNo - 1) + (latest ? noteText(latest, v) : '') :
                '留到最後，或牌庫抽完時留牌最大。';
            $('desk').hidden = $('standings').hidden = v.over;
            $('resultPanel').hidden = !v.over;
            if (v.over) this.result();
            else {
                this.intel = handIntel(v);
                this.roster(this.intel);
                $('handTitle').textContent = alive ? '我的手牌' : '你已出局';
                $('handHint').textContent = alive ? '抽一張，打一張' : '本局旁觀中';
                $('hand').replaceChildren(...v.hand.map((id, i) =>
                    handCard(id, i, v.options.some(m => m.card === id))));
                if (!active) $('hand').append(el('div', alive ? '輪到你時自動抽牌' : '下一局重新入場', 'waiting-letter'));
                this.choice();
                this.notebook(this.intel);
            }
            this.timeline();
            if ($('postDialog').open && this.dialog !== 'rules') this.fillDialog();
        },
        roster(intel) {
            const v = this.view;
            $('seats').replaceChildren(...v.players.map((p, i) => {
                const active = v.actor === i, out = !v.board.alive[i];
                const row = el('li', null, active ? 'active' : out ? 'out' : v.board.wards[i] ? 'protected' : '');
                row.dataset.seat = i;
                const label = el('span', null, 'identity');
                label.append(el('strong', i === v.seat ? '你 · ' + p.name : p.name), hearts(p.wins));
                const status = el('strong', active ? '出牌中' : out ? '已出局' : v.board.wards[i] ? '保護中' : '等待行動', 'state');
                if (out) status.append(el('small', '第 ' + (v.events.findIndex(e => e.out === i) + 1) + ' 手'));
                else if (v.board.wards[i]) status.append(el('small', '至下回合開始'));
                const discards = discardPile(v, i);
                discards.prepend(el('small', '棄牌', 'mobile-label'));
                row.append(label, seatHand(v, i, intel[i]), discards, status);
                return row;
            }));
        },
        notebook(memory) {
            const v = this.view, list = $('clues');
            list.replaceChildren();
            for (const [i, clue] of memory.entries()) {
                if (i === v.seat || !clue.mask) continue;
                const possible = ranks.filter(r => clue.mask & (1 << r));
                const who = name(v, i);
                if (possible.length === 1) {
                    const entry = el('strong', who + ' · ' + title(possible[0]), 'role');
                    entry.prepend(portrait(possible[0]));
                    list.append(entry);
                } else if (possible.length <= 4) list.append(el('p', who + ' 可能是 ' + possible.join('、')));
                else if (possible.length < ranks.length)
                    list.append(el('p', who + ' 已排除 ' + ranks.filter(r => !possible.includes(r)).join('、')));
            }
            const latest = v.notes.at(-1);
            if (latest) list.append(el('p', '第 ' + latest.turn + ' 手 · ' + noteText(latest, v), 'latest-note'));
            else if (!list.childElementCount) list.textContent = '看過的牌與猜牌線索只有你看得到。';
        },
        select(index) {
            this.selected = this.selected === index ? null : index;
            this.target = this.guess = null;
            this.choice();
        },
        choice() {
            const v = this.view;
            $('hand').querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', this.selected === i));
            const panel = $('actions');
            panel.replaceChildren();
            if (this.selected === null) {
                $('prompt').textContent = !v.options.length ? '等待 ' + name(v, v.actor) + ' 出牌' : '從手上選一張打出';
                $('preview').textContent = !v.options.length ? '點牌表可以查看每個角色還剩幾張。' :
                    v.hand.includes(8) ? '星后是最大的牌。打出或棄掉星后，你會立刻出局。' :
                    !v.remaining ? '這是最後一手。結算效果後，還在場的人比留牌點數。' :
                    '打出的角色會發動能力，另一張留在手中。';
                return;
            }
            const id = v.hand[this.selected], retained = v.hand[1 - this.selected];
            const options = v.options.filter(m => m.card === id);
            const targeted = options[0].target !== undefined;
            const guessing = options[0].guess !== undefined;
            $('prompt').textContent = '打出' + cards[id].name + (targeted ? '，指定一人' : '');
            let info = '留下 ' + title(retained);
            if (cards[id].target && !targeted) info += '。無人可指定，略過效果';
            else if (id === 4) info = '用 ' + title(retained) + ' 和對方比點數，點數小的出局';
            else if (id === 5) info = '將 ' + title(retained) + ' 與對方的手牌交換';
            else if (id === 7 && this.target === v.seat) info = '你將棄掉 ' + title(retained) +
                (retained === 8 ? '，立刻出局' : '，補抽一張');
            else if (id === 7) info = this.target === null ? '可指定自己或一名對手棄牌' :
                name(v, this.target) + ' 棄牌，你留下 ' + title(retained);
            else if (id === 8) info = '打出星后，你會立刻出局';
            const known = this.target !== v.seat && this.intel[this.target]?.known;
            if (known) info += '。已知 ' + name(v, this.target) + ' 拿著 ' + title(known.rank);
            $('preview').textContent = info + '。';
            if (targeted) {
                const targets = el('div', null, 'choices');
                for (const [i, p] of v.players.entries()) {
                    if (i === v.seat && !cards[id].self) continue;
                    const state = !v.board.alive[i] ? ' · 出局' : v.board.wards[i] ? ' · 受保護' : '';
                    const b = button((i === v.seat ? '自己' : p.name) + state, 'option', () => {
                        this.target = i;
                        this.guess = null;
                        this.choice();
                    });
                    b.dataset.target = i;
                    b.disabled = !options.some(m => m.target === i);
                    b.setAttribute('aria-pressed', this.target === i);
                    targets.append(b);
                }
                panel.append(targets);
            }
            if (guessing && this.target !== null) {
                const guesses = el('div', null, id === 1 ? 'choices guesses' : 'choices');
                for (const {guess} of options.filter(m => m.target === this.target)) {
                    const label = id === 1 ? title(guess) : guess ? '單數' : '雙數';
                    const b = button(label, 'option', () => { this.guess = guess; this.choice(); });
                    b.dataset.guess = guess;
                    b.setAttribute('aria-pressed', guess === this.guess);
                    guesses.append(b);
                }
                panel.append(guesses);
            }
            const move = options.find(m => (m.target ?? null) === this.target && (m.guess ?? null) === this.guess);
            const lose = id === 8 || (id === 7 && this.target === v.seat && retained === 8);
            const label = lose ? '確認出局' : move ? '打出' + cards[id].name : this.target === null ? '請先指定一人' :
                id === 1 ? '猜對方的角色' : '猜對方的單雙';
            const confirm = button(label, 'primary', () => this.submit(move));
            confirm.id = 'sendBtn';
            confirm.disabled = !move;
            panel.append(confirm);
            if (confirm.getBoundingClientRect().bottom > innerHeight)
                $('actionPanel').scrollIntoView({block: 'nearest'});
        },
        result() {
            const v = this.view, r = v.result;
            const order = v.players.map((_, i) => (v.first + i) % 4)
                .sort((a, b) => r.letters[b] - r.letters[a] || v.board.totals[b] - v.board.totals[a]);
            const [heading, detail] = decisionText(v, order);
            $('resultTitle').textContent = heading;
            $('resultInfo').textContent = detail;
            $('scoreList').replaceChildren(...order.map(i => {
                const won = r.winner === i;
                const line = el('tr', null, won ? 'won' : '');
                line.dataset.seat = i;
                const player = el('th');
                player.scope = 'row';
                player.append(el('strong', name(v, i)), hearts(r.wins[i]));
                const outAt = v.events.findIndex(e => e.out === i);
                const id = r.letters[i] ?? v.events[outAt].revealed;
                const role = el('span', title(id), 'role');
                role.prepend(portrait(id));
                const hand = el('td', null, 'final-card');
                hand.append(role);
                const pile = el('td', null, 'final-pile');
                pile.append(el('small', '棄牌', 'mobile-label'), discardPile(v, i, true));
                const outcome = el('td', won ? '勝出' : outAt < 0 ? '落敗' : '第 ' + (outAt + 1) + ' 手出局', 'outcome');
                if (won) outcome.prepend(el('i', null, 'ui-icon i-trophy'));
                line.append(player, hand, pile, outcome);
                return line;
            }));
            const host = !window.RoomTable || v.seat === 0;
            $('resultSummary').textContent = (r.finished ? '已集滿 ' + goal + ' 顆心。' :
                '下一局由 ' + name(v, r.winner) + ' 先手。') + (host ? '' : '等待房主開局。');
            $('nextBtn').hidden = !host;
            $('nextBtn').textContent = r.finished ? '重新計分開局' : '開始下一局';
        },
        history(mode, limit = Infinity) {
            const v = this.view, list = document.createDocumentFragment();
            const indices = mode === 'notes' ? v.notes.map(n => n.turn - 1) : v.events.map((_, i) => i);
            if (!indices.length) list.append(el('li', mode === 'notes' ? '目前沒有私人紀錄。' : '等待第一手出牌。'));
            if (mode !== 'review') indices.reverse();
            for (const i of indices.slice(0, limit)) list.append(historyLine(v, i, mode));
            return list;
        },
        modeSwitch() {
            const group = el('div', null, 'modes');
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', '紀錄順序');
            for (const [mode, label] of [['live', '即時紀錄'], ['review', '賽後復盤']]) {
                const b = button(label, '', () => {
                    this.mode = mode;
                    this.timeline();
                    const dialog = $('postDialog').open;
                    if (dialog) this.fillDialog();
                    const root = dialog ? $('dialogContent') : $('historyModes');
                    root.querySelector('[aria-pressed="true"]').focus({preventScroll: true});
                });
                b.dataset.mode = mode;
                b.setAttribute('aria-pressed', this.mode === mode);
                group.append(b);
            }
            return group;
        },
        timeline() {
            const reviewable = !!this.view.review;
            $('historyTitle').textContent = reviewable ? '本局紀錄' : '即時紀錄';
            $('historyModes').hidden = !reviewable;
            $('historyBtn').hidden = reviewable;
            $('historyModes').replaceChildren(...(reviewable ? [this.modeSwitch()] : []));
            $('historyHint').textContent = this.mode === 'review' ?
                '由第一手開始，公開全桌手牌。箭頭表示抽牌前與結算後的牌庫張數。' :
                '最新一手在最上方。箭頭表示抽牌前與結算後的張數。「私人」只顯示你當時看到的內容。';
            $('timeline').replaceChildren(this.history(this.mode, reviewable ? Infinity : 4));
        },
        show(which) {
            this.dialog = which;
            this.fillDialog();
            $('postDialog').scrollTop = 0;
            if (!$('postDialog').open) $('postDialog').showModal();
        },
        fillDialog() {
            const v = this.view, content = $('dialogContent');
            if (this.dialog === 'previous') {
                const prev = this.previous;
                $('dialogTitle').textContent = '上一局復盤';
                const list = el('ol', null, 'log');
                list.append(...prev.events.map((_, i) => historyLine(prev, i, 'review')));
                content.replaceChildren(el('h3', '第 ' + prev.round + ' 局 · ' + name(prev, prev.result.winner) + ' 勝出'), list);
                return;
            }
            $('dialogTitle').textContent = {rules: '月下情書玩法', book: '角色牌表', log: '出牌紀錄', notes: '私人線索'}[this.dialog];
            if (this.dialog === 'notes' || this.dialog === 'log') {
                const list = el('ol', null, 'log');
                const notes = this.dialog === 'notes';
                list.append(this.history(notes ? 'notes' : this.mode));
                content.replaceChildren();
                if (!notes && v.review) content.append(this.modeSwitch());
                content.append(list);
                return;
            }
            if (this.dialog === 'rules') {
                const rules = el('ol', null, 'rules');
                for (const text of [
                    '共 16 張牌，四人各拿一張。牌底留一張，只有最後一手需要補抽時才用。',
                    '輪到你時自動抽一張。從兩張手牌中打出一張，依照牌上的文字行動。打出或棄掉星后就立刻出局。',
                    '只能指定還在場且未受保護的對手。薔薇夫人也可以指定自己。沒有人能指定時，照常出牌，略過效果。',
                    '被指定棄牌時，亮出手牌。棄掉星后就出局，不補牌。其他牌不發動能力，棄掉後補抽一張。出局的人亮出手牌，下一局再加入。',
                    '只剩一人就立即獲勝。牌庫抽完且牌效結算後，在場的人公開留牌，比點數大小。同點比打出及棄掉的牌的點數總和，仍然平手就由本局較早行動的人勝出。',
                    '每局勝者得到一顆心，下一局由他先手。先贏 ' + goal + ' 局的人贏得整場。'
                ]) rules.append(el('li', text));
                const list = el('dl');
                for (const id of ranks) {
                    const role = el('dt', title(id) + ' × ' + cards[id].count, 'role');
                    role.prepend(portrait(id));
                    list.append(role, el('dd', cards[id].text));
                }
                content.replaceChildren(rules, list);
                return;
            }
            const left = remainingCounts(v), table = el('table'), header = el('tr');
            header.append(el('th', '角色'), el('th', '總數'), el('th', '剩餘'), el('th', '手上'));
            table.append(header);
            for (const id of ranks) {
                const row = el('tr');
                const role = el('span', title(id), 'role');
                role.prepend(portrait(id));
                const cell = el('th');
                cell.append(role);
                const mine = v.hand.filter(c => c === id).length;
                row.append(cell, el('td', cards[id].count), el('td', left[id], left[id] ? '' : 'gone'),
                    el('td', mine || '—', mine ? 'known' : ''));
                table.append(row);
            }
            content.replaceChildren(el('p', '共 16 張。剩餘張數包含所有手牌、牌庫和預留的補牌，已扣掉打出、棄掉及出局時亮出的牌。'), table);
        }
    };

    for (const [id, dialog] of Object.entries({rulesBtn: 'rules', bookBtn: 'book', cluesBtn: 'notes',
        notesBtn: 'notes', historyBtn: 'log', logBtn: 'log', previousBtn: 'previous'})) $(id).onclick = () => game.show(dialog);
    $('closeBtn').onclick = () => $('postDialog').close();
    $('nextBtn').onclick = () => window.RoomTable ? window.RoomTable.next() : game.deal();
    window.game = game;
    if (window.RoomTable) window.RoomTable.mount(game);
    else game.deal();
})();
