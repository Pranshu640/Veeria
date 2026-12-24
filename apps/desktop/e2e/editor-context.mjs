// Editor context with a message (VEE-051) against the demo: the composer chip follows the
// cursor and selection, can be switched off for one message, and the sent message shows it.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/editor-context.mjs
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
const chip = page.getByTestId('editor-context-chip');

await step('the chip names the file and cursor line', async () => {
  await ev(() => window.__store.getState().open('src/models/user.ts'));
  await page.locator('.monaco-editor .view-lines').first().click({ position: { x: 120, y: 30 } });
  await page.keyboard.press('Control+Home'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(150);
  return (await chip.textContent()).trim() === 'user.ts · line 3';
});
await step('a selection shows its lines', async () => {
  await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('Shift+ArrowDown'); await page.keyboard.press('Shift+End');
  await page.waitForTimeout(150);
  return (await chip.textContent()).trim() === 'user.ts · lines 3–5';
});
await step('the sent message carries the chip', async () => {
  await page.locator('#vx-cmp').fill('What does this do?');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  return ev(() => window.__store.getState().feed.some((f) => f.kind === 'user' && f.text === 'What does this do?' && f.context?.[0] === 'user.ts · lines 3–5'));
});
await step('switching the chip off leaves the context out of one message', async () => {
  // Mid-turn the message would wait in the queue.
  await page.waitForFunction(() => window.__store.getState().thread.status !== 'working', null, { timeout: 8000 });
  await chip.click();
  if ((await chip.getAttribute('aria-pressed')) !== 'false') return false;
  await page.locator('#vx-cmp').fill('Unrelated question');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  const ok = await ev(() => window.__store.getState().feed.some((f) => f.kind === 'user' && f.text === 'Unrelated question' && !f.context));
  return ok && (await chip.getAttribute('aria-pressed')) === 'true';
});
await step('view tabs have no chip', async () => {
  await ev(() => window.__store.getState().open('veeria://settings'));
  await page.waitForTimeout(150);
  return (await chip.count()) === 0;
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
