import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for jis-dc-trade-chart.user.js. Read-only: it reloads
// 評価損益照会, checks every mapped plan fund's NAV CSV against the site's own
// latest NAV, compares charts with independently fetched trades, and exercises
// tooltip, zoom, and one product popup. Output is counts/status only.
const space = Number(process.argv[2]);
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:jis -- <ego-space-id>");

const file = "jis-dc-trade-chart.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
const funds = Object.fromEntries([...source.match(/const FUNDS = \{([\s\S]*?)\n\s*\};/)[1]
  .matchAll(/'(\d{8})': \['(\w+)', '(\w+)'(?:, ([\d.]+))?\]/g)].map((m) => [m[1], [m[2], m[3], Number(m[4] || 0)]]));
if (!Object.keys(funds).length) throw new Error("FUNDS table not found in source");

await control("sync", { file });
const loaded = await egoRun(installed, {
  space,
  name: "JIS 企业年金买卖点图表",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

// 1. Reload the real page through the site's own menu and wait for the charts.
const label = await egoRun(async ({ space }) => {
  const task = await taskSpace(space);
  const tab = (await task.tabs()).find((tab) => tab.url.startsWith("https://www.jis-t.ne.jp/dczws000/"));
  if (!tab) throw new Error("Keep a logged-in jis-t.ne.jp page open in this space");
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  await page.cdp("Page.bringToFront");
  const origin = await page.evaluate(() => performance.timeOrigin);
  const hasMenu = await page.evaluate(() => {
    const link = [...document.querySelectorAll("a[onclick*=goDCCGW303]")].pop();
    if (link) link.click();
    return !!link;
  });
  if (!hasMenu) throw new Error("Not on a logged-in page (menu missing)");
  await page.waitForFunction((p) => performance.timeOrigin !== p && document.readyState === "complete", origin, { timeout: 20000 });
  await page.waitForFunction(() => ["ready", "error"].includes(document.querySelector('[data-jis-trade-chart="root"]')?.dataset.jisTradeChartState), undefined, { timeout: 45000 });
  return page.label;
}, { space });

// 2. Site data, fetched independently of the userscript.
const site = await egoRun(async ({ space, label }) => {
  const page = (await taskSpace(space)).page(label);
  return await page.evaluate(async () => {
    const post = async (fd) => {
      const res = await fetch("/dczws000/o3w", { method: "POST", body: new URLSearchParams(fd) });
      return new DOMParser().parseFromString(new TextDecoder("shift_jis").decode(await res.arrayBuffer()), "text/html");
    };
    const menu = (values) => {
      const fd = new FormData(document.forms.FORM_MENU);
      Object.entries({ _ControlID: "DCACW000Control", ...values }).forEach(([k, v]) => fd.set(k, v));
      return fd;
    };
    const flat = (node) => node.innerHTML.replace(/<span class="pc-hidden">.*?<\/span>/gs, "").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

    // Plan fund list (商品番号 -> JIS&T code) and every fund's latest NAV.
    const list = await post(menu({ _PageID: "DCAGW309", _ActionID: "goDCHGW301", EVENT: "DCWGA202-01", MENUNO: "02", MAINMENU: "02", LEFTMENU: "21" }));
    const codeOf = Object.fromEntries([...list.querySelectorAll('a[onclick*="dchgw301_01"]')]
      .map((a) => a.getAttribute("onclick").match(/'(\d+)','(\d+)','(\d+)'/)).filter((m) => m[3] === "11").map((m) => [m[2], m[1]]));
    const all = await post(new FormData(list.forms.form2));
    const text = all.body.textContent.replace(/\s+/g, " ");
    const navs = [...text.matchAll(/商品番号(\d{3}) 商品名.+? 時価単価([\d,]+)円 時価単価の単位[^ ]+ 前日比▲?[\d,]+円 時価基準日(\d{4})\/(\d{2})\/(\d{2})/g)]
      .filter((m) => codeOf[m[1]]).map((m) => ({ code: codeOf[m[1]], value: Number(m[2].replace(/,/g, "")), time: `${m[3]}-${m[4]}-${m[5]}` }));

    const range = (await post(menu({ _PageID: "DCAGW308", _ActionID: "goDCDGW301", EVENT: "DCWGA201-03", MENUNO: "01", MAINMENU: "01", LEFTMENU: "13" }))).forms.FORM_301_01;
    const months = [...range.FYM.options].map((o) => o.value).filter((v) => v !== "000000");
    const fd = new FormData(range);
    fd.set("FYM", months[0]); fd.set("TYM", months.at(-1)); fd.set("SORT", "1");
    const rows = [...(await post(fd)).querySelectorAll("tr.radius-start-important")].map((tr) => {
      const cells = [...tr.children].map(flat);
      return { date: cells[0].split(" ")[1], words: cells[1].split(" "), no: cells[2] };
    });
    const marks = (no, word) => new Set(rows.filter((r) => r.no === no && r.words.includes(word)).map((r) => r.date)).size;
    const held = [...document.querySelectorAll('a[onclick*="sendFormSubWin305_02"]')].map((a) => {
      const no = flat(a.closest("tr").children[0]);
      return { no, code: a.getAttribute("onclick").match(/'(\d+)','(\d+)'/)[2], buys: marks(no, "購入"), sells: marks(no, "売却") };
    }).filter((h) => Object.values(codeOf).includes(h.code));
    const root = document.querySelector('[data-jis-trade-chart="root"]');
    const panels = Object.fromEntries([...root.querySelectorAll('[data-jis-trade-chart="panel"]')].map((p) => [p.dataset.code, {
      points: +p.dataset.points, buys: +p.dataset.buys, sells: +p.dataset.sells,
      lastTime: p.dataset.lastTime, lastValue: +p.dataset.lastValue, canvases: p.querySelectorAll("canvas").length,
    }]));
    const messages = [...root.querySelectorAll('[data-jis-trade-chart="message"]')].map((m) => m.textContent.includes("未対応") ? "unmapped" : "error");
    return { navs, held, panels, messages };
  });
}, { space, label });

const fail = [];
// 3. Every mapped plan fund: the library CSV's latest row equals the site's NAV.
let mappingChecked = 0;
for (const { code, value, time } of site.navs) {
  if (!funds[code]) continue;
  const [isin, assoc, retention] = funds[code];
  const res = await fetch(`https://toushin-lib.fwg.ne.jp/FdsWeb/FDST030000/csv-file-download?isinCd=${isin}&associFundCd=${assoc}`);
  const csv = new TextDecoder("shift_jis").decode(await res.arrayBuffer());
  const last = [...csv.matchAll(/^(\d{4})年(\d{2})月(\d{2})日,(\d+)/gm)].pop();
  // The site shows the 解約価額: NAV less the 信託財産留保額, rounded down.
  const nav = last && Number(last[4]);
  if (!last || `${last[1]}-${last[2]}-${last[3]}` !== time || nav - Math.floor(nav * retention) !== value) fail.push(`mapping mismatch for ${code}`);
  mappingChecked++;
}
const planUnmapped = site.navs.filter((n) => !funds[n.code]).length;

// 4. Every held mapped fund has a chart that matches the site.
if (site.messages.includes("error")) fail.push("error message shown");
const latest = Object.fromEntries(site.navs.map((n) => [n.code, n]));
const heldMapped = site.held.filter((h) => funds[h.code]);
if (site.messages.filter((m) => m === "unmapped").length !== site.held.length - heldMapped.length) fail.push("unmapped notice count differs");
for (const h of heldMapped) {
  const p = site.panels[h.code];
  if (!p) { fail.push(`chart missing for ${h.no}`); continue; }
  if (p.canvases < 2 || p.points < 100) fail.push(`chart for ${h.no} not rendered`);
  if (p.buys < h.buys || p.sells < h.sells) fail.push(`markers for ${h.no} fewer than site trades`);
  const rate = funds[h.code][2];
  if (p.lastTime !== latest[h.code]?.time || p.lastValue - Math.floor(p.lastValue * rate) !== latest[h.code]?.value) fail.push(`latest NAV for ${h.no} differs from site`);
}
if (Object.keys(site.panels).length !== heldMapped.length) fail.push("unexpected extra chart");
if (fail.length) throw new Error("JIS chart check failed: " + fail.join("; "));
if (!heldMapped.length) throw new Error("No mapped fund is held; chart interactions cannot be tested");
const panel = `[data-jis-trade-chart="panel"][data-code="${heldMapped[0].code}"]`;

// 5. Hover across the first chart until the tooltip shows a buy point.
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
if (heldMapped[0].buys && !hover.found) throw new Error("Tooltip never showed a buy point");

// 6. Zoom buttons: in narrows, out widens, reset restores the initial view.
const zoom = await egoRun(async ({ space, label, panel }) => {
  const page = (await taskSpace(space)).page(label);
  const span = () => page.evaluate((s) => Number(document.querySelector(s).dataset.span), panel);
  const press = async (name) => {
    const before = await span();
    await page.click(`loc=css:${panel} button[data-zoom="${name}"]`, { label: `chart zoom ${name}` });
    await page.waitForFunction(({ s, before }) => Number(document.querySelector(s).dataset.span) !== before, { s: panel, before }, { timeout: 5000 });
    return span();
  };
  const initial = await span();
  const zoomedIn = await press("拡大");
  const zoomedOut = await press("縮小");
  const wider = await press("縮小");
  const reset = await press("リセット");
  return { ok: zoomedIn < initial && zoomedOut > zoomedIn && wider > zoomedOut && Math.abs(reset - initial) < 1 };
}, { space, label, panel });
if (!zoom.ok) throw new Error("Zoom buttons did not change the visible range as expected");

// 7. The visible page's session still works after the background requests.
const session = await egoRun(async ({ space, label }) => {
  const page = (await taskSpace(space)).page(label);
  const popup = page.waitForEvent("popup", { timeout: 10000 });
  await page.click('loc=css:a[onclick*="sendFormSubWin305_02"] >> nth=0', { label: "open product popup" });
  const child = await popup;
  await child.waitForLoadState();
  const ok = await child.evaluate(() => document.querySelector('input[name="_PageID"]')?.value === "DCCGW305");
  await child.close();
  return { ok };
}, { space, label });
if (!session.ok) throw new Error("Product popup failed after background requests");

console.log(JSON.stringify({
  sourceHash: "matched",
  mapping: { planFundsChecked: mappingChecked, planFundsUnmapped: planUnmapped },
  charts: heldMapped.map((h) => ({ points: site.panels[h.code].points, buys: site.panels[h.code].buys, sells: site.panels[h.code].sells })),
  heldUnmapped: site.held.length - heldMapped.length,
  tooltip: heldMapped[0].buys ? "verified" : "no buys",
  zoomButtons: "verified",
  sessionAfterBackgroundRequests: "verified",
}));
