'use strict';
const {pageRules, check, perspective} = require('./rules.cjs');

function boardTable(slug, players) {
    const names = {banqi: 'game, Engine, pieceName', xiangqi: 'game, Engine, pieceChar', reversi: 'game, Engine'};
    const api = pageRules(slug, names[slug]);
    const g = api.game, keys = g.SEATS;
    keys.forEach((key, i) => Object.assign(g.PLAYERS[key], {isAI: players[i].ai, name: players[i].name, short: players[i].name}));
    g.settings.mode = 'pvp';
    const dark = slug === 'banqi', chess = slug === 'xiangqi';
    const current = () => keys.indexOf(chess ? g.seatOf(g.turn) : g.turn);
    const board = () => dark ? g.state.board : g.board;
    function moves() {
        if (g.gameOver) return [];
        if (chess) return g.legalMovesNow().map(m => ({from: m >> 7, to: m & 127}));
        if (!dark) return api.Engine.legalMoves(g.board, g.PLAYERS[g.turn].color).map(to => ({to}));
        const flips = Array.from(g.state.board).flatMap((p, to) => p === 15 ? [{to}] : []);
        return flips.concat(g.getCurrentMoves().map(m => ({from: m >> 5, to: m & 31})));
    }
    function cell(code) {
        if (!code) return {label: ''};
        if (dark && code === 15) return {label: '暗', tone: 'back'};
        if (!dark && !chess) return {label: code === 1 ? '黑' : '白', tone: code === 1 ? 'black-disc' : 'white-disc'};
        const side = chess ? code >> 4 : Number(code > 7);
        return {label: chess ? api.pieceChar(side, code & 15) : api.pieceName(code), tone: side ? 'black' : 'red'};
    }
    function nativeView(seat) {
        const pos = perspective(seat, 2), local = k => pos.key(k, keys);
        function outcome(r) {
            if (!r) return null;
            const o = {...r};
            if ('winner' in o) o.winner = local(r.winner);
            if ('winnerSeat' in o) o.winnerSeat = local(r.winnerSeat);
            if (r.names) o.names = pos.keyed(r.names, keys);
            if (r.colors) o.colors = pos.keyed(r.colors, keys);
            return o;
        }
        const state = {
            players: pos.order(keys.map(k => {
                const {name, isAI, color, record, captured} = g.PLAYERS[k];
                return {name, isAI, color, record, captured};
            })),
            turn: chess ? g.turn : local(g.turn), lastMove: g.lastMove,
            moveLog: g.moveLog.map(m => m.seat ? {...m, seat: local(m.seat)} : m),
            result: outcome(g.result), roundHistory: g.roundHistory.map(outcome),
        };
        if (dark) {
            const {board, pool, alive, hidden, quiet} = g.state;
            return {...state, state: {board: [...board], pool: [...pool], alive: [...alive], hidden, quiet},
                moveNumber: g.moveNumber, positionHistory: g.positionHistory};
        }
        if (chess) return {...state, board: [...g.board], idAt: [...g.idAt], pieces: g.pieces,
            king: g.king, ply: g.ply, quiet: g.quiet, history: g.history};
        return {...state, board: [...g.board], moveNumber: g.moveNumber};
    }
    let round = 0;
    return {
        start() { g.roundNumber = ++round; g.startRound(); },
        advance() { while (!g.gameOver && players[current()].ai) g.executeAITurn(); },
        view(seat) {
            const turn = current();
            const winner = g.result?.winner ?? g.result?.winnerSeat;
            const colorNames = slug === 'reversi' ? ['', '黑子', '白子'] : ['紅方', '黑方'];
            const last = g.lastMove;
            return {
                round, turn: g.gameOver ? [] : [turn], over: g.gameOver, native: nativeView(seat),
                decision: !g.gameOver && turn === seat ? String(g.moveLog.length) : null,
                status: g.gameOver ? (winner ? g.PLAYERS[winner].name + '獲勝' : '和局') + ' · ' + g.result.reasonText
                    : dark && g.PLAYERS[g.turn].color === null ? '翻開第一枚棋子決定陣營'
                        : chess && g.moveLog.at(-1)?.check ? '將軍，請應將' : '請選擇落點',
                stats: keys.map(k => {
                    const p = g.PLAYERS[k], color = colorNames[p.color] || '待翻棋';
                    return slug === 'reversi' ? color + ' · ' + g.board.filter(n => n === p.color).length + ' 子' : color;
                }),
                board: {width: chess ? 9 : 8, cells: Array.from(board(), cell),
                    legal: !g.gameOver && turn === seat ? moves() : [], last: last?.to ?? last?.sq,
                    flipped: chess && g.PLAYERS[keys[seat]].color === 1},
            };
        },
        move(seat, m) {
            const allowed = moves().find(a => a.from === m.from && a.to === m.to);
            check(allowed);
            const before = g.moveLog.length;
            if (chess) g.performMove(m.from, m.to);
            else if (!dark) g.performMove(keys[seat], m.to);
            else g.performAction(keys[seat], m.from === undefined ? {type: 'flip', sq: m.to}
                : {type: board()[m.to] ? 'capture' : 'move', from: m.from, to: m.to});
            if (m.hint === true) g.moveLog[before].hint = true;
        },
        record: () => g.getRecord(),
    };
}
module.exports = boardTable;
