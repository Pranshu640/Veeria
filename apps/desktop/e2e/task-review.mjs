// Everything a task changed in one view, with comments on lines that reach veeria as one
// message, against the browser demo.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/task-review.mjs
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.addInitScript(() => { if (!localStorage.getItem('veeria.prefs')) localStorage.setItem('veeria.prefs', JSON.stringify({ onboarded: true, tips: false })); });
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
const ev = (f, a) => page.evaluate(f, a);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const files = page.locator('.vx-rv-file');
const comments = page.locator('.vx-rv-comment');
const applyStep = async () => {
  await page.waitForFunction(() => { const s = window.__store.getState(); return s.currentStepId && Object.values(s.hunks).some((h) => h.stepId === s.currentStepId); }, null, { timeout: 20000 });
  const id = await ev(() => {
    const s = window.__store.getState();
    for (const h of Object.values(s.hunks)) if (h.stepId === s.currentStepId && h.decision === 'pending') s.decide(h.id, 'accepted');
    return s.currentStepId;
  });
  await page.waitForTimeout(300);
  await ev((sid) => window.__store.getState().applyStep(sid), id);
  await page.waitForFunction((sid) => window.__store.getState().plan.steps.find((x) => x.id === sid)?.status === 'applied', id, { timeout: 20000 });
};

await step('with nothing applied it says so', async () => {
  await ev(() => window.__store.getState().open('veeria://review'));
  await page.getByText('Nothing to review yet').waitFor({ timeout: 5000 });
});
await step('an applied step shows up, with its reason and only the changed lines', async () => {
  await page.getByText('Add login with email and password').click();
  await page.getByText('Answer and plan').click({ timeout: 15000 });
  await page.getByText('Approve plan').click({ timeout: 15000 });
  await applyStep();
  await page.getByRole('button', { name: 'Review all changes' }).click({ timeout: 5000 });
  await files.first().waitFor({ timeout: 5000 });
  return (await files.count()) === 1 && (await files.first().locator('.vx-rv-why li').count()) === 1 && (await files.first().locator('.vx-rv-row.add').count()) > 0;
});
await step('the next step joins it without reopening', async () => {
  await applyStep();
  // The step after it opens its own file when it is ready, so that comes first.
  await page.waitForFunction(() => { const s = window.__store.getState(); const x = s.plan.steps[2]; return s.currentStepId === x.id && s.active === x.file; }, null, { timeout: 20000 });
  await ev(() => window.__store.getState().open('veeria://review'));
  await page.waitForFunction(() => document.querySelectorAll('.vx-rv-file').length === 2, null, { timeout: 5000 });
});
await step('a comment is written on a line from the keyboard', async () => {
  const add = files.first().locator('.vx-rv-add');
  await add.first().focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Comment' }).fill('Use the shared helper here.');
  await page.keyboard.press('Control+Enter');
  await comments.first().waitFor({ timeout: 3000 });
  await page.waitForFunction(() => document.activeElement?.classList.contains('vx-rv-add'), null, { timeout: 3000 });
  return (await comments.count()) === 1;
});
await step('a second one with the mouse, on another file', async () => {
  await files.nth(1).locator('.vx-rv-row.add').first().hover();
  await files.nth(1).locator('.vx-rv-row.add .vx-rv-add').first().click();
  await page.getByRole('textbox', { name: 'Comment' }).fill('Name this better.');
  await page.getByRole('button', { name: /^Add comment/ }).click();
  return (await comments.count()) === 2;
});
await step('no accessibility problems, light or dark', async () => {
  await page.addScriptTag({ content: readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8') });
  await files.first().locator('.vx-rv-add').last().click({ force: true });
  const found = [];
  for (const theme of ['light', 'dark']) {
    await ev((t) => window.__store.getState().setTheme(t), theme);
    await page.waitForTimeout(400);
    found.push(...await ev(async () => (await window.axe.run('.vx-rv', { resultTypes: ['violations'] })).violations.map((v) => `${v.id}: ${v.nodes[0].target.join(' ')} ${v.nodes[0].failureSummary}`)));
  }
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await ev(() => window.__store.getState().setTheme('light'));
  await page.keyboard.press('Escape');
  if (found.length) console.log(found.join('\n'));
  return found.length === 0 && (await comments.count()) === 2;
});
await step('a viewed file folds, and comes back when it changes', async () => {
  const box = files.nth(1).getByRole('checkbox', { name: 'Viewed' });
  await box.check();
  await page.waitForFunction(() => document.querySelectorAll('.vx-rv-file')[1].querySelector('.vx-rv-code') === null, null, { timeout: 3000 });
  await box.uncheck();
  return (await files.nth(1).locator('.vx-rv-code').count()) === 1;
});
await step('both go to veeria as one message, with file, line and code', async () => {
  await page.getByRole('textbox', { name: 'Overall note' }).fill('Good shape otherwise.');
  await page.getByRole('button', { name: 'Send 2 comments' }).click();
  await page.getByText(/2 comments (sent|waiting)/).waitFor({ timeout: 5000 });
  const text = await ev(() => { const id = window.__store.getState().threadId; const q = JSON.parse(localStorage.getItem('veeria.queued') ?? '{}')[id]?.at(-1)?.text; return q ?? window.__store.getState().feed.filter((f) => f.kind === 'user').at(-1).text; });
  return /left 2 comments/.test(text) && /Good shape otherwise/.test(text) && /, line \d+\n   > /.test(text) && /Name this better/.test(text) && (await comments.count()) === 0;
});
await step('a half-written comment is still there after leaving the view', async () => {
  await files.first().locator('.vx-rv-add').first().click({ force: true });
  await page.getByRole('textbox', { name: 'Comment' }).fill('Later.');
  await ev(() => { window.__store.getState().closeTab('veeria://review'); });
  await ev(() => { window.__store.getState().open('veeria://review'); });
  await comments.first().waitFor({ timeout: 5000 });
  if ((await page.getByRole('textbox', { name: 'Comment' }).inputValue()) !== 'Later.') return false;
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.getByRole('button', { name: 'Delete', exact: true }).last().click();
  return (await comments.count()) === 0;
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
