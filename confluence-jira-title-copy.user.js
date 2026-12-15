// ==UserScript==
// @name         Confluence Jira Title Copy
// @name:en      Confluence Jira Title Copy
// @name:ja      Confluence Jira タイトルコピー
// @name:zh-CN   Confluence Jira 复制标题和链接
// @description  Copy a Jira issue or Confluence page as a rich-text link or as Markdown from the page's "…" menu, and the issues selected in a Jira backlog as rich text
// @description:en Copy a Jira issue or Confluence page as a rich-text link or as Markdown from the page's "…" menu, and the issues selected in a Jira backlog as rich text
// @description:ja Jira 課題や Confluence ページの「…」メニューから、リンク付きの書式付きテキストまたは Markdown としてコピーします。Jira バックログで選択した課題もまとめて書式付きでコピーできます。
// @description:zh-CN 在 Jira issue 或 Confluence 页面的「…」菜单里，复制为带链接的富文本或 Markdown；在 Jira backlog 中把所选 issue 批量复制为富文本。
// @namespace    https://github.com/CheerChen
// @version      0.11.0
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
        ja: { rich: '書式付きでコピー', markdown: 'Markdown でコピー', copied: 'コピーしました', notReady: 'タイトルを取得できません', failed: 'コピーできませんでした',
            bulkCopied: (n) => n + ' 件コピーしました',
            partial: (n, m) => n + ' 件中 ' + m + ' 件しか表示されていません。折りたたまれたスプリントを開いてください' },
        zh: { rich: '复制为富文本', markdown: '复制为 Markdown', copied: '已复制', notReady: '还取不到标题', failed: '复制失败',
            bulkCopied: (n) => '已复制 ' + n + ' 条',
            partial: (n, m) => '已选 ' + n + ' 个，页面上只找到 ' + m + ' 个。请展开折叠的 sprint 后重试' },
        en: { rich: 'Copy as rich text', markdown: 'Copy as Markdown', copied: 'Copied', notReady: 'Title not ready', failed: 'Copy failed',
            bulkCopied: (n) => 'Copied ' + n,
            partial: (n, m) => 'Only ' + m + ' of ' + n + ' selected issues are shown. Expand collapsed sprints and try again' },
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

    const markdownText = (value) => value.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
    const markdownUrl = (value) => value.replace(/\(/g, '%28').replace(/\)/g, '%29');
    const escapeHtml = (value) => value.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

    // Rich text links the key (Jira) or the title (Confluence); rich editors
    // paste the link, plain-text fields get "KEY title" or the title alone.
    // Markdown mirrors the rich form and is the way to get the URL as text.
    function format({ key, title, url }, kind) {
        if (kind === 'markdown')
            return { plain: key ? '[' + key + '](' + markdownUrl(url) + ') ' + title : '[' + markdownText(title) + '](' + markdownUrl(url) + ')' };
        const link = '<a href="' + escapeHtml(url) + '">' + escapeHtml(key || title) + '</a>';
        return { plain: key ? key + ' ' + title : title, html: key ? link + ' ' + escapeHtml(title) : link };
    }

    // With `html`, both formats go to the clipboard and the target picks one:
    // rich editors paste links, plain-text fields paste `value`.
    async function writeClipboard(value, html) {
        try {
            if (html) {
                if (!window.ClipboardItem || !navigator.clipboard?.write) throw new Error('Rich clipboard unavailable');
                await navigator.clipboard.write([new ClipboardItem({
                    'text/plain': new Blob([value], { type: 'text/plain' }),
                    'text/html': new Blob([html], { type: 'text/html' }),
                })]);
            } else {
                if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
                await navigator.clipboard.writeText(value);
            }
            return;
        } catch { /* Fall back to the legacy copy path. */ }
        const area = document.createElement('textarea');
        area.value = value;
        area.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
        document.body.append(area);
        const onCopy = (event) => {
            if (!html) return;
            event.clipboardData.setData('text/plain', value);
            event.clipboardData.setData('text/html', html);
            event.preventDefault();
        };
        document.addEventListener('copy', onCopy, true);
        try {
            area.select();
            if (!document.execCommand('copy')) throw new Error('Clipboard permission denied');
        } finally {
            document.removeEventListener('copy', onCopy, true);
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
[data-title-copy-compact]{padding-inline:8px!important}
[data-title-copy-compact] > span:nth-child(2){display:none!important}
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
        for (const kind of ['rich', 'markdown']) {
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
                    const { plain, html } = format(context, kind);
                    await writeClipboard(plain, html);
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

    // ---- backlog bulk actions ----

    // Jira's multi-select toolbar ("N selected | Select all | Edit fields |
    // Change status | Add agent | Watch options | Delete | ×"). Its text buttons
    // become icon-only, their label moved to the tooltip and accessible name,
    // which frees room for one labelled copy button. Nothing is matched by
    // button text, so every UI language behaves the same.
    const BULK_BUTTON = '[data-testid="floating-toolbar.ui.toolbar-button.button"]';
    const CARD_PREFIX = 'software-backlog.card-list.card.content-container.';
    const CARD_CHECKBOX = '[data-testid="software-backlog.card-list.card.card-contents.checkbox"]';
    const CARD_SUMMARY = '[data-testid="software-backlog.card-list.card.card-contents.summary"]';
    const CARD_CONTAINER = '[data-testid="software-backlog.card-list.card.card-contents.card-container"]';
    const SELECTED_BG = /--card-container-background-color:\s*var\(--ds-background-selected[,)]/;
    const COMPACT = 'data-title-copy-compact';
    const BULK = 'data-title-copy-bulk';
    const COPY_ICON = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5"'
        + ' stroke-linejoin="round" aria-hidden="true"><rect x="5.75" y="5.75" width="8.5" height="8.5" rx="1.5"/>'
        + '<path d="M10.25 5.75v-3a1 1 0 0 0-1-1h-6.5a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h3"/></svg>';

    // A button's text without decorations such as the NEW lozenge.
    function buttonLabel(span) {
        const copy = span.cloneNode(true);
        copy.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
        return text(copy);
    }
    // Icon plus text and no accessible name of its own. Select all has one and
    // keeps its text; Clear selection is icon-only already.
    function compactable(button) {
        const [icon, label] = button.children;
        return button.children.length === 2 && !!icon.querySelector('svg') && !label.querySelector('svg')
            && !button.hasAttribute('aria-label') && !!buttonLabel(label);
    }

    // "N selected": the text before the first button.
    function selectedCount(toolbar, first) {
        const range = document.createRange();
        range.setStart(toolbar, 0);
        range.setEndBefore(first);
        return Number(range.toString().match(/\d+/)?.[0] || 0);
    }

    async function copySelected(event) {
        event.preventDefault();
        event.stopPropagation();
        const words = labels();
        const toolbar = event.currentTarget.closest('[role="toolbar"]');
        const seen = new Set();
        const lines = [];
        const links = [];
        // Cmd/Shift-click selects without ticking the checkbox; the card's
        // selected background is set either way.
        for (const card of document.querySelectorAll('[data-testid^="' + CARD_PREFIX + '"]')) {
            const selected = card.querySelector(CARD_CHECKBOX)?.checked
                || SELECTED_BG.test(card.querySelector(CARD_CONTAINER)?.getAttribute('style') || '');
            if (!selected) continue;
            const key = card?.dataset.testid.slice(CARD_PREFIX.length) || '';
            const title = text(card?.querySelector(CARD_SUMMARY));
            if (!/^[A-Z][A-Z0-9]*-\d+$/.test(key) || !title || seen.has(key)) continue;
            seen.add(key);
            const { plain, html } = format({ key, title, url: location.origin + '/browse/' + key }, 'rich');
            lines.push(plain);
            links.push(html);
        }
        // Cards in collapsed sprints are not in the page: never copy part of a selection.
        const count = selectedCount(toolbar, toolbar.querySelector(BULK_BUTTON) || event.currentTarget);
        if (!lines.length) return toast(words.notReady);
        if (count && count !== lines.length) return toast(words.partial(count, lines.length));
        try {
            await writeClipboard(lines.join('\n'), links.join('<br>'));
            toast(words.bulkCopied(lines.length));
        } catch {
            toast(words.failed);
        }
    }

    // Cloned from a native button, so size, colours and hover match.
    function copyButton(template) {
        const wrapper = template.cloneNode(true);
        wrapper.removeAttribute('data-testid');
        wrapper.setAttribute(BULK, '');
        const button = wrapper.querySelector('button');
        for (const name of ['id', 'aria-expanded', 'aria-haspopup', 'aria-label', 'title', COMPACT]) button.removeAttribute(name);
        const [icon, label] = button.children;
        const svg = document.createElement('template');
        svg.innerHTML = COPY_ICON;
        icon.querySelector('svg').replaceWith(svg.content.firstChild);
        label.querySelectorAll('[aria-hidden="true"]').forEach((node) => node.remove());
        let inner = label;
        while (inner.firstElementChild) inner = inner.firstElementChild;
        inner.textContent = labels().rich;
        button.addEventListener('click', copySelected);
        return wrapper;
    }

    function enhance(toolbar) {
        const natives = [...toolbar.querySelectorAll(BULK_BUTTON)].filter((wrapper) => {
            const button = wrapper.querySelector('button');
            return button && (button.hasAttribute(COMPACT) || compactable(button));
        });
        if (!natives.length) return;
        let ours = toolbar.querySelector('[' + BULK + ']');
        ours ??= copyButton(natives[0]);
        for (const wrapper of natives) {
            const button = wrapper.querySelector('button');
            if (button.hasAttribute(COMPACT)) continue;
            const label = buttonLabel(button.children[1]);
            button.setAttribute('aria-label', label);
            button.title = label;
            button.setAttribute(COMPACT, '');
        }
        if (natives[0].previousElementSibling !== ours) natives[0].before(ours);
    }

    // Backlog only: the toolbar that acts on checkbox-selected cards.
    let frame = 0;
    new MutationObserver(() => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
            frame = 0;
            if (!document.querySelector(CARD_CHECKBOX)) return;
            for (const toolbar of document.querySelectorAll('[role="toolbar"]'))
                if (toolbar.querySelector(BULK_BUTTON)) enhance(toolbar);
        });
    }).observe(document.documentElement, { childList: true, subtree: true });
})();
