// The notice that a newer veeria is out, against the browser demo (which never asks GitHub).
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/update-notice.mjs
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForFunction(() => !!window.__store?.getState().project);
const notice = page.locator('.vx-status-update');
check('nothing to say on the newest version', (await notice.count()) === 0);
await page.evaluate(() => {
  window.open = (u) => { window.__opened = String(u); return null; };
  window.__update.setState({ update: { version: '0.2.0', url: 'https://github.com/Pranshu640/Veeria/releases/tag/v0.2.0' }, state: 'current' });
});
await notice.click();
check('the status bar opens the release', (await page.evaluate(() => window.__opened)).endsWith('/v0.2.0'));
await page.evaluate(() => window.__store.getState().open('veeria://settings'));
await page.getByRole('button', { name: 'Get 0.2.0' }).waitFor({ timeout: 5000 });
check('settings offers it too', true);
if (process.env.SHOT) { await page.getByRole('button', { name: 'Get 0.2.0' }).scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT }); }
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
