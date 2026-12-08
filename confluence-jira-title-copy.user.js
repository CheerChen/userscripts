// ==UserScript==
// @name         Confluence Jira Title Copy
// @name:en      Confluence Jira Title Copy
// @name:ja      Confluence Jira タイトルコピー
// @name:zh-CN   Confluence Jira 复制标题和链接
// @description  Copy a Jira issue's or Confluence page's title and link as Markdown, or as a filename, from the page's "…" menu
// @description:en Copy a Jira issue's or Confluence page's title and link as Markdown, or as a filename, from the page's "…" menu
// @description:ja Jira 課題や Confluence ページの「…」メニューから、タイトルとリンクを Markdown 形式で、またはファイル名としてコピーします。
// @description:zh-CN 在 Jira issue 或 Confluence 页面的「…」菜单里，以 Markdown 格式复制标题和链接，或复制为文件名。
// @namespace    https://github.com/CheerChen
// @version      0.10.0
// @author      cheerchen37
// @license     MIT
// @match        *://*.atlassian.net/*
// @grant        none
// @noframes
// @icon         https://www.google.com/s2/favicons?domain=atlassian.net
// @homepage     https://github.com/CheerChen/userscripts
// @supportURL   https://github.com/CheerChen/userscripts/issues
// @updateURL    https://raw.githubusercontent.com/CheerChen/userscripts/master/confluence-jira-title-copy.user.js
// ==/UserScript==

(function () {
    'use strict';

    // The copy actions live at the top of the page's own "…" menu: the Jira
    // issue menu (full page, side panel, and dialog share one trigger) and the
    // Confluence page menu. Nothing is mounted until that menu opens, so page
    // re-renders cannot leave the entry missing or misplaced.
    const TRIGGERS = [
        { kind: 'jira', trigger: '[data-testid="issue-meatball-menu.ui.dropdown-trigger.button"]',
            menu: () => document.querySelector('[data-testid="issue.issue-meatball-menu.content"]') },
        { kind: 'wiki', trigger: '#more-actions-trigger', menu: null }, // Menu has no id: take the one that appears.
    ];
    const JIRA_TITLE = 'h1[data-testid="issue.views.issue-base.foundation.summary.heading"]';
    const WIKI_TITLE = ['[data-testid="title-text"]', '#title-text', '[data-testid="page-title"]',
        '[data-test-id="content-title"]', '#content-header-container h1', '#main-content h1'];
    const GROUP = 'data-title-copy-group';
    const OPEN_WAIT = 3000;

    const LABELS = {
        ja: { markdown: 'タイトルとリンクをコピー', filename: 'ファイル名としてコピー', copied: 'コピーしました', notReady: 'タイトルを取得できません', failed: 'コピーできませんでした' },
        zh: { markdown: '复制标题和链接', filename: '复制为文件名', copied: '已复制', notReady: '还取不到标题', failed: '复制失败' },
        en: { markdown: 'Copy title & link', filename: 'Copy as filename', copied: 'Copied', notReady: 'Title not ready', failed: 'Copy failed' },
    };
    const labels = () => LABELS[(document.documentElement.lang || navigator.language || 'en').slice(0, 2).toLowerCase()] || LABELS.en;

    const text = (node) => node?.textContent.trim().replace(/\s+/g, ' ') || '';
    const visible = (node) => !!node?.isConnected && node.getClientRects().length > 0;

    function issueKey(url) {
        for (const name of ['selectedIssue', 'issueKey', 'modal']) {
            const value = url.searchParams.get(name);
            if (/^[A-Z][A-Z0-9]*-\d+$/i.test(value || '')) return value.toUpperCase();
        }
        return url.pathname.match(/\/browse\/([A-Z][A-Z0-9]*-\d+)/i)?.[1].toUpperCase() || '';
    }

    // Resolved at click time from the menu's own trigger: the side panel's
    // menu copies the panel's issue, not the board behind it.
    function jiraContext(trigger) {
        const key = issueKey(new URL(location.href));
        if (!key) return null;
        let scope = trigger.parentElement;
        while (scope && !scope.querySelector(JIRA_TITLE)) scope = scope.parentElement;
        let title = text(scope?.querySelector(JIRA_TITLE));
        if (!title) {
            title = document.title.replace(/\s*[-|]\s*JIRA\s*$/i, '').trim();
            if (!title.toUpperCase().startsWith('[' + key + ']')) return null;
            title = title.slice(key.length + 2).trim();
        }
        return title ? { title, key, url: location.origin + '/browse/' + key } : null;
    }

    function wikiContext() {
        let title = '';
        for (const selector of WIKI_TITLE) {
            title = text([...document.querySelectorAll(selector)].find((node) => visible(node) && text(node)));
            if (title) break;
        }
        if (!title) title = document.title.replace(/\s*[-|]\s*Confluence\s*$/i, '').split(/\s+[-|]\s+/)[0].trim();
        if (!title) return null;
        let url = new URL(location.href);
        const canonical = document.querySelector('link[rel="canonical"]')?.href;
        if (canonical) {
            try {
                const candidate = new URL(canonical, url.href);
                if (candidate.origin === url.origin && /\/wiki\//.test(candidate.pathname)) url = candidate;
            } catch { /* Keep the current URL. */ }
        }
        url.hash = '';
        for (const name of [...url.searchParams.keys()]) if (name !== 'pageId') url.searchParams.delete(name);
        return { title, key: '', url: url.href };
    }

    function format(context, kind) {
        if (kind === 'filename')
            return (context.key ? context.key + ' ' : '') + context.title.replace(/[\\/:*?"<>|[\]{}#%&+,;=@^\x60~]/g, '-').replace(/\s+/g, ' ').trim();
        return '[' + context.title.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]') + ']('
            + context.url.replace(/\(/g, '%28').replace(/\)/g, '%29') + ')';
    }

    async function writeClipboard(value) {
        try {
            if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
            await navigator.clipboard.writeText(value);
            return;
        } catch { /* Fall back to the legacy copy path. */ }
        const area = document.createElement('textarea');
        area.value = value;
        area.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
        document.body.append(area);
        try {
            area.select();
            if (!document.execCommand('copy')) throw new Error('Clipboard permission denied');
        } finally {
            area.remove();
        }
    }

    // ---- feedback toast ----

    const style = document.createElement('style');
    style.textContent = `
[${GROUP}]{padding:6px 0;margin-bottom:6px;border-bottom:1px solid var(--ds-border,#091e4224)}
[${GROUP}] button{display:flex;align-items:center;width:100%;box-sizing:border-box;border:0;text-align:start;cursor:pointer;
  background:var(--ds-background-selected,#e9f2ff);color:var(--ds-text-selected,#0c66e4)}
[${GROUP}] button + button{margin-top:2px}
[${GROUP}] button:hover{background:var(--ds-background-selected-hovered,#cce0ff)}
[${GROUP}] button:active{background:var(--ds-background-selected-pressed,#85b8ff)}
[${GROUP}] button:focus-visible{outline:2px solid var(--ds-border-focused,#388bff);outline-offset:-2px}
[data-title-copy-toast]{position:fixed;left:24px;bottom:24px;z-index:2147483647;padding:8px 12px;border-radius:4px;
  font:14px/20px var(--ds-font-family-body,system-ui,sans-serif);color:var(--ds-text-inverse,#fff);
  background:var(--ds-background-neutral-bold,#44546f);box-shadow:var(--ds-shadow-overlay,0 4px 8px #091e4240)}`;
    (document.head || document.documentElement).append(style);

    let toastTimer;
    function toast(message) {
        let node = document.querySelector('[data-title-copy-toast]');
        if (!node) {
            node = document.createElement('div');
            node.dataset.titleCopyToast = '';
            node.setAttribute('role', 'status');
            document.body.append(node);
        }
        node.textContent = message;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => node.remove(), 2000);
    }

    // ---- menu entry ----

    function buildGroup(menu, entry, trigger) {
        const sample = menu.querySelector('[role="group"] button, [role="group"] a');
        const metrics = sample ? getComputedStyle(sample) : null;
        const group = document.createElement('div');
        group.setAttribute(GROUP, '');
        group.setAttribute('role', 'group');
        const words = labels();
        for (const kind of ['markdown', 'filename']) {
            const button = document.createElement('button');
            button.type = 'button';
            button.setAttribute('role', 'menuitem');
            button.dataset.titleCopyFormat = kind;
            button.textContent = words[kind];
            if (metrics) {
                button.style.font = metrics.font;
                button.style.padding = metrics.padding;
                button.style.minHeight = metrics.minHeight;
            }
            button.addEventListener('click', async (event) => {
                event.preventDefault();
                event.stopPropagation();
                const context = entry.kind === 'jira' ? jiraContext(trigger) : wikiContext();
                trigger.click(); // Close the menu the way the user would.
                if (!context) return toast(words.notReady);
                try {
                    await writeClipboard(format(context, kind));
                    toast(words.copied);
                } catch {
                    toast(words.failed);
                }
            });
            group.append(button);
        }
        return group;
    }

    function inject(menu, entry, trigger) {
        if (menu.querySelector('[' + GROUP + ']')) return;
        const first = menu.querySelector('[role="group"]');
        if (!first) return;
        first.parentElement.insertBefore(buildGroup(menu, entry, trigger), first);
    }

    // One click listener for the whole page; per open, a short-lived observer
    // waits for the menu and keeps the group in place while it stays open.
    document.addEventListener('click', (event) => {
        if (event.target.closest?.('[' + GROUP + ']')) return;
        const match = TRIGGERS.map((entry) => ({ entry, trigger: event.target.closest?.(entry.trigger) })).find((m) => m.trigger);
        if (!match) return;
        const { entry, trigger } = match;
        const before = new Set(document.querySelectorAll('[role="menu"]'));
        const find = () => entry.menu ? entry.menu()
            : [...document.querySelectorAll('[role="menu"]')].find((menu) => !before.has(menu));
        let menu = null;
        const deadline = Date.now() + OPEN_WAIT;
        const observer = new MutationObserver(() => {
            if (menu && !menu.isConnected) return observer.disconnect(); // Closed.
            menu = menu?.isConnected ? menu : find();
            if (menu) inject(menu, entry, trigger);
            else if (Date.now() > deadline) observer.disconnect();
        });
        observer.observe(document.body, { childList: true, subtree: true });
        setTimeout(() => { if (!menu) observer.disconnect(); }, OPEN_WAIT);
    }, true);
})();
