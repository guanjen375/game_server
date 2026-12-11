(() => {
    'use strict';
    const $ = id => document.getElementById(id);
    const main = $('main'), panel = $('roomPanel'), table = $('roomTable');
    const {game, code} = main.dataset;
    const sizes = main.dataset.sizes.split(',').map(Number);
    const minBots = Number(main.dataset.minBots || 0);
    const title = main.querySelector('h1').textContent;
    const error = $('roomError');
    const esc = value => String(value).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    const label = (kind, i) => (kind === 'bot' ? 'BOT ' : '玩家 ') + (i + 1);
    const roomPath = id => '/room/' + id;
    let token, state, busy = false, boardFrom = null, selected = new Set();
    let lastDecision, lastRound, navigating = false, renderNative;
    let remembered;

    function credential() {
        const bytes = crypto.getRandomValues(new Uint8Array(24));
        return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
    }
    function stored(key, value) {
        const k = 'table-room:' + key;
        if (value === undefined) return sessionStorage.getItem(k);
        if (value === null) sessionStorage.removeItem(k);
        else sessionStorage.setItem(k, value);
    }
    function remember(value) {
        remembered = value;
        try {
            if (value) localStorage.setItem('room-resume:' + code, value);
            else localStorage.removeItem('room-resume:' + code);
        } catch { /* The original tab still has its own seat. */ }
    }
    async function request(url, data) {
        const options = {cache: 'no-store', headers: {Authorization: 'Bearer ' + token}};
        if (data !== undefined) {
            options.method = 'POST';
            options.headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(data);
        }
        const response = await fetch(url, options);
        const reply = await response.json();
        if (!response.ok) throw Object.assign(new Error(reply.error || '房間連線失敗。'), {status: response.status});
        return reply;
    }
    function setup() {
        panel.innerHTML = `<form id="createRoom" class="room-form">
            <label>牌桌人數 ${sizes.length > 1 ? '<select id="tableSize"></select>' : '<strong>' + sizes[0] + ' 人桌</strong>'}</label>
            <label>${game === 'criminal-dance' ? '預計真人' : '真人玩家'}（含房主）<select id="humanCount"></select></label>
            <p class="room-help" id="seatPreview" aria-live="polite"></p>
            <button class="primary" type="submit">建立房間</button></form>
            <form class="join-by-code" action="/room"><label>已有房號
              <input name="code" maxlength="6" minlength="6" placeholder="六碼房號" required autocapitalize="characters" autocomplete="off" spellcheck="false">
            </label><button>加入</button></form>`;
        const size = $('tableSize'), humans = $('humanCount');
        function capacity() { return size ? Number(size.value) : sizes[0]; }
        function preview() {
            const real = Number(humans.value), bots = capacity() - real;
            $('createRoom').querySelector('button').textContent = real === 1 ? '開始單人遊戲' : '建立房間';
            $('seatPreview').textContent = game === 'criminal-dance' && real > 1 ?
                '可邀請 ' + (real - 1) + ' 位朋友，開始時未到的座位由 BOT 補上。' :
                real + ' 位真人、' + bots + ' 位 BOT。' + (real > 1 ? '建房後可分享邀請連結。' : '可直接與 BOT 開局。');
            if (game === 'fengsheng') $('seatPreview').textContent += '兩名打醬油 BOT 暗中同隊，各自爭取紅、藍情報各 5 張並維持黑情報少於 3 張。只有紅、藍方能獲勝。';
        }
        function choices() {
            const maxHumans = capacity() - minBots;
            const old = Math.min(maxHumans, Number(humans.value) || 1);
            humans.replaceChildren();
            for (let i = 1; i <= maxHumans; i++) humans.add(new Option(i + ' 人', i));
            humans.value = String(old);
            preview();
        }
        if (size) {
            for (const n of sizes) size.add(new Option(n + ' 人桌', n));
            size.value = String(sizes.at(-1));
            size.onchange = choices;
        }
        choices();
        humans.onchange = preview;
        $('createRoom').onsubmit = e => {
            e.preventDefault();
            if (Number(humans.value) === 1) {
                location.assign('/' + game + '?solo=1&seats=' + capacity());
                return;
            }
            perform(async () => {
                const r = await request('/api/rooms', {game, count: capacity(), humans: Number(humans.value)});
                stored(r.code, token);
                stored('draft:' + game, null);
                navigating = true;
                location.assign(roomPath(r.code));
            });
        };
    }

    async function perform(fn) {
        if (busy) return;
        busy = true;
        error.textContent = '';
        try { await fn(); }
        catch (err) { error.textContent = err.status ? err.message : '連線中斷，請稍後再試。'; }
        finally { busy = false; }
    }
    function command(action, data = {}) {
        return perform(async () => {
            const reply = await request('/api/rooms/' + code + '/' + action, data);
            if (action === 'leave') {
                stored(code, null);
                remember(null);
                navigating = true;
                location.assign('/' + game);
            } else accept(reply);
        });
    }
    function move(m) {
        const decision = state?.table?.decision;
        if (decision != null && !state.table.over) return command('move', {decision, move: m});
    }
    function next() {
        if (state?.seat === 0 && state.table?.over) command('next', {decision: state.table.decision});
    }

    async function copyInvite() {
        const url = location.origin + roomPath(code);
        const field = $('inviteLink');
        field.value = url;
        try {
            await navigator.clipboard.writeText(url);
            $('copyResult').textContent = '邀請連結已複製';
        } catch {
            field.hidden = false;
            field.focus(); field.select(); field.setSelectionRange(0, url.length);
            const copied = document.execCommand && document.execCommand('copy');
            $('copyResult').textContent = copied ? '邀請連結已複製' : '請複製上方的邀請連結。';
        }
    }

    function botSetting(container, r) {
        if (!r.botChoices) return;
        const doc = container.ownerDocument;
        let select = container.querySelector('[data-room-bot]');
        if (!select) {
            const field = doc.createElement('label');
            field.className = 'room-bot-setting';
            select = doc.createElement('select');
            select.dataset.roomBot = '';
            select.disabled = r.seat !== 0 || r.botChoices.length < 2;
            for (const choice of r.botChoices) select.add(new Option(choice.label, choice.play));
            field.append('電腦的打法', select);
            container.append(field);
            select.onchange = async () => {
                await command('bot', {play: select.value});
                select.value = state.botPlay;
            };
        }
        select.value = r.botPlay;
        let note = container.querySelector('.room-bot-fallback');
        if (r.botFallback && !note) {
            note = doc.createElement('small');
            note.className = 'room-bot-fallback';
            note.textContent = '模型暫時無法出牌，這一手由內建電腦代打。';
            container.append(note);
        } else if (!r.botFallback) note?.remove();
    }

    function waiting(r) {
        const host = r.seat === 0, joined = r.seat !== null, full = !r.seats.includes('open');
        const autoFill = game === 'criminal-dance';
        const filled = r.seats.filter(k => k !== 'open').length;
        const canOpenBot = r.seats.filter(k => k === 'bot').length > minBots;
        const rows = r.seats.map((kind, i) => {
            const canSet = host && kind !== 'human' && r.phase === 'waiting';
            const detail = kind === 'open' ? '等待玩家加入' : kind === 'bot' ? 'BOT 補位' : i === 0 ? '房主' : '已加入';
            return `<li><span class="seat-index">${i + 1}</span><div><strong>${kind === 'open' ? '空位' : label(kind, i)}${i === r.seat ? '（您）' : ''}</strong><small>${detail}</small></div>
                ${canSet ? '<button data-slot="' + i + '" data-kind="' + (kind === 'open' ? 'bot' : 'open') + '"' +
                    (kind === 'bot' && !canOpenBot ? ' disabled title="須保留兩個 BOT 座位給打醬油"' : '') + '>' +
                    (kind === 'open' ? '改用 BOT' : '留給玩家') + '</button>' : ''}</li>`;
        }).join('');
        panel.innerHTML = `<div class="roster-head"><h2>房間 <b>${code}</b></h2><span>${filled} / ${r.seats.length} 席</span></div>
            <ol class="roster">${rows}</ol>
            ${r.botChoices ? '<div id="roomBotSetting"></div>' : ''}
            ${joined ? '<div class="invite"><button id="copyInvite">複製邀請連結</button><input id="inviteLink" aria-label="邀請連結" readonly hidden><small id="copyResult" role="status"></small></div>' : ''}
            <p class="room-help" role="status">${r.phase !== 'waiting' ? '這一桌已經開始。' : host ?
                (full ? '人數已到齊，可以開始。' : autoFill ? '可以繼續等朋友，按「開始遊戲」就會由 BOT 補滿四席。' : '等待玩家連線，或將空位改由 BOT 補上。') :
                joined ? '已入座，等待房主開始。' : full ? '座位已滿。' : '加入後會取得一個玩家座位。'}</p>
            <div class="room-actions">${host ? '<button class="primary" id="startRoom"' + (full || autoFill ? '' : ' disabled') + '>開始遊戲</button>' :
                !joined ? '<button class="primary" id="joinRoom"' + (full || r.phase !== 'waiting' ? ' disabled' : '') + '>加入房間</button>' : ''}
            ${!joined && remembered && remembered !== token ? '<button id="resumeRoom">接回我的座位</button>' : ''}
            ${joined ? '<button id="leaveRoom">' + (host ? '關閉房間' : '離開房間') + '</button>' : ''}</div>`;
        for (const btn of panel.querySelectorAll('[data-slot]')) {
            btn.onclick = () => command('seat', {target: Number(btn.dataset.slot), kind: btn.dataset.kind});
        }
        if (r.botChoices) botSetting($('roomBotSetting'), r);
        if ($('copyInvite')) $('copyInvite').onclick = copyInvite;
        if ($('startRoom')) $('startRoom').onclick = () => command('start');
        if ($('joinRoom')) $('joinRoom').onclick = () => command('join');
        if ($('resumeRoom')) $('resumeRoom').onclick = () => perform(async () => {
            const old = token;
            token = remembered;
            try {
                const reply = await request('/api/rooms/' + code);
                if (reply.seat === null) {
                    remember(null);
                    waiting(state);
                    throw Object.assign(new Error('先前的座位已釋出。'), {status: 409});
                }
                stored(code, token);
                accept(reply);
            } catch (err) { token = old; throw err; }
        });
        if ($('leaveRoom')) $('leaveRoom').onclick = () => {
            if (!host || confirm('關閉房間並讓所有人離開？')) command('leave');
        };
    }

    function paintBoard(b) {
        const cells = b.cells.map((cell, sq) => {
            const target = b.legal.some(a => a.to === sq && (a.from === undefined || a.from === boardFrom));
            const enabled = target || b.legal.some(a => a.from === sq);
            const col = sq % b.width, row = Math.floor(sq / b.width);
            const pos = String.fromCharCode(65 + col) + (b.cells.length / b.width - row);
            return `<button data-square="${sq}" class="${target ? 'target ' : ''}${sq === b.last ? 'last' : ''}" aria-label="${pos} ${esc(cell.label || '空位')}" aria-pressed="${sq === boardFrom}" ${enabled ? '' : 'disabled'}><span class="piece ${cell.tone || ''}">${esc(cell.label)}</span></button>`;
        });
        if (b.flipped) cells.reverse();
        $('roomBoard').innerHTML = `<div class="board-grid ${game}" style="--cols:${b.width}">${cells.join('')}</div>`;
    }
    function paintHand(v) {
        const hand = v.hand || [];
        const handHtml = hand.map((c, i) =>
            `<button class="hand-card${c.red ? ' red' : ''}" data-hand="${i}" aria-pressed="${selected.has(i)}" ${c.enabled ? '' : 'disabled'}>
             <b>${esc(c.label)}</b>${c.note ? '<small>' + esc(c.note) + '</small>' : ''}</button>`).join('');
        const verb = game.startsWith('mahjong') ? '打出' : game === 'paipaizhan' ? '蓋牌' : '出牌';
        $('roomHand').innerHTML = hand.length ? '<h3>您的手牌</h3><div class="hand-list">' + handHtml + '</div>' : '';
        $('roomButtons').innerHTML = (hand.some(c => c.enabled) ? `<button id="playCards" class="primary" ${selected.size ? '' : 'disabled'}>${verb}</button>` : '') +
            (v.buttons || []).map(b => '<button data-choice="' + esc(b.key) + '">' + esc(b.label) + '</button>').join('');
    }
    function play(r) {
        if (!r.table.native && !r.table.market) return legacyPlay(r);
        if (table.hidden) {
            $('roomCard').hidden = true;
            table.hidden = false;
            document.body.classList.add('native-room');
            const frame = document.createElement('iframe');
            frame.id = 'roomTableFrame';
            frame.title = title + '多人牌桌';
            // The solo flag also opens the original HTML on servers already hosting a live room.
            frame.src = '/' + game + '?table=1&solo=1';
            const loading = document.createElement('p');
            loading.id = 'roomLoading';
            loading.setAttribute('role', 'status');
            loading.textContent = '正在載入牌桌…';
            table.replaceChildren(loading, frame);
        }
        if (renderNative) renderNative(r);
    }
    function legacyPlay(r) {
        const v = r.table, me = r.seat, fresh = table.hidden;
        // An in-progress room can still be backed by a worker started before native views were added.
        $('roomCard').hidden = true; table.hidden = false;
        if (fresh) {
            main.classList.add('playing');
            table.innerHTML = `<div class="table-heading"><div><small>房間 ${code} · ${label('human', me)}（您）</small><h1>${esc(title)}</h1></div>
                <div class="room-actions"><a href="/">回遊戲大廳</a>${me === 0 ? '<button id="endRoom">關閉房間</button>' : ''}</div></div><div id="matchArea"></div>`;
            $('matchArea').innerHTML = `<div class="table-strip" id="tableSeats"></div>
            <div class="table-surface"><div class="turn-line"><strong id="roomTurn" role="status"></strong><span id="gameStatus"></span></div>
            <div id="roomBoard"></div><div id="roomGroups"></div><div id="roomHand"></div><div id="roomButtons" class="room-actions"></div></div>
            <details id="roomHistory" hidden><summary>出牌紀錄</summary><ol></ol></details>`;
        }
        if (v.decision !== lastDecision || v.round !== lastRound) {
            selected.clear(); boardFrom = null;
        }
        lastDecision = v.decision; lastRound = v.round;
        $('tableSeats').innerHTML = r.seats.map((kind, i) =>
            `<div class="${v.turn.includes(i) ? 'active' : ''}"><strong>${label(kind, i)}${i === me ? '（您）' : ''}</strong><small>${esc(v.stats[i])}</small></div>`).join('');
        $('roomTurn').textContent = '第 ' + v.round + ' 局 · ' + (v.over ? '本局結束' : v.turn.includes(me) ? '輪到您' :
            v.turn.length === 1 ? '等待' + label(r.seats[v.turn[0]], v.turn[0]) : '等待其他玩家');
        $('gameStatus').textContent = v.status;
        if (v.board) paintBoard(v.board);
        const groups = (v.groups || []).slice();
        if (game === 'gongzhu' && v.history?.length) {
            groups.splice(1, 0, {title: '上一墩出牌', items: [v.history.at(-1)]});
        } else if (game === 'paipaizhan' && v.history?.length >= 4) {
            const end = v.history.length - v.history.length % 4;
            groups.unshift({title: '上一手翻牌', items: v.history.slice(end - 4, end)});
        } else if (game === 'bigtwo' && v.history?.length) {
            groups.push({title: '最近出牌', items: v.history.filter(play => !play.endsWith('不出')).slice(-4)});
        }
        $('roomGroups').innerHTML = groups.map(g =>
            `<div class="card-group"><h3>${esc(g.title)}</h3><div>${g.items.map(item => '<span>' + esc(item) + '</span>').join('') || '—'}</div></div>`).join('');
        paintHand(v);
        if (v.over && me === 0) $('roomButtons').innerHTML = '<button class="primary" id="nextRoomRound">開始下一局</button>';
        const history = $('roomHistory');
        history.hidden = !v.history?.length;
        if (!history.hidden) history.querySelector('ol').innerHTML = v.history.slice().reverse().map(s => '<li>' + esc(s) + '</li>').join('');
    }
    table.addEventListener('click', e => {
        const b = e.target.closest('button');
        if (!b || b.disabled || busy) return;
        const v = state.table;
        if (b.id === 'endRoom') {
            if (confirm('關閉房間並結束所有玩家的對局？')) command('leave');
            return;
        }
        if (b.id === 'nextRoomRound') return next();
        if (b.dataset.choice !== undefined) return move({key: b.dataset.choice});
        if (b.dataset.square !== undefined) {
            const sq = Number(b.dataset.square), legal = v.board.legal;
            const action = legal.find(a => a.to === sq && (a.from === undefined || a.from === boardFrom));
            if (action) return move(action);
            boardFrom = sq === boardFrom ? null : sq;
            paintBoard(v.board);
            table.querySelector('[data-square="' + sq + '"]')?.focus({preventScroll: true});
        }
        if (b.dataset.hand !== undefined) {
            const i = Number(b.dataset.hand), deselect = selected.has(i);
            if (!v.multi) selected.clear();
            if (deselect) selected.delete(i); else selected.add(i);
            for (const btn of $('roomHand').querySelectorAll('button')) {
                btn.setAttribute('aria-pressed', selected.has(Number(btn.dataset.hand)));
            }
            $('playCards').disabled = !selected.size;
        }
        if (b.id === 'playCards' && selected.size) {
            const cards = [...selected].map(i => v.hand[i].id);
            move(v.multi ? {cards} : {card: cards[0]});
        }
    });
    window.roomTable = {
        game, code, move, next, botSetting,
        close() {
            if (state?.seat === 0 && confirm('關閉房間並結束所有玩家的對局？')) command('leave');
        },
        failed(err) {
            console.error(err);
            error.textContent = '牌桌載入失敗，請重新整理以接回座位。';
        },
        connect(fn) {
            renderNative = r => {
                try {
                    fn(r.table, r.seat, r.seats, r);
                    $('roomLoading')?.remove();
                    const frame = $('roomTableFrame');
                    if (!frame.classList.contains('ready')) {
                        frame.classList.add('ready');
                        frame.focus({preventScroll: true});
                    }
                } catch (err) { window.roomTable.failed(err); }
            };
            if (state?.table) renderNative(state);
        },
    };

    function accept(r) {
        if (navigating || (state && state.version > r.version)) return;
        if (state?.version === r.version && state.seat === r.seat) return;
        state = r;
        const presence = $('roomPresence');
        if (presence) {
            const absent = (r.offline || []).map(i => label('human', i));
            presence.hidden = !absent.length;
            presence.textContent = absent.length ? absent.join('、') + '已離線，座位與回合會保留到本人回來。' : '';
        }
        if (r.seat !== null && remembered !== token) remember(token);
        if (r.phase === 'closed') {
            remember(null);
            renderNative = null;
            document.body.classList.remove('native-room');
            main.classList.remove('playing');
            table.replaceChildren();
            table.hidden = true; $('roomCard').hidden = false;
            panel.innerHTML = '<p>房間已關閉。</p><a class="play" href="/">回遊戲大廳</a>';
        } else if (r.phase === 'solo' && r.seat === 0) {
            navigating = true;
            const query = new URLSearchParams({solo: '1', seats: r.seats.length});
            if (r.botPlay) query.set('bot', r.botPlay);
            location.replace('/' + game + '?' + query);
        } else if (r.table) play(r);
        else waiting(r);
    }
    async function watch() {
        let offline = false;
        while (!navigating && state?.phase !== 'closed') {
            try {
                const requestedToken = token;
                const reply = await request('/api/rooms/' + code + (state?.seat != null ? '?since=' + state.version : ''));
                if (requestedToken !== token) continue;
                if (offline) { error.textContent = ''; offline = false; }
                accept(reply);
                if (state.seat === null) await wait(2200);
            } catch (err) {
                if (err.status === 404 || err.status === 410) {
                    accept({phase: 'closed', seat: null, version: (state?.version || 0) + 1});
                    return;
                }
                offline = true;
                error.textContent = '正在重新連線，恢復後會更新座位和牌面。';
                await wait(1500);
            }
        }
    }

    try {
        window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
        if (code) {
            try { remembered = localStorage.getItem('room-resume:' + code); } catch { /* Per-tab storage is enough to play. */ }
        }
        const key = code || 'draft:' + game;
        token = stored(key) || credential();
        stored(key, token);
        if (code) watch(); else setup();
    } catch {
        error.textContent = '瀏覽器無法保存座位，請允許本網站使用分頁儲存空間。';
    }
})();
