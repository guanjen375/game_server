'use strict';

// node tests/fengsheng-opening-pool.cjs count [games] [tolerance] [firstSeed] [version] [workers]
// node tests/fengsheng-opening-pool.cjs --verify [games] [version] [workers]
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { Match, currentRulesVersion } = require('../games/assets/fengsheng.js');
const { roles } = require('../games/assets/fengsheng-data.js');

const seats = roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
const poolFile = version => path.join(__dirname, '../games/assets/fengsheng-openings-v' + version + '.js');

// Each worker plays one game at a time. Match launches an all-BOT table in its constructor.
let salt;
class PoolMatch extends Match {
    pickOpening() { return null; }
    factionBotRoster(shuffled) { return shuffled; }
    recordSeatReports() {}

    *run() {
        this.lineup = {
            roles: this.players.map(p => p.role),
            heroes: this.players.map(p => p.hero),
            firstSeat: this.turn
        };
        for (const p of this.players) {
            this.pile.push(...p.hand);
            p.hand = [];
        }
        let state = (Math.imul(salt, 2654435761) ^ 0x51ed270b) >>> 0 || 1;
        const rnd = () => {
            state = (Math.imul(1664525, state) + 1013904223) >>> 0;
            return state / 4294967296;
        };
        this.shuffle(this.pile, rnd);
        for (const p of this.players) this.draw(p, 3, true);
        this.rng = (state ^ 0x9e3779b9) >>> 0 || 1;
        this.seed = (this.seed ^ Math.imul(salt + 1, 0x85ebca6b)) >>> 0;
        yield* super.run();
    }
}

function simulate(seed) {
    const { games, version, verify } = workerData;
    let lineup, completed = 0, redWins = 0;
    for (let trial = 0; trial < games; trial++) {
        // Separate streams per seed. Even salts select the pool, odd salts evaluate it.
        salt = (2 * (Math.imul(seed, 1000003) + trial) + Number(verify)) >>> 0;
        const m = new PoolMatch(seats, seed, version);
        lineup ??= m.lineup;
        while (!m.winner && m.prompt && m.actions.length < 2000) {
            if (!m.move(m.prompt.seat, m.bot())) throw Error('Rejected BOT move at seed ' + seed + ', salt ' + salt);
        }
        if (m.winner) {
            completed++;
            if (m.winner === '潛伏戰線') redWins++;
        }
    }
    return { seed, ...lineup, redWins, games: completed };
}

function reportVerification(results) {
    const rates = results.map(r => r.redWins / r.games);
    const n = rates.length;
    const mean = rates.reduce((a, b) => a + b, 0) / n;
    const variance = rates.reduce((sum, p) => sum + (p - mean) ** 2, 0) / (n - 1);
    // Unbiased estimate of the binomial sampling variance of each observed rate.
    const noise = rates.reduce((sum, p, i) => sum + p * (1 - p) / (results[i].games - 1), 0) / n;
    const points = v => Number.isFinite(v) ? (100 * Math.sqrt(Math.max(0, v))).toFixed(2) + ' 個百分點' : '樣本不足';
    console.log('驗證 ' + n + ' 個陣容，完賽 ' + results.reduce((sum, r) => sum + r.games, 0) + ' 局');
    console.log('紅方勝率平均 ' + (mean * 100).toFixed(2) + '%，標準差 ' + points(variance) +
        '，扣除抽樣誤差後 ' + points(variance - noise));
}

async function main() {
    const verify = process.argv[2] === '--verify';
    const args = process.argv.slice(verify ? 3 : 2).map(Number);
    let count, games, tolerance, firstSeed, version, workers;
    if (verify) [games, version, workers] = args;
    else [count, games = 100, tolerance = 5, firstSeed = 100000, version, workers] = args;
    version ??= currentRulesVersion;
    workers ??= os.availableParallelism();
    if (args.length > (verify ? 3 : 6) || !Number.isSafeInteger(version) || version < 15 || version > currentRulesVersion ||
        !Number.isSafeInteger(workers) || workers < 1 || (!verify && (!Number.isSafeInteger(count) || count < 1 ||
            !Number.isSafeInteger(firstSeed) || firstSeed < 0 || firstSeed + count > 2 ** 32 || !(tolerance >= 0 && tolerance <= 50)))) {
        throw Error('Usage: node tests/fengsheng-opening-pool.cjs count [games] [tolerance] [firstSeed] [version] [workers]\n' +
            '       node tests/fengsheng-opening-pool.cjs --verify [games] [version] [workers]');
    }
    const file = poolFile(version);
    const pool = verify ? require(file) : null;
    if (verify) {
        if (pool.rulesVersion !== version || !pool.openings.length) throw Error('Invalid opening pool: ' + file);
        count = pool.openings.length;
        games ??= pool.gamesPerOpening;
    }
    // Below ten trials all games must finish, so an odd sample cannot split exactly 50/50.
    if (!Number.isSafeInteger(games) || games < 1 || games > 2 ** 31 ||
        (!verify && games < 10 && games % 2 && tolerance * games < 50)) throw Error('Invalid or infeasible sample size');
    const results = [];
    let next = 0;
    const start = performance.now();
    const concurrency = Math.min(workers, count);
    console.log('v' + version + '，每個陣容 ' + games + ' 局，' + concurrency + ' workers');
    async function runWorker() {
        const worker = new Worker(__filename, { workerData: { games, version, verify } });
        try {
            while (verify ? next < count : results.length < count) {
                const original = pool?.openings[next];
                const seed = verify ? original.seed : firstSeed + next;
                if (seed >= 2 ** 32) break;
                next++;
                worker.postMessage(seed);
                const [r] = await once(worker, 'message');
                if (verify) {
                    if (r.firstSeat !== original.firstSeat || r.roles.some((role, i) => role !== original.roles[i] ||
                        r.heroes[i] !== original.heroes[i])) throw Error('Opening changed at seed ' + seed);
                    if (!r.games) throw Error('No games completed at seed ' + seed);
                } else if (r.games * 10 < games * 9 || Math.abs(100 * r.redWins - 50 * r.games) > tolerance * r.games) continue;
                results.push(r);
                if (results.length <= count && results.length % 20 === 0) console.log(results.length + ' / ' + count);
            }
        } finally {
            await worker.terminate();
        }
    }
    await Promise.all(Array.from({ length: concurrency }, runWorker));
    if (results.length < count) throw Error('Ran out of seeds');
    // Finish all in-flight seeds, then use exactly the prefix through the Nth success.
    results.sort((a, b) => a.seed - b.seed);
    if (verify) {
        reportVerification(results);
    } else {
        const openings = results.slice(0, count);
        const attempts = openings.at(-1).seed - firstSeed + 1;
        const rate = count + '/' + attempts + ' (' + (100 * count / attempts).toFixed(2) + '%)';
        const cmd = [count, games, tolerance, firstSeed, version, workers].join(' ');
        fs.writeFileSync(file, `// Generated by node tests/fengsheng-opening-pool.cjs ${cmd}. Accepted: ${rate}
(() => {
    'use strict';
    const pool = { rulesVersion: ${version}, gamesPerOpening: ${games}, openings: [
        ${openings.map(r => JSON.stringify(r)).join(',\n        ')}
    ] };
    if (typeof module === 'object') module.exports = pool;
    else window.FengshengOpeningsV${version} = pool;
})();
`);
        console.log('通過率 ' + rate + '，已寫入 ' + file);
    }
    console.log('耗時 ' + ((performance.now() - start) / 1000).toFixed(1) + ' 秒');
}

if (isMainThread) main().catch(error => { console.error(error); process.exitCode = 1; });
else parentPort.on('message', seed => parentPort.postMessage(simulate(seed)));
