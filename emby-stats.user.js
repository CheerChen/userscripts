// ==UserScript==
// @name         Emby Stats
// @name:en      Emby Stats
// @name:ja      Emby 統計
// @name:zh-CN   Emby 统计
// @namespace    https://github.com/CheerChen
// @version      2.0.1
// @description  Generates statistics for Emby libraries and displays them in charts.
// @description:en Generates statistics for Emby libraries and displays them in charts.
// @description:ja Emby のライブラリの統計を作成し、グラフで表示します。
// @description:zh-CN 为Emby媒体库生成统计信息并用图表展示。
// @author       cheerchen37
// @match        *://*/web/index.html*
// @grant        none
// @icon         https://www.google.com/s2/favicons?domain=emby.media
// @license      MIT
// @homepage     https://github.com/CheerChen/userscripts
// @supportURL   https://github.com/CheerChen/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/emby-stats.user.js
// ==/UserScript==

// No @require libraries: UMD bundles (React, ECharts) register themselves with
// Emby's AMD loader through anonymous define() calls, which corrupts its module
// resolution and leaves the web app on a blank first screen. The dialog and the
// spinner are Emby's own modules and the release heatmap is plain DOM; only the
// word cloud loads wordcloud2.js on demand, with define() shadowed.
(function () {
    'use strict';

    const PALETTE = ['#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7', '#85C1E9'];
    const CLOUD_LIMIT = 200;
    const PAGE_SIZE = 200;

    // --- DOM helpers ---
    function el(tag, props, children) {
        const node = document.createElement(tag);
        for (const [key, value] of Object.entries(props || {})) {
            if (key === 'style') node.style.cssText = value;
            else if (key === 'text') node.textContent = value;
            else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
            else node.setAttribute(key, value);
        }
        for (const child of children || []) if (child) node.appendChild(child);
        return node;
    }

    // --- Emby modules (already shipped with the web app) ---
    function importEmby(path) {
        return window.Emby.importModule(path);
    }

    // --- API ---
    async function fetchLibraryItems(userId, parentId, onProgress) {
        const api = window.ApiClient;
        const base = { IncludeItemTypes: 'Movie', Recursive: true, ParentId: parentId };
        const first = await api.getItems(userId, { ...base, Limit: 0 });
        const total = first.TotalRecordCount || 0;
        const items = [];
        onProgress(0, total);
        while (items.length < total) {
            const page = await api.getItems(userId, {
                ...base,
                StartIndex: items.length,
                Limit: PAGE_SIZE,
                Fields: 'PremiereDate,People,Studios',
            });
            if (!page.Items || page.Items.length === 0) throw new Error('Failed to fetch a page of items.');
            items.push(...page.Items);
            onProgress(items.length, total);
        }
        return items;
    }

    // --- Core logic ---
    function processApiItem(item) {
        if (!item || !item.PremiereDate || !item.Name) return null;
        const cleanName = item.Name.replace(/\.[^/.]+$/, '');
        const actors = (item.People || []).filter(p => p.Type === 'Actor').map(p => p.Name);
        const seriesMatch = cleanName.match(/([a-zA-Z]{2,6})-\d{2,5}/);
        const series = seriesMatch ? seriesMatch[1].toUpperCase() : null;
        return { date: item.PremiereDate, actors, series };
    }

    function analyze(items) {
        const monthly = {}, actors = {}, series = {};
        const parsedItems = items.map(processApiItem).filter(Boolean);
        for (const parsed of parsedItems) {
            const month = parsed.date.substring(0, 7);
            monthly[month] = (monthly[month] || 0) + 1;
            for (const actor of parsed.actors) actors[actor] = (actors[actor] || 0) + 1;
            if (parsed.series) series[parsed.series] = (series[parsed.series] || 0) + 1;
        }
        const byCount = obj => Object.entries(obj).sort(([, a], [, b]) => b - a);
        return {
            monthly, undated: items.length - parsedItems.length,
            actors: byCount(actors), series: byCount(series),
        };
    }

    function getParentIdFromUrl() {
        const match = window.location.hash.match(/parentId=([a-zA-Z0-9]+)/);
        return match ? match[1] : null;
    }

    // --- Charts ---
    // Release dates as a year x month heatmap in the style of a contributions
    // calendar: small rounded squares, four flat colour levels plus an empty colour,
    // no numbers in the cells. One row per year (newest first, empty years kept so
    // gaps show) with the year's total at the end; hover a cell for its count.
    const HEAT_LEVELS = {
        dark: ['#2d333b', '#0e4429', '#006d32', '#26a641', '#39d353'],
        light: ['#ebedf0', '#9be9a8', '#40c463', '#30a14e', '#216e39'],
    };

    function isDarkBackground() {
        let node = document.querySelector('.dialog') || document.body;
        while (node) {
            const match = getComputedStyle(node).backgroundColor.match(/\d+(\.\d+)?/g);
            if (match && (match.length < 4 || Number(match[3]) > 0)) {
                const [r, g, b] = match.map(Number);
                return 0.2126 * r + 0.7152 * g + 0.0722 * b < 128;
            }
            node = node.parentElement;
        }
        return true;
    }

    // Level 1-4 relative to the busiest month, so a single item still shows.
    const heatLevel = (count, max) => (count ? Math.max(1, Math.ceil((4 * count) / max)) : 0);

    function renderHeatmap(container, monthly, undated) {
        container.textContent = '';
        const keys = Object.keys(monthly).sort();
        if (keys.length === 0) {
            container.appendChild(el('p', { text: 'No items with a release date in this library.' }));
            return;
        }
        const colors = HEAT_LEVELS[isDarkBackground() ? 'dark' : 'light'];
        const firstYear = Number(keys[0].slice(0, 4)), lastYear = Number(keys[keys.length - 1].slice(0, 4));
        const maxCell = Math.max(...Object.values(monthly));
        const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
        const longMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
        const monthDate = (year, m) => new Date(Date.UTC(year, m - 1, 1));

        const tooltip = el('div', { class: 'embyStats-tooltip', style: 'display:none' });
        const grid = el('div', { class: 'embyStats-heatmap', role: 'table' });
        grid.appendChild(el('div'));
        for (let m = 1; m <= 12; m++) grid.appendChild(el('div', { class: 'embyStats-hmHead', text: monthName.format(monthDate(2000, m)) }));
        grid.appendChild(el('div'));
        for (let year = lastYear; year >= firstYear; year--) {
            let total = 0;
            grid.appendChild(el('div', { class: 'embyStats-hmYear', text: String(year) }));
            for (let m = 1; m <= 12; m++) {
                const key = `${year}-${String(m).padStart(2, '0')}`;
                const count = monthly[key] || 0;
                total += count;
                const level = heatLevel(count, maxCell);
                grid.appendChild(el('div', {
                    class: 'embyStats-hmCell', style: `background:${colors[level]}`,
                    'data-month': key, 'data-count': String(count), 'data-level': String(level),
                    'data-label': `${count} ${count === 1 ? 'item' : 'items'} · ${longMonth.format(monthDate(year, m))}`,
                }));
            }
            grid.appendChild(el('div', { class: 'embyStats-hmTotal', 'data-year': String(year), 'data-total': String(total), text: total ? String(total) : '' }));
        }

        const legend = el('div', { class: 'embyStats-hmLegend' }, [el('span', { text: 'Less' })]);
        for (const color of colors) legend.appendChild(el('span', { class: 'embyStats-hmSwatch', style: `background:${color}` }));
        legend.appendChild(el('span', { text: 'More' }));

        const wrap = el('div', { class: 'embyStats-hmWrap' }, [grid, legend, tooltip]);
        grid.addEventListener('mousemove', event => {
            const cell = event.target.closest && event.target.closest('.embyStats-hmCell');
            if (!cell) { tooltip.style.display = 'none'; return; }
            const box = wrap.getBoundingClientRect();
            tooltip.textContent = cell.dataset.label;
            tooltip.style.display = 'block';
            tooltip.style.left = `${event.clientX - box.left + 12}px`;
            tooltip.style.top = `${event.clientY - box.top + 12}px`;
        });
        grid.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });
        container.appendChild(wrap);
        if (undated) {
            container.appendChild(el('p', { class: 'fieldDescription', text: `${undated} items without a release date are not counted.` }));
        }
    }

    // Word cloud via wordcloud2.js, loaded on first use. Its UMD wrapper would call
    // define() on Emby's AMD loader, so the source is run with define and module
    // shadowed: it then only sets window.WordCloud and never touches the loader.
    const WORDCLOUD_URL = 'https://cdnjs.cloudflare.com/ajax/libs/wordcloud2.js/1.1.0/wordcloud2.min.js';
    let wordCloudPromise = null;
    function loadWordCloud() {
        if (typeof window.WordCloud === 'function') return Promise.resolve(window.WordCloud);
        if (!wordCloudPromise) {
            wordCloudPromise = fetch(WORDCLOUD_URL)
                .then(response => {
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    return response.text();
                })
                .then(code => {
                    new Function('define', 'module', 'exports', code).call(window, undefined, undefined, undefined);
                    if (typeof window.WordCloud !== 'function' || !window.WordCloud.isSupported) {
                        throw new Error('wordcloud2.js is not supported here');
                    }
                    return window.WordCloud;
                })
                .catch(error => { wordCloudPromise = null; throw error; });
        }
        return wordCloudPromise;
    }

    async function renderCloud(container, entries) {
        container.textContent = '';
        if (entries.length === 0) {
            container.appendChild(el('p', { text: 'Nothing to show.' }));
            return;
        }
        const note = el('p', { class: 'fieldDescription', text: 'Loading word cloud...' });
        container.appendChild(note);
        let WordCloud;
        try {
            WordCloud = await loadWordCloud();
        } catch (error) {
            if (!container.contains(note)) return;
            container.textContent = '';
            renderTags(container, entries);
            container.appendChild(el('p', {
                class: 'fieldDescription',
                text: `Word cloud unavailable (${error.message}); showing a list instead.`,
            }));
            return;
        }
        if (!container.contains(note)) return; // another tab was opened meanwhile
        container.textContent = '';

        const counts = new Map(entries);
        const tooltip = el('div', { class: 'embyStats-tooltip', style: 'display:none' });
        // A fresh element per run: an unfinished run keeps drawing into its own, detached one.
        const cloud = el('div', { class: 'embyStats-wordcloud', 'data-mode': 'wordcloud', 'data-words': String(entries.length) });
        container.appendChild(el('div', { style: 'position:relative;height:100%;min-height:300px' }, [cloud, tooltip]));

        const MIN_FONT_SIZE = 14, MAX_FONT_SIZE = 60;
        const values = entries.map(([, count]) => count);
        const minCount = Math.min(...values), maxCount = Math.max(...values);
        const weight = count => {
            if (minCount === maxCount) return MIN_FONT_SIZE;
            const scale = Math.sqrt((count - minCount) / (maxCount - minCount));
            return MIN_FONT_SIZE + Math.round(scale * (MAX_FONT_SIZE - MIN_FONT_SIZE));
        };
        // Hover on the drawn spans: wordcloud2's own hover callback only works on canvas.
        cloud.addEventListener('mousemove', event => {
            const span = event.target.closest && event.target.closest('span');
            if (!span || !cloud.contains(span)) { tooltip.style.display = 'none'; return; }
            const box = cloud.parentElement.getBoundingClientRect();
            tooltip.textContent = `${span.textContent}: ${counts.get(span.textContent)} items`;
            tooltip.style.display = 'block';
            tooltip.style.left = `${event.clientX - box.left + 12}px`;
            tooltip.style.top = `${event.clientY - box.top + 12}px`;
        });
        cloud.addEventListener('mouseleave', () => { tooltip.style.display = 'none'; });

        WordCloud(cloud, {
            list: entries.map(([name, count]) => [name, weight(count)]),
            gridSize: 8,
            weightFactor: size => size,
            fontFamily: getComputedStyle(document.body).fontFamily || 'sans-serif',
            color: () => PALETTE[Math.floor(Math.random() * PALETTE.length)],
            backgroundColor: 'transparent',
            rotateRatio: 0.3,
        });
    }

    // Fallback when wordcloud2.js cannot be loaded: a weighted tag list.
    function renderTags(container, entries) {
        const shown = entries.slice(0, CLOUD_LIMIT);
        const values = shown.map(([, c]) => c);
        const min = Math.min(...values), max = Math.max(...values);
        const size = c => (min === max ? 18 : 13 + Math.round(Math.sqrt((c - min) / (max - min)) * 35));
        const cloud = el('div', { class: 'embyStats-cloud', 'data-mode': 'tags' });
        shown.forEach(([name, count], i) => {
            cloud.appendChild(el('span', {
                title: `${name}: ${count} items`,
                style: `font-size:${size(count)}px;color:${PALETTE[i % PALETTE.length]}`,
                text: name,
            }));
        });
        container.appendChild(cloud);
    }

    // --- Dialog ---
    const CSS = `
.embyStats-body{display:flex;flex-direction:column;flex:1;min-height:0;padding:0 1.5em 1.5em}
#emby-stats-dialog:not(.hide){display:flex;flex-direction:column}
.embyStats-tabs{display:flex;gap:.5em;margin:0 0 1em}
.embyStats-tabs button{background:none;border:0;border-bottom:2px solid transparent;color:inherit;font:inherit;padding:.5em 1em;cursor:pointer;opacity:.7}
.embyStats-tabs button.active{border-bottom-color:currentColor;opacity:1}
.embyStats-panel{flex:1;min-height:0;overflow:auto}
#emby-stats-dialog{width:min(1000px,92vw);height:min(80vh,760px)}
.embyStats-tooltip{position:absolute;pointer-events:none;background:rgba(0,0,0,.85);color:#fff;padding:4px 8px;border-radius:3px;font-size:12px;white-space:nowrap}
.embyStats-status{display:flex;align-items:center;justify-content:center;height:100%}
.embyStats-hmWrap{position:relative;width:max-content;margin:.5em auto 0}
.embyStats-heatmap{display:grid;grid-template-columns:auto repeat(12,22px) auto;gap:4px;font-size:12px;align-items:center}
.embyStats-hmHead{text-align:center;opacity:.55;white-space:nowrap;font-size:11px}
.embyStats-hmYear{text-align:right;padding-right:6px;opacity:.55}
.embyStats-hmCell{width:22px;height:22px;border-radius:3px;cursor:default;outline:1px solid rgba(127,127,127,.08);outline-offset:-1px}
.embyStats-hmCell:hover{outline:1px solid currentColor;outline-offset:-1px}
.embyStats-hmTotal{padding-left:8px;opacity:.55;min-width:3em}
.embyStats-hmLegend{display:flex;align-items:center;justify-content:flex-end;gap:4px;font-size:12px;opacity:.7;margin-top:10px}
.embyStats-hmSwatch{width:12px;height:12px;border-radius:2px}
.embyStats-cloud{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:center;gap:.2em .7em;line-height:1.2}
.embyStats-cloud span{cursor:default;white-space:nowrap}
.embyStats-wordcloud{position:absolute;inset:0}
.embyStats-wordcloud span{cursor:default}
`;

    function ensureStyle() {
        if (document.getElementById('emby-stats-style')) return;
        document.head.appendChild(el('style', { id: 'emby-stats-style', text: CSS }));
    }

    async function openStatsDialog() {
        ensureStyle();
        const dialogHelper = await importEmby('./modules/dialoghelper/dialoghelper.js');
        const loading = await importEmby('./modules/loading/loading.js');

        const dlg = dialogHelper.createDialog({ size: 'large', removeOnClose: true, scrollY: false });
        dlg.id = 'emby-stats-dialog';
        dlg.classList.add('formDialog');

        const closeButton = el('button', { type: 'button', class: 'paper-icon-button-light btnCancel', title: 'Close', 'aria-label': 'Close' }, [
            el('i', { class: 'md-icon', text: 'close' }),
        ]);
        closeButton.addEventListener('click', () => dialogHelper.close(dlg));
        const header = el('div', { class: 'formDialogHeader' }, [
            closeButton,
            el('h3', { class: 'formDialogHeaderTitle', text: 'Library Statistics' }),
        ]);
        const body = el('div', { class: 'formDialogContent embyStats-body' });
        dlg.appendChild(header);
        dlg.appendChild(body);

        const status = el('p', { class: 'fieldDescription', text: 'Checking library info...' });
        body.appendChild(el('div', { class: 'embyStats-status' }, [status]));
        dialogHelper.open(dlg);

        const parentId = getParentIdFromUrl();
        const userId = window.ApiClient.getCurrentUserId();
        if (!parentId || !userId) {
            status.textContent = 'Error: Not in a library view. Please navigate to a movie library.';
            return;
        }
        loading.show();
        try {
            const items = await fetchLibraryItems(userId, parentId, (current, total) => {
                status.textContent = `Fetching items... ${current} / ${total}`;
            });
            if (dlg.isConnected) showResults(body, analyze(items));
        } catch (error) {
            status.textContent = `Error: ${error && error.message ? error.message : error}`;
        } finally {
            loading.hide();
        }
    }

    function showResults(body, data) {
        const panel = el('div', { class: 'embyStats-panel' });
        const tabs = [
            ['monthly', 'By Release Date', () => renderHeatmap(panel, data.monthly, data.undated)],
            ['actors', 'By Actor', () => renderCloud(panel, data.actors)],
            ['series', 'By Series', () => renderCloud(panel, data.series)],
        ];
        const bar = el('div', { class: 'embyStats-tabs', role: 'tablist' });
        const select = key => {
            for (const button of bar.children) button.classList.toggle('active', button.dataset.tab === key);
            tabs.find(([k]) => k === key)[2]();
        };
        for (const [key, label] of tabs) {
            const button = el('button', { type: 'button', role: 'tab', 'data-tab': key, text: label });
            button.addEventListener('click', () => select(key));
            bar.appendChild(button);
        }
        body.textContent = '';
        body.appendChild(bar);
        body.appendChild(panel);
        select('monthly');
    }

    // --- App initialization ---
    // The entry is a toolbar button in movie libraries only, next to Filter and
    // View settings, built like Emby's own buttons with an Emby Material icon.
    const isMovieLibrary = new Map();

    async function checkMovieLibrary(parentId) {
        if (!isMovieLibrary.has(parentId)) {
            isMovieLibrary.set(parentId, window.ApiClient.getItem(window.ApiClient.getCurrentUserId(), parentId)
                .then(item => item && item.CollectionType === 'movies')
                .catch(() => false));
        }
        return isMovieLibrary.get(parentId);
    }

    function createToolbarButton() {
        // Customized built-in: `is` only takes effect when passed at creation.
        const button = document.createElement('button', { is: 'emby-button' });
        button.setAttribute('is', 'emby-button');
        button.type = 'button';
        button.className = 'itemsViewSettingsContainer-button btnEmbyStats fab fab-mini listTextButton-autohide emby-button emby-button-focusscale';
        button.title = 'Library Stats';
        button.setAttribute('aria-label', 'Library Stats');
        button.appendChild(el('i', { class: 'md-icon button-icon', text: 'bar_chart' }));
        button.addEventListener('click', () => {
            openStatsDialog().catch(error => console.error('[Emby Stats] Failed to open the dialog:', error));
        });
        return button;
    }

    let pending = false;
    async function syncToolbarButton() {
        pending = false;
        const parentId = getParentIdFromUrl();
        // The visible toolbar belongs to the shown page and tab. Hidden pages are marked
        // .hide (4.10.0) or .page-hidden (4.10.3), so visibility is the stable test.
        const toolbar = [...document.querySelectorAll('.itemsViewSettingsContainer')].find(bar => bar.offsetParent);
        if (!parentId || !toolbar || toolbar.querySelector('.btnEmbyStats')) return;
        if (!(await checkMovieLibrary(parentId))) return;
        // The view may have changed while the library type was loading.
        if (getParentIdFromUrl() !== parentId || !toolbar.isConnected || toolbar.querySelector('.btnEmbyStats')) return;
        toolbar.appendChild(createToolbarButton());
    }

    function scheduleSync() {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { syncToolbarButton(); });
    }

    function initApp() {
        // Class changes too: switching pages or tabs can only toggle a hidden class.
        new MutationObserver(scheduleSync).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        window.addEventListener('hashchange', scheduleSync);
        scheduleSync();
    }

    function waitForApiClient() {
        if (window.ApiClient && typeof window.ApiClient.getCurrentUserId === 'function' && window.Emby && window.Emby.importModule) {
            initApp();
        } else {
            setTimeout(waitForApiClient, 500);
        }
    }

    waitForApiClient();
})();
