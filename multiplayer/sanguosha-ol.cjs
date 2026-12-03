'use strict';
const { Draft } = require('../games/assets/sanguosha-ol-draft.js');
const { Browser } = require('./noname-browser.cjs');
const { check } = require('./rules.cjs');
module.exports = function olTable(kinds, origin) {
    let draft,
        browser,
        views,
        botPoolConfigured,
        round = 0,
        serial = 0;
    async function start() {
        if (browser) await browser.close();
        browser = null;
        round++;
        draft = new Draft(kinds);
        botPoolConfigured = false;
        return publish();
    }
    async function publish() {
        serial++;
        if (browser) {
            views = await browser.views(draft.seats);
        } else views = draft.seats.map((p, i) => (p.bot ? null : draft.view(i)));
        for (const [i, v] of views.entries())
            if (v) {
                v.native = true;
                if (v.draft) v.botPoolConfigured = botPoolConfigured;
                v.round = round;
                v.turn = v.actor >= 0 ? [v.actor] : [];
                v.decision = v.actor === i || (v.over && i === 0) ? round + ':' + serial : null;
            }
        const game = browser ? await browser.eval('OlEngine.record()') : {};
        return {
            views,
            record: {
                game: 'sanguosha-ol',
                rulesVersion: 1,
                players: draft.seats,
                ...game,
                finished: !!game.winner
            }
        };
    }
    return {
        start,
        async command({ seat, action, decision, move }) {
            if (action === 'poll') {
                const last = views.find(Boolean);
                return !browser || last.over || (await browser.isCurrent(last))
                    ? { unchanged: true }
                    : publish();
            }
            const v = views[seat];
            check(v && v.decision !== null && decision === v.decision, '牌面已更新，請依目前的回合操作。');
            if (action === 'next') {
                check(v.over && seat === 0);
                return start();
            }
            check(v.actor === seat && action === 'move' && move && typeof move === 'object');
            if (browser) {
                if (await browser.isCurrent(v)) {
                    const accepted = await browser.act(move, v);
                    check(accepted || !(await browser.isCurrent(v)));
                }
            } else if (move.type === 'botPool') {
                check(seat === 0 && Array.isArray(move.ids));
                draft.setBotPool(move.ids);
                botPoolConfigured = true;
            } else {
                check(draft.choose(seat, move));
                if (seat === 0) botPoolConfigured = true;
                if (draft.actor() < 0) {
                    browser = new Browser();
                    try {
                        await browser.open(origin);
                        await browser.start(draft.seats);
                    } catch (err) {
                        await browser.close();
                        throw err;
                    }
                }
            }
            return publish();
        },
        async close() {
            if (browser) await browser.close();
        }
    };
};
