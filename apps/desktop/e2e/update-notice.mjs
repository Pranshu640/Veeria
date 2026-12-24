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
  window.__update.setState({ update: { version: '0.2.0', url: 'https://github.com/Pranshu640/Veeria/releases/tag/v0.2.0', installs: false }, state: 'current' });
});
await notice.click();
check('the status bar opens the release', (await page.evaluate(() => window.__opened)).endsWith('/v0.2.0'));
await page.evaluate(() => window.__store.getState().open('veeria://settings'));
await page.getByRole('button', { name: 'Get 0.2.0' }).waitFor({ timeout: 5000 });
check('settings offers it too', true);
if (process.env.SHOT) { await page.getByRole('button', { name: 'Get 0.2.0' }).scrollIntoViewIfNeeded(); await page.screenshot({ path: process.env.SHOT }); }

// A copy that can install by itself. The download and the restart need the desktop app, so the
// script sets each state; asking about unsaved files is real.
const set = (s) => page.evaluate((x) => { const u = window.__update; u.setState({ ...x, update: { ...u.getState().update, installs: true } }); }, s);
const row = page.locator('.vx-set-update');
await set({ install: 'idle' });
check('the status bar offers the update', (await notice.textContent()) === 'Update to veeria 0.2.0');
await row.getByRole('button', { name: 'Download 0.2.0' }).waitFor({ timeout: 5000 });
await set({ install: 'downloading', progress: 42 });
check('the download shows how far it is', (await notice.textContent()).includes('42%') && await notice.isDisabled());
await set({ install: 'ready' });
await row.getByRole('button', { name: 'Restart now' }).waitFor({ timeout: 5000 });
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace('.png', '-ready.png') });
// Unsaved edits are asked about before the restart, and a failed install says so.
const file = await page.evaluate(() => Object.keys(window.__store.getState().saved)[0]);
await page.evaluate((p) => window.__store.setState((s) => ({ files: { ...s.files, [p]: `${s.files[p]}\n// mine` } })), file);
await notice.click();
const leave = page.locator('[data-testid="leave-dialog"]');
await leave.getByRole('button', { name: 'Save and restart' }).waitFor({ timeout: 5000 });
await leave.getByRole('button', { name: 'Cancel' }).click();
check('cancelling keeps the update ready', (await notice.textContent()) === 'Restart for veeria 0.2.0');
// Work that starts while the question is open isn't cut off by the answer.
const agent = (status) => page.evaluate((x) => window.__demo.emit({ type: 'agent.status', threadId: window.__store.getState().threadId, status: x, mood: 'awake', line: x }), status);
await notice.click();
await leave.getByRole('button', { name: 'Save and restart' }).waitFor({ timeout: 5000 });
await agent('working');
await leave.getByRole('button', { name: 'Save and restart' }).click();
await leave.waitFor({ state: 'detached', timeout: 5000 });
await page.waitForTimeout(300);
check('work that just started holds the restart back', (await notice.textContent()) === 'veeria 0.2.0 is ready' && await notice.isDisabled());
await agent('idle');
await page.evaluate((p) => window.__store.setState((s) => ({ files: { ...s.files, [p]: `${s.files[p]}\n// mine` } })), file);
await notice.click();
await leave.getByRole('button', { name: 'Save and restart' }).click();
await row.getByRole('button', { name: 'Try again' }).waitFor({ timeout: 5000 });
check('the edits were saved first', await page.evaluate((p) => { const s = window.__store.getState(); return s.files[p] === s.saved[p] && s.files[p].endsWith('// mine'); }, file));
check('a failed install says so', (await notice.textContent()) === 'Could not install veeria 0.2.0');
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
