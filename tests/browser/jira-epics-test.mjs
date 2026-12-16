import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for jira-frequent-epics.user.js. Read-only: opens the
// backlog "+ Epic" dropdown and the issue breadcrumb parent switcher, compares
// their first ten options (Jira shows five) with an independently computed ranking, and closes
// them with Escape without choosing anything. Needs an authenticated Jira tab
// (any page on the site) and the ScriptCat options page in the space.
// Output is counts/status only, never issue keys or titles.
//
//   npm run test:jira-epics -- <ego-space-id>
const space = Number(process.argv[2]);
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:jira-epics -- <ego-space-id>");

const file = "jira-frequent-epics.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await egoRun(installed, {
  space,
  name: "Confluence Jira 常用优先",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

// Each step runs in its own ego process; helpers are inlined per step because
// egoRun serializes only the step function.
const helpers = `
  const PREFIX = "jira-frequent-epics:";
  const MINE = PREFIX + "mine:v2";
  const KEY = /^[A-Z][A-Z0-9_]*-\\d+/;
  const keysOf = (texts) => texts.map((t) => (t.match(KEY) || [""])[0]);
  // Unhooked baseline: XMLHttpRequest bypasses the script's fetch hook.
  const xhr = (page, method, url, body) => page.evaluate(({ method, url, body }) => new Promise((done, fail) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.setRequestHeader("content-type", "application/json");
    x.setRequestHeader("accept", "application/json");
    x.onload = () => x.status === 200 ? done(JSON.parse(x.responseText)) : fail(new Error("HTTP " + x.status));
    x.onerror = () => fail(new Error("network"));
    x.send(body ?? null);
  }), { method, url, body });
  const CANDIDATES = "query q($issueKey: String!, $cloudId: ID!, $searchTerm: String, $excludeDone: Boolean, $first: Int) { jira { parentCandidatesWithInfoForExistingIssue(key: $issueKey, cloudId: $cloudId, searchTerm: $searchTerm, excludeDone: $excludeDone, first: $first) { parentCandidates { edges { node { key } } } } } }";
  const candidates = async (page, cloudId, issueKey, searchTerm, first) => (await xhr(page, "POST", "/rest/gira/1/",
    JSON.stringify({ query: CANDIDATES, variables: { cloudId, issueKey, searchTerm, excludeDone: true, first } })))
    .data.jira.parentCandidatesWithInfoForExistingIssue.parentCandidates.edges.map((e) => e.node.key);
  const expectedTop = (keys, mine, team, exclude) => keys
    .map((key, index) => ({ key, index, mine: mine[key] || 0, team: team[key] || 0 }))
    .sort((a, b) => b.mine - a.mine || b.team - a.team || a.index - b.index)
    .map((x) => x.key).filter((k) => k !== exclude).slice(0, 10);
`;
const step = (body) => new Function("return " + `async (input) => { ${helpers} ${body} }`)();

// 1. Jira tab: reload with an empty cache, check the hook and the warm-up, and
// collect the independent inputs (usage counts, an issue with a parent epic).
const setup = await egoRun(step(`
  const task = await taskSpace(input.space);
  const tab = (await task.tabs()).find((t) => /^https:\\/\\/[^/]+\\.atlassian\\.net\\/(jira|browse)\\b/.test(t.url));
  if (!tab) throw new Error("Keep an authenticated Jira page open in the authorized space");
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  const original = await page.url();
  await page.evaluate((p) => Object.keys(localStorage).filter((k) => k.startsWith(p)).forEach((k) => localStorage.removeItem(k)), PREFIX);
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await page.reload();
  await page.waitForFunction((t) => performance.timeOrigin !== t, timeOrigin, { timeout: 15000 });
  await page.waitForLoadState("load");
  await page.waitForFunction((c) => !!localStorage.getItem(c), MINE, { timeout: 20000 });
  const hooked = await page.evaluate(() => !/\\[native code\\]/.test(window.fetch.toString()));

  // Independent usage counts: same definitions, separate code and transport.
  const count = async (jql) => {
    const counts = {};
    let token, total = 0;
    for (let i = 0; i < 10; i++) {
      const q = new URLSearchParams({ jql, fields: "parent", maxResults: "100" });
      if (token) q.set("nextPageToken", token);
      const r = await xhr(page, "GET", "/rest/api/3/search/jql?" + q);
      for (const issue of r.issues) { const k = issue.fields.parent?.key; if (k) counts[k] = (counts[k] || 0) + 1; total++; }
      token = r.nextPageToken;
      if (!token) break;
    }
    return { counts, total };
  };
  const same = (a, b) => JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
  const own = await count("parent is not EMPTY AND (assignee = currentUser() OR reporter = currentUser()) AND created >= -365d");
  const counts = own.counts, total = own.total;
  const cacheMatches = same(await page.evaluate((c) => JSON.parse(localStorage.getItem(c)).counts, MINE), counts);

  const cloudId = (await xhr(page, "GET", "/_edge/tenant_info")).cloudId;
  const mine = await xhr(page, "GET", "/rest/api/3/search/jql?" + new URLSearchParams({
    jql: "assignee = currentUser() AND parent is not EMPTY AND statusCategory != Done AND issuetype not in subTaskIssueTypes() ORDER BY updated DESC",
    fields: "parent,project", maxResults: "1" }));
  const issue = mine.issues[0];
  if (!issue) throw new Error("Need an open issue of yours that has a parent epic");
  const project = issue.fields.project.key;
  const team = (await count('project = "' + project + '" AND parent is not EMPTY AND created >= -90d')).counts;
  const board = (await xhr(page, "GET", "/rest/agile/1.0/board?projectKeyOrId=" + project)).values[0];
  return { label: page.label, original, hooked, counts, team, project, total, cacheMatches, cloudId,
    issue: issue.key, parent: issue.fields.parent.key,
    backlog: board && "/jira/software/" + (board.type === "simple" ? "" : "c/") + "projects/" + project + "/boards/" + board.id + "/backlog" };
`), { space });
const fail = [];
const skipped = [];
if (!setup.hooked) fail.push("fetch hook not installed in the page world");
if (!setup.cacheMatches) fail.push("cached usage differs from the independent count");
if (!Object.keys(setup.counts).length) fail.push("no usage found; ranking cannot be checked");

// 2. Backlog "+ Epic" on a card without an epic; then the show-all modal's search.
let backlog = { skipped: "no board for the project" };
if (setup.backlog) backlog = await egoRun(step(`
  const page = (await taskSpace(input.space)).page(input.label);
  await page.goto(new URL(input.original).origin + input.backlog);
  const CARD = '[data-testid="software-backlog.card-list.card.card-contents.card-container"]';
  const TAG = '[data-testid="issue-field-parent-switcher.common.ui.epic-tag.tag"]';
  const ADD = '[data-testid="issue-field-parent-switcher.ui.edit.suggested-parents-dropdown.add-parent-button"]';
  await page.waitForFunction((c) => document.querySelectorAll(c).length > 0, CARD, { timeout: 30000 });
  await page.waitForTimeout(1500);
  const key = await page.evaluate(({ CARD, TAG }) => {
    const card = [...document.querySelectorAll(CARD)].find((c) => !c.querySelector(TAG));
    return card?.querySelector('[data-testid="software-backlog.card-list.card.card-contents.key"]')?.textContent ?? null;
  }, { CARD, TAG });
  if (!key) return { skipped: "every backlog card already has an epic" };
  const KEYSEL = '[data-testid="software-backlog.card-list.card.content-container.' + key + '"] [data-testid="software-backlog.card-list.card.card-contents.key"]';
  await page.hover("loc=css:" + KEYSEL, { label: "scroll card into view" });
  // "+ Epic" renders about a second after the pointer enters the epic column.
  const pt = await page.evaluate(({ key, TAG }) => {
    const card = document.querySelector('[data-testid="software-backlog.card-list.card.content-container.' + key + '"]').getBoundingClientRect();
    const tag = document.querySelector(TAG)?.getBoundingClientRect();
    return { x: tag ? tag.x + 30 : card.x + card.width * 0.7, y: card.y + card.height / 2 };
  }, { key, TAG });
  // The hover is occasionally missed; re-enter the row up to three times.
  let shownAdd = false;
  for (let attempt = 0; attempt < 3 && !shownAdd; attempt++) {
    await page.mouse.move(pt.x, 120, { label: "leave the row" });
    await page.waitForTimeout(300);
    await page.mouse.move(pt.x, pt.y, { label: "hover epic column" });
    shownAdd = await page.waitForFunction((a) => !!document.querySelector(a), ADD, { timeout: 5000 }).then(() => true, () => false);
  }
  if (!shownAdd) throw new Error("+ Epic button did not appear on hover");
  await page.click(ADD, { label: "open epic dropdown" });
  await page.waitForFunction(() => document.querySelectorAll('[role=listbox] [role=option]').length > 0, undefined, { timeout: 15000 });
  const read = () => page.evaluate(() => [...document.querySelectorAll('[role=listbox] [role=option]')].map((o) => o.textContent.trim()));
  const shown = keysOf(await read());
  const heading = await page.evaluate(() => document.querySelector('[role=listbox]')?.innerText.split("\\n")[0] ?? "");

  const all = await candidates(page, input.cloudId, key, "", 100);
  const expected = expectedTop(all, input.counts, input.team, null);
  // The dropdown itself is not searchable; search lives in the "show all" modal,
  // whose request the script leaves alone. It must still find an epic outside the top ten.
  const term = all.find((k) => !expected.includes(k)) ?? all[all.length - 1];
  await page.click("text=すべてを表示", { label: "open show-all modal" });
  await page.waitForFunction(() => !!document.querySelector('[role=dialog] input'), undefined, { timeout: 10000 });
  await page.focus('[role=dialog] input');
  await page.keyboard.type(term);
  await page.waitForFunction((t) => { const o = [...document.querySelectorAll('[role=option]')];
    return o.length > 0 && o.every((x) => x.textContent.trim().startsWith(t)); }, term, { timeout: 10000 }).catch(() => {});
  const searched = keysOf(await page.evaluate(() => [...document.querySelectorAll('[role=option]')].map((o) => o.textContent.trim())));
  // Cancel the modal without choosing; nothing is written.
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  const cancel = await page.evaluate(() => {
    const b = [...document.querySelectorAll('[role=dialog] button')].find((x) => x.textContent.trim() === "キャンセル");
    if (b) b.setAttribute("data-jfe-test-cancel", "");
    return !!b;
  });
  if (cancel) await page.click("[data-jfe-test-cancel]", { label: "cancel modal" });
  await page.waitForFunction(() => !document.querySelector('[role=dialog]') && !document.querySelector('[role=listbox]'), undefined, { timeout: 5000 });
  return { shown, expected, heading, total: all.length, searched, term };
`), { space, label: setup.label, original: setup.original, backlog: setup.backlog, cloudId: setup.cloudId, counts: setup.counts, team: setup.team });
if (backlog.skipped) skipped.push("backlog: " + backlog.skipped);
else {
  if (JSON.stringify(backlog.shown) !== JSON.stringify(backlog.expected)) fail.push("backlog top ten differ from the usage ranking");
  if (!/最近|Recent/.test(backlog.heading)) fail.push("backlog heading changed");
  if (JSON.stringify(backlog.searched) !== JSON.stringify([backlog.term])) fail.push("show-all search no longer finds the epic");
}

// 3. Issue breadcrumb parent switcher. Jira leaves the current parent out.
const crumb = await egoRun(step(`
  const page = (await taskSpace(input.space)).page(input.label);
  await page.goto(new URL(input.original).origin + "/browse/" + input.issue);
  const BTN = 'button[aria-label$="を変更"]';
  await page.waitForFunction((b) => document.querySelectorAll(b).length > 0, BTN, { timeout: 30000 });
  await page.waitForTimeout(1500);
  // The first "change" button in the breadcrumb is the parent's.
  await page.click(BTN + " >> nth=0", { label: "open parent switcher" });
  await page.waitForFunction(() => { const m = document.querySelector('[role=menu]');
    return m && m.querySelectorAll('[role=menuitem]').length >= 3; }, undefined, { timeout: 30000 });
  const menu = await page.evaluate(() => { const g = document.querySelector('[role=menu] [role=group]');
    return { heading: g.innerText.split("\\n")[0], items: [...g.querySelectorAll('[role=menuitem]')].map((m) => m.textContent.trim()) }; });
  await page.keyboard.press("Escape");
  const all = await candidates(page, input.cloudId, input.issue, "", 100);
  await page.goto(input.original);
  return { heading: menu.heading, shown: keysOf(menu.items).filter(Boolean), expected: expectedTop(all, input.counts, input.team, input.parent), total: all.length,
    teamCached: await page.evaluate((k) => JSON.parse(localStorage.getItem(k) || 'null')?.counts ?? null, PREFIX + "team:v1:" + input.project) };
`), { space, label: setup.label, original: setup.original, issue: setup.issue, parent: setup.parent, cloudId: setup.cloudId, counts: setup.counts, team: setup.team, project: setup.project });
if (JSON.stringify(crumb.shown) !== JSON.stringify(crumb.expected)) fail.push("breadcrumb top ten differ from the usage ranking");
if (!/最近|Recent/.test(crumb.heading)) fail.push("breadcrumb heading changed");
if (!crumb.teamCached || JSON.stringify(Object.entries(crumb.teamCached).sort()) !== JSON.stringify(Object.entries(setup.team).sort()))
  fail.push("cached project usage differs from the independent count");

const ranked = (r) => r.expected ? r.expected.filter((k) => setup.counts[k]).length : 0;
const teamRanked = (r) => r.expected ? r.expected.filter((k) => !setup.counts[k] && setup.team[k]).length : 0;
console.log(JSON.stringify({
  installed: "verified",
  usage: { issues: setup.total, epics: Object.keys(setup.counts).length, projectEpics: Object.keys(setup.team).length },
  backlog: backlog.skipped ? "skipped" : { candidates: backlog.total, matched: backlog.shown.length, usedInTop: ranked(backlog), teamInTop: teamRanked(backlog), search: backlog.searched.length },
  breadcrumb: { candidates: crumb.total, matched: crumb.shown.length, usedInTop: ranked(crumb), teamInTop: teamRanked(crumb) },
  skipped,
  result: fail.length ? "fail" : "pass",
}));
if (fail.length) {
  console.error(fail.join("\n"));
  process.exit(1);
}
