// Find in the terminal (VEE-056) against the demo shell: ⌘/Ctrl+F opens a find bar in the
// focused pane, Enter / Shift+Enter step through matches, toggles narrow, Esc closes.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/terminal-find.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
const ev = (f, a) => page.evaluate(f, a);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
const bar = page.locator('.vx-term-find');
const q = page.locator('.vx-term-find-q');
const count = () => page.locator('.vx-term-find-count').textContent();
const waitCount = (text) => page.waitForFunction((t) => document.querySelector('.vx-term-find-count')?.textContent === t, text, { timeout: 3000 });

await step('terminal opens with some output', async () => {
  await ev(() => { const s = window.__store.getState(); s.setTerm(true); s.setBottom('terminal'); });
  await page.locator('.xterm-rows').first().waitFor({ timeout: 5000 });
  await page.locator('.xterm-helper-textarea').first().focus();
  for (const l of ['alpha Beta gamma', 'beta again', 'alphabet soup']) { await page.keyboard.type(`echo ${l}`); await page.keyboard.press('Enter'); }
  await page.waitForTimeout(300);
});
await step('mod+F in the terminal opens the find bar with focus in it', async () => {
  await page.locator('.xterm-helper-textarea').first().focus();
  await page.keyboard.press(`${mod}+f`);
  await bar.waitFor({ timeout: 2000 });
  // The bar focuses its input once it has rendered, which can land a frame later.
  return page.waitForFunction(() => document.activeElement?.classList.contains('vx-term-find-q'), null, { timeout: 2000 }).then(() => true, () => false);
});
await step('typing counts matches (case-insensitive by default)', async () => {
  await q.fill('beta');
  // "echo alpha Beta gamma", its output, "echo beta again", its output
  await waitCount('1 of 4').catch(() => {});
  const c = await count();
  return /of 4$/.test(c) || (console.log('   count:', c), false);
});
await step('Enter and Shift+Enter step through matches', async () => {
  const a = await count();
  await q.press('Enter'); await page.waitForTimeout(150);
  const b = await count();
  await q.press('Shift+Enter'); await page.waitForTimeout(150);
  const c = await count();
  return (a !== b && c === a) || (console.log('   ', a, b, c), false);
});
await step('match case narrows', async () => {
  await page.locator('.vx-term-find-opt', { hasText: 'Aa' }).click();
  await page.waitForFunction(() => / of 2$/.test(document.querySelector('.vx-term-find-count')?.textContent ?? ''), null, { timeout: 3000 });
  await page.locator('.vx-term-find-opt', { hasText: 'Aa' }).click();
});
await step('whole word skips "alphabet"', async () => {
  await q.fill('alpha');
  await page.waitForFunction(() => / of 4$/.test(document.querySelector('.vx-term-find-count')?.textContent ?? ''), null, { timeout: 3000 });
  await page.locator('.vx-term-find-opt', { hasText: 'ab' }).click();
  await page.waitForFunction(() => / of 2$/.test(document.querySelector('.vx-term-find-count')?.textContent ?? ''), null, { timeout: 3000 });
  await page.locator('.vx-term-find-opt', { hasText: 'ab' }).click();
});
await step('regex mode, and a bad pattern says so', async () => {
  await page.locator('.vx-term-find-opt', { hasText: '.*' }).click();
  await q.fill('g[a-z]+a');
  await page.waitForFunction(() => / of 2$/.test(document.querySelector('.vx-term-find-count')?.textContent ?? ''), null, { timeout: 3000 });
  await q.fill('(');
  await waitCount('Invalid pattern');
  await page.locator('.vx-term-find-opt', { hasText: '.*' }).click();
});
await step('no results is shown', async () => {
  await q.fill('zzzz-not-here');
  await waitCount('No results');
});
await step('Esc closes and gives focus back to the terminal', async () => {
  await q.press('Escape');
  await bar.waitFor({ state: 'detached', timeout: 2000 });
  return ev(() => document.activeElement?.classList.contains('xterm-helper-textarea'));
});
await step('mod+F in the editor does not open terminal find', async () => {
  await ev(() => window.__store.getState().open('src/models/user.ts'));
  await page.locator('.monaco-editor textarea').first().focus();
  await page.keyboard.press(`${mod}+f`);
  await page.waitForTimeout(300);
  return (await bar.count()) === 0;
});
await step('palette command opens it too', async () => {
  await page.keyboard.press('Escape');
  await ev(() => window.dispatchEvent(new Event('vx-terminal-find')));
  await bar.waitFor({ timeout: 2000 });
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
