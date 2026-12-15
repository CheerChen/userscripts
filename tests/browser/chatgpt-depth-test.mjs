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
  // Debug window on (the script reads this flag); removed again in step 3.
  await page.evaluate(() => localStorage.setItem("chatgpt-depth-debug", "1"));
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
    .map((x) => ({ id: x.id, depth: x.badge.textContent, state: x.badge.dataset.depthState })));
  return {
    label: page.label, settledMs, badges,
    detail: requests.filter((u) => /^\/backend-api\/conversations?\/([a-f0-9-]{36}|batch)$/.test(u.pathname)).length,
    // The script's list reads; the sidebar's own ones carry expand=.
    list: requests.filter((u) => u.pathname === "/backend-api/conversations" && !u.searchParams.has("expand")).length,
  };
};

// The debug flag lives in the shared profile's localStorage: always remove it,
// even when a step fails.
const clearDebugFlag = async (input) => {
  const task = await taskSpace(input.space);
  const tab = (await task.tabs()).find((t) => /^https:\/\/chatgpt\.com\//.test(t.url));
  if (!tab) return;
  const page = tab.label ? task.page(tab.label) : await task.adopt(tab.page);
  await page.evaluate(() => localStorage.removeItem("chatgpt-depth-debug"));
};
try {
// 1. Cold or warm, every badge in view settles; compare with an independent count.
const first = await egoRun(loadAndWait, { space, timeout: 50000 });
if (!first.badges.length || !first.list) throw new Error("Missing sidebar badges or initial list request");

const check = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const page = task.page(input.label);
  const results = {}, scan = {};
  for (const id of input.ids) {
    results[id] = await page.evaluate(async (id) => {
      const tok = (await (await fetch("/api/auth/session")).json()).accessToken;
      let answered = false;
      const response = await fetch("/backend-api/conversation/" + id, { headers: { Authorization: "Bearer " + tok } });
      if (!response.ok) throw Error('Reference detail HTTP ' + response.status);
      const d = await response.json();
      if (d.conversation_id !== id) throw Error('Identity mismatch');
      let n = 0;
      for (let cur = d.current_node; cur; cur = d.mapping[cur]?.parent) {
        const m = d.mapping[cur]?.message;
        if (m?.author?.role === 'assistant' && m.status === 'finished_successfully' && m.end_turn && !m.metadata?.is_visually_hidden_from_conversation) answered = true;
        if (m?.author?.role === "user" && !m.metadata?.is_visually_hidden_from_conversation
          && ["text", "multimodal_text"].includes(m.content?.content_type)) n++;
      }
      return n > 1 ? '2+' : n && answered ? '1' : '?';
    }, id);
    await new Promise(r => setTimeout(r, 1000));
  }
  // ChatGPT reveals the Recents actions only while the row is hovered.
  await page.hover('nav [data-app-action-sidebar-section-heading="Recents"] h2');
  await page.click('#depth-open');
  await page.waitForSelector('#depth-panel[open]');
  await page.waitForFunction(() => {
    const panel = document.querySelector('#depth-panel');
    return panel.querySelector('[data-group=older] input:checked')
      && !panel.querySelector('[data-op=more]').hidden;
  }, undefined, {timeout: 25000});
  const pause = async () => {
    if (await page.evaluate(() => {
      const b = document.querySelector('#depth-panel [data-op=scan]');
      return !b.hidden && b.textContent === '暂停';
    })) await page.click('#depth-panel [data-op=scan]');
  };
  await pause();
  const valid = await page.evaluate(async () => {
    const panel = document.querySelector('#depth-panel');
    const open = document.querySelector('nav [data-app-action-sidebar-section-heading="Recents"] #depth-open');
    const native = open?.nextElementSibling;
    if (!open || !native?.matches('button[data-size]') || !open.hasAttribute('data-size')) throw Error('Broom not beside native actions');
    const a = open.getBoundingClientRect(), b = native.getBoundingClientRect();
    if (Math.abs(a.height - b.height) > 0.5 || Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) > 0.5) throw Error('Broom misaligned');
    if (panel.querySelector('[aria-expanded=true],section,[data-group=recent] input:checked')) return false;
    const pages = performance.getEntriesByType('resource').map(e => new URL(e.name))
      .filter(u => u.pathname === '/backend-api/conversations' && u.searchParams.get('limit') === '100');
    if (pages.some(u => Number(u.searchParams.get('offset')) >= 100)) throw Error('Loaded past first page');
    panel.querySelector('[data-group=older] button').click();
    const tok = (await (await fetch('/api/auth/session')).json()).accessToken;
    const {items} = await (await fetch('/backend-api/conversations?offset=0&limit=100&order=updated',
      { headers: {Authorization: 'Bearer ' + tok} })).json();
    let verified = 0;
    for (const line of panel.querySelectorAll('section')) {
      const item = items.find(x => line.querySelector('a').pathname === '/c/' + x.id);
      if (!item) continue;
      if (item.pinned_time || item.gizmo_id || item.is_starred) return false;
      const older = Date.now() - Date.parse(item.update_time) >= 7*86400000;
      if (['recent','older'].includes(line.dataset.group)) {
        if (older !== (line.dataset.group === 'older') || older !== line.querySelector('input').checked) return false;
        verified++;
      }
    }
    const master = () => panel.querySelector('.depth-row[data-group=older] input');
    master().click();
    if (panel.querySelector('section input:checked')) return false;
    master().click();
    return verified > 0 && !!panel.querySelector('section input:checked');
  });
  if (!valid) throw Error('Invalid automatic selection');
  await page.waitForFunction(() => document.querySelector('section[data-group=older] .depth-desc[title]'), undefined, {timeout: 12000});
  const matches = await page.evaluate(async () => {
    const desc = document.querySelector('section[data-group=older] .depth-desc[title]');
    const id = desc.closest('a').pathname.split('/').pop();
    const tok = (await (await fetch('/api/auth/session')).json()).accessToken;
    const response = await fetch('/backend-api/conversation/' + id, {headers:{Authorization:'Bearer ' + tok}});
    if (!response.ok) throw Error('Preview reference HTTP ' + response.status);
    const data = await response.json();
    if (data.conversation_id !== id) return false;
    let prompt;
    for (let node = data.mapping[data.current_node]; node; node = data.mapping[node.parent]) {
      const m = node.message;
      if (m?.author.role === 'user' && !m.metadata?.is_visually_hidden_from_conversation)
        prompt = m.content.parts.filter(x => typeof x === 'string').join(' ').replace(/\s+/g,' ').trim();
    }
    return !!prompt && desc.textContent === (prompt.length > 160 ? prompt.slice(0,160)+'…' : prompt);
  });
  if (!matches) throw Error('First question preview mismatch');
  // Let every visible excerpt land (and persist) before the warm reload.
  await page.waitForFunction(() => {
    const list = document.querySelector('#depth-panel main').getBoundingClientRect();
    return ![...document.querySelectorAll('#depth-panel [data-preview]')].some((el) => {
      const r = el.getBoundingClientRect();
      return r.bottom > list.top && r.top < list.bottom;
    });
  }, undefined, {timeout: 20000});
  await page.click('#depth-panel .depth-row[data-group=older] button');
  // Debug window: shown above the dialog, counting the script's own requests.
  const kinds = () => page.evaluate(() => {
    const d = document.querySelector('#depth-debug');
    if (!d?.matches(':popover-open')) return null;
    const table = Object.fromEntries([...d.querySelector('table').rows].slice(1)
      .map(tr => [tr.cells[0].textContent, Number(tr.cells[1].textContent)]));
    // "已扫描 X / Y": Y − X rows still need a classification request
    // (cached rows count as scanned as soon as they are listed).
    const [scanned, total] = document.querySelector('.depth-progress').textContent.match(/\d+/g).map(Number);
    return { table, pending: total - scanned };
  });
  const before = await kinds();
  if (!before) throw Error('Debug window not shown');
  if (!before.table['列表']) throw Error('Debug window missed list requests');
  await page.click('#depth-panel [data-op=more]');
  await page.waitForFunction(() => !document.querySelector('#depth-panel [data-op=more]').hidden);
  // A lower bound: some batches may already have run by now.
  const pending = (await kinds()).pending;
  // Let the new page's chats classify, then compare request kinds.
  await page.waitForFunction(() => {
    const b = document.querySelector('#depth-panel [data-op=scan]');
    return b.hidden || b.textContent !== '暂停';
  }, undefined, {timeout: 45000}).catch(() => {});
  await pause();
  const after = await kinds();
  const grew = k => (after.table[k] || 0) - (before.table[k] || 0);
  const classified = pending - after.pending;
  scan.classified = classified;
  scan.batch = grew('批量·完整');
  scan.single = grew('单个·两轮') + grew('单个·完整');
  if (classified > 0 && scan.batch < Math.ceil(classified / 10)) throw Error('Scan did not use batch reads');
  if (scan.single > 2) throw Error(`Scan sent ${scan.single} per-chat reads`);
  const offsets = await page.evaluate(() => performance.getEntriesByType('resource').map(e => new URL(e.name))
    .filter(u => u.pathname === '/backend-api/conversations' && u.searchParams.get('limit') === '100')
    .map(u => Number(u.searchParams.get('offset'))).filter(Boolean));
  if (offsets.join() !== '100') throw Error('Expected exactly one additional page');
  await page.click('#depth-panel [data-op=close]');
  return { results, scan };
}, { space, label: first.label, ids: first.badges.slice(0, 8).map((b) => b.id) });

const fail = [];
const compared = Object.keys(check.results);
const mismatched = compared.filter((id) => first.badges.find((b) => b.id === id).depth !== check.results[id]);
if (mismatched.length) fail.push(`${mismatched.length}/${compared.length} badges differ from the independent depth`);

// 2. Warm reload: cached and unchanged, so no detail request at all.
const warm = await egoRun(loadAndWait, { space, timeout: 20000 });
if (warm.detail !== 0) fail.push(`warm reload sent ${warm.detail} detail requests`);
if (warm.list < 1 || warm.list > 2) fail.push(`warm reload sent ${warm.list} list requests`);

// 3. Persisted prompt excerpts: after the reload, expanding the older group
// shows prompts at once and sends no conversation-detail request.
const cachedPrompts = await egoRun(async (input) => {
  const task = await taskSpace(input.space);
  const page = task.page(input.label);
  await page.cdp("Network.enable");
  await page.events();
  await page.hover('nav [data-app-action-sidebar-section-heading="Recents"] h2');
  await page.click("#depth-open");
  await page.waitForSelector("#depth-panel .depth-row[data-group=older]");
  await page.click("#depth-panel .depth-row[data-group=older] button");
  await page.waitForTimeout(2500);
  const state = await page.evaluate(() => ({
    shown: document.querySelectorAll("section[data-group=older] .depth-desc[title]").length,
    loading: document.querySelectorAll("section[data-group=older] .depth-desc[data-preview]").length,
  }));
  const detail = (await page.events())
    .filter((e) => e.method === "Network.requestWillBeSent")
    .map((e) => new URL(e.params.request.url).pathname)
    .filter((p) => /^\/backend-api\/conversations?\/([a-f0-9-]{36}|batch)$/.test(p)).length;
  await page.cdp("Network.disable");
  await page.click("#depth-panel [data-op=close]");
  await page.evaluate(() => localStorage.removeItem("chatgpt-depth-debug"));
  return { ...state, detail };
}, { space, label: warm.label });
if (!cachedPrompts.shown) fail.push("no cached prompt excerpt shown after reload");
if (cachedPrompts.detail) fail.push(`expanding after reload sent ${cachedPrompts.detail} detail requests`);

if (fail.length) throw new Error("ChatGPT depth check failed: " + fail.join("; "));
console.log(JSON.stringify({
  sourceHash: "matched",
  badges: first.badges.length,
  compared: compared.length,
  firstLoad: { settledMs: first.settledMs, detailRequests: first.detail, listRequests: first.list },
  warmReload: { settledMs: warm.settledMs, detailRequests: warm.detail, listRequests: warm.list },
  cachedPrompts,
  dialogScan: check.scan,
}));
} finally {
  await egoRun(clearDebugFlag, { space }).catch(() => {});
}
