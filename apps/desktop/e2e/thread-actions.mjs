// Renaming and deleting threads against the demo shell: in the History panel the row's
// buttons rename (Enter saves, Escape cancels) and delete after a confirm, F2 and Delete
// do the same from the keyboard, and the agent-mode rail offers both too.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/thread-actions.mjs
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
const history = page.locator('.vx-history');
const row = (name) => history.locator('.vx-trow', { has: page.locator('.vx-history-title', { hasText: name }) });

await step('the History panel lists the past threads', async () => {
  await ev(() => window.__store.getState().setPanel('history'));
  await row('Validate task titles on create').waitFor({ timeout: 5000 });
});

await step('Rename turns the title into a field; Enter saves the new name', async () => {
  const r = row('Validate task titles on create');
  await r.hover();
  await r.getByRole('button', { name: 'Rename Validate task titles on create' }).click();
  const input = history.getByLabel('Thread name');
  await input.fill('Task title validation');
  await input.press('Enter');
  await row('Task title validation').waitFor({ timeout: 3000 });
  return (await row('Validate task titles on create').count()) === 0;
});

await step('Escape cancels a rename', async () => {
  const r = row('Task title validation');
  await r.locator('.vx-history-row').focus();
  await page.keyboard.press('F2');
  const input = history.getByLabel('Thread name');
  await input.fill('Something else');
  await input.press('Escape');
  await page.waitForTimeout(200);
  return (await row('Task title validation').count()) === 1 && (await row('Something else').count()) === 0;
});

await step('Delete asks first, and Cancel keeps the thread', async () => {
  const r = row('Why does the task list sort by id?');
  await r.hover();
  await r.getByRole('button', { name: 'Delete Why does the task list sort by id?' }).click();
  const dlg = history.getByRole('alertdialog');
  await dlg.waitFor({ timeout: 2000 });
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  return (await history.getByRole('alertdialog').count()) === 0 && (await r.count()) === 1;
});

await step('Delete from the keyboard removes the thread after the confirm', async () => {
  const r = row('Why does the task list sort by id?');
  await r.locator('.vx-history-row').focus();
  await page.keyboard.press('Delete');
  await history.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('.vx-history-title')].some((e) => e.textContent.includes('sort by id')), null, { timeout: 3000 });
});

await step('the agent-mode rail shows the new name and can rename too', async () => {
  await ev(() => window.__store.getState().setPanel('files'));
  await page.getByRole('radio', { name: 'Agent' }).click();
  const rail = page.locator('.vx-rail');
  const r = rail.locator('.vx-trow', { hasText: 'Task title validation' });
  await r.waitFor({ timeout: 5000 });
  await r.hover();
  await r.getByRole('button', { name: 'Rename Task title validation' }).click();
  const input = rail.getByLabel('Thread name');
  await input.fill('Titles must not be empty');
  await input.press('Enter');
  await rail.locator('.vx-rail-title', { hasText: 'Titles must not be empty' }).waitFor({ timeout: 3000 });
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
