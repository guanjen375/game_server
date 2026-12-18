// These adapters feed each original table its own seat's view of the shared game.
import {boardTable} from './room-board-view.js';
import {pokerTable, gongZhuTable} from './room-card-view.js';
import {mahjongTable} from './room-mahjong-view.js';

function roomControls(room, seat, seats) {
    const root = document.documentElement;
    root.dataset.roomSeat = String(seat);
    const menu = document.querySelector('.table-menu .menu-panel');
    const who = '玩家 ' + (seat + 1) + (seat === 0 ? '（房主）' : '');
    const info = document.createElement('div');
    info.className = 'room-seat-info';
    const number = document.createElement('strong');
    number.textContent = '房間 ' + room.code;
    info.append(number, document.createTextNode(who));
    menu.prepend(info);
    if (seat === 0) {
        const next = document.createElement('button');
        next.type = 'button';
        next.className = 'table-tool room-next';
        next.innerHTML = '<i class="ui-icon i-play-fill" aria-hidden="true"></i><span>開始下一局</span>';
        next.onclick = room.next;
        const close = document.createElement('button');
        close.type = 'button';
        close.id = 'endRoom';
        close.className = 'table-tool room-close';
        close.innerHTML = '<i class="ui-icon i-chevron-left" aria-hidden="true"></i><span>關閉房間</span>';
        close.onclick = room.close;
        menu.append(next, close);
    }
    const home = document.querySelector('.table-home');
    if (home) home.target = '_top';

    const bots = seats.filter(s => s === 'bot').length;
    for (const block of document.querySelectorAll('[data-table-settings]')) {
        const personal = block.querySelector('[data-setting="showMoves"], [data-setting="discardMode"]')?.closest('label');
        const caption = block.firstElementChild;
        caption.textContent = '房間 ' + room.code + ' · ' + (seats.length - bots) + ' 位玩家' + (bots ? '、' + bots + ' 位 BOT' : '');
        block.replaceChildren(caption);
        if (personal) block.append(personal);
    }
}

export function mount(game, room) {
    let render;
    switch (room.game) {
    case 'sanguosha': case 'sanguosha-ol': case 'fengsheng': case 'splendor': case 'criminal-dance': case 'love-letter':
        render = (view, ctx) => game.syncRoom(view, ctx.seat, ctx.seats, ctx.showResult); break;
    case 'gongzhu': render = gongZhuTable(game, room); break;
    case 'bigtwo': case 'paipaizhan': render = pokerTable(game, room); break;
    case 'mahjong': case 'mahjong-me': render = mahjongTable(game, room); break;
    default: render = boardTable(game, room);
    }
    let previous, resultTimer, tableVersion;
    room.connect((view, seat, seats, state) => {
        if (!previous) roomControls(room, seat, seats);
        if (state?.botChoices) room.botSetting(document.querySelector('.room-seat-info'), state);
        if (state?.tableVersion != null && tableVersion === state.tableVersion) return;
        tableVersion = state?.tableVersion;
        const names = seats.map((_, i) => {
            const absolute = (seat + i) % seats.length;
            return (seats[absolute] === 'bot' ? 'BOT ' : '玩家 ') + (absolute + 1);
        });
        // After a settlement, 排排站 may start another match at round 1.
        const fresh = !previous || previous.round !== view.round || (previous.over && !view.over);
        const ended = view.over && (!previous?.over || fresh);
        if (fresh) clearTimeout(resultTimer);
        // Give the final move time to appear on the board before opening the result dialog.
        const showResult = open => {
            if (fresh) open();
            else resultTimer = setTimeout(open, 950);
        };
        render(view, {seat, seats, names, fresh, ended, showResult, decisionChanged: fresh || view.decision !== previous?.decision});
        document.documentElement.dataset.roomPhase = view.over ? 'over' : 'playing';
        previous = view;
    });
}
