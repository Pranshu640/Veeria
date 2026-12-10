// Source control essentials (VEE-042) in the browser demo: discard with a confirm, push, publish a branch.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/source-control.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/'); await page.waitForTimeout(2000);
const ev = (f, a) => page.evaluate(f, a);
// Two edited files.
const [a, b] = await ev(() => { const s = window.__store.getState(); const ps = Object.keys(s.saved).slice(0, 2); for (const p of ps) s.setFile(p, s.saved[p] + '\n// edit'); return ps; });
await ev(() => window.__store.getState().setPanel('changes'));
await page.waitForTimeout(800);
const rows = page.locator('.vx-scm-row');
check('two changes listed', (await rows.count()) === 2);
// Discard one: asks first, Cancel keeps it.
const nameA = a.split('/').pop();
await page.locator(`button[aria-label="Discard changes to ${nameA}"]`).click({ force: true });
check('asks before discarding', await page.locator('.vx-scm-confirm').isVisible());
await page.locator('.vx-scm-confirm button', { hasText: 'Cancel' }).click();
check('cancel keeps it', (await ev((p) => window.__store.getState().files[p] !== window.__store.getState().saved[p], a)));
await page.locator(`button[aria-label="Discard changes to ${nameA}"]`).click({ force: true });
await page.locator('.vx-scm-confirm button', { hasText: 'Discard' }).click();
await page.waitForTimeout(800);
check('discard restores the text', await ev((p) => window.__store.getState().files[p] === window.__store.getState().saved[p], a));
check('one change left', (await rows.count()) === 1);
// Commit, then push.
const sync = page.locator('.vx-scm-sync');
check('sync shows up to date', (await sync.innerText()).includes('Up to date'));
await page.locator('.vx-scm-commit textarea').fill('Edit one file');
await page.locator('.vx-scm-commit button.primary').click();
await page.waitForTimeout(800);
check('one to push after commit', (await sync.innerText()).includes('1 to push'));
await sync.locator('button', { hasText: 'Push' }).click();
await page.waitForTimeout(1200);
check('pushed', !(await sync.innerText()).includes('to push'));
// A new branch is not on the remote until published.
await page.locator('.vx-scm-branch').click();
await page.locator('.vx-branch-menu input').fill('try-it');
await page.keyboard.press('Enter');
await page.waitForTimeout(800);
check('new branch offers publish', await sync.locator('button', { hasText: 'Publish branch' }).isVisible());
await sync.locator('button', { hasText: 'Publish branch' }).click();
await page.waitForTimeout(1200);
check('published', !(await sync.locator('button', { hasText: 'Publish branch' }).isVisible()) && (await sync.innerText()).includes('Push'));
check('no page errors', errs.length === 0);
await page.locator('.vx-scm').screenshot({ path: process.env.SHOT ?? '/tmp/scm.png' }).catch(() => {});
await browser.close();
process.exit(failed ? 1 : 0);
