export function boardTable(g, room) {
    const chess = room.game === 'xiangqi', dark = room.game === 'banqi';
    let canAct = false;
    g.isHumanTurn = () => canAct;
    g.startNextRound = room.next;
    if (dark) {
        g.performAction = (_, a) => room.move({from: a.from, to: a.type === 'flip' ? a.sq : a.to, hint: !!g.hint});
    } else if (chess) {
        g.performMove = (from, to) => room.move({from, to, hint: !!g.hint});
    } else {
        g.performMove = (_, to) => room.move({to, hint: g.hint >= 0});
    }
    return (view, ctx) => {
        const {players, ...state} = view.native;
        const before = g.board;
        canAct = !view.over && view.decision !== null;
        Object.assign(g, state, {roundNumber: view.round, gameOver: view.over, selectedSq: -1, hint: dark || chess ? null : -1});
        g.SEATS.forEach((seat, i) => Object.assign(g.PLAYERS[seat], players[i], {
            name: ctx.names[i] + (i === 0 ? '（您）' : ''), short: i === 0 ? '您' : ctx.names[i],
        }));
        if (ctx.fresh) {
            g.closeScoreModal();
            if (chess) {
                g.flipped = g.PLAYERS.south.color === 1;
                g.drawBoardLines();
                g.buildPieces();
            }
        } else if (g.lastMove) {
            const last = g.moveLog.at(-1);
            if (dark) {
                g.pendingAnim = {...g.lastMove, captured: last.captured, jump: last.jump};
                if (last.kind === 'flip') g.sound.playFlip();
                else if (last.captured) g.sound.playCapture();
                else g.sound.playMove();
            } else if (chess) {
                g.movingId = g.idAt[g.lastMove.to];
                if (last.captured) g.sound.playCapture(); else g.sound.playMove();
            } else {
                const {sq, color} = g.lastMove;
                const flips = g.board.flatMap((v, i) => v === color && before[i] && before[i] !== color ? [i] : []);
                g.pendingAnim = {sq, flips};
                g.sound.playPlace();
            }
        }
        g.renderAll();
        document.getElementById('sub-north').textContent = '連線對手';
        document.getElementById('turn-badge-north').textContent = '對手回合';
        if (!canAct) document.getElementById('actionHint').textContent = view.over
            ? (ctx.seat === 0 ? '本局結束，可在戰績板開始下一局。' : '本局結束，等待房主開始下一局。')
            : '等待' + ctx.names[1] + '走棋。';
        if (ctx.ended) ctx.showResult(() => g.openScoreModal(true));
        else if (!document.getElementById('scoreModal').classList.contains('hidden')) g.openScoreModal(false);
    };
}
