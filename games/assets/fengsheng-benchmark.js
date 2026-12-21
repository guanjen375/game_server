(() => {
    'use strict';
    const endpoint = '/api/fengsheng-benchmark';
    const error = document.getElementById('error');
    const format = n => n.toLocaleString('zh-TW');
    const labels = { idle: '未啟動', stale: '待更新', running: '執行中', paused: '已暫停',
        stopped: '已停止', failed: '執行失敗', complete: '已完成' };
    let timer, pending = false;

    function render(data) {
        document.getElementById('version').textContent = 'v' + data.version;
        for (const job of ['benchmark', 'pool']) {
            const panel = document.getElementById(job);
            const { state, goal, completed, target, workers, reportVersion, current } = data[job];
            const running = state === 'running', done = state === 'complete';
            panel.dataset.state = state;
            panel.querySelector('[role="status"]').textContent = labels[state];
            const button = panel.querySelector('button'), bar = panel.querySelector('progress');
            const result = panel.querySelector('strong'), detail = panel.querySelector('.detail');
            button.disabled = running || done;
            button.onclick = () => request({ job, key: data.key, goal });
            if (job === 'benchmark') {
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
            } else {
                bar.hidden = !running;
                result.textContent = done ? '平衡開局池已就緒' : running ? '正在篩選陣容…' : '目前使用一般配平';
                detail.textContent = done ? '新對局會優先配對開局池。' : '建立完成前仍可正常開局。';
                button.textContent = done ? '已建立開局池' : running ? '建立中…' : '建立開局池';
            }
            if (state === 'failed') detail.textContent = '請查看伺服器紀錄後再試。';
        }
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
