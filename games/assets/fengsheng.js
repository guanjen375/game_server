// 風聲 rules engine and public-information BOT strategy.
(() => {
    'use strict';
    const D = typeof module === 'object' ? require('./fengsheng-data.js') : window.FengshengData;
    const policy = typeof module === 'object' ? require('./fengsheng-policy.js') : window.FengshengPolicy;
    const previousPolicyCounts = typeof module === 'object' ? require('./fengsheng-policy-counts.js') : window.FengshengPolicyCounts;
    const v32PolicyCounts = typeof module === 'object' ? require('./fengsheng-policy-counts-v32.js') : window.FengshengPolicyCountsV32;
    const v43PolicyCounts = typeof module === 'object' ? require('./fengsheng-policy-counts-v43.js') : window.FengshengPolicyCountsV43;
    const { camps, campColors, probeKinds, colorLabel, intelNature, intelCountChange } = D;
    const { secretMissions } = D.legacy;
    const colors = ['紅', '藍', '黑'];
    const campRoles = ['潛伏戰線', '軍情處'];
    // Six-seat BOT sends with at least four cards in hand, by the original
    // recipient's camp. Each row is the sender's color, the other color, then black.
    const v8SendMix = {
        密電: { ally: [0.84, 0.10, 0.06], rival: [0.74, 0.04, 0.22] },
        直達: { ally: [0.77, 0.21, 0.02], rival: [0.49, 0.05, 0.46] }
    };
    const sendMix = {
        密電: { ally: [0.75, 0.17, 0.08], rival: [0.69, 0.11, 0.20] },
        直達: { ally: [0.63, 0.34, 0.03], rival: [0.41, 0.21, 0.38] },
        文本: { ally: [0.53, 0.44, 0.03], rival: [0.36, 0.52, 0.12] }
    };
    const normalize = (weights) => {
        const sum = weights.reduce((a, b) => a + b, 0);
        return weights.map((w) => w / sum);
    };
    const countText = n => ['零', '一', '兩', '三', '四', '五', '六', '七', '八', '九'][n];
    const transitEvents = new Set(['transmit', 'acceptIntent', 'MustAccept', 'reject', 'redirect', 'lure', 'intercept', 'swap', 'decrypt']);
    const meanValue = (weights, values) => weights.reduce((sum, w, i) => sum + w * values[i], 0);
    // Outside a close decision, predict the same choice the holder would make.
    const takeChance = (margin) => Math.min(1, Math.max(0, 0.5 + margin / 3));
    const campProgressValue = (allied, count) => allied ? (count >= 2 ? 28 : 13.5 + count * 4.5) :
        -(count >= 2 ? 36 : count ? 12 : 3);
    // 復寫 waits for a winning copy unless it saves about this much earlier.
    const mirrorReserve = 70;
    // What 鬼手 waits for from v124, on the scale of campProgressValue.
    const placementWait = 10;
    // Passive worth of one round as each hero, on the scale of a drawn card being about 4.
    const disguiseBase = { 老鬼: 2, 閃靈: 7, 禮服蒙面人: 5, 大美女: 4.5, 小馬哥: 7, 刀鋒: 5, 職業殺手: 8, 怪盜九九: 6,
        貝雷帽: 4, 情報處長: 2, 譯電員: 6, 六姐: 2, 致命香水: 5, 老金: 3 };
    // Share of black among hidden deliveries to 線報員 with zero, one or two true intel, from simulated games.
    const courierBlackShare = {
        直達: { ally: [0.03, 0.03, 0.03], rival: [0.45, 0.75, 0.93], soy: [0.35, 0.4, 0.98] },
        密電: { ally: [0.08, 0.08, 0.08], rival: [0.4, 0.4, 0.7], soy: [0.4, 0.5, 0.95] }
    };
    // Swaps on another seat's pending card in v138 self-play (seeds 5001–6300), by the swapper's
    // relation to a holder who is one intel from winning ("ready") or not ("idle"). Each row is the
    // chance per seat: blind, then after reading the holder's own color, the other color, or black.
    const swapRates = {
        ready: { ally: [0.031, 0.038, 0.04, 0.049], rival: [0.23, 0.26, 0.006, 0.001], soy: [0.04, 0.045, 0.084, 0.003] },
        idle: { ally: [0.011, 0.002, 0.039, 0.022], rival: [0.017, 0.147, 0.007, 0.001], soy: [0.007, 0.003, 0.001, 0.004] },
        neutral: [0.004, 0.002, 0.002, 0.002] // onto an independent
    };
    // Share of black among the swaps by opponents: an ordinary holder, two blacks, one who profits from black.
    const swapBlackShare = {
        ready: { rival: [0.93, 0.94, 0.86], soy: [0.91, 0.73, 0.48] },
        idle: { rival: [0.98, 0.98, 0.98], soy: [0.02, 0.77, 0.02] }
    };
    // Below this chance of a winning color, a swapped card is not worth a contest card.
    const credibleSwapWin = 0.05;
    // At this much exposure to black, do not count on another player's hand.
    const interceptRiskLimit = 0.3;
    const blockerTrueIntelValue = count => count === 2 ? -100 : count === 1 ? -24 : count === 0 ? -5 : 0;
    // A whole faction result outweighs even a likely individual casualty.
    const factionWinValue = 1000;
    // Loss to draw or draw to win. Even a two-step swing is below an immediate win.
    const roundResultValue = 300;
    // A small improvement in margin alone cannot justify breaking a contest reserve.
    const roundContestThreshold = 24;
    const blindInterceptChance = 0.65;
    // Hidden directs sent by a faction Jin in 225 v149 games. The public
    // threat is the claimant's third, regardless of the actual card color.
    const jinContestRate = { addressed: 102 / 104, returned: 29 / 32 };
    // A printed probe answers one yes/no question, even if a full or empty
    // hand hides the effect. An already excluded color cannot narrow it further.
    const informativeProbe = hit => hit > 0.1 && hit < 0.9;
    // BOTs overwhelmingly favor their own color in a deliberate red/blue self-swap
    // and burn the opposing color with 狙擊. Humans can make either choice.
    const favoredColorChance = 0.95;
    const colorLogOdds = Math.log(favoredColorChance / (1 - favoredColorChance));
    const currentRulesVersion = 150;
    const openingDifficulties = [
        { rate: 60, label: '簡單' }, { rate: 55, label: '偏易' }, { rate: 50, label: '平衡' },
        { rate: 45, label: '偏難' }, { rate: 40, label: '困難' }
    ];
    const openingBands = [50, 55, 60];
    const openingTolerance = 2;
    const blueWins = ({ redWins, games, draws = 0 }) => games - redWins - draws;
    function openingBand(row) {
        const { redWins, games, draws = 0 } = row;
        const blue = blueWins(row);
        if (!Number.isInteger(games) || games < 1 || !Number.isInteger(redWins) || redWins < 0 ||
            !Number.isInteger(draws) || draws < 0 || blue < 0) return null;
        // A draw is a game for both sides. Check both difficulty targets independently.
        const fits = (wins, rate) => Math.abs(100 * wins - rate * games) <= openingTolerance * games;
        return openingBands.find(rate => fits(Math.max(redWins, blue), rate) &&
            fits(Math.min(redWins, blue), 100 - rate)) ?? null;
    }
    const soyRole = '打醬油';
    // The rules and BOT projections use the same printed colors and tie-break order.
    // Only the final settlement supplies the real lineup.
    function intelStandings(counts, roles, version) {
        const scores = [[0, 0, 0], [0, 0, 0]];
        for (let i = 0; i < roles.length; i++) {
            const side = campRoles.indexOf(roles[i]);
            if (side < 0) continue;
            const team = scores[side], own = counts[i][side];
            team[0] = Math.max(team[0], own);
            if (version >= 122) {
                // Negate deaths so all three comparisons favor the higher score.
                // Fallen teammates keep their intel for the first and third tests.
                team[1] -= counts[i][2];
                team[2] += own;
            } else {
                team[1] += own;
                team[2] += counts[i][0] + counts[i][1];
            }
        }
        return scores;
    }
    const decidingStat = ([red, blue]) => red.findIndex((n, i) => n !== blue[i]);
    const intelResult = (scores, tie = 0) => {
        const stat = decidingStat(scores);
        return stat < 0 ? tie : Math.sign(scores[0][stat] - scores[1][stat]);
    };
    const soyColorGoal = 5;
    // For a three-card objective requiring both colors, a third copy cannot advance the mission.
    const mixedIntelProgress = (red, blue) => Math.min(3, Math.min(red, 2) + Math.min(blue, 2));
    const mixedIntelValue = (same, other) => {
        if (same >= 2 || (same + other >= 3 && same)) return -3;
        return same + other >= 2 ? 28 : 14 + 3 * (same + other) + (other ? 3 : 0);
    };
    const changesRecipient = (action) => action === '截獲' || action === '調虎離山';
    const blackReceiptSkills = new Set(['英雄本色', '陽謀', '英雄']);
    const quickDecryptLabel = (version) => version >= 22 ? '【速譯】查看這張情報' : '【速譯】破譯並摸一張牌';

    const choice = (key, label, score = 0, detail = {}) => ({ key: String(key), label, score, ...detail });
    const recipientChange = (from, to, sender) =>
        '收件人從' + from.hero + '改為' + to.hero + (to.i === sender.i ? '（發報者）' : '');
    const cardSummary = (id, deck = D.facesForVersion(currentRulesVersion)) => {
        const c = deck[id];
        if (c.advanced) return '【' + c.name + '】';
        return '【' + (c.probeTitle || c.name) + '】(' + colorLabel(c.color) + '·' + (c.placedBy || c.delivery) + ')';
    };

    function factionDraftScore(red, blue, model, targetGap = 0) {
        const total = team => team.reduce((sum, hero) => sum + model.strength[hero], 0);
        const matches = (team, { all = [], none = [] } = {}) =>
            all.every(hero => team.includes(hero)) && none.every(hero => !team.includes(hero));
        let score = Math.abs(total(red) - total(blue) - targetGap);
        for (const rule of model.rules) {
            if ((matches(red, rule.team) && matches(blue, rule.opponent)) ||
                (matches(blue, rule.team) && matches(red, rule.opponent))) score += rule.penalty;
        }
        return score;
    }

    const nextRandomState = state => (Math.imul(1664525, state) + 1013904223) >>> 0;

    // Same ordered rules and policy files as open_server.fengsheng_sources. A BOT
    // change needs a new simulation even if the rules version did not change.
    function openingSourceHash() {
        if (typeof module !== 'object') return window.FengshengOpeningHash;
        const fs = require('node:fs');
        const hash = require('node:crypto').createHash('sha256');
        for (const name of fs.readdirSync(__dirname).sort()) {
            if (/^fengsheng(?:-data|-policy[^.]*)?\.js$/.test(name)) hash.update(fs.readFileSync(__dirname + '/' + name));
        }
        return hash.digest('hex');
    }
    const rulesHash = openingSourceHash();

    function openingPool(version) {
        if (typeof module !== 'object') return window['FengshengOpeningsV' + version];
        try {
            const file = require.resolve('./fengsheng-openings-v' + version + '.js');
            const pool = require(file);
            // A room may start another round after a background refresh finishes.
            if (version === currentRulesVersion && pool.sourceHash !== rulesHash) delete require.cache[file];
            return pool;
        } catch (error) {
            // A new rules version can be played before its first pool is generated.
            if (error.code !== 'MODULE_NOT_FOUND') throw error;
        }
    }

    const openingRole = (role, swap) => !swap || role === soyRole ? role :
        role === campRoles[0] ? campRoles[1] : campRoles[0];

    const openingLabels = {
        ready: '開局池已就緒，選角後配對',
        pool: '平衡開局',
        adapted: '相近開局，依真人選擇替換一名角色，未單獨模擬',
        missing: '缺少開局池，使用一般配平',
        stale: '開局池待更新，使用一般配平',
        unmatched: '開局池無符合陣容，使用一般配平'
    };

    function openingDescription(status, difficulty = 50) {
        if (difficulty === 50) return openingLabels[status];
        const label = openingDifficulties.find(d => d.rate === difficulty).label;
        if (status === 'pool') return label + '開局，己方模擬勝率約 ' + difficulty + '%';
        if (status === 'ready') return label + '開局，己方目標勝率 ' + difficulty + '%，選角後配對';
        return openingLabels[status].split('，')[0] + '，依角色強度估配「' + label + '」，未實測此陣容';
    }

    function poolStatus(pool, version) {
        if (!pool?.openings?.length) return 'missing';
        if (pool.rulesVersion !== version || (version === currentRulesVersion && rulesHash && pool.sourceHash !== rulesHash)) return 'stale';
        return 'ready';
    }

    class Match {
        blackIntelHarm(black, stake) {
            // Without a printed burn, even the first black is a lasting step towards elimination.
            if (this.rulesVersion >= 43) return black >= 2 ? 76 + 12 * stake : black === 1 ? 32 + 6 * stake : 19 + 3 * stake;
            return black >= 2 ? 52 + 10 * stake : black === 1 ? 17 + 4 * stake : 9 + 2 * stake;
        }

        get policyCounts() {
            return this.rulesVersion >= 43 ? v43PolicyCounts : this.rulesVersion >= 32 ? v32PolicyCounts : previousPolicyCounts;
        }

        constructor(seats, seed = (Math.random() * 0x100000000) >>> 0, rulesVersion = currentRulesVersion, opening, openingStatus) {
            const roles = rulesVersion < 3 ? D.legacy.roles : rulesVersion < 15 ? D.sixSeatRoles : D.roles;
            if (seats.length !== roles.length) throw Error('風聲須 ' + roles.length + ' 個座位');
            const deck = D.cardsForVersion(rulesVersion);
            this.cards = D.facesForVersion(rulesVersion);
            this.heroes = D.heroesForVersion(rulesVersion);
            if (rulesVersion >= 45) this.neutralDraftHeroes = new Set(Object.values(this.heroes)
                .filter(hero => D.canDraftHero(hero, { ai: true, role: '打醬油' }, rulesVersion)).map(hero => hero.name));
            this.factions = [...new Set(roles)];
            this.soyTeam = rulesVersion >= 54 && rulesVersion < 82;
            // Rebuilt from the action history. Never serialize completions into a seat view or public event.
            if (rulesVersion >= 82) this.completedMissions = new Set();
            this.strategyFactions = this.soyTeam ? this.factions : campRoles;
            this.roleCounts = Object.fromEntries(this.factions.map((r) => [r, roles.filter((role) => role === r).length]));
            this.colorRates = Object.fromEntries((rulesVersion >= 7 ? ['直達', '密電', '文本'] : ['直達', '密電']).map((delivery) => {
                const group = deck.filter((c) => c.delivery === delivery);
                return [delivery, colors.map((color) => group.filter((c) => c.color === color).length / group.length)];
            }));
            this.blackRate = deck.filter((c) => c.color === '黑').length / deck.length;
            this.cipherRate = deck.filter(c => c.delivery === '密電').length / deck.length;
            this.blackDirectRate = deck.filter(c => c.color === '黑' && c.delivery === '直達').length / deck.length;
            this.massDealRate = deck.filter(c => c.name === '真偽莫辨').length / deck.length;
            this.decryptRate = deck.filter((c) => c.name === '破譯').length / deck.length;
            this.returnRate = deck.filter((c) => c.name === '退回').length / deck.length;
            this.probeRate = deck.filter((c) => c.name === '試探').length / deck.length;
            this.lureRate = deck.filter((c) => c.name === '調虎離山').length / deck.length;
            this.contestCardRate = deck.filter((c) => changesRecipient(c.name)).length / deck.length;
            this.blackCipherReceipts = { total: 0, returned: 0 };
            const swaps = deck.filter((c) => c.name === '調包');
            this.swapRate = swaps.length / deck.length;
            this.swapColorRates = colors.map((color) => swaps.filter((c) => c.color === color).length / (swaps.length || 1));
            this.shownSends = seats.map(() => []);
            this.blindReceipts = seats.map(() => []);
            this.intelChoiceEvidence = new Map();
            this.seed = seed >>> 0;
            this.rulesVersion = rulesVersion;
            const skillVersion = this.skillVersion = D.classicSkillVersion(rulesVersion);
            // Undefined selects at launch. Null explicitly replays a deal without a pool.
            if (rulesVersion >= 64) this.opening = opening;
            if (rulesVersion >= 65) this.openingStatus = openingStatus;
            this.handLimit = D.handLimitForVersion(rulesVersion);
            this.roundLimit = D.roundLimitForVersion(rulesVersion);
            this.endTurnHandLimit = rulesVersion >= 118 ? D.endTurnHandLimit : this.handLimit;
            // Older 英雄本色 pays on placement. 不屈 pays on receipt, independently of that choice.
            this.heroicDrawCount = rulesVersion >= 101 ? 0 : rulesVersion >= 95 ? 2 : rulesVersion >= 88 ? 0 : rulesVersion >= 83 ? 1 : rulesVersion >= 63 ? 3 : rulesVersion >= 61 ? 2 : rulesVersion >= 59 ? 1 : 0;
            this.unyieldingDrawCount = D.unyieldingDrawForVersion(rulesVersion);
            this.heroDrawCount = rulesVersion >= 110 ? 3 : rulesVersion >= 88 ? 4 : rulesVersion >= 16 ? 3 : 2;
            this.heroOtherDrawCount = rulesVersion >= 110 ? 6 : this.heroDrawCount;
            this.refillBonusCount = rulesVersion === 95 ? 0 : rulesVersion >= 83 ? 3 : rulesVersion >= 72 ? 2 : 0;
            // From v95 Jin names a seat to draw this many cards, once per seat each round.
            this.refillDrawCount = rulesVersion >= 95 ? 6 : 0;
            this.perfumeDraws = D.perfumeDrawsForVersion(rulesVersion);
            this.collusionLimit = skillVersion >= 123 ? 4 : 3;
            this.sleightTheftCount = skillVersion >= 123 ? 2 : 1;
            this.restrictBeretTargets = rulesVersion >= 94 && rulesVersion < 146;
            this.interrogationTheftCount = skillVersion >= 123 ? 3 : 2;
            this.quickTheftLimit = rulesVersion >= 129 || skillVersion >= 123 ? 2 : 1;
            this.loveGiftCount = rulesVersion >= 129 ? 4 : 3;
            this.dispatchLimit = skillVersion >= 123 ? 2 : 1;
            this.interrogationDrawCount = rulesVersion >= 110 ? 0 : rulesVersion >= 26 && rulesVersion < 46 ? 3 : 2;
            // Only v124 uses a per-game counter table for the classic skills.
            const numbers = this.skillNumbers = D.skillNumbersForVersion(rulesVersion);
            this.sniperLimit = numbers?.狙擊.game ?? (skillVersion >= 42 ? 2 : 3);
            if (numbers) {
                this.heroDrawCount = numbers.英雄.self;
                this.heroOtherDrawCount = numbers.英雄.other;
                this.refillDrawCount = numbers.棄卒保帥.other;
                this.refillBonusCount = numbers.棄卒保帥.self;
                this.collusionLimit = numbers.合謀.turn;
                this.sleightTheftCount = numbers.妙手.cards;
                this.interrogationTheftCount = numbers.拷問.cards;
                this.quickTheftLimit = numbers.速譯.turn;
                this.dispatchLimit = numbers.調度.turn;
                this.perfumeDraws = { ...this.perfumeDraws, interference: numbers.攻守兼備.draws };
            }
            // Only v140–144 let 英雄 name its owner for both draws.
            this.heroBonusDrawCount = rulesVersion >= 140 || skillVersion >= 123 ? this.heroDrawCount : 0;
            if (rulesVersion >= 140 && rulesVersion < 145) this.heroDrawCount += this.heroOtherDrawCount;
            this.rng = this.seed || 1;
            let dealtRoles;
            if (rulesVersion >= 15) {
                const bots = seats.flatMap((s, i) => s.ai ? [i] : []);
                if (bots.length < 2) throw Error('八人風聲至少須保留兩個 BOT 座位');
                const independents = this.shuffle(bots).slice(0, 2);
                const teams = this.shuffle(D.sixSeatRoles.slice());
                dealtRoles = seats.map((_, i) => independents.includes(i) ? '打醬油' : teams.pop());
            } else dealtRoles = this.shuffle(roles.slice());
            this.players = seats.map((s, i) => ({
                i,
                name: s.name,
                ai: !!s.ai,
                ...(rulesVersion >= 50 && !s.ai ? { showAllFactions: true } : {}),
                role: dealtRoles[i],
                camp: camps[dealtRoles[i]],
                hero: null,
                female: false,
                concealed: false,
                hand: [],
                intel: [],
                ...(rulesVersion >= 9 ? { probeResults: new Map(), probeEvents: new Map() } : {}),
                kills: [],
                usedQizu: false,
                usedOnce: {},
                usedTurn: {},
                alive: true
            }));
            this.publicClues = seats.map(() => ({
                confirmed: null,
                excluded: new Set(),
                ...(rulesVersion >= 21 ? { sniperColors: new Set() } : {}),
                roleEvidence: Object.fromEntries(this.factions.map((r) => [r, 0])),
                hostile: new Array(seats.length).fill(0),
                helpful: new Array(seats.length).fill(0),
                sentColorTo: seats.map(() => ({ 紅: 0, 藍: 0 }))
            }));
            if (rulesVersion >= 25) {
                this.policyLogs = seats.map(() => [0, 0, 0]);
                if (rulesVersion >= 47) {
                    this.nonCollectionLogs = seats.map(() => [0, 0, 0]);
                    this.directedIntel = new Map();
                }
                this.observedProbes = seats.map(() => new Map());
                if (rulesVersion >= 39) this.receivedProbes = seats.map(() => new Map());
                this.probedBehavior = seats.map(() => new Map());
                this.policyRevision = 0;
            }
            this._inferCacheKey = '';
            this._inferCache = new Map();
            this.pile = this.shuffle(deck.map((c) => c.id));
            this.discard = [];
            this.events = [];
            this.actions = [];
            this.serial = 0;
            this.sequence = 0;
            this.currentUseId = null;
            this.phase = '選將';
            this.turn = rulesVersion >= 19 ? Math.floor(this.random() * seats.length) : 0;
            this.turnNo = 0;
            this.roundNo = 0;
            this.transit = null;
            this.lockedSeats = new Set();
            this.luredSeats = new Set();
            this.winner = null;
            this.pendingDeathSkills = 0;
            this.winReason = '';
            this.prompt = null;
            this.draftSeat = this.nextHuman();
            if (rulesVersion >= 115) {
                this.difficulty = 50;
                this.soloSeat = seats.filter(s => !s.ai).length === 1 ? this.draftSeat : -1;
            }
            this.seatReports = new Map();
            this.publicSeatHistory = rulesVersion >= 7 ? seats.map(() => []) : null;
            if (rulesVersion >= 3) {
                for (const p of this.players) {
                    if (!p.ai) this.seatReports.set(p.i, { predictions: [], intel: [] });
                }
                this.recordSeatReports(0);
            }
            if (this.draftSeat < 0) this.launch();
        }

        cardSummary(id) {
            return cardSummary(id, this.cards);
        }

        blackIntelLabel(owner, id) {
            const blacks = owner.intel.filter(cid => this.cards[cid].color === '黑');
            const card = this.cards[id];
            const position = blacks.indexOf(id);
            if (position < 0) return this.cardSummary(id);
            return '第 ' + (position + 1) + ' 張黑情報【' + (card.advanced || card.probeTitle || card.name) + '】（' + (card.placedBy || card.delivery) + '，共 ' + blacks.length + ' 張）';
        }

        cardEffectChoice(key, legacyLabel, score, detail, effect) {
            if (this.rulesVersion < 7) return choice(key, legacyLabel, score, detail);
            const card = this.cards[detail.card];
            return choice(key, '【' + card.name + '】' + effect, score, { ...detail, effect });
        }

        random() {
            this.rng = nextRandomState(this.rng);
            return this.rng / 4294967296;
        }

        shuffle(xs, random = () => this.random()) {
            for (let i = xs.length - 1; i > 0; i--) {
                const j = Math.floor(random() * (i + 1));
                [xs[i], xs[j]] = [xs[j], xs[i]];
            }
            return xs;
        }

        nextHuman() {
            return this.players.findIndex((p) => !p.ai && !p.hero);
        }

        available(seat = this.players[this.draftSeat]) {
            return {
                heroes: Object.values(this.heroes).filter(hero => (!seat || D.canDraftHero(hero, seat, this.rulesVersion)) &&
                    !this.players.some(p => p.hero === hero.name)).map(hero => hero.name)
            };
        }

        assignHero(p, hero) {
            if (this.rulesVersion >= 45 && (p.hero || !D.canDraftHero(this.heroes[hero], p, this.rulesVersion) ||
                this.players.some(q => q.hero === hero))) return false;
            this.setActiveHero(p, hero);
            return true;
        }

        setActiveHero(p, hero) {
            const h = this.heroes[hero];
            p.hero = hero;
            if (hero === '千面人') p.originalHero = hero;
            p.female = h.female;
            p.concealed = !!h.stealth;
            if (this.skillNumbers) p.skillUses = {};
            if (this.rulesVersion >= 18 && hero === '閃靈') p.sniperUsesLeft = this.sniperLimit;
            if (this.rulesVersion >= 45 && this.rulesVersion < 98 && hero === '黑玫瑰') p.roseUsesLeft = this.rulesVersion >= 59 ? 3 : 2;
            if (this.skillVersion === 123 && hero === '黑玫瑰') p.roseEnergy = 0;
            if (this.rulesVersion >= 78 && hero === '致命香水') p.perfumeInterferences = 0;
        }

        factionBotRoster(shuffled, vacancies) {
            const model = D.draftBalanceForVersion(this.rulesVersion);
            if (!model || !vacancies.length) return shuffled;
            const fixedLineups = campRoles.map(role => this.players.filter(p => p.role === role && p.hero).map(p => p.hero));
            const seatTeams = vacancies.map(p => campRoles.indexOf(p.role));
            // Without a measured opening, aim for a signed difference in lineup ratings.
            const targetGap = this.soloSeat >= 0 ?
                (this.difficulty - 50) * (this.players[this.soloSeat].role === campRoles[0] ? 1 : -1) : 0;
            const sampleSize = targetGap ? model.candidates * 4 : model.candidates;
            // Fork the game seed with a draft-specific tag. Only the final heroes are retained.
            let state = this.rng ^ 0x64726166; // "draf"
            const random = () => {
                state = nextRandomState(state);
                return state / 4294967296;
            };
            const candidates = new Map();
            const addRoster = roster => {
                const key = JSON.stringify(roster);
                if (candidates.has(key)) return;
                const lineups = fixedLineups.map(team => team.slice());
                roster.forEach((hero, slot) => lineups[seatTeams[slot]].push(hero));
                // Never add a BOT to form this pair. Keep two humans' own picks.
                if (D.splitsMaRose(this.rulesVersion) && lineups.some((team, i) => D.maRoseTeam(team) && !D.maRoseTeam(fixedLineups[i]))) return;
                candidates.set(key, { roster, score: factionDraftScore(lineups[0], lineups[1], model, targetGap) });
            };
            for (let i = 0; i < sampleSize; i++) {
                const pool = i === 0 ? shuffled : this.shuffle(shuffled.slice(), random);
                addRoster(pool.slice(0, vacancies.length));
            }
            if (this.rulesVersion >= 45) {
                // Fill the shortlist after duplicate or disallowed lineups were skipped.
                for (let i = 1; i < shuffled.length && candidates.size < sampleSize; i++) {
                    addRoster(vacancies.map((_, slot) => shuffled[(i + slot) % shuffled.length]));
                }
            }
            const ranked = [...candidates.values()].sort((a, b) => a.score - b.score);
            const shortlistSize = targetGap ? 2 : this.rulesVersion >= 45 ? model.finalists : Math.max(2, Math.ceil(ranked.length * model.finalists / model.candidates));
            return ranked[Math.floor(random() * Math.min(ranked.length, shortlistSize))].roster;
        }

        pickOpening(pool = openingPool(this.rulesVersion)) {
            if (this.rulesVersion >= 65) {
                const status = poolStatus(pool, this.rulesVersion);
                if (status !== 'ready') {
                    this.openingStatus = status;
                    return null;
                }
            }
            if (pool?.rulesVersion !== this.rulesVersion) return null;
            const humans = this.players.filter(p => !p.ai);
            const size = this.players.length;
            // Only approximate a multiplayer deal with heroes represented in the BOT simulations.
            const allowChange = this.rulesVersion >= 65 && humans.length >= 2 && humans.every(p =>
                D.canDraftHero(this.heroes[p.hero], { ai: true, role: p.role }, this.rulesVersion));
            const strength = allowChange && D.draftBalanceForVersion(this.rulesVersion).strength;
            const target = this.soloSeat >= 0 ? this.difficulty : 50;
            const band = 50 + Math.abs(target - 50);
            const matches = [];
            let bestChange = Infinity;
            for (const row of pool.openings) {
                if (this.rulesVersion >= 115 && openingBand(row) !== band) continue;
                if (D.splitsMaRose(this.rulesVersion) && D.hasMaRosePair(row)) continue;
                for (let shift = 0; shift < size; shift++) {
                    // Source seat j moves to (j + shift) % size, including the first seat.
                    const source = i => (i + size - shift) % size;
                    // A color swap preserves the lineup's advantage. Match the hero's
                    // original side before rotating seats and relabeling the camps.
                    if (target !== 50) {
                        const red = row.roles[source(this.soloSeat)] === campRoles[0];
                        const stronger = red === (row.redWins > blueWins(row));
                        if (stronger !== (target > 50)) continue;
                    }
                    const different = humans.filter(p => row.heroes[source(p.i)] !== p.hero);
                    if (different.length && (!allowChange || different.length > 1 || bestChange < 0)) continue;
                    let heroes = row.heroes;
                    let change = -1; // Exact matches always outrank substitutions, even for equally rated heroes.
                    if (different.length) {
                        const [p] = different;
                        if (heroes.includes(p.hero)) continue;
                        const index = source(p.i);
                        change = Math.abs(strength[heroes[index]] - strength[p.hero]);
                        if (change > bestChange) continue;
                        heroes = heroes.slice();
                        heroes[index] = p.hero;
                        if (D.splitsMaRose(this.rulesVersion) && D.hasMaRosePair({ roles: row.roles, heroes })) continue;
                    }
                    for (const swap of [false, true]) {
                        if (!humans.every(p => openingRole(row.roles[source(p.i)], swap) === p.role)) continue;
                        if (change < bestChange) {
                            matches.length = 0;
                            bestChange = change;
                        }
                        matches.push({ row, heroes, shift, swap });
                    }
                }
            }
            if (!matches.length) return null;
            if (bestChange >= 0) this.openingStatus = 'adapted';
            const { row, heroes, shift, swap } = matches[Math.floor(this.random() * matches.length)];
            const rotate = list => this.players.map(p => list[(p.i + size - shift) % size]);
            return {
                roles: rotate(row.roles).map(role => openingRole(role, swap)),
                heroes: rotate(heroes),
                firstSeat: (row.firstSeat + shift) % size
            };
        }

        dealBotHeroes() {
            const botHeroes = this.available({ ai: true, role: campRoles[0] }).heroes;
            if (this.rulesVersion >= 15) {
                const eligible = this.shuffle(this.available({ ai: true, role: '打醬油' }).heroes);
                for (const p of this.players.filter(q => q.role === soyRole && !q.hero)) {
                    const hero = eligible.pop();
                    this.assignHero(p, hero);
                    botHeroes.splice(botHeroes.indexOf(hero), 1);
                }
            }
            const vacancies = this.players.filter(p => !p.hero);
            const roster = this.factionBotRoster(this.shuffle(botHeroes).reverse(), vacancies);
            vacancies.forEach((p, i) => this.assignHero(p, roster[i]));
        }

        launch() {
            if (this.rulesVersion >= 64) {
                if (this.opening === undefined) this.opening = this.pickOpening();
                else if (this.opening) this.random(); // Replay consumes the same single selection draw.
            }
            if (this.opening) {
                const { roles, heroes, firstSeat } = this.opening;
                for (const p of this.players) {
                    if (!p.ai) continue;
                    p.role = roles[p.i];
                    p.camp = camps[p.role];
                    if (!this.assignHero(p, heroes[p.i])) throw Error('無效的開局角色');
                }
                this.turn = firstSeat;
            } else this.dealBotHeroes();
            const setup = this.rulesVersion >= 54 ? '八人暗身分就位（三紅、三藍、兩名打醬油）。' + (this.soyTeam ? D.soyTeamRule :
                this.rulesVersion >= 123 ? D.soySharedMissionRule : D.soyMissionRule) + '由 ' + (this.turn + 1) + ' 號先行' :
                this.rulesVersion >= 15 ? '八人暗身分就位（三紅、三藍、兩名打醬油）。打醬油不屬於紅藍兩方，彼此不相認，不會獲勝，只阻止兩方集滿三張。由 ' + (this.turn + 1) + ' 號先行' :
                this.rulesVersion < 3 ? '五人暗身分就位（兩紅、兩藍、一醬油）' : '六人暗身分就位（三紅、三藍）';
            if (this.rulesVersion >= 65) this.openingStatus ??= this.opening ? 'pool' : 'unmatched';
            const notice = this.rulesVersion >= 65 ? openingDescription(this.openingStatus, this.difficulty) + '。' : '';
            this.event('deal', this.players[this.turn], notice + setup + '，每人配發 3 張起始手牌');
            for (const p of this.players) this.draw(p, 3, true);
            this.driver = this.run();
            this.resume();
        }

        get botContestPending() {
            return this.rulesVersion >= 87 && this.phase === '爭奪' && !!this.prompt && this.players[this.prompt.seat].ai;
        }

        move(seat, m) {
            if (!m || typeof m !== 'object' || this.winner) return false;
            if (this.phase === '選將' && !this.driver) {
                if (seat !== this.draftSeat || this.players[seat]?.ai) return false;
                if (this.rulesVersion >= 118 && 'showSoyFaction' in m) {
                    if (typeof m.showSoyFaction !== 'boolean' || m.showAllFactions != null ||
                        m.difficulty != null || m.hero != null) return false;
                    this.players[seat].showSoyFaction = m.showSoyFaction;
                    if (m.showSoyFaction) this.players[seat].showAllFactions = false;
                    this.actions.push({ seat, showSoyFaction: m.showSoyFaction });
                    return true;
                }
                if (this.rulesVersion >= 115 && 'difficulty' in m) {
                    if (seat !== this.soloSeat || m.hero != null || m.showAllFactions != null ||
                        !openingDifficulties.some(d => d.rate === m.difficulty)) return false;
                    this.difficulty = m.difficulty;
                    this.actions.push({ seat, difficulty: this.difficulty });
                    return true;
                }
                if (this.rulesVersion >= 35 && typeof m.showAllFactions === 'boolean' && m.hero == null) {
                    this.players[seat].showAllFactions = m.showAllFactions;
                    if (this.rulesVersion >= 118 && m.showAllFactions) this.players[seat].showSoyFaction = false;
                    this.actions.push({ seat, showAllFactions: m.showAllFactions });
                    return true;
                }
                if (!this.available(this.players[seat]).heroes.includes(m.hero) || !this.assignHero(this.players[seat], m.hero)) return false;
                this.actions.push({ seat, hero: m.hero });
                this.serial++;
                this.draftSeat = this.nextHuman();
                if (this.draftSeat < 0) this.launch();
                return true;
            }
            if (!this.prompt || seat !== this.prompt.seat) return false;
            if (!this.prompt.options.some((o) => o.key === m.key)) return false;
            this.actions.push({ seat, key: m.key });
            // Keep passes in the private replay, out of decision IDs and BOT tie breaks.
            if (m.key !== 'pass' || !this.botContestPending) this.serial++;
            this.resume(m.key);
            return true;
        }

        resume(key) {
            this.prompt = null;
            const step = this.driver.next(key);
            if (!step.done && !this.winner) this.prompt = step.value;
        }

        tieHash(extra = 0) {
            let h =
                (this.seed ^
                    Math.imul(this.serial + 1, 0x9e3779b1) ^
                    Math.imul((this.prompt?.seat ?? 0) + 1, 0x85ebca6b) ^
                    Math.imul(extra + 1, 0xc2b2ae35)) >>>
                0;
            h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
            h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0;
            return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
        }

        bot() {
            const opts = this.prompt.options;
            let bestScore = -Infinity;
            for (const o of opts) {
                if (o.score > bestScore) bestScore = o.score;
            }
            let pick = opts[0];
            let bestKey = -Infinity;
            for (let i = 0; i < opts.length; i++) {
                const o = opts[i];
                if (o.score >= bestScore - 0.15) {
                    const k = o.score + this.tieHash(i) * 0.2;
                    if (k > bestKey) {
                        bestKey = k;
                        pick = o;
                    }
                }
            }
            if (this.rulesVersion >= 9 && pick.mode === 'send' && !this.isBlocker(this.players[this.prompt.seat]) &&
                (this.rulesVersion < 11 || !this.rivalCollectors(this.players[this.prompt.seat]).length)) {
                // Sample once per color. Extra copies or a second way to send the same
                // card must not give that color extra chances. A large tactical lead stands.
                const variations = colors.map((_, i) => (this.rulesVersion >= 131 ? 2 : 16) * this.tieHash(100 + i));
                let bestSend = -Infinity;
                for (const [i, o] of opts.entries()) {
                    if (o.mode !== 'send') continue;
                    if (this.rulesVersion >= 10 && o.score < bestScore - 8) continue;
                    const color = this.sendFace(this.players[this.prompt.seat], o.card, o.skill).color;
                    const value = o.score + variations[colors.indexOf(color)] + 0.2 * this.tieHash(i);
                    if (value > bestSend) {
                        bestSend = value;
                        pick = o;
                    }
                }
            }
            if (this.rulesVersion >= 86 && this.prompt.harmfulTarget) pick = this.skillTargetWithMargin(pick);
            return { key: pick.key };
        }

        skillTargetWithMargin(pick, maxRatio = 1.02) {
            const { seat, options, harmfulTarget, blackAttack } = this.prompt;
            const actor = this.players[seat], target = this.players[pick.target];
            if (!actor.ai || !target?.alive || target.ai || !Number.isFinite(pick.score)) return pick;
            // Keep a potential winning stop or a third black, even on a tie.
            if (this.rivalFinishChance(actor, target) > 0 || (blackAttack && this.intelCount(target, '黑') >= 2)) return pick;

            // Compare distinct seats using the skill's own scores, before tie noise.
            // Break equal alternatives by the existing seed, never by seat order.
            let second, tie = -Infinity;
            for (const [i, option] of options.entries()) {
                if (option.target === pick.target || option.target === seat || !this.players[option.target]?.alive ||
                    !Number.isFinite(option.score)) continue;
                if (!second || option.score > second.score || (option.score === second.score && this.tieHash(i) > tie)) {
                    second = option;
                    tie = this.tieHash(i);
                }
            }
            if (!second) return pick;
            // The tie-break can pick the slightly lower score. Always measure the
            // lead relative to the runner-up. Only exact ties qualify at or below zero.
            const high = Math.max(pick.score, second.score), low = Math.min(pick.score, second.score);
            if (low !== high && (low <= 0 || high / low >= maxRatio)) return pick;
            // Use the same confidence as 鬼手 for an opposing seat. Never look at hidden roles.
            const alternative = this.players[second.target];
            if (this.blackOpponentChance(actor.role, this.roleProbs(actor)[alternative.i]) < 0.65) return pick;
            // Mixed-use skills must stay attacks on both seats, e.g. 狙擊 must not switch a rescue.
            if (harmfulTarget !== true && (!harmfulTarget(target, pick.score) || !harmfulTarget(alternative, second.score))) return pick;
            return second;
        }

        *ask(p, text, options, { onDeath = false, ...extra } = {}) {
            if ((!p?.alive && !onDeath) || this.winner || !options.length) return null;
            return yield { seat: p.i, text, options, ...extra };
        }

        event(kind, p, text, detail = {}) {
            // Only a publicly used skill constrains the deal. A normal direct address or probe is still unrestricted.
            const targetedSkill = kind === 'transmit' && detail.interceptOnly ? '密令' :
                kind === 'skill' || kind === 'burn' ? detail.skill : null;
            if (targetedSkill && detail.targets && this.restrictsIndependentSkill(targetedSkill))
                this.recordSkillTargets(p, detail.targets);
            // In v27 the activation itself spent the round, including on a lethal receipt.
            if (this.rulesVersion === 27 && kind === 'skill' && blackReceiptSkills.has(detail.skill))
                p.usedRoundSkill = detail.skill;
            if (this.rulesVersion >= 25 && p?.ai && kind === 'card') {
                if (detail.as === '燒毀' && detail.target != null) this.observeSupport(p, this.players[detail.target], '燒毀');
                if (this.transit && !detail.counterLure && changesRecipient(detail.as)) this.observeTransitMove(p, detail.as);
            }
            const id = ++this.sequence;
            if (kind === 'card' || kind === 'transmit') this.currentUseId = id;
            const intelUpdate = transitEvents.has(kind) || !!detail.lureContest || (kind === 'skill' && detail.skill === '速譯') ||
                (this.transit && (kind === 'burn' || detail.nextRecipient != null || detail.skill === '復寫' || detail.skill === '易容'));
            if (this.rulesVersion >= 7 && kind === 'transmit' && this.transit) {
                const tr = this.transit;
                const color = this.transitColor(tr, null);
                if (color) {
                    const holder = this.players[tr.holder];
                    text += '。若收下' + intelNature(color) + '，' + intelCountChange(holder.hero, this.receiptCount(holder, color, null)) + '。';
                }
            } else if (detail.placing) {
                const holder = this.players[detail.target], color = this.cards[detail.card].color;
                text = text.replace(/[。！]$/u, '') + '。' + (this.cards[detail.card].advanced ? '' : intelNature(color) + '，') +
                    intelCountChange(holder.hero, this.receiptCount(holder, color, null, false, detail.card)) + '。';
            }
            this.events.push({
                id,
                turnNo: this.turnNo,
                ...(this.roundNo ? { roundNo: this.roundNo } : {}),
                useId: this.currentUseId,
                kind,
                seat: p?.i ?? null,
                text,
                ...(this.rulesVersion >= 4 ? { phase: this.phase } : {}),
                ...(this.responseChain ? { responseOrder: this.responseOrder(), responsePhase: this.responseChain[0].phase } : {}),
                ...detail
            });
            this.recordSeatReports(id, kind, p, detail, intelUpdate);
            return id;
        }

        // A private mark conditions the same joint distribution used to display
        // this viewer's odds. Never send the real deal or another seat's reads.
        predictionFor(viewer, useCache) {
            const result = viewer.showSoyFaction && this.draftSeat < 0 ? policy.infer(this, viewer, useCache, false, true) :
                this.rulesVersion >= 71 && this.rulesVersion < 97 ?
                policy.infer(this, viewer, useCache, true) : this.inferRoles(viewer, useCache);
            const prediction = { probs: result.probs };
            if (this.rulesVersion >= 71 && !viewer.showAllFactions && this.phase !== '選將' && !this.winner) {
                prediction.deals = result.weighted.map(({ ranks, weight }) => [ranks.join(''), weight]);
            }
            return prediction;
        }

        recordSeatReports(id, kind, actor, detail, intelUpdate) {
            if (this.publicSeatHistory && this.seatReports.size) {
                // Room updates may cover several BOT actions. Seat counters must agree with the intel shown for this event.
                for (const p of this.players) {
                    const history = this.publicSeatHistory[p.i];
                    const prior = history.at(-1);
                    const role = this.winner || !p.alive ? p.role : this.publicClues[p.i].confirmed;
                    const lured = this.luredSeats.has(p.i);
                    const usedOnce = this.rulesVersion >= 12 ? Object.keys(p.usedOnce) : null;
                    const usedLove = this.turn === p.i && p.usedTurn.愛情 || undefined;
                    const usedLoveGift = this.turn === p.i && p.usedTurn.贈牌 || undefined;
                    const usedRose = this.turn === p.i && p.usedTurn.血染玫瑰 || undefined;
                    const usedTurnSkill = this.usedTurnSkill(p);
                    const collusionLeft = this.rulesVersion >= 88 && usedTurnSkill === '合謀' ? this.collusionLeft(p) : undefined;
                    const usedDisguise = p.originalHero && p.disguiseRound === this.roundNo || undefined;
                    const named = this.namedRefillSeats(p);
                    if (prior && prior.alive === p.alive && prior.role === role && prior.lured === lured &&
                        (prior.refilledSeats?.length || 0) === named.length &&
                        prior.inheritedQuickDecrypt === p.inheritedQuickDecrypt &&
                        (!p.originalHero || (prior.hero === p.hero && prior.usedDisguise === usedDisguise)) &&
                        prior.usedLove === usedLove && prior.usedLoveGift === usedLoveGift && prior.usedTurnSkill === usedTurnSkill && prior.collusionLeft === collusionLeft &&
                        prior.perfumeInterferences === p.perfumeInterferences &&
                        prior.usedRoundSkill === p.usedRoundSkill && prior.usedRoundBurn === p.usedRoundBurn && prior.roseBurnPending === p.roseBurnPending &&
                        (!usedOnce || Object.keys(prior.usedOnce).length === usedOnce.length) &&
                        prior.sniperUsesLeft === p.sniperUsesLeft && prior.roseUsesLeft === p.roseUsesLeft && prior.usedRose === usedRose &&
                        prior.roseEnergy === p.roseEnergy && prior.skillUses === p.skillUses &&
                        prior.concealed === p.concealed && prior.handCount === p.hand.length &&
                        prior.intel.length === p.intel.length && prior.intel.every((cid, i) => cid === p.intel[i])) continue;
                    if (this.rulesVersion >= 26 && prior?.id === id) history.pop();
                    history.push({ id, alive: p.alive, role, lured, concealed: p.concealed, handCount: p.hand.length, intel: p.intel.slice(),
                        ...(p.originalHero ? { hero: p.hero, female: p.female, usedDisguise } : {}),
                        ...(p.originalHero || p.inheritedQuickDecrypt ? { skills: this.playerSkills(p) } : {}),
                        ...(p.inheritedQuickDecrypt ? { inheritedQuickDecrypt: true } : {}),
                        ...(usedLove ? { usedLove } : {}),
                        ...(usedLoveGift ? { usedLoveGift } : {}),
                        ...(usedTurnSkill ? { usedTurnSkill } : {}),
                        ...(collusionLeft != null ? { collusionLeft } : {}),
                        ...(named.length ? { refilledSeats: named.slice() } : {}),
                        ...(p.perfumeInterferences != null ? { perfumeInterferences: p.perfumeInterferences } : {}),
                        ...(p.usedRoundSkill ? { usedRoundSkill: p.usedRoundSkill } : {}),
                        ...(p.usedRoundBurn ? { usedRoundBurn: p.usedRoundBurn } : {}),
                        ...(p.roseBurnPending ? { roseBurnPending: true } : {}),
                        ...(p.sniperUsesLeft != null ? { sniperUsesLeft: p.sniperUsesLeft } : {}),
                        ...(p.roseUsesLeft != null ? { roseUsesLeft: p.roseUsesLeft } : {}),
                        ...(p.roseEnergy != null ? { roseEnergy: p.roseEnergy } : {}),
                        ...(p.skillUses ? { skillUses: p.skillUses } : {}),
                        ...(usedRose ? { usedRose } : {}),
                        ...(usedOnce ? { usedOnce: { ...p.usedOnce } } : {}) });
                }
            }
            for (const [seat, report] of this.seatReports) {
                // An event can occur partway through an action. Observing it must not prime the BOT's decision cache.
                const next = this.predictionFor(this.players[seat], false);
                const previous = report.predictions.at(-1);
                if (!previous || next.probs.some((row, i) => this.factions.some((role) => row[role] !== previous.probs[i][role])) ||
                    next.deals?.length !== previous.deals?.length ||
                    next.deals?.some(([code, weight], i) => code !== previous.deals[i][0] || weight !== previous.deals[i][1])) {
                    if (report.predictions.at(-1)?.id === id) report.predictions.pop();
                    report.predictions.push({ id, ...next });
                }
                if (this.rulesVersion < 7) continue;
                if (intelUpdate) {
                    report.intel.push({ id, transit: this.transitView(seat, detail.nextRecipient, null, detail.as) });
                } else if (detail?.placing) {
                    report.intel.push({ id, transit: this.placementView(seat, actor.i, detail.target, detail.card) });
                } else if (kind === 'intel') {
                    report.intel.push({ id, transit: {
                        holder: actor.i, sender: detail.from, cardId: detail.card, delivery: detail.delivery, faceUp: true,
                        received: true, previousHolder: detail.previousHolder, previousColor: detail.previousColor,
                        count: this.receiptCount(actor, detail.color, seat, true, detail.card)
                    } });
                } else if ((kind === 'turn' || (kind === 'card' && !this.transit)) && report.intel.at(-1)?.transit) {
                    report.intel.push({ id, transit: null });
                }
            }
        }

        visibleTransitCard(tr, seat) {
            return tr.faceUp || tr.knownTo.includes(seat) ? this.cards[tr.cardId] : null;
        }

        transitColor(tr, seat) {
            return this.visibleTransitCard(tr, seat)?.color || tr.publicColor || null;
        }

        displaysFaction(viewer, target) {
            return viewer?.showAllFactions || (viewer?.showSoyFaction && target.role === soyRole);
        }

        receiptCount(holder, color, seat, received = false, cardId) {
            const forged = holder.hero === '偽造師';
            const express = holder.hero === '線報員' && color !== '黑';
            const viewer = this.players[seat];
            if (forged || express) {
                const probe = viewer?.probeResults?.get(holder.i);
                const known = seat === holder.i || this.displaysFaction(viewer, holder) ? holder.role : this.publicClues[holder.i].confirmed || probe?.role;
                const countsForSide = forged && known && this.advancesFaction(holder, known, color);
                const progress = express || countsForSide ? this.winningProgress(holder, known) :
                    color === '黑' ? this.wildCount(holder) : this.intelCount(holder, color);
                const before = progress - Number(received);
                const winning = campRoles.filter(role => (!known || role === known) && this.advancesFaction(holder, role, color) &&
                    this.winningProgress(holder, role) + Number(!received) >= this.victoryThreshold(holder));
                const consequence = !winning.length ? '' : known ? known + '獲勝' : winning.length === 2 ? '收件人所屬陣營獲勝' :
                    '若收件人是' + campColors[winning[0]] + '方，' + campColors[winning[0]] + '方獲勝';
                const label = express ? '真情報' : countsForSide ? '己方情報' : color === '黑' ? '轉色' : color;
                return { color: label, before, after: before + 1, consequence };
            }
            const before = this.intelCount(holder, color) - (received ? 1 : 0);
            const after = before + 1;
            let consequence = '';
            if (after === 3 && this.rulesVersion < 110 && this.cards[cardId]?.protectedIntel) {
                const cost = this.cards[cardId].sniperCost;
                consequence = cost && this.players.some(p => this.hasSkill(p, '狙擊') && p.sniperUsesLeft >= cost) ?
                    '可消耗 ' + cost + ' 次【狙擊】燒毀這張黑情報，否則陣亡' : '直接陣亡';
            } else if (after === 3 && color === '黑' && this.rulesVersion >= 43) {
                const cost = this.cards[cardId]?.sniperCost || 1;
                // Preview public costs only. Testing the sniper's private eligibility here would disclose her role or probe.
                const canRescue = this.players.some(p => this.hasSkill(p, '狙擊') && p.sniperUsesLeft > 0 && this.answersReceipt(p, holder) &&
                    (p.sniperUsesLeft >= cost || (this.rulesVersion >= 114 ?
                        holder.intel.some(id => this.cards[id].color === '黑' && p.sniperUsesLeft >= (this.cards[id].sniperCost || 1)) :
                        this.burnableIntel(holder, '黑', '狙擊', p).length)));
                consequence = !canRescue ? '陣亡' : this.rulesVersion >= 114 ?
                    '符合目標限制時可用【狙擊】移除黑情報，結算後仍有三黑即陣亡' :
                    '可用【狙擊】移除黑情報，結算後仍有三黑即陣亡';
            } else if (after === 3 && color === '黑') {
                const canRescue = holder.female && this.alivePlayers().some((p) => this.hasSkill(p, '救美') && !p.usedOnce.救美);
                if (this.rulesVersion >= 8) consequence = canRescue ? '瀕死，可用【救美】或【燒毀】求援' : '瀕死，可用【燒毀】求援';
                else consequence = canRescue ? '瀕臨陣亡，可用【救美】救援' : '陣亡';
            } else if (after === 3) {
                const probe = viewer?.probeResults?.get(holder.i);
                const role = holder.i === seat || this.displaysFaction(viewer, holder) ? holder.role :
                    this.publicClues[holder.i].confirmed || probe?.role;
                const camp = campRoles[colors.indexOf(color)];
                const excluded = this.rulesVersion >= 15 && (probe?.excluded?.includes(camp) || this.publicClues[holder.i].excluded.has(camp));
                if (!role && !excluded) consequence = '若收件人是' + color + '方，' + color + '方獲勝';
                else if (campColors[role] === color) consequence = color + '方獲勝';
            }
            return { color, before, after, consequence };
        }

        placementView(seat, sender, holder, cardId) {
            return { sender, holder, cardId, placing: true, faceUp: true,
                count: this.receiptCount(this.players[holder], this.cards[cardId].color, seat, false, cardId) };
        }

        // Build both live decisions and playback frames from what this seat knows at this moment.
        transitView(seat, nextRecipient = this.transit?.nextRecipient, replacement = null, action = '') {
            const tr = this.transit;
            if (!tr) return null;
            const moved = nextRecipient != null && nextRecipient !== tr.holder;
            const holder = this.players[moved ? nextRecipient : tr.holder];
            const forced = moved ? holder.i === tr.sender || action === '截獲' : tr.forced;
            const awaiting = moved ? forced : this.phase === '爭奪' || this.responseChain?.[0]?.label === '收件';
            const canReject = this.rulesVersion >= 7 && !awaiting && !forced && holder.i !== tr.sender && (moved || this.phase === '傳遞');
            const faceUp = replacement == null && tr.faceUp;
            const publicColor = replacement == null && tr.publicColor;
            const cardId = replacement ?? this.visibleTransitCard(tr, seat)?.id ?? null;
            const color = this.cards[cardId]?.color || publicColor;
            const previousHolder = moved ? tr.holder : replacement == null ? tr.previousHolder : undefined;
            const dir = action === '退回' ? -tr.dir : tr.dir;
            return {
                sender: tr.sender, holder: holder.i, dir, delivery: tr.delivery, faceUp, forced,
                intercepted: moved ? action === '截獲' : tr.intercepted, cardId,
                ...(tr.interceptOnly ? { interceptOnly: true } : {}),
                ...(!moved && tr.lureContest ? { lureContest: tr.lureContest } : {}),
                ...(tr.protectedFromSwap ? { protectedFromSwap: true } : {}),
                ...(publicColor ? { publicColor } : {}),
                ...(canReject ? { nextOnReject: this.routeAfter(this.players[tr.sender], holder, tr.delivery, dir, action === '退回' ? undefined : tr.visited)[0].i } : {}),
                ...(awaiting ? { awaitingReceipt: true } : {}),
                ...(tr.swappedBy != null ? { swappedBy: tr.swappedBy } : {}),
                ...(previousHolder != null ? { previousHolder } : {}),
                ...(replacement != null ? { previousColor: this.transitColor(tr, seat) } :
                    !moved && tr.previousColor ? { previousColor: tr.previousColor } : {}),
                ...(this.rulesVersion >= 7 && color ? { count: this.receiptCount(holder, color, seat) } : {})
            };
        }

        heroCollectsColorAsBystander(hero, color) {
            if (color === '紅') {
                return ['老槍', '老鬼', '情報處長', '閃靈', '老金', '六姐', '致命香水'].includes(hero);
            }
            if (color === '藍') {
                return ['譯電員', '情報處長', '老鬼', '閃靈', '老金', '六姐', '致命香水'].includes(hero);
            }
            return false;
        }

        relationshipEvidence(viewer, assignments) {
            const pairs = [];
            if (assignments.length < 2) return pairs;
            const from = (actor, target) => {
                if (actor === viewer?.i || (this.rulesVersion >= 25 && this.players[actor].ai)) return 0;
                const clues = this.publicClues[actor];
                return clues.helpful[target] - clues.hostile[target];
            };
            for (let i = 0; i < this.players.length; i++) {
                for (let j = i + 1; j < this.players.length; j++) {
                    // Helping at 60% confidence is common. A burn (1.7) gives about
                    // 1.5:1 odds; repeated or reciprocal guesses share a 2:1 limit.
                    const logOdds = 0.25 * (from(i, j) + from(j, i));
                    if (!logOdds) continue;
                    // A relationship already determined by the rules cannot explain any other seat.
                    const relation = (roles) => this.rulesVersion >= 15 && !this.soyTeam && (roles[i] === soyRole || roles[j] === soyRole) ? 0 :
                        roles[i] === roles[j] ? 1 : -1;
                    const first = relation(assignments[0]);
                    if (assignments.some((roles) => relation(roles) !== first)) {
                        pairs.push({ i, j, logOdds: Math.max(-Math.LN2, Math.min(Math.LN2, logOdds)) });
                    }
                }
            }
            return pairs;
        }

        inferRoles(viewer, useCache = true) {
            if (this.rulesVersion >= 25) return policy.infer(this, viewer, useCache);
            const n = this.players.length;
            // A projected opponent has only public evidence. Only the real seat
            // carries its own probe results, including when building cached odds.
            const tr = this.transit;
            const inspected = tr && viewer && viewer === this.players[viewer.i] && tr.knownTo?.includes(viewer.i);
            const inspectedBlade = inspected && tr.blade && tr.swappedBy == null && viewer.i !== tr.sender;
            const inspectedSwap = inspected && this.rulesVersion >= 13 && tr.swappedBy != null && viewer.i !== tr.swappedBy &&
                tr.choiceEvidence?.target === tr.swappedBy;
            const perspective = viewer ? viewer.i + viewer.role + (viewer.probeResults?.size || inspectedBlade || inspectedSwap ? '/private' : '') : 'public';
            if (useCache) {
                const aliveMask = this.players.map((p) => (p.alive ? '1' : '0')).join('');
                const cacheKey = this.sequence + ':' + aliveMask + ':' + (this.winner || '');
                if (this._inferCacheKey !== cacheKey) {
                    this._inferCacheKey = cacheKey;
                    this._inferCache.clear();
                }
                if (this._inferCache.has(perspective)) return this._inferCache.get(perspective);
            }

            const basePool = { ...this.roleCounts };
            const fixed = new Array(n).fill(null);
            for (let i = 0; i < n; i++) {
                const q = this.players[i];
                if (i === viewer?.i) fixed[i] = viewer.role;
                else if (!q.alive || this.winner) fixed[i] = q.role;
                else if (inspectedBlade && i === tr.sender) fixed[i] = campRoles[colors.indexOf(this.cards[tr.cardId].color)];
                else fixed[i] = this.publicClues[i].confirmed || viewer?.probeResults?.get(i)?.role || null;
                if (fixed[i] && (this.rulesVersion >= 3 || basePool[fixed[i]] > 0)) basePool[fixed[i]]--;
            }

            const unknownSeats = [];
            for (let i = 0; i < n; i++) {
                if (!fixed[i]) unknownSeats.push(i);
            }

            const allAssignments = [];
            const strictAssignments = [];
            const cur = fixed.slice();
            // Independents play from the board. Giving them the roster of BOT seats would
            // identify each other immediately in a room with six humans.
            const knowsControllers = viewer?.role !== '打醬油';
            const dfs = (idx) => {
                if (idx === unknownSeats.length) {
                    const snap = cur.slice();
                    allAssignments.push(snap);
                    let ok = true;
                    for (const u of unknownSeats) {
                        if (this.publicClues[u]?.excluded.has(snap[u])) {
                            ok = false;
                            break;
                        }
                    }
                    if (ok) strictAssignments.push(snap);
                    return;
                }
                const seat = unknownSeats[idx];
                for (const r of this.factions) {
                    if (this.rulesVersion >= 15 && ((r === '打醬油' && ((knowsControllers && !this.players[seat].ai) || this.players[seat].hero === '刀鋒')) ||
                        viewer?.probeResults?.get(seat)?.excluded?.includes(r))) continue;
                    if (basePool[r] > 0) {
                        basePool[r]--;
                        cur[seat] = r;
                        dfs(idx + 1);
                        basePool[r]++;
                    }
                }
            };
            if (Object.values(basePool).every((count) => count >= 0)) dfs(0);

            const candidates = this.rulesVersion >= 3 || strictAssignments.length ? strictAssignments : allAssignments;
            const relationships = this.rulesVersion >= 13 ? this.relationshipEvidence(viewer, candidates) : null;
            // A faction BOT burns the opposing true color. A switch is a single strong behavioral clue.
            const mixedSniper = this.rulesVersion >= 21 && knowsControllers &&
                this.players.find((p) => p.ai && this.publicClues[p.i].sniperColors.size === 2);
            const weighted = [];
            let sumW = 0;

            for (const R of candidates) {
                let logW = mixedSniper && R[mixedSniper.i] === '打醬油' ? Math.log(32) : 0;
                for (let i = 0; i < n; i++) {
                    const ri = R[i];
                    const pi = this.players[i];
                    const cl = this.publicClues[i];
                    if (!cl) continue;
                    logW += cl.roleEvidence[ri];
                    if (this.rulesVersion >= 15 || (relationships && i === viewer?.i)) continue;

                    for (let j = 0; j < n; j++) {
                        if (i === j) continue;
                        const rj = R[j];
                        const pj = this.players[j];
                        if (!relationships) {
                            const host = cl.hostile[j], help = cl.helpful[j];
                            if (ri !== '打醬油' && ri === rj) logW += 1.6 * help - 1.4 * host;
                            else if (ri === '打醬油' && rj !== '打醬油' &&
                                ((pi.hero === '禮服蒙面人' && pj.female) || (pi.hero === '大美女' && !pj.female))) {
                                logW += 1.1 * help - 0.9 * host;
                            } else logW += 0.3 * host - 0.75 * help;
                        }
                        const sent = cl.sentColorTo?.[j];
                        if (sent) {
                            for (const col of ['紅', '藍']) {
                                const sc = sent[col] || 0;
                                if (!sc) continue;
                                if (ri !== '打醬油' && ri === rj && campColors[ri] === col) logW += 1.45 * sc;
                                else if (campColors[rj] === col && ri !== rj) logW -= 1.0 * sc;
                            }
                        }
                    }
                }
                if (relationships) {
                    let social = 0;
                    for (const { i, j, logOdds } of relationships) {
                        if (this.rulesVersion >= 15 && (R[i] === '打醬油' || R[j] === '打醬油')) continue;
                        social += (R[i] === R[j] ? 0.5 : -0.5) * logOdds;
                    }
                    // Different pairs can all be acting on the same mistaken read.
                    // Social actions alone can separate two whole-table assignments by at most 4:1.
                    logW += Math.max(-Math.LN2, Math.min(Math.LN2, social));
                }
                if (inspectedSwap) {
                    const role = this.factions.indexOf(R[tr.swappedBy]);
                    // In a self-swap the actor and the intended recipient have the same role.
                    logW += tr.choiceEvidence.byRole[this.factions.length * role + role][colors.indexOf(this.cards[tr.cardId].color)];
                }
                for (const { actor, target, weights } of this.intelChoiceEvidence.values()) {
                    // My own choice of whom to help or attack cannot tell me their secret role.
                    if (actor === viewer?.i || (fixed[actor] && fixed[target])) continue;
                    logW += weights[this.factions.length * this.factions.indexOf(R[actor]) + this.factions.indexOf(R[target])];
                }
                weighted.push({ roles: R, weight: logW });
            }

            const probs = Array.from({ length: n }, () => Object.fromEntries(this.factions.map((r) => [r, 0])));
            const peak = Math.max(...weighted.map((item) => item.weight));
            for (const item of weighted) {
                item.weight = Math.exp(item.weight - peak);
                sumW += item.weight;
            }
            if (sumW > 0) {
                for (const item of weighted) {
                    item.weight /= sumW;
                    for (let i = 0; i < n; i++) {
                        probs[i][item.roles[i]] += item.weight;
                    }
                }
            }
            const res = { probs, weighted };
            if (useCache) this._inferCache.set(perspective, res);
            return res;
        }

        roleProbs(viewer, useCache = true) {
            return this.inferRoles(viewer, useCache).probs;
        }

        jointProb(viewer, predicate) {
            const { weighted } = this.inferRoles(viewer);
            let s = 0;
            for (const item of weighted) {
                if (predicate(item.roles)) s += item.weight;
            }
            return s;
        }

        knownRoleOf(viewer, q) {
            if (!viewer || !q) return null;
            if (viewer.i === q.i || !q.alive || this.winner) return q.role;
            const clue = this.publicClues[q.i];
            if (clue?.confirmed) return clue.confirmed;
            const pr = this.rulesVersion >= 97 ? this.inferRoles(viewer).dealPrior[q.i] : this.roleProbs(viewer)[q.i];
            if (this.rulesVersion >= 7) {
                const possible = this.factions.filter((role) => pr[role] > 0);
                return possible.length === 1 ? possible[0] : null;
            }
            for (const r of this.factions) {
                if (pr[r] > 0.999) return r;
            }
            return null;
        }

        coWinSupport(p, q) {
            if (this.rulesVersion >= 15 || !p || !q || p.i === q.i || p.role !== '打醬油' || !q.alive) return 0;
            if (
                p.hero === '禮服蒙面人' &&
                q.female &&
                this.players.some((x) => x.i !== p.i && x.alive && x.female)
            ) {
                return 0.85;
            }
            if (
                p.hero === '大美女' &&
                !q.female &&
                this.intelCount(p, '黑') <= 1 &&
                this.players.some((x) => x.i !== p.i && x.alive && !x.female)
            ) {
                return 0.85;
            }
            return 0;
        }

        allyProb(p, q) {
            if (!p || !q) return 0;
            if (p.i === q.i) return 1;
            if (!this.soyTeam && p.role === soyRole) return this.coWinSupport(p, q);
            return this.roleProbs(p)[q.i][p.role] || 0;
        }

        ally(p, q) {
            if (!p || !q) return false;
            if (p.i === q.i) return true;
            return this.allyProb(p, q) >= 0.65;
        }

        ownColor(p) {
            if (!p) return null;
            if (this.rulesVersion >= 15) return campColors[p.role];
            if (campColors[p.role]) return campColors[p.role];
            if (p.role === '打醬油') {
                if (p.hero === '老槍') return '紅';
                if (p.hero === '譯電員') return '藍';
                if (p.hero === '情報處長') {
                    return this.intelCount(p, '藍') >= 2 ? '藍' : this.intelCount(p, '紅') > this.intelCount(p, '藍') ? '紅' : '藍';
                }
                if (p.hero === '致命香水') {
                    if (this.intelCount(p, '紅') === 0) return '紅';
                    if (this.intelCount(p, '藍') === 0) return '藍';
                    if (this.intelCount(p, '黑') === 0) return '黑';
                    return this.intelCount(p, '紅') <= this.intelCount(p, '藍') ? '紅' : '藍';
                }
                if (['閃靈', '老金', '老鬼', '六姐'].includes(p.hero)) {
                    return this.intelCount(p, '紅') <= this.intelCount(p, '藍') ? '紅' : '藍';
                }
            }
            return null;
        }

        // The colors that bring this seat's own collection closer to a win. Two heroes count more than their camp's.
        countsTowardWin(p, color) {
            return this.rulesVersion >= 124 && !!campColors[p.role] ? this.advancesFaction(p, p.role, color) : color === this.ownColor(p);
        }

        valuesMissionColor(p, color) {
            if (p.role !== soyRole || color === '黑') return false;
            if (this.soyTeam) return this.soyIntelGain(p, color) > 0;
            return this.pursuingMission(p) && this.independentReceiptValue(p, color, false) > 0;
        }

        suspectedOwnColor(viewer, q) {
            if (!q) return null;
            const pr = this.roleProbs(viewer)[q.i];
            if (this.soyTeam && pr[soyRole] >= 0.6) {
                const balance = this.soyIntelGain(q, '藍') - this.soyIntelGain(q, '紅');
                return balance > 0 ? '藍' : balance < 0 ? '紅' : null;
            }
            if (this.rulesVersion >= 15 && !pr.潛伏戰線 && !pr.軍情處) return null;
            if (pr.潛伏戰線 >= 0.6 && pr.潛伏戰線 > pr.軍情處) return '紅';
            if (pr.軍情處 >= 0.6 && pr.軍情處 > pr.潛伏戰線) return '藍';
            const red = this.intelCount(q, '紅'),
                blue = this.intelCount(q, '藍');
            if (red >= 1 && red > blue && pr.潛伏戰線 >= pr.軍情處) return '紅';
            if (blue >= 1 && blue > red && pr.軍情處 >= pr.潛伏戰線) return '藍';
            return null;
        }

        bystanderDangerScore(q) {
            if (this.rulesVersion >= 15) return 0;
            const r = this.intelCount(q, '紅'),
                u = this.intelCount(q, '藍'),
                b = this.intelCount(q, '黑'),
                tot = q.intel.length;
            const redDead = this.players.filter((x) => !x.alive && x.role === '潛伏戰線').length;
            const blueDead = this.players.filter((x) => !x.alive && x.role === '軍情處').length;
            const othersDead = this.players.filter((x) => !x.alive && x.i !== q.i).length;
            switch (q.hero) {
                case '老槍':
                    return r >= 2 ? 15 : r === 1 ? 5 : 1;
                case '譯電員':
                    return u >= 2 ? 15 : u === 1 ? 5 : 1;
                case '情報處長':
                    return u >= 2 || r + u >= 3 ? 15 : r + u === 2 ? 6 : 1;
                case '老鬼':
                    return r + u >= 3 ? 15 : b >= 2 && q.hand.length >= 3 ? 9 : r + u === 2 ? 5 : 1;
                case '閃靈':
                    return (redDead >= 1 && this.players.some((x) => x.alive && this.intelCount(x, '黑') >= 2)) ||
                        (r + u >= 3 && r >= 1 && u >= 1)
                        ? 14
                        : redDead >= 1 || r + u >= 2
                          ? 6
                          : 1;
                case '老金':
                    return q.usedQizu && r + u >= 1 ? 15 : q.usedQizu || (r + u >= 3 && r >= 1 && u >= 1) ? 10 : 2;
                case '六姐':
                    return tot >= 4 && b < 2 ? 16 : tot === 3 ? 7 : 2;
                case '致命香水':
                    return tot >= 3 && (r >= 1) + (u >= 1) + (b >= 1) >= 2 ? 15 : tot >= 2 ? 5 : 1;
                case '怪盜九九':
                    return q.hand.length >= 7 ? 16 : q.hand.length === 6 ? 10 : q.hand.length >= 5 ? 4 : 1;
                case '貝雷帽':
                    return q.hand.length >= 5 ? 11 : q.hand.length === 4 ? 5 : 1;
                case '黑玫瑰':
                    return othersDead >= 1 ? 9 : 2;
                case '小馬哥':
                case '刀鋒':
                    return redDead >= 1 || blueDead >= 1 ? 9 : 2;
                case '職業殺手':
                    return this.players.some((x) => x.alive && x.i !== q.i && this.intelCount(x, '黑') >= 2) ? 11 : 3;
                case '禮服蒙面人':
                    return this.players.some(
                        (x) => x.alive && x.i !== q.i && x.female && (this.intelCount(x, '紅') >= 2 || this.intelCount(x, '藍') >= 2)
                    )
                        ? 12
                        : 2;
                case '大美女':
                    return b <= 1 &&
                        this.players.some(
                            (x) => x.alive && x.i !== q.i && !x.female && (this.intelCount(x, '紅') >= 2 || this.intelCount(x, '藍') >= 2)
                        )
                        ? 12
                        : 2;
                default:
                    return r + u >= 3 ? 14 : 2;
            }
        }

        doesCampWinBeatViewer(viewer, winnerSeat, campRole) {
            if (viewer.role === campRole) return false;
            if (this.rulesVersion < 15 && viewer.role === '打醬油') {
                if (viewer.hero === '禮服蒙面人' && winnerSeat.female) return false;
                if (viewer.hero === '大美女' && !winnerSeat.female && this.intelCount(viewer, '黑') <= 1) return false;
            }
            return true;
        }

        playerWinDanger(viewer, q) {
            if (!q || !q.alive || q.i === viewer.i) return 0;
            if (this.rulesVersion >= 82 && this.isBlocker(viewer))
                return 16 * this.rivalFinishChance(viewer, q) + 2 * this.blockerProgress(q);
            if (this.isBlocker(viewer)) return 16 * this.blockerProgress(q);
            const courier = this.rulesVersion >= 35 && q.hero === '線報員';
            const r = courier ? this.winningProgress(q, '潛伏戰線') : this.intelCount(q, '紅');
            const u = courier ? r : this.intelCount(q, '藍');
            const pr = this.roleProbs(viewer)[q.i];
            let danger = 0;
            if (this.doesCampWinBeatViewer(viewer, q, '潛伏戰線')) {
                if (r >= 2) danger += pr.潛伏戰線 * 16;
                else if (r === 1) danger += pr.潛伏戰線 * 3.5;
            }
            if (this.doesCampWinBeatViewer(viewer, q, '軍情處')) {
                if (u >= 2) danger += pr.軍情處 * 16;
                else if (u === 1) danger += pr.軍情處 * 3.5;
            }
            if (pr.打醬油 > 0) {
                danger += pr.打醬油 * this.bystanderDangerScore(q);
            }
            if (this.rulesVersion >= 144 && this.finishingPlacement(this.players[q.i])) {
                const rival = campRoles.find(role => role !== viewer.role);
                danger = Math.max(danger, 16 * this.placementThreat(viewer, this.players[q.i], rival));
            }
            return danger;
        }

        ghostHandProgress(p, spentColor) {
            let red = 0, blue = 0;
            for (const id of p.hand || []) {
                const color = this.cards[id].color;
                if (color === '紅') red++;
                if (color === '藍') blue++;
            }
            // Deck rebuilds can put the same card ID in hand more than once.
            if (spentColor === '紅') red--;
            if (spentColor === '藍') blue--;
            return this.rulesVersion >= 84 ? mixedIntelProgress(red, blue) : Math.min(3, red);
        }

        bystanderIntelValue(p, color) {
            const r = this.intelCount(p, '紅'),
                u = this.intelCount(p, '藍'),
                b = this.intelCount(p, '黑'),
                tot = p.intel.length;
            if (color === '黑' && b >= 2) {
                if (p.hero === '老鬼' && this.ghostHandProgress(p) === 3) return 28;
                return -42;
            }
            if (D.usesMixedIntelMission(p.hero, this.rulesVersion)) {
                if (color === '黑') return -10;
                return color === '紅' ? mixedIntelValue(r, u) : mixedIntelValue(u, r);
            }
            const nr = r + (color === '紅' ? 1 : 0),
                nu = u + (color === '藍' ? 1 : 0),
                nb = b + (color === '黑' ? 1 : 0),
                ntot = tot + 1;
            switch (p.hero) {
                case '老槍':
                    if (nr >= 3) return 28;
                    return color === '紅' ? 14 + r * 4 : color === '黑' ? -10 : 2.5;
                case '譯電員':
                    if (nu >= 3) return 28;
                    return color === '藍' ? 14 + u * 4 : color === '黑' ? -10 : 2.5;
                case '情報處長':
                    if (nu >= 3 || nr + nu >= 4) return 28;
                    return color === '藍' ? 14 + u * 4 : color === '紅' ? 11.5 + (r + u) * 2.5 : -10;
                case '老鬼':
                    if (nr + nu >= 4) return 28;
                    return color !== '黑' ? 13 + (r + u) * 3 : -10;
                case '閃靈':
                    if (nr >= 2 && nu >= 2) return 28;
                    if (color === '紅') return r < 2 ? 13.5 + (u >= 1 ? 2 : 0) : 3.5;
                    if (color === '藍') return u < 2 ? 13.5 + (r >= 1 ? 2 : 0) : 3.5;
                    return -11;
                case '老金':
                    if ((p.usedQizu && nr + nu >= 2) || (nr >= 2 && nu >= 2)) return 28;
                    if (p.usedQizu) return color !== '黑' ? 16 : -11;
                    if (color === '紅') return r < 2 ? 13 + (u >= 1 ? 2 : 0) : 3.5;
                    if (color === '藍') return u < 2 ? 13 + (r >= 1 ? 2 : 0) : 3.5;
                    return -11;
                case '六姐':
                    if (nb < 3 && ntot >= 5) return 28;
                    return color !== '黑' ? 13 + tot * 2.5 : b === 0 ? 7 + tot * 1.8 : tot >= 3 ? 5 : -4;
                case '致命香水':
                    if (nb < 3 && nr >= 1 && nu >= 1 && nb >= 1 && ntot >= 4) return 28;
                    if (color === '黑') return b === 0 ? 14 : -15;
                    if (color === '紅') return r === 0 ? 14.5 : tot < 4 ? 10.5 : 3.5;
                    return u === 0 ? 14.5 : tot < 4 ? 10.5 : 3.5;
                case '大美女': {
                    const hasMale = this.players.some((x) => x.i !== p.i && x.alive && !x.female);
                    if (!hasMale) {
                        if (nr + nu >= 3) return 28;
                        return color !== '黑' ? 13 + (r + u) * 3 : -12;
                    }
                    return color === '黑' ? (b === 0 ? -9 : -24) : 3;
                }
                case '怪盜九九':
                    return color === '黑' ? (b === 0 ? 4.5 : -10) : 3;
                case '禮服蒙面人':
                    return color === '黑' ? (b === 0 ? 1.5 : -9) : 3;
                default:
                    return color === '黑' ? -10.5 : 3;
            }
        }

        selfIntelValue(p, color) {
            if (this.isBlocker(p)) return this.blockerIntelValue(p, p, color);
            if (p.role === soyRole) {
                if (this.rulesVersion < 54) return this.bystanderIntelValue(p, color);
                if (color !== '黑') return this.soyIntelGain(p, color);
            }
            const myCol = campColors[p.role];
            const b = this.intelCount(p, '黑');
            if (color === myCol) {
                const cnt = this.intelCount(p, myCol);
                if (cnt >= 2) return 28;
                return 13.5 + cnt * 4.5;
            }
            if (color === '黑') {
                if (b >= 2) return -40;
                const heroBonus = this.canUseReceiptSkill(p, '英雄') ? 4.5 : 0;
                return (b === 0 ? -8.5 : -15) + heroBonus;
            }
            return 0;
        }

        contestCardReserve(p) {
            // Price the last way to change the recipient at one ordinary friendly intel.
            // A policy observer knows the card just played and the number of other cards.
            const count = p.hand ? p.hand.filter(id => changesRecipient(this.cards[id].name)).length :
                1 + Math.max(0, p.publicHandSize - 1) * this.contestCardRate;
            return campProgressValue(true, 0) / Math.max(1, count);
        }

        isInterrogationCard(p, id) {
            const name = this.cards[id].name;
            return name === '試探' || (name === '退回' && this.canExchangeProbe(p));
        }

        lastInterrogationCard(p, id) {
            return this.rulesVersion >= 94 && this.hasSkill(p, '拷問') && this.isInterrogationCard(p, id) &&
                !p.hand.some(other => other !== id && this.isInterrogationCard(p, other));
        }

        handKeepValue(p, cardId, forAction = false) {
            const c = this.cards[cardId];
            let keep = 0;
            // A single card can be both a response and the next turn's winning placement.
            if (this.rulesVersion >= 131 && this.lastPlacementCard(p, cardId))
                keep += this.blackIntelHarm(2, 2);
            if (this.rulesVersion >= 37 && changesRecipient(c.name)) keep += this.contestCardReserve(p);
            if (this.rulesVersion >= 79 && !forAction && (changesRecipient(c.name) || c.name === '調包'))
                keep += this.defenseReserve(p, c.name, cardId);
            if (p.hero === '貝雷帽' && (this.rulesVersion < 15 ? p.role === soyRole : this.pursuingHeroMission(p))) {
                if (c.color !== '黑' && p.hand.filter(id => this.cards[id].color === c.color).length <= 2) keep += 4.2;
            }
            if (this.rulesVersion < 15 && p.role === '打醬油') {
                if (p.hero === '怪盜九九' && forAction) {
                    keep += p.hand.length >= 5 ? 3.6 : 1.8;
                } else if (p.hero === '老鬼' && c.color === '紅' && this.intelCount(p, '黑') >= 1) {
                    const rH = p.hand.filter((id) => this.cards[id].color === '紅').length;
                    if (rH <= 3) keep += 2.8;
                }
            }
            if (this.pursuingHeroMission(p) && p.hero === '老鬼' && c.color !== '黑' && this.intelCount(p, '黑') &&
                this.ghostHandProgress(p, c.color) < this.ghostHandProgress(p)) keep += 4;
            if (c.name === '識破' || c.name === '調包') {
                const cnt = p.hand.filter((id) => this.cards[id].name === c.name).length;
                keep += cnt <= 1 ? 2.2 : 1.0;
                if (this.rulesVersion >= 43 && c.name === '調包') {
                    if (this.rulesVersion >= 118 && p.role !== soyRole)
                        keep += c.color === this.ownColor(p) ? 12 : c.color === '黑' ? 9 : 0;
                    // A spare of another color cannot secure our own third intel.
                    keep += campProgressValue(true, 0) / Math.max(1, cnt);
                    if (this.oneFromWin(p, p.role, c.color)) {
                        const winningSwaps = p.hand.filter(id => this.cards[id].name === '調包' &&
                            this.oneFromWin(p, p.role, this.cards[id].color)).length;
                        keep += campProgressValue(true, 2) / Math.max(1, winningSwaps);
                    }
                }
            } else if (c.name === '燒毀') {
                keep += this.intelCount(p, '黑') >= 1 ? 2.0 : 0.8;
            } else if (c.name === '破譯') {
                keep += 1.0;
            } else if (c.name === '鎖定') {
                const cnt = p.hand.filter((id) => this.cards[id].name === '鎖定').length;
                keep += cnt <= 1 ? 0.9 : 0.3;
            } else if (c.name === '截獲') {
                keep += 0.8;
            } else if (c.name === '調虎離山' || c.name === '退回' || (c.name === '試探' && this.canExchangeProbe(p))) {
                keep += 0.4;
            }
            if (forAction) {
                const myCol = this.valuesMissionColor(p, c.color) || (c.color !== '黑' && this.countsTowardWin(p, c.color)) ? c.color : this.ownColor(p);
                if (myCol && myCol !== '黑' && c.color === myCol) {
                    const ownCnt = p.hand.filter((id) => this.cards[id].color === myCol).length;
                    keep += ownCnt <= 1 ? 2.1 : 0.7;
                }
            }
            if (this.rulesVersion >= 69 && this.rulesVersion < 118 && keep && p.hand?.length && this.phase !== '棄牌') {
                const space = this.handSpace(p);
                if (space < 4) {
                    const income = this.nextTurnIncome(p, this.alivePlayers());
                    const pressure = Math.max(0, 1 - space / income);
                    // Spending a spare can open a draw slot. Never discount the only
                    // answer of its kind or a card that can close the game.
                    const defense = ['調包', '截獲', '調虎離山', '燒毀', '破譯'].includes(c.name) &&
                        !p.hand.some(id => id !== cardId && this.cards[id].name === c.name &&
                            (c.name !== '調包' || this.cards[id].color === c.color));
                    if (pressure && !defense && !this.oneFromWin(p, p.role, c.color) && !this.winningDirect(p, c))
                        keep *= 1 - pressure * 0.6;
                }
            }
            if (!forAction && this.lastInterrogationCard(p, cardId)) keep += 6.5;
            return keep;
        }

        // Estimate whether a rival can take this particular card before our next turn.
        // The victim sees skills and hand sizes, not the thief's cards or choice of target.
        swapTheftRisk(p, rival, odds, probe, size) {
            const seats = this.orderFrom(this.turn);
            const until = p.i === this.turn ? seats.length : seats.indexOf(p);
            let safe = 1;
            for (const [i, q] of seats.entries()) {
                if (q === p) continue;
                const room = this.handSpace(q);
                let enemy = odds[q.i][rival];
                if (q === probe) {
                    if (this.rulesVersion < 80) {
                        // Only the unified probe establishes that the actor is not our ally.
                        const otherCamps = enemy + odds[q.i][soyRole];
                        if (otherCamps) enemy /= otherCamps;
                    }
                    if (this.interrogationReady(q, p)) {
                        safe *= 1 - enemy * Math.min(this.interrogationTheftCount, room, size) / size;
                        continue;
                    }
                }
                if (!enemy) continue;
                const futureTurn = i > 0 && i < until;
                let take = 0, triggerChance = 1, victims = 1;
                let needsIntel = false;
                if (this.hasSkill(q, '合謀') && (futureTurn ||
                    (this.rulesVersion >= 74 && q.i === this.turn && this.collusionLeft(q)))) {
                    // From v74 老槍 can wait for the send to free a slot, even at a full hand.
                    const afterDraw = futureTurn ? Math.max(0, room - 2) : room;
                    const canSend = futureTurn || this.phase === '佈局';
                    const limit = this.rulesVersion >= 88 ? (futureTurn ? this.collusionLimit : this.collusionLeft(q)) : 2;
                    take = Math.min(limit, afterDraw + Number(this.rulesVersion >= 74 && canSend));
                } else if (futureTurn && this.hasSkill(q, '妙手') && room && size >= this.theftMinimum('妙手')) {
                    take = this.sleightTheftCount;
                } else if (futureTurn && this.rulesVersion < 94 && this.hasSkill(q, '偷天') && room) {
                    needsIntel = !this.canStealHandInstead(q);
                    if (!needsIntel || (room >= 2 && this.transferableTrueIntel(p, q).length)) take = 1;
                } else if (futureTurn && this.hasSkill(q, '拷問')) {
                    const hand = Math.min(this.handLimit, q.hand.length + 2);
                    const rate = this.probeRate + (this.canExchangeProbe(q) ? this.returnRate : 0);
                    take = Math.min(this.interrogationTheftCount, this.handLimit - hand + 1);
                    triggerChance = 1 - (1 - rate) ** hand;
                } else if ((futureTurn || q === probe) && this.hasSkill(q, '陰謀')) {
                    take = 1;
                    // Dispatch frees one slot. With two slots, both cards can now come from us.
                    if (this.rulesVersion >= 99 && room > (futureTurn ? this.publicDrawCount(q) : 0)) {
                        if (this.rulesVersion >= 103 && size >= 2) take = 2;
                        else victims = 2;
                    }
                }
                // 速譯 and 陽謀 can also trigger out of turn. Allow one recipient per send.
                const exposure = triggerChance * Math.min(size, take) * (1 - this.contestCardRate) ** Math.max(0, i - 1);
                let reaction = 0;
                const quickTheft = this.hasNativeQuickDecrypt(q);
                if (room && ((quickTheft && size >= this.theftMinimum('速譯')) || this.hasSkill(q, '陽謀'))) {
                    const turns = until - Number(p.i === this.turn || !this.quickTheftsLeft(q));
                    const trigger = quickTheft ? 1 : this.blackRate;
                    reaction = 1 - (1 - trigger / seats.length) ** Math.max(0, turns);
                }
                if (!exposure && !reaction) continue;
                // Competing victims dilute the risk. A larger theft and a player
                // close to victory both attract more attention.
                const weight = (target, n) => Math.min(n, take || 1) *
                    (1 + Number(this.atMatchPoint(target, p.role)));
                const ours = weight(p, size);
                let total = ours;
                for (const other of seats) {
                    if (other === q || other === p || !other.hand.length ||
                        (needsIntel && !this.transferableTrueIntel(other, q).length)) continue;
                    total += (1 - odds[other.i][rival]) * weight(other, other.hand.length);
                }
                const share = ours / total;
                if (victims === 1) safe *= 1 - enemy * share * Math.min(1, (exposure + reaction) / size);
                else safe *= 1 - enemy * Math.min(1, (Math.min(1, share * victims) * exposure + share * reaction) / size);
            }
            return 1 - safe;
        }

        discardKeepValue(p, id, reserve = 0, { probe, draws = 0 } = {}) {
            const card = this.cards[id];
            if (this.lastInterrogationCard(p, id)) reserve += 6.5;
            if (this.rulesVersion < 73 || card.name !== '調包' || card.color === '黑' || p.role === soyRole ||
                this.advancesFaction(p, p.role, card.color)) return this.handKeepValue(p, id, true) + reserve;

            const rival = campRoles.find(role => role !== p.role);
            const odds = this.roleProbs(p);
            // If we keep it, 拷問 samples after the forced discard and 調香 refills the hand.
            const size = Math.max(1, Math.min(this.handLimit, p.hand.length - (probe ? 1 : 0) + draws));
            const risk = this.swapTheftRisk(p, rival, odds, probe, size);
            let worst = 0, total = 0, finish = 0, friendlyFinish = 0;
            for (const q of this.alivePlayers()) {
                const black = this.intelCount(q, '黑');
                const ally = this.rulesVersion < 80 && q === probe ? 0 : odds[q.i][p.role];
                const harm = this.blackIntelHarm(black, this.winningProgress(q, p.role));
                const danger = ally * harm * (1 - this.blackSupportCapacity(q, black));
                total += danger;
                worst = Math.max(worst, danger);
                if (this.oneFromWin(q, rival, card.color)) finish = Math.max(finish, odds[q.i][rival]);
                if (this.oneFromWin(q, p.role, card.color)) friendlyFinish = Math.max(friendlyFinish, ally);
            }
            // True swaps can all replace a black. Moving the recipient is a partial
            // substitute, but another black swap cannot save a two-black ally.
            let answers = 0;
            for (const other of p.hand) {
                if (other === id) continue;
                const c = this.cards[other];
                if (c.name === '調包' && c.color !== '黑') answers++;
                if (changesRecipient(c.name)) answers += 0.35;
            }
            // One swap can save one player. Give most weight to the most exposed ally.
            const defense = (1 + 0.12 * worst + 0.04 * total + (this.hasSkill(p, '攻守兼備') ? 2 : 0)) / (1 + answers);
            const gift = campProgressValue(true, 0) + finish * (campProgressValue(true, 2) - campProgressValue(true, 0));
            return (1 - risk) * (defense + friendlyFinish * campProgressValue(true, 2)) - risk * gift;
        }

        bystanderWouldWinWith(q, color) {
            if (this.rulesVersion >= 15) return false;
            const r = this.intelCount(q, '紅') + (color === '紅' ? 1 : 0);
            const u = this.intelCount(q, '藍') + (color === '藍' ? 1 : 0);
            const b = this.intelCount(q, '黑') + (color === '黑' ? 1 : 0);
            const tot = q.intel.length + 1;
            if (b >= 3) return false;
            switch (q.hero) {
                case '老槍':
                    return r >= 3;
                case '譯電員':
                    return u >= 3;
                case '情報處長':
                    return u >= 3 || r + u >= 4;
                case '老鬼':
                    return r + u >= 4;
                case '閃靈':
                    return r >= 2 && u >= 2;
                case '老金':
                    return (q.usedQizu && r + u >= 2) || (r >= 2 && u >= 2);
                case '六姐':
                    return tot >= 5;
                case '致命香水':
                    return r >= 1 && u >= 1 && b >= 1 && tot >= 4;
                default:
                    return false;
            }
        }

        likelyIndependent(viewer, target) {
            return this.rulesVersion >= 21 && this.rulesVersion < 54 && viewer.i !== target.i && this.roleProbs(viewer)[target.i].打醬油 >= 0.9;
        }

        // Red and blue gain no progress toward victory by eliminating a soy seat.
        // Keep soy's probability mass unassigned so an uncertain target is worth less.
        blackScoringRoles(role) {
            return this.rulesVersion >= 57 && role !== soyRole ? campRoles : this.strategyFactions;
        }

        blackOpponentChance(role, odds) {
            if (this.rulesVersion >= 82 && role === soyRole) return 1 - odds[soyRole];
            if (this.blackScoringRoles(role).includes(soyRole)) return 1 - odds[role];
            return odds[role === campRoles[0] ? campRoles[1] : campRoles[0]];
        }

        avoidBlackAttack(role, odds) {
            return this.rulesVersion >= 57 && role !== soyRole &&
                odds[soyRole] >= Math.max(odds[campRoles[0]], odds[campRoles[1]]);
        }

        loveThreat(viewer, target, givenRole, odds, factions = this.strategyFactions) {
            if (this.rulesVersion < 31 || target.hero !== '大美女' || !target.alive || target.concealed || viewer.i === target.i) return 0;
            const blocker = this.isBlocker(viewer);
            const rivals = this.rulesVersion >= 54 ? factions.filter(role => role !== viewer.role) :
                [viewer.role === campRoles[0] ? campRoles[1] : campRoles[0]];
            if (blocker && !this.blockerProgress(target)) return 0;
            if (givenRole && (blocker ? givenRole === '打醬油' : !rivals.includes(givenRole))) return 0;
            const beliefs = odds || this.roleProbs(viewer)[target.i];
            const chance = blocker ? 1 - beliefs.打醬油 : rivals.reduce((sum, role) => sum + beliefs[role], 0);
            if (chance <= 0.5) return 0;
            // A small preference between plausible attacks. A third black or a faction win is worth much more.
            const bonus = (viewer.hero === '職業殺手' ? 1 : 0.5) * (2 * chance - 1);
            // Callers evaluating a particular faction will multiply by its probability themselves.
            return givenRole ? bonus / chance : bonus;
        }

        // A third black can clear a path to a winning delivery, even if the
        // victim's death contributes nothing towards eliminating a faction.
        interceptorEliminationValue(actor, q, odds) {
            const size = q.hand?.length ?? q.publicHandSize;
            if (!size || !this.publicClues[q.i].interceptedTrue || this.intelCount(q, '黑') !== 2) return 0;
            // Require better than 2:1 odds against killing an ally. A collector
            // with our color is not enough without independent evidence of support.
            const confidence = 1 - 3 * odds[actor.role];
            if (confidence <= 0 || !this.players.some(p => p.alive && p.i !== q.i &&
                this.atMatchPoint(p, actor.role) && this.credibleWinningAlly(actor, p))) return 0;
            // A public play demonstrates willingness. Estimate whether another
            // copy is available independently of private hands and missions.
            const unseen = this.unseenCards(actor);
            const rate = unseen.filter(c => c.name === '截獲').length / (unseen.length || 1);
            const chance = 1 - (1 - rate) ** size;
            // A full hand with even odds of another intercept is worth at most
            // one match-point kill. Thin hands and scarce intercepts both cap it.
            return this.blackIntelHarm(2, 2) * confidence * Math.min(size / this.endTurnHandLimit, 2 * chance);
        }

        attackTargetScore(actor, q, { lethalBonus = true, checkJiuji = false, kill = false } = {}) {
            if (!q || !q.alive || q.i === actor.i || this.likelyIndependent(actor, q)) return -30;
            if (q.hero === '偽造師') return this.specialIntelValue(actor, q, '黑');
            if (this.isBlocker(actor)) return this.blockerIntelValue(actor, q, '黑', undefined, kill && this.rulesVersion >= 27);
            const pr = this.roleProbs(actor)[q.i];
            const denial = this.rulesVersion >= 93 ? this.interceptorEliminationValue(actor, q, pr) : 0;
            if (!denial && this.avoidBlackAttack(actor.role, pr)) return -30;
            // Passing beats an attack without an expected gain.
            if (kill && this.rulesVersion >= 21) return this.blackReceiptValue(actor, q, actor, undefined, this.rulesVersion >= 27) - 1 + denial;
            const rival = campRoles.find(role => role !== actor.role);
            if ((this.rulesVersion >= 34 && this.intelCount(q, '黑') >= 2) || this.turnBurnSkill(q) ||
                (this.rulesVersion >= 131 && this.blackDeathRisk(actor, q, rival) > 0))
                return this.blackReceiptValue(actor, q, actor) + denial;
            const pAlly = this.allyProb(actor, q);
            if (pAlly >= 0.72) return -22;
            const qBlack = this.intelCount(q, '黑');
            const danger = this.playerWinDanger(actor, q);
            let score = 0;

            if (this.rulesVersion < 54 && actor.role === soyRole) {
                if (this.coWinSupport(actor, q) >= 0.5) return -18;
                score = 4.5 + danger * 0.7;
                const redDead = this.players.filter((x) => !x.alive && x.role === '潛伏戰線').length;
                const blueDead = this.players.filter((x) => !x.alive && x.role === '軍情處').length;
                if (actor.hero === '閃靈') score += pr.潛伏戰線 * 5;
                if (actor.hero === '小馬哥' || actor.hero === '刀鋒') {
                    if (redDead === 0 && blueDead >= 1) score += pr.潛伏戰線 * 5;
                    else if (blueDead === 0 && redDead >= 1) score += pr.軍情處 * 5;
                    else score += 2.5;
                }
                if (actor.hero === '黑玫瑰') score += 3.5;
                if (actor.hero === '職業殺手' || actor.hero === '刀鋒') {
                    if (qBlack >= 2 && lethalBonus) score += 9;
                    else if (qBlack === 1) score += 3.2;
                } else if (qBlack >= 2 && lethalBonus) {
                    score += 4.0;
                } else if (qBlack === 1 && danger >= 6) {
                    score += 1.5;
                }
            } else {
                const pOpp = this.blackOpponentChance(actor.role, pr);
                const pBys = this.rulesVersion < 54 ? pr.打醬油 || 0 : 0;
                score = pOpp * 8.0 + pBys * 4.8 - pAlly * 12.0 + danger * 0.75;
                // Only focus-fire high-black targets once they are likely enemies or actively dangerous;
                // never dogpile an unexposed player (pAlly >= 0.18, low danger) just because they took 1 Black earlier!
                if (pAlly <= 0.14 || danger >= 8) {
                    if (qBlack >= 2 && lethalBonus) score += 6.5;
                    else if (qBlack === 1) score += 2.2;
                } else {
                    if (qBlack >= 2) score -= 4.5;
                    else if (qBlack === 1) score -= 0.8;
                }
            }

            if (checkJiuji && q.concealed && this.hasSkill(q, '就計') && qBlack < 2 && danger < 10) {
                score -= 1.8;
            }
            if (
                qBlack < 2 &&
                (this.canUseReceiptSkill(q, '英雄') || this.canUseReceiptSkill(q, '英雄本色') || this.canUseReceiptSkill(q, '陽謀'))
            ) {
                score -= 1.4;
            }
            score += Math.min(q.hand.length, 5) * 0.12;
            return score + this.loveThreat(actor, q, undefined, pr, this.blackScoringRoles(actor.role));
        }

        isBlocker(p) {
            return this.rulesVersion >= 15 && !this.soyTeam && p.role === soyRole;
        }

        campSurvivors(role) {
            // Only the dead have publicly revealed their actual roles.
            return this.roleCounts[role] - this.players.filter(p => !p.alive && p.role === role).length;
        }

        // A positive lead means this camp needs checking. Reuse only within the
        // same seat's beliefs, which change with events, inspections and probes.
        independentLead(viewer, role) {
            const beliefs = this.inferRoles(viewer);
            this.independentLeads ??= new WeakMap();
            const [red, blue] = campRoles;
            let lead = this.independentLeads.get(beliefs);
            if (lead == null) {
                lead = this.campSurvivors(red) - this.campSurvivors(blue);
                const alive = this.alivePlayers();
                const helpers = alive.filter(q => q.hand.length &&
                    (this.finishingPlacement(q) || this.hasSkill(q, '密令')));
                for (const q of alive) {
                    const odds = beliefs.probs[q.i];
                    const exposed = q.hero !== '偽造師' && this.lethalRoundBlack(q);
                    lead += (odds[red] - odds[blue]) * (0.3 * this.publicDefense(q) - (exposed ? 0.7 : 0));
                    for (const camp of campRoles) {
                        if (!odds[camp]) continue;
                        const sign = camp === red ? 1 : -1;
                        // A live collector can outweigh a two-seat deficit. Count
                        // a possible delivery only in deals where both are allies.
                        if (this.atMatchPoint(q, camp)) {
                            lead += sign * 2.5 * odds[camp];
                            const delivery = helpers.filter(h => h !== q || this.finishingPlacement(h) === '搜取');
                            if (delivery.length) lead += sign * 0.75 * this.jointProb(viewer, roles =>
                                roles[q.i] === camp && delivery.some(h => roles[h.i] === camp));
                        } else if (this.winningProgress(q, camp)) lead += sign * 0.6 * odds[camp];
                    }
                }
                if (this.roundNo >= this.roundLimit - 1) {
                    // The round limit also counts intel held by fallen players.
                    const { deals } = this.roundForecast(viewer);
                    const result = deals.reduce((sum, d) => sum + d.weight * d.result, 0);
                    lead += (this.roundNo >= this.roundLimit ? 3 : 0.75) * result;
                }
                // Small differences in hand sizes alone need not pick a side.
                lead = Math.abs(lead) < 0.35 ? 0 : Math.max(-2, Math.min(2, lead));
                this.independentLeads.set(beliefs, lead);
            }
            return role === red ? lead : role === blue && lead ? -lead : 0;
        }

        independentProgressValue(viewer, role, count) {
            if (count >= 2) return -factionWinValue;
            const lead = this.independentLead(viewer, role);
            // Only the first intel is safe to offer. Deny either side a set-up
            // for victory, especially if it already has the advantage.
            if (count === 1) return -9 - 10 * Math.max(0, lead);
            return lead < 0 ? -8 * lead : -2 - 4 * lead;
        }

        independentHandSupport(viewer, target, role) {
            if (role === soyRole) return 0;
            return this.rulesVersion >= 141 && this.independentLead(viewer, role) < 0 &&
                !this.atMatchPoint(target, role) ? 1 : -1;
        }

        // Estimate the ability to contest the next few deliveries. A spent
        // limited skill contributes nothing, even if its owner is still alive.
        publicDefense(target) {
            const p = this.players[target.i];
            const size = p.hand.length;
            const cards = 1 - (1 - this.contestCardRate - this.swapRate) ** size;
            const proven = this.publicClues[p.i].interceptedTrue;
            let skill = 0;
            if (this.hasSkill(p, '狙擊')) skill = Math.min(this.rulesVersion >= 105 ? 2 : 1, p.sniperUsesLeft || 0);
            else if (this.hasSkill(p, '鬼手')) skill = Number(!p.usedOnce.鬼手 && size > 0 && (!this.skillNumbers || !!this.finishingPlacement(p)));
            else if (size && this.placementSkill(p) === '搜取') skill = 1;
            else if (this.hasSkill(p, '擊殺')) skill = this.rulesVersion >= 116 ? 1 :
                Number(!p.usedOnce.擊殺) * (this.rulesVersion >= 105 ? 2 : 1);
            else if (this.hasSkill(p, '血染玫瑰')) skill = this.skillNumbers?.血染玫瑰.third === false ? 0.5 : this.protectedPlacementChance(p);
            else if (this.canUseReceiptSkill(p, '英雄本色') || this.hasSkill(p, '偷天') ||
                this.hasSkill(p, '愛情') || this.hasSkill(p, '密令')) skill = 1;
            else if (this.hasSkill(p, '速譯') || this.hasSkill(p, '拷問') || this.hasSkill(p, '棄卒保帥') ||
                this.hasSkill(p, '攻守兼備') || this.hasSkill(p, '合謀')) skill = 0.5;
            else if (this.rulesVersion >= 105 && (this.hasSkill(p, '陰謀') || this.hasSkill(p, '調度') ||
                this.hasSkill(p, '悼亡') || this.hasSkill(p, '易容') || (this.hasSkill(p, '復寫') && !p.usedOnce.復寫))) skill = 0.5;
            return Math.min(1, (proven ? 0.65 : 0.5) * cards + 0.35 * skill);
        }

        // Extra cost of losing a seat beyond its own intel. Condition on the
        // casualty's camp before asking who would still be able to respond.
        lineupLoss(viewer, target, role, { condition, skillValue = 0 } = {}) {
            if (this.rulesVersion < 105 || role === soyRole || viewer.role === soyRole) return skillValue;
            const left = this.campSurvivors(role) - 1;
            if (left <= 0) return skillValue; // The existing elimination score already prices the whole game.
            const { probs, weighted } = this.inferRoles(viewer);
            if (!probs[target.i][role]) return skillValue;
            if (this.rulesVersion >= 144) {
                const seat = this.players[target.i];
                if (this.hasSkill(seat, '狙擊') && seat.sniperUsesLeft) {
                    // Losing the sniper removes every remaining response. Count
                    // the opposing finish that her death would leave uncovered.
                    const rival = campRoles.find(r => r !== role);
                    const exposed = Math.max(0, ...this.players.map(p =>
                        this.placementChance(viewer, p, rival, { casualty: seat })));
                    skillValue = Math.max(skillValue, campProgressValue(true, 2) * seat.sniperUsesLeft +
                        exposed * this.blackIntelHarm(2, 2));
                } else if (this.finishingPlacement(seat)) {
                    skillValue = Math.max(skillValue, this.placementChance(viewer, seat, role) * this.blackIntelHarm(2, 2));
                }
            }
            const support = this.players.map(p => {
                if (!p.alive || p.i === target.i || !probs[p.i][role]) return 0;
                const exposed = p.hero !== '偽造師' && this.intelCount(p, '黑') >= 2;
                const strength = this.atMatchPoint(p, role) ? 1 : this.publicDefense(p);
                return exposed ? strength / 2 : strength;
            });
            let uncovered = 0, chance = 0;
            for (const { roles, weight } of weighted) {
                if (roles[target.i] !== role || (condition && !condition(roles))) continue;
                chance += weight;
                let cover = 0;
                for (let i = 0; i < roles.length; i++) if (roles[i] === role) cover += support[i];
                uncovered += weight * Math.max(0, 1 - cover);
            }
            if (!chance) return skillValue;
            // Specific skills can be worth more than the generic estimate.
            // The lack of another defender is a separate cost in either case.
            const contribution = Math.max(skillValue, campProgressValue(true, 2) * this.publicDefense(target));
            const risk = left === 1 ? this.blackIntelHarm(1, 0) : campProgressValue(true, 0);
            return contribution + risk * uncovered / chance;
        }

        // A neutral interceptor buys time for a trailing faction without
        // becoming an ally or a recipient of that faction's winning color.
        independentDefenseValue(viewer, target) {
            const rival = campRoles.find(r => r !== viewer.role);
            const gap = this.campSurvivors(rival) - this.campSurvivors(viewer.role);
            if (gap < 0) return 0;
            const odds = this.roleProbs(viewer);
            const finish = role => Math.max(0, ...this.matchPointSeats(role).map(i => odds[i][role]));
            const pressure = Math.min(1, (gap + Math.max(0, finish(rival) - finish(viewer.role))) / 2);
            return pressure * this.publicDefense(target) * this.blackIntelHarm(2, 2);
        }

        // Evaluate the survivors conditional on this seat belonging to the
        // attacked camp. Each possible deal has the same public head counts.
        independentCasualtyValue(viewer, target, role) {
            const remaining = this.campSurvivors(role) - 1;
            if (remaining <= 0) return -factionWinValue;
            const lead = this.rulesVersion >= 141 ? this.independentLead(viewer, role) :
                remaining + 1 - this.campSurvivors(campRoles.find(r => r !== role));
            if (lead >= 1) {
                return this.blackIntelHarm(1, 0) * (lead + this.publicDefense(target) / 2);
            }
            const { probs, weighted } = this.inferRoles(viewer);
            if (!probs[target.i][role]) return 0;
            const defense = this.players.map(q => q.alive && q.i !== target.i ?
                this.publicDefense(q) * (q.hero !== '偽造師' && this.intelCount(q, '黑') >= 2 ? 0.5 : 1) : 0);
            let cover = 0;
            for (const { roles, weight } of weighted) {
                if (roles[target.i] !== role) continue;
                for (let i = 0; i < roles.length; i++) if (roles[i] === role) cover += weight * defense[i];
            }
            const average = cover / (probs[target.i][role] * remaining);
            // Leaving a lone defender exposes the camp to a single elimination.
            const stakes = this.blackIntelHarm(remaining === 1 ? 2 : 0, 0);
            return -stakes * (1 - lead + 0.5 - average);
        }

        blockerProgress(q) {
            if (q.hero === '線報員' || q.hero === '偽造師')
                return Math.max(...campRoles.map(role => this.winningProgress(q, role))
                    .filter(n => n < this.victoryThreshold(q)).map(n => this.progressOnThreeCardScale(q, n)), 0);
            const red = this.intelCount(q, '紅'), blue = this.intelCount(q, '藍');
            // A third card already on the table did not win. The other color can still be a threat.
            return Math.max(red < 3 ? red : 0, blue < 3 ? blue : 0);
        }

        pursuingMission(p) {
            // Policy projections use assumedPlayer. They cannot query another seat's objective or progress.
            return this.rulesVersion >= 82 && p === this.players[p.i] && p.role === soyRole &&
                this.neutralDraftHeroes.has(p.hero) && !this.completedMissions.has(p.i);
        }

        // Before v123 each hero had its own objective, some of them met in hand or through deaths.
        pursuingHeroMission(p) {
            return this.rulesVersion < 123 && this.pursuingMission(p);
        }

        independentReceiptValue(p, color, protectedIntel) {
            const black = this.intelCount(p, '黑');
            const pursuing = this.pursuingHeroMission(p);
            if (color === '黑') {
                if (pursuing && p.hero === '老鬼' && black >= 2 && this.ghostHandProgress(p) === 3)
                    return 40;
                if (black >= 2) return -this.blackIntelHarm(black, 0);
                if (pursuing && p.hero === '致命香水') return this.bystanderIntelValue(p, color);
                if (pursuing && p.hero === '六姐') {
                    if (!black) return p.intel.length >= 4 ? 28 : 14;
                    if (p.intel.length >= 4 && (!this.intelCount(p, '紅') || !this.intelCount(p, '藍'))) return -12;
                    return this.bystanderIntelValue(p, color);
                }
                if (pursuing && p.hero === '大美女' && black) return -36;
                // A safe black can trigger a placement, theft or refill before the next automatic burn.
                if (this.allowsBlackReactions(protectedIntel) && !black && this.turnBurnSkill(p)) {
                    if (p.hero === '小馬哥') {
                        // Keep the mission premium separate from the cards Ma can actually draw.
                        if (this.rulesVersion < 83) return pursuing ? 16 : 6;
                        return (pursuing ? 10 : 0) + 2 * this.maDraws(p);
                    }
                    if (p.hero === '怪盜九九') return this.botHandSpace(p) ? 5 : -2;
                    if (p.hero === '禮服蒙面人' && (this.rulesVersion < 145 || this.skillTargets(p, '英雄')
                        .some(q => this.drawableCount(q, this.heroOtherDrawCount)))) return 2 * (this.rulesVersion >= 130 ?
                        this.drawGain(p, this.heroDrawCount) : this.drawableCount(p, this.heroDrawCount)) - 2;
                }
                const draw = black < 2 ? 2 * this.maDraws(p, false) : 0;
                return draw - this.blackIntelHarm(black, 0) * (1 - this.turnBurnDiscount(p, black, protectedIntel));
            }
            if (this.rulesVersion >= 123) {
                // The goal and both counts are public, so a projected seat scores the same way.
                // Only the real seat knows that it once met the goal and then lost a card.
                const total = this.intelCount(p, '紅') + this.intelCount(p, '藍');
                if (total >= D.soyIntelGoal || (p === this.players[p.i] && !this.pursuingMission(p))) return -3;
                // Either color advances this mission. Ordinary progress is worth
                // about one drawn card. Reserve the premium for actual completion.
                if (this.rulesVersion >= 149) return total === D.soyIntelGoal - 1 ? campProgressValue(true, 0) : 4 + total;
                return total === D.soyIntelGoal - 1 ? 28 : 13 + 3 * total;
            }
            // A projected independent may collect either color. Only the real seat picks a mission color.
            if (p !== this.players[p.i]) return 2;
            if (!pursuing) return -3;
            if (D.usesMixedIntelMission(p.hero, this.rulesVersion)) return this.bystanderIntelValue(p, color);
            const same = this.intelCount(p, color), other = this.intelCount(p, color === '紅' ? '藍' : '紅');
            const total = same + other;
            switch (p.hero) {
                case '老槍': return color === '紅' ? this.bystanderIntelValue(p, color) : -3;
                case '譯電員': return color === '藍' ? this.bystanderIntelValue(p, color) : -3;
                case '老金':
                    if (same >= (p.usedQizu ? 1 : 2)) return -3;
                    if (p.usedQizu) return other ? 28 : 16;
                    return this.bystanderIntelValue(p, color) + (other && !same ? 4 : 0);
                case '大美女': return mixedIntelValue(same, other);
                case '六姐':
                    // Reserve space for each missing color rather than pursuing five of a kind.
                    if (same && p.intel.length + Number(!other) + Number(!black) >= 5) return -3;
                    return this.bystanderIntelValue(p, color) + (same ? 0 : 3);
                case '怪盜九九': return total === 3 ? 28 : 13 + 3 * total;
                case '閃靈': return same >= 2 ? -3 : this.bystanderIntelValue(p, color);
                case '致命香水':
                case '老鬼':
                case '情報處長': return this.bystanderIntelValue(p, color);
                default: return -3; // Death objectives have no reason to hoard true intel.
            }
        }

        independentAttackValue(viewer, target, givenRole, protectedIntel, directKill = false, projectHeroic = true, sender) {
            const black = directKill ? 2 : this.intelCount(target, '黑');
            const odds = this.roleProbs(viewer)[target.i];
            const chance = role => givenRole ? Number(givenRole === role) : odds[role];
            const shoots = !directKill && this.allowsBlackReactions(protectedIntel) && this.canUseReceiptSkill(target, '英雄本色') &&
                this.answersBlack(target, sender);
            const progress = campRoles.reduce((sum, role) => sum + chance(role) *
                (this.atMatchPoint(target, role) ? 1 : this.winningProgress(target, role) ? 0.2 : 0), 0);
            let value = progress * (black >= 2 ? 30 : 9);
            if (this.pursuingHeroMission(viewer)) {
                if (['禮服蒙面人', '刀鋒', '黑玫瑰', '職業殺手'].includes(viewer.hero))
                    value += black >= 2 ? 48 : black ? 17 : 9;
                if (viewer.hero === '小馬哥' || viewer.hero === '刀鋒') {
                    // Only dead seats have publicly revealed their actual faction.
                    const needed = campRoles.filter(role => !this.players.some(p => !p.alive && p.role === role));
                    value += needed.reduce((sum, role) => sum + chance(role), 0) * (black >= 2 ? 48 : black ? 21 : 12);
                }
            }
            if (black >= 2) {
                for (const role of campRoles) {
                    if (!chance(role)) continue;
                    if (this.rulesVersion >= 99) value += chance(role) * this.independentCasualtyValue(viewer, target, role);
                    else if (this.campSurvivors(role) === 1) value -= chance(role) * factionWinValue;
                }
            } else {
                if (this.rulesVersion >= 99) {
                    const [red, blue] = campRoles;
                    const lead = this.rulesVersion >= 141 ? this.independentLead(viewer, red) :
                        this.campSurvivors(red) - this.campSurvivors(blue);
                    const pressure = this.rulesVersion >= 141 ? this.blackIntelHarm(black, 0) / 2 : black ? 6 : 3;
                    value += (chance(red) - chance(blue)) * lead * pressure;
                }
                if (!shoots) value -= this.maDraws(target, false);
                else if (this.rulesVersion < 106) value -= this.rulesVersion >= 83 ? 2 + this.maDraws(target) : 5;
            }
            value *= 1 - this.turnBurnDiscount(target, black, protectedIntel);
            // A second black can also end play before an automatic burn if an
            // opposing 職業殺手 can add the third to the last surviving seat.
            if (this.rulesVersion >= 141 && black === 1) {
                for (const role of campRoles) if (chance(role) && this.campSurvivors(role) === 1)
                    value -= factionWinValue * chance(role) * this.killChance(viewer, target, role);
            }
            // The burn can clear Ma's card, but cannot undo his shot. Predict one
            // public target for each possible camp, including a shot on death.
            if (this.rulesVersion >= 106 && projectHeroic && shoots) {
                // In v124 the free shot has a price of its own, because it always serves his camp.
                for (const role of campRoles) if (chance(role))
                    value -= chance(role) * (this.heroicImpactOnSoy(viewer, target, role, black >= 2) + (this.skillVersion >= 124 ? 20 : 0));
            }
            return value;
        }

        blockerIntelValue(viewer, recipient, color, givenRole, protectedIntel = false, projectHeroic = true, sender) {
            if (this.specialScoringColor(recipient, color)) return this.specialIntelValue(viewer, recipient, color, givenRole);
            if (this.rulesVersion >= 82) {
                if (recipient.i === viewer.i) return this.independentReceiptValue(viewer, color, protectedIntel);
                if (color === '黑') return this.independentAttackValue(viewer, recipient, givenRole, protectedIntel, false, projectHeroic, sender);
                const camp = campRoles[colors.indexOf(color)];
                const chance = givenRole ? Number(givenRole === camp) : this.roleProbs(viewer)[recipient.i][camp];
                const count = this.intelCount(recipient, color);
                if (this.rulesVersion >= 141) return chance * this.independentProgressValue(viewer, camp, count);
                return chance * (count === 2 ? -100 : count === 1 ? -9 : -2);
            }
            if (color !== '黑') {
                if (recipient.i === viewer.i) return 10;
                const count = this.intelCount(recipient, color);
                return blockerTrueIntelValue(count);
            }
            const black = this.intelCount(recipient, '黑');
            if (recipient.i === viewer.i) return -this.blackIntelHarm(black, 0) * (1 - this.turnBurnDiscount(recipient, black, protectedIntel));
            const progress = this.blockerProgress(recipient);
            return (progress === 2 ? (black >= 2 ? 30 : 8) : progress) * (1 - this.turnBurnDiscount(recipient, black, protectedIntel)) +
                this.loveThreat(viewer, recipient, givenRole);
        }

        blackPlacementScore(actor, q, kill = false) {
            let score = this.attackTargetScore(actor, q, { kill });
            if (this.rulesVersion >= 34 && score > 0 && !this.isBlocker(actor) && q.hero !== '偽造師') {
                const rival = actor.role === campRoles[0] ? campRoles[1] : campRoles[0];
                const odds = this.roleProbs(actor)[q.i];
                const pursuing = this.rulesVersion >= 54 ? this.blackScoringRoles(actor.role).some(role =>
                    role !== actor.role && odds[role] && this.winningProgress(q, role)) : this.winningProgress(q, rival);
                const hostile = this.blackOpponentChance(actor.role, odds);
                // An interceptor can endanger our win without collecting their own color.
                if (!pursuing && hostile <= 2 * odds[actor.role] &&
                    (this.rulesVersion < 93 || !this.interceptorEliminationValue(actor, q, odds))) score = 0;
                else if (this.rulesVersion >= 144 && !kill && hostile > 0.5 && this.finishingPlacement(q)) {
                    score += this.placementThreat(actor, this.players[q.i], rival) * campProgressValue(true, 2);
                } else if (this.rulesVersion >= 90 && !kill && actor.hero === '小馬哥' && hostile > 0.5 &&
                    this.finishingPlacement(q)) {
                    // Each black is one of three needed to deny a likely rival a direct placement.
                    score += hostile * campProgressValue(true, this.placementProgress(actor, q, rival)) / 3;
                }
            }
            return score;
        }

        maDraws(player, placed = true) {
            if (this.hasSkill(player, '不屈')) return this.drawGain(player, this.unyieldingDrawCount);
            return placed ? this.drawGain(player, this.heroicDrawCount) : 0;
        }

        heroicImpactOnSoy(viewer, player, role, lethal) {
            // Predict the shooter's choice without borrowing his private probes.
            // Then value the likely placements from the soy observer's side.
            const shooter = this.assumedPlayer(player, role);
            const options = this.alivePlayers().filter(q => q.i !== player.i)
                .map(q => ({ q, score: this.blackPlacementScore(shooter, q) }));
            const best = Math.max(0, ...options.map(o => o.score));
            // An independent prices another seat's refill like the other
            // draws in independentAttackValue. A shot can still end the game.
            const draw = lethal ? 0 : (this.rulesVersion >= 106 ? 1 : 4) * this.maDraws(player, best > 0);
            if (!best) return draw;
            const likely = options.filter(o => o.score > 0 && o.score >= best - 0.15);
            // Stop after one placement even if 千面人 also has 英雄本色.
            const effect = likely.reduce((sum, { q }) =>
                sum + this.blackReceiptValue(viewer, q, shooter, undefined, false, { projectHeroic: false }), 0) / likely.length;
            // His draw helps a rival, but hurting another rival can help us.
            return draw - effect;
        }

        // A hostile Ma can pick one victim, even on his own third black.
        // Evaluate the worst exposed seat in each plausible deal, conditional
        // on the shooter being hostile. The observer never sees Ma's probes.
        heroicCasualtyCost(viewer, player, role) {
            const { probs, weighted } = this.inferRoles(viewer);
            const hostile = probs[player.i][role];
            if (!hostile) return 0;
            const exposed = [];
            for (const q of this.players) {
                if (!q.alive || q.i === player.i || q.hero === '偽造師' || this.intelCount(q, '黑') < 2 ||
                    this.canSnipeOwnBlack(q)) continue;
                const odds = probs[q.i];
                if (!odds[viewer.role] && !odds[soyRole]) continue;
                // In the branch where Ma fires for the rival camp, he cannot
                // also be one of our remaining defenders.
                const ally = this.blackIntelHarm(2, this.winningProgress(q, viewer.role)) +
                    this.lineupLoss(viewer, q, viewer.role, { condition: roles => roles[player.i] === role });
                const neutral = odds[soyRole] ? this.independentDefenseValue(viewer, q) : 0;
                if (odds[viewer.role] || neutral) exposed.push({ i: q.i, ally, neutral });
            }
            if (!exposed.length) return 0;
            let cost = 0;
            for (const { roles, weight } of weighted) {
                if (roles[player.i] !== role) continue;
                let worst = 0;
                for (const q of exposed) {
                    const victim = roles[q.i];
                    if (victim !== role) worst = Math.max(worst, victim === soyRole ? q.neutral : q.ally);
                }
                cost += weight * worst;
            }
            return cost / hostile;
        }

        // Deaths reveal camps. For a surviving Ma, only the identity of the
        // two-black target can still be uncertain. He gets one placement.
        heroicFinishChance(viewer, recipient, role) {
            if (this.rulesVersion < 71 || role === soyRole || viewer.role === soyRole ||
                !this.canUseReceiptSkill(recipient, '英雄本色')) return 0;
            const rival = campRoles.find(r => r !== role);
            if (this.players.filter(p => !p.alive && p.role === rival).length !== this.roleCounts[rival] - 1) return 0;
            const beliefs = this.roleProbs(viewer);
            let chance = 0;
            for (const q of this.players) {
                if (!q.alive || q.i === recipient.i || q.hero === '偽造師' || this.intelCount(q, '黑') < 2 ||
                    this.canSnipeOwnBlack(q)) continue;
                const odds = beliefs[q.i];
                if (!this.avoidBlackAttack(role, odds) && odds[rival] > odds[role])
                    chance = Math.max(chance, odds[rival]);
            }
            return chance;
        }

        blackSkillBenefit(viewer, recipient, role, lethal = false,
            finish = lethal ? 0 : this.heroicFinishChance(viewer, recipient, role)) {
            // Projected seats have no private hand. The real hand size is public.
            const player = this.players[recipient.i];
            if (this.canUseReceiptSkill(player, '英雄')) {
                const ownDraw = this.drawGain(player, this.heroDrawCount);
                // Do not seek a black just to name another seat. If it arrives
                // anyway, grantDraw still evaluates each recipient separately.
                if (this.rulesVersion >= 130 && !lethal && !ownDraw && viewer.i === player.i) return 0;
                if (!lethal && (this.rulesVersion < 88 || (!this.heroBonusDrawCount && ownDraw === this.heroOtherDrawCount))) return 4 * ownDraw;
                const odds = this.roleProbs(viewer);
                // Four points a card made allies feed him blacks they should have kept away.
                const worth = this.heroBonusDrawCount ? 2 : 4, own = lethal ? 0 : worth * ownDraw;
                const others = this.alivePlayers().filter(q => q.i !== player.i);
                if (this.rulesVersion >= 145 && !lethal && !others.some(q => this.drawableCount(q, this.heroOtherDrawCount) &&
                    (viewer.i === player.i ? this.credibleWinningAlly(viewer, q) : odds[q.i][role] > 0))) return 0;
                const named = Math.max(0, ...others
                    .map(q => (2 * odds[q.i][role] - 1) * worth * (lethal && this.rulesVersion >= 77 ?
                        this.mournCount(q) : this.drawGain(q, this.heroOtherDrawCount))));
                const bonus = !lethal && this.heroBonusDrawCount ? worth * this.drawGain(player, this.heroBonusDrawCount) : 0;
                return Math.max(own, named + bonus);
            }
            const shoot = this.canUseReceiptSkill(player, '英雄本色');
            if (!shoot && !(this.canUseReceiptSkill(player, '陽謀') && this.handSpace(player))) return 0;
            if (this.rulesVersion >= 67 && shoot && viewer.role === soyRole && role !== soyRole)
                return this.heroicImpactOnSoy(viewer, player, role, lethal);
            const factions = shoot ? this.blackScoringRoles(role) : this.strategyFactions;
            const rivals = factions.filter(r => r !== role);
            const beliefs = this.roleProbs(viewer);
            const collector = this.assumedPlayer(player, role);
            let best = 0;
            for (const target of this.players) {
                if (!target.alive || target.i === player.i) continue;
                const odds = beliefs[target.i];
                if (shoot && this.avoidBlackAttack(role, odds)) continue;
                const priority = this.loveThreat(collector, target, undefined, odds, factions);
                if (shoot) {
                    if (this.rulesVersion >= 56 && target.hero === '偽造師') {
                        const wild = campRoles.reduce((sum, camp) => sum + odds[camp] * this.specialIntelValue(collector, target, '黑', camp), 0);
                        best = Math.max(best, wild);
                        continue;
                    }
                    const black = this.intelCount(target, '黑');
                    const harm = camp => {
                        if (black >= 2 && this.canSnipeOwnBlack(target)) return campProgressValue(true, 0);
                        // A dying 小馬哥 can still eliminate the final rival while his team has a survivor.
                        if (lethal && black >= 2 && role !== soyRole && camp !== role && camp !== soyRole &&
                            this.players.filter(p => !p.alive && p.role === camp).length === this.roleCounts[camp] - 1 &&
                            this.players.filter(p => !p.alive && p.role === role).length < this.roleCounts[role] - 1) return factionWinValue;
                        return this.blackIntelHarm(black, this.rulesVersion >= 54 ? this.winningProgress(target, camp) : this.intelCount(target, campColors[camp])) *
                            (1 - this.turnBurnDiscount(target, black, false));
                    };
                    best = Math.max(best, rivals.reduce((sum, r) => sum + odds[r] * harm(r), 0) - odds[role] * harm(role) + priority);
                } else if (target.hand.length) {
                    // Taking an opposing card both fills a slot and denies that camp a card.
                    best = Math.max(best, 4 * ((lethal ? 0 : this.handGain(player, 1) * (1 - odds[role])) +
                        rivals.reduce((sum, r) => sum + odds[r], 0)) + priority * 0.5);
                }
            }
            if (this.rulesVersion >= 99 && shoot && role !== viewer.role)
                best = Math.max(best, this.heroicCasualtyCost(viewer, player, role));
            if (shoot && !lethal) best += 4 * this.maDraws(player, best > 0);
            return finish ? finish * factionWinValue + (1 - finish) * best : best;
        }

        independentBlackSkillValue(viewer, recipient) {
            const player = this.players[recipient.i];
            const survives = this.intelCount(player, '黑') < 2;
            if (this.canUseReceiptSkill(player, '英雄')) {
                // On death the independent can decline to give either competing faction cards.
                return survives ? -4 * this.drawGain(player, this.heroDrawCount) : 0;
            }
            const shoots = this.canUseReceiptSkill(player, '英雄本色');
            if (this.rulesVersion >= 114 && shoots) return 0; // Independent Ma cannot hit either faction.
            if (!shoots && !(this.canUseReceiptSkill(player, '陽謀') && this.handSpace(player))) return 0;
            const collector = this.assumedPlayer(player, '打醬油');
            const beliefs = this.roleProbs(viewer);
            const rival = campRoles.find(role => role !== viewer.role);
            const options = [];
            for (const target of this.players) {
                if (!target.alive || target.i === player.i || (!shoots && !target.hand.length)) continue;
                const score = shoots ? this.attackTargetScore(collector, target) : this.handTheftTargetValue(collector, target);
                if (score <= 0) continue;
                const odds = beliefs[target.i];
                let value = 4 * (odds[rival] - odds[viewer.role] - Number(survives));
                if (shoots) {
                    if (target.hero === '偽造師') value = this.specialIntelValue(viewer, target, '黑');
                    else {
                        const black = this.intelCount(target, '黑');
                        const harm = role => this.blackIntelHarm(black, this.winningProgress(target, role)) *
                            (1 - this.turnBurnDiscount(target, black, false));
                        value = odds[rival] * harm(rival) - odds[viewer.role] * harm(viewer.role);
                    }
                }
                options.push({ score, value });
            }
            if (!options.length) return 0;
            const best = Math.max(...options.map(o => o.score));
            const likely = options.filter(o => o.score >= best - 0.15);
            return likely.reduce((sum, o) => sum + o.value, 0) / likely.length;
        }

        canSnipeOwnBlack(target) {
            // A fresh ordinary black can be burned before the death check.
            return this.rulesVersion >= 118 && this.hasSkill(target, '狙擊') && target.sniperUsesLeft > 0 && this.answersReceipt(target, target);
        }

        blackSupportCapacity(target, black = this.intelCount(target, '黑')) {
            if (target.hero === '偽造師') return 1;
            if (black >= 2) return 0;
            const autoBurn = this.turnBurnSkill(target);
            const canBurn = this.hasSkill(target, '愛情') || (this.rulesVersion >= 88 && this.hasSkill(target, '偷天'));
            const capacity = autoBurn ? 1 : canBurn ? 0.8 :
                this.hasSkill(target, '狙擊') && target.sniperUsesLeft > 1 ? 0.35 : 0;
            return black && !(autoBurn && this.nextSeat(this.turn)?.i === target.i) ? capacity / 2 : capacity;
        }

        turnBurnDiscount(target, blackBefore, protectedIntel) {
            if (this.rulesVersion >= 56 && !protectedIntel && blackBefore < 2) {
                const capacity = this.blackSupportCapacity(target, blackBefore);
                if (this.rulesVersion >= 111 && this.turnBurnSkill(target)) {
                    // The sender's burn has already happened. A return has to
                    // survive every other live turn, unlike a receipt just before ours.
                    const order = this.orderFrom(this.turn + 1);
                    const wait = order.findIndex(p => p.i === target.i);
                    return capacity * (1 - Math.max(0, wait) / Math.max(1, order.length));
                }
                const distance = (target.i - this.turn + this.players.length) % this.players.length || this.players.length;
                const discount = capacity * (0.98 - 0.16 * distance / this.players.length);
                // In v106–109 spending 愛情 on a burn also gives up a direct draw.
                if (this.rulesVersion >= 106 && this.rulesVersion < 110 && this.hasSkill(target, '愛情')) {
                    const draw = 4 * this.drawableCount(this.players[target.i], this.rulesVersion >= 107 ? 3 : 1);
                    return discount * (1 - draw / this.blackIntelHarm(blackBefore, 0));
                }
                return discount;
            }
            // The first ordinary black can clear next turn. Another arriving first still brings death closer.
            if (blackBefore || protectedIntel || !this.turnBurnSkill(target)) return 0;
            const distance = (target.i - this.turn + this.players.length) % this.players.length || this.players.length;
            return 0.65 - 0.35 * distance / this.players.length;
        }

        // Advanced black keeps its removal cost even when it triggers ordinary receipt skills.
        allowsBlackReactions(protectedIntel) {
            return !protectedIntel || this.rulesVersion >= 110;
        }

        returnDefenseRisk(viewer, sender, role, benefit) {
            // Extra interference matters most when it can stop our next winning delivery.
            if (this.intelCount(viewer, '黑') >= 2) return 0;
            const draws = this.hasSkill(sender, '英雄') ? benefit / 4 :
                this.hasSkill(sender, '陽謀') ? Number(benefit > 0) : this.maDraws(this.players[sender.i]);
            if (!draws) return 0;
            const ready = this.matchPointSeats(viewer.role).filter(i => i !== sender.i);
            if (!ready.length) return 0;
            const odds = this.roleProbs(viewer)[sender.i][role];
            const allyReady = this.jointProb(viewer, roles => roles[sender.i] === role &&
                ready.some(i => roles[i] === viewer.role)) / odds;
            return allyReady * campProgressValue(true, 2) * (1 - (1 - this.contestCardRate - this.swapRate) ** draws);
        }

        // Estimate the follow-up after receipt, before the next automatic burn.
        // Only a living rival killer can add a marker to a faction seat.
        killChance(viewer, target, role = viewer.role) {
            if (role === soyRole || target.hero === '偽造師' || this.canSnipeOwnBlack(target)) return 0;
            return this.hostileKillerChance(viewer, target, role);
        }

        // Count the follow-up even if 狙擊 could answer it. Either faction's
        // killer may target an independent, including after the first rescue.
        hostileKillerChance(viewer, target, role) {
            const rival = campRoles.find(r => r !== role);
            let risk = 0;
            for (const killer of this.players) {
                if (!killer.alive || killer.i === target.i || !this.hasSkill(killer, '擊殺')) continue;
                const odds = this.roleProbs(viewer)[killer.i];
                const prob = role === soyRole ? 1 - odds[soyRole] : odds[rival];
                risk += (1 - risk) * prob;
            }
            return risk;
        }

        blackDeathRisk(viewer, target, role = viewer.role) {
            if (target.hero === '偽造師' || this.canSnipeOwnBlack(target)) return 0;
            const n = this.intelCount(target, '黑');
            return n >= 2 ? 1 : n === 1 ? this.killChance(viewer, target, role) : 0;
        }

        // Burning a third black still leaves two on the table. The last shot
        // also gives up coverage of the next attack or an opposing third.
        sniperDefenseCost(viewer, target, role) {
            const stake = this.winningProgress(target, role);
            const first = this.blackIntelHarm(1, stake) + campProgressValue(true, 0);
            const rival = campRoles.find(r => r !== role);
            const odds = this.roleProbs(viewer);
            const threat = Math.max(0, ...this.players.map(q => q.alive && q.i !== target.i &&
                this.atMatchPoint(q, rival) ? odds[q.i][rival] : 0));
            const death = this.blackIntelHarm(2, stake);
            const last = first + (death - first) * (0.5 + 0.5 * threat);
            const extra = this.hostileKillerChance(viewer, target, role);
            return target.sniperUsesLeft > 1 ? first + extra * (last - first) : last + extra * (death - last);
        }

        // Earlier receipt policies only tested whether the holder had two blacks.
        receiptDeathRisk(holder) {
            return this.rulesVersion >= 131 ? this.blackDeathRisk(holder, holder) : Number(this.intelCount(holder, '黑') === 2);
        }

        blackReceiptValue(viewer, q, sender, givenRole, protectedIntel = false,
            { sniperOnly = false, projectHeroic = !sniperOnly } = {}) {
            if (q.hero === '偽造師') return this.specialIntelValue(viewer, q, '黑', givenRole);
            if (this.isBlocker(viewer)) return this.blockerIntelValue(viewer, q, '黑', givenRole, protectedIntel, projectHeroic, sender);
            if (givenRole === soyRole && this.rulesVersion >= 15 && this.rulesVersion < 54) return this.rulesVersion >= 47 && !protectedIntel ?
                this.independentBlackSkillValue(viewer, q) : 0;
            const before = this.intelCount(q, '黑');
            if (before >= 2 && this.canSnipeOwnBlack(q) && (!protectedIntel || q.sniperUsesLeft >= 2 ||
                q.intel.some(id => this.cards[id].color === '黑' && !this.cards[id].advanced))) {
                const ally = givenRole ? Number(givenRole === viewer.role) : this.allyProb(viewer, q);
                if (this.rulesVersion >= 149) {
                    const rival = campRoles.find(r => r !== viewer.role);
                    const enemyLoss = ally < 1 ? this.sniperDefenseCost(viewer, q, rival) : 0;
                    const ownLoss = ally > 0 ? this.sniperDefenseCost(viewer, q, viewer.role) : 0;
                    return (1 - ally) * enemyLoss - ally * ownLoss;
                }
                return (1 - 2 * ally) * campProgressValue(true, 0);
            }
            const burnDiscount = this.turnBurnDiscount(q, before, protectedIntel);
            const roles = this.roleProbs(viewer)[q.i];
            const combo = sender && sender.i !== q.i && this.hasSkill(sender, '連擊');
            const dispatched = combo && this.transit?.sender === sender.i;
            const n = combo ? Math.max(0, sender.hand.length - Number(!dispatched)) : 0;
            const noBlack = (1 - this.blackRate) ** n;
            const oneBlack = n ? n * this.blackRate * (1 - this.blackRate) ** (n - 1) : 0;
            let oneMore = 1 - noBlack;
            let twoMore = Math.max(0, 1 - noBlack - oneBlack);
            if (combo && viewer.i === sender.i && viewer.hand) {
                // The sender knows how many black cards remain after paying the transmission.
                const followUps = viewer.hand.filter((id) => this.cards[id].color === '黑').length - Number(!dispatched);
                oneMore = Number(followUps >= 1);
                twoMore = Number(followUps >= 2);
            }
            let value = this.rulesVersion >= 47 && this.rulesVersion < 54 && !givenRole && roles.打醬油 && !protectedIntel ?
                roles.打醬油 * this.independentBlackSkillValue(viewer, q) : 0;
            if (this.rulesVersion >= 99 && roles[soyRole] && (!givenRole || givenRole === soyRole)) {
                if (before >= 2) value -= roles[soyRole] * this.independentDefenseValue(viewer, this.players[q.i]);
                if (projectHeroic && this.allowsBlackReactions(protectedIntel) && this.canUseReceiptSkill(q, '英雄本色'))
                    value += roles[soyRole] * this.independentBlackSkillValue(viewer, q);
            }
            const fromOther = sender && sender.i !== q.i;
            const deathRefill = this.rulesVersion >= 77 && before >= 2 && this.hasSkill(q, '悼亡');
            const rewarded = deathRefill || !sniperOnly && this.allowsBlackReactions(protectedIntel) && (this.canUseReceiptSkill(q, '英雄') ||
                ((this.rulesVersion >= 16 || fromOther) && this.canUseReceiptSkill(q, '陽謀')) ||
                (projectHeroic && (fromOther || (sender && this.rulesVersion >= 13) || this.rulesVersion >= 20) && this.canUseReceiptSkill(q, '英雄本色') &&
                    this.answersBlack(q, sender)));
            const tr = this.transit;
            const intended = this.rulesVersion >= 23 && rewarded && before < 2 && tr && sender?.i === tr.sender &&
                (tr.informedClaim === q.i || (q.i === tr.sender && tr.delivery === '文本' && tr.faceUp)) &&
                this.transitColor(tr, viewer === this.players[viewer.i] ? viewer.i : null) === '黑';
            const factions = this.blackScoringRoles(viewer.role);
            for (const role of factions) {
                if (!roles[role] || (givenRole && givenRole !== role)) continue;
                const stake = this.rulesVersion >= 54 ? this.winningProgress(q, role) : this.intelCount(q, campColors[role]);
                // Death does not erase printed intel. As the deadline approaches
                // there is less time to finish an attack or deny future turns.
                // The last-survivor branch below still prices elimination in full.
                const urgency = this.endgameWeight(viewer);
                const harm = (black) => this.blackIntelHarm(black, stake) * (1 - 0.8 * urgency);
                let benefit = !sniperOnly && !rewarded && before < 2 ? 4 * this.maDraws(q, false) : 0;
                let burnsOnUse = false;
                const finish = rewarded && before < 2 ? this.heroicFinishChance(viewer, q, role) : 0;
                if (rewarded && (before < 2 || this.rulesVersion >= 56)) {
                    benefit = this.rulesVersion >= 23 ? this.blackSkillBenefit(viewer, q, role, before >= 2, finish) : 4;
                    // 小馬哥 burns this black at his next draw, while the shot it buys him stays.
                    // In v124 a rival stops counting it as progress toward his death.
                    if (this.skillVersion >= 124 && before < 2 && role !== viewer.role && this.canUseReceiptSkill(q, '英雄本色')) benefit += 12;
                    if (this.rulesVersion >= 111 && q.i === sender?.i && q.i === this.turn && before < 2 &&
                        !protectedIntel && role !== viewer.role && viewer.role !== soyRole && role !== soyRole) {
                        benefit += (1 - finish) * this.returnDefenseRisk(viewer, q, role, benefit);
                    }
                    if (this.rulesVersion >= 70 && viewer.role === soyRole && role !== soyRole && !tr &&
                        viewer.i === sender?.i && before < 2 && this.canUseReceiptSkill(q, '英雄本色')) {
                        // Choosing to fund a rival's shot is different from letting
                        // an existing return pass. Ma chooses the target and keeps the draw.
                        const draw = this.maDraws(q);
                        benefit = Math.max(benefit, harm(before) * (1 - burnDiscount) + 4 * draw + campProgressValue(true, 0));
                    }
                    burnsOnUse = before < 2 && benefit > 0 && this.canAutoBurnReceipt(q);
                    if (burnsOnUse) benefit += harm(before);
                    // A teammate deliberately claimed this black or sent it openly for a return.
                    // Respect that choice over ordinary color progress when the skill can pay out.
                    if (intended && benefit > 0 && q.i !== viewer.i && role === viewer.role) {
                        const avoidedHarm = this.rulesVersion < 28 || burnsOnUse ? harm(before) : 0;
                        benefit = Math.max(benefit, avoidedHarm + campProgressValue(true, 1));
                    }
                }
                // A win ends the game. Charge the extra black and the risk to
                // the team's only collector only on the non-winning branch.
                let cost = roles[role] * (harm(before) * (1 - burnDiscount) * (1 - finish) - benefit);
                if (this.rulesVersion >= 131 && before < 2 && !sniperOnly && this.allowsBlackReactions(protectedIntel)) {
                    // 擊殺 adds one black without triggering another receipt or another 擊殺.
                    const risk = this.killChance(viewer, q, role);
                    if (risk) {
                        const loss = before === 1 ? this.lineupLoss(viewer, q, role) * (1 - urgency) : 0;
                        cost += roles[role] * risk * (1 - finish) * (harm(before + 1) + loss);
                    }
                }
                if (before >= 2) cost += roles[role] * this.lineupLoss(viewer, q, role) * (1 - urgency);
                if (this.rulesVersion >= 34 && before >= 2 && q.i !== viewer.i && role === viewer.role) {
                    // A weak faction read is a poor reason to risk eliminating an ally.
                    // Only the ambiguous probability mass is charged. A verified target adds no uncertainty.
                    cost += Math.min(roles[role], this.blackOpponentChance(role, roles)) * harm(before);
                }
                if (stake >= 2 && !burnsOnUse) {
                    const otherCollectors = this.players.filter((p) => p.i !== q.i && p.alive && (this.rulesVersion >= 54 ? this.atMatchPoint(p, role) : this.intelCount(p, campColors[role]) >= 2));
                    const onlyCollector = this.jointProb(viewer, (r) => r[q.i] === role && !otherCollectors.some((p) => r[p.i] === role));
                    cost += onlyCollector * (before >= 2 ? 12 : before === 1 ? 6 : 3) * (1 - finish);
                }
                if (role !== soyRole && before >= 2 && this.players.filter((p) => !p.alive).length >= 2) {
                    const last = this.jointProb(viewer, (r) => r[q.i] === role &&
                        !this.players.some((p) => p.i !== q.i && p.alive && r[p.i] === role));
                    // The last member is also the only collector; count the faction loss once.
                    const endValue = this.rulesVersion >= 54 && viewer.role === soyRole ? -factionWinValue : factionWinValue;
                    cost += (this.rulesVersion >= 23 ? endValue - harm(before) - (stake >= 2 ? 12 : 0) : 60) * last;
                }
                if (n && before < 2) {
                    const attacked = this.jointProb(viewer, (r) => r[q.i] === role && r[sender.i] !== role);
                    cost += attacked * (oneMore * harm(before + 1) + (this.rulesVersion < 12 && before === 0 ? twoMore * harm(2) : 0));
                }
                value += role === viewer.role ? -cost : cost;
            }
            const normal = (givenRole ? (roles[givenRole] ? value / roles[givenRole] : 0) : value) +
                this.loveThreat(viewer, q, givenRole, roles, factions);
            return before >= 2 ? normal + this.roundDeathChange(viewer, q, givenRole) : normal;
        }

        credibleWinningAlly(viewer, target) {
            if (target.i === viewer.i) return true;
            if (this.rulesVersion >= 82 && viewer.role === soyRole) return false;
            const inference = this.inferRoles(viewer);
            const odds = inference.probs[target.i];
            // Both factions and independents claim true intel. Look for evidence beyond
            // those claims before committing the faction's winning card to somebody else.
            return odds[viewer.role] >= 0.65 && (inference.dealPrior[target.i][viewer.role] === 1 ||
                inference.nonCollectionProbs[target.i][viewer.role] > 0.5);
        }

        roseOpportunity(rose, target) {
            const inference = this.inferRoles(rose);
            const odds = inference.probs[target.i], prior = inference.dealPrior[target.i];
            if (target.hero === '偽造師') {
                // Black counts toward this seat's victory, so use it only to finish a verified ally's win.
                return prior[rose.role] === 1 && this.oneFromWin(target, rose.role, '黑') ? 'win' : null;
            }
            const threat = campRoles.reduce((sum, role) => sum + (role !== rose.role &&
                this.oneFromWin(target, role, campColors[role]) ? odds[role] : 0), 0);
            if (threat >= 0.55) return 'threat';
            if (this.isBlocker(rose)) {
                if (this.rulesVersion < 49) return null;
                const advancing = campRoles.reduce((sum, role) => sum +
                    (this.winningProgress(target, role) === 1 ? odds[role] : 0), 0);
                return advancing >= 0.65 ? 'enemy' : null;
            }
            for (const rival of campRoles) {
                if (rival === rose.role) continue;
                if (!this.winningProgress(target, rival)) {
                    const lastRival = rose.role !== soyRole && prior[rival] === 1 && this.intelCount(target, '黑') === 2 &&
                        !this.players.some(p => p.alive && p.i !== target.i && inference.dealPrior[p.i][rival] > 0);
                    if (lastRival) return 'win';
                    continue;
                }
                // Require a fixed role or corroboration beyond the roster and collecting intel.
                if (prior[rival] === 1) return 'enemy';
                const support = inference.nonCollectionProbs[target.i][rival];
                if (support > prior[rival] && odds[rival] >= (this.rulesVersion >= 49 ? 0.65 : 0.9) &&
                    support >= (this.rulesVersion >= 49 ? 0.5 : 0.85)) return 'enemy';
            }
            return null;
        }

        rosePlacementValue(rose, target) {
            const protectedIntel = this.rulesVersion >= 49;
            const value = this.blackReceiptValue(rose, target, rose, undefined, protectedIntel);
            if (!protectedIntel || !this.isBlocker(rose) || target.hero === '偽造師') return value;
            // An independent gains time by putting lasting pressure on an actual collector.
            const odds = this.roleProbs(rose)[target.i];
            const advancing = campRoles.reduce((sum, role) => sum +
                (this.winningProgress(target, role) > 0 ? odds[role] : 0), 0);
            return value + 11 * advancing;
        }

        roseUseScores(rose, targets) {
            const black = rose.hand.filter(id => this.cards[id].color === '黑');
            const costs = black.map(id => this.handKeepValue(rose, id, true) * 0.4).sort((a, b) => a - b);
            const last = rose.roseUsesLeft === 1;
            const score = target => {
                if (!costs.length) return -Infinity;
                const opportunity = this.rulesVersion >= 48 ? this.roseOpportunity(rose, target) : 'enemy';
                if (!opportunity) return -Infinity;
                const value = this.rosePlacementValue(rose, target);
                const first = value - costs[0];
                const count = this.intelCount(target, '黑');
                const two = count < 2 && costs.length >= 2;
                if (this.rulesVersion < 48) {
                    const second = two ? Math.max(0, value - costs[1]) : 0;
                    return first + this.blackRate * second - (last ? 4 : 2);
                }
                if (first <= 0) return -Infinity;
                const canBurn = two && this.canAutoBurnReceipt(target) && (this.canUseReceiptSkill(target, '英雄本色') ||
                    (this.canUseReceiptSkill(target, '英雄') && this.drawableCount(target, 3) > 0) ||
                    (this.canUseReceiptSkill(target, '陽謀') && this.handSpace(target) > 0));
                const lethal = count === 2 || (count === 1 && two && !canBurn);
                if (this.rulesVersion === 48 && last && opportunity === 'enemy' && !lethal) return -Infinity;
                let second = 0;
                if (two && opportunity !== 'win') {
                    // Estimate the second receipt from the public board after the first.
                    // The top card is still hidden and each actual placement is scored again after resolution.
                    const placed = this.rulesVersion >= 49 ? this.cards[black[0]].roseId : black[0];
                    const after = canBurn ? target : { ...this.assumedPlayer(target), intel: [...target.intel, placed] };
                    second = Math.max(0, this.rosePlacementValue(rose, after) - costs[1]);
                }
                // A charge expires with the game. Save more early, but allow a non-lethal second use.
                const reserve = this.rulesVersion >= 49 ? (last ? 5 : 3) / Math.max(1, this.roundNo) :
                    campProgressValue(true, 0) * (last ? 1 : 0.5);
                return first + this.blackRate * second - (opportunity === 'enemy' ? reserve : reserve / 2);
            };
            return new Map(targets.map(target => [target.i, score(target)]));
        }

        endgameWeight(viewer) {
            if (this.rulesVersion < 121 || this.roundNo < this.roundLimit - 1 || viewer.role === soyRole) return 0;
            if (this.roundNo < this.roundLimit) return 0.16;
            // Follow run() across vacant seats. A death can make this the final turn.
            const first = this.firstSeat ?? this.opening?.firstSeat ?? 0;
            const n = this.players.length;
            let remaining = 0;
            for (let i = (this.turn + 1) % n; i !== first; i = (i + 1) % n)
                if (this.players[i].alive) remaining++;
            return 0.32 + 0.68 / (remaining + 1);
        }

        roundForecast(viewer) {
            // Reuse a seat's joint 3/3/2 hypotheses for all options in the same
            // decision. The inference cache changes with public events and private clues.
            const beliefs = this.inferRoles(viewer);
            this.roundForecasts ??= new WeakMap();
            let forecast = this.roundForecasts.get(beliefs);
            if (!forecast) {
                const counts = this.roundCounts();
                const deals = beliefs.weighted.map(({ roles, weight }) => {
                    const scores = intelStandings(counts, roles, this.rulesVersion);
                    const tie = this.roundTie(roles);
                    return { roles, weight, scores, tie, result: intelResult(scores, tie) };
                });
                forecast = { counts, deals, changes: new Map() };
                this.roundForecasts.set(beliefs, forecast);
            }
            return forecast;
        }

        lethalRoundBlack(target) {
            return this.rulesVersion >= 122 && target.alive && this.intelCount(target, '黑') === 2 && !this.canSnipeOwnBlack(target);
        }

        roundDeathChange(viewer, target, givenRole) {
            if (this.rulesVersion < 122 || !target.alive) return 0;
            return this.roundChange(viewer, target, 2, 1, givenRole);
        }

        roundScoreChange(viewer, target, color, amount = 1, givenRole) {
            if (color === '黑' && !(this.rulesVersion >= 124 && target.hero === '偽造師')) return amount > 0 && this.lethalRoundBlack(target) ?
                this.roundDeathChange(viewer, target, givenRole) : 0;
            if (this.rulesVersion >= 124 && this.specialScoringColor(target, color)) {
                // One card can move this seat toward either camp's three. Only its real camp scores it.
                return campRoles.reduce((sum, role, side) => {
                    if ((givenRole && givenRole !== role) || !this.advancesFaction(target, role, color)) return sum;
                    const chance = givenRole ? 1 : this.roleProbs(viewer)[target.i][role];
                    return sum + (chance && chance * this.roundChange(viewer, target, side, amount, role));
                }, 0);
            }
            return this.roundChange(viewer, target, colors.indexOf(color), amount, givenRole);
        }

        // One public count changes: red intel, blue intel, or the seat's death.
        roundChange(viewer, target, index, amount, givenRole) {
            if (givenRole === soyRole) return 0;
            const urgency = this.endgameWeight(viewer);
            if (!urgency) return 0;
            const { counts, deals, changes } = this.roundForecast(viewer);
            const seat = target.i;
            const key = (seat * 3 + index) * 2 + Number(amount < 0);
            let values = changes.get(key);
            if (!values) {
                const next = counts.slice();
                next[seat] = counts[seat].slice();
                next[seat][index] += amount;
                // A third intel or the loss of a final survivor ends play immediately.
                const wins = campRoles.map(role => index === 2 ? this.campSurvivors(role) === 1 :
                    amount > 0 && this.oneFromWin(target, role, colors[index]));
                const expected = [0, 0], mass = [0, 0];
                for (const { roles, weight, scores, tie, result } of deals) {
                    const side = campRoles.indexOf(roles[seat]);
                    if (side < 0 || wins[side] || !weight) continue;
                    const after = intelStandings(next, roles, this.rulesVersion);
                    const swing = intelResult(after, tie) - result;
                    // A change of result dominates a larger cushion. As turns run
                    // out, preserving a margin matters less than securing the lead.
                    const margin = (side === 0 ? 1 : -1) * (40 * (after[side][0] - scores[side][0]) +
                        11 * (after[side][1] - scores[side][1]) + 4 * (after[side][2] - scores[side][2]));
                    expected[side] += weight * (roundResultValue * swing + (1 - urgency) * margin);
                    mass[side] += weight;
                }
                const scale = urgency * (viewer.role === campRoles[0] ? 1 : -1);
                // Route predictions may already condition on the recipient's role.
                // Divide out its prior here so it is only applied once.
                values = [scale * (expected[0] + expected[1]), ...expected.map((v, i) => mass[i] ? scale * v / mass[i] : 0)];
                changes.set(key, values);
            }
            return values[givenRole ? 1 + campRoles.indexOf(givenRole) : 0];
        }

        thirdIntelValue(viewer, target, camp, campChance, independentChance, stakes) {
            if (this.rulesVersion < 47 || viewer.role !== camp || this.credibleWinningAlly(viewer, target))
                return campChance * stakes;
            // Price an uncorroborated delivery as ordinary progress, including the
            // opportunity cost when an independent takes our color out of play.
            return (campChance - (this.rulesVersion >= 82 ? 0 : independentChance)) * campProgressValue(true, 0);
        }

        factionTrueIntelValue(viewer, target, color, campChance, soyChance, settled = false, pending = false) {
            if (this.rulesVersion >= 82 && viewer.i === target.i && viewer.role === soyRole)
                return this.independentReceiptValue(viewer, color, false);
            const camp = campRoles[colors.indexOf(color)];
            const count = this.intelCount(target, color);
            const allied = viewer.role === camp;
            const deciding = count === 2;
            const urgency = this.endgameWeight(viewer);
            const stakes = deciding && (settled || urgency) ? (allied ? 1 : -1) * factionWinValue * (settled ? 1 : 0.8 * urgency) :
                this.rulesVersion >= 118 && viewer.role !== soyRole && !allied && count === 1 ? -32 : campProgressValue(allied, count);
            const regular = deciding && allied && !pending ?
                this.thirdIntelValue(viewer, target, camp, campChance, soyChance, stakes) : campChance * stakes;
            if (urgency) {
                const other = campRoles[1 - colors.indexOf(color)];
                const oppositeChance = Math.max(0, 1 - campChance - soyChance);
                return regular + (campChance ? campChance * this.roundScoreChange(viewer, target, color, 1, camp) : 0) +
                    (oppositeChance ? oppositeChance * this.roundScoreChange(viewer, target, color, 1, other) : 0);
            }
            if (!this.soyTeam || !soyChance) return regular;
            // Only the third team prices its tactical third or its balanced fifth as a finish.
            if (viewer.role !== soyRole) return regular - soyChance * this.soyIntelGain(target, color) / 4;
            const trusted = !settled || pending || !this.soyFinisher(target, color) || this.credibleWinningAlly(viewer, target);
            return regular + soyChance * this.soyIntelGain(target, color, settled && trusted);
        }

        bladeSetupValue(blade, target, color, givenRole) {
            if (this.rulesVersion < 47 || blade.i === target.i || !this.hasSkill(blade, '密令') ||
                (this.soyTeam && blade.role === soyRole ? !this.advancesFaction(target, blade.role, color) : campColors[blade.role] !== color) || (givenRole && givenRole !== blade.role)) return 0;
            const remaining = this.victoryThreshold(target) - (blade.role === soyRole ? this.intelCount(target, color) : this.winningProgress(target, blade.role));
            if (remaining < 2) return 0;
            const ally = this.allyProb(blade, target);
            if (this.rulesVersion < 69 && ally < 0.6) return 0;
            // 密令 has to address another seat. The second card creates a finishing
            // target; the first starts one. Neither outweighs an immediate personal win.
            const confidence = this.rulesVersion >= 69 ? this.supportMargin(blade, target) : 1;
            return (givenRole ? 1 : ally) * confidence * (remaining === 2 ? 9 : 6.75);
        }

        // A transmission can prepare a collector without spending a placement.
        deliverySetupValue(viewer, target, color, sender, givenRole) {
            const blade = this.bladeSetupValue(viewer, target, color, givenRole);
            const role = viewer.role;
            if (this.rulesVersion < 117 || this.canPlaceOnSelf('鬼手') || !sender || color === '黑' || role === soyRole ||
                (givenRole && givenRole !== role) || !this.advancesFaction(target, role, color)) return blade;
            const count = this.winningProgress(target, role);
            if (count >= this.victoryThreshold(target) - 1) return blade;
            if (this.rulesVersion >= 144) {
                const chance = this.placementSetupChance(viewer, target);
                return Math.max(blade, campProgressValue(true, 2) * chance);
            }
            let support = 0;
            for (const ghost of this.players) {
                if (ghost.i === target.i || !this.hasSkill(ghost, '鬼手') || ghost.usedOnce.鬼手 || !this.finishingPlacement(ghost)) continue;
                if (this.credibleWinningAlly(viewer, ghost)) support = Math.max(support, this.allyProb(viewer, ghost));
            }
            if (!support || !this.credibleWinningAlly(viewer, target)) return blade;
            // 密令 and 鬼手 are two ways to deliver the same final intel.
            const gain = campProgressValue(true, count + 1) - campProgressValue(true, count);
            return Math.max(blade, gain * support * (givenRole ? 1 : this.allyProb(viewer, target)));
        }

        recipientOutcomeValue(viewer, q, color, sender, givenRole) {
            if (this.specialScoringColor(q, color))
                return this.specialIntelValue(viewer, q, color, givenRole) + this.deliverySetupValue(viewer, q, color, sender, givenRole) +
                    this.roundScoreChange(viewer, q, color, 1, givenRole);
            if (this.isBlocker(viewer)) return this.blockerIntelValue(viewer, q, color, givenRole, false, true, sender);
            if (this.rulesVersion >= 3 && color === '黑') return this.blackReceiptValue(viewer, q, sender, givenRole);
            if (q.i === viewer.i) {
                if (this.endgameWeight(viewer))
                    return this.factionTrueIntelValue(viewer, q, color, Number(color === campColors[viewer.role]), 0, true);
                const value = this.selfIntelValue(viewer, color) + this.deliverySetupValue(viewer, q, color, sender, givenRole);
                if (sender && sender.i !== viewer.i && color === '黑' && this.intelCount(viewer, '黑') === 0 &&
                    (this.canUseReceiptSkill(viewer, '英雄本色') || this.canUseReceiptSkill(viewer, '陽謀'))) return value + 6.5;
                return value;
            }
            const pr = this.roleProbs(viewer)[q.i];
            if (color === '黑') {
                const danger = this.intelCount(q, '黑');
                if (this.allyProb(viewer, q) >= 0.72) {
                    return danger >= 2 ? -40 : (danger ? -15 : -8.5) + (this.canUseReceiptSkill(q, '英雄') ? 4.5 : 0);
                }
                const attack = this.attackTargetScore(viewer, q);
                return pr.打醬油 && this.bystanderWouldWinWith(q, color) ? attack * (1 - pr.打醬油) - 30 * pr.打醬油 : attack;
            }
            const camp = color === '紅' ? '潛伏戰線' : '軍情處';
            if (this.rulesVersion >= 54) {
                const fit = givenRole ? Number(givenRole === camp) : pr[camp];
                const soy = givenRole ? Number(givenRole === soyRole) : pr[soyRole];
                return this.factionTrueIntelValue(viewer, q, color, fit, soy) + this.deliverySetupValue(viewer, q, color, sender, givenRole);
            }
            const count = this.intelCount(q, color);
            const progress = campProgressValue(!this.doesCampWinBeatViewer(viewer, q, camp), count);
            const fit = givenRole ? Number(givenRole === camp) : pr[camp];
            if (this.rulesVersion >= 47 && count === 2 && viewer.role === camp)
                return this.thirdIntelValue(viewer, q, camp, fit, givenRole ? Number(givenRole === '打醬油') : pr.打醬油, progress);
            let value = fit * progress;
            if (this.rulesVersion < 15 && pr.打醬油 && this.heroCollectsColorAsBystander(q.hero, color)) {
                value -= pr.打醬油 * (this.bystanderWouldWinWith(q, color) ? 32 : 4);
            }
            return value + this.bladeSetupValue(viewer, q, color, givenRole);
        }

        settledIntelValue(viewer, target, color, sender, givenRole, alreadyPending = false) {
            if (this.specialScoringColor(target, color)) return this.recipientOutcomeValue(viewer, target, color, sender, givenRole);
            if (this.rulesVersion >= 54 && color !== '黑') {
                if (this.intelCount(target, color) !== 2 && !this.soyFinisher(target, color))
                    return this.recipientOutcomeValue(viewer, target, color, sender, givenRole);
                const camp = campRoles[colors.indexOf(color)], odds = this.roleProbs(viewer)[target.i];
                return this.factionTrueIntelValue(viewer, target, color, givenRole ? Number(givenRole === camp) : odds[camp],
                    givenRole ? Number(givenRole === soyRole) : odds[soyRole], true, alreadyPending);
            }
            if (this.rulesVersion >= 23 && (!this.isBlocker(viewer) || this.rulesVersion >= 37) &&
                color !== '黑' && this.intelCount(target, color) === 2) {
                const camp = campRoles[colors.indexOf(color)];
                const chance = givenRole ? Number(givenRole === camp) : this.roleProbs(viewer)[target.i][camp];
                const stakes = viewer.role === camp ? factionWinValue : -factionWinValue;
                if (this.rulesVersion < 47 || viewer.role !== camp || alreadyPending) return stakes * chance;
                const neutral = givenRole ? Number(givenRole === '打醬油') : this.roleProbs(viewer)[target.i].打醬油;
                return this.thirdIntelValue(viewer, target, camp, chance, neutral, stakes);
            }
            return this.recipientOutcomeValue(viewer, target, color, sender, givenRole);
        }

        lockTargetScore(p, q, remainingHand) {
            if (!q || !q.alive || q.i === p.i || this.lockedSeats.has(q.i)) return -30;
            const nxt = this.nextSeat(p.i, 1, (x) => x.i === p.i || !this.luredSeats.has(x.i));
            const hasBlackDirect = remainingHand.some((id) => this.cards[id].color === '黑' && this.cards[id].delivery === '直達');
            const hasBlackOpen = remainingHand.some((id) => this.cards[id].color === '黑' && this.cards[id].delivery === '文本');
            const hasBlackCipher = remainingHand.some((id) => this.cards[id].color === '黑' && this.cards[id].delivery === '密電');

            let best = -20;
            // Plan A: Offensive lock with Black follow-up
            if (hasBlackDirect || hasBlackOpen || (hasBlackCipher && nxt?.i === q.i)) {
                const reachWeight = hasBlackDirect || hasBlackOpen ? 1.0 : 0.85;
                best = Math.max(best, 3.6 + reachWeight * this.attackTargetScore(p, q, { lethalBonus: true, checkJiuji: true }));
            } else if (hasBlackCipher) {
                best = Math.max(best, 1.4 + 0.55 * this.attackTargetScore(p, q, { lethalBonus: true, checkJiuji: true }));
            }

            // Plan B: Escort lock on teammate / co-winner to guarantee delivery & immunize against 調虎離山
            const pAlly = this.allyProb(p, q);
            const prQ = this.roleProbs(p)[q.i];
            if (pAlly >= 0.6 && (prQ.打醬油 || 0) * this.bystanderDangerScore(q) < 6) {
                for (const col of ['紅', '藍']) {
                    const campOfCol = col === '紅' ? '潛伏戰線' : '軍情處';
                    if (this.rulesVersion >= 54 ? !this.advancesFaction(q, p.role, col) : this.doesCampWinBeatViewer(p, q, campOfCol)) continue;
                    if (this.soyTeam && p.role === soyRole && !this.soyIntelGain(q, col)) continue;
                    const pFit = this.rulesVersion < 54 && p.role === soyRole ? prQ[campOfCol] : pAlly;
                    if (pFit < 0.6) continue;
                    const hasDirectCol = remainingHand.some((id) => this.cards[id].color === col && this.cards[id].delivery === '直達');
                    const hasNextCol = nxt?.i === q.i && remainingHand.some((id) => this.cards[id].color === col);
                    if (!hasDirectCol && !hasNextCol) continue;
                    const qCnt = this.intelCount(q, col);
                    const escort =
                        qCnt >= 2
                            ? 16.0 * pFit
                            : hasNextCol && !hasDirectCol
                              ? (10.8 + qCnt * 2.5) * pFit
                              : qCnt === 1
                                ? 10.2 * pFit
                                : 6.5 * pFit;
                    best = Math.max(best, escort);
                }
            }
            return best;
        }

        canExchangeProbe(actor) {
            return this.rulesVersion >= 61 && this.hasSkill(actor, '探底');
        }

        probeEffectCount(actor) {
            return this.rulesVersion >= 59 && this.rulesVersion < 61 && this.hasSkill(actor, '拷問') ? 2 : 1;
        }

        canDrawForInterrogation(actor) {
            return this.rulesVersion === 60 && this.turn === actor.i && this.hasSkill(actor, '拷問') &&
                actor.lastInterrogationDrawTurn !== this.turnNo;
        }

        canInterrogate(actor, target) {
            return this.interrogationReady(actor, target) && this.canTargetWithSkill(actor, target, '拷問');
        }

        interrogationCount(actor, available, beforeProbe = false) {
            // Playing 試探 frees one slot. Excess cards need only be discarded at the end of the turn.
            return Math.min(this.interrogationTheftCount, available, this.handSpace(actor) + Number(beforeProbe));
        }

        // Other seats can estimate an interrogation without seeing the actor's private target list.
        interrogationReady(actor, target) {
            if (this.rulesVersion < 61 || !this.hasSkill(actor, '拷問') || !target.alive) return false;
            if (this.rulesVersion === 61) return true;
            if (this.turn !== actor.i) return false;
            // v62 and v81 count successful thefts separately for each target.
            if (this.rulesVersion === 62 || this.rulesVersion >= 81) return target.lastInterrogatedTurn !== this.turnNo;
            return actor.lastInterrogationTurn !== this.turnNo;
        }

        factionProbeValue(viewer, actor, target) {
            const castle = this.hasSkill(target, '城府') ? this.drawableCount(target, 2) : 0;
            const hand = target.hand.length + castle;
            const stock = this.drawStock - castle;
            const count = this.probeEffectCount(actor);
            const draws = Math.min(count, this.handLimit - hand, stock);
            const exchanges = this.hasSkill(target, '調香') ? Math.min(count, stock) - draws : 0;
            const drawValue = draws * 4 + exchanges * 2;
            let discard = 0;
            for (let i = 0; i < Math.min(count, hand); i++) discard += 4.5 + (hand - i <= 2 ? 2 : 0);
            if (viewer.i === actor.i && this.isBlocker(viewer)) {
                // Everyone discards for a neutral actor. 城府 may first replenish the target's hand.
                return discard * (1 - castle) + (hand && !castle ? this.playerWinDanger(viewer, target) * 0.35 : 0);
            }

            const odds = this.roleProbs(viewer)[target.i];
            let value = 0, sameCamp = 0;
            for (const role of this.factions) {
                if (!odds[role]) continue;
                let same = 0;
                if (this.rulesVersion >= 54 || role !== soyRole) {
                    same = viewer.i === actor.i ? (viewer.role === role ? odds[role] : 0) :
                        this.jointProb(viewer, roster => roster[actor.i] === role && roster[target.i] === role);
                }
                sameCamp += same;
                const alignment = this.rulesVersion >= 54 ? (role === viewer.role ? 1 : -1) :
                    target.i === viewer.i || role === viewer.role && role !== soyRole ? 1 : role === soyRole ? -0.35 : -1;
                const progress = this.rulesVersion >= 54 ? this.winningProgress(target, role) : this.intelCount(target, campColors[role]);
                const pressure = hand ? progress + 0.5 * this.loveThreat(viewer, target, role, odds) : 0;
                value += alignment * (odds[role] * castle * 3 + same * drawValue -
                    (odds[role] - same) * (discard + pressure));
            }
            const actorAlly = this.allyProb(viewer, actor);
            const actorSpace = this.handSpace(actor) + Number(viewer.i === actor.i);
            if (this.interrogationReady(actor, target)) {
                // The target discards first. Once the role is known, decline theft from an ally.
                const take = Math.min(this.interrogationTheftCount, actorSpace, Math.max(0, hand - 1));
                value += (2 * actorAlly - 1) * (1 - sameCamp) * take * 6.5;
                if (this.rulesVersion >= 63 && take > 0)
                    value += (2 * actorAlly - 1) * (1 - sameCamp) * 3.5 * Math.min(this.interrogationDrawCount, Math.max(0, actorSpace - take), stock);
            } else if (this.rulesVersion < 59 && this.hasSkill(actor, '拷問') && actorSpace > 0) {
                const canSteal = sameCamp * Number(hand + Number(draws) > 0) + (1 - sameCamp) * Number(hand > 1);
                const extra = Math.min(this.interrogationDrawCount, actorSpace - 1, stock);
                value += canSteal * (3.5 * (actorAlly - this.allyProb(viewer, target)) + extra * (2 * actorAlly - 1) * 3.5);
            }
            if ((this.canDrawForInterrogation(actor) || (this.hasSkill(actor, '隔牆有耳') && actor.lastEavesdropTurn !== this.turnNo)) &&
                actorSpace > 0 && stock > 0) {
                value += (2 * actorAlly - 1) * 3.5;
            }
            return value;
        }

        probeEffectValue(viewer, actor, target, spec, anticipateReveal = false) {
            if (this.rulesVersion >= 32) return this.factionProbeValue(viewer, actor, target);
            const helps = !this.doesCampWinBeatViewer(viewer, target, spec.targetRole);
            const ally = this.allyProb(viewer, target);
            const steal = this.rulesVersion < 16 && this.hasSkill(actor, '拷問') && target.hand.length && this.handSpace(actor) > 0
                ? 3.5 * (this.allyProb(viewer, actor) - ally)
                : 0;
            const canDraw = this.rulesVersion < 5 || this.drawableCount(target, 1) > 0;
            if (this.rulesVersion < 16 && this.hasSkill(target, '城府') && (!target.concealed || anticipateReveal)) {
                return (canDraw ? (2 * ally - 1) * 3.5 : 0) + steal;
            }

            const hit = this.roleProbs(viewer)[target.i][spec.targetRole];
            const count = this.intelCount(target, campColors[spec.targetRole]);
            const pressure = 0.5 * this.loveThreat(viewer, target, spec.targetRole);
            const discard = target.hand.length ? 4.5 + (target.hand.length <= 2 ? 2 : 0) + count + pressure : 0;
            const material = spec.effect === 'draw' ? Number(canDraw) * (4 + pressure) : -discard;
            let value = hit * (helps ? material : -material);
            if (this.rulesVersion < 9 && !this.publicClues[target.i].confirmed) {
                value += hit * (helps ? -(5.5 + count) : 2.5);
                if (this.rulesVersion >= 3) {
                    const otherColor = spec.targetRole === campRoles[0] ? '藍' : '紅';
                    value += (1 - hit) * (helps ? 2.5 : -(5.5 + this.intelCount(target, otherColor)));
                }
            }
            if (this.rulesVersion >= 16) {
                const castleDraw = this.hasSkill(target, '城府') ? this.drawableCount(target, 2) : 0;
                value += castleDraw * (2 * ally - 1) * 3;
                const interrogates = this.hasSkill(actor, '拷問');
                if (interrogates || this.hasSkill(actor, '隔牆有耳')) {
                    const actorAlly = this.allyProb(viewer, actor);
                    let chance = 1, space = this.handSpace(actor) + 1; // Playing the probe opens one slot.
                    if (interrogates && this.rulesVersion >= 17) {
                        const before = target.hand.length + castleDraw;
                        const afterHit = before + (spec.effect === 'discard' ? -1 : Number(canDraw));
                        chance = (1 - hit) * Number(before > 0) + hit * Number(afterHit > 0);
                        space--; // The stolen card enters the hand before the bonus draw.
                        value += chance * (3.5 * (actorAlly - ally) + 0.5 * this.loveThreat(viewer, target));
                    }
                    const draws = Math.min(interrogates ? this.interrogationDrawCount : 1, space, this.drawStock);
                    value += chance * draws * (2 * actorAlly - 1) * 3.5;
                }
            }
            return value + steal;
        }

        saveInterrogation(p) {
            // Paying the probe frees one slot. With fewer than two free now,
            // a two-card theft would crowd out both bonus draws.
            return this.rulesVersion >= 94 && this.interrogationDrawCount > 0 && this.turn === p.i && this.hasSkill(p, '拷問') && this.handSpace(p) < 2;
        }

        conditionalProbeScore(p, q, spec) {
            const odds = this.roleProbs(p)[q.i];
            const eavesdrop = this.rulesVersion >= 118 && p.role !== soyRole ? this.eavesdropValue(p, q, spec) : 0;
            const castle = this.hasSkill(q, '城府') ? this.drawableCount(q, 2) : 0;
            const hand = q.hand.length + castle, ally = this.isBlocker(p) ? 0 : odds[p.role];
            const inquiry = !spec;
            let value;
            if (inquiry) {
                value = this.inquiryTargetScore(p, q);
            } else {
                const draw = spec.effect === 'draw';
                const hit = odds[spec.targetRole];
                const learn = this.rulesVersion >= 93 && informativeProbe(hit);
                const balance = this.rulesVersion >= 141 && this.isBlocker(p);
                const support = balance ? this.independentHandSupport(p, q, spec.targetRole) > 0 : spec.targetRole === p.role;
                const helpful = draw === support;
                const effective = draw ? hand < this.handLimit : hand > 0;
                // Even a known miss can open 拷問 without helping the target.
                const steal = this.rulesVersion >= 94 && !hit && hand && ally < 0.5 && this.canInterrogate(p, q);
                if (!learn && !steal && (!helpful || !hit || !effective)) return -30 + eavesdrop;
                const progress = this.winningProgress(q, spec.targetRole);
                // A close read is worth up to a two-card hand's discard cost.
                // Charge the expected loss for supplying a rival or searching an ally.
                const information = 4 * hit * (1 - hit) * ((learn ? 7 : 4) + progress);
                const material = !effective ? 0 : draw ? 5 * this.handGain(q, 1, hand) : 5 + (hand <= 2 ? 2 : 0) + progress;
                const urgency = balance ? 1 + Math.abs(this.independentLead(p, spec.targetRole)) / 2 : 1;
                value = information + (helpful ? hit : -hit) * material * urgency;
            }
            value += castle * (2 * ally - 1) * 3;
            if (this.saveInterrogation(p)) {
                // A known collector can still be disarmed now. Do not spend
                // another probe on them after a successful theft this turn.
                const urgent = hand && this.canInterrogate(p, q) && this.rivalFinishChance(p, q) > 0.5;
                if (!urgent) return Math.min(0, value);
            }
            if (this.canInterrogate(p, q)) {
                if (this.rulesVersion >= 140) {
                    // Count every card taken from a non-ally, even the ninth. Only a hit changes the target's hand.
                    const hit = spec && spec.targetRole !== p.role ? odds[spec.targetRole] : 0;
                    const after = spec?.effect === 'discard' ? Math.max(0, hand - 1) : Math.min(this.handLimit, hand + 1);
                    const take = n => this.interrogationCount(p, n, true);
                    value += 5 * ((1 - ally - hit) * take(hand) + hit * take(after));
                } else {
                    const space = this.handSpace(p) + 1;
                    const take = Math.min(this.interrogationTheftCount, space, Math.max(0, hand - Number(spec?.effect === 'discard')));
                    if (take) value += (1 - ally) * (take * 2 + this.handGain(p, take, this.handLimit - space) * 3 +
                        Math.min(this.interrogationDrawCount, space - take) * 3.5);
                }
            }
            return value + eavesdrop;
        }

        eavesdropValue(p, target, spec) {
            let value = 0;
            for (const listener of this.players) {
                if (!this.hasSkill(listener, '隔牆有耳')) continue;
                const odds = this.roleProbs(p)[listener.i];
                const ally = odds[p.role], rival = this.blackOpponentChance(p.role, odds);
                // Payment and the target's probe effect both precede the free draw.
                const held = listener.hand.length - Number(listener.i === p.i);
                let gain = this.handGain(listener, 1, held);
                if (listener.i === target.i && spec) {
                    const after = Math.max(0, held + (spec.effect === 'draw' ? 1 : -1));
                    gain += odds[spec.targetRole] * (this.handGain(listener, 1, after) - gain);
                }
                // A new enemy response can stop our send; even an eighth card
                // can be spent in this contest. Confirmed friendly draws help.
                value += (5 * ally - 8 * rival) * gain;
            }
            return value;
        }

        probeTargetScore(p, q, spec) {
            if (!q || !q.alive || q.i === p.i) return -30;
            if (this.rulesVersion >= 80) return this.conditionalProbeScore(p, q, spec);
            if (this.rulesVersion >= 32) {
                const information = this.isBlocker(p) ? 0 : this.inquiryTargetScore(p, q);
                if (this.rulesVersion >= 70 && this.hasSkill(p, '密令') && p.role !== soyRole &&
                    !this.alivePlayers().some(r => r !== p && this.ally(p, r)) &&
                    p.hand.some(id => this.cards[id].name === '退回' ||
                        (this.cards[id].delivery === '直達' && this.cards[id].color === campColors[p.role]))) {
                    // A probe before sending can reveal a partner without committing a direct.
                    return information + this.factionProbeValue(p, p, q) +
                        this.allyProb(p, q) * information;
                }
                return information + this.factionProbeValue(p, p, q);
            }
            if (this.isBlocker(p)) {
                // A probe can strip a collector's hand. Learning their camp does not change whom to block.
                const value = this.probeEffectValue(p, p, q, spec, true);
                const pressure = spec.effect === 'discard' && q.hand.length && (this.rulesVersion >= 16 || !this.hasSkill(q, '城府'))
                    ? this.roleProbs(p)[q.i][spec.targetRole] * this.playerWinDanger(p, q) : 0;
                return value + pressure;
            }
            const hit = this.roleProbs(p)[q.i][spec.targetRole];
            const hasFollowUp = p.hand.some((id) => this.cards[id].name === '鎖定');
            const progress = this.intelCount(q, campColors[spec.targetRole]);
            const uncertainty = this.rulesVersion < 16 && this.hasSkill(q, '城府') ? 0 : 4 * hit * (1 - hit);
            const info = uncertainty * ((this.rulesVersion >= 9 ? 6 : 2.8) + (hasFollowUp ? 1.5 : 0) + Math.min(2, progress) * 1.8);
            const gain = this.rulesVersion >= 5 ? this.drawableCount(q, 2) : 2;
            const freeDraw = q.concealed && this.hasSkill(q, '就計') ? gain * (2 * this.allyProb(p, q) - 1) : 0;
            return this.probeEffectValue(p, p, q, spec, true) + info + freeDraw;
        }

        inquiryTargetScore(actor, target) {
            const odds = this.roleProbs(actor)[target.i];
            const uncertainty = 1 - Math.max(...Object.values(odds));
            const progress = Math.max(this.intelCount(target, '紅'), this.intelCount(target, '藍'));
            return uncertainty * (12 + 2 * Math.min(2, progress) + this.loveThreat(actor, target, undefined, odds));
        }

        lovePreventionValue(actor, target, saved = null) {
            const black = this.intelCount(target, '黑');
            if (!black || target.hero === '偽造師') return 0;
            const order = this.orderFrom(actor.i);
            const autoBurns = this.turnBurnSkill(target) ? Number(this.burnableIntel(target, '黑').length > 0) +
                Number(!!target.roseBurnPending && this.firstRoseIntel(target) != null) : 0;
            const odds = this.roleProbs(actor);
            const progress = this.winningProgress(target, actor.role);
            const rival = campRoles.find(role => role !== actor.role);
            const exposed = order.filter(p => p.hero !== '偽造師' && this.intelCount(p, '黑') > 0);
            const allies = seats => Math.max(1, seats.reduce((sum, p) => sum + odds[p.i][actor.role], 0));
            const alliedSeats = allies(order), exposedAllies = allies(exposed);
            // After saving one two-black seat, a rival can redirect a lethal
            // placement to another, even if they never targeted that seat before.
            const redirected = saved && black === 2 ?
                1 / allies(exposed.filter(p => p.i !== saved.i && this.intelCount(p, '黑') === 2)) : 0;
            const ordinaryRisk = 1 - 0.5 * Math.max(0, ...order.filter(p => this.hasSkill(p, '狙擊') && p.sniperUsesLeft > 0 && this.answersReceipt(p, target))
                .map(p => odds[p.i][actor.role]));
            const hostility = p => this.rulesVersion >= 54 ? 1 - odds[p.i][actor.role] :
                odds[p.i][rival] + (progress >= 2 ? odds[p.i].打醬油 : 0);
            const focus = (p, seats) => {
                const clues = this.publicClues[p.i];
                const history = (1 + clues.hostile[target.i] + (clues.blackAttacks?.[target.i] || 0)) / seats;
                return Math.min(1, Math.max(history, redirected));
            };
            // 英雄本色 can add black during any transmission, including the rest of Beauty's own turn.
            const reactions = order.filter(p => p.i !== target.i && this.hasSkill(p, '英雄本色'))
                .map(p => (this.rulesVersion >= 114 && actor.role !== soyRole ? odds[p.i][rival] : hostility(p)) *
                    focus(p, exposedAllies) * this.blackRate / order.length * ordinaryRisk);
            // 擊殺 can turn a single incoming black into two, but cannot initiate an attack.
            const followUp = this.rulesVersion >= 116 && actor.role !== soyRole ? ordinaryRisk * Math.max(0,
                ...order.filter(p => p.i !== target.i && this.hasSkill(p, '擊殺')).map(p => odds[p.i][rival])) : 0;
            let none = 1, one = 0, needed = 3 - black;
            // Track zero and exactly one additional black. A rose can deliver two in the same activation.
            const incoming = (atLeastOne, atLeastTwo = 0) => {
                atLeastTwo += (atLeastOne - atLeastTwo) * followUp;
                one = one * (1 - atLeastOne) + none * (atLeastOne - atLeastTwo);
                none *= 1 - atLeastOne;
            };
            for (const [index, p] of order.entries()) {
                if (index && p.i === target.i && autoBurns) {
                    if (autoBurns >= black) break;
                    // Two blacks drop to one. Paths that took a third before this draw are already lethal.
                    one = 0;
                    needed = 2;
                }
                for (const chance of reactions) incoming(chance);
                if (!index || p.i === target.i) continue;
                const hand = Math.min(this.handLimit, p.hand.length + this.drawableCount(p, 2));
                const direct = 1 - (1 - this.blackDirectRate) ** hand;
                const delivery = direct * (this.hasSkill(p, '密令') ? 1 : sendMix.直達.rival[2]);
                const swap = order[(index + 1) % order.length].i === target.i ?
                    1 - (1 - this.swapRate * this.swapColorRates[2]) ** Math.max(0, hand - 1) : 0;
                const send = (delivery + (1 - delivery) * swap) * focus(p, alliedSeats) * ordinaryRisk;
                let first = 0, second = 0;
                if (this.rulesVersion >= 59) first = this.protectedPlacementChance(p) * focus(p, exposedAllies);
                else if (this.hasSkill(p, '擊殺')) first = focus(p, exposedAllies);
                if (this.rulesVersion < 59 && this.hasSkill(p, '血染玫瑰') && p.roseUsesLeft > 0 && hand) {
                    const noBlack = (1 - this.blackRate) ** hand;
                    const oneBlack = hand * this.blackRate * (1 - this.blackRate) ** (hand - 1);
                    first = (1 - noBlack) * focus(p, exposedAllies);
                    second = this.blackRate * Math.max(0, 1 - noBlack - oneBlack) * focus(p, exposedAllies);
                }
                // The same rival can place skill intel and still make their normal transmission.
                if (this.rulesVersion >= 113 && first && actor.role !== soyRole) {
                    // Against a teammate only the opposing camp can place a Rose. Both can still send black.
                    const placement = odds[p.i][rival] * first;
                    incoming(placement + (hostility(p) - placement) * send, placement * send);
                } else incoming(hostility(p) * (first + (1 - first) * send), hostility(p) * (second + (first - second) * send));
                const deal = 1 - (1 - this.massDealRate) ** hand;
                incoming(hostility(p) * deal * this.blackRate * ordinaryRisk);
            }
            const lethal = Math.max(0, 1 - none - (needed === 2 ? one : 0));
            return lethal * (this.blackIntelHarm(2, progress) - this.blackIntelHarm(1, progress));
        }

        supportMargin(actor, target) {
            // A mistaken gift helps a rival more than an independent collector.
            const ally = this.allyProb(actor, target);
            const rival = this.blackOpponentChance(actor.role, this.roleProbs(actor)[target.i]);
            return ally - rival - 0.5 * Math.max(0, 1 - ally - rival);
        }

        burnTargetScore(actor, q, skill) {
            if (!q?.alive) return -30;
            const blacks = this.burnableIntel(q, '黑', skill, actor);
            if (!blacks.length) return -30;
            const b = this.intelCount(q, '黑');
            const love = this.rulesVersion >= 31 && skill === '愛情';
            const priority = love && blacks.some(id => this.cards[id].protectedIntel) ? 1 : 0;
            if (this.isBlocker(actor)) {
                if (q.i === actor.i) {
                    if (this.pursuingHeroMission(actor) && actor.hero === '大美女' && b >= 2) return 35 + priority;
                    return 10 + 3 * b + priority;
                }
                return love ? -Infinity : -8;
            }
            const cover = this.rulesVersion >= 99 && b >= 2 && q.i !== actor.i ?
                this.roleProbs(actor)[q.i][soyRole] * this.independentDefenseValue(actor, q) : 0;
            if (love && this.rulesVersion >= 43) {
                const ally = this.allyProb(actor, q);
                if (this.rulesVersion < 69 && ally < 0.6) return -Infinity;
                const progress = this.winningProgress(q, actor.role);
                const protectedUntilLove = !!priority && !(this.rulesVersion >= 53 && b === 1 && q.roseBurnPending && this.firstRoseIntel(q) != null);
                // Spending this turn's 愛情 elsewhere leaves no second use for ourselves.
                const selfRescue = this.rulesVersion >= 104 && b === 2 && actor.i === q.i;
                const discount = selfRescue ? 0 : this.turnBurnDiscount(q, b - 1, protectedUntilLove);
                const danger = this.blackIntelHarm(b - 1, progress) / 2 * (1 - discount);
                // Buying a safe receipt also buys another opportunity to use a black-receipt skill.
                const reward = this.blackSkillBenefit(actor, q, actor.role);
                const freeBurn = b === 1 && this.canAutoBurnReceipt(q);
                let future = Math.min(campProgressValue(true, 1), reward) * (freeBurn ? 0.5 : 1);
                // Value next turn's 愛情 like clearing a teammate's second black.
                if (this.rulesVersion >= 104 && b === 2 && this.hasSkill(q, '愛情'))
                    future += this.blackIntelHarm(1, 0) / 2;
                if (this.hasSkill(q, '狙擊') && q.sniperUsesLeft) {
                    const shotValue = campProgressValue(true, 0) / 3;
                    future += q.sniperUsesLeft * shotValue;
                    if (this.rulesVersion >= 52) {
                        const ready = campRoles.filter(role => role !== actor.role).flatMap(role =>
                            this.matchPointSeats(role).map(i => ({ i, role })));
                        if (ready.length) future += shotValue * this.jointProb(actor, roles => ready.some(q => roles[q.i] === q.role));
                    }
                }
                const readyAlly = includeSelf => Math.max(0, ...this.alivePlayers()
                    .filter(p => (includeSelf || p.i !== q.i) && this.atMatchPoint(p, actor.role))
                    .map(p => this.allyProb(actor, p)));
                const confidence = probability => this.rulesVersion >= 69 ? probability : Number(probability >= 0.6);
                const handPlacement = this.finishingPlacement(q);
                if (handPlacement && q.hand.length)
                    future += campProgressValue(true, 0) * confidence(readyAlly(this.canPlaceOnSelf(handPlacement)));
                if (this.rulesVersion >= 47) {
                    // A forger uses black toward victory and cannot die from it. Help another ally first.
                    if (q.hero === '偽造師') return 0;
                    const matchPoint = this.atMatchPoint(q, actor.role);
                    const race = matchPoint ? campProgressValue(true, 1) : 4.5 * progress;
                    const directKill = this.rulesVersion >= 98 && this.rulesVersion < 116 && this.hasSkill(q, '擊殺') && !q.usedOnce.擊殺;
                    const placement = this.protectedPlacementChance(q);
                    if (directKill || placement) {
                        const exposed = this.alivePlayers().filter(p => p.i !== q.i &&
                            (directKill || (p.hero !== '偽造師' && this.intelCount(p, '黑') >= 2)));
                        const threat = Math.max(0, ...exposed.map(p => this.blackOpponentChance(actor.role, this.roleProbs(actor)[p.i])));
                        future += campProgressValue(true, 0) * (directKill ? 1 : placement) * confidence(threat);
                    }
                    if (this.hasSkill(q, '密令') && q.hand.length)
                        future += campProgressValue(true, 0) / 2 * confidence(readyAlly(false));
                    // A burn buys one more safe receipt. Count overlapping skill
                    // benefits only once when valuing the seat it protects.
                    if (this.rulesVersion >= 105 && b === 2)
                        future = this.lineupLoss(actor, q, actor.role, { skillValue: 2 * future }) / 2;
                    // Once recognized, rank teammates mainly by what the burn preserves.
                    let prevention = this.rulesVersion >= 53 ? this.lovePreventionValue(actor, q) : 0;
                    if (this.rulesVersion >= 104 && b === 2) {
                        for (const other of this.alivePlayers()) {
                            if (other.i === q.i || this.intelCount(other, '黑') !== 2) continue;
                            const chance = this.allyProb(actor, other);
                            if (chance) prevention -= chance * (this.lovePreventionValue(actor, other, q) -
                                this.lovePreventionValue(actor, other));
                        }
                    }
                    if (this.rulesVersion >= 70 && b === 1 && this.turnBurnSkill(q) && !protectedUntilLove) {
                        // If it will clear for free, only the risk before that draw
                        // warrants giving up the two cards or a permanent burn.
                        return prevention * this.supportMargin(actor, q);
                    }
                    if (this.rulesVersion >= 69) {
                        const rival = Math.max(0, ...campRoles.filter(role => role !== actor.role)
                            .map(role => this.roleProbs(actor)[q.i][role] * this.winningProgress(q, role)));
                        return (danger + future + priority) * this.supportMargin(actor, q) +
                            ally * (race + prevention) - rival * campProgressValue(true, 1) / 2 + cover / 3;
                    }
                    return (danger + race + future + priority + prevention) * (0.75 + 0.25 * ally);
                }
                const rival = campRoles.find(role => role !== actor.role);
                return (danger + future + priority) * (ally - this.roleProbs(actor)[q.i][rival]);
            }
            if (q.i === actor.i) {
                if (this.rulesVersion < 54 && actor.role === soyRole && actor.hero === '致命香水' && b === 1) return -8;
                if (this.rulesVersion < 54 && actor.role === soyRole && actor.hero === '大美女') return 14 + b * 4;
                return (b >= 2 ? 16.5 : 10.2) + priority;
            }
            const pAlly = this.allyProb(actor, q);
            if (pAlly >= 0.6) {
                return ((b >= 2 ? 15.5 : 9.5) + priority) * pAlly;
            }
            if (cover) return cover / 4 - 14 * this.blackOpponentChance(actor.role, this.roleProbs(actor)[q.i]);
            return love ? -Infinity : -14;
        }

        dispatchTargetScore(actor, q) {
            const ally = this.allyProb(actor, q);
            if (this.rulesVersion >= 69) {
                const space = this.botHandSpace(q);
                if (this.rulesVersion >= 130 && !space) return 0;
                const need = q.hand.length < 3 ? 4 : space === 1 ? -3 : 0;
                const finish = this.finishingPlacement(q) || this.atMatchPoint(q, actor.role);
                if (this.rulesVersion >= 70) {
                    const useful = this.usefulDraws(actor, q, 1);
                    return (6 + need + 4 * useful) * this.supportMargin(actor, q) +
                        (finish ? 4 * ally : 0) - 4 * this.rivalFinishChance(actor, q);
                }
                return (10 + need) * this.supportMargin(actor, q) +
                    (finish ? 4 * ally : 0) - 4 * this.rivalFinishChance(actor, q);
            }
            return ally >= 0.55 ? ally * 10 : -5;
        }

        dispatchPlan(actor, targets, sendLoss) {
            // Compare legal pairs before choosing the recipient. A useful gift
            // has to beat both the card kept for defense and today's best send.
            const finishers = actor.hand.filter(id => this.winningDirect(actor, this.cards[id]));
            const costs = actor.hand.map(id => finishers.length === 1 && id === finishers[0] ? factionWinValue :
                0.5 * this.handKeepValue(actor, id, true) + sendLoss(id));
            const rows = new Map();
            for (const q of targets) {
                if (!this.handSpace(q)) continue;
                const base = this.dispatchTargetScore(actor, q);
                const support = this.supportMargin(actor, q);
                const ready = this.atMatchPoint(q, actor.role);
                const placement = this.placementSkill(q);
                const scores = actor.hand.map((id, i) => {
                    const c = this.cards[id];
                    const fit = this.advancesFaction(q, actor.role, c.color);
                    const winning = ready && this.oneFromWin(q, actor.role, c.color);
                    let use = fit ? 2 : 0;
                    if (placement && fit) {
                        const canFinish = !!this.finishingPlacement(q) && (this.canPlaceOnSelf(placement) ? winning : this.alivePlayers().some(p =>
                            p.i !== q.i && this.oneFromWin(p, actor.role, c.color) && this.credibleWinningAlly(actor, p)));
                        use += canFinish ? 24 : 6;
                    }
                    if (c.name === '調包' && winning) use += 18;
                    if (c.name === '截獲' && ready && this.intelCount(q, '黑') < 2) use += 6;
                    if (this.hasSkill(q, '亮劍') && actor.role !== soyRole && (c.name === '試探' || c.name === '退回')) use += 5;
                    if (this.hasSkill(q, '密令') && c.delivery === '直達' && (fit || c.color === '黑')) use += 5;
                    return base + support * use - costs[i];
                });
                rows.set(q.i, { scores, best: Math.max(...scores) });
            }
            return rows;
        }

        // A handoff does not deliver intel. Reserve a direct for a teammate who
        // could finish on this transmission, even when giving to that same seat.
        winningDirect(p, card) {
            return card.delivery === '直達' && this.alivePlayers().some(q => q.i !== p.i &&
                this.oneFromWin(q, p.role, card.color) && this.credibleWinningAlly(p, q));
        }

        loveDrawCount(target) {
            if (this.rulesVersion >= 107) return this.loveGiftCount;
            return this.rulesVersion >= 94 && target.hand.length >= 2 ? 1 : 2;
        }

        loveDrawScore(actor, target) {
            const count = this.loveDrawCount(target);
            if (this.rulesVersion >= 110 && !this.canGiveHandCards(actor, target, count)) return -Infinity;
            return this.supportDrawScore(actor, target, count);
        }

        supportDrawScore(actor, target, count) {
            let value = this.conspireDrawValue(actor, target, target.hand.length, count);
            if (value <= 0) return -Infinity;
            if (this.rulesVersion >= 70) {
                const gain = Math.min(count, this.botHandSpace(target));
                if (gain && this.rulesVersion < 118) value *= this.usefulDraws(actor, target, gain) / gain;
                const odds = this.allyProb(actor, target);
                if (this.atMatchPoint(target, actor.role) || this.finishingPlacement(target))
                    value += odds * campProgressValue(true, 1) * ((1 - this.swapRate) ** target.hand.length -
                        (1 - this.swapRate) ** (target.hand.length + gain));
            }
            if (this.rulesVersion < 52 || this.isBlocker(actor)) return value;
            const allies = this.matchPointSeats(actor.role);
            const rivals = campRoles.filter(role => role !== actor.role).flatMap(role => this.matchPointSeats(role).map(i => ({ i, role })));
            if (!allies.length || !rivals.length) return value;
            const race = this.jointProb(actor, roles => allies.some(i => roles[i] === actor.role) && rivals.some(q => roles[q.i] === q.role));
            const gain = this.drawGain(target, count);
            const contestChance = 1 - (1 - this.contestCardRate - this.swapRate) ** gain;
            return value * (1 + race * contestChance);
        }

        loveChoices(actor) {
            const targets = this.blackBurnTargets('愛情', actor);
            if (this.rulesVersion >= 69) {
                // A safe draw competes with an uncertain save, including our own.
                const reserve = this.skillNumbers ? this.limitedUseReserve(actor, '愛情', 8) : 0;
                return { targets, mustBurn: false,
                    burn: q => this.burnTargetScore(actor, q, '愛情') - reserve,
                    draw: q => this.loveDrawScore(actor, q) };
            }
            let teammates = this.rulesVersion >= 47 && !this.isBlocker(actor) ?
                targets.filter(q => q.i !== actor.i && this.allyProb(actor, q) >= 0.6) : [];
            if (this.rulesVersion >= 49) {
                const self = targets.find(q => q.i === actor.i);
                if (self && (teammates.length || this.intelCount(self, '黑') >= 2)) teammates = [...teammates, self];
                // A third black can eliminate a seat before its turn. Compare skills and progress among equally urgent saves.
                const endangered = teammates.filter(q => this.intelCount(q, '黑') >= 2);
                if (this.rulesVersion >= 53 && endangered.length && !this.isBlocker(actor)) {
                    const lowestRisk = Math.min(...endangered.map(q => this.lovePreventionValue(actor, q)));
                    teammates = teammates.filter(q => endangered.includes(q) || this.lovePreventionValue(actor, q) > lowestRisk);
                } else if (endangered.length || this.rulesVersion >= 52) teammates = endangered;
            }
            return {
                targets,
                mustBurn: teammates.length > 0,
                burn: q => teammates.length && !teammates.includes(q) ? -Infinity : this.burnTargetScore(actor, q, '愛情'),
                draw: q => teammates.length ? -Infinity : this.loveDrawScore(actor, q)
            };
        }

        observeSupport(actor, target, action, id, receipt) {
            const giving = action === '調度', sniper = action === '狙擊';
            const ordinaryBurn = !sniper || !this.specialScoringColor(target, this.cards[id].color);
            const helps = giving || !sniper || (ordinaryBurn && this.cards[id].color === '黑');
            if (helps && actor.i === target.i) return;
            const known = this.publicClues[target.i].confirmed;
            const seen = policy.measure(this, actor, [target], model => {
                // Jin also draws three and can complete a mission. Naming a
                // recipient can pay even if the two seats are not teammates.
                const refill = this.rulesVersion >= 97 && action === '棄卒保帥';
                if (!refill && helps && (this.isBlocker(model) || (known && model.role !== known))) return [0];
                // A faction sniper has no reason to burn its own ordinary victory color.
                if (sniper && ordinaryBurn && !helps && (this.cards[id].color === campColors[model.role] ||
                    (this.soyTeam && known === model.role))) return [0];
                let selected, best;
                if (sniper) {
                    const rank = visible => {
                        const score = (q, cid) => this.sniperCardBurnScore(model, q, cid, visible, receipt);
                        const top = Math.max(0, ...this.sniperTargets(model).flatMap(q => q.intel.map(card => score(q, card))));
                        return 1 / (1 + Math.max(0, top - score(target, id)));
                    };
                    const tr = this.transit;
                    if (tr && !tr.faceUp && !tr.publicColor && tr.knownTo.includes(actor.i)) {
                        // The sniper could see the incoming card. The audience only knows its distribution.
                        const address = this.players[tr.intended], locked = tr.lockedAtSend ? address : null;
                        const prior = this.hiddenColorWeights(model, this.players[tr.sender], tr.delivery, locked, address);
                        return [meanValue(prior, colors.map(rank))];
                    }
                    return [rank(tr ? this.transitColor(tr, null) : null)];
                } else if (action === '棄卒保帥') {
                    selected = this.refillTargetScore(model, target);
                    const mission = refill && this.rulesVersion < 123 && this.isBlocker(model) && !model.usedQizu ? campProgressValue(true, 0) : 0;
                    best = this.refillDrawCount ? Math.max(-mission, ...this.refillCandidates(actor).map(q => this.refillTargetScore(model, q))) :
                        Math.max(...this.alivePlayers().map(q => this.refillTargetScore(model, q)));
                } else if (giving) {
                    selected = this.dispatchTargetScore(model, target);
                    best = Math.max(0, ...this.alivePlayers().filter(q => q.i !== actor.i && this.handSpace(q)).map(q => this.dispatchTargetScore(model, q)));
                } else if (action === '義氣') {
                    selected = this.supportDrawScore(model, target, 2);
                    best = Math.max(0, ...this.alivePlayers().map(q => this.supportDrawScore(model, q, 2)));
                } else if (this.rulesVersion >= 41 && action === '愛情') {
                    const { burn, draw } = this.loveChoices(model);
                    selected = id == null ? draw(target) : burn(target);
                    best = Math.max(0, ...this.alivePlayers().map(q => Math.max(burn(q), draw(q))));
                } else if (this.intelCount(target, '黑') >= 3) {
                    selected = 35 * (2 * this.allyProb(model, target) - 1);
                    best = Math.max(0, selected);
                } else {
                    selected = this.burnTargetScore(model, target, action);
                    best = Math.max(0, ...this.alivePlayers().map(q => this.burnTargetScore(model, q, action)));
                }
                return [1 / (1 + Math.max(0, best - selected))];
            });
            policy.apply(this, seen, row => row[0]);
        }

        observeTableIntel(actor, source, dest, id) {
            const receivers = this.rulesVersion >= 51 ? [actor] : this.alivePlayers().filter(q => this.handSpace(q));
            const color = this.cards[id].color;
            const seen = policy.measure(this, actor, [source, dest], model => {
                const gains = receivers.map(q => this.tableIntelHandValue(model, q));
                const bestGain = Math.max(...gains);
                const removal = (q, col) => this.likelyIndependent(model, q) ? -Infinity : this.tableIntelTheftValue(model, q, col);
                const scores = this.players.flatMap(q => this.transferableTrueIntel(q, actor)
                    .map(cid => bestGain + removal(q, this.cards[cid].color))).filter(Number.isFinite);
                const best = Math.max(3.5, ...scores);
                const regret = best - removal(source, color) - this.tableIntelHandValue(model, dest);
                // If this projection excludes the seat, back off to the lowest ranked
                // feasible choice. A private probe can change which seats were eligible.
                const loss = Number.isFinite(regret) ? regret : best - Math.min(0, ...scores) + receivers.length;
                return [1 / (1 + Math.max(0, loss))];
            });
            policy.apply(this, seen, row => row[0]);
        }

        scoredPlayChance(action, margin) {
            const rates = policy.handRates(this.policyCounts, policy.scoreContext(action, margin));
            return rates[0] / (rates[0] + rates[3]);
        }

        observeColorDecision(tr, actor, seen, known) {
            if (known && !tr.faceUp && !tr.publicColor) {
                (tr.policyReadings ||= []).push(seen);
                tr.colorClues.push({ seat: actor.i, byRole: seen.rows[0].byRole });
            } else {
                const index = known ? colors.indexOf(this.cards[tr.cardId].color) : 0;
                policy.apply(this, seen, row => row[index]);
            }
        }

        observeReceipt(tr, actor, route, took, known) {
            const sender = this.players[tr.sender], locked = route.find(q => this.lockedSeats.has(q.i));
            const seen = policy.measure(this, actor, [sender, route[0]], model => {
                const outcomes = this.routeOutcomes(model, sender, tr.delivery, route, tr.knownTo);
                const decision = this.receiptPolicy(model, sender, tr.delivery, outcomes, locked);
                const margins = known ? decision.take.map((v, i) => v - decision.pass[i]) : [decision.blindTake - decision.blindPass];
                return margins.map(m => {
                    const p = this.scoredPlayChance('receive', m);
                    return took ? p : 1 - p;
                });
            });
            if (this.rulesVersion >= 47) seen.collecting = took;
            this.observeColorDecision(tr, actor, seen, known);
        }

        observeTransitMove(actor, action) {
            const tr = this.transit, sender = this.players[tr.sender], holder = this.players[tr.holder];
            const known = tr.faceUp || !!tr.publicColor || tr.knownTo.includes(actor.i);
            const seen = policy.measure(this, actor, [holder, sender], model => {
                const gains = this.transitActionChanges(model, model, action, known);
                const margins = known ? gains : [this.blindTransitActionValue(model, action, gains)];
                const reserve = this.rulesVersion >= 37 && changesRecipient(action) ? this.contestCardReserve(model) : 0;
                return margins.map((m, i) => {
                    const extra = this.rulesVersion >= 79 ? this.contestPremium(model, tr, action, m, known ? colors[i] : null) : 0;
                    return this.scoredPlayChance(action, m + this.interferenceDrawValue(model, tr, action, m) - reserve - extra);
                });
            });
            if (this.rulesVersion >= 47) seen.collecting = action === '截獲';
            this.observeColorDecision(tr, actor, seen, known);
        }

        conspireDrawValue(actor, q, handSize, count = 2) {
            if (this.isBlocker(actor)) {
                if (this.rulesVersion >= 16 && actor.i === q.i) return 4 * this.drawGain(q, count);
                return -(1 + this.playerWinDanger(actor, q)) * this.drawGain(q, count);
            }
            const ally = this.allyProb(actor, q);
            const need = handSize <= 1 ? 14 : handSize <= 3 ? 10 : 7;
            const gain = this.rulesVersion >= 5 ? Math.min(count, Math.max(0, this.handLimit - handSize), this.drawStock) : count;
            const exchanges = this.rulesVersion < 130 && this.hasSkill(q, '調香') ? Math.max(0, Math.min(count, this.drawStock) - gain) : 0;
            return (2 * ally - 1) * need * ((this.handGain(q, gain, handSize) + exchanges * 0.5) / 2);
        }

        conspireCardValue(p, id) {
            const lockedEnemy = (card) => {
                if (this.cards[card].delivery === '直達') {
                    return [...this.lockedSeats].some((i) => this.allyProb(p, this.players[i]) < 0.5);
                }
                const firstLock = this.routeAfter(p, p, this.cards[card].delivery).find((q) => this.lockedSeats.has(q.i));
                return firstLock && this.allyProb(p, firstLock) < 0.5;
            };
            const spendsFollowUp = this.lockedSeats.size && lockedEnemy(id) &&
                !p.hand.some((other) => other !== id && this.cards[other].color === '黑' && lockedEnemy(other));
            return -this.handKeepValue(p, id, true) - (spendsFollowUp ? 14 : 0);
        }

        // Start after the deciding seat. A direct refusal and the end of either ring both lead to the sender.
        routeAfter(sender, holder, delivery, dir = 1, visited = new Set()) {
            const route = [];
            if (delivery !== '直達') {
                for (const q of this.orderFrom(holder.i, dir).slice(1)) {
                    if (q.i === sender.i) break;
                    if (!visited.has(q.i) && !this.luredSeats.has(q.i)) route.push(q);
                }
            }
            route.push(sender);
            return route;
        }

        transitRoute(tr) {
            const holder = this.players[tr.holder];
            if (tr.forced || tr.holder === tr.sender || this.phase === '爭奪' || this.responseChain?.[0]?.label === '收件') return [holder];
            return [holder, ...this.routeAfter(this.players[tr.sender], holder, tr.delivery, tr.dir, tr.visited)];
        }

        // Project another seat with its public board and a possible role. Its hand stays private.
        assumedPlayer(q, role) {
            const { i, hero, alive, intel, female, usedQizu } = q;
            return { i, role, hero, alive, intel, female, usedQizu,
                ...(q.inheritedQuickDecrypt ? { inheritedQuickDecrypt: true } : {}), ...(this.rulesVersion >= 25 ?
                { publicHandSize: q.hand?.length ?? q.publicHandSize, concealed: q.concealed, sniperUsesLeft: q.sniperUsesLeft } : {}) };
        }

        couldWinOrDieOnReturn(sender) {
            return this.intelCount(sender, '黑') === 2 && campRoles.some((role) => this.intelCount(sender, campColors[role]) === 2);
        }

        blackReturnDiscount(sender, locked) {
            if (locked || sender.hero === '偽造師' || this.intelCount(sender, '黑') !== 2) return 0;
            // A rejected black would kill the sender. The v103 direct-send
            // prior put black near 18% here, versus about 2% in self-play.
            // Leave room for a hand with no alternative, including a forced last card.
            return 0.9 * (1 - this.blackRate ** sender.hand.length);
        }

        blackSupportWeights(weights, target, ally, delivery) {
            if (this.rulesVersion < 56 || !ally || delivery !== '直達') return weights;
            // A friendly black processor is a deliberate address for either true or black intel.
            // Shift the old send mix toward the printed direct-card mix, keeping its total weight.
            const [red, blue, black] = weights;
            const printed = this.colorRates.直達[2] * (red + blue + black);
            const change = this.blackSupportCapacity(target) * Math.max(0, printed - black);
            if (!change || red + blue === 0) return weights;
            const keep = 1 - change / (red + blue);
            return [red * keep, blue * keep, black + change];
        }

        sendColorWeights(sender, target, rates, own, ally, locked, delivery, handSize) {
            const weights = this.usualSendColorWeights(sender, target, rates, own, ally, locked, delivery, handSize);
            if (this.rulesVersion < 124 || target.hero !== '線報員' || sender.i === target.i) return weights;
            // Everyone knows that either true color advances 線報員. Allies hand him true intel,
            // while the others turn to black as he closes in. A short hand leaves less choice.
            const relation = ally ? 'ally' : own === 2 ? 'soy' : 'rival', direct = delivery === '直達';
            const share = courierBlackShare[direct ? '直達' : '密電'][relation][Math.min(2, this.winningProgress(target, campRoles[0]))];
            const forced = Math.max(0, Math.min(1, (3 - (handSize ?? 5)) / 2)) * (direct ? 0.3 : 0.7);
            const black = share + forced * (rates[2] - share);
            const truth = weights[0] + weights[1] || 1;
            return [weights[0] * (1 - black) / truth, weights[1] * (1 - black) / truth, black];
        }

        usualSendColorWeights(sender, target, rates, own, ally, locked, delivery, handSize) {
            if (own === 2 && this.soyTeam) {
                // Mix the ordinary faction send models in proportion to the value of each true color.
                const collector = ally ? target : sender;
                const red = this.soyIntelGain(collector, '紅'), blue = this.soyIntelGain(collector, '藍');
                const redShare = red + blue ? red / (red + blue) : 0.5;
                const mix = side => normalize(this.usualSendColorWeights(sender, target, rates, side, ally, locked, delivery, handSize));
                const r = mix(0), b = mix(1);
                return r.map((v, i) => redShare * v + (1 - redShare) * b[i]);
            }
            if (own === 2) {
                return rates.map((rate, i) => i === 2 ? rate : rate / (1 + this.intelCount(target, colors[i]) ** 2));
            }
            const progress = this.intelCount(ally ? target : sender, colors[own]);
            const mixByTarget = (this.rulesVersion >= 9 ? sendMix : v8SendMix)[delivery];
            if (this.rulesVersion >= 8 && mixByTarget && !locked) {
                if (handSize <= 1 && (delivery !== '直達' || this.alivePlayers().length === 2)) return rates;
                const mix = mixByTarget[ally ? 'ally' : 'rival'];
                const fewChoices = Math.max(0, Math.min(1, (4 - handSize) / 3));
                // With a short hand the ring address is compulsory. Direct sends
                // still select an ally for safe cards and an opponent for black.
                const short = delivery !== '直達' ? [rates[own], rates[1 - own], rates[2]] :
                    ally ? [0.47, 0.51, 0.02] : [0.12, 0.08, 0.80];
                const weights = [0, 0, 0];
                for (const [j, index] of [own, 1 - own, 2].entries()) {
                    weights[index] = mix[j] + fewChoices * (short[j] - mix[j]);
                }
                weights[own] *= 1 + 0.15 * progress;
                if (!ally) weights[2] *= 1 + 0.35 * this.intelCount(target, '黑') + Number(this.hasSkill(sender, '連擊'));
                if (this.rulesVersion >= 23 && this.rulesVersion < 104 && delivery === '直達' && !ally && progress === 2 && handSize > 1 &&
                    this.intelCount(sender, '黑') === 2) {
                    // A return wins on their color and kills them on black. With alternatives
                    // in hand, the last member of a camp has little reason to risk a black return.
                    const camp = campRoles[own];
                    const dead = this.players.filter((p) => !p.alive && p.role === camp).length;
                    const gamble = dead === this.roleCounts[camp] - 1 ? 0.1 : 0.35;
                    const onlyBlack = this.blackRate ** (handSize - 1);
                    weights[2] *= onlyBlack + (1 - onlyBlack) * gamble;
                }
                return this.blackSupportWeights(weights, target, ally, delivery);
            }
            const weights = rates.slice();
            weights[own] *= ally ? 5 + 2 * progress : 1.4 + progress * progress;
            weights[1 - own] *= 0.55;
            const attack = 4 + this.intelCount(target, '黑') + (this.hasSkill(sender, '連擊') ? 2 : 0);
            weights[2] *= ally ? 0.45 : attack * (locked ? 1.8 : this.intelCount(sender, '黑') >= 2 ? 0.55 : 1);
            return this.blackSupportWeights(weights, target, ally, delivery);
        }

        hiddenColorWeights(viewer, sender, delivery, locked, directTarget) {
            if (this.rulesVersion < 3) return this.legacyHiddenColorWeights(viewer, sender, delivery, locked, directTarget);
            const tr = this.transit?.sender === sender.i && this.transit.delivery === delivery ? this.transit : null;
            if (tr?.publicColor) return colors.map((color) => Number(color === tr.publicColor));
            if (this.rulesVersion < 111 && tr?.swappedBy != null && !tr.colorClues?.length && !tr.choiceEvidence?.policy)
                return this.swapColorRates;
            if (this.rulesVersion >= 8) {
                const [mass] = this.hiddenColorMass(viewer, sender, delivery, locked, directTarget, tr);
                return mass.some((p) => p > 0) ? normalize(mass) : this.colorRates[delivery];
            }
            const target = locked || (delivery === '直達' ? directTarget : this.nextSeat(sender.i, 1,
                (q) => q.i === sender.i || !this.luredSeats.has(q.i))) || sender;
            const rates = this.colorRates[delivery] || this.colorRates.密電;
            const prior = [0, 0, 0];
            for (const { roles, weight } of this.inferRoles(viewer).weighted) {
                const own = campRoles.indexOf(roles[sender.i]);
                const weights = this.sendColorWeights(sender, target, rates, own, roles[sender.i] === roles[target.i], locked);
                const sum = weights[0] + weights[1] + weights[2];
                for (let i = 0; i < colors.length; i++) prior[i] += weight * weights[i] / sum;
            }
            const seen = this.shownSends[sender.i].filter((s) => s.delivery === delivery && s.target === target.i && s.locked === !!locked).slice(-8);
            const weights = prior.map((p) => 4 * p);
            for (const s of seen) weights[s.color]++;
            return weights.map((w) => w / (4 + seen.length));
        }

        directAddressDiscounts(sender, address, mustReceive) {
            // Condition on the reader being a teammate. A public probe tells us the sender
            // knows that fact in this hypothesis, without disclosing anyone's probe result.
            const knownToSender = q => this.observedProbes[sender.i].has(q.i) || this.receivedProbes[sender.i].get(q.i)?.draw;
            return this.strategyFactions.map(role => {
                const discounts = [];
                for (const color of role === soyRole ? ['紅', '藍'] : [campColors[role]]) {
                    if (!mustReceive && this.oneFromWin(sender, role, color)) continue;
                    const alternatives = this.alivePlayers().filter(q => q !== address && q !== sender && this.oneFromWin(q, role, color));
                    if (!alternatives.length) continue;
                    const beliefs = this.roleProbs(this.assumedPlayer(sender, role));
                    const addressCanWin = this.oneFromWin(address, role, color);
                    for (const q of alternatives) {
                        const fit = knownToSender(q) ? 1 : beliefs[q.i][role];
                        const pair = [false, true].map(alliedAddress => {
                            const otherFit = addressCanWin ? (knownToSender(address) ? Number(alliedAddress) : beliefs[address.i][role]) : 0;
                            const missedWin = Math.max(0, fit - otherFit) * factionWinValue;
                            return campProgressValue(true, 0) / (campProgressValue(true, 0) + missedWin);
                        });
                        const byColor = discounts[q.i] ||= [];
                        for (const [i, c] of colors.entries())
                            if (role === soyRole ? c === color : this.advancesFaction(q, role, c)) byColor[i] = pair;
                    }
                }
                return discounts;
            });
        }

        originalDirectReturn(viewer, tr) {
            return this.rulesVersion >= 71 && tr?.delivery === '直達' && tr.swappedBy == null &&
                tr.holder === tr.sender && tr.sender !== viewer.i && viewer.role !== soyRole;
        }

        // Estimate the chance that a sender who profits from a black return
        // could choose a black cipher, given that they held at least one cipher.
        blackCipherPreference(sender, locked, size) {
            const skill = this.turnBurnSkill(sender);
            if (locked || !skill || !this.canUseReceiptSkill(sender, skill) || this.intelCount(sender, '黑') >= 2) return 0;
            // 不屈 only burns. A returning black earns 小馬哥 nothing.
            if (this.skillNumbers) return 0;
            const n = Math.max(1, size);
            const cipher = 1 - (1 - this.cipherRate) ** n;
            const black = 1 - (1 - this.cipherRate * this.colorRates.密電[2]) ** n;
            return black / cipher;
        }

        // Who would replace a card here, and with what? No opponent hands the holder his own
        // missing color, so the answer turns on whether the swapper is his teammate in this deal.
        swapLikelihood(tr, swapper, holder) {
            const target = this.players[tr.swapTarget], role = this.factions[holder];
            const helps = colors.map(color => holder < 2 && this.advancesFaction(target, role, color));
            const stage = holder < 2 && this.atMatchPoint(target, role) ? 'ready' : 'idle';
            const relation = swapper === 2 ? 'soy' : swapper === holder ? 'ally' : 'rival';
            const seen = !tr.swapSeen ? 0 : tr.swapSeen === '黑' ? 3 : helps[colors.indexOf(tr.swapSeen)] ? 1 : 2;
            const danger = this.intelCount(target, '黑') >= 2;
            // Own color of the holder, the other true color, black.
            let share;
            if (holder === 2) share = [0.01, 0.01, 0.98];
            else if (relation === 'ally') share = danger ? [0.7, 0.29, 0.01] : [0.9, 0.09, 0.01];
            else {
                // None of 6,831 such swaps held the winning color. Leave a trace, so that
                // later public clues always have something to weigh.
                const black = helps[2] ? 0.002 : swapBlackShare[stage][relation][danger ? 1 : this.benefitsFromBlack(target) ? 2 : 0];
                const own = stage === 'idle' && relation === 'soy' && !danger ? 0.3 : 0.002;
                share = [own, Math.max(0.01, 1 - black - own), black];
            }
            const rate = (holder === 2 ? swapRates.neutral : swapRates[stage][relation])[seen];
            const own = helps[0] + helps[1], other = 2 - own;
            const row = [0, 1].map(i => helps[i] ? share[0] / own : share[1] / other);
            row.push(share[2]);
            return normalize(row).map(chance => rate * chance);
        }

        // Keep color and the prospective recipient's role joint when pricing a swap.
        // A teammate who accepted after looking can be holding a safe blocking color.
        hiddenColorMass(viewer, sender, delivery, locked, directTarget, tr, recipient) {
            const swapped = tr?.swappedBy != null;
            const swapTarget = swapped && this.rulesVersion >= 111 && !this.hasSkill(sender, '棄卒保帥') ?
                tr.swapTarget ?? tr.holder : null;
            const hostileSwap = swapTarget != null && !this.benefitsFromBlack(this.players[swapTarget]);
            const target = this.players[tr?.intended] || locked || (delivery === '直達' ? directTarget : this.nextSeat(sender.i, 1,
                (q) => q.i === sender.i || !this.luredSeats.has(q.i))) || sender;
            const returned = this.originalDirectReturn(viewer, tr) && target.i !== sender.i;
            const avoidBlack = this.rulesVersion >= 104 && delivery === '直達' && !swapped && !tr?.blade &&
                !tr?.faceUp && !tr?.publicColor && !tr?.interceptOnly ?
                tr?.blackReturnDiscount ?? this.blackReturnDiscount(sender, tr?.lockedAtSend ?? locked) : 0;
            const preferBlack = this.rulesVersion >= 106 && delivery === '密電' && !swapped && !tr?.faceUp && !tr?.publicColor ?
                tr?.blackCipherPreference ?? this.blackCipherPreference(sender, tr?.lockedAtSend ?? locked, this.players[sender.i].hand.length) : 0;
            const inference = this.inferRoles(viewer);
            let cache, key;
            if (this.rulesVersion >= 25) {
                const snapshots = this.policyColorMass ||= new WeakMap();
                cache = snapshots.get(inference);
                if (!cache) snapshots.set(inference, cache = new Map());
                key = [sender.i, sender.hand.length, delivery, target.i, !!locked, recipient?.i, tr?.cardId,
                    tr?.swappedBy, swapTarget, tr?.blade, tr?.colorClues?.length, !!tr?.choiceEvidence?.policy, returned, avoidBlack, preferBlack].join('/');
                if (cache.has(key)) return cache.get(key);
            }
            // A swap for oneself already says a true color. Only the others need the relation.
            const swaps = this.rulesVersion >= 139 && swapped && tr.swapTarget !== tr.swappedBy &&
                this.factions.map((_, swapper) => this.factions.map((_, holder) => this.swapLikelihood(tr, swapper, holder)));
            const model = tr?.sendModel || [];
            const winOrDie = this.rulesVersion >= 23 && delivery === '直達' &&
                (tr?.winOrDieReturn ?? this.couldWinOrDieOnReturn(sender));
            // Earlier black sends while a return was survivable are poor evidence in this position.
            const seen = swapped ? [] : this.shownSends[sender.i].filter((s) => s.delivery === delivery &&
                s.target === target.i && s.locked === (tr ? tr.lockedAtSend : !!locked) && (!winOrDie || s.winOrDieReturn)).slice(-8);
            const counts = [0, 0, 0];
            for (const s of seen) counts[s.color]++;
            const rows = recipient ? this.factions.map(() => [0, 0, 0]) : [[0, 0, 0]];
            const informed = tr?.choiceEvidence?.policy ? tr.choiceEvidence.rows[0].byRole : null;
            const readerSide = this.factions.indexOf(viewer.role);
            const discount = !swapped && tr?.addressDiscounts?.[readerSide]?.[viewer.i];
            const winningReturn = (avoidBlack || preferBlack) && campRoles.map(role => this.atMatchPoint(sender, role));
            let friendlyReturn;
            for (const { roles, ranks, weight } of inference.weighted) {
                const own = ranks ? ranks[sender.i] : this.factions.indexOf(roles[sender.i]);
                const ally = (this.soyTeam || own < 2) && roles[sender.i] === roles[target.i];
                const pair = 2 * own + Number(!ally);
                const row = rows[recipient ? (ranks ? ranks[recipient.i] : this.factions.indexOf(roles[recipient.i])) : 0];
                if (tr?.blade && !swapped) {
                    if (own < 2) row[own] += weight;
                    continue;
                }
                if (!swapped && !model[pair]) {
                    model[pair] = normalize(this.sendColorWeights(sender, target, this.colorRates[delivery], own, ally, locked, delivery, sender.hand.length));
                }
                let weights = informed ? informed[swapped ? ranks[tr.swappedBy] : own] :
                    swapped ? this.swapColorRates : model[pair];
                if (swaps) weights = swaps[ranks[tr.swappedBy]][ranks[tr.swapTarget]];
                else if (hostileSwap && ranks[tr.swappedBy] < 2 && ranks[swapTarget] < 2 &&
                    ranks[tr.swappedBy] !== ranks[swapTarget] && weights[2]) {
                    // In this possible deal the swapper chose a card for an enemy.
                    // Treat four out of five such choices as aimed black, leaving
                    // the rest to the ordinary estimate and subsequent public clues.
                    const shift = 0.8 * (weights[0] + weights[1]);
                    weights = [0.2 * weights[0], 0.2 * weights[1], weights[2] + shift];
                }
                if (returned && own === readerSide && ally) {
                    // The BOT hand policy marginalizes over the sender's read.
                    // Condition on the original address in this roster instead.
                    // Most deliberate black support stays with its recipient.
                    if (!friendlyReturn) {
                        // v70 returns (seeds 520000–520999) had about 2% black
                        // on ordinary addresses, more on seats that clear black.
                        const mix = model[pair];
                        const support = this.turnBurnSkill(target) ? this.blackSupportCapacity(target) : 0;
                        const black = sendMix.直達.ally[2] + 0.15 * support;
                        const scale = (1 - black) / (mix[0] + mix[1]);
                        friendlyReturn = [mix[0] * scale, mix[1] * scale, black];
                    }
                    weights = friendlyReturn;
                }
                // Discount the odds, preserving strong evidence of a targeted
                // attack. Keep the same total mass for each possible sender role.
                if (avoidBlack && weights[2] && weights[0] + weights[1]) {
                    const trueMass = weights[0] + weights[1];
                    const black = weights[2] * (1 - avoidBlack);
                    const shift = (weights[2] - black) * trueMass / (trueMass + black);
                    // A sender fishing for the winning return prefers that color.
                    const red = winningReturn[own] ? Number(own === 0) : weights[0] / trueMass;
                    weights = [weights[0] + shift * red, weights[1] + shift * (1 - red), weights[2] - shift];
                }
                if (preferBlack > weights[2] && !winningReturn[own]) {
                    const keep = (1 - preferBlack) / (weights[0] + weights[1]);
                    weights = [weights[0] * keep, weights[1] * keep, preferBlack];
                }
                if (cache) {
                    for (let i = 0; i < colors.length; i++) {
                        let mass = weight * (4 * weights[i] + counts[i]);
                        if (discount?.[i] && own === readerSide) mass *= discount[i][Number(ally)];
                        if (tr?.colorClues) for (const clue of tr.colorClues)
                            if (clue.seat !== viewer.i) mass *= clue.byRole[ranks[clue.seat]][i];
                        row[i] += mass;
                    }
                    continue;
                }
                const mass = weights.map((p, i) => weight * (4 * p + counts[i]));
                for (const clue of tr?.colorClues || []) {
                    if (clue.seat === viewer.i) continue;
                    const likelihood = clue.byRole[this.factions.indexOf(roles[clue.seat])];
                    for (let i = 0; i < colors.length; i++) mass[i] *= likelihood[i];
                }
                for (let i = 0; i < colors.length; i++) row[i] += mass[i];
            }
            if (cache) cache.set(key, rows);
            return rows;
        }

        legacyHiddenColorWeights(viewer, sender, delivery, locked, directTarget) {
            const pr = this.roleProbs(viewer)[sender.i];
            // An unlocked sender also has to survive a return. Its colors and public progress matter
            // even before it reaches two intel. A lock changes the likely payload of that send.
            const weights = campRoles.map((role) =>
                1 + pr[role] * (1.8 + 1.5 * this.intelCount(sender, campColors[role]))
            );
            let black = delivery === '直達' ? 0.9 : 1.05;
            if (locked) {
                const escort = this.jointProb(viewer, (r) => r[sender.i] === r[locked.i] && r[locked.i] !== '打醬油');
                black += 7 * (1 - escort);
            } else {
                black /= 1 + 0.55 * this.intelCount(sender, '黑');
                const danger = delivery === '直達' && directTarget ? this.intelCount(directTarget, '黑') : 0;
                if (danger) {
                    for (const [i, role] of campRoles.entries()) {
                        const rival = this.jointProb(viewer, (r) => r[sender.i] === role && r[directTarget.i] !== role);
                        // One black makes a tempting address for a return. Two also make a black send lethal.
                        if (danger === 1) weights[i] += 1.8 * rival;
                        else black += 1.4 * rival;
                    }
                }
            }
            weights.push(black);
            const total = weights[0] + weights[1] + black;
            return weights.map((w) => w / total);
        }

        decisiveReceipt(player, color, sender) {
            if (campRoles.some(role => this.oneFromWin(player, role, color))) return true;
            if (color !== '黑' || player.hero === '偽造師') return false;
            if (this.intelCount(player, '黑') >= 2) return true;
            return this.canUseReceiptSkill(player, '英雄本色') && this.answersBlack(player, sender) && this.players.some(q =>
                q.i !== player.i && q.alive && q.hero !== '偽造師' && this.intelCount(q, '黑') >= 2);
        }

        routeValues(viewer, sender, outcomes, extraSteps = 0, knowsColor = true, settled = false) {
            const values = [0, 0, 0];
            for (const [index, { player, chance, readBy, receiptRoles }] of outcomes.entries()) {
                // A longer route delays a delivery, but cannot discount a deciding receipt.
                const discount = settled ? 1 : 0.9 ** (outcomes.length - 1 - index + extraSteps);
                for (let i = 0; i < colors.length; i++) {
                    if (!chance[i]) continue;
                    const score = role => settled ? this.settledIntelValue(viewer, player, colors[i], sender, role) :
                        this.recipientOutcomeValue(viewer, player, colors[i], sender, role);
                    // Only the observer who predicted the choices can use these
                    // odds. Other seats in the backward pass have their own reads.
                    const branches = readBy === viewer.i && receiptRoles?.[i];
                    const value = branches ? branches.reduce((sum, p, j) => p ? sum + p * score(this.factions[j]) : sum, 0) : score();
                    const decisive = this.rulesVersion >= 106 && !settled && this.decisiveReceipt(player, colors[i], sender);
                    values[i] += (decisive ? 1 : discount) * chance[i] * value;
                }
            }
            return knowsColor ? this.knownRouteValues(viewer, sender, outcomes, values, settled) : values;
        }

        knownRouteValues(viewer, sender, outcomes, expected, settled = false) {
            if (this.rulesVersion < 6) return expected;
            if (settled) {
                if (outcomes.length === 1) return expected;
                const values = expected.slice(), reach = [0, 0, 0];
                for (const { player, chance } of outcomes) {
                    const visible = this.transit?.faceUp || this.transit?.publicColor || this.transit?.knownTo?.includes(player.i);
                    for (const [i, color] of colors.entries()) {
                        reach[i] += chance[i];
                        // A rival who sees a winning card can claim it if it reaches them.
                        if (visible && reach[i] && campRoles.some(role => role !== viewer.role && this.advancesFaction(player, role, color) &&
                            this.winningProgress(player, role) === this.victoryThreshold(player) - 1)) {
                            const claim = this.settledIntelValue(viewer, player, color, sender);
                            if (claim < 0) values[i] = Math.min(values[i], reach[i] * claim);
                        }
                    }
                }
                return values;
            }
            if (this.isBlocker(viewer)) {
                const values = expected.slice();
                for (const { player, chance } of outcomes) {
                    if (player.i === viewer.i) continue;
                    for (const i of [0, 1]) {
                        if (chance[i] && this.intelCount(player, colors[i]) === 2)
                            values[i] = Math.min(values[i], this.blockerIntelValue(viewer, player, colors[i]));
                    }
                }
                return values;
            }
            const values = expected.slice();
            const rivals = campRoles.filter(role => role !== viewer.role);
            for (const role of rivals) {
                const rival = campRoles.indexOf(role);
                let reach = 0;
                // From the forced recipient backwards, a rival on the route can claim the card.
                for (const { player, chance } of outcomes) {
                    reach += chance[rival];
                    if (!reach) continue;
                    const claim = this.recipientOutcomeValue(viewer, player, colors[rival], sender);
                    if (this.rulesVersion < 54 || claim < 0) values[rival] = Math.min(values[rival], reach * claim);
                }
                if (this.rulesVersion < 54) break;
            }
            return values;
        }

        directDeliveryValues(viewer, sender, recipient, address, locked, discount = 1) {
            const values = colors.map((color) => discount * this.recipientOutcomeValue(viewer, recipient, color, sender));
            const specialGoal = recipient.hero === '偽造師' || recipient.hero === '線報員';
            if (!specialGoal && !campRoles.some(role => this.intelCount(recipient, campColors[role]) === 2 ||
                (this.rulesVersion >= 54 && this.soyFinisher(recipient, campColors[role])))) return { values };
            // At match point, use the joint odds of this color and this recipient's faction.
            // A third faction intel ends the game even when delivery takes an extra step.
            const tr = this.transit?.sender === sender.i && this.transit.delivery === '直達' ? this.transit : null;
            const rows = this.hiddenColorMass(viewer, sender, '直達', locked, address, tr, recipient);
            const mass = colors.map((_, i) => rows.reduce((sum, row) => sum + row[i], 0));
            for (const [i, color] of colors.entries()) {
                if (specialGoal) {
                    if (mass[i] && this.specialScoringColor(recipient, color))
                        values[i] = campRoles.reduce((sum, role, side) => sum + rows[side][i] / mass[i] *
                            this.recipientOutcomeValue(viewer, recipient, color, sender, role), 0);
                } else if (this.rulesVersion >= 54 && campRoles[i] && (this.intelCount(recipient, color) === 2 || this.soyFinisher(recipient, color))) {
                    const odds = this.roleProbs(viewer)[recipient.i];
                    values[i] = this.factionTrueIntelValue(viewer, recipient, color, mass[i] ? rows[i][i] / mass[i] : odds[campRoles[i]],
                        mass[i] ? rows[2][i] / mass[i] : odds[soyRole], true);
                } else if (campRoles[i] && this.intelCount(recipient, color) === 2) {
                    const role = campRoles[i], fit = mass[i] ? rows[i][i] / mass[i] : this.roleProbs(viewer)[recipient.i][role];
                    const stakes = role === viewer.role ? factionWinValue : -factionWinValue;
                    values[i] = this.rulesVersion >= 47 && role === viewer.role ? this.thirdIntelValue(viewer, recipient, role, fit,
                        mass[i] ? rows[2][i] / mass[i] : this.roleProbs(viewer)[recipient.i].打醬油, stakes) : fit * stakes;
                }
            }
            return { values, prior: !tr?.publicColor && mass.some((v) => v > 0) ? normalize(mass) : null };
        }

        hostileContestChance(holder, sender, includeBlockers, rateForSeat) {
            const beliefs = this.roleProbs(holder);
            const rival = campRoles.find(role => role !== holder.role);
            let noAnswer = 1;
            for (const q of this.players) {
                if (!q.alive || q.i === holder.i) continue;
                const count = q.hand.length - Number(q.i === sender.i && !this.transit);
                const hostile = this.rulesVersion >= 82 && holder.role === soyRole ? 1 :
                    this.rulesVersion >= 54 ? 1 - beliefs[q.i][holder.role] : beliefs[q.i][rival] + (includeBlockers ? beliefs[q.i].打醬油 : 0);
                noAnswer *= (1 - rateForSeat(q)) ** (Math.max(0, count) * hostile);
            }
            return 1 - noAnswer;
        }

        unseenBlackSwapRate(holder) {
            const unseen = this.unseenCards(holder);
            return unseen.filter(c => c.name === '調包' && c.color === '黑').length / (unseen.length || 1);
        }

        blindPoisonChance(holder, sender, delivery) {
            if (this.rulesVersion < 43 || delivery === '文本' || holder.i === sender.i || this.isBlocker(holder) ||
                this.transit?.protectedFromSwap || this.transit?.swappedBy != null) return 0;
            if (this.rulesVersion < 104) {
                const distrust = 1 - this.roleProbs(holder)[sender.i][holder.role];
                if (!distrust) return 0;
                const matchPoint = this.winningProgress(holder, holder.role) === this.victoryThreshold(holder) - 1;
                return distrust * this.hostileContestChance(holder, sender, matchPoint, () => this.swapRate * this.swapColorRates[2]);
            }
            const tr = this.transit;
            if (tr && D.contestRestriction('調包', tr, holder.i)) return 0;
            // Anyone can replace an ally's delivery. Count only unaccounted
            // black swaps and discount holding one by the incentive to spend it.
            const rate = tr ? this.unseenBlackSwapRate(holder) : this.swapRate * this.swapColorRates[2];
            const access = this.hostileContestChance(holder, sender, true, () => rate);
            const lethal = holder.hero !== '偽造師' && this.receiptDeathRisk(holder) >= 0.5;
            // Unseen-card access averages around 60% in eight-seat play. Black
            // swaps occurred on ~6% of ordinary claims and ~1/3 at match point.
            return access * (lethal ? 1 : this.atMatchPoint(holder, holder.role) ? 0.5 : 0.1);
        }

        blindReceiptValue(holder, sender, delivery, take, prior) {
            const expected = meanValue(prior, take);
            if (expected <= take[2]) return expected;
            const poisonChance = this.blindPoisonChance(holder, sender, delivery);
            if (!poisonChance) return expected;
            const exposed = expected - poisonChance * (expected - take[2]);
            // Only the real holder knows whether they can replace it first. Paying for that
            // protection is worthwhile only if it beats accepting the risk with the original.
            let protectedValue = exposed;
            for (const id of holder.hand || []) {
                const card = this.cards[id];
                if (card.name === '調包' && card.color !== '黑')
                    protectedValue = Math.max(protectedValue, take[colors.indexOf(card.color)] - this.handKeepValue(holder, id, true) - 2);
            }
            return Math.min(expected, protectedValue);
        }

        priceLethalSwap(holder, sender, take, pass, outcomes) {
            // A face-up color is only the original. After acceptance, even the
            // sender can replace it. Use public hand counts and unaccounted copies.
            const tr = this.transit;
            if ((this.rulesVersion >= 96 && this.hasSkill(holder, '速譯')) ||
                holder.hero === '偽造師' || this.receiptDeathRisk(holder) < 0.5 ||
                (tr && D.contestRestriction('調包', tr, holder.i))) return;
            const rate = this.unseenBlackSwapRate(holder);
            if (!rate) return;
            const risk = this.hostileContestChance(holder, sender, true, () => rate);
            if (!risk) return;
            // The holder can preempt the replacement with a true swap at a cost.
            const cover = (holder.hand || []).map(id => this.cards[id]).filter(c => c.name === '調包' && c.color !== '黑')
                .map(c => take[colors.indexOf(c.color)] - 5);
            for (const i of [0, 1]) {
                // Compare a potential win on either route at faction stakes.
                // Earlier versions always kept the original winning claim.
                if (this.rulesVersion < 149 && this.oneFromWin(holder, holder.role, colors[i])) continue;
                if (pass[i] < 0 && outcomes.some(({player, chance}) => chance[i] &&
                    this.oneFromWin(player, campRoles[i], colors[i]))) {
                    const settled = this.routeValues(holder, sender, outcomes, 1, true, true);
                    pass[i] = Math.min(pass[i], settled[i]);
                }
                const exposed = take[i] + risk * (take[2] - take[i]);
                take[i] = Math.min(take[i], Math.max(exposed, ...cover));
            }
        }

        blindEliminationCost(holder, prior, outcomes, winValue, intercept = false) {
            if ((!prior[2] && (!intercept || this.rulesVersion < 70)) || holder.role === soyRole || holder.hero === '偽造師' ||
                !this.atMatchPoint(holder, holder.role)) return 0;
            const lethal = this.receiptDeathRisk(holder);
            if (!lethal) return 0;
            if (!this.transit?.protectedFromSwap && this.transit?.swappedBy == null && holder.hand?.some(id =>
                this.cards[id].name === '調包' && this.oneFromWin(holder, holder.role, this.cards[id].color))) return 0;
            // A collector with time to wait risks giving up the lead. In a race,
            // the alternative matters only if a safe teammate is likely to take it.
            const rival = campRoles.find(role => role !== holder.role);
            const ready = this.matchPointSeats(rival);
            const lead = ready.length ? this.jointProb(holder, roles => ready.every(i => roles[i] !== rival)) : 1;
            let cover = 0;
            for (const { player, chance } of outcomes) {
                if (player.i !== holder.i && this.turnBurnSkill(player))
                    cover += chance[2] * this.allyProb(holder, player) * this.blackSupportCapacity(player);
            }
            // The ordinary black penalty is already in the receipt score. Price
            // only the additional value of keeping the winning seat alive.
            const stakes = Math.max(0, winValue - this.blackIntelHarm(2, 2));
            const wait = lead * 0.5 + (1 - lead * 0.5) * Math.min(1, cover);
            const tr = this.transit;
            if (this.rulesVersion < 70 || this.rulesVersion >= 104 || !intercept || !tr || tr.protectedFromSwap || tr.swappedBy != null)
                return lethal * prior[2] * wait * stakes;
            // Taking over starts a new contest. The sender can swap too. Discount
            // only our own finish, leaving the benefit of denying a rival intact.
            const poison = this.hostileContestChance(holder, this.players[tr.sender], true,
                () => this.swapRate * this.swapColorRates[2]);
            const finish = prior.reduce((sum, p, i) => sum +
                (this.oneFromWin(holder, holder.role, colors[i]) ? p : 0), 0);
            const black = prior[2] + (1 - prior[2]) * poison;
            return finish * poison * stakes + black * wait * stakes +
                (black - prior[2]) * this.blackIntelHarm(2, 2);
        }

        // Accepting opens the contest with this seat. With a swap in its missing
        // color it can finish there, whatever was delivered.
        claimFinishValue(holder, sender, locked) {
            const tr = this.transit;
            if (this.rulesVersion < 123 || !tr || holder !== this.players[holder.i] || holder.role === soyRole ||
                D.contestRestriction('調包', tr, holder.i) || !holder.hand.some(id => this.cards[id].name === '調包' &&
                this.oneFromWin(holder, holder.role, this.cards[id].color))) return 0;
            const { moveRisk } = this.selfContestRisks(holder, this.sendContestModel(holder), sender.i !== holder.i && !locked);
            return (1 - moveRisk) * factionWinValue;
        }

        receiptPolicy(holder, sender, delivery, outcomes, locked) {
            const directReturn = this.rulesVersion >= 23 && !this.isBlocker(holder) && delivery === '直達' &&
                outcomes.length === 1 && outcomes[0].player.i === sender.i;
            const intrinsic = colors.map((color) => directReturn || (this.rulesVersion >= 149 && this.oneFromWin(holder, holder.role, color)) ?
                this.settledIntelValue(holder, holder, color, sender) :
                this.recipientOutcomeValue(holder, holder, color, sender));
            const returned = directReturn ? this.directDeliveryValues(holder, sender, sender, holder, locked, 0.9) : null;
            if (this.rulesVersion >= 149 && returned && this.ally(holder, sender)) {
                // A refusal starts a contest at the sender. Another seat can
                // intercept before the teammate banks even a harmless first card.
                const side = campRoles.indexOf(holder.role);
                const rate = this.contestCardRate - this.lureRate;
                const loss = this.hostileContestChance(holder, sender, true, q => q.i === sender.i ? 0 : rate);
                returned.values[side] -= Math.max(0, returned.values[side]) * loss;
            }
            const expectedPass = returned?.values ?? this.routeValues(holder, sender, outcomes, 1, false);
            let pass = directReturn ? expectedPass : this.knownRouteValues(holder, sender, outcomes, expectedPass);
            const forwardedGain = this.quickDecryptHandValue(holder, outcomes[0]?.player);
            if (forwardedGain) pass = pass.map(value => value + forwardedGain);
            const own = campColors[holder.role];
            const passOpportunity = (outcomes.length > 1 ? 3.5 : 0.6) * (1 - this.endgameWeight(holder));
            // These three seats can absorb an ordinary delivery and clear a black on their own turn.
            // Let a winning pass, a lethal return or an already exposed holder override that preference.
            const capacity = this.rulesVersion >= 56 && this.turnBurnSkill(holder) ?
                campProgressValue(true, 0) * this.blackSupportCapacity(holder) : 0;
            let claim = capacity;
            if (this.rulesVersion >= 70 && claim) {
                // A safe black that would earn no cards has less reason to displace
                // a teammate's receipt. Keep the value of absorbing an actual threat.
                if (this.hasSkill(holder, '英雄')) claim *= this.drawGain(holder, this.heroDrawCount) / this.heroDrawCount;
                if (this.hasSkill(holder, '陽謀') && !this.botHandSpace(holder)) claim = 0;
            }
            const take = intrinsic.map((v, i) => {
                if (this.rulesVersion >= 82 && holder.role === soyRole) return v;
                if (i === 2) return v + claim;
                const surplus = this.soyTeam && holder.role === soyRole && this.intelCount(holder, colors[i]) >= soyColorGoal;
                return v + claim - (surplus || (own && !this.countsTowardWin(holder, colors[i])) ? passOpportunity : 0);
            });
            // Only the black branch of an original open text signals a planned
            // 英雄本色 return. A hidden replacement or a lethal return is different.
            if (this.rulesVersion >= 66 && capacity && delivery === '文本' && sender.i !== holder.i &&
                this.transit?.swappedBy == null && this.canUseReceiptSkill(sender, '英雄本色') && this.answersBlack(sender, sender) &&
                this.intelCount(sender, '黑') < 2 && this.allyProb(holder, sender) >= 0.8) {
                take[2] = Math.min(take[2] - claim, pass[2] - 1.5);
            }
            if (this.fullHeroHand(holder) && outcomes.every(({ player }) =>
                (this.rulesVersion >= 131 ? this.blackDeathRisk(holder, player) < 0.5 : this.intelCount(player, '黑') < 2) &&
                !this.rivalFinishChance(holder, player, '黑'))) take[2] = Math.min(take[2], pass[2] - 1);
            let prior = returned?.prior ?? this.hiddenColorWeights(holder, sender, delivery, locked, holder);
            if (this.rulesVersion >= 92 && directReturn && !locked && this.transit?.swappedBy == null && take[2] > pass[2] &&
                this.canUseReceiptSkill(holder, '英雄本色') && this.ally(holder, sender) && this.alivePlayers().length > 2) {
                // An ally choosing Ma while a rival is exposed is evidence for a black
                // delivery. Reweight only the blind decision. A known winner still goes back.
                const shot = this.heroicRelayPriority(holder, holder) * this.allyProb(holder, sender);
                if (shot) {
                    const intent = shot * Math.min(take[2] - pass[2], this.blackIntelHarm(2, 2));
                    const weights = prior.slice();
                    weights[2] *= 1 + intent / campProgressValue(true, 0);
                    // A winning return can be sought through many addresses.
                    // Only Ma can take this direct and place the third black.
                    if (this.atMatchPoint(sender, holder.role) && !this.atMatchPoint(holder, holder.role)) {
                        const alternatives = this.alivePlayers().filter(q => q.i !== sender.i && q.i !== holder.i &&
                            !this.hasSkill(q, '速譯') && !this.turnBurnSkill(q));
                        weights[colors.indexOf(own)] /= 1 + shot * alternatives.length;
                    }
                    prior = normalize(weights);
                }
            }
            let blindTake = this.blindReceiptValue(holder, sender, delivery, take, prior);
            const blindPass = meanValue(prior, expectedPass) + (this.rulesVersion >= 46 ? forwardedGain : 0);
            // A two-black holder can still contest after refusing a direct. Do not risk
            // elimination on a likely black just because the sender could be fishing for a return.
            // 線報員 wins on either color, so his third true intel is worth weighing against the third black.
            const spendsShot = this.rulesVersion >= 149 && this.intelCount(holder, '黑') >= 2 && this.canSnipeOwnBlack(holder) &&
                !this.ally(holder, sender) && prior[2] > this.winningReceiptChance(holder, prior);
            if (this.rulesVersion >= 58 && directReturn && take[2] < 0 && prior[2] > 0 && (this.receiptDeathRisk(holder) >= 0.5 || spendsShot) &&
                !(this.rulesVersion >= 124 && holder.hero === '線報員')) {
                const likelyBlack = prior[2] >= 0.6 && this.allyProb(holder, sender) <= 0.35;
                // A behavioral read alone cannot make a third black safe.
                // Keep the option to stop a credible winning return or to
                // swap in our own winner. Known colors use take/pass below.
                const unverified = this.rulesVersion >= 97 && this.knownRoleOf(holder, sender) !== holder.role &&
                    this.rivalFinishChance(holder, sender) < 0.35;
                const canFinish = !this.transit?.protectedFromSwap && this.transit?.swappedBy == null &&
                    holder.hand?.some(id => this.cards[id].name === '調包' && this.oneFromWin(holder, holder.role, this.cards[id].color));
                if (!canFinish && (likelyBlack || unverified)) blindTake = Math.min(blindTake, blindPass - 1.5);
            }
            const privateInspection = this.rulesVersion >= 6 && (delivery !== '文本' || this.transit?.swappedBy != null);
            if (!this.isBlocker(holder) && (this.rulesVersion < 54 || holder.role !== soyRole) && (this.rulesVersion >= 8 || privateInspection)) {
                // Price denying a rival the original color before the contest.
                const rival = campRoles.findIndex((role) => role !== holder.role);
                const openText = this.rulesVersion >= 8 && delivery === '文本' && this.transit?.swappedBy == null;
                take[rival] = intrinsic[rival] + claim + (openText ? 0.25 : -0.3);
            }
            const finish = this.claimFinishValue(holder, sender, locked);
            if (finish > 0) {
                for (const i of [0, 1, 2]) take[i] = Math.max(take[i], finish);
                blindTake = Math.max(blindTake, finish);
            }
            if (this.rulesVersion >= 131 && this.hasWinningPlacement(holder)) {
                // A teammate's elimination doesn't cost us the win. Only a rival
                // who can finish on this delivery justifies gambling on a blind claim.
                const emergency = outcomes.some(({ player, chance }) => colors.some((c, i) =>
                    chance[i] * prior[i] > 0 && this.rivalFinishChance(holder, player, c) >= 0.5));
                if (!emergency) blindTake = Math.min(blindTake, blindPass - 2);
                if (!outcomes.some(({ player, chance }) => chance[2] && this.rivalFinishChance(holder, player, '黑') >= 0.5))
                    take[2] = Math.min(take[2], pass[2] - 2);
            }
            // Only color-specific decisions and inspections use these adjusted
            // values. The blind action already has its own replacement model.
            if (this.rulesVersion >= 94 && holder.i !== sender.i && take[2] < 0 &&
                (this.transit || delivery === '文本')) this.priceLethalSwap(holder, sender, take, pass, outcomes);
            let inspect = meanValue(prior, take.map((v, i) => Math.max(v, pass[i])));
            if (privateInspection) {
                // Price the ability to block a winning color but refuse black. Compare choosing
                // per color with committing to one choice, using the same downstream stakes.
                const fixedChoice = Math.max(meanValue(prior, take), meanValue(prior, pass));
                inspect = Math.max(blindTake, blindPass) + (inspect - fixedChoice);
            }
            if (this.rulesVersion >= 106 && privateInspection && this.isBlocker(holder) && take[2] < 0 && prior[2]) {
                // Waiting keeps the option to collect a known mission color.
                // Only the excess chance of progress over a bad receipt justifies
                // gambling on that private goal. Blocking the route still counts
                // in full, and a decrypt keeps its informed value above.
                const progress = prior.reduce((sum, p, i) => sum + (take[i] > 0 ? p : 0), 0);
                const gain = meanValue(prior, take.map(v => Math.max(0, v)));
                if (progress) blindTake -= gain * Math.min(1, (1 - progress) / progress);
                if (this.rulesVersion >= 149 && delivery === '直達') {
                    // A camp can unload an unwanted card on a willing reader.
                    // Discount collection only, keeping the value of denying a win.
                    const camp = 1 - this.roleProbs(holder)[sender.i][soyRole];
                    blindTake -= camp * Math.min(4, gain / 2);
                }
            }
            if (this.rulesVersion >= 69 && privateInspection && holder.i !== sender.i && take[2] < 0) {
                const stakes = Math.max(...take, this.blackIntelHarm(2, 2) + campProgressValue(true, 2));
                blindTake -= this.blindEliminationCost(holder, prior, outcomes, stakes);
            }
            // Keep the last decrypt for a later threat if everyone on this route
            // is still at opening stakes.
            const decryptReserve = this.rulesVersion >= 8 && !this.intelCount(holder, '黑') &&
                !(this.rulesVersion >= 54 ? this.winningProgress(holder, holder.role) : this.intelCount(holder, own)) &&
                !outcomes.some(({ player }) => this.rulesVersion >= 54 || this.isBlocker(holder) ?
                    this.playerWinDanger(holder, player) > 0 : this.intelCount(player, own === '紅' ? '藍' : '紅')) ? 2.8 : 0;
            return { take, pass, blindTake, blindPass, inspect, decryptReserve, prior };
        }

        // Work backwards from the first compulsory receipt. A blind seat uses one decision for all
        // colors. A seat that can see the card makes the same color-specific comparison as holderDecide.
        routeOutcomes(viewer, sender, delivery, route, knownTo = []) {
            let end = route.findIndex((q) => this.lockedSeats.has(q.i));
            const locked = route[end];
            if (end < 0) end = route.length - 1;
            const outcomes = [{ player: route[end], chance: [1, 1, 1] }];
            const beliefs = this.roleProbs(viewer);
            const sendingCipher = this.rulesVersion >= 8 && delivery === '密電' && !this.transit &&
                viewer.i === sender.i && !locked && route.length > 1;
            for (let j = end - 1; j >= 0; j--) {
                const q = route[j];
                const chance = [0, 0, 0];
                const uncertain = this.rulesVersion >= 106 && this.factions.filter(r => beliefs[q.i][r]).length > 1;
                const receiptRoles = uncertain ? colors.map(() => this.factions.map(() => 0)) : null;
                const bounce = [0, 0, 0];
                const returnRate = this.returnRate + (this.canExchangeProbe(q) ? this.probeRate : 0);
                const canReturn = sendingCipher && j === 0 ? 1 - (1 - returnRate) ** q.hand.length : 0;
                const visible = (delivery === '文本' && this.transit?.swappedBy == null) || this.transit?.publicColor ||
                    knownTo.includes(q.i) || ((this.rulesVersion >= 12 || q.concealed) && this.hasSkill(q, '速譯'));
                for (const role of this.factions) {
                    const prob = beliefs[q.i][role];
                    if (!prob) continue;
                    const seat = q.i === viewer.i ? viewer : this.assumedPlayer(q, role);
                    const policy = this.receiptPolicy(seat, sender, delivery, outcomes, locked);
                    let blind = takeChance(policy.blindTake - policy.blindPass);
                    if (this.rulesVersion >= 3 && !visible && q.i !== viewer.i) {
                        const seen = this.blindReceipts[q.i].filter((s) => s.sender === sender.i && s.delivery === delivery).slice(-8);
                        // An unseen card can always be declined for free, even by a seat the BOT expects to take.
                        blind = (4 * (0.05 + 0.85 * blind) + seen.filter((s) => s.took).length) / (4 + seen.length);
                    }
                    // Estimate access to a printed 破譯 using the deck for this rules version.
                    let inspect = visible ? 1 : 0;
                    const inspectCost = 1.5 + policy.decryptReserve;
                    if (!visible && policy.inspect > Math.max(policy.blindTake, policy.blindPass) + inspectCost) {
                        inspect = q.i === viewer.i && viewer.hand
                            ? Number(viewer.hand.some((id) => this.cards[id].name === '破譯'))
                            : 1 - (1 - this.decryptRate) ** q.hand.length;
                    }
                    // A reversal at the first seat goes straight to the sender. The
                    // sender can estimate access to 退回 from the public hand size.
                    let reverse, blindReturn = 0;
                    if (canReturn) {
                        reverse = colors.map((col) => 0.9 * this.recipientOutcomeValue(seat, sender, col, sender));
                        blindReturn = canReturn * takeChance(meanValue(policy.prior, reverse) - 3 - Math.max(policy.blindPass, policy.blindTake));
                    }
                    for (let i = 0; i < colors.length; i++) {
                        const informed = takeChance(policy.take[i] - policy.pass[i]);
                        const informedReturn = canReturn && canReturn * takeChance(reverse[i] - 3 - Math.max(policy.take[i], policy.pass[i]));
                        bounce[i] += prob * (inspect * informedReturn + (1 - inspect) * blindReturn);
                        const took = prob * (inspect * informed * (1 - informedReturn) + (1 - inspect) * blind * (1 - blindReturn));
                        chance[i] += took;
                        if (receiptRoles) receiptRoles[i][this.factions.indexOf(role)] = took;
                    }
                }
                for (const later of outcomes) {
                    for (let i = 0; i < colors.length; i++) later.chance[i] *= 1 - chance[i] - bounce[i];
                }
                for (let i = 0; i < colors.length; i++) outcomes[0].chance[i] += bounce[i];
                // P(camp | accepted this color). Subsequent changes to reach
                // scale every camp equally, including bounces to the sender.
                const outcome = { player: q, chance };
                if (receiptRoles) {
                    outcome.readBy = viewer.i;
                    outcome.receiptRoles = receiptRoles.map((row, i) => chance[i] ? normalize(row) : null);
                }
                outcomes.push(outcome);
            }
            if (sendingCipher && outcomes[0].chance[2] < 1) {
                // Accepted ciphers can still be moved in the contest. Back off a low
                // return forecast toward publicly settled black rings, in proportion
                // to the table's opportunity to redirect. Two returns in four is the
                // initial estimate from self-play, before this table has any evidence.
                const history = this.blackCipherReceipts;
                const observed = (2 + history.returned) / (4 + history.total);
                const cardsInPlay = route.reduce((n, p) => n + p.hand.length, -1); // sender pays one card
                const contest = 1 - (1 - this.lureRate) ** Math.max(0, cardsInPlay);
                const expected = outcomes[0].chance[2];
                const extra = 0.7 * contest * Math.max(0, observed - expected);
                for (const stop of outcomes.slice(1)) stop.chance[2] *= 1 - extra / (1 - expected);
                outcomes[0].chance[2] += extra;
            }
            return outcomes;
        }

        // Only red and blue can end the game. A soy observer has to watch both.
        rivalFinishChance(viewer, target, color) {
            if (viewer.i === target.i) return 0;
            let chance = 0;
            for (const role of campRoles) {
                if (role === viewer.role) continue;
                if (color ? this.oneFromWin(target, role, color) : this.atMatchPoint(target, role))
                    chance += this.roleProbs(viewer)[target.i][role];
            }
            return chance;
        }

        fullHeroHand(p) {
            return this.rulesVersion >= 130 && this.hasSkill(p, '英雄') && !this.refillSpace(this.players[p.i]);
        }

        benefitsFromBlack(target) {
            if (this.intelCount(target, '黑') >= 2) return false;
            if (this.canUseReceiptSkill(target, '英雄本色')) return true;
            if (this.canUseReceiptSkill(target, '英雄'))
                return this.rulesVersion >= 130 ? !this.fullHeroHand(target) : this.players.some(q => q.alive && this.handSpace(q));
            return this.canUseReceiptSkill(target, '陽謀') && this.botHandSpace(target) > 0 &&
                this.players.some(q => q.alive && q.i !== target.i && q.hand.length);
        }

        blackAttackPriority(viewer, target) {
            if (target.hero === '偽造師') return 0;
            if (this.rulesVersion >= 111 && this.benefitsFromBlack(target)) return 0;
            const threat = this.rivalFinishChance(viewer, target);
            if (threat < 0.35 || threat <= this.allyProb(viewer, target)) return 0;
            // Don't re-add a focus-fire bonus to a third black that would
            // hand the opposing camp a decisive numerical advantage.
            if (this.rulesVersion >= 99 && this.isBlocker(viewer) && this.intelCount(target, '黑') >= (this.rulesVersion >= 141 ? 1 : 2) &&
                this.independentAttackValue(viewer, target) <= 0) return 0;
            // A black that enables 小馬哥 to kill one of us is not automatically
            // an attack worth preserving. The ordinary contest values still
            // account for preventing a win and for his shot even on death.
            if (this.rulesVersion >= 94 && viewer.role !== soyRole && this.canUseReceiptSkill(target, '英雄本色') &&
                this.blackReceiptValue(viewer, target) <= 0) return 0;
            // Removing the last member of either camp ends a soy player's game.
            if (viewer.role === soyRole && this.intelCount(target, '黑') === 2 &&
                campRoles.some(role => this.atMatchPoint(target, role) && this.roleProbs(viewer)[target.i][role] > 0 &&
                    this.players.filter(q => !q.alive && q.role === role).length === this.roleCounts[role] - 1)) return 0;
            return threat;
        }

        // Only expand the list of targets for a new delivery. An attack on a
        // collector during a contest has separate reasons to preserve the black.
        blackFinishPriority(viewer, target) {
            if (viewer.role === soyRole || target.hero === '偽造師' || !target.alive || target.i === viewer.i ||
                this.intelCount(target, '黑') !== 2) return 0;
            const odds = this.roleProbs(viewer)[target.i];
            const rival = this.blackOpponentChance(viewer.role, odds);
            if (rival <= 0.5 || this.blackPlacementScore(viewer, target) <= 0) return 0;
            const confidence = rival - odds[viewer.role];
            if (this.rulesVersion >= 105 && this.canUseReceiptSkill(target, '英雄本色')) {
                // A marginal trade cannot earn the full bonus for a clean kill.
                const net = this.blackReceiptValue(viewer, target);
                return confidence * Math.max(0, Math.min(1, net / this.blackIntelHarm(2, 0)));
            }
            return confidence;
        }

        heroicRelayPriority(viewer, shooter) {
            if (this.rulesVersion >= 131 && this.blackDeathRisk(viewer, shooter) >= 0.5) return 0;
            if (viewer.role === soyRole || !this.canUseReceiptSkill(shooter, '英雄本色') ||
                this.intelCount(shooter, '黑') >= 2 || this.allyProb(viewer, shooter) <= 0.5) return 0;
            // Ma chooses the victim using his own evidence. The sender can only
            // project his public view, and cannot count on a private probe.
            const ma = viewer.i === shooter.i ? viewer : this.assumedPlayer(shooter, viewer.role);
            let best = 0;
            for (const q of this.players) {
                if (q.i === viewer.i) continue;
                const finish = this.blackFinishPriority(ma, q);
                if (!finish) continue;
                if (ma === viewer) best = Math.max(best, finish);
                else {
                    // Team sizes correlate the two seats. Charge the risk of
                    // arming the wrong side even when both marginal reads lean our way.
                    const rival = campRoles.find(role => role !== viewer.role);
                    const hit = this.jointProb(viewer, roles => roles[shooter.i] === viewer.role && roles[q.i] === rival);
                    best = Math.max(best, 2 * hit - 1);
                }
            }
            return best;
        }

        rivalCollectors(sender) {
            if (this.isBlocker(sender)) return this.alivePlayers().filter((q) => q !== sender && this.blockerProgress(q) === 2);
            const rivals = campRoles.filter(role => role !== sender.role);
            const beliefs = this.roleProbs(sender);
            return this.alivePlayers().filter(q => q !== sender && rivals.some(role =>
                this.winningProgress(q, role) >= this.victoryThreshold(q) - 1 && beliefs[q.i][role] > 0));
        }

        unseenCards(sender) {
            const known = new Set((sender.hand || []).concat(this.players.flatMap((q) => q.intel)));
            if (this.rulesVersion >= 43 && this.transit && this.visibleTransitCard(this.transit, sender.hand ? sender.i : null))
                known.add(this.transit.cardId);
            if (this.rulesVersion >= 11) {
                // A public discard stays out of play until the edition recycles it.
                for (let i = this.events.length - 1; i >= 0; i--) {
                    const e = this.events[i];
                    if (e.kind === 'shuffle' && this.rulesVersion < 35) break;
                    if ((e.kind === 'card' || e.kind === 'burn') && e.card != null) known.add(e.card);
                    if (e.kind === 'swap') known.add(e.discarded);
                }
            }
            for (const id of known) {
                if (this.cards[id]?.printedId != null) known.add(this.cards[id].printedId);
            }
            const deck = D.cardsForVersion(this.rulesVersion);
            const copies = this.intelCopies?.length ? this.cards.slice(D.facesForVersion(this.rulesVersion).length)
                .filter(c => !c.marker && c.printedId == null) : [];
            return (copies.length ? deck.concat(copies) : deck).filter(c => !known.has(c.id));
        }

        sendContestModel(sender) {
            const unseen = this.unseenCards(sender);
            const rate = (test) => unseen.filter(test).length / (unseen.length || 1);
            const hands = this.players.filter((q) => q.alive && q !== sender);
            const assignments = this.inferRoles(sender).weighted.map(({ roles, weight }) => {
                const sizes = this.factions.map(() => 0);
                for (const q of hands) sizes[this.factions.indexOf(roles[q.i])] += q.hand.length;
                return { roles, weight, sizes };
            });
            return {
                assignments, publicRoles: this.roleProbs(null),
                collectors: this.rulesVersion >= 11 ? this.rivalCollectors(sender) : [],
                swap: colors.map((col) => rate((c) => c.name === '調包' && c.color === col)),
                intercept: rate((c) => c.name === '截獲'),
                lure: rate((c) => c.name === '調虎離山')
            };
        }

        matchPointLoss(rival, outcomes, visible, canLure, canSwap, model) {
            const loss = [0, 0, 0];
            const holds = (rate, slots) => 1 - (1 - rate) ** slots;
            // A collector can gamble on a face-down intercept even without a decrypt.
            const read = visible ? 1 : blindInterceptChance;
            for (const { roles, weight, sizes } of model.assignments) {
                const collectors = model.collectors.filter(q => roles[q.i] === campRoles[rival] &&
                    (this.rulesVersion < 54 || this.atMatchPoint(q, campRoles[rival])));
                if (!collectors.length) continue;
                const collectorHands = collectors.reduce((n, q) => n + q.hand.length, 0);
                const intercept = holds(model.intercept, collectorHands);
                const winSwap = model.swap[rival];
                const alliedHands = sizes[1 - rival] + (sizes[2] || 0);
                const move = model.intercept + model.lure;
                // A defender can move the intel again. A retained swap can only answer the original.
                const originalStands = 1 - 0.5 * (canLure || canSwap ? 1 : read * holds(move + model.swap[1 - rival] + model.swap[2], alliedHands));
                const replacementStands = 1 - 0.5 * (canLure ? 1 : holds(move, alliedHands));
                let passedCollector = false;
                let reachedHands = 0;
                // Walk the actual route from its first seat to its forced return. Every
                // living collector, including seats off this route, can still intercept.
                for (let i = outcomes.length - 1; i >= 0; i--) {
                    const { player, chance } = outcomes[i];
                    const receiving = collectors.includes(player);
                    if (receiving) reachedHands += player.hand.length;
                    const claim = receiving ? 1 : passedCollector ? read : 0;
                    const original = claim + (1 - claim) * read * intercept;
                    loss[rival] += weight * chance[rival] * original * originalStands;

                    // An earlier collector with a matching swap can choose to accept.
                    // Off-route, the camp needs both an intercept in a collector's hand
                    // and a matching swap in a distinct slot, possibly in a teammate's hand.
                    const personalSwap = holds(winSwap, reachedHands);
                    const otherSlots = Math.max(0, sizes[rival] - Math.max(1, reachedHands));
                    const replacement = receiving ? holds(winSwap, sizes[rival]) :
                        personalSwap + (1 - personalSwap) * intercept * holds(winSwap, otherSlots);
                    for (const color of [1 - rival, 2]) {
                        loss[color] += weight * chance[color] * replacement * replacementStands;
                    }
                    passedCollector ||= receiving;
                }
            }
            return loss;
        }

        selfContestRisks(actor, model, canBeLured) {
            const rival = 1 - campRoles.indexOf(actor.role);
            const badSwap = model.swap.reduce((sum, rate, i) =>
                sum + (this.oneFromWin(actor, actor.role, colors[i]) ? 0 : rate), 0);
            const move = model.intercept + (canBeLured ? model.lure : 0);
            let swapRisk = 0, moveRisk = 0;
            for (const { weight, sizes } of model.assignments) {
                const slots = this.rulesVersion >= 54 ? sizes.reduce((sum, n, i) => sum + (this.factions[i] !== actor.role ? n : 0), 0) : sizes[rival] + sizes[2];
                swapRisk += weight * (1 - (1 - badSwap) ** slots);
                moveRisk += weight * (1 - (1 - move) ** slots);
            }
            // The replacement is face down. Estimate whether a defender will use an available
            // intercept/lure, with the same blind match-point read used for the original send.
            const read = 0.8 * (0.25 + 0.75 * model.publicRoles[actor.i][actor.role]);
            return { swapRisk, moveRisk: moveRisk * read };
        }

        priceRefillOnSend(sender, outcomes, model, visible, winningSwap, values, delivery) {
            // The send frees one of Jin's own slots before anyone can interfere.
            const space = Math.min(this.handLimit, this.handSpace(sender) + 1);
            let draws = space;
            if (this.refillDrawCount) {
                // From v95 each outside action can pay six cards to a seat not yet named.
                draws = Math.max(0, ...this.refillCandidates(sender, q => q.hand.length - Number(q === sender)).map(q =>
                    q === sender ? this.refillCount(space) :
                    this.ally(sender, q) ? this.handGain(sender, Math.min(space, this.refillBonusCount), this.handLimit - space) +
                        (2 * this.allyProb(sender, q) - 1) * this.handGain(q, this.refillCount(this.handSpace(q))) : 0));
                if (!draws) return;
            } else for (const q of this.alivePlayers()) {
                // Only the first outside action pays, including Jin's own bonus if he replenishes a teammate.
                if (q === sender || !this.ally(sender, q)) continue;
                draws = Math.max(draws, Math.min(space, this.refillBonusCount) +
                    (2 * this.allyProb(sender, q) - 1) * this.handSpace(q));
            }
            const reader = outcomes.at(-1).player;
            for (const { player, chance } of outcomes) {
                if (!this.ally(sender, player)) continue;
                const ready = this.atMatchPoint(player, sender.role);
                if (!ready && !this.winningProgress(player, sender.role)) continue;
                // On a return the sender cannot be lured. A winning replacement
                // goes down first and can only be intercepted.
                const replace = player === sender && winningSwap;
                const bait = this.rulesVersion >= 150 && ready && delivery === '直達' && !visible && !replace;
                // A third black, including a killer's follow-up, can cost us the
                // collector. Keep the ordinary win evaluation, without a lure bonus.
                if (bait && this.blackDeathRisk(sender, player) >= 0.5 && this.lethalSwapExposure(sender, player, model)) continue;
                const lure = player === sender || this.lockedSeats.has(player.i) ? 0 : model.lure;
                const swap = replace ? 0 : model.swap.reduce((sum, rate, i) =>
                    sum + (this.advancesFaction(player, sender.role, colors[i]) ? 0 : rate), 0);
                const stop = q => q.i === player.i ? 0 : model.intercept + lure + swap;
                const answer = this.hostileContestChance(sender, sender, true, stop);
                if (!answer) continue;
                // 速譯 sees the original. Refusing or stealing a card never triggers
                // 棄卒保帥. Other defenders still have to judge a hidden return.
                const inspected = !replace && this.hasSkill(reader, '速譯');
                const blind = inspected ? this.hostileContestChance(sender, sender, true,
                    q => q.i === reader.i ? 0 : stop(q)) : answer;
                const read = bait ? (player === sender ? jinContestRate.returned : jinContestRate.addressed) :
                    (0.25 + 0.75 * model.publicRoles[player.i][sender.role]) * (ready ? 0.8 : 0.2);
                const reward = 4 * draws * this.allyProb(sender, player);
                for (const [i, color] of colors.entries()) {
                    const threat = this.advancesFaction(player, sender.role, color);
                    const response = visible && !replace ? (threat ? answer * (ready ? 1 : 0.25) : 0) :
                        (threat ? answer : blind) * read;
                    // A refusal after inspection can itself give the bluff away.
                    // The original must plausibly get here in the winning color too.
                    const reach = !threat && !replace ? Math.min(chance[i], chance[campRoles.indexOf(sender.role)]) : chance[i];
                    if (i === 2 && !replace && this.intelCount(player, '黑') >= 2) continue;
                    values[i] += reach * response * reward;
                    if (!bait || threat || !response) continue;
                    const contested = reach * response * this.allyProb(sender, player);
                    if (color !== '黑') {
                        // The off-color direct has served a purpose. Cancel only
                        // the wasted ally delivery in teamSendValues, keeping the
                        // risk that an opponent intercepts their own color.
                        if (!winningSwap && !this.advancesFaction(reader, sender.role, color))
                            values[i] += contested * this.allyProb(sender, reader) * campProgressValue(true, 1);
                    } else if (!this.benefitsFromBlack(player) && !this.blackDeathRisk(sender, player)) {
                        // An intercept takes the black off our side. A lure can
                        // still return it to Jin, and a swap can also be black.
                        const diverted = (model.intercept + swap - model.swap[2]) / (model.intercept + lure + swap);
                        const harm = this.blackIntelHarm(this.intelCount(player, '黑'), this.winningProgress(player, sender.role));
                        values[i] += contested * diverted * harm;
                    }
                }
            }
        }

        contestedSendValues(sender, outcomes, delivery, canLure, canSwap, model, values, colorIsPublic = false, winningSwap = false) {
            const swapAnswers = Array.isArray(canSwap) ? canSwap : [canSwap, canSwap];
            const candidates = campRoles.map((role, side) => ({ role, side }));
            if (this.soyTeam && sender.role === soyRole)
                candidates.push({ role: soyRole, side: 0 }, { role: soyRole, side: 1 });
            const next = this.nextSeat(sender.i);
            const revised = values.slice();
            if (this.rulesVersion >= 92 && sender.role !== soyRole && this.canRefillOnInterference(sender))
                this.priceRefillOnSend(sender, outcomes, model, delivery === '文本' || colorIsPublic, winningSwap, revised, delivery);
            for (const { player, chance } of outcomes) {
                if (winningSwap && player === sender) {
                    // The sender can swap first on a return. Opponents can still intercept
                    // the winning replacement, but cannot swap again or lure the sender.
                    const { moveRisk } = this.selfContestRisks(sender, model, false);
                    const stakes = this.specialScoringColor(sender, this.ownColor(sender)) ? factionWinValue : 48;
                    const secured = (1 - moveRisk) * stakes + moveRisk * 4;
                    for (const [i, color] of colors.entries()) {
                        const original = this.recipientOutcomeValue(sender, sender, color, sender);
                        revised[i] += chance[i] * (secured - original);
                    }
                }
                for (const { role, side } of candidates) {
                    const count = this.intelCount(player, colors[side]);
                    const friendly = role === sender.role;
                    if (role === soyRole && !this.soyFinisher(player, colors[side])) continue;
                    if (winningSwap && player === sender && friendly) continue;
                    if (count < (friendly ? 2 : 1)) continue;
                    if (this.rulesVersion >= 47 && friendly && !this.credibleWinningAlly(sender, player)) continue;
                    if (this.rulesVersion >= 11 && !friendly && count >= 2) continue; // priced across the whole table below
                    const canMove = player !== sender && !this.lockedSeats.has(player.i);
                    const moveRate = model.intercept + (canMove ? model.lure : 0);
                    const otherWins = role === soyRole && this.soyFinisher(player, colors[1 - side]);
                    const stopRate = moveRate + (otherWins ? 0 : model.swap[1 - side]) + model.swap[2];
                    const ownMove = !friendly && canMove && canLure;
                    const suspected = 0.25 + 0.75 * model.publicRoles[player.i][role];
                    const blindRead = suspected * (count >= 2 ? 0.8 : 0.5);
                    const readsDanger = delivery === '文本' ? suspected : blindRead;
                    // A second intel can set up a winning return on the collector's next turn.
                    const stakes = count >= 2 ? 48 : player === next ? 30 : 24;
                    for (const { roles, weight, sizes } of model.assignments) {
                        if (roles[player.i] !== role) continue;
                        const defenders = role === soyRole ? sizes[0] + sizes[1] : sizes[1 - side] + (sizes[2] || 0);
                        // The sender knows the original. Other defenders must recognize
                        // an unseen threat and have a legal card to change the outcome.
                        const stop = ownMove || (!friendly && swapAnswers[side]) ? 1 :
                            readsDanger * (1 - (1 - stopRate) ** defenders);
                        if (friendly) {
                            // A winning third card still has to survive the contest, including a forced return.
                            const win = (1 - stop) * stakes + stop * 4; // even a stopped win costs a defender a card
                            revised[side] += chance[side] * weight * (win - campProgressValue(true, 2));
                            continue;
                        }
                        // Blocking costs a card and the other side can answer a relocation.
                        revised[side] -= chance[side] * weight * stakes * (1 - 0.5 * stop);
                        const support = 1 - (1 - model.swap[side]) ** sizes[side];
                        // Once swapped, even an initially face-up card is hidden. A second swap is illegal.
                        const relocate = ownMove ? 1 : blindRead * (1 - (1 - moveRate) ** defenders);
                        const changed = weight * stakes * support * (1 - 0.5 * relocate);
                        revised[1 - side] -= chance[1 - side] * changed;
                        revised[2] -= chance[2] * changed;
                    }
                }
            }
            if (!model.collectors.length) return revised;
            // Both real camps can end the game against the third team.
            for (const [side, role] of campRoles.entries()) {
                if (role === sender.role) continue;
                const loss = this.matchPointLoss(side, outcomes, delivery === '文本' || colorIsPublic, canLure, swapAnswers[side], model);
                for (let i = 0; i < colors.length; i++) revised[i] -= 96 * loss[i];
            }
            return revised;
        }

        blackDirectSupport(sender, target, interceptRate, reach) {
            const capacity = this.blackSupportCapacity(target), ally = this.allyProb(sender, target);
            const odds = this.roleProbs(sender);
            let noHostileCatch = 1, forgeRisk = 0;
            for (const q of this.alivePlayers()) {
                if (q.i === sender.i || q.i === target.i || !q.hand.length) continue;
                const intercept = 1 - (1 - interceptRate) ** q.hand.length;
                noHostileCatch *= 1 - intercept * this.blackOpponentChance(sender.role, odds[q.i]) * (1 - this.blackSupportCapacity(q));
                if (q.hero === '偽造師') {
                    for (const role of campRoles) {
                        if (role !== sender.role && this.oneFromWin(q, role, '黑')) forgeRisk += intercept * odds[q.i][role];
                    }
                }
            }
            // The ally can use the card. An ordinary hostile intercept spends a contest card on black.
            // An opposing Forger at match point can instead turn that same intercept into a win.
            const support = (this.rulesVersion >= 69 ? Math.max(0, 2 * ally - 1) : ally >= 0.6 ? 2 * ally - 1 : 0) * capacity * reach;
            return support * (campProgressValue(true, 0) + (1 - noHostileCatch) * this.blackIntelHarm(0, 0)) - forgeRisk * factionWinValue;
        }

        // A voluntary 速譯 reader can reject the replacement. A sealed send
        // has no swap window. Other claims may still have a friendly sniper.
        lethalSwapExposure(p, q, model) {
            if (!model.swap[2] || (q.i !== p.i && this.hasSkill(q, '速譯') && !this.lockedSeats.has(q.i))) return 0;
            const danger = this.blackDeathRisk(p, q);
            if (!danger || !this.ally(p, q)) return 0;
            const access = this.hostileContestChance(p, p, true, other => other.i === q.i ? 0 : model.swap[2]);
            const cover = this.players.find(s => s.sniperUsesLeft && this.hasSkill(s, '狙擊') && this.answersReceipt(s, q));
            return access * danger * (cover ? 1 - this.allyProb(p, cover) : 1);
        }

        // Keep the send and the answer to it in the same evaluation. The first
        // reader of a text can pass for free, and a hostile intercept on a direct
        // can score the other team's color even when we trust the addressee.
        teamSendValues(p, delivery, outcomes, model, values, visible, winningSwap) {
            const { player: target, chance } = outcomes.at(-1);
            const side = campRoles.indexOf(p.role), rival = 1 - side;
            const ally = this.allyProb(p, target), enemy = this.roleProbs(p)[target.i][campRoles[rival]];
            // A black swap can remove the collector as well as deny the
            // original. Charge the loss separately from any refill reward.
            if (this.rulesVersion >= 149) for (const { player, chance: reach } of outcomes) {
                if (player === p && winningSwap) continue;
                const risk = this.lethalSwapExposure(p, player, model);
                if (!risk) continue;
                const progress = this.winningProgress(player, p.role);
                const loss = this.blackIntelHarm(2, progress) + campProgressValue(true, progress);
                for (const i of [0, 1]) values[i] -= reach[i] * risk * this.allyProb(p, player) * loss;
            }
            const back = outcomes[0].player === p;
            if (visible && back && !winningSwap && this.intelCount(target, '黑') >= 2 && enemy >= 0.65 &&
                !this.benefitsFromBlack(p) && p.hero !== '偽造師') {
                const harm = this.blackIntelHarm(this.intelCount(p, '黑'), this.winningProgress(p, p.role));
                values[2] -= (1 - chance[2]) * harm;
            }
            if (delivery !== '直達') return;
            if (ally >= 0.65 && this.blackDeathRisk(p, target) >= 0.5)
                values[2] -= ally * chance[2] * this.blackIntelHarm(2, this.winningProgress(target, p.role));
            const winOnReturn = back && (winningSwap || this.oneFromWin(p, p.role, colors[side]));
            if (enemy >= 0.65 && !winOnReturn) values[side] -= enemy * campProgressValue(true, 2);
            if (!this.advancesFaction(target, p.role, colors[rival]) && !winningSwap) {
                const caught = this.hostileContestChance(p, p, true, q => q === target ? 0 : model.intercept);
                const gift = enemy * (1 + this.winningProgress(target, campRoles[rival]));
                values[rival] -= (ally + gift + caught) * campProgressValue(true, 1);
            }
            // A black to a ready Ma either fuels his counterattack and refill,
            // costs an opponent a swap, or leaves an interceptor holding black.
            if (this.hasSkill(target, '不屈') && this.atMatchPoint(target, p.role) && this.credibleWinningAlly(p, target) &&
                this.blackDeathRisk(p, target) < 0.5 && (!back || this.blackDeathRisk(p, p) < 0.5)) {
                const pressure = this.hostileContestChance(p, p, true, q =>
                    (q === target || this.benefitsFromBlack(q) ? 0 : model.intercept) + model.swap[side]);
                values[2] += ally * chance[2] * (campProgressValue(true, 1) * pressure +
                    this.maDraws(target) * 3 + campProgressValue(true, 0));
            }
        }

        // The sender cannot intercept, even after a change of hands. The rate
        // already excludes his cards. A proven blocker is more likely to keep
        // an intercept than a random card. Price each other seat separately.
        bladeStopChance(p, target, model, { black = false, read = 1, other = 0 }) {
            return this.hostileContestChance(p, p, true, q => {
                if (q === target || (black && !this.benefitsFromBlack(q))) return read * other;
                const rate = model.intercept;
                const held = this.publicClues[q.i].interceptedTrue ? 1 - (1 - rate) ** 2 : rate;
                return Math.min(1, read * (held + other));
            });
        }

        sendScore(p, cardId, route, cache, delivery = this.cards[cardId].delivery, colorIsPublic = false,
            color = this.cards[cardId].color, { interceptOnly = false, protectedFromSwap = interceptOnly } = {}) {
            const considerContest = this.rulesVersion >= 10 && !this.isBlocker(p);
            // A card sent as intel cannot also answer the contest from our hand.
            const canLure = considerContest && !interceptOnly && p.hand.some((id) => id !== cardId && this.cards[id].name === '調虎離山');
            const decryptValue = this.quickDecryptHandValue(p, route[0], true);
            // A hostile first reader can take the sole remaining card before a
            // refusal. Do not count on having that swap on the return.
            const exposedSwap = this.rulesVersion >= 92 && this.rulesVersion < 94 && p.hand.length === 2 && decryptValue < 0;
            const swaps = considerContest && !protectedFromSwap && !exposedSwap ?
                p.hand.filter(id => id !== cardId && this.cards[id].name === '調包') : [];
            const swapAnswers = campRoles.map(role => swaps.some(id => this.cards[id].color !== campColors[role]));
            const winningSwap = this.rulesVersion >= 43 && swaps.some(id => this.oneFromWin(p, p.role, this.cards[id].color));
            const key = delivery + route[0].i + (colorIsPublic ? '/公開' : '') + (canLure ? '/移' : '') + '/換' + swapAnswers.map(Number).join('') +
                (interceptOnly ? '/密令' : protectedFromSwap ? '/防調包' : '') + (winningSwap ? '/致勝調包' : '');
            let { values, blackReach } = cache?.get(key) ?? {};
            if (!values) {
                const knownTo = colorIsPublic ? route.map((q) => q.i) : [];
                const outcomes = this.routeOutcomes(p, p, delivery, route, knownTo);
                blackReach = outcomes.at(-1).chance[2];
                values = this.routeValues(p, p, outcomes);
                if (this.rulesVersion >= 87 && p.ai && this.isBlocker(p)) {
                    // The first reader can always claim it. For later seats use
                    // the forecast, including refusals and the end of a locked route.
                    const odds = this.roleProbs(p);
                    for (const i of [0, 1]) {
                        let risk = 0;
                        for (const { player, chance } of outcomes) {
                            if (player === p) continue;
                            const setup = this.rulesVersion >= 141 ? campRoles.reduce((sum, role) =>
                                this.advancesFaction(player, role, colors[i]) &&
                                this.winningProgress(player, role) === this.victoryThreshold(player) - 2 ?
                                    sum + odds[player.i][role] : sum, 0) :
                                this.intelCount(player, colors[i]) === 1 ? 1 - odds[player.i].打醬油 : 0;
                            risk += (player === route[0] ? 1 : chance[i]) * setup;
                        }
                        // A second card costs more than a mission completion or
                        // a refill incentive, but less than a visible third.
                        values[i] -= 60 * Math.min(1, risk);
                    }
                    if (this.rulesVersion >= 149 && outcomes[0].player === p) {
                        // The only free way to collect our own send is for the
                        // entire route to pass and the return to survive a contest.
                        const rate = this.contestCardRate - this.lureRate + (protectedFromSwap ? 0 : this.swapRate * this.swapColorRates[2]);
                        const risk = this.hostileContestChance(p, p, true, () => rate);
                        for (const i of [0, 1]) values[i] -= outcomes[0].chance[i] * risk *
                            Math.max(0, this.independentReceiptValue(p, colors[i], false));
                    }
                }
                if (this.rulesVersion >= 8 && delivery === '密電') {
                    // The sender suffers the full black intel even after five refusals.
                    values[2] = outcomes.reduce((sum, { player, chance }) =>
                        sum + chance[2] * this.recipientOutcomeValue(p, player, '黑', p), 0);
                    const friendly = outcomes.reduce((sum, { player, chance }) => sum + chance[2] * this.allyProb(p, player) *
                        (this.rulesVersion >= 56 ? 1 - this.blackSupportCapacity(player) : 1), 0);
                    // Charge the excess risk of harming our own side when choosing
                    // this route over another card. A likely enemy delivery pays none.
                    values[2] -= Math.max(0, 2 * friendly - 1) * this.blackIntelHarm(0, 0);
                }
                if (!interceptOnly && this.rulesVersion >= 3 && this.intelCount(p, '黑') >= 2 &&
                    !route.some((q) => q.i !== p.i && this.lockedSeats.has(q.i))) {
                    // Even the whole ring can pass. Price that joint outcome separately from typical individual choices.
                    const lethalReturn = this.recipientOutcomeValue(p, p, '黑', p);
                    values[2] = 0.5 * values[2] + 0.5 * lethalReturn;
                }
                if (considerContest) {
                    const model = cache?.get('contest') || this.sendContestModel(p);
                    cache?.set('contest', model);
                    const contest = protectedFromSwap ? { ...model, swap: [0, 0, 0], lure: interceptOnly ? 0 : model.lure } : model;
                    values = this.contestedSendValues(p, outcomes, delivery, canLure, swapAnswers, contest, values, colorIsPublic, winningSwap);
                    if (this.rulesVersion >= 131 && p.role !== soyRole)
                        this.teamSendValues(p, delivery, outcomes, contest, values, colorIsPublic || delivery === '文本', winningSwap);
                    if (this.rulesVersion >= 56 && delivery === '直達') {
                        const address = route[0];
                        const receipt = outcomes.at(-1);
                        values[2] += this.blackDirectSupport(p, address, model.intercept, blackReach);
                        const blade = this.rulesVersion >= 138 && p.role !== soyRole && this.hasSkill(p, '密令');
                        if (blade) {
                            // An ordinary interceptor spends a defense and takes black.
                            // A rival with a live receipt skill can profit instead.
                            const through = 1 - this.bladeStopChance(p, address, contest, { black: true });
                            blackReach *= through;
                            if (values[2] > 0) values[2] *= through;
                            const side = campRoles.indexOf(p.role);
                            if (values[side] > 0 && !this.atMatchPoint(address, p.role)) {
                                const read = colorIsPublic ? 1 : blindInterceptChance;
                                // A refused direct comes back through the same contest. Charging only
                                // the accepted part made an open send beat every order.
                                const contested = this.rulesVersion >= 139 ? 1 : receipt.chance[side];
                                values[side] *= 1 - contested * this.bladeStopChance(p, address, contest, { read });
                            }
                        }
                        // Compare feeding a skill with a real finish. An ordinary direct still has
                        // to be accepted and survive interception, a lure, or a wrong-color swap.
                        if ((!interceptOnly || this.rulesVersion >= 69) && this.atMatchPoint(address, p.role) && this.credibleWinningAlly(p, address)) {
                            const wins = colors.map(col => this.oneFromWin(address, p.role, col));
                            const swap = contest.swap.reduce((sum, rate, i) => sum + (wins[i] ? 0 : rate), 0);
                            const lure = this.lockedSeats.has(address.i) ? 0 : contest.lure;
                            // All opponents and independents can deny a winning third.
                            // A sealed order to a known collector is readable even face down.
                            const read = colorIsPublic ? 1 : (blade ? 1 : 0.8) * (0.25 + 0.75 * contest.publicRoles[address.i][p.role]);
                            let stopped = blade ? this.bladeStopChance(p, address, contest, { read, other: lure + swap }) :
                                read * this.hostileContestChance(p, p, true, q => (q.i === address.i ? 0 : contest.intercept) + lure + swap);
                            // An opponent who misses the winning color can
                            // still recognize the chance to kill the recipient.
                            if (this.rulesVersion >= 149 && read < 1)
                                stopped = Math.min(1, stopped + (1 - read) * this.lethalSwapExposure(p, address, contest));
                            const ally = this.allyProb(p, address);
                            const finish = ally * (1 - stopped) * (factionWinValue - 48);
                            for (const [i, col] of colors.entries()) {
                                if (!wins[i] || this.specialScoringColor(address, col)) continue;
                                // The win already includes the last-round score. An intercepted
                                // third cannot also count towards the collector's round total.
                                const extra = blade && this.endgameWeight(p) ?
                                    this.recipientOutcomeValue(p, address, col, p) - ally * campProgressValue(true, 2) : 0;
                                values[i] += receipt.chance[i] * (finish - extra);
                            }
                        }
                    }
                }
                cache?.set(key, { values, blackReach });
            }
            let value = values[colors.indexOf(color)] - this.handKeepValue(p, cardId) * 0.45 + decryptValue;
            if (this.rulesVersion === 59 && color === '黑' && this.hasSkill(p, '英雄本色')) value += 4;
            const address = route[0];
            if (this.rulesVersion >= 66) {
                // The first reader can claim an exposed winning color immediately.
                // A possible intervention elsewhere is a poor reason to volunteer it.
                if (delivery === '文本' || colorIsPublic) {
                    const risk = this.rivalFinishChance(p, address, color);
                    if (risk) value -= factionWinValue * Math.max(risk, 0.15 * (1 - this.allyProb(p, address)));
                }
                if (color === '黑' && delivery === '直達') {
                    const forced = interceptOnly || this.lockedSeats.has(address.i);
                    const black = this.intelCount(address, '黑');
                    const priority = this.blackAttackPriority(p, address);
                    const reach = this.rulesVersion >= 92 ? blackReach : 1;
                    const finish = this.rulesVersion >= 92 ? this.blackFinishPriority(p, address) : 0;
                    // A black swap can stop a win and add a black in one action.
                    // Save it unless this direct already threatens elimination.
                    if (this.cards[cardId].name === '調包') {
                        const lethal = black === 2 && (priority || finish);
                        value -= (lethal ? 1 - reach : 1) * this.blackIntelHarm(1, 2);
                    }
                    if (forced || (!colorIsPublic && this.intelCount(p, '黑') < 2)) {
                        value += reach * Math.max(priority, finish) * (1 - this.blackSupportCapacity(address)) *
                            (this.blackIntelHarm(black, 2) + campProgressValue(true, 2));
                        if (this.rulesVersion >= 92 && reach && this.canUseReceiptSkill(address, '英雄本色'))
                            value += reach * this.heroicRelayPriority(p, address) *
                                (this.blackIntelHarm(2, 2) + campProgressValue(true, 2));
                    }
                }
            }
            if (this.rulesVersion >= 47 && this.rulesVersion < 69 && interceptOnly && (this.rulesVersion >= 54 || color === campColors[p.role]) && !this.specialScoringColor(address, color) &&
                this.oneFromWin(address, p.role, color) && this.credibleWinningAlly(p, address)) {
                // A sealed third can only be intercepted. Price the win if no opponent
                // can take it, beyond the ordinary contested delivery already scored above.
                const interceptRate = this.contestCardRate - this.lureRate;
                const risk = this.hostileContestChance(p, p, true, q => q.i === address.i ? 0 : interceptRate);
                value += (1 - risk) * this.allyProb(p, address) * (factionWinValue - 48);
            }
            if (this.rulesVersion >= 82 && this.isBlocker(p)) {
                // 老金 needs a contested send to trigger 棄卒保帥. Exposing a winning card is still too costly.
                if (this.pursuingHeroMission(p) && p.hero === '老金' && !p.usedQizu && !this.rivalFinishChance(p, address, color))
                    value += (delivery === '文本' ? 4 : 0) + Math.min(4, address.hand.length);
                if (color !== '黑') {
                    const danger = this.alivePlayers().filter(q => q !== p && q.hand.length)
                        .reduce((risk, q) => Math.max(risk, this.rivalFinishChance(p, q, color)), 0);
                    value -= 18 * danger;
                }
                return value;
            }
            if (this.isBlocker(p)) {
                if (color === '黑') return value;
                // The addressed seat can claim this color, and an off-route collector may intercept it.
                const danger = address.i !== p.i ? this.intelCount(address, color) : 0;
                const interception = this.alivePlayers().some((q) => q.i !== p.i && q.hand.length && this.intelCount(q, color) === 2);
                return value - (danger === 2 ? 90 : danger === 1 ? 7 : 0) - (interception ? 18 : 0);
            }
            if (this.rulesVersion < 9 || color === '黑') return value;
            // Price what the table can infer once the original card is shown.
            // A text gives the tell immediately. A face-down send can hide it until receipt or swap.
            const prior = this.roleProbs(null)[p.i][p.role];
            const likelihood = this.soyTeam && p.role === soyRole ? 1 : color === this.ownColor(p) ? 3 : 1 / 3;
            const posterior = prior * likelihood / (1 - prior + prior * likelihood);
            return value - (delivery === '文本' ? 22 : 17) * (posterior - prior);
        }

        directSendTargetScore(p, q, cardId, cache, skill) {
            if (!q || !q.alive || q.i === p.i) return -35;
            if (this.cards[cardId].locksOnSend || (this.rulesVersion < 7 && skill)) return this.lockedIntelScore(p, q, cardId);
            const { open, sealed } = this.directSendScores(p, q, cardId, cache, skill);
            return Math.max(open, sealed);
        }

        directSendScores(p, q, cardId, cache, skill) {
            const color = this.sendFace(p, cardId, skill).color;
            const blade = this.rulesVersion >= 38 && skill === '亮劍';
            const publicColor = skill === '換日' || (blade && !!campColors[this.publicClues[p.i].confirmed]);
            const open = this.sendScore(p, cardId, [q, p], cache, '直達', publicColor, color, { protectedFromSwap: blade });
            let sealed = this.hasSkill(p, '密令') && this.canTargetWithSkill(p, q, '密令')
                ? this.sendScore(p, cardId, [q], cache, '直達', publicColor, color, { interceptOnly: true })
                : -Infinity;
            if (this.skillNumbers && !(color === '黑' ? this.intelCount(q, '黑') === 2 : this.oneFromWin(q, p.role, color)))
                sealed -= this.limitedUseReserve(p, '密令', 8);
            if (this.rulesVersion >= 69 && color === campColors[p.role] && this.hasSkill(p, '密令')) {
                // A conversion rules out soy. Ordering our own color also identifies
                // a likely partnership. Give up less when our role is already clear.
                const exposed = 1 - this.roleProbs(null)[p.i][p.role];
                const wrong = 1 - this.allyProb(p, q);
                const tell = campProgressValue(true, 0) * exposed * wrong;
                const conversion = blade ? tell : 0;
                const uncertain = this.rulesVersion >= 70 && this.roundNo === 1 && !this.oneFromWin(q, p.role, color) ?
                    campProgressValue(true, 0) * wrong ** 2 : 0;
                // On equal scores, a likely teammate cannot turn an order down.
                const firm = this.rulesVersion >= 139 && this.ally(p, q) ? 0.4 : 0;
                return { open: open - conversion - uncertain, sealed: sealed - conversion - tell - uncertain + firm };
            }
            return { open, sealed };
        }

        sendFace(p, id, skill) {
            const card = this.cards[id];
            if (this.rulesVersion < 12 || skill !== '亮劍') return card;
            const color = campColors[p.role];
            if (this.rulesVersion >= 45 && !color) return card;
            return this.cards[card.bladeIds?.[color] ?? D.bladeFace(id, color)];
        }

        lockedIntelScore(p, target, cardId) {
            return this.recipientOutcomeValue(p, target, this.cards[cardId].color, p) - this.handKeepValue(p, cardId) * 0.45;
        }

        directSendSkill(p, c) {
            if (this.rulesVersion < 5 || c.locksOnSend) return null;
            if (this.rulesVersion >= 7 && c.delivery === '直達') return null;
            if (this.hasSkill(p, '亮劍') && (this.rulesVersion < 45 || campColors[p.role]) &&
                (c.name === '退回' || (c.name === '試探' && (this.rulesVersion < 12 || this.rulesVersion >= 16)))) return '亮劍';
            if (this.hasSkill(p, '預謀') && c.name === '調包') return '預謀';
            if (this.hasSkill(p, '換日') && !p.usedTurn.換日 && c.color === '黑') return '換日';
            return null;
        }

        ringSendScore(p, cardId, cache) {
            return this.sendScore(p, cardId, this.routeAfter(p, p, this.cards[cardId].delivery), cache);
        }

        transitActionChanges(viewer, actor, actionLabel, knowsColor) {
            const tr = this.transit;
            const sender = this.players[tr.sender];
            const holder = this.players[tr.holder];
            const settled = this.rulesVersion >= 37 && changesRecipient(actionLabel);
            const difference = (before, after) => {
                const change = after.map((v, i) => v - before[i]);
                if (this.rulesVersion >= 149 && viewer === actor && viewer.ai && this.isBlocker(viewer) && changesRecipient(actionLabel)) {
                    // Spending a card to move or defend a claim must serve a
                    // table objective. Remove the private mission on either side
                    // of the comparison, including the reverse used by 反調虎.
                    const dest = this.interferenceRecipient(actor, tr, actionLabel);
                    for (const i of [0, 1]) {
                        if (holder.i === viewer.i) change[i] = after[i];
                        if (dest.i === viewer.i) change[i] = -before[i];
                    }
                }
                // Taking a nonlethal black away from an ally costs them their
                // receipt skill. Still allow a winning diversion or third-black rescue.
                if (this.rulesVersion >= 111 && settled && this.benefitsFromBlack(holder) &&
                    this.ally(viewer, holder)) {
                    const dest = this.interferenceRecipient(actor, tr, actionLabel);
                    if (!this.oneFromWin(dest, viewer.role, '黑'))
                        change[2] = Math.min(0, change[2]);
                }
                return change;
            };
            if (this.rulesVersion >= 24 && (!this.isBlocker(viewer) || settled) && tr.delivery === '直達' &&
                changesRecipient(actionLabel)) {
                // Passing leaves the direct with the current claimant. A lure returns it
                // straight to the sender, including after an intercept changed the claimant.
                const address = this.players[tr.intended] || this.players[tr.directTarget];
                const locked = tr.lockedAtSend ? address : null;
                const before = this.directDeliveryValues(viewer, sender, holder, address, locked).values;
                const intercept = actionLabel === '截獲';
                const after = this.directDeliveryValues(viewer, sender, intercept ? actor : sender, address, locked, intercept || settled ? 1 : 0.9).values;
                return difference(before, after);
            }
            const route = this.transitRoute(tr);
            const original = this.routeValues(viewer, sender, this.routeOutcomes(viewer, sender, tr.delivery, route, tr.knownTo), 0, knowsColor, settled);
            let after;
            if (actionLabel === '截獲') {
                after = colors.map((col) => settled ? this.settledIntelValue(viewer, actor, col, sender) :
                    this.recipientOutcomeValue(viewer, actor, col, sender));
            } else {
                const reverse = actionLabel === '退回';
                const rest = this.routeAfter(sender, holder, tr.delivery, reverse ? -tr.dir : tr.dir, reverse ? undefined : tr.visited);
                if (!settled && this.rulesVersion >= 8 && !reverse && actor.i === viewer.i && rest[0].i === actor.i && rest.length > 1) {
                    // Buying the next receipt for myself must be worth taking, including
                    // against my option of declining once the intel reaches me.
                    const onward = this.routeValues(viewer, sender, this.routeOutcomes(viewer, sender, tr.delivery, rest.slice(1), tr.knownTo), 1, knowsColor);
                    return colors.map((color, i) => this.recipientOutcomeValue(viewer, actor, color, sender) - Math.max(original[i], onward[i]));
                }
                after = this.routeValues(viewer, sender, this.routeOutcomes(viewer, sender, tr.delivery, rest, tr.knownTo), 1, knowsColor, settled);
            }
            return difference(original, after);
        }

        canBlockWinningIntel(viewer, tr, minimum = 0) {
            const holder = this.players[tr.holder];
            const color = this.transitColor(tr, viewer.i);
            if (color) return this.rivalFinishChance(viewer, holder, color) > minimum;
            if (!this.rivalFinishChance(viewer, holder)) return false;
            // A winning color and its collector's role must be possible in the same deal.
            const sender = this.players[tr.sender];
            const locked = tr.lockedAtSend ? this.players[tr.intended] : null;
            const mass = this.hiddenColorMass(viewer, sender, tr.delivery, locked, holder, tr, holder);
            const threshold = minimum || (this.rulesVersion >= 139 && tr.swappedBy != null ? credibleSwapWin : 0);
            if (threshold) {
                const total = mass.reduce((sum, row) => sum + row[0] + row[1] + row[2], 0);
                const win = campRoles.reduce((sum, role, side) => sum + (role === viewer.role ? 0 :
                    colors.reduce((n, c, i) => n + (this.oneFromWin(holder, role, c) ? mass[side][i] : 0), 0)), 0);
                return win > total * threshold;
            }
            return campRoles.some((role, side) => role !== viewer.role &&
                colors.some((c, i) => mass[side][i] > 0 && this.oneFromWin(holder, role, c)));
        }

        winningReceiptChance(p, prior) {
            return prior.reduce((sum, chance, i) => sum + (this.oneFromWin(p, p.role, colors[i]) ? chance : 0), 0);
        }

        // Spending 截獲 commits us to the receipt. At two blacks a rescue can
        // reopen 擊殺 and cost a second shot. At one black only the follow-up
        // needs saving. Do not assume a teammate has either shot to spare.
        riskyIntercept(p, tr) {
            const blacks = this.intelCount(p, '黑');
            if (!blacks || p.hero === '偽造師') return false;
            const prior = this.contestColors(p, tr);
            const saves = Number(blacks >= 2) + this.hostileKillerChance(p, p, p.role);
            if (prior[2] * saves < interceptRiskLimit || this.canBlockWinningIntel(p, tr, 0.5)) return false;
            if (this.isBlocker(p)) {
                // The weaker side losing a player is different from losing its last survivor.
                const holder = this.players[tr.holder], odds = this.roleProbs(p)[holder.i];
                const wipeout = campRoles.reduce((sum, role) => sum + (this.campSurvivors(role) === 1 ?
                    odds[role] * this.blackDeathRisk(p, holder, role) : 0), 0);
                return prior[2] * wipeout <= 0.5;
            }
            if (this.winningReceiptChance(p, prior) > 0.5) return false;
            return !!D.contestRestriction('調包', tr, p.i) || !p.hand.some(id => this.cards[id].name === '調包' &&
                this.oneFromWin(p, p.role, this.cards[id].color));
        }

        // The card stays hidden. Infer intent from who chose this address, or
        // who replaced the card here. An intercept/lure cancels the old signal.
        likelyBlackAttack(viewer, tr, holder, danger = this.blackAttackPriority(viewer, holder)) {
            if (!danger) return false;
            const swap = tr.swappedBy != null;
            if (swap && this.rulesVersion >= 139)
                return this.contestColors(viewer, tr)[2] >= 0.65 && !this.canBlockWinningIntel(viewer, tr);
            if (swap) {
                // Previous color is public and is cleared on a change of holder.
                if (!tr.previousColor || tr.previousColor === '黑') {
                    if (this.rulesVersion < 111 || tr.swapTarget !== holder.i ||
                        this.hasSkill(this.players[tr.sender], '棄卒保帥')) return false;
                    const attack = this.jointProb(viewer, roles => roles[tr.swappedBy] !== roles[holder.i] &&
                        roles[tr.swappedBy] !== soyRole && roles[holder.i] !== soyRole &&
                        roles[holder.i] !== viewer.role && this.atMatchPoint(holder, roles[holder.i]));
                    return attack >= 0.65 * danger;
                }
            } else if (tr.delivery !== '直達' || tr.blade || tr.intercepted || tr.directTarget !== holder.i) return false;
            const source = swap ? tr.swappedBy : tr.sender;
            if (source === holder.i) return false;
            // Condition on the holder actually being a rival at match point.
            const feed = this.jointProb(viewer, roles => roles[holder.i] === roles[source] &&
                roles[holder.i] !== viewer.role && roles[holder.i] !== soyRole && this.atMatchPoint(holder, roles[holder.i]));
            // Discarding a true card here is stronger evidence of trying to stop
            // a win than simply addressing a face-down card to the collector.
            return feed < danger * (swap ? 0.65 : 0.5);
        }

        transitActionValue(viewer, actor, actionLabel) {
            const tr = this.transit;
            const knowsColor = tr.faceUp || !!tr.publicColor || tr.knownTo.includes(viewer.i);
            if (this.rulesVersion >= 149 && viewer === actor && actor.ai && actionLabel === '截獲' && tr.declined?.has(actor.i)) {
                // A different claimant can create a new emergency. Otherwise
                // do not pay for the very card we could have claimed for free.
                const holder = this.players[tr.holder];
                const rescue = this.ally(actor, holder) && this.blackDeathRisk(actor, holder) *
                    this.contestColors(actor, tr)[2] >= interceptRiskLimit;
                if (!rescue && !this.canBlockWinningIntel(actor, tr, interceptRiskLimit)) return -Infinity;
            }
            if (this.rulesVersion >= 147 && viewer === actor && actionLabel === '截獲' && this.riskyIntercept(actor, tr))
                return -Infinity;
            // Judge the hand before paying 截獲. Its own cost must not create
            // a reason to take a harmless black, even with a spare intercept.
            if (viewer === actor && actionLabel === '截獲' && this.fullHeroHand(actor) &&
                this.transitColor(tr, actor.i) === '黑' &&
                (this.rulesVersion >= 131 ? this.blackDeathRisk(actor, this.players[tr.holder]) < 0.5 : this.intelCount(this.players[tr.holder], '黑') < 2) &&
                !this.canBlockWinningIntel(actor, tr) && !this.claimFinishValue(actor, this.players[tr.sender])) return -Infinity;
            if (this.rulesVersion >= 66 && changesRecipient(actionLabel) &&
                this.transitColor(tr, viewer.i) === '黑' && this.blackAttackPriority(viewer, this.players[tr.holder]) &&
                !(actionLabel === '截獲' && this.oneFromWin(actor, viewer.role, '黑'))) return -this.blackIntelHarm(0, 2);
            const change = this.transitActionChanges(viewer, actor, actionLabel, knowsColor);
            if (this.rulesVersion >= 87 && viewer === actor && actor.ai && this.isBlocker(actor) && actionLabel === '截獲') {
                // Remove the private collection incentive before averaging a
                // face-down card. Keep the existing cost of letting a rival win.
                if (this.rulesVersion < 149) for (const i of [0, 1]) {
                    const gain = this.independentReceiptValue(actor, colors[i], false);
                    if (gain > 0) change[i] = this.rulesVersion >= 141 || this.rivalFinishChance(actor, this.players[tr.holder], colors[i]) ?
                        change[i] - gain : 0;
                }
                // Denying a swapped black costs a card and a black of his own.
                // Only a camp about to be wiped out is worth that.
                if (this.rulesVersion >= 139 && tr.swappedBy != null && change[2] > 0 && change[2] < factionWinValue / 2)
                    change[2] = Math.min(change[2], this.independentReceiptValue(actor, '黑', false));
            }
            const value = knowsColor ? change[colors.indexOf(this.cards[tr.cardId].color)] :
                this.blindTransitActionValue(viewer, actionLabel, change, actor);
            if (this.rulesVersion < 118 || viewer !== actor || viewer.role === soyRole ||
                !changesRecipient(actionLabel) || !Number.isFinite(value)) return value;
            const planned = this.redirectValue(actor, tr, actionLabel, value);
            return this.rulesVersion >= 131 ? this.teamRedirectValue(actor, tr, actionLabel, planned, value) : planned;
        }

        // A blind acceptance is voluntary too. An intercept commits its owner,
        // but a swap at this seat needs a fresh acceptance from the reader.
        voluntaryClaim(tr) {
            if (tr.informedClaim === tr.holder) return true;
            if (tr.previousColor != null) return false;
            return tr.intercepted || (!tr.forced && tr.holder !== tr.sender && !this.lockedSeats.has(tr.holder));
        }

        // Only move a teammate's ordinary claim to another safe seat on our
        // side. Do not start a chain of partners buying the same card back.
        canTradeForRefill(p, tr, next) {
            const jin = this.players[tr.sender];
            if (this.rulesVersion < 150 || p.role === soyRole || p.i === jin.i || !this.hasSkill(jin, '棄卒保帥') ||
                !this.ally(p, jin) || !this.ally(p, next) || !this.canRefillOnInterference(jin)) return false;
            const holder = this.players[tr.holder];
            if (this.ally(p, holder)) {
                if (tr.intercepted) return false;
                if (this.atMatchPoint(holder, p.role)) {
                    const color = this.transitColor(tr, p.i);
                    if (!color || this.oneFromWin(holder, p.role, color)) return false;
                }
            } else if (this.transitColor(tr, p.i) === '黑' || this.likelyBlackAttack(p, tr, holder)) return false;
            if (this.blackDeathRisk(p, next) >= 0.5 && (!D.contestRestriction('調包', tr, p.i) ||
                this.contestColors(p, tr)[2] > 0)) return false;
            return this.refillCandidates(jin, q => q.hand.length - Number(q.i === p.i)).some(q => this.ally(p, q) &&
                (this.refillSpace(jin) || this.refillSpace(q) || (q.i === p.i && q.hand.length === this.endTurnHandLimit)));
        }

        // Compare a pending claim with the actual destination after a move. A
        // lure on a direct goes back to the sender, never to the player we choose.
        teamRedirectValue(p, tr, action, planned, alone) {
            const holder = this.players[tr.holder], sender = this.players[tr.sender];
            const next = this.interferenceRecipient(p, tr, action);
            if (!next) return alone;
            const intercept = action === '截獲';
            const known = this.transitColor(tr, p.i), prior = this.contestColors(p, tr);
            const own = this.ownColor(p), side = colors.indexOf(own);
            const friendly = this.ally(p, holder), toAlly = this.ally(p, next);
            const hostile = this.blackOpponentChance(p.role, this.roleProbs(p)[holder.i]) >= 0.65;
            const block = !friendly && this.canBlockWinningIntel(p, tr);
            const open = !D.contestRestriction('調包', tr, p.i);
            const finishSwap = open && toAlly && p.hand.some(id => this.cards[id].name === '調包' &&
                this.oneFromWin(next, p.role, this.cards[id].color));
            const hazard = this.blackDeathRisk(p, next);
            const rescue = friendly && this.blackDeathRisk(p, holder) * prior[2] >= 0.3;
            const claimed = this.players[tr.swapTarget];
            // After a chain of intercepts the original swapper still knows the
            // color. Partners can only infer a winning feed from public actions.
            const escort = tr.swappedBy != null && claimed && this.atMatchPoint(claimed, p.role) &&
                this.ally(p, claimed) && this.ally(p, this.players[tr.swappedBy]);
            const ourCard = known ? known === own : escort || prior[side] >= 0.65;
            const close = this.atMatchPoint(holder, p.role);
            const win = toAlly && (known ? this.oneFromWin(next, p.role, known) : ourCard && this.atMatchPoint(next, p.role));
            if (intercept && this.hasWinningPlacement(p) && !(known && win && !open) &&
                (!block || this.rivalFinishChance(p, holder, known) < 0.5)) return -Infinity;
            if (friendly && close && (ourCard || (!known && !rescue))) return -Infinity;
            if (friendly) {
                // A guessed color alone cannot justify a rescue or a winning catch.
                const save = known === '黑' && rescue;
                const swapWin = finishSwap && !close && (intercept || next === sender || this.lockedSeats.has(next.i));
                const respect = this.rulesVersion >= 143 && this.voluntaryClaim(tr) && !save && !swapWin &&
                    !this.decisiveRedirect(p, tr, holder, next, known);
                const preserve = ourCard && !rescue && !win && !finishSwap &&
                    this.winningProgress(holder, p.role) >= this.winningProgress(next, p.role);
                if (respect || preserve) {
                    if (!this.canTradeForRefill(p, tr, next)) return -Infinity;
                    // Price the single move against leaving the claim in place.
                    // Neither seat has secured it yet. Do not budget a second
                    // card or credit a speculative win to justify the refill.
                    planned = Math.min(0, alone);
                }
            }

            // Don't fish for a third when black is more likely than our winning
            // color. Still allow a real rescue, a block or a useful black skill.
            if (this.rulesVersion >= 147 && intercept && !known && !finishSwap && !rescue && !block &&
                prior[2] >= interceptRiskLimit && this.atMatchPoint(p, p.role) && prior[2] > this.winningReceiptChance(p, prior) &&
                !this.benefitsFromBlack(p) && !this.benefitsFromBlack(holder)) return -Infinity;

            // A lethal catch cannot be funded by an unseen partner's possible swap.
            if (toAlly && !block && !finishSwap && hazard * prior[2] >= 0.5) {
                if (this.readyToPlace(p) || !rescue || this.atMatchPoint(next, p.role)) return -Infinity;
                return Math.min(alone, planned);
            }
            if (toAlly && open && hazard && !block && !finishSwap && !rescue) {
                const poison = this.unseenBlackSwapRate(p);
                const risk = hazard * this.hostileContestChance(p, sender, true, () => poison);
                if (risk > 0 && hazard >= 0.5 && !intercept && next === sender) return -Infinity;
                planned -= risk * this.blackIntelHarm(2, this.winningProgress(next, p.role));
            }
            if (known === '黑' && !block && !win && !finishSwap && !rescue) {
                // Let a harmful black land. Do not turn it into a free draw or counterattack.
                if (hostile && !this.benefitsFromBlack(holder) && this.blackReceiptValue(p, holder, sender) > 0)
                    return -Infinity;
                if (!toAlly && this.benefitsFromBlack(next)) return -Infinity;
            }
            if (win && !friendly) {
                const confidence = known ? 1 : escort ? Math.max(0.65, prior[side]) : prior[side];
                return Math.max(planned, confidence * this.allyProb(p, next) * factionWinValue / 2);
            }
            if (friendly && this.benefitsFromBlack(holder) && known === '黑' && !rescue && !finishSwap) return -Infinity;
            // The sender knows an unswapped direct. If an opponent intercepted
            // their own color, recover it before they bank even their first one.
            if (!intercept && tr.delivery === '直達' && sender === p && tr.intercepted &&
                hostile && known === colors[1 - side] && (!open || !hazard))
                planned = Math.max(planned, campProgressValue(true, 2));
            // Deny a likely second true intel after the one swap is spent.
            // With a spare intercept Blade can also contest the original.
            const spareIntercept = this.rulesVersion >= 138 && intercept && this.hasSkill(p, '密令') &&
                p.hand.filter(id => this.cards[id].name === '截獲').length > 1;
            if (intercept && (!open || spareIntercept) && hostile && !hazard && prior[1 - side] >= 0.65 &&
                this.winningProgress(holder, campRoles[1 - side]) === 1) {
                const denial = prior[1 - side] * campProgressValue(true, 2) -
                    prior[2] * this.blackIntelHarm(this.intelCount(p, '黑'), this.winningProgress(p, p.role));
                planned = Math.max(planned, denial);
            }
            if (toAlly && !friendly && ourCard && !block && !hazard && (intercept || next === sender)) {
                // If the original finisher can be restored, prefer that over starting a new collection.
                const recover = tr.swappedBy === p.i || tr.intercepted || p === sender;
                // With a spare, turn a safe second into another winning seat.
                // Preserve the last defense and never poach a partner's claim.
                const setup = spareIntercept && this.winningProgress(p, p.role) === 1 && prior[2] < 0.2 &&
                    this.allyProb(p, holder) < 0.35;
                if (recover || setup || this.hasSkill(p, '速譯')) planned = Math.max(planned, campProgressValue(true, 2));
            }
            return planned;
        }

        contestColors(p, tr) {
            const color = this.transitColor(tr, p.i);
            if (color) return colors.map(c => Number(c === color));
            return this.hiddenColorWeights(p, this.players[tr.sender], tr.delivery,
                tr.lockedAtSend ? this.players[tr.intended] : null, this.players[tr.directTarget]);
        }

        // Only our own hand, public plays and other seats' hand sizes are known.
        // A short-handed ally is not a reason to start a two-card maneuver.
        followUpChance(p, tr, color) {
            if (D.contestRestriction('調包', tr, p.i)) return 0;
            if (this.countsTowardWin(p, color) && p.hand.some(id => this.cards[id].name === '調包' && this.cards[id].color === color))
                return 1;
            const partners = this.players.filter(q => q.alive && q.i !== p.i && q.hand.length >= 3 && this.ally(p, q));
            if (!partners.length) return 0;
            const unseen = this.unseenCards(p);
            const rate = unseen.filter(c => c.name === '調包' && c.color === color).length / (unseen.length || 1);
            let miss = 1;
            for (const q of partners) miss *= 1 - this.allyProb(p, q) * (1 - (1 - rate) ** q.hand.length);
            return 1 - miss;
        }

        // After our swap a single opposing intercept can take both cards' payoff.
        // Track only as many replies as we can recover from with our own hand.
        interceptPayoff(p, tr, model, winning) {
            const claiming = tr.holder !== p.i;
            const spares = p.hand.filter(id => this.cards[id].name === '截獲')
                .map(id => this.handKeepValue(p, id, true) + 4.5).sort((a, b) => a - b);
            if (claiming) spares.shift(); // The first intercept is paid by responseOptions.
            const pending = { ...tr, holder: p.i };
            const locked = this.lockedSeats.has(p.i), odds = this.roleProbs(p);
            const read = winning ? 1 : blindInterceptChance;
            const replies = [1, ...spares.map(() => 0)];
            for (const q of this.alivePlayers()) {
                if (q.i === p.i || !q.hand.length) continue;
                const intercept = D.contestRestriction('截獲', pending, q.i) ? 0 : model.intercept;
                const lure = D.contestRestriction('調虎離山', pending, q.i, locked) ? 0 : model.lure;
                const rate = (intercept + lure) * read * (1 - odds[q.i][p.role]);
                if (!rate) continue;
                // One unseen card can answer in at most one way. Excess replies lose the claim.
                for (let n = 0; n < q.hand.length; n++) {
                    for (let k = spares.length; k > 0; k--)
                        replies[k] += rate * (replies[k - 1] - replies[k]);
                    replies[0] *= 1 - rate;
                }
            }
            // A spare is an option. Only pay for it if a reply actually arrives
            // and the extra chance to keep the intel is worth buying.
            return value => {
                let keep = replies[0], cost = 0, best = value * keep;
                for (let i = 0; i < spares.length; i++) {
                    cost += (1 - keep) * spares[i];
                    keep += replies[i + 1];
                    best = Math.max(best, value * keep - cost);
                }
                return best;
            };
        }

        // Value the two possible receipts at our seat, before or after paying 截獲.
        // Losing the claim does not undo a rescue or a denial at the original seat.
        interceptSwapPlan(p, tr, prior, color, id) {
            const sender = this.players[tr.sender], winning = this.oneFromWin(p, p.role, color);
            const model = this.sendContestModel(p);
            const payoff = this.interceptPayoff(p, tr, model, winning);
            // A safe win now beats waiting. In a contest, count only the extra
            // chance of winning on top of a finish already available next turn.
            const alternative = winning && payoff(factionWinValue) < factionWinValue ? this.bestPlacementChance(p) : 0;
            const values = colors.map(c => this.settledIntelValue(p, p, c, sender));
            // Without our swap the table can replace even a winning original.
            const swapRisk = winning ? this.selfContestRisks(p, model, false).swapRisk : 0;
            const received = payoff(values[colors.indexOf(color)] * (1 - alternative));
            // Decide whether to reclaim a hidden original from its distribution.
            const expected = meanValue(prior, values.map((v, i) =>
                this.oneFromWin(p, p.role, colors[i]) ? v * (1 - swapRisk) * (1 - alternative) : v));
            const single = expected > 0 ? payoff(expected) : expected;
            // A teammate's possible swap has a cost too, but its face is unknown.
            const held = p.hand.length - Number(tr.holder !== p.i);
            const price = id == null ? campProgressValue(true, 0) :
                this.handKeepValue(p, id, true) / (1 + Math.max(0, held - this.endTurnHandLimit));
            return { single, paired: received - price - 2 };
        }

        redirectValue(p, tr, action, alone) {
            const intercept = action === '截獲', holder = this.players[tr.holder];
            const next = this.interferenceRecipient(p, tr, action);
            const swapped = tr.swappedBy != null;
            if (!next || (swapped && this.rulesVersion < 139)) return alone;
            const sender = this.players[tr.sender], prior = this.contestColors(p, tr);
            const black = prior[2], own = this.ownColor(p);
            const block = this.canBlockWinningIntel(p, tr);
            const fatal = q => this.rulesVersion >= 131 ? this.blackDeathRisk(p, q) >= 0.5 :
                this.intelCount(q, '黑') >= 2 && q.hero !== '偽造師' && !this.canSnipeOwnBlack(q);
            const rescue = this.ally(p, holder) && fatal(holder) && black > 0.3;
            if (!block && !rescue && this.ally(p, holder) && this.benefitsFromBlack(holder) && black >= 0.4)
                return Math.min(0, alone);
            const takingBlack = intercept && !block && !rescue && !this.benefitsFromBlack(p) &&
                !this.atMatchPoint(p, p.role) && black >= 0.4 && this.benefitsFromBlack(holder);
            if (takingBlack) {
                const exposed = this.players.some(q => q.alive && this.ally(p, q) && fatal(q));
                if (!exposed) alone = Math.min(alone, -black * this.blackIntelHarm(this.intelCount(p, '黑'), 0));
            }
            if (swapped) return alone; // It cannot be swapped again, so there is no follow-up to plan.
            if (intercept ? this.benefitsFromBlack(p) && black >= 0.4 :
                this.blackOpponentChance(p.role, this.roleProbs(p)[next.i]) < 0.65 || this.benefitsFromBlack(next)) return alone;
            const ready = this.rulesVersion >= 124 && intercept && p.hand.map(id => this.cards[id])
                .find(c => c.name === '調包' && c.color !== '黑' && this.countsTowardWin(p, c.color));
            // A possible swap in another hand cannot fund a risky blind claim.
            if (this.rulesVersion >= 147 && intercept && !ready && black >= interceptRiskLimit) return alone;
            const color = ready ? ready.color : intercept ? own : '黑';
            const chance = this.followUpChance(p, tr, color);
            if (!chance) return alone;
            // Compare the two final recipients. A failed follow-up still leaves
            // the original card on the new seat, including its risk of death.
            const before = meanValue(prior, colors.map(c => this.settledIntelValue(p, holder, c, sender, undefined, true)));
            if (this.rulesVersion >= 148 && intercept) {
                const { single, paired } = this.interceptSwapPlan(p, tr, prior, color, ready?.id);
                // Keep the original route's safety checks. Only the gain at our
                // own seat is exposed to a new contest, not the value of blocking.
                const claim = Math.min(alone, single - before);
                return claim + chance * Math.max(0, paired - before - claim);
            }
            const after = this.settledIntelValue(p, next, color, sender);
            const paired = after - before - 4;
            return alone + chance * Math.max(0, paired - alone);
        }

        blindTransitActionValue(viewer, action, change, actor = viewer) {
            const tr = this.transit, sender = this.players[tr.sender];
            const claiming = action === '截獲' && actor.i === viewer.i;
            if (this.rulesVersion >= 111 && tr.swappedBy != null && changesRecipient(action) &&
                !this.hasSkill(sender, '棄卒保帥') && !this.canBlockWinningIntel(viewer, tr) &&
                // An independent also loses at once if this is the black that wipes out a camp.
                !(this.rulesVersion >= 139 && this.isBlocker(viewer) &&
                    change[2] * this.contestColors(viewer, tr)[2] >= factionWinValue / 2)) {
                // Only override the blind-swap guard for a credible swing in the final score.
                if (!this.endgameWeight(viewer)) return 0;
                const next = this.interferenceRecipient(actor, tr, action);
                const holder = this.players[tr.holder];
                if (!next || meanValue(this.contestColors(viewer, tr), colors.map(c =>
                    this.roundScoreChange(viewer, next, c) - this.roundScoreChange(viewer, holder, c))) <= roundContestThreshold) return 0;
            }
            // Don't spend an intercept (even for a refill) on a receipt just
            // declined for free. Passes emit no event. Any play reopens the choice.
            if (this.rulesVersion >= 104 && this.rulesVersion < 149 && claiming && tr.delivery === '直達' && tr.holder === tr.sender &&
                tr.previousHolder === viewer.i && this.events.at(-1)?.kind === 'MustAccept' &&
                this.events.at(-2)?.kind === 'reject') return -Infinity;
            if (this.rulesVersion >= 66 && changesRecipient(action) && this.likelyBlackAttack(viewer, tr, this.players[tr.holder]))
                return -this.blackIntelHarm(0, 2);
            const locked = tr.interceptOnly ? this.players[tr.intended] : this.transitRoute(tr).find((q) => this.lockedSeats.has(q.i));
            const prior = this.hiddenColorWeights(viewer, sender, tr.delivery, locked, this.players[tr.directTarget]);
            let expected = meanValue(prior, change);
            if (this.rulesVersion >= 104 && claiming && !this.isBlocker(viewer)) {
                // A fresh contest puts our receipt at risk. Keep the full value
                // of denying the previous holder, even if our own card is swapped.
                const take = colors.map(color => this.settledIntelValue(viewer, viewer, color, sender));
                expected += this.blindReceiptValue(viewer, sender, tr.delivery, take, prior) - meanValue(prior, take);
            }
            if (this.rulesVersion >= 58 && action === '截獲' && tr.delivery === '直達' && tr.swappedBy == null &&
                tr.holder === tr.directTarget && !tr.forced && !tr.intercepted && !this.lockedSeats.has(tr.holder)) {
                // A teammate who could refuse a third black has already chosen to take
                // this card. Discount the speculative rescue, not a visible danger or win.
                const holder = this.players[tr.holder], ally = this.allyProb(viewer, holder);
                if (ally >= 0.6 && this.intelCount(holder, '黑') === 2 && !this.oneFromWin(viewer, viewer.role, '黑'))
                    expected -= ally * prior[2] * Math.max(0, change[2]);
            }
            const discounts = tr.swappedBy == null && tr.addressDiscounts?.[this.factions.indexOf(viewer.role)]?.[viewer.i];
            if (discounts && action === '截獲' && this.winningProgress(viewer, viewer.role) === this.victoryThreshold(viewer) - 1) {
                const beliefs = this.roleProbs(viewer);
                const alliedAddress = beliefs[tr.intended][viewer.role];
                // Intercepting reopens the contest. Discount the potential winning receipt,
                // while retaining the value of saving a teammate or preventing a rival win.
                const winning = colors.map(color => this.oneFromWin(viewer, viewer.role, color));
                const badSwap = tr.protectedFromSwap ? 0 : this.swapRate *
                    this.swapColorRates.reduce((sum, rate, i) => sum + (winning[i] ? 0 : rate), 0);
                const intercept = this.contestCardRate - this.lureRate;
                const lure = tr.interceptOnly || this.lockedSeats.has(viewer.i) ? 0 : this.lureRate;
                const answer = this.hostileContestChance(viewer, sender, true, q => (q.i === sender.i ? 0 : intercept) + lure + badSwap);
                const premium = factionWinValue - campProgressValue(true, 2);
                const missedGain = prior.reduce((sum, p, i) => {
                    const pair = discounts[i];
                    if (!winning[i] || !pair) return sum;
                    const missed = 1 - (1 - alliedAddress) * pair[0] - alliedAddress * pair[1];
                    return sum + missed * p * Math.max(0, Math.min(change[i], premium));
                }, 0);
                expected -= beliefs[sender.i][viewer.role] * answer * missedGain;
            }
            if (this.rulesVersion >= 69 && action === '截獲' && change[2] < 0 && (this.rulesVersion < 104 || claiming)) {
                const holder = this.players[tr.holder];
                expected -= this.blindEliminationCost(viewer, prior, [{ player: holder, chance: [1, 1, 1] }], factionWinValue, true);
            }
            if (this.rulesVersion < 37 || !tr.intercepted || !changesRecipient(action) || (tr.blade && tr.swappedBy == null)) return expected;
            // The interceptor chose the original, not a later face-down replacement.
            if (this.rulesVersion >= 79 && tr.previousColor != null) return expected;
            // A previous intercept commits its owner even if the table's color read is wrong.
            // Only take that commitment away if the move also pays at the printed color mix.
            const printed = tr.swappedBy != null ? this.swapColorRates : this.colorRates[tr.delivery];
            const possible = printed.map((weight, i) => prior[i] > 0 ? weight : 0);
            return possible.some(Boolean) ? Math.min(expected, meanValue(normalize(possible), change)) : expected;
        }

        recordMoveColorClue(tr, actor, label) {
            if (this.rulesVersion >= 91 && actor.i !== tr.holder) {
                // Bind the denial to this physical card and its former holder.
                // A swap reveals the original before installing its replacement.
                (tr.denials ||= []).push({ actor: actor.i, target: tr.holder,
                    ...(this.rulesVersion >= 93 && label === '截獲' ? { intercept: true } : {}) });
            }
            if (this.rulesVersion < 8 || tr.faceUp || tr.publicColor || (this.rulesVersion >= 25 && actor.ai)) return;
            const informed = tr.knownTo.includes(actor.i);
            const sender = this.players[tr.sender];
            const byRole = this.factions.map((role) => {
                const model = this.assumedPlayer(actor, role);
                const change = this.transitActionChanges(model, model, label, informed);
                // A voluntary move spends a card. A blind actor could choose on their
                // own identity and the previous clues, but could not see this color.
                const likely = (v) => 0.02 + 0.96 / (1 + Math.exp((5 - v) / 2));
                if (informed) return change.map(likely);
                const prior = this.hiddenColorWeights(model, sender, tr.delivery, null, this.players[tr.intended]);
                return Array(colors.length).fill(likely(meanValue(prior, change)));
            });
            tr.colorClues.push({ seat: actor.i, byRole });
        }

        evaluateActionForResponder(viewer, actor, cardId, actionLabel, target, responseId) {
            // Positive values favor resolving the original action, including on a counter-counter.
            if (actionLabel.startsWith('試探')) {
                return target ? this.probeEffectValue(viewer, actor, target, probeKinds[this.cards[cardId].probe]) : 0;
            }
            if (actionLabel === '鎖定') {
                if (!target) return 0;
                if (viewer.i === actor.i) {
                    const followUp = actor.hand.filter((id) => id !== responseId);
                    return Math.max(0, this.lockTargetScore(actor, target, followUp) - 1);
                }
                // A declared lock signals either black intel or an escort. Only the sender
                // knows its follow-up hand. Others can use the joint public role evidence.
                let escort = 0;
                let value = 0;
                for (const role of this.strategyFactions) {
                    const same = this.jointProb(viewer, (r) => r[actor.i] === role && r[target.i] === role);
                    const count = this.rulesVersion >= 54 ? this.winningProgress(target, role) : this.intelCount(target, campColors[role]);
                    escort += same;
                    value += same * (this.doesCampWinBeatViewer(viewer, target, role) ? -1 : 1) *
                        (count >= 2 ? 24 : 6 + count * 4);
                }
                value += (1 - escort) * 0.85 * this.recipientOutcomeValue(viewer, target, '黑');
                return actor.hand.length ? value : value * 0.35;
            }

            if (actionLabel === '燒毀') {
                if (!target) return 0;
                const tBlack = this.intelCount(target, '黑');
                if (target.i === viewer.i) return 10 + tBlack * 4;
                const pAllyT = this.allyProb(viewer, target);
                if (pAllyT >= 0.55) return (8 + tBlack * 4) * pAllyT;
                const pressure = this.loveThreat(viewer, target);
                const dangerT = this.playerWinDanger(viewer, target);
                if (pAllyT <= 0.2) {
                    return (tBlack >= 2 ? -8.5 - dangerT * 0.25 : -3.2 - dangerT * 0.2) - pressure;
                }
                return -1.5 - pressure;
            }

            if (['調虎離山', '截獲', '退回'].includes(actionLabel)) {
                return this.transit ? this.transitActionValue(viewer, actor, actionLabel) : 0;
            }

            if (actionLabel === '破譯') {
                const tr = this.transit;
                if (!tr) return -1;
                if (this.playerWinDanger(viewer, actor) >= 11) return -5.8;
                return -1.4;
            }

            if (actionLabel === '真偽莫辨') {
                if (this.intelCount(viewer, '黑') >= 2) return -10.5;
                if (this.alivePlayers().some((q) => q.i !== viewer.i && this.allyProb(viewer, q) >= 0.65 && this.intelCount(q, '黑') >= 2)) {
                    return -8.5;
                }
                if (this.alivePlayers().some((q) => this.playerWinDanger(viewer, q) >= 11)) {
                    return -8.0;
                }
                return this.allyProb(viewer, actor) >= 0.6 ? 2.5 : -1.5;
            }

            return this.allyProb(viewer, actor) >= 0.6 ? 2 : -2;
        }

        intelCount(p, color) {
            if (color === '黑' && p.hero === '偽造師') return 0;
            return color ? p.intel.filter((id) => this.cards[id].color === color).length : 0;
        }

        // These milestones guide BOT decisions only. checkVictory scores the two real winning camps.
        soyFinisher(p, color) {
            if (!this.soyTeam) return false;
            if ((color !== '紅' && color !== '藍') || this.intelCount(p, '黑') >= 3) return false;
            const count = this.intelCount(p, color);
            return count === 2 || (count === soyColorGoal - 1 && this.intelCount(p, color === '紅' ? '藍' : '紅') >= soyColorGoal);
        }

        soyIntelGain(p, color, settled = false) {
            if (!this.soyTeam) return 0;
            const count = this.intelCount(p, color);
            if (count >= soyColorGoal || this.intelCount(p, '黑') >= 3) return 0;
            if (this.soyFinisher(p, color)) return settled ? factionWinValue : campProgressValue(true, 2);
            const other = this.intelCount(p, color === '紅' ? '藍' : '紅');
            return campProgressValue(true, Math.min(1, count, other)) + (count < other ? 4.5 : 0);
        }

        winningProgress(p, role) {
            if (this.rulesVersion >= 82 && role === soyRole) return 0;
            if (this.soyTeam && role === soyRole) {
                if (this.soyFinisher(p, '紅') || this.soyFinisher(p, '藍')) return 2;
                return Number(this.intelCount(p, '紅') + this.intelCount(p, '藍') > 0);
            }
            if (p.hero === '線報員') return this.intelCount(p, '紅') + this.intelCount(p, '藍');
            const own = this.intelCount(p, campColors[role]);
            return p.hero === '偽造師' ? own + this.wildCount(p) : own;
        }

        excludeCompletedGoals(p) {
            if (this.pendingDeathSkills || !p.alive || this.winner) return;
            const excluded = this.publicClues[p.i].excluded;
            const ruledOut = campRoles.filter(role => !excluded.has(role) && this.winningProgress(p, role) >= this.victoryThreshold(p));
            if (!ruledOut.length) return;
            // Play continued, so no faction whose victory condition is already met can be this seat's faction.
            for (const role of ruledOut) excluded.add(role);
            this._inferCacheKey = '';
            this.recordSeatReports(this.sequence);
        }

        wildCount(p) {
            return p.intel.filter(id => this.cards[id].color === '黑').length;
        }

        advancesFaction(p, role, color) {
            if (this.rulesVersion >= 54 && role === soyRole) return this.soyTeam && (color === '紅' || color === '藍');
            if (p.hero === '線報員') return color !== '黑';
            return color === campColors[role] || (p.hero === '偽造師' && color === '黑');
        }

        victoryThreshold(p) {
            return D.victoryThreshold(p.hero, this.rulesVersion);
        }

        oneFromWin(p, role, color) {
            if (this.soyTeam && role === soyRole) return this.soyFinisher(p, color);
            return role !== '打醬油' && this.advancesFaction(p, role, color) &&
                this.winningProgress(p, role) === this.victoryThreshold(p) - 1;
        }

        atMatchPoint(p, role) {
            return this.soyTeam && role === soyRole ? this.soyFinisher(p, '紅') || this.soyFinisher(p, '藍') :
                this.oneFromWin(p, role, campColors[role]);
        }

        matchPointSeats(role) {
            return this.players.filter(p => p.alive && this.atMatchPoint(p, role)).map(p => p.i);
        }

        progressOnThreeCardScale(p, collected) {
            // A shorter victory threshold only raises the threat after the first intel.
            return this.rulesVersion >= 34 && collected === 0 ? 0 : collected + 3 - this.victoryThreshold(p);
        }

        specialScoringColor(p, color) {
            return p.hero === '偽造師' || (p.hero === '線報員' && color !== '黑');
        }

        specialIntelValue(viewer, target, color, givenRole) {
            const odds = givenRole ? null : this.roleProbs(viewer)[target.i];
            let value = 0;
            for (const role of campRoles) {
                if (!this.advancesFaction(target, role, color)) continue;
                const chance = givenRole ? Number(role === givenRole) : odds[role];
                const count = this.progressOnThreeCardScale(target, this.winningProgress(target, role));
                const allied = role === viewer.role;
                const progress = this.rulesVersion >= 141 && this.isBlocker(viewer) ? this.independentProgressValue(viewer, role, count) :
                    count >= 2 ? (allied ? factionWinValue : -factionWinValue) :
                    this.rulesVersion >= 34 && this.isBlocker(viewer) ? blockerTrueIntelValue(count) : campProgressValue(allied, count);
                value += chance * progress;
            }
            return value;
        }

        playerSkills(p) {
            const active = this.heroes[p.hero]?.skills || [];
            const skills = p.originalHero && p.hero !== p.originalHero ? ['易容', ...active] : active;
            return p.inheritedQuickDecrypt && !skills.includes('速譯') ? [...skills, '速譯'] : skills;
        }

        hasSkill(p, skill) {
            return !!(p?.alive && (this.heroes[p.hero]?.skills.includes(skill) || (skill === '易容' && p.originalHero === '千面人') ||
                (skill === '速譯' && p.inheritedQuickDecrypt))) && !this.skillSpent(p, skill);
        }

        // Undefined until the draft ends and before the first use. Projected seats without a record share the real one.
        skillUse(p, skill) {
            return (p.skillUses ?? this.players[p.i].skillUses)?.[skill];
        }

        // A skill with no uses left counts as absent, also in every estimate about this seat. Uses are public.
        skillSpent(p, skill) {
            const limit = this.skillNumbers?.[skill];
            if (!limit) return false;
            const used = this.skillUse(p, skill);
            return !!used && (used.game >= limit.game || (used.roundNo === this.roundNo && used.round >= limit.round));
        }

        skillUsesLeft(p, skill) {
            const limit = this.skillNumbers?.[skill]?.game;
            return limit == null ? Infinity : limit - (this.skillUse(p, skill)?.game || 0);
        }

        noteSkillUse(p, skill) {
            if (!this.skillNumbers) return;
            const last = p.skillUses[skill], sameRound = last?.roundNo === this.roundNo;
            // Replace the record. Earlier public snapshots keep the old one.
            const now = { game: (last?.game || 0) + 1, round: sameRound ? last.round + 1 : 1, roundNo: this.roundNo };
            p.skillUses = { ...p.skillUses, [skill]: now };
            // The agent file marks a skill that is spent until the next round.
            if (now.round >= this.skillNumbers[skill]?.round) p.usedRoundSkill = skill;
        }

        restrictsIndependentSkill(skill) {
            return this.rulesVersion >= 114 || (this.rulesVersion === 113 && skill === '血染玫瑰');
        }

        canTargetWithSkill(actor, target, skill) {
            if (actor.i === target.i) return this.canPlaceOnSelf(skill);
            // Use only this seat's conclusive evidence, never a guess or the target's hidden role.
            return !this.restrictsIndependentSkill(skill) || actor.role !== soyRole ||
                this.knownRoleOf(actor, target) === soyRole;
        }

        skillTargets(actor, skill) {
            return this.alivePlayers().filter(q => this.canTargetWithSkill(actor, q, skill));
        }

        recordSkillTargets(actor, seats) {
            for (const seat of seats) {
                if (seat === actor.i) continue;
                const targets = this.publicClues[actor.i].skillTargets ??= new Set();
                if (targets.has(seat)) continue;
                targets.add(seat);
                this.policyDeals?.clear();
            }
        }

        // Only the printed skill can take cards. 傳譯 gives the seat inspection and reconsideration.
        hasNativeQuickDecrypt(p) {
            return !!(p?.alive && this.heroes[p.hero]?.skills.includes('速譯'));
        }

        canUseReceiptSkill(p, skill) {
            return this.hasSkill(p, skill) && this.players[p.i].usedRoundSkill !== skill;
        }

        canAutoBurnReceipt(p) {
            return this.rulesVersion >= 26 && this.rulesVersion < 49 && !this.players[p.i].usedRoundBurn;
        }

        // Only v124 assigns the automatic burn to 不屈 instead of the three receipt skills.
        turnBurnSkill(p) {
            return this.rulesVersion >= 49 && this.heroes[p.hero]?.skills.find(skill =>
                this.skillNumbers ? this.skillNumbers[skill]?.burn : blackReceiptSkills.has(skill));
        }

        // v133–135 excluded the random deal, never the card sent as a text.
        answersBlack(p, sender, dealtRandomly = false) {
            if (dealtRandomly && D.zhenweiBlocksCounter(this.rulesVersion)) return false;
            return this.skillNumbers?.英雄本色.own !== false || sender?.i !== p.i;
        }

        // 血染玫瑰 intel burns on every second draw. v95–97 擊殺 used the same advanced intel.
        burnsOnSecondDraw(card) {
            return !!card.advanced || card.placedBy === '血染玫瑰';
        }

        firstRoseIntel(p) {
            return p.intel.find(id => this.burnsOnSecondDraw(this.cards[id]));
        }

        burnAtTurnStart(p) {
            const skill = this.turnBurnSkill(p);
            if (!skill) return;
            const ordinary = this.burnableIntel(p, '黑')[0];
            // Only v124 disables the automatic burn of advanced black.
            const rose = this.skillVersion >= 53 && this.skillVersion < 124 ? this.firstRoseIntel(p) : undefined;
            if (ordinary == null && rose == null) return;
            this.revealHero(p, skill);
            const burn = id => {
                if (!this.removeIntelCard(p, id, true, skill)) return;
                if (id === rose) delete p.roseBurnPending;
                const card = this.cards[id];
                const kind = card.advanced ? card.name : (id === rose ? '【血染玫瑰】置入的黑情報' : '黑情報') + '【' + card.name + '】';
                this.event('burn', p, p.hero + '於回合開始以【' + skill + '】自動燒毀' + kind + '。', { skill, card: id, target: p.i });
            };
            if (ordinary != null) burn(ordinary);
            if (rose == null) return;
            if (p.roseBurnPending) burn(rose);
            else {
                p.roseBurnPending = true;
                this.event('skillProgress', p, p.hero + '的【' + skill + '】已累計一次，下次摸牌前可燒一張' +
                    (this.cards[rose].advanced ? this.cards[rose].name : '玫瑰黑情報') + '。', { skill, target: p.i });
            }
        }

        canRemoveIntel(id, skill = '', owner, actor) {
            const card = this.cards[id];
            if (skill && owner && actor && !this.canTargetWithSkill(actor, owner, skill)) return false;
            if (skill === '餘香')
                return !!(owner?.alive && actor && !actor.alive && this.heroes[actor.hero]?.skills.includes(skill) &&
                    (this.rulesVersion < 116 || !card.advanced));
            if (skill === '狙擊' && card.sniperCost)
                return this.hasSkill(actor, skill) && actor.sniperUsesLeft >= card.sniperCost;
            return !card.protectedIntel || card.removableBy === skill || (this.rulesVersion >= 53 && this.burnsOnSecondDraw(card) &&
                !!owner?.roseBurnPending && owner.alive && this.turn === owner.i && this.phase === '摸牌' && this.turnBurnSkill(owner) === skill);
        }

        burnableIntel(p, color, skill, actor) {
            if (color === '黑' && p.hero === '偽造師') return [];
            return p.intel.filter(id => this.canRemoveIntel(id, skill, p, actor) && (!color || this.cards[id].color === color));
        }

        transferableTrueIntel(p, taker, round = this.roundNo) {
            if (this.rulesVersion >= 51 && (!p.alive || p.i === taker?.i)) return [];
            if (this.restrictBeretTargets && taker && this.players[taker.i].lastTheftRound === round - 1 &&
                this.players[taker.i].lastTheftTarget === p.i) return [];
            return p.intel.filter(id => !this.cards[id].marker && this.canRemoveIntel(id) && (p.hero === '偽造師' || this.cards[id].color !== '黑'));
        }

        canStealHandInstead(actor) {
            // Use the public colors of eligible intel. Tying this option to the
            // actor's own color would reveal their faction when they use it.
            if (this.rulesVersion < 75 || this.rulesVersion >= 88) return false;
            const intel = this.players.flatMap(q => this.transferableTrueIntel(q, actor));
            return intel.length > 0 && intel.every(id => this.cards[id].color === this.cards[intel[0]].color);
        }

        blackBurnTargets(skill, actor) {
            return this.alivePlayers().filter(q => this.burnableIntel(q, '黑', skill, actor).length);
        }

        // 鬼手 and 搜取 share the placement flow, but only 鬼手 lost self-targeting.
        canPlaceOnSelf(skill) {
            if (skill === '英雄') return this.rulesVersion >= 88 && this.rulesVersion < 145;
            return skill !== '鬼手' || (this.rulesVersion < 136 && this.skillVersion >= 16 && this.skillVersion < 117);
        }

        placementProgress(viewer, actor, role) {
            const self = this.canPlaceOnSelf(this.placementSkill(actor));
            if (self && this.rulesVersion < 144) return this.winningProgress(actor, role);
            const odds = this.roleProbs(viewer);
            return Math.max(0, ...this.players.filter(p => p.alive && (p.i === actor.i ? self : odds[p.i][role] >= 0.65))
                .map(p => this.winningProgress(p, role)));
        }

        // Public availability for support and threat estimates, independent of whose turn it is.
        placementSkill(p) {
            if (this.hasSkill(p, '鬼手') && !p.usedOnce.鬼手) return '鬼手';
            if (this.rulesVersion >= 109 && this.hasSkill(p, '搜取') && !p.usedOnce.搜取 &&
                this.players.some(q => !q.alive)) return '搜取';
            return null;
        }

        // In v124 鬼手 cannot give a seat its third intel of one color. The count is public.
        placementFits(skill, target, color) {
            return skill !== '鬼手' || this.skillNumbers?.鬼手.third !== false || this.intelCount(target, color) < 2;
        }

        // The hand cards that this placement may put in front of the target.
        placeableCards(actor, target, skill = '鬼手') {
            return actor.hand.filter(id => this.placementFits(skill, target, this.cards[id].color));
        }

        // The placement skill of this seat, only while it can also complete a set of three.
        finishingPlacement(p) {
            const skill = this.placementSkill(p);
            return skill === '鬼手' && this.skillNumbers?.鬼手.third === false ? null : skill;
        }

        // Count live turns to the next layout, crossing the original first
        // seat even if it is vacant. A receipt after layout must wait a lap.
        placementDelay(p, afterLayout = false) {
            if (!p.alive) return Infinity;
            if (!afterLayout && p.i === this.turn && !this.transit && (this.phase === '佈局' || this.phase === '摸牌')) return 0;
            const first = this.firstSeat ?? this.opening?.firstSeat ?? 0;
            let wait = 0;
            for (let step = 1; step <= this.players.length; step++) {
                const i = (this.turn + step) % this.players.length;
                if (i === first && this.roundNo >= this.roundLimit) break;
                if (this.players[i].alive) wait++;
                if (i === p.i) return wait;
            }
            return Infinity;
        }

        // The same one-use skill can complete a set or place a lethal black.
        // Only losing the last survivor is as urgent as an opposing third.
        placementThreat(viewer, source, role) {
            const win = this.placementChance(viewer, source, role);
            const loss = this.campSurvivors(viewer.role) === 1 ? 1 : 0.5;
            if (win >= loss || !this.players.some(q => this.lethalRoundBlack(q))) return win;
            return Math.max(win, loss * this.placementChance(viewer, source, role, { lethal: true }));
        }

        // A future collector may be one card short of a pair until this
        // play resolves. Only active skills and public hand sizes are known.
        placementChance(viewer, source, role, { setup, casualty, afterShot = false, lethal = false, before = Infinity, stolen = 0 } = {}) {
            let skill = this.finishingPlacement(source);
            if (!skill && casualty && this.hasSkill(source, '搜取') && !source.usedOnce.搜取) skill = '搜取';
            if (!skill || role === soyRole || source === casualty) return 0;
            const wait = this.placementDelay(source, !!setup);
            if (wait >= before) return 0;
            const odds = this.roleProbs(viewer);
            const trusted = q => role === viewer.role ? this.credibleWinningAlly(viewer, q) : odds[q.i][role] >= 0.5;
            if (!trusted(source)) return 0;
            const rival = campRoles.find(r => r !== role);
            const targetRole = lethal ? rival : role;
            const targets = (setup ? [setup] : this.players).filter(q => {
                if (!q.alive || q === casualty || (q.i === source.i && !this.canPlaceOnSelf(skill))) return false;
                if (!lethal) return trusted(q) &&
                    this.winningProgress(q, role) === this.victoryThreshold(q) - (setup && !afterShot ? 2 : 1);
                if (q.hero === '偽造師' || !this.lethalRoundBlack(q) || odds[q.i][targetRole] < 0.5) return false;
                const burns = this.turnBurnSkill(q) && (this.burnableIntel(q, '黑').length || q.roseBurnPending);
                return !burns || this.placementDelay(q, true) >= wait;
            });
            if (!targets.length) return 0;
            // Emptying a hand before its turn also grants the extra draw.
            const size = source.hand.length - stolen;
            const draws = wait ? Math.min(this.handSpace(source) + stolen, this.publicDrawCount(source, size)) : 0;
            const own = viewer.i === source.i && viewer.hand;
            // When comparing sends, the matching card may be the one about
            // to leave this hand. Do not also count it as a future placement.
            const sending = !!setup && source.i === this.turn && !this.transit;
            const color = lethal ? '黑' : campColors[role];
            const held = own && own.filter(id => this.cards[id].color === color).length > Number(sending);
            const unseen = draws + (own ? 0 : Math.max(0, size - Number(sending)));
            const rate = lethal ? this.blackRate : (1 - this.blackRate) / 2;
            const supply = held ? 1 : 1 - (1 - rate) ** unseen;
            if (!supply) return 0;
            const defenders = this.players.filter(p => p !== casualty && this.hasSkill(p, '狙擊') &&
                p.sniperUsesLeft && this.answersReceipt(p, targets[0]));
            let chance = 0;
            for (const { roles, weight } of this.inferRoles(viewer).weighted) {
                if (roles[source.i] !== role || !targets.some(q => roles[q.i] === targetRole)) continue;
                // A last shot may have to be spent before the placement.
                let shots = 0;
                for (const p of defenders) if (roles[p.i] === rival) shots += p.sniperUsesLeft;
                if (afterShot && shots) shots--;
                chance += weight * (shots >= 2 ? 0 : shots ? 0.2 : 1);
            }
            return chance * supply / (1 + Math.max(0, wait - 1) / this.players.length);
        }

        // Only the best follow-up counts. Two abilities racing for the same
        // third cannot both win, and the one just spent cannot be used again.
        placementSetupChance(viewer, target, { spending = false, afterShot = false } = {}) {
            const role = viewer.role;
            if (role === soyRole || this.winningProgress(target, role) !== this.victoryThreshold(target) - (afterShot ? 1 : 2)) return 0;
            return this.bestPlacementChance(viewer, { setup: target, afterShot }, spending || afterShot);
        }

        bestPlacementChance(viewer, options = {}, skipSelf = false) {
            const role = viewer.role;
            const rival = campRoles.find(r => r !== role);
            let best = 0;
            for (const source of this.players) {
                if (skipSelf && source.i === viewer.i) continue;
                const chance = this.placementChance(viewer, source, role, options);
                if (chance <= best) continue;
                const before = this.placementDelay(source, !!options.setup);
                const danger = Math.max(0, ...this.players.map(p => this.placementChance(viewer, p, rival, { before })));
                best = Math.max(best, chance * (1 - danger));
            }
            return best;
        }

        readyToPlace(p) {
            if (this.rulesVersion >= 144) {
                // These callers are deciding whether to pass a receipt in
                // order to win on self next turn. 鬼手 can only help others.
                return !!p.hand && p.role !== soyRole && this.finishingPlacement(p) === '搜取' &&
                    this.atMatchPoint(p, p.role) && Number.isFinite(this.placementDelay(p));
            }
            if (!p.hand || p.role === soyRole || !this.hasSkill(p, '鬼手') || !this.atMatchPoint(p, p.role)) return false;
            if (this.roundNo === this.roundLimit) {
                const n = this.players.length, first = this.firstSeat ?? 0;
                const order = seat => (seat - first + n) % n;
                if (order(p.i) < order(this.turn) || (p.i === this.turn && this.transit)) return false;
            }
            const skill = this.finishingPlacement(p);
            return !!skill && this.canPlaceOnSelf(skill);
        }

        hasWinningPlacement(p) {
            return this.readyToPlace(p) && p.hand.some(id => this.oneFromWin(p, p.role, this.cards[id].color)) &&
                (this.rulesVersion < 144 || this.placementChance(p, p, p.role) >= 0.5);
        }

        lastPlacementCard(p, id) {
            if (this.rulesVersion >= 144) {
                if (!p.hand || p.role === soyRole) return false;
                const skill = this.finishingPlacement(p);
                if (!skill || !Number.isFinite(this.placementDelay(p))) return false;
                const color = this.cards[id].color;
                if (p.hand.some(other => other !== id && this.cards[other].color === color)) return false;
                return this.players.some(q => q.alive && (q.i !== p.i || this.canPlaceOnSelf(skill)) &&
                    this.oneFromWin(q, p.role, color) && this.credibleWinningAlly(p, q));
            }
            return this.readyToPlace(p) && this.oneFromWin(p, p.role, this.cards[id].color) &&
                !p.hand.some(other => other !== id && this.oneFromWin(p, p.role, this.cards[other].color));
        }

        // In v124 the numbers can keep 血染玫瑰 from handing anyone a third black.
        canPlaceRose(q) {
            return this.skillNumbers?.血染玫瑰.third !== false || this.intelCount(q, '黑') < 2;
        }

        // 狙擊 answers everyone's receipts, only her own or none, as its numbers say.
        answersReceipt(sniper, recipient) {
            const receipt = this.skillNumbers?.狙擊.receipt ?? true;
            return receipt === 'self' ? sniper.i === recipient.i : receipt;
        }

        canUseLimited(p, skill, receipt) {
            if (skill === '鬼手' || skill === '搜取') return this.turn === p.i && p.hand.length > 0 &&
                (this.rulesVersion < 109 || this.phase === '佈局') && this.placementSkill(p) === skill &&
                (this.canPlaceOnSelf(skill) || this.players.some(q => q.alive && this.canTargetWithSkill(p, q, skill) &&
                    this.placeableCards(p, q, skill).length > 0));
            if (receipt && !this.answersReceipt(p, receipt.recipient)) return false;
            const receiptWindow = receipt && this.rulesVersion >= 42 && skill === '狙擊' && this.phase === '結算';
            if (!this.hasSkill(p, skill) || (this.turn !== p.i && !receiptWindow)) return false;
            return skill === '狙擊' && this.rulesVersion >= 18 ? p.sniperUsesLeft > 0 : !p.usedOnce[skill];
        }

        // Only v123 gives the burn and the gift separate uses.
        canUseLove(p, gift) {
            if (this.skillVersion >= 124) return !gift && this.turn === p.i && this.hasSkill(p, '愛情') && !p.usedTurn.愛情;
            if (this.skillVersion >= 123) return this.turn === p.i && this.hasSkill(p, '愛情') &&
                !(gift ? p.usedTurn.贈牌 : gift === false ? p.usedTurn.愛情 : p.usedTurn.愛情 && p.usedTurn.贈牌);
            return this.rulesVersion >= 26 ? this.turn === p.i && this.hasSkill(p, '愛情') && !p.usedTurn.愛情 :
                this.canUseLimited(p, '愛情');
        }

        canDisguise(p) {
            return this.turn === p.i && this.hasSkill(p, '易容') && p.disguiseRound !== this.roundNo;
        }

        collusionLeft(p) {
            const used = p.lastCollusionTurn === this.turnNo;
            return this.rulesVersion >= 88 ? this.collusionLimit - (used ? p.collusionCount : 0) : Number(!used);
        }

        canCollude(p) {
            return this.rulesVersion >= 74 && this.turn === p.i && this.hasSkill(p, '合謀') &&
                this.collusionLeft(p) > 0 && !this.winner && this.handSpace(p) > 0;
        }

        collusionOption(p, phase = this.phase) {
            if (!this.canCollude(p)) return null;
            const repeatable = this.rulesVersion >= 88;
            const targets = this.handTheftOptions(p, repeatable ? 1 : 2, '合謀');
            if (!targets.length) return null;
            // Keep room for the normal draw. Before v88, both thefts had to fit at once.
            const room = this.botHandSpace(p);
            // Taking an opponent's card always hurts them, even if ours is discarded at the end
            // of the turn. Only an empty hand waits, to collect the extra card on the draw first.
            const always = this.rulesVersion >= 139;
            const wait = always ? phase === '摸牌' && !p.hand.length && p.role !== soyRole :
                !room || (phase === '摸牌' && room < (repeatable ? 5 : 4)) ||
                (!repeatable && phase === '佈局' && room === 1 && targets.some(o => this.players[o.target].hand.length >= 2));
            const best = Math.max(...targets.map(o => o.score));
            // The best send scores 7 in 佈局, while skipping a skill elsewhere scores 0.
            const score = wait || best <= (always ? 0 : 0.5) ? -1 : best + (phase === '佈局' ? 7 : 0);
            const label = repeatable ? '【合謀】抽一張手牌（剩 ' + this.collusionLeft(p) + ' 次）' : '【合謀】隨機抽取另一人至多兩張手牌';
            return choice('skill/合謀', label, score, { skill: '合謀' });
        }

        // These stages normally advance without an action from the sender.
        *offerCollusion(p, next) {
            if (p.usedTurn.skipCollusionPrompts) return;
            const option = this.collusionOption(p);
            if (!option) return;
            const opts = [option, choice('pass', next, 0)];
            if (!p.ai) opts.push(choice('skip/合謀', '本回合不再提醒', -1));
            while (true) {
                const key = yield* this.ask(p, '現在可發動【合謀】。略過後仍可在本回合稍後發動。', opts);
                if (key === 'skip/合謀') p.usedTurn.skipCollusionPrompts = true;
                if (key !== option.key || (yield* this.playSpecialSkill(p, '合謀'))) return;
            }
        }

        // Progress already collected, less the danger of the blacks beside it.
        intelAreaValue(p, intel) {
            const count = color => intel.filter(id => this.cards[id].color === color).length;
            const own = count(campColors[p.role]);
            if (own >= this.victoryThreshold(p)) return factionWinValue;
            let value = 0;
            for (let i = 0; i < own; i++) value += campProgressValue(true, i);
            for (let i = count('黑') - 1; i >= 0; i--) value -= this.blackIntelHarm(i, own);
            return value;
        }

        mirrorValue(p, target) {
            return this.intelAreaValue(p, target.intel) - this.intelAreaValue(p, p.intel);
        }

        // The copy is free and works once. An area that already holds her three wins on the spot,
        // so only a rescue or the settlement is worth spending it on earlier.
        mirrorScore(p, phase) {
            const best = Math.max(...this.skillTargets(p, '復寫').filter(q => q.i !== p.i).map(q => this.mirrorValue(p, q)));
            if (best >= factionWinValue / 2) return factionWinValue;
            const reserve = this.roundNo === this.roundLimit ? 4 : mirrorReserve;
            return best < reserve ? -1 : (phase === '佈局' ? 8 : 1) + best / 10;
        }

        // Price what this seat could do as another hero until its next disguise.
        // Limited skills start afresh, so nothing has to be saved for later.
        disguiseValue(p, target) {
            const hero = target.hero, as = { ...p, hero, usedOnce: {}, usedTurn: {}, skillUses: {} };
            const best = (targets, value) => Math.max(0, ...targets.map(value));
            const probes = p.hand.filter(id => this.cards[id].name === '試探').length;
            const extra = {
                老鬼: () => best(this.skillTargets(as, '鬼手'), q => Math.max(0, ...this.placeableCards(p, q).map(id => this.ghostCardValue(as, q, id)))),
                閃靈: () => best(this.sniperTargets(Object.assign(as, { sniperUsesLeft: this.sniperLimit })), q => this.sniperTargetScore(as, q)),
                黑玫瑰: () => D.roseUsesHand(this.rulesVersion) && !p.hand.some(id => this.cards[id].color === '黑') ? 0 :
                    best(this.skillTargets(as, '血染玫瑰').filter(q => this.canPlaceRose(q)), q => this.blackPlacementScore(as, q, true)),
                貝雷帽: () => this.bestIntelTheft(as, this.roundNo),
                大美女: () => best(this.blackBurnTargets('愛情', as), q => this.burnTargetScore(as, q, '愛情')),
                老槍: () => 4.5 * this.collusionLimit,
                六姐: () => 4 * probes,
                情報處長: () => 4 * probes,
                小馬哥: () => this.turnBurnSkill(as) && this.burnableIntel(p, '黑').length ? 6 : 0
            }[hero];
            return (disguiseBase[hero] ?? 0) + (extra ? extra() : 0);
        }

        specialTurnOptions(p, phase = this.phase) {
            const options = [];
            const collusion = this.collusionOption(p, phase);
            if (collusion) options.push(collusion);
            const planned = this.rulesVersion >= 124;
            if (this.canUseLimited(p, '復寫'))
                options.push(choice('skill/復寫', '限定技 · 【復寫】複製一人的情報區', planned ? this.mirrorScore(p, phase) : 0, { skill: '復寫' }));
            if (this.canDisguise(p))
                options.push(choice('skill/易容', '【易容】複製一名角色', !planned ? 0 : phase === '佈局' ? 30 : -1, { skill: '易容' }));
            return options;
        }

        *playSpecialSkill(p, skill) {
            if (skill === '合謀' && this.rulesVersion >= 74) {
                if (this.rulesVersion < 88) return yield* this.stealRandomHand(p, skill, { count: 2 });
                let taken = false;
                while (this.canCollude(p)) {
                    if (!(yield* this.stealRandomHand(p, skill))) break;
                    taken = true;
                }
                return taken;
            }
            const mirror = skill === '復寫';
            if (mirror ? !this.canUseLimited(p, skill) : skill !== '易容' || !this.canDisguise(p)) return false;
            const others = this.skillTargets(p, skill).filter(q => q.i !== p.i);
            const target = yield* this.chooseTargetFor(p, mirror ? '【復寫】選擇要複製其情報區的角色。' :
                '【易容】選擇要化身的角色。你會保留自己的手牌、情報和陣營。', others, this.rulesVersion < 124 ? () => 0 :
                q => mirror ? this.mirrorValue(p, q) : this.disguiseValue(p, q));
            if (!target) return false;
            if (mirror) {
                p.usedOnce.復寫 = true;
                for (const id of p.intel) {
                    const card = this.cards[id];
                    if (!card.marker) this.discard.push(card.printedId ?? id);
                }
                p.intel = target.intel.map(id => this.copyCard(id));
                this.event('skill', p, p.hero + '發動【復寫】，情報區換成' + target.hero + '面前 ' + p.intel.length + ' 張情報的副本。',
                    { skill, target: target.i });
            } else {
                p.disguiseRound = this.roundNo;
                p.usedOnce = {};
                // Copying the killer again cannot restore this seat's one kill.
                if (this.rulesVersion >= 98 && this.rulesVersion < 116 && target.hero === '職業殺手' &&
                    this.events.some(e => e.seat === p.i && e.kind === 'skill' && e.skill === '擊殺')) p.usedOnce.擊殺 = true;
                if (this.rulesVersion >= 108 && target.hero === '六姐' &&
                    this.events.some(e => e.seat === p.i && e.kind === 'skill' && e.skill === '搜取')) p.usedOnce.搜取 = true;
                // Keeping Ma's identity through another 易容 must not grant a second draw this turn.
                p.usedTurn = target.hero === '小馬哥' && p.usedTurn.義氣 ? { 義氣: true } : {};
                p.usedQizu = false;
                delete p.refilledSeats;
                delete p.sniperUsesLeft;
                delete p.roseUsesLeft;
                delete p.roseEnergy;
                delete p.perfumeInterferences;
                delete p.usedRoundSkill;
                delete p.usedRoundBurn;
                delete p.roseBurnPending;
                delete p.lastEavesdropTurn;
                this.setActiveHero(p, target.hero);
                this.event('skill', p, '千面人發動【易容】，化身為 ' + (target.i + 1) + ' 號的' + target.hero + '。',
                    { skill, target: target.i });
            }
            if (!this.checkVictory()) this.excludeCompletedGoals(p);
            return true;
        }

        alivePlayers() {
            return this.players.filter((p) => p.alive);
        }

        orderFrom(start, dir = 1) {
            const out = [],
                n = this.players.length;
            for (let k = 0; k < n; k++) {
                const idx = (start + k * dir + n * 4) % n;
                if (this.players[idx].alive) out.push(this.players[idx]);
            }
            return out;
        }

        nextSeat(from, dir = 1, predicate = () => true) {
            const n = this.players.length;
            for (let step = 1; step <= n; step++) {
                const idx = (from + step * dir + n * 4) % n;
                const q = this.players[idx];
                if (q.alive && predicate(q)) return q;
            }
            return null;
        }

        copyCard(id) {
            if (!this.intelCopies) {
                this.intelCopies = [];
                this.cards = this.cards.slice();
            }
            const original = this.cards[id].originalFace ?? id;
            this.intelCopies.push(original);
            return D.appendIntelCopy(this.cards, original);
        }

        openFreshDeck() {
            // Allocate the public card faces in printed order. Only the shuffled pile is private.
            const deck = D.cardsForVersion(this.rulesVersion).map(c => this.copyCard(c.id));
            this.pile = this.shuffle(deck);
            this.event('shuffle', null, '牌庫抽盡，啟用一副全新的 ' + deck.length + ' 張牌');
        }

        get drawStock() {
            return this.rulesVersion >= 35 ? Infinity : this.pile.length + this.discard.length;
        }

        takeFromPile() {
            if (this.rulesVersion >= 35) {
                if (!this.pile.length) this.openFreshDeck();
                const id = this.pile.pop();
                if (!this.pile.length) this.openFreshDeck();
                return id;
            }
            if (!this.pile.length && this.discard.length) {
                this.pile = this.shuffle(this.discard.splice(0));
                this.event('shuffle', null, '牌庫抽盡，重洗棄牌堆共 ' + this.pile.length + ' 張牌');
            }
            return this.pile.length ? this.pile.pop() : null;
        }

        *drawCards(p, count = 1, { silent = false, refill = false, emptyStart = false } = {}) {
            if (count > 0 && this.hasSkill(p, '調香') && p.hand.length) {
                const limit = Math.min(count, p.hand.length);
                let discarded = 0;
                while (discarded < limit) {
                    const needsRoom = this.handSpace(p) < count;
                    const options = p.hand.map(id => {
                        const card = this.cards[id];
                        const finisher = this.oneFromWin(p, p.role, card.color) || this.winningDirect(p, card);
                        const defense = this.rulesVersion >= 70 && this.lastDefense(p, id);
                        const keep = this.discardKeepValue(p, id, defense ? 4 : 0, { draws: refill ? this.endTurnHandLimit : count });
                        const score = this.rulesVersion >= 118 && !needsRoom ? -1 :
                            (needsRoom ? 4 : refill ? 2 : -1) - keep - (finisher ? 6 : 0);
                        return choice('discard/' + id, '棄置 ' + this.cardSummary(id), score, { card: id, mode: 'discard' });
                    });
                    options.push(choice('pass', '保留其餘手牌，開始摸牌', 0));
                    const key = yield* this.ask(p, '【調香】摸牌前可先棄至多 ' + limit + ' 張手牌（已棄 ' + discarded + ' 張）。', options);
                    if (!key || key === 'pass') break;
                    this.discardHandCard(p, Number(key.slice(8)));
                    discarded++;
                }
                if (discarded && !silent) this.event('discard', p, p.hero + '以【調香】棄置了 ' + discarded + ' 張手牌',
                    { skill: '調香', count: discarded });
            }
            return this.draw(p, refill ? this.refillSpace(p) : count, silent, emptyStart);
        }

        draw(p, count = 1, silent = false, emptyStart = false) {
            if (!p?.alive || count <= 0) return [];
            const got = [];
            const limit = Math.min(count, this.handSpace(p));
            for (let k = 0; k < limit; k++) {
                const id = this.takeFromPile();
                if (id == null) break;
                p.hand.push(id);
                got.push(id);
            }
            if (!silent && (got.length || limit < count)) {
                const text = got.length ? p.hero + (emptyStart ? '空手，改摸 ' : '摸了 ') + got.length + ' 張牌' : p.hero + '本次未摸牌';
                this.event('draw', p, text + (limit < count && !this.handSpace(p) ? '（手牌已滿' + D.handLimitLabel(this.handLimit) + '）' : ''), { count: got.length });
                this.checkVictory();
            } else if (got.length && p.hero === '貝雷帽') this.noteMission(p);
            return got;
        }

        announceSkill(p, skill) {
            if (p.concealed) this.revealHero(p, skill, 'skill');
            else this.event('skill', p, p.hero + '發動【' + skill + '】', { skill });
        }

        *drawForSkill(p, skill, count) {
            this.announceSkill(p, skill);
            yield* this.drawCards(p, count);
        }

        handSpace(p) {
            return this.rulesVersion >= 5 ? Math.max(0, this.handLimit - (p.publicHandSize ?? p.hand.length)) : Infinity;
        }

        // 悼亡 fills a hand to its end-of-turn size, including after 調香.
        refillSpace(p) {
            return Math.max(0, this.endTurnHandLimit - (p.publicHandSize ?? p.hand.length));
        }

        // A decision can value fewer cards than the rules allow a player to hold.
        botHandSpace(p) {
            return this.rulesVersion >= 130 ? this.refillSpace(p) : this.handSpace(p);
        }

        drawableCount(p, count) {
            return Math.min(count, this.hasSkill(p, '調香') ? this.handLimit : this.handSpace(p), this.drawStock);
        }

        // v118–129 also credited temporary cards for selection or immediate use.
        handGain(p, count, held) {
            if (this.rulesVersion < 118) return count;
            held ??= p.publicHandSize ?? p.hand.length;
            const gain = Math.max(0, Math.min(count, this.handLimit - held));
            const lasting = Math.min(gain, Math.max(0, this.endTurnHandLimit - held));
            if (this.rulesVersion >= 130) return lasting;
            const layout = p.i === this.turn && (this.phase === '摸牌' || this.phase === '佈局');
            const immediate = this.phase === '棄牌' ? 0.1 : layout ? 0.45 : this.contestCardRate;
            return lasting + (gain - lasting) * immediate;
        }

        drawGain(p, count) {
            return this.handGain(p, this.drawableCount(p, count));
        }

        moveToHand(dest, source, id) {
            if (!dest?.alive || !this.handSpace(dest) || this.cards[id]?.marker || this.cards[id]?.protectedIntel) return false;
            const index = source.indexOf(id);
            if (index < 0) return false;
            source.splice(index, 1);
            dest.hand.push(this.cards[id].printedId ?? id);
            // Record the hand objective before the next play can spend a qualifying card.
            if (dest.hero === '貝雷帽') this.noteMission(dest);
            return true;
        }

        takeRandomHandCard(actor, source) {
            if (!source.hand.length || !this.handSpace(actor)) return false;
            const id = source.hand[Math.floor(this.random() * source.hand.length)];
            return this.moveToHand(actor, source.hand, id);
        }

        discardHandCard(p, id) {
            const idx = p.hand.indexOf(id);
            if (idx < 0) return false;
            p.hand.splice(idx, 1);
            this.discard.push(id);
            return true;
        }

        // A card on the response table cannot re-enter the deck while its effect is resolving.
        *useFunctionCard(p, id, effect) {
            const idx = p.hand.indexOf(id);
            if (idx < 0) return false;
            p.hand.splice(idx, 1);
            if (this.rulesVersion < 4) this.discard.push(id);
            try {
                return yield* effect;
            } finally {
                if (this.rulesVersion >= 4) this.discard.push(id);
            }
        }

        removeIntelCard(p, id, toDiscard = true, skill, actor) {
            const idx = p.intel.indexOf(id);
            if (idx < 0 || !this.canRemoveIntel(id, skill, p, actor)) return false;
            p.intel.splice(idx, 1);
            if (this.rulesVersion >= 82 && p.hero === '大美女' && this.cards[id].color === '黑') this.noteMission(p);
            if (p.roseBurnPending && this.burnsOnSecondDraw(this.cards[id]) && this.firstRoseIntel(p) == null) delete p.roseBurnPending;
            if (toDiscard && !this.cards[id].marker) this.discard.push(this.cards[id].printedId ?? id);
            return true;
        }

        revealHero(p, skillName, kind = 'reveal') {
            if (!p.concealed) return;
            p.concealed = false;
            this.event(kind, p, p.hero + '翻開角色牌，發動【' + skillName + '】', { skill: skillName });
        }

        concealHero(p, skillName) {
            if (p.concealed) return;
            p.concealed = true;
            this.event('conceal', p, p.hero + '發動【' + skillName + '】，重新蓋回潛伏狀態', { skill: skillName });
        }

        declareBystanderWin(b, extraReason = '') {
            this.winner = '打醬油';
            this.winReason =
                b.hero +
                '（打醬油）達成機密任務' +
                (extraReason ? '（' + extraReason + '）' : '：' + (secretMissions[b.hero] || '')) +
                '，獨自獲勝！';
            this.event('victory', b, this.winReason, { winner: this.winner });
            return true;
        }

        bystanderMissionMet(b) {
            if (!b || b.role !== soyRole || (this.rulesVersion >= 15 && this.rulesVersion < 82)) return false;
            if (this.completedMissions?.has(b.i)) return true;
            if (!b.alive) return this.rulesVersion >= 82 && this.rulesVersion < 123 && b.hero === '老鬼' && this.ghostHandProgress(b) === 3;
            const redI = this.intelCount(b, '紅'),
                blueI = this.intelCount(b, '藍'),
                blackI = this.intelCount(b, '黑');
            if (this.rulesVersion >= 123) return redI + blueI >= D.soyIntelGoal;
            if (D.usesMixedIntelMission(b.hero, this.rulesVersion)) return mixedIntelProgress(redI, blueI) === 3;
            const redDead = this.players.filter((q) => !q.alive && q.role === '潛伏戰線').length;
            const blueDead = this.players.filter((q) => !q.alive && q.role === '軍情處').length;
            const othersDead = this.players.filter((q) => !q.alive && q.i !== b.i).length;
            switch (b.hero) {
                case '老鬼':
                    return redI + blueI >= 4;
                case '老槍':
                    return redI >= 3;
                case '閃靈':
                    return (
                        !this.players.some((q) => q.alive && q.role === '潛伏戰線') ||
                        (redI >= 2 && blueI >= 2)
                    );
                case '黑玫瑰':
                    return othersDead >= 2;
                case '禮服蒙面人':
                    return othersDead >= 2 && (this.rulesVersion >= 82 || !this.players.some(q => q.i !== b.i && q.female));
                case '大美女':
                    return redI + blueI >= 3 && (this.rulesVersion >= 82 ? redI > 0 && blueI > 0 && blackI <= 1 :
                        !this.players.some(q => q.i !== b.i && !q.female));
                case '小馬哥':
                    return redDead >= 1 && blueDead >= 1;
                case '刀鋒':
                    return (redDead >= 1 && blueDead >= 1) || b.kills.length >= 1;
                case '職業殺手':
                    return b.kills.length >= 1;
                case '怪盜九九':
                    return this.rulesVersion >= 82 ? redI + blueI >= 4 : b.hand.length >= 8;
                case '貝雷帽': {
                    const rHand = b.hand.filter((id) => this.cards[id].color === '紅').length;
                    const uHand = b.hand.filter((id) => this.cards[id].color === '藍').length;
                    return rHand >= 2 && uHand >= 2 && b.hand.length >= 5;
                }
                case '情報處長':
                    return blueI >= 3 || redI + blueI >= 4;
                case '譯電員':
                    return blueI >= 3;
                case '六姐':
                    return b.intel.length >= 5 && blackI < 3 &&
                        (this.rulesVersion < 82 || (redI > 0 && blueI > 0 && blackI > 0));
                case '致命香水':
                    return redI >= 1 && blueI >= 1 && blackI >= 1 && b.intel.length >= 4;
                case '老金':
                    return (b.usedQizu && (this.rulesVersion >= 82 ? redI >= 1 && blueI >= 1 : redI + blueI >= 2)) ||
                        (redI >= 2 && blueI >= 2);
                default:
                    return redI + blueI >= 4;
            }
        }

        noteMission(p) {
            if (this.completedMissions && p.role === soyRole && !this.completedMissions.has(p.i) && this.bystanderMissionMet(p))
                this.completedMissions.add(p.i);
        }

        checkVictory() {
            if (this.winner) return true;
            if (this.pendingDeathSkills) return false;
            if (this.completedMissions) for (const p of this.players) this.noteMission(p);
            const bystander = this.rulesVersion < 15 && this.players.find((p) => p.role === '打醬油');
            if (bystander && this.bystanderMissionMet(bystander)) {
                return this.declareBystanderWin(bystander);
            }
            for (const p of this.players) {
                if (!p.alive || p.role === '打醬油') continue;
                const wanted = campColors[p.role];
                if (wanted && this.winningProgress(p, p.role) >= this.victoryThreshold(p)) {
                    if (bystander?.alive) {
                        if (bystander.hero === '禮服蒙面人' && p.female) {
                            return this.declareBystanderWin(bystander, p.hero + '達成陣營勝利條件');
                        }
                        if (bystander.hero === '大美女' && !p.female && this.intelCount(bystander, '黑') <= 1) {
                            return this.declareBystanderWin(bystander, p.hero + '達成陣營勝利且自身黑情報不超過 1 張');
                        }
                    }
                    this.winner = p.role;
                    const goal = p.hero === '線報員' ? this.victoryThreshold(p) + ' 張真情報' : p.hero === '偽造師' && this.wildCount(p) ?
                        '3 張己方情報（含【以假亂真】轉色）' : '3 張' + colorLabel(wanted);
                    this.winReason = p.hero + '湊齊 ' + goal + '，' + p.role + '獲勝！';
                    this.event('victory', p, this.winReason, { winner: this.winner });
                    return true;
                }
            }
            const redAlive = this.players.some((p) => p.alive && p.role === '潛伏戰線');
            const blueAlive = this.players.some((p) => p.alive && p.role === '軍情處');
            const bystanderAlive = !!(bystander && bystander.alive);
            if (this.rulesVersion >= 12 && !redAlive && !blueAlive) {
                // A final 英雄本色 can kill the last opponent after its owner has already fallen.
                this.winner = this.events.findLast((e) => e.kind === 'death' && (this.rulesVersion < 15 || campRoles.includes(e.role))).role;
                this.winReason = '對方陣營先全員陣亡，' + this.winner + '獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
                return true;
            }
            if (!redAlive && !bystanderAlive && blueAlive) {
                this.winner = '軍情處';
                this.winReason = '敵對勢力全員出局，軍情處獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
                return true;
            }
            if (!blueAlive && !bystanderAlive && redAlive) {
                this.winner = '潛伏戰線';
                this.winReason = '敵對勢力全員出局，潛伏戰線獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
                return true;
            }
            if (!redAlive && !blueAlive && bystanderAlive) {
                return this.declareBystanderWin(bystander, '潛伏戰線與軍情處全員陣亡');
            }
            return false;
        }

        *putBackToTop(p, count) {
            for (let k = 0; k < count && p.alive && p.hand.length && !this.winner; k++) {
                const opts = p.hand.map((id) =>
                    choice(
                        String(id),
                        '放回牌頂 · ' + this.cardSummary(id),
                        6 - this.handKeepValue(p, id, true) + (this.cards[id].color === '黑' ? 1.2 : 0),
                        { card: id }
                    )
                );
                const pick = Number(
                    yield* this.ask(
                        p,
                        '請選擇第 ' + (k + 1) + '/' + count + ' 張手牌放回牌庫頂',
                        opts
                    )
                );
                const idx = p.hand.indexOf(pick);
                if (idx >= 0) {
                    p.hand.splice(idx, 1);
                    this.pile.push(pick);
                    this.event('skill', p, p.hero + '將 1 張手牌放回牌庫頂');
                }
            }
        }

        counterScore(responder, actor, cardId, actionLabel, target, id, negated) {
            let value = this.evaluateActionForResponder(responder, actor, cardId, actionLabel, target, id);
            if (this.rulesVersion >= 3 && this.rulesVersion < 46 && actor.concealed && this.hasSkill(actor, '棄卒保帥')) {
                const drawn = Math.min(5, this.drawStock);
                const net = Math.max(0, drawn - 2);
                const canceled = (2 * this.allyProb(responder, actor) - 1) * (net * 3 + Math.min(drawn, 2));
                value -= canceled;
            }
            const aiGain = negated ? value : -value;
            const keepPen = this.handKeepValue(responder, id, true) - 2.0;
            return aiGain - Math.max(0, keepPen);
        }

        responseName(play) {
            if (play.label === '收件') return play.actor.hero + '收件';
            const target = play.blackId != null ? play.target.hero + '的' + this.cardSummary(play.blackId) : play.target?.hero;
            return play.actor.hero + '的【' + play.label + '】' + (target ? '（指定' + target + '）' : '');
        }

        responseOrder() {
            return (this.responseChain || []).slice().reverse().map((play) =>
                this.responseName(play) + (play.canceled ? '（已抵銷）' : play.receipt ? '（情報已移走）' : ''));
        }

        nextTurnIncome(target, seats, handSize = q => q.hand.length) {
            // Only count thefts with a public source. From v88 each card can come from a different seat.
            let income = 0;
            if (this.hasSkill(target, '合謀')) {
                const hands = seats.filter(q => q.i !== target.i).map(handSize);
                income += this.rulesVersion >= 88 ? Math.min(this.collusionLimit, hands.reduce((n, size) => n + size, 0)) : Math.min(2, Math.max(0, ...hands));
            }
            if (this.hasSkill(target, '妙手') && seats.some(q => q.i !== target.i &&
                handSize(q) >= this.theftMinimum('妙手'))) income += this.sleightTheftCount;
            if (this.hasSkill(target, '偷天')) {
                const sources = seats.filter(q => this.transferableTrueIntel(q, target).length);
                if (sources.length) income += this.rulesVersion < 88 && sources.some(q => handSize(q)) ? 2 : 1;
            }
            // A theft before the draw can refill an empty hand. 合謀 can wait until after drawing.
            const size = this.rulesVersion >= 94 ? handSize(this.players[target.i]) +
                (this.hasSkill(target, '妙手') ? income : 0) : undefined;
            return income + this.publicDrawCount(target, size);
        }

        drawForecast(actor, target, handSize) {
            // Compare the marginal cards with doing nothing. Project only public
            // hand sizes, normal draws and the chances to spend a response first.
            // A death can happen on anyone's turn. Count turns after the current
            // one, even when the active player has just left the table.
            const onDeath = this.rulesVersion >= 77 && this.pendingDeathSkills > 0;
            const seats = this.orderFrom(onDeath ? this.turn + 1 : actor.i);
            const wait = onDeath ? seats.indexOf(target) :
                (target.i === actor.i ? seats.length : seats.findIndex(q => q.i === target.i)) - 1;
            const income = this.nextTurnIncome(target, seats, handSize);
            const retained = (1 - this.contestCardRate) ** wait;
            return { seats, wait, income, retained };
        }

        usefulDraws(actor, target, count, space = this.handSpace(target), handSize = q => q.hand.length, forecast) {
            if (this.rulesVersion >= 118) return this.handGain(target, count, this.handLimit - space);
            forecast ??= this.drawForecast(actor, target, handSize);
            const { seats, wait, income, retained } = forecast;
            const overlap = Math.min(count, Math.max(0, income + count - space));
            let value = count - overlap * retained;
            if (target.i === actor.i && this.hasSkill(actor, '棄卒保帥')) {
                // Jin has already sent. His own extra cards face the discard
                // decision immediately, before he can use them in another layout.
                value -= overlap * (1 - retained) * (1 - this.contestCardRate - this.swapRate);
            }
            if (this.hasSkill(target, '隔牆有耳')) {
                const probes = seats.slice(1, wait + 1).reduce((sum, q) =>
                    sum + 1 - (1 - this.probeRate) ** handSize(q), 0);
                value -= Math.min(value, probes * retained);
            }
            if (this.hasSkill(target, '悼亡') && seats.some(q => q.i !== target.i &&
                q.hero !== '偽造師' && this.intelCount(q, '黑') === 2)) value *= 0.5;
            return value;
        }

        refillBenefit(jin, target, space, tr = this.transit, handSize = q => q.hand.length, count = space) {
            if (this.rulesVersion < 68 || !count) return count;
            const forecast = this.drawForecast(jin, target, handSize);
            const { seats, income, retained } = forecast;
            const held = this.handLimit - space;
            const blocked = Math.min(space, income) * retained;
            let value = this.rulesVersion >= 70 ? this.usefulDraws(jin, target, count, space, handSize, forecast) : space - blocked;
            // Marginal chance of finding a particular out. No other hand faces are visible.
            const find = (rate, already = held) => (1 - rate) ** already -
                (1 - rate) ** (this.rulesVersion >= 118 ? already + this.handGain(target, count, held) : held + count);
            const afterDraw = Math.min(this.handLimit, held + income);
            const ready = this.atMatchPoint(target, jin.role);
            const otherReady = seats.some(q => q.i !== target.i && this.atMatchPoint(q, jin.role) && this.ally(jin, q));
            const teamReady = ready || otherReady;
            const progress = campProgressValue(true, teamReady ? 2 : 0) / 3;
            const placement = this.placementSkill(target);
            if (placement) {
                // A matching placement can close the game without a contest.
                const placementProgress = this.finishingPlacement(target) && (this.canPlaceOnSelf(placement) || otherReady) ? progress : campProgressValue(true, 0) / 3;
                value += placementProgress * find((1 - this.blackRate) / 2, afterDraw);
            }
            if (this.hasSkill(target, '亮劍') && jin.role !== soyRole)
                value += progress * find(this.probeRate + this.returnRate, afterDraw);
            if (this.hasSkill(target, '拷問') && seats.some(q => q !== target && handSize(q))) {
                // The probe frees a slot before the theft and any bonus draws.
                const probe = this.probeRate + (this.rulesVersion >= 110 ? 0 : this.returnRate);
                const already = 1 - (1 - probe) ** afterDraw;
                value += 2 * find(probe, afterDraw) -
                    (this.rulesVersion >= 118 ? 0 : already * Math.min(1 + this.interrogationDrawCount, value) * retained);
            }

            // A refill also buys responses now, even for the very next player.
            if (tr?.nextRecipient != null) tr = { ...tr, holder: tr.nextRecipient };
            const holder = this.players[tr?.holder];
            const danger = this.intelCount(target, '黑') >= 2;
            const rival = seats.some(q => this.rivalFinishChance(jin, q) >= 0.5);
            if (teamReady || rival || danger) {
                const legal = name => !holder || !D.contestRestriction(name, tr, target.i, this.lockedSeats.has(holder.i));
                const rate = (legal('截獲') ? this.contestCardRate - this.lureRate : 0) +
                    (legal('調虎離山') ? this.lureRate : 0) + (legal('調包') ? this.swapRate : 0);
                const urgent = ready || (danger && holder?.i === target.i) || (holder && this.rivalFinishChance(jin, holder) >= 0.5);
                // Only Jin knows whether his own hand already covers the response.
                const covered = jin.i === target.i && jin.hand?.some(id => {
                    const name = this.cards[id].name;
                    return (changesRecipient(name) || name === '調包') && legal(name);
                });
                if (!covered) value += find(rate) * campProgressValue(true, urgent ? 2 : 0) / 3;
            }
            return value;
        }

        refillBonusValue(jin, tr, handSize) {
            if (!this.refillBonusCount || (this.rulesVersion >= 77 && !this.hasSkill(jin, '棄卒保帥'))) return 0;
            const space = this.handSpace(jin);
            return this.refillBenefit(jin, jin, space, tr, handSize, Math.min(this.refillBonusCount, space));
        }

        refillTargetScore(jin, target, space = this.handSpace(target), benefit, bonus) {
            const count = this.refillCount(space);
            benefit ??= this.refillBenefit(jin, target, space, undefined, undefined, count);
            if (jin.i === target.i) return benefit + (this.rulesVersion >= 70 ? 0 : 0.1);
            const support = this.isBlocker(jin) ? -1 : 2 * this.allyProb(jin, target) - 1;
            // A mistaken refill can hand a rival their last contest card.
            const kept = this.rulesVersion >= 130 ? this.handGain(target, count, this.handLimit - space) : count;
            const risk = this.rulesVersion >= 68 ? this.rivalFinishChance(jin, target) * kept : 0;
            return support * benefit - risk + (bonus ?? this.refillBonusValue(jin));
        }

        refillInterferenceValue(actor, sender, perfumeGain, tr, impact, trade = false) {
            const beliefs = this.roleProbs(actor);
            // Project the card spent on interference and the perfume draw, both resolved before the refill.
            const actorSpace = Math.min(this.handLimit, Math.max(0, this.handSpace(this.players[actor.i]) + 1 - perfumeGain));
            const handSize = q => q.i === actor.i ? this.handLimit - actorSpace : q.hand.length;
            const candidates = this.refillDrawCount ? this.refillCandidates(sender, handSize) : this.alivePlayers();
            const spaces = candidates.map(q => q.i === actor.i ? actorSpace : this.handSpace(q));
            const utility = (role, target) => this.isBlocker(actor) ? this.independentHandSupport(actor, target, role) :
                role === actor.role ? 1 : !this.soyTeam && role === soyRole ? 0 : -1;
            let value = 0;
            for (const role of this.factions) {
                const chance = beliefs[sender.i][role];
                if (!chance) continue;
                const jin = this.assumedPlayer(sender, role);
                const bonus = this.refillBonusValue(jin, tr, handSize);
                // From v95 Jin may decline when only rivals are left to name.
                let best = this.rulesVersion >= 150 ? 0.5 : this.refillDrawCount ? 0 : -Infinity;
                let pick = this.refillDrawCount ? -1 : 0, gain = 0;
                for (const [i, q] of candidates.entries()) {
                    if (!this.canTargetWithSkill(jin, q, '棄卒保帥')) continue;
                    const benefit = this.refillBenefit(jin, q, spaces[i], tr, handSize, this.refillCount(spaces[i]));
                    const score = this.refillTargetScore(jin, q, spaces[i], benefit, bonus);
                    if (score > best) {
                        best = score;
                        pick = i;
                        gain = benefit;
                    }
                }
                if (pick < 0) continue;
                const target = candidates[pick];
                const support = target.i === actor.i ? 1 : target.i === sender.i ? utility(role, sender) :
                    this.factions.reduce((sum, r) => sum + beliefs[target.i][r] * utility(r, target), 0);
                // Jin keeps the bonus even when he guesses the recipient's faction wrong.
                value += chance * (support * gain + (target.i === sender.i ? 0 : utility(role, sender) * bonus));
            }
            if (this.rulesVersion >= 68 && value > 0) {
                // A safe redirect can pay for lost progress out of the actual
                // draw. Other interventions still have to stand on their own.
                if (!this.ally(actor, sender) || (!trade && impact < -3)) return 0;
                return 4 * value;
            }
            return 3 * value;
        }

        interferenceRecipient(actor, tr, action) {
            if (action === '截獲') return actor;
            const holder = this.players[tr.holder], sender = this.players[tr.sender];
            if (!holder || action === '調包') return holder;
            if (action === '退回') return this.routeAfter(sender, holder, tr.delivery, -tr.dir)[0];
            if (action === '調虎離山') return this.routeAfter(sender, holder, tr.delivery, tr.dir, tr.visited)[0];
        }

        interferenceDrawValue(actor, tr, action, impact = Infinity) {
            const sender = this.players[tr.sender];
            if (this.rulesVersion < 16 || (this.rulesVersion < 35 && sender.i === actor.i)) return 0;
            const available = this.drawStock + Number(action === '調包' || action === '退回');
            const perfume = this.hasSkill(actor, '攻守兼備') ? this.perfumeDrawCount(actor) : 0;
            const gain = perfume ? Math.min(perfume, this.handSpace(actor) + 1, available) : 0;
            const helpsSender = sender.i !== actor.i && this.canRefillOnInterference(sender);
            let value = 3 * gain;
            if (this.rulesVersion >= 68) {
                // The first draw replaces the card spent. Only let the surplus
                // discount a play that is useful even before 攻守兼備.
                const useful = this.handGain(actor, gain, this.players[actor.i].hand.length - 1);
                value = Math.min(3 * Math.max(0, useful - 1), Math.max(0, impact));
            } else if (this.hasSkill(actor, '調香')) value += 1.5 * (Math.min(perfume, available) - gain);
            const dest = this.rulesVersion >= 45 ? this.interferenceRecipient(actor, tr, action) : null;
            if (helpsSender && this.rulesVersion >= 49) {
                const after = action === '調包' ? { ...tr, swappedBy: actor.i } : { ...tr, holder: dest?.i };
                const trade = changesRecipient(action) && this.canTradeForRefill(actor, tr, dest);
                let refill = this.refillInterferenceValue(actor, sender, gain, after, impact, trade);
                if (trade && refill > 0 && action === '調虎離山') {
                    // Only the final unanswered lure triggers the draw. A direct
                    // intercept pays immediately, even if someone takes it next.
                    const counter = this.hostileContestChance(actor, sender, true, () => this.lureRate);
                    refill *= 1 - counter * 0.5;
                }
                value += refill;
            } else if (helpsSender) {
                const refill = Math.min(this.handSpace(sender), available - gain);
                const exchange = this.rulesVersion >= 46 && sender.hand.length ? 1 : 0;
                const support = refill || exchange ? 2 * this.allyProb(actor, sender) - 1 : 0;
                value = 3 * (gain + support * refill) + support * exchange;
            } else if (this.canStealOnInterference(sender, actor, this.players[actor.i].hand.length - 1 + gain)) {
                // After paying for the response, a rival Jin can take one more card.
                value -= 6 * (1 - this.allyProb(actor, sender));
            }
            if (this.rulesVersion >= 45) value += this.quickDecryptHandValue(actor, dest, true);
            return value;
        }

        quickDecryptHandValue(actor, holder, spendsCard = false) {
            if (this.rulesVersion < 45 || !this.hasNativeQuickDecrypt(holder)) return 0;
            const space = this.handSpace(holder) + Number(spendsCard && actor.i === holder.i);
            let gain = Math.min(this.quickDecryptCount, space);
            if (this.rulesVersion >= 46) {
                if (!space || !this.quickTheftsLeft(holder)) return 0;
                const victims = this.alivePlayers().filter(p => p.i !== holder.i &&
                    (actor.i !== holder.i || this.canTargetWithSkill(actor, p, '速譯')) &&
                    p.hand.length - Number(spendsCard && p.i === actor.i) >= this.theftMinimum('速譯'));
                if (!victims.length) return 0;
                gain = this.handGain(holder, 1, this.handLimit - space);
                if (actor.i === holder.i) return 3 * gain + 3 * Math.max(...victims.map(p => 1 - 2 * this.allyProb(actor, p)));
            }
            if (!gain || actor.i === holder.i) return 3 * gain;
            const odds = this.roleProbs(actor)[holder.i];
            if (this.rulesVersion >= 141 && this.isBlocker(actor))
                return 3 * gain * campRoles.reduce((sum, role) => sum + odds[role] * this.independentHandSupport(actor, holder, role), 0);
            const support = this.isBlocker(actor) ? -(1 - odds.打醬油) :
                this.rulesVersion >= 54 ? 2 * odds[actor.role] - 1 : odds[actor.role] - odds[campRoles.find(role => role !== actor.role)];
            return 3 * gain * support;
        }

        swapInterceptRisk(p, tr, color) {
            // A swap closes the swap window, but the other seats can still intercept.
            // Count eligible hands once per possible deal, without reading their cards.
            const odds = this.roleProbs(p);
            const collectors = this.alivePlayers().filter(q => q.i !== p.i && q.hand.length &&
                !D.contestRestriction('截獲', tr, q.i) && campRoles.some(role =>
                    role !== p.role && odds[q.i][role] && this.oneFromWin(q, role, color)));
            if (!collectors.length) return 0;
            const model = this.sendContestModel(p);
            let risk = 0;
            for (const { roles, weight } of model.assignments) {
                let slots = 0;
                for (const q of collectors) {
                    const role = roles[q.i];
                    if (role !== p.role && role !== soyRole && this.oneFromWin(q, role, color)) slots += q.hand.length;
                }
                risk += weight * (1 - (1 - model.intercept) ** slots);
            }
            return blindInterceptChance * risk;
        }

        canReconsiderSwap(holder, swapper, tr) {
            return this.rulesVersion >= 96 && holder.i !== swapper.i && this.hasSkill(holder, '速譯') &&
                !tr.forced && !tr.intercepted && holder.i !== tr.sender && !this.lockedSeats.has(holder.i);
        }

        // Independents act after both factions in a fresh contest. Estimate
        // whether one can answer before risking a lethal black replacement.
        independentCoverChance(viewer, tr, holder) {
            const rival = campRoles.find(role => role !== viewer.role);
            if (tr.interferenceSeats?.length || !this.atMatchPoint(holder, rival) ||
                this.campSurvivors(viewer.role) >= this.campSurvivors(rival) ||
                !this.heroicCasualtyCost(viewer, holder, rival)) return 0;
            const { probs, weighted } = this.inferRoles(viewer);
            const unseen = this.unseenCards(viewer);
            if (!unseen.length) return 0;
            const locked = this.lockedSeats.has(holder.i);
            const misses = this.players.map(q => {
                if (!q.alive || !q.hand.length || !probs[q.i][soyRole] || q.i === holder.i) return 1;
                const answers = unseen.filter(c => (changesRecipient(c.name) ||
                    (c.name === '調包' && !this.oneFromWin(holder, rival, c.color))) &&
                    !D.contestRestriction(c.name, tr, q.i, locked)).length;
                return (1 - answers / unseen.length) ** q.hand.length;
            });
            let chance = 0;
            for (const { roles, weight } of weighted) {
                if (roles[holder.i] !== rival) continue;
                let miss = 1;
                for (let i = 0; i < roles.length; i++) if (roles[i] === soyRole) miss *= misses[i];
                chance += weight * (1 - miss);
            }
            return chance;
        }

        // A delivery can be swapped once. Someone about to collect a winning third, or
        // holding two blacks, can use a true swap first so that no hostile swap follows.
        // The same swap finishes the game whenever its own color is the missing third.
        ownSwapValue(p, tr, id) {
            const holder = this.players[tr.holder], color = this.cards[id].color, own = this.ownColor(p);
            if (color === '黑' || holder.hero === '偽造師' || D.contestRestriction('調包', tr, p.i) ||
                !this.credibleWinningAlly(p, holder)) return -1;
            // Another true color helps only 線報員, and a rival collector could intercept it.
            const helps = c => this.rulesVersion >= 124 ? this.advancesFaction(holder, p.role, c) : c === own;
            if ((!helps(color) && holder !== p) || (color !== own && this.swapInterceptRisk(p, tr, color))) return -1;
            const prior = this.contestColors(p, tr);
            const lethal = this.rulesVersion >= 131 ? this.blackDeathRisk(p, holder) >= 0.5 :
                this.intelCount(holder, '黑') === 2 && !this.canSnipeOwnBlack(holder);
            const winning = colors.some((c, i) => prior[i] && this.oneFromWin(holder, p.role, c));
            if (!lethal && !winning && !this.oneFromWin(holder, p.role, color)) return -1;
            const sender = this.players[tr.sender];
            const values = colors.map(c => this.settledIntelValue(p, holder, c, sender, undefined, true));
            const stays = meanValue(prior, values);
            const unseen = this.unseenCards(p);
            const threat = test => this.hostileContestChance(p, sender, true, () =>
                unseen.filter(c => c.name === '調包' && test(c)).length / (unseen.length || 1));
            const loss = lethal ? threat(c => c.color === '黑') * Math.max(0, stays - values[2]) :
                winning ? threat(c => !helps(c.color)) * Math.max(0, stays - Math.max(values[2], 0)) : 0;
            return values[colors.indexOf(color)] - stays + loss - 0.25 * this.handKeepValue(p, id, true) - 2;
        }

        factionSwapValue(p, tr, id) {
            if (this.rulesVersion >= 131 && this.lastPlacementCard(p, id)) {
                const target = this.players[tr.holder];
                const win = this.credibleWinningAlly(p, target) && this.oneFromWin(target, p.role, this.cards[id].color);
                if (!win && !this.canBlockWinningIntel(p, tr)) return -1;
            }
            const value = this.partnerSwapValue(p, tr, id);
            const best = this.rulesVersion < 123 ? value : Math.max(value, this.ownSwapValue(p, tr, id));
            if (this.rulesVersion < 148 || best <= 0 || !tr.intercepted || tr.holder !== p.i) return best;
            const color = this.cards[id].color;
            if (!this.countsTowardWin(p, color) || this.blackDeathRisk(p, p) >= 0.5) return best;
            // The intercept is sunk. New information (e.g. 速譯) can now make
            // keeping the original better than following through with the swap.
            const { single, paired } = this.interceptSwapPlan(p, tr, this.contestColors(p, tr), color, id);
            const gain = paired - single;
            return gain + this.interferenceDrawValue(p, tr, '調包', gain);
        }

        partnerSwapValue(p, tr, id) {
            const holder = this.players[tr.holder], color = this.cards[id].color;
            const own = this.ownColor(p), rival = campRoles.find(role => role !== p.role);
            const known = this.transitColor(tr, p.i);
            if (known === color || D.contestRestriction('調包', tr, p.i)) return -1;
            const odds = this.roleProbs(p)[holder.i];
            const ally = this.ally(p, holder), enemy = odds[rival] >= 0.65;
            const prior = this.contestColors(p, tr);
            const black = prior[2], danger = this.intelCount(holder, '黑') >= 2;
            const profit = this.benefitsFromBlack(holder);
            const block = this.canBlockWinningIntel(p, tr) && !this.oneFromWin(holder, rival, color);
            const rescue = this.rulesVersion >= 131 ? ally && this.blackDeathRisk(p, holder) * black >= 0.3 :
                ally && danger && holder.hero !== '偽造師' && !this.canSnipeOwnBlack(holder) && black >= 0.3;
            const intercept = tr.intercepted && ally;
            const lure = tr.luredBy != null && tr.luredBy !== p.i && this.ally(p, this.players[tr.luredBy]) && enemy;
            // A black return to Ma can end the game if his shot takes out our
            // last living member. Do not give him his third true intel instead.
            const lastStand = enemy && known === '黑' && this.answersBlack(holder, this.players[tr.sender]) &&
                this.heroicFinishChance(p, holder, rival) >= 0.99;
            // Either true color advances 線報員, for whichever side they are on.
            const courier = this.rulesVersion >= 124 && holder.hero === '線報員' && color !== '黑';
            const useful = courier ? ally : color === own;
            const gift = courier ? !ally : color === campColors[rival];
            if (gift && odds[rival] > 0 && (!lastStand || this.oneFromWin(holder, rival, color) ||
                p.hand.some(cid => this.cards[cid].name === '調包' && this.cards[cid].color === own))) return -1;
            // Compare two mutually exclusive deliveries to the same holder. A
            // hidden original is worth its color distribution, never its face.
            let swing = 0, finishSwap = false;
            if (this.endgameWeight(p)) {
                const changes = colors.map(c => this.roundScoreChange(p, holder, c));
                swing = changes[colors.indexOf(color)] - meanValue(prior, changes);
                if (ally && known && this.oneFromWin(holder, p.role, known)) return -1;
                finishSwap = this.oneFromWin(holder, p.role, color) && this.credibleWinningAlly(p, holder);
            }
            const scoringSwap = swing > roundContestThreshold && !this.canReconsiderSwap(holder, p, tr);
            if (color === '黑' && !finishSwap && (ally || (!block && (holder.hero === '偽造師' || (profit && !scoringSwap))))) return -1;

            // A swap commits the whole table's only opportunity. For an ordinary
            // improvement, require a visible mistake or a private read by this seat.
            let gain;
            if (finishSwap || (scoringSwap && !block && !lastStand && !rescue)) {
                // Compare both deliveries even without a partner's intercept or lure.
                const sender = this.players[tr.sender];
                const deliveries = colors.map(c => this.settledIntelValue(p, holder, c, sender, undefined, true));
                gain = deliveries[colors.indexOf(color)] - meanValue(prior, deliveries);
                if (gain <= 0) return -1;
                swing = 0;
            } else if (block) {
                const win = prior.reduce((sum, chance, i) => sum +
                    (this.oneFromWin(holder, rival, colors[i]) ? chance : 0), 0);
                gain = factionWinValue * odds[rival] * win;
                if (color === '黑') gain += profit ? -24 : danger ? 32 : 8;
            } else if (lastStand && color !== '黑') {
                gain = factionWinValue - (gift ? 80 : 0);
            } else if (rescue && color !== '黑') {
                gain = black * this.blackIntelHarm(2, this.winningProgress(holder, p.role)) + (useful ? 16 : 0);
            } else if (this.rulesVersion >= 131 && known && useful && this.credibleWinningAlly(p, holder) &&
                !this.advancesFaction(holder, p.role, known) && !(profit && known === '黑')) {
                gain = campProgressValue(true, this.winningProgress(holder, p.role)) * odds[p.role];
            } else if (this.rulesVersion >= 131 && enemy && known && this.advancesFaction(holder, rival, known) &&
                color === '黑' && !profit && !this.canReconsiderSwap(holder, p, tr) && !this.canSnipeOwnBlack(holder)) {
                gain = campProgressValue(true, this.winningProgress(holder, rival)) * odds[rival];
            } else if (intercept && !(profit && black >= 0.4)) {
                if (useful) {
                    gain = this.oneFromWin(holder, p.role, color) ? factionWinValue : 18 + 15 * black;
                } else if (gift && p.i !== holder.i && black >= 0.5 &&
                    !p.hand.some(cid => this.cards[cid].name === '調包' && this.cards[cid].color === own)) {
                    gain = 18 * black;
                } else return -1;
            } else if (lure && color === '黑' && black < 0.7 && !this.canReconsiderSwap(holder, p, tr)) {
                gain = (1 - black) * this.blackIntelHarm(danger && this.canSnipeOwnBlack(holder) ? 0 :
                    this.intelCount(holder, '黑'), this.winningProgress(holder, rival));
            } else return -1;
            if (!block && !lastStand) gain += swing;
            const risk = gift ? this.swapInterceptRisk(p, tr, color) * factionWinValue : 0;
            return gain - risk - 0.25 * this.handKeepValue(p, id, true) +
                this.interferenceDrawValue(p, tr, '調包', gain);
        }

        swapValue(p, tr, id) {
            if (this.rulesVersion >= 118 && p.role !== soyRole) return this.factionSwapValue(p, tr, id);
            const sender = this.players[tr.sender], holder = this.players[tr.holder];
            const known = tr.faceUp || !!tr.publicColor || tr.knownTo.includes(p.i);
            const replacement = colors.indexOf(this.cards[id].color);
            const rewardsBlack = this.rulesVersion >= 111 && holder.i !== p.i && this.benefitsFromBlack(holder);
            if (rewardsBlack) {
                const ally = this.ally(p, holder);
                // Avoid funding an opposing skill just to add a first or second black.
                // A possible winning receipt is worth stopping even with only black in hand.
                if (replacement === 2 && !ally && !this.canBlockWinningIntel(p, tr))
                    return -this.handKeepValue(p, id, true) - 2;
                if (ally && this.transitColor(tr, p.i) === '黑' && !this.oneFromWin(holder, p.role, colors[replacement]))
                    return -this.handKeepValue(p, id, true) - 2;
            }
            // A voluntary reader can decline a black replacement. Do not count a
            // guaranteed hit, and consider where it can go if the reader declines.
            const canDecline = replacement === 2 && this.canReconsiderSwap(holder, p, tr);
            const pressure = this.rulesVersion >= 66 && !canDecline ? this.blackAttackPriority(p, holder) : 0;
            const keepAttack = pressure && (known ? this.transitColor(tr, p.i) === '黑' : this.likelyBlackAttack(p, tr, holder, pressure));
            if (keepAttack) return -this.handKeepValue(p, id, true) - 2;
            const locked = this.lockedSeats.has(holder.i) ? holder : null;
            const winningGift = this.rulesVersion >= 47 && holder.i !== p.i && this.oneFromWin(holder, p.role, colors[replacement]);
            const next = canDecline && this.routeAfter(sender, holder, tr.delivery, tr.dir, tr.visited)[0];
            const onDecline = next && this.settledIntelValue(p, next, '黑', sender);
            const payoffs = role => {
                // Preserving a possible win already on the table costs no card. Actively
                // spending our winning color on a teammate read needs corroboration.
                const before = colors.map(c => this.settledIntelValue(p, holder, c, sender, role, true));
                // When blocking a win, do not credit extra damage for activating a
                // rival's skill. A neutral color can block without funding that skill.
                if (rewardsBlack && !(role ? role === p.role : this.ally(p, holder)))
                    before[2] = Math.min(0, before[2]);
                const after = winningGift ? this.settledIntelValue(p, holder, colors[replacement], sender, role) : before[replacement];
                return { before, after: canDecline ? Math.min(after, onDecline) : after };
            };
            let gain = 0;
            const returning = this.originalDirectReturn(p, tr);
            if (!known && (tr.colorClues?.length || returning)) {
                const rows = this.hiddenColorMass(p, sender, tr.delivery, locked, holder, tr, holder);
                let total = 0;
                let allyGain, rivalPossible = false;
                for (const [role, row] of rows.entries()) {
                    const mass = row[0] + row[1] + row[2];
                    if (!mass) continue;
                    const { before, after } = payoffs(this.factions[role]);
                    let change = mass * after - meanValue(row, before);
                    const friendly = this.factions[role] === p.role && !(this.rulesVersion >= 82 && p.role === soyRole && p.i !== holder.i);
                    if (returning && friendly && replacement !== role) {
                        // The sender chose this card. Avoid trading allied progress
                        // for a speculative skill trigger. Preserve an immediate win.
                        const finish = replacement === 2 && this.intelCount(holder, '黑') < 2 ?
                            this.heroicFinishChance(p, holder, p.role) : 0;
                        change -= row[role] * (1 - finish) * Math.max(campProgressValue(true, 0), after);
                    }
                    if (friendly) allyGain = change / mass;
                    else rivalPossible = true;
                    gain += change;
                    total += mass;
                }
                if (total) gain /= total;
                const claimed = returning || tr.intercepted || (!tr.forced && tr.knownTo.includes(holder.i));
                if (replacement === 2 && claimed && rivalPossible && allyGain != null) {
                    // Poisoning a voluntary claimant on a mistaken identity can hurt
                    // an ally twice: remove their chosen intel and add black. Price
                    // that outcome until their camp is known, with more latitude
                    // when the swap can stop a win or eliminate an opponent.
                    const rivalColor = p.role === campRoles[0] ? colors[1] : colors[0];
                    const urgent = this.intelCount(holder, '黑') >= 2 || (this.rulesVersion >= 54 ? campRoles.some(role =>
                        role !== p.role && this.atMatchPoint(holder, role)) : this.intelCount(holder, rivalColor) >= 2);
                    gain -= (urgent ? 0.25 : 0.5) * Math.max(0, gain - allyGain);
                }
            } else {
                const { before, after } = payoffs();
                const current = known ? before[colors.indexOf(this.cards[tr.cardId].color)] :
                    meanValue(this.hiddenColorWeights(p, sender, tr.delivery, locked, holder), before);
                gain = after - current;
            }
            if (this.rulesVersion >= 58) {
                const risk = this.swapInterceptRisk(p, tr, colors[replacement]);
                if (risk) {
                    // Replacing a card with the same color does not create a new winning out.
                    const same = known ? Number(this.cards[tr.cardId].color === colors[replacement]) :
                        this.hiddenColorWeights(p, sender, tr.delivery, locked, holder)[replacement];
                    gain -= (1 - same) * risk * factionWinValue;
                }
            }
            if (this.rulesVersion >= 43 && holder.i === p.i && tr.swappedBy == null && !tr.protectedFromSwap &&
                this.oneFromWin(p, p.role, colors[replacement])) {
                const originalWin = known ? Number(this.oneFromWin(p, p.role, this.cards[tr.cardId].color)) :
                    this.hiddenColorWeights(p, sender, tr.delivery, locked, holder).reduce((sum, chance, i) =>
                        sum + (this.oneFromWin(p, p.role, colors[i]) ? chance : 0), 0);
                if (originalWin) {
                    const { swapRisk, moveRisk } = this.selfContestRisks(p, this.sendContestModel(p), sender.i !== p.i && !locked);
                    gain += originalWin * swapRisk * (1 - moveRisk) * factionWinValue;
                }
            }
            if (pressure && replacement === 2) {
                const black = this.intelCount(holder, '黑');
                gain += pressure * (this.blackIntelHarm(black, 2) * (1 - this.blackSupportCapacity(holder)) +
                    campProgressValue(true, 2));
            }
            if (this.rulesVersion >= 66 && !pressure && replacement === 2 && p.i !== holder.i)
                gain -= campProgressValue(true, 2);
            if (this.rulesVersion >= 99 && gain > 0 && !known && replacement === 2 && p.role !== soyRole &&
                p.i !== holder.i && this.canUseReceiptSkill(holder, '英雄本色') && this.intelCount(holder, '黑') < 2) {
                // Discount only the benefit of intervening. The shot still costs
                // the same, and a known win must be stopped even without backup.
                const cover = this.independentCoverChance(p, tr, holder);
                if (cover) gain -= cover * (gain - Math.min(0, this.blackReceiptValue(p, holder, sender)));
            }
            // A speculative black swap guarantees a shot if the recipient keeps
            // it. Require evidence worth risking a casualty, counting at most
            // one target per deal. A visible win or a lethal trade is priced above.
            if (this.rulesVersion >= 94 && this.rulesVersion < 99 && !known && replacement === 2 && p.role !== soyRole &&
                p.i !== holder.i && this.canUseReceiptSkill(holder, '英雄本色') && this.intelCount(holder, '黑') < 2) {
                const exposed = this.alivePlayers().filter(q => q.i !== holder.i && q.hero !== '偽造師' &&
                    this.intelCount(q, '黑') >= 2);
                const rival = campRoles.find(role => role !== p.role);
                if (exposed.length) gain -= this.blackIntelHarm(2, 2) * this.jointProb(p, roles =>
                    roles[holder.i] === rival && exposed.some(q => roles[q.i] === p.role));
            }
            if (this.rulesVersion >= 16) {
                const bonus = this.interferenceDrawValue(p, tr, '調包', gain);
                return gain + bonus - this.interferenceCardCost(p, id, gain) - 2;
            }
            const helpsJin = p !== sender && (this.rulesVersion >= 12 ? this.canUseLimited(sender, '棄卒保帥') :
                sender.concealed && this.hasSkill(sender, '棄卒保帥'));
            // The replaced card enters the discard pile before 老金 decides whether to draw.
            const drawn = Math.min(this.rulesVersion >= 12 ? 6 : 5, this.handSpace(sender), this.drawStock + 1);
            const benefit = this.rulesVersion >= 12 ? drawn * 3 : Math.max(0, (drawn - 2) * 3 + Math.min(drawn, 2));
            const drawValue = helpsJin ? (2 * this.allyProb(p, sender) - 1) * benefit : 0;
            return gain + drawValue - this.handKeepValue(p, id, true) - 2;
        }

        lastDefense(p, id) {
            const name = this.cards[id].name;
            return ['截獲', '調包', '調虎離山', '燒毀'].includes(name) &&
                !p.hand.some(other => other !== id && this.cards[other].name === name);
        }

        decisiveRedirect(p, tr, holder, dest, color) {
            if (!color || p.role === soyRole || this.oneFromWin(holder, p.role, color)) return false;
            if (this.credibleWinningAlly(p, dest) && (this.oneFromWin(dest, p.role, color) ||
                (color === '黑' && this.answersBlack(dest, this.players[tr.sender]) &&
                    this.heroicFinishChance(p, dest, p.role) > 0.5))) return true;
            // Regrouping a known color can decide the individual maximum.
            return this.endgameWeight(p) && this.roundScoreChange(p, dest, color) -
                this.roundScoreChange(p, holder, color) > roundContestThreshold;
        }

        // An intercept commits its owner. Don't reopen a teammate's claim for a
        // speculative personal third. A swap at this seat invalidates that claim.
        alliedInterceptCost(p, tr, action, impact, color) {
            if (!tr.intercepted || tr.previousColor != null || !changesRecipient(action)) return 0;
            const holder = this.players[tr.holder];
            const ally = this.allyProb(p, holder);
            if (!ally || this.rivalFinishChance(p, holder, color) > ally) return 0;
            if (this.decisiveRedirect(p, tr, holder, this.interferenceRecipient(p, tr, action), color)) return 0;
            return Math.min(1, 2 * ally) * (Math.max(0, impact) + campProgressValue(true, 2));
        }

        defenseReserve(p, action, id) {
            const odds = this.roleProbs(p);
            let threat = 0, seal = 0;
            for (const q of this.players) {
                if (!q.alive) continue;
                threat = Math.max(threat, this.rivalFinishChance(p, q));
                const ally = this.rulesVersion >= 82 && p.role === soyRole ? Number(q.i === p.i) : odds[q.i][p.role];
                if (this.rulesVersion >= 131) threat = Math.max(threat, ally * this.blackDeathRisk(p, q));
                else if (q.hero !== '偽造師' && this.intelCount(q, '黑') === 2 && !this.canSnipeOwnBlack(q))
                    threat = Math.max(threat, ally);
                if (action === '截獲' && this.hasSkill(q, '密令')) seal = Math.max(seal, 1 - ally);
            }
            // A sealed delivery only allows intercepts. Count other defenses as
            // partial substitutes when deciding whether to keep the last one.
            const rate = this.contestCardRate - this.lureRate + (1 - seal) * (this.lureRate + this.swapRate);
            // Observers see only the hand size before the play.
            let backups = p.hand ? 0 : Math.max(0, p.publicHandSize - 1) * rate;
            for (const other of p.hand || []) {
                if (other === id) continue;
                const name = this.cards[other].name;
                if (name === '截獲') backups++;
                if (name === '調虎離山' || name === '調包') backups += 1 - seal;
            }
            if (this.transit && this.hasSkill(p, '攻守兼備')) backups += rate * this.perfumeDrawCount(p);
            return campProgressValue(true, 0) * (0.5 + threat + seal) / (1 + backups);
        }

        contestPremium(p, tr, action, impact, color, id) {
            if (this.rulesVersion >= 131 && p.role !== soyRole && changesRecipient(action) && impact > 0) {
                // Past spending is sunk. Save the last defense, not every spare
                // copy, when the next play actually recovers a teammate's card.
                if (impact >= campProgressValue(true, 2) || p.hand?.length > this.endTurnHandLimit ||
                    (action === '截獲' && this.hasNativeQuickDecrypt(p) && tr.swappedBy != null && this.quickTheftsLeft(p))) return 0;
                if (p.hand?.length === this.endTurnHandLimit || this.hasNativeQuickDecrypt(p))
                    return this.defenseReserve(p, action, id) / 2;
            }
            const holder = this.players[tr.holder], sender = this.players[tr.sender];
            // Release the reserve for a likely lethal black or a visible rival finish.
            const lethal = this.rulesVersion >= 131 ? this.blackDeathRisk(p, holder) >= 0.5 :
                holder.hero !== '偽造師' && this.intelCount(holder, '黑') >= 2 && !this.canSnipeOwnBlack(holder);
            if (impact > 0 && lethal) {
                const locked = tr.lockedAtSend ? this.players[tr.intended] : null;
                const black = color ? Number(color === '黑') :
                    this.hiddenColorWeights(p, sender, tr.delivery, locked, this.players[tr.directTarget])[2];
                if (black > 0.5) return 0;
            }
            const claim = this.alliedInterceptCost(p, tr, action, impact, color);
            if (impact > 0 && color && this.rivalFinishChance(p, holder, color) >= 0.5) return claim;
            const reserve = action === '退回' ? 2 : this.defenseReserve(p, action, id);
            const spent = (tr.interferenceSeats || []).reduce((sum, seat) => sum + this.allyProb(p, this.players[seat]), 0);
            if (!spent) return claim + reserve;

            // After committing a card, a second play has to justify reopening
            // the contest. Estimate legal follow-ups from public hand sizes.
            const dest = this.interferenceRecipient(p, tr, action);
            const after = { ...tr, holder: dest.i, swappedBy: action === '調包' ? p.i : tr.swappedBy };
            const locked = this.lockedSeats.has(dest.i);
            const counter = this.hostileContestChance(p, sender, true, q =>
                (D.contestRestriction('截獲', after, q.i) ? 0 : this.contestCardRate - this.lureRate) +
                (D.contestRestriction('調虎離山', after, q.i, locked) ? 0 : this.lureRate) +
                (D.contestRestriction('調包', after, q.i) ? 0 : this.swapRate));
            return claim + reserve + Math.min(2, spent) * campProgressValue(true, 0) * (1 + counter);
        }

        interferenceCardCost(p, id, impact) {
            let cost = this.handKeepValue(p, id, true);
            if (this.rulesVersion >= 131 && this.transit && this.lastPlacementCard(p, id) &&
                !this.canBlockWinningIntel(p, this.transit)) {
                const tr = this.transit, action = this.cards[id].name;
                if (this.rulesVersion < 144 || !changesRecipient(action)) return Infinity;
                const holder = this.players[tr.holder], color = this.transitColor(tr, p.i);
                const next = this.interferenceRecipient(p, tr, action);
                // Saving a future winning card is pointless if its collector
                // dies now, or the very same response can win immediately.
                const save = color === '黑' && this.ally(p, holder) && this.blackDeathRisk(p, holder) >= 0.5 &&
                    this.oneFromWin(holder, p.role, this.cards[id].color);
                if (!save && !this.decisiveRedirect(p, tr, holder, next, color)) return Infinity;
                cost -= this.blackIntelHarm(2, 2);
            }
            if (this.rulesVersion >= 131 && impact > 0 && p.hand.length > this.endTurnHandLimit &&
                !this.readyToPlace(p)) cost /= 1 + (p.hand.length - this.endTurnHandLimit);
            if (this.rulesVersion >= 70 && this.rulesVersion < 118 && impact > 0 && this.handSpace(p) < 3) {
                // Make room with a useful action, especially before a passive
                // refill. Preserve unique defenses and the only winning direct.
                const c = this.cards[id];
                const spare = p.hand.some(other => other !== id && (changesRecipient(c.name) ?
                    changesRecipient(this.cards[other].name) : this.cards[other].name === c.name &&
                    (c.name !== '調包' || this.cards[other].color === c.color)));
                const pocket = this.handSpace(p);
                const frequent = this.hasSkill(p, '隔牆有耳') || this.hasSkill(p, '悼亡') ||
                    this.hasSkill(p, '英雄本色') || this.hasSkill(p, '拷問');
                if (spare && !this.winningDirect(p, c) && !this.oneFromWin(p, p.role, c.color)) {
                    const pressure = Math.max(0, 1 - pocket / (frequent ? 3 : 2));
                    cost -= pressure * Math.min(impact, (frequent ? 4 : 2) + 0.5 * cost);
                }
            }
            if (this.rulesVersion >= 79 && this.transit) {
                const name = this.cards[id].name;
                cost += this.contestPremium(p, this.transit, name === '試探' ? '退回' : name,
                    impact, this.transitColor(this.transit, p.i), id);
            }
            if (this.rulesVersion < 68 || impact >= campProgressValue(true, 2)) return cost;
            const sender = this.players[this.transit?.sender];
            const helping = sender && sender.i !== p.i && this.canRefillOnInterference(sender) && this.ally(p, sender);
            if (!helping && !this.hasSkill(p, '攻守兼備')) return cost;
            const card = this.cards[id];
            if (this.winningDirect(p, card) && !p.hand.some(other => other !== id &&
                this.cards[other].delivery === '直達' && this.cards[other].color === card.color)) cost += campProgressValue(true, 2);
            if (card.name === '調包' && !p.hand.some(other => other !== id &&
                this.cards[other].name === card.name && this.cards[other].color === card.color)) {
                // Another color cannot replace our last black attack or rescue swap.
                if (card.color === '黑' ? this.rivalCollectors(p).length : this.intelCount(p, '黑') === 2)
                    cost += campProgressValue(true, 0);
            }
            return cost;
        }

        counterLureValue(p, tr) {
            // Price the receipt we keep against the actual route a successful lure would take.
            // Defending never earns the rewards for moving the intel.
            const color = this.transitColor(tr, p.i);
            const changes = this.transitActionChanges(p, p, '調虎離山', !!color);
            const holder = this.players[tr.holder];
            if (color === '黑' && this.ally(p, holder) && this.blackDeathRisk(p, holder) >= 0.5 &&
                !this.oneFromWin(holder, p.role, color)) return -Infinity;
            return -(color ? changes[colors.indexOf(color)] : meanValue(this.contestColors(p, tr), changes));
        }

        responseOptions(p, chain, transit, skipLure = false) {
            const last = chain.at(-1);
            let base = chain.length - 1;
            while (chain[base].label === '識破') base--;
            const prior = chain[base];
            const countered = (chain.length - 1 - base) % 2 === 1;
            const receiving = transit && ['收件', '截獲', '調虎離山'].includes(last.label);
            const holder = receiving && this.players[transit.holder];
            const duel = transit?.lureContest;
            const defending = duel && duel.lures > duel.counters;
            let defenseValue, interceptImpact;
            const options = [];
            const copies = {};
            for (const id of p.hand) {
                const name = this.cards[id].name;
                copies[name] = (copies[name] || 0) + 1;
            }
            for (const id of p.hand) {
                const label = this.cards[id].name;
                if ((duel && label !== '調虎離山') || (skipLure && label === '調虎離山')) continue;
                if (defending) {
                    // Keeping the current recipient is legal even for the recipient.
                    defenseValue ??= this.counterLureValue(p, transit);
                    const effect = '仍由' + holder.hero + '待收';
                    options.push(choice('counterLure/' + id + '/' + holder.i, '【反調虎】' + effect,
                        defenseValue - this.handKeepValue(p, id, true) - 2,
                        { card: id, target: holder.i, counterLure: true, effect }));
                    continue;
                }
                if (receiving && D.contestRestriction(label, transit, p.i, this.lockedSeats.has(holder.i))) continue;
                if (label === '識破' && last.cardId != null) {
                    const value = this.counterScore(p, prior.actor, prior.cardId, prior.label, prior.target, id, countered);
                    options.push(choice('shipo/' + id, '識破' + this.responseName(last), value - (copies[label] === 1 ? 5.2 : 3.5), { card: id }));
                } else if (label === '調包' && receiving) {
                    const color = this.cards[id].color;
                    const effect = D.swapEffect(this.visibleTransitCard(transit, p.i), transit.publicColor, color, holder.hero,
                        this.canReconsiderSwap(holder, p, transit));
                    options.push(this.cardEffectChoice('swap/' + id, '調包，換入' + colorLabel(color), this.swapValue(p, transit, id), { card: id }, effect));
                } else if (changesRecipient(label) && receiving) {
                    // Copies share the same public contest. Price each actual hand card below.
                    const impact = label === '截獲' ? (interceptImpact ??= this.transitActionValue(p, p, label)) :
                        this.transitActionValue(p, p, label);
                    const value = impact - this.interferenceCardCost(p, id, impact) + this.interferenceDrawValue(p, transit, label, impact);
                    const sender = this.players[transit.sender];
                    if (label === '截獲') {
                        options.push(this.cardEffectChoice('intercept/' + id, '截獲' + holder.hero + '面前的情報', value - 4.5,
                            { card: id, ...(this.rulesVersion >= 7 ? { nextRecipient: p.i } : {}) }, recipientChange(holder, p, sender)));
                    } else {
                        const next = this.routeAfter(sender, holder, transit.delivery, transit.dir, transit.visited)[0];
                        const key = 'lure/' + id + '/' + holder.i;
                        if (this.rulesVersion >= 146) {
                            const effect = recipientChange(holder, next, sender);
                            options.push(choice(key, (duel ? '【追加調虎】' : '【調虎離山】') + effect, value - 4.5,
                                { card: id, target: holder.i, nextRecipient: next.i, effect }));
                        } else {
                            options.push(this.cardEffectChoice(key, '調虎離山，跳過' + holder.hero, value - 4.5,
                                { card: id, target: holder.i, ...(this.rulesVersion >= 7 ? { nextRecipient: next.i } : {}) }, recipientChange(holder, next, sender)));
                        }
                    }
                } else if (label === '燒毀') {
                    for (const q of this.alivePlayers()) {
                        const blacks = this.burnableIntel(q, '黑');
                        for (const blackId of blacks) {
                            const claimed = chain.some((play) => play.blackId === blackId);
                            const value = this.intelCount(q, '黑') === 1 || claimed ? 0 : this.burnTargetScore(p, q) - this.handKeepValue(p, id, true) * 0.3;
                            const which = this.blackIntelLabel(q, blackId);
                            options.push(this.cardEffectChoice('burn/' + id + '/' + q.i + '/' + blackId, '燒毀' + q.hero + '的' + which,
                                value - 3.5, { card: id, target: q.i, blackId }, q.hero + '面前的' + which + '移入棄牌堆'));
                        }
                    }
                }
            }
            if (this.rulesVersion < 7) {
                for (const opt of options) {
                    const card = this.cards[opt.card];
                    if (copies[card.name] > 1) opt.label = '用' + card.color + '色手牌 · ' + opt.label;
                }
            }
            return options;
        }

        *collectResponses(chain, transit) {
            while (!this.winner) {
                const last = chain.at(-1);
                const dir = chain.length === 1 && transit && transit.delivery !== '直達' ? transit.dir : 1;
                for (const p of this.orderFrom(last.actor.i, dir)) {
                    if (p === last.actor) continue;
                    const options = this.responseOptions(p, chain, transit);
                    if (!options.length) continue;
                    options.push(choice('pass', '略過回應', 0));
                    const pick = yield* this.ask(p, '是否回應' + this.responseName(last) + '？最後打出的牌先結算。', options);
                    if (pick === 'pass' || !pick) continue;
                    const opt = options.find((o) => o.key === pick);
                    const label = this.cards[opt.card].name;
                    const target = this.players[opt.target];
                    const play = { actor: p, cardId: opt.card, label, target };
                    if (label === '燒毀') {
                        play.blackId = opt.blackId;
                        if (p !== target) this.publicClues[p.i].helpful[target.i] += 1.7;
                    }
                    if (label === '識破') this.noteCounter(p, last.actor, last.label, last.target);
                    if (this.rulesVersion >= 25 && p.ai) {
                        if (label === '燒毀') this.observeSupport(p, target, label);
                        if (transit && (label === '截獲' || label === '調虎離山')) this.observeTransitMove(p, label);
                    }
                    p.hand.splice(p.hand.indexOf(opt.card), 1);
                    chain.push(play);
                    const effectTarget = label === '識破' ? last.actor : target;
                    this.event('response', p, p.hero + '打出【' + label + '】回應' + this.responseName(last) +
                        (label === '燒毀' ? '，指定' + target.hero + '的' + this.cardSummary(opt.blackId) : ''), {
                        card: opt.card, as: label, target: effectTarget?.i, respondsTo: last.label
                    });
                    break;
                }
                if (chain.at(-1) === last) break;
            }
        }

        *settleResponse(play, chain, transit) {
            const root = chain[0];
            if (play.canceled) {
                yield* this.canceledCardSkill(play.actor, play.label);
            } else if (play.label === '識破') {
                const prior = chain.at(-1);
                prior.canceled = true;
                this.event('counterResult', play.actor, this.responseName(play) + '抵銷' + this.responseName(prior),
                    { as: prior.label, target: prior.actor.i });
            } else if (play.label === '燒毀') {
                this.burnIntel(play.actor, play.target, play.blackId);
            } else if (root.receipt) {
                this.event('cardMiss', play.actor, this.responseName(play) + '失效，情報已離開' + root.actor.hero + '面前');
            } else if (play.label === '截獲') {
                this.recordReceiptClue(transit, play.actor, [root.actor], true, true);
                this.recordMoveColorClue(transit, play.actor, play.label);
                if (this.rulesVersion >= 7) {
                    transit.previousHolder = transit.holder;
                    delete transit.previousColor;
                }
                transit.holder = play.actor.i;
                delete transit.suyiUsed;
                transit.forced = true;
                transit.intercepted = true;
                root.receipt = 'intercepted';
                const text = this.rulesVersion >= 7 ? '【截獲】' + play.effect : play.actor.hero + '成功【截獲】，情報移到自己面前';
                this.event('intercept', play.actor, text, { target: play.actor.i });
                yield* this.afterInterference(play.actor, transit, play.label);
            } else if (play.label === '調虎離山' && !transit.interceptOnly) {
                this.recordMoveColorClue(transit, play.actor, play.label);
                this.luredSeats.add(root.actor.i);
                root.receipt = 'lured';
                const text = this.rulesVersion >= 7 ? '【調虎離山】' + play.effect : root.actor.hero + '被【調虎離山】，情報繼續傳遞';
                if (this.rulesVersion >= 7) transit.nextRecipient = play.nextRecipient;
                this.event('lure', play.actor, text, { target: root.actor.i,
                    ...(play.lureContest ? { as: play.label, effect: play.effect, lureContest: play.lureContest } : {}),
                    ...(this.rulesVersion >= 7 ? { nextRecipient: play.nextRecipient } : {}) });
                yield* this.afterInterference(play.actor, transit, play.label);
            }
        }

        // The table shows the same stack that the engine resolves, latest declaration first.
        *resolveResponses(root, transit = null) {
            const chain = [root];
            root.phase = this.phase;
            this.responseChain = chain;
            this.phase = '回應';
            try {
                yield* this.collectResponses(chain, transit);
                while (chain.length > 1) {
                    const play = chain.pop();
                    if (!this.winner) yield* this.settleResponse(play, chain, transit);
                    this.discard.push(play.cardId);
                }
                if (root.canceled && !this.winner) yield* this.canceledCardSkill(root.actor, root.label);
                return root.receipt || 'accepted';
            } finally {
                this.responseChain = null;
                this.phase = root.phase;
            }
        }

        noteCounter(responder, actor, label, target) {
            if (label === '鎖定' && target && responder !== target && target !== actor) {
                this.publicClues[responder.i].helpful[target.i] += 0.8;
                this.publicClues[responder.i].hostile[actor.i] += 0.6;
            } else if (label === '燒毀' && target && responder !== target) {
                this.publicClues[responder.i].hostile[target.i] += 1.4;
            }
        }

        // Pre-v4 recordings offered only counters here, including the acting player's own cards.
        *askNullify(actor, cardId, actionLabel, target = null, blackId = null) {
            if (this.rulesVersion >= 5) return false;
            if (this.rulesVersion >= 4) {
                const play = { actor, cardId, label: actionLabel, target, blackId };
                yield* this.resolveResponses(play);
                return !!play.canceled || !!this.winner;
            }
            let negated = false;
            let lastActor = actor;
            let lastLabel = actionLabel;
            for (let depth = 0; depth < 8 && !this.winner; depth++) {
                let countered = false;
                for (const responder of this.orderFrom(lastActor.i, 1)) {
                    const shipoIds = responder.hand.filter((id) => this.cards[id].name === '識破');
                    if (!shipoIds.length) continue;
                    const reserveThreshold =
                        (shipoIds.length <= 1 ? 5.2 : 3.5) +
                        (this.rulesVersion < 54 && responder.role === soyRole && responder.hero === '怪盜九九' ? 2.5 : 0);
                    const opts = shipoIds.map((id) => {
                        const score = this.counterScore(responder, actor, cardId, actionLabel, target, id, negated);
                        return choice('shipo/' + id, '識破 · ' + this.cardSummary(id), score, {
                            card: id
                        });
                    });
                    opts.push(choice('pass', '不識破', reserveThreshold));
                    const promptText =
                        lastActor.hero +
                        (target && depth === 0 ? '對' + target.hero : '') +
                        '打出【' +
                        lastLabel +
                        '】，是否打出【識破】抵銷？';
                    const ans = yield* this.ask(responder, promptText, opts);
                    if (ans && ans.startsWith('shipo/')) {
                        const usedId = Number(ans.split('/')[1]);
                        this.discardHandCard(responder, usedId);
                        if (depth === 0) this.noteCounter(responder, actor, actionLabel, target);
                        negated = !negated;
                        this.event(
                            'response',
                            responder,
                            responder.hero + '打出【識破】' + (negated ? '抵銷了' : '反制識破，恢復') + '【' + actionLabel + '】',
                            { card: usedId, as: '識破', target: lastActor.i, targets: [lastActor.i] }
                        );
                        lastActor = responder;
                        lastLabel = '識破';
                        countered = true;
                        break;
                    }
                }
                if (!countered) break;
            }
            if (negated) yield* this.canceledCardSkill(actor, actionLabel);
            return negated;
        }

        *canceledCardSkill(actor, actionLabel) {
            if (this.rulesVersion < 46) yield* this.triggerQizu(actor, '你的【' + actionLabel + '】被識破');
        }

        *afterInterference(actor, tr, action) {
            if (this.rulesVersion >= 79) (tr.interferenceSeats ||= []).push(actor.i);
            if (this.rulesVersion >= 118) {
                if (action === '調虎離山') tr.luredBy = actor.i;
                else delete tr.luredBy;
            }
            const sender = this.players[tr.sender];
            if (this.rulesVersion >= 35 || (this.rulesVersion >= 16 ? actor !== sender : action === '調虎離山')) {
                yield* this.triggerPerfume(actor, action);
            }
            if (actor !== sender && (this.rulesVersion >= 16 || action === '調包')) {
                yield* this.triggerQizu(sender, '你傳出的情報被' + actor.hero + '【' + action + '】', actor);
            }
        }

        usedTurnSkill(p) {
            if (this.turn === p.i && p.usedTurn.義氣) return '義氣';
            if (p.lastCollusionTurn === this.turnNo && this.hasSkill(p, '合謀')) return '合謀';
            const interrogationTurn = this.rulesVersion >= 63 ? p.lastInterrogationTurn : p.lastInterrogationDrawTurn;
            if (interrogationTurn === this.turnNo && this.hasSkill(p, '拷問')) return '拷問';
            if (!this.quickTheftsLeft(p) && this.hasNativeQuickDecrypt(p)) return '速譯';
            if (p.lastQizuTurn === this.turnNo && this.hasSkill(p, '棄卒保帥')) return '棄卒保帥';
            if (p.lastPerfumeTurn === this.turnNo && this.hasSkill(p, '攻守兼備')) return '攻守兼備';
        }

        // From v95 every interference can name a seat, but each seat only once
        // per round. Jin has one turn per round, so the list restarts with it.
        // The named seats are public, so projected seats may use them.
        namedRefillSeats(jin) {
            const p = this.players[jin.i];
            return this.refillDrawCount && p.lastQizuTurn === this.turnNo && p.refilledSeats || [];
        }

        refillCandidates(jin, handSize = q => q.hand.length) {
            const named = this.namedRefillSeats(jin);
            return this.alivePlayers().filter(q => (this.rulesVersion < 96 || q.i !== jin.i) && !named.includes(q.i) &&
                (this.hasSkill(q, '調香') || handSize(q) < this.handLimit));
        }

        refillCount(space) {
            return this.refillDrawCount ? Math.min(this.refillDrawCount, space) : space;
        }

        canRefillOnInterference(sender) {
            if (!this.hasSkill(sender, '棄卒保帥')) return false;
            if (this.rulesVersion < 46) return true;
            if (!sender.alive || this.turn !== sender.i) return false;
            return this.rulesVersion >= 95 ? this.refillCandidates(sender).length > 0 : sender.lastQizuTurn !== this.turnNo;
        }

        canStealOnInterference(sender, interferer, handSize = interferer?.hand.length) {
            return this.rulesVersion >= 88 && this.rulesVersion < 95 && this.turn === sender.i && sender.lastQizuTurn === this.turnNo &&
                this.hasSkill(sender, '棄卒保帥') && this.handSpace(sender) > 0 &&
                interferer?.alive && interferer.i !== sender.i && handSize > 0;
        }

        maskDrawValue(actor, q, count, mandatory) {
            const ordinary = this.conspireDrawValue(actor, q, q.hand.length, count);
            if (this.rulesVersion < 131 || actor.role === soyRole || q.i === actor.i) return ordinary;
            const gain = this.handGain(q, this.drawableCount(q, count));
            const margin = this.supportMargin(actor, q);
            const trusted = this.credibleWinningAlly(actor, q);
            // 英雄 may decline. 悼亡 must choose, even if only strangers or
            // adversaries remain. Don't let a full enemy hand tie an ally.
            // The three-card bonus must not turn a rejected gift into a reason to help a rival.
            if (!trusted && !mandatory) return this.rulesVersion >= 145 ? -Infinity : -1;
            if (!trusted) {
                const rival = campRoles.find(role => role !== actor.role);
                const threat = this.roleProbs(actor)[q.i][rival] * this.winningProgress(q, rival);
                return margin * (1 + gain) - threat * gain;
            }
            const ready = this.atMatchPoint(q, actor.role);
            return (mandatory ? 2 : 0) + Math.max(0, ordinary) +
                gain * (ready ? campProgressValue(true, 0) : 4) * margin;
        }

        refillOptions(actor, targets) {
            return targets.map(q => {
                const count = this.mournCount(q);
                const score = this.rulesVersion >= 118 ? this.maskDrawValue(actor, q, count, true) : this.refillTargetScore(actor, q);
                return choice(q.i, q.hero + '（手牌 ' + q.hand.length + '，可' + (this.skillNumbers ? '摸 ' : '補 ') + count + ' 張）', score, { target: q.i });
            });
        }

        *nameRefillTarget(actor, reason) {
            const targets = this.refillCandidates(actor).filter(q => this.canTargetWithSkill(actor, q, '棄卒保帥'));
            if (!targets.length) return;
            // Before v123 an independent Jin advances his mission by using the skill once.
            const mission = this.pursuingHeroMission(actor) && !actor.usedQizu ? campProgressValue(true, 0) : 0;
            const options = targets.map(q => {
                const count = this.drawableCount(q, this.refillDrawCount);
                return choice(q.i, q.hero + '（手牌 ' + q.hand.length + '，可摸 ' + count + ' 張）',
                    this.refillTargetScore(actor, q) + (this.rulesVersion >= 96 || q.i === actor.i ? mission : 0),
                    { target: q.i, targetHint: '可摸 ' + count + ' 張' });
            });
            options.push(choice('pass', '不指定', this.rulesVersion >= 130 ? 0.5 : 0));
            const prompt = this.rulesVersion >= 96 ?
                '。指定另一人摸' + countText(this.refillDrawCount) + '張，你再摸' + countText(this.refillBonusCount) + '張。每人每輪限指定一次。' :
                '。可指定一人摸六張牌（可選自己），每人每輪限一次。';
            const key = yield* this.ask(actor, '【棄卒保帥】' + reason + prompt, options);
            if (!key || key === 'pass') return;
            const target = this.players[Number(key)], count = this.drawableCount(target, this.refillDrawCount);
            this.revealHero(actor, '棄卒保帥');
            if (target.i !== actor.i && count > 0) {
                if (actor.ai) this.observeSupport(actor, target, '棄卒保帥');
                this.publicClues[actor.i].helpful[target.i] += 0.8 * count;
            }
            this.noteSkillUse(actor, '棄卒保帥');
            actor.refilledSeats = [...this.namedRefillSeats(actor), target.i];
            actor.lastQizuTurn = this.turnNo;
            actor.usedQizu = true;
            this.noteMission(actor);
            this.event('skill', actor, actor.hero + '發動【棄卒保帥】，指定' + (target.i === actor.i ? '自己' : target.hero) + '摸' + countText(this.refillDrawCount) + '張牌' +
                (this.refillBonusCount ? '，自己再摸' + countText(this.refillBonusCount) + '張牌' : ''),
                { skill: '棄卒保帥', target: target.i, targets: [target.i] });
            yield* this.drawCards(target, this.refillDrawCount);
            if (this.refillBonusCount) yield* this.drawCards(actor, this.refillBonusCount);
        }

        *triggerQizu(actor, reason, interferer) {
            if (this.rulesVersion >= 95) {
                if (this.canRefillOnInterference(actor)) yield* this.nameRefillTarget(actor, reason);
                return;
            }
            if (this.rulesVersion >= 46) {
                if (this.canStealOnInterference(actor, interferer)) {
                    const key = yield* this.ask(actor, '【棄卒保帥】' + reason + '干擾，可隨機抽取他的一張手牌。', [
                        choice(interferer.i, '抽取' + interferer.hero + '一張手牌', this.handTheftTargetValue(actor, interferer),
                            { target: interferer.i, targetHint: '抽 1 張手牌' }),
                        choice('pass', '不抽牌', 0.5)
                    ]);
                    if (key === String(interferer.i)) this.stealHandCards(actor, interferer, '棄卒保帥', 1);
                    return;
                }
                if (!this.canRefillOnInterference(actor)) return;
                actor.lastQizuTurn = this.turnNo;
                if (this.rulesVersion >= 49) {
                    this.revealHero(actor, '棄卒保帥');
                    const options = this.refillOptions(actor, this.alivePlayers());
                    const bonusText = this.refillBonusCount === 3 ? '再摸三張牌' : '再摸兩張牌';
                    const prompt = this.rulesVersion >= 88 ? '【棄卒保帥】首次受干擾，選一人補至八張手牌（可選自己），你再摸三張。手牌上限八張。' :
                        '【棄卒保帥】選一名存活角色（可選自己），將其手牌補至八張。' +
                        (this.refillBonusCount ? '指定他人時，你' + bonusText + '。' : '') +
                        (this.rulesVersion >= 83 ? '即使對方手牌已滿也一樣。' : '');
                    const key = yield* this.ask(actor, prompt, options);
                    if (key == null) return;
                    const target = this.players[Number(key)], count = this.handSpace(target);
                    const bonus = target.i === actor.i ? 0 : this.refillBonusCount;
                    if (this.rulesVersion >= 82) {
                        actor.usedQizu = true;
                        this.noteMission(actor);
                    }
                    if (target.i !== actor.i && count > 0) {
                        if (actor.ai) this.observeSupport(actor, target, '棄卒保帥');
                        this.publicClues[actor.i].helpful[target.i] += 0.8 * count;
                    }
                    this.event('skill', actor, actor.hero + '發動【棄卒保帥】，指定' + target.hero + '將手牌補至八張' +
                        (count ? '（補 ' + count + ' 張）' : '（手牌已滿）') + (bonus ? '，自己' + bonusText : ''),
                        { skill: '棄卒保帥', target: target.i, targets: [target.i] });
                    yield* this.drawCards(target, count, { refill: true });
                    if (bonus) yield* this.drawCards(actor, bonus);
                    return;
                }
                this.announceSkill(actor, '棄卒保帥');
                if (actor.hand.length) {
                    const options = actor.hand.map(id => choice('discard/' + id, '棄置 ' + this.cardSummary(id),
                        3 - this.handKeepValue(actor, id, true), { card: id, mode: 'discard' }));
                    options.push(choice('pass', '保留手牌，直接補牌', 0));
                    const key = yield* this.ask(actor, '【棄卒保帥】可先棄一張手牌，再將手牌補至八張。', options);
                    if (key?.startsWith('discard/') && this.discardHandCard(actor, Number(key.slice(8)))) {
                        this.event('discard', actor, actor.hero + '以【棄卒保帥】棄置了 1 張手牌', { skill: '棄卒保帥' });
                    }
                }
                yield* this.drawCards(actor, this.handSpace(actor));
                return;
            }
            if (this.rulesVersion >= 16) {
                if (this.hasSkill(actor, '棄卒保帥')) yield* this.drawForSkill(actor, '棄卒保帥', this.handLimit);
                return;
            }
            if (this.rulesVersion >= 12) {
                if (!this.canUseLimited(actor, '棄卒保帥')) return;
                const drawn = this.drawableCount(actor, 6);
                const key = yield* this.ask(actor, reason + '，是否發動限定技【棄卒保帥】？本次可摸 ' + drawn + ' 張，再決定是否贈三張手牌。', [
                    choice('yes', '發動【棄卒保帥】', drawn * 3 - 4), choice('pass', '保留限定技', 0)
                ]);
                if (key === 'yes') {
                    actor.usedOnce.棄卒保帥 = true;
                    this.revealHero(actor, '棄卒保帥');
                    yield* this.drawCards(actor, 6);
                    yield* this.giveHandCards(actor, '棄卒保帥', 3);
                }
                return;
            }
            if (actor.alive && actor.concealed && this.hasSkill(actor, '棄卒保帥')) {
                const drawn = this.drawableCount(actor, 5);
                const returned = Math.min(2, actor.hand.length + drawn);
                const effect = this.rulesVersion >= 5 ? '本次可摸 ' + drawn + ' 張，再放回 ' + returned + ' 張' : '摸五回二';
                const value = this.rulesVersion >= 5 ? (drawn - returned) * 3 + Math.min(drawn, returned) : 9;
                const ans = yield* this.ask(actor, reason + '，是否翻開角色發動【棄卒保帥】（' + effect + '）？', [
                    choice('yes', '發動【棄卒保帥】', value),
                    choice('pass', '略過', 0)
                ]);
                if (ans === 'yes') {
                    actor.usedQizu = true;
                    this.revealHero(actor, '棄卒保帥');
                    yield* this.drawCards(actor, 5);
                    yield* this.putBackToTop(actor, 2);
                    this.checkVictory();
                }
            }
        }

        *triggerJiuji(target, triggerName) {
            if (!target.alive || !target.concealed || !this.hasSkill(target, '就計') || this.winner) return;
            const drawn = this.drawableCount(target, 2);
            const ans = yield* this.ask(
                target,
                '你成為【' + triggerName + '】目標，是否亮出角色發動【就計】' + (this.rulesVersion >= 5 ? '（本次可摸 ' + drawn + ' 張）' : '摸兩張牌') + '？',
                [choice('yes', '亮出並發動【就計】', this.rulesVersion >= 5 && !drawn ? -1 : 9), choice('pass', '維持潛伏', 0)]
            );
            if (ans === 'yes') {
                this.revealHero(target, '就計');
                yield* this.drawCards(target, 2);
            }
        }

        drawPhaseCount(p, handSize) {
            if (this.rulesVersion >= 118 && p.role === soyRole) return D.soyTurnDraw(this.rulesVersion);
            return this.publicDrawCount(p, handSize);
        }

        // Other seats can forecast the printed draw, but cannot inspect p.role.
        publicDrawCount(p, handSize = p.publicHandSize ?? p.hand?.length) {
            if (this.rulesVersion >= 78 && this.hasSkill(p, '調香'))
                return D.perfumeTurnDraw(this.players[p.i].perfumeInterferences);
            const base = this.rulesVersion >= 94 && handSize === 0 ? 3 : 2;
            if (!this.hasSkill(p, '精明')) return base;
            return this.rulesVersion >= 99 ? base + 1 : 3;
        }

        perfumeDrawCount(actor) {
            if (this.rulesVersion >= 78) return this.perfumeDraws.interference[this.players[actor.i].perfumeInterferences] ?? 0;
            if (this.rulesVersion >= 72) return this.players[actor.i].lastPerfumeTurn === this.turnNo ? 2 : 3;
            return this.rulesVersion >= 12 && this.rulesVersion < 18 ? 3 : 2;
        }

        *triggerPerfume(actor, actionName) {
            if (!actor.alive || !this.hasSkill(actor, '攻守兼備') || this.winner) return;
            if (this.rulesVersion >= 78 && !changesRecipient(actionName) && actionName !== '調包' && actionName !== '退回') return;
            if (this.rulesVersion >= 12) {
                const count = this.perfumeDrawCount(actor);
                if (this.rulesVersion >= 78) {
                    actor.perfumeInterferences++;
                    if (!count) return;
                } else if (this.rulesVersion >= 72) actor.lastPerfumeTurn = this.turnNo;
                yield* this.drawForSkill(actor, '攻守兼備', count);
                if (this.rulesVersion < 16) yield* this.giveHandCards(actor, '攻守兼備', 1);
                return;
            }
            const drawn = this.drawableCount(actor, 2);
            const effect = this.rulesVersion >= 5 ? '本次可摸 ' + drawn + ' 張，放回 ' + Math.min(1, actor.hand.length + drawn) + ' 張至牌頂' :
                '摸兩張牌，放回一張至牌頂';
            const ans = yield* this.ask(
                actor,
                '【' + actionName + '】結算完成，是否發動【攻守兼備】（' + effect + '）？',
                [choice('yes', '發動【攻守兼備】', this.rulesVersion >= 5 && !drawn ? -3 : 7), choice('pass', '略過', 0)]
            );
            if (ans === 'yes') {
                this.event('skill', actor, actor.hero + '發動【攻守兼備】', { skill: '攻守兼備' });
                yield* this.drawCards(actor, 2);
                yield* this.putBackToTop(actor, 1);
            }
        }

        canGiveHandCards(actor, target, count) {
            return target.alive && target.i !== actor.i && this.canTargetWithSkill(actor, target) && this.handSpace(target) >= count &&
                (actor.publicHandSize ?? actor.hand.length) >= count;
        }

        *giveHandCards(actor, skill, count) {
            if (actor.hand.length < count || this.winner) return;
            const others = this.players.filter(q => this.canGiveHandCards(actor, q, count));
            if (!others.length) return;
            const love = skill === '愛情';
            const amount = countText(count) + '張';
            const targets = others.map((q) => choice(q.i, q.hero + '（手牌 ' + q.hand.length + ' 張）',
                love ? this.loveDrawScore(actor, q) : (this.allyProb(actor, q) - 0.5) * 12 + (3 - q.hand.length) * 0.3,
                { target: q.i, ...(love ? { targetHint: '收' + amount + '手牌' } : {}) }));
            targets.push(love ? choice('cancel', '取消發動', -Infinity) : choice('pass', '保留手牌', 1));
            const key = yield* this.ask(actor, love ? '【愛情】選一名其他角色，交給他' + amount + '手牌，再自己摸' + amount + '牌。' :
                '【' + skill + '】可選一名其他存活角色，交給他 ' + count + ' 張手牌。', targets);
            if (!key || key === 'pass' || key === 'cancel') return;
            const dest = this.players[Number(key)];
            const scores = love ? this.dispatchPlan(actor, [dest], this.scoreHandSends(actor).sendLossWhenUsing).get(dest.i).scores : null;
            const selected = [];
            while (selected.length < count) {
                const opts = actor.hand.flatMap((id, i) => selected.includes(id) ? [] :
                    [choice(id, this.cardSummary(id), scores ? scores[i] : -this.handKeepValue(actor, id, true), { card: id, mode: 'gift' })]);
                opts.push(choice('cancel', '取消贈牌', love ? -Infinity : -100));
                const pick = yield* this.ask(actor, '【' + skill + '】選擇交給' + dest.hero + '的第 ' +
                    (selected.length + 1) + '／' + count + ' 張手牌', opts);
                if (!pick || pick === 'cancel') return;
                selected.push(Number(pick));
            }
            // Nothing moves or becomes public until all cards have been chosen.
            if (love) {
                if (actor.ai) this.observeSupport(actor, dest, skill);
                actor.usedTurn[this.skillVersion >= 123 ? '贈牌' : '愛情'] = true;
            }
            for (const id of selected) this.moveToHand(dest, actor.hand, id);
            this.publicClues[actor.i].helpful[dest.i] += 0.8 * count;
            this.event('skill', actor, love ? actor.hero + '發動【愛情】，將' + amount + '手牌交給' + dest.hero + '，再自己摸' + amount + '牌。' :
                actor.hero + '以【' + skill + '】將 ' + count + ' 張手牌交給' + dest.hero,
                { skill, target: dest.i, targets: [dest.i], ...(love ? { giftCount: count } : {}) });
            if (love) yield* this.drawCards(actor, count);
        }

        // Only v124 replaces the refill to eight with a fixed draw.
        mournCount(q) {
            return this.skillNumbers ? this.drawableCount(q, this.skillNumbers.悼亡.draw) : this.refillSpace(q);
        }

        *mourn(actor, victim) {
            const targets = this.skillTargets(actor, '悼亡').filter(p => this.mournCount(p));
            if (!targets.length) return;
            const options = this.refillOptions(actor, targets);
            const reason = actor === victim ? '你已陣亡' : victim.hero + '陣亡';
            const self = actor.alive && this.mournCount(actor) ? '（可選自己）' : '';
            const drawing = this.skillNumbers && '摸' + countText(this.skillNumbers.悼亡.draw) + '張牌';
            const key = yield* this.ask(actor, '【悼亡】' + reason + '，指定一名存活角色' + self + (drawing || '，將其手牌補至八張') + '。',
                options, { onDeath: actor === victim });
            if (key == null) return;
            const target = this.players[Number(key)], count = this.mournCount(target);
            this.noteSkillUse(actor, '悼亡');
            this.event('skill', actor, actor.hero + '發動【悼亡】，指定' + (actor === target ? '自己' : target.hero) +
                (drawing || '將手牌補至八張（補 ' + count + ' 張）'), { skill: '悼亡', target: target.i, targets: [target.i] });
            yield* this.drawCards(target, count, { refill: !drawing });
        }

        *grantDraw(actor, skill, onDeath = false) {
            if (this.rulesVersion >= 46 && skill === '合謀') {
                yield* this.stealRandomHand(actor, skill, { count: 2, mandatory: true });
                return;
            }
            if (actor.usedRoundSkill === skill) return;
            const hero = this.rulesVersion >= 88 && skill === '英雄';
            const allowSelf = hero ? this.canPlaceOnSelf(skill) : this.rulesVersion >= 16 && skill === '合謀';
            const extraForOthers = this.rulesVersion >= 26 && skill === '合謀';
            const otherCount = skill === '英雄' ? this.heroOtherDrawCount : extraForOthers ? (this.rulesVersion >= 45 ? 4 : 3) : 2;
            const countFor = q => q.i !== actor.i ? otherCount : hero ? this.heroDrawCount : extraForOthers ? otherCount - 1 : otherCount;
            const targets = this.skillTargets(actor, skill).filter(q => (allowSelf || q !== actor) &&
                (this.rulesVersion < 27 || (!onDeath && !hero) || this.drawableCount(q, countFor(q)) > 0));
            if (!targets.length) return;
            const bonus = hero ? this.heroBonusDrawCount : 0;
            const ownValue = bonus ? Math.max(0, this.conspireDrawValue(actor, actor, actor.hand.length, bonus)) : 0;
            const options = targets.map((q) => choice(q.i, bonus && q === actor ? '只自己摸 ' + this.drawableCount(q, countFor(q)) + ' 張' :
                q.hero + ' · 可摸 ' + this.drawableCount(q, countFor(q)) + ' 張',
                (hero ? this.maskDrawValue(actor, q, countFor(q), false) :
                    this.conspireDrawValue(actor, q, q.hand.length, countFor(q))) + (q === actor ? 0 : ownValue), { target: q.i,
                    ...(hero ? { targetHint: '可摸 ' + this.drawableCount(q, countFor(q)) + ' 張' } : {}) }));
            if (onDeath || hero) options.push(choice('pass', '略過', this.rulesVersion >= 130 ? 0.5 : 0));
            const prompt = hero && this.rulesVersion >= 145 ? '【英雄】指定另一人摸六張，你再摸三張。' :
                hero && this.rulesVersion >= 140 ? '【英雄】選一人摸六張，你再摸三張。選自己共摸九張。' :
                bonus ? '【英雄】自己摸' + countText(bonus) + '張牌，並可指定一名其他存活角色摸' + countText(otherCount) + '張牌。只要自己摸就選自己。' :
                hero && this.rulesVersion >= 110 ? '【英雄】自己摸三張牌，或指定一名其他存活角色摸六張牌。' :
                hero ? '【英雄】收到普通黑情報，可指定一名存活角色摸四張牌（可選自己）。' :
                otherCount === 4 ? '【合謀】指定一名其他存活角色摸四張牌，或選自己摸三張牌。' :
                extraForOthers ? '【合謀】請指定一名其他存活角色摸三張牌，或選自己摸兩張牌。' :
                '【' + skill + '】' + (onDeath ? '陣亡時可' : '請') + '指定一名' + (allowSelf ? '存活角色（可選自己）' : '其他存活角色') +
                '摸' + (otherCount === 3 ? '三張牌。' : '兩張牌。');
            const key = yield* this.ask(actor, prompt, options, { onDeath });
            if (!key || key === 'pass') return;
            const q = this.players[Number(key)];
            const count = countFor(q);
            this.revealHero(actor, skill);
            this.noteSkillUse(actor, skill);
            this.event('skill', actor, actor.hero + '發動【' + skill + '】，' + (bonus && q === actor ? '自己' : '指定' + q.hero) + '摸' + countText(count) + '張牌' +
                (bonus && q !== actor ? '，自己摸' + countText(bonus) + '張牌' : ''),
                { skill, target: q.i, targets: [q.i] });
            yield* this.drawCards(q, count);
            if (bonus && q !== actor) yield* this.drawCards(actor, bonus);
        }

        handTheftTargetValue(actor, q) {
            const ally = this.allyProb(actor, q);
            const value = (1 - ally) * 6.5 - ally * 9.0 + this.playerWinDanger(actor, q) * 0.35 +
                Math.min(q.hand.length, 4) * 0.35 + 0.5 * this.loveThreat(actor, q);
            if (this.rulesVersion < 99) return value;
            const odds = this.roleProbs(actor)[q.i];
            if (this.isBlocker(actor)) {
                const [red, blue] = campRoles;
                const lead = this.rulesVersion >= 141 ? this.independentLead(actor, red) : this.campSurvivors(red) - this.campSurvivors(blue);
                return value + 3 * (odds[red] - odds[blue]) * lead;
            }
            return value - odds[soyRole] * this.independentDefenseValue(actor, q) / this.endTurnHandLimit;
        }

        theftMinimum(skill) {
            if (skill === '妙手') return this.restrictBeretTargets ? 2 : 1;
            return skill === '速譯' && this.rulesVersion >= 94 && this.rulesVersion < 129 ? 2 : 1;
        }

        theftValue(actor, target, count, score = this.handTheftTargetValue(actor, target)) {
            if (this.rulesVersion < 118) return score * count;
            // The stolen card and the loss to its owner have separate values.
            const taken = this.handGain(actor, count);
            const denied = this.handGain(target, count, target.hand.length - count);
            // The target is short of the card for the rest of this turn, whoever discards later.
            return this.rulesVersion >= 139 ? score * (count + taken + denied) / 3 : score * (taken + denied) / 2;
        }

        handTheftOptions(actor, count, skill) {
            const candidates = this.skillTargets(actor, skill).filter(q => q.i !== actor.i && q.hand.length >= this.theftMinimum(skill));
            return candidates.map((q) => {
                const take = Math.min(count, q.hand.length, this.handSpace(actor));
                let score = this.theftValue(actor, q, take);
                if (this.rulesVersion >= 148 && skill === '合謀' && actor.role !== soyRole && this.finishingPlacement(q)) {
                    // Robbing the collector does not stop a third placed by another seat.
                    // Re-evaluate the next random theft after every draw, using hand sizes only.
                    const rival = campRoles.find(role => role !== actor.role);
                    const before = this.placementChance(actor, q, rival);
                    if (before) {
                        const after = this.placementChance(actor, q, rival, { stolen: take });
                        score += factionWinValue * (before - after) / Math.max(1, this.placementDelay(q));
                    }
                }
                return choice(
                    String(q.i),
                    q.hero + '（手牌 ' + q.hand.length + (count > 1 ? '，可抽 ' + take + ' 張' : '') + '）',
                    score,
                    { target: q.i, ...(this.skillVersion >= 123 && count > 1 ? { targetHint: '隨機抽 ' + take + ' 張' } : {}) }
                );
            });
        }

        *chooseConspiracyTargets(actor, options) {
            // Both selections precede the random draws. Reserve the first card
            // when checking whether that same hand can supply the second.
            const flexible = this.rulesVersion >= 103;
            const secondChoices = first => options.filter(o => o.target !== first ||
                (flexible && this.players[first].hand.length >= 2));
            const first = options.map(o => ({ ...o,
                score: o.score + Math.max(flexible ? 0 : -Infinity, ...secondChoices(o.target).map(other => other.score))
            }));
            first.push(choice('pass', '略過【陰謀】', 0.5));
            const prompt = flexible ? '【陰謀】第一張要抽誰？可重複選同一人。' :
                '【陰謀】選兩名不同的其他角色，各隨機抽一張手牌。請選第一人。';
            while (true) {
                const key = yield* this.ask(actor, prompt, first, { harmfulTarget: true });
                if (key == null || key === 'pass') return;
                const a = this.players[Number(key)];
                const second = secondChoices(a.i);
                if (flexible) {
                    const repeat = second.findIndex(o => o.target === a.i);
                    if (repeat >= 0) second[repeat] = { ...second[repeat], targetHint: '再抽 1 張' };
                    second.push(choice('one', '只抽一張', 0.5));
                }
                second.push(choice('cancel', flexible ? '重新選擇' : '重選第一人', -Infinity));
                const next = flexible ? '【陰謀】已選' + a.hero + '，第二張要抽誰？' :
                    '【陰謀】已選' + a.hero + '，請選第二人。';
                const other = yield* this.ask(actor, next, second, { harmfulTarget: true });
                if (other === 'cancel') continue;
                if (other == null) return;
                if (other === 'one' || other === key)
                    return this.stealHandCards(actor, a, '陰謀', other === 'one' ? 1 : 2);
                const b = this.players[Number(other)];
                this.takeRandomHandCard(actor, a);
                this.takeRandomHandCard(actor, b);
                this.noteSkillUse(actor, '陰謀');
                this.event('skill', actor, actor.hero + '發動【陰謀】，從' + a.hero + '和' + b.hero + '手中各抽取一張手牌。',
                    { skill: '陰謀', targets: [a.i, b.i] });
                this.checkVictory();
                return true;
            }
        }

        *stealRandomHand(actor, skillName, { count = 1, mandatory = false, hint = '' } = {}) {
            if (actor.usedRoundSkill === skillName || !actor.alive || !this.handSpace(actor) || this.winner) return;
            const active = this.rulesVersion >= 74 && skillName === '合謀';
            if (active && !this.canCollude(actor)) return;
            const repeatable = active && this.rulesVersion >= 88;
            if (repeatable) count = 1;
            const opts = this.handTheftOptions(actor, count, skillName);
            if (!opts.length) return;
            if (this.rulesVersion >= 99 && skillName === '陰謀' && (this.skillNumbers?.陰謀.cards ?? 2) >= 2 && this.handSpace(actor) >= 2 &&
                (opts.length >= 2 || (this.rulesVersion >= 103 && this.players[opts[0].target].hand.length >= 2)))
                return yield* this.chooseConspiracyTargets(actor, opts);
            if (repeatable) opts.push(choice('cancel', this.collusionLeft(actor) === this.collusionLimit ? '取消發動' : '稍後再抽', 0));
            else if (active) opts.push(choice('cancel', '取消發動', -Infinity));
            else if (!mandatory) {
                let pass = 0.5;
                if (this.rulesVersion >= 94 && skillName === '妙手' && this.hasSkill(actor, '偷天') && this.handSpace(actor) === 1) {
                    // The last slot can hold either a random card or a public
                    // scoring intel. Burning a black does not require a slot.
                    const burn = this.burnableIntel(actor, '黑', '偷天').length ? this.burnTargetScore(actor, actor, '偷天') : 0;
                    pass = Math.max(pass, this.bestIntelTheft(actor, this.roundNo) - Math.max(0, burn));
                }
                opts.push(choice('pass', '不發動', pass));
            }
            const prompt = this.rulesVersion >= 146 && skillName === '妙手' ? '【妙手】選一人，隨機抽一張手牌。' :
                this.theftMinimum(skillName) === 2 ? '【' + skillName + '】選擇手牌至少兩張的其他角色，隨機抽取' + countText(count) + '張手牌。' :
                repeatable ? '【合謀】選一人隨機抽一張手牌，可重複選同一人。本回合剩 ' + this.collusionLeft(actor) + ' 次。' :
                mandatory || active ? '【' + skillName + '】選一名其他存活角色，隨機抽取他的' +
                (count === 2 ? '兩張手牌。' : '一張手牌。') : '是否發動【' + skillName + '】抽取一名其他角色的一張手牌？';
            const ans = mandatory && opts.length === 1 ? opts[0].key :
                yield* this.ask(actor, prompt + hint, opts, { harmfulTarget: true });
            if (!ans || ans === 'pass' || ans === 'cancel') return;
            const victim = this.players[Number(ans)];
            if (!victim || !victim.hand.length) return;
            if (skillName === '合謀') this.revealHero(actor, skillName);
            return this.stealHandCards(actor, victim, skillName, count);
        }

        stealHandCards(actor, victim, skillName, count) {
            if (!this.canTargetWithSkill(actor, victim, skillName)) return false;
            const take = Math.min(count, victim.hand.length - (this.theftMinimum(skillName) - 1), this.handSpace(actor));
            let stolen = 0;
            while (stolen < take) {
                if (!this.takeRandomHandCard(actor, victim)) break;
                stolen++;
            }
            if (!stolen) return;
            this.noteSkillUse(actor, skillName === '速譯' ? '速譯抽牌' : skillName);
            if (this.rulesVersion >= 74 && skillName === '合謀') {
                if (this.rulesVersion >= 88) actor.collusionCount = actor.lastCollusionTurn === this.turnNo ? actor.collusionCount + 1 : 1;
                actor.lastCollusionTurn = this.turnNo;
            }
            const action = skillName === '速譯' ? '以【速譯】抽取了' : '發動【' + skillName + '】，抽取了';
            this.event('skill', actor, actor.hero + action + victim.hero + ' ' + stolen + ' 張手牌', {
                skill: skillName,
                target: victim.i,
                targets: [victim.i]
            });
            this.checkVictory();
            return true;
        }

        sendChoiceEvidence(tr) {
            const sender = this.players[tr.sender], target = this.players[tr.intended];
            const aimed = tr.delivery === '直達' && this.alivePlayers().length > 2;
            // A compulsory send with one card and no choice of address says nothing about the sender.
            if (!sender.hand.length && !aimed) return null;
            if (this.rulesVersion >= 25 && sender.ai) {
                const seen = policy.measure(this, sender, aimed ? [target] : [], model => {
                    const context = policy.handContext(this, model, target, tr.blade ? 'blade' : tr.delivery, sender.hand.length + 1);
                    const rates = policy.handRates(this.policyCounts, context).slice(0, 3);
                    return this.blackSupportWeights(rates, target, context.keys[1] === 'ally', tr.blade ? '亮劍' : tr.delivery);
                });
                return policy.announce(this, seen);
            }
            const rates = this.colorRates[tr.delivery];
            // The public hand count is after paying the send. Downweight choices since the other cards are private.
            const byRole = [];
            // A ring sender chose from a private hand but could not pick its first
            // seat. Temper the color likelihood more than for an aimed direct send.
            const reliability = this.rulesVersion < 8 || tr.delivery === '文本' ? 0.5 : aimed ? 0.65 : 0.55;
            for (const own of this.factions.keys()) {
                const allyRate = (this.roleCounts[this.rulesVersion >= 54 ? this.factions[own] : campRoles[0]] - 1) / (this.players.length - 1);
                const toAlly = tr.sendModel[2 * own], toRival = tr.sendModel[2 * own + 1];
                for (const other of this.factions.keys()) {
                    byRole.push(rates.map((rate, color) => {
                        const neutral = allyRate * toAlly[color] + (1 - allyRate) * toRival[color];
                        // A ring's first seat is set by the table. Only an aimed send gives evidence about the address.
                        const chance = aimed ? ((this.soyTeam || own < 2) && own === other ? toAlly[color] : toRival[color]) : neutral;
                        const baseline = sender.hand.length ? rate : neutral;
                        return Math.log(1 - reliability + reliability * chance / baseline);
                    }));
                }
            }
            return { actor: sender.i, target: aimed ? target.i : sender.i, byRole };
        }

        swapChoiceEvidence(actor, tr) {
            const holder = this.players[tr.holder];
            if (this.rulesVersion >= 25 && actor.ai) {
                const old = this.transitColor(tr, actor.i);
                const seen = policy.measure(this, actor, [holder], model => {
                    const context = policy.handContext(this, model, holder, 'swap', actor.hand.length, old);
                    return policy.handRates(this.policyCounts, context).slice(0, 3);
                });
                if (this.rulesVersion >= 47) seen.collecting = actor.i === holder.i;
                const evidence = policy.announce(this, seen);
                if (this.rulesVersion >= 58 && actor.i === holder.i && this.intelCount(holder, '黑') === 2 &&
                    this.cards[tr.cardId].color === '黑') {
                    // The discarded black is revealed with the swap. Escaping a third black
                    // explains either true color, even if the holder is also at match point.
                    for (const weights of evidence.rows[0].byRole) weights[0] = weights[1] = (weights[0] + weights[1]) / 2;
                }
                return evidence;
            }
            const knewOld = tr.faceUp || !!tr.publicColor || tr.knownTo.includes(actor.i);
            const oldColor = knewOld ? colors.indexOf(this.cards[tr.cardId].color) : null;
            const byRole = [];
            for (const acting of this.factions.keys()) {
                for (const receiving of this.factions.keys()) {
                    const ally = (this.soyTeam || acting < 2) && acting === receiving;
                    const stake = this.rulesVersion >= 54 ? this.winningProgress(holder, this.factions[receiving]) : this.intelCount(holder, campColors[this.factions[receiving]]);
                    const harm = this.blackIntelHarm(this.intelCount(holder, '黑'), stake);
                    const observer = this.rulesVersion >= 82 && acting === 2 ? this.assumedPlayer(actor, soyRole) : actor;
                    const values = !this.soyTeam && acting === 2 ? colors.map(col => this.blockerIntelValue(observer, holder, col)) :
                        [0, 0, !this.soyTeam && receiving === 2 ? 0 : ally ? -harm : harm];
                    if ((this.soyTeam || acting < 2) && receiving < 2) values[receiving] = campProgressValue(ally, stake);
                    if (this.soyTeam && receiving === 2)
                        for (const i of [0, 1]) values[i] = this.soyIntelGain(holder, colors[i]) * (ally ? 1 : -0.25);
                    const before = knewOld ? values[oldColor] : meanValue(this.colorRates[tr.delivery], values);
                    // Even a poor swap is possible. Only score the old color as known if the actor saw it before choosing.
                    const chance = values.map((value, color) => {
                        if (this.rulesVersion >= 13 && acting < 2 && actor.i === holder.i && color < 2) {
                            // The swapper chose the new color. A deliberate cross-color
                            // switch is more telling than replacing an uninspected card.
                            if (!knewOld || oldColor === 1 - color) {
                                const ownColorChance = knewOld ? favoredColorChance : 0.9;
                                return color === acting ? ownColorChance : 1 - ownColorChance;
                            }
                        }
                        return 0.15 + 0.7 / (1 + Math.exp((before + 3 - value) / 9));
                    });
                    byRole.push(chance.map(Math.log));
                }
            }
            const evidence = { actor: actor.i, target: holder.i, byRole };
            if (knewOld) {
                // Removing a known card is public at the swap. The replacement is still face down.
                const removal = byRole.map((logs) => Math.log(meanValue(this.swapColorRates, logs.map(Math.exp))));
                this.addIntelChoiceEvidence(evidence, removal);
                evidence.byRole = byRole.map((logs, pair) => logs.map((log) => log - removal[pair]));
            }
            return evidence;
        }

        addIntelChoiceEvidence({ actor, target }, weights) {
            const key = actor + '/' + target;
            const prior = this.intelChoiceEvidence.get(key);
            if (prior) prior.weights = prior.weights.map((w, i) => w + weights[i]);
            else this.intelChoiceEvidence.set(key, { actor, target, weights });
            this._inferCacheKey = '';
        }

        recordOpposition(actor, target, factor) {
            if (actor === target) return;
            // Compare the pair in each possible deal. Later probes can change
            // either read. A soy seat on either side supplies no camp evidence.
            const key = actor + '/' + target;
            const prior = this.intelChoiceEvidence.get(key)?.opposition || 1;
            const odds = Math.min(16, prior * factor);
            if (odds === prior) return;
            const d = Math.log(odds / prior) / 2;
            this.addIntelChoiceEvidence({ actor, target }, [-d, d, 0, d, -d, 0, 0, 0, 0]);
            this.intelChoiceEvidence.get(key).opposition = odds;
        }

        recordBlackAttack(actor, target) {
            if (actor === target || target.hero === '偽造師') return;
            const lethal = this.intelCount(target, '黑') >= 2;
            // An ally can deliberately feed a black to trigger a receipt skill.
            const skill = this.turnBurnSkill(target);
            const support = skill && this.canUseReceiptSkill(target, skill);
            this.recordOpposition(actor.i, target.i, lethal ? 8 : support ? 1.5 : 6);
            // Keep the targeting history for 愛情 without counting the same
            // attack again in the older human relationship heuristic.
            const hits = this.publicClues[actor.i].blackAttacks ||= {};
            hits[target.i] = (hits[target.i] || 0) + 1.25;
        }

        revealIntelChoice(tr) {
            if (!tr.choiceEvidence) return;
            const color = colors.indexOf(this.cards[tr.cardId].color);
            if (tr.choiceEvidence.policy) policy.apply(this, tr.choiceEvidence, row => row[color]);
            else this.addIntelChoiceEvidence(tr.choiceEvidence, tr.choiceEvidence.byRole.map((row) => row[color]));
            delete tr.choiceEvidence;
        }

        recordDirectedIntel(sender, target, color) {
            if (!this.directedIntel || sender === target || color === '黑' ||
                !this.players.some(p => p.alive && p.i !== sender && p.i !== target)) return;
            if (!this.directedIntel.has(sender)) this.directedIntel.set(sender, new Map());
            const targets = this.directedIntel.get(sender);
            if (!targets.has(target)) targets.set(target, { own: 0, 紅: 0, 藍: 0 });
            targets.get(target)[color]++;
            this.policyRevision++;
        }

        recordRevealedIntel(tr) {
            // A swap exposes the original send. Later decisions concern a different physical card.
            this.revealIntelChoice(tr);
            if (this.rulesVersion >= 91) {
                const color = this.cards[tr.cardId].color;
                // Taking a black away can be a rescue. Never infer hostility
                // from the color while the card is still hidden.
                if (color !== '黑') {
                    for (const { actor, target, intercept } of tr.denials || []) {
                        this.recordOpposition(actor, target, 1.5);
                        if (intercept) this.publicClues[actor].interceptedTrue = true;
                    }
                } else if (tr.interceptOnly && !tr.blade && tr.swappedBy == null) {
                    this.recordBlackAttack(this.players[tr.sender], this.players[tr.directTarget]);
                }
                delete tr.denials;
            }
            if (tr.policyReadings) {
                const color = colors.indexOf(this.cards[tr.cardId].color);
                for (const seen of tr.policyReadings) policy.apply(this, seen, row => row[color]);
                delete tr.policyReadings;
            }
            if (tr.blade && tr.swappedBy == null) {
                this.publicClues[tr.sender].confirmed = campRoles[colors.indexOf(this.cards[tr.cardId].color)];
                this._inferCacheKey = '';
            }
            if (this.rulesVersion >= 47 && tr.interceptOnly && !tr.blade && tr.swappedBy == null)
                this.recordDirectedIntel(tr.sender, tr.directTarget, this.cards[tr.cardId].color);
            if (this.rulesVersion >= 3 && !tr.faceUp && !tr.publicColor && tr.swappedBy == null) {
                this.shownSends[tr.sender].push({
                    target: tr.intended, locked: tr.lockedAtSend,
                    delivery: tr.delivery, color: colors.indexOf(this.cards[tr.cardId].color),
                    ...(tr.winOrDieReturn ? { winOrDieReturn: true } : {})
                });
            }
            for (const { seat, evidence } of tr.receiptClues || []) {
                for (const role of this.factions) this.publicClues[seat].roleEvidence[role] += evidence[role];
            }
        }

        *receiveIntel(recipient, cardId, sender = null, { dealtRandomly = false, randomTarget = dealtRandomly } = {}) {
            if (!recipient.alive || this.winner) return;
            const prevPhase = this.phase;
            const trSnap = this.transit;
            this.phase = '結算';
            // Close the contest before offering the skill. Do not interrupt the
            // reveal, sniper response or victory check once the intel is placed.
            if (this.rulesVersion >= 74 && sender && trSnap?.cardId === cardId)
                yield* this.offerCollusion(sender, '繼續收件結算');
            this.transit = null;
            const c = this.cards[cardId];
            if (this.rulesVersion >= 8 && trSnap?.cardId === cardId && trSnap.delivery === '密電' && trSnap.swappedBy == null && c.color === '黑') {
                this.blackCipherReceipts.total++;
                if (recipient.i === trSnap.sender) this.blackCipherReceipts.returned++;
            }
            if (trSnap?.cardId === cardId) this.recordRevealedIntel(trSnap);
            if ((this.rulesVersion < 7 || (!trSnap && !randomTarget)) &&
                sender && sender.i !== recipient.i && !trSnap?.intercepted && trSnap?.swappedBy == null) {
                const locked = this.lockedSeats.has(recipient.i);
                if (c.color === '黑') {
                    if (this.rulesVersion >= 91) this.recordBlackAttack(sender, recipient);
                    else if (!trSnap || locked || trSnap.delivery === '直達') this.publicClues[sender.i].hostile[recipient.i] += 1.25;
                } else if (locked || trSnap?.delivery === '直達') {
                    this.publicClues[sender.i].sentColorTo[recipient.i][c.color] += locked ? 1 : 0.3;
                }
            }

            recipient.intel.push(cardId);
            const resolved = trSnap?.cardId === cardId ? trSnap : null;
            // Random assignments provide no targeting evidence, even when receipt skills apply.
            const sentIntel = !!resolved || (this.rulesVersion >= 14 && dealtRandomly);
            const fromAnotherPlayer = sender && sender.i !== recipient.i;
            const fromOtherSend = fromAnotherPlayer && (this.rulesVersion < 12 || sentIntel);
            const noCounter = c.color === '黑' && this.hasSkill(recipient, '英雄本色') && !this.answersBlack(recipient, sender, dealtRandomly);
            const text = this.rulesVersion >= 7 ? recipient.hero + (c.sniperOnly ? '面前追加一張普通黑情報' :
                '收下' + (c.advanced ? c.name : intelNature(c.color) + '【' + c.name + '】')) + '。' +
                intelCountChange(recipient.hero, this.receiptCount(recipient, c.color, null, true, cardId)) + '。' +
                (noCounter ? (dealtRandomly && D.zhenweiBlocksCounter(this.rulesVersion) ? '【真偽莫辨】分到的黑情報不能用【英雄本色】反擊。' :
                    '這是自己傳出的黑情報，【英雄本色】不發動。') : '') : recipient.hero +
                    '獲得了' +
                    (sender && sender !== recipient ? sender.hero + '傳出的' : '') +
                    '【' +
                    colorLabel(c.color) +
                    ' · ' +
                    c.name +
                    '】';
            this.event('intel', recipient, text, { card: cardId, color: c.color, from: sender?.i ?? null,
                ...(this.rulesVersion >= 7 && resolved ? { delivery: resolved.delivery,
                    previousHolder: resolved.previousHolder, previousColor: resolved.previousColor } : {}) });

            // A receipt that started at three black cannot also earn an automatic burn after a rescue.
            const blackCount = this.intelCount(recipient, '黑');
            let protectedBurn = false;
            const skipReactions = !this.allowsBlackReactions(c.protectedIntel);
            if (skipReactions) {
                // A protected placement permits only a response to the new card.
                if (c.sniperCost) protectedBurn = yield* this.offerProtectedSniper(recipient, c);
            } else if (this.rulesVersion >= 42) yield* this.offerReceiptSniper(recipient, c);

            // 狙擊 can save a third-black recipient. 擊殺 allows this intervention
            // and normal death skills, but no further response to the receipt itself.
            const lethal = this.intelCount(recipient, '黑') >= 3;
            if (c.sniperOnly) {
                if (lethal) yield* this.handleDeath(recipient, sender);
                else if (!this.checkVictory()) this.excludeCompletedGoals(recipient);
                this.phase = prevPhase;
                return;
            }
            if (!lethal && c.color === '黑' && this.unyieldingDrawCount && this.hasSkill(recipient, '不屈'))
                yield* this.drawForSkill(recipient, '不屈', this.unyieldingDrawCount);
            if (skipReactions) {
                if (!protectedBurn) {
                    if (lethal) yield* this.handleDeath(recipient, sender, { protectedIntel: true });
                    else if (!this.checkVictory() && recipient.hero === '偽造師') this.excludeCompletedGoals(recipient);
                }
                this.phase = prevPhase;
                return;
            }
            if (this.rulesVersion >= 94 && this.rulesVersion < 116 && dealtRandomly) {
                if (lethal) yield* this.handleDeath(recipient, sender, { skipSkills: true });
                else if (!this.checkVictory()) this.excludeCompletedGoals(recipient);
                this.phase = prevPhase;
                return;
            }
            if (this.rulesVersion < 43 && this.intelCount(recipient, '黑') >= 3) {
                if (this.rulesVersion >= 8) this.event('dying', recipient, recipient.hero + '累積 3 張黑情報，進入瀕死求援');
                for (const savior of this.orderFrom(recipient.i, 1)) {
                    if (
                        recipient.female &&
                        this.hasSkill(savior, '救美') &&
                        !savior.usedOnce.救美 && this.burnableIntel(recipient, '黑').length >= 2
                    ) {
                        const pAlly = this.allyProb(savior, recipient);
                        const score = pAlly >= 0.45 ? 16 * pAlly : -10;
                        const ans = yield* this.ask(
                            savior,
                            recipient.hero + '集滿 3 張黑情報瀕臨陣亡，是否發動限定技【救美】燒毀其 2 張黑情報？',
                            [choice('yes', '發動【救美】救援' + recipient.hero, score), choice('pass', '不救援', 0)]
                        );
                        if (ans === 'yes') {
                            savior.usedOnce.救美 = true;
                            if (savior.i !== recipient.i) this.publicClues[savior.i].helpful[recipient.i] += 2.0;
                            const blacks = this.burnableIntel(recipient, '黑').slice(0, 2);
                            for (const bid of blacks) this.removeIntelCard(recipient, bid, true);
                            this.event(
                                'skill',
                                savior,
                                savior.hero + '發動【救美】，燒毀了' + recipient.hero + '面前 2 張黑情報！',
                                { skill: '救美', target: recipient.i, targets: [recipient.i] }
                            );
                            break;
                        }
                    }
                }
                if (this.rulesVersion >= 8 && this.intelCount(recipient, '黑') >= 3) yield* this.askBurnRescue(recipient, cardId);
            }

            const receivedBlackSend = this.rulesVersion >= 12 && c.color === '黑' && sentIntel &&
                (this.rulesVersion >= 13 || fromAnotherPlayer);
            const heroicBlack = (this.rulesVersion >= 20 ? c.color === '黑' : receivedBlackSend) && this.canUseReceiptSkill(recipient, '英雄本色') &&
                !noCounter;
            if (heroicBlack && this.rulesVersion < 17) {
                this.event('skill', recipient, recipient.hero + '發動【英雄本色】', { skill: '英雄本色' });
                yield* this.drawCards(recipient, 1);
            }
            if (this.intelCount(recipient, '黑') >= 3) {
                // 陽謀 can still take a card on a lethal receipt, before the victim discards their hand.
                if (this.rulesVersion >= 26 && c.color === '黑' && this.canUseReceiptSkill(recipient, '陽謀'))
                    yield* this.stealRandomHand(recipient, '陽謀');
                yield* this.handleDeath(recipient, sender, { receivedBlack: c.color === '黑', receivedBlackSend, heroicBlack });
                this.phase = prevPhase;
                return;
            }

            if (this.checkVictory()) return;
            if (this.specialScoringColor(recipient, c.color)) this.excludeCompletedGoals(recipient);
            else if (this.rulesVersion >= 7 && c.color !== '黑' && this.intelCount(recipient, c.color) === 3 &&
                (this.rulesVersion < 13 || !this.pendingDeathSkills)) {
                // Everyone saw the third intel and play continued. This deduction survives a later burn.
                this.publicClues[recipient.i].excluded.add(campRoles[colors.indexOf(c.color)]);
                this._inferCacheKey = '';
                if (this.rulesVersion >= 13) this.recordSeatReports(this.sequence);
            }

            // Post-receive triggers when c.color === '黑'
            if (c.color === '黑') {
                let activatedSkill;
                const burnHint = blackCount >= 3 || this.rulesVersion < 26 || this.rulesVersion >= 49 || !recipient.intel.includes(cardId) ? '' :
                    recipient.usedRoundBurn ? '本輪自動燒毀已用，這張黑情報會留在你面前。' : D.blackReceiptBurnHint;
                const heroDraw = this.heroDrawCount;
                if (this.rulesVersion >= 88 && this.canUseReceiptSkill(recipient, '英雄')) {
                    yield* this.grantDraw(recipient, '英雄');
                } else if (this.canUseReceiptSkill(recipient, '英雄') && (this.rulesVersion < 5 || this.drawableCount(recipient, heroDraw))) {
                    const gain = this.rulesVersion >= 5 ? '摸 ' + this.drawableCount(recipient, heroDraw) + ' 張牌' : '摸兩張牌';
                    const ans = yield* this.ask(recipient, '獲得黑情報，是否發動【英雄】' + gain + '？' + burnHint, [
                        choice('yes', '發動【英雄】（' + gain + '）', 9),
                        choice('pass', '略過', 0)
                    ]);
                    if (ans === 'yes') {
                        this.event('skill', recipient, recipient.hero + '發動【英雄】' + (this.rulesVersion < 5 ? '摸了 2 張牌' : ''), { skill: '英雄' });
                        yield* this.drawCards(recipient, heroDraw);
                        activatedSkill = '英雄';
                    }
                }
                if (heroicBlack) {
                    const placed = yield* this.placeBlackIntel(recipient, '英雄本色', burnHint);
                    if (placed) activatedSkill = '英雄本色';
                }
                if (this.rulesVersion < 12 && fromOtherSend && this.canUseReceiptSkill(recipient, '英雄本色')) {
                    const prompt = this.rulesVersion >= 7 ? '【英雄本色】可補摸 ' + this.drawableCount(recipient, 1) +
                        ' 張牌，再選擇是否把一張黑色手牌放進另一人的情報區。' : '獲得他人傳出的黑情報，是否發動【英雄本色】？';
                    const ans = yield* this.ask(recipient, prompt, [
                        choice('yes', '發動【英雄本色】', 8),
                        choice('pass', '略過', 0)
                    ]);
                    if (ans === 'yes') {
                        this.event('skill', recipient, recipient.hero + '發動【英雄本色】', { skill: '英雄本色' });
                        yield* this.drawCards(recipient, 1);
                        const blackHand = recipient.hand.filter((id) => this.cards[id].color === '黑');
                        const others = this.alivePlayers().filter((q) => q.i !== recipient.i);
                        if (blackHand.length && others.length) {
                            const opts = [];
                            for (const bid of blackHand) {
                                const keepPen = this.handKeepValue(recipient, bid, true) * 0.4;
                                for (const q of others) {
                                    const s = this.attackTargetScore(recipient, q, { lethalBonus: true }) - keepPen;
                                    opts.push(
                                        choice(
                                            bid + ':' + q.i,
                                            '置入' + q.hero + '情報區 · ' + this.cardSummary(bid),
                                            s,
                                            { card: bid, target: q.i, ...(this.rulesVersion >= 7 ? { placeAt: q.i } : {}) }
                                        )
                                    );
                                }
                            }
                            opts.push(choice('pass', '不置入黑情報', 1.5));
                            const pick = yield* this.ask(
                                recipient,
                                '【英雄本色】可將一張黑色手牌置入一名其他角色的情報區',
                                opts
                            );
                            if (pick && pick !== 'pass') {
                                const [bidStr, tiStr] = pick.split(':');
                                const bid = Number(bidStr),
                                    q = this.players[Number(tiStr)];
                                const hIdx = recipient.hand.indexOf(bid);
                                if (hIdx >= 0 && q?.alive) {
                                    recipient.hand.splice(hIdx, 1);
                                    this.event(
                                        'skill',
                                        recipient,
                                        recipient.hero + '以【英雄本色】將黑情報置於' + q.hero + '面前',
                                        { skill: '英雄本色', target: q.i, targets: [q.i], card: bid, ...(this.rulesVersion >= 7 ? { placing: true } : {}) }
                                    );
                                    yield* this.receiveIntel(q, bid, recipient);
                                    if (this.winner) return;
                                }
                            }
                        }
                    }
                }
                if ((this.rulesVersion >= 16 || fromAnotherPlayer) && this.canUseReceiptSkill(recipient, '陽謀')) {
                    const stolen = yield* this.stealRandomHand(recipient, '陽謀', { hint: burnHint });
                    if (stolen) activatedSkill = '陽謀';
                }
                if (this.rulesVersion < 49 && activatedSkill && blackCount < 3 && recipient.alive) {
                    const burned = this.canAutoBurnReceipt(recipient) && this.removeIntelCard(recipient, cardId);
                    if (burned && this.rulesVersion >= 28) recipient.usedRoundBurn = activatedSkill;
                    if (this.rulesVersion >= 29 && !this.winner && (burned || recipient.intel.includes(cardId))) {
                        const result = burned ? '自動燒毀剛收到的' : '本輪已用過自動燒毀，保留';
                        this.event('receiptResult', recipient, recipient.hero + '【' + activatedSkill + '】' + result +
                            '【' + c.name + '】，現有 ' + this.intelCount(recipient, '黑') + ' 張黑情報。', { card: cardId, burned });
                    } else if (burned) {
                        this.recordSeatReports(this.sequence);
                    }
                }
                if (fromAnotherPlayer && sender.alive && !this.winner) {
                    if (this.rulesVersion < 26 && this.hasSkill(sender, '陰謀') && (this.rulesVersion < 16 || fromOtherSend)) {
                        yield* this.stealRandomHand(sender, '陰謀');
                    }
                    if (this.rulesVersion < 16 && fromOtherSend && this.hasSkill(sender, '偷天') && recipient.alive) yield* this.stealTrueIntel(sender, recipient);
                    if (fromOtherSend && this.hasSkill(sender, '連擊') && recipient.alive) {
                        const blackHand = sender.hand.filter((id) => this.cards[id].color === '黑');
                        if (blackHand.length) {
                            const targetVal = this.attackTargetScore(sender, recipient, { lethalBonus: true });
                            const opts = blackHand.map((bid) =>
                                choice(
                                    'lianji/' + bid,
                                    this.rulesVersion >= 7 ? '【連擊】將手中的【' + this.cards[bid].name + '】放進' + recipient.hero + '的情報區' :
                                        '發動【連擊】追置 · ' + this.cardSummary(bid),
                                    targetVal + 2.5 - this.handKeepValue(sender, bid, true) * 0.4,
                                    { card: bid, ...(this.rulesVersion >= 7 ? { placeAt: recipient.i } : {}) }
                                )
                            );
                            opts.push(choice('pass', '不發動【連擊】', 1.0));
                            const pick = yield* this.ask(
                                sender,
                                '是否發動【連擊】，在' + recipient.hero + '面前再置入一張黑情報？',
                                opts
                            );
                            if (pick && pick.startsWith('lianji/')) {
                                const bid = Number(pick.split('/')[1]);
                                const hIdx = sender.hand.indexOf(bid);
                                if (hIdx >= 0) {
                                    sender.hand.splice(hIdx, 1);
                                    this.event(
                                        'skill',
                                        sender,
                                        sender.hero + '發動【連擊】，在' + recipient.hero + '面前追加 1 張黑情報！',
                                        { skill: '連擊', target: recipient.i, targets: [recipient.i], card: bid, ...(this.rulesVersion >= 7 ? { placing: true } : {}) }
                                    );
                                    yield* this.receiveIntel(recipient, bid, sender);
                                    if (this.winner) return;
                                }
                            }
                        }
                    }
                }
                // Finish the original receipt (including any counter) before
                // offering a separate black to each surviving killer in order.
                if (this.rulesVersion >= 116 && recipient.alive && !this.winner) yield* this.offerKill(recipient);
            }
            this.phase = prevPhase;
        }

        // What the BOT gives up by spending a limited use now. The last ones cost most,
        // and nothing is worth saving for a disguise that ends next round or a game about to be scored.
        limitedUseReserve(p, skill, value) {
            const left = this.skillUsesLeft(p, skill);
            return left === Infinity || p.originalHero === '千面人' ? 0 : value * 2 / (1 + left) * (1 - this.endgameWeight(p));
        }

        killFollowUpScore(actor, recipient) {
            if (actor === recipient) return -1;
            if (this.rulesVersion >= 119 && actor.ai && actor.role !== soyRole) {
                const odds = this.roleProbs(actor)[recipient.i];
                const opponent = this.blackOpponentChance(actor.role, odds) + odds[soyRole];
                if (opponent < 0.8 - 1e-12) return -1;
                // This free follow-up cannot trigger another receipt skill. Use
                // the same opponent estimate for the choice as for the gate.
                // 偽造師 scores black as true intel, so keep its special valuation.
                if (this.rulesVersion >= 142 && recipient.hero !== '偽造師') return opponent;
            }
            return this.blackReceiptValue(actor, recipient, actor, undefined, false, { sniperOnly: true });
        }

        *offerKill(recipient) {
            for (const actor of this.orderFrom(recipient.i)) {
                if (this.winner || !recipient.alive) return;
                if (!this.hasSkill(actor, '擊殺') || !this.canTargetWithSkill(actor, recipient, '擊殺')) continue;
                const id = D.killMarkers[recipient.i].find(card => !recipient.intel.includes(card));
                if (id == null) return;
                const score = this.killFollowUpScore(actor, recipient);
                const who = actor === recipient ? '你' : recipient.hero;
                const usesLeft = this.skillUsesLeft(actor, '擊殺');
                const key = yield* this.ask(actor, '【擊殺】' + who + '剛收到黑情報。要再追加一張普通黑情報嗎？' +
                    (usesLeft === Infinity ? '' : '本局剩 ' + usesLeft + ' 次。'), [
                    choice('skill/擊殺', '追加一張黑情報', score, { skill: '擊殺', placeAt: recipient.i, placedCard: id }),
                    // A third black, or stopping someone about to win, is what the use is for.
                    choice('pass', '略過', this.intelCount(recipient, '黑') === 2 ? 0.2 :
                        Math.max(0.2, this.limitedUseReserve(actor, '擊殺', 30) * (1 - this.rivalFinishChance(actor, recipient))))
                ]);
                if (key === 'skill/擊殺') yield* this.resolveBlackPlacement(actor, '擊殺', recipient, id);
            }
        }

        *useKill(actor) {
            if (this.rulesVersion >= 116 || !this.canUseLimited(actor, '擊殺')) return;
            const openingBot = actor.ai && this.roundNo === 1;
            const targets = this.skillTargets(actor, '擊殺').filter(q => !openingBot || (q.ai && q !== actor));
            if (!targets.length) return;
            // Removing a seat has the opposite value of rescuing it, regardless of its black count.
            const opts = targets.map(q => choice(q.i, q.hero, -this.sniperRescueValue(actor, q),
                { target: q.i, targetHint: '直接陣亡' }));
            opts.push(choice('pass', '保留【擊殺】', this.limitedSkillReserve(actor, '擊殺')));
            const key = yield* this.ask(actor, '【擊殺】每局限一次。指定一名存活角色' + (openingBot ? '' : '（可選自己）') +
                '直接陣亡，陣亡技能照常結算。', opts, { harmfulTarget: true });
            if (key == null || key === 'pass') return;
            const target = this.players[Number(key)];
            actor.usedOnce.擊殺 = true;
            this.recordOpposition(actor.i, target.i, 8);
            this.event('skill', actor, actor.hero + '對' + (target === actor ? '自己' : target.hero) + '發動【擊殺】。',
                { skill: '擊殺', target: target.i, targets: [target.i] });
            const phase = this.phase;
            this.phase = '結算';
            yield* this.handleDeath(target, actor, { directKill: true });
            this.phase = phase;
            return true;
        }

        *playRoseFromHand(actor) {
            const black = actor.hand.filter(id => this.cards[id].color === '黑');
            if (!black.length) return;
            // Each eligible card has the same effect. Preview that effect before a card leaves the hand.
            const face = this.cards[black[0]].roseId;
            const targets = this.skillTargets(actor, '血染玫瑰').map(q => choice(q.i, q.hero, this.blackPlacementScore(actor, q, true),
                { target: q.i, receiptCount: this.receiptCount(q, '黑', actor.i, false, face) }));
            const directTargets = targets.map(o => o.target);
            const receiptCounts = Object.fromEntries(targets.map(o => [o.target, o.receiptCount]));
            const best = Math.max(...targets.map(o => o.score));
            const cards = black.map(id => choice(id, this.cardSummary(id), best - 0.4 * this.handKeepValue(actor, id, true),
                { card: id, skill: '血染玫瑰', directTargets, receiptCounts }));
            cards.push(choice('pass', '略過【血染玫瑰】', best <= 0 ? 1 : 0));
            targets.push(choice('cancel', '重選手牌', -Infinity));
            const draw = this.rulesVersion === 98 ? '，再摸一張牌' : '';
            const restriction = actor.role === soyRole && this.restrictsIndependentSkill('血染玫瑰') ?
                '只能選自己或已確認的另一名打醬油。' : '';
            while (true) {
                const pick = yield* this.ask(actor, '【血染玫瑰】選一張黑色手牌，轉為' + D.advancedBlack +
                    '交給一人' + draw + '。每回合限一次。' + restriction, cards);
                if (pick == null || pick === 'pass') return;
                const key = yield* this.ask(actor, '【血染玫瑰】將' + this.cardSummary(Number(pick)) + '轉為' + D.advancedBlack +
                    '，選一名存活角色（可選自己）。' + restriction, targets, { blackAttack: true, harmfulTarget: q => q.hero !== '偽造師' });
                if (key === 'cancel') continue;
                if (key == null) return;
                const card = Number(pick);
                actor.hand.splice(actor.hand.indexOf(card), 1);
                return yield* this.resolveBlackPlacement(actor, '血染玫瑰', this.players[Number(key)], this.cards[card].roseId);
            }
        }

        *placeBlackIntel(actor, skill, hint = '') {
            if (this.winner || actor.usedRoundSkill === skill) return;
            const kill = skill === '擊殺';
            const rose = skill === '血染玫瑰';
            if (this.rulesVersion >= 98 && kill) return yield* this.useKill(actor);
            if (rose) {
                if (actor.usedTurn.血染玫瑰) return;
                if (this.rulesVersion < 98 && !actor.roseUsesLeft) return;
                if (this.skillVersion === 123 && !(actor.roseEnergy >= D.roseEnergyCost)) return;
                if (this.rulesVersion >= 98 && (this.turn !== actor.i || !this.hasSkill(actor, skill))) return;
                if (D.roseUsesHand(this.rulesVersion)) return yield* this.playRoseFromHand(actor);
            }
            const markers = rose ? D.roseMarkers : kill ? D.killMarkers : D.blackMarkers;
            const openingBotKill = this.rulesVersion >= 30 && kill && actor.ai && this.roundNo === 1;
            const blind = openingBotKill && this.rulesVersion < 39;
            let target;
            if (blind) {
                const bots = this.alivePlayers().filter(p => p.ai && p !== actor);
                if (!bots.length) return;
                target = bots[Math.floor(this.random() * bots.length)];
            } else {
                const targets = this.skillTargets(actor, skill).filter(q =>
                    openingBotKill ? q.ai && q !== actor : rose ? this.canPlaceRose(q) : kill || q !== actor);
                if (!targets.length) return;
                const limitedRose = rose && (this.skillVersion < 98 || this.skillVersion >= 124);
                const reserve = this.rulesVersion >= 69 && limitedRose ? this.limitedSkillReserve(actor, skill) : 0;
                // The bonus only adds a card if it leaves room for the two normal draws.
                const drawValue = this.rulesVersion >= 72 && this.rulesVersion < 98 && limitedRose && this.handSpace(actor) > 2 ? 3 : 0;
                const opts = targets.map(q => {
                    let score = this.blackPlacementScore(actor, q, kill || rose) - reserve + drawValue;
                    if (this.rulesVersion >= 70 && limitedRose && q.hero !== '偽造師' && this.intelCount(q, '黑') < 2) {
                        // An isolated mark takes two further hits. A self-burner
                        // may clear it before the next placement, especially with a pending burn.
                        const isolated = !this.intelCount(q, '黑');
                        const removal = this.skillVersion < 124 && this.turnBurnSkill(q) ? (q.roseBurnPending ? 1 : 0.5) : 0;
                        const urgency = this.rivalFinishChance(actor, q);
                        score -= reserve * ((isolated ? 0.5 : 0) * (1 - urgency) + removal);
                    }
                    if (this.rulesVersion >= 95 && kill && score > 0 && q.hero !== '偽造師' && this.intelCount(q, '黑') < 2 &&
                        this.turnBurnSkill(q)) {
                        // A self-burner now clears one advanced black on every second draw.
                        score *= q.roseBurnPending ? 0.25 : 0.6;
                    }
                    return choice(q.i, q.hero, score, { target: q.i, receiptCount: this.receiptCount(q, '黑', actor.i, false, markers[q.i][0]) });
                });
                // A second black is a concrete reason for 小馬哥 to use his available burn even on a quiet board.
                const needsBurn = !kill && !rose && actor.alive && this.intelCount(actor, '黑') === 2 && this.canAutoBurnReceipt(actor);
                const hold = this.rulesVersion >= 34 && !needsBurn && opts.every(o => o.score <= 0);
                // A counter that will not come back is kept for a kill, unless its owner is unlikely to see another black.
                const saved = this.skillNumbers && !kill && !rose && actor.alive ?
                    this.limitedUseReserve(actor, skill, 26) * (this.intelCount(actor, '黑') >= 2 ? 0.4 : 1) : 0;
                opts.push(choice('pass', '不置入黑情報', Math.max(hold ? 1 : 0, saved)));
                const energyCost = this.skillVersion >= 124 ? (this.skillNumbers.血染玫瑰.third === false ? '不能放第三張黑情報。' : '') +
                    '本局剩 ' + this.skillUsesLeft(actor, '血染玫瑰') + ' 次。' :
                    this.skillVersion >= 123 ? '消耗 ' + D.roseEnergyCost + ' 點能量，目前 ' + actor.roseEnergy + ' 點。' : '';
                const prompt = rose && this.rulesVersion >= 113 && actor.role === soyRole ?
                    '【血染玫瑰】只能選自己或已確認的另一名打醬油，新增一張' + D.advancedBlack + '。' + energyCost :
                    rose && this.skillVersion >= 123 ? '【血染玫瑰】選一人（可選自己），新增一張' + D.advancedBlack + '。' + energyCost :
                    rose && this.rulesVersion >= 99 ? '【血染玫瑰】選一人（可選自己），新增一張' + D.advancedBlack +
                    '。每回合限一次，不消耗手牌，也不額外摸牌。' :
                    rose && this.rulesVersion >= 95 ? '【血染玫瑰】選一人（可選自己），新增一張' + D.advancedBlack +
                    '，再摸一張牌。本局剩 ' + actor.roseUsesLeft + ' 次。' :
                    rose ? '【血染玫瑰】選一名存活角色（可選自己），直接置入一張玫瑰黑情報' +
                    (this.rulesVersion >= 72 ? '，再摸一張牌' : '') + '（本局剩 ' + actor.roseUsesLeft + ' 次）。' :
                    kill && this.rulesVersion >= 95 ? '【擊殺】選一人' + (openingBotKill ? '' : '（可選自己）') + '，新增一張' + D.advancedBlack + '。' :
                    kill && this.rulesVersion >= 89 ? '【擊殺】選一人，在其情報區新增一張黑情報' + (openingBotKill ? '。' : '（可選自己）。') :
                    kill && this.rulesVersion >= 31 ? '【擊殺】選一名存活角色' + (openingBotKill ? '' : '（可選自己）') + '，置入一張只有【愛情】能燒毀的黑情報。' :
                    kill && this.rulesVersion >= 27 ? '【擊殺】選一名存活角色（可選自己），置入一張無法移除的黑情報。' :
                    kill ? '【擊殺】可將一張黑情報直接放入一名存活角色的情報區（可選自己）。' :
                    this.rulesVersion >= 95 && this.heroicDrawCount && actor.alive ? '【英雄本色】在他人情報區新增一張黑情報，再摸兩張牌。' :
                    this.rulesVersion >= 88 ? '【英雄本色】' + (actor.alive ? '' : '陣亡時仍可發動。') + '在他人情報區新增一張黑情報。' :
                    this.rulesVersion >= 20 && !actor.alive ? '你已陣亡，仍可發動【英雄本色】。選擇一名存活角色，在其面前放一張黑情報。' :
                    this.rulesVersion >= 83 ? '【英雄本色】選另一名存活角色放一張黑情報，再摸一張牌。放黑不消耗手牌。' :
                    this.rulesVersion >= 63 ? '【英雄本色】選一人放一張黑情報，再摸三張牌。' :
                    this.rulesVersion >= 61 ? '【英雄本色】選一人放一張黑情報，再摸兩張牌。' :
                    this.rulesVersion >= 59 ? '【英雄本色】可在另一名存活角色面前放一張黑情報，並摸一張牌。' :
                    '【英雄本色】可直接將一張黑情報置入一名其他存活角色的情報區。';
                const key = yield* this.ask(actor, prompt + hint, opts, {
                    onDeath: !actor.alive, blackAttack: true, harmfulTarget: q => q.hero !== '偽造師'
                });
                if (!key || key === 'pass') return;
                target = this.players[Number(key)];
            }
            const id = markers[target.i].find((cid) => !target.intel.includes(cid));
            return yield* this.resolveBlackPlacement(actor, skill, target, id, blind);
        }

        *resolveBlackPlacement(actor, skill, target, id, blind = false) {
            if (!this.canTargetWithSkill(actor, target, skill)) return false;
            const rose = skill === '血染玫瑰';
            if (rose) {
                if (this.rulesVersion < 98) actor.roseUsesLeft--;
                if (this.skillVersion === 123) actor.roseEnergy -= D.roseEnergyCost;
                actor.usedTurn.血染玫瑰 = true;
                this.revealHero(actor, skill);
            }
            this.noteSkillUse(actor, skill);
            const usesLeft = this.skillUsesLeft(actor, skill);
            this.event('skill', actor, actor.hero + '以【' + skill + '】將' + (this.cards[id].advanced ? D.advancedBlack : '黑情報') +
                '置於' + target.hero + '面前' + (rose && this.rulesVersion < 98 ? '（本局剩 ' + actor.roseUsesLeft + ' 次）' :
                    usesLeft !== Infinity ? '（本局剩 ' + usesLeft + ' 次）' :
                    rose && this.skillVersion === 123 ? '（能量剩 ' + actor.roseEnergy + ' 點）' : ''),
                { skill, target: target.i, targets: [target.i], card: id, placing: true });
            if (this.heroicDrawCount && skill === '英雄本色' && actor.alive) yield* this.drawCards(actor, this.heroicDrawCount);
            if (rose && this.rulesVersion >= 72 && this.rulesVersion <= 98) yield* this.drawCards(actor, 1);
            yield* this.receiveIntel(target, id, actor, { randomTarget: blind });
            return true;
        }

        trueIntelRemovalValue(actor, owner, color, inspectedColor) {
            const swing = this.roundScoreChange(actor, owner, color, -1);
            if (owner.alive && this.specialScoringColor(owner, color)) {
                const odds = this.roleProbs(actor)[owner.i];
                const incoming = inspectedColor === undefined && this.transit ? this.transitColor(this.transit, actor.i) : inspectedColor;
                return campRoles.reduce((value, role) => {
                    if (!this.advancesFaction(owner, role, color)) return value;
                    const near = this.winningProgress(owner, role) === this.victoryThreshold(owner) - 1;
                    const urgent = near && this.transit?.holder === owner.i && incoming && this.advancesFaction(owner, role, incoming);
                    return value + (actor.role === role ? -1 : 1) * odds[role] * (urgent ? 100 : near ? 36 : 5);
                }, swing);
            }
            const count = this.intelCount(owner, color);
            if (!owner.alive || count < 1) return 0;
            const role = campRoles[colors.indexOf(color)];
            const odds = this.roleProbs(actor)[owner.i];
            // Removing either true color from a possible teammate can set their personal goal back.
            const soyCost = this.soyTeam && actor.role === soyRole && count <= soyColorGoal ? odds[soyRole] * (count === 2 ? 36 : 5) : 0;
            if (count > 2) return swing - soyCost;
            const chance = odds[role];
            const tr = this.transit;
            const imminent = count === 2 && tr?.holder === owner.i &&
                (inspectedColor === undefined ? this.transitColor(tr, actor.i) : inspectedColor) === color;
            const setback = imminent ? 100 : count === 2 ? 36 : 5;
            return (actor.role === role ? -1 : 1) * chance * (setback + this.loveThreat(actor, owner, role)) - soyCost + swing;
        }

        tableIntelHandValue(actor, dest) {
            const self = dest.i === actor.i;
            if ((!self || this.rulesVersion < 51) && this.likelyIndependent(actor, dest)) return -Infinity;
            // 偷天 precedes the normal two-card draw. Only the remaining room buys an extra card.
            const room = this.handSpace(dest) - (self ? this.drawableCount(actor, 2) : 0);
            const gain = this.rulesVersion >= 118 ? 5 * this.handGain(dest, 1) : Math.min(5, room);
            if (self) return gain;
            const odds = this.roleProbs(actor)[dest.i];
            if (this.isBlocker(actor)) return -gain * (1 - odds.打醬油);
            const rival = campRoles.find((role) => role !== actor.role);
            return gain * (this.rulesVersion >= 54 ? 2 * odds[actor.role] - 1 : odds[actor.role] - odds[rival]);
        }

        tableIntelTheftValue(actor, owner, color) {
            const removal = this.trueIntelRemovalValue(actor, owner, color);
            if (this.rulesVersion >= 131 && actor.role !== soyRole && owner.alive) {
                // Keep the full setback for breaking an opposing pair. Between
                // off-color cards, take our color back from the other side first.
                const rival = this.blackOpponentChance(actor.role, this.roleProbs(actor)[owner.i]);
                return removal + (color === this.ownColor(actor) ? 4 * rival : 0) - 4 * this.allyProb(actor, owner);
            }
            if (this.rulesVersion >= 51 && this.rulesVersion < 88 && this.handSpace(actor) > 1 && owner.hand.length)
                return removal + this.handTheftTargetValue(actor, owner);
            return removal;
        }

        bestIntelTheft(actor, round) {
            let best = 0;
            for (const q of this.skillTargets(actor, '偷天')) {
                if (this.likelyIndependent(actor, q)) continue;
                for (const id of this.transferableTrueIntel(q, actor, round))
                    best = Math.max(best, this.tableIntelTheftValue(actor, q, this.cards[id].color));
            }
            return best;
        }

        *takeTableIntel(actor) {
            const forSelf = this.rulesVersion >= 51;
            const blacks = this.rulesVersion >= 88 ? this.burnableIntel(actor, '黑', '偷天') : [];
            const receivers = (forSelf ? [actor] : this.alivePlayers()).filter((p) => this.handSpace(p) > 0);
            if (!receivers.length && !blacks.length) return;
            const destinations = receivers.map((p) => choice(p.i, p.hero, this.rulesVersion >= 21 ?
                this.tableIntelHandValue(actor, p) : p === actor ? 4.5 : 11 * this.allyProb(actor, p) - 5.5, { target: p.i }));
            const bestGain = Math.max(...destinations.map((o) => o.score));
            const cardsBySeat = this.players.map(owner => !receivers.length || !this.canTargetWithSkill(actor, owner, '偷天') ? [] :
                this.transferableTrueIntel(owner, actor).map((id) => {
                const color = this.cards[id].color;
                const removal = this.rulesVersion >= 21 ? this.tableIntelTheftValue(actor, owner, color) :
                    owner.alive ? -0.55 * this.recipientOutcomeValue(actor, owner, color) : 0;
                // When several cards undo the same progress, prefer a usable response.
                const name = this.cards[id].name;
                const response = this.rulesVersion >= 94 && removal > 0 ?
                    (name === '調包' ? 1 : changesRecipient(name) ? 0.75 : 0) : 0;
                return choice(id, this.cardSummary(id), bestGain + removal + response, { card: id });
            }));
            const sources = this.players.filter(p => cardsBySeat[p.i].length).map(p => {
                const score = this.likelyIndependent(actor, p) ? -Infinity : Math.max(...cardsBySeat[p.i].map(o => o.score));
                const option = choice(p.i, p.hero, score, { target: p.i });
                if (this.rulesVersion >= 88) option.targetHint = '取 1 張真情報';
                else if (this.rulesVersion >= 75)
                    option.targetHint = p.hand.length && this.handSpace(actor) >= 2 ? '取情報＋抽牌' : '只取情報';
                return option;
            });
            const canTake = sources.length > 0;
            if (blacks.length) {
                sources.push(choice(actor.i, '燒毀自己一張普通黑情報', this.burnTargetScore(actor, actor, '偷天'),
                    { target: actor.i, targetHint: '燒 1 張普通黑情報' }));
                cardsBySeat[actor.i] = blacks.map(id => choice(id, this.blackIntelLabel(actor, id), 0, { card: id }));
            }
            if (!sources.length) return;
            const handTargets = this.canStealHandInstead(actor) ? this.handTheftOptions(actor, 1) : [];
            if (handTargets.length) {
                // This option gains at most one card beyond the normal draw.
                const score = Math.min(1, bestGain) + Math.max(...handTargets.map(o => o.score));
                sources.push(choice('hand', '只抽手牌，另選對象', score, { skill: '偷天' }));
                for (const option of handTargets) option.targetHint = '只抽 1 張';
                handTargets.push(choice('cancel', '返回', -Infinity));
            }
            sources.push(choice('pass', '略過【偷天】', (this.rulesVersion >= 21 ? 3.5 : 1) +
                (this.skillNumbers ? this.limitedUseReserve(actor, '偷天', 10) : 0)));
            const previous = this.restrictBeretTargets && actor.lastTheftRound === this.roundNo - 1 ?
                this.players[actor.lastTheftTarget] : null;
            const prompt = this.rulesVersion >= 88 ? '【偷天】' + [
                canTake ? '選他人取一張真情報收入手牌' : '',
                blacks.length ? '選自己燒毀一張普通黑情報' : ''
            ].filter(Boolean).join('，或') + '。' + (previous?.alive ? '本輪不能再拿' + previous.hero + '的情報。' : '') :
                handTargets.length ? '【偷天】點選座位取真情報，能抽牌時再抽同一人一張手牌。選「只抽手牌」可保留所有情報。' :
                forSelf ? '【偷天】選一人，取走他面前的一張真情報，再隨機抽取他的一張手牌。' : '【偷天】要取走誰面前的真情報？';
            let pick;
            while (true) {
                pick = yield* this.ask(actor, prompt, sources, { harmfulTarget: true });
                if (pick !== 'hand') break;
                const target = yield* this.ask(actor, '【偷天】選一名其他角色，隨機抽他一張手牌，不取情報。', handTargets,
                    { harmfulTarget: true });
                if (target === 'cancel') continue;
                if (target != null) this.stealHandCards(actor, this.players[Number(target)], '偷天', 1);
                return;
            }
            if (!pick || pick === 'pass') return;
            const source = this.players[Number(pick)];
            const burn = this.rulesVersion >= 88 && source === actor;
            const cards = cardsBySeat[source.i];
            let card = cards[0].card;
            if (cards.length > 1) {
                cards.push(choice('pass', '取消發動', -100));
                const key = yield* this.ask(actor, burn ? '【偷天】選擇要燒毀的一張普通黑情報。' :
                    '【偷天】選擇' + source.hero + '面前的一張真情報。', cards);
                if (!key || key === 'pass') return;
                card = Number(key);
            }
            if (burn) {
                if (this.removeIntelCard(actor, card, true, '偷天')) {
                    this.noteSkillUse(actor, '偷天');
                    this.event('burn', actor, actor.hero + '以【偷天】燒毀自己面前的' + this.cardSummary(card) + '。',
                        { skill: '偷天', target: actor.i, targets: [actor.i], card });
                }
                return;
            }
            if (forSelf) {
                this.transferTrueIntel(actor, source, actor, card);
                return;
            }
            destinations.push(choice('pass', '取消發動', -100));
            const dest = yield* this.ask(actor, '【偷天】將' + source.hero + '面前的' + this.cardSummary(card) +
                '交給哪一名存活角色作為手牌？', destinations);
            if (dest && dest !== 'pass') this.transferTrueIntel(actor, source, this.players[Number(dest)], card);
        }

        transferTrueIntel(actor, source, dest, id) {
            if (this.cards[id]?.protectedIntel || !this.canTargetWithSkill(actor, source, '偷天') ||
                !this.canTargetWithSkill(actor, dest, '偷天')) return;
            if (this.rulesVersion >= 25 && actor.ai && dest?.alive && !this.cards[id]?.marker && source.intel.includes(id) && this.handSpace(dest))
                this.observeTableIntel(actor, source, dest, id);
            if (!this.moveToHand(dest, source.intel, id)) return;
            this.noteSkillUse(actor, '偷天');
            if (this.restrictBeretTargets) {
                actor.lastTheftRound = this.roundNo;
                actor.lastTheftTarget = source.i;
            }
            if (this.rulesVersion >= 51) {
                const stoleHand = this.rulesVersion < 88 && this.takeRandomHandCard(actor, source);
                this.event('skill', actor, actor.hero + '發動【偷天】，將' + source.hero + '的' + this.cardSummary(id) + '收入手牌' +
                    (stoleHand ? '，再從他手中隨機抽取 1 張牌。' : '。'), { skill: '偷天', target: source.i, targets: [source.i], card: id });
            } else {
                this.event('skill', actor, actor.hero + '發動【偷天】，取走' + source.hero + '的' + colorLabel(this.cards[id].color) + '交給' + dest.hero +
                    (this.rulesVersion >= 7 ? '作為手牌' : ''), { skill: '偷天', target: source.i, targets: [source.i, dest.i], card: id });
                if (this.rulesVersion >= 12 && this.rulesVersion < 16) this.draw(actor, 2);
            }
            this.checkVictory();
        }

        *stealTrueIntel(sender, recipient) {
            const trueIntels = recipient.intel.filter((id) => this.cards[id].color !== '黑');
            const receivers = this.alivePlayers().filter((q) => this.handSpace(q) > 0);
            if (trueIntels.length && receivers.length) {
                const opts = [];
                for (const tid of trueIntels) {
                    const col = this.cards[tid].color;
                    const stripVal = -this.recipientOutcomeValue(sender, recipient, col);
                    for (const dest of receivers) {
                        const pAllyD = this.allyProb(sender, dest);
                        let destGain = dest.i === sender.i ? 4.5 : pAllyD >= 0.6 ? 5.5 * pAllyD : -6.5;
                        if (this.rulesVersion < 15 && dest.i === sender.i && sender.role === '打醬油' && sender.hero === '貝雷帽') {
                            const cnt = sender.hand.filter((id) => this.cards[id].color === col).length;
                            destGain += cnt < 2 ? 7 : 2;
                        }
                        opts.push(
                            choice(
                                tid + ':' + dest.i,
                                '取走【' + colorLabel(col) + '·' + this.cards[tid].name + '】交給' + dest.hero +
                                    (this.rulesVersion >= 7 ? '作為手牌' : ''),
                                stripVal * 0.55 + destGain + (this.rulesVersion >= 12 ? 3 * Math.min(this.drawableCount(sender, 2),
                                    this.handSpace(sender) - Number(dest === sender)) : 0),
                                { card: tid, target: dest.i }
                            )
                        );
                    }
                }
                opts.push(choice('pass', '不發動【偷天】', 1.0));
                const pick = yield* this.ask(
                    sender,
                    '是否發動【偷天】，將' + recipient.hero + '面前一張真情報收入' +
                        (this.rulesVersion >= 12 ? '任一存活角色手牌，並摸兩張牌？' : '任一角色手牌？'),
                    opts
                );
                if (pick && pick !== 'pass') {
                    const [tidStr, diStr] = pick.split(':');
                    const tid = Number(tidStr),
                        dest = this.players[Number(diStr)];
                    this.transferTrueIntel(sender, recipient, dest, tid);
                }
            }
        }

        *askBurnRescue(recipient, blackId) {
            if (this.cards[blackId].protectedIntel) return;
            const rescuers = this.orderFrom(recipient.i, 1).slice(this.rulesVersion >= 14 ? 0 : 1);
            for (const savior of rescuers) {
                const burns = savior.hand.filter((id) => this.cards[id].name === '燒毀');
                if (!burns.length) continue;
                const value = 35 * (2 * this.allyProb(savior, recipient) - 1);
                const action = savior === recipient ? '自救' : '救援' + recipient.hero;
                const options = burns.map((id) => choice('rescue/' + id, this.cardSummary(id) + action,
                    value - this.handKeepValue(savior, id, true), { card: id, target: recipient.i }));
                options.push(choice('pass', '略過', 0));
                const prompt = savior === recipient ? '你有 3 張黑情報。是否打出【燒毀】自救，移除剛收下的黑情報？' :
                    recipient.hero + '有 3 張黑情報。是否打出【燒毀】移除剛收下的黑情報，讓其以 2 黑存活？';
                const key = yield* this.ask(savior, prompt, options);
                if (key && key !== 'pass') {
                    const id = Number(key.split('/')[1]);
                    yield* this.useFunctionCard(savior, id, this.resolveBurn(savior, id, recipient, blackId));
                    return;
                }
            }
        }

        *lingeringScent(actor) {
            const bySeat = new Map(), targets = [];
            for (const q of this.alivePlayers()) {
                const cards = this.burnableIntel(q, null, '餘香', actor).map(id => {
                    const card = this.cards[id];
                    const score = card.color === '黑' && q.hero !== '偽造師' ?
                        this.burnTargetScore(actor, q, '餘香') + Number(!!card.advanced) :
                        this.trueIntelRemovalValue(actor, q, card.color);
                    return choice(id, '燒毀' + this.cardSummary(id), score, { card: id });
                });
                if (!cards.length) continue;
                bySeat.set(q.i, cards);
                targets.push(choice(q.i, q.hero, Math.max(...cards.map(o => o.score)), { target: q.i }));
            }
            if (!targets.length) return;
            targets.push(choice('pass', '略過【餘香】', 0.5));
            const pick = yield* this.ask(actor, '【餘香】你已陣亡，可選一名存活角色，燒毀他面前的一張情報。',
                targets, { onDeath: true });
            if (pick == null || pick === 'pass') return;
            const target = this.players[Number(pick)], cards = bySeat.get(target.i);
            let id = cards[0].card;
            if (cards.length > 1) {
                cards.push(choice('pass', '略過【餘香】', -100));
                const key = yield* this.ask(actor, '【餘香】選擇' + target.hero + '面前的一張情報燒毀。',
                    cards, { onDeath: true });
                if (key == null || key === 'pass') return;
                id = Number(key);
            }
            if (this.removeIntelCard(target, id, true, '餘香', actor))
                this.event('burn', actor, actor.hero + '以【餘香】燒毀' + target.hero + '面前的' + this.cardSummary(id) + '。',
                    { skill: '餘香', target: target.i, targets: [target.i], card: id });
        }

        *passQuickDecrypt(victim) {
            const targets = this.skillTargets(victim, '傳譯');
            if (!targets.length) return;
            const options = targets.map(q => {
                const score = this.hasSkill(q, '速譯') || this.isBlocker(victim) ? -1 :
                    this.supportMargin(victim, q) * (4 + this.intelCount(q, '黑') + this.winningProgress(q, victim.role));
                return choice(q.i, q.hero, score, { target: q.i, targetHint: '獲得速譯' });
            });
            options.push(choice('pass', '略過', 0));
            const key = yield* this.ask(victim, '【傳譯】可將【速譯】交給一名存活角色。對方可看牌及改為拒收，不能抽取手牌。',
                options, { onDeath: true });
            if (key == null || key === 'pass') return;
            const target = this.players[Number(key)];
            target.inheritedQuickDecrypt = true;
            this.event('skill', victim, victim.hero + '發動【傳譯】，將【速譯】交給' + target.hero + '（不含抽取手牌）。',
                { skill: '傳譯', target: target.i, targets: [target.i] });
        }

        *handleDeath(victim, killer = null, { receivedBlack, receivedBlackSend, heroicBlack, protectedIntel, skipSkills, directKill } = {}) {
            victim.alive = false;
            victim.concealed = false;
            delete victim.roseBurnPending;
            if (killer && killer.i !== victim.i) killer.kills.push(victim.i);
            // 老鬼 checks the original hand. Resolve death objectives before 悼亡 can spend or refill cards.
            if (this.completedMissions) for (const p of this.players) this.noteMission(p);
            this.event(
                'death',
                victim,
                victim.hero + (directKill ? '被【擊殺】，直接陣亡！' : '累積 3 張黑情報，暴露陣亡！') + '亮出身分為【' + victim.role + '】',
                { role: victim.role, killer: killer?.i ?? null }
            );
            if (
                this.rulesVersion < 15 && victim.role === '打醬油' &&
                victim.hero === '老鬼' &&
                victim.hand.filter((id) => this.cards[id].color === '紅').length >= 3
            ) {
                this.declareBystanderWin(victim, '陣亡時展示手牌擁有 3 張以上紅情報牌');
                this.discard.push(...victim.hand.splice(0));
                return;
            }
            if (this.rulesVersion >= 12) {
                // Draws and a second death can check victory while the first receipt still has triggers.
                this.pendingDeathSkills++;
                try {
                    if (skipSkills) {
                        // 真偽莫辨 still counts as a death for 搜取.
                        this.discard.push(...victim.hand.splice(0));
                    } else {
                        const skills = this.heroes[victim.hero].skills;
                        for (const mourner of this.players) {
                            // Only this death's victim may act after leaving play.
                            const ownDeath = this.rulesVersion >= 77 && mourner === victim && skills.includes('悼亡');
                            if (this.rulesVersion < 26 || (!ownDeath && !this.hasSkill(mourner, '悼亡'))) continue;
                            if (this.rulesVersion < 77 && !this.handSpace(mourner)) continue;
                            // The fallen seat's discarded hand is available if the refill exhausts the pile.
                            this.discard.push(...victim.hand.splice(0));
                            if (this.rulesVersion >= 77) yield* this.mourn(mourner, victim);
                            else yield* this.drawForSkill(mourner, '悼亡', this.handSpace(mourner));
                        }
                        if (this.rulesVersion < 77 && !protectedIntel && skills.includes('英雄')) yield* this.grantDraw(victim, '英雄', true);
                        if (skills.includes('餘香')) yield* this.lingeringScent(victim);
                        if (skills.includes('傳譯')) yield* this.passQuickDecrypt(victim);
                        if (heroicBlack) yield* this.placeBlackIntel(victim, '英雄本色');
                        // Only the original receipt can replace a follow-up. A lethal 擊殺 marker never starts another one.
                        if (this.rulesVersion >= 140 && receivedBlack) {
                            for (const actor of this.orderFrom(victim.i)) {
                                if (!this.hasSkill(actor, '擊殺') || !this.canTargetWithSkill(actor, victim, '擊殺')) continue;
                                this.event('skill', actor, victim.hero + '因第三張黑情報陣亡，' + actor.hero + '發動【擊殺】改摸兩張牌。',
                                    { skill: '擊殺' });
                                yield* this.drawCards(actor, 2);
                            }
                        }
                        if (receivedBlackSend && killer !== victim) {
                            if (this.rulesVersion >= 14 && this.rulesVersion < 26 && this.hasSkill(killer, '陰謀')) yield* this.stealRandomHand(killer, '陰謀');
                            if (this.rulesVersion < 16 && this.hasSkill(killer, '偷天')) yield* this.stealTrueIntel(killer, victim);
                        }
                    }
                    if (this.rulesVersion >= 107 && this.rulesVersion < 109) {
                        for (const p of this.orderFrom(victim.i, 1)) {
                            if (this.hasSkill(p, '搜取')) yield* this.playLegacySearch(p, victim);
                        }
                    }
                } finally {
                    this.pendingDeathSkills--;
                }
            }
            if (this.checkVictory() || skipSkills) {
                this.discard.push(...victim.hand.splice(0));
                return;
            }

            // 老鬼【遺志】：可將至多兩張手牌直接置入一名存活角色的情報區
            if (this.heroes[victim.hero]?.skills.includes('遺志') && victim.hand.length) {
                const survivors = this.alivePlayers();
                for (let n = 0; n < 2 && victim.hand.length && survivors.length && !this.winner; n++) {
                    const opts = [];
                    for (const cid of victim.hand) {
                        for (const q of survivors) {
                            if (!q.alive) continue;
                            const col = this.cards[cid].color;
                            const s = this.recipientOutcomeValue(victim, q, col);
                            opts.push(
                                choice(
                                    cid + ':' + q.i,
                                    '遺志置入' + q.hero + ' · ' + this.cardSummary(cid),
                                    s,
                                    { card: cid, target: q.i, ...(this.rulesVersion >= 7 ? { placeAt: q.i } : {}) }
                                )
                            );
                        }
                    }
                    opts.push(choice('pass', '結束【遺志】', 2.0));
                    // Temporarily allow dead 老鬼 to answer her death trigger
                    const step = !this.winner && opts.length ? yield { seat: victim.i, text: '【遺志】可將手牌直接置為一名存活角色的情報', options: opts } : null;
                    if (!step || step === 'pass') break;
                    const [cidStr, qiStr] = step.split(':');
                    const cid = Number(cidStr),
                        q = this.players[Number(qiStr)];
                    const idx = victim.hand.indexOf(cid);
                    if (idx >= 0 && q?.alive) {
                        victim.hand.splice(idx, 1);
                        this.event('skill', victim, victim.hero + '發動【遺志】，將 1 張情報託付至' + q.hero + '面前', {
                            skill: '遺志',
                            target: q.i,
                            targets: [q.i],
                            card: cid, ...(this.rulesVersion >= 7 ? { placing: true } : {})
                        });
                        this.recordDirectedIntel(victim.i, q.i, this.cards[cid].color);
                        yield* this.receiveIntel(q, cid, null);
                    }
                }
            }

            const leftover = victim.hand.splice(0);
            this.discard.push(...leftover);
            if (this.checkVictory()) return;

            for (const p of this.orderFrom(victim.i, 1)) {
                if (!p.alive || this.winner) continue;
                if (this.hasSkill(p, '嗜血')) {
                    this.event('skill', p, p.hero + '發動【嗜血】' + (this.rulesVersion < 5 ? '摸了 4 張牌' : ''), { skill: '嗜血' });
                    yield* this.drawCards(p, 4);
                    const teammates = this.alivePlayers().filter((q) => q.i !== p.i && this.handSpace(q) > 0);
                    if (p.hand.length && teammates.length) {
                        const opts = [];
                        for (const cid of p.hand) {
                            for (const q of teammates) {
                                const pAlly = this.allyProb(p, q);
                                const susp = this.suspectedOwnColor(p, q);
                                const goodCard = susp && this.cards[cid].color === susp ? 4.5 : this.cards[cid].color !== '黑' ? 2.5 : 0.5;
                                opts.push(
                                    choice(
                                        cid + ':' + q.i,
                                        '交給' + q.hero + ' · ' + this.cardSummary(cid),
                                        pAlly >= 0.58 ? pAlly * 8 + goodCard - this.handKeepValue(p, cid, true) * 0.5 : -6,
                                        { card: cid, target: q.i }
                                    )
                                );
                            }
                        }
                        opts.push(choice('pass', '不分牌', 2.0));
                        const ans = yield* this.ask(p, '【嗜血】可將一張手牌交給另一名存活角色', opts);
                        if (ans && ans !== 'pass') {
                            const [cidStr, qiStr] = ans.split(':');
                            const cid = Number(cidStr),
                                q = this.players[Number(qiStr)];
                            if (this.moveToHand(q, p.hand, cid)) {
                                this.event('skill', p, p.hero + '將 1 張手牌交給' + q.hero, {
                                    skill: '嗜血',
                                    target: q.i,
                                    targets: [q.i]
                                });
                            }
                        }
                    }
                }
                if (this.rulesVersion < 107 && this.hasSkill(p, '搜取')) {
                    this.event('skill', p, p.hero + '發動【搜取】' + (this.rulesVersion < 5 ? '摸了 2 張牌' : ''), { skill: '搜取' });
                    yield* this.drawCards(p, 2);
                }
            }
        }

        // Execute 燒毀 (burn 1 black intel on any player)
        *playBurn(actor, cardId) {
            const withBlack = this.blackBurnTargets();
            if (!withBlack.length) return false;
            const targetOpts = withBlack.map((q) =>
                choice(
                    String(q.i),
                    q.hero + '（黑情報 ×' + this.intelCount(q, '黑') + '）',
                    this.burnTargetScore(actor, q),
                    { target: q.i }
                )
            );
            targetOpts.push(choice('cancel', '取消出牌', -100));
            const pick = yield* this.ask(actor, '【燒毀】請選擇要燒毀誰面前的黑情報', targetOpts);
            if (!pick || pick === 'cancel') return false;
            return yield* this.playBurnDirect(actor, cardId, Number(pick));
        }

        *playBurnDirect(actor, cardId, targetSeat) {
            const target = this.players[targetSeat];
            if (!target?.alive) return false;
            const blacks = this.burnableIntel(target, '黑');
            if (!blacks.length) return false;
            let blackId = blacks[0];
            if (this.rulesVersion >= 4 && blacks.length > 1) {
                const opts = blacks.map(id => choice(String(id), this.blackIntelLabel(target, id), 0));
                opts.push(choice('cancel', '取消出牌', -100));
                const pick = yield* this.ask(actor, '【燒毀】請指定' + target.hero + '面前的哪張黑情報', opts);
                if (!pick || pick === 'cancel') return false;
                blackId = Number(pick);
            }
            return yield* this.useFunctionCard(actor, cardId, this.resolveBurn(actor, cardId, target, blackId));
        }

        *resolveBurn(actor, cardId, target, blackId) {
            if (this.cards[blackId]?.protectedIntel) return false;
            const effect = this.rulesVersion >= 7 ? target.hero + '面前的' + this.blackIntelLabel(target, blackId) + '移入棄牌堆' : null;
            const text = effect ? actor.hero + '打出【燒毀】，' + effect :
                actor.hero + '對' + target.hero + '打出【燒毀】' + (this.rulesVersion >= 4 ? '，指定' + this.cardSummary(blackId) : '');
            this.event('card', actor, text, {
                card: cardId, as: '燒毀', target: target.i, targets: [target.i], ...(effect ? { effect } : {})
            });
            if (actor.i !== target.i) this.publicClues[actor.i].helpful[target.i] += 1.7;
            if (!(yield* this.askNullify(actor, cardId, '燒毀', target, blackId))) {
                this.burnIntel(actor, target, this.rulesVersion >= 4 ? blackId : target.intel.find((id) => this.cards[id].color === '黑'));
            }
            return true;
        }

        burnIntel(actor, target, blackId) {
            if (blackId != null && target.hero !== '偽造師' && this.removeIntelCard(target, blackId, true)) {
                const remaining = this.intelCount(target, '黑');
                const effect = target.hero + '的黑情報從 ' + (remaining + 1) + ' 張減為 ' + remaining + ' 張';
                this.event('burn', actor, this.rulesVersion >= 7 ? '【燒毀】' + effect : actor.hero + '燒毀了' + target.hero + '面前的 1 張黑情報', {
                    card: blackId, target: target.i, targets: [target.i], ...(this.rulesVersion >= 7 ? { effect } : {})
                });
            } else if (this.rulesVersion >= 4) {
                this.event('cardMiss', actor, actor.hero + '的【燒毀】失效，指定的黑情報已離場', { target: target.i });
            }
        }

        loyaltyTargets(actor) {
            if (this.phase !== '佈局' || this.turn !== actor.i || !this.hasSkill(actor, '義氣') || actor.usedTurn.義氣) return [];
            return this.alivePlayers().filter(q => this.drawableCount(q, 2) > 0);
        }

        *playLoyalty(actor) {
            const targets = this.loyaltyTargets(actor);
            if (!targets.length) return;
            const options = targets.map(q => choice(String(q.i), q.hero, this.supportDrawScore(actor, q, 2),
                { target: q.i, targetHint: '可摸 ' + this.drawableCount(q, 2) + ' 張' }));
            options.push(choice('cancel', '取消發動', -Infinity));
            const key = yield* this.ask(actor, '【義氣】選一名存活角色摸兩張牌（可選自己）。', options);
            if (key == null || key === 'cancel') return;
            yield* this.resolveSupportDraw(actor, this.players[Number(key)], '義氣', 2);
        }

        *resolveSupportDraw(actor, target, skill, count) {
            const gain = this.drawableCount(target, count);
            if (actor.i !== target.i && gain > 0) {
                if (actor.ai) this.observeSupport(actor, target, skill);
                this.publicClues[actor.i].helpful[target.i] += 0.8 * gain;
            }
            actor.usedTurn[skill] = true;
            this.event('skill', actor, actor.hero + '發動【' + skill + '】，指定' + target.hero + '摸' + ['一', '兩', '三'][count - 1] + '張牌',
                { skill, target: target.i, targets: [target.i], drawCount: count });
            yield* this.drawCards(target, count);
        }

        *playLove(actor, giveCards = false) {
            if (this.phase !== '佈局' || !this.canUseLove(actor, giveCards)) return;
            if (giveCards) {
                if (this.rulesVersion >= 110) return yield* this.giveHandCards(actor, '愛情', this.loveGiftCount);
                if (this.rulesVersion < 41) return;
                const target = yield* this.chooseTargetFor(actor, this.rulesVersion >= 107 ?
                    '【愛情】指定一人摸三張牌（可選自己）。' : this.rulesVersion >= 94 ?
                    '【愛情】指定一人摸一張牌（可選自己）。手牌不足兩張的人改摸兩張。' :
                    '【愛情】指定一名存活角色摸兩張牌（可選自己）。',
                    this.alivePlayers(), q => this.loveDrawScore(actor, q));
                if (target) yield* this.resolveSupportDraw(actor, target, '愛情', this.loveDrawCount(target));
                return;
            }
            const { targets, burn } = this.loveChoices(actor);
            const target = yield* this.chooseTargetFor(actor, '【愛情】請選擇要燒毀 1 張黑情報的角色', targets, burn);
            if (!target) return;
            const blacks = this.burnableIntel(target, '黑', '愛情', actor);
            let id = blacks[0];
            if (this.rulesVersion >= 31 && blacks.length > 1) {
                const options = blacks.map(cid => {
                    const c = this.cards[cid];
                    const permanent = this.rulesVersion >= 53 && this.turnBurnSkill(target) && c.name === '擊殺';
                    return choice(cid, this.blackIntelLabel(target, cid), permanent ? 2 : c.protectedIntel ? 1 : 0, { card: cid });
                });
                options.push(choice('cancel', '取消發動', -100));
                const pick = yield* this.ask(actor, '【愛情】選擇要燒毀' + target.hero + '面前的哪張黑情報', options);
                if (!pick || pick === 'cancel') return;
                id = Number(pick);
            }
            if (id == null) return;
            if (actor.i !== target.i) this.publicClues[actor.i].helpful[target.i] += 1.8;
            if (this.rulesVersion >= 25 && actor.ai) this.observeSupport(actor, target, '愛情', id);
            if (!this.removeIntelCard(target, id, true, '愛情', actor)) return;
            if (this.rulesVersion >= 26) actor.usedTurn.愛情 = true;
            else actor.usedOnce.愛情 = true;
            this.noteSkillUse(actor, '愛情');
            const cardText = this.rulesVersion >= 31 ? '的' + this.cardSummary(id) : ' 1 張黑情報';
            const draw = this.skillNumbers?.愛情.draw || 0;
            this.event('skill', actor, actor.hero + '發動【愛情】，燒毀了' + target.hero + '面前' + cardText +
                (draw ? '，再摸' + countText(draw) + '張牌' : ''), {
                skill: '愛情', target: target.i, targets: [target.i], ...(this.rulesVersion >= 31 ? { card: id } : {})
            });
            if (draw) yield* this.drawCards(actor, draw);
        }

        *offerProtectedSniper(recipient, card) {
            const receipt = { recipient, card };
            for (const actor of this.orderFrom(recipient.i)) {
                if (!this.canRemoveIntel(card.id, '狙擊', recipient, actor)) continue;
                const score = this.sniperCardBurnScore(actor, recipient, card.id, undefined, receipt);
                const added = card.advanced ? card.name : '【' + (card.placedBy || card.name) + '】的黑情報';
                const key = yield* this.ask(actor, recipient.hero + '的情報區新增了' + added +
                    '。要消耗 ' + card.sniperCost + ' 次【狙擊】燒毀它嗎？', [
                    choice('skill/狙擊', '【狙擊】燒毀這張黑情報（消耗 ' + card.sniperCost + ' 次）', score, { skill: '狙擊' }),
                    choice('pass', '略過，繼續結算', 0)
                ]);
                if (key === 'skill/狙擊') return this.burnWithSniper(actor, recipient, card.id, receipt);
            }
            return false;
        }

        *offerReceiptSniper(recipient, card) {
            const receipt = { recipient, card };
            for (const actor of this.orderFrom(recipient.i)) {
                let option;
                while ((option = this.sniperOption(actor, receipt))) {
                    const announcement = card.sniperOnly ? '【擊殺】在' + recipient.hero + '面前追加一張普通黑情報' :
                        recipient.hero + '收下了' + (card.advanced ? card.name : colorLabel(card.color) + '【' + card.name + '】');
                    const answer = yield* this.ask(actor,
                        announcement + '。要在判定勝負或' + (this.rulesVersion >= 43 ? '陣亡' : '瀕死') + '前發動【狙擊】嗎？',
                        [option, choice('pass', '略過，繼續結算', 0)]);
                    if (answer !== option.key) break;
                    yield* this.playSniper(actor, receipt);
                }
            }
        }

        limitedSkillReserve(actor, skill) {
            // Ghost and Rose must survive a full round to spend another use.
            // Sniper can still react between turns, even to her own third black.
            const reactive = skill === '狙擊';
            // A disguise can restore every limited skill next round.
            if (this.rulesVersion >= 124 && actor.originalHero === '千面人') return reactive ? 4 : 0;
            const uses = reactive ? actor.sniperUsesLeft : skill !== '血染玫瑰' && !(skill === '鬼手' && this.skillNumbers) ? 1 :
                this.skillNumbers ? this.skillUsesLeft(actor, skill) : actor.roseUsesLeft;
            // Without the third intel, waiting can only bring a surer target or a second card for them.
            const finishing = this.skillNumbers?.[skill]?.third !== false;
            const urgency = this.endgameWeight(actor);
            // Placements expire after this play phase. A sniper can still react
            // to the remaining sends, even if her own turn has passed.
            if (urgency && !reactive && this.roundNo === this.roundLimit) return 0;
            const reserve = (reactive ? 14 : finishing ? 24 : placementWait) * 2 / (1 + uses) * (1 - urgency);
            if (reactive && uses > 1) return reserve;
            // The last shot can still save her own life. It no longer stops anyone else's receipt.
            if (reactive && this.skillNumbers && this.skillNumbers.狙擊.receipt !== true)
                return reserve + (this.canSnipeOwnBlack(actor) && this.intelCount(actor, '黑') >= 2 ? campProgressValue(true, 0) : 0);
            const urgent = Math.max(0, ...this.alivePlayers().map(q => this.rivalFinishChance(actor, q)));
            if (reactive) return reserve + campProgressValue(true, 0) * urgent * (1 - urgency);
            const endangered = this.intelCount(actor, '黑') >= 2;
            const future = (endangered ? 0.6 : 1) * (1 - 0.25 * urgent);
            return reserve * future;
        }

        sniperRescueValue(actor, target) {
            if (this.rulesVersion >= 99 && this.isBlocker(actor) && actor.i !== target.i)
                return -this.independentAttackValue(actor, target, undefined, true, true);
            const odds = this.roleProbs(actor)[target.i];
            // Losing a possible ally costs a whole seat. Saving a rival costs the
            // progress they can still convert, up to a win by their last survivor.
            const placement = this.placementSkill(target) && target.hand.length;
            const stake = role => {
                const progress = this.winningProgress(target, role);
                const scale = role === actor.role ? 1 : Math.min(1, 0.5 + 0.25 * progress);
                const skillValue = placement ? campProgressValue(true, this.finishingPlacement(target) ? this.placementProgress(actor, target, role) + 1 : 0) * scale : 0;
                return this.blackIntelHarm(2, progress) * scale + this.lineupLoss(actor, target, role, { skillValue });
            };
            let value = odds[actor.role] * stake(actor.role);
            if (this.rulesVersion >= 99 && actor.role !== soyRole && odds[soyRole])
                value += odds[soyRole] * this.independentDefenseValue(actor, target);
            for (const role of campRoles) {
                if (role === actor.role || !odds[role]) continue;
                const cost = stake(role);
                value -= odds[role] * cost;
                if (this.players.filter(p => !p.alive).length >= 2) {
                    const last = this.jointProb(actor, roles => roles[target.i] === role &&
                        !this.players.some(p => p.i !== target.i && p.alive && roles[p.i] === role));
                    value += last * (actor.role === soyRole ? factionWinValue : cost - factionWinValue);
                }
            }
            return value - this.roundDeathChange(actor, target);
        }

        protectedPlacementChance(p) {
            if (this.rulesVersion < 98 && this.hasSkill(p, '擊殺')) return 1;
            if (!this.hasSkill(p, '血染玫瑰') || (this.rulesVersion < 98 && !p.roseUsesLeft) || this.skillNumbers?.血染玫瑰.third === false) return 0;
            if (this.skillVersion === 123) {
                // The counter is public. Every living seat up to her next turn adds a point.
                const wait = this.orderFrom(this.turn + 1).findIndex(q => q.i === p.i) + 1;
                return Number(p.roseEnergy + wait >= D.roseEnergyCost);
            }
            if (this.rulesVersion < 59) return p.hand.length ? 0.5 : 0;
            // Other seats can estimate a black hand card only from the public hand size.
            return D.roseUsesHand(this.rulesVersion) ? 1 - (1 - this.blackRate) ** p.hand.length : 1;
        }

        protectedPlacementRisk(actor, target) {
            // With the full receipt window, 狙擊 can wait and burn an older card if necessary.
            if (this.rulesVersion >= 110) return 0;
            let risk = 0;
            for (const p of this.orderFrom(actor.i).slice(1)) {
                if (p.i === target.i) {
                    if (this.turnBurnSkill(p) && this.burnableIntel(p, '黑').length) break;
                    continue;
                }
                const chance = this.protectedPlacementChance(p);
                if (chance) risk = Math.max(risk, chance * this.blackOpponentChance(actor.role, this.roleProbs(actor)[p.i]));
            }
            return risk;
        }

        sniperReceiptValue(actor, target, color) {
            // The card is on the table. Compare only outcomes that removing one card would prevent.
            if (color === '黑' && target.hero !== '偽造師') {
                if (this.rulesVersion >= 69)
                    return this.intelCount(target, '黑') >= 3 ? this.sniperRescueValue(actor, target) : 0;
                const ally = this.allyProb(actor, target);
                return this.intelCount(target, '黑') >= 3 && ally >= 0.6 ? this.blackIntelHarm(2, 0) * ally : 0;
            }
            const odds = this.roleProbs(actor)[target.i];
            return campRoles.reduce((score, role) => {
                if (!this.advancesFaction(target, role, color) ||
                    this.winningProgress(target, role) !== this.victoryThreshold(target)) return score;
                return score + (actor.role === role ? -1 : 1) * odds[role] * factionWinValue;
            }, 0);
        }

        sniperProactiveBurnValue(actor, target, color, inspectedColor) {
            // Nothing stops the next one later unless she can still answer that receipt.
            if (!this.answersReceipt(actor, target)) return this.trueIntelRemovalValue(actor, target, color, null);
            if (this.rulesVersion >= 69) {
                // Before v110 a protected placement could complete a Forger's
                // collection without a chance to burn a different card.
                return target.hero === '偽造師' ? this.protectedPlacementRisk(actor, target) *
                    this.trueIntelRemovalValue(actor, target, color, null) : 0;
            }
            if (this.rulesVersion < 52 || actor.sniperUsesLeft !== 1)
                return this.trueIntelRemovalValue(actor, target, color, inspectedColor);
            const rivals = campRoles.filter(role => role !== actor.role);
            if (!rivals.some(role => this.oneFromWin(target, role, color)))
                return this.trueIntelRemovalValue(actor, target, color, inspectedColor);

            // An incoming third still has a settlement window. Burning early only buys a one-card setback.
            const setback = this.trueIntelRemovalValue(actor, target, color, null);
            const alternatives = rivals.flatMap(role => this.matchPointSeats(role)
                .filter(i => i !== target.i).map(i => ({ i, role })));
            if (!alternatives.length) return setback;
            const blades = this.players.filter(p => this.hasSkill(p, '密令'));
            const otherReady = this.jointProb(actor, roles => alternatives.some(q => roles[q.i] === q.role));
            // A rival Blade can address another collector directly. Lures and swaps cannot defend that delivery.
            const sealed = blades.length ? this.jointProb(actor, roles => alternatives.some(q => roles[q.i] === q.role &&
                blades.some(p => p.i !== q.i && roles[p.i] === q.role))) : 0;
            const matchPointValue = -campProgressValue(false, 2);
            return setback - matchPointValue * (otherReady + sealed * (this.lureRate + this.swapRate));
        }

        sniperCardBurnScore(actor, target, id, inspectedColor, receipt) {
            if (!this.canRemoveIntel(id, '狙擊', target, actor)) return -Infinity;
            if (this.rulesVersion < 110 && receipt?.card?.sniperCost && id !== receipt.card.id) return -Infinity;
            const uses = this.cards[id].sniperCost || 1;
            const col = this.cards[id].color;
            if ((receipt && target !== receipt.recipient) || this.likelyIndependent(actor, target)) return -12;
            if (this.rulesVersion >= 21 && this.isBlocker(actor)) {
                const reserve = 3 * (4 - actor.sniperUsesLeft) * uses;
                const burned = this.publicClues[actor.i].sniperColors;
                const showsBoth = col !== '黑' && burned.size === 1 && !burned.has(col);
                const exposure = showsBoth ? 16 * (1 - this.roleProbs(null)[actor.i].打醬油) : 0;
                const cost = reserve + (actor.concealed ? 4 : 0) + exposure;
                if (receipt) return this.sniperReceiptValue(actor, target, col) - cost;
                if (col !== '黑' || target.hero === '偽造師') return this.sniperProactiveBurnValue(actor, target, col, inspectedColor) - cost;
                if (target.i !== actor.i) return -12;
                return (this.intelCount(actor, '黑') === 2 ? 28 : 4) - cost;
            }
            if (this.rulesVersion >= 39) {
                // Save scarce shots for a rival approaching victory or a teammate in danger.
                const reserve = this.rulesVersion >= 69 ? uses * this.limitedSkillReserve(actor, '狙擊') - 3.5 * (this.skillNumbers?.狙擊.draw || 0) :
                    6 + 4 * (3 - actor.sniperUsesLeft);
                const swing = this.roundScoreChange(actor, target, col, -1);
                if (receipt) return this.sniperReceiptValue(actor, target, col) + swing - reserve;
                if (col !== '黑' || target.hero === '偽造師') {
                    const denial = this.sniperProactiveBurnValue(actor, target, col, inspectedColor);
                    return (swing ? Math.max(swing, denial) : denial) - reserve;
                }
                if (this.rulesVersion >= 69) {
                    if (this.intelCount(target, '黑') !== 2) return -12;
                    if (!this.answersReceipt(actor, target)) return this.burnTargetScore(actor, target, '愛情') - reserve;
                    const danger = this.protectedPlacementRisk(actor, target);
                    return danger ? danger * this.sniperRescueValue(actor, target) - reserve : -reserve;
                }
                const ally = this.allyProb(actor, target);
                if (ally < 0.6 || this.intelCount(target, '黑') < 2) return -12;
                const tr = this.transit;
                const incoming = inspectedColor === undefined && tr ? this.transitColor(tr, actor.i) : inspectedColor;
                const lethal = tr?.holder === target.i && incoming === '黑';
                return (lethal ? this.blackIntelHarm(2, 0) : 14) * ally - reserve;
            }
            if (this.specialScoringColor(target, col)) return this.trueIntelRemovalValue(actor, target, col, inspectedColor);
            if (this.isBlocker(actor) && target !== actor) {
                if (col === '黑') return -12;
                const tr = this.transit;
                const imminent = tr?.holder === target.i && this.intelCount(target, col) === 2 &&
                    this.transitColor(tr, actor.i) === col;
                return -this.blockerIntelValue(actor, target, col) * 0.7 + (imminent ? 100 : 0);
            }
            const pAlly = this.allyProb(actor, target);
            if (col === '黑') {
                return pAlly >= 0.58 ? (this.intelCount(target, '黑') >= 2 ? 14 : 8) * pAlly : -12;
            }
            if (pAlly >= 0.6) return -10;
            const setback = -this.recipientOutcomeValue(actor, target, col);
            return Math.max(0, setback * 0.7) + 1.5 + (setback > 0 ? this.loveThreat(actor, target) : 0);
        }

        sniperTargets(actor) {
            return this.alivePlayers().filter(q => (this.rulesVersion >= 18 || q !== actor) &&
                q.intel.some(id => this.canRemoveIntel(id, '狙擊', q, actor)));
        }

        sniperTargetScore(actor, q, receipt) {
            if (!q?.alive || !q.intel.length || (this.rulesVersion < 18 && q.i === actor.i)) return -20;
            const cardScores = q.intel
                .map((id) => this.sniperCardBurnScore(actor, q, id, undefined, receipt))
                .filter((s) => s > 2)
                .sort((a, b) => b - a);
            if (!cardScores.length) return -8;
            return cardScores[0] + (this.rulesVersion < 12 ? (cardScores[1] || 0) * 0.65 : 0);
        }

        sniperOption(actor, receipt) {
            const available = this.rulesVersion >= 12 ? this.canUseLimited(actor, '狙擊', receipt) : actor.concealed && this.hasSkill(actor, '狙擊');
            if (!available) return null;
            const targets = this.sniperTargets(actor);
            if (!targets.length) return null;
            let best = Math.max(...targets.map((q) => this.sniperTargetScore(actor, q, receipt)));
            if (this.rulesVersion >= 16 && this.rulesVersion < 18) {
                const scores = targets.flatMap((q) => q.intel.map((id) => this.sniperCardBurnScore(actor, q, id))).sort((a, b) => b - a);
                best += 0.65 * Math.max(0, scores[1] || 0);
            }
            const label = this.rulesVersion >= 18 ? '【狙擊】燒毀一張情報（剩 ' + actor.sniperUsesLeft + ' 次）' :
                this.rulesVersion >= 16 ? '限定技 · 【狙擊】燒毀至多兩張情報' : this.rulesVersion >= 12 ? '限定技 · 【狙擊】燒毀一張情報' :
                this.rulesVersion >= 7 ? '【狙擊】亮出角色，移除一人至多兩張情報' : '技能 · 亮出【狙擊】';
            const score = this.rulesVersion >= 21 && best <= 2 ? -Infinity :
                best >= 10.5 ? best + 1.5 : this.rulesVersion >= 12 ? best - 5 : 1;
            return choice('skill/狙擊', label, score, { skill: '狙擊' });
        }

        ghostSniperValue(actor, target, id, value) {
            // 鬼手 skips the contest, but the receipt still gives 狙擊 a response.
            const color = this.cards[id].color;
            const win = actor.role !== soyRole && this.oneFromWin(target, actor.role, color);
            const lethal = color === '黑' && this.intelCount(target, '黑') === 2;
            if (!win && !lethal && (color !== '黑' || actor.role === soyRole)) return value;
            const snipers = this.players.filter(p => this.hasSkill(p, '狙擊') && p.sniperUsesLeft > 0 && this.answersReceipt(p, target));
            if (!snipers.length) return value;
            if (!win && !lethal) {
                // Don't replace a blocked finish with a routine first or second black.
                const risk = Math.max(...snipers.map(p => this.rulesVersion >= 114 ?
                    this.blackOpponentChance(actor.role, this.roleProbs(actor)[p.i]) : 1 - this.allyProb(actor, p)));
                return value - risk * this.limitedSkillReserve(actor, '鬼手');
            }

            // Condition on a correct target. The collector and the sniper may
            // even be the same seat. Never read either player's private role.
            let hits = 0, blocked = 0, lastShot = 0;
            for (const { roles, weight } of this.inferRoles(actor).weighted) {
                const role = roles[target.i];
                if (win ? role !== actor.role : role === actor.role || role === soyRole) continue;
                hits += weight;
                let shots = 0;
                for (const p of snipers) {
                    if (this.rulesVersion >= 114 && roles[p.i] === soyRole) continue;
                    if (win ? roles[p.i] !== role : roles[p.i] === role) shots += p.sniperUsesLeft;
                }
                if (shots) blocked += weight;
                if (shots === 1) lastShot += weight;
            }
            if (!blocked) return value;

            // Trading for the last shot can open a winning direct this turn
            // or leave the same pair ready for the other placement skill.
            // Keep the actual follow-up card in hand when choosing the placement.
            let trade = 0;
            if (lastShot && actor.role !== soyRole) {
                const followUp = actor.hand.some(cid => cid !== id && this.winningDirect(actor, this.cards[cid])) ||
                    (this.rulesVersion >= 144 && win && this.placementSetupChance(actor, target, { afterShot: true }) >= 0.5);
                const danger = this.intelCount(actor, '黑') >= 2 || this.alivePlayers().some(q => this.rivalFinishChance(actor, q) >= 0.65);
                if (followUp || danger) trade = lastShot;
            }
            // The normal 鬼手 reserve is 24. Discount waiting for another turn
            // when the ghost is in danger or an opponent could end the game.
            const future = this.limitedSkillReserve(actor, '鬼手') / 24;
            const lostChance = (blocked - trade) * value * future / 2;
            const exchange = trade * 2 * campProgressValue(true, 2);
            return ((hits - blocked) * value - lostChance + exchange) / hits;
        }

        ghostPlacementValue(actor, target, id) {
            const color = this.cards[id].color;
            let value = this.settledIntelValue(actor, target, color);
            if (this.rulesVersion >= 144 && actor.role !== soyRole) {
                // A possible win on another seat's turn is worth more than an
                // ordinary kill but never as much as finishing immediately.
                const setup = factionWinValue / 5;
                if (this.advancesFaction(target, actor.role, color)) {
                    value += setup * this.placementSetupChance(actor, target, { spending: true });
                } else if (color === '黑' && value > 0 && this.intelCount(target, '黑') === 2 &&
                    this.players.every(p => p.alive) && !this.canSnipeOwnBlack(target)) {
                    // First blood can unlock 搜取 for either side, unless it
                    // is 六姐 who dies. The killer has already spent 鬼手.
                    const rival = campRoles.find(role => role !== actor.role);
                    for (const q of this.players) if (this.hasSkill(q, '搜取')) {
                        const after = { casualty: target };
                        value += setup * (this.placementChance(actor, q, actor.role, after) -
                            this.placementChance(actor, q, rival, after));
                    }
                }
            }
            if (this.rulesVersion >= 90 && actor.role !== soyRole && color === '黑' && value > 0 &&
                target.hero !== '偽造師' && !this.ally(actor, target)) {
                // A partial attack cannot stop a winning receipt. Discount it by the hits still needed.
                const hits = 3 - this.intelCount(target, '黑');
                if (hits > 1) value /= hits;
            }
            return this.rulesVersion >= 77 && value > 0 ? this.ghostSniperValue(actor, target, id, value) : value;
        }

        ghostCardValue(actor, target, id, fromHand = true) {
            const color = this.cards[id].color;
            if (this.rulesVersion >= 131 && (this.hasSkill(actor, '鬼手') ||
                (this.rulesVersion >= 144 && actor.role !== soyRole && this.hasSkill(actor, '搜取')))) {
                if (actor.role === soyRole) {
                    // A first true intel reveals an independent's plan for little gain.
                    const progress = this.intelCount(actor, '紅') + this.intelCount(actor, '藍');
                    if (target.i === actor.i && color !== '黑' && progress < D.soyIntelGoal - 1 &&
                        this.roundNo < this.roundLimit && (this.roundNo <= 1 || this.intelCount(actor, '黑') < 2)) return -1;
                } else {
                    const win = this.oneFromWin(target, actor.role, color) && this.credibleWinningAlly(actor, target);
                    if (win) return this.ghostPlacementValue(actor, target, id) + (target === actor ? 1 : 0);
                    const ally = this.ally(actor, target);
                    // 鬼手 itself can hit the intended victim. A relay through Ma
                    // adds a friendly black and another 擊殺 window for no gain.
                    if (color === '黑' && (ally || this.canUseReceiptSkill(target, '英雄本色') &&
                        this.blackOpponentChance(actor.role, this.roleProbs(actor)[target.i]) < 0.65)) return -1;
                    // Keep the one use even if the right color has not been drawn yet.
                    if (this.readyToPlace(actor) && this.roundNo < this.roundLimit) {
                        const kill = color === '黑' && !ally && this.blackFinishPriority(actor, target) >= 0.65;
                        if (!kill || this.hasWinningPlacement(actor)) return -1;
                    }
                }
            }
            let value = this.ghostPlacementValue(actor, target, id);
            if (this.rulesVersion >= 85 && color === '黑' && value > 0 && actor.role !== soyRole &&
                this.canUseReceiptSkill(target, '英雄本色') && this.ally(actor, target)) {
                // The same third black can be stopped by 狙擊 through either route.
                // Prefer placing it directly over leaving an extra black on an ally for a draw.
                const odds = this.roleProbs(actor);
                const rivals = this.alivePlayers().filter(q => q !== target && q.hero !== '偽造師' &&
                    this.intelCount(q, '黑') === 2 && this.blackOpponentChance(actor.role, odds[q.i]) >= 0.65);
                if (rivals.length) {
                    const direct = Math.max(0, ...rivals.map(q => this.ghostPlacementValue(actor, q, id)));
                    const extraBlack = this.blackReceiptValue(actor, target, undefined, undefined, false, { projectHeroic: false });
                    value = Math.min(value, direct + Math.min(0, extraBlack));
                }
            }
            if (this.rulesVersion >= 23 && (this.rulesVersion >= 54 ? this.oneFromWin(target, actor.role, color) : color === campColors[actor.role] && this.intelCount(target, color) === 2)) {
                // A mistaken third spends the only placement without winning.
                value -= (1 - this.allyProb(actor, target)) * factionWinValue / 2;
            }
            return fromHand ? value - this.handKeepValue(actor, id, true) * 0.4 : value;
        }

        *playLegacySearch(actor, victim) {
            const limited = this.rulesVersion >= 108;
            if (limited && actor.usedOnce.搜取) return;
            // Create an ordinary intel copy only after both choices. Like 鬼手,
            // it can be sniped, trigger receipt skills or be taken by 偷天.
            const faces = colors.map(color => this.cards.find(c => c.name === '直達情報' && c.color === color));
            const options = this.alivePlayers().map(q => {
                const scores = faces.map(c => this.ghostCardValue(actor, q, c.id, false));
                return choice(q.i, q.hero, Math.max(...scores), { target: q.i });
            });
            options.push(choice('pass', '略過【搜取】', 0));
            const key = yield* this.ask(actor, '【搜取】' + (limited ? '每局限一次。' : '') +
                victim.hero + '陣亡，選一人新增情報（可選自己）。', options);
            if (!key || key === 'pass') return;
            const target = this.players[Number(key)];
            const choices = faces.map(c => choice(c.color, colorLabel(c.color), this.ghostCardValue(actor, target, c.id, false),
                { receiptCount: this.receiptCount(target, c.color, actor.i) }));
            choices.push(choice('pass', '略過【搜取】', 0));
            const color = yield* this.ask(actor, '【搜取】選擇放在' + target.hero + '面前的情報顏色。', choices);
            if (!color || color === 'pass') return;
            const id = this.copyCard(faces.find(c => c.color === color).id);
            // Spend the use before 狙擊 or a third black can trigger another death.
            if (limited) actor.usedOnce.搜取 = true;
            this.event('skill', actor, actor.hero + '發動【搜取】，在' + target.hero + '面前新增一張情報',
                { skill: '搜取', target: target.i, targets: [target.i], card: id, placing: true });
            this.recordDirectedIntel(actor.i, target.i, color);
            yield* this.receiveIntel(target, id, actor);
        }

        *playGhostHand(actor) {
            const skill = this.placementSkill(actor);
            if (!skill || !this.canUseLimited(actor, skill)) return;
            const targets = this.skillTargets(actor, skill).filter(q => this.placeableCards(actor, q, skill).length);
            const prompt = this.canPlaceOnSelf(skill) ? '【' + skill + '】選擇接收情報的存活角色（可選自己）。' :
                this.skillNumbers?.鬼手.third === false ? '【鬼手】選一名其他存活角色。不能放他的第三張同色情報。' : '【鬼手】請選擇接收情報的其他存活角色';
            const target = yield* this.chooseTargetFor(actor, prompt, targets,
                (q) => Math.max(...this.placeableCards(actor, q, skill).map((id) => this.ghostCardValue(actor, q, id))), {
                    blackAttack: true,
                    harmfulTarget: (q, score) => q.hero !== '偽造師' && !this.ally(actor, q) &&
                        this.placeableCards(actor, q, skill).some(id => this.cards[id].color === '黑' && this.ghostCardValue(actor, q, id) === score)
                });
            if (!target) return;
            const opts = this.placeableCards(actor, target, skill).map((id) => choice(id, this.cardSummary(id), this.ghostCardValue(actor, target, id),
                { card: id, placeAt: target.i }));
            opts.push(choice('cancel', '取消發動', -100));
            const key = yield* this.ask(actor, '【' + skill + '】選一張手牌直接置入' + target.hero + '的情報區', opts);
            if (!key || key === 'cancel') return;
            const id = Number(key);
            if (this.skillNumbers) this.noteSkillUse(actor, skill);
            else actor.usedOnce[skill] = true;
            actor.hand.splice(actor.hand.indexOf(id), 1);
            this.revealHero(actor, skill);
            this.event('skill', actor, actor.hero + '以【' + skill + '】將' + this.cardSummary(id) + '置於' + target.hero + '面前',
                { skill, target: target.i, targets: [target.i], card: id, placing: true });
            this.recordDirectedIntel(actor.i, target.i, this.cards[id].color);
            yield* this.receiveIntel(target, id, actor);
            const draw = this.skillNumbers?.鬼手.draw;
            if (draw && actor.alive && !this.winner) yield* this.drawCards(actor, draw);
        }

        *playSniper(actor, receipt) {
            if (this.rulesVersion >= 12 ? !this.canUseLimited(actor, '狙擊', receipt) : !actor.concealed) return false;
            const separateUses = this.rulesVersion >= 18;
            const limit = separateUses || (this.rulesVersion >= 12 && this.rulesVersion < 16) ? 1 : 2;
            let target;
            for (let k = 0; k < limit && !this.winner; k++) {
                if (!target || this.rulesVersion >= 16) {
                    const targets = this.sniperTargets(actor);
                    if (!targets.length) return k > 0;
                    const tOpts = targets.map((q) => choice(q.i, q.hero + '（情報 ' + q.intel.length + ' 張）',
                        this.sniperTargetScore(actor, q, receipt), { target: q.i }));
                    tOpts.push(k ? choice('done', '結束【狙擊】', 2.5) : choice('cancel', '取消', -100));
                    let prompt = k ? '【狙擊】第二張情報要燒誰的？可以選同一人，也可以結束。' : '【狙擊】選擇要燒毀情報的目標角色';
                    if (separateUses) {
                        prompt = '【狙擊】點選持有情報的角色，可以選自己。本局剩 ' + actor.sniperUsesLeft + ' 次。';
                    } else if (this.rulesVersion >= 17) {
                        prompt = k ? '【狙擊】已燒毀' + target.hero + '的一張情報。第二張可換人，請點選有情報的角色。' :
                            '【狙擊】請點選第一張情報的持有人。兩張可以分開燒。';
                    }
                    const pick = yield* this.ask(actor, prompt, tOpts, {
                        harmfulTarget: (q, score) => q.intel.some(id => (this.cards[id].color !== '黑' || q.hero === '偽造師') &&
                            this.sniperCardBurnScore(actor, q, id, undefined, receipt) === score)
                    });
                    if (!pick || pick === 'cancel' || pick === 'done') return k > 0;
                    target = this.players[Number(pick)];
                    if (this.rulesVersion < 12) this.revealHero(actor, '狙擊');
                }
                const burnable = this.burnableIntel(target, null, '狙擊', actor);
                if (!burnable.length) break;
                const cOpts = burnable.map((id) => {
                    const card = this.cards[id];
                    return choice(
                        String(id),
                        '燒毀【' + (card.advanced ? card.name : colorLabel(card.color) + '·' + (card.placedBy || card.name)) + '】' +
                            (card.sniperCost ? '（消耗 ' + card.sniperCost + ' 次）' : '') +
                            (id === receipt?.card.id ? card.sniperOnly ? '（剛追加）' : '（剛收下）' : ''),
                        this.sniperCardBurnScore(actor, target, id, undefined, receipt),
                        { card: id }
                    );
                });
                if (k > 0) cOpts.push(choice('done', '結束燒毀', 2.5));
                if (this.rulesVersion >= 12 && k === 0) cOpts.push(choice('cancel', '取消發動', -100));
                const cPick = yield* this.ask(
                    actor,
                    separateUses ? '【狙擊】從' + target.hero + '面前選一張情報燒毀。' :
                        this.rulesVersion >= 16 ? '【狙擊】從' + target.hero + '面前選一張情報燒毀（第 ' + (k + 1) + '／2 張）。' :
                        '【狙擊】選擇要燒毀' + target.hero + '的第 ' + (k + 1) + ' 張情報',
                    cOpts
                );
                if (cPick === 'cancel') return false;
                if (!cPick || cPick === 'done') break;
                const burned = this.burnWithSniper(actor, target, Number(cPick), receipt);
                const draw = this.skillNumbers?.狙擊.draw;
                if (burned && draw) yield* this.drawCards(actor, draw);
            }
            return true;
        }

        burnWithSniper(actor, target, remId, receipt) {
            const card = this.cards[remId], separateUses = this.rulesVersion >= 18;
            if (!target.intel.includes(remId) || !this.canRemoveIntel(remId, '狙擊', target, actor)) return false;
            if (this.rulesVersion >= 12) {
                if (!separateUses) actor.usedOnce.狙擊 = true;
                this.revealHero(actor, '狙擊');
            }
            const burnedCol = card.color;
            if (this.rulesVersion >= 25 && actor.ai) this.observeSupport(actor, target, '狙擊', remId, receipt);
            if (!this.removeIntelCard(target, remId, true, '狙擊', actor)) return false;
            if (separateUses) actor.sniperUsesLeft -= card.sniperCost || 1;
            const clues = this.publicClues[actor.i];
            // Removing wild or mixed-color victory progress does not identify the sniper's own color.
            const ordinaryBurn = !this.specialScoringColor(target, burnedCol);
            if (ordinaryBurn && this.rulesVersion >= 13 && burnedCol !== '黑') {
                const newEvidence = this.rulesVersion >= 21 ? !clues.sniperColors.has(burnedCol) : actor !== target;
                if (newEvidence) {
                    if (this.rulesVersion >= 21) clues.sniperColors.add(burnedCol);
                    const oppositeCamp = campRoles[1 - colors.indexOf(burnedCol)];
                    if (this.rulesVersion < 25 || !actor.ai) {
                        clues.roleEvidence[oppositeCamp] += colorLogOdds;
                        if (this.rulesVersion >= 15) clues.roleEvidence.打醬油 += Math.log(0.5 / (1 - favoredColorChance));
                    }
                }
            } else if (ordinaryBurn && actor !== target) {
                if (burnedCol === '黑') clues.helpful[target.i] += 1.5;
                else clues.hostile[target.i] += 1.6;
            }
            const burnedCard = this.rulesVersion >= 42 ? this.cardSummary(remId) : '【' + colorLabel(burnedCol) + '】';
            this.event(
                'burn',
                actor,
                actor.hero + '以【狙擊】燒毀了' + target.hero + '面前的' + burnedCard +
                    (card.sniperCost ? '（消耗 ' + card.sniperCost + ' 次，本局剩 ' + actor.sniperUsesLeft + ' 次）' :
                        separateUses ? '（本局剩 ' + actor.sniperUsesLeft + ' 次）' : ''),
                { card: remId, target: target.i, targets: [target.i], ...(this.rulesVersion >= 114 ? { skill: '狙擊' } : {}) }
            );
            return true;
        }

        *resolveLock(actor, cardId, target, viaSkill = '') {
            if (viaSkill === '換日') actor.usedTurn.換日 = true;
            this.event(
                'card',
                actor,
                actor.hero + (viaSkill ? '以【' + viaSkill + '】' : '') + '對' + target.hero + '打出【鎖定】',
                { card: cardId, as: '鎖定', skill: viaSkill || undefined, target: target.i, targets: [target.i] }
            );
            yield* this.triggerJiuji(target, '鎖定');
            if (this.winner || !target.alive) return;
            if (yield* this.askNullify(actor, cardId, '鎖定', target)) return;
            this.lockedSeats.add(target.i);
            this.luredSeats.delete(target.i);
            this.event('lock', actor, target.hero + '本回合已被【鎖定】，情報傳至面前時必須接收', {
                target: target.i,
                targets: [target.i]
            });
            yield* this.triggerPerfume(actor, '鎖定');
        }

        rememberProbeClue(viewer, subject, role, excludedRole) {
            const prior = viewer.probeResults.get(subject.i);
            const excluded = [...new Set([...(prior?.excluded || []), ...(excludedRole ? [excludedRole] : [])])];
            if (this.rulesVersion >= 80 && campRoles.every(r => excluded.includes(r))) role = soyRole;
            const result = { id: this.sequence + 1, role: role || prior?.role || null, excluded };
            viewer.probeResults.set(subject.i, { ...result, history: [...(prior?.history || []), result] });
        }

        recordProbeResult(actor, target, missedRole, history) {
            if (this.rulesVersion >= 25 && actor.ai)
                this.observedProbes[actor.i].set(target.i, history || policy.probeHistory(this, actor, target, this.policyCounts));
            this.rememberProbeClue(actor, target, missedRole ? null : target.role, missedRole);
        }

        probeEvent(kind, actor, target, text, detail = {}, missedRole = null, history = null, handEffect = null) {
            const played = kind === 'card';
            const player = played ? actor : target;
            if (this.rulesVersion < 9) return this.event(kind, player, text, detail);
            if (!played && this.rulesVersion >= 15) {
                this.recordProbeResult(actor, target, missedRole, history);
                if (this.rulesVersion >= 39 && target.ai && !this.isBlocker(target) && handEffect) {
                    const same = handEffect === 'draw';
                    this.rememberProbeClue(target, actor, same ? target.role : null, same ? null : target.role);
                }
            } else if (!played && !actor.probeResults.has(target.i)) {
                actor.probeResults.set(target.i, { role: target.role, id: this.sequence + 1 });
            }
            const id = played ?
                this.event(kind, player, actor.hero + '對' + target.hero + '使用【試探】', { as: '試探', target: target.i, targets: [target.i] }) :
                this.event(kind, player, '對' + target.hero + '的【試探】已結算', { target: target.i });
            actor.probeEvents.set(id, { ...detail, text: '【僅你可見】' + text });
            return id;
        }

        *resolveInquiry(actor, cardId, target) {
            // Observers know the actor learned the full role, whatever that role is.
            this.recordProbeResult(actor, target, null, this.rulesVersion >= 32 ? true : this.factions.map(() => [0, 0]));
            const id = this.event('skill', actor, actor.hero + '以【退回】發動【探底】，查驗' + target.hero + '的陣營',
                { skill: '探底', card: cardId, target: target.i, targets: [target.i] });
            actor.probeEvents.set(id, { text: '【僅你可見】你以【探底】查明' + target.hero + '的陣營是【' + target.role + '】。' });
            yield* this.drawCards(actor, this.interrogationDrawCount);
        }

        recastProbe(actor, cardId) {
            if (this.rulesVersion < 80 || this.phase !== '佈局' || this.turn !== actor.i || !actor.alive ||
                this.cards[cardId]?.name !== '試探' || !this.discardHandCard(actor, cardId)) return false;
            // Recasting bypasses both card-use and draw triggers, including 調香.
            this.draw(actor, 1, true);
            this.event('recast', actor, actor.hero + '重鑄了一張【試探】');
            return true;
        }

        *resolveConditionalProbe(actor, cardId, target) {
            const card = this.cards[cardId], spec = probeKinds[card.probe];
            const inspect = card.name === '退回' && this.canExchangeProbe(actor);
            if (!actor.alive || !target?.alive || target === actor || (!spec && !inspect)) return;
            actor.usedTurn.試探 = (actor.usedTurn.試探 || 0) + 1;
            const use = { as: '試探', target: target.i, targets: [target.i] };
            // A printed ID also identifies the condition. Keep it out of the public event.
            if (inspect) {
                policy.observeProbe(this, actor.i, target.i, 'inspect');
                this.rememberProbeClue(actor, target, target.role);
                const id = this.event('card', actor, actor.hero + '以【退回】查驗了' + target.hero + '的陣營',
                    { ...use, skill: '探底' });
                actor.probeEvents.set(id, { card: cardId, text: '【僅你可見】你以【退回】查明' + target.hero + '是【' + target.role + '】。' });
            } else {
                const id = this.event('card', actor, actor.hero + '對' + target.hero + '使用【試探】', use);
                actor.probeEvents.set(id, { card: cardId, effect: card.shortRule,
                    text: '【僅你可見】你對' + target.hero + '使用【' + card.probeTitle + '】' });
            }
            if (this.hasSkill(target, '城府')) yield* this.drawForSkill(target, '城府', 2);
            yield* this.triggerJiuji(target, '試探');
            if (this.winner || !target.alive) return;
            if (!inspect) {
                const match = target.role === spec.targetRole;
                let outcome = 'none';
                if (match && spec.effect === 'draw' && this.handSpace(target)) {
                    const got = yield* this.drawCards(target, 1, { silent: true });
                    if (got.length) outcome = 'draw';
                } else if (match && spec.effect === 'discard' && target.hand.length) {
                    const options = target.hand.map(id => choice(id, '棄置 ' + this.cardSummary(id),
                        5 - this.discardKeepValue(target, id, 0, { probe: actor }) + (this.cards[id].color === '黑' ? 1.5 : 0), { card: id }));
                    const drop = yield* this.ask(target, '請為【試探】自選棄一張手牌', options);
                    if (this.discardHandCard(target, Number(drop))) outcome = 'discard';
                }
                policy.observeProbe(this, actor.i, target.i, outcome);
                this.rememberProbeClue(actor, target, match ? spec.targetRole : null, match ? null : spec.targetRole);
                const text = target.hero + ({ draw: '摸了一張牌', discard: '棄了一張手牌', none: '沒有反應' })[outcome];
                const id = this.event('probe', target, text, { actor: actor.i, target: target.i, outcome });
                actor.probeEvents.set(id, { text: text + '。【僅你可見】' + target.hero +
                    (match ? '是' : '不是') + '【' + spec.targetRole + '】。' });
            }
            yield* this.finishProbe(actor, target);
        }

        *resolveProbe(actor, cardId, target) {
            if (this.rulesVersion >= 80) return yield* this.resolveConditionalProbe(actor, cardId, target);
            const c = this.cards[cardId];
            const unified = this.rulesVersion >= 32;
            const spec = probeKinds[c.probe];
            const count = this.probeEffectCount(actor);
            const converted = c.name === '退回' && (count === 2 || this.canExchangeProbe(actor));
            const title = converted ? '試探' : c.probeTitle || c.name;
            const privateProbe = this.rulesVersion >= 9;
            // Snapshot the choice before any reveal, rescue or draw changes the public information.
            const history = this.rulesVersion >= 25 && actor.ai ? policy.probeHistory(this, actor, target, this.policyCounts) : null;
            actor.usedTurn.試探 = (actor.usedTurn.試探 || 0) + 1;
            const condition = count === 2 ? D.skillsForVersion(this.rulesVersion).拷問 : converted ? D.actionDescriptionsForVersion(this.rulesVersion).試探 : unified ? c.shortRule :
                target.hero + '若是' + spec.targetRole + '，由他' + (spec.effect === 'draw' ? '摸一張牌' : '棄一張手牌');
            this.probeEvent('card', actor, target, actor.hero + '對' + target.hero + (converted ? '以【退回】當作' : '打出') + '【' + title + '】' +
                (this.rulesVersion >= 7 ? '。' + condition + (unified ? '' : '。') : ''), {
                card: cardId,
                as: '試探',
                target: target.i,
                targets: [target.i], ...(this.rulesVersion >= 7 ? { effect: condition } : {})
            });
            if (this.rulesVersion >= 16 && this.hasSkill(target, '城府')) yield* this.drawForSkill(target, '城府', 2);
            yield* this.triggerJiuji(target, '試探');
            if (this.winner || !target.alive) return;
            if (yield* this.askNullify(actor, cardId, title, target)) return;

            if (this.rulesVersion < 16 && !target.concealed && this.hasSkill(target, '城府')) {
                const ans = yield* this.ask(
                    target,
                    '【城府】你可以無視試探限制，選擇摸一張牌或略過',
                    [choice('draw', '【城府】摸一張牌', this.rulesVersion >= 5 && !this.drawableCount(target, 1) ? 0 : 8), choice('skip', '【城府】略過不動作', 1)]
                );
                if (ans === 'draw') {
                    this.event('skill', target, target.hero + '發動【城府】' + (this.rulesVersion < 5 ? '，從容摸了 1 張牌' : ''), { skill: '城府' });
                    yield* this.drawCards(target, 1);
                } else {
                    this.event('skill', target, target.hero + '發動【城府】，略過本次試探', { skill: '城府' });
                }
            } else if (unified || target.role === spec.targetRole) {
                if (!privateProbe) this.publicClues[target.i].confirmed = spec.targetRole;
                const resultPrefix = unified ? '你查明' + target.hero + '的陣營是【' + target.role + '】，' :
                    this.rulesVersion >= 7 ? target.hero + '的身分確認為' + spec.targetRole + '，' :
                    target.hero + '符合【' + spec.targetRole + '】試探條件，';
                const draws = unified ? (this.rulesVersion >= 54 || actor.role !== soyRole) && target.role === actor.role : spec.effect === 'draw';
                if (this.rulesVersion >= 39 && target.ai) {
                    // Observers can model what the recipient could learn, without seeing which effect happened.
                    const received = this.receivedProbes[target.i], prior = received.get(actor.i);
                    received.set(actor.i, {
                        draw: prior?.draw || this.drawableCount(target, count) > 0,
                        discard: prior?.discard || target.hand.length > 0
                    });
                }
                if (draws) {
                    const got = yield* this.drawCards(target, count, { silent: privateProbe });
                    const result = this.rulesVersion < 5 || got.length ? '摸了 ' + (got.length || 1) + ' 張牌' :
                        this.handSpace(target) ? '牌庫已空' : '手牌已滿' + D.handLimitLabel(this.handLimit);
                    this.probeEvent('probe', actor, target, resultPrefix + result, {
                        target: target.i
                    }, null, history, got.length || this.hasSkill(target, '調香') ? 'draw' : null);
                } else if (target.hand.length > 0) {
                    const limit = Math.min(count, target.hand.length);
                    for (let i = 0; i < limit; i++) {
                        const dOpts = target.hand.map(id => choice(id, '棄置 · ' + this.cardSummary(id),
                            5 - this.discardKeepValue(target, id, 0, { probe: actor }) + (this.cards[id].color === '黑' ? 1.5 : 0), { card: id }));
                        const prompt = count === 2 ? '六姐【拷問】請為【試探】棄置手牌（第 ' + (i + 1) + ' / ' + limit + ' 張）' :
                            privateProbe ? '請為【試探】棄置一張手牌' : '你身為' + target.role + '，須依試探棄置 1 張手牌';
                        const dropId = yield* this.ask(target, prompt, dOpts);
                        if (!this.discardHandCard(target, Number(dropId))) return;
                    }
                    this.probeEvent('probe', actor, target, resultPrefix + '棄置了 ' + limit + ' 張手牌', { target: target.i }, null, history, 'discard');
                } else {
                    this.probeEvent('probe', actor, target, this.rulesVersion >= 7 ? resultPrefix + '手上無牌可棄' :
                        target.hero + '符合【' + spec.targetRole + '】試探條件，但沒有手牌可棄置', {}, null, history);
                }
            } else {
                const other = spec.targetRole === campRoles[0] ? campRoles[1] : campRoles[0];
                if (!privateProbe) {
                    this.publicClues[target.i].excluded.add(spec.targetRole);
                    if (this.rulesVersion >= 3) this.publicClues[target.i].confirmed = other;
                }
                const text = this.rulesVersion >= 15 ? target.hero + '不符合【' + spec.targetRole + '】的試探條件' :
                    this.rulesVersion >= 7 ? target.hero + '的身分確認為' + other + '，本次試探到此結束' :
                    target.hero + '不符【' + spec.targetRole + '】試探條件，' + (this.rulesVersion >= 3 ? '確認為' + other : '無反應');
                this.probeEvent('probe', actor, target, text, {}, spec.targetRole, history);
            }

            yield* this.finishProbe(actor, target);
        }

        *finishProbe(actor, target) {
            if (this.canInterrogate(actor, target)) {
                const take = this.interrogationCount(actor, target.hand.length);
                if (take) {
                    const draws = this.rulesVersion >= 63 ? this.interrogationDrawCount : 0;
                    const bonus = Math.min(draws, this.handSpace(actor) - take, this.drawStock);
                    const ans = yield* this.ask(actor, '【拷問】要隨機抽取' + target.hero + '的 ' + take + ' 張手牌' + (draws ? '，再摸兩張牌' : '') + '嗎？', [
                        choice('yes', '發動【拷問】', this.theftValue(actor, target, take) + 3.5 * bonus),
                        choice('pass', '略過', 0.5)
                    ]);
                    if (ans === 'yes') {
                        const stolen = this.stealHandCards(actor, target, '拷問', take);
                        if (stolen && this.rulesVersion >= 62) target.lastInterrogatedTurn = this.turnNo;
                        if (stolen && draws) {
                            if (this.rulesVersion < 81) actor.lastInterrogationTurn = this.turnNo;
                            yield* this.drawCards(actor, draws);
                        }
                    }
                }
            } else if (this.canDrawForInterrogation(actor)) {
                actor.lastInterrogationDrawTurn = this.turnNo;
                yield* this.drawForSkill(actor, '拷問', 1);
            } else if (this.rulesVersion === 16 && this.hasSkill(actor, '拷問')) {
                const count = this.drawableCount(actor, 2);
                if (count) {
                    const key = yield* this.ask(actor, '【試探】已結算，是否發動【拷問】摸 ' + count + ' 張牌？', [
                        choice('yes', '發動【拷問】', 8), choice('pass', '略過', 0)
                    ]);
                    if (key === 'yes') yield* this.drawForSkill(actor, '拷問', 2);
                }
            } else if (this.rulesVersion < 59 && this.hasSkill(actor, '拷問') && this.handSpace(actor) > 0 && target.alive && target.hand.length > 0) {
                const bonusDraw = this.rulesVersion >= 17;
                const count = bonusDraw ? Math.min(this.interrogationDrawCount, this.handSpace(actor) - 1, this.drawStock) : 0;
                const prompt = bonusDraw ? '【拷問】可隨機抽取' + target.hero + '一張手牌，再從牌庫摸牌（本次可摸 ' + count + ' 張）。是否發動？' :
                    '是否發動【拷問】抽取' + target.hero + '一張手牌？';
                const ans = yield* this.ask(
                    actor, prompt,
                    [
                        choice('yes', bonusDraw ? '發動【拷問】' : '發動【拷問】抽牌', (this.allyProb(actor, target) >= 0.62 ? -4 : 8) + 3.5 * count),
                        choice('pass', '略過', 0)
                    ]
                );
                if (ans === 'yes' && this.takeRandomHandCard(actor, target)) {
                    this.event('skill', actor, actor.hero + '發動【拷問】，抽取了' + target.hero + ' 1 張手牌', {
                        skill: '拷問',
                        target: target.i,
                        targets: [target.i]
                    });
                    if (bonusDraw) yield* this.drawCards(actor, this.interrogationDrawCount);
                    this.checkVictory();
                }
            }

            for (const listener of this.orderFrom(actor.i, 1)) {
                if (!this.hasSkill(listener, '隔牆有耳') || !listener.alive || this.winner) continue;
                if (this.rulesVersion >= 16) {
                    if (this.rulesVersion >= 32 && this.rulesVersion < 80) {
                        if (listener.lastEavesdropTurn === this.turnNo) continue;
                        listener.lastEavesdropTurn = this.turnNo;
                    }
                    this.noteSkillUse(listener, '隔牆有耳');
                    yield* this.drawForSkill(listener, '隔牆有耳', 1);
                    continue;
                }
                const canDraw = this.rulesVersion < 5 || this.drawableCount(listener, 1) > 0;
                const effect = canDraw ? '摸一張牌，再棄一張手牌' : '本次可摸 0 張，仍須棄一張手牌或燒毀自身異色真情報';
                const ans = yield* this.ask(
                    listener,
                    '場上結算了【試探】，是否發動【隔牆有耳】（' + effect + '）？',
                    [choice('yes', '發動【隔牆有耳】', canDraw ? 6 : -1), choice('pass', '略過', 0)]
                );
                if (ans === 'yes') {
                    this.event('skill', listener, listener.hero + '發動【隔牆有耳】', { skill: '隔牆有耳' });
                    yield* this.drawCards(listener, 1);
                    if (listener.hand.length > 0) {
                        const opts = listener.hand.map((id) =>
                            choice(
                                'drop/' + id,
                                '棄置手牌 · ' + this.cardSummary(id),
                                5 - this.handKeepValue(listener, id, true) + (this.cards[id].color === '黑' ? 1.5 : 0),
                                { card: id }
                            )
                        );
                        const wrongTrue = listener.intel.filter(
                            (id) => this.cards[id].color !== '黑' && this.cards[id].color !== this.ownColor(listener)
                        );
                        const burnScore = listener.role === '打醬油' ? -10 : 7.5;
                        for (const wid of wrongTrue) {
                            opts.push(
                                choice('burn/' + wid, '燒毀面前異色情報 · ' + colorLabel(this.cards[wid].color), burnScore, {
                                    card: wid
                                })
                            );
                        }
                        const pick = yield* this.ask(listener, '【隔牆有耳】請棄置一張手牌或燒毀一張自身真情報', opts);
                        if (pick?.startsWith('burn/')) {
                            this.removeIntelCard(listener, Number(pick.split('/')[1]), true);
                        } else if (pick?.startsWith('drop/')) {
                            this.discardHandCard(listener, Number(pick.split('/')[1]));
                        }
                    }
                }
            }
        }

        *resolveZhenwei(actor, cardId) {
            const effect = '從' + actor.hero + '起逆時針分配情報，每人一張' +
                (this.rulesVersion >= 94 && this.rulesVersion < 101 ? '。只可發動【狙擊】，不觸發其他技能' : '');
            this.event('card', actor, actor.hero + '打出【真偽莫辨】' + (this.rulesVersion >= 7 ? '，' + effect : '！'), {
                card: cardId, as: '真偽莫辨', ...(this.rulesVersion >= 7 ? { effect } : {})
            });
            if (yield* this.askNullify(actor, cardId, '真偽莫辨', null)) return;
            const order = this.orderFrom(actor.i, 1);
            const pool = [];
            for (let k = 0; k < order.length; k++) {
                const top = this.takeFromPile();
                if (top != null) pool.push(top);
            }
            this.shuffle(pool);
            this.event('zhenwei', actor, '【真偽莫辨】翻出 ' + pool.length + ' 張牌，' +
                (this.rulesVersion >= 7 ? '洗勻後從' + actor.hero + '起，依序發給存活角色' : '依逆時針序成為各家情報'));
            for (const recipient of order) {
                if (!pool.length || this.winner) break;
                if (!recipient.alive) continue;
                const dealt = pool.pop();
                if (this.rulesVersion >= 26 && this.rulesVersion < 94 && (this.rulesVersion < 51 || recipient === order[0]) && this.hasSkill(actor, '陰謀'))
                    yield* this.stealRandomHand(actor, '陰謀');
                yield* this.receiveIntel(recipient, dealt, actor, { dealtRandomly: true });
            }
            this.discard.push(...pool);
        }

        // Old recordings asked for interventions before the holder decided whether to accept.
        *transitIntervene() {
            const tr = this.transit;
            if (!tr || this.winner) return 'none';
            for (const responder of this.orderFrom(tr.holder, 1)) {
                if (!responder.alive || this.winner) continue;
                const opts = [];
                const holderP = this.players[tr.holder];
                const intercepts = responder.hand.filter((id) => this.cards[id].name === '截獲');
                if (intercepts.length && responder.i !== tr.sender && !(tr.holder === responder.i && tr.intercepted)) {
                    const gain = responder.i === tr.holder ? 0 : this.transitActionValue(responder, responder, '截獲');
                    for (const id of intercepts) {
                        opts.push(choice('intercept/' + id, '截獲 · ' + this.cardSummary(id),
                            gain - this.handKeepValue(responder, id, true) - 1, { card: id }));
                    }
                }

                const lures = responder.hand.filter((id) => this.cards[id].name === '調虎離山');
                if (lures.length && holderP.alive && tr.holder !== tr.sender && !this.lockedSeats.has(tr.holder) && !tr.forced) {
                    const gain = responder.i === tr.holder ? 0 : this.transitActionValue(responder, responder, '調虎離山');
                    for (const id of lures) {
                        opts.push(choice('lure/' + id + '/' + tr.holder, '調虎離山跳過' + holderP.hero + ' · ' + this.cardSummary(id),
                            gain - this.handKeepValue(responder, id, true) - 1, { card: id, target: tr.holder }));
                    }
                }

                // 燒毀 (save self/ally if holding 2 black intel)
                const urgentTargets = this.alivePlayers().filter((q) => this.intelCount(q, '黑') >= 2);
                if (urgentTargets.length) {
                    for (const id of responder.hand.filter((cid) => this.cards[cid].name === '燒毀')) {
                        for (const q of urgentTargets) {
                            const s = this.burnTargetScore(responder, q) - this.handKeepValue(responder, id, true) * 0.3;
                            opts.push(
                                choice('burn/' + id + '/' + q.i, '燒毀' + q.hero + '黑情報 · ' + this.cardSummary(id), s, {
                                    card: id,
                                    target: q.i
                                })
                            );
                        }
                    }
                }
                if (!opts.length) continue;
                opts.push(choice('pass', '不干預', 3.5));
                const ans = yield* this.ask(
                    responder,
                    '情報正傳至' + holderP.hero + '面前，是否打出【截獲】／【調虎離山】／【燒毀】？',
                    opts
                );
                if (!ans || ans === 'pass') continue;
                if (ans.startsWith('burn/')) {
                    const [, idStr, tiStr] = ans.split('/');
                    yield* this.playBurnDirect(responder, Number(idStr), Number(tiStr));
                    continue;
                }
                if (ans.startsWith('lure/')) {
                    const [, idStr, tiStr] = ans.split('/');
                    const cid = Number(idStr),
                        target = this.players[Number(tiStr)];
                    this.discardHandCard(responder, cid);
                    this.event('card', responder, responder.hero + '對' + target.hero + '打出【調虎離山】', {
                        card: cid,
                        as: '調虎離山',
                        target: target.i,
                        targets: [target.i]
                    });
                    if (!(yield* this.askNullify(responder, cid, '調虎離山', target))) {
                        this.luredSeats.add(target.i);
                        this.event('lure', responder, target.hero + '被【調虎離山】，本回合略過情報傳遞', {
                            target: target.i,
                            targets: [target.i]
                        });
                        yield* this.triggerPerfume(responder, '調虎離山');
                        return 'lured';
                    }
                }
                if (ans.startsWith('intercept/')) {
                    const cid = Number(ans.split('/')[1]);
                    this.discardHandCard(responder, cid);
                    this.event('card', responder, responder.hero + '打出【截獲】攔截傳遞中的情報！', {
                        card: cid,
                        as: '截獲'
                    });
                    if (!(yield* this.askNullify(responder, cid, '截獲', null))) {
                        this.recordReceiptClue(tr, responder, this.transitRoute(tr), true, true);
                        tr.holder = responder.i;
                        tr.forced = true;
                        tr.intercepted = true;
                        this.event('intercept', responder, responder.hero + '成功【截獲】情報，移至自己面前！', {
                            target: responder.i
                        });
                        return 'intercepted';
                    }
                }
            }
            return 'none';
        }

        *swapIntel(p, id, tr) {
            if (tr.protectedFromSwap) return;
            const old = tr.cardId;
            // Everyone saw who had looked at the card, and the original is discarded face up.
            if (this.rulesVersion >= 139) tr.swapSeen = this.transitColor(tr, p.i);
            const decision = this.rulesVersion >= 25 && p.ai ? this.swapChoiceEvidence(p, tr) : null;
            this.recordRevealedIntel(tr);
            if (this.rulesVersion >= 7) tr.choiceEvidence = decision || this.swapChoiceEvidence(p, tr);
            this.discard.push(this.cards[old].printedId ?? old);
            p.hand.splice(p.hand.indexOf(id), 1);
            tr.cardId = id;
            tr.faceUp = false;
            delete tr.publicColor;
            tr.knownTo = [p.i];
            tr.receiptClues = [];
            delete tr.declined;
            tr.swappedBy = p.i;
            if (this.rulesVersion >= 111) tr.swapTarget = tr.holder;
            delete tr.informedClaim;
            delete tr.suyiUsed;
            if (this.rulesVersion >= 7) {
                tr.colorClues = [];
                tr.previousColor = this.cards[old].color;
                delete tr.previousHolder;
            }
            const holder = this.players[tr.holder];
            const discarded = this.cards[old];
            const printed = this.cards[discarded.printedId ?? old];
            const face = discarded.printedId == null ? '牌面' + printed.delivery : '原牌為' + printed.color + '色' + printed.delivery;
            const reconsider = this.canReconsiderSwap(holder, p, tr);
            const effect = '原情報：' + D.originalIntelText(discarded) + '（' + face + '，公開棄置） → 換入暗牌（' + D.unknownColor + '），' +
                (reconsider ? holder.hero + '可查看後改為拒收' : '仍由' + holder.hero + '待收');
            const text = this.rulesVersion >= 7 ? p.hero + '使用【調包】。' + effect + '。' :
                p.hero + '用【調包】換掉' + holder.hero + '面前的情報，原牌' + this.cardSummary(old) + '公開棄置，新牌蓋著待收';
            this.event('swap', p, text, { discarded: old, target: holder.i, as: '調包', ...(this.rulesVersion >= 7 ? { effect } : {}) });
            yield* this.afterInterference(p, tr, '調包');
            // Give the reader a private decision before the next contest response.
            if (reconsider) this.phase = '傳遞';
            yield* this.autoQuickDecrypt(holder, tr);
            if (reconsider && this.transit === tr && !this.winner) {
                const decision = yield* this.holderDecide(holder, this.players[tr.sender], tr.visited, true);
                if (decision === 'rejected') {
                    // Skip this seat like 調虎離山, even if 退回 later reverses
                    // the route. The reader has not played an interference card.
                    this.luredSeats.add(holder.i);
                    return decision;
                }
                tr.informedClaim = holder.i;
                this.phase = '爭奪';
                this.event('acceptIntent', holder, holder.hero + '選擇收下換入的情報，繼續爭奪');
            }
        }

        contestOrder(first) {
            const seats = this.orderFrom(first, 1);
            if (this.rulesVersion < 87) return seats;
            // A BOT acting after a human who is later in seat order would
            // identify itself. Take all human decisions before polling BOTs.
            // Only the scheduler sees the groups. Each retains circular order.
            const priority = p => !p.ai ? 0 : p.role === soyRole ? 2 : 1;
            return seats.sort((a, b) => priority(a) - priority(b));
        }

        *contestLure(tr, receipt, actor, opt) {
            const holder = receipt.actor;
            const firstSide = new Map();
            let lures = 0, counters = 0;
            while (true) {
                if (opt.counterLure) counters++;
                else lures++;
                // Each declaration has its own immutable public tally for playback.
                tr.lureContest = { lures, counters };
                const action = opt.counterLure ? '反調虎' : lures > 1 ? '追加調虎' : '調虎離山';
                this.discardHandCard(actor, opt.card);
                this.event('card', actor, actor.hero + '打出【' + action + '】', {
                    as: '調虎離山', card: opt.card, target: holder.i, effect: action + ' · ' + holder.hero,
                    counterLure: !!opt.counterLure, lureContest: tr.lureContest
                });
                // Each seat follows the first declaration it recognizes as its
                // own side's. Never group players by their hidden role.
                if (this.rulesVersion >= 147) for (const p of this.alivePlayers()) {
                    if (!firstSide.has(p) && !this.isBlocker(p) && this.ally(p, actor))
                        firstSide.set(p, !!opt.counterLure);
                }
                const first = this.nextSeat(actor.i, 1)?.i ?? holder.i;
                const defending = lures > counters;
                const prompt = holder.hero + '待收。' + (defending ? '要反調虎嗎？' : '要追加調虎嗎？');
                const last = actor;
                for (const p of this.contestOrder(first)) {
                    if (p === last) continue;
                    const opts = this.responseOptions(p, [receipt], tr);
                    if (!opts.length) continue;
                    // A matching reply spends the least valuable legal copy.
                    // Keep both playing and passing available to human seats.
                    const follow = firstSide.get(p) === defending;
                    if (firstSide.has(p)) for (const option of opts)
                        option.score = follow ? -this.handKeepValue(p, option.card, true) : -Infinity;
                    const key = yield* this.ask(p, prompt, [...opts, choice('pass', '略過', follow ? -Infinity : 0)]);
                    if (!key || key === 'pass') continue;
                    actor = p;
                    opt = opts.find(o => o.key === key);
                    break;
                }
                if (actor !== last) continue;
                const lureContest = tr.lureContest;
                delete tr.lureContest;
                if (lures === counters) {
                    this.event('lureBlocked', actor, '【反調虎】' + opt.effect, { target: holder.i, effect: opt.effect, lureContest });
                } else {
                    yield* this.settleResponse({ actor, label: '調虎離山', effect: opt.effect, nextRecipient: opt.nextRecipient, lureContest }, [receipt], tr);
                }
                return first;
            }
        }

        *contestIntel(tr) {
            this.phase = '爭奪';
            const holder = this.players[tr.holder];
            const receipt = { actor: holder, label: '收件' };
            let first = holder.i;
            let skipLure = false;
            while (this.transit === tr && !this.winner) {
                let played = false;
                for (const p of this.contestOrder(first)) {
                    const opts = this.responseOptions(p, [receipt], tr, skipLure);
                    if (this.rulesVersion >= 12 && p.i === this.turn) {
                        const snipe = this.sniperOption(p);
                        if (snipe) opts.push(snipe);
                        if (this.rulesVersion >= 33) opts.push(...this.specialTurnOptions(p));
                        if (p.usedTurn.skipCollusionPrompts && opts.length === 1 && opts[0].skill === '合謀') continue;
                    }
                    if (this.rulesVersion < 45 && p === holder && this.canQuickDecrypt(holder, tr)) {
                        opts.push(choice('suyi', quickDecryptLabel(this.rulesVersion), this.drawableCount(p, 1) || !tr.knownTo.includes(p.i) ? 6 : -1,
                            { skill: '速譯' }));
                    }
                    if (!opts.length) continue;
                    opts.push(choice('pass', '略過', 0));
                    const color = this.transitColor(tr, p.i);
                    const prompt = this.rulesVersion >= 7 ?
                        holder.hero + '待收' + (color ? intelNature(color) : '暗牌（' + D.unknownColor + '）') +
                        (opts.some((o) => o.skill) ? '。你可以出牌、發動技能或略過。' : '。你可以出一張牌或略過。') + '一圈都略過後才正式收件。' :
                        '情報待' + holder.hero + '收下。你可以出一張牌，效果立即生效，或略過。';
                    let key;
                    let cancelled;
                    do {
                        key = yield* this.ask(p, prompt, opts);
                        cancelled = key === 'skill/狙擊' && !(yield* this.playSniper(p));
                        if (key === 'skill/復寫' || key === 'skill/易容' || key === 'skill/合謀')
                            cancelled = !(yield* this.playSpecialSkill(p, key.slice(6)));
                    } while (cancelled);
                    if (!key || key === 'pass') continue;
                    const opt = opts.find((o) => o.key === key);
                    const label = this.cards[opt.card]?.name;
                    skipLure = false;
                    if (key === 'suyi') {
                        yield* this.quickDecrypt(p, tr);
                    } else if (label === '調包') {
                        if ((yield* this.swapIntel(p, opt.card, tr)) === 'rejected') return 'rejected';
                    } else if (this.rulesVersion >= 146 && label === '調虎離山') {
                        first = yield* this.contestLure(tr, receipt, p, opt);
                        if (receipt.receipt) return receipt.receipt;
                        // Everyone has already declined another lure. Reopen it after the next play.
                        skipLure = true;
                        played = true;
                        break;
                    } else if (opt.card != null) {
                        const target = this.players[opt.target];
                        const play = { actor: p, cardId: opt.card, label, target, blackId: opt.blackId, effect: opt.effect, nextRecipient: opt.nextRecipient };
                        if (label === '燒毀' && p !== target) this.publicClues[p.i].helpful[target.i] += 1.7;
                        const outcome = opt.effect ? '，' + opt.effect : target ? '，指定' + target.hero : '';
                        this.event('card', p, p.hero + '打出【' + label + '】' + outcome, {
                            as: label, card: opt.card, target: target?.i, ...(opt.effect ? { effect: opt.effect } : {}),
                            ...(opt.nextRecipient != null ? { nextRecipient: opt.nextRecipient } : {})
                        });
                        yield* this.useFunctionCard(p, opt.card, this.settleResponse(play, [receipt], tr));
                        if (receipt.receipt) return receipt.receipt;
                    }
                    // Rebuild this player's responses with the cards just taken.
                    first = key === 'skill/合謀' ? p.i : this.nextSeat(p.i, 1)?.i ?? holder.i;
                    played = true;
                    break;
                }
                if (!played) break;
            }
            return 'accepted';
        }

        *decideTransitStop(tr, sender) {
            delete tr.informedClaim;
            if (this.rulesVersion < 4) {
                const action = yield* this.transitIntervene();
                if (action !== 'none' || this.winner || this.transit !== tr) return action;
            }
            const holder = this.players[tr.holder];
            yield* this.autoQuickDecrypt(holder, tr);
            if (tr.forced || holder.i === sender.i || this.lockedSeats.has(holder.i)) {
                const reason = tr.intercepted ? '截獲強制收下' :
                    holder.i !== sender.i && this.lockedSeats.has(holder.i) ? '受【鎖定】影響必須收下' : '退回原主強制收下';
                const notice = this.rulesVersion >= 7 ?
                    (tr.intercepted ? holder.hero + '已截獲，' : tr.interceptOnly ? holder.hero + '接到【密令】，不能拒收，' :
                        '情報已退回發報者' + holder.hero + '面前，') + '進入爭奪' :
                    holder.hero + reason + '該情報';
                if (this.rulesVersion >= 7) this.phase = '爭奪';
                this.event('MustAccept', holder, notice);
            } else {
                this.phase = this.rulesVersion >= 4 ? '傳遞' : '接收';
                const decision = yield* this.holderDecide(holder, sender, tr.visited);
                if (decision !== 'accepted' || this.winner || this.transit !== tr) return decision;
                if (this.rulesVersion >= 4) {
                    if (this.rulesVersion >= 23 && this.transitColor(tr, holder.i)) tr.informedClaim = holder.i;
                    const notice = this.rulesVersion >= 7 ? '選擇收下，先進入爭奪' :
                        this.rulesVersion >= 5 ? '宣告收下，情報暫放在面前' : '宣告收下情報，等待回應';
                    if (this.rulesVersion >= 7) this.phase = '爭奪';
                    this.event('acceptIntent', holder, holder.hero + notice);
                }
            }
            if (this.rulesVersion < 4) return 'accepted';

            if (this.rulesVersion >= 5) return yield* this.contestIntel(tr);
            return yield* this.resolveResponses({ actor: holder, label: '收件' }, tr);
        }

        *transmitIntel(sender, cardId, directTarget = null, skill = null) {
            const idx = sender.hand.indexOf(cardId);
            if (idx < 0) return false;
            if (this.rulesVersion >= 45 && skill === '亮劍' && !campColors[sender.role]) return false;
            const c = this.sendFace(sender, cardId, skill);
            const locking = c.locksOnSend || (this.rulesVersion < 7 && skill);
            const delivery = skill ? '直達' : c.delivery;
            let interceptOnly = false;
            if (delivery === '直達' && this.hasSkill(sender, '密令') &&
                this.canTargetWithSkill(sender, this.players[directTarget], '密令')) {
                const target = this.players[directTarget];
                const scores = this.directSendScores(sender, target, cardId, new Map(), skill);
                const decision = yield* this.ask(sender,
                    '要向' + target.hero + '下達【密令】嗎？下令後，對方不能拒收這份' + intelNature(c.color) + '，其他人仍可用【截獲】接手。', [
                        choice('seal', D.bladeOrderLabels.seal, scores.sealed, { skill: '密令' }),
                        choice('unlocked', D.bladeOrderLabels.unlocked, scores.open),
                        choice('cancel', '取消發報', -Infinity)
                    ]);
                if (decision === 'cancel') return false;
                interceptOnly = decision === 'seal';
            }
            sender.hand.splice(idx, 1);
            if (skill === '亮劍') this.noteSkillUse(sender, skill);
            if (interceptOnly) this.noteSkillUse(sender, '密令');
            const faceUp = delivery === '文本';
            const blade = this.rulesVersion >= 12 && skill === '亮劍';
            if (this.rulesVersion >= 45 && blade) this.publicClues[sender.i].excluded.add('打醬油');
            const publicColor = ((this.rulesVersion >= 7 && skill === '換日') || (blade && campColors[this.publicClues[sender.i].confirmed])) ? c.color : null;
            let dir = 1;
            let initialHolder;
            let forced = interceptOnly;
            if (delivery === '直達') {
                initialHolder = directTarget;
                if (skill === '換日') sender.usedTurn.換日 = true;
                if (locking) {
                    this.lockedSeats.add(directTarget);
                    this.luredSeats.delete(directTarget);
                }
            } else {
                const nextP = this.nextSeat(
                    sender.i,
                    dir,
                    (q) => q.i === sender.i || !this.luredSeats.has(q.i)
                );
                initialHolder = nextP ? nextP.i : sender.i;
                if (initialHolder === sender.i) forced = true;
            }
            const visited = new Set();
            const route = delivery === '直達' ? [this.players[initialHolder]] : this.routeAfter(sender, sender, delivery);
            const locked = route.find((q) => this.lockedSeats.has(q.i));
            this.transit = {
                cardId: c.id,
                ...(blade ? { blade: true } : {}),
                ...(interceptOnly ? { interceptOnly: true } : {}),
                ...(interceptOnly || (blade && this.rulesVersion >= 26) ? { protectedFromSwap: true } : {}),
                sender: sender.i,
                directTarget,
                intended: locked?.i ?? initialHolder,
                lockedAtSend: interceptOnly || !!locked,
                holder: initialHolder,
                visited,
                dir,
                delivery,
                faceUp,
                ...(publicColor ? { publicColor } : {}),
                forced,
                intercepted: false,
                receiptClues: [],
                knownTo: [sender.i]
            };
            this.phase = '傳遞';
            if (this.rulesVersion >= 7) {
                const tr = this.transit, target = this.players[tr.intended];
                if (this.rulesVersion >= 43 && delivery === '直達' && !blade && !publicColor)
                    tr.addressDiscounts = this.directAddressDiscounts(sender, target, tr.lockedAtSend);
                if (this.rulesVersion >= 23 && delivery === '直達') tr.winOrDieReturn = !interceptOnly && this.couldWinOrDieOnReturn(sender);
                // Snapshot the public alternatives before 陰謀, 合謀 or any contest draws.
                if (this.rulesVersion >= 104 && delivery === '直達')
                    tr.blackReturnDiscount = this.blackReturnDiscount(sender, tr.lockedAtSend);
                if (this.rulesVersion >= 106 && delivery === '密電')
                    tr.blackCipherPreference = this.blackCipherPreference(sender, tr.lockedAtSend, sender.hand.length + 1);
                tr.colorClues = [];
                tr.sendModel = this.factions.flatMap((role, own) => [true, false].map((ally) =>
                    normalize(this.sendColorWeights(sender, target, this.colorRates[delivery], own, ally, tr.lockedAtSend, delivery, sender.hand.length + 1))));
                this.transit.choiceEvidence = this.sendChoiceEvidence(this.transit);
                if (faceUp || publicColor) this.revealIntelChoice(this.transit);
            }
            if (blade && interceptOnly) this.recordDirectedIntel(sender.i, directTarget, 'own');
            const effect = delivery + '傳給' + this.players[initialHolder].hero +
                (interceptOnly ? '並下達【密令】，收件人不能拒收，其他人仍可【截獲】' : '');
            this.event(
                'transmit',
                sender,
                this.rulesVersion >= 7 ? sender.hero + (skill ? '使用【' + skill + '】，' : '發報，') + effect : sender.hero +
                    (delivery === '直達'
                        ? (skill ? '用【' + skill + '】' : '') + '向' + this.players[initialHolder].hero +
                          (locking ? '發送【鎖定直達】，對方必收' : publicColor ? '直達傳出黑情報' : '發送【直達情報】')
                        : '發出【' + (faceUp ? colorLabel(c.color) + '·文本' : '密電') + '情報】'),
                {
                    card: faceUp ? cardId : null,
                    delivery,
                    faceUp,
                    ...(this.rulesVersion >= 7 ? { effect } : {}),
                    ...(publicColor ? { publicColor } : {}),
                    ...(locking ? { locked: true, skill: skill || undefined } : skill ? { skill } : {}),
                    ...(interceptOnly ? { locked: true, interceptOnly: true } : {}),
                    target: initialHolder,
                    targets: [initialHolder]
                }
            );
            if (this.rulesVersion === 59 && c.color === '黑' && this.hasSkill(sender, '英雄本色'))
                yield* this.drawForSkill(sender, '英雄本色', 1);
            if (skill === '亮劍' && this.skillNumbers?.亮劍.draw) yield* this.drawCards(sender, this.skillNumbers.亮劍.draw);
            if (this.rulesVersion >= 74) yield* this.offerCollusion(sender, '繼續傳遞');
            if (this.rulesVersion >= 26 && this.hasSkill(sender, '陰謀')) yield* this.stealRandomHand(sender, '陰謀');
            if (locking) {
                yield* this.triggerJiuji(this.players[directTarget], '鎖定');
                yield* this.triggerPerfume(sender, '鎖定');
            }

            const limit = this.rulesVersion < 4 ? 20 : Infinity;
            for (let step = 0; this.transit && !this.winner && step < limit; step++) {
                const tr = this.transit;
                if (!this.players[tr.holder]?.alive) {
                    tr.holder = sender.alive ? sender.i : this.alivePlayers()[0]?.i ?? 0;
                    if (this.rulesVersion >= 45) delete tr.suyiUsed;
                    tr.forced = true;
                }
                this.phase = '傳遞';
                const decision = yield* this.decideTransitStop(tr, sender);
                if (this.winner || this.transit !== tr) return true;
                if (decision === 'intercepted') continue;
                const holder = this.players[tr.holder];
                if (decision === 'accepted') {
                    if (this.rulesVersion >= 4) this.phase = '接收';
                    yield* this.receiveIntel(holder, tr.cardId, sender);
                    return true;
                }

                let dest = sender;
                if (tr.delivery !== '直達') {
                    if (decision === 'returned') {
                        tr.dir = -tr.dir;
                        visited.clear();
                    }
                    visited.add(holder.i);
                    dest = this.nextSeat(holder.i, tr.dir,
                        (q) => q.i === sender.i || (!this.luredSeats.has(q.i) && !visited.has(q.i))) || sender;
                }
                if (decision === 'rejected') {
                    if (this.rulesVersion >= 149) (tr.declined ??= new Set()).add(holder.i);
                    delete tr.luredBy;
                    const text = this.rulesVersion >= 7 ? holder.hero + '拒收，' + recipientChange(holder, dest, sender) :
                        holder.hero + (tr.delivery === '直達' ? '拒收直達情報，退回給' + sender.hero : '拒收情報，繼續傳往' + dest.hero);
                    this.event('reject', holder, text, this.rulesVersion >= 7 ? { nextRecipient: dest.i } : {});
                } else if (this.rulesVersion >= 4 && decision === 'returned') {
                    const text = this.rulesVersion >= 7 ? '【退回】情報反向傳遞，' + recipientChange(holder, dest, sender) :
                        '【退回】生效，情報' + (tr.delivery === '直達' ? '退回' : '反向傳給') + dest.hero;
                    this.event('redirect', holder, text, { target: dest.i, ...(this.rulesVersion >= 7 ? { nextRecipient: dest.i } : {}) });
                    yield* this.afterInterference(holder, tr, '退回');
                }
                if (this.rulesVersion >= 4 && decision === 'lured') {
                    tr.forced = false;
                    tr.intercepted = false;
                }
                if (this.rulesVersion >= 7) {
                    tr.previousHolder = holder.i;
                    delete tr.previousColor;
                    delete tr.nextRecipient;
                }
                tr.holder = dest.i;
                delete tr.suyiUsed;
                if (dest.i === sender.i) tr.forced = true;
            }
            if (this.transit && !this.winner) {
                const fallback = this.players[this.transit.holder] || sender;
                yield* this.receiveIntel(fallback, this.transit.cardId, sender);
            }
            return true;
        }

        recordReceiptClue(tr, q, alternative, took, intercept = false) {
            const known = tr.faceUp || !!tr.publicColor || tr.knownTo.includes(q.i);
            if (this.rulesVersion >= 25 && q.ai && !intercept) this.observeReceipt(tr, q, alternative, took, known);
            if (this.rulesVersion >= 3 && tr.swappedBy == null && !known && !intercept) {
                this.blindReceipts[q.i].push({ sender: tr.sender, delivery: tr.delivery, took });
            }
            if (this.rulesVersion >= 25 && q.ai) return;
            const trackColor = this.rulesVersion >= 8 && known && !tr.faceUp && !tr.publicColor && !intercept;
            if (!known || (this.publicClues[q.i].confirmed && !trackColor)) return;
            const sender = this.players[tr.sender];
            const color = colors.indexOf(this.cards[tr.cardId].color);
            const evidence = {};
            const byRole = [];
            for (const role of this.factions) {
                // Could this role reasonably have made the observed choice, given the alternative?
                // A take that both camps would make to block a win gives them equal likelihood.
                const model = this.assumedPlayer(q, role);
                const outcomes = this.routeOutcomes(model, sender, tr.delivery, alternative, tr.knownTo);
                const policy = this.receiptPolicy(model, sender, tr.delivery, outcomes);
                if (trackColor) {
                    byRole[this.factions.indexOf(role)] = policy.take.map((v, i) => {
                        const accept = takeChance(v - policy.pass[i]);
                        return 0.015 + 0.97 * (took ? accept : 1 - accept);
                    });
                }
                const margin = intercept
                    ? this.recipientOutcomeValue(model, model, colors[color], sender) - policy.pass[color] - 5
                    : policy.take[color] - policy.pass[color];
                const chance = 0.15 + 0.7 * takeChance(margin);
                evidence[role] = 0.75 * Math.log(took ? chance : 1 - chance);
            }
            if (trackColor) tr.colorClues.push({ seat: q.i, byRole });
            if (this.publicClues[q.i].confirmed) return;
            if (this.rulesVersion >= 7 && (tr.faceUp || tr.publicColor)) {
                for (const role of this.factions) this.publicClues[q.i].roleEvidence[role] += evidence[role];
                this._inferCacheKey = '';
            } else {
                tr.receiptClues.push({ seat: q.i, evidence });
            }
        }

        blackRouteRisk(holder, sender, outcomes) {
            const rival = campRoles.find(role => role !== holder.role);
            let risk = 0;
            for (const { player, chance } of outcomes) {
                if (!chance[2]) continue;
                const odds = this.roleProbs(holder)[player.i];
                const loss = odds[holder.role] * this.blackDeathRisk(holder, player);
                const reward = this.benefitsFromBlack(player) && this.answersBlack(player, sender) ?
                    odds[rival] * (1 - this.blackDeathRisk(holder, player, rival)) : 0;
                risk += chance[2] * (loss * this.blackIntelHarm(2, this.winningProgress(player, holder.role)) +
                    reward * campProgressValue(true, 2));
            }
            return risk;
        }

        *holderDecide(holder, sender, visited = new Set(), reconsider = false) {
            const tr = this.transit;
            while (this.transit === tr && holder.alive && !this.winner) {
                const seesCard = tr.faceUp || tr.knownTo.includes(holder.i);
                const knows = seesCard || !!tr.publicColor;
                const trueColor = knows ? this.cards[tr.cardId].color : null;
                const route = this.routeAfter(sender, holder, tr.delivery, tr.dir, visited);
                const outcomes = this.routeOutcomes(holder, sender, tr.delivery, route, tr.knownTo);
                const locked = route.find((q) => this.lockedSeats.has(q.i));
                const policy = this.receiptPolicy(holder, sender, tr.delivery, outcomes, locked);
                const color = colors.indexOf(trueColor);
                const acceptScore = knows ? policy.take[color] : policy.blindTake;
                const rejectScore = knows ? policy.pass[color] : policy.blindPass;
                const opts = [];

                if (this.rulesVersion < 45 && this.canQuickDecrypt(holder, tr)) {
                    const gain = this.drawableCount(holder, 1);
                    const score = seesCard ? Math.max(acceptScore, rejectScore) + (gain ? 3 : -1) : policy.inspect + 3 * gain;
                    opts.push(choice('suyi', quickDecryptLabel(this.rulesVersion), score));
                }
                if (!seesCard) {
                    if (this.rulesVersion < 12 && holder.concealed && this.hasSkill(holder, '速譯')) {
                        const gain = this.rulesVersion < 5 || this.drawableCount(holder, 1);
                        opts.push(choice('suyi', '發動【速譯】（' + (gain ? '亮出摸 1 張並檢視情報' : '亮出並檢視情報，本次可摸 0 張') + '）',
                            policy.inspect + (gain ? 3 : 0)));
                    }
                    const decrypts = holder.hand.filter((id) => this.cards[id].name === '破譯');
                    const reserve = decrypts.length === 1 ? policy.decryptReserve : 0;
                    for (const pid of decrypts) {
                        opts.push(this.cardEffectChoice('poyi/' + pid, '破譯檢視 · ' + this.cardSummary(pid),
                            policy.inspect - 1 - this.handKeepValue(holder, pid, true) * 0.5 - reserve, { card: pid },
                            '私下看牌，再決定收下或拒收'));
                    }
                }
                if (this.rulesVersion >= 7) {
                    opts.push(choice('accept', reconsider ? '仍收下（繼續爭奪）' : '收下（進入爭奪）', acceptScore));
                    const next = route[0];
                    opts.push(choice('reject', (reconsider ? '改為拒收，' : '拒收，') + recipientChange(holder, next, sender), rejectScore, { nextRecipient: next.i }));
                } else {
                    opts.push(choice('accept', knows ? '收下情報（已知：' + colorLabel(trueColor) + '）' : '收下情報', acceptScore));
                    opts.push(choice('reject', tr.delivery === '直達' ? '拒收（退回' + sender.hero + '）' : '拒收（傳給下一家）', rejectScore));
                }

                const returns = holder.hand.filter(id => this.cards[id].name === '退回' ||
                    (this.cards[id].name === '試探' && this.canExchangeProbe(holder)));
                if (!reconsider && returns.length && !this.lockedSeats.has(holder.i) && (this.rulesVersion < 7 || tr.delivery !== '直達')) {
                    let reverseScore = rejectScore;
                    let effect, nextRecipient;
                    if (tr.delivery !== '直達') {
                        const reverse = this.routeAfter(sender, holder, tr.delivery, -tr.dir);
                        nextRecipient = reverse[0].i;
                        effect = '反向傳遞，' + recipientChange(holder, reverse[0], sender);
                        const reversed = this.routeOutcomes(holder, sender, tr.delivery, reverse, tr.knownTo);
                        const values = this.routeValues(holder, sender, reversed, 1, knows);
                        reverseScore = knows ? values[color] : meanValue(policy.prior, values);
                        if (this.rulesVersion >= 131 && holder.role !== soyRole) {
                            const black = knows ? Number(trueColor === '黑') : policy.prior[2];
                            if (black) reverseScore += black * (this.blackRouteRisk(holder, sender, outcomes) -
                                this.blackRouteRisk(holder, sender, reversed));
                        }
                    }
                    for (const rid of returns) {
                        const impact = reverseScore - Math.max(acceptScore, rejectScore);
                        const score = reverseScore - 2 - this.interferenceCardCost(holder, rid, impact) +
                            this.interferenceDrawValue(holder, tr, '退回', impact);
                        if (this.cards[rid].name === '試探') {
                            opts.push(choice('tuihui/' + rid, '【探底】以【試探】當【退回】，' + effect, score,
                                { card: rid, skill: '探底', as: '退回', nextRecipient, effect }));
                        } else {
                            opts.push(this.cardEffectChoice('tuihui/' + rid, '退回反傳 · ' + this.cardSummary(rid), score,
                                { card: rid, ...(this.rulesVersion >= 7 ? { nextRecipient } : {}) }, effect));
                        }
                    }
                }

                const hint = reconsider ? '【速譯】' + this.players[tr.swappedBy].hero + '用【調包】換入' + intelNature(trueColor) + '。你還要收下嗎？' :
                    this.rulesVersion >= 7 ?
                    sender.hero + '傳來' + tr.delivery + '。' + (tr.publicColor ? (tr.blade ? '【亮劍】的己方顏色已公開。' : '【換日】已公開顏色。') : '') +
                        intelNature(trueColor) + '。' +
                        '你可以收下或拒收。選擇收下後，等一圈都略過才放進情報區。' :
                    knows ? '情報傳至你面前（你已知為【' + colorLabel(trueColor) + '】），請選擇接收或拒收'
                        : sender.hero + '傳來【' + tr.delivery + '情報】，請選擇接收、拒收或破譯';
                const ans = yield* this.ask(holder, hint, opts);
                if (ans === 'reject' || ans === 'accept') {
                    this.recordReceiptClue(tr, holder, route, ans === 'accept');
                    return ans === 'accept' ? 'accepted' : 'rejected';
                }
                if (!ans) return 'rejected';
                if (ans === 'suyi') {
                    if (this.rulesVersion >= 12) {
                        yield* this.quickDecrypt(holder, tr);
                        continue;
                    }
                    this.revealHero(holder, '速譯');
                    yield* this.drawCards(holder, 1);
                    if (!tr.knownTo.includes(holder.i)) tr.knownTo.push(holder.i);
                    this.event('skill', holder, holder.hero + '以【速譯】檢視了面前情報', { skill: '速譯' });
                    continue;
                }
                if (ans.startsWith('poyi/')) {
                    const pid = Number(ans.split('/')[1]);
                    yield* this.useFunctionCard(holder, pid, this.resolveDecrypt(holder, pid, tr));
                    continue;
                }
                if (ans.startsWith('tuihui/')) {
                    const rid = Number(ans.split('/')[1]);
                    const { effect, nextRecipient, skill } = opts.find(o => o.key === ans);
                    const text = holder.hero + (skill === '探底' ? '以【探底】將【試探】當作【退回】，' + effect :
                        effect ? '打出【退回】，' + effect :
                        this.rulesVersion >= 4 ? '打出【退回】' : '打出【退回】，令情報反向傳回！');
                    this.event('card', holder, text, {
                        ...(this.rulesVersion >= 80 && skill === '探底' ? {} : { card: rid }),
                        as: '退回', ...(skill ? { skill } : {}), ...(effect ? { effect, nextRecipient } : {})
                    });
                    if (!(yield* this.useFunctionCard(holder, rid, this.askNullify(holder, rid, '退回')))) {
                        return 'returned';
                    }
                    continue;
                }
            }
            return 'rejected';
        }

        canQuickDecrypt(holder, tr) {
            return this.rulesVersion >= 12 && holder.i === tr.holder && !tr.suyiUsed && this.hasSkill(holder, '速譯');
        }

        get quickDecryptCount() {
            return this.rulesVersion >= 46 ? 0 : this.rulesVersion === 45 ? 2 : 1;
        }

        quickTheftsLeft(p) {
            const used = this.players[p.i];
            return Math.min(this.quickTheftLimit - (used.lastQuickTheftTurn === this.turnNo ? used.quickTheftCount : 0),
                this.skillUsesLeft(used, '速譯抽牌'));
        }

        *autoQuickDecrypt(holder, tr) {
            if (this.rulesVersion < 45 || !this.canQuickDecrypt(holder, tr)) return;
            const left = this.quickTheftsLeft(holder);
            const steals = this.rulesVersion >= 46 && this.hasNativeQuickDecrypt(holder) && left > 0;
            if (steals) {
                holder.quickTheftCount = holder.lastQuickTheftTurn === this.turnNo ? holder.quickTheftCount + 1 : 1;
                holder.lastQuickTheftTurn = this.turnNo;
            }
            yield* this.quickDecrypt(holder, tr);
            if (steals) yield* this.stealRandomHand(holder, '速譯', { mandatory: true });
        }

        *quickDecrypt(holder, tr) {
            tr.suyiUsed = true;
            if (!tr.knownTo.includes(holder.i)) tr.knownTo.push(holder.i);
            const text = this.rulesVersion >= 45 ? '自動發動【速譯】，查看這張情報' :
                this.rulesVersion >= 22 ? '發動【速譯】，查看這張情報' : '以【速譯】使用【破譯】，檢視了面前情報';
            const event = this.event('skill', holder, holder.hero + text, { skill: '速譯' });
            if (this.rulesVersion >= 45) holder.probeEvents.set(event, { card: tr.cardId,
                text: '【僅你可見】【速譯】你看見' + D.originalIntelText(this.cards[tr.cardId]) + '。' });
            yield* this.drawCards(holder, this.quickDecryptCount);
        }

        *resolveDecrypt(holder, pid, tr) {
            const text = this.rulesVersion >= 7 ? holder.hero + '用【破譯】私下查看這張情報，再決定收下或拒收' :
                holder.hero + '打出【破譯】檢視面前情報';
            this.event('card', holder, text, {
                card: pid,
                as: '破譯'
            });
            if (!(yield* this.askNullify(holder, pid, '破譯', null))) {
                if (!tr.knownTo.includes(holder.i)) tr.knownTo.push(holder.i);
                this.event('decrypt', holder, this.rulesVersion >= 7 ? holder.hero + '已看過牌面，現在決定收下或拒收' :
                    holder.hero + '成功破譯並檢視了面前情報');
                if (this.rulesVersion < 45 && this.canQuickDecrypt(holder, tr)) {
                    tr.suyiUsed = true;
                    yield* this.drawCards(holder, 1);
                }
                for (const dy of this.orderFrom(holder.i, 1)) {
                    if (dy.alive && !dy.concealed && this.hasSkill(dy, '洞悉')) {
                        const cAns = yield* this.ask(
                            dy,
                            '場上結算了【破譯】，是否發動【洞悉】重新蓋回潛伏狀態？',
                            [choice('yes', '發動【洞悉】蓋伏', 7), choice('pass', '保持亮出', 0)]
                        );
                        if (cAns === 'yes') this.concealHero(dy, '洞悉');
                    }
                }
            }
        }

        scoreHandSends(p, others = this.alivePlayers().filter((q) => q.i !== p.i)) {
            const rawSendById = new Map();
            const directSends = new Map();
            const sendRoutes = new Map();
            let bestRawSend = -Infinity;
            for (const id of p.hand) {
                const c = this.cards[id];
                const raw =
                    c.delivery === '直達'
                        ? others.length
                            ? Math.max(...others.map((q) => this.directSendTargetScore(p, q, id, sendRoutes)))
                            : -10
                        : this.ringSendScore(p, id, sendRoutes);
                rawSendById.set(id, raw);
                if (raw > bestRawSend) bestRawSend = raw;
                const skill = this.directSendSkill(p, c);
                if (skill && others.length) {
                    const value = Math.max(...others.map((q) => this.directSendTargetScore(p, q, id, sendRoutes, skill) -
                        (this.skillNumbers && !this.oneFromWin(q, p.role, campColors[p.role]) ? this.limitedUseReserve(p, skill, 6) : 0)));
                    directSends.set(id, { skill, value });
                    bestRawSend = Math.max(bestRawSend, value);
                }
            }
            const sendLossWhenUsing = (usedId) => {
                const remaining = p.hand.filter((cid) => cid !== usedId);
                if (!remaining.length) return 6.0;
                const bestAfter = Math.max(...remaining.map((cid) => Math.max(rawSendById.get(cid), directSends.get(cid)?.value ?? -Infinity)));
                return Math.max(0, bestRawSend - bestAfter);
            };
            return { rawSendById, directSends, bestRawSend, sendLossWhenUsing };
        }

        zhenweiRoundValue(p, unseen) {
            const urgency = this.endgameWeight(p);
            if (!urgency || !unseen.length) return 0;
            const { counts, deals } = this.roundForecast(p);
            const next = counts.map(row => row.slice());
            const stock = colors.map(c => unseen.filter(card => card.color === c).length);
            const order = this.orderFrom(p.i).slice(0, this.drawStock);
            const lethal = this.players.map(q => this.lethalRoundBlack(q));
            const alive = campRoles.map(role => this.campSurvivors(role));
            // Draw without replacement from the public estimate. Independent
            // seats have no score, so marginalize their draws out. At most 3^6
            // color sequences remain. Reactions are valued separately below.
            let change = 0;
            for (const { roles, weight, tie, result } of deals) {
                if (!weight) continue;
                const seats = order.filter(q => roles[q.i] !== soyRole);
                const finish = seats.map(q => colors.map(c => this.oneFromWin(q, roles[q.i], c)));
                const expected = index => {
                    if (index >= seats.length || index >= unseen.length)
                        return intelResult(intelStandings(next, roles, this.rulesVersion), tie);
                    const i = seats[index].i;
                    const side = campRoles.indexOf(roles[i]);
                    let sum = 0;
                    for (let c = 0; c < 3; c++) {
                        if (!stock[c]) continue;
                        const n = stock[c]--;
                        const death = c === 2 && lethal[i];
                        if (c < 2 || death) next[i][c]++;
                        if (death) alive[side]--;
                        const sign = side === 0 ? 1 : -1;
                        sum += n * (finish[index][c] ? sign : death && !alive[side] ? -sign : expected(index + 1));
                        if (death) alive[side]++;
                        if (c < 2 || death) next[i][c]--;
                        stock[c]++;
                    }
                    return sum / (unseen.length - index);
                };
                change += weight * (expected(0) - result);
            }
            return (p.role === campRoles[0] ? 1 : -1) * roundResultValue * urgency * change;
        }

        zhenweiScore(p, others, bestRawSend, oppLoss) {
            // Consider whole possible lineups, including correlated unknown seats.
            // A bystander must prevent either faction from finishing.
            const blocker = this.isBlocker(p);
            const last = this.rulesVersion >= 141 && blocker ? campRoles.filter(r => this.campSurvivors(r) === 1) : [];
            const threats = others.filter(q => this.rivalFinishChance(p, q) > 0);
            const exposed = last.length ? others.filter(q => q.hero !== '偽造師' && !this.canSnipeOwnBlack(q) && this.intelCount(q, '黑')) : [];
            if (threats.length || exposed.length) {
                const killers = exposed.length ? others.filter(q => this.hasSkill(q, '擊殺')) : [];
                const risk = this.jointProb(p, roles => threats.some(q => roles[q.i] !== p.role &&
                    roles[q.i] !== soyRole && this.atMatchPoint(q, roles[q.i])) ||
                    exposed.some(q => last.includes(roles[q.i]) && (this.intelCount(q, '黑') >= 2 ||
                        killers.some(k => roles[k.i] !== soyRole && roles[k.i] !== roles[q.i]))));
                if (risk >= 0.10) return -Infinity;
            }
            // From v116 a random black also enables ordinary reactions.
            const odds = this.roleProbs(p);
            let score = (bestRawSend < 6 ? 8 : 3) - 0.7 * oppLoss;
            if (this.rulesVersion >= 118 && !blocker) {
                if (this.atMatchPoint(p, p.role) || others.some(q => this.atMatchPoint(q, p.role) && this.ally(p, q)))
                    return -Infinity;
                const rival = campRoles.find(role => role !== p.role);
                const unseen = this.unseenCards(p);
                score += this.zhenweiRoundValue(p, unseen);
                for (const q of others) {
                    if (!odds[q.i][rival] || this.winningProgress(q, rival) !== this.victoryThreshold(q) - 2) continue;
                    const advances = unseen.filter(c => this.advancesFaction(q, rival, c.color)).length;
                    score -= 32 * odds[q.i][rival] * advances / (unseen.length || 1);
                }
            }
            if (blocker) {
                score += (this.independentReceiptValue(p, '紅', true) + this.independentReceiptValue(p, '藍', true)) / 3 - 6;
            } else if (this.atMatchPoint(p, p.role)) score += 16;
            if (this.intelCount(p, '黑') >= 2 && !this.canSnipeOwnBlack(p)) score -= 18;
            else if ((this.rulesVersion < 116 || blocker) && this.hasSkill(p, '不屈'))
                score += 4 * this.blackRate * Math.min(this.unyieldingDrawCount, this.handSpace(p) + 1);
            for (const q of others) {
                const ally = blocker ? 0 : odds[q.i][p.role];
                if (ally && this.atMatchPoint(q, p.role)) score += 12 * ally;
                if (this.intelCount(q, '黑') >= 2 && !this.canSnipeOwnBlack(q)) {
                    if (this.rulesVersion >= 141 && blocker) {
                        if (q.hero !== '偽造師') score += this.blackRate * this.independentAttackValue(p, q, undefined, true, true);
                    } else score += 8 * (1 - odds[q.i][soyRole] - ally) - 14 * ally;
                }
                else if (this.rulesVersion < 116) score += 4 * this.blackRate * this.maDraws(q, false) * (2 * ally + odds[q.i][soyRole] - 1);
                if (this.hasSkill(q, '狙擊') && q.sniperUsesLeft > 0 && this.answersReceipt(q, p)) score -= 4 * (1 - ally);
            }
            // Isolate the skills' value without charging the risk of a third black twice.
            if (this.rulesVersion >= 116) for (const q of blocker ? others : [p, ...others]) {
                if (!this.turnBurnSkill(q)) continue;
                const projectHeroic = this.answersBlack(q, null, true);
                if (blocker && !projectHeroic && this.hasSkill(q, '不屈')) {
                    // Only the surviving recipient's refill matters to an independent observer.
                    if (this.intelCount(q, '黑') < 2) score -= this.blackRate * this.maDraws(q, false);
                    continue;
                }
                score += this.blackRate * (this.blackReceiptValue(p, q, null, undefined, false, { projectHeroic }) -
                    this.blackReceiptValue(p, q, null, undefined, false, { sniperOnly: true }));
            }
            return score;
        }

        // Build all Play-Phase (佈局階段) options for active player p
        buildPlayOptions(p) {
            const opts = [];
            const interrogate = this.probeEffectCount(p) === 2;
            const others = this.alivePlayers().filter((q) => q.i !== p.i);
            const lockCandidates = this.rulesVersion < 5 ? others.filter((q) => !this.lockedSeats.has(q.i)) : [];
            const lockTargets = lockCandidates.map((q) => q.i);
            const burnPlayers = this.blackBurnTargets();
            const burnTargets = burnPlayers.map((q) => q.i);
            const alreadyLocked = this.lockedSeats.size > 0;

            const { rawSendById, directSends, bestRawSend, sendLossWhenUsing } = this.scoreHandSends(p, others);

            const scoreLockOption = (id, bonus = 0) => {
                const remaining = p.hand.filter((cid) => cid !== id);
                if (!remaining.length || !lockCandidates.length) return -15;
                const bestLock = Math.max(...lockCandidates.map((q) => this.lockTargetScore(p, q, remaining)));
                // If current best unlocked send is terrible (e.g. all-Black hand), locking someone saves us from self-harm!
                const rescueFromBadSend = bestRawSend < 0 ? Math.min(5.0, -bestRawSend * 0.5) : 0;
                return (
                    bestLock +
                    bonus +
                    rescueFromBadSend -
                    sendLossWhenUsing(id) * 0.85 -
                    this.handKeepValue(p, id, true) * 0.5 -
                    (alreadyLocked ? 10.0 : 0)
                );
            };

            // 1. Functional card options from hand (threshold to act before sending = 7.0)
            for (const id of p.hand) {
                const c = this.cards[id];
                const remaining = p.hand.filter((cid) => cid !== id);
                const oppLoss = sendLossWhenUsing(id);
                if (c.name === '鎖定' && lockTargets.length) {
                    opts.push(
                        choice('use/鎖定/' + id, '功能 · 鎖定', scoreLockOption(id, 0.4), {
                            card: id,
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (this.rulesVersion < 59 && c.name === '退回' && p.i === this.turn && this.hasSkill(p, '探底') && others.length) {
                    const bestInfo = Math.max(...others.map(q => this.inquiryTargetScore(p, q)));
                    const draw = Math.min(this.interrogationDrawCount, this.handSpace(p) + 1, this.drawStock);
                    const score = bestInfo + 4 * (draw - 1) - oppLoss * 0.85;
                    const amount = this.interrogationDrawCount === 2 ? '兩張牌' : '三張牌';
                    opts.push(choice('use/探底/' + id, '【探底】查看一人的陣營，再摸' + amount, score,
                        { card: id, skill: '探底', mode: 'action', directTargets: others.map(q => q.i) }));
                }
                const convertedProbe = c.name === '退回' && (interrogate || this.canExchangeProbe(p));
                if (this.rulesVersion >= 80 && (c.name === '試探' || convertedProbe)) {
                    const spec = probeKinds[c.probe];
                    const best = Math.max(...others.map(q => this.probeTargetScore(p, q, spec)));
                    // Sends are anchored at 7. Recasting replaces the card without opening a skill window.
                    const cost = oppLoss * 0.85 + this.handKeepValue(p, id, true);
                    const spare = this.rulesVersion >= 131 && best > 0 &&
                        (p.hand.length > this.endTurnHandLimit || (this.hasNativeQuickDecrypt(p) && remaining.length >= 3));
                    const reserve = spare || this.hasSkill(p, '隔牆有耳') ? 0 : 2 + Math.max(0, 3 - remaining.length) * 1.5;
                    const score = 7 + best - cost - reserve;
                    if (others.length) opts.push(choice('use/試探/' + id,
                        convertedProbe ? '【探底】以【退回】私查陣營，不摸棄' : '【' + c.probeTitle + '】' + c.shortRule, score,
                        { card: id, ...(convertedProbe ? { skill: '探底' } : {}), mode: 'action', directTargets: others.map(q => q.i) }));
                    if (spec) {
                        const learn = this.rulesVersion >= 93 && others.some(q => informativeProbe(this.roleProbs(p)[q.i][spec.targetRole]));
                        // Keep the manual option. A better send can still take precedence over probing.
                        const recast = this.rulesVersion >= 118 && p.role !== soyRole && score < 7 ?
                            8.5 - cost : learn || this.saveInterrogation(p) ? -Infinity : best <= 0 ? 8.5 : 7.5 - cost * 0.5;
                        opts.push(choice('recast/' + id, '重鑄【' + c.probeTitle + '】棄掉此牌，摸一張牌',
                            recast, { card: id, mode: 'action' }));
                    }
                } else if ((c.name === '試探' || convertedProbe) && others.length) {
                    const spec = probeKinds[c.probe];
                    const title = c.probeTitle || c.name;
                    const bestProbe = Math.max(...others.map((q) => this.probeTargetScore(p, q, spec)));
                    // Allow for the compulsory send and the next response window.
                    const reserve = 0.6 + Math.max(0, 4 - remaining.length) * 1.8;
                    // The first probe replaces itself for the chief. Other full
                    // hands can turn a pending overflow into useful information.
                    const room = this.rulesVersion >= 70 && bestProbe > 0 && !this.winningDirect(p, c) ?
                        (this.hasSkill(p, '隔牆有耳') && p.lastEavesdropTurn !== this.turnNo && this.drawStock ? 3 :
                            Math.max(0, 2 - this.handSpace(p))) : 0;
                    const probeScore =
                        bestProbe - oppLoss * 0.85 - this.handKeepValue(p, id, true) - reserve - (p.usedTurn.試探 || 0) * 1.5 + room;
                    opts.push(
                        choice('use/試探/' + id, convertedProbe ? (interrogate ? '【拷問】將【退回】當作【試探】使用' : '【探底】以【退回】當【試探】') :
                            interrogate ? '【拷問】試探，同陣營摸兩張，異陣營棄兩張' :
                            this.rulesVersion >= 7 ? '【' + title + '】' + c.shortRule : '功能 · ' + title, probeScore, {
                            card: id,
                            ...(interrogate ? { skill: '拷問' } : convertedProbe ? { skill: '探底' } : {}),
                            mode: 'action',
                            directTargets: others.map((q) => q.i)
                        })
                    );
                }
                if (c.name === '燒毀' && burnTargets.length) {
                    const bestBurn = Math.max(...burnPlayers.map((q) => this.burnTargetScore(p, q)));
                    opts.push(
                        choice(
                            'use/燒毀/' + id,
                            this.rulesVersion >= 7 ? '【燒毀】移除一人面前的一張黑情報' : '功能 · 燒毀黑情報',
                            bestBurn - oppLoss * 0.5 - this.handKeepValue(p, id, true) * 0.35,
                            {
                                card: id,
                                mode: 'action',
                                directTargets: burnTargets
                            }
                        )
                    );
                }
                if (c.name === '真偽莫辨' && this.rulesVersion >= 94) {
                    opts.push(choice('use/真偽莫辨/' + id, this.rulesVersion >= 101 ? '【真偽莫辨】每人收一張情報' :
                        '【真偽莫辨】每人收一張情報，僅可發動【狙擊】',
                        this.zhenweiScore(p, others, bestRawSend, oppLoss), { card: id, mode: 'action' }));
                } else if (c.name === '真偽莫辨') {
                    let zwScore = 2.0;
                    const riskySelfOrAlly =
                        this.intelCount(p, '黑') >= 2 ||
                        others.some((q) => this.allyProb(p, q) >= 0.65 && this.intelCount(q, '黑') >= 2);
                    const enemyNearWin = others.some((q) => this.playerWinDanger(p, q) >= 11);
                    if (this.isBlocker(p) || riskySelfOrAlly || enemyNearWin) {
                        zwScore = -12;
                    } else if (
                        this.rulesVersion < 54 && p.role === soyRole &&
                        ['六姐', '老鬼', '情報處長', '致命香水'].includes(p.hero)
                    ) {
                        zwScore = 9.0 - oppLoss * 0.7 - this.handKeepValue(p, id, true) * 0.4;
                    } else if (this.intelCount(p, '黑') === 0 && bestRawSend < 6.0) {
                        zwScore = 7.6 - oppLoss * 0.7 - this.handKeepValue(p, id, true) * 0.5;
                    }
                    opts.push(
                        choice('use/真偽莫辨/' + id, this.rulesVersion >= 7 ? '【真偽莫辨】每位存活角色各收一張情報' : '功能 · 真偽莫辨', zwScore, {
                            card: id,
                            mode: 'action'
                        })
                    );
                }
                // Skill conversions to 鎖定: 刀鋒【亮劍】, 職業殺手【預謀】, 貝雷帽【換日】
                if (
                    lockTargets.length &&
                    this.hasSkill(p, '亮劍') &&
                    (c.name === '試探' || c.name === '退回')
                ) {
                    opts.push(
                        choice('skillLock/亮劍/' + id, '亮劍 · 當【鎖定】', scoreLockOption(id, 0), {
                            card: id,
                            skill: '亮劍',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (lockTargets.length && this.hasSkill(p, '預謀') && c.name === '識破') {
                    opts.push(
                        choice('skillLock/預謀/' + id, '預謀 · 當【鎖定】', scoreLockOption(id, -0.3), {
                            card: id,
                            skill: '預謀',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
                if (
                    lockTargets.length &&
                    this.hasSkill(p, '換日') &&
                    !p.usedTurn.換日 &&
                    c.color === '黑' &&
                    c.name !== '鎖定'
                ) {
                    opts.push(
                        choice('skillLock/換日/' + id, '換日 · 當【鎖定】', scoreLockOption(id, 0.3), {
                            card: id,
                            skill: '換日',
                            mode: 'action',
                            directTargets: lockTargets
                        })
                    );
                }
            }

            // 2. Active character skills in Play Phase
            if (this.rulesVersion >= 33) opts.push(...this.specialTurnOptions(p, '佈局'));
            const placement = this.placementSkill(p);
            if (placement && this.canUseLimited(p, placement)) {
                const targets = this.skillTargets(p, placement);
                const best = Math.max(...targets.flatMap((q) => this.placeableCards(p, q, placement).map((id) => this.ghostCardValue(p, q, id)))) +
                    (placement === '鬼手' && this.skillNumbers?.鬼手.draw || 0) * 3.5;
                // Save the placement for a third intel or a decisive black.
                let score = best - 3;
                if (this.rulesVersion >= 23 && !this.isBlocker(p)) {
                    const reserve = this.rulesVersion >= 69 ? this.limitedSkillReserve(p, placement) : 24;
                    score = best > reserve ? best - reserve : -Infinity;
                }
                opts.push(choice('skill/' + placement, '限定技 · 【' + placement + '】直接置入一張手牌', score, { skill: placement }));
            }
            const snipe = this.sniperOption(p);
            if (snipe) opts.push(snipe);
            if (this.rulesVersion >= 45 && this.rulesVersion < 59 && this.hasSkill(p, '血染玫瑰') && this.turn === p.i && this.phase === '佈局' &&
                p.roseUsesLeft > 0 && !p.usedTurn.血染玫瑰 && others.length) {
                const scores = this.roseUseScores(p, others);
                opts.push(choice('skill/血染玫瑰', '【血染玫瑰】指定一人並翻牌判色（剩 ' + p.roseUsesLeft + ' 次）',
                    Math.max(...scores.values()), { skill: '血染玫瑰' }));
            } else if (this.rulesVersion < 45 && p.concealed && this.hasSkill(p, '血染玫瑰') && others.length) {
                const blackCount = p.hand.filter((id) => this.cards[id].color === '黑').length;
                const bestRose = Math.max(...others.map((q) => this.attackTargetScore(p, q, { lethalBonus: true })));
                const roseScore =
                    blackCount >= 1 && bestRose >= 6.0
                        ? 4.8 + bestRose + Math.min(blackCount, this.rulesVersion >= 2 ? 3 : 2) * 1.8
                        : 2.0;
                opts.push(
                    choice('skill/血染玫瑰', this.rulesVersion >= 7 ? '【血染玫瑰】亮出角色，依判定將手中的黑情報放到一人面前' : '技能 · 亮出【血染玫瑰】', roseScore, {
                        skill: '血染玫瑰'
                    })
                );
            }
            const loyalty = this.loyaltyTargets(p);
            if (loyalty.length) {
                const best = Math.max(...loyalty.map(q => this.supportDrawScore(p, q, 2)));
                opts.push(choice('skill/義氣', '【義氣】指定一人摸兩張牌', best > 0 ? Math.max(8, best) : -Infinity, { skill: '義氣' }));
            }
            if (this.canUseLove(p)) {
                const { targets, burn, draw, mustBurn } = this.loveChoices(p);
                const canBurn = targets.length && this.canUseLove(p, false);
                const recipients = this.rulesVersion < 110 ? this.alivePlayers() :
                    this.canUseLove(p, true) ? others.filter(q => this.canGiveHandCards(p, q, this.loveGiftCount)) : [];
                const bestBurn = canBurn ? Math.max(...targets.map(burn)) : -Infinity;
                const bestDraw = this.rulesVersion >= 41 ? Math.max(...recipients.map(draw)) : -Infinity;
                const best = Math.max(bestBurn, bestDraw);
                // Sending ends the layout phase. Prefer a useful effect before the send (score 7), keeping the two effects in order.
                const beforeSend = this.rulesVersion >= 41 && (best > 0 || mustBurn) ? Math.max(0, 8 - best) : 0;
                if (canBurn) opts.push(choice('skill/愛情', this.rulesVersion >= 26 ? '【愛情】燒毀一張黑情報' : '限定技 · 【愛情】燒毀黑情報',
                    this.rulesVersion >= 26 || bestBurn >= 13 ? bestBurn + beforeSend : -3, { skill: '愛情' }));
                if (this.rulesVersion >= 110) {
                    const amount = countText(this.loveGiftCount) + '張';
                    if (recipients.length) opts.push(choice('skill/愛情/調度', '【愛情】交給他人' + amount + '手牌，自己摸' + amount,
                        bestDraw + beforeSend, { skill: '愛情' }));
                } else if (this.rulesVersion >= 41) opts.push(choice('skill/愛情/摸牌', this.rulesVersion >= 107 ?
                    '【愛情】指定一人摸三張牌' : this.rulesVersion >= 94 ?
                    '【愛情】指定一人摸一張，手牌不足兩張時摸兩張' : '【愛情】指定一人摸兩張牌',
                    bestDraw + beforeSend, { skill: '愛情' }));
            }
            if (
                this.rulesVersion < 12 && !p.concealed &&
                this.hasSkill(p, '合謀') &&
                !p.usedTurn.合謀 &&
                this.intelCount(p, '黑') < 2 &&
                p.hand.some((id) => this.cards[id].color === '黑')
            ) {
                let conspire = p.hand.length >= 2 ? 9.2 : 5.5;
                if (this.rulesVersion >= 3) {
                    const draw = Math.max(...this.alivePlayers().map((q) =>
                        this.conspireDrawValue(p, q, q.hand.length - Number(q.i === p.i))));
                    const cost = Math.max(...p.hand.filter((id) => this.cards[id].color === '黑')
                        .map((id) => this.conspireCardValue(p, id) - sendLossWhenUsing(id)));
                    // Returning to concealment restores 就計. The self-placed black is certain.
                    conspire = draw + 4 + this.recipientOutcomeValue(p, p, '黑', p) + cost;
                }
                opts.push(
                    choice(
                        'skill/合謀',
                        this.rulesVersion >= 7 ? '【合謀】自己收一張黑情報並蓋伏，指定一人摸至多兩張牌' : '技能 · 【合謀】自置黑情報摸二並蓋伏',
                        conspire,
                        { skill: '合謀' }
                    )
                );
            }
            if (
                this.hasSkill(p, '調度') &&
                (p.usedTurn.調度 || 0) < this.dispatchLimit &&
                p.hand.length > 0 &&
                others.some(q => this.handSpace(q) > 0 && this.canTargetWithSkill(p, q, '調度'))
            ) {
                let score;
                if (this.rulesVersion >= 70) {
                    const plan = this.dispatchPlan(p, others.filter(q => this.canTargetWithSkill(p, q, '調度')), sendLossWhenUsing);
                    score = 6 + Math.max(...Array.from(plan.values(), row => row.best));
                } else {
                    const bestAlly = Math.max(...others.filter(q => this.handSpace(q) > 0)
                        .map(q => this.rulesVersion >= 69 ? this.dispatchTargetScore(p, q) : this.allyProb(p, q)));
                    score = this.rulesVersion >= 69 ? 7 + bestAlly - 1 -
                        Math.min(...p.hand.map(id => 0.5 * this.handKeepValue(p, id, true) + sendLossWhenUsing(id))) :
                        bestAlly >= 0.58 ? 9 : -1.5;
                }
                opts.push(
                    choice(
                        'skill/調度',
                        this.skillVersion >= 123 ? '【調度】給一人一張手牌，你補摸一張（剩 ' + (this.dispatchLimit - (p.usedTurn.調度 || 0)) + ' 次）' :
                            this.rulesVersion >= 7 ? '【調度】給一人一張手牌，你補摸一張' : '技能 · 【調度】遞牌並摸一',
                        p.hand.length >= 2 ? score : -1.5,
                        { skill: '調度' }
                    )
                );
            }

            // 3. Transmit Intel options: anchored at 7.0 for best send so worthwhile layout actions (>7.0) run first
            for (const id of p.hand) {
                const c = this.cards[id];
                const sendScore = 7.0 - (bestRawSend - rawSendById.get(id));
                const converted = directSends.get(id);
                if (converted) {
                    const key = this.rulesVersion >= 7 ? 'sendDirect/' : 'sendLocked/';
                    const label = this.rulesVersion >= 7 ?
                        '改用直達（' + colorLabel(this.sendFace(p, id, converted.skill).color) + (converted.skill === '換日' ? '，顏色公開' : '') + '）' :
                        '鎖定直達（' + colorLabel(c.color) + '，指定必收）';
                    opts.push(choice(key + id, converted.skill + ' · ' + label,
                        7.0 - (bestRawSend - converted.value), {
                            card: id, mode: 'send', skill: converted.skill, delivery: '直達', directTargets: others.map((q) => q.i)
                        }));
                }
                if (c.delivery === '直達') {
                    opts.push(
                        choice(
                            'send/' + id,
                            c.locksOnSend ? '鎖定直達（' + colorLabel(c.color) + '，指定必收）' : '傳出情報 · 直達（' + colorLabel(c.color) + '）',
                            sendScore,
                            {
                                card: id,
                                mode: 'send',
                                delivery: c.delivery,
                                directTargets: others.map((q) => q.i)
                            }
                        )
                    );
                } else {
                    opts.push(
                        choice(
                            'send/' + id,
                            '傳出情報 · ' + c.delivery + '（' + colorLabel(c.color) + '）',
                            sendScore,
                            { card: id, mode: 'send', delivery: c.delivery }
                        )
                    );
                }
            }
            return opts;
        }

        *chooseTargetFor(p, promptText, candidates, scorer, { sendColor, ...targeting } = {}) {
            const opts = candidates.map((q) => {
                const known = this.knownRoleOf(p, q);
                const tag = known ? '（' + known + '）' : '';
                return choice(String(q.i), q.hero + tag, scorer(q), { target: q.i,
                    ...(sendColor ? { receiptCount: this.receiptCount(q, sendColor, p.i) } : {}) });
            });
            // A compulsory send still needs an address when every target risks a loss.
            opts.push(choice('cancel', '取消選牌', this.rulesVersion >= 11 && sendColor ? -Infinity : -100));
            const ans = yield* this.ask(p, promptText, opts, targeting);
            if (!ans || ans === 'cancel') return null;
            return this.players[Number(ans)] || null;
        }

        nextTurnSlots(p) {
            const draw = this.drawPhaseCount(p);
            if (!this.hasSkill(p, '拷問') && !this.hasSkill(p, '妙手') && !this.hasSkill(p, '合謀')) return draw;
            const targets = this.skillTargets(p).filter(q => q.i !== p.i && q.hand.length && this.handTheftTargetValue(p, q) > 0.5);
            if (this.hasSkill(p, '拷問') && targets.length && p.hand.some(id => this.isInterrogationCard(p, id))) {
                // Plan one interrogation. Paying a card first creates one slot.
                const steal = Math.min(this.interrogationTheftCount, Math.max(...targets.map(q => q.hand.length)));
                return draw + steal + Math.min(this.interrogationDrawCount, this.drawStock) - 1;
            }
            if (this.hasSkill(p, '合謀')) return draw + Math.min(this.collusionLimit, targets.reduce((sum, q) => sum + q.hand.length, 0));
            if (!this.hasSkill(p, '妙手')) return draw;
            const hand = targets.some(q => q.hand.length >= this.theftMinimum('妙手'));
            const intel = this.hasSkill(p, '偷天') && this.bestIntelTheft(p, this.roundNo + 1) > 0;
            return draw + (hand ? this.sleightTheftCount : 0) + Number(intel);
        }

        endTurnDiscardScores(p, nextDraw) {
            // Probes and off-turn skills can fill slots before our next draw.
            // Extra room is worth a spare, never a forced discard of a live response.
            const current = this.rulesVersion >= 94;
            const reactive = current && (this.hasNativeQuickDecrypt(p) ||
                ['陽謀', '英雄', '城府', '隔牆有耳', '攻守兼備'].some(skill => this.hasSkill(p, skill)));
            const free = this.handSpace(p) - (current ? this.nextTurnSlots(p) : nextDraw);
            let room = free < 0 ? 2 : free < (reactive ? 2 : 1) ? 1 : 0;
            if (!current) {
                // Historical rules priced only the next regular draw.
                room = this.rulesVersion >= 69 ? 2 * (1 - this.contestCardRate) ** (this.alivePlayers().length - 1) : 2;
                if (!(free < 0) || this.hasSkill(p, '調香')) room = -1;
            }
            const copies = name => p.hand.filter(id => this.cards[id].name === name).length;
            const returns = current && copies('退回');
            const probes = current && copies('試探');
            return p.hand.map(id => {
                const card = this.cards[id];
                const wanted = this.valuesMissionColor(p, card.color) || this.countsTowardWin(p, card.color);
                const finisher = this.rulesVersion >= 69 && (this.oneFromWin(p, p.role, card.color) || this.winningDirect(p, card));
                const base = this.discardKeepValue(p, id, Number(wanted) + (this.lastDefense(p, id) ? 2.5 : 0));
                if (!current) return room - base - (finisher ? 6 : 0);
                const keep = base + (finisher ? 6 : 0);
                if (card.name === '退回') {
                    // Re-evaluate after each discard. Keep the best color and a
                    // second copy only when it can serve a purpose of its own.
                    if (returns > 2) return 12 - keep;
                    if (returns === 1) return -keep - 1;
                    const conversion = this.canExchangeProbe(p) || this.hasSkill(p, '亮劍');
                    return (conversion ? room : Math.max(room, 1)) - keep;
                }
                if (card.name === '直達情報') {
                    const duplicate = p.hand.some(other => other !== id && this.cards[other].name === card.name &&
                        this.cards[other].color === card.color);
                    // Plain directs have no response ability. Retain a usable
                    // send or black attack, not a stack of identical sends.
                    if (duplicate && !finisher) return 12 - keep;
                    if (!wanted && card.color !== '黑' && p.role !== soyRole && p.hand.length > 1) return 2 - keep;
                    return room - keep - 1;
                }
                if (card.name === '試探') {
                    const reserve = probes === 1 || this.hasSkill(p, '亮劍') || this.hasSkill(p, '隔牆有耳');
                    return Math.max(room, probes > 2 ? 2 : 0) - keep - (reserve ? 2.5 : 0);
                }
                // 截獲 and 調虎離山 can be chained. A spare 調包 can save
                // another seat. Still discard a swap that is too risky to lose.
                return -keep - 0.5;
            });
        }

        *endTurnDiscard(p, nextDraw) {
            if (this.rulesVersion < 118) return yield* this.discardAtTurnEnd(p, nextDraw, true);
            // Start at the active seat even if it was eliminated during the turn.
            for (const seat of this.orderFrom(p.i)) {
                if (this.winner) break;
                if (seat === p || seat.hand.length > this.endTurnHandLimit)
                    yield* this.discardAtTurnEnd(seat, nextDraw, seat === p);
            }
        }

        *discardAtTurnEnd(p, nextDraw, active) {
            while (p.alive && !this.winner) {
                const excess = this.rulesVersion >= 118 ? p.hand.length - this.endTurnHandLimit : 0;
                if (!active && excess <= 0) return;
                const skills = active && this.rulesVersion >= 33 ? this.specialTurnOptions(p, '棄牌') : [];
                // Without a pass option, a declined skill can outrank every forced discard
                // and send the BOT back to the same prompt after cancelling its target.
                if (this.rulesVersion >= 120 && excess > 0)
                    for (const skill of skills) if (skill.score <= 0) skill.score = -Infinity;
                if (!p.hand.length && !skills.length) return;
                this.phase = '棄牌';
                const scores = this.endTurnDiscardScores(p, nextDraw);
                const options = p.hand.map((id, i) =>
                    choice('discard/' + id, '棄置 ' + this.cardSummary(id), scores[i], { card: id, mode: 'discard' }));
                options.push(...skills);
                if (excess <= 0) options.push(choice('pass', '結束回合', 0));
                const prompt = excess > 0 ? '回合末請選牌棄至 ' + this.endTurnHandLimit + ' 張，還要棄 ' + excess + ' 張。' :
                    skills.length ? '回合結束前，可發動技能、棄置手牌，或直接結束回合。' :
                    '回合末可逐張棄置手牌。想保留其餘手牌時，點「結束回合」。';
                const key = yield* this.ask(p, prompt, options);
                if (!key || key === 'pass') break;
                if (key.startsWith('skill/')) {
                    yield* this.playSpecialSkill(p, key.slice(6));
                    continue;
                }
                this.discardHandCard(p, Number(key.split('/')[1]));
                this.event('discard', p, p.hero + '在回合末棄置了 1 張手牌');
            }
        }

        *runTurn(p) {
            this.turn = p.i;
            this.turnNo++;
            p.usedTurn = {};
            this.lockedSeats.clear();
            this.luredSeats.clear();
            this.transit = null;

            // 1. 摸牌階段
            this.phase = '摸牌';
            // Her round runs between her own turns, independently of the table's first seat.
            const perfumeDraw = p.perfumeInterferences != null ? this.drawPhaseCount(p) : null;
            if (perfumeDraw != null) p.perfumeInterferences = 0;
            // Every living seat's turn charges 血染玫瑰, so each death slows it down.
            for (const q of this.players) if (q.alive && q.roseEnergy != null) q.roseEnergy++;
            this.event('turn', p, p.hero + '的回合開始');
            while (this.canDisguise(p)) {
                const key = yield* this.ask(p, '回合開始，可以先易容，再結算新角色的回合開始技能。',
                    [choice('skill/易容', '【易容】複製一名角色', this.rulesVersion >= 124 ? 2 : 0, { skill: '易容' }), choice('pass', '繼續回合', 1)]);
                if (key !== 'skill/易容') break;
                yield* this.playSpecialSkill(p, '易容');
                if (this.winner) return;
            }
            this.burnAtTurnStart(p);
            if (this.rulesVersion >= 16) {
                if (this.rulesVersion < 116 && this.hasSkill(p, '擊殺')) yield* this.placeBlackIntel(p, '擊殺');
                if (this.rulesVersion >= 59 && this.hasSkill(p, '血染玫瑰')) yield* this.placeBlackIntel(p, '血染玫瑰');
                if (this.hasSkill(p, '妙手')) yield* this.stealRandomHand(p, '妙手', { count: this.sleightTheftCount });
                if (this.hasSkill(p, '偷天')) yield* this.takeTableIntel(p);
                if (!p.alive || this.winner) {
                    if (!this.winner && this.rulesVersion >= 118) yield* this.endTurnDiscard(p);
                    return;
                }
            }
            if (this.rulesVersion >= 74) yield* this.offerCollusion(p, '先摸牌');
            // Resolve pre-draw thefts before checking for an empty hand. 易容
            // can also acquire or replace 調香 during the start-of-turn window.
            const drawCount = perfumeDraw != null && this.hasSkill(p, '調香') ? perfumeDraw : this.drawPhaseCount(p);
            const fixedDraw = this.rulesVersion >= 118 && p.role === soyRole;
            const emptyStart = this.rulesVersion >= 94 && !fixedDraw && !p.hand.length && !this.hasSkill(p, '調香') &&
                (this.rulesVersion >= 99 || !this.hasSkill(p, '精明'));
            if (this.hasSkill(p, '精明') && !fixedDraw) {
                const effect = this.rulesVersion >= 99 ? '，本次多摸一張牌' : this.rulesVersion < 5 ? '摸 3 張牌' : '';
                this.event('skill', p, p.hero + '發動【精明】' + effect, { skill: '精明' });
            }
            yield* this.drawCards(p, drawCount, { emptyStart });
            if (this.rulesVersion >= 12 && this.rulesVersion < 74 && this.hasSkill(p, '合謀')) {
                this.phase = '佈局';
                yield* this.grantDraw(p, '合謀');
            }

            // 2. 佈局與發送情報階段
            let sentIntel = false;
            while (p.alive && !this.winner && !sentIntel) {
                this.phase = '佈局';
                if (!p.hand.length) {
                    yield* this.drawCards(p, 1);
                    if (!p.hand.length && this.rulesVersion < 12) break;
                }
                const opts = this.buildPlayOptions(p);
                if (!opts.length) break;
                if (!p.hand.length) opts.push(choice('pass', '結束回合', 0));
                const ans = yield* this.ask(
                    p,
                    p.hand.length ? '佈局階段：可先打出功能牌或技能，再選 1 張手牌傳出情報' : '目前沒有手牌，可發動技能或結束回合',
                    opts
                );
                if (!ans || ans === 'pass') break;

                if (ans.startsWith('use/鎖定/')) {
                    const cid = Number(ans.split('/')[2]);
                    const remaining = p.hand.filter((id) => id !== cid);
                    const targets = this.alivePlayers().filter(
                        (q) => q.i !== p.i && !this.lockedSeats.has(q.i)
                    );
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【鎖定】請點選要強制接收情報的角色',
                        targets,
                        (q) => this.lockTargetScore(p, q, remaining)
                    );
                    if (target) yield* this.useFunctionCard(p, cid, this.resolveLock(p, cid, target));
                    continue;
                }
                if (ans.startsWith('skillLock/')) {
                    const [, skillName, cidStr] = ans.split('/');
                    const cid = Number(cidStr);
                    const remaining = p.hand.filter((id) => id !== cid);
                    const targets = this.alivePlayers().filter(
                        (q) => q.i !== p.i && !this.lockedSeats.has(q.i)
                    );
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【' + skillName + ' · 鎖定】請點選要鎖定的目標角色',
                        targets,
                        (q) => this.lockTargetScore(p, q, remaining)
                    );
                    if (target) yield* this.useFunctionCard(p, cid, this.resolveLock(p, cid, target, skillName));
                    continue;
                }
                if (ans.startsWith('use/探底/')) {
                    const cid = Number(ans.split('/')[2]);
                    const target = yield* this.chooseTargetFor(p, '【探底】選擇一名其他存活角色。只有你會得知其陣營。',
                        this.alivePlayers().filter(q => q.i !== p.i), q => this.inquiryTargetScore(p, q));
                    if (target) yield* this.useFunctionCard(p, cid, this.resolveInquiry(p, cid, target));
                    continue;
                }
                if (ans.startsWith('recast/')) {
                    this.recastProbe(p, Number(ans.split('/')[1]));
                    continue;
                }
                if (ans.startsWith('use/試探/')) {
                    const cid = Number(ans.split('/')[2]);
                    const spec = probeKinds[this.cards[cid].probe];
                    const targets = this.alivePlayers().filter((q) => q.i !== p.i);
                    const target = yield* this.chooseTargetFor(
                        p,
                        this.probeEffectCount(p) === 2 ? '【拷問】試探一名其他存活角色。同陣營摸兩張，異陣營棄兩張。只有你會得知他的陣營。' +
                            (this.canDrawForInterrogation(p) ? '結算後你再摸一張。' : '') :
                        this.rulesVersion >= 80 ? (spec ? '【' + spec.title + '】選擇一名其他存活角色。' + this.cards[cid].shortRule :
                            '【探底】以【退回】查明一名其他存活角色的陣營，只有你可見，不摸棄。') :
                        this.rulesVersion >= 32 ? '【試探】選擇一名其他存活角色。只有你會得知他的陣營。' :
                        '【' + spec.title + '】請點選試探目標（' + spec.summary + '）' +
                            (this.rulesVersion >= 9 ? '只有你看得到試探條件和結果。' : ''),
                        targets,
                        (q) => this.probeTargetScore(p, q, spec),
                        { harmfulTarget: q => this.canInterrogate(p, q) && !this.ally(p, q) &&
                            q.hand.length + (this.hasSkill(q, '城府') ? this.drawableCount(q, 2) : 0) > Number(spec?.effect === 'discard') }
                    );
                    if (target) yield* this.useFunctionCard(p, cid, this.resolveProbe(p, cid, target));
                    continue;
                }
                if (ans.startsWith('use/燒毀/')) {
                    const cid = Number(ans.split('/')[2]);
                    yield* this.playBurn(p, cid);
                    continue;
                }
                if (ans.startsWith('use/真偽莫辨/')) {
                    const cid = Number(ans.split('/')[2]);
                    yield* this.useFunctionCard(p, cid, this.resolveZhenwei(p, cid));
                    continue;
                }
                if (ans === 'skill/復寫' || ans === 'skill/易容' || (this.rulesVersion >= 74 && ans === 'skill/合謀')) {
                    yield* this.playSpecialSkill(p, ans.slice(6));
                    continue;
                }
                if (ans === 'skill/鬼手' || ans === 'skill/搜取') {
                    yield* this.playGhostHand(p);
                    continue;
                }
                if (ans === 'skill/狙擊') {
                    yield* this.playSniper(p);
                    continue;
                }
                if (ans === 'skill/義氣') {
                    yield* this.playLoyalty(p);
                    continue;
                }
                if (ans === 'skill/愛情' || ans === 'skill/愛情/摸牌' || ans === 'skill/愛情/調度') {
                    yield* this.playLove(p, ans !== 'skill/愛情');
                    continue;
                }
                if (ans === 'skill/血染玫瑰') {
                    const targets = this.alivePlayers().filter((q) => q.i !== p.i);
                    const scores = this.rulesVersion >= 48 ? this.roseUseScores(p, targets) : null;
                    const target = yield* this.chooseTargetFor(
                        p,
                        '【血染玫瑰】請選擇目標角色',
                        targets,
                        q => scores ? scores.get(q.i) : this.rulesVersion >= 45 ? this.blackReceiptValue(p, q, p) :
                            this.attackTargetScore(p, q, { lethalBonus: true })
                    );
                    if (target) {
                        const counted = this.rulesVersion >= 45;
                        if (counted) {
                            p.roseUsesLeft--;
                            p.usedTurn.血染玫瑰 = true;
                            if (!this.pile.length) this.openFreshDeck();
                        }
                        this.revealHero(p, '血染玫瑰');
                        // Looking at the final card leaves it on top of the same deck.
                        const top = counted ? this.pile.at(-1) : this.takeFromPile();
                        if (top != null) {
                            const isBlack = this.cards[top].color === '黑';
                            const returnJudgment = this.rulesVersion >= 2;
                            this.event(
                                'skill',
                                p,
                                p.hero + '對' + target.hero + '發動【血染玫瑰】，翻出【' + colorLabel(this.cards[top].color) + '·' +
                                    this.cards[top].name + (returnJudgment ? '】，判定後放回牌庫頂' : '】！') +
                                    (counted ? '（本局剩 ' + p.roseUsesLeft + ' 次）' : ''),
                                { skill: '血染玫瑰', card: top, target: target.i, targets: [target.i] }
                            );
                            if (returnJudgment) {
                                if (!counted) this.pile.push(top);
                            } else if (isBlack) {
                                yield* this.receiveIntel(target, top, p);
                            } else {
                                this.discard.push(top);
                            }
                            const limit = isBlack ? (counted || !returnJudgment ? 2 : 3) : 1;
                            let placed = 0;
                            for (; placed < limit && target.alive && (!counted || p.alive) && !this.winner; placed++) {
                                const bHand = p.hand.filter((id) => this.cards[id].color === '黑');
                                if (!bHand.length) break;
                                const value = this.rulesVersion >= 48 && !this.roseOpportunity(p, target) ? -Infinity :
                                    counted ? this.rosePlacementValue(p, target) : 10;
                                const bOpts = bHand.map((id) =>
                                    choice(
                                        String(id),
                                        '置入黑情報 · ' + this.cardSummary(id),
                                        value - this.handKeepValue(p, id, true) * 0.4,
                                        { card: id, ...(this.rulesVersion >= 7 ? { placeAt: target.i } : {}),
                                            ...(this.rulesVersion >= 49 ? { placedCard: this.cards[id].roseId } : {}) }
                                    )
                                );
                                bOpts.push(choice('done', '結束置入', 0));
                                const bPick = yield* this.ask(
                                    p,
                                    '【血染玫瑰】可再從手牌置入至多 ' + (limit - placed) + ' 張黑情報到' + target.hero + '面前',
                                    bOpts
                                );
                                if (!bPick || bPick === 'done') break;
                                const bid = Number(bPick);
                                const hIdx = p.hand.indexOf(bid);
                                if (hIdx >= 0) {
                                    p.hand.splice(hIdx, 1);
                                    const placedId = this.rulesVersion >= 49 ? this.cards[bid].roseId : bid;
                                    if (counted) this.event('skill', p, p.hero + '以【血染玫瑰】將第 ' + (placed + 1) +
                                        ' 張黑情報置於' + target.hero + '面前',
                                        { skill: '血染玫瑰', card: placedId, target: target.i, targets: [target.i], placing: true });
                                    yield* this.receiveIntel(target, placedId, p);
                                }
                            }
                            if (counted && !placed) this.event('skill', p, p.hero + '結束【血染玫瑰】，本次未置入黑情報',
                                { skill: '血染玫瑰', target: target.i });
                        }
                    }
                    continue;
                }
                if (ans === 'skill/合謀') {
                    const bHand = p.hand.filter((id) => this.cards[id].color === '黑');
                    if (bHand.length) {
                        const sends = this.rulesVersion >= 3 ? this.scoreHandSends(p) : null;
                        const bOpts = bHand.map((id) =>
                            choice(
                                String(id),
                                '自置黑情報 · ' + this.cardSummary(id),
                                sends ? this.conspireCardValue(p, id) - sends.sendLossWhenUsing(id) : 8 - this.handKeepValue(p, id, true),
                                { card: id, ...(this.rulesVersion >= 7 ? { placeAt: p.i } : {}) }
                            )
                        );
                        bOpts.push(choice('cancel', '取消', -100));
                        const bPick = yield* this.ask(p, '【合謀】選擇一張黑色手牌置入自己情報區', bOpts);
                        if (bPick && bPick !== 'cancel') {
                            const bid = Number(bPick);
                            const hIdx = p.hand.indexOf(bid);
                            if (hIdx >= 0) {
                                p.usedTurn.合謀 = true;
                                p.hand.splice(hIdx, 1);
                                this.concealHero(p, '合謀');
                                yield* this.receiveIntel(p, bid, p);
                                if (!this.winner && p.alive) {
                                    const alive = this.alivePlayers();
                                    const dOpts = alive.map((q) => {
                                        const pAlly = this.allyProb(p, q);
                                        const s = this.rulesVersion >= 3 ? this.conspireDrawValue(p, q, q.hand.length) :
                                            q.i === p.i ? 8.5 : pAlly >= 0.7 ? 9.5 * pAlly : -5;
                                        return choice(
                                            String(q.i),
                                            q.hero + (q.i === p.i ? '（自己）' : '') + (this.rulesVersion >= 5 ? ' · 可摸 ' + this.drawableCount(q, 2) + ' 張' : ''),
                                            s,
                                            { target: q.i }
                                        );
                                    });
                                    const dPick = yield* this.ask(p, this.rulesVersion >= 5 ? '【合謀】選一人摸牌，最多兩張' : '【合謀】請選擇一名存活角色摸兩張牌', dOpts);
                                    const drawTarget = this.players[Number(dPick)] || p;
                                    yield* this.drawCards(drawTarget, 2);
                                }
                            }
                        }
                    }
                    continue;
                }
                if (ans === 'skill/調度') {
                    const others = this.skillTargets(p, '調度').filter(q => q.i !== p.i && this.handSpace(q) > 0);
                    if (others.length && p.hand.length) {
                        const plan = this.rulesVersion >= 70 ? this.dispatchPlan(p, others, this.scoreHandSends(p).sendLossWhenUsing) : null;
                        const dest = yield* this.chooseTargetFor(
                            p,
                            '【調度】請選擇要遞交手牌的目標角色',
                            others,
                            (q) => plan ? plan.get(q.i).best : this.dispatchTargetScore(p, q)
                        );
                        if (dest && p.hand.length) {
                            const susp = this.suspectedOwnColor(p, dest);
                            const finishers = this.rulesVersion >= 58 ? p.hand.filter(id => this.winningDirect(p, this.cards[id])) : [];
                            const sends = this.rulesVersion === 69 ? this.scoreHandSends(p) : null;
                            const gOpts = p.hand.map((id, i) => {
                                if (plan) return choice(id, '交給' + dest.hero + ' · ' + this.cardSummary(id),
                                    plan.get(dest.i).scores[i], { card: id });
                                const col = this.cards[id].color;
                                const fit = sends ? campRoles.reduce((value, role) =>
                                    value + (this.advancesFaction(dest, role, col) ? 5 * this.roleProbs(p)[dest.i][role] : 0), 0) :
                                    susp && col === susp ? 5 : col !== '黑' ? 2.5 : 0.5;
                                const reserve = finishers.length === 1 && finishers[0] === id;
                                return choice(
                                    String(id),
                                    '交給' + dest.hero + ' · ' + this.cardSummary(id),
                                    reserve ? -factionWinValue : 4 + fit - this.handKeepValue(p, id, true) * 0.5 -
                                        (sends ? sends.sendLossWhenUsing(id) : 0),
                                    { card: id }
                                );
                            });
                            gOpts.push(choice('cancel', '取消', -100));
                            const gPick = yield* this.ask(p, '【調度】選擇一張手牌交給' + dest.hero, gOpts);
                            if (gPick && gPick !== 'cancel') {
                                const gid = Number(gPick);
                                if (this.rulesVersion >= 25 && p.ai && p.hand.includes(gid) && this.handSpace(dest))
                                    this.observeSupport(p, dest, '調度');
                                if (this.moveToHand(dest, p.hand, gid)) {
                                    p.usedTurn.調度 = (p.usedTurn.調度 || 0) + 1;
                                    this.noteSkillUse(p, '調度');
                                    this.publicClues[p.i].helpful[dest.i] += 0.8;
                                    this.event('skill', p, p.hero + '發動【調度】，將 1 張手牌交給' + dest.hero + (this.rulesVersion < 5 ? '並摸 1 張牌' : ''), {
                                        skill: '調度',
                                        target: dest.i,
                                        targets: [dest.i]
                                    });
                                    yield* this.drawCards(p, 1);
                                    this.checkVictory();
                                }
                            }
                        }
                    }
                    continue;
                }
                if (ans.startsWith('send/') || ans.startsWith('sendDirect/') || ans.startsWith('sendLocked/')) {
                    const cid = Number(ans.split('/')[1]);
                    const c = this.cards[cid];
                    if (!c || !p.hand.includes(cid)) continue;
                    const skill = ans.startsWith('send/') ? null : this.directSendSkill(p, c);
                    const locking = c.locksOnSend || (this.rulesVersion < 7 && skill);
                    if (c.delivery === '直達' || skill) {
                        const color = this.sendFace(p, cid, skill).color;
                        const others = this.alivePlayers().filter((q) => q.i !== p.i);
                        const routes = new Map();
                        const target = yield* this.chooseTargetFor(
                            p,
                            this.rulesVersion >= 7 ? '選一人直達傳出' + intelNature(color) + '。' + D.directSendVisibility(skill, this.rulesVersion) +
                                (this.hasSkill(p, '密令') ? '選好收件人後，可決定是否下達【密令】。' : '對方可以收下，也可以拒收退回給你。') :
                                locking ? '【鎖定直達】點選收件人。這張情報到他面前時必收。' : '【直達情報】請點選要將這份情報直達給哪位角色',
                            others,
                            (q) => this.directSendTargetScore(p, q, cid, routes, skill), {
                                sendColor: this.rulesVersion >= 7 ? color : null,
                                blackAttack: color === '黑',
                                harmfulTarget: color === '黑' && this.hasSkill(p, '密令') && ((q, score) =>
                                    q.hero !== '偽造師' && !this.ally(p, q) && this.directSendScores(p, q, cid, routes, skill).sealed === score)
                            }
                        );
                        if (!target) continue;
                        sentIntel = yield* this.transmitIntel(p, cid, target.i, skill);
                    } else {
                        yield* this.transmitIntel(p, cid, null);
                        sentIntel = true;
                    }
                }
            }
            if (this.rulesVersion >= 11) yield* this.endTurnDiscard(p, drawCount);
        }

        // From v124 線報員 and 偽造師 are scored by what brings them to three, as everywhere else.
        roundCounts() {
            const count = this.rulesVersion >= 124 ? (p, i) => this.winningProgress(p, campRoles[i]) : (p, i) => this.intelCount(p, colors[i]);
            return this.players.map(p => [count(p, 0), count(p, 1), Number(!p.alive)]);
        }

        // From v124 a full tie goes to the side whose first turn came later: 1 for red, -1 for blue.
        roundTie(roles) {
            if (this.rulesVersion < 124) return 0;
            const first = this.players.map((_, i) => roles[(this.firstSeat + i) % roles.length]).find(role => role !== soyRole);
            return first === campRoles[0] ? -1 : 1;
        }

        finishByIntel() {
            const roles = this.players.map(p => p.role);
            const scores = intelStandings(this.roundCounts(), roles, this.rulesVersion);
            const [red, blue] = scores;
            const deciding = decidingStat(scores);
            const result = intelResult(scores, this.roundTie(roles));
            this.winner = result ? campRoles[result > 0 ? 0 : 1] : '平手';
            const labels = this.rulesVersion >= 124 ? ['個人最高己方情報', '陣亡人數（少者勝）', '全隊己方情報'] :
                this.rulesVersion >= 122 ? ['個人最高己方色', '陣亡人數（少者勝）', '全隊己方色'] :
                ['個人最高己方色', '全隊己方色', '全隊紅藍合計'];
            const comparisons = labels.slice(0, deciding < 0 ? labels.length : deciding + 1)
                .map((label, i) => label + ' ' + Math.abs(red[i]) + ' 比 ' + Math.abs(blue[i]));
            this.winReason = '第 ' + this.roundNo + ' 輪結束，紅方對藍方，' + comparisons.join('，') + '。' +
                (deciding >= 0 ? '' : result ? '三項相同，由後手陣營獲勝。' : '三項相同，平手。') + (result ? this.winner + '獲勝！' : '');
            this.event('victory', null, this.winReason, { winner: this.winner, roundLimit: true });
        }

        *run() {
            const firstSeat = this.turn;
            if (this.rulesVersion >= 121) this.firstSeat = firstSeat;
            let cursor = firstSeat;
            while (!this.winner && (this.rulesVersion >= 3 || this.turnNo < 100)) {
                // Cross the original starting seat even if it has since been eliminated.
                if (this.rulesVersion >= 27 && cursor === firstSeat) {
                    if (this.rulesVersion >= 120 && this.roundNo >= this.roundLimit) {
                        this.finishByIntel();
                        return;
                    }
                    if (this.rulesVersion >= 29) this.roundNo++;
                    for (const p of this.players) {
                        delete p.usedRoundSkill;
                        delete p.usedRoundBurn;
                    }
                }
                const p = this.players[cursor];
                if (p.alive) {
                    yield* this.runTurn(p);
                }
                cursor = (cursor + 1) % this.players.length;
            }
            if (!this.winner) {
                // Tie-break after 100 turns so matches always settle cleanly
                const redScore = this.players
                    .filter((p) => p.alive && p.role === '潛伏戰線')
                    .reduce((s, p) => s + this.intelCount(p, '紅') * 3 - this.intelCount(p, '黑'), 0);
                const blueScore = this.players
                    .filter((p) => p.alive && p.role === '軍情處')
                    .reduce((s, p) => s + this.intelCount(p, '藍') * 3 - this.intelCount(p, '黑'), 0);
                this.winner = redScore >= blueScore ? '潛伏戰線' : '軍情處';
                this.winReason = '牌局屆滿，依情報優勢由' + this.winner + '獲勝！';
                this.event('victory', null, this.winReason, { winner: this.winner });
            }
        }

        optionView(seat, { score, ...opt }) {
            if (this.rulesVersion < 7) return opt;
            const card = this.cards[opt.card];
            if (opt.placeAt != null) {
                const preview = this.placementView(seat, seat, opt.placeAt, opt.placedCard ?? opt.card);
                const name = opt.placeAt === seat ? '你' : this.players[opt.placeAt].hero;
                return { ...opt, preview, label: opt.label + ' · ' + intelCountChange(name, preview.count) };
            }
            const replacement = opt.key.startsWith('swap/') ? opt.card : null;
            if (this.transit && (opt.nextRecipient != null || replacement != null)) {
                return { ...opt, preview: this.transitView(seat, opt.nextRecipient, replacement, opt.as || card?.name) };
            }
            if (opt.mode !== 'send') return opt;
            if (opt.directTargets) {
                const color = this.sendFace(this.players[seat], opt.card, opt.skill).color;
                const counts = opt.directTargets.map((i) => [i, this.receiptCount(this.players[i], color, seat)]);
                return { ...opt, receiptCounts: Object.fromEntries(counts) };
            }
            const sender = this.players[seat];
            const holder = this.routeAfter(sender, sender, opt.delivery)[0];
            return { ...opt, preview: { sender: seat, holder: holder.i, delivery: opt.delivery, faceUp: opt.delivery === '文本',
                cardId: opt.card, count: this.receiptCount(holder, card.color, seat) } };
        }

        view(seat) {
            const drafting = this.phase === '選將';
            const pendingOpening = drafting && this.rulesVersion >= 64;
            const turn = drafting
                ? this.draftSeat >= 0
                    ? [this.draftSeat]
                    : []
                : this.prompt && !this.winner && !this.botContestPending
                  ? [this.prompt.seat]
                  : [];
            const myTurn = turn.includes(seat);
            const report = this.seatReports.get(seat);
            const viewer = this.players[seat];
            const prediction = report && this.predictionFor(viewer, true);
            return {
                native: true,
                ...(this.rulesVersion >= 115 ? { difficulty: this.difficulty,
                    canChooseDifficulty: drafting && myTurn && seat === this.soloSeat } : {}),
                ...(this.rulesVersion >= 65 ? { openingStatus: drafting ?
                    poolStatus(openingPool(this.rulesVersion), this.rulesVersion) : this.openingStatus } : {}),
                ...(viewer?.showAllFactions ? { showAllFactions: true } : {}),
                ...(viewer?.showSoyFaction ? { showSoyFaction: true } : {}),
                ...(this.rulesVersion >= 3 ? { rulesVersion: this.rulesVersion } : {}),
                ...(this.intelCopies?.length ? { intelCopies: this.intelCopies.slice() } : {}),
                ...(report ? {
                    rolePredictions: report.predictions.slice(),
                    roleProbs: prediction.probs,
                    ...(prediction.deals ? { roleDeals: prediction.deals } : {}),
                    ...(this.rulesVersion >= 7 ? { intelHistory: report.intel.slice(),
                        publicSeatHistory: this.publicSeatHistory.map((history) => history.slice()) } : {})
                } : {}),
                ...(this.responseChain ? { responseOrder: this.responseOrder(), responsePhase: this.responseChain[0].phase } : {}),
                phase: this.phase,
                active: pendingOpening ? null : this.turn,
                turnNo: this.turnNo,
                ...(this.roundNo ? { roundNo: this.roundNo } : {}),
                turn,
                over: !!this.winner,
                winner: this.winner,
                winReason: this.winReason,
                deck: this.pile.length,
                discard: this.discard.length,
                currentUseId: this.currentUseId,
                lockedSeats: [...this.lockedSeats],
                luredSeats: [...this.luredSeats],
                transit: this.transitView(seat),
                draft: drafting && myTurn ? this.available() : null,
                decision: myTurn && !this.winner ? (drafting && this.rulesVersion >= 35 ? 'draft/' + this.actions.length : String(this.serial)) : null,
                prompt: !drafting && myTurn && this.prompt ? this.prompt.text : '',
                options:
                    !drafting && myTurn && this.prompt
                        ? this.prompt.options.map((opt) => this.optionView(seat, opt))
                        : [],
                players: this.players.map((p) => {
                    const roleVisible = (this.displaysFaction(viewer, p) && !(pendingOpening && p.ai)) || p.i === seat || !p.alive || !!this.winner ||
                        (this.rulesVersion >= 3 && !!this.publicClues[p.i].confirmed);
                    const showHero = !drafting || p.i === seat;
                    const usedTurnSkill = showHero && this.usedTurnSkill(p);
                    const entry = {
                        i: p.i,
                        name: p.name,
                        ai: p.ai,
                        ready: !!p.hero,
                        role: roleVisible ? p.role : null,
                        camp: roleVisible ? p.camp : null,
                        hero: showHero ? p.hero : null,
                        female: showHero ? p.female : false,
                        concealed: showHero ? p.concealed : false,
                        skills: showHero ? this.playerSkills(p) : [],
                        ...(showHero && p.originalHero ? { originalHero: p.originalHero, usedDisguise: p.disguiseRound === this.roundNo } : {}),
                        ...(this.rulesVersion < 3 ? { secretMission: showHero && p.hero ? secretMissions[p.hero] : null } : {}),
                        usedOnce: { ...p.usedOnce },
                        ...(usedTurnSkill ? { usedTurnSkill } : {}),
                        ...(this.rulesVersion >= 88 && usedTurnSkill === '合謀' ? { collusionLeft: this.collusionLeft(p) } : {}),
                        ...(showHero && this.namedRefillSeats(p).length ? { refilledSeats: this.namedRefillSeats(p).slice() } : {}),
                        ...(showHero && p.perfumeInterferences != null ? { perfumeInterferences: p.perfumeInterferences } : {}),
                        ...(seat === this.turn && p.lastInterrogatedTurn === this.turnNo ? { interrogated: true } : {}),
                        ...(this.turn === p.i && p.usedTurn.愛情 ? { usedLove: true } : {}),
                        ...(this.turn === p.i && p.usedTurn.贈牌 ? { usedLoveGift: true } : {}),
                        ...(p.usedRoundSkill ? { usedRoundSkill: p.usedRoundSkill } : {}),
                        ...(p.usedRoundBurn ? { usedRoundBurn: p.usedRoundBurn } : {}),
                        ...(p.roseBurnPending ? { roseBurnPending: true } : {}),
                        ...(showHero && p.sniperUsesLeft != null ? { sniperUsesLeft: p.sniperUsesLeft } : {}),
                        ...(showHero && p.roseUsesLeft != null ? { roseUsesLeft: p.roseUsesLeft } : {}),
                        ...(showHero && p.roseEnergy != null ? { roseEnergy: p.roseEnergy } : {}),
                        ...(showHero && p.skillUses ? { skillUses: p.skillUses } : {}),
                        ...(showHero && this.turn === p.i && p.usedTurn.血染玫瑰 ? { usedRose: true } : {}),
                        alive: p.alive,
                        handCount: p.hand.length,
                        intel: p.intel.slice(),
                        counts: {
                            紅: this.intelCount(p, '紅'),
                            藍: this.intelCount(p, '藍'),
                            黑: this.intelCount(p, '黑'),
                            ...(showHero && p.hero === '偽造師' ? { 己色: this.wildCount(p) } : {})
                        }
                    };
                    if (p.i === seat) entry.hand = p.hand.slice();
                    const probe = viewer?.probeResults?.get(p.i);
                    if (probe) entry.probeResult = probe;
                    return entry;
                }),
                events: viewer?.probeEvents?.size ? this.events.map((e) =>
                    viewer.probeEvents.has(e.id) ? { ...e, ...viewer.probeEvents.get(e.id) } : e) : this.events
            };
        }

        static replay(record) {
            const indices = Object.keys(record.players)
                .map(Number)
                .sort((a, b) => a - b);
            const seats = indices.map((i) => ({
                name: record.players[i].name,
                ai: record.players[i].ai
            }));
            const match = new Match(seats, record.seed, record.rulesVersion ?? 1, record.opening, record.openingStatus);
            for (const move of record.actions) {
                if (!match.move(move.seat, move)) {
                    throw Error('無法重播第 ' + (match.actions.length + 1) + ' 個動作');
                }
            }
            return match;
        }

        record() {
            return {
                ...(this.rulesVersion >= 2 ? { rulesVersion: this.rulesVersion } : {}),
                finished: !!this.winner,
                seed: this.seed,
                ...(this.rulesVersion >= 64 && this.driver ? { opening: this.opening } : {}),
                ...(this.rulesVersion >= 65 && this.driver ? { openingStatus: this.openingStatus } : {}),
                winner: this.winner,
                winReason: this.winReason,
                turnNo: this.turnNo,
                players: Object.fromEntries(
                    this.players.map((p) => [
                        p.i,
                        {
                            name: p.name,
                            ai: p.ai,
                            role: p.role,
                            hero: p.originalHero || p.hero,
                            ...(p.originalHero && p.originalHero !== p.hero ? { activeHero: p.hero } : {})
                        }
                    ])
                ),
                actions: this.actions
            };
        }
    }

    const exported = { Match, cardSummary, currentRulesVersion, openingLabels, openingDescription, openingDifficulties };
    if (typeof module === 'object') module.exports = { ...exported, factionDraftScore, openingSourceHash, openingBand, openingBands, openingTolerance, blueWins };
    else window.Fengsheng = exported;
})();
