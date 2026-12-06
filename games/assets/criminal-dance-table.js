(() => {
    'use strict';
    const {Match, cards, goal, botMove} = window.CriminalDance;
    const $ = id => document.getElementById(id);
    const atlas = ['finder', 'culprit', 'detective', 'alibi', 'accomplice', 'witness', 'dog', 'trade', 'exchange', 'rumor', 'civilian'];
    const soloPlayers = ['玩家 1', 'BOT 2', 'BOT 3', 'BOT 4'].map((name, i) => ({name, ai: i !== 0}));
    const privateEvent = e => ['sight', 'sent', 'received'].includes(e.type);
    function el(tag, text, className) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (className) node.className = className;
        return node;
    }

    function describe(e, view) {
        const name = i => view.players[i].name;
        switch (e.type) {
        case 'play': return name(e.seat) + ' 打出【' + cards[e.card].name + '】' +
            (e.target == null ? '。' : '，指定 ' + name(e.target) + '。');
        case 'sight': return name(e.target) + (e.cards.length ? ' 當時手上有' + e.cards.map(c => '【' + cards[c].name + '】').join('、') : ' 當時沒有手牌') + '。';
        case 'sent': return '你把【' + cards[e.card].name + '】交給 ' + name(e.target) + '。';
        case 'received': return '你從 ' + name(e.target) + ' 收到【' + cards[e.card].name + '】。';
        case 'miss': return name(e.target) + ' 否認了指認。';
        case 'sniff': return '神犬從 ' + name(e.target) + ' 手上翻出【' + cards[e.card].name + '】' +
            (e.card === 'culprit' ? '。' : '，對方收下神犬。');
        case 'swapped': return e.card === 'trade' ? '雙方已私下交換手牌。' :
            e.card === 'rumor' ? '大家已從右手邊抽牌。' : '選好的手牌已同時傳向左手邊。';
        }
    }

    function sceneDetail(view, last) {
        if (!last) return '持有第一發現者的玩家先出牌。';
        if (last.type !== 'play') return describe(last, view);
        const target = view.players[last.target]?.name;
        switch (last.card) {
        case 'finder': return '案件開始，接著按順時針出牌。';
        case 'culprit': return '犯人牌留到了最後，逃脫成功。';
        case 'accomplice': return '這位玩家已公開加入犯人一方。';
        case 'witness': return '已私下查看 ' + target + ' 的手牌。';
        case 'detective': return target ? '成功指認 ' + target + '。' : '手上有四張牌，這次略過指認。';
        case 'trade': return target ? '正與 ' + target + ' 各自暗選一張手牌。' : '缺少可交換的手牌，交易結束。';
        case 'exchange': return '每人暗選一張原有手牌，交給左手邊。';
        default: return '接著由 ' + view.players[view.actor].name + ' 出牌。';
        }
    }

    const game = {
        match: null, view: null, selected: -1, dialog: null, timer: null,

        start() {
            if (window.RoomTable) window.RoomTable.mount(this);
            else this.deal();
        },
        deal() {
            const match = this.match ? this.match.nextRound() : new Match(soloPlayers);
            this.match = match;
            window.GameRecorder?.begin(() => match.record());
            this.localUpdate();
        },
        localUpdate() {
            clearTimeout(this.timer);
            this.render(this.match.view(0));
            if (this.view.over) {
                window.GameRecorder?.end();
                return;
            }
            const bot = this.match.waiting().find(i => this.match.players[i].ai);
            if (bot !== undefined) {
                this.timer = setTimeout(() => {
                    this.match.move(bot, botMove(this.match.view(bot)));
                    this.localUpdate();
                }, 540);
            }
        },
        syncRoom(view) { this.render(view); },
        submit(move) {
            if (window.RoomTable) window.RoomTable.move(move);
            else if (this.match.move(0, move)) this.localUpdate();
        },
        render(view) {
            const previous = this.view;
            const fresh = !previous || previous.round !== view.round || (previous.over && !view.over);
            const changed = fresh || previous.turnNo !== view.turnNo || previous.phase !== view.phase ||
                previous.decision !== view.decision;
            if (fresh && $('caseDialog').open) $('caseDialog').close();
            this.view = view;
            if (changed) {
                const playable = [...new Set(view.options.map(o => o.card))];
                this.selected = playable.length === 1 ? view.hand.indexOf(playable[0]) : -1;
            }
            $('roundInfo').textContent = '第 ' + view.round + ' 局 · 先得 ' + goal + ' 分';
            const pub = view.events.filter(e => !privateEvent(e));
            const last = pub.filter(e => e.type === 'play').at(-1);
            $('sceneLabel').textContent = last ? '第 ' + last.turnNo + ' 手 · ' + view.players[last.seat].name : '開局';
            $('sceneTitle').textContent = last ? cards[last.card].name : '第一發現者';
            $('sceneDetail').textContent = sceneDetail(view, pub.at(-1));
            this.renderSeats();
            this.renderHand();
            this.renderResult();
            if ($('caseDialog').open && this.dialog !== 'rules') this.fillDialog();
        },
        renderSeats() {
            const v = this.view;
            const rows = v.players.map((p, i) => {
                const active = v.turn.includes(i);
                const row = el('li', null, active ? 'active' : '');
                const name = p.name + (i === v.seat ? '（你）' : '');
                const num = el('span', i + 1, 'seat-num');
                num.setAttribute('aria-hidden', 'true');
                row.append(num, el('strong', name));
                if (p.accomplice) row.append(el('span', '共犯', 'seat-state'));
                row.append(el('span', p.count + ' 張', 'seat-count'), el('span', p.score + ' 分', 'seat-score'));
                return row;
            });
            $('seats').replaceChildren(...rows);
        },
        promptText() {
            const v = this.view, me = v.turn.includes(v.seat), actor = v.players[v.actor].name;
            if (v.over) return '本局已結束。';
            if (v.submitted) return '已選【' + cards[v.submitted].name + '】，等待其他人選好。';
            if (v.phase !== 'play') {
                if (me) return '暗選一張，交給' + (v.phase === 'exchange' ? '左手邊的 ' : ' ') + v.players[v.recipient].name + '。';
                return '等待' + (v.phase === 'trade' ? '交易雙方' : '有手牌的玩家') + '暗選手牌。';
            }
            if (me) return v.turnNo === 0 ? '由你開場，請打出第一發現者。' : '輪到你，選一張手牌。';
            return '輪到 ' + actor + ' 出牌。';
        },
        renderHand() {
            const v = this.view;
            $('prompt').textContent = this.promptText();
            const clues = v.events.filter(privateEvent);
            const latest = clues.at(-1);
            $('latestClue').hidden = !latest;
            if (latest) {
                const sameTurn = clues.filter(e => e.turnNo === latest.turnNo);
                $('latestClue').textContent = '私人線索 · 第 ' + latest.turnNo + ' 手　' +
                    sameTurn.map(e => describe(e, v)).join('');
            }
            // Keep the focused hand button when another player secretly locks in a choice.
            const hand = $('hand');
            if (hand.dataset.cards !== v.hand.join('/')) {
                hand.dataset.cards = v.hand.join('/');
                const buttons = v.hand.map((kind, index) => {
                    const card = cards[kind], pos = atlas.indexOf(kind);
                    const button = el('button', null, 'hand-card');
                    button.type = 'button';
                    button.dataset.card = kind;
                    button.style.setProperty('--x', (pos % 4) * 100 / 3 + '%');
                    button.style.setProperty('--y', Math.floor(pos / 4) * 50 + '%');
                    button.setAttribute('aria-label', card.name + '。' + card.text);
                    const art = el('span', null, 'card-art');
                    art.setAttribute('aria-hidden', 'true');
                    const caption = el('span', null, 'card-caption');
                    caption.append(el('strong', card.name, 'card-name'), el('span', card.group, 'card-group'));
                    button.append(art, caption);
                    button.onclick = () => { this.selected = index; this.renderChoice(); };
                    return button;
                });
                if (!buttons.length) buttons.push(el('p', '你目前沒有手牌。', 'empty'));
                hand.replaceChildren(...buttons);
            }
            this.renderChoice();
        },
        renderChoice() {
            const v = this.view, card = v.hand[this.selected];
            const buttons = $('hand').querySelectorAll('.hand-card');
            buttons.forEach((button, i) => {
                const legal = v.options.some(o => o.card === v.hand[i]);
                button.dataset.legal = button.dataset.gameChoice = String(legal);
                button.setAttribute('aria-pressed', String(i === this.selected));
            });
            const choices = v.options.filter(m => m.card === card);
            const actions = choices.map(m => {
                let label = m.type === 'give' ? '暗選' : '打出';
                if (m.target === undefined) label += '【' + cards[card].name + '】';
                else {
                    const verbs = {detective: '指認', witness: '查看', dog: '搜查', trade: '交易'};
                    label = verbs[card] + ' ' + v.players[m.target].name;
                }
                const button = el('button', label, 'primary');
                button.type = 'button';
                if (m.target !== undefined) button.dataset.target = m.target;
                button.onclick = () => this.submit(m);
                return button;
            });
            let detail = card ? cards[card].text : '';
            if (card === 'detective' && v.phase === 'play' && v.hand.length > 3 && choices.length)
                detail = '你目前有四張手牌。現在打出偵探會直接棄牌，無法指認。';
            $('cardText').textContent = detail;
            $('actions').replaceChildren(...actions);
        },
        renderResult() {
            const v = this.view, r = v.result;
            $('resultPanel').hidden = !r;
            if (!r) return;
            const actor = v.players[r.actor].name, culprit = v.players[r.culprit].name;
            $('resultTitle').textContent = r.reason === 'escape' ? culprit + ' 帶著犯人牌逃脫' :
                actor + ' 用' + cards[r.reason].name + '抓到犯人';
            let info = r.reason === 'escape' ? '犯人和已亮牌的共犯各得 2 分。' : '犯人是 ' + culprit + '。';
            if (r.champions.length) info += ' 總分最高，' + r.champions.map(i => v.players[i].name).join('、') + ' 贏得本場！';
            $('resultInfo').textContent = info;
            $('scoreList').replaceChildren(...v.players.map((p, i) => el('li', p.name + ' ＋' + r.points[i] + '（共 ' + p.score + ' 分）')));
            const host = !window.RoomTable || v.seat === 0;
            $('nextBtn').hidden = !host;
            $('nextBtn').textContent = r.champions.length ? '重新計分開局' : '開始下一局';
            $('waitHost').hidden = host;
        },
        show(which) {
            this.dialog = which;
            this.fillDialog();
            if (!$('caseDialog').open) $('caseDialog').showModal();
        },
        fillDialog() {
            const v = this.view, content = $('dialogContent');
            if (this.dialog === 'rules') {
                $('dialogTitle').textContent = '四人局規則';
                const list = el('dl');
                for (const card of Object.values(cards)) list.append(el('dt', card.name), el('dd', card.text));
                content.replaceChildren(
                    el('p', '四人各拿四張。第一發現者先出，接著順時針一人出一張。沒手牌時跳過回合。'),
                    el('p', '每局固定放入第一發現者、犯人、偵探、不在場證明、共犯各一張，再從基本牌補十一張。'),
                    el('p', '偵探破案得 2 分，神犬破案得 3 分，其餘正方各得 1 分。犯人逃脫則和已亮牌的共犯各得 2 分。有人達到 5 分即結算，總分最高者獲勝，同分共享勝利。'),
                    list);
                return;
            }
            const notes = this.dialog === 'notes';
            $('dialogTitle').textContent = notes ? '我的線索簿' : '出牌紀錄';
            const entries = v.events.filter(e => privateEvent(e) === notes);
            if (!entries.length) {
                content.replaceChildren(el('p', notes ? '查看對手或換手後，只有你知道的牌會記在這裡。' : '等待第一手出牌。'));
                return;
            }
            const list = el('ol');
            for (const e of entries.slice().reverse()) list.append(el('li', '第 ' + e.turnNo + ' 手　' + describe(e, v)));
            content.replaceChildren(list);
        }
    };
    $('rulesBtn').onclick = () => game.show('rules');
    $('notesBtn').onclick = $('cluesBtn').onclick = () => game.show('notes');
    $('logBtn').onclick = () => game.show('log');
    $('nextBtn').onclick = () => window.RoomTable ? window.RoomTable.next() : game.deal();
    $('caseDialog').querySelector('.close-button').onclick = () => $('caseDialog').close();
    window.game = game;
    game.start();
})();
