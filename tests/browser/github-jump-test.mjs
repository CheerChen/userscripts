import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for github-repo-jump.user.js. Runs against a public
// organization and a public user by default; pass another organization to test
// one the browser session can see privately. The user's list is checked against
// the public REST API, so pass a user whose repositories are all public to you.
// Output is counts/status only, never repo names.
//
//   npm run test:github -- <ego-space-id> [organization] [user]
const space = Number(process.argv[2]);
const org = process.argv[3] || "cli";
const user = process.argv[4] || "mojombo";
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:github -- <ego-space-id> [organization] [user]");

const file = "github-repo-jump.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await egoRun(installed, {
  space,
  name: "GitHub 仓库快速跳转",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

// Each step runs in its own ego process; these helpers are inlined per step
// because egoRun serializes only the step function.
const helpers = `
  const ROOT = '[data-gh-repo-jump="root"]';
  const state = (page) => page.evaluate(() => {
    const r = document.querySelector('[data-gh-repo-jump="root"]');
    if (!r) return null;
    return { state: r.dataset.state, count: Number(r.dataset.count || 0),
      items: [...r.querySelectorAll(".ghrj-item")].map((a) => a.dataset.repo.split("/")[1]),
      selected: r.querySelector('.ghrj-item[aria-selected="true"]')?.dataset.repo.split("/")[1] ?? null,
      focused: document.activeElement?.classList.contains("ghrj-input") ?? false };
  });
  const press = async (page) => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press("j");
    await page.waitForSelector("loc=css:" + ROOT + '[data-state="ready"]', { timeout: 30000 });
  };
  const query = async (page, q) => {
    await page.fill(".ghrj-input", q);
    await page.waitForFunction((q) => document.querySelector(".ghrj-input")?.value === q, q, { timeout: 3000 });
    return state(page);
  };
`;
const step = (body) => new Function("return " + `async (input) => { ${helpers} ${body} }`)();

// 1. Open an organization repository page; fetch the full list independently.
const start = await egoRun(step(`
  const task = await taskSpace(input.space);
  const page = await task.newPage();
  const fetchAll = async (org) => {
    const get = (p) => page.fetch("/orgs/" + org + "/repositories?page=" + p, { headers: { accept: "application/json" }, timeout: 20000 })
      .then((r) => { if (!r.ok) throw new Error("org list HTTP " + r.status); return JSON.parse(r.body).payload.orgReposPageRoute; });
    await page.goto("https://github.com/" + org);
    const first = await get(1);
    const rest = await Promise.all(Array.from({ length: first.pageCount - 1 }, (_, i) => get(i + 2)));
    return { total: first.repositoryCount, names: [first, ...rest].flatMap((r) => r.repositories.map((x) => x.name)) };
  };
  const list = await fetchAll(input.org);
  if (list.names.length < 3) throw new Error("Organization needs at least three repositories");
  // Target: the longest multi-word name, so typo and acronym queries are meaningful.
  const words = (n) => n.split(/[-_.]+/).filter(Boolean);
  const target = [...list.names].sort((a, b) => words(b).length - words(a).length || b.length - a.length)[0];
  const other = list.names.find((n) => n !== target);
  await page.goto("https://github.com/" + input.org + "/" + other);
  await page.waitForLoadState();
  return { label: page.label, total: list.total, names: list.names, target, other };
`), { space, org });
const { label, target, other } = start;
const fail = [];

// 2. Hotkey, completeness, ranking, typo, acronym, keyboard selection, Escape.
const search = await egoRun(step(`
  const page = (await taskSpace(input.space)).page(input.label);
  await press(page);
  const opened = await state(page);
  const exact = await query(page, input.target);
  const typo = input.target.length >= 6 ? input.target.slice(0, 3) + input.target.slice(4) : null;
  const typoResult = typo ? await query(page, typo) : null;
  const words = input.target.split(/[-_.]+/).filter(Boolean);
  const acronym = words.length >= 2 ? words.map((w) => w[0]).join("").toLowerCase() : null;
  const acronymResult = acronym ? await query(page, acronym) : null;
  const none = await query(page, "zz" + "qx".repeat(8));
  await page.fill(".ghrj-input", "");
  await page.waitForFunction(() => document.querySelectorAll(".ghrj-item").length > 1, undefined, { timeout: 3000 });
  const first = (await state(page)).selected;
  await page.keyboard.press("ArrowDown");
  const second = (await state(page)).selected;
  await page.keyboard.press("ArrowUp");
  const back = (await state(page)).selected;
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector('[data-gh-repo-jump="root"]'), undefined, { timeout: 3000 });
  return { opened, exactTop: exact.items[0], typoRank: typo ? typoResult.items.indexOf(input.target) : -2,
    acronymRank: acronym ? acronymResult.items.indexOf(input.target) : -2, noneState: none.items.length,
    selection: { first, second, back } };
`), { space, label, target });
if (!search.opened.focused) fail.push("input not focused on open");
if (search.opened.count !== start.names.length) fail.push("list count differs from independently fetched repositories");
if (start.total !== start.names.length) fail.push("independent fetch incomplete");
// Visits outrank unvisited repositories; earlier personal history may rank others higher still.
if (!search.opened.items.slice(0, 5).includes(other)) fail.push("visited repository not in top 5 on empty query");
if (search.exactTop !== target) fail.push("exact name is not the top result");
if (search.typoRank !== -2 && (search.typoRank < 0 || search.typoRank > 2)) fail.push("typo query misses target in top 3");
if (search.acronymRank !== -2 && (search.acronymRank < 0 || search.acronymRank > 4)) fail.push("acronym query misses target in top 5");
if (search.noneState !== 0) fail.push("nonsense query returned results");
if (!(search.selection.first && search.selection.second && search.selection.first !== search.selection.second && search.selection.back === search.selection.first))
  fail.push("arrow-key selection broken");

// 3. j typed into a text field stays text; Cmd+Enter opens a new tab; Enter navigates.
const jump = await egoRun(step(`
  const task = await taskSpace(input.space);
  const page = task.page(input.label);
  await page.evaluate(() => { const i = document.createElement("input"); i.id = "ghrj-probe"; document.body.prepend(i); });
  await page.focus("#ghrj-probe");
  await page.keyboard.press("j");
  const typed = await page.evaluate(() => ({ value: document.getElementById("ghrj-probe").value, overlay: !!document.querySelector('[data-gh-repo-jump="root"]') }));
  await page.evaluate(() => document.getElementById("ghrj-probe").remove());

  await press(page);
  await query(page, input.target);
  const popupPromise = page.waitForEvent("popup", { timeout: 10000 });
  await page.keyboard.press("ControlOrMeta+Enter");
  const popup = await popupPromise;
  await popup.waitForURL((u) => u.pathname.toLowerCase() === ("/" + input.org + "/" + input.target).toLowerCase(), { timeout: 15000 }).catch(() => {});
  const popupPath = new URL(await popup.url()).pathname.toLowerCase();
  await popup.close();
  const stillOpen = !!(await state(page));

  await query(page, input.target);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => u.pathname.toLowerCase() === ("/" + input.org + "/" + input.target).toLowerCase(), { timeout: 20000 });
  await page.waitForLoadState();
  await page.waitForTimeout(1500);
  await press(page);
  const after = await state(page);
  await page.keyboard.press("Escape");
  return { typed, popupPath, stillOpen, afterTop: after.items, afterCount: after.count };
`), { space, label, target, org });
if (jump.typed.value !== "j" || jump.typed.overlay) fail.push("hotkey fired inside a text field");
if (jump.popupPath !== `/${org}/${target}`.toLowerCase()) fail.push("Cmd+Enter did not open the repository in a new tab");
if (!jump.stillOpen) fail.push("overlay closed after Cmd+Enter");
if (!jump.afterTop.slice(0, 5).includes(target)) fail.push("just-visited repository not in top 5 after navigation");
if (jump.afterCount !== start.names.length) fail.push("list lost after navigation");

// 4. Other page types: the hotkey opens everywhere; without an owner in the URL
// (home, notifications) the last organization is used.
const pages = await egoRun(step(`
  const page = (await taskSpace(input.space)).page(input.label);
  const out = [];
  for (const path of ["/", "/notifications", "/" + input.org + "/" + input.target + "/issues", "/" + input.org + "/" + input.target + "/pulls"]) {
    await page.goto("https://github.com" + path);
    await page.waitForLoadState();
    await page.waitForTimeout(1000);
    let result = { state: "missing" };
    try {
      await press(page);
      result = await page.evaluate(() => { const r = document.querySelector('[data-gh-repo-jump="root"]');
        return { state: r.dataset.state, scope: r.querySelector(".ghrj-scope").textContent, count: Number(r.dataset.count) }; });
      await page.keyboard.press("Escape");
    } catch {}
    out.push(result);
  }
  await page.close();
  return out;
`), { space, label, target, org });
for (const p of pages)
  if (p.state !== "ready" || p.scope.toLowerCase() !== `${org} /`.toLowerCase() || p.count !== start.names.length)
    fail.push("hotkey or organization fallback failed on another page type");

// 5. User accounts: the profile, one of the user's repositories, and then a page
// without an owner, which now falls back to that user. Compared with the REST API.
const apiNames = [];
for (let p = 1; p <= 20; p++) {
  const res = await fetch(`https://api.github.com/users/${user}/repos?type=owner&per_page=100&page=${p}`,
    { headers: { accept: "application/vnd.github+json" } });
  if (!res.ok) throw new Error("REST API HTTP " + res.status);
  const batch = await res.json();
  apiNames.push(...batch.map((r) => r.name));
  if (batch.length < 100) break;
}
const userRepo = [...apiNames].sort()[0];
const users = await egoRun(step(`
  const page = await (await taskSpace(input.space)).newPage();
  const out = [];
  for (const path of ["/" + input.user, "/" + input.user + "/" + input.userRepo, "/"]) {
    await page.goto("https://github.com" + path);
    await page.waitForLoadState();
    await page.waitForTimeout(1000);
    let result = { state: "missing" };
    try {
      await press(page);
      result = await page.evaluate(() => { const r = document.querySelector('[data-gh-repo-jump="root"]');
        return { state: r.dataset.state, scope: r.querySelector(".ghrj-scope").textContent, count: Number(r.dataset.count),
          names: [...r.querySelectorAll(".ghrj-item")].map((a) => a.dataset.repo.split("/")[1]) }; });
      await page.keyboard.press("Escape");
    } catch {}
    out.push(result);
  }
  await page.close();
  return out;
`), { space, user, userRepo });
const apiSet = new Set(apiNames.map((n) => n.toLowerCase()));
for (const u of users)
  if (u.state !== "ready" || u.scope.toLowerCase() !== `${user} /`.toLowerCase() || u.count !== apiNames.length)
    fail.push("user account list missing, mis-scoped, or incomplete");
if (users[0].names?.some((n) => !apiSet.has(n.toLowerCase()))) fail.push("user list contains repositories the user does not own");

if (fail.length) throw new Error("GitHub repo jump check failed: " + [...new Set(fail)].join("; "));
console.log(JSON.stringify({
  sourceHash: "matched",
  repositories: start.names.length,
  typo: search.typoRank === -2 ? "skipped (short name)" : `rank ${search.typoRank + 1}`,
  acronym: search.acronymRank === -2 ? "skipped (single word)" : `rank ${search.acronymRank + 1}`,
  frecency: "verified", textFieldGuard: "verified", newTab: "verified", navigation: "verified",
  otherPages: pages.length,
  userRepositories: apiNames.length, userPages: users.length,
}));
