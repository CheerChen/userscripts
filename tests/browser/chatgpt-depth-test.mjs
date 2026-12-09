import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { control, root } from "../../tools/scriptcat.mjs";
import { egoRun, installed } from "./ego-test.mjs";

// Real-page regression for chatgpt-conversation-depth.user.js. Needs a
// logged-in chatgpt.com page (any) and the ScriptCat options page in the space.
//   1. Every badge in view matches an independently computed depth (visible
//      branch from current_node) and turns fresh.
//   2. A reload with a warm cache sends no conversation-detail request; the
//      list read stays within one or two requests.
// Read-only towards ChatGPT. Output is counts only, never titles or ids.
//
//   npm run test:chatgpt-depth -- <ego-space-id>
const space = Number(process.argv[2]);
if (!Number.isInteger(space) || space < 1)
  throw new Error("Usage: npm run test:chatgpt-depth -- <ego-space-id>");

const file = "chatgpt-conversation-depth.user.js";
const source = await readFile(resolve(root, file), "utf8");
const hash = createHash("sha256").update(source).digest("hex");
await control("sync", { file });
const loaded = await egoRun(installed, {
  space,
  name: "ChatGPT 对话深度标记",
  version: source.match(/^\/\/\s*@version\s+(\S+)/m)[1],
  expected: hash,
});
if (loaded.hash !== hash) throw new Error("Installed source differs from repository");

// Loads chatgpt.com with network events on, waits until every badge in view is
// fresh, and returns the badges plus the backend requests made meanwhile.
const loadAndWait = async (input) => {
  const task = await taskSpace(input.space);
  const tab = (await task.tabs()).find((t) => /^https:\/\/chatgpt\.com\//.test(t.url));
  if (!tab) throw new Error("Open a logged-in chatgpt.com page in this task space");
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  await page.cdp("Network.enable");
  await page.events();
  await page.goto("https://chatgpt.com/", { timeout: 30000 });
  const t0 = Date.now();
  await page.waitForFunction(() => !!document.querySelector("nav a[href*='/c/']"), undefined, { timeout: 30000 });
  await page.waitForFunction(() => {
    // In view = inside the viewport and every scrolling ancestor's box, as
    // IntersectionObserver sees it.
    const inView = (el) => {
      const r = el.getBoundingClientRect();
      if (!r.height || r.bottom <= 0 || r.top >= innerHeight) return false;
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (!/(auto|scroll|hidden)/.test(getComputedStyle(p).overflowY)) continue;
        const c = p.getBoundingClientRect();
        if (r.bottom <= c.top || r.top >= c.bottom) return false;
      }
      return true;
    };
    const links = [...document.querySelectorAll("nav a[href*='/c/']")].filter(inView);
    return links.length > 0 && links.every((a) => a.querySelector("[data-depth-badge]")?.dataset.depthState === "fresh");
  }, undefined, { timeout: input.timeout });
  const settledMs = Date.now() - t0;
  await page.waitForTimeout(3000); // anything queued late still shows up below
  const requests = (await page.events())
    .filter((e) => e.method === "Network.requestWillBeSent")
    .map((e) => new URL(e.params.request.url))
    .filter((u) => u.pathname.startsWith("/backend-api/conversation"));
  await page.cdp("Network.disable");
  const badges = await page.evaluate(() => [...document.querySelectorAll("nav a[href*='/c/']")]
    .map((a) => ({ id: a.getAttribute("href").match(/\/c\/([a-f0-9-]{36})/)?.[1], badge: a.querySelector("[data-depth-badge]") }))
    .filter((x) => x.id && x.badge)
    .map((x) => ({ id: x.id, depth: Number(x.badge.textContent), state: x.badge.dataset.depthState })));
  return {
    label: page.label, settledMs, badges,
    detail: requests.filter((u) => /^\/backend-api\/conversation\/[a-f0-9-]{36}$/.test(u.pathname)).length,
    // The script's list reads; the sidebar's own ones carry expand=.
    list: requests.filter((u) => u.pathname === "/backend-api/conversations" && !u.searchParams.has("expand")).length,
  };
};

// 1. Cold or warm, every badge in view settles; compare with an independent count.
const first = await egoRun(loadAndWait, { space, timeout: 50000 });
if (!first.badges.length) throw new Error("No badges rendered");

const check = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const page = task.page(input.label);
  return page.evaluate(async (ids) => {
    const tok = (await (await fetch("/api/auth/session")).json()).accessToken;
    const out = {};
    for (const id of ids) {
      const d = await (await fetch("/backend-api/conversation/" + id, { headers: { Authorization: "Bearer " + tok } })).json();
      let n = 0;
      for (let cur = d.current_node; cur; cur = d.mapping[cur]?.parent) {
        const m = d.mapping[cur]?.message;
        if (m?.author?.role === "user" && !m.metadata?.is_visually_hidden_from_conversation
          && ["text", "multimodal_text"].includes(m.content?.content_type)) n++;
      }
      out[id] = n;
      await new Promise((r) => setTimeout(r, 1000));
    }
    return out;
  }, input.ids);
}, { space, label: first.label, ids: first.badges.slice(0, 8).map((b) => b.id) });

const fail = [];
const compared = Object.keys(check);
const mismatched = compared.filter((id) => first.badges.find((b) => b.id === id).depth !== check[id]);
if (mismatched.length) fail.push(`${mismatched.length}/${compared.length} badges differ from the independent depth`);

// 2. Warm reload: cached and unchanged, so no detail request at all.
const warm = await egoRun(loadAndWait, { space, timeout: 20000 });
if (warm.detail !== 0) fail.push(`warm reload sent ${warm.detail} detail requests`);
if (warm.list < 1 || warm.list > 2) fail.push(`warm reload sent ${warm.list} list requests`);

if (fail.length) throw new Error("ChatGPT depth check failed: " + fail.join("; "));
console.log(JSON.stringify({
  sourceHash: "matched",
  badges: first.badges.length,
  compared: compared.length,
  firstLoad: { settledMs: first.settledMs, detailRequests: first.detail, listRequests: first.list },
  warmReload: { settledMs: warm.settledMs, detailRequests: warm.detail, listRequests: warm.list },
}));
