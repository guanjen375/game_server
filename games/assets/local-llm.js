(() => {
    const get = id => document.getElementById(id);
    const thread = get('thread'), model = get('model'), prompt = get('prompt');
    const send = get('send'), stop = get('stop'), notice = get('notice');
    const preferences = get('preferences'), options = get('options');
    const web = get('web'), query = get('query'), queryRow = get('query-row');
    const identity = get('identity'), accountNumber = get('number'), list = get('conversations');
    const history = [];
    let account = '', conversation = null, conversations = [], pending = false;
    const compact = matchMedia('(max-width: 999px)');
    let settings = {};
    let active = null;
    let warmTimer;

    function warmup(selected) {
        // 只傳模型選項。預熱失敗時仍可正常送出第一則問題。
        fetch('/api/local-llm/warmup', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({model: selected})
        }).catch(() => {});
    }

    function controls() {
        const busy = !!active || pending;
        model.disabled = busy || !model.value;
        for (const id of ['settings', 'account', 'refresh', 'web', 'reset']) get(id).disabled = busy;
        list.inert = busy;
        get('ideas').inert = pending;
        prompt.disabled = pending;
        send.hidden = !!active;
        stop.hidden = !active;
        send.disabled = !account || model.disabled || !prompt.value.trim();
    }

    function resize() {
        query.setCustomValidity('');
        prompt.style.height = 'auto';
        prompt.style.height = prompt.scrollHeight + 'px';
        controls();
    }

    async function loadModels() {
        try {
            const response = await fetch('/api/local-llm/models');
            if (!response.ok) throw new Error();
            const info = await response.json();
            const size = bytes => (bytes / 2 ** 30).toFixed(1) + ' GiB';
            const memory = info.memory;
            if (memory) {
                get('hardware').textContent = [
                    memory.cpu ? 'CPU 模式' : 'CPU / GPU 自動分配',
                    '上下文 ' + memory.context.toLocaleString('en-US') + ' tokens',
                    memory.ram != null && '可用 RAM 約 ' + size(memory.ram),
                    memory.vram && '可用 CUDA 顯存約 ' + size(memory.vram)
                ].filter(Boolean).join(' · ');
            }
            if (info.error) {
                notice.textContent = info.error;
            } else {
                get('network').hidden = !info.web_search;
                let mode;
                try { mode = sessionStorage.getItem('llm-network'); } catch { /* 使用預設值 */ }
                web.value = info.web_search && mode !== 'off' ? 'auto' : 'off';
                updateNetwork();
                model.replaceChildren();
                for (const item of info.models) {
                    const memoryLabel = item.memory_bytes < item.bytes
                        ? '估計常駐 ' + size(item.memory_bytes) + '（檔案 ' + size(item.bytes) + '）'
                        : size(item.bytes);
                    const label = item.name + ' · ' + memoryLabel + (item.limited ? '（記憶體不足）' : '');
                    const option = new Option(label, item.id);
                    option.dataset.name = item.name;
                    option.disabled = item.limited;
                    option.title = item.id;
                    model.add(option);
                }
                model.value = info.models.find(item => !item.limited).id;
                controls();
                if (info.warmup) {
                    warmup();
                    model.onchange = () => {
                        clearTimeout(warmTimer);
                        warmTimer = setTimeout(() => warmup(model.value), 300);
                    };
                }
                return true;
            }
        } catch {
            notice.textContent = '讀不到模型清單。請確認遊戲伺服器已更新並重新啟動。';
        }
        notice.hidden = false;
        model.replaceChildren(new Option('模型未就緒', ''));
        controls();
    }

    async function stream(messages, mode, webQuery, signal, onEvent) {
        const response = await fetch('/api/local-llm/chat', {
            method: 'POST', headers: {'Content-Type': 'application/json'}, signal,
            body: JSON.stringify({account, conversation: conversation?.id, version: conversation?.version,
                model: model.value, messages, web_mode: mode, web_query: webQuery, ...settings})
        });
        if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw Error(data.error || '主機無法處理訊息，請稍後重試。');
        }
        const reader = response.body.getReader(), decoder = new TextDecoder();
        let pending = '';
        while (true) {
            const {done, value} = await reader.read();
            if (done) throw Error('連線中斷，請重試。');
            pending += decoder.decode(value, {stream: true});
            const lines = pending.split('\n');
            pending = lines.pop();
            for (const line of lines) {
                const event = JSON.parse(line);
                if (event.error) throw Error(event.error);
                if (event.done) return event;
                onEvent(event);
            }
        }
    }

    // 搜尋回答中的引用編號只在顯示和複製時移除，保留行內與區塊程式碼。
    function visibleAnswer(text, sourceCount) {
        if (!sourceCount || !text.includes('[')) return text;
        const markers = /```[\s\S]*?(?:```|$)|`[^`\n]*(?:`|$)|(?<![a-zA-Z_$])[ \t]*\[([1-5](?:[ ,，、]+[1-5])*)\](?!\()/g;
        return text.replace(markers, (match, refs) =>
            refs && refs.split(/[ ,，、]+/).every(n => Number(n) <= sourceCount) ? '' : match);
    }

    // 只建立程式碼、粗體等文字節點，不把模型傳回的 HTML 插入網頁。
    function format(answer, text) {
        const output = document.createDocumentFragment();
        const inline = /```[^\n]*\n([\s\S]*?)```|`([^`\n]+)`|\*\*([^\n]+?)\*\*|^#{1,6} (.+)$/gm;
        let index = 0;
        for (const match of text.matchAll(inline)) {
            output.append(text.slice(index, match.index));
            const el = document.createElement(match[1] != null ? 'pre' : match[2] ? 'code' : 'strong');
            el.textContent = match[1] ?? match[2] ?? match[3] ?? match[4];
            output.append(el);
            index = match.index + match[0].length;
        }
        output.append(text.slice(index));
        answer.replaceChildren(output);
    }

    async function copyText(button, text) {
        try {
            if (navigator.clipboard) await navigator.clipboard.writeText(text);
            else {
                // Tailscale 的 HTTP 網址沒有 Clipboard API。
                const field = document.createElement('textarea');
                field.value = text;
                field.style.position = 'fixed';
                document.body.append(field);
                field.select();
                const copied = document.execCommand('copy');
                field.remove();
                if (!copied) throw Error();
            }
            button.textContent = '已複製';
        } catch {
            button.textContent = '請手動複製';
        }
        setTimeout(() => { button.textContent = '複製'; }, 1800);
    }

    function addTurn(question, modelId) {
        get('welcome').hidden = true;
        thread.hidden = false;
        const bubble = document.createElement('p');
        bubble.className = 'question';
        bubble.dir = 'auto';
        bubble.textContent = question;
        const reply = get('reply').content.firstElementChild.cloneNode(true);
        const name = [...model.options].find(item => item.value === modelId)?.dataset.name;
        reply.querySelector('h3 span').textContent = name || modelId.split('/').pop();
        thread.append(bubble, reply);
        return reply;
    }

    function finish(reply, text, sourceCount) {
        const visible = visibleAnswer(text, sourceCount);
        format(reply.querySelector('.answer'), visible);
        const copy = reply.querySelector('.copy');
        copy.hidden = false;
        copy.onclick = () => copyText(copy, visible);
    }

    function remember(question, answer) {
        history.push({role: 'user', content: question}, {role: 'assistant', content: answer});
        if (history.length > 32) history.splice(0, 2);
    }

    function replyStatus(stats) {
        return [stats.search_unavailable && '未取得網路資料，已用本機回答',
            stats.truncated && '已達回覆上限'].filter(Boolean).join(' · ');
    }

    async function ask(question, mode, webQuery = '') {
        clearTimeout(warmTimer);
        const controller = new AbortController();
        active = controller;
        const reply = addTurn(question, model.value);
        const answer = reply.querySelector('.answer'), status = reply.querySelector('[role=status]');
        reply.setAttribute('aria-busy', 'true');
        status.textContent = '連線中';
        resize();
        thread.scrollTop = thread.scrollHeight;
        const messages = [...history, {role: 'user', content: question}];
        const budget = 32000 - (settings.system?.length || 0) - (mode === 'off' ? 200 : 3000);
        while (messages.length > 1 && messages.reduce((n, m) => n + m.content.length, 0) > budget) {
            messages.splice(0, 2);
        }
        let text = '', sourceCount = 0;
        try {
            const stats = await stream(messages, mode, webQuery, controller.signal, event => {
                const follow = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
                if (event.reset) {
                    text = '';
                    answer.replaceChildren();
                }
                if (event.state === 'loading') status.textContent = '正在載入模型';
                if (event.state === 'warming') status.textContent = '正在預熱模型';
                if (event.state === 'planning') status.textContent = '正在整理搜尋關鍵字';
                if (event.state === 'no_tools') {
                    notice.hidden = false;
                    notice.textContent = '這個模型無法自動上網，需要網路資料時請選「指定搜尋」。';
                }
                if (event.state === 'searching') {
                    webQuery = event.web_query;
                    status.textContent = '正在搜尋網路';
                }
                if (event.sources) sourceCount = event.sources.length;
                if (event.state === 'generating') status.textContent = '正在準備回答';
                if (event.state === 'thinking' && status.textContent !== '正在思考') status.textContent = '正在思考';
                if (event.text) {
                    text += event.text;
                    if (sourceCount && text.includes('[')) {
                        // 串流可能把一個引用編號拆成數段，先不顯示尚未接收完的括號。
                        answer.textContent = visibleAnswer(text.replace(/\[[1-5 ,，、]*$/, ''), sourceCount);
                    } else {
                        answer.append(event.text);
                    }
                    status.textContent = '生成中';
                }
                if (follow) thread.scrollTop = thread.scrollHeight;
            });
            if (!text.trim()) throw Error('模型沒有回傳文字，請重試或改用其他模型。');
            if (!stats.conversation) throw Error('回答未儲存，請確認主機版本。');
            if (stats.clock) reply.querySelector('h3 span').textContent = '本機時間';
            remember(question, text);
            status.textContent = replyStatus(stats);
            selectConversation(stats.conversation);
            conversations = [conversation, ...conversations.filter(item => item.id !== conversation.id)];
            renderList();
            list.scrollTop = 0;
        } catch (error) {
            status.textContent = controller.signal.aborted ? '已停止生成' :
                error instanceof TypeError ? '無法連線到主機，請稍後再試。' : error.message;
            const retry = reply.querySelector('.retry'), offline = reply.querySelector('.offline');
            const repeat = (retryMode, search = '') => {
                if (active || pending) return;
                reply.previousElementSibling.remove();
                reply.remove();
                ask(question, retryMode, search);
            };
            retry.hidden = false;
            if (webQuery) {
                retry.textContent = '重新搜尋';
                offline.hidden = false;
                offline.onclick = () => repeat('off');
            }
            retry.onclick = () => repeat(webQuery ? 'manual' : mode, webQuery);
        } finally {
            const follow = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 60;
            if (text.trim()) finish(reply, text, sourceCount);
            reply.removeAttribute('aria-busy');
            active = null;
            controls();
            if (follow) thread.scrollTop = thread.scrollHeight;
        }
    }

    function updateNetwork() {
        const manual = web.value === 'manual';
        queryRow.hidden = !manual;
        query.disabled = !manual;
        query.value = '';
        query.setCustomValidity('');
        get('network').classList.toggle('offline', web.value === 'off');
        const note = {auto: '需要時會將關鍵字送到網路搜尋', manual: '將搜尋指定關鍵字或本次問題', off: '僅使用本機模型'};
        get('save-hint').textContent = (account ? '自動儲存至 ' + account + ' · ' : '') + note[web.value];
    }
    web.onchange = () => {
        try { sessionStorage.setItem('llm-network', web.value); } catch { /* 仍可切換 */ }
        if (model.value) notice.hidden = true;
        updateNetwork();
        if (!queryRow.hidden && prompt.value) query.focus();
    };
    query.oninput = () => query.setCustomValidity('');

    function sidebar(open) {
        get('toggle-list').setAttribute('aria-expanded', String(open));
        get('sidebar').hidden = !open;
        get('veil').hidden = !(compact.matches && open);
    }
    compact.onchange = () => sidebar(!compact.matches);
    get('toggle-list').onclick = () => sidebar(get('sidebar').hidden);
    get('veil').onclick = () => sidebar(false);
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && !get('veil').hidden && !document.querySelector('dialog[open]')) sidebar(false);
    });
    sidebar(!compact.matches);

    async function records(action, fields = {}) {
        const response = await fetch('/api/local-llm/history', {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({account, action, ...fields})
        });
        const data = await response.json();
        if (!response.ok) throw Error(data.error);
        return data;
    }

    async function update(operation) {
        if (pending || active) return;
        pending = true;
        controls();
        if (model.value) notice.hidden = true;
        try {
            await operation();
        } catch (error) {
            notice.hidden = false;
            notice.textContent = error instanceof TypeError ? '無法連線到主機，請稍後再試。' : error.message;
        } finally {
            pending = false;
            controls();
        }
    }

    function selectConversation(meta) {
        conversation = meta;
        try {
            sessionStorage.setItem('local-llm', JSON.stringify({account, id: meta?.id}));
        } catch { /* 禁用分頁儲存時，仍可手動輸入帳號。 */ }
        document.title = (meta ? meta.title + ' · ' : '') + 'LOCAL LLM · 棋聚桌遊室';
    }

    function renderList() {
        list.replaceChildren();
        if (!conversations.length) {
            const empty = document.createElement('p');
            empty.textContent = '還沒有對話紀錄';
            list.append(empty);
        }
        for (const item of conversations) {
            const row = document.createElement('div');
            const open = document.createElement('button'), edit = document.createElement('button');
            open.title = item.title;
            if (item.id === conversation?.id) row.setAttribute('aria-current', 'true');
            const title = document.createElement('span'), date = document.createElement('small');
            title.textContent = item.title;
            date.textContent = new Date(item.updated).toLocaleString('zh-TW', {month: 'numeric', day: 'numeric',
                hour: '2-digit', minute: '2-digit', hour12: false}) + ' · ' + item.version + ' 輪';
            open.append(title, date);
            open.onclick = () => update(() => openConversation(item.id));
            edit.textContent = '⋯';
            edit.setAttribute('aria-label', '編輯對話 ' + item.title);
            edit.title = '重新命名或刪除';
            edit.onclick = () => editConversation(item);
            row.append(open, edit);
            list.append(row);
        }
    }

    function clearThread() {
        history.length = 0;
        thread.replaceChildren();
        thread.hidden = true;
        get('welcome').hidden = false;
        prompt.value = '';
        updateNetwork();
        if (compact.matches) sidebar(false);
    }

    function newConversation() {
        clearThread();
        selectConversation(null);
        renderList();
        resize();
    }

    async function openConversation(id) {
        const data = await records('open', {conversation: id});
        clearThread();
        selectConversation(data.conversation);
        for (const turn of data.turns) {
            const reply = addTurn(turn.question, turn.model);
            if (turn.stats.clock) reply.querySelector('h3 span').textContent = '本機時間';
            finish(reply, turn.answer, turn.sources.length);
            reply.querySelector('[role=status]').textContent = replyStatus(turn.stats);
            remember(turn.question, turn.answer);
        }
        const last = data.turns.at(-1)?.model;
        if ([...model.options].some(opt => opt.value === last && !opt.disabled)) model.value = last;
        conversations = conversations.map(item => item.id === id ? conversation : item);
        renderList();
        resize();
        thread.scrollTop = thread.scrollHeight;
    }

    function editConversation(item) {
        const dialog = get('edit'), name = get('title');
        name.value = item.title;
        dialog.showModal();
        name.select();
        get('cancel-edit').onclick = () => dialog.close();
        get('edit-conversation').onsubmit = event => {
            event.preventDefault();
            if (!name.value.trim()) return;
            dialog.close();
            update(async () => {
                const data = await records('rename', {conversation: item.id, title: name.value.trim()});
                if (conversation?.id === item.id) selectConversation({...conversation, title: data.conversation.title});
                conversations = conversations.map(entry => entry.id === item.id ? data.conversation : entry);
                renderList();
            });
        };
        get('delete').onclick = () => {
            if (!confirm('刪除「' + item.title + '」的所有問答？刪除後無法復原。')) return;
            dialog.close();
            update(async () => {
                await records('delete', {conversation: item.id});
                conversations = conversations.filter(entry => entry.id !== item.id);
                if (conversation?.id === item.id) newConversation();
                else renderList();
            });
        };
    }

    async function refresh() {
        conversations = (await records('list')).conversations;
        renderList();
    }

    function showAccount() {
        get('cancel-account').hidden = !account;
        get('leave').hidden = !!account;
        accountNumber.value = account;
        identity.showModal();
        accountNumber.select();
    }

    function switchAccount(number, id) {
        update(async () => {
            account = number;
            settings = {};
            preferences.reset();
            get('settings').classList.remove('custom');
            get('account').querySelector('span').textContent = number;
            if (web.value === 'manual') web.value = 'auto';
            conversations = [];
            newConversation();
            await refresh();
            if (id && conversations.some(item => item.id === id)) await openConversation(id);
        });
    }

    get('account').onclick = showAccount;
    get('cancel-account').onclick = () => identity.close();
    identity.oncancel = event => { if (!account) event.preventDefault(); };
    get('choose-account').onsubmit = event => {
        event.preventDefault();
        identity.close();
        if (account !== accountNumber.value) switchAccount(accountNumber.value);
    };
    get('refresh').onclick = () => update(refresh);
    get('reset').onclick = () => {
        newConversation();
        prompt.focus();
    };
    prompt.oninput = resize;
    prompt.onkeydown = event => {
        if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.keyCode === 229) return;
        event.preventDefault();
        if (!send.disabled && !event.repeat) get('composer').requestSubmit();
    };
    get('composer').onsubmit = event => {
        event.preventDefault();
        const question = prompt.value.trim();
        if (active || pending || !account || !model.value || !question) return;
        const webQuery = queryRow.hidden ? '' : query.value.trim() || question;
        if (Array.from(webQuery).length > 200) {
            query.setCustomValidity('問題超過 200 字，請另填較短的搜尋詞。');
            query.reportValidity();
            return;
        }
        prompt.value = '';
        updateNetwork();
        prompt.focus();
        ask(question, web.value, webQuery);
    };
    get('ideas').onclick = event => {
        const button = event.target.closest('button');
        if (!button) return;
        prompt.value = button.dataset.prompt + '\n\n' + prompt.value;
        resize();
        prompt.focus();
    };
    get('settings').onclick = () => {
        preferences.reset();
        for (const [name, value] of Object.entries(settings)) preferences.elements[name].value = value;
        options.showModal();
    };
    get('cancel').onclick = () => options.close();
    preferences.onsubmit = () => {
        const fields = preferences.elements;
        settings = {
            system: fields.system.value.trim(),
            temperature: fields.temperature.valueAsNumber,
            max_tokens: fields.max_tokens.valueAsNumber
        };
        get('settings').classList.toggle('custom', !!settings.system || settings.temperature !== 0.7 || settings.max_tokens !== 4096);
    };
    stop.onclick = () => active?.abort();

    window.addEventListener('pagehide', () => active?.abort());
    loadModels().then(ready => {
        if (!ready) return;
        let last;
        try { last = JSON.parse(sessionStorage.getItem('local-llm')); } catch { /* 手動選帳號 */ }
        if (/^00[1-5]$/.test(last?.account)) switchAccount(last.account, last.id);
        else showAccount();
    });
})();
