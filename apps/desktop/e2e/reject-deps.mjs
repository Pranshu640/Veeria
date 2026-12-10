// Rejecting a change that other changes in the step use (VEE-031), in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/reject-deps.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const status = (page, id) => page.evaluate((i) => window.__store.getState().hunks[i]?.decision, id);

async function open() {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/'); await page.waitForTimeout(2000);
  await page.getByText('Add login with email and password').click();
  await page.getByText('Answer and plan').click({ timeout: 15000 });
  await page.getByText('Approve plan').click({ timeout: 15000 });
  await page.waitForTimeout(4000);
  await page.evaluate(() => window.__store.getState().focusHunk?.('h1a'));
  await page.waitForTimeout(500);
  return { page, errs };
}

// Locators avoid getByRole: Monaco view zones are aria-hidden on this branch.
// Path 1: reject both.
{
  const { page, errs } = await open();
  const card = page.locator('.vx-card', { hasText: 'normalizeEmail' }).first();
  await card.locator('button', { hasText: 'Reject' }).first().click();
  const panel = page.locator('.vx-deps');
  check('panel shows', await panel.isVisible());
  const text = await panel.innerText();
  check('lists findUserByEmail', text.includes('findUserByEmail') && text.includes('normalizeEmail'));
  check('nothing rejected yet', (await status(page, 'h1a')) !== 'rejected');
  await panel.locator('button', { hasText: 'Reject both' }).click();
  await page.waitForTimeout(800);
  check('both: h1a rejected', (await status(page, 'h1a')) === 'rejected');
  check('both: h1b rejected', (await status(page, 'h1b')) === 'rejected');
  check('both: no page errors', errs.length === 0);
  await page.close();
}
// Path 2: reject only this one.
{
  const { page, errs } = await open();
  const card = page.locator('.vx-card', { hasText: 'normalizeEmail' }).first();
  await card.locator('button', { hasText: 'Reject' }).first().click();
  await page.locator('button', { hasText: 'Reject only this' }).click();
  await page.waitForTimeout(800);
  check('only: h1a rejected', (await status(page, 'h1a')) === 'rejected');
  check('only: h1b kept pending', (await status(page, 'h1b')) !== 'rejected');
  check('only: no page errors', errs.length === 0);
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
