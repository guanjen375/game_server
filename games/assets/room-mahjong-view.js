// Rooms opened before lastDiscards was added still send public rivers and melds.
function discardsFromRivers(state, previous, displayed) {
    const calls = [];
    for (const [i, p] of state.players.entries()) {
        for (const m of p.melds.slice(previous?.players[i].melds.length ?? 0)) {
            if (m.claimed != null) calls[m.from] = {tile: m.claimed, called: m.type};
        }
    }
    return state.players.map((p, i) => {
        const tile = p.discards.at(-1), call = calls[i];
        const old = previous?.players[i].discards;
        const wasOnTable = call && previous?.lastDiscard?.seat === i && previous.lastDiscard.tile === call.tile;
        if (tile != null && (!old || p.discards.length > old.length - (wasOnTable ? 1 : 0))) return {tile};
        return call || displayed[i] || (tile != null ? {tile} : null);
    });
}

export function mahjongTable(g, room) {
    let previous, lastDiscards = [];
    let latest, timer, received;
    const queue = [];
    const calls = {chow: '吃', pung: '碰', kong: '槓', win: '胡'};
    const renderPanel = g.renderPanel.bind(g);
    g.renderPanel = seat => {
        renderPanel(seat);
        const last = lastDiscards[seat];
        const panel = document.getElementById('panel-' + seat);
        panel.classList.toggle('room-mj-opponent', seat !== 0 && !!last);
        if (!last) return;
        const label = document.createElement('div');
        label.className = 'room-last-discard';
        label.dataset.tilePlayed = last.tile;
        label.innerHTML = TileArt.html(last.tile, 'tiny');
        label.firstElementChild.setAttribute('aria-hidden', 'true');
        label.append('打出 ' + tileName(last.tile) + (last.called ? '（被' + calls[last.called] + '）' : ''));
        if (seat) {
            const details = document.createElement('div');
            details.className = 'room-mj-details';
            details.append(...panel.children);
            panel.append(details);
        }
        panel.append(label);
    };
    g.nextHand = () => { if (!timer) room.next(); };
    g.pushUndo = () => {};
    const move = choice => { if (!timer) room.move({...choice, hint: g.hintShown}); };
    g.discard = (_, tile) => move({card: tile});
    g.humanSelfWin = () => move({key: 'self'});
    g.humanKong = (kind, tile) => move({key: kind + '-' + tile});
    g.humanClaim = (action, i) => move({key: action === 'chow' ? 'chow-' + i : action});
    g.humanRob = win => move({key: win ? 'win' : 'pass'});
    function paint(native, view, ctx) {
        const {players, remaining, lastDiscards: publicDiscards, ...state} = native;
        lastDiscards = publicDiscards || discardsFromRivers(native, ctx.fresh ? null : previous, ctx.fresh ? [] : lastDiscards);
        previous = native;
        if (!ctx.fresh && players.some((p, i) => p.melds.length > g.players[i].melds.length)) g.sound.playClaim();
        else if (!ctx.fresh && players.some((p, i) => p.discards.length > g.players[i].discards.length)) g.sound.playDiscard();
        Object.assign(g, state, {handNo: view.round, head: 0, tail: remaining - 1, lastResult: state.phase === 'end' ? state.history[0] : null});
        players.forEach((p, i) => {
            const name = ctx.names[i], bot = ctx.seats[(ctx.seat + i) % ctx.seats.length] === 'bot';
            Object.assign(g.players[i], p, {
                hand: Array.isArray(p.hand) ? p.hand : Array(p.hand).fill(null),
                name, short: i === 0 ? '您' : name, isAI: bot,
            });
            if (!bot) g.players[i].avatar = i === 0 ? '您' : '人';
        });
        if (g.phase === 'rob' && !g.claim?.humanOpt) g.phase = 'claim';
        if (ctx.decisionChanged) {
            g.selectedIndex = -1;
            g.hintTile = null;
            g.hintShown = false;
        }
        if (ctx.fresh) g.closeModal('resultModal');
        g.render();
        if (g.claim && !g.claim.humanOpt) {
            document.getElementById('actionBar').textContent = '等待其他玩家回應' + (state.phase === 'rob' ? '搶槓' : '這張牌') + '…';
            g.htmlCache.delete('actionBar');
        }
    }
    function present() {
        const {view, ctx} = latest;
        // The final live view already shows the last play and contains the actual legal actions.
        const replaying = queue.length > 1 || (queue.length > 0 && view.over);
        const next = document.querySelector('.room-next');
        if (next) next.disabled = replaying;
        if (replaying) {
            paint(queue.shift(), view, ctx);
            timer = setTimeout(present, 550);
            return;
        }
        timer = null;
        queue.length = 0;
        paint(view.native, view, ctx);
        if (ctx.ended) ctx.showResult(() => g.openResultModal());
        else if (!document.getElementById('scoreModal').classList.contains('hidden')) g.openScoreModal();
    }
    return (view, ctx) => {
        latest = {view, ctx};
        const count = view.playNumber, batch = view.playback || [];
        const first = count - batch.length;
        if (ctx.fresh || count == null || received < first || queue.length + count - received > 8) {
            // Rejoining a room resumes the current hand immediately.
            clearTimeout(timer);
            timer = null;
            queue.length = 0;
        } else {
            queue.push(...batch.slice(received - first));
        }
        received = count;
        if (!timer) present();
    };
}
