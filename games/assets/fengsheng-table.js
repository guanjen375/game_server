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
    const majorActionSeconds = [4, 5];
    const briefEvents = new Set(['turn', 'draw', 'discard', 'recast', 'MustAccept', 'acceptIntent', 'deal', 'shuffle', 'receiptResult', 'skillProgress']);
    const resultEvents = new Set(['reject', 'probe', 'lure', 'lureBlocked', 'lock', 'intercept', 'decrypt', 'zhenwei', 'counterResult', 'cardMiss', 'redirect']);
    const laneEvents = new Set(['card', 'response', 'transmit', 'swap', 'intel', 'burn']);
    const useEvents = new Set(['card', 'response', 'transmit', 'swap']);
    const draftPacks = ['所有角色'];
    const independentRoseRule = '打醬油的黑玫瑰只能對自己或已確認的另一名打醬油使用【血染玫瑰】。';
    const independentSkillRule = '打醬油不能對紅方或藍方使用角色技能。技能只能在原有目標中選自己或已確認的另一名打醬油。';
    const predictionPercent = new Intl.NumberFormat('zh-TW', { style: 'percent', maximumFractionDigits: 2 });
    const immediateResults = { 截獲: 'intercept', 調虎離山: 'lure', 退回: 'redirect', 破譯: 'decrypt' };

    function turnLabel({ roundNo, turnNo }, version) {
        if (!turnNo) return '開局';
        const total = version >= 120 ? '/' + D.roundLimitForVersion(version) : '';
        return (roundNo ? '第 ' + roundNo + total + ' 輪 · ' : '') + '第 ' + turnNo + ' 回合';
    }

    // Before v95 the two skills placed separately counted intel.
    function protectedSource(card) {
        return card?.protectedIntel ? card.advanced || card.placedBy || card.name : null;
    }

    function protectedCounts(intel, cards) {
        const counts = {};
        for (const id of intel) {
            const source = protectedSource(cards[id]);
            if (source) counts[source] = (counts[source] || 0) + 1;
        }
        return counts;
    }

    function blackIntelReport(view, cards, e, text) {
        const receipt = e.kind === 'intel';
        const rescue = e.kind === 'skill' && e.skill === '救美';
        const love = e.kind === 'skill' && e.skill === '愛情' && !e.drawCount && !e.giftCount;
        const autoBurn = e.kind === 'receiptResult' && e.burned;
        const removal = e.kind === 'burn' || love || rescue || autoBurn;
        const card = cards[e.card];
        if ((!receipt && !e.placing && !removal) || (!rescue && !love && card?.color !== '黑')) return text;
        const seat = receipt || autoBurn ? e.seat : e.target;
        // The board may already be several actions ahead of the report being displayed.
        const state = view.publicSeatHistory?.[seat]?.findLast(entry => entry.id <= e.id);
        const burnCard = e.kind === 'burn' && e.effect;
        const action = burnCard ? '【燒毀】移除黑情報【' + (card.probeTitle || card.name) + '】' :
            (autoBurn ? text.split('，現有 ')[0] : text).replace(/[。！]$/u, '');
        if (!state || (!e.placing && state.id !== e.id)) return burnCard ? action + '。' + e.effect + '。' : text;

        const counts = protectedCounts(state.intel, cards);
        const changed = protectedSource(card);
        if (changed) counts[changed] ||= 0;
        const parts = Object.entries(counts).map(([source, count]) => {
            const marked = Number(source === changed);
            const before = e.placing ? count : removal ? count + marked : count - marked;
            const after = e.placing ? count + marked : count;
            return (source === D.advancedTag ? source + ' ' : '【' + source + '】') + before + ' → ' + after;
        });
        const breakdown = parts.length ? '，其中' + parts.join('、') : '';
        if (!removal) return breakdown ? action + breakdown + '。' : text;

        const hero = state.hero ?? view.players[seat].originalHero ?? view.players[seat].hero;
        const remaining = state.intel.filter(id => cards[id]?.color === '黑').length;
        const change = D.intelCountChange(hero, { color: hero === '偽造師' ? '轉色' : '黑',
            before: remaining + (rescue ? 2 : 1), after: remaining });
        return action + '。' + change + breakdown + '。';
    }

    // Keep the played card for its animation and the resolution ID for the viewer's updated intel and predictions.
    function reportEvents(view, cards) {
        const rows = [];
        for (const e of view.events) {
            // A fresh deck is bookkeeping. Older games actually reshuffled the discards.
            if (e.kind === 'shuffle' && view.rulesVersion >= 35) continue;
            const play = rows.at(-1);
            // 攻守兼備 can defer this automatic notice until the next room update.
            // The resolved card keeps the same report row and playback ID across both updates.
            if (e.kind === 'MustAccept' && play?.nextRecipient != null && play.nextRecipient === e.seat && play.useId === e.useId) continue;
            if (play?.kind === 'card' && play.useId === e.useId &&
                (immediateResults[play.as] === e.kind || (play.counterLure && e.kind === 'lureBlocked'))) {
                // Like 截獲, show the play and its result together. Only a resolved lure moves the route.
                rows[rows.length - 1] = { ...play, id: e.id, phase: e.phase,
                    ...(play.lureContest ? { text: play.text + '，' + e.effect, effect: e.effect } : {}),
                    ...(e.nextRecipient != null ? { nextRecipient: e.nextRecipient } : {}) };
            } else {
                // Workers started before this UI update can still send the old repeated intel caption.
                const source = (e.reportSource ?? e.text).replace('【封鎖】', '【密令】');
                const caption = e.kind === 'transmit' ?
                    source.replace('。當前情報 · 顏色未公開。', '').replace('。當前情報 · ', '。') :
                    source.split('。當前情報 · ')[0].replace('顏色未公開', D.unknownColor);
                const text = blackIntelReport(view, cards, e, caption);
                const effect = e.effect?.replace('顏色未公開', D.unknownColor).replace('【封鎖】', '【密令】');
                rows.push(text === e.text && effect === e.effect ? e : { ...e, text, effect, reportSource: source });
            }
        }
        return rows;
    }

    function formatProbability(value, other) {
        if (value > 0 && value < 0.0001) return '<0.01%';
        if (other > 0 && other < 0.0001) return '>99.99%';
        return predictionPercent.format(value);
    }

    function rolePrediction({ probs, deals, allDeals }, seat, probe) {
        if (probe?.role) {
            const status = '私查確認・' + D.camps[probe.role];
            return { status, label: status };
        }
        const row = probs?.[seat];
        if (!row) return;
        if ('打醬油' in row) {
            const roles = Object.keys(row).sort((a, b) => row[b] - row[a]);
            const [top, next] = roles;
            const camp = top === '打醬油' ? top : D.camps[top];
            const prefix = probe?.excluded?.length ? '私查排除' + probe.excluded.map((r) => D.camps[r]).join('、') + '・' : '';
            if (Math.abs(row[top] - row[next]) < 1e-10) {
                const status = prefix + '尚難判定';
                return { status, label: status };
            }
            const agrees = ([code]) => markRoles[code[seat]] === top;
            const forced = deals?.length && deals.every(agrees);
            const byMarks = forced && deals !== allDeals && !allDeals?.every(agrees);
            const status = prefix + (forced ? (byMarks ? '依標記・' : '推算確定・') + camp : '偏' + (D.campColors[top] || top));
            return { status, label: status + ' ' + formatProbability(row[top], roles.slice(1).reduce((s, r) => s + row[r], 0)) };
        }
        const red = row.潛伏戰線, blue = row.軍情處;
        if (Math.abs(red - blue) < 1e-10) return { status: '紅藍各半', label: '紅藍各半' };
        const color = red > blue ? '紅' : '藍';
        const status = red === 0 || blue === 0 ? '推算確定・' + color + '方' : '偏' + color;
        return { status, label: status + ' ' + formatProbability(Math.max(red, blue), Math.min(red, blue)) };
    }

    function tableFaces(v) {
        const faces = D.facesForVersion(v.rulesVersion ?? 1);
        if (!v.intelCopies?.length) return faces;
        const result = faces.slice();
        for (const original of v.intelCopies) D.appendIntelCopy(result, original);
        return result;
    }

    function unavailableReason(card, v, seat, cards) {
        if (v.over) return '牌局已結束';
        if (!v.players[seat].alive) return '你已陣亡';
        if (v.options.some((o) => o.mode === 'gift')) return '已選作贈牌';
        if (card.color !== '黑' && v.options.some((o) => o.placeAt != null || o.skill === '血染玫瑰' && o.directTargets))
            return '這次技能須選黑色手牌';
        if (v.prompt?.startsWith('【陰謀】')) return '點選要抽取手牌的角色';
        if (v.options.some((o) => o.key === 'cancel')) return '點選可改選手牌';
        const tr = v.transit;
        if (v.rulesVersion >= 7) {
            if (tr?.lureContest && card.name !== '調虎離山') return '此時只能用【調虎離山】回應或略過';
            const blocked = tr && D.contestRestriction(card.name, tr, seat, v.lockedSeats?.includes(tr.holder));
            if (blocked) return blocked;
            switch (card.name) {
                case '調包':
                case '截獲':
                case '調虎離山':
                    if (v.phase !== '爭奪') return '進入爭奪後才能' + card.name;
                    break;
                case '破譯':
                    if (tr?.faceUp) return '這張情報的牌面已公開';
                    if (tr?.holder === seat && tr.cardId != null) return '你已知道這張情報的牌面';
                    if (v.phase === '爭奪') return '須在決定收件前破譯';
                    if (tr?.holder !== seat) return '暗牌到你面前時才能破譯';
                    break;
                case '退回':
                    if (tr?.delivery === '直達') return '直達情報不能用【退回】';
                    if (v.phase === '爭奪') return '須在決定收件前退回';
                    if (tr?.holder !== seat) return '密電或文本到你面前時才能退回';
                    break;
                case '燒毀':
                    if (!v.players.some(p => p.alive && p.hero !== '偽造師' && p.intel.some(id => {
                        const intel = cards[id];
                        return intel.color === '黑' && !intel.protectedIntel;
                    }))) return '場上沒有可燒毀的黑情報';
                    if (v.phase !== '爭奪' && v.phase !== '佈局') return v.rulesVersion >= 8 ? '可在' + card.timing + '使用' : '佈局或爭奪時才能燒毀';
                    break;
                case '直達情報':
                    if (v.phase !== '佈局' || v.active !== seat) return '自己的佈局階段才能傳出';
                    break;
                case '試探':
                case '真偽莫辨':
                    if (v.phase !== '佈局' || v.active !== seat) return '自己的佈局階段才能發動';
                    break;
            }
        }
        return v.turn.includes(seat) ? '這張牌不符合目前的選擇' : '等候輪到你出牌';
    }

    function agentArt(h, preview = false) {
        if (!h) return '';
        const source = h.special ? 'var(--role-back-art)' : 'var(--agent-portraits)';
        const atlas = '--atlas:' + (preview ? source : 'var(--portrait-' + h.i + ',' + source + ')') + ';';
        if (h.special) return atlas + '--atlas-size:cover;--ax:50%;--ay:50%';
        const x = ((h.i % 4) * 100) / 3;
        const y = (Math.floor(h.i / 4) * 100) / 3;
        return atlas + '--ax:' + x + '%;--ay:' + y + '%';
    }

    // Store by character, independent of seat, match and version. The gallery
    // always previews its own eight styles, even when a portrait is pinned.
    function setupArtPicker() {
        const root = document.documentElement;
        const baseKey = 'fengsheng-art-style', heroKey = 'fengsheng-art-hero:';
        const target = $('artTarget'), follow = $('artFollow');
        const styles = new Map();
        for (const radio of document.querySelectorAll('#artDialog input[name="fengsheng-art"]')) {
            const label = radio.labels[0];
            styles.set(radio.value, { radio, label, name: label.textContent.trim(), preview: label.querySelector('.agent-portrait') });
        }
        const options = new Map();
        for (const hero of D.agents) {
            const option = new Option(hero.name, hero.name);
            $(hero.special ? 'artSpecial' : 'artAgents').append(option);
            options.set(hero.name, option);
        }
        let base = 'standard';
        const pinned = new Map();

        function refresh() {
            const hero = D.heroes[target.value];
            const custom = pinned.get(target.value);
            const selected = styles.get(custom || base);
            const preview = agentArt(hero || D.agents[0], true);
            for (const style of styles.values()) style.preview.style.cssText = preview;
            selected.radio.checked = true;
            follow.hidden = !hero;
            follow.disabled = !custom;
            $('artName').textContent = pinned.size ? '自訂 ' + pinned.size + ' 人' : styles.get(base).name;
            $('artNote').textContent = hero ?
                hero.name + (hero.special ? '的牌背' : '') + (custom ? '固定使用' : '跟隨整體畫風') + '「' + selected.name + '」。' :
                (pinned.size ? '已自訂的 ' + pinned.size + ' 名角色會保留各自的畫風。' : '選擇角色可單獨設定畫風。整體畫風也會套用到牌面和桌布。');
        }

        function setPortrait(hero, value) {
            const property = '--portrait-' + hero.i;
            const style = styles.get(value);
            if (style) {
                pinned.set(hero.name, value);
                const sheet = hero.special ? '--role-back-art' : '--agent-portraits';
                root.style.setProperty(property, getComputedStyle(style.label).getPropertyValue(sheet));
            } else {
                pinned.delete(hero.name);
                root.style.removeProperty(property);
            }
            options.get(hero.name).text = hero.name + (style ? ' ✓' : '');
        }

        function restore() {
            try {
                const saved = localStorage.getItem(baseKey);
                base = styles.has(saved) ? saved : 'standard';
                for (const hero of D.agents) setPortrait(hero, localStorage.getItem(heroKey + hero.name));
            } catch { /* Preferences can still be changed in this tab. */ }
            root.dataset.fengshengArt = base;
            refresh();
        }

        function choose(value) {
            const hero = D.heroes[target.value];
            if (hero) setPortrait(hero, value);
            else root.dataset.fengshengArt = base = value;
            const key = hero ? heroKey + hero.name : baseKey;
            try {
                if (value) localStorage.setItem(key, value);
                else localStorage.removeItem(key);
            } catch { /* Storage is optional. */ }
            refresh();
        }
        target.onchange = refresh;
        follow.onclick = () => choose(null);
        // Clicking the inherited choice also pins it across later base changes.
        for (const [value, style] of styles) style.radio.onclick = () => choose(value);
        window.addEventListener('storage', e => {
            if (e.key === null || e.key === baseKey || e.key.startsWith(heroKey)) restore();
        });
        window.addEventListener('pageshow', e => { if (e.persisted) restore(); });
        restore();
        return name => {
            target.value = name || '';
            refresh();
        };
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

    const perfumeDrawsLeft = (p, version) => Math.max(0,
        (D.skillNumbersForVersion(version)?.攻守兼備.draws || D.perfumeDraws.interference).length - p.perfumeInterferences);
    const perfumeTurnDraw = (p, version) => version >= 118 && p.role === '打醬油' ?
        D.soyTurnDraw(version) : D.perfumeTurnDraw(p.perfumeInterferences);

    // In v124 a skill with a limit counts its uses over the whole game. 速譯 always looks, only its theft runs out.
    function skillUsesLeft(p, name, version) {
        const key = name === '速譯' ? '速譯抽牌' : name, limit = D.skillNumbersForVersion(version)?.[key]?.game;
        if (!p.skillUses || !Number.isFinite(limit)) return null;
        const used = name === '狙擊' ? limit - (p.sniperUsesLeft ?? limit) : p.skillUses[key]?.game || 0;
        return Math.max(0, limit - used);
    }

    function skillStatus(p, name, version) {
        if (name === '易容' && p.usedDisguise) return '本輪已使用';
        const usesLeft = skillUsesLeft(p, name, version);
        if (usesLeft != null) return !usesLeft ? '已用完' : (name === '速譯' ? '還可抽 ' : '剩 ') + usesLeft + (name === '速譯' ? ' 張' : ' 次') +
            (p.usedLove && name === '愛情' || p.usedRose && name === '血染玫瑰' || p.usedTurnSkill === name ? '，本回合已用' : '');
        if (p.roseBurnPending && ['英雄', '英雄本色', '陽謀'].includes(name)) return (version >= 95 ? '進階黑' : '玫瑰黑') + ' 1/2';
        if (p.usedRoundBurn === name) return '本輪自動燒毀已用';
        if (p.usedRoundSkill === name) return '本輪已使用';
        if (version === 60 && p.usedTurnSkill === name && name === '拷問') return '本回合補牌已用';
        if (p.perfumeInterferences != null) {
            if (name === '攻守兼備') return '本輪干擾摸牌剩 ' + perfumeDrawsLeft(p, version) + ' 次';
            if (name === '調香') return '下次摸牌階段摸 ' + perfumeTurnDraw(p, version) + ' 張';
        }
        if (name === '攻守兼備' && p.usedTurnSkill === name) return '本回合後續每次摸 2 張';
        if (name === '合謀' && p.collusionLeft) return '本回合剩 ' + p.collusionLeft + ' 次';
        if (version >= 95 && name === '棄卒保帥')
            return p.refilledSeats?.length ? '本輪已指定 ' + p.refilledSeats.map(i => i + 1).sort((a, b) => a - b).join('、') + ' 號' : '';
        if (version >= 88 && name === '棄卒保帥' && p.usedTurnSkill === name)
            return p.handCount >= D.handLimitForVersion(version) ? '已補牌，手牌已滿' : '再受干擾可抽牌';
        if (p.usedTurnSkill === name) return name === '速譯' ? '本回合偷牌機會已用' : '本回合已發動';
        if (name === '愛情' && D.classicSkillVersion(version) === 123 && !p.usedLove !== !p.usedLoveGift)
            return p.usedLove ? '本回合還可給牌' : '本回合還可燒黑';
        if (name === '愛情' && p.usedLove) return '本回合已使用';
        if (name === '血染玫瑰' && p.roseEnergy != null)
            return '能量 ' + p.roseEnergy + '/' + D.roseEnergyCost + (p.usedRose ? '，本回合已用' : '');
        if (name === '血染玫瑰' && p.roseUsesLeft != null)
            return '剩 ' + p.roseUsesLeft + ' 次' + (p.usedRose && p.roseUsesLeft ? '，本回合已用' : '');
        if (name === '血染玫瑰' && p.usedRose) return '本回合已用';
        if (name === '狙擊' && p.sniperUsesLeft != null) return p.sniperUsesLeft ? '剩 ' + p.sniperUsesLeft + ' 次' : '已使用';
        return p.usedOnce?.[name] ? '已使用' : '';
    }

    // Use the short text only when it matches the full rule for this version.
    const skillSummaries = {
        鬼手: '佈局時，可將一張手牌放入任一人的情報區。每局一次。',
        城府: '被【試探】時，先摸兩張牌。',
        合謀: '自己回合任意階段，可隨機抽他人至多兩張手牌。每回合一次。',
        狙擊: '自己佈局、爭奪或有人收情報時，可燒一張情報。每局兩次。',
        血染玫瑰: '自己回合開始可放一張玫瑰黑情報，再摸一張。每局三次。',
        英雄: '收到普通黑情報可摸三張。摸牌前自動燒一張普通黑情報。',
        悼亡: '有人陣亡（含自己）時，指定一名存活者補至八張手牌。',
        精明: '摸牌階段摸三張。',
        愛情: '佈局限一次，替一人燒一張黑情報或讓他摸兩張。可選自己。',
        英雄本色: '收到普通黑情報，可在他人面前放黑並摸三張。摸牌前自動燒一張普通黑情報。',
        亮劍: '紅藍方可用【試探】或【退回】當己色直達，免疫【調包】。',
        密令: '直達可指定必收，僅能以【截獲】接手。',
        擊殺: '自己回合開始可放一張黑情報，僅【愛情】可燒。',
        陰謀: '發報時可隨機抽他人一張手牌。',
        陽謀: '收到普通黑情報可隨機抽他人一張手牌。摸牌前自動燒一張普通黑情報。',
        偷天: '摸牌前可拿他人一張真情報，再隨機抽他一張手牌。僅一色可拿時，也可任選他人只抽一張手牌。',
        隔牆有耳: '每回合首次【試探】結算後摸一張。',
        調度: '佈局限一次，給他人一張手牌再摸一張。',
        速譯: '私下查看傳來或在面前被【調包】的情報。每回合首次查看時隨機抽他人一張手牌。',
        探底: '【退回】與【試探】可互換。',
        拷問: '你的【試探】後可隨機抽對方兩張手牌，再摸兩張。每回合一次。',
        攻守兼備: '每輪首次干擾成功摸 ' + D.perfumeDraws.interference[0] + ' 張，第二次摸 ' +
            D.perfumeDraws.interference[1] + ' 張。自己回合開始時重置。',
        調香: '摸牌階段摸 ' + D.perfumeDraws.normal + ' 張，上輪未成功干擾則摸 ' + D.perfumeDraws.quiet +
            ' 張。每次摸牌前可先棄牌，上限為本次摸牌數。',
        棄卒保帥: '自己回合發報首次受他人干擾時，指定一人補至八張手牌。選他人時你再摸兩張。',
        復寫: '自己回合可將全部情報換成他人情報的副本。每局一次。',
        以假亂真: '黑情報算己色，三黑不死。',
        捷報: '集齊三張真情報即勝，紅藍可混。',
        易容: '自己回合可化身為另一名存活角色。每輪一次。'
    };

    const probeSummaries = {
        隔牆有耳: '每次【試探】結算後摸一張。',
        探底: '【試探】可當【退回】，用【退回】試探可直接查明陣營。'
    };
    const v88Summaries = {
        鬼手: '佈局時，可將一張手牌放入任一人的情報區。每局一次。',
        城府: '被【試探】時先摸兩張牌。',
        合謀: '自己的回合最多三次。每次隨機抽取他人一張手牌，可重複選人。',
        狙擊: '佈局、爭奪或收件時，可燒毀一張情報。每局兩次。',
        血染玫瑰: '回合開始時，可給任一人一張玫瑰黑情報，再摸一張牌。每局三次。',
        英雄: '收到普通黑情報後若仍存活，可讓自己或他人摸四張牌。',
        悼亡: '有人陣亡（含自己）時，讓一名存活者補至八張手牌。',
        精明: '摸牌階段摸三張牌。',
        愛情: '佈局時，可替一人燒毀一張黑情報或讓他摸兩張牌。每回合一次。',
        英雄本色: '收到普通黑情報時，可在他人情報區新增一張黑情報。',
        亮劍: '紅、藍方可用【試探】或【退回】傳己方顏色的直達情報，免疫【調包】。',
        密令: '直達情報可指定必收，其他人只能【截獲】。',
        擊殺: '回合開始時，可在任一人的情報區新增一張黑情報。',
        陰謀: '傳出情報時，可隨機抽取他人一張手牌。',
        陽謀: '收到普通黑情報時，可隨機抽取他人一張手牌。',
        妙手: '摸牌前，可隨機抽取他人一張手牌。',
        偷天: '摸牌前，可拿走他人一張真情報，或燒毀自己一張普通黑情報。',
        隔牆有耳: '每次【試探】結算後，摸一張牌。',
        調度: '佈局時可給他人一張手牌，再摸一張。每回合一次。',
        速譯: '私下查看傳來或被【調包】的情報。每回合首次查看時，隨機抽取他人一張手牌。',
        探底: '【試探】可當【退回】，也可用【退回】私下查明陣營。',
        拷問: '試探後可隨機抽取對方至多兩張手牌，再摸兩張牌。每回合對每人限一次。',
        攻守兼備: '每輪前兩次成功干擾情報，依序摸 ' + D.perfumeDraws.interference[0] + ' 張、' +
            D.perfumeDraws.interference[1] + ' 張。自己的回合開始時重置。',
        調香: '摸牌階段摸 ' + D.perfumeDraws.normal + ' 張，上輪未成功干擾則摸 ' + D.perfumeDraws.quiet +
            ' 張。摸牌前可先棄掉至多同樣張數的手牌。',
        棄卒保帥: '發報首次受干擾時，讓一人補至八張，自己摸三張。之後可隨機抽取干擾者一張手牌。',
        復寫: '自己的回合可複製他人的全部情報，取代原有情報。每局一次。',
        以假亂真: '黑情報算作己方真情報，集滿三張也不會陣亡。',
        捷報: '集齊三張真情報即獲勝，紅藍可混合計算。',
        易容: '自己的回合可化身為他人，獲得其技能。每輪一次。'
    };
    const v94Summaries = {
        愛情: '每回合一次，替一人燒一張黑情報或讓他摸一張牌。手牌不足兩張時改摸兩張。',
        妙手: '摸牌前，可從手牌至少兩張的人手中隨機抽一張。',
        偷天: '摸牌前可拿他人一張真情報，或燒自己一張普通黑情報。不能連續兩輪拿同一人的情報。',
        速譯: '私下查看收到或被調包的情報。每回合首次查看時，從手牌至少兩張的人手中隨機抽一張。'
    };
    const v95Draws = D.perfumeDrawsForVersion(95);
    const v95Summaries = {
        狙擊: '每局兩次。燒毀一般情報消耗一次，' + D.advancedBlack + '消耗兩次。',
        血染玫瑰: '回合開始時，可給任一人一張' + D.advancedBlack + '，再摸一張牌。每局三次。',
        擊殺: '回合開始時，可給任一人一張' + D.advancedBlack + '。',
        英雄本色: '收到普通黑情報時，可在他人情報區新增一張黑情報，再摸兩張牌。',
        攻守兼備: '每輪前兩次成功干擾情報，依序摸 ' + v95Draws.interference[0] + ' 張、' + v95Draws.interference[1] +
            ' 張。自己的回合開始時重置。',
        棄卒保帥: '自己回合發報每次受干擾，可讓一人摸六張牌。每人每輪限一次。'
    };
    const v96Summaries = {
        棄卒保帥: '自己回合發報受干擾，可讓另一人摸六張，自己再摸三張。每人每輪限指定一次。',
        速譯: '私下看牌，每回合首次從手牌至少兩張的他人手中隨機抽一張。主動收下後被他人【調包】，可改為拒收。'
    };
    const v110Summaries = {
        拷問: '試探後可隨機抽對方至多兩張手牌。每回合對每人限一次。',
        血染玫瑰: '回合開始可給一人一張進階黑，照常觸發收黑技能。每回合一次。',
        英雄本色: '收黑時可給另一人一張黑情報，陣亡也可反擊。',
        不屈: '收到黑情報後存活，摸兩張牌。',
        陽謀: '收黑時可隨機抽取他人一張手牌。',
        英雄: '收黑後存活，可自己摸三張或讓另一人摸六張。',
        傳譯: '陣亡時可把【速譯】交給一人，轉交後不能抽取手牌。',
        愛情: '佈局限一次，可燒一張黑情報，或交給他人三張手牌後自己摸三張。'
    };
    const v124Summaries = (({ 鬼手, 合謀, 狙擊, 血染玫瑰, 英雄, 悼亡, 愛情, 英雄本色, 不屈, 亮劍, 密令, 擊殺, 陰謀, 陽謀, 妙手, 偷天, 隔牆有耳, 調度, 速譯抽牌, 拷問, 攻守兼備, 棄卒保帥 }) => {
        const limit = D.useLimit;
        const cards = n => ' ' + n + ' 張';
        return {
            鬼手: '佈局時，可將一張手牌放入其他存活角色的情報區' + (鬼手.draw ? '，再摸' + cards(鬼手.draw) : '') + (鬼手.third ? '。' : '。不能放第三張同色。') + limit(鬼手) + '。',
            合謀: '自己的回合可隨機抽取他人一張手牌。' + limit(合謀) + '。',
            狙擊: '佈局、爭奪' + ({ true: '或有人收下情報', self: '或自己收下情報' }[狙擊.receipt] || '') + '時，可燒毀一張情報' + (狙擊.draw ? '，再摸' + cards(狙擊.draw) : '') + '。' + limit(狙擊) + '，' + (狙擊.game > 1 ? '進階黑要用兩次。' : '不能燒進階黑。'),
            血染玫瑰: '自己回合開始時，可給一人一張進階黑' + (血染玫瑰.third === false ? '，不能放第三張黑' : '') + '。' + limit(血染玫瑰) + '。',
            英雄: '收黑後存活，可自己摸' + cards(英雄.self) + '，並可讓另一人摸' + cards(英雄.other) + '。' + (limit(英雄) && limit(英雄) + '。'),
            悼亡: '有人陣亡（含自己）時，讓一名存活角色摸' + cards(悼亡.draw) + '。',
            愛情: '佈局時可燒一張黑情報（含進階）' + (愛情.draw ? '，再摸' + cards(愛情.draw) : '') + '。' + limit(愛情) + '。',
            英雄本色: '收到別人給的黑，可給另一人一張黑情報，陣亡也可反擊。' + (limit(英雄本色) && limit(英雄本色) + '。'),
            不屈: '摸牌前自動燒一張普通黑。',
            亮劍: '紅藍方可用【試探】或【退回】當己色直達' + (亮劍.draw ? '，再摸' + cards(亮劍.draw) : '') + '，免疫【調包】。' + (limit(亮劍) && limit(亮劍) + '。'),
            密令: '直達可指定必收，僅能以【截獲】接手。' + (limit(密令) && limit(密令) + '。'),
            擊殺: '有人收黑後存活，可對他追加一張普通黑情報。' + limit(擊殺) + '。',
            陰謀: '發報時可隨機抽他人' + cards(陰謀.cards) + '手牌。' + (limit(陰謀) && limit(陰謀) + '。'),
            陽謀: '收黑時可隨機抽取他人' + cards(陽謀.cards) + '手牌。' + (limit(陽謀) && limit(陽謀) + '。'),
            妙手: '摸牌前，可從手牌至少兩張的人手中隨機抽' + cards(妙手.cards) + '。' + (limit(妙手) && limit(妙手) + '。'),
            偷天: '摸牌前可拿他人一張真情報，或燒自己一張普通黑情報。' + limit(偷天) + '。',
            隔牆有耳: 隔牆有耳.round === 1 ? '每輪首次【試探】結算後摸一張。' : '每次【試探】結算後摸一張。' + (limit(隔牆有耳) && limit(隔牆有耳) + '。'),
            調度: '佈局時可給他人一張手牌，再摸一張。' + limit(調度) + '。',
            速譯: '私下看牌再決定收下或拒收，被【調包】後可改為拒收。看牌時可隨機抽他人一張手牌，' + limit({ ...速譯抽牌, turn: 速譯抽牌.game !== 1 && 1 }) + '。',
            拷問: '試探後可隨機抽對方' + (拷問.cards > 1 ? '至多' : '') + cards(拷問.cards) + '手牌。' + (limit(拷問) && limit(拷問) + '，') + '每回合對每人限一次。',
            攻守兼備: '每輪前' + (攻守兼備.draws[1] === 攻守兼備.draws[0] ? '兩次成功干擾情報，各摸 ' + 攻守兼備.draws[0] : 攻守兼備.draws.length > 1 ? '兩次成功干擾情報，依序摸 ' + 攻守兼備.draws.join(' 張、') : '一次成功干擾情報，摸 ' + 攻守兼備.draws[0]) + ' 張。自己的回合開始時重置。',
            棄卒保帥: '自己回合發報受干擾，可讓另一人摸' + cards(棄卒保帥.other) + (棄卒保帥.self ? '，自己再摸' + cards(棄卒保帥.self) : '') + '。每人每輪限指定一次。'
        };
    })(D.skillNumbersForVersion(124));
    const v123Draws = D.perfumeDrawsForVersion(123).interference;
    const v123Summaries = {
        血染玫瑰: '每有一名角色開始回合就得 1 點能量。自己回合開始時，可用 ' + D.roseEnergyCost + ' 點給一人一張進階黑。每回合一次。',
        速譯: '私下看牌，每回合前兩次都從手牌至少兩張的他人手中隨機抽一張。主動收下後被他人【調包】，可改為拒收。',
        愛情: '佈局時可燒一張黑情報，也可交給他人三張手牌後自己摸三張。每回合各一次。',
        英雄: '收黑後存活，可自己摸三張，並可讓另一人摸六張。',
        妙手: '摸牌前，可從手牌至少兩張的人手中隨機抽兩張。',
        合謀: '自己的回合最多四次。每次隨機抽取他人一張手牌，可重複選人。',
        調度: '佈局時可給他人一張手牌，再摸一張。每回合最多兩次。',
        拷問: '試探後可隨機抽對方至多三張手牌。每回合對每人限一次。',
        攻守兼備: '每輪前兩次成功干擾情報，依序摸 ' + v123Draws[0] + ' 張、' + v123Draws[1] + ' 張。自己的回合開始時重置。'
    };
    function skillSummary(name, rulesVersion) {
        const version = D.classicSkillVersion(rulesVersion);
        if (rulesVersion >= 146 && name === '妙手') return '摸牌前，可隨機抽他人一張手牌。';
        if (rulesVersion >= 146 && name === '偷天') return '摸牌前，可拿他人一張真情報或燒自己一張普通黑。';
        if (rulesVersion >= 140 && name === '擊殺') return '有人收黑時，若因此陣亡，你摸兩張。若仍存活，可對他追加一黑。';
        if (rulesVersion >= 145 && name === '英雄') return '收黑後存活，可指定另一人摸六張，你再摸三張。';
        if (rulesVersion >= 140 && name === '英雄') return '收黑後存活，可選一人摸六張，你再摸三張。選自己共摸九張。';
        if (rulesVersion >= 138 && name === '不屈') return '收黑後存活，摸兩張牌。';
        if (rulesVersion >= 136 && name === '鬼手') return '每局一次，可將一張手牌放入他人情報區。';
        if (rulesVersion >= 136 && name === '英雄本色') return '收黑可給另一人一黑，第三黑也可反擊。';
        if (D.zhenweiBlocksCounter(rulesVersion) && name === '英雄本色') return '收黑可給另一人一張黑情報，陣亡也可反擊。【真偽莫辨】分到的黑除外。摸牌前自動燒黑。';
        if (rulesVersion >= 130 && rulesVersion < 136 && name === '不屈') return '收到黑情報後存活，' + D.unyieldingDrawText(rulesVersion) +
            (rulesVersion >= 133 ? '。【真偽莫辨】也算。' : '。');
        if (rulesVersion >= 129 && name === '速譯') return '私下看牌，每回合前兩次查看各隨機抽他人一張手牌，可抽走最後一張。主動收下後被他人【調包】，可改為拒收。';
        if (rulesVersion >= 129 && name === '愛情') return '佈局限一次，可燒一張黑情報，或交給他人四張手牌後自己摸四張。';
        if (rulesVersion >= 127 && name === '血染玫瑰') return '摸牌前可將一張黑色手牌轉為進階黑交給一人。每回合一次，不補摸。';
        if (version >= 124 && v124Summaries[name]) return v124Summaries[name];
        if (version >= 123 && v123Summaries[name]) return v123Summaries[name];
        if (version >= 117 && name === '鬼手') return '佈局時，可將一張手牌放入其他存活角色的情報區。每局一次。';
        if (version >= 116 && name === '擊殺') return '有人收黑後存活，可對他追加一張普通黑情報。追加不算收黑，閃靈仍可用【狙擊】。';
        if (version >= 116 && name === '餘香') return '陣亡時，可燒毀一名存活角色的一張情報，進階黑除外。';
        if (version >= 110 && v110Summaries[name]) return v110Summaries[name];
        if (version >= 109 && name === '搜取') return '有人陣亡後，佈局時可將一張手牌放入任一人的情報區。每局一次。';
        if (version >= 108 && name === '搜取') return '每局限一次。他人陣亡時，可給一人一張任意顏色的情報。';
        if (version >= 107 && name === '搜取') return '他人陣亡時，可選一人新增一張任意顏色的情報。';
        if (version >= 107 && name === '愛情') return '佈局限一次，替一人燒一張黑情報或讓他摸三張。';
        if (version >= 102 && name === '英雄本色') return '收普通黑時，可給另一人一張黑情報。';
        if (version >= 103 && name === '不屈') return '收到黑情報時，摸三張牌。';
        if (version === 102 && name === '不屈') return '收到黑情報時，摸兩張牌。';
        if (version === 101 && name === '英雄本色') return '收普通黑時，可給另一人一張黑情報。陣亡時仍可發動。';
        if (version === 101 && name === '義氣') return '佈局時限一次，指定一人摸兩張牌，可選自己。';
        if (version >= 103 && name === '陰謀') return '傳出情報時，最多抽兩張手牌，可重複選同一人。';
        if (version >= 99 && name === '陰謀') return '傳出情報時，可選兩名不同的其他角色，各隨機抽一張手牌。';
        if (version >= 99 && name === '精明') return '摸牌階段多摸一張。一般摸三張，空手摸四張。';
        if (version >= 99 && name === '血染玫瑰') return '自己回合開始時限一次。給一人一張進階黑，不消耗手牌，也不額外摸牌。';
        if (version === 98 && name === '血染玫瑰') return '自己回合開始時限一次。將一張黑色手牌轉為進階黑交給一人，再摸一張牌。';
        if (version >= 98 && name === '擊殺') return '每局一次。回合開始時，可指定一人直接陣亡。陣亡技能照常結算。';
        if (version >= 97 && name === '餘香') return '陣亡時，可燒毀一名存活角色的一張情報。';
        if (version >= 96 && v96Summaries[name]) return v96Summaries[name];
        if (version >= 95 && v95Summaries[name]) return v95Summaries[name];
        if (version >= 94 && v94Summaries[name]) return v94Summaries[name];
        if (version >= 89 && name === '狙擊') return '每局兩次。燒毀一般情報消耗一次，【擊殺】或【血染玫瑰】的黑情報消耗兩次。';
        if (version >= 89 && name === '擊殺') return '回合開始時，可給任一人一張黑情報。可用【愛情】或兩次【狙擊】燒毀。';
        if (version >= 88 && v88Summaries[name]) return v88Summaries[name];
        if (version >= 83 && name === '英雄本色') return '收到普通黑情報，可在他人面前放黑再摸一張。陣亡仍可放黑，不摸牌。摸牌前自動燒一張普通黑情報。';
        if (version >= 83 && name === '棄卒保帥') return '自己回合發報首次受他人干擾時，指定一人補至八張手牌。選他人時你再摸三張。';
        if (version >= 81 && name === '拷問') return '自己回合試探後可隨機抽對方兩張手牌，再摸兩張。每回合對每人限一次。';
        return version >= 80 && probeSummaries[name] || skillSummaries[name];
    }

    function skillList(names, { skillDescriptions, rulesVersion, expandedSkills }, mission = '', highlightMission = false, player = {}) {
        if (mission && rulesVersion >= 114) mission += independentSkillRule;
        else if (mission && rulesVersion === 113 && names.includes('血染玫瑰')) mission += independentRoseRule;
        const summaryRules = D.skillsForVersion([146, 145, 140, 138, 136, 133, 130, 129, 127, 125, 124, 123, 117, 116, 110, 109, 108, 107, 103, 102, 101, 99, 98, 97, 96, 95, 94, 89, 88, 83, 81, 80].find(v => rulesVersion >= v) ?? 78);
        return (
            names.map((name) => {
                const k = name === '封鎖' ? '密令' : name;
                const status = skillStatus(player, k, rulesVersion);
                const label = '<b>' + esc(k) + (status ? '（' + esc(status) + '）' : '') + '</b>';
                if (k === '速譯' && !names.includes('傳譯') && D.heroesForVersion(rulesVersion).譯電員?.skills.includes('傳譯'))
                    return '<p><b>速譯（傳譯）</b>' + esc(D.inheritedQuickDecryptRule) + '</p>';
                const full = skillDescriptions[k];
                const brief = skillSummary(k, rulesVersion);
                if (rulesVersion < 78 || !brief || full !== summaryRules[k])
                    return '<p>' + label + esc(full) + '</p>';
                const expanded = expandedSkills.has(k);
                return '<p><button type="button" class="skill-text" data-skill-key="' + esc(k) +
                    '" aria-expanded="' + expanded + '">' + label + '<span>' + esc(expanded ? full : brief) +
                    '</span></button></p>';
            }).join('') +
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
        const phases = version >= 7 ? ['摸牌', '佈局', '傳遞', '爭奪', '結算'] :
            version >= 5 ? [...D.phases.slice(0, 3), '爭奪', ...D.phases.slice(3)] : D.phases;
        if (version >= 11) phases.push('棄牌');
        if (version >= 7 && current === '接收') current = '結算';
        el.replaceChildren(
            ...phases.flatMap((p) => p === responsePhase ? [p, '回應'] : [p]).map((p) => {
                const span = document.createElement('span');
                span.textContent = version >= 7 && p === '結算' ? '收件結算' : p;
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

    function cardNode(c, { delivery, compact = false, status = '', inspect = false, effect = c?.shortRule, showProbe = false } = {}) {
        const id = c?.id;
        const interactive = c && (status || inspect);
        const el = document.createElement(interactive ? 'button' : 'span');
        el.className = compact ? 'fs-card compact-card' : 'fs-card';
        if (!c) {
            el.classList.add('cipher-back');
            el.setAttribute('aria-label', [delivery, '牌面朝下'].filter(Boolean).join('，'));
            el.innerHTML = '<b>' + esc(delivery || '情報') + '</b><small>牌面朝下</small>';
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
        const probe = showProbe && D.probeKinds[c.probe];
        const title = probe ? probe.title.split(' · ')[1] : c.name;
        const timing = probe ? '試探 · ' + (probe.effect === 'draw' ? '摸 1' : '棄 1') : c.timing;
        if (probe) el.dataset.probe = probe.tone;
        el.innerHTML = `
            <span class="fs-card-head">
                <span><strong class="fs-color-name">${esc(color)}</strong><small>${truth}</small></span>
                <span><b class="fs-delivery-badge">${esc(c.delivery)}</b><small>${esc(c.deliveryShort)}</small></span>
            </span>
            <span class="fs-art" aria-hidden="true"></span>
            <span class="fs-card-body">
                <strong class="fs-card-title">${esc(title)}</strong>
                <small class="${probe ? 'fs-probe-hint' : 'fs-card-timing'}">${esc(timing)}</small>
                <span class="fs-card-sub">${esc(effect)}</span>
            </span>`;
        if (status) {
            const foot = document.createElement('span');
            foot.className = 'fs-card-foot';
            foot.textContent = status;
            el.append(foot);
        }
        const summary = [color, c.delivery, c.deliveryShort, probe ? probe.title : c.name, c.timing, effect, status].filter(Boolean).join('，');
        el.setAttribute('aria-label', summary);
        return el;
    }

    function heroCaption(p) {
        return p.originalHero && p.originalHero !== p.hero ? p.originalHero + '・' + p.hero : p.hero || p.name;
    }

    function intelMeters(p, version, cards, mark) {
        const c = p.counts, wanted = D.campColors[p.role || mark || p.probeResult?.role];
        const pill = (tone, name, value, limit, near) => '<i class="intel-pill ' + tone + (near ? ' is-near' : '') +
            '">' + name + ' ' + value + (limit ? '<span>/' + limit + '</span>' : '') + '</i>';
        const protectedIntel = Object.entries(protectedCounts(p.intel, cards)).map(([source, count]) => source + ' ' + count);
        const breakdown = protectedIntel.length ? '<small class="kill-count">其中' + protectedIntel.join('、') + '</small>' : '';
        if (p.hero === '線報員') {
            const goal = D.victoryThreshold(p.hero, version);
            return pill('red', '真', c.紅 + c.藍, goal, c.紅 + c.藍 === goal - 1) + pill('black', '黑', c.黑, 3, c.黑 >= 2) + breakdown;
        }
        if (p.hero === '偽造師') {
            const red = wanted === '紅', blue = wanted === '藍';
            return pill('red', red ? '己方' : '紅', c.紅 + (red ? c.己色 : 0), red ? 3 : null, red && c.紅 + c.己色 >= 2) +
                pill('blue', blue ? '己方' : '藍', c.藍 + (blue ? c.己色 : 0), blue ? 3 : null, blue && c.藍 + c.己色 >= 2) +
                pill('black', '轉色', c.己色, null, false) + breakdown;
        }
        return pill('red', '紅', c.紅, 3, wanted === '紅' && c.紅 >= 2) +
            pill('blue', '藍', c.藍, 3, wanted === '藍' && c.藍 >= 2) + pill('black', '黑', c.黑, 3, c.黑 >= 2) + breakdown;
    }

    // Each digit is a seat's faction index in a possible deal, in policy order.
    const markRoles = ['潛伏戰線', '軍情處', '打醬油'];
    function canMarkCamp(p, v, me) {
        return v.rulesVersion >= 71 && p?.i !== me && p?.alive && !v.showAllFactions && !p.role;
    }

    // A player's notes can override even a deduction shared by all server
    // rosters. Rebuild from the visible seats without using future reports.
    function dealsFromMarks(players, marks, version, probs) {
        const factionOnly = D.factionOnlyBotHeroes(version);
        const choices = players.map(p => {
            const fixed = p.role || marks.get(p.i) || p.probeResult?.role;
            if (fixed) return [markRoles.indexOf(fixed)];
            return [0, 1, 2].filter(rank => !p.probeResult?.excluded?.includes(markRoles[rank]) &&
                (rank !== 2 || (p.ai && !factionOnly.includes(p.hero))));
        });
        const remaining = markRoles.map(role => D.roles.filter(r => r === role).length);
        const deals = [];
        function visit(code, weight) {
            if (code.length === choices.length) {
                deals.push([code, weight]);
                return;
            }
            const candidates = choices[code.length];
            for (const rank of candidates) {
                if (!remaining[rank]) continue;
                // No joint weight exists for this hypothetical roster. Only
                // the unfixed seats contribute their current soft evidence.
                const likelihood = candidates.length === 1 ? 1 : Math.max(1e-12, probs[code.length][markRoles[rank]]);
                remaining[rank]--;
                visit(code + rank, weight * likelihood);
                remaining[rank]++;
            }
        }
        visit('', 1);
        return deals;
    }

    function markedReceipt(p, count, mark) {
        if (!mark || count.color === '黑') return count;
        const own = D.campColors[mark];
        if (p.hero === '偽造師' && own && (count.color === own || count.color === '轉色')) {
            const extra = count.color === own ? p.counts.己色 : p.counts[own];
            const after = count.after + extra;
            return { color: '己方情報', before: count.before + extra, after, consequence: after >= 3 ? mark + '獲勝' : '' };
        }
        if (!count.consequence) return count;
        const wins = count.color === '真情報' || count.color === own;
        return { ...count, consequence: wins && own ? D.camps[mark] + '獲勝' : '' };
    }

    function campButton(p, prediction, mark) {
        const label = mark ? D.camps[mark] + ' 100%' : prediction?.label || '未知身分';
        const title = '標記陣營 · ' + heroCaption(p) + ' · ' + label;
        return '<button type="button" class="identity camp-button" data-camp="' + (D.camps[mark] || '未知') +
            '" data-mark-seat="' + p.i + '" aria-haspopup="dialog" aria-controls="campDialog" title="' + esc(title) +
            '" aria-label="' + esc(title) + '">' + esc(label) + '</button>';
    }

    function seatSkillBadge(p, version) {
        const skillVersion = D.classicSkillVersion(version);
        const limited = skillVersion >= 124 ? p.skills.map(name => ({ name, left: skillUsesLeft(p, name, version) })).filter(s => s.left != null) : [];
        if (limited.length) {
            // Show the first skill that still has a use. The label names them all.
            const { name, left } = limited.find(s => s.left) || limited[0];
            const label = limited.map(s => s.name + skillStatus(p, s.name, version)).join('，');
            return '<span class="stealth-pill energy-status ' + (left ? 'skill-uses' : 'skill-spent') + (p.originalHero ? '' : ' beside-name') +
                (p.concealed ? '' : ' is-open') + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' +
                '<span>' + esc(name) + ' </span>' + (left ? '剩 ' + left : '用完') + '</span>';
        }
        if (p.perfumeInterferences != null) {
            const left = perfumeDrawsLeft(p, version);
            const regular = skillVersion < 124;
            const label = skillStatus(p, '攻守兼備', version) + (regular ? '，' + skillStatus(p, '調香', version) : '');
            return '<span class="stealth-pill is-open perfume-status ' + (left ? 'skill-uses' : 'skill-spent') +
                '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' +
                '<span>補<span>牌剩</span> ' + left + '<span> 次</span></span>' + (regular ? '<span><span>下次</span>摸 ' +
                perfumeTurnDraw(p, version) + '<span> 張</span></span>' : '') + '</span>';
        }
        if (p.roseEnergy != null) {
            // Small seats keep only the count, beside the camp or the name instead of on a line of its own.
            const label = skillStatus(p, '血染玫瑰', version);
            return '<span class="stealth-pill energy-status ' + (p.roseEnergy >= D.roseEnergyCost && !p.usedRose ? 'skill-uses' : 'skill-spent') +
                (p.originalHero ? '' : ' beside-name') + (p.concealed ? '' : ' is-open') + '" title="' + esc(label) + '" aria-label="' + esc(label) + '">' +
                '<span>能<span>量 </span></span>' + p.roseEnergy + '/' + D.roseEnergyCost + '</span>';
        }
        const trackedSkill = p.sniperUsesLeft != null ? '狙擊' : p.roseUsesLeft != null || p.usedRose ? '血染玫瑰' : p.usedLove || p.usedLoveGift ? '愛情' : p.usedTurnSkill || p.usedRoundBurn || p.usedRoundSkill ||
            (p.usedDisguise && '易容') ||
            version >= 12 && Object.keys(p.usedOnce || {}).find((name) => p.usedOnce[name]);
        const refilled = version >= 88 && version < 95 && trackedSkill === '棄卒保帥';
        const named = version >= 95 && p.refilledSeats?.length;
        const badge = p.roseBurnPending ? (version >= 95 ? '進階黑' : '玫瑰黑') + ' 1/2' : p.usedRoundBurn ? skillStatus(p, p.usedRoundBurn, version) :
            p.roseUsesLeft != null ? '血染玫瑰剩 ' + p.roseUsesLeft + ' 次' :
            p.collusionLeft != null ? (p.collusionLeft ? '合謀剩 ' + p.collusionLeft + ' 次' : '合謀已用完') :
            named ? '已指定 ' + named + ' 人' :
            refilled ? (p.handCount >= D.handLimitForVersion(version) ? '手牌已滿' : '可抽干擾者') :
            trackedSkill === '攻守兼備' ? '攻守兼備後續 2 張' :
            trackedSkill ? trackedSkill + skillStatus(p, trackedSkill, version) : p.concealed ? '潛伏' : '亮出';
        const available = p.roseBurnPending || p.sniperUsesLeft > 0 || (p.roseUsesLeft > 0 && !p.usedRose) ||
            (skillVersion === 123 && trackedSkill === '愛情' && !p.usedLove !== !p.usedLoveGift) ||
            p.collusionLeft > 0 || (refilled && p.handCount < D.handLimitForVersion(version));
        return '<span class="stealth-pill' + (available ? ' skill-uses' : trackedSkill || named ? ' skill-spent' : '') +
            (p.concealed ? '' : ' is-open') + '">' + esc(badge) + '</span>';
    }

    function seatHtml(p, v, me, targetHint, prediction, cards, mark) {
        const h = D.heroes[p.hero];
        const isActive = v.active === p.i && p.alive && !v.over;
        const isResponding = v.turn.includes(p.i) && v.active !== p.i && p.alive && !v.over;
        const locked = v.lockedSeats?.includes(p.i);
        const lured = v.luredSeats?.includes(p.i);
        const shortHint = targetHint && v.rulesVersion >= 88 && v.prompt?.startsWith('【偷天】') ?
            (p.i === me ? '燒普通黑' : '取真情報') : targetHint;
        const statusText = !p.alive || v.over
            ? ''
            : targetHint
              ? shortHint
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
            targetHint ? 'target' : '',
            p.alive ? '' : 'dead',
            p.concealed ? 'concealed-agent' : ''
        ]
            .filter(Boolean)
            .join(' ');

        return (
            '<div class="' +
            cls +
            '" data-seat="' +
            p.i +
            '" data-camp="' +
            esc(p.camp || D.camps[mark] || '') +
            '">' +
            '<span class="seat-avatar"><span class="agent-portrait" style="' +
            agentArt(h) +
            '"></span></span>' +
            '<span class="seat-main">' +
            '<span class="seat-top">' +
            (canMarkCamp(p, v, me) && !v.reviewing ? campButton(p, prediction, mark) :
                roleBadge(p.role, mark ? '標記・' + D.camps[mark] : prediction?.label)) +
            seatSkillBadge(p, v.rulesVersion) +
            '</span>' +
            '<button type="button" class="seat-title" aria-label="' +
            esc((targetHint ? '指定' : '查看') + ' ' + heroCaption(p) + ' · ' + (targetHint || '特工檔案')) + '"><strong>' +
            esc(heroCaption(p)) +
            '</strong><small>' +
            esc(p.i === me ? '你 · ' : '') +
            '手牌 ' +
            p.handCount +
            '</small></button>' +
            '<span class="intel-meters">' +
            intelMeters(p, v.rulesVersion, cards, mark) +
            '</span>' +
            (locked || lured
                ? '<span class="seat-flags">' +
                  (locked ? '<i class="flag-pill">鎖定必收</i>' : '') +
                  (lured ? '<i class="flag-pill lure">' + (v.rulesVersion >= 7 ? '傳遞繞過此席' : '調虎跳過') + '</i>' : '') +
                  '</span>'
                : '') +
            '</span>' +
            (statusText ? '<span class="seat-status">' + esc(statusText) + '</span>' : '') +
            (!p.alive ? '<span class="seal">暴露陣亡</span>' : '') +
            '</div>'
        );
    }

    class Table {
        constructor() {
            this.seat = 0;
            this.epoch = 0;
            this.items = [];
            this.majorSeconds = 4;
            this.fastForward = false;
            this.pack = '所有角色';
            this.pending = false;
            this.detailSeat = null;
            this.expandedSkills = new Set();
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

        finishEvent() {
            this.finishWait?.();
            for (const animation of $('fxLayer').getAnimations({ subtree: true })) animation.cancel();
            $('fxLayer').replaceChildren();
            for (const animation of $('eventProgress').getAnimations()) animation.cancel();
        }

        clearPlayback() {
            this.epoch++;
            clearTimeout(this.botTimer);
            this.finishEvent();
            this.items = [];
            this.running = false;
            this.reviewing = false;
            document.body.classList.remove('reviewing');
        }

        reset() {
            this.clearPlayback();
            this.rosterPages.show(0);
            this.draftPages.show(0);
            this.commandPages.show(0);
            this.handPage = 0;
            this.lastId = 0;
            this.presentedId = 0;
            this.lastShownAt = null;
            this.intervals = new Map();
            this.lane = [];
            $('notice').textContent = '';
            $('recentNotices').replaceChildren();
            $('actionInterval').hidden = true;
            $('currentUse').hidden = true;
            $('history').replaceChildren();
            this.renderLane();
            this.scored = false;
            this.selected = null;
            this.detailSeat = null;
            this.expandedSkills.clear();
            this.pending = false;
            this.campMarks = new Map();
            this.markStorage = null;
            this.role = null;
            this.hero = null;
            this.pack = '所有角色';
            this.boardReady = false;
            this.view = null;
            this.undoStack = [];
            if ($('undoBtn')) $('undoBtn').disabled = true;
            document.querySelectorAll('[popover]').forEach(el => el.hidePopover?.());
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
            const fresh = this.roomRound !== view.round || this.seat !== seat;
            if (fresh) {
                this.reset();
                this.roomRound = view.round;
                // A room reconnect can recreate this frame. Keep the notes in
                // this tab only and scope them to this room, seat and round.
                if (window.RoomTable?.code) {
                    this.markStorage = 'fengsheng-marks/' + window.RoomTable.code + '/' + seat;
                    try {
                        const saved = JSON.parse(sessionStorage.getItem(this.markStorage));
                        if (saved?.round === view.round && view.phase !== '選將' && !view.over) {
                            for (const [i, role] of saved.marks)
                                if (Number.isInteger(i) && Object.hasOwn(D.camps, role)) this.campMarks.set(i, role);
                        } else sessionStorage.removeItem(this.markStorage);
                    } catch {}
                }
            }
            this.seat = seat;
            // A running room may already have built its choices with the old captions.
            if (view.prompt?.includes('【封鎖】')) {
                const options = view.options.map(o => o.key === 'seal' ? { ...o, skill: '密令', label: D.bladeOrderLabels.seal } :
                    o.key === 'unlocked' ? { ...o, label: D.bladeOrderLabels.unlocked } : o);
                view = { ...view, prompt: view.prompt.replace('【封鎖】', '【密令】'), options };
            }
            if (view.rulesVersion >= 7 && view.transit) {
                const tr = view.transit, cards = tableFaces(view);
                const options = view.options.map((o) => {
                    if (view.rulesVersion >= 146 && cards[o.card]?.name === '調虎離山') return o;
                    const effect = view.rulesVersion < 96 && o.key.startsWith('swap/') ?
                        D.swapEffect(cards[tr.cardId], tr.publicColor, cards[o.card].color, view.players[tr.holder].hero) : o.effect;
                    return effect ? { ...o, label: '【' + cards[o.card].name + '】' + effect, effect } : o;
                });
                view = { ...view, options };
            }
            this.refresh(view, fresh && view.phase !== '選將');
        }

        refresh(v, rejoining = false) {
            this.cards = tableFaces(v);
            if (v.rulesVersion >= 7) v = { ...v, events: reportEvents(v, this.cards) };
            if (this.reviewing && this.view?.decision !== v.decision) this.selected = null;
            this.view = v;
            $('predictionBtn').hidden = !v.rolePredictions;
            if (!v.rolePredictions && $('predictionDialog').open) $('predictionDialog').close();
            const version = v.rulesVersion ?? 1;
            $('markRules').hidden = version < 71;
            $('soyDisplayRule').hidden = version < 118;
            const mode = $('openingMode'), detail = $('openingDetail');
            mode.hidden = detail.hidden = !v.openingStatus;
            if (v.openingStatus) {
                mode.dataset.status = v.openingStatus;
                mode.textContent = ({ ready: '待配對', pool: '平衡開局', adapted: '相近開局', missing: '缺開局池', stale: '池待更新',
                    unmatched: '一般配平' })[v.openingStatus];
                if (v.difficulty && v.difficulty !== 50) {
                    const label = F.openingDifficulties.find(d => d.rate === v.difficulty).label;
                    mode.textContent = label + (v.openingStatus === 'pool' ? '開局' : v.openingStatus === 'ready' ? '待配對' : '估配');
                }
                mode.title = detail.textContent = 'v' + version + ' · ' + F.openingDescription(v.openingStatus, v.difficulty) + '。';
            }
            if (this.rulesVersion !== version) {
                this.rulesVersion = version;
                this.handLimit = D.handLimitForVersion(version);
                const legacy = version < 3;
                this.legacy = legacy;
                this.heroes = D.heroesForVersion(version);
                this.skillDescriptions = D.skillsForVersion(version);
                $('cardOrderRules').hidden = version !== 4;
                $('simpleCardRules').hidden = version < 5;
                if (version >= 5) $('handLimitRule').textContent = version >= 118 ?
                    '回合中每人最多持有 ' + this.handLimit + ' 張手牌，回合結束時最多保留 ' + D.endTurnHandLimit + ' 張。' :
                    '手牌上限' + D.handLimitLabel(this.handLimit) + '。';
                $('endDiscardRules').hidden = version < 11;
                $('endDiscardRules').textContent = version >= 118 ?
                    '每回合結束時，從當回合玩家起依座次檢查全場。超過 ' + D.endTurnHandLimit +
                    ' 張的人自行選牌棄至上限，當回合玩家可再多棄。手牌每頁 8 張，分頁時可用的牌會排在前面。' :
                    '自己的回合結束前，可棄置任意張手牌，也可以全部保留。棄牌留出的空位可供之後摸牌使用。';
                const skillVersion = D.classicSkillVersion(version);
                const skillsOnFile = skillVersion >= 124;
                $('limitedSkillRules').hidden = version < 12;
                $('limitedSkillText').textContent = skillsOnFile ?
                    '各特工的技能寫在特工檔案。有次數限制的技能，座位與特工檔案會標示本局剩餘次數。' :
                    '限定技只可在自己的回合發動，每局一次。用過後，座位與特工檔案會標示「已使用」。';
                $('sniperRules').hidden = version < 18 || skillsOnFile;
                const advanced = version >= 95;
                $('sniperRules').textContent = version >= 89 ? '閃靈的【狙擊】每局可用兩次。有人收下情報時，可在判定勝負或陣亡前出手。燒毀一般情報消耗一次，燒毀' +
                    (advanced ? D.advancedBlack : '【擊殺】或【血染玫瑰】的黑情報') + '消耗兩次。' :
                    version >= 42 ? '閃靈的【狙擊】每局可用兩次。任何回合收下情報時，閃靈可在判定勝負或' + (version >= 43 ? '陣亡' : '瀕死') + '前出手。' + (version >= 49 ? '【擊殺】與【血染玫瑰】置入的黑情報直接結算。' : '【擊殺】置入的黑情報直接結算。') :
                    '閃靈的【狙擊】每局可用三次，座位會顯示剩餘次數。';
                if (version >= 114) $('sniperRules').textContent += '打醬油的閃靈不能燒毀紅藍角色的任何情報，包括致勝情報和第三張黑情報。';
                $('roundSkillRules').hidden = version !== 27;
                $('roundBurnRules').hidden = version < 28 || version >= 49;
                $('turnBurnRules').hidden = version < 49 || skillsOnFile;
                $('turnSkillRules').hidden = version < 88 || skillsOnFile;
                $('smartDrawRule').textContent = version >= 99 ?
                    (version >= 127 ? '刀鋒、大美女和黑玫瑰' : '刀鋒和大美女') + '以【精明】在自己的摸牌階段多摸一張牌。一般摸三張，空手時摸四張。' :
                    '刀鋒和大美女以【精明】在摸牌階段摸三張牌。';
                $('emptyDrawRule').textContent = version >= 99 ?
                    '【精明】再加一張，合計四張。【調香】照常摸三張或四張。' : '原本可摸三張或四張的人照常摸牌。';
                const soyDrawRule = version >= 118 ? '打醬油的摸牌階段固定摸' + (D.soyTurnDraw(version) === 3 ? '三' : '四') + '張' : '';
                if (soyDrawRule && !skillsOnFile) $('emptyDrawRule').textContent += soyDrawRule + '，空手、【精明】與【調香】不另加。';
                else if (skillsOnFile) $('emptyDrawRule').textContent = soyDrawRule + '，空手時不另加。';
                $('beretBurnRule').textContent = advanced ? '【偷天】不能燒毀' + D.advancedBlack + '。' :
                    '【偷天】不能燒毀玫瑰黑或【擊殺】的黑情報。';
                $('advancedBlackRules').hidden = !advanced;
                $('advancedBlackSource').textContent = version >= 110 ? '【血染玫瑰】放置的黑情報（進階）照常觸發收黑技能。' :
                    version >= 102 ? '【血染玫瑰】放置的黑情報（進階）可觸發【不屈】。' : version >= 98 ?
                    '【血染玫瑰】放置的黑情報（進階）即使是第三黑，也不觸發收黑技能。' :
                    '職業殺手的【擊殺】和黑玫瑰的【血染玫瑰】新增的都是黑情報（進階）。';
                if (skillsOnFile) {
                    const { game, receipt } = D.skillNumbersForVersion(version).狙擊;
                    $('advancedBlackBurnRule').textContent = '大美女的【愛情】可以燒毀，' + (game > 1 ? '閃靈的【狙擊】要消耗兩次' : '閃靈的【狙擊】不能燒毀') +
                        '，貝雷帽的【偷天】和小馬哥的【不屈】不能燒毀。' + ({ true: '', self: '別人收下情報時，閃靈不能出手。' }[receipt] ?? '閃靈不能在收件結算時出手。');
                } else {
                    $('advancedBlackBurnRule').textContent = '大美女的【愛情】一次就能燒毀，閃靈的【狙擊】要消耗兩次，貝雷帽的【偷天】不能燒毀。';
                }
                $('advancedAutoBurnRule').hidden = skillsOnFile;
                $('scentBurnRule').hidden = version < 97 || skillsOnFile;
                $('scentBurnRule').textContent = version >= 116 ? '【餘香】也不能燒毀進階黑。' : '致命香水陣亡時也可用【餘香】燒毀一張。';
                $('protectedReceiptRule').textContent = D.zhenweiBlocksCounter(version) ?
                    '三人收到普通或進階黑情報時，可各自發動【英雄】、【英雄本色】或【陽謀】。【真偽莫辨】分到的黑情報不能用【英雄本色】反擊' : version >= 110 ?
                    '三人收到普通或進階黑情報時，可各自發動【英雄】、【英雄本色】或【陽謀】' :
                    '三人每次收到普通黑情報，仍可各自發動【英雄】、【英雄本色】或【陽謀】。' +
                    (advanced ? D.advancedBlack : '【擊殺】與【血染玫瑰】置入的黑情報') + '略過這三個收黑效果';
                $('rosePlacementRule').textContent = version >= 127 ? '黑玫瑰【血染玫瑰】' + this.skillDescriptions.血染玫瑰 : skillVersion >= 123 ?
                    '每有一名角色開始回合（含黑玫瑰自己），黑玫瑰就累積 1 點能量，座位會顯示點數。自己回合開始時，可用 ' + D.roseEnergyCost +
                    ' 點能量發動【血染玫瑰】，在自己或他人的情報區新增一張黑情報（進階）。每回合限一次，剩下的能量保留，不消耗手牌。' : version >= 99 ?
                    '黑玫瑰在自己回合開始時，可用【血染玫瑰】在自己或他人的情報區新增一張黑情報（進階）。每回合限一次，不消耗手牌，也不額外摸牌。' : version === 98 ?
                    '黑玫瑰在自己回合開始時，可用【血染玫瑰】將一張自己的黑色手牌轉為黑情報（進階），放到自己或他人面前。每回合限一次。' : advanced ?
                    '黑玫瑰在自己的回合開始時，可用【血染玫瑰】在任一人的情報區新增一張' + D.advancedBlack + '，每局最多三次。' :
                    '黑玫瑰在自己的回合開始時，可用【血染玫瑰】在任一人的情報區新增一張玫瑰黑情報，每局最多三次。';
                if (version >= 113) $('rosePlacementRule').textContent += independentRoseRule;
                $('drawSupportRules').hidden = version < 94;
                $('loveDrawRule').textContent = skillsOnFile ? '' : version >= 110 ? '大美女【愛情】' + this.skillDescriptions.愛情 :
                    version >= 107 ? '大美女的【愛情】可讓一人摸三張牌。' :
                    '大美女的【愛情】可讓一人摸一張牌，手牌不足兩張的人改摸兩張。';
                $('beretRules').textContent = version >= 146 ?
                    '貝雷帽摸牌前先用【妙手】，再用【偷天】。可抽走最後一張手牌，也可每輪拿同一人的真情報。' :
                    version >= 94 ?
                    '貝雷帽摸牌前可用【妙手】從手牌至少兩張的其他角色手中隨機抽' + (skillVersion >= 123 ? '兩' : '一') + '張，再用【偷天】拿走他人一張真情報或燒毀自己一張普通黑情報。不能連續兩輪拿同一人的情報。' :
                    '貝雷帽摸牌前可用【妙手】隨機抽取他人一張手牌，再用【偷天】將他人的一張真情報收入手牌，或燒毀自己的一張普通黑情報。';
                $('collusionRule').textContent = '老槍的【合謀】在自己的回合最多可發動' + (skillVersion >= 123 ? '四' : '三') +
                    '次，每次隨機抽取他人一張手牌，可重複選同一人。';
                $('mourningRule').textContent = version >= 77 ?
                    '。每當有人陣亡，包括禮服蒙面人自己，都會發動【悼亡】，由禮服蒙面人指定一名存活角色將手牌補至八張。禮服蒙面人仍存活時可選自己。' :
                    '，因它陣亡時也一樣。';
                $('blackPlacementRules').hidden = version < 59 || skillsOnFile;
                $('heroicDrawRule').textContent = version >= 102 ? '小馬哥【英雄本色】' + this.skillDescriptions.英雄本色 +
                    (this.skillDescriptions.不屈 ? '【不屈】' + this.skillDescriptions.不屈 : '') +
                    (version >= 140 ? '禮服蒙面人【英雄】' + skillSummary('英雄', version) :
                        skillVersion >= 123 ? '禮服蒙面人收黑後若仍存活，可用【英雄】自己摸三張牌，並可讓另一人摸六張牌。' :
                        version >= 110 ? '禮服蒙面人收黑後若仍存活，可用【英雄】自己摸三張牌，或讓另一人摸六張牌。' :
                        '禮服蒙面人收到普通黑情報後若仍存活，可用【英雄】讓自己或他人摸四張牌。') :
                    version === 101 ? '小馬哥收到普通黑情報時，可用【英雄本色】在他人情報區新增一張黑情報，即使因此陣亡也可發動。自己的佈局階段可用一次【義氣】，指定一人摸兩張牌（可選自己）。' +
                    '禮服蒙面人收到普通黑情報後若仍存活，可用【英雄】讓自己或他人摸四張牌。' :
                    advanced ? '小馬哥收到普通黑情報時，可用【英雄本色】在他人情報區新增一張黑情報，再摸兩張牌。因收黑陣亡時仍可新增，但不摸牌。禮服蒙面人收到普通黑情報後若仍存活，可用【英雄】讓自己或他人摸四張牌。' :
                    version >= 88 ? '小馬哥收到普通黑情報時，可用【英雄本色】在他人情報區新增一張黑情報，即使因此陣亡也可發動。禮服蒙面人收到普通黑情報後若仍存活，可用【英雄】讓自己或他人摸四張牌。' :
                    version >= 83 ? '小馬哥以【英雄本色】放黑後摸一張牌。放黑不消耗手牌。若因收黑陣亡，仍可放黑，但不摸牌。' :
                    version >= 63 ? '小馬哥以【英雄本色】放黑後摸三張牌。若已陣亡，仍可放黑。' :
                    version >= 61 ? '小馬哥以【英雄本色】放黑後摸兩張牌。若已陣亡，仍可放黑。' :
                    version >= 60 ? '小馬哥存活時，每次以【英雄本色】放黑就摸一張牌。一般發報傳黑不摸牌。' :
                    '小馬哥存活時，每次發報傳黑或以【英雄本色】放黑，都立即摸一張牌。';
                $('roseBurnRules').textContent = advanced ? D.advancedTurnBurnRule : version >= 53 ? D.roseTurnBurnRule : '';
                $('refillRules').hidden = version < 49 || skillsOnFile;
                $('refillRule').textContent = version >= 96 ? '老金【棄卒保帥】' + this.skillDescriptions.棄卒保帥 : advanced ?
                    '老金在自己的回合傳出情報後，每次受他人干擾，都可用【棄卒保帥】指定一人（可選自己）摸六張牌，也可略過。每名角色每輪只能被指定一次，下次輪到老金時重新計算。手牌已滿的人不能指定。' :
                    '老金傳出的情報首次受他人干擾時，以【棄卒保帥】指定一人（可選自己）將手牌補至八張。';
                $('roseDrawRule').hidden = version < 72 || version >= 99;
                $('perfumeRules').hidden = version < 72 || skillsOnFile;
                $('refillBonusRule').hidden = version < 72 || advanced;
                $('refillBonusRule').textContent = version >= 88 ?
                    '老金再摸三張牌。同回合第二次起，可隨機抽取當次干擾者一張手牌。' :
                    version >= 83 ?
                    '指定自己只補至八張。指定他人時，對方補牌後老金再摸三張牌，即使對方手牌已滿也一樣。' :
                    '指定他人時，對方補牌後，老金再摸兩張牌。';
                $('perfumeRules').textContent = version >= 78 ?
                    '致命香水【攻守兼備】' + this.skillDescriptions.攻守兼備 + '【調香】' + this.skillDescriptions.調香 +
                    (version >= 97 ? '【餘香】' + this.skillDescriptions.餘香 + '收件時先結算【狙擊】，確認陣亡後才可發動。若同時觸發【悼亡】，先結算【悼亡】。' : '') :
                    '每名玩家的回合內，致命香水首次發動【攻守兼備】摸三張牌，之後每次摸兩張。只有成功干擾情報才算發動。每次摸牌前都可以先用【調香】騰出空位。';
                $('humanOnlyHeroes').textContent = advanced ? '四名特殊角色僅供真人選用。' :
                    version >= 33 ? D.humanOnlyClassicHeroes(version).join('、') + '與四名特殊角色僅供真人選用。' :
                    version >= 16 ? '黑玫瑰僅供真人選用，其餘特工皆可由 BOT 擔任。' : '黑玫瑰與六姐僅供真人選用。';
                if (version >= 55) {
                    const restricted = D.factionOnlyBotHeroes(version);
                    $('humanOnlyHeroes').textContent += restricted.length ? restricted.join('、') + '限紅、藍陣營選用。' :
                        '紅方、藍方和打醬油 BOT 都能選用 16 名經典角色。';
                }
                $('agentRosterTitle').textContent = version >= 33 ? '特工檔案' : '特工檔案（經典黑名單 16 員）';
                $('specialRules').hidden = version < 33;
                $('courierGoal').textContent = version >= 35 ? '三' : '兩';
                if (version < 33 && this.pack === '特殊角色') this.pack = '所有角色';
                $('priorDeliveryRules').hidden = version >= 7;
                $('lockedDeliveryRules').hidden = version < 5 || version >= 7;
                $('receiptSteps').hidden = version < 7;
                $('contestOrderRule').textContent = version >= 87 ?
                    '從待收人起，真人依逆時針順序出牌或略過。真人都略過後由 BOT 回應。' : '從待收人起逆時針輪流出牌或略過。';
                $('contestEffectRule').textContent = version >= 146 ?
                    '【調虎離山】可跳過收件人。全桌都能用同牌反制，收件人也可以。抵平後可追加調虎，直到無人跟牌。平手不動，調虎多一張才跳過一次，直達則回到發報者。' :
                    '出牌立即生效。【調虎離山】把收件人改為下一人，直達則改回發報者。';
                $('sealedDirectRule').hidden = version < 38;
                $('intelVisibilityRules').hidden = version < 7;
                $('inspectIntelRule').textContent = version >= 129 ? '譯電員會自動發動【速譯】私下查看這張情報。每回合前兩次查看時，各從一名有手牌的其他存活角色手中隨機抽一張。可以抽走最後一張。' :
                    skillsOnFile ? '譯電員會自動發動【速譯】私下查看這張情報。' : skillVersion >= 123 ? '譯電員會自動發動【速譯】私下查看這張情報。每回合前兩次查看時，都從手牌至少兩張的其他角色手中隨機抽取一張。' :
                    version >= 94 ? '譯電員會自動發動【速譯】私下查看這張情報。每回合首次查看時，從手牌至少兩張的其他角色手中隨機抽取一張。' :
                    version >= 46 ? '譯電員會自動發動【速譯】私下查看這張情報。每回合第一次查看時，指定一名其他存活角色並隨機抽取他的一張手牌。' :
                    version >= 45 ? '譯電員會自動發動【速譯】私下查看這張情報並摸兩張牌。' :
                    version >= 22 ? '譯電員可用【速譯】私下查看這張情報。' :
                    '【破譯】讓你私下看牌，再決定收下或拒收。';
                if (!skillsOnFile && this.skillDescriptions.傳譯) $('inspectIntelRule').textContent += '【傳譯】' + this.skillDescriptions.傳譯;
                $('privateProbeRules').hidden = version < 9;
                $('briefReceiptTiming').textContent = version >= 7 ? '進入爭奪的提示' : '強制收下';
                const eight = version >= 15;
                document.body.classList.toggle('eight-seats', eight);
                $('neutralPrediction').hidden = !eight;
                this.tableTitle = (eight ? '八人' : legacy ? '五人' : '六人') + '暗身分局';
                document.title = '風聲｜' + this.tableTitle;
                $('roleHeading').textContent = version >= 84 ? '你的陣營' : (version >= 35 ? '你的陣營（' : '你的秘密身分（') +
                    (eight ? '三紅、三藍、兩名打醬油' : legacy ? '兩紅兩藍一醬油' : '三紅三藍') + '）';
                const firstTurnRule = version >= 115 ?
                    '單人可在點將臺選難度。百分比是己方在全 BOT 模擬中的目標勝率，實戰結果會隨牌序和選擇而變。兩位以上真人固定平衡。' +
                    '選角後優先從開局池配對。多人房可替換一名角色，標為「相近開局」。缺池或找不到合適陣容時，依角色強度估配。' +
                    (D.splitsMaRose(version) ? '除非兩位真人自行選定，小馬哥與黑玫瑰不會同隊。' : '') + '從先手起依座號輪流。' :
                    version >= 65 ? '選角後優先抽取模擬過的平衡開局。多人房若無完全符合的陣容，可按真人選擇替換一角，標為「相近開局」。仍無法配對時使用一般配平。除非兩位真人自行選定，小馬哥與黑玫瑰不會同隊。從先手起依座號輪流。' :
                    version >= 64 ? '真人選角後，從符合各席陣營與角色的平衡開局中抽出 BOT 陣容與先手。沒有符合的開局時照常分配。從先手起依座號輪流。' :
                    version >= 19 ? '每局從八席隨機抽出先手，再依座號輪流。' : '1 號先行。';
                $('setupRules').textContent = eight ? '1 至 6 位真人，BOT 補滿八席，' + firstTurnRule +
                    (version >= 82 ? '暗發三名潛伏戰線（紅）、三名軍情處（藍）與兩名各自行動的打醬油 BOT。' :
                    version >= 54 ? '暗發三名潛伏戰線（紅）、三名軍情處（藍）與兩名同隊的打醬油 BOT。' :
                    '暗發三名潛伏戰線（紅）、三名軍情處（藍）與兩名打醬油。打醬油只由 BOT 擔任，彼此不相認，各自阻止紅藍兩方集滿三張。') : legacy
                    ? '五人各自暗發身分，兩名潛伏戰線、兩名軍情處與一名打醬油。'
                    : '六人各自暗發身分，三名潛伏戰線（紅方）與三名軍情處（藍方）。';
                this.soyRule = version >= 123 ? D.soySharedMissionRule : version >= 82 ? D.soyMissionRule : version >= 54 ? D.soyTeamRule : '';
                if (version >= 114) this.soyRule += independentSkillRule + '自行摸牌、看牌、一般發報與出牌照常。';
                if (soyDrawRule) this.soyRule += '開局每人發三張牌。' + soyDrawRule + '。';
                $('winRules').textContent = version >= 54 ? this.soyRule +
                    (version >= 123 ? '' : version >= 84 ? '開局後可在特工檔案查看角色擔任打醬油時的任務。' :
                        version >= 82 ? '選角或查看特工檔案時，可讀到角色擔任打醬油的任務。' : '') +
                    '打醬油收下任一色的第三張時，牌局也會繼續。紅、藍任一方有存活成員集滿三張己方情報，或對方全員陣亡，該陣營獲勝。' : eight
                    ? '紅、藍任一方有存活成員集滿 3 張己方情報，或對方全員陣亡，該陣營獲勝。打醬油沒有隊友、秘密任務或勝利條件。即使收滿 3 張紅或藍情報，對局仍繼續。他們照常使用角色技能、會因黑情報陣亡，存亡不影響勝負。' +
                        (version >= 45 ? '打醬油刀鋒可在傳出一般直達情報時下達【密令】。' : '打醬油不會分到刀鋒。')
                    : legacy
                    ? '紅、藍方任一存活成員集滿 3 張己方情報，或敵對勢力全員陣亡，即可獲勝。打醬油依所選特工的機密任務獲勝。'
                    : '任一存活成員集滿 3 張己方顏色的情報，或對方陣營全員陣亡，該陣營獲勝。';
                if (version >= 120) $('winRules').textContent += '第 ' + D.roundLimitForVersion(version) + ' 輪結束仍未分出勝負時，' +
                    (version >= 124 ? '先比兩隊個人持有的己方情報最高張數，多者勝。再比全隊陣亡人數，少者勝。最後比全隊己方情報總數，多者勝。' +
                        '相同才比下一項。三項都相同時，後手陣營獲勝。從本局先手座位算起，紅、藍之中先輪到的是先手陣營。' +
                        '陣亡隊員的情報仍計入。己方情報指紅方的紅、藍方的藍，加上線報員的任何真情報和偽造師的黑情報。打醬油不列入任何一項。' :
                        version >= 122 ? '先比兩隊個人持有的己方色情報最高張數，多者勝。再比全隊陣亡人數，少者勝。' +
                        '最後比全隊己方色情報總數，多者勝。相同才比下一項，三項都相同則平手。' +
                        '陣亡隊員的情報仍計入。紅方只算紅、藍方只算藍，打醬油不列入任何一項。' :
                        '紅藍兩隊依序比個人最多的己方色情報、全隊己方色情報總數、全隊紅藍情報總數。' +
                        '相同才比下一項，三項都相同則平手。陣亡隊員也列入，只看牌面顏色，黑情報與打醬油的情報不計。');
                $('privateProbeRules').textContent = version >= 80
                    ? '【試探】' + (version >= 83 ? D.probeDistribution : '共 12 張，紅、藍、黑各有以下四種。') +
                        '自己的佈局階段指定一名其他存活角色。' +
                        '潛伏補給、盤查潛伏只對潛伏戰線生效。軍情補給、盤查軍情只對軍情處生效。補給讓他摸一張牌，盤查由他自選棄一張手牌。' +
                        '只有你知道種類，陣營預測自動確認或排除該陣營。戰報只公開誰試探誰、摸一張、棄一張或沒有反應。' +
                        '陣營不符、打醬油、手滿不能摸或無牌可棄都顯示沒有反應。' +
                        (advanced ? '' : '【城府】') + '【拷問】【隔牆有耳】不論是否符合條件都照常結算。' + (skillsOnFile ? '' : '【隔牆有耳】每次結算都摸一張牌。') +
                        '【重鑄】自己的佈局階段可直接棄掉一張【試探】並摸一張牌，不指定目標、不限次數。這不算使用牌，不觸發任何技能，不能用【退回】重鑄。'
                    : version >= 32
                    ? '【試探】' + D.actionDescriptionsForVersion(version).試探 + (version >= 54 ? '打醬油試探另一名打醬油時，對方摸一張。' : '任一方是打醬油時，目標也要棄牌。') +
                        '棄哪張由目標決定，無牌可棄時略過。手牌已滿' +
                        D.handLimitLabel(this.handLimit) + '時略過摸牌。' +
                        '其他人只看到試探已結算。每個回合僅第一張結算的【試探】會觸發【隔牆有耳】。'
                    : eight
                    ? '【試探】的條件和結果只有出牌者看得到。未命中只排除牌面指定的陣營。拒收或攔截情報也只是線索。'
                    : '打出【試探】時，全桌都知道誰試探誰。只有出牌者看得到牌面條件和查到的陣營。手牌張數照常公開。';
                if (skillsOnFile) ;
                else if (version >= 107) $('privateProbeRules').textContent += '六姐【拷問】' + this.skillDescriptions.拷問;
                else if (version >= 80) $('privateProbeRules').textContent += '六姐【探底】' + this.skillDescriptions.探底 + '【拷問】' + this.skillDescriptions.拷問;
                else if (version >= 61) $('privateProbeRules').textContent += '六姐可用【探底】互換【試探】和【退回】。【拷問】' + this.skillDescriptions.拷問;
                else if (version >= 59) $('privateProbeRules').textContent += '六姐【拷問】' + this.skillDescriptions.拷問;
                else if (version >= 27) $('privateProbeRules').textContent += '六姐用【探底】可直接查明一人的陣營，結果只有六姐看得到。';
                $('deathRules').textContent = skillsOnFile
                    ? '收到第三張黑情報時，先結算收件時可用的技能。結算後仍有三張黑情報，該角色直接陣亡並公開身分。'
                    : version >= 43
                    ? '收到第三張黑情報時，閃靈仍可在收件結算時發動【狙擊】。結算後仍有三張黑情報，該角色直接陣亡並公開身分。'
                    : version >= 14
                    ? '收到第三張黑情報時，本人可先打出一張【燒毀】自救。若未自救，再從下一家起依序求援。有人打出【燒毀】就移除剛收到的黑情報，否則陣亡並公開身分。'
                    : version >= 12
                    ? '收到第三張黑情報時，從瀕死者的下一家起，其他存活者可依序打出一張【燒毀】移除剛收到的黑情報。無人救援才陣亡並公開身分。'
                    : version >= 8
                    ? '收到第三張黑情報時先求援。若【救美】未發動，從瀕死者的下一家起，其他存活者可依序打出一張【燒毀】，移除剛收到的黑情報，使其以兩黑存活。無人救援才陣亡並公開身分。'
                    : '角色累積 3 張黑情報即暴露陣亡，並公開身分。';
                if (skillsOnFile) ;
                else if (version >= 110) $('deathRules').textContent += '收到進階黑時也可選擇燒毀其他情報。燒毀進階黑仍消耗兩次【狙擊】。';
                else if (advanced) $('deathRules').textContent += D.advancedBlack + '剛新增時，閃靈只能消耗兩次【狙擊】燒毀這一張。';
                else if (version >= 89) $('deathRules').textContent += '【擊殺】或【血染玫瑰】剛新增黑情報時，閃靈只能消耗兩次【狙擊】燒毀這一張。';
                else if (version >= 53) $('deathRules').textContent += '【擊殺】或【血染玫瑰】置入第三黑時，收件人直接陣亡。只有【愛情】能燒毀【擊殺】情報。';
                else if (version >= 49) $('deathRules').textContent += '【擊殺】與【血染玫瑰】置入的黑情報只有【愛情】能燒毀。若這是第三張，收件人直接陣亡。';
                else if (version >= 27) $('deathRules').textContent += '若第三張黑情報由職業殺手用【擊殺】置入，收件人直接陣亡。';
                if (version >= 98 && !skillsOnFile) $('deathRules').textContent += '職業殺手【擊殺】' + this.skillDescriptions.擊殺;
                const deck = D.cardsForVersion(version);
                if (version >= 107 && !skillsOnFile) $('deathRules').textContent += '六姐【搜取】' + this.skillDescriptions.搜取;
                if (D.zhenweiBlocksCounter(version)) $('deathRules').textContent += '【真偽莫辨】分到的黑情報不觸發【英雄本色】反擊，即使是第三黑也一樣。其他收件和陣亡技能照常結算。收黑後仍存活時，【不屈】照常摸牌，職業殺手也可發動【擊殺】。';
                else if (version >= 140) $('deathRules').textContent += '【真偽莫辨】分出的情報照常觸發收件和陣亡技能，包含【擊殺】。';
                else if (version >= 116) $('deathRules').textContent += '【真偽莫辨】分出的情報照常觸發收件和陣亡技能。分到黑情報並存活時，職業殺手也可發動【擊殺】。';
                else if (version >= 110) $('deathRules').textContent += '【真偽莫辨】分牌時只觸發【狙擊】和【不屈】，陣亡仍會解鎖【搜取】。';
                const count = (field, value) => deck.filter((c) => c[field] === value).length;
                const deliveries = ['密電', '直達', '文本'].map((d) => d + ' ' + count('delivery', d)).join('、');
                const colors = cards => ['紅', '藍', '黑'].map(color => color + ' ' + cards.filter(c => c.color === color).length).join('、');
                const swaps = deck.filter(c => c.name === '調包');
                const directs = deck.filter(c => c.name === '直達情報');
                const lures = deck.filter(c => c.name === '調虎離山');
                $('deckRules').textContent = '全副 ' + deck.length + ' 張（' + deliveries + '，' + colors(deck) +
                    '），其中有 ' + count('name', '試探') + ' 張【試探】。' +
                    (version >= 73 ? '【調包】共 ' + swaps.length + ' 張（' + colors(swaps) + '）。' : '') +
                    (version >= 134 ? '【直達情報】共 ' + directs.length + ' 張（' + colors(directs) + '）。' : '') +
                    (version >= 140 ? '【調虎離山】共 ' + lures.length + ' 張（' + colors(lures) + '）。' : '') +
                    (version >= 146 ? '【退回】共 ' + count('name', '退回') + ' 張，當情報傳出時為密電。' : '') +
                    (version >= 94 ? (version >= 107 ? '【真偽莫辨】共 1 張，黑色。' :
                        version >= 101 ? '【真偽莫辨】共 2 張，紅、藍各 1 張。' : '【真偽莫辨】共 3 張，紅、藍、黑各 1 張。') +
                        D.actionDescriptionsForVersion(version).真偽莫辨 : '') +
                    (version >= 35 ? '抽完即換上一副洗好的 ' + deck.length + ' 張新牌，棄牌留在棄牌堆。' : '');
            }
            this.pending = false;
            if (!this.reviewing) this.selected = null;
            if (v.phase === '選將') {
                this.renderDraft();
                if ($('predictionDialog').open) this.renderPredictions();
                return;
            }
            this.boardReady = true;
            $('draft').hidden = true;
            $('battle').hidden = false;
            const freshEvents = v.events.filter((e) => e.id > this.lastId);
            this.lastId = v.events.at(-1)?.id || 0;
            if (this.reviewing) {
                // A room keeps advancing. A paused reader stays on the same report.
                if (this.running) this.items.push(...freshEvents);
                this.renderPlaybackTools();
                return;
            }
            if (rejoining) {
                this.items = [];
                this.restoreReport(v.events.length - 1);
            } else this.items.push(...freshEvents);
            if ($('predictionDialog').open) this.renderPredictions();
            this.renderBoard();
            if (!this.running) this.drain();
        }

        get pendingSelection() {
            // Each completed theft is a separate undo step. Stopping between
            // thefts keeps the previous card and its undo point.
            if (this.rulesVersion >= 88 && this.view.prompt?.startsWith('【合謀】'))
                return this.match.actions.at(-1)?.key === 'skill/合謀';
            return this.view.options.some(o => o.key === 'cancel');
        }

        choose(move) {
            if (
                this.pending ||
                this.showingEvent ||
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
                const hadCancel = this.pendingSelection;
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
                this.showingEvent ||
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
            if (this.pending || this.showingEvent || !this.view) return;
            const hadCancel = !this.online && this.pendingSelection;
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
                if (hadCancel && this.undoStack.length) this.undoStack.pop();
                this.view = this.match.view(0);
                this.selected = this.view.options.some((o) => o.card === id) ? id : null;
                this.renderBoard();
            }
        }

        undo() {
            if (this.reviewing || this.online || !this.match || !this.undoStack?.length) return;
            const wasOver = this.scored || !!this.match.winner;
            const targetLen = this.undoStack.pop();
            this.clearPlayback();
            this.pending = false;
            this.selected = null;
            this.scored = false;
            if ($('scoreDialog')?.open) $('scoreDialog').close();
            if ($('detailDialog')?.open) $('detailDialog').close();
            const record = this.match.record();
            this.match = F.Match.replay({ ...record, actions: record.actions.slice(0, targetLen) });
            if (this.match.rulesVersion >= 87) {
                // Reused event IDs must not put an old interval on a new contest.
                for (const id of this.intervals.keys()) if (id > this.match.sequence) this.intervals.delete(id);
                this.lastShownAt = null;
            }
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
                this.showingEvent ||
                document.querySelector('dialog[open]:not([data-live-report])') ||
                !this.match?.prompt ||
                this.match.winner ||
                this.match.prompt.seat === 0
            )
                return;
            const g = this.match;
            this.botTimer = setTimeout(() => {
                if (this.match !== g || this.showingEvent || !g.prompt || g.prompt.seat === 0) return;
                // No timer, table refresh or seat highlight for each private pass.
                const before = g.sequence;
                do {
                    if (!g.move(g.prompt.seat, g.bot())) return;
                } while (g.botContestPending && g.sequence === before);
                this.refresh(g.view(0));
            }, 0);
        }

        eventDurationMs(kind) {
            if (this.fastForward) return 0;
            if (briefEvents.has(kind)) return 500;
            if (resultEvents.has(kind)) return 2000;
            return this.majorSeconds * 1000;
        }

        waitForEvent(ms) {
            return new Promise(resolve => {
                this.finishWait = () => {
                    clearTimeout(timer);
                    this.finishWait = null;
                    resolve();
                };
                const timer = setTimeout(this.finishWait, ms);
            });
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
            } else if (useEvents.has(e.kind)) {
                const fromEl = seatEl(e.seat);
                const desk = $('deskZone');
                const deskTarget = desk.getClientRects().length ? desk : $('deskSummary');
                const toEl = e.target != null ? seatEl(e.target) : deskTarget;
                if (!fromEl || !toEl) return;
                const fBox = $('field').getBoundingClientRect(),
                    a = fromEl.getBoundingClientRect(),
                    b = toEl.getBoundingClientRect();
                const flyer = cardNode(e.kind === 'transmit' && !e.faceUp ? null : this.cards[e.card], { compact: true, delivery: e.delivery || e.as });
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

        get showingEvent() {
            return this.reviewing || this.running || this.items.length > 0;
        }

        // Resolved cards can merge several events. Step through the same rows
        // that the player saw in the log, never through Match.actions.
        get reportIndex() {
            return this.view.events.findLastIndex(e => e.id <= this.presentedId);
        }

        renderPlaybackTools() {
            const v = this.view;
            const count = v.events.length, index = this.reportIndex;
            const paused = this.reviewing && !this.running;
            document.body.classList.toggle('reviewing', this.reviewing);
            if ($('undoBtn')) $('undoBtn').disabled = this.reviewing || this.online || !this.undoStack?.length;
            $('stepBackBtn').disabled = this.pending || index < (this.showingEvent ? 1 : 0);
            $('pauseBtn').disabled = this.pending || index < 0;
            $('pauseBtn').classList.toggle('paused', paused);
            $('pauseBtn').textContent = paused ? '繼續播放' : '暫停';
            if (!this.reviewing) return;
            $('stepForwardBtn').disabled = index >= count - 1;
            $('reviewStep').textContent = '回看 ' + (index + 1) + ' / ' + count;
            $('reviewSlider').max = count;
            $('reviewSlider').value = index + 1;
            $('reviewSlider').setAttribute('aria-valuetext', '第 ' + (index + 1) + ' 步，共 ' + count + ' 步');
            $('phaseTag').textContent = paused ? '已暫停' : '回看中';
            $('deck').textContent = this.online && v.turn.includes(this.seat) ? '輪到你操作' : '回看模式';
        }

        restoreReport(index) {
            const events = this.view.events, event = events[index];
            this.presentedId = event?.id || 0;
            this.lane = [];
            let use;
            for (let i = index; i >= 0 && events[i].kind !== 'turn'; i--) {
                const e = events[i];
                if (!use && useEvents.has(e.kind)) use = e;
                if (laneEvents.has(e.kind) && this.lane.length < 4) this.lane.unshift(e);
                if (use && this.lane.length === 4) break;
            }
            this.renderLane();
            this.renderNotice(event);
            $('currentUse').hidden = !use;
            $('useText').textContent = use?.text || '';
            this.renderInterval(event);
        }

        seekReport(index) {
            if (this.pending || !this.boardReady || !this.view.events[index]) return;
            // Invalidate any waiting animation and prevent its finally block
            // from starting another BOT turn. The actual match stays intact.
            if (!this.reviewing || this.running) this.clearPlayback();
            this.reviewing = true;
            this.lastShownAt = null;
            this.restoreReport(index);
            this.renderBoard();
        }

        continueReports(toLatest = false) {
            if (!this.reviewing) return;
            const events = this.view.events;
            if (toLatest) {
                this.clearPlayback();
                this.restoreReport(events.length - 1);
            } else {
                this.items = events.slice(this.reportIndex + 1);
            }
            this.lastShownAt = null;
            this.drain();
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
                    if (!duration) continue;
                    $('eventProgress').animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], duration);
                    await Promise.all([this.animateEvent(e), this.waitForEvent(duration)]);
                }
            } finally {
                if (this.epoch === token) {
                    this.running = false;
                    this.reviewing = false;
                    this.renderBoard();
                    if ($('predictionDialog').open) this.renderPredictions();
                    if (this.view.over && !this.scored) {
                        this.scored = true;
                        if (!this.online) window.GameRecorder?.end();
                        if (!document.querySelector('dialog[data-live-report][open]')) this.score();
                    }
                    this.botFlow();
                }
            }
        }

        present(e) {
            const now = performance.now();
            // The elapsed time either side of a contest includes private polling.
            const contest = this.rulesVersion >= 87 && e.phase === '爭奪';
            if (!contest && this.lastShownAt != null && (!this.reviewing || !this.intervals.has(e.id)))
                this.intervals.set(e.id, (now - this.lastShownAt) / 1000);
            this.lastShownAt = contest ? null : now;
            this.presentedId = e.id;
            this.renderInterval(e);
            this.renderPlaybackTools();
            if ($('predictionDialog').open) this.renderPredictions();
            if (this.rulesVersion >= 7) {
                this.renderTransit();
                this.renderSeats();
            }
            this.renderEventCaption(e);
            this.renderNotice(e);
            if (useEvents.has(e.kind)) {
                $('currentUse').hidden = false;
                $('useText').textContent = e.text;
            }
            if ($('logDialog').open) {
                const history = $('history');
                history.querySelector('[aria-current]')?.removeAttribute('aria-current');
                if (!history.querySelector('.history-row')) history.replaceChildren();
                history.prepend(this.historyRow(e));
                $('copyHistory').disabled = false;
            }
        }

        renderInterval(e) {
            const seconds = this.intervals.get(e?.id);
            $('actionInterval').hidden = seconds == null;
            $('actionInterval').textContent = seconds == null ? '' : '間隔 ' + seconds.toFixed(1) + ' 秒';
        }

        renderEventCaption(e) {
            renderResponseOrder(e.responseOrder);
            if (e.phase) renderPhases(e.phase, e.responsePhase, this.rulesVersion);
            $('decision').textContent = e.text;
            $('round').textContent = turnLabel(e, this.rulesVersion);
            if (this.reviewing) $('statusLine').textContent = this.tableTitle + ' · 回看中';
            else if (e.kind === 'turn') $('statusLine').textContent = this.tableTitle + ' · ' + this.view.players[e.seat].hero + '回合';
            else if (e.kind === 'deal') $('statusLine').textContent = this.tableTitle;
        }

        renderNotice(event) {
            $('notice').textContent = event?.text || '';
            const events = this.view.events;
            const index = event ? events.findLastIndex(e => e.id === event.id) : 0;
            const recent = events.slice(Math.max(0, index - 2), Math.max(0, index)).reverse();
            $('recentNotices').replaceChildren(...recent.map(e => {
                const row = document.createElement('li');
                row.textContent = e.text;
                return row;
            }));
        }

        pushLane(e) {
            this.lane.push(e);
            if (this.lane.length > 4) this.lane = this.lane.slice(-4);
            this.renderLane();
        }

        renderLane() {
            const el = $('center');
            const ps = this.reviewing ? this.view.players.map(p => this.seatAtEvent(p)) : this.view?.players || [];
            const nodes = this.lane.slice().reverse().map((e, idx) => {
                const wrap = document.createElement('div');
                wrap.className = 'lane-item' + (idx ? ' is-past' : '');
                const visibleCard = e.kind === 'transmit' && !e.faceUp ? null : e.card;
                const card = cardNode(this.cards[visibleCard], { compact: true, inspect: true, delivery: e.delivery || e.as });
                const stamp = document.createElement('span');
                stamp.className = 'lane-stamp';
                const who = document.createElement('b');
                who.textContent = e.seat != null ? ps[e.seat]?.hero || '' : '';
                const what = document.createElement('small');
                if (e.effect) what.textContent = (e.kind === 'swap' ? '調包 · ' : '') + e.effect;
                else if (e.kind === 'transmit') what.textContent = e.interceptOnly ? '密令直達' : e.locked ? '鎖定直達' : '傳出' + e.delivery;
                else if (e.kind === 'swap') what.textContent = '調包換入暗牌';
                else if (e.kind === 'intel') what.textContent = this.cards[e.card]?.sniperOnly ? '追加黑情報' : '收下情報';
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
            $('factionDisplayOption').hidden = this.rulesVersion < 35;
            $('showAllFactions').checked = !!v.showAllFactions;
            $('showAllFactions').disabled = !mine || this.pending;
            $('soyDisplayOption').hidden = this.rulesVersion < 118;
            $('showSoyFaction').checked = !!v.showSoyFaction;
            $('showSoyFaction').disabled = !mine || this.pending;
            $('difficultyOption').hidden = !v.canChooseDifficulty;
            $('fixedDifficulty').hidden = v.difficulty == null || humans < 2;
            $('difficulty').disabled = !v.canChooseDifficulty || this.pending;
            $('difficulty').value = String(v.difficulty ?? 50);
            $('statusLine').textContent = this.tableTitle + ' · 挑選特工';
            $('draftSeats').innerHTML = v.players
                .map((p) => {
                    const fallback = p.ready ? '已選角 · 暗置' : p.ai ? (this.rulesVersion >= 64 ? 'BOT · 待分配' : 'BOT · 暗置') : '待選角 · 暗置';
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
            const draftNotice = this.rulesVersion >= 84 ? '' : this.rulesVersion >= 54 ? this.soyRule :
                this.rulesVersion >= 15 ? '兩名打醬油 BOT 不屬於任何陣營，不會獲勝，只會阻止紅、藍兩方集滿三張情報。' : '';
            const draftPrompt = mine
                ? (this.rulesVersion >= 15 ? '請選擇你的特工。' : '已暗發你的秘密身分，請自行選擇要扮演的特工角色（其他人的身分對彼此保密）。')
                : me.ready
                  ? '已選 ' + me.hero + '（秘密身分：' + me.role + '）。等候其他玩家選角（' + ready + '/' + humans + '）。'
                  : '等候' + (v.players[v.turn[0]]?.name || '其他玩家') + '先選擇特工角色。';
            const firstTurn = this.rulesVersion >= 64 ? '選角完成後決定 BOT 陣營與先手。' :
                this.rulesVersion >= 19 ? '本局由 ' + (v.active + 1) + ' 號先行。' : '';
            const hint = !v.canChooseDifficulty ? '' : v.openingStatus === 'ready' ?
                '百分比為己方目標勝率。' : '開局池未就緒，依角色強度估配。';
            $('draftStatus').textContent = firstTurn + draftNotice + draftPrompt + hint;

            const available = v.draft?.heroes || [];
            const specialEdition = this.rulesVersion >= 33;
            const packs = specialEdition ? [...draftPacks, '特殊角色'] : draftPacks;
            if (!packs.includes(this.pack)) this.pack = '所有角色';
            const list = Object.values(this.heroes).filter(a => this.pack === '特殊角色' ? a.special : true);
            this.role = me.role;
            if (mine) {
                if (!available.includes(this.hero) || !list.some(a => a.name === this.hero))
                    this.hero = list.find(a => available.includes(a.name))?.name;
            } else {
                this.hero = me.hero || available[0] || D.agents[0].name;
            }
            $('roles').innerHTML =
                '<div class="secret-role-banner" data-camp="' +
                esc(me.camp || '') +
                '"><span>' + (this.rulesVersion >= 35 ? '本局分配給你的陣營' : '本局暗發給你的身分（僅你可見）：') + '</span>' +
                roleBadge(me.role) +
                '</div>';
            $('roleGoal').textContent = me.role === '打醬油'
                ? (this.rulesVersion >= 54 ? this.soyRule : this.legacy ? '達成所選特工的機密任務即可獨自獲勝。' : '留意各座位已收的紅、藍情報，優先攔阻差一張就集滿的座位。')
                : '你是' + me.camp + '。任一存活隊員集齊 3 張' + D.campColors[me.role] + '情報，或敵對勢力全員陣亡，即可獲勝。';
            if (this.hero === '線報員') $('roleGoal').textContent = '你是' + me.camp + '。' + this.skillDescriptions.捷報;
            if (this.hero === '偽造師') $('roleGoal').textContent = '你是' + me.camp + '。你面前的黑情報與' +
                D.campColors[me.role] + '情報合計三張，你的陣營就獲勝。';
            $('filters').innerHTML = packs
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
                        (a.special ? '<span class="stealth-tag special-tag">特殊</span>' : a.stealth ? '<span class="stealth-tag">潛伏</span>' : '') +
                        '<strong>' +
                        esc(a.name) +
                        '</strong></button>'
                )
                .join('');
            const h = this.heroes[this.hero];
            $('draftPortrait').className = 'large-portrait' + (h ? ' agent-portrait' : '');
            $('draftPortrait').style = h ? agentArt(h) : '';
            $('draftPortrait').disabled = !h;
            $('draftPortrait').setAttribute('aria-label', '設定' + (h?.name || '角色') + '的畫風');
            const humanOnly = h && !D.canDraftHero(h, { ai: true, role: '潛伏戰線' }, this.rulesVersion);
            $('heroOrigin').textContent = h ? h.pack + ' · ' + h.gender + (humanOnly ? ' · 真人專用' : '') : '';
            $('heroName').textContent = h?.name || '等候派遣';
            $('draftFileBtn').textContent = [me.role, h?.name, '詳情'].filter(Boolean).join(' · ');
            $('heroMeta').textContent = h
                ? h.stealth
                    ? (this.rulesVersion >= 12 ? '開局蓋伏，首次發動角色技能時亮出' : '開局蓋伏潛伏，發動潛伏技時翻開亮出')
                    : '開局公開亮出，技能隨時生效'
                : '';
            const mission = h && this.rulesVersion < 84 ? D.missionForHero(h.name, this.rulesVersion) : '';
            $('heroDetail').innerHTML = h ? skillList(h.skills, this, mission, me.role === '打醬油') : '';
            $('confirmDraft').disabled = !mine || !h || this.pending;
        }

        renderCurrent() {
            if (this.view?.phase === '選將') this.renderDraft();
            else if (this.view) this.renderBoard();
        }

        eventIntel() {
            return this.view?.intelHistory?.findLast((entry) => entry.id <= this.presentedId)?.transit;
        }

        predictionAtEvent() {
            const v = this.view;
            if (!v?.rolePredictions) return;
            if (this.presentedId >= (v.events.at(-1)?.id || 0) && v.roleProbs) return { probs: v.roleProbs, deals: v.roleDeals };
            return v.rolePredictions.findLast((entry) => entry.id <= this.presentedId);
        }

        campReadingAtEvent(omitSeat) {
            const snapshot = this.predictionAtEvent();
            if (!snapshot?.probs) return {};
            const allDeals = snapshot.deals;
            const marks = new Map(this.campMarks);
            marks.delete(omitSeat);
            let deals = allDeals, rebuilt = false;
            for (const [seat, role] of marks) {
                deals = deals?.filter(([code]) => markRoles[code[seat]] === role);
            }
            if (marks.size && !deals?.length) {
                const latest = this.presentedId >= (this.view.events.at(-1)?.id || 0);
                const players = latest ? this.view.players : this.view.players.map(p => this.seatAtEvent(p));
                deals = dealsFromMarks(players, marks, this.rulesVersion, snapshot.probs);
                rebuilt = true;
                if (!deals.length) {
                    // Even four red notes stay pinned. There is no 3/3/2
                    // distribution in that case, so leave unmarked rows alone.
                    const probs = snapshot.probs.map((row, i) => marks.has(i) ?
                        Object.fromEntries(markRoles.map(role => [role, Number(marks.get(i) === role)])) : row);
                    return { probs, deals: allDeals, allDeals, conflict: true };
                }
            }
            const weighted = deals?.every(([, weight]) => weight > 0);
            if (!deals?.length || (deals === allDeals && weighted))
                return { probs: snapshot.probs, deals, allDeals };
            // Condition whole rosters to preserve the 3/3/2 totals. If an
            // old worker lost some weights, rely on legal rosters alone.
            const rows = snapshot.probs.map(() => ({ 潛伏戰線: 0, 軍情處: 0, 打醬油: 0 }));
            let total = 0;
            for (const [code, raw] of deals) {
                const weight = weighted ? raw : 1;
                total += weight;
                rows.forEach((row, i) => { row[markRoles[code[i]]] += weight; });
            }
            for (const row of rows) for (const role of markRoles) row[role] /= total;
            return { probs: rows, deals, allDeals, rebuilt };
        }

        predictionsAtEvent(omitSeat) {
            return this.campReadingAtEvent(omitSeat).probs;
        }

        seatAtEvent(p) {
            const state = this.view.publicSeatHistory?.[p.i]?.findLast((entry) => entry.id <= this.presentedId);
            const probeResult = this.probeAtEvent(p);
            if (!state) return { ...p, probeResult };
            const hero = state.hero ?? p.originalHero ?? p.hero;
            const role = p.i === this.seat || this.view.showAllFactions ||
                (this.view.showSoyFaction && p.role === '打醬油') ? p.role : state.role;
            // The deal notice precedes the silent three-card draw.
            const first = this.view.events[0];
            const handCount = first?.kind === 'deal' && first.id === this.presentedId ? 3 : state.handCount;
            const counts = { 紅: 0, 藍: 0, 黑: 0 };
            for (const id of state.intel) counts[this.cards[id].color]++;
            if (hero === '偽造師') {
                counts.己色 = counts.黑;
                counts.黑 = 0;
            }
            return { ...p, ...state, hero, handCount, skills: state.skills ?? this.heroes[hero]?.skills ?? p.skills,
                sniperUsesLeft: state.sniperUsesLeft, usedLove: state.usedLove, usedLoveGift: state.usedLoveGift, usedTurnSkill: state.usedTurnSkill,
                perfumeInterferences: state.perfumeInterferences, collusionLeft: state.collusionLeft,
                refilledSeats: state.refilledSeats, roseUsesLeft: state.roseUsesLeft, roseEnergy: state.roseEnergy, usedRose: state.usedRose,
                skillUses: state.skillUses,
                usedDisguise: state.usedDisguise, roseBurnPending: state.roseBurnPending,
                usedRoundSkill: state.usedRoundSkill, usedRoundBurn: state.usedRoundBurn, role, probeResult, camp: D.camps[role] || null, counts };
        }

        renderSeats() {
            let v = this.view;
            if (!this.boardReady || !v) return;
            const playing = this.showingEvent;
            if (playing && v.publicSeatHistory) {
                const players = v.players.map((p) => this.seatAtEvent(p));
                const tr = this.eventIntel();
                const turn = v.events.findLast((e) => e.kind === 'turn' && e.id <= this.presentedId);
                const lockedSeats = v.events.filter(e => e.id >= (turn?.id || 0) && e.id <= this.presentedId &&
                    (e.kind === 'lock' || (e.kind === 'transmit' && e.locked && !e.interceptOnly))).map(e => e.target);
                v = { ...v, players, lockedSeats, reviewing: this.reviewing, transit: tr?.received ? null : tr, turn: [], active: turn?.seat,
                    over: !!v.events.find((e) => e.kind === 'victory' && e.id <= this.presentedId),
                    luredSeats: players.filter((p) => p.lured).map((p) => p.i) };
            }
            const ps = v.players;
            if (this.campMarks.size && !this.reviewing) {
                // Only a public reveal or leaving play ends a private note.
                const priorSize = this.campMarks.size;
                for (const i of this.campMarks.keys()) if (!canMarkCamp(ps[i], v, this.seat)) this.campMarks.delete(i);
                if (priorSize !== this.campMarks.size) {
                    this.saveCampMarks();
                    if ($('predictionDialog').open) this.renderPredictions();
                }
            }
            const directOpt = !playing ? this.directSelectedOption() : null;
            const targetChoice = (i) => v.options.find((o) => o.key === String(i) && o.target === i);
            const isTarget = (i) => !playing && (targetChoice(i) || directOpt?.directTargets?.includes(i));
            const reading = this.campReadingAtEvent();
            const probing = directOpt?.key.startsWith('use/試探/') || v.prompt?.startsWith('【試探】') ||
                (v.rulesVersion >= 80 && /^【(?:試探 · |探底】)/.test(v.prompt));
            const targetHint = (p) => {
                if (!isTarget(p.i)) return '';
                if (v.prompt?.startsWith('【餘香】')) {
                    const eligible = p.intel.filter(id => v.rulesVersion < 116 || !this.cards[id].advanced);
                    if (eligible.length > 1) return '選一張燒毀';
                    const card = this.cards[eligible[0]];
                    return card.advanced ? '燒毀進階黑' : '燒毀' + card.color + '情報';
                }
                if (v.rulesVersion >= 89 && v.prompt?.startsWith('【狙擊】')) {
                    const costs = p.intel.map(id => this.cards[id].sniperCost || 1)
                        .filter(cost => cost <= ps[this.seat].sniperUsesLeft);
                    return '消耗 ' + [...new Set(costs)].sort().join(' 或 ') + ' 次';
                }
                if (v.rulesVersion >= 94 && v.prompt?.startsWith('【愛情】指定一人摸')) {
                    const count = v.rulesVersion >= 107 ? (p.skills.includes('調香') ? 3 : Math.min(3, this.handLimit - p.handCount)) :
                        p.handCount < 2 ? 2 : 1;
                    return p.handCount >= this.handLimit && !p.skills.includes('調香') ? '手牌已滿' : '可摸 ' + count + ' 張';
                }
                if (v.rulesVersion >= 88 && /【(?:合謀|妙手|陰謀)】/.test(v.prompt)) return targetChoice(p.i)?.targetHint || '隨機抽 1 張';
                if (v.rulesVersion >= 74 && v.prompt?.startsWith('【合謀】'))
                    return '可抽 ' + Math.min(2, p.handCount, this.handLimit - ps[this.seat].handCount) + ' 張';
                const hint = targetChoice(p.i)?.targetHint;
                if (hint) return hint;
                if (probing && ps[this.seat].skills.includes('拷問')) {
                    if (v.rulesVersion >= 81) return p.interrogated ? '已拷問，僅試探' : '尚未拷問';
                    if (v.rulesVersion >= 63 ? ps[this.seat].usedTurnSkill === '拷問' : p.interrogated) return '已拷問，僅試探';
                }
                const count = directOpt?.receiptCounts?.[p.i] || targetChoice(p.i)?.receiptCount;
                return count ? D.intelCountChange('若收下', markedReceipt(p, count, this.campMarks.get(p.i))) : '點此指定';
            };
            const renderSeat = (p) => seatHtml(p, v, this.seat, targetHint(p), rolePrediction(reading, p.i, p.probeResult),
                this.cards, this.campMarks.get(p.i));
            const n = ps.length;
            const rivalOffsets = Array.from({ length: n - 1 }, (_, k) => n - 1 - k);
            $('rivals').innerHTML = rivalOffsets
                .map((off) => renderSeat(ps[(this.seat + off) % n]))
                .join('');
            $('self').innerHTML = renderSeat(ps[this.seat]);
            if ($('campDialog').open) this.updateCampPicker(ps[this.markSeat], v);
            if ($('detailDialog').open && this.detailSeat != null) this.detail(this.detailSeat);
        }

        updateCampPicker(p, v) {
            const dialog = $('campDialog');
            if (!canMarkCamp(p, v, this.seat)) {
                dialog.close();
                return;
            }
            const mark = this.campMarks.get(p.i);
            // Omit this seat's mark so it can always be changed.
            const reading = this.campReadingAtEvent(p.i);
            const prediction = rolePrediction(reading, p.i, p.probeResult);
            $('campTitle').textContent = (p.i + 1) + ' 號 ' + heroCaption(p) + ' · 標記陣營';
            $('campReading').textContent = (mark ? '清除這席標記後' : '目前推測') + ' · ' + (prediction?.label || '未知身分');
            for (const b of dialog.querySelectorAll('[data-mark]')) {
                b.hidden = !!v.showSoyFaction && b.dataset.mark === '打醬油';
                b.disabled = !b.dataset.mark && !mark;
                if (b.dataset.mark) b.setAttribute('aria-pressed', String(b.dataset.mark === mark));
            }
            this.open('campDialog');
        }

        saveCampMarks() {
            if (this.markStorage) {
                try {
                    if (this.campMarks.size) sessionStorage.setItem(this.markStorage,
                        JSON.stringify({ round: this.roomRound, marks: [...this.campMarks] }));
                    else sessionStorage.removeItem(this.markStorage);
                } catch {}
            }
        }

        setCampMark(role) {
            const seat = this.markSeat;
            if (role) this.campMarks.set(seat, role);
            else this.campMarks.delete(seat);
            this.saveCampMarks();
            $('campDialog').close();
            this.renderSeats();
            this.renderTransit();
            if ($('predictionDialog').open) this.renderPredictions();
            const parent = $('detailDialog').open ? $('detail') : $('predictionDialog').open ? $('predictionRows') : $('rivals');
            parent.querySelector('[data-mark-seat="' + seat + '"]')?.focus({ preventScroll: true });
        }

        renderTransit() {
            const v = this.view;
            const box = $('transitPanel');
            const playing = this.showingEvent;
            const modern = this.rulesVersion >= 7;
            const frame = modern && this.eventIntel();
            const choices = !playing && this.selected != null ? v.options.filter((o) => o.card === this.selected && o.preview) : [];
            const option = choices.length === 1 ? choices[0] : null;
            const tr = playing ? frame : option?.preview || v?.transit || ((v?.phase === '結算' || v?.over) && frame?.received && frame);
            box.classList.toggle('with-action', modern && playing);
            if (!tr || (!modern && v.over)) {
                box.hidden = true;
                box.replaceChildren();
                $('deskStatus').textContent = '桌面行動';
                return;
            }
            box.hidden = false;
            const color = this.cards[tr.cardId]?.color || tr.publicColor;
            const recipient = v.players[tr.holder];
            const label = this.cards[tr.cardId]?.sniperOnly ? '追加給 ' : tr.received ? '已收件 ' : '收件人 ';
            $('deskStatus').textContent = (option ? '預覽 · ' : '') + label +
                (playing ? this.seatAtEvent(recipient) : recipient).hero + ' · ' + (D.colorLabel(color) || D.unknownColor);
            const cEl = cardNode(this.cards[tr.cardId], { compact: true, inspect: true, delivery: tr.delivery });
            if (modern) {
                box.replaceChildren(this.intelDetails(tr, option), cEl);
                return;
            }
            const sender = v.players[tr.sender],
                holder = v.players[tr.holder];
            const info = document.createElement('div');
            info.className = 'transit-info';
            const title = document.createElement('strong');
            title.textContent = tr.awaitingReceipt ? (this.rulesVersion >= 5 ? '待收情報 · 爭奪中' : '已宣告收下 · 等待回應') : tr.faceUp ? '公開傳遞中' : '暗中傳遞';
            if (tr.swappedBy != null) title.textContent += ' · ' + v.players[tr.swappedBy].hero + '已調包';
            if (tr.publicColor) title.textContent += ' · ' + tr.publicColor + '情報';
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

        intelTrail(name) {
            const { events, intelHistory } = this.view;
            const start = events.findLastIndex((e) => e.id <= this.presentedId && (e.kind === 'transmit' || e.kind === 'turn'));
            if (events[start]?.kind !== 'transmit') return;
            let holder = events[start].target;
            const trail = document.createElement('ol');
            trail.className = 'intel-trail';
            trail.setAttribute('aria-label', '這份情報的變動');
            for (let i = start + 1; i < events.length && events[i].id <= this.presentedId; i++) {
                const e = events[i];
                let change;
                if (e.kind === 'swap') {
                    const atSwap = intelHistory?.find((step) => step.id === e.id)?.transit;
                    const before = this.cards[e.discarded]?.color || atSwap?.previousColor;
                    const after = this.cards[atSwap?.cardId]?.color || atSwap?.publicColor;
                    change = (D.colorLabel(before) || D.unknownColor) + ' → ' + (D.colorLabel(after) || D.unknownColor);
                } else if (e.nextRecipient != null && e.nextRecipient !== holder) {
                    change = name(holder) + ' → ' + name(e.nextRecipient);
                    holder = e.nextRecipient;
                } else {
                    continue;
                }
                const row = document.createElement('li');
                const who = document.createElement('b');
                who.textContent = name(e.seat) + (e.kind === 'reject' ? '拒收' : '【' + e.as + '】');
                row.append(who, ' ' + change);
                trail.append(row);
            }
            return trail.childElementCount ? trail : null;
        }

        intelDetails(tr, preview) {
            const ps = this.showingEvent ? this.view.players.map(p => this.seatAtEvent(p)) : this.view.players;
            const holder = ps[tr.holder];
            const name = (i) => i === this.seat ? '你（' + ps[i].hero + '）' : ps[i].hero;
            const color = this.cards[tr.cardId]?.color || tr.publicColor;
            const info = document.createElement('div');
            info.className = 'transit-info';
            const status = document.createElement('small');
            const added = this.cards[tr.cardId]?.sniperOnly;
            const state = preview ? (preview.mode === 'send' ? '依牌面傳出時' : tr.placing ? '技能預覽' : '出牌預覽') :
                added ? '追加黑情報' : tr.received ? '已正式收件' : tr.placing ? '技能生效' : tr.awaitingReceipt || tr.forced ? '爭奪中' : '等待收件人決定';
            const route = tr.delivery ? ps[tr.sender].hero + '的' + tr.delivery : '直接放入情報區';
            const knowledge = tr.faceUp ? (preview && (preview.mode === 'send' || tr.placing) ? '出牌後公開' : '牌面公開') :
                tr.publicColor && tr.cardId == null ? '顏色公開，牌面蓋著' :
                tr.cardId != null ? '你已知牌面' : '暗牌';
            status.textContent = [state, route, ...(tr.interceptOnly ? ['【密令】不可拒收，可截獲'] : []), knowledge].join(' · ');
            const facts = document.createElement('dl');
            facts.className = 'intel-facts';
            const field = (label, value, key) => {
                const dt = document.createElement('dt'), dd = document.createElement('dd');
                dt.textContent = label;
                dd.textContent = value;
                dd.dataset.field = key;
                facts.append(dt, dd);
                return dd;
            };
            const trail = tr.delivery && preview?.mode !== 'send' ? this.intelTrail(name) : null;
            const changed = (preview || !trail) && tr.previousHolder != null && tr.previousHolder !== tr.holder;
            field(added ? '追加對象' : '收件人', (changed ? name(tr.previousHolder) + ' → ' : '') + name(tr.holder) +
                (tr.holder === tr.sender && tr.delivery ? '（發報者）' : ''), 'recipient');
            const original = preview?.key.startsWith('swap/') ? this.view.transit : null;
            const before = original ? D.originalIntelText(this.cards[original.cardId], original.publicColor) :
                !trail && tr.previousColor ? D.intelNature(tr.previousColor) : '';
            const intel = field('情報', (before ? before + ' → ' : '') + D.intelNature(color), 'intel');
            if (color) intel.dataset.intelColor = color;
            if (color && tr.count) {
                const projected = markedReceipt(holder, tr.count, this.campMarks.get(holder.i));
                const count = field(added ? '追加後的張數' : tr.received ? '收下時的張數' : '收下後的張數',
                    D.intelCountChange(holder.i === this.seat ? '你' : holder.hero, projected), 'count');
                if (projected.before === 2) count.classList.add('third-intel');
            }
            info.append(status, facts);
            if (trail) {
                info.append(trail);
                if (trail.childElementCount > 2) {
                    trail.classList.add('has-more');
                    const more = document.createElement('button');
                    more.type = 'button';
                    more.className = 'trail-more';
                    more.textContent = '完整傳遞經過（' + trail.childElementCount + '）';
                    more.onclick = () => {
                        const full = trail.cloneNode(true);
                        full.classList.remove('has-more');
                        this.detailSeat = null;
                        $('detailTitle').textContent = '情報傳遞經過';
                        $('detail').replaceChildren(full);
                        this.open('detailDialog');
                    };
                    info.append(more);
                }
            }
            if (tr.nextOnReject != null && !preview) {
                const next = document.createElement('small');
                next.textContent = '若拒收，收件人改為' + name(tr.nextOnReject) + (tr.nextOnReject === tr.sender ? '（發報者）' : '') + '。';
                info.append(next);
            }
            return info;
        }

        cardEffect(id, uses) {
            const me = this.view.players[this.seat], card = this.cards[id];
            if (this.rulesVersion >= 61 && me.skills?.includes('探底') && me.hand?.includes(id)) {
                if (this.rulesVersion >= 80) {
                    if (card.name === '退回') return '讓密電或文本反向傳遞。【探底】佈局時可當【試探】私查陣營，不摸棄。';
                    if (card.name === '試探') return card.shortRule + '【探底】也可當【退回】。';
                }
                if (card.name === '退回' && uses.some(o => o.skill === '探底')) return '讓密電或文本反向傳遞。佈局時也可用【探底】當【試探】。';
                if (card.name === '試探') {
                    const reverse = uses.find(o => o.as === '退回');
                    return reverse ? '【探底】當作【退回】使用，' + reverse.effect : '私下查明一人的陣營。同陣營摸一張，否則棄一張。也可用【探底】當【退回】。';
                }
            } else if (this.rulesVersion >= 59 && me.skills?.includes('拷問') && me.hand?.includes(id)) {
                if (card.name === '試探') return '【拷問】' + this.skillDescriptions.拷問;
                if (card.name === '退回' && uses.some(o => o.skill === '拷問'))
                    return card.shortRule + '佈局時可用【拷問】當【試探】。';
            }
            return uses.length === 1 ? uses[0].effect : undefined;
        }

        visibleHand(v, hand, playing) {
            const nav = $('handNav'), size = 8;
            const pages = Math.ceil(hand.length / size);
            nav.hidden = pages <= 1;
            if (nav.hidden) {
                this.handPage = 0;
                this.handDecision = null;
                nav.replaceChildren();
                return hand;
            }
            const usable = new Set(playing ? [] : v.options.map(o => o.card));
            // Sort only the displayed copy. Hand order is part of seeded theft and replay.
            const ordered = hand.slice().sort((a, b) => Number(usable.has(b)) - Number(usable.has(a)));
            const decision = [v.decision, playing, v.phase].join('/');
            if (this.handDecision !== decision) this.handPage = 0;
            this.handDecision = decision;
            this.handPage = Math.min(this.handPage, pages - 1);
            if (nav.childElementCount !== pages) {
                nav.replaceChildren(...Array.from({ length: pages }, (_, page) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.textContent = page + 1;
                    button.setAttribute('aria-label', '手牌第 ' + (page + 1) + ' 頁');
                    button.onclick = () => {
                        if (page === this.handPage) return;
                        this.handPage = page;
                        this.selected = null;
                        this.renderBoard();
                    };
                    return button;
                }));
            }
            for (const [page, button] of [...nav.children].entries())
                button.setAttribute('aria-current', page === this.handPage ? 'page' : 'false');
            return ordered.slice(this.handPage * size, (this.handPage + 1) * size);
        }

        renderBoard() {
            const v = this.view;
            if (!v || v.phase === '選將') return;
            this.renderPlaybackTools();
            const me = v.players[this.seat];
            this.renderSeats();
            this.renderTransit();
            if (this.reviewing) {
                // The public history records hand sizes, not the private faces
                // or pile counts at intermediate points in a room update.
                $('hand').replaceChildren();
                $('handNav').hidden = true;
                this.renderActions();
                this.renderEventCaption(v.events[this.reportIndex]);
                this.fitDesk();
                return;
            }
            if (!this.running && !this.items.length) {
                $('statusLine').textContent = v.winner
                    ? this.tableTitle + ' · ' + (v.winner === '平手' ? '平手' : v.winner + '獲勝')
                    : this.tableTitle + ' · ' + (v.players[v.active]?.hero || '') + '回合';
                $('round').textContent = turnLabel(v, this.rulesVersion);
            }
            if (this.rulesVersion < 4 || (!this.running && !this.items.length)) renderPhases(v.over ? '' : v.phase, v.responsePhase, this.rulesVersion);
            $('deck').textContent = '牌庫 ' + v.deck + '　棄牌 ' + v.discard;
            const mission = me.role === '打醬油' && D.missionForHero(me.hero, this.rulesVersion);
            $('myRole').textContent =
                me.hero +
                ' · 你的身分：' +
                (me.role || '未知') +
                (mission ? '（任務：' + mission + '）' : '');
            $('handCount').textContent = me.handCount + (Number.isFinite(this.handLimit) ? ' / ' + this.handLimit + ' 張' : ' 張');

            const hand = $('hand');
            const focused = document.activeElement.closest('#hand [data-card]')?.dataset.card;
            const playing = this.running || this.items.length > 0;
            hand.replaceChildren(
                ...this.visibleHand(v, me.hand || [], playing).map((id) => {
                    const uses = playing ? [] : v.options.filter((o) => o.card === id);
                    const canAction = uses.some((o) => o.mode === 'action');
                    const canSend = uses.some((o) => o.mode === 'send');
                    let status = uses.length ? '可選擇' : playing ? '戰報播放中' : unavailableReason(this.cards[id], v, this.seat, this.cards);
                    if (canSend) status = this.cards[id].locksOnSend ? '鎖定直達 · 指定必收' : canAction ? '可發動功能／傳情報' : '可傳情報';
                    else if (canAction) status = '可發動功能';
                    else if (uses.some((o) => o.mode === 'discard')) status = '可棄置';
                    if (uses.some(o => o.key === 'recast/' + id)) status = '可重鑄';
                    const b = cardNode(this.cards[id], { status, effect: this.cardEffect(id, uses), showProbe: this.rulesVersion >= 80 });
                    b.setAttribute('aria-pressed', String(this.selected === id));
                    if (!uses.length) b.classList.add('inactive');
                    return b;
                })
            );
            if (focused) hand.querySelector('[data-card="' + focused + '"]')?.focus({ preventScroll: true });
            this.renderActions();
            this.fitDesk();
        }

        renderActions() {
            const v = this.view;
            if (!v || v.phase === '選將') return;
            if (this.reviewing) {
                $('actions').replaceChildren();
                this.commandPages.show(0);
                return;
            }
            const me = v.players[this.seat],
                actor = v.players[v.turn[0]];
            const directOpt = this.directSelectedOption();
            $('phaseTag').textContent = this.running ? '播放中' : v.phase;
            $('inspectBtn').textContent = this.selected != null ? '選牌詳情' : '特工檔案';
            const selectedUses =
                this.selected != null ? v.options.filter((o) => o.card === this.selected) : [];
            let selectedGuide = '';
            if (directOpt?.skill === '血染玫瑰') {
                selectedGuide = '【血染玫瑰】點選一人（可選自己），將選好的手牌轉為' + D.advancedBlack + '。';
            } else if (v.phase === '佈局' && !v.responseOrder?.length && selectedUses.length) {
                let instruction = '選擇下方的出牌方式';
                if (directOpt) instruction = directOpt.mode === 'send' && this.rulesVersion >= 7 ?
                    D.directSendVisibility(directOpt.skill, this.rulesVersion) +
                        (this.heroes[me.hero]?.skills.includes('密令') ? '點選收件人後，可決定是否下達【密令】。' : '點選收件人，他可以收下或拒收。') : this.cards[this.selected].locksOnSend ?
                        '點選發亮的角色，他必須收下這張情報' : '點選發亮的角色直接送出';
                else if (selectedUses.some((o) => o.key.startsWith('sendDirect/'))) instruction = '可依牌面傳遞，或用技能改走直達';
                else if (selectedUses.some((o) => o.key.startsWith('sendLocked/'))) instruction = '可依牌面傳遞，或用技能當作鎖定直達';
                if (selectedUses.some((o) => o.mode === 'send' && o.delivery === '密電')) {
                    instruction = '密電發出時，只有你知道情報顏色，下家看到的是牌背。' + instruction;
                }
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
            const decision = [v.decision, this.selected].join('/');
            if (this.lastCommand !== decision) this.commandPages.show(0);
            this.lastCommand = decision;
            host.replaceChildren();
            if (this.running || this.pending || !v.turn.includes(this.seat) || v.over) {
                if (v.over && !this.running) host.innerHTML = '<button type="button" data-score>查看結算</button>';
                return;
            }

            let opts = v.options;
            if (opts.some(o => o.skill === '血染玫瑰' && o.directTargets)) {
                opts = opts.filter(o => o.card == null);
            } else if (this.selected != null && selectedUses.length) {
                opts = opts.filter((o) => o.card === this.selected || o.key === 'pass');
            } else if (opts.some((o) => o.target != null && o.key === String(o.target))) {
                // Target step: seats glow on board, including skills used during discard.
                opts = opts.filter((o) => o.target == null || o.key !== String(o.target));
            } else if ((v.rulesVersion >= 110 && opts.some(o => o.mode === 'gift')) ||
                v.phase === '棄牌' || (me.skills?.includes('調香') && opts.some(o => o.mode === 'discard'))) {
                opts = opts.filter((o) => o.card == null);
            } else if (v.phase === '佈局' && opts.some((o) => o.mode === 'send')) {
                // Keep only character active skills in the bar until a hand card is clicked
                opts = opts.filter((o) => o.card == null || !(me.hand || []).includes(o.card));
            }

            const frag = document.createDocumentFragment();
            const choosingProtected = this.rulesVersion >= 89 && v.prompt?.startsWith('【狙擊】') &&
                opts.some(o => this.cards[o.card]?.sniperCost);
            for (const o of opts) {
                const b = document.createElement('button');
                b.type = 'button';
                b.dataset.choice = o.key;
                const color = this.cards[o.card]?.color;
                const distinguish = o.effect && opts.some((other) => other.label === o.label && this.cards[other.card]?.color !== color);
                const label = this.rulesVersion >= 36 && this.rulesVersion < 80 && o.key === 'use/試探/' + this.selected && !o.skill
                    ? '使用【試探】查驗陣營' : o.label;
                b.textContent = (distinguish ? '用' + color + '牌 · ' : '') + label;
                if (choosingProtected && o.card != null && !this.cards[o.card].sniperCost) b.textContent += '（消耗 1 次）';
                if (o.mode === 'action' || o.skill) b.className = 'action-play';
                if (o.key.startsWith('recast/')) {
                    b.className = 'action-recast';
                    b.textContent = '重鑄 · 棄此牌摸一張';
                    b.setAttribute('aria-label', o.label);
                } else if (this.rulesVersion >= 80 && o.key.startsWith('use/試探/') && !o.skill) {
                    const spec = D.probeKinds[this.cards[o.card].probe];
                    b.textContent = spec.title.split(' · ')[1] + ' · ' + spec.targetRole +
                        (spec.effect === 'draw' ? '摸一張' : '自選棄一張');
                    b.setAttribute('aria-label', o.label);
                }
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
            let p = this.view?.players[i];
            if (p && this.showingEvent) p = this.seatAtEvent(p);
            const h = this.heroes[p?.hero];
            if (!p || !h) return;
            if (!$('detailDialog').open || this.detailSeat !== i) this.expandedSkills.clear();
            this.detailSeat = i;
            const mark = this.campMarks.get(i);
            const roleText = p.role ? p.role + '（' + p.camp + '）' : mark ? '標記・' + D.camps[mark] + ' 100%' :
                rolePrediction(this.campReadingAtEvent(), i, p.probeResult)?.label || '未知身分（暗置）';
            $('detailTitle').textContent = heroCaption(p) + ' · ' + roleText;
            const gallery = document.createElement('div');
            gallery.className = 'intel-gallery';
            for (const cid of p.intel) gallery.append(cardNode(this.cards[cid]));
            $('detail').innerHTML =
                '<div class="hero-panel">' +
                '<button type="button" class="large-portrait agent-portrait" data-portrait="' + esc(h.name) +
                '" aria-label="設定' + esc(h.name) + '的畫風" aria-haspopup="dialog" aria-controls="artDialog" style="' +
                agentArt(h) +
                '"><span>畫風</span></button>' +
                '<div><small>' +
                esc(p.name) +
                ' · ' +
                esc(h.pack) +
                ' · ' +
                (p.concealed ? '潛伏蓋伏中' : '已亮出') +
                '</small><h3>' +
                esc(heroCaption(p)) +
                '</h3>' + (!this.reviewing && canMarkCamp(p, this.view, this.seat) ?
                    campButton(p, { label: '標記陣營' }, mark) : '') +
                '<span class="intel-meters">' + intelMeters(p, this.rulesVersion, this.cards, mark) + '</span><span>手牌 ' +
                p.handCount +
                ' 張</span></div></div>' +
                '<div class="skill-list">' +
                skillList(p.skills || h.skills, this, D.missionForHero(p.hero, this.rulesVersion), p.i === this.seat && p.role === '打醬油', p) +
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

        historyEvents() {
            return (this.view?.events || []).filter(e => e.id <= this.presentedId).reverse();
        }

        historyStamp(e) {
            const seconds = this.intervals.get(e.id);
            const stamp = turnLabel(e, this.rulesVersion);
            return seconds == null ? stamp : stamp + ' · 距上個動作 ' + seconds.toFixed(1) + ' 秒';
        }

        historyRow(e) {
            const row = document.createElement('div');
            row.className = 'history-row';
            row.dataset.eventId = e.id;
            if (e.id === this.presentedId) row.setAttribute('aria-current', 'step');
            const meta = document.createElement('small');
            meta.textContent = this.historyStamp(e);
            row.append(meta, document.createTextNode(e.text));
            return row;
        }

        openHistory() {
            const history = $('history');
            const events = this.historyEvents();
            history.replaceChildren(...events.map(e => this.historyRow(e)));
            if (!events.length) history.textContent = '等待派遣特工。';
            $('copyHistory').disabled = !events.length;
            $('historyCopyStatus').textContent = '';
            $('historyClipboard').hidden = true;
            $('historyClipboard').value = '';
            this.open('logDialog');
        }

        async copyHistory() {
            const events = this.historyEvents();
            if (!events.length) return;
            const text = events.map(e => this.historyStamp(e) + '\n' + e.text).join('\n');
            const status = $('historyCopyStatus');
            const field = $('historyClipboard');
            const epoch = this.epoch;
            status.textContent = '';
            field.hidden = true;
            if (navigator.clipboard?.writeText) {
                try {
                    await navigator.clipboard.writeText(text);
                    if (this.epoch === epoch) status.textContent = '已複製';
                    return;
                } catch {
                    // A browser or an embedded table can deny direct clipboard access.
                }
            }
            if (this.epoch !== epoch || !$('logDialog').open) return;
            // HTTP tables need a selectable field inside the active modal.
            field.value = text;
            field.classList.remove('manual-copy');
            field.hidden = false;
            field.focus({ preventScroll: true });
            field.select();
            try {
                if (document.execCommand('copy')) {
                    field.value = '';
                    field.hidden = true;
                    $('copyHistory').focus({ preventScroll: true });
                    status.textContent = '已複製';
                    return;
                }
            } catch {}
            field.classList.add('manual-copy');
            status.textContent = '請手動複製';
        }

        renderPredictions() {
            const v = this.view;
            if (!v?.rolePredictions) return;
            const caughtUp = this.presentedId >= (v.events.at(-1)?.id || 0);
            const reading = this.campReadingAtEvent();
            const { probs } = reading;
            if (!probs) return;
            const privateClues = this.rulesVersion >= 107 ? '、你的【試探】【速譯】結果' :
                this.rulesVersion >= 80 ? '、你的【試探】【探底】【速譯】結果' :
                this.rulesVersion >= 27 && this.rulesVersion < 59 ? '、你用【試探】、【探底】或【速譯】取得的私人線索' :
                this.rulesVersion >= 22 ? '、你用【試探】或【速譯】取得的私人線索' :
                this.rulesVersion >= 13 ? '、你私下試探或破譯所得的線索' :
                this.rulesVersion >= 9 ? '、你的私下試探' : '';
            $('predictionPerspective').textContent = (this.rulesVersion >= 54 && this.rulesVersion < 82 ? '依三紅、三藍、兩名打醬油同隊' : this.rulesVersion >= 15 ? '依三紅、三藍、兩名打醬油' : '依三紅三藍') + '、你的身分（' + v.players[this.seat].role + '）' + privateClues +
                '和目前播到的公開戰報推算。' + (v.showAllFactions ? (v.phase === '選將' && this.rulesVersion >= 64 ?
                    '選角完成後顯示 BOT 陣營。' : '各席同時標示實際陣營，百分比為推算結果。') :
                    v.showSoyFaction ? '選角完成後顯示兩名打醬油，其餘席位只推算紅藍陣營。' :
                    this.rulesVersion >= 13 ? '幫人燒黑或用【調度】送手牌只算弱線索。' : '') +
                (this.rulesVersion >= 80 ? '你試探過的陣營會自動確認或排除。別人的試探只看公開結果。' : '') +
                (this.rulesVersion >= 71 && !v.showAllFactions && !this.reviewing ? '點身分即可改標。你的標記優先，固定為 100%。' : '') +
                (reading.conflict ? '無法按人數分配，未標記席位暫用原推算。' : reading.rebuilt ? '其餘席位依剩餘名額與可見線索重算。' : '');
            const raw = $('rawPredictions').checked;
            const format = (value, other) => raw ? String(value) : esc(formatProbability(value, other));
            $('predictionRows').innerHTML = v.players.filter((p) => p.i !== this.seat).map((p) => {
                const row = probs[p.i];
                const roles = Object.keys(row);
                const display = v.showAllFactions || (v.showSoyFaction && p.role === '打醬油');
                const publicRole = caughtUp || display ? p.role : v.publicSeatHistory?.[p.i]?.findLast((entry) => entry.id <= this.presentedId)?.role;
                const probe = this.probeAtEvent(p);
                const mark = !publicRole && this.campMarks.get(p.i);
                const status = publicRole ? (display ? '實際陣營・' : '已公開・') + D.camps[publicRole] :
                    mark ? '標記・' + D.camps[mark] : rolePrediction(reading, p.i, probe).status;
                const shown = caughtUp ? p : this.seatAtEvent(p);
                const editable = this.boardReady && !this.reviewing && canMarkCamp(shown, v, this.seat);
                const label = editable ? '<button type="button" class="prediction-status" data-mark-seat="' + p.i +
                    '" aria-haspopup="dialog" aria-controls="campDialog" aria-label="標記 ' + (p.i + 1) + ' 號陣營 · ' + status + '">' + status + '</button>' :
                    '<span class="prediction-status">' + status + '</span>';
                return '<tr><th scope="row"><span class="prediction-seat">' + (p.i + 1) + ' 號 · ' + esc(shown.hero || p.name) + '</span>' + label + '</th>' +
                    roles.map((role) => '<td>' + format(row[role], roles.reduce((s, r) => s + (r === role ? 0 : row[r]), 0)) + '</td>').join('') + '</tr>';
            }).join('');
        }

        probeAtEvent(p) {
            const result = p.probeResult;
            if (result?.history) return result.history.findLast((entry) => entry.id <= this.presentedId);
            return result?.id <= this.presentedId ? result : undefined;
        }

        score() {
            const v = this.view;
            if (!v) return;
            $('scores').innerHTML =
                '<div class="score-banner"><strong>' +
                (v.winner === '平手' ? '平手' : esc(v.winner) + (v.winner === '打醬油' ? '獨自獲勝' : '陣營獲勝')) +
                '</strong><p style="margin:4px 0 0">' +
                esc(v.winReason) +
                '</p></div><ul class="score-list">' +
                v.players
                    .map(
                        (p) =>
                            '<li><div><strong>' +
                            esc(heroCaption(p)) +
                            '</strong> · ' +
                            esc(p.name) +
                            ' ' +
                            roleBadge(p.role) +
                            (p.alive ? '' : ' <small>（陣亡）</small>') +
                            '</div><span class="intel-meters">' + intelMeters(p, this.rulesVersion, this.cards) +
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
                if (!d.hasAttribute('data-live-report')) clearTimeout(this.botTimer);
                const pages = this.dialogPages.get(d);
                pages.show(0);
                d.showModal();
                pages.fit();
            }
        }

        inspectCard(id) {
            this.detailSeat = null;
            $('detailTitle').textContent = F.cardSummary(id, this.cards);
            const gallery = document.createElement('div');
            gallery.className = 'intel-gallery card-inspection';
            const playing = this.showingEvent;
            const uses = playing ? [] : this.view.options.filter((o) => o.card === id);
            gallery.append(cardNode(this.cards[id], { effect: this.cardEffect(id, uses), showProbe: this.rulesVersion >= 80 }));
            $('detail').replaceChildren(gallery);
            if (!playing && !uses.length && this.view.players[this.seat].hand?.includes(id)) {
                const reason = document.createElement('p');
                reason.textContent = unavailableReason(this.cards[id], this.view, this.seat, this.cards);
                $('detail').append(reason);
            }
            this.open('detailDialog');
        }

        bind() {
            this.dialogPages = new Map(Array.from(document.querySelectorAll('dialog'), dialog =>
                [dialog, new FengshengPages(dialog.querySelector('.modal-body'), dialog.querySelector('h2').textContent)]));
            this.rosterPages = new FengshengPages($('generals'), '特工名單');
            this.draftPages = new FengshengPages(document.querySelector('.draft-details'), '選角資料');
            this.commandPages = new FengshengPages($('commands'), '桌面操作');
            const draftFile = $('draftFile');
            const supportsPopover = 'showPopover' in draftFile;
            const compactDraft = matchMedia('(max-width: 670px), (max-height: 500px)');
            const fitDraft = () => {
                draftFile.toggleAttribute('popover', supportsPopover && compactDraft.matches);
                $('draftSeatPanel').toggleAttribute('popover', supportsPopover && compactDraft.matches);
            };
            fitDraft();
            compactDraft.addEventListener('change', fitDraft);
            draftFile.addEventListener('toggle', e => { if (e.newState === 'open') this.draftPages.fit(); });
            const desk = $('deskZone');
            const deskPages = new FengshengPages($('deskContent'), '情報詳情');
            const field = $('field'), play = field.querySelector('.play-zone');
            const short = matchMedia('(max-width: 670px) and (max-height: 700px), (max-height: 480px)');
            const narrow = matchMedia('(max-width: 670px) and (orientation: portrait)');
            this.fitDesk = () => {
                if ($('battle').hidden) return;
                const open = supportsPopover && desk.matches(':popover-open');
                if (!open) desk.toggleAttribute('popover', supportsPopover && (short.matches || (narrow.matches && this.view?.players[this.seat]?.handCount > 6)));
                field.classList.remove('tight-table', 'compact-hand', 'compact-choices', 'brief-commands');
                this.commandPages.unpage();
                if (!open) deskPages.unpage();
                if (play.clientHeight < 160 || deskPages.overflows() || this.commandPages.overflows())
                    field.classList.add('tight-table');
                if (play.clientHeight < 125) field.classList.add('compact-hand');
                // A direct response like 狙擊 needs a full button row even without a seat picker.
                if (play.clientHeight < 48 || field.querySelector('.seat.target')) field.classList.add('compact-choices');
                if (supportsPopover && !open && deskPages.overflows())
                    desk.setAttribute('popover', '');
                if ($('actions').childElementCount && play.clientHeight < 150 &&
                    $('commands').scrollHeight > field.querySelector('.decision-bar').clientHeight - 12)
                    field.classList.add('brief-commands');
                this.commandPages.fit();
            };
            let pendingFit = 0;
            const queueFit = () => {
                if (!pendingFit) pendingFit = requestAnimationFrame(() => { pendingFit = 0; this.fitDesk(); });
            };
            new ResizeObserver(queueFit).observe($('battle'));
            const changed = new MutationObserver(queueFit);
            for (const area of [$('commands'), $('center'), $('transitPanel')])
                changed.observe(area, { childList: true, subtree: true });
            desk.addEventListener('toggle', e => {
                if (e.newState === 'open') { deskPages.show(0); deskPages.fit(); }
                else queueFit();
            });
            desk.onclick = (e) => {
                const b = e.target.closest('[data-inspect-card]');
                if (b) this.inspectCard(Number(b.dataset.inspectCard));
            };
            $('rulesBtn').onclick = () => this.open('rulesDialog');
            const showArt = name => {
                selectArtTarget(name);
                this.open('artDialog');
                $('artDialog').querySelector('input:checked').focus();
            };
            for (const button of document.querySelectorAll('[data-choose-art]')) button.onclick = () => showArt();
            $('draftPortrait').onclick = () => showArt(this.hero);
            $('detail').addEventListener('click', e => {
                const portrait = e.target.closest('[data-portrait]');
                if (portrait) showArt(portrait.dataset.portrait);
            });
            $('predictionBtn').onclick = () => {
                this.renderPredictions();
                this.open('predictionDialog');
            };
            $('rawPredictions').onchange = () => this.renderPredictions();
            $('stepBackBtn').onclick = () => {
                // A decision prompt has already replaced the last action's caption.
                this.seekReport(this.reportIndex - Number(this.showingEvent));
            };
            $('stepForwardBtn').onclick = () => this.seekReport(this.reportIndex + 1);
            $('pauseBtn').onclick = () => {
                if (this.reviewing && !this.running) this.continueReports();
                else this.seekReport(this.reportIndex);
            };
            $('fastForwardBtn').onclick = ({ currentTarget: button }) => {
                this.fastForward = !this.fastForward;
                button.setAttribute('aria-pressed', String(this.fastForward));
                button.title = this.fastForward ? '關閉快進，恢復原本速度' : '快進，略過動作等待與動畫';
                // Release the active report without discarding the queue or resuming a paused review.
                if (this.fastForward) this.finishEvent();
            };
            $('reviewSlider').oninput = e => this.seekReport(e.target.valueAsNumber - 1);
            $('goLiveBtn').onclick = () => this.continueReports(true);
            if ($('undoBtn')) $('undoBtn').onclick = () => this.undo();
            if ($('undoScoreBtn')) $('undoScoreBtn').onclick = () => this.undo();
            $('newBtn').onclick = () => this.open('newDialog');
            const startSolo = () => {
                if (['missing', 'stale'].includes(this.view?.openingStatus)) loadOpeningPool(() => this.start());
                else this.start();
            };
            $('restart').onclick = startSolo;
            $('nextBtn').onclick = () => (this.online ? window.RoomTable.next() : startSolo());
            $('confirmDraft').onclick = () => this.choose({ hero: this.hero });
            $('difficulty').replaceChildren(...F.openingDifficulties.map(d => new Option(d.label + ' · ' + d.rate + '%', d.rate)));
            $('difficulty').onchange = e => this.choose({ difficulty: Number(e.target.value) });
            $('showAllFactions').onchange = (e) => this.choose({ showAllFactions: e.target.checked });
            $('showSoyFaction').onchange = (e) => this.choose({ showSoyFaction: e.target.checked });
            const toggleSkill = e => {
                const button = e.target.closest('[data-skill-key]');
                if (!button) return;
                const k = button.dataset.skillKey;
                const expand = !this.expandedSkills.has(k);
                if (expand) this.expandedSkills.add(k);
                else this.expandedSkills.delete(k);
                button.setAttribute('aria-expanded', String(expand));
                button.querySelector('span').textContent = expand ? this.skillDescriptions[k] : skillSummary(k, this.rulesVersion);
            };
            $('heroDetail').addEventListener('click', toggleSkill);
            $('detail').addEventListener('click', toggleSkill);
            $('generals').onclick = (e) => {
                const b = e.target.closest('[data-hero]');
                if (!b || b.disabled) return;
                if (this.hero !== b.dataset.hero) this.expandedSkills.clear();
                this.hero = b.dataset.hero;
                this.draftPages.show(0);
                this.renderDraft();
            };
            $('filters').onclick = (e) => {
                const b = e.target.closest('[data-pack]');
                if (!b) return;
                this.pack = b.dataset.pack;
                this.rosterPages.show(0);
                this.draftPages.show(0);
                this.renderDraft();
            };
            $('hand').onclick = (e) => {
                const b = e.target.closest('[data-card]');
                if (!b || !this.view) return;
                const id = Number(b.dataset.card);
                if (this.showingEvent || this.pending) return this.inspectCard(id);
                const uses = this.view.options.filter((o) => o.card === id);
                if (uses.length) {
                    if (this.rulesVersion >= 110 && uses[0].mode === 'gift') return this.choose({ key: uses[0].key });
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
                    this.view.options.some((o) => o.key === 'cancel') &&
                    !this.view.prompt?.startsWith('【陰謀】') &&
                    !this.view.options.some((o) => o.mode === 'gift')
                ) {
                    this.switchHandCard(id);
                } else {
                    this.inspectCard(id);
                }
            };
            const openCampPicker = (button) => {
                this.markSeat = Number(button.dataset.markSeat);
                const p = this.view.players[this.markSeat];
                this.updateCampPicker(this.showingEvent ? this.seatAtEvent(p) : p, this.view);
            };
            $('campDialog').onclick = (e) => {
                const button = e.target.closest('[data-mark]');
                if (button && !button.disabled) this.setCampMark(button.dataset.mark);
            };
            $('detail').onclick = $('predictionRows').onclick = (e) => {
                const button = e.target.closest('[data-mark-seat]');
                if (button) openCampPicker(button);
            };
            const clickSeat = (e) => {
                const marker = e.target.closest('[data-mark-seat]');
                if (marker) return openCampPicker(marker);
                const b = e.target.closest('[data-seat]');
                if (!b || !this.view) return;
                const seatIdx = Number(b.dataset.seat);
                const key = b.dataset.seat;
                if (!this.showingEvent && this.view.options.some((o) => o.key === key && o.target === seatIdx)) {
                    this.choose({ key });
                } else if (!this.showingEvent && this.directSelectedOption()?.directTargets?.includes(seatIdx)) {
                    this.chooseCardTarget(this.directSelectedOption().key, key);
                } else {
                    this.detail(seatIdx);
                }
            };
            $('rivals').onclick = clickSeat;
            $('self').onclick = clickSeat;
            $('inspectBtn').onclick = () => this.selected != null ? this.inspectCard(this.selected) : this.detail(this.seat);
            $('commandHelp').onclick = () => {
                this.detailSeat = null;
                $('detailTitle').textContent = '操作說明';
                $('detail').replaceChildren(...[$('decision'), $('responseOrder')].filter(el => !el.hidden).map(el => {
                    const p = document.createElement('p');
                    p.textContent = el.textContent;
                    return p;
                }));
                this.open('detailDialog');
            };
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
            $('copyHistory').onclick = () => this.copyHistory();
            $('logDialog').addEventListener('close', () => {
                if ($('logDialog').open) return;
                $('historyClipboard').value = '';
                $('historyClipboard').hidden = true;
            });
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

    // Retry on a new solo round if the background worker was still building the pool.
    const poolURL = new URL('fengsheng-openings-v' + F.currentRulesVersion + '.js', document.currentScript.src);
    function loadOpeningPool(done) {
        const script = document.createElement('script');
        script.src = poolURL;
        script.onload = script.onerror = () => { script.remove(); done(); };
        document.head.append(script);
    }
    const selectArtTarget = setupArtPicker();
    if (window.RoomTable) window.game = new Table();
    else loadOpeningPool(() => { window.game = new Table(); });
})();
