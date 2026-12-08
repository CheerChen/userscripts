// ==UserScript==
// @name         Jira Frequent Epics
// @name:en      Jira Frequent Epics
// @name:ja      Jira よく使うエピック
// @name:zh-CN   Jira 常用 Epic 优先
// @namespace    https://github.com/CheerChen
// @version      0.1.0
// @description  Jira epic pickers list the ten epics you use most first, instead of the five newest (backlog "+ Epic" and the issue breadcrumb parent switcher).
// @description:en Jira epic pickers list the ten epics you use most first, instead of the five newest (backlog "+ Epic" and the issue breadcrumb parent switcher).
// @description:ja Jira のエピック選択で、新しい 5 件ではなく自分がよく使うエピック 10 件を先頭に表示します（バックログの「+ エピック」と課題パンくずの親切り替え）。
// @description:zh-CN Jira 选择 Epic 时，列出自己最常用的 10 个 Epic，而不是最新建的 5 个（Backlog 的「+ エピック」和 issue 面包屑的父级切换）。
// @author       cheerchen37
// @match        https://*.atlassian.net/*
// @exclude      https://*.atlassian.net/wiki/*
// @grant        none
// @noframes
// @run-at       document-start
// @icon         https://www.google.com/s2/favicons?domain=atlassian.net
// @license      MIT
// @homepage     https://github.com/CheerChen/userscripts
// @supportURL   https://github.com/CheerChen/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/jira-frequent-epics.user.js
// @downloadURL  https://raw.githubusercontent.com/CheerChen/userscripts/master/jira-frequent-epics.user.js
// ==/UserScript==

(function () {
    'use strict';

    // Both pickers ask the server for the project's open epics, which come back
    // newest first; Jira shows the first five under "Recent". The full list is
    // always there, so ranking only reorders it, and the "Recent" cut is raised
    // from five to SHOWN: Jira still renders the options and writes the chosen
    // parent itself.
    // Order: how many of my issues (assignee or reporter, created in the last
    // 365 days) sit under each epic; then, for ties and epics I never used, how
    // many of the project's issues created in the last 90 days do; then Jira's
    // own order.
    const MINE_JQL = 'parent is not EMPTY AND (assignee = currentUser() OR reporter = currentUser()) AND created >= -365d';
    const TEAM_JQL = (project) => `project = "${project}" AND parent is not EMPTY AND created >= -90d`;
    const CACHE_PREFIX = 'jira-frequent-epics:';
    const USAGE_TTL = 24 * 3600 * 1000;
    const USAGE_WAIT = 1500;
    const MAX_USAGE_PAGES = 10;
    const ALL_CANDIDATES = 100;
    const JIRA_SHOWN = 5;
    const SHOWN = 10;

    const pageFetch = window.fetch;

    // One entry per picker: which request it is, and where its list lives.
    // `prepare` may widen the request; `finish` trims the reranked list back.
    const PICKERS = [
        {
            // Backlog "+ Epic": plain GraphQL with a search term and a page size.
            name: 'backlog',
            match: (url, body) => url.pathname === '/rest/gira/1/' && typeof body === 'string'
                && body.includes('parentCandidatesWithInfoForExistingIssue'),
            prepare(body) {
                const request = JSON.parse(body);
                const vars = request.variables || {};
                if (vars.searchTerm) return null; // The user is searching: leave it alone.
                const first = vars.first;
                request.variables = { ...vars, first: Math.max(first || 0, ALL_CANDIDATES) };
                return { body: JSON.stringify(request), first };
            },
            edges: (json) => json?.data?.jira?.parentCandidatesWithInfoForExistingIssue?.parentCandidates,
            finish: (holder, state) => {
                if (state.first) holder.edges = holder.edges.slice(0, state.first);
            },
        },
        {
            // Issue breadcrumb "Change epic": persisted Relay query, already returns all.
            name: 'breadcrumb',
            match: (url) => url.searchParams.get('operation') === 'IssueParentSwitcherWithRelayQuery',
            edges: (json) => json?.data?.node?.parentCandidatesForExistingIssue,
        },
    ];

    // ---- usage counts (shared) ----

    const inflight = new Map();

    function readCache(key) {
        try {
            const cached = JSON.parse(localStorage.getItem(key));
            return cached && typeof cached.at === 'number' && cached.counts ? cached : null;
        } catch {
            return null;
        }
    }

    async function countParents(jql) {
        const counts = {};
        let token;
        for (let page = 0; page < MAX_USAGE_PAGES; page++) {
            const params = new URLSearchParams({ jql, fields: 'parent', maxResults: '100' });
            if (token) params.set('nextPageToken', token);
            const response = await pageFetch.call(window, '/rest/api/3/search/jql?' + params, {
                headers: { accept: 'application/json' },
                credentials: 'same-origin',
            });
            if (!response.ok) throw new Error('usage HTTP ' + response.status);
            const json = await response.json();
            for (const issue of json.issues || []) {
                const key = issue.fields?.parent?.key;
                if (key) counts[key] = (counts[key] || 0) + 1;
            }
            token = json.nextPageToken;
            if (!token) break;
        }
        return counts;
    }

    // Stale-while-revalidate per cache key: a cached map answers at once; an
    // expired one is refreshed in the background for the next open. Without a
    // cache the first open waits at most USAGE_WAIT, then keeps Jira's order.
    function cachedCounts(key, jql) {
        const cached = readCache(key);
        if (cached && Date.now() - cached.at < USAGE_TTL) return Promise.resolve(cached.counts);
        if (!inflight.has(key)) {
            inflight.set(key, countParents(jql)
                .then((counts) => {
                    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), counts })); } catch { /* quota */ }
                    return counts;
                })
                .catch(() => null)
                .finally(() => inflight.delete(key)));
        }
        if (cached) return Promise.resolve(cached.counts);
        const timeout = new Promise((done) => setTimeout(done, USAGE_WAIT, null));
        return Promise.race([inflight.get(key), timeout]);
    }

    const mineUsage = () => cachedCounts(CACHE_PREFIX + 'mine:v2', MINE_JQL);
    const teamUsage = (project) => /^[A-Z][A-Z0-9_]*$/.test(project)
        ? cachedCounts(CACHE_PREFIX + 'team:v1:' + project, TEAM_JQL(project))
        : Promise.resolve(null);

    // Mine first, then the project's, then the server's order.
    function rerank(edges, mine, team) {
        return edges
            .map((edge, index) => {
                const key = edge?.node?.key;
                return { edge, index, mine: mine?.[key] || 0, team: team?.[key] || 0 };
            })
            .sort((a, b) => b.mine - a.mine || b.team - a.team || a.index - b.index)
            .map((item) => item.edge);
    }

    // ---- fetch hook (shared) ----

    function requestParts(input, init) {
        const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
        if (!raw) return null;
        const url = new URL(raw, location.href);
        if (url.origin !== location.origin) return null;
        // A Request object's body is not readable synchronously; such calls are
        // still reranked, only not widened.
        const body = init && typeof init.body === 'string' ? init.body : null;
        return { url, body };
    }

    async function rewrite(response, picker, state) {
        if (!response.ok) return response;
        try {
            const json = await response.clone().json();
            const holder = picker.edges(json);
            if (!holder || !Array.isArray(holder.edges)) return response;
            const project = String(holder.edges[0]?.node?.key || '').split('-')[0];
            const [mine, team] = await Promise.all([mineUsage(), teamUsage(project)]);
            if (mine || team) holder.edges = rerank(holder.edges, mine, team);
            picker.finish?.(holder, state);
            if (!mine && !team && !state.first) return response;
            return new Response(JSON.stringify(json), {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
            });
        } catch {
            return response;
        }
    }

    window.fetch = function (input, init) {
        const parts = requestParts(input, init);
        const picker = parts && PICKERS.find((p) => p.match(parts.url, parts.body));
        if (!picker) return pageFetch.apply(this, arguments);
        let state = {};
        let args = arguments;
        if (picker.prepare && parts.body) {
            try {
                const prepared = picker.prepare(parts.body);
                if (!prepared) return pageFetch.apply(this, arguments);
                state = prepared;
                args = [input, { ...init, body: prepared.body }];
            } catch {
                return pageFetch.apply(this, arguments);
            }
        }
        return pageFetch.apply(this, args).then((response) => rewrite(response, picker, state));
    };

    // ---- longer "Recent" list (shared) ----

    // Both pickers cut their candidate list with `.slice(0, 5)` inside Jira's
    // components (backlog items carry the summary under `fields`, breadcrumb
    // items at the top level). Only that call, on arrays of parent candidates,
    // returns SHOWN items instead; every other slice is untouched.
    const nativeSlice = Array.prototype.slice;
    const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-\d+$/;
    const isCandidate = (item) => item !== null && typeof item === 'object'
        && typeof item.key === 'string' && ISSUE_KEY.test(item.key)
        && 'color' in item && 'isDone' in item
        && ('summary' in item || (item.fields !== null && typeof item.fields === 'object' && 'summary' in item.fields));
    Array.prototype.slice = function (start, end) {
        if (start === 0 && end === JIRA_SHOWN && this.length > JIRA_SHOWN && isCandidate(this[0]))
            return nativeSlice.call(this, 0, SHOWN);
        return nativeSlice.apply(this, arguments);
    };

    // Warm the cache so the first open does not wait.
    // The project in the URL (/projects/KEY/… or /browse/KEY-123) warms its team counts too.
    const warm = () => {
        mineUsage();
        const project = location.pathname.match(/\/projects\/([A-Z][A-Z0-9_]*)\b/)?.[1]
            || location.pathname.match(/\/browse\/([A-Z][A-Z0-9_]*)-\d+/)?.[1];
        if (project) teamUsage(project);
    };
    if (document.readyState === 'complete') warm();
    else window.addEventListener('load', warm, { once: true });
})();
