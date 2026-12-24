import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for emby-stats.user.js against a signed-in Emby server.
// Read-only: it only lists library items. Output is counts/status only.
//
//   npm run test:emby-stats -- <ego-space-id> <emby-origin> [max-items]
//
// The script must not register anything with Emby's AMD loader: the first screen
// has to render, and no third-party or react.js request may appear.
const space = Number(process.argv[2]);
const origin = (process.argv[3] || "").replace(/\/+$/, "");
const maxItems = Number(process.argv[4] || 1500);
if (!Number.isInteger(space) || space < 1 || !/^https?:\/\//.test(origin))
  throw new Error("Usage: npm run test:emby-stats -- <ego-space-id> <emby-origin> [max-items]");

const file = "emby-stats.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await installed({
  space,
  name: "Emby 统计",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");
const fail = [];

// 1. First screen renders with the script active; pick the largest movie library under the cap.
const start = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const page = await task.newPage();
  await page.goto(input.origin + "/web/index.html");
  await page.waitForFunction(() => !!window.ApiClient?.getCurrentUserId?.()
    && [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .card")].find((e) => e.offsetParent), undefined, { timeout: 40000 });
  await new Promise((r) => setTimeout(r, 1500));
  return page.evaluate(async (maxItems) => {
    const resources = performance.getEntriesByType("resource").map((r) => new URL(r.name));
    const uid = ApiClient.getCurrentUserId();
    const views = (await ApiClient.getUserViews({}, uid)).Items.filter((v) => v.CollectionType === "movies");
    const sized = [];
    for (const v of views) {
      const r = await ApiClient.getItems(uid, { IncludeItemTypes: "Movie", Recursive: true, ParentId: v.Id, Limit: 0 });
      sized.push({ id: v.Id, count: r.TotalRecordCount });
    }
    const others = (await ApiClient.getUserViews({}, uid)).Items.filter((v) => v.CollectionType !== "movies");
    const pick = sized.filter((v) => v.count > 0 && v.count <= maxItems).sort((a, b) => b.count - a.count)[0];
    return {
      reactRequests: resources.filter((u) => /\/react(-dom)?(\.production\.min)?\.js$/.test(u.pathname)).length,
      // Hosts the 1.x versions loaded from; Emby's own Chromecast sender (gstatic) is expected.
      foreignScripts: resources.filter((u) => /(^|\.)(unpkg\.com|jsdelivr\.net|cdnjs\.cloudflare\.com)$/.test(u.host)).length,
      library: pick || null, serverId: ApiClient.serverId(), other: others[0]?.Id || null,
      onHome: document.querySelectorAll(".btnEmbyStats").length,
      floating: !!document.getElementById("emby-stats-button"),
    };
  }, input.maxItems);
}, { space, origin, maxItems });
if (start.reactRequests) fail.push("react.js requested");
if (start.foreignScripts) fail.push("library CDN request");
if (start.onHome) fail.push("stats button shown on the home screen");
if (start.floating) fail.push("old floating button still present");
if (!start.library) throw new Error(`No movie library with 1..${maxItems} items`);

// 2. Open the library, then the dialog, and run the analysis; compute the same numbers independently.
const result = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const tabs = await task.tabs();
  const page = task.page(tabs[tabs.length - 1].label);
  // Not in a non-movie library (boxsets, folders).
  let inOther = null;
  if (input.other) {
    await page.evaluate((h) => { location.hash = h; }, `#!/videos?serverId=${input.serverId}&parentId=${input.other}`);
    await page.waitForFunction((id) => location.hash.includes("parentId=" + id)
      && [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .itemsViewSettingsContainer")].find((e) => e.offsetParent), input.other, { timeout: 20000 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 1500));
    inOther = await page.evaluate(() => [...document.querySelectorAll(".btnEmbyStats")].filter((e) => e.offsetParent).length);
  }
  await page.evaluate((h) => { location.hash = h; }, `#!/videos?serverId=${input.serverId}&parentId=${input.library.id}`);
  await page.waitForFunction((id) => location.hash.includes("parentId=" + id)
    && [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .itemsContainer .card")].find((e) => e.offsetParent), input.library.id, { timeout: 20000 });
  await page.waitForFunction(() => [...document.querySelectorAll(".btnEmbyStats")].some((e) => e.offsetParent), undefined, { timeout: 10000 });
  // Let the view finish routing first: a route change closes open dialogs.
  await new Promise((r) => setTimeout(r, 1000));
  const toolbar = await page.evaluate(() => {
    const bar = [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .itemsViewSettingsContainer")].find((e) => e.offsetParent);
    const b = bar.querySelector(".btnEmbyStats"), icon = b.querySelector(".md-icon");
    const ref = bar.querySelector(".btnViewSettings") || bar.querySelector(".btnFilter");
    const r = b.getBoundingClientRect(), rr = ref.getBoundingClientRect();
    return { count: bar.querySelectorAll(".btnEmbyStats").length, last: bar.lastElementChild === b,
      icon: icon.textContent, iconWidth: Math.round(icon.getBoundingClientRect().width),
      refIconWidth: Math.round(ref.querySelector(".md-icon").getBoundingClientRect().width),
      sameRow: Math.abs(r.top - rr.top) < 2, sameSize: Math.abs(r.width - rr.width) < 2 && Math.abs(r.height - rr.height) < 2 };
  });
  await page.evaluate(() => [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .btnEmbyStats")].find((e) => e.offsetParent).click());
  // The analysis starts on its own when the dialog opens.
  await page.waitForSelector("#emby-stats-dialog .embyStats-heatmap", { timeout: 50000 });

  return page.evaluate(async (input) => {
    const d = document.getElementById("emby-stats-dialog");
    const box = d.getBoundingClientRect();
    const cells = [...d.querySelectorAll(".embyStats-hmCell")];
    const heat = {
      cells: Object.fromEntries(cells.filter((c) => c.dataset.count !== "0").map((c) => [c.dataset.month, Number(c.dataset.count)])),
      cellCount: cells.length,
      years: [...d.querySelectorAll(".embyStats-hmYear")].map((y) => Number(y.textContent)),
      totals: Object.fromEntries([...d.querySelectorAll(".embyStats-hmTotal")].map((t) => [t.dataset.year, Number(t.dataset.total)])),
      undatedNote: d.querySelector(".embyStats-panel > .fieldDescription")?.textContent || "",
      startButton: !!d.querySelector(".button-submit"),
    };
    const busiest = cells.reduce((a, c) => (Number(c.dataset.count) > Number(a?.dataset.count || 0) ? c : a), null);
    if (busiest) {
      const r = busiest.getBoundingClientRect();
      busiest.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + 2, clientY: r.top + 2 }));
      heat.hover = d.querySelector(".embyStats-panel .embyStats-tooltip")?.textContent || "";
      heat.busiest = busiest.dataset.label;
      heat.busiestLevel = Number(busiest.dataset.level);
      heat.levels = [...new Set(cells.map((c) => c.dataset.level))].sort();
      heat.emptyColors = new Set(cells.filter((c) => c.dataset.count === "0").map((c) => c.style.background)).size;
      heat.cellText = cells.filter((c) => c.textContent).length;
    }
    const tabs = [...d.querySelectorAll(".embyStats-tabs button")];
    // Open a cloud tab, wait for wordcloud2 to finish drawing, then hover its first (largest) word.
    const cloudTab = async (i) => {
      tabs[i].click();
      const deadline = Date.now() + 20000;
      let cloud;
      while (!(cloud = d.querySelector(".embyStats-panel [data-mode]")) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 200));
      if (!cloud) return { mode: null };
      if (cloud.dataset.mode === "wordcloud") {
        let last = -1, n;
        while ((n = cloud.querySelectorAll("span").length) !== last || n === 0) {
          if (Date.now() > deadline) break;
          last = n; await new Promise((r) => setTimeout(r, 700));
        }
      }
      const spans = [...cloud.querySelectorAll("span")];
      const first = spans[0];
      let hover = first?.title || "";
      if (cloud.dataset.mode === "wordcloud" && first) {
        const r = first.getBoundingClientRect();
        first.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: r.left + 2, clientY: r.top + 2 }));
        hover = d.querySelector(".embyStats-panel .embyStats-tooltip")?.textContent || "";
      }
      return { mode: cloud.dataset.mode, words: Number(cloud.dataset.words || 0), drawn: spans.length,
        firstSize: first ? parseFloat(first.style.fontSize) : 0,
        maxSize: Math.max(0, ...spans.map((s) => parseFloat(s.style.fontSize) || 0)),
        topCount: Number(hover.match(/: (\d+) items$/)?.[1] || 0) };
    };
    const actors = await cloudTab(1);
    const series = await cloudTab(2);

    const uid = ApiClient.getCurrentUserId();
    const all = await ApiClient.getItems(uid, { IncludeItemTypes: "Movie", Recursive: true, ParentId: input.library.id,
      Fields: "PremiereDate,People", Limit: 100000 });
    const dated = all.Items.filter((i) => i.PremiereDate && i.Name);
    const monthCount = {};
    for (const i of dated) monthCount[i.PremiereDate.slice(0, 7)] = (monthCount[i.PremiereDate.slice(0, 7)] || 0) + 1;
    const actorCount = {};
    for (const i of dated) for (const p of i.People || []) if (p.Type === "Actor") actorCount[p.Name] = (actorCount[p.Name] || 0) + 1;
    const seriesCount = {};
    for (const i of dated) {
      const m = i.Name.replace(/\.[^/.]+$/, "").match(/([a-zA-Z]{2,6})-\d{2,5}/);
      if (m) seriesCount[m[1].toUpperCase()] = (seriesCount[m[1].toUpperCase()] || 0) + 1;
    }
    const top = (o) => Math.max(0, ...Object.values(o));
    const years = Object.keys(monthCount).map((k) => Number(k.slice(0, 4)));
    d.querySelector(".btnCancel").click();
    return {
      toolbar: input.toolbar, inOther: input.inOther,
      box: [box.width, box.height, innerWidth, innerHeight], heat,
      actors, series,
      expected: { dated: dated.length, undated: all.Items.length - dated.length, monthCount,
        firstYear: Math.min(...years), lastYear: Math.max(...years),
        actors: Object.keys(actorCount).length, topActor: top(actorCount),
        series: Object.keys(seriesCount).length, topSeries: top(seriesCount) },
    };
  }, { ...input, toolbar, inOther });
}, { space, library: start.library, serverId: start.serverId, other: start.other });

const closed = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const tabs = await task.tabs();
  const page = task.page(tabs[tabs.length - 1].label);
  await page.waitForFunction(() => !document.getElementById("emby-stats-dialog"), undefined, { timeout: 5000 }).catch(() => {});
  const gone = await page.evaluate(() => !document.getElementById("emby-stats-dialog"));
  await page.close();
  return gone;
}, { space });

const { expected: e } = result;
const t = result.toolbar;
if (t.count !== 1 || !t.last) fail.push("toolbar button missing, duplicated or not last");
if (t.icon !== "bar_chart" || t.iconWidth !== t.refIconWidth) fail.push("bar_chart icon not rendered by Emby's icon font");
if (!t.sameRow || !t.sameSize) fail.push("toolbar button does not match Emby's buttons");
if (result.inOther) fail.push("stats button shown in a non-movie library");
const h = result.heat;
const yearSpan = e.lastYear - e.firstYear + 1;
const sameCells = JSON.stringify(Object.entries(h.cells).sort()) === JSON.stringify(Object.entries(e.monthCount).sort());
if (h.startButton) fail.push("start button still shown: analysis should run on open");
if (!sameCells) fail.push("heatmap cells differ from an independent count by release month");
if (h.years.length !== yearSpan || h.years[0] !== e.lastYear || h.years.at(-1) !== e.firstYear)
  fail.push("heatmap rows are not every year, newest first");
if (h.cellCount !== yearSpan * 12) fail.push("heatmap is not 12 cells per year");
if (Object.values(h.totals).reduce((a, b) => a + b, 0) !== e.dated) fail.push("year totals do not add up to dated items");
if (!h.hover || h.hover !== h.busiest || !h.hover.startsWith(`${Math.max(...Object.values(e.monthCount))} item`))
  fail.push("busiest cell: hover text wrong");
if (h.busiestLevel !== 4 || h.emptyColors !== 1 || h.cellText) fail.push("cell levels, empty colour or cell text wrong");
if (e.undated ? !h.undatedNote.startsWith(`${e.undated} items`) : h.undatedNote) fail.push("undated note wrong");
for (const [name, cloud, words, topCount] of [["actor", result.actors, e.actors, e.topActor], ["series", result.series, e.series, e.topSeries]]) {
  if (!words) continue;
  if (cloud.mode !== "wordcloud") fail.push(`${name}: no word cloud (mode ${cloud.mode})`);
  else if (cloud.words !== words || cloud.drawn < 1) fail.push(`${name} word cloud input/drawn differs from independent count`);
  else if (cloud.topCount !== topCount || cloud.firstSize !== cloud.maxSize) fail.push(`${name}: largest word is not the most frequent`);
}
if (result.box[0] < Math.min(900, result.box[2] * 0.8)) fail.push("dialog narrower than expected");
if (!closed) fail.push("close button did not remove the dialog");

console.log(JSON.stringify({ library: { items: start.library.count }, toolbar: t, inOther: result.inOther, heatmap: { years: h.years.length, cells: Object.keys(h.cells).length, hover: h.hover },
  actors: result.actors, series: result.series, expected: { ...e, monthCount: Object.keys(e.monthCount).length }, dialog: result.box.map(Math.round), fail }));
if (fail.length) process.exit(1);
