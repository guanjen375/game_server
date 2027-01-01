'use strict';

// node tests/fengsheng-opening-pool.cjs count [games] [tolerance] [firstSeed] [version] [workers]
// node tests/fengsheng-opening-pool.cjs --verify [games] [version] [workers] [poolVersion]
// node tests/fengsheng-opening-pool.cjs --ensure  (refresh missing or stale data)
// node tests/fengsheng-opening-pool.cjs --check   (read-only freshness check)
// From v115, count is per band and games is per pass (screening, then confirmation).
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const { Match, currentRulesVersion, openingSourceHash, openingBand, openingBands, openingTolerance, blueWins } = require('../games/assets/fengsheng.js');
const { roles, splitsMaRose, hasMaRosePair } = require('../games/assets/fengsheng-data.js');

const seats = roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
const poolFile = version => path.join(__dirname, '../games/assets/fengsheng-openings-v' + version + '.js');
const sourceCheckMs = 5000;

// Averages across both camps would conceal a roster that strands only one side.
// Count each affected side or seat once per trial, including unfinished trials.
const camps = ['潛伏戰線', '軍情處'];
class HandPressure {
    constructor() {
        this.short = [false, false];
        this.allEmpty = [false, false];
        this.streak = [0, 0];
        this.empty = [];
        this.repeated = roles.map(() => false);
    }

    start(p) {
        if (!camps.includes(p.role)) return;
        const empty = p.hand.length === 0;
        if (empty && this.empty[p.i]) this.repeated[p.i] = true;
        this.empty[p.i] = empty;
    }

    end(players) {
        const alive = [0, 0], cards = [0, 0];
        for (const p of players) {
            const side = camps.indexOf(p.role);
            if (!p.alive || side < 0) continue;
            alive[side]++;
            cards[side] += p.hand.length;
        }
        // Compare per-survivor hands. A lone survivor in the elimination
        // endgame is not evidence of an entire team being unable to act.
        for (const i of [0, 1]) {
            const low = alive[i] >= 2 && alive[1 - i] >= 2 && cards[i] <= alive[i] &&
                cards[1 - i] >= 4 * alive[1 - i];
            this.streak[i] = low ? this.streak[i] + 1 : 0;
            if (low && !cards[i]) this.allEmpty[i] = true;
            if (this.allEmpty[i] || this.streak[i] >= 3) this.short[i] = true;
        }
    }
}

function withinHandLimits(row, games) {
    const valid = (counts, n, percent) => Array.isArray(counts) && counts.length === n &&
        counts.every(x => Number.isInteger(x) && x >= 0 && 100 * x <= percent * games);
    return valid(row.teamShortages, 2, 15) && valid(row.repeatEmpty, roles.length, 30);
}

function qualifies(row, version, trials, tolerance) {
    if (!row || (splitsMaRose(version) && hasMaRosePair(row)) || row.games * 10 < trials * 9 || row.games > trials ||
        (version >= 94 && !withinHandLimits(row, trials))) return false;
    return version >= 115 ? openingBand(row) !== null :
        Math.abs(100 * row.redWins - 50 * row.games) <= tolerance * row.games;
}

function countBands(rows) {
    const counts = Object.fromEntries(openingBands.map(rate => [rate, 0]));
    for (const row of rows) {
        const band = openingBand(row);
        if (band !== null) counts[band]++;
    }
    return counts;
}

// Each worker plays one game at a time. Match launches an all-BOT table in its constructor.
let salt;
class PoolMatch extends Match {
    pickOpening() { return null; }
    factionBotRoster(shuffled) { return shuffled; }
    recordSeatReports() {}

    *runTurn(p) {
        this.pressure?.start(p);
        yield* super.runTurn(p);
        if (!this.winner) this.pressure?.end(this.players);
    }

    *run() {
        if (this.rulesVersion >= 94 || workerData.verify) this.pressure = new HandPressure();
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

function simulate({ seed, opening }) {
    const { games, version, verify, tolerance } = workerData;
    const tiered = !verify && version >= 115;
    const trials = tiered ? 2 * games : games;
    const maxRate = (tiered ? Math.max(...openingBands) : 50) + tolerance;
    let lineup, completed = 0, redWins = 0, draws = 0, eliminationWins = 0;
    const counts = { teamShortages: [0, 0], repeatEmpty: roles.map(() => 0) };
    if (verify) counts.allEmpty = [0, 0];
    for (let trial = 0; trial < trials; trial++) {
        // Separate streams per seed. Even salts select the pool, odd salts evaluate it.
        salt = (2 * (Math.imul(seed, 1000003) + trial) + Number(verify)) >>> 0;
        const m = new PoolMatch(seats, seed, version, opening);
        if (!lineup) {
            lineup = m.lineup;
            if (splitsMaRose(version) && hasMaRosePair(lineup)) return null;
        }
        while (!m.winner && m.prompt && m.actions.length < 2000) {
            if (!m.move(m.prompt.seat, m.bot())) throw Error('Rejected BOT move at seed ' + seed + ', salt ' + salt);
        }
        if (m.pressure) {
            if (verify) m.pressure.allEmpty.forEach((hit, i) => { if (hit) counts.allEmpty[i]++; });
            m.pressure.short.forEach((hit, i) => { if (hit) counts.teamShortages[i]++; });
            m.pressure.repeated.forEach((hit, i) => { if (hit) counts.repeatEmpty[i]++; });
        }
        if (m.winner) {
            completed++;
            if (m.winner === '潛伏戰線') redWins++;
            if (m.winner === '平手') draws++;
            const result = m.events.findLast(e => e.kind === 'victory');
            if (result.seat === null && !result.roundLimit) eliminationWins++;
        }
        // The second pass continues with fresh salts. Only the combined result
        // determines the final band, so a lineup can never occupy two quotas.
        const limit = trial < games ? games : trials;
        if (!verify && version >= 94 && (!withinHandLimits(counts, limit) ||
            (trial + 1 - completed) * 10 > limit ||
            100 * draws > 2 * tolerance * limit ||
            100 * Math.max(redWins, completed - redWins - draws) > maxRate * limit)) return null;
        if (tiered && trial + 1 === games && !openingBand({ redWins, draws, games: completed })) return null;
    }
    return { seed, ...lineup, redWins, games: completed, ...(version >= 120 ? { draws } : {}), eliminationWins,
        ...(version >= 94 || verify ? counts : {}) };
}

function reportVerification(results, games, pool) {
    const rates = results.map(r => r.redWins / r.games);
    const n = rates.length;
    const mean = rates.reduce((a, b) => a + b, 0) / n;
    const variance = rates.reduce((sum, p) => sum + (p - mean) ** 2, 0) / (n - 1);
    // Unbiased estimate of the binomial sampling variance of each observed rate.
    const noise = rates.reduce((sum, p, i) => sum + p * (1 - p) / (results[i].games - 1), 0) / n;
    const points = v => Number.isFinite(v) ? (100 * Math.sqrt(Math.max(0, v))).toFixed(2) + ' 個百分點' : '樣本不足';
    const completed = results.reduce((sum, r) => sum + r.games, 0);
    const eliminated = results.reduce((sum, r) => sum + r.eliminationWins, 0);
    const draws = results.reduce((sum, r) => sum + (r.draws || 0), 0);
    console.log('驗證 ' + n + ' 個陣容，完賽 ' + completed + ' 局，其中平手 ' + draws + ' 局');
    if (pool.rulesVersion >= 115) {
        const originals = new Map(pool.openings.map(r => [r.seed, r]));
        for (const rate of openingBands) {
            const rows = results.filter(r => openingBand(originals.get(r.seed)) === rate);
            if (!rows.length) continue;
            const wins = rows.reduce((sum, r) => {
                const original = originals.get(r.seed);
                return sum + (rate === 50 || original.redWins > blueWins(original) ? r.redWins : blueWins(r));
            }, 0);
            const total = rows.reduce((sum, r) => sum + r.games, 0);
            console.log(rate + '% 池 ' + rows.length + ' 組，' + (rate === 50 ? '紅方' : '原優勢方') +
                '獨立驗證勝率 ' + (100 * wins / total).toFixed(2) + '%');
        }
    }
    console.log('小馬哥與黑玫瑰同隊 ' + results.filter(hasMaRosePair).length + '/' + n +
        '，全池以對方全員出局獲勝 ' + eliminated + '/' + completed + ' (' + (100 * eliminated / completed).toFixed(2) + '%)');
    console.log('紅方勝率平均 ' + (mean * 100).toFixed(2) + '%，標準差 ' + points(variance) +
        '，扣除抽樣誤差後 ' + points(variance - noise));
    const sum = field => results.reduce((n, r) => n + r[field].reduce((a, b) => a + b, 0), 0);
    console.log('全隊缺牌 ' + sum('teamShortages') + '/' + (2 * n * games) + ' 隊次，其中全員空手 ' +
        sum('allEmpty') + ' 隊次。紅藍角色連續空手開回合 ' +
        sum('repeatEmpty') + '/' + (6 * n * games) + ' 人次');
}

async function main() {
    const mode = process.argv[2];
    const verify = mode === '--verify';
    const ensure = mode === '--ensure', check = mode === '--check';
    const args = process.argv.slice(verify || ensure || check ? 3 : 2).map(Number);
    const sourceHash = openingSourceHash();
    let count, games, tolerance, firstSeed, version, workers, poolVersion;
    if (verify) [games, version, workers, poolVersion] = args;
    else [count, games = 100, tolerance, firstSeed = 100000, version, workers] = args;
    version ??= currentRulesVersion;
    poolVersion ??= version;
    const tiered = !verify && version >= 115;
    if (ensure || check) count ??= tiered ? 200 : 1000;
    tolerance ??= tiered ? openingTolerance : 5;
    const perBand = tiered ? count : null;
    if (tiered) count *= openingBands.length;
    const cpus = os.availableParallelism?.() ?? os.cpus().length;
    workers ??= ensure ? Math.max(1, Math.floor(cpus * 3 / 4)) : cpus;
    if (args.length > (verify ? 4 : 6) || !Number.isSafeInteger(version) || version < 15 || version > currentRulesVersion ||
        !Number.isSafeInteger(poolVersion) || poolVersion < 15 || poolVersion > currentRulesVersion ||
        !Number.isSafeInteger(workers) || workers < 1 || (tiered && (!Number.isSafeInteger(perBand) || tolerance !== openingTolerance)) ||
        (!verify && (!Number.isSafeInteger(count) || count < 1 ||
            !Number.isSafeInteger(firstSeed) || firstSeed < 0 || firstSeed + count > 2 ** 32 || !(tolerance >= 0 && tolerance <= 50)))) {
        throw Error('Usage: node tests/fengsheng-opening-pool.cjs count [games] [tolerance] [firstSeed] [version] [workers]\n' +
            '       node tests/fengsheng-opening-pool.cjs --verify [games] [version] [workers] [poolVersion]\n' +
            '       node tests/fengsheng-opening-pool.cjs --ensure | --check');
    }
    const file = poolFile(poolVersion);
    const trials = tiered ? 2 * games : games;
    if (ensure || check) {
        let existing;
        if (fs.existsSync(file)) {
            try { existing = require(file); }
            catch (error) { console.warn('讀取開局池失敗', error.message); }
        }
        if (existing?.rulesVersion === version && existing.sourceHash === sourceHash &&
            existing.openings?.length >= count && existing.gamesPerOpening >= trials && existing.tolerance <= tolerance &&
            (!tiered || (existing.perBand === perBand && existing.screenGames >= games &&
                Object.values(countBands(existing.openings)).every(n => n === perBand))) &&
            new Set(existing.openings.map(row => row.seed)).size === existing.openings.length &&
            existing.openings.every(r => qualifies(r, version, existing.gamesPerOpening, tolerance))) {
            console.log('風聲 v' + version + ' 開局池已符合目前規則與 BOT，' + existing.openings.length + ' 個陣容');
            return;
        }
        if (check) throw Error('風聲 v' + version + ' 開局池缺少或過期，請執行 node tests/fengsheng-opening-pool.cjs --ensure');
        console.log('風聲 v' + version + ' 開局池缺少或過期，正在重建');
        os.setPriority(10);
    }
    const pool = verify ? require(file) : null;
    if (verify) {
        if (pool.rulesVersion !== poolVersion || !pool.openings.length) throw Error('Invalid opening pool: ' + file);
        if (poolVersion !== version) console.log('固定使用 v' + poolVersion + ' 開局池的座位、陣營、角色與先手');
        count = pool.openings.length;
        games ??= pool.gamesPerOpening;
    }
    // Below ten trials all games must finish, so an odd sample cannot split exactly 50/50.
    if (!Number.isSafeInteger(games) || games < 1 || games > 2 ** (tiered ? 30 : 31) ||
        (tiered && openingBands.some(rate => Math.abs(Math.round(rate * trials / 100) * 100 - rate * trials) > tolerance * trials)) ||
        (!verify && games < 10 && games % 2 && tolerance * games < 50)) throw Error('Invalid or infeasible sample size');
    // Dashboard runs checkpoint a contiguous prefix of seeds. A faster worker
    // can finish first, but it must never make a slower candidate disappear.
    const folder = ensure && process.env.FENGSHENG_POOL_DIR;
    if (folder && /^v\d+-[a-f0-9]{64}$/.test(path.basename(folder)) &&
        path.basename(folder) !== 'v' + version + '-' + sourceHash) {
        throw Error('開局池啟動前版本已變更，請重新讀取目前版本');
    }
    const checkpoint = folder && path.join(folder, 'progress.json');
    const pause = folder && path.join(folder, 'pause');
    const settings = { version, sourceHash, goal: count, games, tolerance, firstSeed, ...(tiered ? { perBand } : {}) };
    let previous;
    if (checkpoint && fs.existsSync(checkpoint)) {
        previous = JSON.parse(fs.readFileSync(checkpoint, 'utf8'));
        // A smaller quota selects a prefix of each band. A different engine,
        // seed sequence or trial count cannot reuse these measurements.
        const shrinking = tiered && previous.perBand > perBand && previous.goal === previous.perBand * openingBands.length;
        if (!Object.entries(settings).every(([key, value]) => previous[key] === value ||
                (shrinking && (key === 'goal' || key === 'perBand'))) ||
            !Number.isSafeInteger(previous.tested) || previous.tested < 0 ||
            !Array.isArray(previous.rows) || previous.rows.length !== previous.completed ||
            previous.rows.some((row, i) => !qualifies(row, version, trials, tolerance) ||
                !Number.isInteger(row.seed) || row.seed < firstSeed || row.seed >= firstSeed + previous.tested ||
                (i && row.seed <= previous.rows[i - 1].seed))) throw Error('無法核對開局池進度');
        if (shrinking) {
            const kept = countBands([]);
            previous.rows = previous.rows.filter(row => ++kept[openingBand(row)] <= perBand);
            if (previous.rows.length === count) previous.tested = previous.rows.at(-1).seed - firstSeed + 1;
        }
    }
    const results = previous?.rows ?? [];
    const bands = tiered ? countBands(results) : undefined;
    if (tiered && Object.values(bands).some(n => n > perBand)) throw Error('開局池分組進度超過目標');
    let next = previous?.tested ?? 0, tested = next;
    const finished = new Map();
    const start = performance.now();
    const concurrency = results.length === count ? 0 : Math.min(workers, count);
    let changed = false, failure, nextCheck = start + sourceCheckMs;
    function shouldStop() {
        if (failure || changed || (pause && fs.existsSync(pause))) return true;
        // Check once in the coordinator. Finish only already dispatched seeds
        // so the saved prefix remains resumable under the original rules.
        if (!verify && performance.now() >= nextCheck) {
            nextCheck = performance.now() + sourceCheckMs;
            changed = openingSourceHash() !== sourceHash;
        }
        return changed;
    }
    let lastWrite = -Infinity;
    function save(state) {
        if (!checkpoint) return;
        const now = performance.now();
        if (state === 'running' && now - lastWrite < 5000) return;
        const snapshot = { ...settings, state, tested, completed: results.length, bands,
            workers: state === 'running' ? concurrency : 0, updatedAt: new Date().toISOString(),
            elapsedMs: (previous?.elapsedMs ?? 0) + Math.round(now - start), rows: results };
        const temp = checkpoint + '.' + process.pid + '.tmp';
        fs.writeFileSync(temp, JSON.stringify(snapshot));
        fs.renameSync(temp, checkpoint);
        lastWrite = now;
    }
    save('running');
    console.log('v' + version + '，每個陣容 ' + (tiered ? games + ' 局初篩，再驗證 ' : '') + games + ' 局，' + concurrency + ' workers');
    async function runWorker() {
        let worker;
        try {
            worker = new Worker(__filename, { workerData: { games, version, verify, tolerance } });
            while (verify ? next < count : results.length < count) {
                if (shouldStop()) break;
                const original = pool?.openings[next];
                const seed = verify ? original.seed : firstSeed + next;
                if (seed >= 2 ** 32) break;
                next++;
                // A different deck size shifts both first seat and hero draws. Pin
                // the lineup only for cross-version checks. Reproduce native seeds otherwise.
                worker.postMessage({ seed, opening: poolVersion !== version ? original : undefined });
                const [r] = await once(worker, 'message');
                if (verify) {
                    if (!r || r.firstSeat !== original.firstSeat || r.roles.some((role, i) => role !== original.roles[i] ||
                        r.heroes[i] !== original.heroes[i])) throw Error('Opening changed at seed ' + seed);
                    if (!r.games) throw Error('No games completed at seed ' + seed);
                    results.push(r);
                    continue;
                }
                // Admit the same prefix regardless of worker order, pause, or CPU count.
                finished.set(seed, qualifies(r, version, trials, tolerance) ? r : null);
                while (finished.has(firstSeed + tested) && results.length < count) {
                    const candidate = finished.get(firstSeed + tested);
                    finished.delete(firstSeed + tested);
                    tested++;
                    if (!candidate) continue;
                    if (tiered) {
                        const band = openingBand(candidate);
                        if (bands[band] >= perBand) continue;
                        bands[band]++;
                    }
                    results.push(candidate);
                    if (results.length % 20 === 0) console.log(results.length + ' / ' + count);
                }
                save('running');
            }
        } catch (error) {
            // A failed seed leaves a gap. Stop the other workers instead of
            // filling the out-of-order buffer forever behind that gap.
            failure ??= error;
        } finally {
            await worker?.terminate();
        }
    }
    await Promise.all(Array.from({ length: concurrency }, runWorker));
    if (failure) {
        save('failed');
        throw failure;
    }
    function stopIfOutdated(temporary) {
        if (!changed && openingSourceHash() === sourceHash) return false;
        if (temporary) fs.unlinkSync(temporary);
        save('outdated');
        if (!checkpoint) throw Error('模擬期間規則或 BOT 有變動，保留原池');
        console.log('規則或 BOT 有變動，已停止並保留 v' + version + ' 的 ' + results.length + ' 組開局，未發布');
        return true;
    }
    if (!verify && stopIfOutdated()) return;
    if (results.length < count && pause && fs.existsSync(pause)) {
        save('paused');
        console.log('開局池已暫停，入選 ' + results.length + ' / ' + count + ' 組');
        return;
    }
    if (results.length < count) throw Error('Ran out of seeds');
    // Finish all in-flight seeds, then use exactly the prefix through the Nth success.
    results.sort((a, b) => a.seed - b.seed);
    if (verify) {
        reportVerification(results, games, pool);
    } else {
        const openings = results.slice(0, count);
        const attempts = openings.at(-1).seed - firstSeed + 1;
        const rate = count + '/' + attempts + ' (' + (100 * count / attempts).toFixed(2) + '%)';
        const cmd = [perBand ?? count, games, tolerance, firstSeed, version, workers].join(' ');
        const metadata = tiered ? ' perBand: ' + perBand + ', screenGames: ' + games + ',' : '';
        const temporary = file + '.' + process.pid + '.tmp';
        fs.writeFileSync(temporary, `// Generated by node tests/fengsheng-opening-pool.cjs ${cmd}. Accepted: ${rate}
(() => {
    'use strict';
    const pool = { rulesVersion: ${version}, gamesPerOpening: ${trials}, tolerance: ${tolerance},${metadata}
        sourceHash: '${sourceHash}', openings: [
        ${openings.map(r => JSON.stringify(r)).join(',\n        ')}
    ] };
    if (typeof module === 'object') module.exports = pool;
    else window.FengshengOpeningsV${version} = pool;
})();
`);
        if (stopIfOutdated(temporary)) return;
        fs.renameSync(temporary, file);
        save('complete');
        console.log('通過率 ' + rate + '，已寫入 ' + file);
    }
    console.log('耗時 ' + ((performance.now() - start) / 1000).toFixed(1) + ' 秒');
}

module.exports = { HandPressure, withinHandLimits };
if (!isMainThread && require.main === module) parentPort.on('message', request => parentPort.postMessage(simulate(request)));
else if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
