// Feedback and crash reporting (VEE-067) against the demo: the status bar opens the dialog,
// the preview shows exactly what is sent including errors caught this session, and
// "Open as GitHub issue" opens a prefilled issue. Nothing is sent by veeria itself.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/feedback.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const dialog = page.getByRole('dialog', { name: 'Send feedback' });

await step('an uncaught error is recorded', async () => {
  await page.evaluate(() => setTimeout(() => { throw new Error('boom from e2e'); }, 0));
  await page.waitForTimeout(200);
});
await step('the status bar opens the feedback dialog', async () => {
  await page.locator('.vx-status-btn', { hasText: 'Feedback' }).click();
  await dialog.waitFor({ timeout: 3000 });
});
await step('the preview shows the description, diagnostics and the caught error', async () => {
  await dialog.getByLabel('What happened').fill('The tree did not refresh.');
  await dialog.getByText('See exactly what will be sent').click();
  await page.waitForTimeout(200);
  const t = await dialog.locator('.vx-fb-preview pre').textContent();
  return t.includes('The tree did not refresh.') && t.includes('Diagnostics') && t.includes('boom from e2e');
});
await step('turning diagnostics off leaves them out', async () => {
  await dialog.getByRole('checkbox').uncheck();
  await page.waitForTimeout(200);
  const t = await dialog.locator('.vx-fb-preview pre').textContent();
  return !t.includes('Diagnostics') && !t.includes('boom from e2e');
});
await step('Open as GitHub issue opens a prefilled issue', async () => {
  await dialog.getByLabel('Title').fill('Tree stale');
  // The demo opens links with window.open; catch the URL instead of loading GitHub.
  await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; });
  await dialog.getByRole('button', { name: 'Open as GitHub issue' }).click();
  await page.waitForTimeout(300);
  const u = new URL((await page.evaluate(() => window.__opened))[0]);
  return u.hostname === 'github.com' && u.pathname.endsWith('/issues/new') && u.searchParams.get('title') === 'Tree stale' && (u.searchParams.get('body') ?? '').includes('The tree did not refresh.');
});
await step('Escape closes the dialog', async () => {
  await dialog.getByLabel('What happened').press('Escape');
  return (await dialog.count()) === 0;
});

await browser.close();
process.exit(failed ? 1 : 0);
