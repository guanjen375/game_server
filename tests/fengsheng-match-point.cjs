'use strict';

// node tests/fengsheng-match-point.cjs [--orders] [games] [first seed] [version] [opening version] [workers]
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const os = require('node:os');
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const { roles, campColors, canDraftHero, heroesForVersion } = require('../games/assets/fengsheng-data.js');
const seats = roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
const interferes = key => /^(?:swap|intercept|lure|tuihui)\//.test(key);

// Use the recorded deal to compare policies with identical seats, starter and deck.
class Opening extends Match {
    recordSeatReports() {}
    *run() {}
}

// Ground truth is for observation only. All decisions come from the normal BOT.
class Observed extends Match {
    recordSeatReports() {}

    ready(p) {
        return campColors[p.role] && this.atMatchPoint(p, p.role);
    }

    count(key, n = 1) {
        this.totals ??= {};
        this.totals[key] = (this.totals[key] || 0) + n;
    }

    bot() {
        const move = super.bot();
        const tr = this.transit;
        const p = this.players[this.prompt.seat];
        if (tr && this.ready(p) && this.intelCount(p, '黑') === 2 && p.hero !== '偽造師' &&
            this.transitColor(tr, p.i) == null && this.prompt.options.some(o => o.key === 'accept')) {
            this.count('gamble');
            if (move.key === 'accept') {
                this.count('gambleTaken');
                const color = this.cards[tr.cardId].color;
                if (color === '黑') this.count('gambleBlack');
                if (this.oneFromWin(p, p.role, color)) this.count('gambleWin');
            }
        }
        if (tr && interferes(move.key)) this.observeInterference(this.players[this.prompt.seat], tr, move);
        if (tr && move.key.startsWith('swap/'))
            this.observeSwap(this.players[this.prompt.seat], tr, Number(move.key.slice(5)));
        if (tr?.delivery !== '直達' || tr.holder !== tr.sender ||
            !this.prompt.options.some(o => o.key.startsWith('intercept/'))) return move;
        const ma = this.players[tr.sender];
        if (ma.hero !== '小馬哥' || !campColors[ma.role] || p.role !== '打醬油') return move;
        const color = this.cards[tr.cardId].color, taken = move.key.startsWith('intercept/');
        this.count('maReturns');
        if (taken) this.count('maIntercepts');
        if (this.oneFromWin(ma, ma.role, color)) {
            this.count('maWins');
            if (taken) this.count('maBlocked');
        }
        if (this.ready(ma) || this.atMatchPoint(p, p.role)) return move;
        this.count('quietReturns');
        const changes = this.transitActionChanges(p, p, '截獲', false);
        if (changes[2] > 0) this.count('positiveBlack');
        if (taken) {
            this.count('quietIntercepts');
            if (changes.every(value => value > 0)) this.count('allPositive');
        }
        if (color === '黑') {
            this.count('quietBlack');
            if (taken) this.count('quietBlackTaken');
            if (tr === this.rejectedDirect && tr.swappedBy == null) {
                this.count('refusedBlack');
                if (taken) {
                    this.count('refusedBlackTaken');
                    if (this.transitColor(tr, p.i) == null) this.count('refusedBlind');
                }
            }
        }
        return move;
    }

    observeInterference(actor, tr, move) {
        const sender = this.players[tr.sender];
        const ally = actor !== sender && this.canRefillOnInterference(sender) &&
            actor.role === sender.role && this.ally(actor, sender);
        const perfume = this.hasSkill(actor, '攻守兼備');
        if (!ally && !perfume) return;
        // Reprice the exact same decision without one incentive. Preserve unrelated
        // options, their order and the tie breaker. Never submit the alternate move.
        const stillPlays = overrides => {
            const alt = Object.assign(Object.create(this), overrides);
            const chain = this.responseChain || [{ actor: this.players[tr.holder], label: '收件' }];
            const options = move.key.startsWith('tuihui/') ?
                alt.holderDecide(actor, sender, tr.visited).next().value.options : alt.responseOptions(actor, chain, tr);
            alt.prompt = { ...this.prompt, options: this.prompt.options.map(o =>
                interferes(o.key) ? options.find(v => v.key === o.key) : o) };
            return interferes(Match.prototype.bot.call(alt).key);
        };
        if (ally) {
            this.count('allyPlays');
            if (!stillPlays({ refillInterferenceValue: () => 0 })) this.count('forJin');
        }
        if (perfume) {
            this.count('perfumePlays');
            if (!stillPlays({ perfumeDrawCount: () => 0 })) this.count('forDraw');
        }
    }

    observeSwap(actor, tr, id) {
        const holder = this.players[tr.holder], sender = this.players[tr.sender];
        const old = this.cards[tr.cardId].color, same = old === this.cards[id].color;
        const known = this.transitColor(tr, actor.i) != null;
        // Inspect actual camps and colors only after the BOT has chosen.
        const own = campColors[actor.role];
        if (!known && own && actor !== holder && actor.role === holder.role) {
            const displaced = old === own && !same;
            this.count('blindAllySwap');
            if (displaced) {
                this.count('lostColor');
                if (this.cards[id].color === '黑') this.count('lostToBlack');
            }
            if (tr.delivery === '直達' && sender === holder && tr.swappedBy == null) {
                const address = this.players[tr.directTarget];
                const key = address.role === sender.role ? 'friendly' : campColors[address.role] ? 'rival' : 'independent';
                const locked = this.lockedSeats.has(holder.i) ? holder : null;
                const black = this.hiddenColorWeights(actor, sender, tr.delivery, locked, address)[2];
                this.count(key + 'Return');
                this.count(key + 'Predicted', black);
                if (old === '黑') this.count(key + 'Black');
                if (displaced) this.count(key + 'Lost');
            }
        }
        const protects = actor.role === holder.role && this.oneFromWin(holder, holder.role, old);
        const helpsJin = sender !== actor && this.canRefillOnInterference(sender) &&
            actor.role === sender.role && this.ally(actor, sender);
        if (same && known && !protects && helpsJin) this.count('supportSwap');
        if (!this.hasSkill(actor, '攻守兼備')) return;
        this.count('perfumeSwap');
        if (!same) {
            if (holder.role !== actor.role && this.oneFromWin(holder, holder.role, old)) this.count('stopWin');
            return;
        }
        this.count('same');
        if (!known) this.count('blind');
        else if (protects) this.count('protect');
        else if (helpsJin) this.count('enable');
        else this.count('otherSwap');
    }

    *afterInterference(actor, tr, action) {
        const jin = this.players[tr.sender];
        if (jin !== actor && this.canRefillOnInterference(jin) && actor.role === jin.role)
            this.count('allyTrigger');
        yield* super.afterInterference(actor, tr, action);
    }

    observeRefill(jin, target) {
        this.count('refills');
        if (target.role !== jin.role) this.count('wrongTeam');
        const next = this.nextSeat(jin.i);
        if (next.role === jin.role && this.hasSkill(next, '合謀')) {
            this.count('gunNext');
            if (next === target) this.count('gunChosen');
        }
        const ghost = this.alivePlayers().find(q => q.role === jin.role && this.hasSkill(q, '鬼手') &&
            !q.usedOnce.鬼手 && q.hand.length <= 4);
        if (ghost) {
            this.count('ghostAvailable');
            if (ghost === target) this.count('ghostChosen');
        }
        if (this.handSpace(target)) (this.refilled ??= new Set()).add(target.i);
    }

    draw(p, count = 1, silent = false) {
        const cards = super.draw(p, count, silent);
        if (!silent && this.phase === '摸牌' && p.i === this.turn) {
            this.count('drawRequested', count);
            this.count('drawBlocked', count - cards.length);
        }
        // A second refill before the next draw must not count the same lost card twice.
        if (!silent && this.phase === '摸牌' && p.i === this.turn && this.refilled?.delete(p.i)) {
            this.count('nextDraw');
            if (cards.length < count) this.count('capped');
            this.count('missed', count - cards.length);
        }
        return cards;
    }

    *transmitIntel(p, id, target, skill) {
        this.bladeFeed = null;
        if (campColors[p.role] && this.hasSkill(p, '密令')) {
            const teammates = this.alivePlayers().filter(q => q !== p && q.role === p.role && this.ready(q));
            const canFinish = color => teammates.some(q => this.oneFromWin(q, p.role, color));
            if (teammates.length && p.hand.some(cid => {
                const card = this.cards[cid], convert = this.directSendSkill(p, card);
                return (card.delivery === '直達' && canFinish(card.color)) ||
                    (convert && canFinish(this.sendFace(p, cid, convert).color));
            })) this.count('bladeChance');
            if (this.roundNo === 1) this.count('bladeOpening');
        }
        return yield* super.transmitIntel(p, id, target, skill);
    }

    observeSend(sender, tr) {
        const target = this.players[tr.holder], card = this.cards[tr.cardId];
        const direct = tr.delivery === '直達';
        const hand = sender.hand.concat(tr.cardId);
        if (campColors[sender.role] && this.hasSkill(sender, '密令') && direct) {
            if (this.roundNo === 1 && card.color === campColors[sender.role] && (tr.blade || tr.interceptOnly)) {
                this.count('earlyBlade');
                if (sender.role !== target.role) this.count('misdirected');
            }
            if (sender.role === target.role && this.oneFromWin(target, sender.role, card.color)) {
                this.count('bladeFeeds');
                if (tr.interceptOnly) this.count('sealed');
                this.bladeFeed = { sender, target, card };
                this.firstOrder ??= { index: this.actions.length - 1, seat: sender.i, target: target.i, color: card.color };
            }
        }
        const rivals = this.alivePlayers().filter(q => q.role !== sender.role && this.ready(q));
        if (hand.some(id => this.cards[id].delivery === '直達' && this.cards[id].color === '黑') &&
            rivals.some(q => this.intelCount(q, '黑') === 2)) {
            const group = campColors[sender.role] ? 'camp' : 'soy';
            this.count(group);
            if (direct && card.color === '黑' && rivals.includes(target) && this.intelCount(target, '黑') === 2)
                this.count(group + 'Hit');
        }
        if (tr.faceUp && rivals.includes(target) && this.oneFromWin(target, target.role, card.color)) {
            this.count('gift');
            if (sender.hand.some(id => this.cards[id].delivery === '直達' ||
                !this.oneFromWin(target, target.role, this.cards[id].color))) this.count('alternative');
        }
        this.feed = direct && this.ready(target) && sender.role === target.role ? target : null;
        this.defended = false;
        if (this.feed) this.count('feeds');
    }

    event(kind, actor, text, detail = {}) {
        const id = super.event(kind, actor, text, detail);
        const tr = this.transit;
        if (kind === 'skill' && detail.target != null) {
            const q = this.players[detail.target];
            if (detail.skill === '血染玫瑰') {
                this.count('rose');
                if (this.intelCount(q, '黑') === 2 && q.hero !== '偽造師') this.count('roseThird');
                if (actor.role !== q.role && campColors[q.role]) this.count('roseRival');
            }
            if (detail.skill === '調度' || (detail.skill === '愛情' && detail.card != null && actor !== q)) {
                this.count(detail.skill);
                if (actor.role === q.role) this.count(detail.skill + 'Ally');
            }
        }
        if (kind === 'discard' && this.phase === '棄牌') this.count('discards');
        if (kind === 'burn' && this.hasSkill(actor, '狙擊') && !detail.skill) {
            const q = this.players[detail.target], color = this.cards[detail.card].color;
            this.count('shots');
            const before = { ...q, intel: [...q.intel, detail.card] };
            if (this.phase !== '結算' && color !== '黑' && this.ready(before) &&
                this.advancesFaction(before, q.role, color) && actor.role !== q.role)
                this.count('early');
            if (this.phase === '結算' && color === '黑' && q.hero !== '偽造師' && q !== actor) {
                this.count('saves');
                if (q.role === actor.role) this.count('rescued');
                else if (campColors[q.role]) this.count('rivalSaved');
            }
        }
        if (kind === 'transmit') this.observeSend(actor, tr);
        if (kind === 'skill' && detail.skill === '棄卒保帥' && detail.target != null)
            this.observeRefill(actor, this.players[detail.target]);
        if (kind === 'reject' && tr.delivery === '直達' && tr.holder === tr.directTarget) this.rejectedDirect = tr;
        // A later lure resets tr.intercepted and sends this same card back again.
        if (kind === 'intercept') this.rejectedDirect = null;
        if (kind === 'intel' && this.ready(actor)) (this.reached ??= [])[actor.i] ??= this.turnNo;
        if (kind === 'death' && this.reached?.[actor.i] != null) {
            this.count('dead');
            this.count('turns', this.turnNo - this.reached[actor.i]);
        }
        if (kind === 'acceptIntent' && this.ready(actor) && tr.swappedBy == null &&
            this.cards[tr.cardId].color === '黑' && this.players[tr.sender].role !== actor.role) {
            this.count('accepted');
            this.pendingBlack = actor;
        }
        // Count the first intervention, even if a later action moves the card back.
        if (kind === 'swap' || (kind === 'card' && ['截獲', '調虎離山'].includes(detail.as))) {
            if (this.pendingBlack) {
                this.count('removed');
                if (actor.role !== this.pendingBlack.role) this.count('hostileRemoval');
                this.pendingBlack = null;
            }
            if (this.feed && !this.defended && tr.holder === this.feed.i && actor.role !== this.feed.role) {
                this.defended = true;
                this.count('defenses');
                if (kind === 'swap' && this.cards[tr.cardId].color === '黑') this.count('blackSwap');
            }
        }
        if (kind === 'intel' && detail.delivery) {
            if (this.bladeFeed) {
                const { sender, target, card } = this.bladeFeed;
                if (actor === target && detail.color === card.color) this.count('bladeLanded');
                if (actor === sender) this.count('bladeBack');
                this.bladeFeed = null;
            }
            if (actor === this.feed && detail.color === '黑') this.count('poison');
            this.feed = this.pendingBlack = null;
        }
        return id;
    }

    offerReceiptSniper(q, card) {
        return this.trackSniper(q, card, super.offerReceiptSniper(q, card));
    }

    offerProtectedSniper(q, card) {
        return this.trackSniper(q, card, super.offerProtectedSniper(q, card));
    }

    *trackSniper(q, card, response) {
        const shooter = this.players.find(p => this.hasSkill(p, '狙擊') && p.sniperUsesLeft >= (card.sniperCost || 1));
        const block = shooter && q.role !== shooter.role && campColors[q.role] &&
            this.winningProgress(q, q.role) === this.victoryThreshold(q);
        const rescue = shooter && shooter !== q && shooter.role === q.role && q.hero !== '偽造師' &&
            this.intelCount(q, '黑') >= 3;
        const burned = yield* response;
        if (block) {
            this.count('third');
            if (this.winningProgress(q, q.role) < this.victoryThreshold(q)) this.count('stopped');
        }
        if (rescue) this.count('saveChance');
        return burned;
    }

    *decideTransitStop(tr, sender) {
        const p = this.players[tr.holder];
        const attack = this.ready(p) && p.role !== sender.role && tr.swappedBy == null && this.cards[tr.cardId].color === '黑';
        const result = yield* super.decideTransitStop(tr, sender);
        if (attack) {
            this.count('black');
            if (result === 'accepted' && this.cards[tr.cardId].color === '黑') this.count('landed');
        }
        return result;
    }

    *holderDecide(p, sender, visited) {
        const tr = this.transit;
        const returnToMa = tr.faceUp && tr.delivery === '文本' && sender.hero === '小馬哥' &&
            this.cards[tr.cardId].color === '黑' && this.intelCount(sender, '黑') < 2 &&
            ['怪盜九九', '禮服蒙面人'].includes(p.hero) && !this.intelCount(p, '黑') &&
            sender.role === p.role && this.allyProb(p, sender) >= 0.8;
        const result = yield* super.holderDecide(p, sender, visited);
        if (returnToMa) {
            this.count('ma');
            if (result === 'accepted') this.count('claimed');
        }
        return result;
    }
}

function merge(total, row) {
    for (const [key, value] of Object.entries(row)) total[key] = (total[key] || 0) + value;
}

// Pair the first qualifying transmission in each game with the exact opposite
// order. Neither the card nor the target is reselected. All later moves are BOTs.
function compareOrders(m) {
    const { index, seat, target, color } = m.firstOrder;
    const key = m.actions[index].key;
    if (!['seal', 'unlocked'].includes(key)) throw Error('Missing order at seed ' + m.seed);
    class Branch extends Match { recordSeatReports() {} }
    const alt = new Branch(seats, m.seed, m.rulesVersion, m.opening, m.openingStatus);
    for (const action of m.actions.slice(0, index))
        if (!alt.move(action.seat, action)) throw Error('Invalid replay at seed ' + m.seed);
    const start = alt.events.length;
    if (!alt.move(seat, { key: key === 'seal' ? 'unlocked' : 'seal' })) throw Error('Cannot change order at seed ' + m.seed);
    while (!alt.winner && alt.prompt && alt.actions.length < 2000)
        if (!alt.move(alt.prompt.seat, alt.bot())) throw Error('Invalid continuation at seed ' + m.seed);
    if (!alt.winner) return;
    m.count('pairs');
    for (const g of [m, alt]) {
        const order = g.actions[index].key;
        const receipt = g.events.slice(start).find(e => e.kind === 'intel' && e.delivery);
        if (receipt?.seat === target && receipt.color === color) m.count(order + 'Landed');
        if (receipt?.seat === seat) m.count(order + 'Back');
        if (g.winner === g.players[seat].role) {
            m.count(order + 'Won');
            if (m.winner !== alt.winner) m.count(order + 'Only');
        }
    }
}

function simulate({ games, first, version, pool, workers, index, orders }) {
    const total = {};
    const heroes = heroesForVersion(version);
    for (let i = index; i < games; i += workers) {
        const seed = first + i;
        const { opening } = new Opening(seats, seed, pool);
        if (!opening) throw Error('Missing opening for v' + pool);
        // A historical pool can contain a soy hero excluded by the simulated version.
        if (opening.heroes.some((name, i) => !canDraftHero(heroes[name], { ai: true, role: opening.roles[i] }, version))) {
            total.incompatible = (total.incompatible || 0) + 1;
            continue;
        }
        const m = new Observed(seats, seed, version, opening);
        while (!m.winner && m.prompt && m.actions.length < 2000)
            if (!m.move(m.prompt.seat, m.bot())) throw Error('Invalid BOT move at seed ' + seed);
        if (!m.winner) continue;
        m.count('finished');
        if (orders && m.firstOrder) compareOrders(m);
        const blade = m.players.find(p => p.hero === '刀鋒' && campColors[p.role]);
        if (blade) {
            m.count('bladeGames');
            if (m.winner === blade.role) m.count('bladeWins');
        }
        if (m.players.some(p => p.hero === '小馬哥' && campColors[p.role])) m.count('campMa');
        for (const [seat, turn] of (m.reached || []).entries()) {
            if (turn == null) continue;
            m.count('ready');
            if (m.players[seat].alive) m.count('turns', m.turnNo - turn);
        }
        merge(total, m.totals);
    }
    return total;
}

async function main() {
    const orders = process.argv[2] === '--orders';
    const [games = 2000, first = 10001, version = currentRulesVersion, pool = version >= 76 ? version : 65, threads = os.availableParallelism?.() ?? os.cpus().length] =
        process.argv.slice(orders ? 3 : 2).map(Number);
    if (![games, first, version, pool, threads].every(Number.isSafeInteger) || first < 0 || games < 1 ||
        version < 65 || pool < 65 || Math.max(version, pool) > currentRulesVersion || threads < 1)
        throw Error('Expected games, first seed, rules version, opening version and workers (v65 or later)');
    const workers = Math.min(threads, games), totals = {};
    await Promise.all(Array.from({ length: workers }, (_, index) => new Promise((resolve, reject) => {
        const worker = new Worker(__filename, { workerData: { games, first, version, pool, workers, index, orders } });
        worker.once('error', reject);
        worker.once('message', row => { merge(totals, row); resolve(); });
    })));
    const report = (label, a, b) => console.log(label, (totals[a] || 0) + '/' + (totals[b] || 0),
        totals[b] ? (100 * (totals[a] || 0) / totals[b]).toFixed(2) + '%' : '無樣本');
    console.log('v' + version + '，開局 v' + pool + '，seed ' + first + '，完賽 ' + (totals.finished || 0) + '/' + games);
    if (totals.incompatible) console.log('因陣營選角限制略過', totals.incompatible, '局');
    console.log('首次聽牌後平均存活回合', totals.ready ? (totals.turns / totals.ready).toFixed(2) : '無樣本');
    report('聽牌後陣亡', 'dead', 'ready');
    report('敵方黑直達瞄準兩黑聽牌者', 'campHit', 'camp');
    report('醬油黑直達瞄準兩黑聽牌者', 'soyHit', 'soy');
    report('非隊友傳來的黑落下', 'landed', 'black');
    report('宣告收下後黑被移走', 'removed', 'accepted');
    report('移走者是敵方或醬油', 'hostileRemoval', 'removed');
    report('隊友直達時首次防守換黑', 'blackSwap', 'defenses');
    report('隊友直達後最終吃黑', 'poison', 'feeds');
    report('紅藍方盲調包換掉隊友面前的己方色', 'lostColor', 'blindAllySwap');
    console.log('其中換成黑', totals.lostToBlack || 0, '次');
    for (const [key, label] of [['friendly', '隊友'], ['rival', '敵方'], ['independent', '醬油']]) {
        const n = totals[key + 'Return'] || 0;
        if (!n) continue;
        report('原直達給' + label + '，回手時隊友盲調包，原牌是黑', key + 'Black', key + 'Return');
        console.log('平均估黑', (100 * totals[key + 'Predicted'] / n).toFixed(2) + '%，換掉己方色', totals[key + 'Lost'] || 0, '次');
    }
    report('自燒隊友收走小馬哥可安全回手的黑文本', 'claimed', 'ma');
    report('送出首席致勝文本時另有別色或直達', 'alternative', 'gift');
    report('陣營方有小馬哥', 'campMa', 'finished');
    report('小馬哥直達回手時醬油選擇截獲', 'maIntercepts', 'maReturns');
    report('其中原可讓小馬哥獲勝的牌被截獲', 'maBlocked', 'maWins');
    report('雙方未聽牌時截獲', 'quietIntercepts', 'quietReturns');
    report('雙方未聽牌時截獲的黑色分量為正（未扣出牌成本）', 'positiveBlack', 'quietReturns');
    report('雙方未聽牌且選擇截獲時三色分量全為正', 'allPositive', 'quietIntercepts');
    report('雙方未聽牌時回手的黑被截獲', 'quietBlackTaken', 'quietBlack');
    report('其中直接拒收、未調包的黑被截獲', 'refusedBlackTaken', 'refusedBlack');
    report('這些截黑決策中出手前看不到牌色', 'refusedBlind', 'refusedBlackTaken');
    report('隊友觸發棄卒保帥', 'allyTrigger', 'refills');
    report('認出老金的隊友出手中，拿掉補牌收益就不干擾', 'forJin', 'allyPlays');
    report('補給其他陣營', 'wrongTeam', 'refills');
    report('老鬼隊友未用鬼手且手牌至多四張時選他', 'ghostChosen', 'ghostAvailable');
    report('下一位是隊友老槍時選他', 'gunChosen', 'gunNext');
    report('補牌後下次正常摸牌受上限限制', 'capped', 'nextDraw');
    console.log('共少摸', totals.missed || 0, '張，隊友已知同色且非保勝的調包觸發老金', totals.supportSwap || 0, '次');
    report('香水出手中，拿掉攻守兼備就不干擾', 'forDraw', 'perfumePlays');
    report('香水同色調包', 'same', 'perfumeSwap');
    console.log('其中暗牌', totals.blind || 0, '次，已知同色保勝', totals.protect || 0, '次，配合老金',
        totals.enable || 0, '次，其餘', totals.otherSwap || 0, '次');
    console.log('香水調包換掉對方致勝色', totals.stopWin || 0, '次');
    report('狙擊主動燒掉對手聽牌真情報', 'early', 'shots');
    report('狙擊有機會時擋住對手致勝情報', 'stopped', 'third');
    report('狙擊有機會時救下第三黑隊友（不含自己）', 'rescued', 'saveChance');
    report('狙擊救別人時救到敵方陣營', 'rivalSaved', 'saves');
    report('血染玫瑰放在對方陣營', 'roseRival', 'rose');
    report('血染玫瑰放第三黑（排除偽造師）', 'roseThird', 'rose');
    report('愛情為他人燒黑時選到隊友', '愛情Ally', '愛情');
    report('調度給隊友', '調度Ally', '調度');
    report('陣營聽牌且兩黑時選收暗牌', 'gambleTaken', 'gamble');
    report('其中宣告收下時是黑', 'gambleBlack', 'gambleTaken');
    report('其中宣告收下時是致勝色', 'gambleWin', 'gambleTaken');
    console.log('回合末棄牌', totals.discards || 0, '張');
    report('正常摸牌因手牌上限少摸', 'drawBlocked', 'drawRequested');
    report('刀鋒可直達隊友致勝色時送出', 'bladeFeeds', 'bladeChance');
    report('其中下密令', 'sealed', 'bladeFeeds');
    report('其中致勝色送達（狙擊前）', 'bladeLanded', 'bladeFeeds');
    report('其中最後回到刀鋒', 'bladeBack', 'bladeFeeds');
    report('刀鋒首輪用亮劍或密令送己方色', 'earlyBlade', 'bladeOpening');
    report('其中指定非隊友', 'misdirected', 'earlyBlade');
    report('陣營方刀鋒的隊伍獲勝', 'bladeWins', 'bladeGames');
    if (orders) {
        for (const [key, label] of [['seal', '下令'], ['unlocked', '不下令']]) {
            report('同局首次餵牌' + label + '送達', key + 'Landed', 'pairs');
            report('同局首次餵牌' + label + '回手', key + 'Back', 'pairs');
            report('同局首次餵牌' + label + '後獲勝', key + 'Won', 'pairs');
        }
        console.log('只在下令時獲勝', totals.sealOnly || 0, '局，只在不下令時獲勝', totals.unlockedOnly || 0, '局');
    }
}
if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1; });
else parentPort.postMessage(simulate(workerData));
