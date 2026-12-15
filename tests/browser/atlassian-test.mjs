import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";
import { clipboardHtml, clipboardText, clearClipboardForTest, withMacClipboard } from "./clipboard-guard.mjs";

// Real-page regression for confluence-jira-title-copy.user.js: the copy entries
// at the top of the "…" menu on a Jira issue page, the backlog side panel, and
// a Confluence page; and the backlog multi-select toolbar (icon-only native
// buttons plus "copy keys & titles", one line per selected issue). Expected titles come from the REST APIs, not the page.
// Read-only: opens menus and copies; never edits content. Needs an
// authenticated Jira tab and the ScriptCat options page in the space. Output is
// status only, never titles or URLs. Requires macOS (clipboard guard).
//
//   npm run test:atlassian -- <ego-space-id>
const space = Number(process.argv[2]);
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:atlassian -- <ego-space-id>");
if (!process.argv.includes("--clipboard-preserved")) {
  console.log((await withMacClipboard(process.execPath, [fileURLToPath(import.meta.url), String(space), "--clipboard-preserved"])).trim());
} else {
  await main();
}

async function main() {
  const file = "confluence-jira-title-copy.user.js";
  const source = await readFile(resolve(root, file), "utf8");
  const hash = createHash("sha256").update(source).digest("hex");
  // Expected formats, written independently of the script: Markdown links the
  // key (Jira) or the title (Confluence); rich text's plain fallback is
  // "KEY title" or the title, and its HTML links the same part.
  const mdUrl = (url) => url.replace(/\(/g, "%28").replace(/\)/g, "%29");
  const markdown = (key, title, url) => key ? "[" + key + "](" + mdUrl(url) + ") " + title
    : "[" + title.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]") + "](" + mdUrl(url) + ")";
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const richHtml = (key, title, url) => '<a href="' + esc(url) + '">' + esc(key || title) + "</a>" + (key ? " " + esc(title) : "");

  await control("sync", { file });
  const loaded = await egoRun(installed, { space, name: "Confluence Jira 复制标题和链接", version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1], expected: hash });
  if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

  // Open the "…" menu through its trigger, check the entry, click one format,
  // and report what the page showed. Inlined per step: egoRun serializes it alone.
  const useMenu = async ({ space, label, trigger, format, expectLang }) => {
    const page = (await taskSpace(space)).page(label);
    await page.cdp("Page.bringToFront");
    await page.waitForFunction(() => document.hasFocus(), undefined, { timeout: 5000 });
    await page.waitForFunction((t) => !!document.querySelector(t), trigger, { timeout: 30000 });
    await page.waitForTimeout(1000);
    await page.click(trigger, { label: "open the … menu" });
    await page.waitForFunction(() => document.querySelectorAll("[data-title-copy-group] button").length === 2, undefined, { timeout: 8000 });
    const shape = await page.evaluate(() => {
      const group = document.querySelector("[data-title-copy-group]");
      const menu = group.closest('[role="menu"]');
      const firstGroup = menu?.querySelector('[role="group"]');
      const button = group.querySelector("button");
      const bg = getComputedStyle(button).backgroundColor;
      const native = [...(menu?.querySelectorAll("button, a") ?? [])].find((b) => !b.closest("[data-title-copy-group]"));
      return { inMenu: !!menu, first: firstGroup === group, labels: [...group.querySelectorAll("button")].map((b) => b.textContent),
        lang: document.documentElement.lang, tinted: bg !== "rgba(0, 0, 0, 0)" && bg !== (native ? getComputedStyle(native).backgroundColor : ""),
        groups: document.querySelectorAll("[data-title-copy-group]").length, oldToolbar: document.querySelectorAll("[data-title-copy-toolbar]").length };
    });
    await page.click('[data-title-copy-group] button[data-title-copy-format="' + format + '"]', { label: "copy" });
    await page.waitForFunction(() => !document.querySelector("[data-title-copy-group]"), undefined, { timeout: 5000 });
    await page.waitForFunction(() => !!document.querySelector("[data-title-copy-toast]"), undefined, { timeout: 5000 });
    const toast = await page.evaluate(() => document.querySelector("[data-title-copy-toast]").textContent);
    return { ...shape, toast, expectLang };
  };

  const fail = [];
  const copiedAs = async (step, expected, what, expectedHtml) => {
    await clearClipboardForTest();
    const result = await egoRun(useMenu, step);
    const deadline = Date.now() + 5000;
    let actual = await clipboardText();
    while (actual !== expected && Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 100));
      actual = await clipboardText();
    }
    if (actual !== expected) fail.push(what + ": clipboard differs (" + actual.length + " vs " + expected.length + " chars)");
    if (expectedHtml && !(await clipboardHtml()).includes(expectedHtml)) fail.push(what + ": HTML link missing");
    const words = { ja: ["書式付きでコピー", "Markdown でコピー", "コピーしました"],
      zh: ["复制为富文本", "复制为 Markdown", "已复制"], en: ["Copy as rich text", "Copy as Markdown", "Copied"] };
    const lang = words[(result.lang || "en").slice(0, 2)] ? (result.lang || "en").slice(0, 2) : "en";
    if (!result.inMenu || !result.first) fail.push(what + ": entry is not the first group of the … menu");
    if (result.groups !== 1) fail.push(what + ": entry duplicated");
    if (result.oldToolbar) fail.push(what + ": old inline toolbar still mounted");
    if (!result.tinted) fail.push(what + ": entry not visually distinguished");
    if (JSON.stringify(result.labels) !== JSON.stringify(words[lang].slice(0, 2))) fail.push(what + ": labels not in the page language");
    if (result.toast !== words[lang][2]) fail.push(what + ": no copied feedback");
  };

  const JIRA = '[data-testid="issue-meatball-menu.ui.dropdown-trigger.button"]';
  const setup = await egoRun(async ({ space }) => {
    const task = await taskSpace(space);
    const tab = (await task.tabs()).find((t) => /^https:\/\/[^/]+\.atlassian\.net\/(jira|browse|wiki)\b/.test(t.url));
    if (!tab) throw new Error("Keep an authenticated Jira page open in the authorized space");
    const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
    const original = await page.url();
    const origin = new URL(original).origin;
    const get = async (path) => { const r = await page.fetch(path, { headers: { accept: "application/json" } }); if (!r.ok) throw new Error("HTTP " + r.status); return JSON.parse(r.body); };
    const mine = await get("/rest/api/3/search/jql?" + new URLSearchParams({ jql: "assignee = currentUser() ORDER BY updated DESC", fields: "summary,project", maxResults: "1" }));
    const issue = mine.issues[0];
    if (!issue) throw new Error("Need at least one issue assigned to you");
    const board = (await get("/rest/agile/1.0/board?projectKeyOrId=" + issue.fields.project.key)).values[0];
    const wiki = (await get("/wiki/rest/api/search?" + new URLSearchParams({ cql: "type=page order by lastmodified desc", limit: "1" }))).results[0];
    return { label: page.label, original, origin, key: issue.key, summary: issue.fields.summary,
      backlog: board && "/jira/software/" + (board.type === "simple" ? "" : "c/") + "projects/" + issue.fields.project.key + "/boards/" + board.id + "/backlog",
      wiki: wiki && { path: "/wiki" + wiki.url, id: wiki.content.id } };
  }, { space });
  const norm = (s) => s.trim().replace(/\s+/g, " ");
  const skipped = [];

  try {
    // 1. Issue page: both formats.
    await egoRun(async ({ space, label, url }) => { await (await taskSpace(space)).page(label).goto(url); return true; },
      { space, label: setup.label, url: setup.origin + "/browse/" + setup.key });
    const issueUrl = setup.origin + "/browse/" + setup.key;
    await copiedAs({ space, label: setup.label, trigger: JIRA, format: "rich" }, setup.key + " " + norm(setup.summary), "issue page rich text",
      richHtml(setup.key, norm(setup.summary), issueUrl));
    await copiedAs({ space, label: setup.label, trigger: JIRA, format: "markdown" }, markdown(setup.key, norm(setup.summary), issueUrl), "issue page markdown");

    // 2. Backlog side panel: the panel's issue, not the page behind it.
    if (!setup.backlog) skipped.push("backlog: no board");
    else {
      const panel = await egoRun(async ({ space, label, url }) => {
        const page = (await taskSpace(space)).page(label);
        await page.goto(url);
        const SUMMARY = '[data-testid="software-backlog.card-list.card.card-contents.summary"]';
        await page.waitForFunction((s) => document.querySelectorAll(s).length > 0, SUMMARY, { timeout: 30000 });
        await page.waitForTimeout(1000);
        await page.click(SUMMARY + " >> nth=0", { label: "open issue in side panel" });
        await page.waitForFunction(() => new URL(location.href).searchParams.has("selectedIssue"), undefined, { timeout: 15000 });
        const key = new URL(await page.url()).searchParams.get("selectedIssue");
        const r = await page.fetch("/rest/api/3/issue/" + key + "?fields=summary", { headers: { accept: "application/json" } });
        return { key, summary: JSON.parse(r.body).fields.summary };
      }, { space, label: setup.label, url: setup.origin + setup.backlog });
      await copiedAs({ space, label: setup.label, trigger: JIRA, format: "markdown" }, markdown(panel.key, norm(panel.summary), setup.origin + "/browse/" + panel.key), "side panel markdown");
    }

    // 2b. Backlog multi-select: Cmd-click three cards, copy keys and titles.
    if (setup.backlog) {
      await clearClipboardForTest();
      const bulk = await egoRun(async ({ space, label, url }) => {
        const page = (await taskSpace(space)).page(label);
        await page.goto(url);
        await page.cdp("Page.bringToFront");
        await page.waitForFunction(() => document.hasFocus(), undefined, { timeout: 5000 });
        const SUMMARY = '[data-testid="software-backlog.card-list.card.card-contents.summary"]';
        await page.waitForFunction((s) => document.querySelectorAll(s).length >= 3, SUMMARY, { timeout: 30000 });
        await page.waitForTimeout(1000);
        const points = await page.evaluate((s) => [...document.querySelectorAll(s)].slice(0, 3).map((e) => {
          const r = e.getBoundingClientRect();
          return [r.x + Math.min(40, r.width / 2), r.y + r.height / 2];
        }), SUMMARY);
        await page.keyboard.down("Meta");
        for (const point of points) await page.mouse.click(...point, { label: "select card" });
        await page.keyboard.up("Meta");
        await page.waitForSelector("[data-title-copy-bulk]", { timeout: 10000 });
        await page.waitForTimeout(500);
        const shape = await page.evaluate(() => {
          const ours = document.querySelector("[data-title-copy-bulk]");
          const bar = ours.closest('[role="toolbar"]');
          const compact = [...bar.querySelectorAll("[data-title-copy-compact]")];
          const cards = [...document.querySelectorAll('[data-testid^="software-backlog.card-list.card.content-container."]')];
          const selected = cards.filter((c) => /--card-container-background-color:\s*var\(--ds-background-selected/.test(
            c.querySelector('[data-testid$="card-contents.card-container"]')?.getAttribute("style") || ""));
          const wrappers = [...ours.parentElement.children];
          return {
            compact: compact.length,
            iconOnly: compact.every((b) => Math.abs(b.getBoundingClientRect().width - b.getBoundingClientRect().height) < 1
              && getComputedStyle(b.children[1]).display === "none"),
            named: compact.every((b) => b.getAttribute("aria-label") && b.title === b.getAttribute("aria-label") && !/NEW$/.test(b.title)),
            beforeNatives: wrappers.indexOf(ours) < Math.min(...compact.map((b) => wrappers.indexOf(b.closest('[data-testid="floating-toolbar.ui.toolbar-button.button"]')))),
            sameStyle: ours.querySelector("button").className === compact[0]?.className,
            ours: ours.textContent.trim(), lang: document.documentElement.lang, duplicated: document.querySelectorAll("[data-title-copy-bulk]").length,
            keys: selected.map((c) => c.dataset.testid.split(".").pop()),
          };
        });
        await page.click("[data-title-copy-bulk] button", { label: "copy keys and titles" });
        await page.waitForFunction(() => !!document.querySelector("[data-title-copy-toast]"), undefined, { timeout: 5000 });
        const toast = await page.evaluate(() => document.querySelector("[data-title-copy-toast]").textContent);
        const r = await page.fetch("/rest/api/3/search/jql?" + new URLSearchParams({ jql: "key in (" + shape.keys.join(",") + ")", fields: "summary", maxResults: "10" }),
          { headers: { accept: "application/json" } });
        const summaries = Object.fromEntries(JSON.parse(r.body).issues.map((i) => [i.key, i.fields.summary]));
        // Native, harmless: leave no selection behind.
        await page.click('[data-testid="floating-toolbar.ui.toolbar-button.button"] >> nth=-1', { label: "clear selection" });
        return { ...shape, toast, summaries };
      }, { space, label: setup.label, url: setup.origin + setup.backlog });
      const expected = bulk.keys.map((k) => k + " " + norm(bulk.summaries[k] || "")).join("\n");
      const deadline = Date.now() + 5000;
      let actual = await clipboardText();
      while (actual !== expected && Date.now() < deadline) {
        await new Promise((done) => setTimeout(done, 100));
        actual = await clipboardText();
      }
      const words = { ja: ["書式付きでコピー", (n) => n + " 件コピーしました"], zh: ["复制为富文本", (n) => "已复制 " + n + " 条"],
        en: ["Copy as rich text", (n) => "Copied " + n] }[(bulk.lang || "en").slice(0, 2)] || ["Copy as rich text", (n) => "Copied " + n];
      if (bulk.keys.length !== 3) fail.push("backlog bulk: expected 3 selected cards, saw " + bulk.keys.length);
      if (actual !== expected) fail.push("backlog bulk: clipboard differs (" + actual.split("\n").length + " vs " + bulk.keys.length + " lines)");
      // Rich flavour: each key links to its issue, followed by the title.
      const html = await clipboardHtml();
      const linked = bulk.keys.filter((k) => html.includes(richHtml(k, norm(bulk.summaries[k] || ""), setup.origin + "/browse/" + k)));
      if (linked.length !== bulk.keys.length) fail.push("backlog bulk: HTML links " + linked.length + "/" + bulk.keys.length);
      if (!bulk.compact || !bulk.iconOnly || !bulk.named) fail.push("backlog bulk: native buttons not icon-only with their label kept");
      if (!bulk.beforeNatives || !bulk.sameStyle || bulk.duplicated !== 1) fail.push("backlog bulk: copy button misplaced, restyled or duplicated");
      if (bulk.ours !== words[0]) fail.push("backlog bulk: label not in the page language");
      if (bulk.toast !== words[1](bulk.keys.length)) fail.push("backlog bulk: no copied feedback");
    }

    // 3. Confluence page.
    if (!setup.wiki) skipped.push("confluence: no page visible");
    else {
      const page = await egoRun(async ({ space, label, url, id }) => {
        const page = (await taskSpace(space)).page(label);
        await page.goto(url);
        await page.waitForFunction(() => !!document.querySelector("#more-actions-trigger"), undefined, { timeout: 30000 });
        const r = await page.fetch("/wiki/api/v2/pages/" + id, { headers: { accept: "application/json" } });
        const link = await page.evaluate(() => {
          const canonical = document.querySelector('link[rel="canonical"]')?.href;
          const u = new URL(canonical && new URL(canonical).origin === location.origin && /\/wiki\//.test(new URL(canonical).pathname) ? canonical : location.href);
          u.hash = "";
          for (const k of [...u.searchParams.keys()]) if (k !== "pageId") u.searchParams.delete(k);
          return u.href;
        });
        return { title: JSON.parse(r.body).title, link };
      }, { space, label: setup.label, url: setup.origin + setup.wiki.path, id: setup.wiki.id });
      if (!/\/wiki\/spaces\/[^/]+\/pages\/\d+/.test(new URL(page.link).pathname)) fail.push("confluence: page link is not a stable page URL");
      await copiedAs({ space, label: setup.label, trigger: "#more-actions-trigger", format: "rich" }, norm(page.title), "confluence rich text",
        richHtml("", norm(page.title), page.link));
      await copiedAs({ space, label: setup.label, trigger: "#more-actions-trigger", format: "markdown" }, markdown("", norm(page.title), page.link), "confluence markdown");
    }
  } finally {
    await egoRun(async ({ space, label, url }) => { await (await taskSpace(space)).page(label).goto(url); return true; },
      { space, label: setup.label, url: setup.original }).catch(() => {});
  }

  console.log(JSON.stringify({ installed: "verified", issuePage: "checked", sidePanel: setup.backlog ? "checked" : "skipped",
    backlogBulk: setup.backlog ? "checked" : "skipped",
    confluence: setup.wiki ? "checked" : "skipped", skipped, clipboard: "restored by guard", result: fail.length ? "fail" : "pass" }));
  if (fail.length) {
    console.error(fail.join("\n"));
    process.exit(1);
  }
}
