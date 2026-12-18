'use strict';
const {createInterface} = require('node:readline');
const {check, InvalidMove} = require('./rules.cjs');
const boards = require('./boards.cjs');
const cards = require('./cards.cjs');
const mahjong = require('./mahjong.cjs');
const splendor = require('./splendor.cjs');
const sanguosha = require('./sanguosha.cjs');
const fengsheng = require('./fengsheng.cjs');
const roundTable = require('./round-table.cjs');

function startTable(game, seats) {
    const players = seats.map((kind, i) => ({ai: kind === 'bot', name: (kind === 'bot' ? 'BOT ' : '玩家 ') + (i + 1)}));
    let table;
    if (['banqi', 'xiangqi', 'reversi'].includes(game)) table = boards(game, players);
    else if (['mahjong', 'mahjong-me'].includes(game)) table = mahjong(game, players);
    else if (game === 'sanguosha') table = sanguosha(players);
    else if (game === 'fengsheng') table = fengsheng(players);
    else if (game === 'criminal-dance' || game === 'love-letter') table = roundTable(players, require('../games/assets/' + game + '.js'));
    else if (game === 'splendor') table = splendor(players);
    else table = cards[game](players);
    let views, serial = 0;
    function publish(useModel) {
        const botRequest = table.advance(useModel);
        if (botRequest) return {botRequest};
        views = players.map((p, i) => {
            if (p.ai) return null;
            const v = table.view(i);
            if (v.over && i === 0) v.decision = serial + ':end';
            else if (v.decision !== null) v.decision = serial + ':' + v.decision;
            return v;
        });
        return {views, record: table.record()};
    }
    function deal(useModel) { serial++; table.start(); return publish(useModel); }
    return {
        start: deal,
        command({action, seat, decision, move, useModel, answer, model}) {
            if (action === 'botReply') {
                table.answerBot(answer, model);
                return publish(useModel);
            }
            const v = views[seat];
            check(v && v.decision !== null && v.decision === decision, '牌面已更新，請依目前的回合操作。');
            if (action === 'next') {
                check(v.over && seat === 0);
                return deal(useModel);
            }
            check(action === 'move' && v.turn.includes(seat) && move && typeof move === 'object' && !Array.isArray(move));
            table.move(seat, move);
            return publish(useModel);
        },
    };
}

if (require.main === module) {
    let table;
    const lines = createInterface({input: process.stdin});
    (async () => {
        for await (const line of lines) {
            let reply;
            try {
                const cmd = JSON.parse(line);
                if (cmd.action === 'start') {
                    table = cmd.game === 'sanguosha-ol' ? require('./sanguosha-ol.cjs')(cmd.seats,cmd.engineOrigin) : startTable(cmd.game, cmd.seats);
                    reply = await table.start(cmd.useModel);
                } else reply = await table.command(cmd);
            } catch (err) {
                if (err instanceof InvalidMove) reply = {status: 409, error: err.message};
                else {
                    console.error(err);
                    reply = {status: 500, error: '牌桌運作異常，請重新開房。'};
                }
            }
            process.stdout.write(JSON.stringify(reply) + '\n');
        }
        await table?.close?.();
    })().catch(err => { console.error(err);process.exitCode=1; });
}
module.exports = {startTable};
