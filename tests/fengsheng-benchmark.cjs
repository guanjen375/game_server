'use strict';

// node tests/fengsheng-benchmark.cjs --ensure | --check | --game 1
// One low-priority process. No pool, player data or live room enters this sample.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { Match, currentRulesVersion: version, openingSourceHash } = require('../games/assets/fengsheng.js');
const D = require('../games/assets/fengsheng-data.js');

const ROOT = path.resolve(__dirname, '..');
const TARGET = 50000;
const MAX_STEPS = 10000;
const MAX_CONSECUTIVE_ERRORS = 5;
const SAMPLE = 'fengsheng-eight-v1';
const seats = D.roles.map((_, i) => ({ name: 'BOT ' + (i + 1), ai: true }));
const heroes = Object.values(D.heroesForVersion(version));
const eligible = role => heroes.filter(h => D.canDraftHero(h, { ai: true, role }, version)).map(h => h.name);
const roster = eligible('潛伏戰線');
const independents = eligible('打醬油');
const digest = input => createHash('sha256').update(input).digest('hex');
const sourceHash = openingSourceHash();
const methodHash = digest(fs.readFileSync(__filename));
const deck = describeDeck(D.cardsForVersion(version));

function describeDeck(cards) {
    const colors = ['紅', '黑', '藍'];
    const totals = colors.map(() => 0);
    const groups = new Map();
    // Group printed names so all 試探 conditions and delivery methods share one row.
    for (const { name, color } of cards) {
        const i = colors.indexOf(color);
        if (i < 0) throw Error('未知的牌色 ' + color);
        if (!groups.has(name)) groups.set(name, { name, counts: colors.map(() => 0), total: 0 });
        const group = groups.get(name);
        group.counts[i]++;
        group.total++;
        totals[i]++;
    }
    const types = [...groups.values()].sort((a, b) => b.total - a.total);
    return {
        deckSize: cards.length, swaps: groups.get('調包')?.counts ?? [0, 0, 0],
        deckComposition: { colors, totals, types }
    };
}

// The seat plan and the game RNG use separate words. A deck size change must
// not silently change the heroes or the starting seat of the same trial.
function trial(number) {
    if (!Number.isSafeInteger(number) || number < 1) throw Error('局號必須是正整數');
    const bytes = createHash('sha256').update(SAMPLE + '/' + number).digest();
    const seed = bytes.readUInt32LE(0);
    let state = bytes.readUInt32LE(4);
    const next = () => {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0;
        return state / 4294967296;
    };
    const shuffle = values => Match.prototype.shuffle(values.slice(), next);
    for (let tries = 0; tries < 100; tries++) {
        const roles = shuffle(D.roles);
        const soy = shuffle(independents).slice(0, 2);
        const teams = shuffle(roster.filter(h => !soy.includes(h)));
        const heroes = roles.map(role => role === '打醬油' ? soy.pop() : teams.pop());
        const opening = { roles, heroes, firstSeat: Math.floor(next() * roles.length) };
        if (!D.hasMaRosePair(opening)) return { seed, opening };
    }
    throw Error('無法建立合法陣容，局號 ' + number);
}

class BenchmarkMatch extends Match {
    // The replay opening bypasses the live dealer. Only suppress UI history.
    recordSeatReports() {}
}

function simulate(number, { seed, opening } = trial(number)) {
    const game = new BenchmarkMatch(seats, seed, version, opening);
    const roles = opening.roles.map(role => D.campColors[role] || '醬');
    while (!game.winner && game.prompt && game.actions.length < MAX_STEPS) {
        const seat = game.prompt.seat;
        if (!game.move(seat, game.bot())) throw Error('BOT 操作失敗，局號 ' + number);
    }
    if (!game.winner && game.actions.length < MAX_STEPS) throw Error('對局意外停止，局號 ' + number);
    const death = game.events.filter(e => e.kind === 'death').map(e => e.seat);
    return {
        number, seed, first: opening.firstSeat, heroes: opening.heroes, roles,
        winner: D.campColors[game.winner] || null, finisher: game.events.findLast(e => e.kind === 'victory')?.seat ?? null,
        turns: game.turnNo, rounds: game.roundNo, steps: game.actions.length,
        dead: death, missions: [...game.completedMissions], actions: digest(JSON.stringify(game.actions))
    };
}

// Only isolate a game in batch mode. Invalid schedules, I/O and publication
// errors must still stop the worker. --game keeps the original stack trace.
function attempt(number) {
    const plan = trial(number);
    try {
        return simulate(number, plan);
    } catch (error) {
        const { seed, opening } = plan;
        const message = String(error).slice(0, 500) || '未知錯誤';
        console.error('風聲評測略過局號 ' + number + '，seed ' + seed + '，' + message);
        return {
            number, seed, first: opening.firstSeat, heroes: opening.heroes,
            roles: opening.roles.map(role => D.campColors[role] || '醬'), winner: null, error: message
        };
    }
}

function score(wins, games) {
    if (!games) return { games, wins, rate: null, interval: null };
    const z = 1.959963984540054, z2 = z * z;
    const a = wins + z2 / 2;
    const b = z * Math.sqrt(wins * (games - wins) / games + z2 / 4);
    return { games, wins, rate: wins / games, interval: [(a - b) / (games + z2), (a + b) / (games + z2)] };
}

function summarize(rows, target = TARGET) {
    const byHero = new Map(roster.map(name => [name, { 紅: 0, 藍: 0, 醬: 0, red: 0, blue: 0, missions: 0 }]));
    let completed = 0, red = 0, elimination = 0, turns = 0, rounds = 0, deaths = 0, losses = 0, recoveries = 0;
    const skipped = [], errors = [];
    for (const row of rows) {
        if (!row.winner) {
            skipped.push(row.number);
            if (row.error) errors.push({ number: row.number, seed: row.seed, message: row.error });
            continue;
        }
        completed++;
        red += Number(row.winner === '紅');
        elimination += Number(row.finisher === null);
        turns += row.turns;
        rounds += row.rounds;
        deaths += row.dead.length;
        const first = row.dead.find(i => row.roles[i] !== '醬');
        if (first != null) {
            losses++;
            recoveries += Number(row.roles[first] === row.winner);
        }
        row.heroes.forEach((name, i) => {
            const h = byHero.get(name), role = row.roles[i];
            h[role]++;
            if (role === '醬') h.missions += Number(row.missions.includes(i));
            else if (role === row.winner) h[role === '紅' ? 'red' : 'blue']++;
        });
    }
    const rankings = [...byHero].map(([name, h]) => ({
        name, ...score(h.red + h.blue, h.紅 + h.藍), red: score(h.red, h.紅), blue: score(h.blue, h.藍),
        independent: score(h.missions, h.醬)
    })).sort((a, b) => (b.rate ?? -1) - (a.rate ?? -1));
    const rated = rankings.filter(h => h.games);
    const mean = n => completed ? n / completed : null;
    return {
        status: completed === target ? 'complete' : 'partial', completed, target, skipped, errors, attempts: rows.length,
        red: score(red, completed), blue: score(completed - red, completed), elimination: score(elimination, completed),
        comeback: score(recoveries, losses), meanTurns: mean(turns), meanRounds: mean(rounds), meanDeaths: mean(deaths),
        spread: rated.length === roster.length ? rated[0].rate - rated.at(-1).rate : null,
        meanDeviation: rated.length === roster.length ? rated.reduce((s, h) => s + Math.abs(h.rate - .5), 0) / rated.length : null,
        rankings
    };
}

function timing(elapsedMs, completed, target) {
    const remainingMs = completed === target ? 0 : completed && elapsedMs ?
        Math.round(elapsedMs * (target - completed) / completed) : null;
    return { elapsedMs, remainingMs };
}

function duration(ms) {
    if (ms == null) return '估算中';
    const seconds = Math.round(ms / 1000);
    const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds / 60) % 60;
    return (hours ? hours + ' 小時 ' : '') + (hours || minutes ? minutes + ' 分 ' : '') + seconds % 60 + ' 秒';
}

function render(r) {
    const { colors, totals, types } = r.deckComposition;
    const pct = x => x == null ? '—' : (x * 100).toFixed(2) + '%';
    const points = x => x == null ? '—' : (x * 100).toFixed(2) + ' 個百分點';
    const stat = x => x.games ? pct(x.rate) + ' (' + x.wins + '/' + x.games + ')' : '—';
    const lines = [
        '風聲 v' + r.version + '　｜　八人暗身分局　角色勝率',
        (r.status === 'complete' ? '正式結果' : '評測中，暫列結果') + '　' + r.completed + ' / ' + r.target +
            ' 局　　更新時間 ' + r.updatedAt,
        '已進行 ' + duration(r.elapsedMs) + '　　預估剩餘 ' + duration(r.remainingMs),
        '全 BOT 隨機選角，不做勝率配平',
        '', '牌庫配置　｜　共 ' + r.deckSize + ' 張　｜　' + colors.join('／') + '　' + totals.join('／')
    ];
    const entries = types.map(t => t.name.padEnd(4, '　') + ' ' + t.counts.join('／') +
        '（' + String(t.total).padStart(2) + ' 張）');
    for (let i = 0; i < entries.length; i += 2) lines.push(entries.slice(i, i + 2).join('　　　'));
    lines.push('', '陣營勝率　｜　勝場 / 出場　　含已陣亡但隊伍獲勝的角色',
        '排名　角色　　　　勝率　　　勝場 / 出場　　　95% 區間　　　　　紅方　　　藍方');
    let rank = 0;
    r.rankings.forEach((h, i) => {
        if (!i || h.rate !== r.rankings[i - 1].rate) rank = i + 1;
        const interval = h.interval ? h.interval.map(pct).join('～') : '—';
        lines.push(String(h.games ? rank : '-').padStart(3) + '   ' + h.name.padEnd(6, '　') + pct(h.rate).padStart(7) +
            '   ' + String(h.wins).padStart(4) + ' / ' + String(h.games).padEnd(5) + '  ' +
            interval.padEnd(13) + '    ' + pct(h.red.rate).padStart(7) + '   ' + pct(h.blue.rate).padStart(7));
    });
    lines.push('', '首尾勝率差 ' + points(r.spread) + '　　全體與 50% 的平均差距 ' + points(r.meanDeviation),
        '紅方 ' + stat(r.red) + '　　藍方 ' + stat(r.blue),
        '全滅結局 ' + stat(r.elimination) + '　　先減員方逆轉 ' + stat(r.comeback));
    if (r.completed) lines.push('平均 ' + r.meanRounds.toFixed(2) + ' 輪　　' + r.meanTurns.toFixed(2) +
        ' 回合　　每局陣亡 ' + r.meanDeaths.toFixed(2) + ' 人（含打醬油）');
    lines.push('', '打醬油任務完成率　｜　另計個人任務');
    for (const h of r.rankings) if (h.independent.games) lines.push(h.name.padEnd(6, '　') + stat(h.independent));
    lines.push('', '每局三紅、三藍、兩名打醬油。排除小馬哥和黑玫瑰在同一紅藍陣營的組合。',
        '區間採 Wilson 法。逆轉率只計紅藍曾有角色陣亡的對局，依陣亡先後判定。',
        '達步數上限未完賽 ' + (r.skipped.length - r.errors.length) + ' 局，執行出錯 ' + r.errors.length +
            ' 局，皆不計入勝率，依固定順序補足。', '',
        '開局序列 ' + r.sample + '　　每局上限 ' + r.maxSteps + ' 步',
        '引擎 ' + r.sourceHash, '評測 ' + r.methodHash, '結果 ' + r.resultsHash);
    return lines.join('\n') + '\n';
}

const folder = path.join(ROOT, 'reports/fengsheng/benchmark');
const key = 'v' + version + '-' + digest(sourceHash + methodHash).slice(0, 20);
const runDir = path.join(folder, key);
const record = path.join(runDir, 'matches.ndjson');
const latest = path.join(folder, 'latest.json');
const publicReport = path.join(ROOT, 'games/assets/fengsheng-benchmark.txt');

function atomic(file, data) {
    const temp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, data);
    fs.renameSync(temp, file);
}

function loadRows(file) {
    if (!fs.existsSync(file)) return [];
    const data = fs.readFileSync(file);
    // An interrupted final append has no newline. Never skip a broken middle record.
    const end = data.lastIndexOf(10) + 1;
    if (end !== data.length) fs.truncateSync(file, end);
    if (!end) return [];
    return data.subarray(0, end - 1).toString().split('\n').map((line, i) => {
        const row = JSON.parse(line);
        const { seed, opening } = trial(i + 1);
        const validResult = Object.hasOwn(row, 'error')
            ? row.winner === null && typeof row.error === 'string' && row.error.length > 0
            : row.winner === '紅' || row.winner === '藍' || (row.winner === null && row.steps === MAX_STEPS);
        if (row.number !== i + 1 || row.seed !== seed || row.first !== opening.firstSeat ||
            row.heroes.length !== seats.length || row.roles.length !== seats.length ||
            opening.heroes.some((hero, j) => row.heroes[j] !== hero || row.roles[j] !== (D.campColors[opening.roles[j]] || '醬')) ||
            !validResult)
            throw Error('評測紀錄無法核對，局號 ' + (i + 1));
        return row;
    });
}

function publish(rows, context, elapsedMs) {
    const summary = summarize(rows);
    if (summary.completed > TARGET) throw Error('評測局數超過上限');
    if (openingSourceHash() !== sourceHash || digest(fs.readFileSync(__filename)) !== methodHash)
        throw Error('評測期間規則、BOT 或評測程式有變動，保留原版本進度');
    const report = {
        version, sourceHash, methodHash, sample: SAMPLE, maxSteps: MAX_STEPS, ...deck,
        ...context, updatedAt: new Date().toISOString(), resultsHash: digest(JSON.stringify(rows)), ...summary,
        ...timing(elapsedMs, summary.completed, TARGET)
    };
    const data = JSON.stringify(report, null, 2) + '\n';
    atomic(path.join(runDir, 'report.json'), data);
    atomic(latest, data);
    atomic(publicReport, render(report));
    return report;
}

// A second server or a manual --ensure must not run the same simulations twice.
function acquire(lock) {
    const temp = lock + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, String(process.pid));
    try {
        try {
            fs.linkSync(temp, lock);
        } catch (error) {
            if (error.code !== 'EEXIST') throw error;
            const owner = Number(fs.readFileSync(lock, 'utf8'));
            try {
                process.kill(owner, 0);
                return false;
            } catch (e) {
                if (e.code !== 'ESRCH') throw e;
            }
            // Claim this specific stale PID before replacing it. A concurrent
            // cleaner must not unlink a worker that has just taken over.
            const claim = lock + '.stale-' + owner;
            try {
                fs.linkSync(temp, claim);
            } catch (e) {
                if (e.code === 'EEXIST') return false;
                throw e;
            }
            try {
                if (Number(fs.readFileSync(lock, 'utf8')) !== owner) return false;
                fs.renameSync(claim, lock);
            } finally {
                fs.rmSync(claim, { force: true });
            }
        }
        return true;
    } finally {
        fs.unlinkSync(temp);
    }
}

function ensure() {
    fs.mkdirSync(runDir, { recursive: true });
    const lock = path.join(folder, 'worker.pid');
    if (!acquire(lock)) return false;
    try {
        const rows = loadRows(record);
        const meta = path.join(runDir, 'context.json');
        if (!fs.existsSync(meta)) {
            let commit = null;
            try {
                commit = execFileSync('git', ['rev-parse', 'HEAD'], {
                    cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']
                }).trim();
            } catch {} // The engine fingerprint also works in release archives.
            atomic(meta, JSON.stringify({ commit, node: process.version, startedAt: new Date().toISOString(), key }));
        }
        const context = JSON.parse(fs.readFileSync(meta, 'utf8'));
        // Resume the active time saved at the last report, excluding downtime.
        const previous = path.join(runDir, 'report.json');
        const savedMs = fs.existsSync(previous) ? JSON.parse(fs.readFileSync(previous, 'utf8')).elapsedMs ?? 0 : 0;
        let { completed } = publish(rows, context, savedMs);
        const started = performance.now();
        console.log('風聲 v' + version + ' 角色評測 ' + completed + ' / ' + TARGET);
        let attempts = rows.length, consecutiveErrors = 0;
        while (completed < TARGET) {
            const row = attempt(++attempts);
            fs.appendFileSync(record, JSON.stringify(row) + '\n');
            rows.push(row);
            if (row.winner) completed++;
            consecutiveErrors = row.error ? consecutiveErrors + 1 : 0;
            // Save every game, and refresh the human and machine reports in batches.
            if (row.error || attempts === 1 || attempts % 10 === 0 || completed === TARGET)
                publish(rows, context, savedMs + Math.round(performance.now() - started));
            // Avoid a tight loop if every game fails. The next maintenance tick
            // resumes after the recorded failures, never on the same game.
            if (consecutiveErrors >= MAX_CONSECUTIVE_ERRORS)
                throw Error('風聲評測連續 ' + consecutiveErrors + ' 局出錯，已保存進度');
            if (attempts % 500 === 0 || completed === TARGET)
                console.log('風聲 v' + version + ' 角色評測 ' + completed + ' / ' + TARGET);
        }
        return true;
    } finally {
        fs.unlinkSync(lock);
    }
}

function main() {
    const [mode, arg] = process.argv.slice(2);
    if (mode === '--game' && process.argv.length === 4) {
        console.log(JSON.stringify(simulate(Number(arg))));
    } else if (mode === '--check' && !arg) {
        const report = fs.existsSync(latest) && JSON.parse(fs.readFileSync(latest, 'utf8'));
        if (!report || report.sourceHash !== sourceHash || report.methodHash !== methodHash ||
            report.completed !== TARGET || report.status !== 'complete' || !fs.existsSync(publicReport))
            throw Error('風聲目前版本尚未完成 ' + TARGET + ' 局評測');
        console.log('風聲 v' + version + ' 角色評測已完成 ' + report.completed + ' 局');
    } else if (mode === '--ensure' && !arg) {
        os.setPriority(10);
        if (!ensure()) process.exitCode = 75; // Already running, check again next maintenance tick.
    } else {
        throw Error('Usage: node tests/fengsheng-benchmark.cjs --ensure | --check | --game number');
    }
}

module.exports = { TARGET, MAX_STEPS, trial, simulate, summarize, describeDeck, timing, render, loadRows, acquire };
if (require.main === module) main();
