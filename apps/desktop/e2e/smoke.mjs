// UI smoke test against the demo engine (VEE-037 T2): the app loads, the main surfaces open,
// and one change goes from request to plan to review to applied without a page error.
// Run against a dev or preview server with Chrome installed:
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/smoke.mjs
// `pnpm check` starts a preview server and runs this for you.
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

await step('demo project is open', () => ev(() => !!window.__store.getState().project && window.__store.getState().tree.length > 3));
await step('file opens in the editor', async () => {
  const f = await ev(() => window.__store.getState().tree.find((p) => p.endsWith('.ts')));
  await ev((p) => window.__store.getState().open(p), f);
  await page.locator('.monaco-editor').first().waitFor({ timeout: 10000 });
});
await step('command palette lists commands', async () => {
  await ev(() => window.__store.getState().setPalette(true, '>'));
  await page.getByText('Toggle terminal', { exact: false }).first().waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
});
for (const panel of ['search', 'git', 'history', 'learn', 'files']) {
  await step(`${panel} panel opens`, async () => { await ev((p) => window.__store.getState().setPanel(p), panel); await page.waitForTimeout(200); });
}
await step('settings open', async () => {
  await ev(() => window.__store.getState().open('veeria://settings'));
  await page.getByText('Editor font size').waitFor({ timeout: 5000 });
});
await step('output panel shows the core log', async () => {
  await ev(() => { const s = window.__store.getState(); s.setTerm(true); s.setBottom('output'); });
  await page.locator('.vx-output-line').first().waitFor({ timeout: 5000 });
});
await step('model picker: Free, Premium and Sub modes, and the person\'s own plans with what is missing', async () => {
  await ev(() => window.__store.getState().setPicker(true));
  await page.getByRole('tab', { name: 'Premium' }).click({ timeout: 5000 });
  await page.locator('.vx-mrail-item', { hasText: 'GMI Cloud' }).click();
  await page.getByText('Connect GMI Cloud').waitFor({ timeout: 5000 });
  await page.getByRole('tab', { name: 'Sub' }).click();
  await page.locator('.vx-mgroup-head', { hasText: 'Claude Code' }).first().waitFor({ timeout: 5000 });
  await page.locator('.vx-mrail-item', { hasText: 'Gemini CLI' }).click();
  const fix = await page.locator('.vx-sub-fix').first().textContent();
  await page.getByRole('tab', { name: 'Free' }).click();
  await ev(() => window.__store.getState().setPicker(false));
  return fix?.includes('gemini');
});
await step('theme switches', async () => {
  const before = await ev(() => document.documentElement.dataset.theme);
  await ev(() => window.__store.getState().setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
  await page.waitForTimeout(100);
  return before !== (await ev(() => document.documentElement.dataset.theme));
});

// One change end to end: request, clarify, plan, review every hunk, apply.
await step('request gets a plan', async () => {
  await page.getByText('Add login with email and password').click();
  await page.getByText('Answer and plan').click({ timeout: 15000 });
  await page.getByText('Approve plan').click({ timeout: 15000 });
});
await step('first step reaches review', async () => {
  await page.waitForFunction(() => { const s = window.__store.getState(); return s.currentStepId && Object.values(s.hunks).some((h) => h.stepId === s.currentStepId); }, null, { timeout: 20000 });
});
await step('accepting every hunk applies the step', async () => {
  const id = await ev(() => {
    const s = window.__store.getState();
    for (const h of Object.values(s.hunks)) if (h.stepId === s.currentStepId && h.decision === 'pending') s.decide(h.id, 'accepted');
    return s.currentStepId;
  });
  await page.waitForTimeout(300);
  await ev(() => { const s = window.__store.getState(); for (const st of s.plan.steps) for (const sym of st.confirm ?? []) s.confirmSymbol?.(st.id, sym); });
  await ev((sid) => window.__store.getState().applyStep(sid), id);
  await page.waitForFunction((sid) => window.__store.getState().plan.steps.find((x) => x.id === sid)?.status === 'applied', id, { timeout: 20000 });
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
