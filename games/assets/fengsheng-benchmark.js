(() => {
    'use strict';
    const endpoint = '/api/fengsheng-benchmark';
    const error = document.getElementById('error');
    const format = n => n.toLocaleString('zh-TW');
    const labels = { idle: '未啟動', stale: '待更新', running: '執行中', pausing: '正在暫停', paused: '已暫停',
        stopped: '已停止', failed: '執行失敗', complete: '已完成' };
    let timer, pending = false;

    document.querySelector('#benchmark header').insertAdjacentHTML('afterend',
        '<p class="job-note"><b>檢查角色平衡</b>　用勝率報告找出可能偏強或偏弱的角色。報告不影響實戰配對，也不必上傳。</p>');
    document.querySelector('#pool header').insertAdjacentHTML('afterend',
        '<p class="job-note"><b>依難度搭配陣容</b>　建好後若想分享，可將下方檔案提交到 GitHub，讓其他人直接使用。<code id="poolFile"></code></p>');
    const poolFile = document.getElementById('poolFile');
    const poolQuota = document.getElementById('poolQuota');

    function renderPool(pool, key) {
        const { state, completed = 0, tested, workers, updatedAt, interval, bands, previous } = pool;
        const panel = document.getElementById('pool');
        const button = panel.querySelector('button'), bar = panel.querySelector('progress');
        // A running server can still serve the old page until its next restart.
        // The generator uses the new default immediately. Saved jobs supply their own quotas.
        const oldDefault = bands && !updatedAt && !completed && pool.perBand > 200;
        const perBand = oldDefault ? 200 : pool.perBand;
        const goal = oldDefault ? perBand * Object.keys(bands).length : pool.goal;
        if (poolQuota && perBand) poolQuota.textContent = format(perBand);
        else if (perBand) {
            const note = panel.querySelector('.result').previousElementSibling;
            note.textContent = note.textContent.replace(/各 [\d,]+ 組/, '各 ' + format(perBand) + ' 組');
        }
        const done = state === 'complete', running = state === 'running', paused = state === 'paused';
        const pausing = state === 'pausing';
        const action = running ? 'pause' : paused ? 'resume' : 'start';
        panel.dataset.state = state;
        panel.querySelector('[role="status"]').textContent = labels[state];
        const count = format(completed) + ' / ' + format(goal) + ' 組';
        panel.querySelector('strong').textContent = '入選 ' + count;
        document.getElementById('poolPercent').textContent = format(100 * completed / goal) + '%';
        bar.max = goal;
        bar.value = completed;
        bar.setAttribute('aria-valuetext', '已入選 ' + count);
        document.getElementById('poolBands').replaceChildren(...Object.entries(bands ?? {}).map(([rate, n]) => {
            const row = document.createElement('p'), value = document.createElement('b');
            value.textContent = format(n) + ' / ' + format(perBand);
            row.append(rate + '% 池', value);
            return row;
        }));
        const detail = [];
        if (previous) {
            const saved = 'v' + previous.version + ' 的 ' + format(previous.completed) + ' 組';
            detail.push(pausing ? '規則或 BOT 已更新，正在儲存' + saved + '並停止舊作業。' :
                '規則或 BOT 已更新。已保留' + saved + '，新版須另建開局池。');
        }
        if (tested) detail.push('已測 ' + format(tested) + ' 組', '通過率 ' + (100 * completed / tested).toFixed(1) + '%');
        if (running && workers) detail.push(workers + ' 條執行緒');
        if (running && !detail.length) detail.push('正在準備模擬…');
        if (pausing && !previous) detail.push('正在保存進度，完成後停止運算。');
        if (paused) detail.push(pool.inMemory ? '本批進度保留在記憶體，重開機會遺失。' : '進度已儲存，按「繼續」即可接著篩選。');
        if (done && !detail.length) detail.push('已完成篩選，可供新對局使用。');
        if (state === 'failed') detail.push(tested ? '建立中斷，重試會從已儲存的進度繼續。' : '建立失敗，請查看伺服器紀錄後再試。');
        if (!detail.length) detail.push('可選擇不建立。建立時較耗 CPU，隨時可暫停。');
        panel.querySelector('.detail').textContent = detail.join(' · ');
        const time = document.getElementById('poolTime');
        time.hidden = !updatedAt;
        if (updatedAt) {
            const taipei = new Date(Date.parse(updatedAt) + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
            time.textContent = '更新時間 ' + taipei + '（UTC+8）' +
                (interval > 1 && !done ? ' · 每 ' + interval + ' 組回報' : '');
        }
        document.getElementById('poolMode').textContent = done ? '新對局優先使用開局池' : '目前依角色強度估配';
        button.disabled = done || pausing;
        button.textContent = done ? '已建立開局池' : pausing ? '正在暫停…' : running ? '暫停' :
            paused ? '繼續' : state === 'failed' ? '重試' : '建立開局池';
        button.onclick = () => request({ job: 'pool', key, goal: pool.goal, action });
    }

    function render(data) {
        document.getElementById('version').textContent = 'v' + data.version;
        const path = 'games/assets/fengsheng-openings-v' + data.version + '.js';
        if (poolFile.textContent !== path) poolFile.textContent = path;
        const panel = document.getElementById('benchmark');
        const { state, goal, completed, target, workers, reportVersion, current } = data.benchmark;
        const running = state === 'running', done = state === 'complete';
        panel.dataset.state = state;
        panel.querySelector('[role="status"]').textContent = labels[state];
        const button = panel.querySelector('button'), bar = panel.querySelector('progress');
        const result = panel.querySelector('strong'), detail = panel.querySelector('.detail');
        button.disabled = running || done;
        button.onclick = () => request({ job: 'benchmark', key: data.key, goal });
        result.textContent = format(completed) + ' / ' + format(target) + ' 局';
        bar.max = target;
        bar.value = completed;
        detail.textContent = done ? '已完成全部評測。' : state === 'paused' ?
            '本批已儲存。是否繼續評測到 ' + format(goal) + ' 局？' :
            '本批目標 ' + format(goal) + ' 局' + (workers ? ' · ' + workers + ' 條執行緒' : '');
        button.textContent = done ? '評測完成' : running ? '評測中…' : state === 'paused' ?
            '繼續至 ' + format(goal) + ' 局' : completed ? '繼續本批評測' : '開始角色評測';
        const link = panel.querySelector('a');
        link.hidden = !reportVersion;
        link.textContent = (current ? '查看本次報告' : '查看上次報告') + '（v' + reportVersion + '）';
        if (state === 'failed') detail.textContent = '請查看伺服器紀錄後再試。';
        renderPool(data.pool, data.key);
    }

    async function request(start) {
        if (pending) return;
        pending = true;
        clearTimeout(timer);
        if (start) document.getElementById(start.job).querySelector('button').disabled = true;
        let delay = 30000;
        try {
            const response = await fetch(endpoint, start ? {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(start)
            } : {});
            const data = await response.json();
            if (!response.ok) throw Error(data.error);
            render(data);
            error.textContent = '';
            if (data.benchmark.state === 'running' || data.pool.state === 'running') delay = 5000;
            if (data.pool.state === 'pausing') delay = 1000;
        } catch (e) {
            error.textContent = e.message || '讀取失敗，稍後會重新整理。';
            delay = start ? 1500 : 10000;
        } finally {
            pending = false;
            if (!document.hidden) timer = setTimeout(() => request(), delay);
        }
    }
    document.addEventListener('visibilitychange', () => {
        clearTimeout(timer);
        if (!document.hidden) request();
    });
    request();
})();
