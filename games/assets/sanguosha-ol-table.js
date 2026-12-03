(() => {
    'use strict';
    const { Draft, heroes, byId, factions, defaultBotHeroes } = window.OlDraft;
    const F = window.SanguoshaFx,
        D = window.SanguoshaData;
    const $ = (id) => document.getElementById(id);
    const node = (tag, text, cls) => {
        const el = document.createElement(tag);
        if (text != null) el.textContent = text;
        if (cls) el.className = cls;
        return el;
    };
    const button = (text, fn, cls) => {
        const b = node('button', text, cls);
        b.type = 'button';
        b.onclick = fn;
        return b;
    };
    const artwork = (el, h) => {
        el.style.cssText = h ? F.heroArt({ olIndex: h.index }) : 'background:#495449';
    };
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const room = window.RoomTable;
    const seatName = (p, i) => (p.bot ? 'BOT ' : '玩家 ') + (i + 1);
    const searchHeroes = window.SanguoshaHeroSearch.index(heroes);
    const favoritesKey = 'sanguosha-ol-favorites',
        recentKey = 'sanguosha-ol-recent',
        botPoolKey = 'sanguosha-ol-bot-pool';
    const pageSize = 24,
        recentLimit = 8;
    // First-time players see a few standard generals from all four factions.
    const starters = [1, 5, 15, 17, 8, 12, 22, 23];
    function loadIds(key) {
        try {
            const ids = JSON.parse(localStorage.getItem(key));
            return Array.isArray(ids) ? [...new Set(ids.filter((id) => byId.has(id)))] : [];
        } catch {
            return [];
        }
    }
    function loadBotPool() {
        try {
            const raw = localStorage.getItem(botPoolKey);
            if (raw === null) return defaultBotHeroes.slice();
            const ids = JSON.parse(raw);
            if (Array.isArray(ids)) {
                const valid = [...new Set(ids.map(Number).filter((id) => byId.has(id)))];
                if (valid.length) return valid;
            }
        } catch {}
        return defaultBotHeroes.slice();
    }
    function saveIds(key, ids) {
        try {
            localStorage.setItem(key, JSON.stringify(ids));
        } catch {
            // The in-memory list still works when browser storage is unavailable.
        }
    }
    let favorites = loadIds(favoritesKey),
        recent = loadIds(recentKey).slice(0, recentLimit),
        botPool = loadBotPool(),
        botPoolView = 'allowed',
        botPoolQuery = '',
        publishingBotPool = false;
    function rosterBotPool() {
        if (room && view?.draft && (seat !== 0 || view.actor !== 0)) return view.botPool ?? defaultBotHeroes;
        return botPool;
    }
    async function publishBotPool() {
        if (!room || seat !== 0 || !view?.draft || view.actor !== 0 || busy || publishingBotPool) return;
        publishingBotPool = true;
        try {
            let requested;
            do {
                requested = botPool;
                const current = view.botPool;
                if (!current || (current.length === requested.length && current.every((id) => requested.includes(id)))) break;
                renderHero();
                await room.move({ type: 'botPool', ids: requested });
            } while (requested !== botPool && view?.draft && view.actor === 0);
        } finally {
            publishingBotPool = false;
            if (view?.draft) renderHero();
        }
    }
    function setBotPool(nextIds) {
        const valid = [...new Set(nextIds.map(Number).filter((id) => byId.has(id)))];
        botPool = valid.length ? valid : defaultBotHeroes.slice();
        saveIds(botPoolKey, botPool);
        draft?.setBotPool(botPool);
        updateBotPoolControls();
        renderRoster();
        if ($('botPoolDialog')?.open) renderBotPoolDialog();
        publishBotPool();
    }
    function updateBotPoolControls() {
        const canEdit = !room || (seat === 0 && (!view?.draft || view.actor === 0));
        if ($('botPoolBtn')) {
            $('botPoolBtn').hidden = !canEdit;
        }
        if ($('botPoolMenuBtn')) {
            $('botPoolMenuBtn').hidden = !canEdit;
            $('botPoolMenuBtn').textContent = 'BOT 允許武將（' + botPool.length + '）';
        }
        if ($('toggleBotHero')) $('toggleBotHero').hidden = !canEdit;
    }
    function rememberHero(id) {
        recent = [id, ...recent.filter((other) => other !== id)].slice(0, recentLimit);
        saveIds(recentKey, recent);
    }
    let linkedHero = byId.get(Number(new URLSearchParams(location.search).get('hero'))),
        query = '',
        collection = 'usual',
        page = 0,
        pendingPick = null;
    let draft,
        view,
        seat = 0,
        round = 0,
        pick = null,
        role = '主公',
        rules = {};
    let busy = false,
        engine,
        tick,
        localStamp = '',
        last = 0,
        playing = false,
        queue = [],
        stamps = new Map(),
        lastTime;
    let generation = 0,
        scoreSaved = false;
    let boardOpen = false;
    let soloSeed = 0,
        soloLog = [],
        soloCheckpoints = [],
        soloPendingCheckpoint = null,
        replaying = false;
    function hasUncommittedSelection() {
        return (
            soloPendingCheckpoint !== null &&
            !!(view?.controls?.some((c) => c.selected) || view?.prompt?.startsWith('【'))
        );
    }
    function canUndoSolo() {
        return (
            !room &&
            !replaying &&
            !busy &&
            !!engine &&
            !view?.draft &&
            (soloCheckpoints.length > 0 || hasUncommittedSelection())
        );
    }
    function updateUndoBtn() {
        if ($('undoBtn')) $('undoBtn').disabled = !canUndoSolo();
        if ($('undoOverBtn')) $('undoOverBtn').hidden = !(!room && view?.over && canUndoSolo());
    }
    const fx = new F.Effects($('overview'), $('fxLayer'), (cardOrId, as, back) => {
        if (back) return F.cardElement({ back: true });
        if (cardOrId && typeof cardOrId === 'object')
            return F.cardElement({ ...cardOrId, as: as || cardOrId.as });
        return F.cardElement({ name: as || '卡牌', as });
    });
    const read = (key, fallback) => {
        try {
            return localStorage.getItem('sanguosha-' + key) || fallback;
        } catch {
            return fallback;
        }
    };
    for (const [id, key, def] of [
        ['gap', 'action-gap', '1'],
        ['fxSource', 'fx-source', 'table']
    ]) {
        $(id).value = read(key, def);
        $(id).onchange = () => {
            try {
                localStorage.setItem('sanguosha-' + key, $(id).value);
            } catch {}
        };
    }
    $('sound').checked = read('fx-audio', 'off') === 'on';
    $('sound').onchange = () => {
        try {
            localStorage.setItem('sanguosha-fx-audio', $('sound').checked ? 'on' : 'off');
        } catch {}
    };
    function showError(error) {
        $('error').textContent = error.message || String(error);
    }
    function reset() {
        generation++;
        clearInterval(tick);
        fx.reset();
        queue = [];
        last = 0;
        stamps = new Map();
        playing = false;
        lastTime = null;
        localStamp = '';
        engine = null;
        view = null;
        busy = false;
        scoreSaved = false;
        boardOpen = false;
        soloSeed = 0;
        soloLog = [];
        soloCheckpoints = [];
        soloPendingCheckpoint = null;
        replaying = false;
        updateUndoBtn();
        setBoardOpen(false);
        pick = linkedHero?.id ?? null;
        query = linkedHero?.name || '';
        linkedHero = null;
        pendingPick = null;
        collection = 'usual';
        page = 0;
        $('search').value = query;
        $('pack').value = '';
        $('error').textContent = '';
        $('action').textContent = '';
        $('elapsed').textContent = '';
        $('currentUse').hidden = true;
        $('center').replaceChildren();
        $('choicePanel').replaceChildren();
        $('choicePanel').hidden = true;
        $('battle').hidden = true;
        $('draft').hidden = false;
        $('core').hidden = true;
        delete $('core').dataset.seed;
        $('core').removeAttribute('src');
        $('screen').hidden = true;
        $('screen').removeAttribute('src');
        document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    }
    function localStart() {
        if (draft) window.GameRecorder?.end();
        reset();
        draft = new Draft(['human', 'bot', 'bot', 'bot'], botPool);
        updateBotPoolControls();
        round++;
        window.GameRecorder?.begin(() => ({
            game: 'sanguosha-ol',
            rulesVersion: 1,
            players: draft.seats,
            ...engine?.record(),
            finished: !!view?.over
        }));
        renderDraft(draft.view(0));
    }
    function showSkills(target, items) {
        target.replaceChildren(
            ...items.map(([name, description]) => {
                const el = node('p');
                el.append(node('b', name), document.createTextNode(description || ''));
                return el;
            })
        );
    }
    function renderDraft(v) {
        view = v;
        updateBotPoolControls();
        const myTurn = v.actor === seat;
        $('draftStatus').textContent = myTurn
            ? '選擇身分和武將後確認出陣。'
            : '等候玩家 ' + (v.actor + 1) + ' 選將。';
        $('draftSeats').replaceChildren(
            ...v.players.map((p, i) => {
                const li = node('li');
                li.append(
                    node('span', seatName(p, i) + (seat === i ? '（你）' : '')),
                    node('b', p.role || '待選', 'identity')
                );
                return li;
            })
        );
        if (myTurn && !v.roles.includes(role)) role = v.roles[0];
        if (!myTurn && v.players[seat].role) role = v.players[seat].role;
        for (const b of $('roles').children) b.disabled = !myTurn || !v.roles.includes(b.dataset.role);
        renderRoster();
    }
    function renderRoster() {
        if (!view?.draft) return;
        const pack = $('pack').value;
        const botOnly = collection === 'bot';
        const all = !botOnly && (collection === 'all' || !!query.trim() || !!pack);
        const allowed = new Set(rosterBotPool());
        $('usualHeroes').setAttribute('aria-pressed', !all && !botOnly);
        $('botHeroes').setAttribute('aria-pressed', botOnly);
        $('botHeroes').textContent = 'BOT 允許武將（' + allowed.size + '）';
        $('allHeroes').setAttribute('aria-pressed', all);
        const searchLabel = botOnly ? '搜尋 BOT 允許武將或技能' : '搜尋全部武將或技能';
        $('search').placeholder = searchLabel;
        $('search').setAttribute('aria-label', searchLabel);

        let groups;
        if (all || botOnly) {
            const matches = searchHeroes(query, pack);
            groups = [['', matches.filter((h) => !botOnly || allowed.has(h.id)).map((h) => h.id)]];
        } else {
            groups = favorites.length || recent.length
                ? [['我的最愛', favorites], ['最近出陣', recent.filter((id) => !favorites.includes(id))]]
                : [['入門武將', starters]];
            const shown = new Set(groups.flatMap(([, ids]) => ids));
            groups.push(['BOT 允許武將', [...allowed].filter((id) => !shown.has(id))]);
        }
        const list = groups.flatMap(([heading, ids]) => ids.map((id) => ({ heading, id })));
        const pages = Math.max(1, Math.ceil(list.length / pageSize));
        page = Math.min(page, pages - 1);
        const visible = list.slice(page * pageSize, (page + 1) * pageSize);
        const ownId = view.players[seat].id;
        const available = view.actor === seat ? new Set(view.heroes) : null;
        const canPreview = (id) => !ownId && (!available || available.has(id));
        if (ownId) pick = ownId;
        else if (!visible.some(({ id }) => id === pick && canPreview(id))) {
            pick = visible.find(({ id }) => canPreview(id))?.id ?? null;
        }

        const grid = $('generals'),
            focused = document.activeElement.closest('#generals [data-id]')?.dataset.id;
        const items = document.createDocumentFragment();
        let section;
        for (const { heading, id } of visible) {
            if (heading && heading !== section) items.append(node('h3', heading, 'ol-group'));
            section = heading;
            const hero = byId.get(id),
                b = node('button', null, 'hero-tile');
            b.type = 'button';
            b.dataset.id = id;
            b.dataset.hero = hero.name;
            b.disabled = !canPreview(id);
            b.setAttribute('aria-pressed', pick === id);
            const labels = [hero.name];
            if (allowed.has(id)) {
                const badge = node('span', 'BOT', 'ol-bot-badge');
                badge.title = 'BOT 允許武將';
                b.append(badge);
                labels.push(badge.title);
            }
            if (favorites.includes(id)) {
                b.classList.add('ol-favorite');
                labels.push('最愛武將');
            }
            b.setAttribute('aria-label', labels.join('，'));
            const pic = node('span', null, 'portrait');
            artwork(pic, hero);
            b.append(pic, node('strong', hero.name));
            items.append(b);
        }
        grid.replaceChildren(items);
        if (focused) {
            const target =
                grid.querySelector('[data-id="' + focused + '"]:enabled') ||
                grid.querySelector('button:enabled') ||
                $('search');
            target.focus({ preventScroll: true });
        }
        $('count').textContent = '共 ' + list.length + ' 位';
        $('noHeroes').hidden = list.length !== 0;
        $('rosterPages').hidden = pages < 2;
        $('prevPage').disabled = page === 0;
        $('nextPage').disabled = page + 1 === pages;
        $('pageNumber').textContent = page + 1 + ' / ' + pages;
        renderHero();
    }
    function renderHero() {
        const h = byId.get(pick);
        const myTurn = view.actor === seat;
        for (const b of $('roles').children) b.setAttribute('aria-pressed', b.dataset.role === role);
        $('confirmDraft').disabled = busy || publishingBotPool || !myTurn || !view.heroes.includes(pick);
        $('heroPanel').hidden = !h;
        $('godFaction').hidden = h?.faction !== '神';
        if (!h) {
            $('heroName').textContent = '';
            $('skills').replaceChildren();
            return;
        }
        artwork($('draftPortrait'), h);
        $('heroName').textContent = h.name;
        $('origin').textContent = h.pack + ' · ' + h.faction;
        const bonus = role === '主公' ? 1 : 0;
        $('heroHealth').textContent =
            '體力 ' + (h.hp + bonus) + ' / ' + (h.max + bonus) + (bonus ? '（主公 +1）' : '');
        const favorite = favorites.includes(pick);
        $('favoriteHero').textContent = favorite ? '★ 已加入最愛' : '☆ 加入最愛';
        $('favoriteHero').setAttribute('aria-pressed', favorite);
        $('favoriteHero').setAttribute('aria-label', h.name + '的最愛標記');
        $('favoriteHero').title = favorite ? '從最愛移除' : '加入最愛';
        const botAllowed = rosterBotPool().includes(pick);
        if ($('toggleBotHero')) {
            $('toggleBotHero').textContent = botAllowed ? '✓ 已允許 BOT 使用' : '+ 允許 BOT 使用';
            $('toggleBotHero').setAttribute('aria-pressed', botAllowed);
            $('toggleBotHero').title = botAllowed ? '從 BOT 允許武將移除' : '加入 BOT 允許武將';
        }
        $('faction').disabled = !myTurn;
        showSkills(
            $('skills'),
            h.skills.map((name, i) => [name, rules[pick]?.[i]])
        );
    }
    function localPoll() {
        try {
            const s = engine.view(0),
                stamp = JSON.stringify([
                    s.actor,
                    s.active,
                    s.phase,
                    s.turnPhase,
                    s.events.length,
                    s.controls,
                    s.prompt,
                    s.hand,
                    s.needsBoard,
                    s.over,
                    s.players.map((p) => [
                        p.hp,
                        p.max,
                        p.alive,
                        p.dying,
                        p.chained,
                        p.faceDown,
                        p.handCount,
                        p.equip.length,
                        p.judges.length,
                        p.marks
                    ])
                ]);
            if (stamp === localStamp) return;
            localStamp = stamp;
            renderBattle(s);
        } catch (error) {
            clearInterval(tick);
            showError(error);
        }
    }
    async function localBattle() {
        soloSeed = (Math.random() * 0x100000000) >>> 0;
        soloLog = [];
        soloCheckpoints = [];
        soloPendingCheckpoint = null;
        const frame = $('core');
        frame.dataset.seed = String(soloSeed);
        const loaded = new Promise((resolve, reject) => {
            frame.onload = resolve;
            frame.onerror = () => reject(Error('無法開啟牌桌。'));
        });
        frame.src = '/assets/noname/frame.html';
        await loaded;
        engine = frame.contentWindow.OlEngine;
        if (!engine) throw Error('無法載入無名殺核心，請重新整理。');
        frame.hidden = false;
        await engine.start(draft.seats);
        localPoll();
        tick = setInterval(localPoll, 180);
    }
    async function undoSolo() {
        if (!canUndoSolo()) return;
        const targetLen =
            soloCheckpoints.length > 0 ? soloCheckpoints.pop() : soloPendingCheckpoint;
        if (targetLen == null) return;
        const wasOver = scoreSaved || !!view?.over;
        replaying = true;
        busy = true;
        generation++;
        clearInterval(tick);
        fx.reset();
        queue = [];
        playing = false;
        scoreSaved = false;
        soloPendingCheckpoint = null;
        const prefix = soloLog.slice(0, targetLen);
        soloLog = prefix.slice();
        $('prompt').textContent = '正在悔牌還原牌局…';
        updateUndoBtn();
        try {
            const frame = $('core');
            frame.dataset.seed = String(soloSeed);
            const loaded = new Promise((resolve, reject) => {
                frame.onload = resolve;
                frame.onerror = () => reject(Error('無法開啟牌桌。'));
            });
            if (frame.getAttribute('src')) frame.contentWindow.location.reload();
            else frame.src = '/assets/noname/frame.html';
            await loaded;
            engine = frame.contentWindow.OlEngine;
            if (!engine) throw Error('無法載入無名殺核心，請重新整理。');
            frame.hidden = false;
            await engine.setFastForward?.(true);
            await engine.start(draft.seats);
            for (const step of prefix) {
                const deadline = performance.now() + 8000;
                let usedRev = null;
                while (performance.now() < deadline) {
                    const st = engine.status();
                    if (st.over) break;
                    if (st.actor === seat && engine.act(step.index, seat, st.revision, step.label)) {
                        usedRev = st.revision;
                        break;
                    }
                    await pause(8);
                }
                if (usedRev !== null && step.advance) {
                    const advDeadline = performance.now() + 8000;
                    while (performance.now() < advDeadline) {
                        const st2 = engine.status();
                        if (st2.over || st2.actor !== seat || st2.revision !== usedRev) break;
                        await pause(8);
                    }
                } else {
                    await pause(8);
                }
            }
            const settleDeadline = performance.now() + 8000;
            while (performance.now() < settleDeadline) {
                const st = engine.status();
                if (st.over || st.actor === seat) break;
                await pause(10);
            }
            await engine.setFastForward?.(false);
            if (wasOver) window.GameRecorder?.reopen?.();
            const s = engine.view(0);
            last = s.events.at(-1)?.id || 0;
            localStamp = '';
            replaying = false;
            busy = false;
            renderBattle(s, true);
            $('action').textContent = wasOver
                ? '已撤銷結算並悔牌，回到上一步操作之前'
                : '已悔牌，回到上一步操作之前';
            tick = setInterval(localPoll, 180);
        } catch (error) {
            replaying = false;
            busy = false;
            showError(error);
        } finally {
            updateUndoBtn();
        }
    }
    async function submit(move) {
        if (busy) return;
        busy = true;
        const isDraft = view?.draft;
        if (isDraft) {
            $('confirmDraft').disabled = true;
            $('draftStatus').textContent = '正在確認出陣…';
        } else if (room) {
            $('battle').setAttribute('aria-busy', 'true');
            $('prompt').textContent = '正在送出操作…';
        }
        try {
            if (room) {
                if (isDraft) pendingPick = move.id;
                await room.move(move);
            } else if (isDraft && draft.choose(seat, move)) {
                rememberHero(move.id);
                await localBattle();
            } else if (!isDraft && engine) {
                const beforeLen = soloLog.length;
                const oldRevision = view.revision;
                const label = view.controls[move.index]?.label;
                const ok = engine.act(move.index, seat, oldRevision, label);
                localPoll();
                if (ok) {
                    if (soloPendingCheckpoint === null) soloPendingCheckpoint = beforeLen;
                    const entry = { index: move.index, label, advance: false };
                    soloLog.push(entry);
                    const gen = generation;
                    pause(25).then(() => {
                        if (gen !== generation || !engine || replaying) return;
                        const st = engine.status();
                        const advance = Boolean(st.over || st.actor !== seat || st.revision !== oldRevision);
                        entry.advance = advance;
                        if (advance && soloPendingCheckpoint !== null) {
                            soloCheckpoints.push(soloPendingCheckpoint);
                            soloPendingCheckpoint = null;
                        }
                        updateUndoBtn();
                    });
                }
            }
        } catch (error) {
            showError(error);
        } finally {
            busy = false;
            $('battle').removeAttribute('aria-busy');
            if (view?.draft) renderDraft(view);
            else if (room && view) renderPrompt(view);
            updateUndoBtn();
        }
    }
    function history() {
        const rows = (view?.events || [])
            .slice()
            .reverse()
            .map((e) => {
                const p = node('p');
                const t = stamps.get(e.id);
                p.append(
                    node('time', t != null ? '+' + t.toFixed(1) + ' 秒' : (e.at / 1000).toFixed(1) + ' 秒'),
                    document.createTextNode(e.text)
                );
                return p;
            });
        $('entries').replaceChildren(...rows);
    }
    async function present() {
        if (playing) return;
        const current = generation;
        playing = true;
        while (queue.length && current === generation) {
            if (view?.actor === seat && queue.length > 2) {
                queue.splice(0, queue.length - 2);
            }
            const e = queue.shift(),
                now = performance.now(),
                interval = lastTime == null ? null : (now - lastTime) / 1000;
            if (interval != null) stamps.set(e.id, interval);
            lastTime = now;
            $('action').textContent = e.text;
            $('elapsed').textContent = interval == null ? '' : '距上一動作 ' + interval.toFixed(1) + ' 秒';
            if ($('history').open) history();
            if (!view) break;
            const v = {
                ...view,
                players: view.players.map((p, i) => ({
                    ...p,
                    i,
                    hero: p.name,
                    art: p.id ? { olIndex: byId.get(p.id).index } : { hidden: true }
                }))
            };
            const baseGap = (Number($('gap').value) || 1) * 1000;
            const pace =
                view.actor === seat
                    ? Math.min(380, baseGap * 0.5)
                    : e.kind === 'phase'
                      ? Math.min(260, baseGap * 0.4)
                      : queue.length > 3
                        ? Math.min(520, baseGap * 0.65)
                        : baseGap;
            await Promise.all([
                pause(pace),
                fx.play(e, v, seat, $('sound').checked, $('fxSource').value === 'original').catch(showError)
            ]);
        }
        if (current === generation) playing = false;
    }
    function setBoardOpen(open) {
        const field = open ? $('olField') : $('overview');
        if (fx.field !== field) {
            fx.reset();
            fx.field = field;
            field.append(fx.layer);
        }
        $('olField').classList.toggle('ol-stowed', !open);
        $('olField').inert = !open;
        $('boardToggle').setAttribute('aria-expanded', open);
        $('boardToggle').textContent = open ? '收起原始牌桌' : '展開原始牌桌';
    }
    function fitHand() {
        const hand = $('hand'),
            n = hand.children.length;
        if (n < 2) {
            hand.style.removeProperty('--card-gap');
            return;
        }
        const first = hand.firstElementChild;
        if (!first || !first.classList.contains('playing-card')) return;
        const width = first.getBoundingClientRect().width;
        if (!width) return;
        const gap = Math.min(4, Math.max(22 - width, (hand.clientWidth - width - 6) / (n - 1) - width));
        hand.style.setProperty('--card-gap', gap + 'px');
    }
    function renderLane(v) {
        const recent = [];
        for (let i = v.events.length - 1; i >= 0 && recent.length < 4; i--) {
            const e = v.events[i];
            if (e.kind === 'phase' || e.kind === 'deal') break;
            if (e.kind === 'card' || e.kind === 'response' || e.kind === 'judge') recent.unshift(e);
        }
        const items = recent.map((e, idx) => {
            const who = e.who || (e.seat != null ? v.players[e.seat]?.name : '') || '';
            let verb = '',
                what = '';
            const name = e.as || e.cardFace?.name || '';
            if (e.kind === 'card') {
                if (e.recast) what = '重鑄';
                else if (D.slot(name)) what = '裝備';
                else if (['南蠻入侵', '萬箭齊發', '五穀豐登', '桃園結義'].includes(name)) {
                    verb = '對';
                    what = '全場';
                } else if (e.targetNames?.length) {
                    if (e.targets?.length === 1 && e.targets[0] === e.seat) what = '對自己';
                    else {
                        verb = '對';
                        what = e.targetNames.join('、');
                    }
                } else if (name === '閃') what = '出閃';
                else if (name === '無懈可擊') what = '無懈抵銷';
                else what = '使用';
            } else if (e.kind === 'response') {
                if (e.targetNames?.length) {
                    verb = '對';
                    what = e.targetNames.join('、');
                } else what = '打出' + name;
            } else if (e.kind === 'judge') {
                what = (e.skill || '判定') + '判定';
            }
            const spec = e.cardFace ? { ...e.cardFace, as: e.recast ? '' : e.as } : { name, as: name };
            return F.laneCard({ ...spec, who, verb, what, past: idx < recent.length - 1 });
        });
        $('center').replaceChildren(...items);
    }
    function renderPrompt(v) {
        $('prompt').textContent = v.over
            ? v.winner + ' · 對局結束'
            : v.actor === seat
              ? (v.needsBoard ? '請在下方展開的原始牌桌操作 · ' : '') +
                (v.prompt || '選擇手牌、技能或結束回合')
              : v.actor >= 0
                ? '等候 ' + v.players[v.actor].name + ' 操作…'
                : v.active >= 0 && v.players[v.active]
                  ? v.players[v.active].name + ' 回合進行中…'
                  : '牌桌結算中…';
    }
    function renderSeatButton(p, i, pos, v, controls) {
        const h = byId.get(p.id);
        const target = controls.find((c) => c.kind === 'target' && c.seat === i);
        const confirm = controls.find((c) => c.kind === 'confirm');
        const isActive = v.active === i && p.alive && !v.over;
        const isResponding = v.actor === i && v.active !== i && p.alive && !v.over;
        const b = button(
            '',
            () => {
                if (target) {
                    if (
                        target.selected &&
                        confirm &&
                        !controls.some((c) => c.kind === 'target' && !c.selected)
                    )
                        return submit({ index: confirm.index });
                    return submit({ index: target.index });
                }
                $('detailName').textContent = p.name + ' · ' + p.role + ' · ' + p.faction;
                showSkills($('detailText'), [
                    ...p.skills,
                    ['裝備', p.equip.join('、') || '無'],
                    ['判定', p.judges.join('、') || '無']
                ]);
                $('detail').showModal();
            },
            [
                'ol-seat',
                pos === 'self' ? 'is-self' : 'is-rival',
                isActive ? 'active' : '',
                isResponding ? 'responding' : '',
                p.alive ? (p.dying ? 'dying' : '') : 'dead',
                p.faceDown ? 'face-down' : ''
            ]
                .filter(Boolean)
                .join(' ')
        );
        b.dataset.seat = i;
        b.dataset.pos = pos;
        if (p.faction) b.dataset.faction = p.faction;
        if (target) {
            b.classList.add('ol-target');
            b.setAttribute('aria-pressed', target.selected);
        }
        b.setAttribute('aria-current', v.active === i);

        const face = node('span', null, 'ol-face portrait');
        artwork(face, h);
        b.append(face);

        const banner = node('span', null, 'ol-faction-strip');
        banner.setAttribute('aria-hidden', 'true');
        banner.append(node('small', p.faction || ''), document.createTextNode(p.name));
        b.append(banner);

        if (p.role) {
            const badge = node('span', p.role, 'identity');
            badge.dataset.camp = D.camps[p.role] || '';
            badge.setAttribute('aria-hidden', 'true');
            b.append(badge);
        }

        const judges = p.judgeNames || p.judges || [];
        if (judges.length) {
            const jWrap = node('span', null, 'judge-badges');
            jWrap.setAttribute('aria-hidden', 'true');
            for (const j of judges) {
                const pill = node('i', F.judgeShort(j), 'judge-pill');
                pill.title = j;
                jWrap.append(pill);
            }
            b.append(jWrap);
        }

        if (p.alive && p.max > 0 && p.max <= 10) {
            const life = node('span', null, 'life');
            life.setAttribute('aria-hidden', 'true');
            for (let k = 0; k < p.max; k++) {
                life.append(node('i', null, 'jade' + (k < p.hp ? '' : ' spent')));
            }
            b.append(life);
        }

        const equips = (p.equipNames || p.equip || []).map((n) => F.equipShort(n));
        if (equips.length) {
            const eWrap = node('span', null, 'equip-strip');
            eWrap.setAttribute('aria-hidden', 'true');
            for (const eq of equips) eWrap.append(node('i', eq));
            b.append(eWrap);
        }

        if (p.marks?.length) {
            const mWrap = node('span', null, 'conditions');
            mWrap.setAttribute('aria-hidden', 'true');
            for (const mk of p.marks) mWrap.append(node('i', mk));
            b.append(mWrap);
        }

        if (p.chained) {
            const chain = node('span', null, 'linked');
            chain.setAttribute('aria-hidden', 'true');
            b.append(chain);
        }

        const text = node('span', null, 'ol-seat-info');
        text.append(
            node('strong', p.name + ' · ' + p.role),
            node('small', (p.alive ? '體力 ' + p.hp + '/' + p.max : '陣亡') + ' · 手牌 ' + p.handCount)
        );
        if (target)
            text.append(node('span', target.selected ? '✓ 已選目標' : '點此指定', 'ol-target-label'));
        else if (i === seat) text.append(node('span', '你', 'ol-self'));
        else if (p.alive && p.dying) text.append(node('span', '瀕死求桃…', 'ol-target-label'));
        else if (isResponding) text.append(node('span', '回應中…', 'ol-target-label'));
        b.append(text);

        if (!p.alive || p.dying || p.faceDown) {
            const seal = node(
                'span',
                !p.alive ? (p.role || '') + '陣亡' : p.dying ? '救我…' : '翻面',
                'seal'
            );
            seal.setAttribute('aria-hidden', 'true');
            b.append(seal);
        }
        return b;
    }
    function renderBattle(v, joining = false) {
        view = v;
        $('draft').hidden = true;
        $('battle').hidden = false;
        const roundLabel = '第 ' + (v.roundNo || 1) + ' 輪';
        const deckLabel = '牌堆 ' + v.deck + (v.discard != null ? ' · 棄牌 ' + v.discard : '');
        $('statusLine').textContent = v.over
            ? v.winner + ' · 對局結束'
            : roundLabel + ' · ' + (v.players[v.active]?.name ? v.players[v.active].name + '回合' : '牌堆 ' + v.deck);
        $('tableRound').textContent = roundLabel;
        F.renderPhaseBar($('phaseStrip'), v.over ? '' : v.turnPhase || '');
        $('tableDeck').textContent = deckLabel;
        const controls = (v.controls || []).map((c, index) => ({ ...c, index }));
        const hasTargetChoice = controls.some((c) => c.kind === 'target');
        $('overview').classList.toggle('is-targeting', hasTargetChoice);

        const order = [
            [(seat + 3) % 4, 'left'],
            [(seat + 2) % 4, 'top'],
            [(seat + 1) % 4, 'right'],
            [seat, 'self']
        ];
        $('seats').replaceChildren(
            ...order.map(([idx, pos]) => renderSeatButton(v.players[idx], idx, pos, v, controls))
        );

        renderLane(v);

        const dialogChoices = controls.filter((c) => c.dialogCard);
        const choicePanel = $('choicePanel');
        choicePanel.replaceChildren();
        choicePanel.hidden = !dialogChoices.length;
        if (dialogChoices.length) {
            const confirm = controls.find((c) => c.kind === 'confirm');
            const heading = node('h3', (v.prompt || '選擇卡牌').split(/[，。·]/)[0]);
            const row = node('div', null, 'fx-panel-cards');
            for (const c of dialogChoices) {
                const b = button(
                    '',
                    () => {
                        if (c.selected && confirm) return submit({ index: confirm.index });
                        submit({ index: c.index });
                    },
                    'zone-card'
                );
                b.setAttribute('aria-pressed', !!c.selected);
                b.title = (c.zone ? c.zone + ' · ' : '') + c.label;
                b.setAttribute('aria-label', b.title);
                const cardEl = F.cardElement(c.dialogCard.back ? { back: true } : c.dialogCard);
                if (c.zone) {
                    const z = node('small', c.zone.replace(/區$/, ''), 'zone-tag');
                    cardEl.append(z);
                }
                b.append(cardEl);
                row.append(b);
            }
            choicePanel.append(heading, row);
        }

        const mePlayer = v.players[seat];
        const eqList = mePlayer?.equipSlots || [];
        const baseSlots = ['武器', '防具', '+1馬', '-1馬'];
        if (eqList.some((e) => e.slot === '寶物')) baseSlots.push('寶物');
        $('myEquips').replaceChildren(
            ...baseSlots.map((slotName) => {
                const item = eqList.find((e) => e.slot === slotName);
                const ctrl = item
                    ? controls.find(
                          (c) =>
                              c.kind === 'equip' &&
                              (c.equipIndex === item.equipIndex || c.equipName === item.name)
                      )
                    : null;
                const el = ctrl
                    ? button('', () => submit({ index: ctrl.index }), 'ol-equip-slot is-filled is-selectable')
                    : node('div', null, 'ol-equip-slot ' + (item ? 'is-filled' : 'is-empty'));
                if (ctrl) el.setAttribute('aria-pressed', !!ctrl.selected);
                el.append(
                    node('small', slotName, 'ol-slot-tag'),
                    node(
                        'strong',
                        item
                            ? (item.pip ? item.pip + ' ' : '') +
                                  item.name +
                                  (D.weapon?.[item.name] ? ' · 距' + D.weapon[item.name] : '') +
                                  (ctrl?.as ? '（當' + ctrl.as + '）' : '')
                            : '—',
                        'ol-slot-name'
                    )
                );
                if (item) el.title = slotName + '：' + (item.pip || '') + item.name;
                return el;
            })
        );

        const confirmCtrl = controls.find((c) => c.kind === 'confirm');
        const multiCardMode = v.prompt?.startsWith('龍魂') || v.prompt?.startsWith('棄牌階段');
        $('hand').replaceChildren(
            ...v.hand.map((label, i) => {
                const c = controls.find((choice) => choice.kind === 'hand' && choice.handIndex === i);
                const face = v.handFaces?.[i];
                const srText = face ? face.name + '【' + face.pip + '】' : label;
                const cardEl = F.cardElement(
                    face
                        ? { ...face, as: c?.as || '', srText }
                        : { name: label, as: c?.as || '', srText }
                );
                const b = button(
                    '',
                    () => {
                        if (!c) return;
                        if (
                            c.selected &&
                            confirmCtrl &&
                            !multiCardMode &&
                            !controls.some((x) => x.kind === 'target' && !x.selected)
                        ) {
                            return submit({ index: confirmCtrl.index });
                        }
                        submit({ index: c.index });
                    },
                    cardEl.className + ' ol-card sg-handcard' + (!c ? ' inactive' : '')
                );
                b.style.cssText = cardEl.style.cssText;
                b.append(...cardEl.childNodes);
                b.dataset.hand = i;
                b.disabled = !c;
                b.title = srText + (c?.as ? '（當' + c.as + '）' : '');
                b.setAttribute('aria-label', b.title);
                b.setAttribute('aria-pressed', !!c?.selected);
                return b;
            })
        );
        if (!v.hand.length) $('hand').replaceChildren(node('span', '沒有手牌', 'ol-empty-hand'));
        fitHand();

        if (room) {
            $('screen').hidden = !v.screen;
            if (v.screen) $('screen').src = v.screen;
            else $('screen').removeAttribute('src');
            $('waiting').hidden = !!v.screen;
            $('waiting').textContent = v.over
                ? v.winner + '勝利'
                : v.actor >= 0
                  ? '等候 ' + v.players[v.actor].name + ' 操作'
                  : '結算中';
        }
        renderPrompt(v);
        const skills = [],
            commands = [];
        const translated = { 结束回合: '結束回合', AI代选: 'AI 代選' };
        const selectedPlayable = controls.find((c) => (c.kind === 'hand' || c.kind === 'equip') && c.selected);
        const hideEndTurn = !!(selectedPlayable && v.prompt?.includes('出牌階段'));
        for (const c of controls) {
            if (c.kind === 'hand' || c.kind === 'target' || c.dialogCard) continue;
            let label = translated[c.label] || c.label;
            if (hideEndTurn && label === '結束回合') continue;
            if (c.kind === 'equip')
                label = '裝備 · ' + (c.equipName || label) + (c.as ? '（當' + c.as + '）' : '');
            if (c.kind === 'skill') label = '發動【' + label + '】';
            const cls =
                c.kind === 'confirm'
                    ? 'gold'
                    : label === '結束回合'
                      ? 'quiet end-turn-btn'
                      : 'quiet';
            const b = button(label, () => submit({ index: c.index }), cls);
            if (c.kind) b.dataset.kind = c.kind;
            b.setAttribute('aria-pressed', c.selected);
            (c.kind === 'skill' ? skills : commands).push(b);
        }
        if (selectedPlayable && !controls.some((c) => c.kind === 'cancel')) {
            const unselect = button('取消選牌', () => submit({ index: selectedPlayable.index }), 'quiet');
            unselect.dataset.kind = 'cancel';
            commands.push(unselect);
        }
        $('skillActions').replaceChildren(...skills);
        $('actions').replaceChildren(...commands);
        setBoardOpen(boardOpen || !!v.needsBoard);
        $('boardToggle').hidden = !!v.needsBoard;
        const fresh = v.events.filter((e) => e.id > last);
        const card = v.events.findLast((e) => e.kind === 'card' || e.kind === 'response');
        $('currentUse').hidden = !card;
        $('useText').textContent = card?.text || '';
        last = v.events.at(-1)?.id || 0;
        if (joining) {
            const e = v.events.at(-1);
            $('action').textContent = e?.text || '';
        } else {
            queue.push(...fresh.filter((e) => e.kind !== 'log'));
            present();
        }
        if (v.over && !scoreSaved) {
            scoreSaved = true;
            if (!room) window.GameRecorder?.end();
        }
        $('next').hidden = !v.over || seat !== 0;
        updateUndoBtn();
        if ($('history').open) history();
    }
    for (const p of new Set(heroes.map((h) => h.pack))) {
        $('pack').add(new Option(p, p));
        $('botPoolPack')?.add(new Option(p, p));
    }
    function filteredBotCandidates() {
        const pack = $('botPoolPack')?.value || '';
        const matched = searchHeroes(botPoolQuery, pack);
        if (botPoolView === 'allowed') {
            const allowedSet = new Set(botPool);
            return matched.filter((h) => allowedSet.has(h.id));
        }
        return matched;
    }
    function renderBotPoolDialog() {
        const allowedSet = new Set(botPool);
        const list = filteredBotCandidates();
        $('botPoolSummary').textContent =
            '目前已允許 BOT 使用 ' +
            botPool.length +
            ' 位武將。可選人數不足時，由標準包補位。';
        const showAll = botPoolView === 'all';
        $('botViewAllowed').setAttribute('aria-pressed', !showAll);
        $('botViewAll').setAttribute('aria-pressed', showAll);
        const frag = document.createDocumentFragment();
        for (const h of list) {
            const on = allowedSet.has(h.id);
            const item = node('button', null, 'bot-pool-item');
            item.type = 'button';
            item.dataset.botId = h.id;
            item.setAttribute('aria-pressed', on);
            const pic = node('span', null, 'mini-art');
            artwork(pic, h);
            const meta = node('span', null, 'meta');
            meta.append(
                node('strong', (on ? '✓ ' : '+ ') + h.name),
                node('small', h.pack + ' · ' + h.faction)
            );
            item.append(pic, meta);
            frag.append(item);
        }
        if (!list.length) {
            frag.append(node('p', '沒有符合條件的武將。', 'bot-pool-summary'));
        }
        $('botPoolList').replaceChildren(frag);
    }
    function openBotPoolDialog() {
        renderBotPoolDialog();
        $('botPoolDialog').showModal();
    }
    function showPage(number = 0) {
        page = number;
        renderRoster();
        $('generals').scrollTop = 0;
    }
    window.SanguoshaHeroSearch.onCommit($('search'), (value) => {
        if (query === value) return;
        query = value;
        showPage();
    });
    $('pack').onchange = () => showPage();
    $('usualHeroes').onclick = () => {
        collection = 'usual';
        $('search').value = query = '';
        $('pack').value = '';
        showPage();
    };
    $('botHeroes').onclick = () => {
        collection = 'bot';
        $('search').value = query = '';
        $('pack').value = '';
        showPage();
    };
    $('allHeroes').onclick = () => {
        collection = 'all';
        showPage();
    };
    $('prevPage').onclick = () => showPage(page - 1);
    $('nextPage').onclick = () => showPage(page + 1);
    $('generals').onclick = (event) => {
        const b = event.target.closest('[data-id]');
        if (!b || b.disabled || !view?.draft) return;
        $('generals').querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', false);
        pick = Number(b.dataset.id);
        b.setAttribute('aria-pressed', true);
        renderHero();
    };
    $('favoriteHero').onclick = () => {
        if (!byId.has(pick)) return;
        favorites = favorites.includes(pick) ? favorites.filter((id) => id !== pick) : [pick, ...favorites];
        saveIds(favoritesKey, favorites);
        renderRoster();
    };
    if ($('toggleBotHero')) {
        $('toggleBotHero').onclick = () => {
            if (!byId.has(pick)) return;
            const next = botPool.includes(pick)
                ? botPool.filter((id) => id !== pick)
                : [...botPool, pick];
            if (!next.length) return;
            setBotPool(next);
        };
    }
    if ($('botPoolBtn')) $('botPoolBtn').onclick = openBotPoolDialog;
    if ($('botPoolMenuBtn')) $('botPoolMenuBtn').onclick = () => {
        document.querySelector('.table-menu')?.removeAttribute('open');
        openBotPoolDialog();
    };
    if ($('botPoolSearch')) {
        window.SanguoshaHeroSearch.onCommit($('botPoolSearch'), (val) => {
            botPoolQuery = val;
            renderBotPoolDialog();
        });
    }
    if ($('botPoolPack')) $('botPoolPack').onchange = renderBotPoolDialog;
    if ($('botViewAllowed')) {
        $('botViewAllowed').onclick = () => {
            botPoolView = 'allowed';
            $('botPoolSearch').value = botPoolQuery = '';
            $('botPoolPack').value = '';
            renderBotPoolDialog();
        };
    }
    if ($('botViewAll')) {
        $('botViewAll').onclick = () => {
            botPoolView = 'all';
            renderBotPoolDialog();
        };
    }
    if ($('botPoolList')) {
        $('botPoolList').onclick = (e) => {
            const b = e.target.closest('[data-bot-id]');
            if (!b) return;
            const id = Number(b.dataset.botId);
            const next = botPool.includes(id) ? botPool.filter((x) => x !== id) : [...botPool, id];
            if (!next.length) return;
            setBotPool(next);
        };
    }
    if ($('botAddFiltered')) {
        $('botAddFiltered').onclick = () => {
            const ids = filteredBotCandidates().map((h) => h.id);
            if (ids.length) setBotPool([...botPool, ...ids]);
        };
    }
    if ($('botRemoveFiltered')) {
        $('botRemoveFiltered').onclick = () => {
            const removeSet = new Set(filteredBotCandidates().map((h) => h.id));
            const next = botPool.filter((id) => !removeSet.has(id));
            if (next.length) setBotPool(next);
        };
    }
    if ($('botResetDefault')) {
        $('botResetDefault').onclick = () => setBotPool(defaultBotHeroes.slice());
    }
    if ($('botAllowAll')) {
        $('botAllowAll').onclick = () => setBotPool(heroes.map((h) => h.id));
    }
    window.addEventListener('storage', (event) => {
        if (
            event.key !== null &&
            event.key !== favoritesKey &&
            event.key !== recentKey &&
            event.key !== botPoolKey
        )
            return;
        if (!event.key || event.key === favoritesKey) favorites = loadIds(favoritesKey);
        if (!event.key || event.key === recentKey) recent = loadIds(recentKey).slice(0, recentLimit);
        if (!event.key || event.key === botPoolKey) {
            botPool = loadBotPool();
            draft?.setBotPool(botPool);
            updateBotPoolControls();
            if ($('botPoolDialog').open) renderBotPoolDialog();
            publishBotPool();
        }
        renderRoster();
    });
    $('roles').onclick = (event) => {
        const b = event.target.closest('[data-role]');
        if (!b || b.disabled || !view?.draft) return;
        role = b.dataset.role;
        renderHero();
    };
    for (const name of factions) $('faction').add(new Option(name, name));
    $('confirmDraft').onclick = () =>
        submit({
            id: pick,
            role,
            faction: $('faction').value,
            ...(seat === 0 ? { botPool } : {})
        });
    $('next').onclick = () => (room ? room.next() : localStart());
    $('boardToggle').onclick = () => {
        boardOpen = !boardOpen;
        setBoardOpen(boardOpen);
        if (boardOpen) $('olField').scrollIntoView({ block: 'nearest' });
    };
    if ($('undoBtn')) $('undoBtn').onclick = undoSolo;
    if ($('undoOverBtn')) $('undoOverBtn').onclick = undoSolo;
    $('rulesBtn').onclick = () => $('rules').showModal();
    $('logBtn').onclick = () => {
        history();
        $('history').showModal();
    };
    $('newBtn').hidden = !!room;
    $('newBtn').onclick = () => $('restart').showModal();
    $('restartConfirm').onclick = localStart;
    document
        .querySelectorAll('[data-close]')
        .forEach((el) => (el.onclick = () => el.closest('dialog').close()));
    const field = $('olField');
    new ResizeObserver(() => {
        fitHand();
        if (room || field.clientWidth === 0) return;
        const compact = field.clientWidth < 680;
        field.classList.toggle('ol-compact', compact);
        if (compact) field.style.setProperty('--core-scale', field.clientWidth / 800);
    }).observe(document.body);
    const screen = $('screen');
    const coords = (e) => {
        const box = screen.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)),
            y: Math.max(0, Math.min(1, (e.clientY - box.top) / box.height))
        };
    };
    let from;
    screen.onpointerdown = (e) => {
        from = coords(e);
        screen.setPointerCapture(e.pointerId);
    };
    screen.onpointercancel = () => {
        from = null;
    };
    screen.onpointerup = (e) => {
        if (!from) return;
        const to = coords(e),
            move = { ...from };
        if (Math.hypot(to.x - from.x, to.y - from.y) > 0.015) {
            move.toX = to.x;
            move.toY = to.y;
        }
        from = null;
        submit(move);
    };
    screen.onwheel = (e) => {
        e.preventDefault();
        submit({ ...coords(e), scroll: e.deltaY > 0 ? 1 : -1 });
    };
    for (let i = 0; i < 4; i++) {
        const anchor = node('span', null, 'ol-fx-anchor');
        anchor.dataset.seat = i;
        field.append(anchor);
    }
    fetch('/assets/noname/skills.json')
        .then(async (r) => {
            if (!r.ok) throw Error('技能說明載入失敗');
            rules = await r.json();
            if (view?.draft) renderHero();
        })
        .catch(showError);
    if (room)
        room.mount({
            syncRoom(v, who) {
                const newRound = round !== v.round;
                if (newRound) {
                    reset();
                    round = v.round;
                    if (who === 0 && v.draft && v.actor === 0) {
                        botPool = v.botPoolConfigured ? v.botPool.slice() : loadBotPool();
                    }
                }
                seat = who;
                if (pendingPick !== null && v.players[seat]?.id === pendingPick) {
                    rememberHero(pendingPick);
                    pendingPick = null;
                }
                if (v.draft) {
                    renderDraft(v);
                    if (newRound) publishBotPool();
                } else {
                    renderBattle(v, newRound);
                    updateBotPoolControls();
                }
            }
        });
    else localStart();
})();
