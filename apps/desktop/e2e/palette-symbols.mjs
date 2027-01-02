// Project-wide symbol search (#) in the command palette: finds symbols in unopened files
// and jumps to the right line.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/palette-symbols.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };

await step('target file is not opened initially', async () => {
  return await page.evaluate(() => !window.__store.getState().tabs.includes('src/models/task.ts'));
});

await step('# searches symbols in unopened files and ranks best match first', async () => {
  await page.evaluate(() => window.__store.getState().setPalette(true, '#'));
  const input = page.locator('.vx-palette-input input');
  await input.waitFor({ timeout: 3000 });
  await input.fill('#createTask');
  const first = page.locator('.vx-palette-row').first();
  await first.getByText('createTask', { exact: true }).waitFor({ timeout: 3000 });
  const text = await first.innerText();
  return text.includes('src/models/task.ts:15');
});

await step('choosing a symbol opens the file at the right line', async () => {
  await page.locator('.vx-palette-input input').press('Enter');
  await page.waitForTimeout(200);
  return await page.evaluate(() => {
    const s = window.__store.getState();
    return s.active === 'src/models/task.ts'
      && s.revealLine?.path === 'src/models/task.ts'
      && s.revealLine?.line === 15;
  });
});

check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
