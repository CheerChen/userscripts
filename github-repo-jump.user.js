// ==UserScript==
// @name         GitHub Repo Jump
// @name:en      GitHub Repo Jump
// @name:ja      GitHub リポジトリジャンプ
// @name:zh-CN   GitHub 仓库快速跳转
// @namespace    https://github.com/CheerChen
// @version      0.2.1
// @description  Press j on GitHub to fuzzy-search the current organization's or user's repositories and jump to one. Frequently visited repositories rank first.
// @description:en Press j on GitHub to fuzzy-search the current organization's or user's repositories and jump to one. Frequently visited repositories rank first.
// @description:ja GitHub で j を押すと、現在の Organization またはユーザーのリポジトリをあいまい検索してすぐに移動できます。よく開くリポジトリが上位に表示されます。
// @description:zh-CN 在 GitHub 按 j，模糊搜索当前组织或用户的仓库并直接跳转；常去的仓库排在前面。
// @author       cheerchen37
// @match        https://github.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_addStyle
// @icon         https://www.google.com/s2/favicons?sz=64&domain=github.com
// @noframes
// @run-at       document-idle
// @license      MIT
// @homepage     https://github.com/CheerChen/userscripts
// @supportURL   https://github.com/CheerChen/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/github-repo-jump.user.js
// @downloadURL  https://raw.githubusercontent.com/CheerChen/userscripts/master/github-repo-jump.user.js
// ==/UserScript==

(function () {
    'use strict';

    // The organization's repository list page answers with JSON when asked for it
    // (30 per page); a user's repositories tab only serves HTML, which is parsed.
    // Both run with the user's session, so private repositories and
    // SAML-protected organizations work without a token.
    // A cached list is shown at once and revalidated on every open: one request
    // compares the account's repository count, and only a change (or the 24-hour
    // TTL) refetches the whole list. A repository page that turns out to be 404
    // removes that repository from the cache.
    const LIST_TTL = 24 * 3600 * 1000;
    const NOT_ORG_TTL = 7 * 24 * 3600 * 1000;
    const MAX_PAGES = 100;
    const MAX_RESULTS = 50;
    const VISIT_LIMIT = 1000;
    const KEY = { list: (org) => `repos:v1:${org.toLowerCase()}`, visits: 'visits:v1', lastOrg: 'lastOrg:v1', notOrgs: 'notOwners:v1' };

    // First path segments that are GitHub pages, not accounts.
    const RESERVED = new Set(('about account apps codespaces collections contact copilot customer-stories dashboard discussions ' +
        'enterprise enterprises events explore features github-copilot issues login logout marketplace models new notifications ' +
        'organizations orgs pricing pulls readme resources search security sessions settings signup site solutions sponsors ' +
        'stars team topics trending users watching').split(' '));

    const T = (() => {
        const lang = (navigator.language || 'en').toLowerCase();
        const text = {
            en: { placeholder: 'Jump to a repository', loading: 'Loading repositories…', empty: 'No matching repositories',
                noOrg: 'Open a page of an organization or user first', failed: 'Could not load repositories', refresh: 'Refresh list' },
            ja: { placeholder: 'リポジトリへ移動', loading: 'リポジトリを読み込み中…', empty: '一致するリポジトリがありません',
                noOrg: '先に Organization またはユーザーのページを開いてください', failed: 'リポジトリを読み込めませんでした', refresh: '一覧を更新' },
            zh: { placeholder: '跳转到仓库', loading: '正在加载仓库…', empty: '没有匹配的仓库',
                noOrg: '请先打开一个组织或用户的页面', failed: '无法加载仓库列表', refresh: '刷新列表' },
        };
        return text[lang.slice(0, 2)] || text.en;
    })();

    // ------------------------------------------------------------ location

    function ownerOf(path = location.pathname) {
        const parts = path.split('/').filter(Boolean);
        if (parts[0] === 'orgs' && parts[1]) return parts[1];
        if (parts[0] && !RESERVED.has(parts[0].toLowerCase())) return parts[0];
        return null;
    }

    function repoOf(path = location.pathname) {
        const [owner, repo] = path.split('/').filter(Boolean);
        if (!owner || !repo || RESERVED.has(owner.toLowerCase()) || repo.endsWith('.atom')) return null;
        return `${owner}/${repo}`.toLowerCase();
    }

    // ------------------------------------------------------------ visits

    function recordVisit(fullName) {
        if (!fullName) return;
        const visits = GM_getValue(KEY.visits, {});
        const v = visits[fullName] || { count: 0, last: 0 };
        visits[fullName] = { count: v.count + 1, last: Date.now() };
        const names = Object.keys(visits);
        if (names.length > VISIT_LIMIT) {
            names.sort((a, b) => visits[a].last - visits[b].last)
                .slice(0, names.length - VISIT_LIMIT).forEach((n) => delete visits[n]);
        }
        GM_setValue(KEY.visits, visits);
    }

    // Counts page views of a repository once per repository change, so moving
    // between files of one repository counts as one visit.
    let lastRepo = null;
    function trackLocation() {
        const repo = repoOf();
        if (repo && repo !== lastRepo) {
            recordVisit(repo);
            pruneIfGone(repo).catch(() => {});
        }
        lastRepo = repo;
        const owner = ownerOf();
        if (owner && !isKnownNonOrg(owner)) {
            currentOwner = owner;
            const known = GM_getValue(KEY.list(owner), null);
            if (known && GM_getValue(KEY.lastOrg, null) !== known.org) GM_setValue(KEY.lastOrg, known.org);
        }
    }

    function frecency(visit) {
        if (!visit) return 0;
        const age = Date.now() - visit.last;
        const decay = age < 864e5 ? 1 : age < 7 * 864e5 ? 0.7 : age < 30 * 864e5 ? 0.5 : 0.3;
        return Math.min(300, 100 * Math.log2(1 + visit.count) * decay);
    }

    // ------------------------------------------------------------ repository list

    // A repository page without the repository's own metadata may be a 404 for a
    // deleted repository. The repository root decides, since a subpage such as
    // settings is also 404 without permission. Signed-out sessions are skipped:
    // private repositories are 404 to them.
    async function pruneIfGone(fullName) {
        const [owner, name] = fullName.split('/');
        const has = (list) => list?.repos.some((r) => r.name.toLowerCase() === name);
        if (!has(GM_getValue(KEY.list(owner), null))) return;
        const nwo = document.querySelector('meta[name="octolytics-dimension-repository_nwo"]')?.content;
        if (nwo?.toLowerCase() === fullName || !document.querySelector('meta[name="user-login"]')?.content) return;
        const res = await fetch(`/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, { method: 'HEAD', credentials: 'same-origin' });
        if (res.status !== 404) return;
        const list = GM_getValue(KEY.list(owner), null);
        if (has(list)) GM_setValue(KEY.list(owner), { ...list, repos: list.repos.filter((r) => r.name.toLowerCase() !== name) });
        const visits = GM_getValue(KEY.visits, {});
        if (visits[fullName]) { delete visits[fullName]; GM_setValue(KEY.visits, visits); }
    }

    function isKnownNonOrg(owner) {
        const at = GM_getValue(KEY.notOrgs, {})[owner.toLowerCase()];
        return at && Date.now() - at < NOT_ORG_TTL;
    }

    function markNonOrg(owner) {
        const all = GM_getValue(KEY.notOrgs, {});
        all[owner.toLowerCase()] = Date.now();
        GM_setValue(KEY.notOrgs, all);
    }

    class NotAnOrg extends Error {}

    async function fetchPage(org, page) {
        const res = await fetch(`/orgs/${encodeURIComponent(org)}/repositories?page=${page}`, {
            headers: { accept: 'application/json' }, credentials: 'same-origin',
        });
        if (res.status === 404) throw new NotAnOrg(org);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const route = (await res.json())?.payload?.orgReposPageRoute;
        if (!route || !Array.isArray(route.repositories)) throw new Error('Unexpected response');
        return route;
    }

    function decodeEntities(text) {
        const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
        return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
            if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1));
            return named[e.toLowerCase()] ?? m;
        });
    }

    // Parsed with regular expressions: DOMParser is a Trusted Types sink on GitHub.
    async function fetchUserPage(user, page) {
        const res = await fetch(`/${encodeURIComponent(user)}?tab=repositories&page=${page}`, { credentials: 'same-origin' });
        if (res.status === 404) throw new NotAnOrg(user);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const html = await res.text();
        if (!html.includes('id="user-repositories-list"')) throw new Error('Unexpected response');
        // The profile tab's counter, the same number the account shows itself.
        const counter = html.match(/data-tab-item="repositories"[^>]*>[\s\S]*?<span title="([\d,]+)"[^>]*class="Counter"/);
        const total = counter ? Number(counter[1].replace(/,/g, '')) : null;
        const heads = [...html.matchAll(/<li class="([^"]*)"[^>]*itemprop="owns"/g)];
        const repos = heads.map((m, i) => {
            const chunk = html.slice(m.index, heads[i + 1]?.index ?? html.length);
            const link = chunk.match(/href="\/([^/"]+)\/([^/"]+)"\s+itemprop="name codeRepository"/);
            if (!link) return null;
            const desc = chunk.match(/itemprop="description"[^>]*>([\s\S]*?)<\/p>/);
            return {
                name: decodeEntities(link[2]),
                owner: decodeEntities(link[1]),
                description: desc ? decodeEntities(desc[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim() : '',
                topics: [...chunk.matchAll(/title="Topic: ([^"]+)"/g)].map((t) => decodeEntities(t[1])),
                archived: /(^|\s)archived(\s|$)/.test(m[1]),
                updated: Date.parse(chunk.match(/<relative-time datetime="([^"]+)"/)?.[1] || '') || 0,
            };
        }).filter(Boolean);
        return { repos, total, next: /class="next_page"[^>]*rel="next"/.test(html) };
    }

    async function fetchUserList(user) {
        const repos = [];
        let total = null;
        for (let page = 1; page <= MAX_PAGES; page++) {
            const result = await fetchUserPage(user, page);
            if (page === 1) total = result.total;
            repos.push(...result.repos);
            if (!result.next || !result.repos.length) break;
        }
        const seen = new Set();
        const unique = repos.filter((r) => !seen.has(r.name) && seen.add(r.name));
        return { at: Date.now(), org: unique[0]?.owner || user, kind: 'user', total, repos: unique };
    }

    async function fetchList(org) {
        let first;
        try {
            first = await fetchPage(org, 1);
        } catch (error) {
            if (!(error instanceof NotAnOrg)) throw error;
            const list = await fetchUserList(org);
            GM_setValue(KEY.list(org), list);
            return list;
        }
        const pages = Math.min(first.pageCount || 1, MAX_PAGES);
        const routes = [first];
        for (let next = 2; next <= pages; next += 4) {
            const batch = [];
            for (let p = next; p < next + 4 && p <= pages; p++) batch.push(fetchPage(org, p));
            routes.push(...await Promise.all(batch));
        }
        const seen = new Set();
        const repos = [];
        for (const r of routes.flatMap((route) => route.repositories)) {
            if (seen.has(r.name)) continue;
            seen.add(r.name);
            repos.push({
                name: r.name,
                owner: r.owner || org,
                description: r.description || '',
                topics: r.allTopics || [],
                archived: /archive/i.test(r.type || ''),
                updated: Date.parse(r.lastUpdated?.timestamp || '') || 0,
            });
        }
        const list = { at: Date.now(), org: first.repositories[0]?.owner || org, kind: 'org', total: first.repositoryCount, repos };
        GM_setValue(KEY.list(org), list);
        return list;
    }

    // The account's repository count from the first list page; null when unknown.
    async function fetchTotal(owner, kind) {
        return kind === 'org' ? (await fetchPage(owner, 1)).repositoryCount : (await fetchUserPage(owner, 1)).total;
    }

    // A fresh list is kept while the count matches; lists cached without a count
    // (before v0.2.1) are refetched once.
    async function revalidate(org, cached) {
        const total = await fetchTotal(org, cached.kind);
        return total != null && total === cached.total ? cached : fetchList(org);
    }

    // Returns the cached list at once, and a promise of the checked or refetched list.
    const inflight = new Map();
    function loadList(org, { force = false } = {}) {
        const cached = GM_getValue(KEY.list(org), null);
        const fresh = cached && Date.now() - cached.at < LIST_TTL;
        let pending = inflight.get(org.toLowerCase());
        if (!pending) {
            pending = (force || !fresh ? fetchList(org) : revalidate(org, cached))
                .finally(() => inflight.delete(org.toLowerCase()));
            inflight.set(org.toLowerCase(), pending);
        }
        return { cached, pending };
    }

    // ------------------------------------------------------------ matching

    function wordStarts(name) {
        const starts = new Set([0]);
        for (let i = 1; i < name.length; i++) {
            const prev = name[i - 1], ch = name[i];
            if (/[-_.\s/]/.test(prev) && !/[-_.\s/]/.test(ch)) starts.add(i);
            else if (/[a-z0-9]/.test(prev) && /[A-Z]/.test(ch)) starts.add(i);
            else if (/[a-zA-Z]/.test(prev) && /[0-9]/.test(ch)) starts.add(i);
        }
        return starts;
    }

    // Smallest optimal-string-alignment distance between `q` and any substring of `s`.
    function substringDistance(q, s) {
        const m = q.length, n = s.length;
        let prev2 = null, prev = new Array(n + 1).fill(0), best = m;
        for (let i = 1; i <= m; i++) {
            const cur = new Array(n + 1);
            cur[0] = i;
            for (let j = 1; j <= n; j++) {
                const cost = q[i - 1] === s[j - 1] ? 0 : 1;
                let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
                if (prev2 && i > 1 && j > 1 && q[i - 1] === s[j - 2] && q[i - 2] === s[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
                cur[j] = v;
            }
            prev2 = prev;
            prev = cur;
        }
        for (let j = 0; j <= n; j++) best = Math.min(best, prev[j]);
        return best;
    }

    function allowedErrors(len) {
        return len >= 8 ? 2 : len >= 4 ? 1 : 0;
    }

    // Scores one query token against a repository name; returns { score, hits }.
    function matchName(token, name, lower, starts) {
        if (lower === token) return { score: 1000, hits: range(0, token.length) };
        const at = lower.indexOf(token);
        if (at === 0) return { score: 800, hits: range(0, token.length) };
        if (at > 0) {
            let boundary = -1;
            for (let i = at; i >= 0; i = lower.indexOf(token, i + 1)) if (starts.has(i)) { boundary = i; break; }
            const pos = boundary >= 0 ? boundary : at;
            return { score: boundary >= 0 ? 700 : 600, hits: range(pos, pos + token.length) };
        }
        // Acronym: every character at a word start, in order ("abc" → alpha-beta-core).
        const startList = [...starts].sort((a, b) => a - b);
        const acronym = [];
        for (let i = 0, k = 0; i < token.length && k < startList.length; k++) {
            if (lower[startList[k]] === token[i]) { acronym.push(startList[k]); i++; }
        }
        if (acronym.length === token.length) return { score: 550, hits: acronym };
        const errors = substringDistance(token, lower);
        if (errors <= allowedErrors(token.length)) return { score: 450 - 100 * errors, hits: [] };
        // Loose subsequence, preferring characters at word starts.
        const hits = [];
        for (let i = 0, j = 0; i < token.length && j < lower.length; j++) if (lower[j] === token[i]) { hits.push(j); i++; }
        if (hits.length === token.length && token.length >= 2) {
            const atStarts = hits.filter((h) => starts.has(h)).length;
            const spread = hits[hits.length - 1] - hits[0] - token.length + 1;
            return { score: Math.max(60, 250 + 30 * atStarts - 8 * spread), hits };
        }
        return null;
    }

    function matchText(token, text) {
        if (!text) return 0;
        if (text.includes(token)) return 200;
        if (token.length >= 4 && substringDistance(token, text) <= allowedErrors(token.length)) return 120;
        return 0;
    }

    function range(a, b) {
        return Array.from({ length: b - a }, (_, i) => a + i);
    }

    function search(list, query, visits) {
        const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
        const results = [];
        for (const repo of list.repos) {
            const full = `${repo.owner}/${repo.name}`.toLowerCase();
            const visit = visits[full];
            const bonus = frecency(visit);
            if (!tokens.length) {
                results.push({ repo, score: bonus, hits: [], visit });
                continue;
            }
            const lower = repo.name.toLowerCase();
            const starts = wordStarts(repo.name);
            const text = `${repo.description} ${repo.topics.join(' ')}`.toLowerCase();
            let total = 0;
            const hits = new Set();
            let ok = true;
            for (const token of tokens) {
                const m = matchName(token, repo.name, lower, starts);
                const t = matchText(token, text);
                if (!m && !t) { ok = false; break; }
                if (m && m.score >= t) { total += m.score; m.hits.forEach((h) => hits.add(h)); } else total += t;
            }
            if (!ok) continue;
            const score = total / tokens.length + bonus - repo.name.length * 0.5 - (repo.archived ? 150 : 0);
            results.push({ repo, score, hits: [...hits], visit });
        }
        results.sort((a, b) => b.score - a.score ||
            (tokens.length ? 0 : (b.visit ? 1 : 0) - (a.visit ? 1 : 0)) ||
            (tokens.length ? 0 : b.repo.updated - a.repo.updated) ||
            a.repo.name.localeCompare(b.repo.name));
        return results.slice(0, MAX_RESULTS);
    }

    // ------------------------------------------------------------ interface

    const CSS = `
.ghrj-backdrop { position: fixed; inset: 0; z-index: 2147483000; background: rgba(1, 4, 9, 0.45); display: flex; justify-content: center; align-items: flex-start; padding-top: 12vh; }
.ghrj-panel { width: min(640px, calc(100vw - 32px)); max-height: 70vh; display: flex; flex-direction: column; overflow: hidden;
  background: var(--overlay-bgColor, var(--bgColor-default, #fff)); color: var(--fgColor-default, #1f2328);
  border: 1px solid var(--borderColor-default, #d1d9e0); border-radius: 12px; box-shadow: 0 16px 48px rgba(1, 4, 9, 0.3);
  font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif; }
.ghrj-bar { display: flex; align-items: center; gap: 4px; padding: 10px 12px; border-bottom: 1px solid var(--borderColor-muted, #d1d9e0b3); }
.ghrj-scope { color: var(--fgColor-muted, #59636e); white-space: nowrap; }
.ghrj-input { flex: 1; min-width: 0; border: 0; outline: 0; background: transparent; color: inherit; font: inherit; font-size: 16px; padding: 2px 0; }
.ghrj-refresh { border: 0; background: transparent; color: var(--fgColor-muted, #59636e); cursor: pointer; font-size: 16px; line-height: 1; padding: 4px 6px; border-radius: 6px; }
.ghrj-refresh:hover { background: var(--bgColor-neutral-muted, #818b981f); }
.ghrj-refresh[data-busy="true"] { animation: ghrj-spin 1s linear infinite; }
@keyframes ghrj-spin { to { transform: rotate(360deg); } }
.ghrj-list { overflow-y: auto; padding: 6px; margin: 0; list-style: none; }
.ghrj-item { display: block; padding: 6px 10px; border-radius: 6px; color: inherit !important; text-decoration: none !important; }
.ghrj-item[aria-selected="true"] { background: var(--bgColor-accent-muted, #ddf4ff); }
.ghrj-name { font-weight: 600; }
.ghrj-name mark { background: transparent; color: var(--fgColor-accent, #0969da); }
.ghrj-item[data-archived="true"] .ghrj-name { color: var(--fgColor-muted, #59636e); }
.ghrj-desc { color: var(--fgColor-muted, #59636e); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ghrj-note { padding: 14px 16px; color: var(--fgColor-muted, #59636e); }
`;

    let style = null;
    let ui = null;
    let currentOwner = null;

    function el(tag, props = {}, children = []) {
        const node = document.createElement(tag);
        for (const [k, v] of Object.entries(props)) {
            if (k === 'dataset') Object.assign(node.dataset, v);
            else if (k in node && typeof v !== 'string') node[k] = v;
            else node.setAttribute(k, v);
        }
        for (const c of children) node.append(c);
        return node;
    }

    function resolveOrg() {
        const owner = ownerOf();
        if (owner && !isKnownNonOrg(owner)) return owner;
        return currentOwner || GM_getValue(KEY.lastOrg, null);
    }

    function open() {
        if (ui) return;
        // Turbo navigations can drop the style element; managers that return none add it per open.
        if (!style || !style.isConnected) {
            const added = GM_addStyle(CSS);
            style = added instanceof Element ? added : null;
        }
        const org = resolveOrg();
        const input = el('input', { class: 'ghrj-input', type: 'text', placeholder: T.placeholder, autocomplete: 'off', spellcheck: false });
        const refresh = el('button', { class: 'ghrj-refresh', type: 'button', title: T.refresh, 'aria-label': T.refresh }, ['↻']);
        const scope = el('span', { class: 'ghrj-scope' }, [org ? `${org} /` : '']);
        const list = el('ul', { class: 'ghrj-list', role: 'listbox' });
        const panel = el('div', { class: 'ghrj-panel', role: 'dialog', 'aria-modal': 'true' },
            [el('div', { class: 'ghrj-bar' }, [scope, input, refresh]), list]);
        const root = el('div', { class: 'ghrj-backdrop', dataset: { ghRepoJump: 'root', state: 'loading' } }, [panel]);
        ui = { root, input, list, refresh, scope, org, data: null, results: [], selected: 0 };

        root.addEventListener('mousedown', (e) => { if (e.target === root) close(); });
        input.addEventListener('input', () => { ui.selected = 0; render(); });
        input.addEventListener('keydown', onInputKey);
        refresh.addEventListener('click', () => { if (ui.org) load(true); input.focus(); });
        list.addEventListener('mousemove', (e) => {
            const item = e.target.closest('.ghrj-item');
            if (item && +item.dataset.index !== ui.selected) { ui.selected = +item.dataset.index; paintSelection(); }
        });
        list.addEventListener('click', (e) => {
            if (e.target.closest('.ghrj-item') && !e.metaKey && !e.ctrlKey && !e.shiftKey && e.button === 0) close();
        });

        document.body.append(root);
        input.focus();
        if (!org) return note(T.noOrg, 'no-org');
        load(false);
    }

    function close() {
        if (!ui) return;
        ui.root.remove();
        ui = null;
    }

    function load(force) {
        const session = ui;
        const { cached, pending } = loadList(session.org, { force });
        if (cached) { session.data = cached; GM_setValue(KEY.lastOrg, cached.org); render(); }
        else note(T.loading, 'loading');
        session.refresh.dataset.busy = String(Boolean(pending));
        if (!pending) return;
        pending.then((list) => {
            GM_setValue(KEY.lastOrg, list.org);
            if (ui !== session || list === session.data) return;
            session.data = list;
            session.scope.textContent = `${list.org} /`;
            render();
        }).catch((error) => {
            if (error instanceof NotAnOrg) {
                markNonOrg(session.org);
                const fallback = GM_getValue(KEY.lastOrg, null);
                if (ui === session && fallback && fallback.toLowerCase() !== session.org.toLowerCase()) {
                    session.org = fallback;
                    session.scope.textContent = `${fallback} /`;
                    return load(false);
                }
                if (ui === session && !session.data) note(T.noOrg, 'no-org');
                return;
            }
            if (ui === session && !session.data) note(`${T.failed} (${error.message})`, 'error');
        }).finally(() => {
            if (ui === session && session.org) session.refresh.dataset.busy = String(inflight.has(session.org.toLowerCase()));
        });
    }

    function note(message, state) {
        ui.root.dataset.state = state;
        ui.list.replaceChildren(el('li', { class: 'ghrj-note' }, [message]));
    }

    function render() {
        if (!ui?.data) return;
        ui.results = search(ui.data, ui.input.value.trim(), GM_getValue(KEY.visits, {}));
        ui.root.dataset.state = 'ready';
        ui.root.dataset.count = String(ui.data.repos.length);
        if (!ui.results.length) return note(T.empty, 'ready');
        ui.list.replaceChildren(...ui.results.map(({ repo, hits }, index) => {
            const name = el('div', { class: 'ghrj-name' }, highlight(repo.name, hits));
            const children = [name];
            if (repo.description) children.push(el('div', { class: 'ghrj-desc' }, [repo.description]));
            return el('li', { role: 'option' }, [el('a', {
                class: 'ghrj-item', href: `/${repo.owner}/${repo.name}`,
                dataset: { index: String(index), repo: `${repo.owner}/${repo.name}`, archived: String(repo.archived) },
            }, children)]);
        }));
        paintSelection();
    }

    function highlight(name, hits) {
        const set = new Set(hits);
        const parts = [];
        let run = '', marked = false;
        for (let i = 0; i <= name.length; i++) {
            const m = set.has(i);
            if (i === name.length || m !== marked) {
                if (run) parts.push(marked ? el('mark', {}, [run]) : run);
                run = '';
                marked = m;
            }
            if (i < name.length) run += name[i];
        }
        return parts;
    }

    function paintSelection() {
        const items = ui.list.querySelectorAll('.ghrj-item');
        items.forEach((item, i) => item.setAttribute('aria-selected', String(i === ui.selected)));
        items[ui.selected]?.scrollIntoView({ block: 'nearest' });
    }

    function onInputKey(e) {
        const count = ui.results.length;
        const move = (d) => { e.preventDefault(); if (count) { ui.selected = (ui.selected + d + count) % count; paintSelection(); } };
        if (e.key === 'Escape') { e.preventDefault(); close(); }
        else if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) move(1);
        else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) move(-1);
        else if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault();
            const hit = ui.results[ui.selected];
            if (!hit) return;
            const url = `/${hit.repo.owner}/${hit.repo.name}`;
            if (e.metaKey || e.ctrlKey) { window.open(url, '_blank', 'noopener'); return; }
            close();
            location.assign(url);
        }
        e.stopPropagation();
    }

    // ------------------------------------------------------------ hotkey

    function editable(node) {
        for (let n = node; n && n !== document; n = n.parentNode || n.host) {
            if (n.nodeType !== 1) continue;
            if (n.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(n.tagName) || n.getAttribute?.('role') === 'textbox') return true;
        }
        return false;
    }

    // GitHub binds j only on the network graph; everywhere else plain j is free.
    function hotkeyAllowed(e) {
        if (e.key !== 'j' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.isComposing || e.repeat) return false;
        if (editable(e.composedPath?.()[0] || e.target) || editable(document.activeElement)) return false;
        if (/^\/[^/]+\/[^/]+\/network(\/|$)/.test(location.pathname)) return false;
        // Pages keep closed details-dialogs in the DOM with aria-modal set; only a visible one counts.
        const modals = document.querySelectorAll('[role="dialog"][aria-modal="true"]:not(.ghrj-panel), dialog[open]');
        if ([...modals].some((m) => m.getClientRects().length > 0)) return false;
        return true;
    }

    window.addEventListener('keydown', (e) => {
        if (ui && !ui.root.isConnected) ui = null; // the page replaced the body
        if (ui || !hotkeyAllowed(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        open();
    }, true);

    trackLocation();
    setInterval(trackLocation, 1000);
})();
