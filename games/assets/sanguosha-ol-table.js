(() => {
    'use strict';
    const { Draft, heroes, byId, factions } = window.OlDraft;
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
        el.style.cssText = h ? window.SanguoshaFx.heroArt({ olIndex: h.index }) : 'background:#495449';
    };
    const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const room = window.RoomTable;
    const seatName = (p, i) => (p.bot ? 'BOT ' : '玩家 ') + (i + 1);
    let draft,
        view,
        seat = 0,
        round = 0,
        pick = Number(new URLSearchParams(location.search).get('hero')),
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
    const fx = new window.SanguoshaFx.Effects($('olField'), $('fxLayer'), (id, as, back) => {
        const el = node('span', back ? '' : as, 'ol-fx-card' + (back ? ' recorded-back' : ''));
        return el;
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
        $('error').textContent = '';
        $('action').textContent = '';
        $('elapsed').textContent = '';
        $('currentUse').hidden = true;
        $('battle').hidden = true;
        $('draft').hidden = false;
        $('core').hidden = true;
        $('core').removeAttribute('src');
        $('screen').hidden = true;
        $('screen').removeAttribute('src');
        document.querySelectorAll('dialog[open]').forEach((d) => d.close());
    }
    function localStart() {
        if (draft) window.GameRecorder?.end();
        reset();
        draft = new Draft(['human', 'bot', 'bot', 'bot']);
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
        const h = byId.get(
            !myTurn && v.players[seat].id
                ? v.players[seat].id
                : v.heroes.includes(pick)
                  ? pick
                  : v.heroes[0] || heroes[0].id
        );
        if (!h) return;
        pick = h.id;
        if (myTurn && !v.roles.includes(role)) role = v.roles[0];
        if (!myTurn && v.players[seat].role) role = v.players[seat].role;
        $('roles').replaceChildren(
            ...['主公', '忠臣', '反賊'].map((r) => {
                const b = button(r, () => {
                    role = r;
                    renderDraft(v);
                });
                b.dataset.role = r;
                b.disabled = !myTurn || !v.roles.includes(r);
                b.setAttribute('aria-pressed', r === role);
                return b;
            })
        );
        const keyword = $('search').value.trim().toLowerCase(),
            pack = $('pack').value;
        const list = heroes.filter(
            (h) =>
                (!pack || h.pack === pack) &&
                (!keyword || (h.name + h.skills.join(' ')).toLowerCase().includes(keyword))
        );
        $('count').textContent = list.length + ' / ' + heroes.length;
        const items = list.map((hero) => {
            const b = button(
                '',
                () => {
                    pick = hero.id;
                    renderDraft(v);
                },
                'hero-tile'
            );
            b.dataset.hero = hero.name;
            b.disabled = !myTurn || !v.heroes.includes(hero.id);
            b.setAttribute('aria-pressed', pick === hero.id);
            const pic = node('span', null, 'portrait');
            artwork(pic, byId.get(hero.id));
            b.append(pic, node('strong', hero.name));
            return b;
        });
        $('generals').replaceChildren(...items);
        artwork($('draftPortrait'), h);
        $('heroName').textContent = h.name;
        $('origin').textContent = h.pack + ' · ' + h.faction;
        const bonus = role === '主公' ? 1 : 0;
        $('heroHealth').textContent =
            '體力 ' + (h.hp + bonus) + ' / ' + (h.max + bonus) + (bonus ? '（主公 +1）' : '');
        $('godFaction').hidden = h.faction !== '神';
        $('faction').disabled = !myTurn;
        showSkills(
            $('skills'),
            h.skills.map((name, i) => [name, rules[pick]?.[i]])
        );
        $('confirmDraft').disabled = busy || !myTurn;
    }
    function localPoll() {
        try {
            const s = engine.view(0),
                stamp = JSON.stringify([
                    s.actor,
                    s.phase,
                    s.events.length,
                    s.controls,
                    s.prompt,
                    s.hand,
                    s.over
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
        const frame = $('core');
        const loaded = new Promise((resolve, reject) => {
            frame.onload = resolve;
            frame.onerror = () => reject(Error('無法開啟牌桌。'));
        });
        frame.src = '/assets/noname/frame.html';
        await loaded;
        engine = frame.contentWindow.OlEngine;
        if (!engine) throw Error('無法載入無名殺核心，請重新整理。');
        await engine.start(draft.seats);
        frame.hidden = false;
        localPoll();
        tick = setInterval(localPoll, 180);
    }
    async function submit(move) {
        if (busy) return;
        busy = true;
        const isDraft = view?.draft;
        if (isDraft) {
            $('confirmDraft').disabled = true;
            $('draftStatus').textContent = '正在確認出陣…';
        }
        try {
            if (room) await room.move(move);
            else if (isDraft && draft.choose(seat, move)) await localBattle();
            else if (!isDraft && engine?.act(move.index)) localPoll();
        } catch (error) {
            showError(error);
        } finally {
            busy = false;
            if (view?.draft) renderDraft(view);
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
            const e = queue.shift(),
                now = performance.now(),
                interval = lastTime == null ? null : (now - lastTime) / 1000;
            if (interval != null) stamps.set(e.id, interval);
            lastTime = now;
            $('action').textContent = e.text;
            $('elapsed').textContent = interval == null ? '' : '距上一動作 ' + interval.toFixed(1) + ' 秒';
            if (e.kind === 'card' || e.kind === 'response') {
                $('currentUse').hidden = false;
                $('useText').textContent = e.text;
            }
            if ($('history').open) history();
            const v = {
                ...view,
                players: view.players.map((p, i) => ({
                    ...p,
                    i,
                    hero: p.name,
                    art: p.id ? { olIndex: byId.get(p.id).index } : { hidden: true }
                }))
            };
            await Promise.all([
                pause((Number($('gap').value) || 1) * 1000),
                fx.play(e, v, seat, $('sound').checked, $('fxSource').value === 'original').catch(showError)
            ]);
        }
        if (current === generation) playing = false;
    }
    function renderBattle(v, joining = false) {
        view = v;
        $('draft').hidden = true;
        $('battle').hidden = false;
        $('statusLine').textContent = v.over
            ? v.winner + ' · 對局結束'
            : '第 ' + (v.roundNo || 1) + ' 輪 · 牌堆 ' + v.deck;
        $('seats').replaceChildren(
            ...v.players.map((p, i) => {
                const h = byId.get(p.id);
                const b = button(
                    '',
                    () => {
                        $('detailName').textContent = p.name + ' · ' + p.role + ' · ' + p.faction;
                        showSkills($('detailText'), [
                            ...p.skills,
                            ['裝備', p.equip.join('、') || '無'],
                            ['判定', p.judges.join('、') || '無']
                        ]);
                        $('detail').showModal();
                    },
                    'ol-seat'
                );
                b.setAttribute('aria-current', v.active === i);
                const face = node('span', null, 'ol-face');
                artwork(face, h);
                const text = node('span');
                text.append(
                    node('strong', p.name + ' · ' + p.role),
                    node(
                        'small',
                        (p.alive ? '體力 ' + p.hp + '/' + p.max : '陣亡') + ' · 手牌 ' + p.handCount
                    )
                );
                b.append(face, text);
                return b;
            })
        );
        $('hand').textContent = v.hand.join('、') || '沒有手牌';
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
        $('prompt').textContent = v.over
            ? v.winner + ' · 對局結束'
            : v.actor === seat
              ? v.prompt || '選擇手牌、技能或結束回合'
              : v.actor >= 0
                ? '等候 ' + v.players[v.actor].name + ' 操作'
                : '牌桌結算中';
        $('actions').replaceChildren(
            ...(v.controls || []).map((c, index) => {
                const b = button(c.label, () => submit({ index }), 'quiet');
                b.setAttribute('aria-pressed', c.selected);
                return b;
            })
        );
        const fresh = v.events.filter((e) => e.id > last);
        last = v.events.at(-1)?.id || 0;
        if (joining) {
            const e = v.events.at(-1);
            $('action').textContent = e?.text || '';
            const card = v.events.findLast((e) => e.kind === 'card' || e.kind === 'response');
            if (card) {
                $('currentUse').hidden = false;
                $('useText').textContent = card.text;
            }
        } else {
            queue.push(...fresh.filter((e) => e.kind !== 'log'));
            present();
        }
        if (v.over && !scoreSaved) {
            scoreSaved = true;
            if (!room) window.GameRecorder?.end();
        }
        $('next').hidden = !v.over || seat !== 0;
        if ($('history').open) history();
    }
    for (const p of new Set(heroes.map((h) => h.pack))) $('pack').add(new Option(p, p));
    $('search').oninput = $('pack').onchange = () => {
        if (view?.draft) renderDraft(view);
    };
    for (const name of factions) $('faction').add(new Option(name, name));
    $('confirmDraft').onclick = () => submit({ id: pick, role, faction: $('faction').value });
    $('next').onclick = () => (room ? room.next() : localStart());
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
    const field = $('olField'),
        core = $('core');
    new ResizeObserver(() => {
        if (room || field.clientWidth === 0) return;
        const compact = field.clientWidth < 680;
        field.classList.toggle('ol-compact', compact);
        if (compact) field.style.setProperty('--core-scale', field.clientWidth / 800);
    }).observe(field);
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
        const spot = node('span', null, 'ol-fx-anchor');
        spot.dataset.seat = i;
        $('olField').append(spot);
    }
    fetch('/assets/noname/skills.json')
        .then(async (r) => {
            if (!r.ok) throw Error('技能說明載入失敗');
            rules = await r.json();
            if (view?.draft) renderDraft(view);
        })
        .catch(showError);
    if (room)
        room.mount({
            syncRoom(v, who) {
                const newRound = round !== v.round;
                if (newRound) {
                    reset();
                    round = v.round;
                }
                seat = who;
                if (v.draft) renderDraft(v);
                else renderBattle(v, newRound);
            }
        });
    else localStart();
})();
