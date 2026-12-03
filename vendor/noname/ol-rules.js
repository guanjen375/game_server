// SPDX-License-Identifier: GPL-3.0-or-later
// Identity-edition differences documented by the OL hero index and the 2026-09-22 release.
import { lib, game, ui, get, _status } from 'noname';

function discardMoves() {
    return game.getGlobalHistory(
        'cardMove',
        (e) => (e.name === 'lose' && e.position === ui.discardPile) || e.name === 'cardsDiscard'
    );
}
function discardedByUse(e) {
    const parent = e.getParent();
    return (
        parent?.name === 'orderingDiscard' && (parent.relatedEvent || parent.getParent())?.name === 'useCard'
    );
}
const recentNames = (player) => (player.storage.table_yuandi ??= ['sha', 'shan', 'tao']);
export const skills = {
    table_yuandi: {
        forced: true,
        usable: 1,
        mark: true,
        marktext: '嫡',
        intro: {
            content(storage) {
                return (storage || ['sha', 'shan', 'tao']).map((k) => get.translation(k)).join('、');
            }
        },
        trigger: {
            global: ['loseAfter', 'cardsDiscardAfter', 'loseAsyncAfter', 'equipAfter', 'addJudgeAfter']
        },
        filter(event, player) {
            const seen = new Set(discardMoves().flatMap((e) => e.cards.map((c) => c.name)));
            return recentNames(player).every((name) => seen.has(name));
        },
        async content(event, trigger, player) {
            const names = recentNames(player);
            const remove =
                names.length > 1 &&
                discardMoves().some((e) => !discardedByUse(e) && e.cards.some((c) => names.includes(c.name)));
            await player.draw();
            if (!remove) return;
            const { control } = await player
                .chooseControl(names)
                .set('prompt', '元嫡：移除一個牌名')
                .set('ai', () => (_status.event.controls.includes('tao') ? 'tao' : _status.event.controls[0]))
                .forResult();
            names.remove(control);
            player.markSkill('table_yuandi');
        }
    },
    table_xinyou: {
        enable: 'phaseUse',
        usable: 1,
        async content(event, trigger, player) {
            const names = new Set();
            for (let i = 0; i < 5 && player.isIn(); i++) {
                if (player.countCards('he', (c) => get.type(c) === 'basic')) {
                    const { cards } = await player
                        .chooseToDiscard(
                            'he',
                            [1, Infinity],
                            { type: 'basic' },
                            '心幽：可以棄置基本牌，或取消直接摸牌'
                        )
                        .set('ai', (card) => 4 - get.value(card))
                        .forResult();
                    for (const c of cards || []) names.add(c.name);
                }
                const next = player.draw();
                next.set('gaintag', ['table_xinyou_draw']);
                const { cards } = await next.forResult();
                player.addTempSkill('table_xinyou_draw');
                if ((cards || []).some((c) => get.type(c) === 'basic' && !names.has(c.name))) break;
            }
        },
        ai: { order: 8, result: { player: 1 } }
    },
    table_xinyou_draw: {
        charlotte: true,
        onremove(player) {
            player.removeGaintag('table_xinyou_draw');
        },
        mod: {
            ignoredHandcard(card) {
                if (card.hasGaintag('table_xinyou_draw')) return true;
            },
            cardDiscardable(card, player, name) {
                if (name === 'phaseDiscard' && card.hasGaintag('table_xinyou_draw')) return false;
            }
        }
    },
    table_shanjia: {
        trigger: { player: 'phaseUseBegin' },
        frequent: true,
        async content(event, trigger, player) {
            await player.draw(3);
            const lost = player
                .getAllHistory('lose')
                .reduce(
                    (sum, e) =>
                        sum + (e.cards2 || []).filter((c) => get.type(c, null, false) === 'equip').length,
                    0
                );
            const count = Math.max(0, 3 - lost);
            let cards = [];
            if (count > 0) ({ cards = [] } = await player.chooseToDiscard('he', count, true).forResult());
            if (cards.every((c) => get.type(c, null, false) === 'equip'))
                await player.chooseUseTarget({ name: 'sha', isCard: true }, 'nodistance', false);
        }
    }
};
export const translate = {
    table_yuandi: '元嫡',
    table_yuandi_info:
        '每回合首次湊齊本技能記錄的棄牌牌名後，摸一張牌。起初記錄殺、閃、桃。若有牌不是因使用而進入棄牌堆，且尚有多個牌名，選一個移除。',
    table_xinyou: '心幽',
    table_xinyou_info:
        '出牌階段限一次。可棄置任意張基本牌，摸一張牌，重複至摸到未曾因此棄置的基本牌牌名，或已摸五張。這些牌本回合不計入手牌上限。',
    table_shanjia: '繕甲',
    table_shanjia_info:
        '出牌階段開始時可摸三張牌，再棄三張牌。每失去過一張裝備牌便少棄一張。若因此棄置的牌都是裝備牌，或未棄牌，可視為使用無距離限制的殺。'
};
export function patchEditions() {
    // Keep the original skill IDs since other skills reference the expansion named olquanji.
    const putPower = lib.skill.olquanji.content;
    lib.skill.olquanji.content = async function (event, trigger, player) {
        await putPower(event, trigger, player);
        if (player.countCards('h') && !game.hasPlayer((p) => p.countCards('h') > player.countCards('h'))) {
            const { cards } = await player.chooseCard('h', true, '權計：將一張手牌置為「權」').forResult();
            if (cards?.length)
                await player.addToExpansion({
                    cards,
                    source: player,
                    animate: 'give',
                    gaintag: ['olquanji']
                });
        }
    };
    lib.translate.olquanji_info =
        '每造成或受到一點傷害，可摸一張牌，令當前回合角色將一張手牌置於你的武將牌上作為「權」。然後若你的手牌數最多，亦將一張手牌置為「權」。每張「權」令手牌上限加一。';
    lib.skill.olzili.content = async function (event, trigger, player) {
        player.awakenSkill(event.name);
        await player.chooseDrawRecover({ num1: 2, num2: 1, forced: true });
        await player.addSkills('olpaiyi');
    };
    lib.translate.olzili_info =
        '每個準備階段，若你已有至少三張「權」，覺醒並回復一點體力或摸兩張牌，然後獲得「排異」。';
    const xiaoguo = lib.skill.xiaoguo;
    xiaoguo.filter = (event, p) =>
        event.player.isIn() && event.player !== p && p.countCards('h', { type: 'basic' }) > 0;
    xiaoguo.content = async function (event, trigger, player) {
        const target = trigger.player;
        const paid = await player
            .chooseToDiscard('h', { type: 'basic' }, get.prompt('xiaoguo', target))
            .set('ai', (c) => get.damageEffect(target, player, player) - get.value(c))
            .set('logSkill', ['xiaoguo', target])
            .forResultBool();
        if (!paid) return;
        if (
            await target
                .chooseToDiscard('he', { type: 'equip' }, '驍果：棄置一張裝備牌，或受到一點傷害')
                .set('ai', (c) => 7 - get.value(c))
                .forResultBool()
        )
            await player.draw();
        else await target.damage(player);
    };
    lib.translate.xiaoguo_info =
        '他人結束階段可棄一張基本手牌，令其棄一張裝備牌並讓你摸一張牌，或受到你造成的一點傷害。';
    lib.skill.shefu2.content = async function (event, trigger, player) {
        const index = player.storage.shefu2.indexOf(trigger.card.name);
        if (index < 0) return;
        const ask = player.chooseBool(
            '設伏：是否令' +
                get.translation(trigger.player) +
                '使用的' +
                get.translation(trigger.card) +
                '無效？'
        );
        const effect = (trigger.targets || []).reduce(
            (n, t) => n + get.effect(t, trigger.card, trigger.player, player),
            0
        );
        if (!(await ask.set('choice', effect < 0).forResultBool())) return;
        player.logSkill('shefu', trigger.player);
        const [card] = player.storage.shefu.splice(index, 1);
        player.storage.shefu2.splice(index, 1);
        if (player.storage.shefu.length) player.markSkill('shefu');
        else player.unmarkSkill('shefu');
        trigger.targets.length = 0;
        trigger.all_excluded = true;
        await player.loseToDiscardpile(card);
    };
    lib.translate.shefu_info =
        '結束階段可以暗置一張手牌為「伏兵」並記錄一個尚未記錄的非裝備牌名。在回合外，其他角色以手牌使用同名牌時，你可移去對應伏兵令該牌無效。';
}
