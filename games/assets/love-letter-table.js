(() => {
    'use strict';
    const {Match, botMove, cards, ranks, goal, title, clues, remainingCounts} = window.MoonLetters;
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
    function eventText(e, v) {
        const a = name(v, e.seat), b = e.target == null ? '' : name(v, e.target);
        const role = cards[e.card];
        let text = a + ' 打出' + role.name;
        if (role.target && !b) return text + '，無人可指定';
        switch (e.card) {
        case 1:
            text += '，猜 ' + b + ' 有' + cards[e.guess].name;
            if (e.out == null) text += '，猜錯了';
            break;
        case 2: text += '，查看 ' + b + ' 的手牌'; break;
        case 3: text += '，受到保護'; break;
        case 4: text += '，與 ' + b + ' 比劍' + (e.out == null ? '，平手' : ''); break;
        case 5: text += '，與 ' + b + ' 交換手牌'; break;
        case 6: text += '，猜 ' + b + ' 的留牌是' + (e.guess ? '單數' : '雙數'); break;
        case 7:
            text += '，指定' + (e.target === e.seat ? '自己' : ' ' + b);
            if (e.discarded) text += ' 棄掉 ' + title(e.discarded) + ' 並補抽';
            break;
        }
        if (e.out != null) text += '。' + name(v, e.out) + ' 出局，亮出 ' + title(e.revealed);
        return text;
    }
    function noteText(n, v) {
        const parts = [];
        if (n.received) parts.push((n.who == null ? '你補抽到 ' : '你換得 ') + title(n.received));
        if (n.rank) parts.push(name(v, n.who) + ' 當時拿著 ' + title(n.rank));
        return parts.join('，') + '。';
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
            }, 570);
        },
        syncRoom(v) { this.render(v); },
        submit(move) {
            if (window.RoomTable) window.RoomTable.move(move);
            else if (this.match.move(0, move)) this.localUpdate();
        },
        render(v) {
            const prev = this.view;
            const fresh = !prev || prev.round !== v.round || (prev.over && !v.over);
            if (fresh) $('postDialog').close();
            this.view = v;
            this.selected = this.target = this.guess = null;
            const active = v.options.length > 0, last = v.events.at(-1);
            const alive = v.board.alive[v.seat];
            $('roundInfo').textContent = '第 ' + v.round + ' 局 · ' + name(v, v.first) + ' 先手';
            $('progress').textContent = '在場 ' + v.board.alive.filter(Boolean).length + ' 人';
            $('deck').textContent = '牌庫 ' + v.remaining + ' 張';
            $('turnTitle').textContent = v.over ? (v.result.finished ? '本場結束' : '本局結束') :
                active ? '輪到你出牌' : name(v, v.actor) + ' 出牌中';
            $('turnHint').textContent = v.over ? name(v, v.result.winner) + ' 得到一顆心' :
                !v.remaining ? '最後一手，出牌後公開留牌' : '留牌同點時，比棄牌點數總和';
            $('prevLabel').textContent = last ? '第 ' + turn(v.turnNo) + ' 手' : '勝利條件';
            $('lastMail').textContent = last ? eventText(last, v) : '留到最後，或牌庫抽完時留牌最大。';
            $('desk').hidden = v.over;
            $('resultPanel').hidden = !v.over;
            this.roster();
            if (v.over) this.result();
            else {
                $('handTitle').textContent = alive ? '我的手牌' : '你已出局';
                $('handHint').textContent = alive ? '抽一張，打一張' : '本局旁觀中';
                $('hand').replaceChildren(...v.hand.map((id, i) =>
                    handCard(id, i, v.options.some(m => m.card === id))));
                if (!active) $('hand').append(el('div', alive ? '輪到你時自動抽牌' : '下一局重新入場', 'waiting-letter'));
                this.choice();
                this.notebook();
            }
            $('timeline').replaceChildren(this.history(4));
            if ($('postDialog').open && this.dialog !== 'rules') this.fillDialog();
        },
        roster() {
            const v = this.view;
            $('seats').replaceChildren(...v.players.map((p, i) => {
                const active = v.turn.includes(i), out = !v.board.alive[i];
                const row = el('li', null, active ? 'active' : out ? 'out' : '');
                const label = el('span', null, 'identity');
                const who = el('strong', i === v.seat ? '你 · ' + p.name : p.name);
                const hearts = el('span', '♥'.repeat(p.wins), 'wins');
                hearts.setAttribute('aria-label', '已贏 ' + p.wins + ' 局');
                hearts.append(el('span', '♡'.repeat(goal - p.wins)));
                label.append(who, hearts);
                const played = el('span', null, 'played');
                const addCard = (id, label) => {
                    const chip = el('span', id);
                    chip.title = label + title(id);
                    chip.setAttribute('aria-label', chip.title);
                    played.append(chip);
                };
                for (const e of v.events) {
                    if (e.seat === i) addCard(e.card, '打出 ');
                    if (e.target === i && e.discarded) addCard(e.discarded, '棄掉 ');
                }
                if (!played.childElementCount) played.textContent = '尚無棄牌';
                else played.title = '合計 ' + v.board.totals[i] + ' 點';
                const status = out ? '出局' : v.over ? (v.result.winner === i ? '勝出' : '亮牌') :
                    active ? '出牌中' : v.board.wards[i] ? '受保護' : '在場';
                row.append(label, played, el('strong', status, 'state'));
                return row;
            }));
        },
        notebook() {
            const v = this.view, memory = clues(v), list = $('clues');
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
            if (!list.childElementCount) list.textContent = v.notes.length ?
                '牌已變動，可翻閱先前看過的牌。' : '你看過的牌和猜牌線索會記在這裡，只有你看得到。';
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
            $('resultTitle').textContent = name(v, r.winner) + ' 贏得本' + (r.finished ? '場' : '局');
            $('resultSummary').textContent = r.finished ? '先贏 ' + goal + ' 局' : '下一局由勝者先手';
            const order = v.players.map((_, i) => (v.first + i) % 4)
                .sort((a, b) => r.letters[b] - r.letters[a] || v.board.totals[b] - v.board.totals[a]);
            $('scoreList').replaceChildren(...order.map(i => {
                const line = el('li', null, r.winner === i ? 'won' : '');
                const id = r.letters[i] ?? v.events.find(e => e.out === i).revealed;
                const role = el('span', title(id), 'role');
                role.prepend(portrait(id));
                line.append(el('strong', name(v, i)), role,
                    el('span', r.letters[i] ? '棄牌 ' + v.board.totals[i] : '出局'), el('strong', r.wins[i] + ' ♥'));
                return line;
            }));
            const tie = r.letters[order[0]] === r.letters[order[1]];
            const host = !window.RoomTable || v.seat === 0;
            const reason = r.reason === 'survivor' ? '只剩一人在場。' :
                !tie ? '牌庫抽完，留牌點數最大的人勝出。' :
                v.board.totals[order[0]] !== v.board.totals[order[1]] ? '留牌同點，棄牌總和較大的人勝出。' :
                '留牌和棄牌總和都相同，由本局較早行動的人勝出。';
            $('resultInfo').textContent = reason + (host ? '' : '等待房主開局。');
            $('nextBtn').hidden = !host;
            $('nextBtn').textContent = r.finished ? '重新計分開局' : '開始下一局';
        },
        history(max, notes = false) {
            const v = this.view, list = document.createDocumentFragment();
            const events = notes ? v.notes : v.events;
            if (!events.length) list.append(el('li', notes ? '目前沒有私人紀錄。' : '等待第一手出牌。'));
            events.slice(-max).reverse().forEach((e, i) => {
                const line = el('li');
                line.append(el('span', turn(notes ? e.turn : events.length - i), 'seq'),
                    el('span', notes ? noteText(e, v) : eventText(e, v)));
                list.append(line);
            });
            return list;
        },
        show(which) {
            this.dialog = which;
            this.fillDialog();
            if (!$('postDialog').open) $('postDialog').showModal();
        },
        fillDialog() {
            const v = this.view, content = $('dialogContent');
            $('dialogTitle').textContent = {rules: '月下情書玩法', book: '角色牌表', log: '出牌紀錄', notes: '私人線索'}[this.dialog];
            if (this.dialog === 'notes' || this.dialog === 'log') {
                const list = el('ol', null, 'log');
                list.append(this.history(v.turnNo, this.dialog === 'notes'));
                content.replaceChildren(list);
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
        notesBtn: 'notes', historyBtn: 'log', logBtn: 'log'})) $(id).onclick = () => game.show(dialog);
    $('closeBtn').onclick = () => $('postDialog').close();
    $('nextBtn').onclick = () => window.RoomTable ? window.RoomTable.next() : game.deal();
    window.game = game;
    if (window.RoomTable) window.RoomTable.mount(game);
    else game.deal();
})();
