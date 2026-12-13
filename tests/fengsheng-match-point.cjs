'use strict';

// node tests/fengsheng-match-point.cjs [games] [first seed] [version] [opening version] [workers]
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const os = require('node:os');
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const { roles, campColors } = require('../games/assets/fengsheng-data.js');
const seats = roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));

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
        if (tr?.delivery !== '直達' || tr.holder !== tr.sender ||
            !this.prompt.options.some(o => o.key.startsWith('intercept/'))) return move;
        const ma = this.players[tr.sender], p = this.players[this.prompt.seat];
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

    observeSend(sender, tr) {
        const target = this.players[tr.holder], card = this.cards[tr.cardId];
        const direct = tr.delivery === '直達';
        const hand = sender.hand.concat(tr.cardId);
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
        if (kind === 'transmit') this.observeSend(actor, tr);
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
            if (actor === this.feed && detail.color === '黑') this.count('poison');
            this.feed = this.pendingBlack = null;
        }
        return id;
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

function simulate({ games, first, version, pool, workers, index }) {
    const total = {};
    for (let i = index; i < games; i += workers) {
        const seed = first + i;
        const { opening } = new Opening(seats, seed, pool);
        if (!opening) throw Error('Missing opening for v' + pool);
        const m = new Observed(seats, seed, version, opening);
        while (!m.winner && m.prompt && m.actions.length < 2000)
            if (!m.move(m.prompt.seat, m.bot())) throw Error('Invalid BOT move at seed ' + seed);
        if (!m.winner) continue;
        m.count('finished');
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
    const [games = 2000, first = 10001, version = currentRulesVersion, pool = 65, threads = os.availableParallelism?.() ?? os.cpus().length] =
        process.argv.slice(2).map(Number);
    if (![games, first, version, pool, threads].every(Number.isSafeInteger) || first < 0 || games < 1 ||
        version < 65 || pool < 65 || Math.max(version, pool) > currentRulesVersion || threads < 1)
        throw Error('Expected games, first seed, rules version, opening version and workers (v65 or later)');
    const workers = Math.min(threads, games), totals = {};
    await Promise.all(Array.from({ length: workers }, (_, index) => new Promise((resolve, reject) => {
        const worker = new Worker(__filename, { workerData: { games, first, version, pool, workers, index } });
        worker.once('error', reject);
        worker.once('message', row => { merge(totals, row); resolve(); });
    })));
    const report = (label, a, b) => console.log(label, (totals[a] || 0) + '/' + (totals[b] || 0),
        totals[b] ? (100 * (totals[a] || 0) / totals[b]).toFixed(2) + '%' : '無樣本');
    console.log('v' + version + '，開局 v' + pool + '，seed ' + first + '，完賽 ' + (totals.finished || 0) + '/' + games);
    console.log('首次聽牌後平均存活回合', totals.ready ? (totals.turns / totals.ready).toFixed(2) : '無樣本');
    report('聽牌後陣亡', 'dead', 'ready');
    report('敵方黑直達瞄準兩黑聽牌者', 'campHit', 'camp');
    report('醬油黑直達瞄準兩黑聽牌者', 'soyHit', 'soy');
    report('非隊友傳來的黑落下', 'landed', 'black');
    report('宣告收下後黑被移走', 'removed', 'accepted');
    report('移走者是敵方或醬油', 'hostileRemoval', 'removed');
    report('隊友直達時首次防守換黑', 'blackSwap', 'defenses');
    report('隊友直達後最終吃黑', 'poison', 'feeds');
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
}
if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1; });
else parentPort.postMessage(simulate(workerData));
