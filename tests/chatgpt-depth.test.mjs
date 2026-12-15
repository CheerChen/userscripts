import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise production classification and mutation guards without a browser or network.
const source = readFileSync(new URL('../chatgpt-conversation-depth.user.js', import.meta.url), 'utf8');
const segment = (from, to) => source.slice(source.indexOf(from), source.indexOf(to, source.indexOf(from)));
const day = 86400000;
const user = { author: {role:'user'}, content:{content_type:'text'} };
const reply = { author:{role:'assistant'}, status:'finished_successfully', end_turn:true, recipient:'all', content:{parts:['ok']} };
const page = (messages, previous = false) => ({ messages, page_info:{has_previous_page:previous, has_next_page:false} });
function full(messages) {
  const mapping = {};
  messages.forEach((message, i) => { mapping[i+1] = {message, parent:i ? String(i) : null, children:[]}; });
  return {conversation_id:'a', update_time:100, is_archived:false, current_node:String(messages.length), mapping};
}
// The write path: list pages, /conversations/batch and one PATCH per chat.
// `patch(id, attempt)` returns the response or throws; `batch`/`list` override
// the fresh state per id (null drops the entry).
function fixture({ ids = ['a'], batch = () => ({}), list = () => ({}), patch = () => ({success:true}) } = {}) {
  const rows = new Map(ids.map(id => [id, {id, is_archived:false, update_time:100, result:{kind:'1', detailTime:100000}}]));
  const writes = [], calls = {list:0, batch:0, patch:0}, tries = {};
  const fresh = (id, over) => { const o = over(id); return o === null ? null : {id, update_time:100, is_archived:false, ...o}; };
  const context = { location:{pathname:'/'}, rows, Date:{now:()=>100000+7*day}, offset:100, PAGE_SIZE:100, BATCH_MAX:10,
    api:async (path, body, guard, method) => {
      if (path.startsWith('conversations?')) { calls.list++; return {items: ids.map(id => fresh(id, list)).filter(Boolean)}; }
      if (path === 'conversations/batch') {
        calls.batch++;
        assert.equal(method, 'POST');
        assert.ok(body.conversation_ids.length <= 10);
        assert.equal(body.include_full_history, false);
        return body.conversation_ids.map(id => fresh(id, batch)).filter(Boolean);
      }
      const id = path.split('/')[1];
      calls.patch++;
      assert.ok(guard());
      tries[id] = (tries[id] || 0) + 1;
      writes.push(id + ':' + JSON.stringify(body));
      return patch(id, tries[id]);
    }, render(){}, record(r,result){r.result=result;}, stopping:false, notice:'' };
  vm.runInNewContext(segment('const DAY =','const sleep =') + segment('// Writes go one by one', 'async function execute('), context);
  return {context, row: rows.get(ids[0]), rows, writes, calls};
}
const http = status => { throw Object.assign(Error('HTTP ' + status), {status}); };

test('two turns distinguish tools, history, failure and incomplete replies', () => {
  const {classify} = fixture().context;
  assert.equal(classify(page([user,{author:{role:'tool'}},reply])).kind,'1');
  assert.equal(classify(page([user,reply],true)).kind,'2+');
  assert.equal(classify(full([user,reply,user]),true).kind,'2+');
  assert.equal(classify(full([user]),true).kind,'?');
  assert.equal(classify(full([user,{...reply,status:'failed'}]),true).kind,'0');
  assert.equal(classify(full([user,{...reply,status:'in_progress'}]),true).kind,'?');
  assert.equal(classify({}).kind,'?');
});

test('preview uses visible user text, not tool output or attachment identifiers', () => {
  const {classify} = fixture().context;
  const q = {...user, content:{content_type:'multimodal_text', parts:['  first\n', {asset_pointer:'private'}, ' question ']}};
  const hidden = {...user, metadata:{is_visually_hidden_from_conversation:true}};
  assert.equal(classify(page([hidden,q,reply])).desc, 'first question');
  assert.equal(classify(full([q,reply]),true).desc, 'first question');
  assert.equal(classify(page([q,reply],true)).desc, undefined);
  q.content.parts = [{asset_pointer:'private'}];
  assert.equal(classify(page([q,reply])).desc, '仅附件');
});

test('persist only classification and first-prompt excerpt', () => {
  const saved = {};
  const {context} = fixture();
  const row = {id:'a', update_time:100};
  Object.assign(context, { rows:new Map([['a',row]]), GM_setValue:(k,v)=>{saved[k]=v;}, cacheKey:id=>'k:'+id, render(){} });
  vm.runInContext(segment('function record(', 'async function inspect('), vm.createContext(context));
  const data = full([{...user, content:{content_type:'text', parts:['q'.repeat(300)]}}, reply]);
  context.record(row, context.classify(data, true), data);
  assert.deepEqual(Object.keys(saved['k:a']).sort(), ['desc','detailTime','kind','reason','rules','v']);
  assert.equal(saved['k:a'].desc.length, 161);
  context.record(row, {kind:'?', reason:'HTTP 429'});
  assert.equal(saved['k:a'].kind, '1');
  const unanswered = full([user]);
  context.record(row, context.classify(unanswered, true), unanswered);
  assert.equal(saved['k:a'].kind, '?', 'a structural unknown from a fetched response is cached');
});

test('only the branch on screen counts: edits elsewhere do not make a chat ambiguous', () => {
  const {classify} = fixture().context;
  const edited = full([user, reply]);
  edited.mapping[1].children = ['2', '3'];
  edited.mapping[3] = {message:{...user}, parent:'1', children:[]};
  assert.equal(classify(edited, true).kind, '1');
  assert.equal(classify(page([{...user, metadata:{has_versions:true}}, reply])).kind, '1');
});

// inspectBatch(): one /conversations/batch read with full history per ten chats.
function batchFixture(respond) {
  const recorded = [], retry = new Set(), calls = [];
  const context = { retry, unknown:reason => ({kind:'?', reason}),
    record(row, result, data) { recorded.push({id:row.id, kind:result.kind, desc:result.desc, data}); row.result = result; },
    api:async (path, body, guard, method, timeout) => { calls.push({path, body, method, timeout}); return respond(body.conversation_ids, calls.length); } };
  vm.runInNewContext(segment('const DAY =','const sleep =') + segment('// Bulk reads for the cleanup dialog', '// Reuse native reads'), context);
  return {context, recorded, retry, calls};
}
const item = (id, messages) => ({...full(messages), id, conversation_id:undefined});

test('batch read classifies ten at a time with the first prompt and falls back for missing chats', async () => {
  const q = {...user, content:{content_type:'text', parts:['first question']}};
  const {context, recorded, retry, calls} = batchFixture(ids => ids.filter(id => id !== 'c').map(id => item(id, id === 'b' ? [q, reply, user, reply] : [q, reply])));
  await context.inspectBatch(['a','b','c'].map(id => ({id})));
  assert.deepEqual(calls.map(c => [c.path, c.method, c.timeout, c.body.include_full_history]), [['conversations/batch','POST',60000,true]]);
  assert.deepEqual(recorded.map(r => [r.id, r.kind, r.desc]), [['a','1','first question'], ['b','2+',undefined]]);
  assert.equal(recorded[0].data.conversation_id, 'a', 'batch items carry id, normalised for record()');
  assert.deepEqual([...retry], ['c'], 'a chat the response omits is fetched one by one');
});

test('batch rate limits retry, then pause the scan; known results are never overwritten', async () => {
  const {context, recorded} = batchFixture(() => { throw Object.assign(Error('HTTP 429'), {status:429}); });
  const rows = [{id:'a'}, {id:'b', result:{kind:'1'}}];
  for (let i = 0; i < 2; i++) await context.inspectBatch(rows);
  assert.equal(vm.runInContext('batchPaused', vm.createContext(context)), '');
  await context.inspectBatch(rows);
  assert.equal(vm.runInContext('batchPaused', context), 'HTTP 429');
  assert.equal(recorded.length, 0);
  const rejected = batchFixture(() => { throw Object.assign(Error('HTTP 422'), {status:422}); });
  await rejected.context.inspectBatch(rows);
  assert.deepEqual(rejected.recorded.map(r => [r.id, r.kind]), [['a','?']]);
  assert.equal(rows[1].result.kind, '1');
  assert.equal(rows[1].previewFailed, true);
});

test('cached ? from older rules is classified again; other cached results are kept', () => {
  const store = {
    'k:old': {kind:'?', reason:'存在其他对话分支', v:100000},
    'k:new': {kind:'?', reason:'未确认回答完成', v:100000, rules:2},
    'k:one': {kind:'1', v:100000},
  };
  const {context} = fixture();
  Object.assign(context, { rows:new Map(), legacy:{}, cacheKey:id => 'k:' + id, GM_getValue:k => store[k] ?? null });
  vm.runInContext(segment('function remember(', 'function record('), vm.createContext(context));
  const kinds = ['old', 'new', 'one'].map(id => context.remember({id, update_time:100}).result?.kind ?? null);
  assert.deepEqual(kinds, [null, '?', '1']);
});

test('7 days inclusive; failures and unknowns never preselected', () => {
  const {context,row} = fixture();
  assert.equal(context.automatic(row),true);
  row.update_time++;
  assert.equal(context.automatic(row),false);
  row.update_time--;
  for (const kind of ['0','2+','?']) {
    row.result.kind = kind;
    assert.equal(context.automatic(row),false);
  }
});

test('skip changed, archived, protected and missing chats without writing', async () => {
  const cases = [
    {batch:() => null}, {batch:() => ({id:'b'})}, {batch:() => ({is_archived:true})}, {batch:() => ({update_time:100.003})},
    {list:() => null}, {list:() => ({update_time:101})}, {list:() => ({pinned_time:1})},
    {list:() => ({is_starred:true})}, {list:() => ({gizmo_id:'project'})}, {list:() => ({is_archived:true})},
  ];
  for (const change of cases) {
    const {context, row, writes} = fixture(change);
    await context.perform([row], true);
    assert.equal(writes.length, 0, JSON.stringify(change, (k, v) => typeof v === 'function' ? String(v) : v));
    assert.match(context.notice, /跳过 1/);
  }
  const {context, row} = fixture({batch:() => ({update_time:100.0015})});
  await context.perform([row], false);
  assert.match(context.notice, /成功 1/, 'sub-millisecond clock noise is not a change');
  context.location.pathname = '/c/a';
  assert.equal(context.eligible(fixture().row), false);
});

test('archive and delete send distinct payloads; re-check costs one list read and one batch per ten', async () => {
  for (const remove of [false, true]) {
    const ids = Array.from({length:23}, (_, i) => 'c' + i);
    const {context, rows, writes, calls} = fixture({ids});
    await context.perform([...rows.values()], remove);
    assert.equal(writes.length, 23);
    assert.ok(writes.every(w => w.endsWith(JSON.stringify(remove ? {is_visible:false} : {is_archived:true}))));
    assert.deepEqual(calls, {list:1, batch:3, patch:23});
    assert.match(context.notice, /成功 23/);
  }
});

test('rate limits retry the same chat instead of ending the batch', async () => {
  const {context, rows, writes} = fixture({ids:['a','b','c'], patch:(id, n) => id === 'b' && n < 3 ? http(429) : {success:true}});
  await context.perform([...rows.values()], false);
  assert.deepEqual(writes.map(w => w.split(':')[0]), ['a','b','b','b','c']);
  assert.match(context.notice, /成功 3 · 跳过 0 · 失败 0 · 剩余 0/);
});

test('non-retryable errors fail one chat and continue; three in a row stop with the reason', async () => {
  let r = fixture({ids:['a','b','c'], patch:id => id === 'b' ? http(404) : {success:true}});
  await r.context.perform([...r.rows.values()], false);
  assert.match(r.context.notice, /成功 2 · 跳过 0 · 失败 1 · 剩余 0/);
  r = fixture({ids:['a','b','c','d','e'], patch:() => http(429)});
  await r.context.perform([...r.rows.values()], false);
  assert.equal(r.writes.length, 3);
  assert.match(r.context.notice, /成功 0 · 跳过 0 · 失败 1 · 剩余 4 · 已停止：被限流（HTTP 429）/);
  r = fixture({ids:['a','b'], patch:() => ({})});
  await r.context.perform([...r.rows.values()], true);
  assert.match(r.context.notice, /成功 0 · 跳过 0 · 失败 2 · 剩余 0/, 'unconfirmed results are failures');
});
