// Read-only. Requires one synchronized account with nested folders and no pending mirror updates.
import { readFile } from 'node:fs/promises';
import { egoRun } from './ego-test.mjs';

const source = await readFile(new URL('../../pikpak-cleaner.user.js', import.meta.url), 'utf8');
const version = source.match(/@version\s+(\S+)/)[1];
const [space, label] = process.argv.slice(2);
if (!space || !label) throw Error('Pass a task name and PikPak tab label');
console.log(await egoRun(async ({ space, label, version }) => {
  const task = await useTaskSpace(space);
  const page = task.page(label);
  if (!/^https:\/\/(www\.)?mypikpak\.com\/drive\/all/.test(await page.url())) throw Error('Expected a PikPak drive tab');
  await page.reload();
  await page.waitForSelector('.header-bar-right .setting-icon');
  await page.snapshot();
  await page.click('.header-bar-right .setting-icon');
  await page.waitForSelector('[data-ppc-usage] button');
  await page.snapshot();
  await page.click('[data-ppc-usage] button');
  await page.waitForSelector('.ppc-entry');
  await page.waitForFunction(() => !document.querySelector('.menu-popover')?.offsetHeight);
  const report = await page.evaluate(async version => {
    const q = sel => document.querySelector(sel);
    const check = (ok, reason) => { if (!ok) throw Error(reason); };
    check(q('#pikpak-cleaner-style')?.dataset.ppcInstalled === version, 'Wrong installation');
    check(!q('[data-ppc-trash-selected],.ppc-steps,.folder-analyzer-button'), 'Unexpected cleanup or legacy controls');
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
    check(new Set(rows.map(f => f.user_id)).size === 1, 'Requires a single synced account');
    const live = rows.filter(f => !f.trashed);
    const index = new Map(live.map(f => [f.id, f]));
    // Independently walk UP from each file, rather than aggregating a tree.
    const totals = new Map(), counts = new Map();
    for (const file of live.filter(f => f.kind === 'drive#file')) {
      let id = file.id;
      for (let depth = 0; ; depth++) {
        check(depth <= live.length, 'Cycle in mirror');
        totals.set(id, (totals.get(id) || 0) + Number(file.size));
        counts.set(id, (counts.get(id) || 0) + 1);
        if (!id) break;
        id = index.get(id).parent_id;
      }
    }
    let checked = 0;
    function verify(id) {
      const data = q('.ppc-usage-total').dataset;
      const bytes = totals.get(id) || 0;
      check(data.ppcDir === id && +data.ppcBytes === bytes && +data.ppcCount === (counts.get(id) || 0), 'Bad directory totals');
      const pending = new Set(live.filter(f => f.parent_id === id).map(f => f.id));
      let previous = Infinity;
      for (const el of document.querySelectorAll('.ppc-entry')) {
        const child = el.dataset.ppcId;
        const size = totals.get(child) || 0;
        check(pending.delete(child) && el.querySelector('.ppc-name').textContent === index.get(child).name, 'Wrong entry');
        check(size <= previous && +el.dataset.ppcBytes === size, 'Size or ordering mismatch');
        const ratio = parseFloat(el.querySelector('.ppc-track').style.getPropertyValue('--share'));
        check(Math.abs(ratio - (bytes ? size * 100 / bytes : 0)) < 0.001, 'Share mismatch');
        previous = size;
        checked++;
      }
      check(!pending.size, 'Missing entries');
    }
    let id = '';
    verify(id);
    for (let level = 0; level < 2; level++) {
      const next = [...document.querySelectorAll('button.ppc-entry')].find(el =>
        level || live.some(f => f.parent_id === el.dataset.ppcId && f.kind === 'drive#folder'));
      check(next, 'Requires nested folders');
      id = next.dataset.ppcId;
      next.click();
      verify(id);
    }
    q('[data-ppc-up]').click();
    verify(index.get(id).parent_id);
    q('.ppc-path button').click();
    verify('');
    q('button.ppc-entry').focus();
    return { checked, files: counts.get(''), bytes: totals.get('') };
  }, version);
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('[data-ppc-up]');
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => document.querySelector('.ppc-usage-total')?.dataset.ppcDir === '');
  await page.keyboard.press('ArrowDown');
  const ok = await page.evaluate(() => document.activeElement.matches('.ppc-entry') && !document.querySelector('.folder-analyzer-button'));
  if (!ok) throw Error('Keyboard navigation or retirement failed');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.ppc-dialog'));
  const origin = await page.evaluate(() => performance.timeOrigin);
  const tabs = (await task.tabs()).length;
  for (const file of [false, true]) {
    await page.snapshot();
    await page.click('.header-bar-right .setting-icon');
    await page.waitForSelector('[data-ppc-usage] button');
    await page.snapshot();
    await page.click('[data-ppc-usage] button');
    await page.waitForSelector('.ppc-entry');
    const target = await page.evaluate(file => {
      const first = selector => document.querySelector(selector);
      let row = first('button.ppc-entry');
      let folder = row;
      if (file) {
        // Pick a file in a different subtree so staying put cannot pass.
        const start = [...document.querySelectorAll('button.ppc-entry')].find(el =>
          !location.pathname.endsWith('/' + el.dataset.ppcId) && Number(el.dataset.ppcBytes) > 0);
        folder = start;
        while (folder) {
          const id = folder.dataset.ppcId, name = folder.title;
          folder.click();
          row = first('div.ppc-entry');
          if (row) return { id, name, index: [...document.querySelectorAll('.ppc-entry')].indexOf(row) };
          folder = first('button.ppc-entry');
        }
        throw Error('Requires another nonempty folder with files');
      }
      return { id: folder.dataset.ppcId, name: folder.title, index: [...document.querySelectorAll('.ppc-entry')].indexOf(row) };
    }, file);
    await page.snapshot();
    await page.click('.ppc-open-folder >> nth=' + target.index);
    await page.waitForFunction(({ id, name }) =>
      location.pathname === '/drive/all/' + encodeURIComponent(id) && !document.querySelector('.ppc-dialog') &&
      [...document.querySelectorAll('.folder-name')].some(el => el.textContent.trim() === name.trim()), target);
    if ((await task.tabs()).length !== tabs || await page.evaluate(() => performance.timeOrigin) !== origin)
      throw Error('Folder navigation opened a tab or reloaded the document');
  }
  await page.snapshot();
  await page.click('a[href="/drive/all"] >> nth=0');
  await page.waitForFunction(() => location.pathname === '/drive/all');
  return { ...report, folderNavigation: true, fileNavigation: true };
}, { space, label, version }));
