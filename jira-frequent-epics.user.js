// ==UserScript==
// @name         Confluence Jira Frequent First
// @name:en      Confluence Jira Frequent First
// @name:ja      Confluence Jira よく使うもの優先
// @name:zh-CN   Confluence Jira 常用优先
// @namespace    https://github.com/CheerChen
// @version      0.4.0
// @description  Puts what you use first. Jira epic pickers list your ten most-used epics instead of the five newest; the top bar quick search keeps to the Confluence spaces you read most or your recent Jira projects, with items updated in the last 90 days and title matches first.
// @description:en Puts what you use first. Jira epic pickers list your ten most-used epics instead of the five newest; the top bar quick search keeps to the Confluence spaces you read most or your recent Jira projects, with items updated in the last 90 days and title matches first.
// @description:ja よく使うものを先頭に表示します。Jira のエピック選択では新しい 5 件ではなく自分がよく使うエピック 10 件を、上部バーのクイック検索では、Confluence はよく見るスペース、Jira は最近のプロジェクトに絞り、直近 90 日に更新されたものとタイトル一致を優先して表示します。
// @description:zh-CN 把常用的东西排在前面。Jira 选择 Epic 时列出自己最常用的 10 个，而不是最新建的 5 个；顶栏搜索在 Confluence 只看自己常看的空间、在 Jira 只看最近的项目，近 90 天更新的和标题命中优先。
// @author       cheerchen37
// @match        https://*.atlassian.net/*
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

    // Confluence quick search (the top bar dropdown) searches all spaces of the
    // site with no date limit, so common words return other teams' template
    // pages. Spaces are inferred from my recently viewed pages: each holding at
    // least SPACE_SHARE of them (and SPACE_MIN_VIEWS views), at most MAX_SPACES.
    // Each search is sent three times: those spaces, last SEARCH_DAYS days; those
    // spaces, any date; the whole site, any date. The results are merged in
    // tiers, keeping the server's order within a tier:
    //   1. recent, title contains every word   2. older, title contains every word
    //   3. recent, other matches              4. older, other matches
    //   5. other spaces, title contains every word (other matches are dropped)
    // A query starting with "*" skips all this and searches the whole site.
    // The dropdown's one suggested space is kept only when it is one of those
    // spaces or its name contains every word.
    // Pressing Enter opens the search page, which pages through results and has
    // its own filters: there the script only sets the native Confluence and
    // space filters once per search journey, visibly, so "Clear filters" sticks.
    // Rows the script supplied get a faint tint and a tooltip naming
    // their tier; the dropdown's own rows (recently viewed pages, recent
    // queries, the space suggestion) stay unmarked.
    // The search box has the same tint all the time, open or closed: the script
    // runs here and knows what to limit a search to. The list shown before
    // anything is typed is Atlassian's own and stays unmarked.
    // Jira's quick search gets the same three searches and tiers for work items,
    // scoped to Jira's own recent projects instead of inferred spaces. Its other
    // suggestions (boards, filters, projects) and the issue search page are
    // left alone.
    // Before anything is typed, both dropdowns also offer suggested queries,
    // recommended pages and recent searches. Those are emptied at their source
    // (two requests, and two localStorage entries the page reads), so the
    // dropdown renders without them and arrow keys have no hidden rows to visit.
    // What you recently viewed stays.
    const IN_WIKI = location.pathname.startsWith('/wiki');
    const SEARCH_DAYS = 90;
    const SEARCH_WIDE = 20;
    const SPACE_SHARE = 0.05;
    const SPACE_MIN_VIEWS = 3;
    const MAX_SPACES = 5;
    const RECENT_VIEWS = 200;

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
    function cachedCounts(key, load) {
        const cached = readCache(key);
        if (cached && Date.now() - cached.at < USAGE_TTL) return Promise.resolve(cached.counts);
        if (!inflight.has(key)) {
            inflight.set(key, load()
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

    const mineUsage = () => cachedCounts(CACHE_PREFIX + 'mine:v2', () => countParents(MINE_JQL));
    const teamUsage = (project) => /^[A-Z][A-Z0-9_]*$/.test(project)
        ? cachedCounts(CACHE_PREFIX + 'team:v1:' + project, () => countParents(TEAM_JQL(project)))
        : Promise.resolve(null);

    // { spaceKey: views } for the spaces that qualify; {} when none does.
    async function countSpaces() {
        const response = await pageFetch.call(window, '/wiki/rest/recentlyviewed/1.0/recent?limit=' + RECENT_VIEWS, {
            headers: { accept: 'application/json' },
            credentials: 'same-origin',
        });
        if (!response.ok) throw new Error('recent HTTP ' + response.status);
        const items = await response.json();
        if (!Array.isArray(items)) throw new Error('recent shape');
        const views = {};
        for (const item of items) if (item?.spaceKey) views[item.spaceKey] = (views[item.spaceKey] || 0) + 1;
        const least = Math.max(SPACE_MIN_VIEWS, items.length * SPACE_SHARE);
        return Object.fromEntries(Object.entries(views)
            .filter(([, n]) => n >= least)
            .sort((a, b) => b[1] - a[1])
            .slice(0, MAX_SPACES));
    }
    const searchSpaces = () => cachedCounts(CACHE_PREFIX + 'spaces:v1', countSpaces);

    // { projectKey: projectARI } for Jira's own recent projects.
    async function recentProjects() {
        const get = async (path) => {
            const response = await pageFetch.call(window, path, { headers: { accept: 'application/json' }, credentials: 'same-origin' });
            if (!response.ok) throw new Error(path + ' HTTP ' + response.status);
            return response.json();
        };
        const [tenant, projects] = await Promise.all([get('/_edge/tenant_info'), get('/rest/api/3/project/recent')]);
        if (!tenant?.cloudId || !Array.isArray(projects)) throw new Error('recent projects shape');
        return Object.fromEntries(projects.filter((p) => p?.key && p?.id)
            .map((p) => [p.key, `ari:cloud:jira:${tenant.cloudId}:project/${p.id}`]));
    }
    const searchProjects = () => cachedCounts(CACHE_PREFIX + 'projects:v1', recentProjects);
    // What a search is limited to here: space keys in Confluence, project ARIs in Jira.
    const searchScope = async () => IN_WIKI
        ? Object.keys(await searchSpaces() || {})
        : Object.values(await searchProjects() || {});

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

    // ---- extras in the empty dropdown ----

    const EXTRAS = {
        KnowledgeDiscoveryZeroQueriesV1: (json) => { json.data.knowledgeDiscovery.zeroQueriesV1.zeroQueries = []; },
        QuickFindRecommendedDocumentsQuery: (json) => { json.data.contextService.quickfindUserRecommendations = []; },
    };
    const RECENT_SEARCHES = 'atlassian.unified-search.recent-searches';
    const RECOMMENDED_CACHE = 'quick-find-recommended-documents';

    async function emptied(response, empty) {
        if (!response.ok) return response;
        try {
            const json = await response.clone().json();
            empty(json);
            return new Response(JSON.stringify(json), {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
            });
        } catch {
            return response;
        }
    }

    // Recent searches are neither read nor written, so the stored ones survive
    // untouched and return if the script is removed.
    function hideStoredExtras() {
        const { getItem, setItem } = Storage.prototype;
        Storage.prototype.getItem = function (key) {
            return key === RECENT_SEARCHES || key === RECOMMENDED_CACHE ? null : getItem.apply(this, arguments);
        };
        Storage.prototype.setItem = function (key) {
            if (key !== RECENT_SEARCHES) setItem.apply(this, arguments);
        };
    }

    // ---- quick search (Confluence pages, Jira work items) ----

    function quickFind(url, body) {
        if (!body || !url.pathname.startsWith('/gateway/api/graphql') || !body.includes('"SearchDialogQuery"')) return null;
        const request = JSON.parse(body);
        const vars = request?.variables;
        if (request.operationName !== 'SearchDialogQuery' || vars?.experience !== 'quick-find') return null;
        const query = String(vars.query || '').trim();
        if (!query) return null;
        const entities = Array.isArray(vars.entities) ? vars.entities : [];
        if (IN_WIKI) {
            if (!vars.confluenceFilters || vars.confluenceFilters.spacesFilter?.length) return null;
            // The dropdown also asks for one suggested space; that answer is filtered, not reranked.
            const spaceOnly = entities.length > 0 && entities.every((e) => e === 'ati:cloud:confluence:space');
            if (spaceOnly) return query.startsWith('*') ? null : { kind: 'space', query };
        } else {
            // Only the work item list; boards, filters and projects are a separate request.
            const issues = vars.jiraFilters?.issueFilter;
            if (!entities.includes('ati:cloud:jira:issue') || !issues || issues.projectARIs?.length) return null;
        }
        return vars.limit > 1 ? { kind: 'list', request, query } : null;
    }

    function variant(request, { scope, days, limit }) {
        const copy = JSON.parse(JSON.stringify(request));
        const vars = copy.variables;
        if (scope && IN_WIKI) vars.confluenceFilters = { ...vars.confluenceFilters, spacesFilter: scope };
        if (scope && !IN_WIKI) {
            const filters = vars.jiraFilters;
            vars.jiraFilters = { ...filters, issueFilter: { ...filters.issueFilter, projectARIs: scope } };
        }
        if (days) {
            // UTC without a zone suffix, as the search page sends its own date filter.
            const since = new Date(Date.now() - days * 864e5).toISOString().slice(0, 23);
            vars.commonFilters = { ...vars.commonFilters, range: { ...vars.commonFilters?.range, lastModified: { gt: since } } };
        }
        if (limit) vars.limit = Math.max(vars.limit, limit);
        return JSON.stringify(copy);
    }

    const plain = (text) => String(text || '').normalize('NFKC').toLowerCase().replace(/@@@(end)?hl@@@/g, '');
    const titleMatcher = (query) => {
        const words = plain(query).split(/\s+/).filter(Boolean);
        return (edge) => { const title = plain(edge?.node?.title); return words.every((w) => title.includes(w)); };
    };

    // The suggested space stays only when it is one of my spaces or its name
    // contains every word; otherwise the dropdown shows no space suggestion.
    async function filterSpaces(response, query) {
        if (!response.ok) return response;
        try {
            const spaces = Object.keys(await searchSpaces() || {});
            if (!spaces.length) return response;
            const json = await response.clone().json();
            const results = json?.data?.search?.results;
            if (!Array.isArray(results?.edges)) return response;
            const titled = titleMatcher(query);
            const kept = results.edges.filter((e) => e?.node?.type !== 'space' || spaces.includes(e.node.key) || titled(e));
            if (kept.length === results.edges.length) return response;
            results.edges = kept;
            return new Response(JSON.stringify(json), {
                status: response.status,
                statusText: response.statusText,
                headers: response.headers,
            });
        } catch {
            return response;
        }
    }

    // lists: [recent, scoped, wide] edges. See the tiers at the top.
    function mergeEdges([recent, scoped, wide], query, limit) {
        const titled = titleMatcher(query);
        const tiers = [[], [], [], [], []];
        const seen = new Set();
        const place = (edges, hit, miss) => {
            for (const edge of edges) {
                const id = edge?.node?.id || edge?.node?.url;
                if (!id || seen.has(id)) continue;
                const tier = titled(edge) ? hit : miss;
                if (tier === null) continue;
                seen.add(id);
                tiers[tier].push(edge);
            }
        };
        place(recent, 0, 2);
        place(scoped, 1, 3);
        place(wide, 4, null);
        const merged = tiers.flat().slice(0, limit);
        marks = new Map(merged.map((edge) => [edge.node.id, tiers.findIndex((t) => t.includes(edge))]));
        paintMarks();
        return merged;
    }

    // ---- search page opened from the dropdown ----

    const JOURNEYS = CACHE_PREFIX + 'journeys:v1';
    let scoping = false;

    async function scopeSearchPage() {
        if (scoping || location.pathname !== '/wiki/search') return;
        const url = new URL(location.href);
        const journey = url.searchParams.get('rovoJourneyId');
        const text = (url.searchParams.get('text') || '').trim();
        if (!journey || !text) return;
        let done;
        try { done = JSON.parse(sessionStorage.getItem(JOURNEYS)) || []; } catch { done = []; }
        if (done.includes(journey)) return;
        const remember = () => { try { sessionStorage.setItem(JOURNEYS, JSON.stringify(done.concat(journey).slice(-50))); } catch { /* quota */ } };
        if (text.startsWith('*')) {
            url.searchParams.set('text', text.slice(1).trim());
        } else {
            if (url.searchParams.has('spaces') || url.searchParams.has('product')) { remember(); return; }
            const spaces = Object.keys(await searchSpaces() || {});
            if (!spaces.length || location.href !== url.href) return;
            url.searchParams.set('product', 'confluence');
            url.searchParams.set('spaces', spaces.join(','));
        }
        remember();
        // The router reads the new URL on popstate, as after Back/Forward.
        scoping = true;
        try {
            history.replaceState(history.state, '', url);
            window.dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
        } finally {
            scoping = false;
        }
    }

    function watchSearchPage() {
        for (const name of ['pushState', 'replaceState']) {
            const native = history[name];
            history[name] = function () {
                const result = native.apply(this, arguments);
                if (!scoping) setTimeout(scopeSearchPage);
                return result;
            };
        }
        window.addEventListener('popstate', () => { if (!scoping) setTimeout(scopeSearchPage); });
        scopeSearchPage();
    }

    // ---- marks on the rows the script supplied ----

    // Read when painting: <html lang> is not set yet at document-start.
    const markText = () => {
        const lang = (document.documentElement.lang || navigator.language || 'en').toLowerCase();
        if (lang.startsWith('ja')) return { name: 'よく使うもの優先', tiers: ['直近 90 日・タイトル一致', 'それ以前・タイトル一致', '直近 90 日・本文一致', 'それ以前・本文一致', (IN_WIKI ? '他のスペース' : '他のプロジェクト') + '・タイトル一致'] };
        if (lang.startsWith('zh')) return { name: '常用优先', tiers: ['近 90 天 · 标题命中', '更早 · 标题命中', '近 90 天 · 正文命中', '更早 · 正文命中', (IN_WIKI ? '其他空间' : '其他项目') + ' · 标题命中'] };
        return { name: 'Frequent First', tiers: ['Last 90 days · title match', 'Older · title match', 'Last 90 days · text match', 'Older · text match', (IN_WIKI ? 'Other space' : 'Other project') + ' · title match'] };
    };
    const ROW = '[data-testid="search-dialog-result-link"]';
    const MARK = 'data-cjff-tier';
    const READY = 'data-cjff-ready';
    let marks = new Map();

    // Search rows carry "searchResults:<ARI>" as their id; rows from the
    // dropdown's own history use other prefixes and are never marked.
    function paintMarks() {
        for (const row of document.querySelectorAll(ROW)) {
            const id = row.id.startsWith('searchResults:') ? row.id.slice('searchResults:'.length) : null;
            const tier = id === null ? undefined : marks.get(id);
            if (tier === undefined) {
                if (row.hasAttribute(MARK)) { row.removeAttribute(MARK); row.removeAttribute('title'); }
                continue;
            }
            const text = markText();
            const label = text.name + ' · ' + text.tiers[tier];
            if (row.getAttribute(MARK) !== String(tier)) row.setAttribute(MARK, String(tier));
            if (row.title !== label) row.title = label;
        }
    }

    function watchMarks() {
        const style = document.createElement('style');
        // A faint tint; hover and keyboard selection keep Confluence's own highlight.
        style.textContent = `${ROW}[${MARK}]:not(:hover):not([aria-selected="true"]),
            html[${READY}] [data-testid="search-input-container"] { background-color: var(--ds-background-accent-blue-subtlest, #e9f2ff); }`;
        (document.head || document.documentElement).appendChild(style);
        let queued = false;
        new MutationObserver(() => {
            if (queued) return;
            queued = true;
            requestAnimationFrame(() => { queued = false; paintMarks(); });
        }).observe(document.documentElement, { childList: true, subtree: true });
    }

    // Without a scope searches go through unchanged, so nothing is claimed.
    async function markReady() {
        let scope = await searchScope();
        if (!scope.length && inflight.size) { // Slower than USAGE_WAIT on a first visit.
            await Promise.all(inflight.values());
            scope = await searchScope();
        }
        if (scope.length) document.documentElement.setAttribute(READY, '');
    }

    async function searchFetch(self, input, init, found) {
        marks = new Map();
        const native = () => pageFetch.call(self, input, init);
        if (found.query.startsWith('*')) {
            const query = found.query.slice(1).trim();
            if (!query) return native();
            const request = JSON.parse(init.body);
            request.variables.query = query;
            return pageFetch.call(self, input, { ...init, body: JSON.stringify(request) });
        }
        const scope = await searchScope();
        if (!scope.length) return native();
        const send = (options) => pageFetch.call(self, input, { ...init, body: variant(found.request, options) });
        try {
            const responses = await Promise.all([
                send({ scope, days: SEARCH_DAYS }),
                send({ scope, limit: SEARCH_WIDE }),
                send({ limit: SEARCH_WIDE }),
            ]);
            if (!responses.every((r) => r.ok)) throw new Error('search HTTP');
            const jsons = await Promise.all(responses.map((r) => r.clone().json()));
            const results = jsons.map((json) => json?.data?.search?.results);
            if (!results.every((r) => Array.isArray(r?.edges))) throw new Error('search shape');
            results[0].edges = mergeEdges(results.map((r) => r.edges), found.query, found.request.variables.limit);
            return new Response(JSON.stringify(jsons[0]), {
                status: responses[0].status,
                statusText: responses[0].statusText,
                headers: responses[0].headers,
            });
        } catch {
            return native();
        }
    }

    window.fetch = function (input, init) {
        const parts = requestParts(input, init);
        const extra = parts?.url.pathname === '/gateway/api/graphql' && EXTRAS[parts.url.searchParams.get('q')];
        if (extra) return pageFetch.apply(this, arguments).then((r) => emptied(r, extra));
        let found = null;
        try { found = parts && quickFind(parts.url, parts.body); } catch { /* not ours */ }
        if (found?.kind === 'space') return pageFetch.apply(this, arguments).then((r) => filterSpaces(r, found.query));
        if (found) return searchFetch(this, input, init, found);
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
    if (!IN_WIKI) Array.prototype.slice = function (start, end) {
        if (start === 0 && end === JIRA_SHOWN && this.length > JIRA_SHOWN && isCandidate(this[0]))
            return nativeSlice.call(this, 0, SHOWN);
        return nativeSlice.apply(this, arguments);
    };

    hideStoredExtras();
    if (IN_WIKI) watchSearchPage();

    // Warm the cache so the first open does not wait.
    // The project in the URL (/projects/KEY/… or /browse/KEY-123) warms its team counts too.
    const warm = () => {
        watchMarks();
        markReady(); // Warms the spaces or projects too.
        if (IN_WIKI) return;
        mineUsage();
        const project = location.pathname.match(/\/projects\/([A-Z][A-Z0-9_]*)\b/)?.[1]
            || location.pathname.match(/\/browse\/([A-Z][A-Z0-9_]*)-\d+/)?.[1];
        if (project) teamUsage(project);
    };
    if (document.readyState === 'complete') warm();
    else window.addEventListener('load', warm, { once: true });
})();
