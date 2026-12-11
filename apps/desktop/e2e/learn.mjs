// Learn reads ownership and the code map through ownership_get and module_graph (VEE-028), in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/learn.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/'); await page.waitForTimeout(2000);
await page.evaluate(() => window.__store.getState().setPanel('learn'));
await page.waitForTimeout(1000);
const meterScore = async () => Number((await page.locator('.vx-learn-meter-top .mono').innerText()).replace('%', '').trim());
check('starts at 0%', (await meterScore()) === 0);
await page.getByText('Add login with email and password').click();
await page.getByText('Answer and plan').click({ timeout: 15000 });
await page.getByText('Approve plan').click({ timeout: 15000 });
// Wait for the first step's hunks before deciding them.
await page.waitForFunction(() => Object.keys(window.__store.getState().hunks).length > 0, null, { timeout: 15000 });
await page.evaluate(() => { const s = window.__store.getState(); for (const h of Object.values(s.hunks)) s.decide(h.id, 'accepted'); });
await page.evaluate(() => window.__store.getState().setPanel('learn'));
const row = page.locator('.vx-learn-row', { hasText: 'user.ts' });
await row.filter({ hasText: 'reviewed' }).waitFor({ timeout: 10000 }).catch(() => {});
check('reviewed file listed', await row.isVisible());
check('reviewed level shown', (await row.innerText()).includes('reviewed'));
check('meter moved', (await meterScore()) > 0);
await page.getByText('Open the code map').click();
await page.waitForSelector('.vx-node', { timeout: 10000 });
check('map has files', (await page.locator('.vx-node').count()) > 3);
check('map has links', (await page.locator('.vx-edge').count()) > 0);
check('reviewed node coloured', await page.locator('.vx-node.own-reviewed', { hasText: 'user.ts' }).isVisible());
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
