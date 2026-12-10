// Review lock in the browser demo: file operations work, and are refused for a file with a step in review.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/review-lock.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/'); await page.waitForTimeout(2000);
const ev = (f, a) => page.evaluate(f, a);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
// Create, rename, delete with nothing in review.
check('create', await ev(async () => { const s = window.__store.getState(); await s.createPath('src/notes.md', false); return window.__store.getState().tree.includes('src/notes.md'); }));
check('rename', await ev(async () => { await window.__store.getState().renamePath('src/notes.md', 'src/notes2.md'); const t = window.__store.getState().tree; return t.includes('src/notes2.md') && !t.includes('src/notes.md'); }));
check('delete', await ev(async () => { await window.__store.getState().deletePath('src/notes2.md'); return !window.__store.getState().tree.includes('src/notes2.md'); }));
// Walk to a step in review.
await page.getByText('Add login with email and password').click();
await page.getByText('Answer and plan').click({ timeout: 15000 });
await page.getByText('Approve plan').click({ timeout: 15000 });
await page.waitForTimeout(4000);
const file = await ev(() => { const s = window.__store.getState(); return s.plan.steps.find((x) => x.id === s.currentStepId)?.file; });
console.log('in review', file);
for (const [label, fn] of [
  ['rename file', (f) => window.__store.getState().renamePath(f, f + '.bak')],
  ['delete folder', (f) => window.__store.getState().deletePath(f.split('/').slice(0, -1).join('/'))],
  ['move into', (f) => window.__store.getState().renamePath('README.md', f)],
]) {
  const r = await page.evaluate(async ([src, f]) => { try { await eval(src)(f); return 'allowed'; } catch (e) { return String(e); } }, [fn.toString(), file]);
  check(`${label} refused`, /under review; finish or cancel that step first/.test(r));
}
check('file still there', await ev((f) => window.__store.getState().tree.includes(f), file));
// UI path: rename from the explorer shows the message.
await ev(() => window.__store.getState().setPanel('files'));
await page.waitForTimeout(300);
const name = file.split('/').pop();
await page.locator('.vx-tree-row', { hasText: name }).first().click();
await page.keyboard.press('F2');
await page.keyboard.type('x');
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
check('explorer shows why', (await page.locator('.vx-side').innerText()).includes('under review'));
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
