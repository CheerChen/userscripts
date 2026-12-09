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
// @version      0.7.0
// @description  Show conversation depth (round-trip count) as badges in the ChatGPT sidebar. Only new or updated conversations are fetched through the internal API (about 1 req/s), with backoff on 429. AYOR.
// @description:en  Show conversation depth (round-trip count) as badges in the ChatGPT sidebar. Only new or updated conversations are fetched through the internal API (about 1 req/s), with backoff on 429. AYOR.
// @description:ja  ChatGPTサイドバーに会話の深さ（往復回数）をバッジで表示。新規・更新された会話だけを内部APIで取得（約1req/s）、429時は自動バックオフ。自己責任で使用。
// @description:zh-CN  在 ChatGPT 左侧边栏显示每个对话的深度（来回轮数）。只对新建或有更新的对话调用内部 API 获取详情（约 1req/s），遇到 429 自动退避。AYOR。
// @description:zh-TW  在 ChatGPT 左側邊欄顯示每個對話的深度（來回輪數）。只對新建或有更新的對話呼叫內部 API 取得詳情（約 1req/s），遇到 429 自動退避。AYOR。
// @description:ko  ChatGPT 사이드바에 대화 깊이(왕복 횟수)를 배지로 표시. 새 대화나 갱신된 대화만 내부 API로 가져옵니다(약 1req/s). 429 시 자동 백오프. 사용자 책임.
// @description:ru  Показывает глубину диалога (количество обменов) в боковой панели ChatGPT. Через внутренний API запрашиваются только новые или изменённые диалоги (около 1 req/s), при 429 — автоматический откат. AYOR.
// @description:es  Muestra la profundidad de conversación (número de intercambios) en la barra lateral de ChatGPT. Solo consulta por la API interna las conversaciones nuevas o actualizadas (aprox. 1 req/s), con espera automática ante 429. AYOR.
// @description:pt-BR  Exibe a profundidade da conversa (número de trocas) na barra lateral do ChatGPT. Só busca pela API interna conversas novas ou atualizadas (cerca de 1 req/s), com espera automática em 429. AYOR.
// @description:fr  Affiche la profondeur de conversation (nombre d'échanges) dans la barre latérale ChatGPT. Seules les conversations nouvelles ou modifiées sont récupérées via l'API interne (environ 1 req/s), avec attente automatique sur 429. AYOR.
// @description:de  Zeigt die Gesprächstiefe (Anzahl der Austausche) in der ChatGPT-Seitenleiste an. Nur neue oder geänderte Gespräche werden über die interne API abgerufen (etwa 1 req/s), mit automatischem Backoff bei 429. AYOR.
// @author       CheerChen
// @match        https://chatgpt.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=chatgpt.com
// @grant        GM_getValue
// @grant        GM_setValue
// @license      MIT
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/chatgpt-conversation-depth.user.js
// ==/UserScript==

(function () {
    'use strict';

    // There is no endpoint that returns a conversation's turn count: the full
    // conversation (30-200 KB) is the only source. So the cost lever is fetching
    // it as rarely as possible. The conversation list (100 items per ~2 KB
    // request) carries each conversation's update_time; a cached depth is reused
    // until that changes, and only links scrolled into view are fetched.

    const CACHE_KEY = 'chatgpt_depth_cache';
    const REQUEST_GAP = 1000;       // between detail requests
    const MAX_BACKOFF = 60000;
    const LIST_TTL = 15000;         // minimum age before the list is re-read
    const LIST_PAGE = 100;          // API maximum
    const LIST_MAX_PAGES = 10;
    const CACHE_MAX = 2000;
    const BADGE_ATTR = 'data-depth-badge';
    const DEBUG = false;
    const log = (...args) => DEBUG && console.log('[depth]', ...args);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

    // --- Cache: id -> { depth, totalTokens, models, timeSpan, v } ---
    // v is the list's update_time (ms) the entry was fetched against.

    let cache = {};
    try {
        cache = JSON.parse(GM_getValue(CACHE_KEY, '{}')) || {};
    } catch { /* start empty */ }

    let saveTimer = null;
    function saveCache() {
        if (saveTimer) return;
        saveTimer = setTimeout(() => {
            saveTimer = null;
            const ids = Object.keys(cache);
            if (ids.length > CACHE_MAX) {
                ids.sort((a, b) => (cache[b].v || 0) - (cache[a].v || 0))
                    .slice(CACHE_MAX).forEach((id) => delete cache[id]);
            }
            GM_setValue(CACHE_KEY, JSON.stringify(cache));
        }, 1000);
    }

    // --- Auth ---

    let tokenPromise = null;
    function getAccessToken() {
        tokenPromise ??= fetch('/api/auth/session', { credentials: 'include' })
            .then((resp) => {
                if (!resp.ok) throw new Error(`session HTTP ${resp.status}`);
                return resp.json();
            })
            .then((data) => {
                if (!data.accessToken) throw new Error('No accessToken in session');
                return data.accessToken;
            })
            .catch((e) => { tokenPromise = null; throw e; });
        return tokenPromise;
    }

    class HttpError extends Error {
        constructor(resp) {
            super(`HTTP ${resp.status}`);
            this.status = resp.status;
            this.retryAfter = Number(resp.headers.get('retry-after')) * 1000 || 0;
        }
    }

    async function api(path) {
        const token = await getAccessToken();
        const resp = await fetch(path, {
            credentials: 'include',
            headers: { Authorization: `Bearer ${token}` },
        });
        if (resp.status === 401) tokenPromise = null;
        if (!resp.ok) throw new HttpError(resp);
        return resp.json();
    }

    // --- Conversation list: id -> update_time (ms) ---

    const updated = new Map();
    let listFetchedAt = 0;
    let listPromise = null;
    let listNext = 0;          // offset of the next unread page; -1 = end reached
    let listReady = false;     // first page read at least once

    // A fresh pass (TTL expired or forced) starts from the newest page. Within
    // the TTL, ids not yet seen (the sidebar scrolled further) continue from the
    // next unread page instead of re-reading the ones before it.
    function refreshList(wanted, force = false) {
        if (listPromise) return listPromise.then(() => refreshList(wanted));
        const missing = () => wanted.some((id) => !updated.has(id));
        const expired = force || Date.now() - listFetchedAt >= LIST_TTL;
        if (!expired && (listNext < 0 || !missing())) return Promise.resolve();
        if (expired) {
            listNext = 0;
            listFetchedAt = Date.now(); // also throttles retries after a failure
        }
        listPromise = (async () => {
            for (let n = 0; n < LIST_MAX_PAGES && listNext >= 0; n++) {
                const data = await api(`/backend-api/conversations?offset=${listNext}&limit=${LIST_PAGE}&order=updated`);
                const items = data.items || [];
                for (const item of items) {
                    const t = Date.parse(item.update_time);
                    if (t) updated.set(item.id, t);
                }
                listNext = items.length < LIST_PAGE ? -1 : listNext + LIST_PAGE;
                listReady = true;
                if (!missing()) break;
            }
            log('list', updated.size, 'known, next', listNext);
        })().catch((e) => console.warn('[depth] list failed:', e))
            .finally(() => { listPromise = null; });
        return listPromise;
    }

    // --- Analysis ---

    function isTurn(msg) {
        return msg?.author?.role === 'user'
            && !msg.metadata?.is_visually_hidden_from_conversation
            && (msg.content?.content_type === 'text' || msg.content?.content_type === 'multimodal_text');
    }

    // Walk the visible branch (current_node up to the root). Edited or
    // regenerated messages leave sibling branches in mapping that the user no
    // longer sees; counting all of mapping would inflate the depth.
    function analyzeConversation(data) {
        const mapping = data.mapping || {};
        let depth = 0;
        let totalTokens = 0;
        const models = new Set();
        let minTime = Infinity;
        let maxTime = -Infinity;

        const seen = new Set();
        for (let id = data.current_node; id && mapping[id] && !seen.has(id); id = mapping[id].parent) {
            seen.add(id);
            const msg = mapping[id].message;
            if (!msg) continue;
            if (isTurn(msg)) depth++;
            if (msg.author?.role === 'assistant' && !msg.metadata?.is_visually_hidden_from_conversation) {
                if (msg.metadata?.token_count) totalTokens += msg.metadata.token_count;
                const model = msg.metadata?.model_slug || msg.metadata?.resolved_model_slug;
                if (model) models.add(model);
            }
            if (msg.create_time > 0) {
                minTime = Math.min(minTime, msg.create_time);
                maxTime = Math.max(maxTime, msg.create_time);
            }
        }

        return {
            depth,
            totalTokens,
            models: [...models],
            timeSpan: maxTime > minTime ? maxTime - minTime : 0,
        };
    }

    function formatDuration(seconds) {
        if (seconds < 60) return `${Math.round(seconds)}s`;
        if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
        if (seconds < 86400) return `${(seconds / 3600).toFixed(1)}h`;
        return `${(seconds / 86400).toFixed(1)}d`;
    }

    // --- Detail queue: one request at a time, in sidebar order ---

    const queue = [];
    const queued = new Set();
    let queueRunning = false;
    let backoff = 0;

    function enqueue(id) {
        if (queued.has(id)) return;
        queued.add(id);
        queue.push(id);
        processQueue();
    }

    async function processQueue() {
        if (queueRunning) return;
        queueRunning = true;
        while (queue.length) {
            const id = queue.shift();
            // Scrolled away or already fresh: drop; it is re-queued when seen again.
            if (!isStale(id) || !isVisible(id)) { queued.delete(id); continue; }
            const v = updated.get(id);
            try {
                const data = await api(`/backend-api/conversation/${id}`);
                cache[id] = { ...analyzeConversation(data), v: v || Math.round((data.update_time || 0) * 1000) };
                saveCache();
                queued.delete(id);
                backoff = 0;
                renderAll(id);
                log('fetched', id.slice(0, 8), cache[id].depth);
            } catch (e) {
                if (e.status === 429) {
                    queue.unshift(id);
                    backoff = Math.min(Math.max(backoff * 2, e.retryAfter, 5000), MAX_BACKOFF);
                    log('429, waiting', backoff / 1000, 's');
                    await sleep(backoff);
                    continue;
                }
                queued.delete(id);
                console.warn(`[depth] failed for ${id}:`, e);
            }
            if (queue.length) await sleep(REQUEST_GAP);
        }
        queueRunning = false;
    }

    // A cached entry is stale when the list shows a newer update_time. Entries
    // from before 0.7 carry no version and are refetched once. When the list
    // does not know the id (outside the pages read), the cache is trusted.
    function isStale(id) {
        const entry = cache[id];
        if (!entry || typeof entry !== 'object') return true;
        const t = updated.get(id);
        if (t === undefined) return !entry.v;
        return !entry.v || t > entry.v;
    }

    // --- Tooltip ---

    const tooltip = document.createElement('div');
    tooltip.style.cssText = [
        'position:fixed',
        'z-index:99999',
        'padding:6px 10px',
        'border-radius:6px',
        'background:#1e1e2e',
        'color:#cdd6f4',
        'font-size:12px',
        'line-height:1.5',
        'white-space:pre',
        'pointer-events:none',
        'opacity:0',
        'transition:opacity 0.15s',
        'box-shadow:0 2px 8px rgba(0,0,0,0.4)',
    ].join(';');
    document.body.appendChild(tooltip);

    function showTooltip(e, id) {
        const info = cache[id];
        if (!info) return;
        const { depth, totalTokens, models, timeSpan } = info;
        tooltip.textContent = [
            `Depth: ${depth} rounds`,
            `Tokens: ${totalTokens.toLocaleString()}`,
            `Model: ${models.join(', ') || 'unknown'}`,
            `Duration: ${timeSpan > 0 ? formatDuration(timeSpan) : 'single turn'}`,
        ].join('\n');
        tooltip.style.left = (e.clientX + 12) + 'px';
        tooltip.style.top = (e.clientY + 12) + 'px';
        tooltip.style.opacity = '1';
    }

    function hideTooltip() {
        tooltip.style.opacity = '0';
    }

    // --- DOM ---

    const BADGE_STYLE = [
        'display:inline-flex',
        'align-items:center',
        'justify-content:center',
        'min-width:20px',
        'height:18px',
        'padding:0 5px',
        'border-radius:9px',
        'font-size:11px',
        'font-weight:600',
        'line-height:1',
        'flex-shrink:0',
        'margin-left:4px',
        'cursor:default',
        'color:#fff',
        'transition:opacity 0.15s',
    ].join(';');

    function badgeColor(depth) {
        return depth >= 20 ? '#ef4444' : depth >= 10 ? '#f59e0b' : '#eab308';
    }

    function extractConvId(anchor) {
        const match = (anchor.getAttribute('href') || '').match(/\/c\/([a-f0-9-]{36})/);
        return match ? match[1] : null;
    }

    // Creates or updates the badge from the cache. A stale value stays visible,
    // dimmed, until its refetch lands.
    function render(anchor, id) {
        const info = cache[id];
        if (!info || typeof info !== 'object') return;
        let badge = anchor.querySelector(`[${BADGE_ATTR}]`);
        if (!badge) {
            badge = document.createElement('span');
            badge.style.cssText = BADGE_STYLE;
            badge.addEventListener('mouseenter', (e) => showTooltip(e, badge.dataset.conv));
            badge.addEventListener('mouseleave', hideTooltip);
            anchor.appendChild(badge);
        }
        const stale = isStale(id);
        const text = String(info.depth);
        if (badge.textContent !== text) badge.textContent = text;
        badge.dataset.conv = id;
        badge.setAttribute(BADGE_ATTR, text);
        // pending: shown from cache, list not read yet, so freshness unknown.
        badge.dataset.depthState = !listReady ? 'pending' : stale ? 'stale' : 'fresh';
        badge.style.background = badgeColor(info.depth);
        badge.style.opacity = stale ? '0.55' : '1';
    }

    const anchorsById = new Map();   // id -> Set<anchor>

    function renderAll(id) {
        for (const a of anchorsById.get(id) || []) {
            if (a.isConnected) render(a, id);
        }
    }

    // Only conversations scrolled into the sidebar's view are fetched.
    const visible = new Set();
    const io = new IntersectionObserver((entries) => {
        for (const entry of entries) {
            const id = extractConvId(entry.target);
            if (!id) continue;
            if (entry.isIntersecting) {
                visible.add(entry.target);
                if (isStale(id)) enqueue(id);
            } else {
                visible.delete(entry.target);
            }
        }
    });

    function isVisible(id) {
        for (const a of anchorsById.get(id) || []) if (visible.has(a)) return true;
        return false;
    }

    const tracked = new WeakSet();

    async function scan(force = false) {
        const links = document.querySelectorAll('nav a[href*="/c/"]');
        const ids = [];
        anchorsById.clear();
        for (const a of links) {
            const id = extractConvId(a);
            if (!id) continue;
            ids.push(id);
            if (!anchorsById.has(id)) anchorsById.set(id, new Set());
            anchorsById.get(id).add(a);
            render(a, id);
            if (!tracked.has(a)) { tracked.add(a); io.observe(a); }
        }
        log('scan', ids.length, 'links');
        if (!ids.length) return;

        await refreshList(ids, force);
        for (const a of links) {
            const id = extractConvId(a);
            if (!id) continue;
            render(a, id);
            if (visible.has(a) && isStale(id)) enqueue(id);
        }
    }

    // --- Main ---

    let debounceTimer = null;
    function debouncedScan() {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => scan(), 300);
    }

    // Ignore mutations that only touch our own badges.
    const ours = (node) => node.nodeType === 1 && node.hasAttribute?.(BADGE_ATTR);
    function onMutations(records) {
        for (const r of records) {
            if (r.target.nodeType === 1 && r.target.closest?.(`[${BADGE_ATTR}]`)) continue;
            const nodes = [...r.addedNodes, ...r.removedNodes];
            if (nodes.length && nodes.every(ours)) continue;
            debouncedScan();
            return;
        }
    }

    const observer = new MutationObserver(onMutations);
    let observedNav = null;

    // ChatGPT can replace the sidebar element; re-attach when it does.
    function attach() {
        const nav = document.querySelector('nav');
        if (!nav || nav === observedNav) return;
        observer.disconnect();
        observer.observe(nav, { childList: true, subtree: true, attributes: true, attributeFilter: ['href'] });
        observedNav = nav;
        scan();
    }

    function init() {
        attach();
        setInterval(attach, 2000);
        // Returning to the tab is when other devices' changes show up.
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') scan(true);
        });
        // Replies in the open conversation do not always touch the sidebar;
        // pick them up on navigation and on a slow timer (one list request).
        let lastPath = location.pathname;
        setInterval(() => {
            if (document.visibilityState !== 'visible') return;
            const moved = location.pathname !== lastPath;
            lastPath = location.pathname;
            if (moved || Date.now() - listFetchedAt > 60000) scan(true);
        }, 3000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
