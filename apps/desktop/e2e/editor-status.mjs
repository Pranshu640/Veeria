// Editor items in the status bar (VEE-049) against the demo: cursor, selection,
// go to line, indentation, line endings and language mode.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/editor-status.mjs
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
const cursor = page.getByTestId('status-cursor');
const text = async (id) => (await page.getByTestId(id).textContent()).trim();

await step('a text file shows the cursor in the status bar', async () => {
  await ev(() => window.__store.getState().open('src/models/user.ts'));
  await page.locator('.monaco-editor .view-lines').first().click({ position: { x: 120, y: 30 } });
  await cursor.waitFor({ timeout: 5000 });
  const t = await text('status-cursor'); if (!/^Ln \d+, Col \d+$/.test(t)) console.log(t); return /^Ln \d+, Col \d+$/.test(t);
});
await step('a selection shows its length', async () => {
  await page.keyboard.press('Home'); await page.keyboard.press('Shift+End');
  await page.waitForTimeout(100);
  return /\(\d+ selected\)/.test(await text('status-cursor'));
});
await step('go to line moves the cursor', async () => {
  await cursor.click();
  await page.keyboard.type('5'); await page.keyboard.press('Enter');
  await page.waitForTimeout(200);
  return (await text('status-cursor')).startsWith('Ln 5,');
});
await step('indentation can switch to 4 spaces', async () => {
  await page.getByTestId('status-indent').click();
  await page.getByRole('menuitem', { name: /Indent using spaces: 4/ }).click();
  return (await text('status-indent')) === 'Spaces: 4';
});
await step('line endings toggle to CRLF and mark the file unsaved', async () => {
  await page.getByTestId('status-eol').click();
  await page.waitForTimeout(100);
  return (await text('status-eol')) === 'CRLF' && (await ev(() => window.__store.getState().files['src/models/user.ts'].includes('\r\n')));
});
await step('language mode can change', async () => {
  await page.getByTestId('status-lang').click();
  await page.getByRole('menuitem', { name: /^JavaScript/ }).click();
  return (await text('status-lang')) === 'JavaScript';
});
await step('view tabs hide the editor items', async () => {
  await ev(() => window.__store.getState().open('veeria://settings'));
  await page.waitForTimeout(200);
  return (await cursor.count()) === 0;
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
