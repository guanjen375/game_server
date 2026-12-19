'use strict';

const { Match } = require('../../games/assets/fengsheng.js');

// Replay the reported hidden-role game with the v96 BOT. Only the human
// inputs, seed and original deal are needed. Unlisted human decisions pass.
module.exports = function beretGame(steps = 385) {
    const seats = Array.from({ length: 8 }, (_, i) => ({ name: '玩家 ' + (i + 1), ai: i !== 0 }));
    const g = new Match(seats, 489876945, 96, {
        roles: ['軍情處', '軍情處', '潛伏戰線', '打醬油', '潛伏戰線', '打醬油', '潛伏戰線', '軍情處'],
        heroes: ['小馬哥', '貝雷帽', '禮服蒙面人', '老金', '老鬼', '怪盜九九', '職業殺手', '情報處長'],
        firstSeat: 2
    }, 'pool');
    g.move(0, { showAllFactions: false });
    g.move(0, { hero: '小馬哥' });
    const choices = {
        71: '24', 74: 'accept', 103: 'use/試探/69', 104: '7', 105: 'send/48', 106: '3',
        127: 'intercept/31', 167: '4', 192: 'accept', 202: 'recast/354', 203: 'send/296',
        216: 'accept', 230: '300', 234: 'intercept/290', 251: 'accept', 257: '6', 263: '306',
        270: '319', 291: 'use/試探/340', 292: '1', 293: 'send/262', 319: '307',
        366: 'recast/481', 367: 'recast/475', 368: 'send/396', 369: '4'
    };
    for (let i = g.actions.length; i < steps; i++) {
        const seat = g.prompt.seat;
        if (!g.move(seat, seat ? g.bot() : { key: choices[i] || 'pass' })) throw Error('Unexpected v96 decision at ' + i);
    }
    return g;
};
