// ==UserScript==
// @name         ChatGPT Conversation Depth
// @name:en      ChatGPT Conversation Depth
// @name:ja      ChatGPT 会話深度表示
// @name:zh-CN   ChatGPT 对话深度标记
// @name:zh-TW   ChatGPT 對話深度標記
// @name:ko      ChatGPT 대화 깊이 표시
// @name:ru      ChatGPT Глубина диалога
// @name:es      ChatGPT Profundidad de conversación
// @name:pt-BR   ChatGPT Profundidade da conversa
// @name:fr      ChatGPT Profondeur de conversation
// @name:de      ChatGPT Gesprächstiefe
// @namespace    https://github.com/CheerChen
// @version      1.6.0
// @description  Classify ChatGPT chats (0, 1, 2+, ?) and review single exchanges for bulk archive or deletion. Uses internal APIs at your own risk.
// @description:en  Classify ChatGPT chats and review single exchanges for bulk archive or deletion.
// @description:ja  ChatGPT の会話を分類し、1 往復の会話を選んでまとめてアーカイブまたは削除できます。
// @description:zh-CN  标记 ChatGPT 对话类型，筛选单轮问答，批量归档或删除。使用内部接口，风险自负。
// @description:zh-TW  標記 ChatGPT 對話類型，篩選單輪問答，批次封存或刪除。
// @description:ko  ChatGPT 대화를 분류하고 단일 문답을 선택해 보관하거나 삭제합니다.
// @description:ru  Классификация чатов ChatGPT и массовая архивация или удаление коротких диалогов.
// @description:es  Clasifica chats de ChatGPT y permite archivar o eliminar consultas de un solo intercambio.
// @description:pt-BR  Classifique conversas do ChatGPT e arquive ou exclua perguntas de uma única rodada.
// @description:fr  Classez les conversations ChatGPT et archivez ou supprimez les échanges uniques.
// @description:de  ChatGPT-Chats einordnen und einzelne Frage-Antwort-Paare gesammelt archivieren oder löschen.
// @author       CheerChen
// @match        https://chatgpt.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=chatgpt.com
// @grant        unsafeWindow
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/chatgpt-conversation-depth.user.js
// ==/UserScript==

(function () {
    'use strict';

    const DAY = 86400000;
    // Classification rules version. A cached ? from older rules (which still
    // treated side branches as ambiguous) is classified again once.
    const RULES = 2;
    const labels = { '0': '未完成问答', '1': '单轮问答', '2+': '多轮问答', '?': '无法判定' };
    const colors = { '0': '#c73c39', '1': '#a76b00', '2+': '#72757d', '?': '#ce590c' };
    const unknown = reason => ({ kind: '?', reason });
    const visible = m => m && !m.metadata?.is_visually_hidden_from_conversation;
    const question = m => visible(m) && m.author?.role === 'user'
        && ['text', 'multimodal_text'].includes(m.content?.content_type);
    const answer = m => visible(m) && m.author?.role === 'assistant'
        && m.status === 'finished_successfully' && m.end_turn === true
        && m.recipient === 'all' && (!m.channel || m.channel === 'final')
        && m.content?.parts?.some(p => typeof p === 'string' ? p.trim() : p?.asset_pointer);

    function preview(message) {
        const parts = message.content.parts;
        const text = Array.isArray(parts) ? parts.filter(p => typeof p === 'string')
            .join(' ').replace(/\s+/g, ' ').trim() : '';
        if (!text) return message.content.content_type === 'multimodal_text' ? '仅附件' : '无文字提问';
        return text.length > 160 ? text.slice(0, 160) + '…' : text;
    }

    // A page of two turns normally covers one user message and one reply,
    // including tool calls. Never count raw messages as exchanges.
    function classify(data, full = false) {
        let messages = data.messages;
        let previous = false;
        if (full) {
            messages = [];
            const seen = new Set();
            for (let id = data.current_node; id; ) {
                const node = data.mapping?.[id];
                if (!node || seen.has(id)) return unknown('消息链不完整');
                seen.add(id);
                if (node.message) messages.push(node.message);
                id = node.parent;
            }
            messages.reverse();
        } else {
            previous = data.page_info?.has_previous_page;
            if (typeof previous !== 'boolean' || data.page_info?.has_next_page !== false
                || !Array.isArray(messages)) return unknown('分页异常');
        }
        const users = messages.filter(question);
        if (users.length > 1) return { kind: '2+' };
        if (!users.length || data.async_status || messages.some(m => !m?.author
            || m.status === 'in_progress' || (visible(m) && m.author.role === 'user' && !question(m))))
            return unknown('未找到有效提问或仍在生成');
        // Only the branch on screen counts: edits and regenerations elsewhere in
        // the tree do not make a chat ambiguous. /conversations/batch omits
        // those side branches anyway.
        const replies = messages.slice(messages.indexOf(users[0]) + 1);
        if (replies.some(answer)) return previous ? { kind: '2+' } : { kind: '1', desc: preview(users[0]) };
        const last = replies.filter(visible).at(-1);
        if (full && last?.author.role === 'assistant' && ['failed', 'error'].includes(last.status))
            return { kind: '0', desc: preview(users[0]), reason: '回答失败：' + last.status };
        return unknown('未确认回答完成，可能已中断');
    }

    const version = x => typeof x.update_time === 'number' ? x.update_time * 1000 : Date.parse(x.update_time);
    const current = id => location.pathname.split('/').includes(id);
    function protectedChat(x) {
        return x.is_archived !== false || x.is_temporary_chat || x.pinned_time != null
            || x.is_starred || x.gizmo_id != null || x.project_id != null || x.is_read_only
            || x.async_status || !Number.isFinite(version(x));
    }
    function eligible(row) {
        return !row.done && !current(row.id) && !protectedChat(row)
            && ['0', '1'].includes(row.result?.kind);
    }
    function automatic(row) {
        return eligible(row) && row.result.kind === '1' && Date.now() - version(row) >= 7 * DAY;
    }
    // Re-check before a write without fetching the conversation again. `fresh` comes
    // from /conversations/batch and carries the detail-level update time the
    // classification was made against; `listed` is a fresh list entry, the only
    // source of pinned, starred and project state. The two clocks differ by up to
    // ~1s, so each is compared only with its own kind. Within the detail clock,
    // Date.parse drops the batch's microseconds, so allow up to 2ms.
    function recheck(row, fresh, listed) {
        return eligible(row) && fresh?.id === row.id && listed?.id === row.id
            && fresh.is_archived === false && !protectedChat(listed)
            && version(listed) === version(row) && Number.isFinite(row.result.detailTime)
            && Math.abs(version(fresh) - row.result.detailTime) < 2;
    }

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const request = fetch.bind(window);
    let session, nextRequest = 0, backoff = 0;
    // Request statistics for the debug window: counts, network time, decoded
    // body size and time spent waiting on the 1 req/s throttle. No content.
    const stats = { kinds: {}, recent: [], wait: 0, onChange: null };
    function kindOf(path, body, method) {
        if (path.startsWith('conversations?')) return '列表';
        if (path === 'conversations/batch') return body?.include_full_history ? '批量·完整' : '批量·元数据';
        if (path.startsWith('conversations/')) return '单个·两轮';
        return method === 'PATCH' || (body && !method) ? '写入' : '单个·完整';
    }
    function track(entry) {
        const k = stats.kinds[entry.kind] ??= { count: 0, ms: 0, bytes: 0, limited: 0 };
        k.count++;
        k.ms += entry.ms;
        k.bytes += entry.bytes;
        if (entry.status === 429) k.limited++;
        stats.recent.unshift(entry);
        stats.recent.length = Math.min(stats.recent.length, 8);
        stats.onChange?.();
    }

    async function api(path, body, guard, method, timeout = 20000) {
        const waited = Math.max(0, nextRequest - Date.now());
        await sleep(waited);
        stats.wait += waited;
        const signal = AbortSignal.timeout(timeout);
        session ??= request('/api/auth/session', { signal }).then(r => r.json())
            .then(s => {
                if (!s.accessToken) throw Error('请重新登录');
                return s.accessToken;
            }).catch(e => { session = null; throw e; });
        const token = await session;
        if (guard && !guard()) throw Error('操作已中止');
        nextRequest = Date.now() + 1000;
        const entry = { kind: kindOf(path, body, method), at: Date.now(), status: 0, ms: 0, bytes: 0 };
        let r, buffer;
        try {
            r = await request('/backend-api/' + path, {
                signal, method: method || (body ? 'PATCH' : 'GET'),
                headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
                body: body && JSON.stringify(body),
            });
            entry.status = r.status;
            buffer = await r.arrayBuffer();
            entry.bytes = buffer.byteLength;
        } catch (e) {
            entry.status = e.name === 'TimeoutError' ? '超时' : '网络错误';
            throw e;
        } finally {
            entry.ms = Date.now() - entry.at;
            track(entry);
        }
        if (r.status === 401) session = null;
        if (r.status === 429) {
            const retry = r.headers.get('retry-after');
            backoff = Math.min(60000, backoff * 2 || 5000);
            nextRequest = Date.now() + Math.max(backoff, Number(retry) * 1000 || Date.parse(retry) - Date.now() || 0);
        } else backoff = 0;
        if (!r.ok) throw Object.assign(Error('HTTP ' + r.status), { status: r.status });
        const data = JSON.parse(new TextDecoder().decode(buffer));
        if (Array.isArray(data)) entry.items = data.length;
        stats.onChange?.();
        return data;
    }

    const rows = new Map();
    const cacheKey = id => 'chatgpt_class_v1:' + id;
    let legacy;
    try { legacy = JSON.parse(GM_getValue('chatgpt_depth_cache', '{}')); }
    catch { legacy = {}; }
    function remember(item) {
        const old = rows.get(item.id);
        if (old && !old.sidebarOnly && !old.done && version(old) === version(item)) {
            Object.assign(old, item);
            return old;
        }
        const saved = GM_getValue(cacheKey(item.id), null);
        const prior = legacy?.[item.id];
        const usable = saved?.v === version(item) && (saved.kind !== '?' || saved.rules === RULES);
        const row = { ...item, result: usable ? saved
            : prior?.v === version(item) && prior.depth > 1 ? { kind: '2+' } : null };
        rows.set(item.id, row);
        return row;
    }
    function record(row, result, data) {
        if (rows.get(row.id) !== row || row.done) return;
        if (data && (data.conversation_id !== row.id || !Number.isFinite(version(data))))
            result = unknown('会话 ID 或时间异常');
        if (result.kind === '?' || row.result?.kind === '?') row.choice = false;
        row.result = { ...result, v: version(row), detailTime: data && version(data) };
        // Persist the first-prompt excerpt (at most 160 characters) with the
        // classification, so expanding a group after a reload needs no request.
        // Replies and later messages are never stored. An unknown derived from a
        // fetched response is kept until the chat changes; request errors are not.
        if (result.kind !== '?' || (data && !result.reason?.startsWith('会话 ID'))) {
            const { kind, desc, reason, v, detailTime } = row.result;
            GM_setValue(cacheKey(row.id), { kind, desc, reason, v, detailTime, rules: RULES });
        }
        render();
    }
    async function inspect(row) {
        try {
            let d = await api('conversations/' + row.id + '?num_turns=2&include_has_versions=true');
            let result = classify(d);
            if (result.kind === '?') {
                d = await api('conversation/' + row.id);
                result = classify(d, true);
            }
            record(row, result, d);
        } catch (e) { record(row, unknown(e.message)); }
    }

    // Bulk reads for the cleanup dialog: ten chats per request with their full
    // history, which yields the classification and the first prompt at once.
    // Measured against inspect() on 45 chats: same kind and first prompt for
    // every one. Chats the response leaves out fall back to inspect().
    const BATCH_MAX = 10;   // /conversations/batch rejects more
    let batchFails = 0, batchPaused = '';
    async function inspectBatch(batch) {
        try {
            const items = await api('conversations/batch',
                { conversation_ids: batch.map(r => r.id), include_full_history: true }, null, 'POST', 60000);
            const byId = new Map((Array.isArray(items) ? items : []).map(x => [x?.id, x]));
            for (const row of batch) {
                const item = byId.get(row.id);
                if (!item?.mapping) { retry.add(row.id); continue; }
                record(row, classify(item, true), { conversation_id: item.id, update_time: item.update_time });
            }
            batchFails = 0;
        } catch (e) {
            const transient = e.status === 429 || e.status >= 500 || e.name === 'TimeoutError';
            if (transient && ++batchFails < 3) return;   // retried after api()'s backoff
            batchFails = 0;
            if (transient) { batchPaused = e.message; return; }
            // A rejected request would fail again: settle these rows instead.
            for (const row of batch) {
                if (row.result) row.previewFailed = true;
                else record(row, unknown(e.message));
            }
        }
    }

    // Reuse native reads without storing message bodies.
    const nativeFetch = unsafeWindow.fetch;
    unsafeWindow.fetch = function (...args) {
        const response = nativeFetch.apply(this, args);
        response.then(r => {
            if (!r.ok || !r.url.startsWith(location.origin + '/backend-api/conversations/')) return;
            const id = new URL(r.url).pathname.split('/').pop();
            const row = rows.get(id);
            if (!row || row.done || busy) return;
            return r.clone().json().then(d => {
                const result = classify(d);
                if (result.kind !== '?' && d.conversation_id === id && Math.abs(version(d) - version(row)) < 1000)
                    record(row, result, d);
            });
        }).catch(() => {});
        return response;
    };

    const style = document.createElement('style');
    style.textContent = `
    [data-depth-badge]{display:inline-flex;align-items:center;justify-content:center;min-width:20px;height:18px;margin-inline-start:5px;padding:0 5px;flex:none;border-radius:9px;color:white;line-height:1;font-size:11px;font-weight:600}
    #depth-open:not([data-size]){display:grid;place-items:center;width:24px;height:24px;flex:none;border-radius:50%;color:inherit;cursor:pointer}
    #depth-panel{margin:auto;width:min(580px,94vw);max-height:90dvh;border:1px solid var(--color-border-subtle,#8883);border-radius:24px;padding:20px;color:var(--color-text-primary,CanvasText);background:var(--color-surface-elevated-primary,Canvas);font-family:inherit;font-size:14px;line-height:1.5;box-shadow:0 12px 48px #0002}
    #depth-panel::backdrop{background:#0006}
    #depth-panel :is(header,footer,section,.depth-row,.depth-tools){display:flex;align-items:center;gap:10px}
    #depth-panel header{font-size:18px;font-weight:600;margin:0 0 14px 4px}
    #depth-panel button{border-radius:999px;padding:7px 14px;cursor:pointer;font-size:14px;font-weight:500;display:inline-flex;align-items:center;justify-content:center}
    #depth-panel button[data-op=close]{padding:6px}
    #depth-panel button:disabled{opacity:.42;cursor:default}
    #depth-panel button:hover:enabled,#depth-open:not([data-size]):hover,#depth-panel :is(section,.depth-row):hover{background:var(--color-background-secondary-ghost-hover,#8882)}
    #depth-panel [data-op=delete]{color:var(--color-text-danger,#d44);border:1px solid var(--color-border-subtle,#8884)}
    #depth-panel [data-op=archive]{background:var(--color-background-primary-solid,CanvasText);color:var(--color-text-primary-solid,Canvas)}
    #depth-panel [data-op=archive]:enabled:hover{background:var(--color-background-primary-solid-hover,CanvasText)}
    #depth-panel input{appearance:auto;width:16px;height:16px;flex:none;accent-color:var(--color-text-primary,CanvasText);cursor:pointer}
    #depth-panel main{max-height:48dvh;overflow:auto;margin:10px 0;padding:8px 0;border-block:1px solid var(--color-border-subtle,#8884)}
    #depth-panel section,#depth-panel .depth-row{padding:6px 10px;border-radius:12px}
    #depth-panel section{padding-block:9px;padding-inline-start:28px}
    #depth-panel .depth-row button{flex:1;justify-content:start;gap:8px;padding:6px 0;background:none}
    #depth-panel .depth-row svg{margin-inline-start:auto}
    #depth-panel [aria-expanded=true] svg{transform:rotate(90deg)}
    #depth-panel :is(a,output,strong,.depth-progress){flex:1;min-width:0}
    #depth-panel a{display:block;overflow:hidden}
    #depth-panel a span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #depth-panel a:hover span:first-child{text-decoration:underline}
    #depth-panel .depth-desc{margin-top:2px;font-size:13px;color:var(--color-text-secondary,GrayText)}
    #depth-panel :is(small,output,.depth-progress){font-size:13px;color:var(--color-text-secondary,GrayText);overflow-wrap:anywhere}
    #depth-panel small{max-width:45%}
    #depth-panel .depth-tools{gap:2px;margin-inline-start:5px;flex-wrap:wrap}
    #depth-panel [hidden]{display:none}
    #depth-debug{position:fixed;inset:12px 12px auto auto;margin:0;width:min(400px,92vw);max-height:80dvh;overflow:auto;padding:10px 12px;border:1px solid var(--color-border-subtle,#8884);border-radius:14px;color:var(--color-text-primary,CanvasText);background:var(--color-surface-elevated-primary,Canvas);font:12px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;font-variant-numeric:tabular-nums;box-shadow:0 8px 32px #0002}
    #depth-debug header{display:flex;align-items:center;gap:4px;margin:0;font:400 12px system-ui,sans-serif}
    #depth-debug header strong{flex:1;font-size:13px}
    #depth-debug button{padding:2px 9px;border-radius:999px;cursor:pointer;font-size:12px}
    #depth-debug button:hover{background:var(--color-background-secondary-ghost-hover,#8882)}
    #depth-debug p{margin:6px 0 4px;color:var(--color-text-secondary,GrayText)}
    #depth-debug table{width:100%;border-collapse:collapse}
    #depth-debug table+table{margin-top:6px;border-top:1px solid var(--color-border-subtle,#8884)}
    #depth-debug :is(th,td){padding:2px 4px;text-align:right;white-space:nowrap}
    #depth-debug :is(th,td):first-child{text-align:left}
    #depth-debug th{font-weight:500;color:var(--color-text-secondary,GrayText)}
    #depth-debug td.bad{color:var(--color-text-danger,#d44)}
    @media(max-width:480px){#depth-panel{padding:14px}#depth-panel footer{flex-wrap:wrap}#depth-panel button{padding:6px 9px}}
    `;
    const icon = (path, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg>`;
    const panel = document.createElement('dialog');
    panel.id = 'depth-panel';
    panel.setAttribute('aria-label', '会话清理');
    panel.innerHTML = `
      <header><strong>会话清理</strong><button data-op="close" aria-label="关闭">${icon('M6 6l12 12M6 18 18 6',20)}</button></header>
      <div class="depth-tools"><span class="depth-progress"></span><button data-op="retry">重试</button><button data-op="scan">暂停</button><button data-op="more">加载下一页</button></div>
      <main></main>
      <footer><output></output><button data-op="delete">删除</button><button data-op="archive">归档</button></footer>`;
    const list = panel.querySelector('main');
    const button = name => panel.querySelector('[data-op=' + name + ']');
    const open = document.createElement('button');
    open.id = 'depth-open';
    open.type = 'button';
    open.title = '清理单轮问答';
    open.setAttribute('aria-label', open.title);
    // Lucide "brush-cleaning" (ISC license), drawn at ChatGPT's 16px action size.
    open.innerHTML = '<span><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
        + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
        + '<path d="m16 22-1-4"/><path d="M19 14a1 1 0 0 0 1-1v-1a2 2 0 0 0-2-2h-3a1 1 0 0 1-1-1V4a2 2 0 0 0-4 0v5a1 1 0 0 1-1 1H6a2 2 0 0 0-2 2v1a1 1 0 0 0 1 1"/>'
        + '<path d="M19 14H5l-1.973 6.767A1 1 0 0 0 4 22h16a1 1 0 0 0 .973-1.233z"/><path d="m8 22 1-4"/></svg></span>';
    // Sit beside ChatGPT's own Recents actions and borrow their (hashed) button
    // classes and data attributes at runtime, so size, hover and alignment match.
    function placeOpen(heading) {
        const section = heading.closest('[data-app-action-sidebar-section]');
        const native = section?.querySelector('button[data-size][aria-haspopup]:not(#depth-open)')
            || section?.querySelector('button[data-size]:not(#depth-open)');
        if (!native) {
            if (open.parentElement !== heading) heading.append(open);
            return;
        }
        if (open.nextElementSibling !== native) native.before(open);
        if (open.className !== native.className) {
            open.className = native.className;
            for (const name of ['data-color', 'data-variant', 'data-uniform', 'data-size', 'data-pill']) {
                if (native.hasAttribute(name)) open.setAttribute(name, native.getAttribute(name));
                else open.removeAttribute(name);
            }
            open.firstElementChild.className = native.firstElementChild?.className || '';
        }
    }
    const groups = [
        { id: 'recent', name: '单轮问答 · 7 天内活跃', match: r => r.result?.kind === '1' && !automatic(r) },
        { id: 'older', name: '单轮问答 · 7 天及以上未活跃', match: automatic },
        { id: '0', name: labels['0'], match: r => r.result?.kind === '0' },
        { id: '?', name: labels['?'], match: r => r.result?.kind === '?' },
    ];
    const groupFor = row => groups.find(g => g.match(row));
    const checked = row => eligible(row) && (row.choice ?? groupFor(row)?.choice ?? automatic(row));
    const selected = () => [...rows.values()].filter(checked);
    const PAGE_SIZE = 100;
    let target = 0, offset = 0, exhausted = false, scanning = false;
    let busy = false, stopping = false, notice = '';
    const loading = () => !exhausted && offset < target;
    function draw() {
        if (!panel.open) return;
        const items = [...rows.values()].filter(r => !r.done && !current(r.id) && !protectedChat(r));
        const count = selected().length;
        const pending = loading() || items.some(r => !r.result);
        button('scan').textContent = busy ? '停止' : scanning ? '暂停' : '继续扫描';
        button('scan').hidden = !busy && !scanning && !pending;
        button('more').hidden = exhausted || loading();
        button('more').disabled = busy;
        button('close').disabled = busy;
        button('retry').hidden = !items.some(r => r.result?.kind === '?');
        button('retry').disabled = busy;
        for (const op of ['archive','delete']) button(op).disabled = !count || busy;
        const scanned = items.filter(r => r.result).length;
        panel.querySelector('.depth-progress').textContent = '已扫描 ' + scanned + ' / ' + items.length;
        panel.querySelector('output').textContent = notice || ('已选 ' + count + ' 个');
        const fragment = document.createDocumentFragment();
        for (const g of groups) {
            const group = items.filter(g.match).sort((a,b) => version(b) - version(a));
            if (!group.length && !['recent','older'].includes(g.id)) continue;
            const head = document.createElement('div');
            head.className = 'depth-row';
            head.dataset.group = g.id;
            const master = document.createElement('input');
            master.type = 'checkbox';
            master.setAttribute('aria-label', '全选' + g.name);
            master.disabled = busy || !group.length || g.id === '?';
            master.checked = !!group.length && group.every(checked);
            master.indeterminate = !master.checked && group.some(checked);
            master.onchange = () => {
                g.choice = master.checked;
                for (const row of group) delete row.choice;
                notice = '';
                draw();
            };
            const toggle = document.createElement('button');
            toggle.setAttribute('aria-expanded', String(!!g.expanded));
            toggle.innerHTML = g.name + ' <small>' + group.length + '</small>' + icon('m9 6 6 6-6 6',16);
            toggle.onclick = () => { g.expanded = !g.expanded; draw(); };
            head.append(master,toggle);
            fragment.append(head);
            if (!g.expanded) continue;
            g.limit ??= 100;
            for (const row of group.slice(0, g.limit)) {
                const line = document.createElement('section');
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.setAttribute('aria-label', row.title || '无标题');
                box.disabled = busy || !eligible(row);
                box.checked = checked(row);
                box.onchange = () => { row.choice = box.checked; notice = ''; draw(); };
                const link = document.createElement('a');
                link.href = '/c/' + row.id;
                link.target = '_blank';
                link.rel = 'noopener';
                const title = document.createElement('span');
                title.textContent = row.title || '无标题';
                link.append(title);
                if (eligible(row)) {
                    const desc = document.createElement('span');
                    desc.className = 'depth-desc';
                    desc.textContent = row.result.desc || '正在加载提问…';
                    if (row.result.desc) desc.title = row.result.desc;
                    else desc.dataset.preview = row.id;
                    link.append(desc);
                }
                const time = document.createElement('small');
                time.textContent = row.result.reason || new Date(version(row)).toLocaleDateString();
                line.dataset.group = g.id;
                line.append(box, link, time);
                fragment.append(line);
            }
            if (group.length > g.limit) {
                const more = document.createElement('button');
                more.textContent = '显示更多（还有 ' + (group.length - g.limit) + ' 个）';
                more.onclick = () => { g.limit += 100; draw(); };
                fragment.append(more);
            }
        }
        list.replaceChildren(fragment);
        if (!busy && list.querySelector('[data-preview]')) queueMicrotask(pump);
    }
    const links = () => [...document.querySelectorAll('nav a[href*="/c/"]')];
    const idOf = a => a.pathname.match(/\/c\/([a-f0-9-]{36})/)?.[1];
    const inView = new Set();
    const retry = new Set();
    function render() {
        for (const a of links()) {
            const row = rows.get(idOf(a));
            const result = row?.result;
            let badge = a.querySelector('[data-depth-badge]');
            if (!result || row.done) { badge?.remove(); continue; }
            if (!badge) {
                badge = document.createElement('span');
                a.append(badge);
            }
            const k = result.kind;
            if (badge.textContent !== k) badge.textContent = k;
            badge.dataset.depthBadge = k;
            badge.dataset.depthState = 'fresh';
            badge.style.background = colors[k];
            badge.title = labels[k] + (result.reason ? ' · ' + result.reason : '');
            badge.style.cursor = k === '?' ? 'pointer' : 'default';
            badge.onclick = k !== '?' ? null : e => {
                e.preventDefault();
                e.stopPropagation();
                retry.add(row.id);
                pump();
            };
        }
        draw();
    }

    let running = false, refresh = true, listFailed = false, lastList = 0;
    async function page(start) {
        const data = await api('conversations?offset=' + start + '&limit=100&order=updated');
        if (!Array.isArray(data.items)) throw Error('列表格式异常');
        for (const item of data.items) if (/^[a-f0-9-]{36}$/.test(item.id)) remember(item);
        lastList = Date.now();
        listFailed = false;
        render();
        return data.items.length;
    }
    // Warm classifications have no prompt text. Fetch only visible excerpts.
    // Rows in expanded groups that still lack a cached prompt, visible ones first.
    function previewRows() {
        if (!panel.open || batchPaused) return [];
        const bounds = list.getBoundingClientRect();
        const shown = [], rest = [];
        for (const el of list.querySelectorAll('[data-preview]')) {
            const row = rows.get(el.dataset.preview);
            if (!row || row.previewFailed) continue;
            const rect = el.getBoundingClientRect();
            (rect.bottom > bounds.top && rect.top < bounds.bottom ? shown : rest).push(row);
        }
        return [...shown, ...rest].slice(0, BATCH_MAX);
    }
    list.addEventListener('scroll', pump, { passive: true });
    async function pump() {
        if (running || busy) return;
        running = true;
        try {
            while (!busy) {
                if (refresh) {
                    refresh = false;
                    const length = await page(0);
                    if (!offset) { offset = length; exhausted = length < PAGE_SIZE; }
                    continue;
                }
                const id = retry.values().next().value;
                if (id) { retry.delete(id); await inspect(rows.get(id)); continue; }
                const ids = [...inView].filter(a => a.isConnected).map(idOf).filter(Boolean);
                for (const missing of ids.filter(id => !rows.has(id))) {
                    if (busy) break;
                    const row = { id: missing, sidebarOnly: true };
                    rows.set(missing, row);
                    await inspect(row);
                }
                if (busy) break;
                const pending = ids.map(id => rows.get(id)).find(r => r && !r.result);
                if (pending) { await inspect(pending); continue; }
                if (scanning && loading()) {
                    const length = await page(offset);
                    offset += length;
                    exhausted = length < PAGE_SIZE;
                    draw();
                    continue;
                }
                const previews = previewRows();
                if (previews.length) { await inspectBatch(previews); continue; }
                if (scanning && !batchPaused) {
                    const batch = [...rows.values()]
                        .filter(r => !r.result && !protectedChat(r) && !current(r.id)).slice(0, BATCH_MAX);
                    if (batch.length) { await inspectBatch(batch); continue; }
                }
                if (batchPaused) notice = '已暂停：' + batchPaused + '，可稍后继续';
                if (scanning) { scanning = false; draw(); }
                break;
            }
        } catch (e) {
            listFailed = true;
            scanning = false;
            notice = '扫描失败：' + e.message;
            draw();
        } finally { running = false; }
    }

    // Writes go one by one: there is no bulk archive or delete endpoint. The
    // re-check costs one list read per loaded page plus one batch read per ten
    // chats, instead of a full conversation fetch per chat.
    const STOP_AFTER = 3;   // consecutive failed requests
    const ABORTED = '操作已中止';
    async function perform(batch, remove) {
        let success = 0, skipped = 0, failed = 0, streak = 0, reason = '';
        const report = () => '成功 ' + success + ' · 跳过 ' + skipped + ' · 失败 ' + failed
            + ' · 剩余 ' + (batch.length - success - skipped - failed);
        const update = extra => {
            notice = report() + (extra ? ' · ' + extra : '');
            render();
        };
        // Rate limits, server errors and timeouts retry the same request after
        // api()'s backoff; anything else fails that chat. Either way, three
        // failures in a row stop the batch.
        async function attempt(call) {
            for (;;) {
                if (stopping) throw Error(ABORTED);
                try {
                    const result = await call();
                    streak = 0;
                    return result;
                } catch (e) {
                    if (e.message === ABORTED) throw e;
                    reason = e.status === 429 ? '被限流（HTTP 429）' : e.message;
                    if (++streak >= STOP_AFTER) { stopping = true; throw e; }
                    const retry = e.status === 429 || e.status >= 500 || e.name === 'TimeoutError';
                    if (!retry) throw e;
                    update(reason + '，稍后重试');
                }
            }
        }
        try {
            const listed = new Map();
            for (let start = 0; start < Math.max(offset, PAGE_SIZE); start += PAGE_SIZE) {
                const data = await attempt(() => api('conversations?offset=' + start + '&limit=' + PAGE_SIZE + '&order=updated'));
                const items = Array.isArray(data.items) ? data.items : [];
                for (const item of items) listed.set(item.id, item);
                if (items.length < PAGE_SIZE) break;
            }
            for (let i = 0; i < batch.length && !stopping; i += BATCH_MAX) {
                const chunk = batch.slice(i, i + BATCH_MAX);
                const fresh = await attempt(() => api('conversations/batch',
                    { conversation_ids: chunk.map(r => r.id), include_full_history: false }, null, 'POST'));
                for (const row of chunk) {
                    if (stopping) break;
                    const item = Array.isArray(fresh) ? fresh.find(x => x?.id === row.id) : null;
                    if (rows.get(row.id) !== row || !recheck(row, item, listed.get(row.id))) {
                        skipped++;
                        record(row, unknown('状态已变化或无法确认，请重试'));
                        update();
                        continue;
                    }
                    try {
                        await attempt(() => api('conversation/' + row.id,
                            remove ? { is_visible: false } : { is_archived: true }, () => !stopping)
                            .then(result => {
                                if (result?.success !== true) throw Error('操作结果未确认');
                            }));
                        row.done = true;
                        success++;
                    } catch (e) {
                        if (e.message === ABORTED) break;
                        failed++;
                        record(row, unknown(e.message));
                    }
                    update();
                }
            }
        } catch (e) {
            if (e.message !== ABORTED) reason = reason || e.message;
        }
        const halted = stopping && streak >= STOP_AFTER;
        notice = report() + (halted ? ' · 已停止：' + reason : '')
            + (success ? ' · 刷新页面更新侧栏' : '');
    }
    async function execute(remove) {
        const batch = selected();
        if (!batch.length || busy) return;
        if (!confirm((remove ? '永久删除' : '归档') + '所选的 ' + batch.length + ' 个会话？'
            + (remove ? '删除后无法恢复。' : ''))) return;
        if (remove && prompt('再次确认：输入 DELETE 以永久删除') !== 'DELETE') return;
        scanning = false;
        stopping = false;
        busy = true;
        notice = '正在核对会话…';
        draw();
        try {
            while (running) await sleep(100);
            await perform(batch, remove);
        } finally {
            busy = false;
            draw();
            pump();
        }
    }
    button('archive').onclick = e => { if (e.isTrusted) execute(false); };
    button('delete').onclick = e => { if (e.isTrusted) execute(true); };
    button('retry').onclick = () => {
        notice = '';
        for (const row of rows.values()) if (row.result?.kind === '?' && !protectedChat(row) && !current(row.id)) retry.add(row.id);
        pump();
    };
    button('scan').onclick = () => {
        if (busy) { stopping = true; return; }
        notice = '';
        batchPaused = '';
        scanning = !scanning;
        draw();
        pump();
    };
    function loadBatch() {
        if (busy || loading()) return;
        target += PAGE_SIZE;
        scanning = true;
        notice = '';
        draw();
        pump();
    }
    button('more').onclick = loadBatch;
    button('close').onclick = () => panel.close();
    panel.oncancel = e => { if (busy) e.preventDefault(); };
    panel.onclose = () => {
        scanning = false;
        raiseDebug(document.body);
    };
    open.onclick = e => {
        e.stopPropagation();
        batchPaused = '';
        panel.showModal();
        raiseDebug(panel);
        if (!target) loadBatch();
        else draw();
    };

    const io = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (entry.isIntersecting) inView.add(entry.target);
            else inView.delete(entry.target);
        }
        pump();
    });
    let nav, timer, path = location.pathname;
    const observer = new MutationObserver(() => {
        clearTimeout(timer);
        timer = setTimeout(attach, 150);
    });
    function attach() {
        const heading = document.querySelector('nav [data-app-action-sidebar-section-heading="Recents"] h2');
        const next = (heading || document.querySelector('nav a[href*="/c/"]'))?.closest('nav');
        if (!next) return;
        if (next !== nav) {
            nav = next;
            observer.disconnect();
            observer.observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
        }
        if (heading) placeOpen(heading);
        for (const a of inView) if (!a.isConnected) { io.unobserve(a); inView.delete(a); }
        for (const a of links()) io.observe(a);
        render();
        pump();
    }
    function check() {
        if (document.hidden) return;
        if (path !== location.pathname || (!listFailed && Date.now() - lastList > 60000)) {
            path = location.pathname;
            refresh = true;
        }
        if (!nav?.isConnected || !nav.contains(open) || refresh || !nav.querySelector('a[href*="/c/"]')) attach();
    }
    document.head.append(style);
    document.body.append(panel);

    // API debug window: off by default, toggled from the userscript menu and
    // remembered in this site's localStorage. Counts, timings and sizes only.
    const DEBUG_KEY = 'chatgpt-depth-debug';
    const debug = document.createElement('div');
    debug.id = 'depth-debug';
    debug.setAttribute('popover', 'manual');
    debug.innerHTML = '<header><strong>API 调试</strong><button data-op="reset">清零</button>'
        + '<button data-op="hide" aria-label="关闭">×</button></header><p></p><table></table><table></table>';
    const size = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(2) + ' MB';
    const secs = ms => ms < 1000 ? Math.round(ms) + ' ms' : (ms / 1000).toFixed(1) + ' s';
    const debugOpen = () => debug.matches(':popover-open');
    function fill(table, rowsData) {
        table.replaceChildren(...rowsData.map((cells, i) => {
            const tr = document.createElement('tr');
            for (const cell of cells) {
                const td = document.createElement(i ? 'td' : 'th');
                td.textContent = cell;
                if (i && (cell === 429 || cell === '超时' || cell === '网络错误')) td.className = 'bad';
                tr.append(td);
            }
            return tr;
        }));
    }
    let debugFrame = 0;
    function drawDebug() {
        if (!debugOpen() || debugFrame) return;
        debugFrame = requestAnimationFrame(() => {
            debugFrame = 0;
            const kinds = Object.entries(stats.kinds);
            const sum = field => kinds.reduce((n, [, k]) => n + k[field], 0);
            debug.querySelector('p').textContent = '请求 ' + sum('count') + ' · 网络 ' + secs(sum('ms'))
                + ' · 节流等待 ' + secs(stats.wait) + ' · ' + size(sum('bytes'))
                + (sum('limited') ? ' · 429 ×' + sum('limited') : '');
            const [byKind, recent] = debug.querySelectorAll('table');
            fill(byKind, [['类型', '次数', '平均', '字节', '429'],
                ...kinds.map(([name, k]) => [name, k.count, secs(k.ms / k.count), size(k.bytes), k.limited || ''])]);
            fill(recent, [['最近', '状态', '耗时', '字节', '条数'],
                ...stats.recent.map(e => [new Date(e.at).toLocaleTimeString() + ' ' + e.kind, e.status,
                    secs(e.ms), size(e.bytes), e.items ?? ''])]);
        });
    }
    function setDebug(on) {
        if (on) unsafeWindow.localStorage.setItem(DEBUG_KEY, '1');
        else unsafeWindow.localStorage.removeItem(DEBUG_KEY);
        if (on && !debugOpen()) debug.showPopover();
        if (!on && debugOpen()) debug.hidePopover();
        drawDebug();
    }
    // A popover shown after the modal dialog stays above it.
    // A modal dialog makes everything outside it inert, so the window moves into
    // the dialog while it is open and back afterwards; showing it again keeps it
    // on top.
    function raiseDebug(parent) {
        if (unsafeWindow.localStorage.getItem(DEBUG_KEY) !== '1') return;
        if (debugOpen()) debug.hidePopover();
        parent.append(debug);
        debug.showPopover();
    }
    stats.onChange = drawDebug;
    debug.querySelector('[data-op=hide]').onclick = () => setDebug(false);
    debug.querySelector('[data-op=reset]').onclick = () => {
        stats.kinds = {};
        stats.recent = [];
        stats.wait = 0;
        drawDebug();
    };
    document.body.append(debug);
    GM_registerMenuCommand('API 调试窗（开/关）', () => setDebug(!debugOpen()));
    if (unsafeWindow.localStorage.getItem(DEBUG_KEY) === '1') setDebug(true);
    document.addEventListener('visibilitychange', check);
    setInterval(check, 3000);
    attach();
})();
