// Run in an authorized Ego task space. Temporarily sync an inert transport
// under the existing ScriptCat identity, then restore the production source.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { control } from '../../tools/scriptcat.mjs';
import { egoRun } from './ego-test.mjs';

const [space, label, screenshot] = process.argv.slice(2);
if (!space || !label) throw Error('Pass the task name and PikPak tab label');
const identity = 'pikpak-cleaner.user.js';
const file = 'tests/browser/.generated/cleaner-outcome.user.js';
const source = await readFile(identity, 'utf8');
const version = source.match(/@version\s+(\S+)/)[1];
const fixture = source.replace('const v = GM_getValue(KEY, null)', 'const v = simulatedPrefs')
  .replace('GM_setValue(KEY, next);', 'simulatedPrefs = next;')
  .replace(/    function call\(method, path, body\) \{[\s\S]*?(?=    async function must)/, `    let simulatedPrefs = GM_getValue(KEY, null), reads = 0;
    const bin = new Set();
    async function call(method, path, body) {
        if (method === 'POST' && path === '/files:batchTrash') {
            body.ids.forEach(id => bin.add(id));
            return { status: 200 };
        }
        if (method === 'POST' && path === '/files:batchUntrash') {
            body.ids.forEach(id => bin.delete(id));
            return { status: 200 };
        }
        if (method === 'GET' && path.startsWith('/files?')) {
            const page = new URLSearchParams(path.split('?')[1]).get('page_token');
            if (!page) reads++;
            if (reads === 1) return { status: 503 };
            const ids = [...bin];
            if (reads === 2) ids.pop();
            const start = Number(page || 0);
            return { status: 200, body: {
                files: ids.slice(start, start + 100).map(id => ({id, trashed:true})),
                next_page_token: ids.length > start + 100 ? String(start + 100) : '',
            }};
        }
        throw Error('Unexpected simulated request');
    }
`)
  .replace("const title = tr('PikPak", "const title = '[TEST] ' + tr('PikPak")
  .replace("'data-ppc-badge': ''", "'data-ppc-badge': '', 'data-ppc-simulation': ''");
if (/GM_(?:xmlhttpRequest|setValue)\s*\(/.test(fixture) || !fixture.includes('data-ppc-simulation')) throw Error('Transport isolation failed');
if (!(await control('status')).connected) throw Error('ScriptCat disconnected');
await mkdir('tests/browser/.generated', { recursive: true });
await writeFile(file, fixture);
try {
  await control('sync', { file, identity });
  console.log(await egoRun(async ({ space, label, screenshot }) => {
    const task = await useTaskSpace(space), page = task.page(label);
    if (!/^https:\/\/(www\.)?mypikpak\.com\/drive/.test(await page.url())) throw Error('Not a drive tab');
    await page.reload();
    await page.waitForSelector('[data-ppc-simulation]');
    await page.snapshot();
    await page.click('[data-ppc-simulation]');
    await page.waitForSelector('[data-ppc-step="ad"]');
    const expected = await page.evaluate(() => {
      const q = s => document.querySelector(s);
      q('[data-ppc-step="ad"]').click();
      q('[data-ppc-focus="toggle-suspects"]')?.click();
      q('[data-ppc-step="confirm"]').click();
      const total = q('.ppc-total');
      if (!q('#ppc-title').textContent.startsWith('[TEST]') || !total) throw Error('Simulation not active');
      const pick = { count: Number(total.dataset.ppcTotal), size: total.textContent.split(' · ')[1] };
      q('[data-ppc-trash-selected]').click();
      return pick;
    });
    await page.waitForSelector('[data-ppc-screen="working"] svg.ppc-cleaning');
    if (screenshot) await page.screenshot({ path: screenshot });
    await page.waitForSelector('[data-ppc-screen="waiting"]');
    await page.evaluate(() => {
      if (document.querySelector('[data-ppc-empty]')) throw Error('Unverified task offers empty');
      document.querySelector('.ppc-foot .ppc-link').click();
    });
    await page.waitForFunction(n => document.querySelector('.ppc-hero progress')?.value === n - 1, expected.count);
    await page.evaluate(() => {
      const svg = document.querySelector('.ppc-cleaning');
      if (!svg || !svg.querySelector('.ppc-broom')) throw Error('Missing cleaning scene during verification');
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches &&
          !svg.getAnimations({ subtree: true }).some(a => a.animationName === 'ppc-brush')) throw Error('Missing broom motion');
    });
    await page.waitForSelector('[data-ppc-screen="clean"]');
    const animation = await page.evaluate(({ count, size }) => {
      const hero = document.querySelector('.ppc-hero');
      if (hero.querySelector('.ppc-space').textContent !== size || !hero.innerText.includes(String(count)) || document.querySelector('.ppc-steps,.ppc-total,.ppc-error')) throw Error('Incorrect completion');
      const names = hero.getAnimations({ subtree: true }).map(a => a.animationName);
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches && !names.includes('ppc-burst')) throw Error('Missing animation');
      return names.length;
    }, expected);
    await page.evaluate(() => Promise.all(document.querySelector('.ppc-outcome').getAnimations({ subtree: true }).map(a => a.finished)).then(() => true));
    await page.evaluate(() => document.querySelector('[data-ppc-undo]').click());
    await page.waitForSelector('.ppc-steps');
    await page.evaluate(() => {
      const q = s => document.querySelector(s);
      if (!q('.ppc-steps li:first-child[aria-current="step"]') || q('[data-ppc-result],.ppc-outcome') ||
          q('.ppc-body').scrollTop !== 0) throw Error('Undo did not return to a clean first step');
      if (!q('#ppc-title').textContent.startsWith('[TEST]')) throw Error('Simulation not active');
      q('[data-ppc-step="ad"]').click();
      if (q('[data-ppc-section="suspect"] input:checked')) throw Error('Stale selection after undo');
      q('[data-ppc-step="confirm"]').click();
      q('[data-ppc-trash-selected]').click();
    });
    await page.waitForSelector('[data-ppc-screen="clean"]');
    await page.snapshot();
    await page.click('[data-ppc-empty]');
    await page.waitForFunction(() => location.pathname === '/drive/trash' && !document.querySelector('.ppc-dialog,.ppc-confirm'));
    return { simulated: true, ...expected, animation, undo: true, trashNavigation: true };
  }, { space, label, screenshot }));
} finally {
  await control('sync', { file: identity });
  await rm(file, { force: true });
  await egoRun(async ({ space, label, version }) => {
    const page = (await useTaskSpace(space)).page(label);
    await page.reload();
    await page.waitForSelector('[data-ppc-version="' + version + '"]:not([data-ppc-simulation])');
    return true;
  }, { space, label, version });
}
