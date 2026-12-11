// An open terminal follows the app theme when it changes (VEE-059), in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/terminal-theme.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForFunction(() => !!window.__store?.getState().project, null, { timeout: 15000 });
await page.evaluate(() => { const s = window.__store.getState(); s.setTheme('light'); s.setBottom('terminal'); });
const vp = page.locator('.xterm-scrollable-element').first();
await vp.waitFor({ timeout: 10000 });
// The terminal's background against the panel colour of the theme now on <html>.
const matches = () => page.evaluate(() => {
  const v = document.querySelector('.xterm-scrollable-element');
  const probe = document.createElement('div');
  probe.style.background = 'var(--panel)';
  document.body.append(probe);
  const want = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return getComputedStyle(v).backgroundColor === want;
});
check('light terminal matches the light panel', await matches());
for (const t of ['dark', 'light', 'dark']) {
  await page.evaluate((t) => window.__store.getState().setTheme(t), t);
  await page.waitForFunction(() => {
    const v = document.querySelector('.xterm-scrollable-element');
    const probe = document.createElement('div');
    probe.style.background = 'var(--panel)';
    document.body.append(probe);
    const ok = getComputedStyle(v).backgroundColor === getComputedStyle(probe).backgroundColor;
    probe.remove();
    return ok;
  }, null, { timeout: 3000 }).catch(() => {});
  check(`terminal follows the switch to ${t}`, await matches());
}
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
