// ==UserScript==
// @name         PikPak Cleaner
// @name:en      PikPak Cleaner
// @name:ja      PikPak クリーナー
// @name:zh-CN   PikPak 清理助手
// @namespace    https://github.com/CheerChen
// @version      0.5.1
// @description  Explore disk usage by folder, find duplicate folders, videos and bundled ads, and move selected items to the trash.
// @description:en Explore disk usage by folder, find duplicate folders, videos and bundled ads, and move selected items to the trash.
// @description:ja フォルダーごとの使用容量を確認し、重複したフォルダーや動画、同梱の広告ファイルを見つけ、選択した項目をごみ箱に移動します。
// @description:zh-CN 逐层查看整个网盘的空间占用，找出重复文件夹、重复视频和夹带的广告文件，将所选项目移到回收站。
// @author       cheerchen37
// @match        *://mypikpak.com/*
// @match        *://*.mypikpak.com/*
// @match        *://mypikpak.net/*
// @match        *://*.mypikpak.net/*
// @match        *://pikpak.me/*
// @match        *://*.pikpak.me/*
// @grant        unsafeWindow
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_info
// @connect      api-drive.mypikpak.com
// @icon         https://www.google.com/s2/favicons?domain=mypikpak.com
// @license      MIT
// @homepage     https://github.com/CheerChen/userscripts
// @supportURL   https://github.com/CheerChen/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/pikpak-cleaner.user.js
// @downloadURL  https://raw.githubusercontent.com/CheerChen/userscripts/master/pikpak-cleaner.user.js
// ==/UserScript==

(() => {
    'use strict';
    if (window.top !== window.self) return;
    const page = unsafeWindow;
    const zh = navigator.language.startsWith('zh');
    const tr = (cn, en) => zh ? cn : en;
    const API = 'https://api-drive.mypikpak.com/drive/v1';
    const KEY = 'pikpak-cleaner';
    const MiB = 2 ** 20;
    const AD_MAX_BYTES = 100 * MiB; // Bundled ads are small; larger repeats are real duplicates.
    const AD_MIN_FOLDERS = 3;       // The same ad file shows up in unrelated download folders.
    const AD_SURE_FOLDERS = 5;      // ...often enough that the name no longer matters.
    const BATCH = 100;
    const VIDEO_EXT = /\.(mp4|mkv|avi|wmv|mov|m4v|ts|m2ts|mts|flv|webm|rmvb|rm|mpg|mpeg|iso)$/i;
    // Every character followed by a space ("社 區 最 新 情 報"), a domain, or ad vocabulary.
    const AD_NAME = [
        /(?:[\u3400-\u9fff] ){3,}/,
        /(?:^|[^a-z0-9])[a-z0-9]{2,}(?:\s?[a-z0-9])*\s?\.\s?(?:com|net|cc|vip|xyz|top|me|tv|app|club|io)(?:[^a-z]|$)/i,
        /直播|主播|信誉|信譽|地址|二维码|二維碼|扫码|掃碼|欢迎加入|歡迎加入|一对一|一對一|交友|同城|荷官|赌场|賭場|博彩|注册|註冊|免费送|免費送|澳门|澳門|威尼斯人|体育|體育|社区|社區|情报|情報|试看|試看|激情|发财|發財|约炮|約炮/,
    ];

    // ---------- storage ----------
    // trashed: what this script moved to the trash; PikPak's local DB keeps those
    // rows until its own sync, so they are hidden until the DB catches up.
    // adHashes / notAd: learned from what the user trashed as ads or rejected.
    function prefs() {
        const v = GM_getValue(KEY, null) || {};
        return { trashed: Array.isArray(v.trashed) ? v.trashed : [], adHashes: Array.isArray(v.adHashes) ? v.adHashes : [], notAd: Array.isArray(v.notAd) ? v.notAd : [] };
    }
    function savePrefs(update) {
        const next = { ...prefs(), ...update };
        GM_setValue(KEY, next);
        return next;
    }

    // ---------- PikPak local drive mirror ----------
    // PikPak's web app syncs the whole drive into IndexedDB (Dexie, db "pikpak_drive",
    // store "files"). Reading it costs no API request. Refuse when it is missing,
    // half-synced, or shaped differently instead of scanning through the API.
    function account() {
        const storage = page.localStorage;
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (!key?.startsWith('credentials')) continue;
            try { const v = JSON.parse(storage.getItem(key)); if (v?.access_token) return v; } catch { /* Unrelated entry. */ }
        }
        return null;
    }
    function syncState() {
        try {
            const last = Number(page.localStorage.getItem('pp_last_full_sync_timestamp'));
            const progress = JSON.parse(page.localStorage.getItem('pp_full_sync_progress') || 'null');
            return { synced: last > 0 || progress?.done === true, last: last || null };
        } catch { return { synced: false, last: null }; }
    }
    async function readDrive() {
        const user = account();
        if (!user) throw Object.assign(new Error(tr('未登录 PikPak', 'Not signed in to PikPak')), { code: 'auth' });
        if (!syncState().synced) throw Object.assign(new Error(tr('PikPak 还没完成本地同步，请稍后再打开', 'PikPak has not finished its local sync yet')), { code: 'sync' });
        const idb = page.indexedDB;
        // Opening a missing database would create an empty one under PikPak's name.
        const names = (await idb.databases()).map(d => d.name);
        if (!names.includes('pikpak_drive')) throw Object.assign(new Error(tr('找不到 PikPak 本地文件库', 'PikPak local file database not found')), { code: 'schema' });
        const db = await new Promise((resolve, reject) => {
            const q = idb.open('pikpak_drive');
            q.onsuccess = () => resolve(q.result);
            q.onerror = () => reject(q.error);
            q.onblocked = () => reject(new Error('blocked'));
        });
        try {
            if (!db.objectStoreNames.contains('files')) throw Object.assign(new Error(tr('PikPak 本地文件库格式已变化', 'PikPak local database changed shape')), { code: 'schema' });
            const rows = await new Promise((resolve, reject) => {
                const q = db.transaction('files', 'readonly').objectStore('files').getAll();
                q.onsuccess = () => resolve(q.result);
                q.onerror = () => reject(q.error);
            });
            const mine = rows.filter(r => r && r.user_id === user.sub);
            const ok = mine.length > 0 && mine.every(r => typeof r.id === 'string' && typeof r.name === 'string' && typeof r.parent_id === 'string'
                && (r.kind === 'drive#folder' || (r.kind === 'drive#file' && /^\d+$/.test(r.size) && typeof r.hash === 'string')));
            if (!ok) throw Object.assign(new Error(tr('PikPak 本地文件库格式已变化', 'PikPak local database changed shape')), { code: 'schema' });
            return mine;
        } finally { db.close(); }
    }

    // ---------- analysis ----------
    // Only a disguised bare domain or a spaced promotional slogan is strong
    // enough on its own. Ordinary titles and embedded URLs need corroboration.
    function adSignal(name) {
        const normalized = name.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, ' ');
        const stem = normalized.replace(VIDEO_EXT, '').trim();
        const compact = stem.replace(/\s+/g, '');
        const spaced = /(?:[\p{L}\d]\s+){2}[\p{L}\d]/u.test(stem);
        if (VIDEO_EXT.test(normalized) && spaced && (
            /^(?:www\.)?[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|cc|vip|xyz|top|me|tv|app|club|io)$/i.test(compact)
            || /^[\u3400-\u9fff]{2,6}(?:强力|強力|强烈|強烈)推[荐薦]$/.test(compact)
        )) return 2;
        return AD_NAME.some(re => re.test(normalized)) ? 1 : 0;
    }
    function oldest(a, b) {
        return String(a.created_time).localeCompare(String(b.created_time)) || a.id.localeCompare(b.id);
    }

    function folderOrder(a, b) {
        const numbered = name => /\(\s*\d+\s*\)\s*$/.test(name.normalize('NFKC'));
        return Number(numbered(a.name)) - Number(numbered(b.name)) || oldest(a, b);
    }

    // Exclude both ad categories from comparison only. Previews, sizes and
    // trash operations still include every descendant of a selected folder.
    function duplicateFolders(live, videos, adHashes) {
        const children = new Map();
        for (const f of live) {
            if (!children.has(f.parent_id)) children.set(f.parent_id, []);
            children.get(f.parent_id).push(f);
        }
        const signatures = new Map(), candidates = new Map();
        function visit(folder, depth) {
            if (depth > 64) return null;
            const parts = [], files = [], nodes = [folder];
            let valid = true;
            for (const f of children.get(folder.id) || []) {
                if (f.kind === 'drive#folder') {
                    const sub = visit(f, depth + 1);
                    if (!sub) { valid = false; continue; }
                    parts.push(JSON.stringify([f.name, sub.signature]));
                    for (const file of sub.files) files.push(file);
                    for (const node of sub.nodes) nodes.push(node);
                } else {
                    if (!f.hash) valid = false;
                    if (!adHashes.has(f.hash)) parts.push(JSON.stringify([f.name, f.hash, f.size]));
                    files.push(f);
                    nodes.push(f);
                }
            }
            if (!valid) return null;
            const key = JSON.stringify(parts.sort());
            if (!signatures.has(key)) signatures.set(key, signatures.size);
            const signature = signatures.get(key);
            if (files.some(f => videos.has(f.id))) {
                if (!candidates.has(signature)) candidates.set(signature, []);
                candidates.get(signature).push({ ...folder, files, nodes, size: files.reduce((n, f) => n + Number(f.size), 0) });
            }
            return { signature, files, nodes };
        }
        for (const root of children.get('') || []) if (root.kind === 'drive#folder') visit(root, 1);

        // Claim the largest matching trees first so no nested item appears twice.
        const claimed = new Set(), folders = [], removed = new Set();
        const sets = [...candidates.values()].filter(set => set.length > 1)
            .sort((a, b) => b[0].nodes.length - a[0].nodes.length);
        for (const set of sets) {
            const copies = set.filter(f => !claimed.has(f.id)).sort(folderOrder);
            if (copies.length < 2) continue;
            const keep = copies[0];
            for (const folder of copies) for (const f of folder.nodes) {
                claimed.add(f.id);
                if (folder !== keep) removed.add(f.id);
            }
            const bytes = copies.slice(1).reduce((sum, f) => sum + f.size, 0);
            folders.push({ key: 'folder:' + keep.id, name: keep.name, copies, keep: keep.id, bytes });
        }
        return { folders, claimed, removed };
    }

    function driveSnapshot(rows, p) {
        const byId = new Map(rows.map(r => [r.id, r]));
        // The DB caught up once a trashed row is gone or rewritten after we acted.
        const waiting = p.trashed.filter(t => byId.has(t.id) && !(byId.get(t.id).local_sync_timestamp > t.at));
        const hidden = new Set(waiting.map(t => t.id));
        const pending = waiting.filter(t => !t.deleted); // Candidates only; the mirror cannot confirm trash membership.
        // The mirror can retain descendants until the folder trash sync finishes.
        for (const t of waiting) if (t.reason === 'folder') {
            for (const id of t.descendants || []) hidden.add(id);
        }
        const live = rows.filter(r => !hidden.has(r.id) && !r.trashed);
        return { byId, live, pending, waiting };
    }

    // Walk from the root, then roll up totals in reverse. Count every file
    // even when several files share a hash.
    function usageIndex(rows) {
        const root = { id: '', name: tr('全部文件', 'All files'), children: [], bytes: 0, count: 0 };
        const index = new Map([['', root]]);
        const invalid = () => new Error(tr('目录索引不完整，请等待 PikPak 同步后重试。', 'Incomplete folder index. Retry after PikPak syncs.'));
        for (const f of rows) {
            if (index.has(f.id)) throw invalid();
            const folder = f.kind === 'drive#folder';
            index.set(f.id, { id: f.id, name: f.name, parent: f.parent_id, children: folder ? [] : null,
                bytes: folder ? 0 : Number(f.size), count: folder ? 0 : 1 });
        }
        for (const item of index.values()) {
            if (item === root) continue;
            const parent = index.get(item.parent);
            if (!parent?.children) throw invalid();
            parent.children.push(item);
        }
        const order = [root];
        for (const item of order) if (item.children) for (const child of item.children) order.push(child);
        if (order.length !== index.size) throw invalid();
        for (const item of order.reverse()) {
            if (item.children) item.children.sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));
            if (item === root) continue;
            const parent = index.get(item.parent);
            parent.bytes += item.bytes;
            parent.count += item.count;
        }
        return index;
    }

    function analyze(rows, p) {
        const { byId, live, pending, waiting } = driveSnapshot(rows, p);
        const files = live.filter(r => r.kind === 'drive#file');
        const children = new Map();
        for (const f of files) children.set(f.parent_id, (children.get(f.parent_id) || 0) + 1);
        const groups = new Map();
        for (const f of files) if (f.hash) (groups.get(f.hash) || groups.set(f.hash, []).get(f.hash)).push(f);
        const learned = new Set(p.adHashes), notAd = new Set(p.notAd);
        const ads = [], suspects = [], dups = [], videos = new Set(), videoGroups = [];
        for (const [hash, copies] of groups) {
            const size = +copies[0].size;
            const folders = new Set(copies.map(f => f.parent_id)).size;
            const signal = copies.reduce((best, f) => Math.max(best, adSignal(f.name)), 0);
            const small = size <= AD_MAX_BYTES;
            const byCreated = copies.slice().sort(oldest);
            const group = { hash, size, copies: byCreated, name: byCreated[0].name, folders };
            if (!notAd.has(hash) && small && (signal === 2 || learned.has(hash) || (folders >= AD_MIN_FOLDERS && (signal || folders >= AD_SURE_FOLDERS)))) {
                ads.push({ ...group, key: 'ad:' + hash, bytes: size * copies.length });
                continue;
            }
            if (!notAd.has(hash) && small && (folders >= AD_MIN_FOLDERS || signal)) {
                suspects.push({ ...group, key: 'suspect:' + hash, bytes: size * copies.length });
                continue;
            }
            if (copies.length < 2 || !copies.some(f => VIDEO_EXT.test(f.name) || /^video\//.test(f.mime_type || ''))) continue;
            videoGroups.push(group);
            for (const f of copies) videos.add(f.id);
        }
        const adHashes = new Set([...ads, ...suspects].map(g => g.hash));
        const { folders, claimed, removed } = duplicateFolders(live, videos, adHashes);
        for (const group of videoGroups) {
            const copies = group.copies.filter(f => !claimed.has(f.id));
            if (copies.length < 2) continue;
            // Prefer the copy with the most companion files.
            let keep = copies[0];
            for (const f of copies) if (children.get(f.parent_id) > children.get(keep.parent_id)) keep = f;
            dups.push({ ...group, copies, name: copies[0].name, key: 'dup:' + group.hash, keep: keep.id, bytes: group.size * (copies.length - 1) });
        }
        const bySize = (a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name);
        ads.sort(bySize); suspects.sort(bySize); dups.sort(bySize); folders.sort(bySize);
        const reclaim = [...folders, ...dups].reduce((s, g) => s + g.bytes, 0)
            + ads.flatMap(g => g.copies).reduce((s, f) => s + (removed.has(f.id) ? 0 : +f.size), 0);
        return {
            byId, ads, suspects, dups, folders, reclaim,
            pending, pendingBytes: pending.reduce((s, t) => s + t.size, 0),
            waiting, stale: p.trashed.length !== waiting.length,
        };
    }
    function reconcileTrash(snapshot, members) {
        // Keep waiting rows hidden from duplicate detection until the local mirror
        // catches up, even when PikPak has already emptied the trash.
        snapshot.pending = snapshot.pending.filter(t => members.has(t.id));
        snapshot.pendingBytes = snapshot.pending.reduce((sum, t) => sum + t.size, 0);
    }

    function folderPath(byId, id) {
        const parts = [];
        for (let cur = byId.get(id), n = 0; cur && n < 64; cur = byId.get(cur.parent_id), n++) parts.unshift(cur.name);
        return '/' + parts.join('/');
    }
    function formatBytes(b) {
        if (b >= 2 ** 40) return (b / 2 ** 40).toFixed(2) + ' TB';
        if (b >= 2 ** 30) return (b / 2 ** 30).toFixed(1) + ' GB';
        if (b >= MiB) return (b / MiB).toFixed(b >= 100 * MiB ? 0 : 1) + ' MB';
        if (b < 1024) return b + ' B';
        return Math.round(b / 1024) + ' KB';
    }
    function badgeText(b) {
        if (b >= 2 ** 40) return (b / 2 ** 40).toFixed(1) + 'T';
        if (b >= 10 * 2 ** 30) return Math.round(b / 2 ** 30) + 'G';
        if (b >= 2 ** 30) return (b / 2 ** 30).toFixed(1) + 'G';
        return Math.max(1, Math.round(b / MiB)) + 'M';
    }

    // ---------- API ----------
    function auth() {
        const user = account();
        if (!user) throw new Error(tr('PikPak 登录已失效', 'PikPak authentication is unavailable'));
        let captcha = '';
        const storage = page.localStorage;
        for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (!key?.startsWith('captcha')) continue;
            try { captcha = JSON.parse(storage.getItem(key))?.captcha_token || captcha; } catch { /* Unrelated entry. */ }
        }
        let device = storage.getItem('deviceid') || '';
        if (device.includes('.')) device = device.split('.')[1]?.substring(0, 32) || device;
        return { Authorization: user.token_type + ' ' + user.access_token, 'x-device-id': device, 'x-captcha-token': captcha };
    }
    // Resolves { status, body } for any HTTP status; rejects only on transport failure.
    function call(method, path, body) {
        return new Promise((resolve, reject) => {
            GM_xmlhttpRequest({
                method, url: API + path, timeout: 20000,
                headers: { ...auth(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
                ...(body ? { data: JSON.stringify(body) } : {}),
                onload: res => { let json = null; try { json = JSON.parse(res.responseText); } catch { /* Not JSON. */ } resolve({ status: res.status, body: json }); },
                onerror: () => reject(new Error(tr('网络错误', 'Network error'))),
                ontimeout: () => reject(new Error(tr('请求超时', 'Request timed out'))),
            });
        });
    }
    async function must(method, path, body) {
        const res = await call(method, path, body);
        if (res.status < 200 || res.status >= 300) {
            const code = typeof res.body?.error === 'string' && /^[\w.-]{1,64}$/.test(res.body.error) ? ` (${res.body.error})` : '';
            throw new Error(`HTTP ${res.status}${code}`);
        }
        return res.body || {};
    }
    const pause = ms => new Promise(r => setTimeout(r, ms));
    // One batch at a time with a pause in between; stops at the first failure.
    async function inBatches(ids, path, onDone) {
        for (let i = 0; i < ids.length; i += BATCH) {
            const chunk = ids.slice(i, i + BATCH);
            await must('POST', path, { ids: chunk });
            onDone(chunk);
            if (i + BATCH < ids.length) await pause(800);
        }
    }
    // A successful batch request only enqueues work. Compare IDs, not quota
    // changes or a single file, since unrelated items may already be in trash.
    async function trashMembers(ids) {
        const found = new Set(), tokens = new Set();
        const query = new URLSearchParams({
            thumbnail_size: 'SIZE_MEDIUM', limit: '100', parent_id: '*', with_audit: 'true',
            filters: JSON.stringify({ trashed: { eq: true }, phase: { eq: 'PHASE_TYPE_COMPLETE' } }),
        });
        for (;;) {
            const data = await must('GET', '/files?' + query);
            if (!Array.isArray(data.files) || data.files.some(f => !f.id || !f.trashed)) {
                throw new Error(tr('无法核对回收站列表', 'Cannot verify trash contents'));
            }
            for (const f of data.files) if (ids.has(f.id)) found.add(f.id);
            const token = data.next_page_token;
            if (!token || found.size === ids.size) return found;
            if (tokens.has(token) || tokens.size >= 49) throw new Error(tr('回收站列表不完整', 'Incomplete trash listing'));
            tokens.add(token);
            query.set('page_token', token);
        }
    }


    // ---------- UI helpers ----------
    function node(tag, attrs = {}, text = '') {
        const el = document.createElement(tag);
        for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== false) el.setAttribute(k, v === true ? '' : v);
        if (text) el.textContent = text;
        return el;
    }
    function button(text, action, attrs = {}) {
        const el = node('button', { type: 'button', ...attrs }, text);
        el.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); action(el); });
        return el;
    }


    // ---------- state ----------
    let state = null, error = null, loading = null, panel = null, busy = false, result = null, step = null;
    const groupOn = new Map();  // ad / suspect group key -> checked
    const fileOff = new Map();  // duplicate file id -> remove (overrides the default)
    async function refresh() {
        if (loading) return loading;
        loading = (async () => {
            try {
                const rows = await readDrive();
                const p = prefs();
                const next = analyze(rows, p);
                if (next.stale) savePrefs({ trashed: next.waiting });
                if (next.pending.length && !busy) {
                    const ids = new Set(next.pending.map(t => t.id));
                    reconcileTrash(next, await trashMembers(ids));
                }
                state = next;
                error = null;
            } catch (e) { state = null; error = e; }
            loading = null;
            style.dataset.ppcState = error ? 'error' : state.reclaim || state.pendingBytes ? 'active' : 'idle';
            paintBadge();
            if (panel && step !== 'usage') paintPanel();
        })();
        return loading;
    }
    // Duplicates: every copy except the rule's keeper is preselected for removal.
    function removes(g, f) {
        const requested = copy => fileOff.get(copy.id) ?? (copy.id !== g.keep);
        // A sync may have removed the user's keeper while the panel was open.
        return requested(f) && (f.id !== g.keep || !g.copies.every(requested));
    }
    function on(g) { return groupOn.has(g.key) ? groupOn.get(g.key) : !g.key.startsWith('suspect:'); }
    function selected() {
        const out = { folder: { ids: [], bytes: 0 }, dup: { ids: [], bytes: 0 }, ad: { ids: [], bytes: 0 }, entries: [] };
        const covered = new Set();
        for (const g of state.folders) for (const f of g.copies) if (removes(g, f)) {
            out.folder.ids.push(f.id); out.folder.bytes += f.size;
            const descendants = f.nodes.slice(1).map(node => node.id);
            for (const id of descendants) covered.add(id);
            out.entries.push({ id: f.id, size: f.size, reason: 'folder', descendants });
        }
        const remaining = groups => groups.map(g => {
            const copies = g.copies.filter(f => !covered.has(f.id));
            return { ...g, copies, name: copies[0]?.name, bytes: copies.length * g.size };
        }).filter(g => g.copies.length);
        const ads = remaining(state.ads), suspects = remaining(state.suspects);
        for (const g of state.dups) for (const f of g.copies) if (removes(g, f)) {
            out.dup.ids.push(f.id); out.dup.bytes += +f.size;
            out.entries.push({ id: f.id, size: +f.size, hash: g.hash, reason: 'dup' });
        }
        for (const g of [...ads, ...suspects]) if (on(g)) for (const f of g.copies) {
            out.ad.ids.push(f.id); out.ad.bytes += +f.size;
            out.entries.push({ id: f.id, size: +f.size, hash: g.hash, reason: 'ad' });
        }
        return { ...out, ads, suspects, ids: out.entries.map(e => e.id), bytes: out.folder.bytes + out.dup.bytes + out.ad.bytes };
    }
    function steps(pick) {
        const list = [];
        if (state.folders.length) list.push('folder');
        if (state.dups.length) list.push('dup');
        if (pick.ads.length || pick.suspects.length) list.push('ad');
        list.push('confirm');
        return list;
    }

    // ---------- badge ----------
    const title = tr('PikPak 清理助手', 'PikPak Cleaner');
    let badge = null, badgePosition = null;
    function positionBadge() {
        if (!badge || !badgePosition) return;
        const x = Math.max(8, Math.min(innerWidth - badge.offsetWidth - 8, badgePosition.x));
        const y = Math.max(8, Math.min(innerHeight - badge.offsetHeight - 8, badgePosition.y));
        Object.assign(badge.style, { left: x + 'px', top: y + 'px', right: 'auto', bottom: 'auto' });
        badge.classList.toggle('ppc-left', x + badge.offsetWidth / 2 < innerWidth / 2);
    }
    window.addEventListener('resize', positionBadge);

    function enableDrag(el) {
        let start = null, moved = false;
        el.addEventListener('pointerdown', e => {
            if (!e.isPrimary || e.button !== 0 || start) return;
            const rect = el.getBoundingClientRect();
            start = { id: e.pointerId, x: e.clientX, y: e.clientY, left: rect.left, top: rect.top };
            moved = false;
            el.setPointerCapture(e.pointerId);
        });
        el.addEventListener('pointermove', e => {
            if (start?.id !== e.pointerId) return;
            const dx = e.clientX - start.x, dy = e.clientY - start.y;
            if (!moved && Math.hypot(dx, dy) < 5) return;
            moved = true;
            el.classList.add('ppc-dragging');
            badgePosition = { x: start.left + dx, y: start.top + dy };
            positionBadge();
        });
        el.addEventListener('lostpointercapture', e => {
            if (start?.id !== e.pointerId) return;
            start = null;
            el.classList.remove('ppc-dragging');
        });
        // Suppress the click generated on release, but not keyboard activation.
        el.addEventListener('click', e => {
            if (moved && e.detail) {
                e.preventDefault();
                e.stopImmediatePropagation();
            }
        }, true);
    }
    function paintBadge() {
        const show = !panel && location.pathname.startsWith('/drive') && (error ? error.code !== 'auth' : state && (state.reclaim > 0 || state.pendingBytes > 0));
        if (!show) { badge?.remove(); badge = null; return; }
        if (!badge) {
            badge = button('', () => openPanel(), { class: 'ppc-badge', 'data-ppc-badge': '', 'data-ppc-version': GM_info?.script?.version || '' });
            enableDrag(badge);
        }
        if (!badge.isConnected) document.body.append(badge);
        badge.classList.toggle('ppc-badge-error', !!error);
        badge.classList.toggle('ppc-badge-trash', !error && state.reclaim === 0);
        const bytes = error ? 0 : state.reclaim || state.pendingBytes;
        const preview = node('span', { class: 'ppc-preview' });
        preview.append(node('strong', {}, title));
        badge.replaceChildren(preview, node('span', { class: 'ppc-orb' }, error ? '!' : badgeText(bytes)));
        badge.dataset.ppcBytes = String(bytes);
        const label = error ? error.message : state.reclaim ? tr('可清理 ', 'Reclaimable: ') + formatBytes(state.reclaim) : tr('回收站中待清空 ', 'Waiting in trash: ') + formatBytes(state.pendingBytes);
        preview.append(node('span', {}, label));
        badge.setAttribute('aria-label', title + ' · ' + label);
        positionBadge();
    }

    // ---------- disk usage ----------
    const usageTitle = tr('空间分析', 'Disk usage');
    function installUsageMenu() {
        for (const menu of document.querySelectorAll('.menu-popover > .menu')) {
            if (menu.querySelector('[data-ppc-usage]')) continue;
            const template = menu.querySelector('li:not([data-pah-config])');
            if (!template) continue;
            const item = node('li', { 'data-ppc-usage': '' });
            const link = button(usageTitle, () => {
                const gear = document.querySelector('.header-bar-right .setting-icon');
                if (gear?.getAttribute('aria-describedby') === menu.parentElement.id) gear.click();
                openPanel('usage');
            }, { class: 'pp-link-button' });
            for (const attr of template.attributes) if (attr.name.startsWith('data-v-')) {
                item.setAttribute(attr.name, '');
                link.setAttribute(attr.name, '');
            }
            item.append(link);
            menu.append(item);
        }
    }

    function openDriveFolder(id) {
        const route = id ? '/all/' + encodeURIComponent(id) : '/all';
        const href = '/drive' + route;
        const router = page.document.querySelector('#app')?.__vue_app__?.config?.globalProperties?.$router;
        closePanel();
        if (location.pathname === href) return;
        if (router?.resolve?.(route)?.href === href) {
            void router.push(route);
        } else {
            location.assign(href);
        }
    }
    function openFolderButton(item) {
        const id = item.children ? item.id : item.parent;
        const label = item.children ? tr('打开文件夹', 'Open folder') : tr('打开所在文件夹', 'Open containing folder');
        const action = button('', () => openDriveFolder(id), {
            class: 'ppc-open-folder', title: label, 'aria-label': label + ' · ' + item.name,
        });
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('aria-hidden', 'true');
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', 'M21 14v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l3 3h1M12 15l9-9m-5 0h5v5');
        svg.append(path);
        action.append(svg);
        return action;
    }

    function usageView(dialog, index) {
        const nav = node('nav', { class: 'ppc-path', 'aria-label': tr('当前路径', 'Current path') });
        const totals = node('div', { class: 'ppc-usage-total' });
        const list = node('div', { class: 'ppc-entries', tabindex: '-1' });
        dialog.append(nav, totals, list);
        let current = index.get('');

        function visit(dir, highlight) {
            current = dir;
            const path = [];
            for (let item = dir; item; item = index.get(item.parent)) path.unshift(item);
            nav.replaceChildren();
            for (const item of path) {
                if (item.id) nav.append(node('span', { 'aria-hidden': 'true' }, '›'));
                nav.append(button(item.name, () => visit(item), {
                    title: item.name, disabled: item === dir, 'aria-current': item === dir ? 'page' : undefined,
                }));
            }
            nav.scrollLeft = nav.scrollWidth;
            totals.dataset.ppcDir = dir.id;
            totals.dataset.ppcBytes = String(dir.bytes);
            totals.dataset.ppcCount = String(dir.count);
            const n = dir.count.toLocaleString();
            totals.replaceChildren(node('strong', {}, formatBytes(dir.bytes)),
                node('span', { class: 'ppc-muted' }, tr(`${n} 个文件`, `${n} files`)));
            if (dir.id) totals.append(button(tr('返回上级', 'Up'), up, { class: 'ppc-link', 'data-ppc-up': '' }));
            list.replaceChildren();
            let selected;
            for (const item of dir.children) {
                const percent = dir.bytes ? item.bytes / dir.bytes * 100 : 0;
                const attrs = { class: 'ppc-entry', title: item.name, 'data-ppc-id': item.id, 'data-ppc-bytes': item.bytes };
                const row = item.children ? button('', () => visit(item), attrs) : node('div', { ...attrs, tabindex: '0' });
                const icon = node('span', { class: item.children ? 'ppc-directory' : 'ppc-document', 'aria-hidden': 'true' });
                const bar = node('span', { class: 'ppc-track', 'aria-hidden': 'true' });
                bar.style.setProperty('--share', percent + '%');
                const share = percent > 0 && percent < 0.1 ? '<0.1%' : percent.toFixed(1) + '%';
                row.append(icon, node('span', { class: 'ppc-name' }, item.name), bar,
                    node('span', { class: 'ppc-muted' }, share), node('span', { class: 'ppc-size' }, formatBytes(item.bytes)));
                const line = node('div', { class: 'ppc-usage-row' });
                line.append(row, openFolderButton(item));
                list.append(line);
                if (item.id === highlight) selected = row;
            }
            if (!dir.children.length) list.append(node('p', { class: 'ppc-muted' }, tr('空文件夹', 'Empty folder')));
            list.scrollTop = 0;
            const target = selected || list.querySelector('.ppc-entry') || list;
            target.focus({ preventScroll: true });
            if (selected) selected.scrollIntoView({ block: 'nearest' });
        }
        function up() {
            if (current.id) visit(index.get(current.parent), current.id);
        }
        list.addEventListener('keydown', e => {
            const line = e.target.closest('.ppc-usage-row');
            const row = line?.querySelector('.ppc-entry');
            const moves = { ArrowDown: line?.nextElementSibling, ArrowUp: line?.previousElementSibling,
                Home: list.firstElementChild, End: list.lastElementChild };
            if (e.key === 'ArrowLeft' || e.key === 'Backspace') up();
            else if (e.key === 'ArrowRight') row?.click();
            else if (Object.hasOwn(moves, e.key)) moves[e.key]?.querySelector('.ppc-entry')?.focus();
            else return;
            e.preventDefault();
            e.stopPropagation();
        });
        visit(index.get(''));
    }

    async function loadUsage(dialog, body) {
        try {
            const rows = await readDrive();
            if (!dialog.isConnected) return;
            const index = usageIndex(driveSnapshot(rows, prefs()).live);
            body.remove();
            usageView(dialog, index);
        } catch (e) {
            body.replaceChildren(node('p', { class: 'ppc-error', role: 'alert' }, e.message));
        }
    }

    // ---------- panel ----------
    // Review whole folders before individual files. Skip empty categories.
    function openPanel(mode = null) {
        if (panel) return;
        panel = node('div', { class: 'ppc-overlay', 'data-ppc-panel': '' });
        panel.addEventListener('click', e => { if (e.target === panel && !busy) closePanel(); });
        panel.addEventListener('keydown', e => { if (e.key === 'Escape' && !busy) closePanel(); });
        document.body.append(panel);
        document.body.style.overflow = 'hidden';
        step = mode;
        paintBadge();
        if (step !== 'usage') void refresh();
        paintPanel();
        panel.querySelector('.ppc-close').focus();
    }
    function closePanel() {
        panel?.remove(); panel = null; result = null;
        document.body.style.overflow = '';
        if (step === 'usage') document.querySelector('.header-bar-right .setting-icon')?.focus();
        paintBadge();
    }
    function go(next) { step = next; result = null; paintPanel(); panel.querySelector('.ppc-body').scrollTop = 0; panel.querySelector('[aria-current] button')?.focus(); }
    function paintPanel() {
        // A drive sync must not replay the completion burst or interrupt progress.
        if (result?.screen && panel.querySelector('[data-ppc-screen]')?.dataset.ppcScreen === result.screen) return;
        const focusKey = document.activeElement?.closest?.('[data-ppc-focus]')?.dataset.ppcFocus;
        const open = new Set([...panel.querySelectorAll('details[open]')].map(d => d.dataset.ppcGroup));
        const scroll = panel.querySelector('.ppc-body')?.scrollTop || 0;
        panel.replaceChildren();
        const dialog = node('div', { class: 'ppc-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'ppc-title' });
        const head = node('div', { class: 'ppc-head' });
        head.append(node('h2', { id: 'ppc-title' }, step === 'usage' ? usageTitle : title));
        head.append(button('×', () => { if (!busy) closePanel(); }, { class: 'ppc-close', 'aria-label': tr('关闭', 'Close'), 'data-ppc-close': '', 'data-ppc-focus': 'close' }));
        dialog.append(head);
        const body = node('div', { class: 'ppc-body' });
        panel.append(dialog);
        if (step === 'usage') {
            dialog.append(body);
            body.append(node('p', { class: 'ppc-scan', role: 'status' }, tr('正在分析空间占用…', 'Analyzing disk usage…')));
            void loadUsage(dialog, body);
            return;
        }
        if (error || !state || (loading && !step)) {
            dialog.append(body);
            body.append(error ? node('p', { class: 'ppc-error', role: 'alert' }, error.message) : node('p', { class: 'ppc-scan', role: 'status' }, tr('正在扫描本地文件索引…', 'Scanning local files…')));
            return;
        }
        if (result?.screen) {
            showOutcome(dialog, result);
            return;
        }
        const pick = selected();
        const list = steps(pick);
        if (!list.includes(step)) step = list[0];
        const names = { folder: tr('重复文件夹', 'Duplicate folders'), dup: tr('重复视频', 'Duplicate videos'), ad: tr('广告文件', 'Ad files'), confirm: tr('移到回收站', 'Move to trash') };
        const nav = node('ol', { class: 'ppc-steps' });
        list.forEach((s, i) => {
            const count = s === 'confirm' ? '' : ` · ${pick[s].ids.length}`;
            const item = node('li', { class: s === step ? 'ppc-step-on' : '', 'aria-current': s === step ? 'step' : undefined });
            item.append(button(`${i + 1} ${names[s]}${count}`, () => { if (!busy) go(s); }, { class: 'ppc-step', 'data-ppc-step': s, 'data-ppc-focus': 'step:' + s, disabled: busy }));
            nav.append(item);
        });
        const progress = node('div', { class: 'ppc-progress' });
        progress.style.setProperty('--done', (list.indexOf(step) + 1) / list.length);
        dialog.append(nav, progress, body);

        if (result) body.append(node('p', { class: 'ppc-error', role: 'status', 'data-ppc-result': '' }, result.text));
        if (step === 'folder' || step === 'dup') {
            const folders = step === 'folder';
            body.append(node('p', { class: 'ppc-muted' }, folders
                ? tr('勾选后将整夹移到回收站，每组至少留一份。', 'Selected folders move to trash in full. Keep at least one.')
                : tr('每组至少留一份副本不勾选。', 'Select copies to remove. Keep at least one per group.')));
            for (const g of folders ? state.folders : state.dups) body.append(dupCard(g, open));
        }
        if (step === 'ad') {
            const section = (title, groups, kind) => {
                if (!groups.length) return;
                const wrap = node('section', { class: 'ppc-section', 'data-ppc-section': kind });
                const heading = node('h3', {}, `${title} · ${groups.length}`);
                if (kind === 'suspect') {
                    const all = groups.every(on);
                    heading.append(button(all ? tr('取消全选', 'Deselect all') : tr('全选', 'Select all'), () => {
                        for (const group of groups) groupOn.set(group.key, !all);
                        paintPanel();
                    }, { class: 'ppc-link', disabled: busy, 'data-ppc-focus': 'toggle-suspects' }));
                }
                wrap.append(heading);
                for (const g of groups) wrap.append(adRow(g, open.has(g.key)));
                body.append(wrap);
            };
            section(tr('广告', 'Ads'), pick.ads, 'ad');
            section(tr('疑似广告', 'Possible ads'), pick.suspects, 'suspect');
        }
        if (step === 'confirm') confirmStep(body, pick, open, names);

        const foot = node('div', { class: 'ppc-foot' });
        const total = step === 'confirm' ? pick : pick[step];
        const count = total.ids.length, size = formatBytes(total.bytes);
        foot.append(node('span', { class: 'ppc-total', 'data-ppc-total': count, 'data-ppc-bytes': total.bytes },
            tr(`已选 ${count} 项 · ${size}`, `${count} selected · ${size}`)));
        const at = list.indexOf(step);
        if (at > 0) foot.append(button(tr('上一步', 'Back'), () => go(list[at - 1]), { class: 'ppc-btn', disabled: busy, 'data-ppc-back': '' }));
        if (step !== 'confirm') foot.append(button(tr('下一步', 'Next'), () => go(list[at + 1]), { class: 'ppc-btn ppc-primary', disabled: busy, 'data-ppc-next': '' }));
        else foot.append(button(busy ? tr('处理中…', 'Working…') : tr('移到回收站', 'Move to trash'), () => void trashSelected(),
            { class: 'ppc-btn ppc-primary', disabled: busy || !pick.ids.length, 'data-ppc-trash-selected': '', 'data-ppc-count': pick.ids.length }));
        dialog.append(foot);
        body.scrollTop = scroll;
        if (focusKey) panel.querySelector(`[data-ppc-focus="${CSS.escape(focusKey)}"]`)?.focus();
    }
    function fileInfo(f, row) {
        const path = (f.parent_id ? folderPath(state.byId, f.parent_id) : '') + '/' + f.name;
        const link = node('a', { href: '/drive/all/' + encodeURIComponent(f.files ? f.id : f.parent_id), target: '_blank', rel: 'noopener',
            title: f.files ? tr('打开文件夹', 'Open folder') : tr('打开所在文件夹', 'Open containing folder') }, path);
        const bytes = Number(f.size);
        const size = node('span', { class: 'ppc-size', 'data-ppc-bytes': bytes }, formatBytes(bytes));
        row.append(link, size);
        return row;
    }
    function folderContents(folder, open) {
        const key = 'contents:' + folder.id;
        const details = node('details', { class: 'ppc-group ppc-contents', 'data-ppc-group': key, open: open.has(key) });
        const n = folder.files.length;
        details.append(node('summary', {}, tr(`${n} 个文件`, `${n} files`)));
        const files = node('ul');
        for (const f of folder.files) files.append(fileInfo(f, node('li')));
        details.append(files);
        return details;
    }
    function dupCard(g, open) {
        const card = node('section', { class: 'ppc-card', 'data-ppc-group': g.key });
        const head = node('div', { class: 'ppc-card-head' });
        const count = g.copies.filter(f => removes(g, f)).length;
        head.append(node('span', { class: 'ppc-name', title: g.name }, g.name),
            node('span', { class: 'ppc-count' }, tr(`已选 ${count}/${g.copies.length}`, `${count}/${g.copies.length} selected`)));
        card.append(head);
        const kept = g.copies.filter(f => !removes(g, f));
        for (const f of g.copies) {
            const label = node('label', { class: 'ppc-file' + (removes(g, f) ? '' : ' ppc-kept') });
            const box = node('input', { type: 'checkbox', 'data-ppc-focus': 'file:' + f.id, 'data-ppc-file': f.id });
            box.checked = removes(g, f);
            // Never let every copy of a duplicate go.
            box.disabled = busy || (!box.checked && kept.length === 1);
            box.addEventListener('change', () => { fileOff.set(f.id, box.checked); paintPanel(); });
            label.append(box);
            card.append(fileInfo(f, label));
            if (f.files) card.append(folderContents(f, open));
        }
        return card;
    }
    function adRow(g, expanded) {
        const details = node('details', { class: 'ppc-group', 'data-ppc-group': g.key, open: expanded });
        const summary = node('summary');
        const box = node('input', { type: 'checkbox', 'aria-label': g.name, 'data-ppc-focus': 'box:' + g.key, 'data-ppc-check': g.key });
        box.checked = on(g);
        box.disabled = busy;
        box.addEventListener('click', e => e.stopPropagation());
        box.addEventListener('change', () => { groupOn.set(g.key, box.checked); paintPanel(); });
        summary.append(box, node('span', { class: 'ppc-name', title: g.name }, g.name), node('span', { class: 'ppc-count' }, '×' + g.copies.length), node('span', { class: 'ppc-size' }, formatBytes(g.bytes)));
        summary.append(button(tr('不是广告', 'Not an ad'), () => {
            savePrefs({ notAd: [...new Set([...prefs().notAd, g.hash])] });
            void refresh();
        }, { class: 'ppc-link', disabled: busy, 'data-ppc-not-ad': g.key }));
        details.append(summary);
        const ul = node('ul');
        for (const f of g.copies) ul.append(fileInfo(f, node('li')));
        details.append(ul);
        return details;
    }
    function confirmStep(body, pick, open, names) {
        const sum = node('div', { class: 'ppc-summary', 'data-ppc-summary': '' });
        for (const kind of ['folder', 'dup', 'ad']) {
            const label = names[kind];
            if (!pick[kind].ids.length) continue;
            const key = 'review:' + kind;
            const details = node('details', { class: 'ppc-group', 'data-ppc-group': key, open: open.has(key) });
            const line = node('summary', { class: 'ppc-summary-line' });
            const n = pick[kind].ids.length;
            const count = kind === 'folder' ? tr(`${n} 个文件夹`, `${n} folders`) : tr(`${n} 个文件`, `${n} files`);
            line.append(node('span', {}, label), node('span', {}, count), node('span', { class: 'ppc-size' }, formatBytes(pick[kind].bytes)));
            const files = node('ul');
            if (kind === 'folder') {
                const chosen = new Set(pick.folder.ids);
                for (const g of state.folders) for (const f of g.copies) if (chosen.has(f.id)) {
                    const item = node('li', { class: 'ppc-folder-review' });
                    item.append(fileInfo(f, node('div', { class: 'ppc-folder-path' })), folderContents(f, open));
                    files.append(item);
                }
            } else for (const id of pick[kind].ids) files.append(fileInfo(state.byId.get(id), node('li')));
            details.append(line, files);
            sum.append(details);
        }
        if (pick.ids.length) {
            body.append(sum);
        } else if (!state.pending.length) body.append(node('p', { class: 'ppc-muted', 'data-ppc-empty-state': '' }, tr('没有选中的文件', 'Nothing selected')));
        if (state.pending.length) {
            const pending = node('div', { class: 'ppc-pending' });
            pending.append(node('span', {}, tr(`回收站 · ${state.pending.length} 项`, `Trash · ${state.pending.length} items`)),
                button(tr('撤销', 'Undo'), () => undo(), { class: 'ppc-link', disabled: busy, 'data-ppc-undo': '' }));
            body.append(pending, trashTask());
        }
    }

    function trashTask() {
        const task = node('div', { class: 'ppc-trash', 'data-ppc-trash': '' });
        const copy = node('div');
        copy.append(node('strong', {}, tr('清空回收站', 'Empty trash')),
            node('div', { class: 'ppc-muted' }, tr('清空后才会释放空间，也可以稍后处理。', 'Empty it now or later to free up space.')));
        task.append(copy, button(tr('去清空', 'Open trash'), () => location.assign('/drive/trash'),
            { class: 'ppc-btn', disabled: busy, 'data-ppc-empty': '' }));
        return task;
    }

    function sweepingBroom() {
        const svg = (tag, attrs) => {
            const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
            for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
            return el;
        };
        const path = (d, fill, attrs = {}) => svg('path', { d, fill, ...attrs });
        const scene = svg('svg', { class: 'ppc-cleaning', viewBox: '0 0 200 124', 'aria-hidden': 'true' });
        scene.append(svg('ellipse', { cx: 100, cy: 110, rx: 78, ry: 5, fill: '#83b5ef', opacity: .18 }));
        const dust = svg('g', { class: 'ppc-dust', fill: '#8ba4bd' });
        for (const [cx, cy, r] of [[44, 103, 3], [56, 97, 2], [64, 105, 2.5], [37, 93, 1.7]]) {
            dust.append(svg('circle', { cx, cy, r }));
        }
        const broom = svg('g', { class: 'ppc-broom' });
        broom.append(
            path('M101 75L146 16', 'none', { stroke: '#3564c5', 'stroke-width': 10, 'stroke-linecap': 'round' }),
            path('M113 56L140 21', 'none', { stroke: '#83bafa', 'stroke-width': 3, 'stroke-linecap': 'round' }),
            path('M82 72Q76 90 52 98Q71 115 107 105L115 80Z', '#ffbf45'),
            path('M89 79Q84 94 68 101M99 83Q96 97 84 105M108 85L101 103', 'none',
                { stroke: '#e39228', 'stroke-width': 3, 'stroke-linecap': 'round' }),
            path('M78 76Q87 54 102 62L113 68Q124 75 115 89Z', '#14b593'),
            path('M80 72L116 85', 'none', { stroke: '#087c71', 'stroke-width': 5, 'stroke-linecap': 'round' })
        );
        scene.append(dust, broom);
        for (const [x, y, scale] of [[143, 81, 1], [164, 65, .55], [66, 52, .65]]) {
            const star = svg('g', { transform: `translate(${x} ${y}) scale(${scale})` });
            star.append(path('M0 -12Q1 -1 10 0Q1 1 0 12Q-1 1 -10 0Q-1 -1 0 -12', '#19b795', { class: 'ppc-glint' }));
            scene.append(star);
        }
        return scene;
    }

    function showOutcome(dialog, outcome) {
        const { screen, count, bytes, entries } = outcome;
        const complete = screen === 'clean';
        const body = node('div', { class: 'ppc-outcome', 'data-ppc-screen': screen });
        const hero = node('div', { class: 'ppc-hero', role: 'status', 'data-ppc-result': '' });
        const mark = node('div', { class: 'ppc-mark', 'aria-hidden': 'true' });
        const foot = node('div', { class: 'ppc-foot' });
        if (screen === 'working') {
            const meter = node('progress', { max: count, 'aria-label': outcome.title });
            hero.append(sweepingBroom(), node('h3', {}, outcome.title), meter, node('span', { class: 'ppc-muted', 'data-ppc-status': '' }, tr('正在提交…', 'Submitting…')));
            body.append(hero);
            dialog.append(body);
            return;
        }
        if (complete) {
            for (let i = 0; i < 12; i++) {
                const spark = node('i');
                spark.style.setProperty('--turn', (30 * i) + 'deg');
                mark.append(spark);
            }
            hero.append(mark, node('h3', {}, tr('打扫完成', 'All clean')),
                node('div', { class: 'ppc-space' }, formatBytes(bytes)),
                node('div', { class: 'ppc-muted' }, tr(`${count} 项已移到回收站`, `${count} items moved to trash`)));
            body.append(hero, trashTask());
            foot.append(button(tr('撤销本次清理', 'Undo cleanup'), () => undo(entries), { class: 'ppc-link', 'data-ppc-undo': '' }));
        } else {
            hero.append(node('h3', {}, tr('已提交，等待确认', 'Submitted, awaiting confirmation')),
                node('p', { class: 'ppc-muted' }, outcome.text));
            body.append(hero);
            foot.append(button(tr('重新核对', 'Check again'), () => run(() => verifyBatch(entries, outcome.restoring)), { class: 'ppc-link' }));
        }
        const done = button(complete ? tr('完成', 'Done') : tr('关闭', 'Close'), closePanel, { class: 'ppc-btn ppc-primary', 'data-ppc-done': '' });
        foot.append(done);
        dialog.append(body, foot);
        done.focus();
    }

    function startProgress(count, restoring) {
        result = { screen: 'working', count, title: restoring ? tr('正在还原', 'Restoring') : tr('正在打扫', 'Cleaning up') };
        paintPanel();
    }

    async function verifyBatch(entries, restoring = false) {
        const ids = new Set(entries.map(t => t.id));
        const count = ids.size;
        if (result?.screen !== 'working') startProgress(count, restoring);
        let confirmed = 0;
        const waiting = text => ({ screen: 'waiting', entries, restoring, text });
        try {
            for (const delay of [0, 1200, 2000, 3000, 4500, 6000, 8000, 10000, 12000, 15000, 18000, 20000]) {
                if (delay) await pause(delay);
                const found = await trashMembers(ids);
                confirmed = restoring ? count - found.size : found.size;
                const meter = panel.querySelector('.ppc-hero progress');
                if (meter) meter.value = confirmed;
                const status = panel.querySelector('[data-ppc-status]');
                if (status) status.textContent = tr(`已核对 ${confirmed} / ${count} 项`, `${confirmed} / ${count} confirmed`);
                if (confirmed === count) break;
            }
        } catch (e) { return waiting(e.message); }
        if (confirmed !== count) return waiting(tr(`已核对 ${confirmed} / ${count} 项，PikPak 可能仍在处理。`, `${confirmed} / ${count} confirmed. PikPak may still be processing.`));
        if (restoring) {
            const p = prefs();
            const hashes = new Set(entries.filter(t => t.reason === 'ad').map(t => t.hash));
            savePrefs({ trashed: p.trashed.filter(t => !ids.has(t.id)), adHashes: p.adHashes.filter(h => !hashes.has(h)) });
            // Re-enter the first available step with fresh default selections.
            fileOff.clear();
            groupOn.clear();
            step = null;
            return null;
        }
        return { screen: 'clean', entries, count, bytes: entries.reduce((s, e) => s + e.size, 0) };
    }

    // ---------- actions ----------
    async function run(work) {
        if (busy) return;
        busy = true; result = null; paintPanel();
        try { result = await work(); }
        catch (e) { result = { tone: 'error', text: e.message }; }
        busy = false;
        await refresh();
        if (!result) panel?.querySelector('[aria-current] button')?.focus();
    }
    // Recheck both the selected trees and their keepers against the latest
    // local mirror before submitting any ids. Never expand a stale selection.
    function folderSnapshot(groups) {
        return JSON.stringify(groups.map(g => g.copies.map(folder =>
            folder.nodes.map(f => [f.id, f.parent_id, f.name, f.size, f.hash]))));
    }
    function trashSelected() {
        return run(async () => {
            const pick = selected();
            if (!pick.ids.length) return null;
            if (pick.folder.ids.length) {
                const snapshot = folderSnapshot(state.folders);
                const fresh = analyze(await readDrive(), prefs());
                if (snapshot !== folderSnapshot(fresh.folders) || snapshot !== folderSnapshot(state.folders)) {
                    throw new Error(tr('文件夹内容已变化，请重新核对。', 'Folders changed. Review the selection again.'));
                }
            }
            startProgress(pick.ids.length, false);
            const byId = new Map(pick.entries.map(e => [e.id, e]));
            let failure = null;
            const done = new Set();
            try {
                await inBatches(pick.ids, '/files:batchTrash', chunk => {
                    const at = Date.now();
                    savePrefs({ trashed: [...prefs().trashed, ...chunk.map(id => ({ ...byId.get(id), at }))] });
                    chunk.forEach(id => done.add(id));
                    panel.querySelector('[data-ppc-status]').textContent = tr(`已提交 ${done.size} / ${pick.ids.length} 项`, `${done.size} / ${pick.ids.length} submitted`);
                });
            } catch (e) { failure = e; }
            // Hashes the user trashed as ads count as known ads next time.
            const learnedHashes = pick.entries.filter(e => e.reason === 'ad' && done.has(e.id)).map(e => e.hash);
            if (learnedHashes.length) savePrefs({ adHashes: [...new Set([...prefs().adHashes, ...learnedHashes])] });
            if (failure) return { tone: 'error', text: tr(`已提交 ${done.size}/${pick.ids.length} 项，后续提交失败：${failure.message}`, `Submitted ${done.size} of ${pick.ids.length} before failure: ${failure.message}`) };
            return verifyBatch(pick.entries);
        });
    }
    function undo(entries = state.pending) {
        return run(async () => {
            startProgress(entries.length, true);
            const ids = entries.map(t => t.id);
            await inBatches(ids, '/files:batchUntrash', () => {});
            return verifyBatch(entries, true);
        });
    }


    // ---------- style & boot ----------
    const style = node('style', { id: 'pikpak-cleaner-style' });
    style.textContent = `
        .ppc-badge{position:fixed;right:24px;bottom:24px;z-index:9999;padding:0;border:0;border-radius:50%;background:transparent;font:600 15px/1 system-ui,sans-serif;cursor:grab;touch-action:none;user-select:none}
        .ppc-orb{position:relative;display:grid;place-items:center;width:60px;height:60px;border-radius:50%;background:var(--color-primary,#306eff);color:white;box-shadow:inset 0 0 0 3px #ffffff45,0 5px 16px #15326c36;transition:transform .2s}
        .ppc-preview{position:absolute;right:0;bottom:-6px;display:grid;gap:5px;padding:14px 84px 14px 18px;line-height:19px;text-align:left;white-space:nowrap;background:var(--el-bg-color,#fff);border-radius:36px;box-shadow:0 6px 24px #13254c29;color:var(--color-primary-text,#222);opacity:0;visibility:hidden;transform:scaleX(.76);transform-origin:right;transition:opacity .16s,transform .24s cubic-bezier(.2,.85,.25,1),visibility .24s}
        .ppc-preview span{font-size:13px;font-weight:400;color:var(--color-secondary-text,#666)}
        .ppc-badge.ppc-dragging{cursor:grabbing}
        .ppc-dragging .ppc-preview{transition:none;pointer-events:none}
        .ppc-left .ppc-preview{left:0;right:auto;padding:14px 18px 14px 84px;transform-origin:left}
        .ppc-badge:not(.ppc-dragging):is(:hover,:focus-visible) .ppc-preview{opacity:1;visibility:visible;transform:none}
        .ppc-badge:is(:hover,:focus-visible) .ppc-orb{transform:scale(1.05)}
        .ppc-badge-trash .ppc-orb{background:#737987}.ppc-badge-error .ppc-orb{background:var(--color-error,#ff663b);font-size:22px}
        .ppc-progress{height:3px;background:var(--el-border-color-light,#e3e7eb)}
        .ppc-progress:before,.ppc-scan:before{content:"";display:block;height:3px;background:var(--color-primary,#306eff);transform-origin:left;transform:scaleX(var(--done,1))}
        .ppc-scan{overflow:hidden;text-align:center}.ppc-scan:before{width:35%;margin-bottom:24px;animation:ppc-sweep 1s linear infinite}
        @keyframes ppc-sweep{from{transform:translateX(-100%)}to{transform:translateX(290%)}}
        .ppc-overlay[data-ppc-panel]{animation:ppc-enter .2s ease-out}
        @keyframes ppc-enter{from{opacity:0;transform:translateY(8px)}}
        .ppc-group summary:after{content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.5px 1.5px 0;transform:rotate(-45deg);transition:transform .16s;margin:0 4px}
        .ppc-group[open] summary:after{transform:rotate(45deg)}
        .ppc-file a,.ppc-group li a{flex:1;min-width:0;overflow-wrap:anywhere;white-space:normal}
        .ppc-file:hover,.ppc-group li:hover{background:var(--color-hover,#f2f3f4)}
        .ppc-size{white-space:nowrap}
        @media(prefers-reduced-motion:reduce){.ppc-badge *,.ppc-overlay[data-ppc-panel],.ppc-scan:before,.ppc-group summary:after{transition:none;animation:none}}
        .ppc-overlay{position:fixed;inset:0;z-index:10001;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.6);font:14px/20px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:var(--color-primary-text,#000)}
        .ppc-dialog{display:flex;flex-direction:column;width:760px;max-width:100%;height:min(720px,88vh);border-radius:16px;background:var(--el-bg-color,#fff);box-shadow:0 12px 32px 4px #0000000a,0 8px 20px #00000014;overflow:hidden}
        [data-ppc-usage] > button.pp-link-button{display:flex;align-items:center;justify-content:flex-start;width:100%;height:100%;border:0;padding:0;background:none;cursor:pointer;font:inherit;color:inherit}
        .menu-popover [data-ppc-usage]:hover{background:var(--color-hover,#f2f3f4)}
        .ppc-path{display:flex;gap:10px;align-items:center;overflow-x:auto;padding:6px 24px;color:var(--color-secondary-text,#666)}
        .ppc-path button{border:0;padding:4px 0;flex:none;max-width:70%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:none;font:inherit;color:var(--color-primary,#306eff);cursor:pointer}
        .ppc-path button:disabled{color:inherit;cursor:default}
        .ppc-usage-total{display:flex;align-items:baseline;gap:12px;padding:6px 24px 16px;border-bottom:1px solid var(--el-border-color-light,#e3e7eb)}
        .ppc-usage-total strong{font-size:25px;line-height:32px;font-weight:600;font-variant-numeric:tabular-nums}
        .ppc-usage-total button{margin-left:auto}
        .ppc-entries{overflow:auto;flex:1;min-height:0;padding:6px 12px 14px;overscroll-behavior:contain}
        .ppc-usage-row{display:flex;align-items:center;border-radius:7px}
        .ppc-usage-row:hover,.ppc-usage-row:focus-within{background:var(--color-hover,#f2f3f4)}
        .ppc-open-folder{border:0;padding:0;background:none;cursor:pointer;display:grid;place-items:center;flex:0 0 34px;height:34px;border-radius:6px;color:var(--color-secondary-text,#666)}
        .ppc-open-folder:hover,.ppc-open-folder:focus-visible{color:var(--color-primary,#306eff);background:rgba(48,110,255,.1)}
        .ppc-open-folder svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
        .ppc-entry{flex:1;min-width:0;box-sizing:border-box;display:grid;grid-template-columns:18px minmax(0,1fr) 22% 60px 82px;align-items:center;gap:10px;border:0;border-radius:7px;background:none;color:inherit;font:inherit;font-variant-numeric:tabular-nums;text-align:right;width:100%;padding:11px 12px}
        button.ppc-entry{cursor:pointer}.ppc-entry .ppc-name{text-align:left}
        .ppc-track{height:7px;border-radius:4px;overflow:hidden;background:var(--el-border-color-light,#e6ecf4)}
        .ppc-track:before{content:"";display:block;height:100%;width:var(--share);border-radius:inherit;background:var(--color-primary,#306eff)}
        .ppc-directory{width:18px;height:14px;border-radius:3px;background:#f4b642;clip-path:polygon(0 0,40% 0,55% 18%,100% 18%,100% 100%,0 100%)}
        .ppc-document{width:13px;height:16px;border-radius:2px;background:#98a6bb;clip-path:polygon(0 0,65% 0,100% 30%,100% 100%,0 100%)}
        @media(max-width:560px){.ppc-entry{grid-template-columns:18px minmax(0,1fr) 50px 76px;gap:6px;padding:10px 4px;font-size:13px}.ppc-track{display:none}}
        .ppc-head{display:flex;align-items:center;justify-content:space-between;padding:20px 24px 12px}.ppc-head h2{margin:0;font-size:18px;font-weight:600}
        .ppc-close{border:0;background:transparent;font-size:24px;line-height:1;cursor:pointer;color:var(--color-secondary-text,#666)}
        .ppc-body{flex:1;min-height:0;overflow:auto;padding:0 24px 12px}.ppc-foot{display:flex;justify-content:flex-end;padding:14px 24px;border-top:1px solid var(--el-border-color-light,#e3e7eb)}
        .ppc-section h3{display:flex;align-items:center;gap:8px;margin:16px 0 6px;font-size:13px;font-weight:600;color:var(--color-secondary-text,#666)}
        .ppc-group{border-radius:8px}.ppc-group summary{display:flex;align-items:center;gap:10px;padding:8px;border-radius:8px;cursor:pointer;list-style:none}.ppc-group summary::-webkit-details-marker{display:none}.ppc-group summary:hover{background:var(--color-hover,#f2f3f4)}
        .ppc-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ppc-count{color:var(--color-secondary-text,#666)}.ppc-size{min-width:76px;text-align:right;font-variant-numeric:tabular-nums}
        .ppc-group ul{margin:0 0 8px;padding:0 8px 0 34px;list-style:none}.ppc-group li{display:flex;align-items:center;gap:8px;padding:3px 0;font-size:13px;color:var(--color-secondary-text,#666);overflow-wrap:anywhere}.ppc-group li a{color:inherit;text-decoration:none}.ppc-group li a:hover{color:var(--color-primary,#306eff)}
        .ppc-group li.ppc-folder-review{display:block}
        .ppc-folder-path{display:flex;align-items:center;gap:8px}
        .ppc-contents{font-size:13px;color:var(--color-secondary-text,#666)}
        .ppc-card .ppc-contents{margin-left:22px}.ppc-card .ppc-contents ul{padding-left:0}
        .ppc-contents summary{width:fit-content}
        .ppc-steps{display:flex;flex-wrap:wrap;gap:4px;margin:0;padding:0 24px 12px;list-style:none;border-bottom:1px solid var(--el-border-color-light,#e3e7eb)}.ppc-step{padding:6px 12px;border:0;border-radius:6px;background:none;color:var(--color-secondary-text,#666);font:inherit;cursor:pointer}.ppc-step-on .ppc-step{background:rgba(48,110,255,.1);color:var(--color-primary,#306eff);font-weight:600}
        .ppc-card{margin:12px 0;padding:10px 12px;border:1px solid var(--el-border-color-light,#e3e7eb);border-radius:10px}.ppc-card-head{display:flex;gap:10px;margin-bottom:6px;font-weight:500}
        .ppc-file{display:flex;align-items:center;gap:8px;padding:7px 0;font-size:13px;line-height:18px;cursor:pointer}.ppc-file input{margin-top:2px;flex-shrink:0}.ppc-file a{color:var(--color-primary-text,#000);text-decoration:none;overflow-wrap:anywhere}.ppc-file a:hover{color:var(--color-primary,#306eff)}.ppc-kept a{color:var(--color-secondary-text,#666)}
        .ppc-summary{margin:16px 0 8px}.ppc-summary .ppc-group ul{padding-left:8px}.ppc-summary-line{display:flex;gap:16px;padding:10px 0;border-bottom:1px solid var(--el-border-color-light,#e3e7eb)}.ppc-summary-line span:first-child{flex:1}
        .ppc-foot{align-items:center;gap:10px}.ppc-total{flex:1;color:var(--color-secondary-text,#666)}
        .ppc-pending,.ppc-trash{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 18px}
        .ppc-trash{margin:12px 0;border-radius:12px;background:var(--color-hover,#f3f6fa)}
        .ppc-trash strong{font-weight:600}.ppc-trash .ppc-muted{margin-top:3px;font-size:13px}.ppc-trash button{flex:none}
        .ppc-outcome{min-height:0;flex:1;display:flex;flex-direction:column;padding:0 24px 12px;overflow:auto}
        .ppc-outcome + .ppc-foot .ppc-link{margin-right:auto}.ppc-outcome + .ppc-foot .ppc-primary{min-width:112px;height:38px}
        .ppc-hero{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:30px 0 16px}
        .ppc-hero h3{margin:16px 0 4px;font-size:22px;line-height:30px;font-weight:600}
        .ppc-space{font:650 clamp(36px,6vh,56px)/1.2 system-ui,sans-serif;letter-spacing:-.04em;margin:2px 0 8px;font-variant-numeric:tabular-nums}
        .ppc-mark{position:relative;width:84px;height:84px;border-radius:50%;background:#10ab83;box-shadow:0 0 0 10px #10ab8314,0 10px 26px #10ab8329}
        .ppc-mark:after{content:"";position:absolute;inset:0;background:white;clip-path:polygon(24% 51%,30% 45%,44% 58%,70% 31%,76% 37%,44% 70%)}
        .ppc-mark i{position:absolute;top:50%;left:50%;width:6px;height:13px;border-radius:6px;background:#14bf97;opacity:0}
        .ppc-mark i:nth-child(3n){background:#ffbd3e}.ppc-mark i:nth-child(3n+1){background:#5597ff;height:8px}
        .ppc-hero progress{width:min(260px,80%);height:8px;margin:14px 0;accent-color:#10ab83}
        .ppc-cleaning{display:block;width:220px;max-width:100%;height:auto}
        .ppc-broom{transform-origin:98px 104px}
        .ppc-glint{transform-box:fill-box;transform-origin:center}
        @media(prefers-reduced-motion:no-preference){
            .ppc-broom{animation:ppc-brush 1.45s ease-in-out infinite}
            .ppc-dust{animation:ppc-dust 1.45s ease-out infinite}
            .ppc-glint{animation:ppc-shine 1.45s ease-in-out infinite}
            .ppc-cleaning g:nth-last-child(2) .ppc-glint{animation-delay:.13s}
            .ppc-cleaning g:last-child .ppc-glint{animation-delay:.26s}
            [data-ppc-screen=clean] .ppc-mark{animation:ppc-pop .54s cubic-bezier(.16,.85,.35,1.4) both}
            [data-ppc-screen=clean] .ppc-mark:after{animation:ppc-tick .32s .16s ease-out both}
            .ppc-mark i{animation:ppc-burst .72s .23s ease-out both}
            .ppc-space{animation:ppc-rise .42s .18s ease-out both}
            .ppc-outcome .ppc-trash{animation:ppc-rise .36s .48s ease-out both}
        }
        @keyframes ppc-brush{
            0%,100%{transform:translate(22px,-3px) rotate(6deg)}
            36%{transform:translate(-19px,0) rotate(-4deg)}
            50%{transform:translate(-22px,-3px) rotate(-8deg)}
            74%{transform:translate(4px,-13px) rotate(3deg)}
        }
        @keyframes ppc-dust{
            0%,16%{opacity:1;transform:none}
            47%,84%{opacity:0;transform:translate(-30px,-14px)}
            85%{opacity:0;transform:none}
            100%{opacity:1}
        }
        @keyframes ppc-shine{0%,24%,90%,100%{opacity:0;transform:scale(.2)}48%{opacity:1;transform:scale(1.15)}65%{opacity:1;transform:scale(.9)}}
        @keyframes ppc-pop{from{opacity:0;transform:scale(.35)}to{opacity:1;transform:scale(1)}}
        @keyframes ppc-tick{from{transform:scale(.1) rotate(-30deg);opacity:0}to{transform:none;opacity:1}}
        @keyframes ppc-rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
        @keyframes ppc-burst{0%{transform:rotate(var(--turn)) translateY(-34px) scale(.4);opacity:0}25%{opacity:1}100%{transform:rotate(var(--turn)) translateY(-110px) scale(.25);opacity:0}}
        .ppc-error{color:var(--color-error,#ff663b)}.ppc-muted{color:var(--color-secondary-text,#666)}
        .ppc-btn{height:34px;padding:0 15px;border:1px solid var(--el-border-color,#dcdfe6);border-radius:6px;background:var(--el-bg-color,#fff);color:inherit;font:inherit;cursor:pointer}.ppc-btn:disabled{opacity:.5;cursor:default}
        .ppc-primary{border-color:var(--color-primary,#306eff);background:var(--color-primary,#306eff);color:#fff}
        .ppc-link{border:0;background:none;padding:0 4px;color:var(--color-primary,#306eff);font:inherit;font-size:13px;cursor:pointer}

        .ppc-overlay :focus-visible,.ppc-badge:focus-visible{outline:2px solid var(--color-primary,#306eff);outline-offset:2px}
    `;
    style.dataset.ppcInstalled = GM_info?.script?.version || '';
    document.head.append(style);
    // PikPak teleports the gear menu to the document body and recreates it on navigation.
    const menuObserver = new MutationObserver(records => {
        for (const record of records) for (const el of record.addedNodes) {
            if (el.nodeType !== 1 || el.closest('.ppc-overlay')) continue;
            if (el.closest('.menu-popover') || el.querySelector('.menu-popover')) return installUsageMenu();
        }
    });
    menuObserver.observe(document.body, { childList: true, subtree: true });
    installUsageMenu();
    let timer = null;
    const later = () => { clearTimeout(timer); timer = setTimeout(() => void refresh(), 1500); };
    // PikPak announces finished syncs and local DB writes on window.
    for (const name of ['GLOBAL_FULL_SYNC_DONE', 'DB_CHANGE']) page.addEventListener(name, later);
    // Native trash actions need not write to the local file mirror. Watch
    // completion of PikPak's own requests, not the userscript's GM requests.
    const checkTrash = () => {
        if (!busy && !document.hidden && (state?.pending.length || error)) later();
    };
    document.addEventListener('visibilitychange', checkTrash);
    window.addEventListener('focus', checkTrash);
    let trashTimers = [];
    function afterTrashAction() {
        if (busy || !state?.pending.length) return;
        // Native actions can return before the server has finished the batch.
        trashTimers.forEach(clearTimeout);
        checkTrash();
        trashTimers = [5000, 15000, 45000].map(ms => setTimeout(checkTrash, ms));
    }
    const trashRequests = new PerformanceObserver(list => {
        if (list.getEntries().some(entry =>
            entry.name.startsWith(API + '/files/trash:empty') ||
            entry.name.startsWith(API + '/files:batchDelete') ||
            entry.name.startsWith(API + '/files:batchUntrash'))) afterTrashAction();
    });
    trashRequests.observe({ type: 'resource' });
    // Some builds proxy requests outside the page's performance timeline.
    document.addEventListener('click', event => {
        if (location.pathname === '/drive/trash' && !panel && !badge?.contains(event.target)) afterTrashAction();
    }, true);
    let path = location.pathname;
    setInterval(() => {
        if (location.pathname !== path) {
            path = location.pathname;
            paintBadge();
            checkTrash();
        }
    }, 1000);
    void refresh();
})();
