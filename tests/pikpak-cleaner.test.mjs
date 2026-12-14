import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the production classifier without starting the userscript or touching a drive.
const source = await readFile(new URL('../pikpak-cleaner.user.js', import.meta.url), 'utf8');
const { analyze, reconcileTrash, driveSnapshot, usageIndex } = vm.runInNewContext(
  source.slice(source.indexOf('const MiB ='), source.indexOf('function folderPath')) +
    '\n({ analyze, reconcileTrash, driveSnapshot, usageIndex })', { tr: cn => cn });
const domain = 'a b c 9 2 .c o m.mp4';
const slogan = '李 老 师 强 力 推 荐.mp4';
function scan(names, { size = 1024, notAd = [] } = {}) {
  return analyze(names.map((name, i) => ({ id: String(i), parent_id: String(i + 10), kind: 'drive#file', name, size: String(size), hash: 'same' })), { adHashes: [], trashed: [], notAd });
}

test('spaced domain takes priority over duplicate video; slogan needs only one copy', () => {
  const result = scan([domain, domain]);
  assert.equal(result.ads[0].copies.length, 2);
  assert.equal(result.dups.length, 0);
  assert.equal(scan([slogan]).ads.length, 1);
  assert.equal(scan(['ａ　ｂ　ｃ．Ｃ Ｏ Ｍ.mp4']).ads.length, 1);
});

test('normal titles, size limit and explicit exceptions stay protected', () => {
  assert.equal(scan(['我 的 旅 行.mp4']).suspects.length, 1);
  assert.equal(scan(['旅行强力推荐.mp4']).ads.length, 0);
  assert.equal(scan([domain], { size: 100 * 2 ** 20 + 1 }).ads.length, 0);
  assert.equal(scan([slogan], { notAd: ['same'] }).ads.length, 0);
});

const folder = (id, parent_id = '', name = id) => ({ kind: 'drive#folder', id, parent_id, name });
const file = (id, parent_id, name = 'clip.mp4', hash = 'video', size = '200000000') =>
  ({ kind: 'drive#file', id, parent_id, name, hash, size });
const prefs = { trashed: [], adHashes: [], notAd: [] };

test('disk usage rolls up live copies, not cached folder sizes or pending trash', () => {
  const rows = [file('x', 'b'), folder('b', 'a'), file('y', 'a'), { ...folder('a'), size: '42' },
    folder('empty'), file('zero', '', 'zero', 'z', '0'), file('top', '', 'doc', 'd', '78'),
    { ...file('trash', 'a'), trashed: true }, folder('gone'), file('hidden', 'gone')];
  const { live } = driveSnapshot(rows, { ...prefs, trashed: [{ id: 'gone', reason: 'folder', descendants: ['hidden'] }] });
  const index = usageIndex(live);
  assert.equal(index.get('').bytes, 400000078);
  assert.equal(index.get('').count, 4);
  assert.equal(index.get('a').bytes, 400000000);
  assert.equal(index.get('b').count, 1);
  assert.equal(index.get('empty').bytes, 0);
  assert.equal(index.get('').children[0].id, 'a');
  assert.equal(index.get('').children[1].id, 'top');
});

test('disk usage rejects incomplete and cyclic indexes instead of reporting partial totals', () => {
  assert.throws(() => usageIndex([file('orphan', 'absent')]));
  assert.throws(() => usageIndex([folder('a', 'b'), folder('b', 'a')]));
  assert.throws(() => usageIndex([folder('a'), folder('a')]));
});

test('folder keepers prefer unnumbered names, then the oldest within that tier', () => {
  const keep = names => analyze(names.flatMap((name, i) => [
    { ...folder(String(i), '', name), created_time: String(i) },
    file('v' + i, String(i)),
  ]), prefs).folders[0].keep;
  assert.equal(keep(['Set (1)', 'Set（２） ', 'Set（ 3 ）', 'Set', 'Other']), '3');
  assert.equal(keep(['Set (2)', 'Set（1）']), '0');
  assert.equal(keep(['Set (1) extras', 'Set']), '0');
});

test('outermost identical trees win, including non-video files and empty directories', () => {
  const rows = ['a', 'b', 'c'].flatMap(id => [
    folder(id), folder(id + 's', id, 'sub'), folder(id + 'e', id, 'empty'),
    file(id + 'v', id + 's'), file(id + 't', id, 'notes.txt', 'text', '54'),
  ]);
  const result = analyze(rows, prefs);
  assert.equal(result.folders.length, 1);
  assert.equal(result.folders[0].copies.length, 3);
  assert.equal(result.folders[0].keep, 'a');
  assert.equal(result.dups.length, 0);
  assert.equal(result.reclaim, 400000108);
});

test('missing hashes, extra files or empty directories, different names, sizes and hashes prevent folder matches', () => {
  const base = [folder('a'), folder('b'), file('v1', 'a'), file('v2', 'b')];
  for (const extra of [
    [folder('empty', 'a')], [file('x', 'a')],
    ...[['x', ''], ['y', 'text'], ['x', 'different'], ['x', 'text', '5']].map(([name, hash, size]) =>
      [file('n1', 'a', 'x', 'text'), file('n2', 'b', name, hash, size)]),
  ]) {
    const result = analyze([...base, ...extra], prefs);
    assert.equal(result.folders.length, 0);
    assert.equal(result.dups.length, 1);
  }
});

test('count bundled ads once, and hide children of a pending folder from the mirror', () => {
  const rows = ['a', 'b'].flatMap(id => [folder(id), file(id + 'v', id), file(id + 'ad', id, domain, 'ad', '20')]);
  const result = analyze(rows, prefs);
  assert.equal(result.reclaim, 200000040);
  const after = analyze(rows, { ...prefs, trashed: [{ id: 'b', reason: 'folder', descendants: ['bv', 'bad'], size: 200000020 }] });
  assert.equal(after.folders.length, 0);
  assert.equal(after.dups.length, 0);
  assert.equal(after.reclaim, 20);
  assert.equal(after.pendingBytes, 200000020);
  reconcileTrash(after, new Set());
  assert.equal(after.pendingBytes, 0);
  assert.equal(after.waiting.length, 1);
  assert.equal(after.reclaim, 20);
});

test('only IDs still in native trash contribute to pending bytes and undo', () => {
  const rows = ['a', 'b', 'c'].map(id => file(id, '', 'clip.mp4'));
  const trashed = ['b', 'c'].map(id => ({ id, size: 200000000 }));
  const result = analyze(rows, { ...prefs, trashed });
  reconcileTrash(result, new Set(['c', 'unrelated']));
  assert.equal(result.pending.length, 1);
  assert.equal(result.pending[0].id, 'c');
  assert.equal(result.pendingBytes, 200000000);
  assert.equal(result.waiting.length, 2);
  assert.equal(result.reclaim, 0);
});

test('ignore both ad tiers in nested comparisons but count actual contents once', () => {
  const rows = [folder('a', '', 'Set'), folder('b', '', 'Other (1)'),
    folder('a1', 'a', 'sub'), folder('b1', 'b', 'sub'),
    file('v1', 'a1'), file('v2', 'b1'),
    file('ad1', 'a', domain, 'ad', '20'), file('ad2', 'b1', domain, 'ad', '20'),
    file('s1', 'b1', '扫码.jpg', 'image', '180778'), file('s2', 'b', '直播.txt', 'promo', '500')];
  const result = analyze(rows, prefs);
  assert.equal(result.ads.length, 1);
  assert.equal(result.suspects.length, 2);
  assert.equal(result.folders.length, 1);
  assert.equal(result.folders[0].keep, 'a');
  assert.equal(result.folders[0].copies[1].files.length, 4);
  assert.equal(result.folders[0].bytes, 200181298);
  assert.equal(result.reclaim, 200181318);
  assert.equal(result.dups.length, 0);
  const rejected = analyze(rows, { ...prefs, notAd: ['image'] });
  assert.equal(rejected.folders.length, 0);
  assert.equal(rejected.dups.length, 1);
});

test('folders containing only ads are not duplicates', () => {
  const rows = ['a', 'b'].flatMap(id => [folder(id), file(id + 'ad', id, domain, 'ad', '20')]);
  assert.equal(analyze(rows, prefs).folders.length, 0);
});
