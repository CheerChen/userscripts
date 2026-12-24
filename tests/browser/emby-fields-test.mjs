import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for emby-fields-persistence-fix.user.js on a signed-in Emby server.
// It changes only this browser's view settings for two movie libraries (localStorage)
// and restores them afterwards. Output is status only.
//
//   npm run test:emby-fields -- <ego-space-id> <emby-origin>
//
// Emby shares one Show Fields value across view types and its dialog saves only the
// visible fields, so List writes "None" and Table writes its own defaults. Each view
// type must get back its own fields, also after a reload and after copying them to
// another library (which keeps its view type and the view types the source lacks).
const space = Number(process.argv[2]);
const origin = (process.argv[3] || "").replace(/\/+$/, "");
if (!Number.isInteger(space) || space < 1 || !/^https?:\/\//.test(origin))
  throw new Error("Usage: npm run test:emby-fields -- <ego-space-id> <emby-origin>");

const file = "emby-fields-persistence-fix.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await installed({
  space,
  name: "Emby Show Fields Persistence Fix",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

// Shared page helpers, inlined into each step (egoRun serializes only the step function).
const helpers = `
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const pageOf = async (input) => { const task = await taskSpace(input.space); return task.page(input.label); };
  const open = async (page, input, lib) => {
    await page.evaluate((h) => { location.hash = h; }, "#!/videos?serverId=" + input.serverId + "&parentId=" + lib);
    await page.waitForFunction((lib) => location.hash.includes("parentId=" + lib)
      && [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .btnViewSettings")].find((e) => e.offsetParent), lib, { timeout: 20000 });
    await sleep(1500);
  };
  const DLG = "[...document.querySelectorAll('.dialog')].find((d) => !d.classList.contains('hide') && d.querySelector('.selectImageType'))";
  const openSettings = async (page) => {
    await page.evaluate(() => [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .btnViewSettings")].find((e) => e.offsetParent).click());
    await page.waitForFunction((q) => !!eval(q), DLG, { timeout: 10000 });
    await sleep(500);
  };
  const closeSettings = async (page) => {
    await page.evaluate((q) => { const d = eval(q); d && d.querySelector(".btnCancel")?.click(); }, DLG);
    await page.waitForFunction((q) => !eval(q), DLG, { timeout: 10000 }).catch(() => {});
    await sleep(800);
  };
  const setView = async (page, view) => {
    await page.evaluate(([q, view]) => { const s = eval(q).querySelector(".selectImageType"); s.value = view; s.dispatchEvent(new Event("change", { bubbles: true })); }, [DLG, view]);
    await sleep(1500);
  };
  // Tick or untick one field by its data-field id, as a user would.
  const setField = async (page, field, on) => {
    await page.evaluate(([q, field, on]) => {
      const box = eval(q).querySelector('.viewField[data-field="' + field + '"] .chkField');
      if (box.checked !== on) box.click();
    }, [DLG, field, on]);
    await sleep(1200);
  };
  const stored = (page, lib) => page.evaluate((lib) => {
    const out = { saved: {} };
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k.startsWith("__emby_fields_fix::v2::") && k.includes("-" + lib + "-1-videos::")) out.saved[k.split("::").pop()] = localStorage.getItem(k);
      else if (/^[0-9a-f]{32}-/.test(k) && k.endsWith("-" + lib + "-1-videos-fields")) out.fields = localStorage.getItem(k);
      else if (/^[0-9a-f]{32}-/.test(k) && k.endsWith("-" + lib + "-1-videos-imageType")) out.view = localStorage.getItem(k);
    }
    const card = [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .itemsContainer .card")].find((e) => e.offsetParent);
    out.cardLines = card ? card.querySelectorAll(".cardText").length : null;
    return out;
  }, lib);
`;
const step = (body) => new Function("return " + `async (input) => { ${helpers} ${body} }`)();

// 1. Open Emby, pick two movie libraries, snapshot their settings for the restore.
const start = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const page = await task.newPage();
  await page.goto(input.origin + "/web/index.html");
  await page.waitForFunction(() => !!window.ApiClient?.getCurrentUserId?.()
    && [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .card")].find((e) => e.offsetParent), undefined, { timeout: 40000 });
  const label = page.label;
  const found = await page.evaluate(async () => {
    const uid = ApiClient.getCurrentUserId();
    const views = (await ApiClient.getUserViews({}, uid)).Items.filter((v) => v.CollectionType === "movies");
    const libs = views.slice(0, 2).map((v) => v.Id);
    const snapshot = {};
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (libs.some((l) => k.includes("-" + l + "-")) || k.startsWith("__emby_fields_fix::")) snapshot[k] = localStorage.getItem(k);
    }
    return { libs, serverId: ApiClient.serverId(), snapshot };
  });
  return { label, ...found };
}, { space, origin });
if (start.libs.length < 2) throw new Error("Need two movie libraries");
const [A, B] = start.libs;
const input = { space, label: start.label, serverId: start.serverId, A, B };
const fail = [];
let views, F, G, H, copied;

try {
  // 2. Library A: poster fields with Filename, then List and back, Table (with Path) and back.
  views = await egoRun(step(`
    const page = await pageOf(input);
    await open(page, input, input.A);
    await openSettings(page);
    await setView(page, "primary");
    await setField(page, "Filename", true);
    const poster = await stored(page, input.A);
    await setView(page, "list");
    const list = await stored(page, input.A);
    await setView(page, "primary");
    const backFromList = await stored(page, input.A);
    await setView(page, "datagrid");
    await setField(page, "Path", true);
    const table = await stored(page, input.A);
    await setView(page, "primary");
    const backFromTable = await stored(page, input.A);
    await setView(page, "datagrid");
    const tableAgain = await stored(page, input.A);
    await setView(page, "primary");
    await closeSettings(page);
    const closed = await stored(page, input.A);
    return { poster, list, backFromList, table, backFromTable, tableAgain, closed };
  `), input);
  F = views.poster.fields;
  G = views.table.fields;
  if (!F || !F.split(",").includes("Filename")) fail.push("poster fields not saved with Filename");
  if (views.poster.saved.primary !== F) fail.push("poster copy not kept");
  if (views.list.saved.list !== "None") fail.push("list view did not get its own entry");
  if (views.backFromList.fields !== F || views.backFromList.saved.primary !== F) fail.push("List -> Poster lost the poster fields");
  if (!G || !G.split(",").includes("Path") || views.table.saved.datagrid !== G) fail.push("table fields not saved with Path");
  if (views.backFromTable.fields !== F) fail.push("Table -> Poster brought the table's fields");
  if (views.tableAgain.fields !== G) fail.push("Poster -> Table lost the table fields");
  if (views.closed.fields !== F || views.closed.cardLines !== F.split(",").length) fail.push("cards do not show the poster fields");

  // 3. Reload keeps it; library B gets its own Thumb fields and stays on Thumb.
  const reload = await egoRun(step(`
    const page = await pageOf(input);
    await page.reload();
    await page.waitForFunction(() => [...document.querySelectorAll(".page:not(.hide):not(.page-hidden) .btnViewSettings")].find((e) => e.offsetParent), undefined, { timeout: 30000 });
    await sleep(2000);
    const afterReload = await stored(page, input.A);
    await open(page, input, input.B);
    await openSettings(page);
    await setView(page, "thumb");
    await setField(page, "Runtime", true);
    await closeSettings(page);
    const target = await stored(page, input.B);
    return { afterReload, target };
  `), input);
  if (reload.afterReload.fields !== F || reload.afterReload.view !== "primary") fail.push("reload lost the poster fields");
  H = reload.target.fields;
  if (!H || reload.target.saved.thumb !== H || reload.target.view !== "thumb") fail.push("target thumb fields not saved");

  // 4. Copy A -> B through the panel: B gets A's view types, keeps Thumb and its Thumb fields.
  copied = await egoRun(step(`
    const page = await pageOf(input);
    await page.evaluate(() => document.getElementById("emby-fields-copy-btn").click());
    await page.waitForSelector("#emby-fields-copy-overlay select", { timeout: 10000 });
    const message = await page.evaluate(([a, b]) => {
      const o = document.getElementById("emby-fields-copy-overlay");
      const sel = o.querySelector("select"); sel.value = a; sel.dispatchEvent(new Event("change"));
      o.querySelector('input[type=checkbox][value="' + b + '"]').click();
      [...o.querySelectorAll("button")].find((x) => ["复制配置", "Copy Config"].includes(x.textContent)).click();
      return new Promise((r) => setTimeout(() => { const t = o.lastElementChild.lastElementChild.textContent; o.remove(); r(t); }, 300));
    }, [input.A, input.B]);
    const target = await stored(page, input.B);
    await openSettings(page);
    await setView(page, "primary");
    await closeSettings(page);
    const targetPoster = await stored(page, input.B);
    return { message, target, targetPoster };
  `), input);
  const t = copied;
  if (!/\d/.test(t.message)) fail.push("copy panel reported no copy");
  if (t.target.saved.primary !== F || t.target.saved.datagrid !== G || t.target.saved.list !== "None") fail.push("copy missed a view type");
  if (t.target.saved.thumb !== H || t.target.view !== "thumb" || t.target.fields !== H) fail.push("copy changed the target's view type or thumb fields");
  if (t.targetPoster.fields !== F) fail.push("target poster view did not use the copied fields");
} finally {
  // 5. Restore both libraries' settings and the script's store exactly as they were.
  await egoRun(async (input) => {
    const task = await taskSpace(input.space);
    const page = task.page(input.label);
    await page.evaluate(([libs, snapshot]) => {
      const mine = (k) => libs.some((l) => k.includes("-" + l + "-")) || k.startsWith("__emby_fields_fix::");
      for (let i = localStorage.length - 1; i >= 0; i--) if (mine(localStorage.key(i))) localStorage.removeItem(localStorage.key(i));
      // Writing Emby's keys goes through the script's wrapper, which also records its
      // own copies; drop those afterwards so the store is exactly the snapshot.
      for (const [k, v] of Object.entries(snapshot)) localStorage.setItem(k, v);
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (mine(k) && !(k in snapshot)) localStorage.removeItem(k);
      }
      for (const [k, v] of Object.entries(snapshot)) if (k.startsWith("__emby_fields_fix::")) localStorage.setItem(k, v);
    }, [input.libs, input.snapshot]);
    await page.close();
    return true;
  }, { space, label: start.label, libs: start.libs, snapshot: start.snapshot });
}

console.log(JSON.stringify({ fieldCounts: views && { poster: F?.split(",").length, table: G?.split(",").length, thumb: H?.split(",").length },
  cardLines: views?.closed.cardLines, copyMessage: copied?.message, fail }));
if (fail.length) process.exit(1);
