// Read-only. Requires duplicate folders, videos and ad groups in a synced PikPak drive.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { egoRun } from './ego-test.mjs';

const source = await readFile(new URL('../../pikpak-cleaner.user.js', import.meta.url), 'utf8');
const version = source.match(/@version\s+(\S+)/)[1];
const idle = process.argv[4] === '--idle';
const report = await egoRun(async ({ space, version, label, idle }) => {
  const task = await useTaskSpace(space);
  const tabs = (await task.tabs()).filter(t => (!label || t.label === label) && /^https:\/\/(?:www\.)?mypikpak\.com\/drive/.test(t.url));
  if (tabs.length !== 1) throw Error('Expected one PikPak drive tab');
  const page = task.page(tabs[0].label);
  await page.reload();
  if (idle) {
    await page.waitForFunction(v => {
      const style = document.querySelector('#pikpak-cleaner-style');
      return style?.dataset.ppcInstalled === v && !!style.dataset.ppcState;
    }, version);
    return page.evaluate(() => ({
      idle: document.querySelector('#pikpak-cleaner-style').dataset.ppcState === 'idle',
      badges: document.querySelectorAll('.ppc-badge').length,
    }));
  }
  await page.waitForSelector('[data-ppc-version="' + version + '"]');
  await page.snapshot();
  await page.hover('.ppc-badge');
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.ppc-preview')).opacity === '1');
  const center = await page.evaluate(() => {
    const rect = document.querySelector('.ppc-badge').getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.move(center.x, center.y, { label: 'Target floating cleaner button' });
  await page.mouse.down();
  await page.mouse.move(12, 12, { label: 'Drag to upper left' });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const badge = document.querySelector('.ppc-badge');
    if (!badge || badge.classList.contains('ppc-dragging')) return false;
    const rect = badge.getBoundingClientRect();
    const preview = badge.querySelector('.ppc-preview').getBoundingClientRect();
    return rect.left >= 0 && rect.left < 20 && rect.top >= 0 && rect.top < 20 &&
      preview.left >= 0 && preview.right <= innerWidth && !document.querySelector('[data-ppc-panel]');
  }, undefined, { timeout: 3000 });
  await page.click('.ppc-badge');
  await page.waitForSelector('.ppc-card');
  return page.evaluate(async () => {
    const all = sel => [...document.querySelectorAll(sel)];
    const one = sel => document.querySelector(sel);
    const check = (ok, reason) => { if (!ok) throw Error(reason); };
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open('pikpak_drive');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const rows = await new Promise((resolve, reject) => {
      const req = db.transaction('files').objectStore('files').getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    db.close();
    const index = new Map(rows.map(f => [f.id, f]));
    const key = row => row.querySelector('a').textContent + ':' + row.querySelector('.ppc-size').dataset.ppcBytes;
    const expected = f => {
      const parts = [f.name];
      for (let parent = index.get(f.parent_id); parent; parent = index.get(parent.parent_id)) parts.unshift(parent.name);
      return '/' + parts.join('/') + ':' + f.size;
    };
    const sizeOK = row => /^\d+(?:\.\d+)? (?:B|KB|MB|GB|TB)$/.test(row.querySelector('.ppc-size').textContent);
    check(!one('.ppc-choice'), 'Unexpected action label');
    if (navigator.language.startsWith('zh')) check(one('[data-ppc-step="ad"]').textContent.includes('广告文件'), 'Ad step label');
    const wanted = [];
    const checkTotal = keys => {
      const footer = one('.ppc-total');
      const bytes = keys.reduce((sum, k) => sum + Number(k.slice(k.lastIndexOf(':') + 1)), 0);
      check(Number(footer.dataset.ppcTotal) === keys.length && Number(footer.dataset.ppcBytes) === bytes, 'Step total');
    };
    check(all('[data-ppc-step]').map(b => b.dataset.ppcStep).join() === 'folder,dup,ad,confirm', 'Step order');
    // Reveal both ad lists even for files in preselected folders.
    const defaults = all('.ppc-card input:checked').map(b => b.dataset.ppcFile);
    const toggleFolders = () => {
      for (const id of defaults) all('.ppc-card input').find(b => b.dataset.ppcFile === id).click();
    };
    toggleFolders();
    one('[data-ppc-step="ad"]').click();
    const excluded = new Set(all('.ppc-section details').map(d => d.dataset.ppcGroup.split(':')[1]));
    one('[data-ppc-step="folder"]').click();
    toggleFolders();
    const folders = all('.ppc-card');
    const members = new Set(), covered = new Set();
    const walk = id => rows.filter(f => f.parent_id === id).flatMap(f => f.kind === 'drive#folder' ? [f, ...walk(f.id)] : [f]);
    check(folders.length > 0, 'No duplicate folders');
    for (const card of folders) {
      const boxes = [...card.querySelectorAll('input')];
      check(boxes.length >= 2 && boxes.filter(b => !b.checked && b.disabled).length === 1, 'Folder keeper');
      check(!card.querySelector('[data-ppc-review-folder],[data-ppc-extra]'), 'Unexpected difference marker');
      const numbered = box => /[(（]\s*[0-9０-９]+\s*[)）]\s*$/.test(index.get(box.dataset.ppcFile).name);
      if (boxes.some(box => !numbered(box))) {
        check(!numbered(boxes.find(box => !box.checked)), 'Numbered folder kept over original');
      }
      const signatures = new Set();
      for (const box of boxes) {
        const folder = index.get(box.dataset.ppcFile);
        const tree = walk(folder.id);
        const files = tree.filter(f => f.kind === 'drive#file');
        const row = box.closest('label');
        const prefix = row.querySelector('a').textContent;
        const bytes = files.reduce((s, f) => s + Number(f.size), 0);
        check(key(row) === expected({ ...folder, size: bytes }), 'Folder path or total');
        const matching = tree.filter(f => f.kind === 'drive#folder' || !excluded.has(f.hash));
        signatures.add(JSON.stringify(matching.map(f => [expected(f).slice(prefix.length), f.kind, f.hash]).sort()));
        const contents = row.nextElementSibling;
        contents.querySelector('summary').click();
        const shown = [...contents.querySelectorAll('li')];
        check(shown.every(li => li.offsetHeight && sizeOK(li)) &&
          JSON.stringify(shown.map(key).sort()) === JSON.stringify(files.map(expected).sort()), 'Folder preview');
        for (const f of files) {
          check(!members.has(f.id), 'Overlapping folders');
          members.add(f.id);
          if (box.checked) covered.add(expected(f));
        }
        if (box.checked) wanted.push(key(row));
      }
      check(signatures.size === 1, 'Folder contents differ');
    }
    checkTotal(wanted);
    const folderCount = wanted.length;
    const target = one('.ppc-card input:checked').dataset.ppcFile;
    one('.ppc-card input:checked').click();
    check(!one('.ppc-card').querySelector('input:disabled'), 'Cannot switch folder keeper');
    all('.ppc-card input').find(box => box.dataset.ppcFile === target).click();
    one('[data-ppc-next]').click();
    const copies = all('.ppc-file');
    for (const row of copies) {
      const box = row.querySelector('input');
      check(!members.has(box.dataset.ppcFile), 'Folder member repeated in video step');
      check(key(row) === expected(index.get(box.dataset.ppcFile)) && sizeOK(row), 'Duplicate path or size');
      if (box.checked) wanted.push(key(row));
    }
    checkTotal(wanted.slice(folderCount));
    const adStart = wanted.length;
    const first = one('.ppc-file input:checked');
    const id = first.dataset.ppcFile;
    check(first.closest('section').querySelector('input:disabled:not(:checked)'), 'Last copy not protected');
    first.click();
    checkTotal(all('.ppc-file input:checked').map(box => key(box.closest('label'))));
    check(!one('.ppc-card').querySelector('input:disabled'), 'Cannot switch keeper');
    all('.ppc-file input').find(box => box.dataset.ppcFile === id).click();
    one('[data-ppc-next]').click();
    check(!one('[data-ppc-section="suspect"] input:checked'), 'Ad defaults');
    check(all('.ppc-section li').every(li => !covered.has(key(li))), 'Ad covered by folder');
    const toggle = '[data-ppc-focus="toggle-suspects"]';
    const suspects = '[data-ppc-section="suspect"]';
    const count = () => Number(one('[data-ppc-total]').dataset.ppcTotal);
    const before = count();
    const extra = all(suspects + ' li').map(key);
    check(extra.length && one(toggle), 'Requires possible ad groups');
    if (all(suspects + ' input').length > 1) one(suspects + ' input').click();
    one(toggle).click();
    check(!one(suspects + ' input:not(:checked)') && count() === before + extra.length, 'Select all possible ads');
    one('[data-ppc-next]').click();
    const selected = new Set(all('.ppc-summary li').map(key));
    check(extra.every(file => selected.has(file)), 'Possible ads missing from review');
    one('[data-ppc-back]').click();
    one(toggle).click();
    check(!one(suspects + ' input:checked') && count() === before, 'Deselect possible ads');
    const groups = all('[data-ppc-section="ad"] details');
    check(groups.length, 'Requires ad groups');
    const adKeys = new Map(groups.map(g => [g.dataset.ppcGroup.slice(3), new Set()]));
    for (const file of rows) if (adKeys.has(file.hash)) adKeys.get(file.hash).add(expected(file));
    for (const group of groups) {
      check(group.querySelector('input').checked, 'Ad not checked');
      const hash = group.dataset.ppcGroup.slice(3);
      const files = adKeys.get(hash);
      for (const row of group.querySelectorAll('li')) {
        check(files.has(key(row)) && sizeOK(row), 'Ad path or size');
        wanted.push(key(row));
      }
    }
    checkTotal(wanted.slice(adStart));
    groups[0].querySelector('summary').click();
    check(groups[0].open && groups[0].querySelector('li').offsetHeight, 'Ad expansion');
    one('[data-ppc-next]').click();
    checkTotal(wanted);
    for (const summary of all('.ppc-summary summary')) summary.click();
    const review = all('.ppc-summary > details > ul > li');
    const listed = all('.ppc-summary .ppc-contents li');
    check(listed.length === covered.size && listed.every(li => covered.has(key(li)) && li.offsetHeight), 'Folder review contents');
    check(review.every(row => row.offsetHeight && sizeOK(row)), 'Review expansion');
    for (const group of all('.ppc-summary > details')) {
      const left = group.querySelector('summary span').getBoundingClientRect().left;
      check([...group.querySelectorAll(':scope > ul > li > a, .ppc-folder-path a')].every(a => Math.abs(a.getBoundingClientRect().left - left) < 1), 'Review path alignment');
    }
    check(JSON.stringify(review.map(key).sort()) === JSON.stringify(wanted.sort()), 'Review selection mismatch');
    check(Number(one('[data-ppc-trash-selected]').dataset.ppcCount) === review.length, 'Action count');
    one('[data-ppc-step="folder"]').click();
    return { folderGroups: folders.length, folderCount, covered: covered.size, copies: copies.length, groups: groups.length, reviewed: review.length, possibleAds: extra.length };
  });
}, { space: process.argv[2], version, label: process.argv[3], idle });
if (idle) assert.deepEqual(report, { idle: true, badges: 0 });
else assert.ok(report.reviewed > 0);
console.log(report);
