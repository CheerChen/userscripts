import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for tokaitokyo-trade-chart.user.js on お預り資産.
// Read-only towards the site. If a held fund has no library link yet, the
// test links the single candidate whose NAV equals the site's 参考時価 (the
// same click a user makes) and leaves that link saved. It then checks every
// chart against an independently fetched trade CSV and the site's price,
// reopens the picker through 変更, and exercises tooltip and zoom.
// Output is counts/status only.
const space = Number(process.argv[2]);
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:tokaitokyo -- <ego-space-id>");

const file = "tokaitokyo-trade-chart.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await egoRun(installed, {
  space,
  name: "东海东京证券 买卖点图表",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

// 1. Reload お預り資産 and link any unlinked fund through the picker.
const start = await egoRun(async ({ space }) => {
  const task = await taskSpace(space);
  const tab = (await task.tabs()).find((tab) => tab.url.startsWith("https://onlinetrade.tokaitokyo.co.jp/web/rmfAstAdpAdpLstSummaryAction.do"));
  if (!tab) throw new Error("Keep a logged-in お預り資産 page open in this space");
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  await page.cdp("Page.bringToFront");
  const origin = await page.evaluate(() => performance.timeOrigin);
  await page.reload();
  await page.waitForFunction((p) => performance.timeOrigin !== p && document.readyState === "complete", origin, { timeout: 20000 });
  const settled = () => page.waitForFunction(() => {
    const panels = [...document.querySelectorAll('[data-tt-trade-chart="panel"]')];
    return document.querySelector('[data-tt-trade-chart="root"]') && panels.every((p) => ["ready", "error"].includes(p.dataset.state) ||
      (p.dataset.state === "setup" && p.querySelector('[data-tt-trade-chart="candidates"] button, [data-tt-trade-chart="setup"] div:not(:empty)')));
  }, undefined, { timeout: 45000 });
  await settled();
  let linked = 0, ambiguous = 0;
  for (const fund of await page.evaluate(() => [...document.querySelectorAll('[data-tt-trade-chart="panel"][data-state="setup"]')].map((p) => p.dataset.fund))) {
    const panel = `[data-tt-trade-chart="panel"][data-fund="${fund}"]`;
    await page.waitForFunction((s) => document.querySelector(`${s} [data-tt-trade-chart="candidates"] button`), panel, { timeout: 15000 }).catch(() => {});
    const matches = await page.evaluate((s) => document.querySelectorAll(`${s} [data-candidate="match"]`).length, panel);
    if (matches !== 1) { ambiguous++; continue; }
    await page.click(`loc=css:${panel} [data-candidate="match"]`, { label: "pick matching fund" });
    await page.waitForFunction((s) => ["ready", "error"].includes(document.querySelector(s)?.dataset.state), panel, { timeout: 30000 });
    linked++;
  }
  return { label: page.label, linked, ambiguous };
}, { space });
const label = start.label;

// 2. Compare charts with the site's data, fetched independently.
const site = await egoRun(async ({ space, label }) => {
  const page = (await taskSpace(space)).page(label);
  return await page.evaluate(async () => {
    const key = (s) => String(s).replace(/[\s\u3000]+/g, "");
    const num = (s) => Number(String(s).replace(/[,円\s]/g, ""));
    const base = document.body.textContent.match(/［(\d{4})\/(\d{2})\/(\d{2})基準］/);
    const held = {};
    for (const td of document.querySelectorAll('#domestic-trust td[headers="domestic-trust-th1"]')) {
      const name = key([...td.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join(""));
      const bottom = td.closest("tr").nextElementSibling;
      held[name] = { price: num(bottom.querySelector('td[headers="domestic-trust-th4-2"]').textContent) };
    }
    const init = new DOMParser().parseFromString(await (await fetch("rmfAstTrhTrhLstInitAction.do")).text(), "text/html");
    const form = init.getElementById("rmfAstTrhTrhLstWebDto");
    const fd = new FormData(form);
    const to = new Date(), from = new Date(to);
    from.setFullYear(to.getFullYear() - 2); from.setDate(from.getDate() + 1);
    const p2 = (n) => String(n).padStart(2, "0");
    const opt = [...form.querySelector('select[name="shuhnKbn"]').options].find((o) => o.text.trim() === "投信").value;
    Object.entries({ knskYFrom: from.getFullYear(), knskMFrom: p2(from.getMonth() + 1), knskDFrom: p2(from.getDate()), knskYTo: to.getFullYear(), knskMTo: p2(to.getMonth() + 1), knskDTo: p2(to.getDate()), shuhnKbn: opt })
      .forEach(([k, v]) => fd.set(k, String(v)));
    const result = new DOMParser().parseFromString(await (await fetch("rmfAstTrhTrhLstAction.do", { method: "POST", body: new URLSearchParams(fd) })).text(), "text/html");
    const csv = [...result.querySelectorAll("a[href]")].find((a) => /CsvDownAction/.test(a.getAttribute("href")));
    const lines = csv ? (await (await fetch(csv.getAttribute("href"))).text()).split(/\r?\n/) : [];
    // Columns: 約定日,受渡日,商品,銘柄コード,銘柄名,摘要,取引区分,...
    const rows = lines.map((l) => l.split(",").map((c) => c.replace(/^"|"$/g, ""))).filter((r) => /^\d{4}\/\d{2}\/\d{2}$/.test(r[0]) && r[2] === "投信");
    for (const [name, h] of Object.entries(held)) {
      const mine = rows.filter((r) => key(r[4]) === name);
      h.buys = new Set(mine.filter((r) => /買付/.test(r[6])).map((r) => r[0])).size;
      h.sells = new Set(mine.filter((r) => /売却|解約/.test(r[6])).map((r) => r[0])).size;
    }
    const panels = Object.fromEntries([...document.querySelectorAll('[data-tt-trade-chart="panel"]')].map((p) => [p.dataset.fund, {
      state: p.dataset.state, points: +p.dataset.points, buys: +p.dataset.buys, sells: +p.dataset.sells,
      lastTime: p.dataset.lastTime, lastValue: +p.dataset.lastValue, canvases: p.querySelectorAll("canvas").length,
      warnings: p.querySelectorAll('[data-tt-trade-chart="message"]').length,
    }]));
    const rootMessages = document.querySelectorAll('[data-tt-trade-chart="root"] > [data-tt-trade-chart="message"]').length;
    return { base: base && `${base[1]}-${base[2]}-${base[3]}`, held, panels, rootMessages, csvRows: rows.length };
  });
}, { space, label });

const fail = [];
if (site.rootMessages) fail.push("page-level error shown");
if (!site.csvRows) fail.push("independent trade CSV is empty");
const charted = Object.keys(site.held).filter((name) => site.panels[name]?.state === "ready");
if (Object.keys(site.panels).length !== Object.keys(site.held).length) fail.push("panel count differs from held funds");
for (const name of charted) {
  const p = site.panels[name], h = site.held[name];
  if (p.canvases < 2 || p.points < 100) fail.push("chart not rendered");
  if (p.warnings) fail.push("chart shows a warning");
  if (p.buys < h.buys || p.sells < h.sells) fail.push("markers fewer than site trades");
  if (p.lastTime !== site.base || p.lastValue !== h.price) fail.push("latest NAV differs from 参考時価");
}
if (!charted.length) fail.push("no chart to test");
if (fail.length) throw new Error("Tokai Tokyo chart check failed: " + [...new Set(fail)].join("; "));
const panel = `[data-tt-trade-chart="panel"][data-fund="${charted[0]}"]`;

// 3. 変更 reopens the picker with the current fund highlighted; picking it again restores the chart.
const change = await egoRun(async ({ space, label, panel }) => {
  const page = (await taskSpace(space)).page(label);
  await page.click(`loc=css:${panel} [data-tt-trade-chart="change"]`, { label: "reopen fund picker" });
  await page.waitForSelector(`loc=css:${panel} [data-candidate="match"]`);
  const matches = await page.evaluate((s) => document.querySelectorAll(`${s} [data-candidate="match"]`).length, panel);
  await page.click(`loc=css:${panel} [data-candidate="match"] >> nth=0`, { label: "pick matching fund" });
  await page.waitForFunction((s) => document.querySelector(s)?.dataset.state === "ready", panel, { timeout: 30000 });
  return { matches };
}, { space, label, panel });
if (change.matches !== 1) throw new Error("Picker did not highlight exactly one matching fund");

// 4. Hover until the tooltip shows a buy point.
const hover = await egoRun(async ({ space, label, panel }) => {
  const page = (await taskSpace(space)).page(label);
  const box = await page.evaluate((panel) => {
    const node = document.querySelector(panel);
    node.scrollIntoView({ block: "center" });
    const r = node.querySelector("canvas").getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, panel);
  for (let x = box.x + box.w - 70; x > box.x + 5; x -= 2) {
    await page.mouse.move(x, box.y + box.h / 2);
    const tip = await page.evaluate((panel) => {
      const tips = [...document.querySelectorAll(`${panel} div`)].filter((d) => d.style.pointerEvents === "none" && d.style.display === "block");
      return tips[0] ? [...tips[0].children].map((c) => c.textContent.slice(0, 1)) : null;
    }, panel);
    if (tip?.includes("B")) return { found: true };
  }
  return { found: false };
}, { space, label, panel });
if (site.held[charted[0]].buys && !hover.found) throw new Error("Tooltip never showed a buy point");

// 5. Zoom buttons: in narrows, out widens, reset restores the initial view.
const zoom = await egoRun(async ({ space, label, panel }) => {
  const page = (await taskSpace(space)).page(label);
  const span = () => page.evaluate((s) => Number(document.querySelector(s).dataset.span), panel);
  const press = async (name) => {
    const before = await span();
    await page.click(`loc=css:${panel} button[data-zoom="${name}"]`, { label: `chart zoom ${name}` });
    await page.waitForFunction(({ s, before }) => Number(document.querySelector(s).dataset.span) !== before, { s: panel, before }, { timeout: 5000 });
    return span();
  };
  // The chart was just rebuilt by step 3; let autoSize settle on a baseline view.
  await page.click(`loc=css:${panel} button[data-zoom="リセット"]`, { label: "chart zoom reset" });
  await page.waitForTimeout(500);
  const initial = await span();
  const zoomedIn = await press("拡大");
  const zoomedOut = await press("縮小");
  const wider = await press("縮小");
  const reset = await press("リセット");
  return { ok: zoomedIn < initial && zoomedOut > zoomedIn && wider > zoomedOut && Math.abs(reset - initial) < 1 };
}, { space, label, panel });
if (!zoom.ok) throw new Error("Zoom buttons did not change the visible range as expected");

console.log(JSON.stringify({
  sourceHash: "matched",
  heldFunds: Object.keys(site.held).length,
  linkedByTest: start.linked,
  needsManualPick: start.ambiguous,
  charts: charted.map((name) => ({ points: site.panels[name].points, buys: site.panels[name].buys, sells: site.panels[name].sells })),
  latestNavMatchesSite: true,
  picker: "verified",
  tooltip: site.held[charted[0]].buys ? "verified" : "no buys",
  zoomButtons: "verified",
}));
