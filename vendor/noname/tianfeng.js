// SPDX-License-Identifier: GPL-3.0-or-later
// OL edition 659, https://www.sanguosha.com/hero/659
import { game, get } from 'noname';

const ledger = 'table_zhijian_gifts';

async function giveAdvice(player, target) {
    const history = player.getHistory('custom');
    const count = 3 - history.filter((e) => e.skill === 'table_zhijian').length;
    history.push({ skill: 'table_zhijian' });
    if (count > 0) await player.draw(count);
    if (!player.countCards('he') || !target.isIn()) return;
    const { cards } = await player
        .chooseCard('he', true, '執諫：交給' + get.translation(target) + '一張牌')
        .set('ai', (card) => 6 - get.value(card))
        .forResult();
    if (!cards?.length) return;
    await player.give(cards, target);
    const gifts = (target.storage[ledger] ??= []);
    gifts.push({ source: player, card: cards[0], next: true, turnGiven: target.phaseNumber || 0 });
    cards[0].addGaintag('table_jian');
    target.addSkill(ledger);
}

export const skills = {
    table_zhijian: {
        enable: 'phaseUse',
        usable: 1,
        filterTarget(card, player, target) {
            return player !== target;
        },
        async content(event, trigger, player) {
            await giveAdvice(player, event.target);
        },
        ai: { order: 8, result: { player: 1, target: 1 } }
    },
    table_zhijian_gifts: {
        charlotte: true,
        forced: true,
        popup: false,
        trigger: { player: ['useCardAfter', 'phaseAfter', 'dieAfter'] },
        async content(event, trigger, player) {
            const gifts = player.storage[ledger] || [];
            const used = event.triggername === 'useCardAfter';
            const repeat = [];
            for (const gift of gifts.slice()) {
                if (event.triggername === 'phaseAfter' && (player.phaseNumber || 0) <= gift.turnGiven) continue;
                const usedGift = trigger.cards?.includes(gift.card);
                if (used && gift.next && !usedGift) repeat.push(gift.source);
                gift.next = false;
                if (used && !usedGift) continue;
                gifts.remove(gift);
                if (!gifts.some((e) => e.card === gift.card)) gift.card.removeGaintag('table_jian');
            }
            if (!gifts.length) player.removeSkill(ledger);
            for (const source of repeat) {
                if (!source.isIn() || !player.isIn()) continue;
                const ask = source.chooseBool('是否再次對' + get.translation(player) + '發動【執諫】？');
                if (await ask.set('choice', get.attitude(source, player) > 0).forResultBool()) {
                    source.logSkill('table_zhijian', player);
                    await giveAdvice(source, player);
                }
            }
        }
    },
    table_xiaojie: {
        trigger: { target: 'useCardToTargeted' },
        filter(event) {
            return event.card.name === 'sha';
        },
        check(event, player) {
            return !player.mayHaveShan() || player.hp > 2;
        },
        async content(event, trigger, player) {
            const use = trigger.getParent();
            use.directHit.add(player);
            (player.storage.table_xiaojie_pending ??= []).push(use);
            player.addSkill('table_xiaojie_after');
        }
    },
    table_xiaojie_after: {
        charlotte: true,
        forced: true,
        popup: false,
        trigger: { global: 'useCardAfter' },
        filter(event, player) {
            return player.storage.table_xiaojie_pending?.includes(event);
        },
        async content(event, trigger, player) {
            const pending = player.storage.table_xiaojie_pending;
            pending.remove(trigger);
            if (!pending.length) player.removeSkill('table_xiaojie_after');
            const last = player
                .getAllHistory('useCard')
                .findLast((e) => get.type(e.card, null, false) === 'trick');
            if (last && player.hasUseTarget(last.card.name)) {
                const result = await player
                    .chooseUseTarget(
                        { name: last.card.name, isCard: true },
                        '效竭：使用【' + get.translation(last.card.name) + '】，或取消並摸一張牌'
                    )
                    .forResult();
                if (result.bool) return;
            }
            await player.draw();
        }
    }
};
export const translate = {
    table_zhijian: '執諫',
    table_jian: '諫',
    table_zhijian_gifts: '執諫',
    table_zhijian_info:
        '出牌階段限一次。摸三張牌（本回合每發動過一次便少摸一張），再交給他人一張「諫」。對方下一張使用的牌若不是「諫」，你可再對其發動。「諫」於使用後或對方下個回合結束時失效。',
    table_xiaojie: '效竭',
    table_xiaojie_after: '效竭',
    table_xiaojie_info:
        '成為殺的目標時，可以放棄響應。該殺結算後，視為使用自己上一張用過的普通錦囊，或摸一張牌。'
};
