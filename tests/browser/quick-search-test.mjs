import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for the quick search part of jira-frequent-epics.user.js,
// in Confluence and then Jira (the same tab is moved to Jira and back).
// Read-only: types into the top bar search, never opens a result. Needs an
// authenticated Confluence tab in the space, and sctl paired with ScriptCat.
// Queries are picked from your own history; output is counts/status only,
// never titles, space keys or issue keys.
//
//   npm run test:quick-search -- <ego-space-id>
const space = Number(process.argv[2]);
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:quick-search -- <ego-space-id>");

const file = "jira-frequent-epics.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await installed({
  space,
  name: "Confluence Jira 常用优先",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

const result = await egoRun(async (input) => {
  const SPACES = "jira-frequent-epics:spaces:v1";
  const task = await taskSpace(input.space);
  const tab = (await task.tabs()).find((t) => /^https:\/\/[^/]+\.atlassian\.net\/wiki\//.test(t.url));
  if (!tab) throw new Error("Keep an authenticated Confluence page open in the authorized space");
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  const original = await page.url();

  // Unhooked transport: XMLHttpRequest bypasses the script's fetch hook.
  const xhr = (method, url, body, headers) => page.evaluate(({ method, url, body, headers }) => new Promise((done, fail) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    // One value per header name: the captured request may already carry Content-Type.
    const merged = {};
    for (const [k, v] of Object.entries(headers || {})) merged[k.toLowerCase()] = v;
    for (const [k, v] of Object.entries(merged)) x.setRequestHeader(k, v);
    x.setRequestHeader("accept", "application/json");
    x.onload = () => x.status === 200 ? done(JSON.parse(x.responseText)) : fail(new Error("HTTP " + x.status));
    x.onerror = () => fail(new Error("network"));
    x.send(body ?? null);
  }), { method, url, body, headers });

  // 1. Empty cache, reload: the hook is installed and the space cache matches an
  // independent inference from the same history.
  await page.evaluate((k) => localStorage.removeItem(k), SPACES);
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  await page.reload();
  await page.waitForFunction((t) => performance.timeOrigin !== t, timeOrigin, { timeout: 15000 });
  await page.waitForLoadState("load");
  await page.waitForFunction((k) => !!localStorage.getItem(k), SPACES, { timeout: 20000 });
  const hooked = await page.evaluate(() => !/\[native code\]/.test(window.fetch.toString()));
  const recent = await xhr("GET", "/wiki/rest/recentlyviewed/1.0/recent?limit=200");
  const views = {};
  for (const item of recent) if (item.spaceKey) views[item.spaceKey] = (views[item.spaceKey] || 0) + 1;
  const least = Math.max(3, recent.length * 0.05);
  const scope = Object.entries(views).filter(([, n]) => n >= least).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k]) => k);
  const cached = await page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k)).counts), SPACES);
  const cacheMatches = JSON.stringify(cached) === JSON.stringify(scope);
  if (!scope.length) return { hooked, cacheMatches, skipped: "no space reaches the share threshold" };

  // Queries from your history: the longest word of a viewed page title inside
  // the scope, and one outside it (exercises the whole-site title tier).
  const word = (title) => (String(title).normalize("NFKC").split(/[\s\p{P}\p{S}]+/u)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w)).sort((a, b) => b.length - a.length)[0]) || null;
  const inside = recent.filter((r) => scope.includes(r.spaceKey)).map((r) => word(r.title)).find(Boolean);
  const outside = recent.filter((r) => r.spaceKey && !scope.includes(r.spaceKey)).map((r) => word(r.title)).find(Boolean);
  const queries = [inside, outside, "*" + inside].filter((q) => q && q !== "*null");

  // Record what the dropdown request asked for (before the script rewrites it)
  // and what came back to the page (after the script merged it).
  await page.evaluate(() => {
    window.__cfsTest = [];
    const hooked = window.fetch;
    window.fetch = function (input, init) {
      const body = init && typeof init.body === "string" ? init.body : "";
      const promise = hooked.apply(this, arguments);
      if (body.includes('"SearchDialogQuery"')) {
        const vars = JSON.parse(body).variables;
        const space = Array.isArray(vars.entities) && vars.entities.length > 0 && vars.entities.every((e) => e === "ati:cloud:confluence:space");
        if (vars.limit > 1 || space) promise.then((r) => r.clone().json()).then((j) => window.__cfsTest.push({
          url: typeof input === "string" ? input : input.url, body, headers: init.headers instanceof Headers ? Object.fromEntries(init.headers) : (init.headers || {}),
          query: vars.query, space, ids: j.data.search.results.edges.map((e) => e.node.id) })).catch(() => {});
      }
      return promise;
    };
  });

  const plain = (t) => String(t || "").normalize("NFKC").toLowerCase().replace(/@@@(end)?hl@@@/g, "");
  const box = 'loc=role:combobox[name="検索"]';
  await page.waitForSelector(box, { timeout: 20000 });
  // The search box is tinted, closed or open; the dropdown never is.
  const tinted = () => page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.backgroundColor = "var(--ds-background-accent-blue-subtlest, #e9f2ff)";
    const tint = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const has = (id) => { const e = document.querySelector(`[data-testid="${id}"]`); return !!e && getComputedStyle(e).backgroundColor === tint; };
    return { box: has("search-input-container"), dropdown: has("search-dialog") };
  });
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-cjff-ready"), undefined, { timeout: 10000 }).catch(() => {});
  const tint = { closed: await tinted() };
  // Empty dropdown: recently viewed items only, no suggestions, recommended
  // pages or recent searches.
  await page.click(box);
  await page.waitForSelector('[data-testid="search-dialog"] [id^="recentActivities:"]', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const extras = await page.evaluate(() => [...document.querySelectorAll('[data-testid="search-dialog-result-link"]')]
    .filter((r) => !r.id.startsWith("recentActivities:")).length);
  await page.keyboard.press("Escape");
  const checks = [];
  for (const query of queries) {
    await page.evaluate(() => { window.__cfsTest = []; });
    await page.click(box);
    await page.fill(box, query);
    await page.waitForFunction((q) => window.__cfsTest.some((c) => c.query === q && !c.space), query, { timeout: 15000 });
    await page.waitForFunction((q) => window.__cfsTest.some((c) => c.query === q && c.space), query, { timeout: 5000 }).catch(() => {});
    const captured = (await page.evaluate(() => window.__cfsTest)).filter((c) => c.query === query);
    const seen = captured.filter((c) => !c.space).at(-1);
    const spaceSeen = captured.filter((c) => c.space).at(-1);
    const options = await page.evaluate(() => document.querySelectorAll('[role="option"]').length);
    // Marks: exactly the search rows the script supplied; history, recent
    // queries and the space suggestion stay unmarked; none after "*".
    await page.waitForTimeout(500);
    const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid="search-dialog-result-link"]')]
      .map((r) => ({ id: r.id, marked: r.hasAttribute("data-cjff-tier"), title: r.title })));
    const supplied = (r) => !query.startsWith("*") && r.id.startsWith("searchResults:") && seen.ids.includes(r.id.slice(14));
    const marksMatch = rows.every((r) => r.marked === supplied(r) && (!r.marked || r.title.length > 0));
    const marked = rows.filter((r) => r.marked).length;
    tint.typed ??= await tinted();
    const request = JSON.parse(seen.body);
    const send = (mutate) => { const copy = JSON.parse(seen.body); mutate(copy.variables); return xhr("POST", seen.url, JSON.stringify(copy), { "content-type": "application/json", ...seen.headers }); };
    // Suggested space: kept only when it is in scope or its name has every word.
    let spaceMatch = null;
    if (spaceSeen) {
      const words = plain(query.replace(/^\*/, "")).split(/\s+/).filter(Boolean);
      const r = await xhr("POST", spaceSeen.url, spaceSeen.body, { "content-type": "application/json", ...spaceSeen.headers });
      const want = r.data.search.results.edges.filter((e) => query.startsWith("*") || e.node.type !== "space"
        || scope.includes(e.node.key) || words.every((w) => plain(e.node.title).includes(w))).map((e) => e.node.id);
      spaceMatch = JSON.stringify(want) === JSON.stringify(spaceSeen.ids);
    }
    let expected, tiers = null;
    if (query.startsWith("*")) {
      const r = await send((v) => { v.query = query.slice(1).trim(); });
      expected = r.data.search.results.edges.map((e) => e.node.id);
    } else {
      const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 23);
      const [a, b, c] = await Promise.all([
        send((v) => { v.confluenceFilters.spacesFilter = scope; v.commonFilters = { ...v.commonFilters, range: { lastModified: { gt: since } } }; }),
        send((v) => { v.confluenceFilters.spacesFilter = scope; v.limit = 20; }),
        send((v) => { v.limit = 20; }),
      ]);
      const words = plain(query).split(/\s+/).filter(Boolean);
      const titled = (e) => words.every((w) => plain(e.node.title).includes(w));
      const buckets = [[], [], [], [], []];
      const taken = new Set();
      [[a, 0, 2], [b, 1, 3], [c, 4, -1]].forEach(([r, hit, miss]) => r.data.search.results.edges.forEach((e) => {
        const tier = titled(e) ? hit : miss;
        if (tier < 0 || taken.has(e.node.id)) return;
        taken.add(e.node.id);
        buckets[tier].push(e.node.id);
      }));
      expected = buckets.flat().slice(0, request.variables.limit);
      tiers = buckets.map((x) => x.length);
    }
    checks.push({ kind: query === outside ? "outside" : query.startsWith("*") ? "escape" : "inside",
      matches: JSON.stringify(seen.ids) === JSON.stringify(expected), shown: seen.ids.length, options, tiers, marksMatch, marked, spaceMatch });
    await page.keyboard.press("Escape");
  }
  // Search page via Enter: native Confluence + space filters set once per
  // journey; "Clear filters" sticks, also across a reload; "*" is stripped.
  const enter = async (query) => {
    await page.goto(new URL(original).origin + "/wiki/home");
    await page.waitForSelector(box, { timeout: 20000 });
    await page.click(box);
    await page.fill(box, query);
    await page.waitForTimeout(1500);
    await page.keyboard.press("Enter");
    await page.waitForURL(/\/wiki\/search/, { timeout: 10000 });
    await page.waitForFunction(() => new URL(location.href).searchParams.has("rovoJourneyId"), undefined, { timeout: 10000 });
    await page.waitForTimeout(2500);
    return new URL(await page.url()).searchParams;
  };
  const scoped = await enter(inside);
  const searchPage = {
    scoped: scoped.get("product") === "confluence" && scoped.get("spaces") === scope.join(",") && scoped.get("text") === inside,
    chip: await page.evaluate((n) => [...document.querySelectorAll("button")].some((b) => b.innerText.includes("フィルターをクリア") || b.innerText.includes("Clear filters")), null),
  };
  await page.evaluate(() => { const b = [...document.querySelectorAll("button")].find((x) => ["フィルターをクリア", "Clear filters"].includes(x.innerText.trim())); b?.setAttribute("data-cfs-clear", ""); });
  await page.click("[data-cfs-clear]", { label: "clear search filters" });
  await page.waitForTimeout(2500);
  const cleared = () => page.evaluate(() => !new URL(location.href).searchParams.has("spaces"));
  searchPage.clearSticks = await cleared();
  await page.reload();
  await page.waitForTimeout(3000);
  searchPage.clearSticksAfterReload = await cleared();
  const escaped = await enter("*" + inside);
  searchPage.escape = escaped.get("text") === inside && !escaped.has("spaces") && !escaped.has("product");

  await page.goto(original);
  return { hooked, cacheMatches, scope: scope.length, tint, extras, checks, searchPage };
}, { space });

// Jira: work items scoped to Jira's own recent projects, same tiers and marks.
const jira = await egoRun(async (input) => {
  const PROJECTS = "jira-frequent-epics:projects:v1";
  const task = await taskSpace(input.space);
  const tab = (await task.tabs()).find((t) => /^https:\/\/[^/]+\.atlassian\.net\/wiki\//.test(t.url));
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  const original = await page.url();
  const xhr = (method, url, body, headers) => page.evaluate(({ method, url, body, headers }) => new Promise((done, fail) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    const merged = {};
    for (const [k, v] of Object.entries(headers || {})) merged[k.toLowerCase()] = v;
    for (const [k, v] of Object.entries(merged)) x.setRequestHeader(k, v);
    x.setRequestHeader("accept", "application/json");
    x.onload = () => x.status === 200 ? done(JSON.parse(x.responseText)) : fail(new Error("HTTP " + x.status));
    x.onerror = () => fail(new Error("network"));
    x.send(body ?? null);
  }), { method, url, body, headers });

  await page.goto(new URL(original).origin + "/jira/your-work");
  await page.evaluate((k) => localStorage.removeItem(k), PROJECTS);
  await page.reload();
  await page.waitForLoadState("load");
  await page.waitForFunction((k) => !!localStorage.getItem(k), PROJECTS, { timeout: 20000 });
  const cloudId = (await xhr("GET", "/_edge/tenant_info")).cloudId;
  const projects = await xhr("GET", "/rest/api/3/project/recent");
  const scope = projects.map((p) => `ari:cloud:jira:${cloudId}:project/${p.id}`);
  const keys = projects.map((p) => p.key);
  const cached = await page.evaluate((k) => Object.values(JSON.parse(localStorage.getItem(k)).counts), PROJECTS);
  const cacheMatches = JSON.stringify(cached) === JSON.stringify(scope);
  if (!scope.length) return { cacheMatches, skipped: "no recent projects" };

  // Queries from issues you viewed: one inside the recent projects, one outside.
  const viewed = (await xhr("POST", "/rest/api/3/search/jql", JSON.stringify({ jql: "issuekey in issueHistory() ORDER BY lastViewed DESC", maxResults: 50, fields: ["summary", "project"] }),
    { "content-type": "application/json" })).issues || [];
  const word = (title) => (String(title).normalize("NFKC").split(/[\s\p{P}\p{S}]+/u)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w)).sort((a, b) => b.length - a.length)[0]) || null;
  const inside = viewed.filter((i) => keys.includes(i.fields.project.key)).map((i) => word(i.fields.summary)).find(Boolean);
  const outside = viewed.filter((i) => !keys.includes(i.fields.project.key)).map((i) => word(i.fields.summary)).find(Boolean);
  const queries = [inside, outside, inside && "*" + inside].filter(Boolean);

  await page.evaluate(() => {
    window.__qsTest = [];
    const hooked = window.fetch;
    window.fetch = function (input, init) {
      const body = init && typeof init.body === "string" ? init.body : "";
      const promise = hooked.apply(this, arguments);
      if (body.includes('"SearchDialogQuery"') && body.includes("ati:cloud:jira:issue")) {
        const vars = JSON.parse(body).variables;
        promise.then((r) => r.clone().json()).then((j) => window.__qsTest.push({
          url: typeof input === "string" ? input : input.url, body, headers: init.headers instanceof Headers ? Object.fromEntries(init.headers) : (init.headers || {}),
          query: vars.query, ids: j.data.search.results.edges.map((e) => e.node.id) })).catch(() => {});
      }
      return promise;
    };
  });
  const plain = (t) => String(t || "").normalize("NFKC").toLowerCase().replace(/@@@(end)?hl@@@/g, "");
  const INPUT = 'input[placeholder="Search"], input[placeholder="検索"]';
  await page.waitForSelector(INPUT, { timeout: 20000 });
  // The search box is tinted, closed or open; the dropdown never is.
  const tinted = () => page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.backgroundColor = "var(--ds-background-accent-blue-subtlest, #e9f2ff)";
    const tint = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const has = (id) => { const e = document.querySelector(`[data-testid="${id}"]`); return !!e && getComputedStyle(e).backgroundColor === tint; };
    return { box: has("search-input-container"), dropdown: has("search-dialog") };
  });
  await page.waitForFunction(() => document.documentElement.hasAttribute("data-cjff-ready"), undefined, { timeout: 10000 }).catch(() => {});
  const tint = { closed: await tinted() };
  // Empty dropdown: recently viewed items only, no suggestions, recommended
  // pages or recent searches.
  await page.click(INPUT);
  await page.waitForSelector('[data-testid="search-dialog"] [id^="recentActivities:"]', { timeout: 15000 });
  await page.waitForTimeout(1500);
  const extras = await page.evaluate(() => [...document.querySelectorAll('[data-testid="search-dialog-result-link"]')]
    .filter((r) => !r.id.startsWith("recentActivities:")).length);
  await page.keyboard.press("Escape");
  const checks = [];
  for (const query of queries) {
    await page.evaluate((sel) => { window.__qsTest = []; const i = document.querySelector(sel); i.focus(); i.click(); }, INPUT);
    await page.waitForTimeout(500);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(query);
    await page.waitForFunction((q) => window.__qsTest.some((c) => c.query === q), query, { timeout: 15000 });
    await page.waitForTimeout(800);
    const seen = (await page.evaluate(() => window.__qsTest)).filter((c) => c.query === query).at(-1);
    const rows = await page.evaluate(() => [...document.querySelectorAll('[data-testid="search-dialog-result-link"]')]
      .map((r) => ({ id: r.id, marked: r.hasAttribute("data-cjff-tier"), title: r.title })));
    const supplied = (r) => !query.startsWith("*") && r.id.startsWith("searchResults:") && seen.ids.includes(r.id.slice(14));
    const marksMatch = rows.every((r) => r.marked === supplied(r) && (!r.marked || r.title.length > 0));
    tint.typed ??= await tinted();
    const send = (mutate) => { const copy = JSON.parse(seen.body); mutate(copy.variables); return xhr("POST", seen.url, JSON.stringify(copy), seen.headers); };
    const scoped = (v) => { v.jiraFilters.issueFilter.projectARIs = scope; };
    // Jira ranks identical requests slightly differently each time, so instead
    // of exact equality: at least 80% of the rows are the expected ones, and
    // those appear in tier order (all of tier 1, then 2, ...).
    let tierOf = new Map(), tiers = null;
    if (query.startsWith("*")) {
      const native = (await send((v) => { v.query = query.slice(1).trim(); })).data.search.results.edges;
      native.forEach((e) => tierOf.set(e.node.id, 0));
    } else {
      const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 23);
      const [a, b, c] = await Promise.all([
        send((v) => { scoped(v); v.commonFilters = { ...v.commonFilters, range: { lastModified: { gt: since } } }; }),
        send((v) => { scoped(v); v.limit = 20; }),
        send((v) => { v.limit = 20; }),
      ]);
      const words = plain(query).split(/\s+/).filter(Boolean);
      const titled = (e) => words.every((w) => plain(e.node.title).includes(w));
      tiers = [0, 0, 0, 0, 0];
      [[a, 0, 2], [b, 1, 3], [c, 4, -1]].forEach(([r, hit, miss]) => r.data.search.results.edges.forEach((e) => {
        const tier = titled(e) ? hit : miss;
        if (tier < 0 || tierOf.has(e.node.id)) return;
        tierOf.set(e.node.id, tier);
        tiers[tier]++;
      }));
    }
    const known = seen.ids.filter((id) => tierOf.has(id)).map((id) => tierOf.get(id));
    const ordered = known.every((t, i) => i === 0 || t >= known[i - 1]);
    checks.push({ kind: query === outside ? "outside" : query.startsWith("*") ? "escape" : "inside",
      matches: seen.ids.length > 0 && known.length >= 0.8 * seen.ids.length && ordered,
      shown: seen.ids.length, expectedShare: seen.ids.length ? Math.round(100 * known.length / seen.ids.length) : 0, tiers, marksMatch,
      marked: rows.filter((r) => r.marked).length });
    await page.keyboard.press("Escape");
  }
  await page.goto(original);
  return { cacheMatches, scope: scope.length, tint, extras, checks };
}, { space });

const fail = [];
if (!result.hooked) fail.push("fetch hook not installed in the page world");
if (!result.cacheMatches) fail.push("cached spaces differ from the independent inference");
for (const c of result.checks || []) {
  if (!c.matches) fail.push(c.kind + ": dropdown results differ from the independent merge");
  if (!c.options) fail.push(c.kind + ": dropdown shows no options");
  if (c.spaceMatch === false) fail.push(c.kind + ": suggested space differs from the filter rule");
  if (!c.marksMatch) fail.push(c.kind + ": row marks differ from the rows the script supplied");
}
for (const [name, ok] of Object.entries(result.searchPage || {}))
  if (!ok) fail.push("search page: " + name + " failed");
if (!result.skipped && (result.checks || []).length < 2) fail.push("could not pick queries from your history");
if (!jira.cacheMatches) fail.push("jira: cached projects differ from Jira's recent projects");
for (const c of jira.checks || []) {
  if (!c.matches) fail.push("jira " + c.kind + ": dropdown results differ from the independent merge");
  if (!c.marksMatch) fail.push("jira " + c.kind + ": row marks differ from the rows the script supplied");
}
if (!jira.skipped && (jira.checks || []).length < 2) fail.push("jira: could not pick queries from your history");
for (const [name, r] of [["confluence", result], ["jira", jira]]) {
  if (r.extras) fail.push(`${name}: empty dropdown still shows ${r.extras} rows other than recently viewed`);
  for (const [state, t] of Object.entries(r.tint || {})) {
    if (!t.box) fail.push(`${name}: search box is not tinted (${state})`);
    if (t.dropdown) fail.push(`${name}: dropdown itself is tinted (${state})`);
  }
}
console.log(JSON.stringify({ installed: "verified", confluence: result, jira, result: fail.length ? "fail" : "pass" }));
if (fail.length) {
  console.error(fail.join("\n"));
  process.exit(1);
}
