// Feedback and crash reporting (VEE-067) against the demo: the status bar opens the dialog,
// the preview shows exactly what is sent including errors caught this session, and
// "Open as GitHub issue" opens a prefilled issue. Nothing is sent by veeria itself.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/feedback.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.locator('.vx-status-btn', { hasText: 'Feedback' }).waitFor({ timeout: 15000 });
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => {
  try { check(label, (await fn()) !== false); } catch (e) {
    check(`${label}: ${String(e).split('\n')[0]}`, false);
    // Which wait gave up, and what the page showed then.
    console.log(String(e.stack).split('\n').filter((l) => l.includes('feedback.mjs')).join('\n'));
    console.log(JSON.stringify(await page.evaluate(() => ({
      dialog: document.querySelector('[role=dialog]')?.innerText.slice(0, 200) ?? null,
      written: document.querySelector('.vx-fb-text')?.value.slice(0, 60) ?? null,
      preview: document.querySelector('.vx-fb-preview pre')?.textContent.slice(0, 300) ?? null,
      buttons: [...document.querySelectorAll('.vx-fb-actions button')].map((x) => x.disabled),
      focus: document.activeElement?.className ?? null,
      page: document.body.innerText.slice(0, 120),
    }))));
  }
};
const dialog = page.getByRole('dialog', { name: 'Send feedback' });

await step('an uncaught error is recorded', async () => {
  // Setup only: the next step's preview proves it was caught.
  await page.evaluate(() => setTimeout(() => { throw new Error('boom from e2e'); }, 0));
});
await step('the status bar opens the feedback dialog', async () => {
  await page.locator('.vx-status-btn', { hasText: 'Feedback' }).click();
  await dialog.waitFor({ timeout: 3000 });
});
await step('the preview shows the description, diagnostics and the caught error', async () => {
  await dialog.getByLabel('What happened').fill('The tree did not refresh.');
  await dialog.getByText('See exactly what will be sent').click();
  const pre = dialog.locator('.vx-fb-preview pre');
  await pre.filter({ hasText: 'boom from e2e' }).filter({ hasText: 'The tree did not refresh.' }).filter({ hasText: 'Diagnostics' }).waitFor({ timeout: 3000 });
});
await step('turning diagnostics off leaves them out', async () => {
  await dialog.getByRole('checkbox').uncheck();
  const pre = dialog.locator('.vx-fb-preview pre');
  await pre.filter({ hasNotText: 'Diagnostics' }).waitFor({ timeout: 3000 });
  const t = await pre.textContent();
  return !t.includes('boom from e2e');
});
await step('Open as GitHub issue opens a prefilled issue', async () => {
  await dialog.getByLabel('Title').fill('Tree stale');
  // The demo opens links with window.open; catch the URL instead of loading GitHub.
  await page.evaluate(() => { window.__opened = []; window.open = (u) => { window.__opened.push(String(u)); return null; }; });
  await dialog.getByRole('button', { name: 'Open as GitHub issue' }).click();
  await page.waitForFunction(() => window.__opened.length > 0, null, { timeout: 3000 });
  const u = new URL((await page.evaluate(() => window.__opened))[0]);
  return u.hostname === 'github.com' && u.pathname.endsWith('/issues/new') && u.searchParams.get('title') === 'Tree stale' && (u.searchParams.get('body') ?? '').includes('The tree did not refresh.');
});
await step('Tab stays inside the dialog', async () => {
  await dialog.getByRole('button', { name: 'Open as GitHub issue' }).focus();
  await page.keyboard.press('Tab');
  return page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'));
});
await step('Escape closes the dialog and focus returns to the opener', async () => {
  await dialog.getByLabel('What happened').press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 3000 });
  return page.evaluate(() => document.activeElement?.textContent?.includes('Feedback'));
});
await step('a second click right after closing opens the dialog again', async () => {
  // In one go: a script that talks to the browser between the clicks is only sometimes quick enough.
  await page.evaluate(async () => {
    const button = [...document.querySelectorAll('.vx-status-btn')].find((b) => b.textContent.includes('Feedback'));
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    button.click();
    await frame();
    document.querySelector('[role=dialog] [aria-label=Close]').click();
    await frame();
    button.click();
  });
  await dialog.waitFor({ timeout: 3000 });
  await dialog.getByLabel('What happened').press('Escape');
  await dialog.waitFor({ state: 'detached', timeout: 3000 });
});
await step('a long non-ASCII report still fits GitHub\'s URL limit', async () => {
  await page.locator('.vx-status-btn', { hasText: 'Feedback' }).click();
  await dialog.getByLabel('What happened').fill('错'.repeat(3000));
  await page.evaluate(() => { window.__opened = []; });
  await dialog.getByRole('button', { name: 'Open as GitHub issue' }).click();
  await page.waitForFunction(() => window.__opened.length > 0, null, { timeout: 3000 });
  const u = await page.evaluate(() => window.__opened[0]);
  await dialog.getByLabel('What happened').press('Escape');
  return u.length <= 8192 && decodeURIComponent(u).includes('(cut:');
});
await step('a report that cannot gather diagnostics can still be sent', async () => {
  await page.evaluate(() => Object.defineProperty(navigator, 'userAgent', { configurable: true, get() { throw new Error('no agent'); } }));
  await dialog.waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('.vx-status-btn', { hasText: 'Feedback' }).click();
  await dialog.waitFor({ timeout: 10000 });
  await dialog.getByLabel('What happened').fill('Diagnostics broke.');
  await dialog.getByRole('checkbox').check();
  const pre = dialog.locator('.vx-fb-preview pre');
  await pre.filter({ hasText: 'Diagnostics broke.' }).filter({ hasText: 'could not add diagnostics: no agent' }).waitFor({ state: 'attached', timeout: 10000 });
  return dialog.getByRole('button', { name: 'Copy report' }).isEnabled();
});
await step('a browser that will not open leaves a note instead of nothing', async () => {
  await page.evaluate(() => { window.open = () => { throw new Error('blocked'); }; });
  await dialog.getByRole('button', { name: 'Open as GitHub issue' }).click();
  await dialog.getByRole('status').filter({ hasText: 'Could not open the browser' }).waitFor({ timeout: 3000 });
  await dialog.getByLabel('What happened').press('Escape');
});

await browser.close();
process.exit(failed ? 1 : 0);
