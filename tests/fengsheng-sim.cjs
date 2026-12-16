'use strict';
// node tests/fengsheng-sim.cjs [games] [first seed] [rules version] [maximum decisions per game]
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const { campColors, roles, sixSeatRoles } = require('../games/assets/fengsheng-data.js');
const [games = 1500, firstSeed = 10001, version = currentRulesVersion, maxSteps = 2000] = process.argv.slice(2).map(Number);
if (![games, firstSeed, version, maxSteps].every(Number.isSafeInteger) || games < 1 || maxSteps < 1 || version < 7 || version > currentRulesVersion) {
    throw Error('Expected positive game and step limits, an integer seed and rules version 7 through ' + currentRulesVersion);
}
const seats = (version >= 15 ? roles : sixSeatRoles).map((_, i) => ({ ai: true, name: 'BOT ' + (i + 1) }));
let counts;
const totals = {}, skipped = [];
function count(group, key, amount = 1) {
    const row = counts[group] ||= {};
    row[key] = (row[key] || 0) + amount;
}
function choice(group, action) {
    count(group, 'decisions');
    count(group, action);
}
const soyTeam = version >= 54 && version < 82;
function relation(sender, recipient) {
    if (sender.i === recipient.i) return 'self';
    if (!soyTeam && (!campColors[sender.role] || !campColors[recipient.role])) return 'independent';
    return sender.role === recipient.role ? 'ally' : 'opponent';
}
const rewardsBlack = (p) => ['小馬哥', '禮服蒙面人', '怪盜九九'].includes(p.hero);

// Record the forecast before dispatch. Ground truth below is used only by the
// observer, after the engine has built its options and selected its move.
class ObservedMatch extends Match {
    routeOutcomes(viewer, sender, delivery, ...rest) {
        const result = super.routeOutcomes(viewer, sender, delivery, ...rest);
        if (!this.transit && viewer === sender && delivery === '密電') {
            this.forecast = { self: 0, ally: 0, opponent: 0, ...(version >= 15 && !soyTeam ? { independent: 0 } : {}) };
            for (const { player, chance } of result) this.forecast[relation(sender, player)] += chance[2];
        }
        return result;
    }

    event(kind, actor, text, detail = {}) {
        const id = super.event(kind, actor, text, detail);
        const tr = this.transit;
        if (kind === 'card' && detail.as === '試探') count('probes', 'played');
        if (kind === 'skill' && detail.skill === '鬼手' && detail.placing && (soyTeam || campColors[actor.role])) {
            const target = this.players[detail.target], color = this.cards[detail.card].color;
            count('factionGhost', 'uses');
            count('ghostTurn', this.turnNo);
            if (actor.role === target.role && (version >= 54 ? this.advancesFaction(target, actor.role, color) : color === campColors[actor.role]))
                count('ghostFactionColorPlacement', this.intelCount(target, color) + 1);
        }
        if (['transmit', 'swap', 'lure', 'intercept'].includes(kind)) this.directReturn = null;
        if ((kind === 'reject' || kind === 'lure') && tr.delivery === '直達' && detail.nextRecipient === tr.sender) {
            const sender = this.players[tr.sender];
            if (relation(actor, sender) === 'opponent' && this.intelCount(sender, campColors[sender.role]) === 2) {
                const group = kind === 'reject' ? 'directRefusals' : tr.intercepted ? 'directLuresAfterIntercept' : 'directLuresAfterAccept';
                this.directReturn = { sender: sender.i, card: tr.cardId, group };
                count(group, 'returned');
                if (this.cards[tr.cardId].color === campColors[sender.role]) count(group, 'returnedWinningColor');
            }
        }
        if (kind === 'intel') {
            this.winningReturn = detail.delivery === '直達' && this.directReturn?.sender === actor.i &&
                this.directReturn.card === detail.card && detail.color === campColors[actor.role] &&
                this.intelCount(actor, detail.color) === 3 ? this.directReturn : null;
            this.directReturn = null;
        }
        if (kind === 'victory' && actor && this.winningReturn?.sender === actor.i) count(this.winningReturn.group, 'gaveSenderVictory');
        if (kind === 'acceptIntent') {
            this.acceptedKnownBlack = this.transitColor(tr, actor.i) === '黑' ? actor.i : null;
        } else if (['transmit', 'swap', 'reject', 'redirect', 'intercept', 'lure', 'MustAccept', 'intel'].includes(kind)) {
            this.acceptedKnownBlack = null;
        }
        if (kind === 'deal' && version >= 18) {
            const sniper = this.players.find((p) => p.hero === '閃靈');
            if (sniper) count(this.isBlocker(sniper) ? 'independentSniper' : 'factionSniper', 'games');
        }
        if (kind === 'burn' && version >= 18 && text.includes('【狙擊】')) {
            const group = this.isBlocker(actor) ? 'independentSniper' : 'factionSniper';
            const color = this.cards[detail.card].color;
            this.sniperTurns ??= [];
            this.sniperColors ??= new Set();
            this.sniperTurns.push(this.turnNo);
            count(group, 'burns');
            count(group, 'burnedOnlyCardOfColor', Number(this.intelCount(this.players[detail.target], color) === 0));
            if (group === 'factionSniper' && color !== '黑')
                count('factionSniperTrueTargets', relation(actor, this.players[detail.target]));
            if (actor.sniperUsesLeft === 0) {
                count(group + 'LastUseTurn', this.turnNo);
                count(group, 'spentAllInOneTurn', Number(this.sniperTurns[0] === this.turnNo));
            }
            if (color !== '黑' && !this.sniperColors.has(color)) {
                this.sniperColors.add(color);
                if (this.sniperColors.size === 2) {
                    count(group, 'burnedBothColors');
                    for (const p of this.alivePlayers().filter((p) => p !== actor && !this.isBlocker(p))) {
                        const chance = this.roleProbs(p, false)[actor.i].打醬油;
                        count(group, 'factionObservers');
                        count(group, version >= 54 ? 'sumSoyChance' : 'sumIndependentChance', chance);
                        count(group, 'readsAt90', Number(chance >= 0.9));
                    }
                }
            }
        }
        if (kind === 'skill' && detail.skill === '擊殺' && !this.isBlocker(actor)) {
            const target = this.players[detail.target];
            count('factionKiller', 'placements');
            count('factionKiller', version >= 54 ? 'onSoy' : 'onIndependent', Number(target.role === '打醬油'));
            count('factionKiller', version >= 54 ? 'onSuspectedSoy' : 'onSuspectedIndependent', Number(this.roleProbs(actor, false)[target.i].打醬油 >= 0.9));
            if (this.roundNo === 1) count('openingFactionKiller', relation(actor, target));
            if (this.roundNo > 1 && this.alivePlayers().some(p => p.hero === '大美女')) {
                count('factionKiller', 'placementsWithLivingBeautyAfterOpening');
                count('factionKiller', 'onBeautyAfterOpening', Number(target.hero === '大美女'));
            }
        }
        if (kind === 'skill' && detail.skill === '愛情') {
            if (detail.drawCount) count('beautyDrawTargets', relation(actor, this.players[detail.target]));
            else {
                count('beauty', 'burns');
                count('beauty', 'killerMarkersBurned', Number(!!this.cards[detail.card]?.protectedIntel));
            }
        }
        if (kind === 'skill' && detail.skill === '偷天' && version >= 16) {
            const [owner, dest] = detail.targets;
            count('beret', 'used');
            count('beret', version >= 54 ? 'fromSoy' : 'fromIndependent', Number(this.players[owner].role === '打醬油'));
            count('beret', 'kept', Number(dest === actor.i));
            count('beret', 'keptWithFourOrMore', Number(dest === actor.i && actor.hand.length - 1 >= 4));
        }
        if (kind === 'turn') {
            if (this.roundNo === 1 && actor.hero === '職業殺手' && !this.isBlocker(actor)) count('openingFactionKiller', 'turns');
            this.turnSeats ??= new Set();
            if (this.turnSeats.has(actor.i)) this.afterFirstLap = true;
            this.turnSeats.add(actor.i);
            const beliefs = this.roleProbs(actor, false);
            for (const other of this.alivePlayers()) {
                const row = beliefs[other.i];
                const possible = Object.entries(row).filter(([, p]) => p > 0);
                if (possible.length <= 1 && !(row[other.role] > 0.99)) count('certainRoles', 'wrong');
                if (possible.length < 2) continue;
                const correct = row[other.role];
                count('uncertainRoles', 'predictions');
                count('uncertainRoles', 'squaredError', possible.reduce((s, [role, p]) => s + (p - Number(role === other.role)) ** 2, 0) / 2);
                count('uncertainRoles', 'wrong', Number(possible.some(([, p]) => p > correct + 1e-12)));
                count('uncertainRoles', 'wrongAt99', Number(correct <= 0.01));
            }
        }
        if (kind === 'burn' && actor.i !== detail.target) {
            if (this.cards[detail.card].color === '黑') count('burnBlackFor', relation(actor, this.players[detail.target]));
            else if (actor.hero === '閃靈') count('sniperTrueIntel', !campColors[actor.role] ? (version >= 54 ? 'soy' : 'independent') :
                this.cards[detail.card].color === campColors[actor.role] ? 'own' : 'opponent');
        }
        if (kind === 'swap' && actor.i === detail.target) {
            const old = this.cards[detail.discarded].color, replacement = this.cards[tr.cardId].color;
            if (campColors[actor.role] && old !== '黑' && replacement !== '黑' && old !== replacement)
                count('selfSwapBetweenCamps', replacement === campColors[actor.role] ? 'intoOwn' : 'intoOpponent');
        }
        if (kind === 'transmit') {
            const color = this.cards[tr.cardId].color;
            const own = campColors[actor.role];
            const chosen = color === own ? 'own' : color === '黑' ? 'black' : own ? 'rival' : 'true';
            const group = this.afterFirstLap ? 'laterSends' : 'firstLapSends';
            count(group, chosen);
            const alternatives = actor.hand.map((cid) => this.cards[cid].color).concat(color);
            if (own && alternatives.includes('紅') && alternatives.includes('藍')) {
                count(group, 'bothAvailable');
                count(group, 'choseOwnWithBoth', Number(color === own));
            }
            if (actor.hand.length >= 3 && !tr.publicColor) {
                count('sendMix_' + tr.delivery + '_' + relation(actor, this.players[tr.intended]), chosen);
            }
            if (own && tr.delivery === '直達') {
                const role = actor.role === '潛伏戰線' ? '軍情處' : '潛伏戰線';
                const rivalColor = campColors[role];
                const beliefs = this.roleProbs(actor, false);
                const suspects = this.alivePlayers().filter((q) => q !== actor && beliefs[q.i][role] >= 0.6 - 1e-10);
                const safer = suspects.filter((q) => !this.intelCount(q, rivalColor));
                const collectors = suspects.filter((q) => this.intelCount(q, rivalColor) > 0 &&
                    safer.some((other) => this.intelCount(other, '黑') === this.intelCount(q, '黑')));
                if (collectors.length) {
                    const group = 'directAddress_' + chosen;
                    count(group, 'decisions');
                    count(group, 'choseCollector', Number(collectors.some((q) => q.i === tr.intended)));
                }
            }
            const hiddenBlack = color === '黑' && !tr.faceUp && !tr.publicColor;
            if (hiddenBlack) count(group, 'hiddenBlack');
            this.sent = { sender: actor, group, hiddenBlack, blackCipher: tr.delivery === '密電' && color === '黑',
                forecast: this.forecast, first: true, swapped: false };
        }
        if (kind === 'intel' && detail.delivery && this.sent.hiddenBlack && !this.sent.swapped && relation(actor, this.sent.sender) === 'opponent') {
            count(this.sent.group, 'hiddenBlackReceivedByRival');
        }
        if (kind === 'dying' || kind === 'death') count('rescue', kind);
        if (kind === 'intel' && detail.delivery && this.sent.blackCipher) {
            const outcome = relation(this.sent.sender, actor);
            for (const group of this.sent.swapped ? ['blackCipher'] : ['blackCipher', 'originalBlackCipher']) {
                count(group, 'delivered');
                count(group, outcome);
                for (const [side, chance] of Object.entries(this.sent.forecast)) count(group, 'predicted_' + side, chance);
            }
        }
        if (kind === 'intel' && detail.delivery === '密電' && detail.color !== '黑' && !this.sent.swapped) {
            const role = detail.color === '紅' ? '潛伏戰線' : '軍情處';
            const sender = this.sent.sender;
            for (const viewer of this.alivePlayers()) {
                if (viewer === sender) continue;
                const p = this.roleProbs(viewer, false)[sender.i][role];
                if (p <= 1e-6 || p >= 1 - 1e-6) continue;
                const actual = Number(sender.role === role);
                count('roleAfterReveal', 'predictions');
                count('roleAfterReveal', 'squaredError', (p - actual) ** 2);
                if (p >= 0.4 && p <= 0.6) {
                    count('roleMidrange', 'predictions');
                    count('roleMidrange', 'expected', p);
                    count('roleMidrange', 'actual', actual);
                }
            }
        }
        if (kind === 'lure') this.lure = { by: actor.i, from: detail.target, to: detail.nextRecipient };
        if (kind === 'acceptIntent') this.claim = tr.knownTo.includes(actor.i) && actor.i !== tr.sender ? 'inspected' : null;
        if (kind === 'intercept') this.claim = 'intercepted';
        if (kind === 'swap') this.sent.swapped = true;
        if (['reject', 'redirect', 'acceptIntent', 'lure', 'intercept'].includes(kind)) this.sent.first = false;
        if (['transmit', 'reject', 'redirect', 'swap', 'intel', 'intercept', 'acceptIntent'].includes(kind)) this.lure = null;
        if (['transmit', 'reject', 'redirect', 'swap', 'intel', 'lure'].includes(kind)) this.claim = null;
        return id;
    }

    observe(key) {
        const options = this.prompt.options;
        this.openingPairSeen ||= this.players.some(p => p.alive &&
            ['紅', '藍', '黑'].some(color => this.intelCount(p, color) >= 2));
        if (options.some((o) => o.label === '略過【偷天】')) count('beret', 'opportunities');
        if (options.some((o) => o.key.startsWith('rescue/'))) choice('rescue', key === 'pass' ? 'passed' : 'saved');
        const tr = this.transit;
        if (!tr) return;
        const p = this.players[this.prompt.seat], sender = this.players[tr.sender], holder = this.players[tr.holder];
        const color = this.cards[tr.cardId].color, own = campColors[p.role];
        const known = tr.faceUp || tr.publicColor || tr.knownTo.includes(p.i);
        // Observe the decision after bot() committed. Count only prompts where at least one contest card was legal.
        if (version >= 82 && own && !campColors[sender.role] &&
            options.some(o => /^(intercept|swap|lure)\//.test(o.key))) {
            const confidence = this.roleProbs(p)[sender.i].打醬油;
            const action = /^(intercept|swap|lure)\//.exec(key)?.[1] || 'other';
            choice(confidence >= 0.9 ? 'independentSenderAt90' : 'independentSenderBelow90', action);
        }
        if (version >= 42 && own && !known && tr.swappedBy == null && tr.delivery === '直達') {
            if (options.some(o => o.key === 'reject') && this.allyProb(p, sender) < 0.4) {
                const decision = key === 'accept' ? 'accepted' : 'didNotAcceptBlind';
                choice('blindDirectUnlikelyAlly', decision);
                const rival = own === '紅' ? '藍' : '紅';
                if (this.intelCount(sender, rival) < 2 && this.intelCount(p, own) < 2 && !rewardsBlack(p))
                    choice('blindDirectUnlikelyAllyOrdinary', decision);
            }
            if (holder === sender && tr.intended !== p.i && this.intelCount(p, own) === 2 &&
                this.intelCount(sender, own) < 2 && this.allyProb(p, sender) >= 0.6 && options.some(o => o.key.startsWith('intercept/'))) {
                const decision = key.startsWith('intercept/') ? 'intercepted' : 'held';
                choice('blindWinningCollectorBypassed', decision);
                if (sender.role === p.role && this.players[tr.intended].role === '打醬油')
                    choice(version >= 54 ? 'blindWinningCollectorAllyToSoy' : 'blindWinningCollectorAllyToIndependent', decision);
            }
        }
        if (version >= 42 && own && !known && relation(p, sender) === 'ally' && relation(p, holder) === 'ally' &&
            ['紅', '藍', '黑'].every(col => this.intelCount(holder, col) < 2) && options.some(o => o.key.startsWith('swap/')))
            choice('alliedRoutineSwap', key.startsWith('swap/') ? 'swapped' : 'held');
        if (!this.openingPairSeen) {
            for (const action of ['intercept', 'lure']) {
                if (options.some(o => o.key.startsWith(action + '/')))
                    choice('beforeFirstPair_' + action, key.startsWith(action + '/') ? 'played' : 'saved');
            }
        }
        if (options.some(o => o.key.startsWith('intercept/')) && relation(p, holder) === 'opponent') {
            if (tr.intercepted && !known && color === '黑' && !rewardsBlack(p)) {
                choice('blindBlackAfterRivalIntercept', key.split('/')[0]);
                if ([p, holder].every(q => this.winningProgress(q, q.role) < this.victoryThreshold(q) - 1))
                    choice('blindBlackAfterRivalInterceptBelowMatchPoint', key.split('/')[0]);
            }
            if (known && this.advancesFaction(holder, holder.role, color) &&
                this.winningProgress(holder, holder.role) === this.victoryThreshold(holder) - 1 &&
                this.roleProbs(p)[holder.i][holder.role] >= 0.8)
                choice('knownWinningClaimWithIntercept', key.split('/')[0]);
        }
        if (tr.delivery === '直達' && tr.intercepted && relation(p, sender) === 'opponent' &&
            this.intelCount(sender, campColors[sender.role]) === 2 && options.some((o) => o.key.startsWith('lure/')))
            count('directLuresAfterIntercept', 'decisionsWithLure');
        if ((key === 'accept' || key === 'reject') && tr.delivery === '直達' && relation(p, sender) === 'opponent' &&
            this.intelCount(sender, campColors[sender.role]) === 2 && color === campColors[sender.role]) {
            choice('directWinningColor', key);
            if (this.roleProbs(p)[sender.i][sender.role] >= 0.8) choice('directWinningColorAt80', key);
        }
        if ((key === 'accept' || key === 'reject') && tr.delivery === '文本' && tr.faceUp && color === '黑' &&
            relation(p, sender) === 'ally' && rewardsBlack(sender) && this.intelCount(sender, '黑') < 2)
            choice('alliedBlackText', key);
        if (this.acceptedKnownBlack === holder.i && known && relation(p, holder) === 'ally' && rewardsBlack(holder) &&
            this.intelCount(holder, '黑') < 2 && options.some((o) => o.key.startsWith('swap/') && this.cards[o.card].color !== '黑')) {
            count('alliedAcceptedBlack', 'contestsWithColorSwap');
            if (key.startsWith('swap/') && this.cards[Number(key.slice(5))].color !== '黑') count('alliedAcceptedBlack', 'swappedToColor');
        }
        if (options.some((o) => o.key === 'accept')) {
            const action = key.split('/')[0];
            if (version >= 54 && p.role === '打醬油') choice(known ? 'soyVisibleReceipt' : 'soyBlindReceipt', action);
            if (own && tr.faceUp && color !== '黑' && color !== own) {
                choice('rivalText', action);
                if (this.players.some((q) => q.alive && campColors[q.role] === color && this.intelCount(q, color) === 2)) choice('rivalTextAtTwo', action);
            }
            if (!known && tr.swappedBy == null) {
                const prior = this.hiddenColorWeights(p, sender, tr.delivery, null, holder);
                const group = 'blind' + tr.delivery;
                count(group, 'decisions');
                count(group, 'black', Number(color === '黑'));
                count(group, 'predictedBlack', prior[2]);
                if (campColors[sender.role]) {
                    count(group, 'senderColor', Number(color === campColors[sender.role]));
                    count(group, 'predictedSenderColor', prior[campColors[sender.role] === '紅' ? 0 : 1]);
                }
                if (this.sent.first && tr.delivery === '密電' && relation(p, sender) === 'opponent') choice('firstOpposingCipher', action);
            }
            if (this.lure?.to === p.i && !tr.faceUp && !tr.publicColor && tr.swappedBy == null) {
                if (this.lure.by === sender.i && relation(p, sender) === 'ally') {
                    choice('senderLureToAlly', action);
                    if (color === own && this.intelCount(p, own) === 2) choice('senderLureToWinningAlly', action);
                }
                if (this.lure.by === p.i && relation(p, this.players[this.lure.from]) === 'opponent') choice('lureToSelf', action);
            }
        }
        if (!known && this.claim && relation(p, holder) === 'ally' && options.some((o) => o.key.startsWith('swap/'))) {
            const group = 'swapAfter_' + this.claim;
            count(group, 'opportunities');
            if (key.startsWith('swap/')) {
                count(group, 'swapped');
                const replacement = this.cards[Number(key.slice(5))].color;
                count(group, 'sameColor', Number(replacement === color));
                count(group, 'ownToRival', Number(color === own && replacement !== own && replacement !== '黑'));
                count(group, 'intoBlack', Number(replacement === '黑'));
            }
        }
    }
}

for (let seed = firstSeed; seed < firstSeed + games; seed++) {
    counts = {};
    const match = new ObservedMatch(seats, seed, version);
    while (match.prompt && !match.winner && match.actions.length < maxSteps) {
        const move = match.bot();
        match.observe(move.key);
        if (!match.move(match.prompt.seat, move)) throw Error('Invalid BOT move at seed ' + seed);
    }
    if (!match.winner) {
        skipped.push({ seed, turn: match.turnNo, steps: match.actions.length });
        continue;
    }
    for (const p of match.players) {
        if (!campColors[p.role]) count(version >= 54 ? 'heroSoyGames' : 'heroIndependentGames', p.hero);
        else {
            count('heroFactionGames', p.hero);
            count('heroFactionWins', p.hero, Number(p.role === match.winner));
        }
    }
    for (const [group, row] of Object.entries(counts)) {
        const total = totals[group] ||= {};
        for (const [key, value] of Object.entries(row)) total[key] = (total[key] || 0) + value;
    }
}
const completed = games - skipped.length;
const probesPerCompletedGame = completed ? (totals.probes?.played || 0) / completed : null;
console.log(JSON.stringify({ version, games, firstSeed, maxSteps, completed, skipped, probesPerCompletedGame, counts: totals }, null, 2));
