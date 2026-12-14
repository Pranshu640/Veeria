// Agent mode (VEE-096) against the browser demo: layout, picker in the message box,
// routine changes going through on their own, the briefing tabs and the report.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/agent-mode.mjs
import { chromium } from 'playwright-core';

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

await step('the title bar switches to agent mode', async () => {
  await page.getByRole('radio', { name: 'Agent' }).click();
  await page.locator('.vx-agent.center').waitFor({ timeout: 3000 });
  return (await page.locator('.vx-rail').count()) === 1 && (await page.locator('.vx-brief').count()) === 1;
});
await step('the editor and its terminals stay mounted, hidden', async () => (await page.locator('.vx-main').count()) === 1 && !(await page.locator('.vx-main').isVisible()));
await step('arrow keys move between briefing tabs', async () => {
  await page.getByRole('tab', { name: 'Map' }).focus();
  await page.keyboard.press('ArrowRight');
  const ok = (await page.getByRole('tab', { name: /Changes/ }).getAttribute('aria-selected')) === 'true';
  await page.getByRole('tab', { name: 'Map' }).click();
  return ok;
});
await step('the model picker lives in the message box and opens above it', async () => {
  const chip = page.locator('.vx-composer .vx-model-chip');
  const at = await chip.boundingBox();
  await chip.click();
  const box = await page.locator('.vx-picker.from-composer').boundingBox();
  await page.keyboard.press('Escape');
  return !!box && !!at && box.y + box.height <= at.y && (await page.locator('.vx-titlebar .vx-model-chip').count()) === 0;
});
await step('a task plans and starts', async () => {
  await page.locator('#vx-cmp').fill('Add login with email and password');
  await page.getByRole('button', { name: 'Send' }).click();
  await page.getByRole('button', { name: /Answer and plan/ }).click({ timeout: 15000 });
  await page.getByRole('button', { name: /Approve plan/ }).waitFor({ timeout: 20000 });
  await ev(() => { const s = window.__store.getState(); s.plan.steps.forEach((x) => s.updateStep(x.id, { mode: 'review' })); });
  await page.getByRole('button', { name: /Approve plan/ }).click();
  await page.locator('.vx-block.lamp').waitFor({ timeout: 20000 });
});
await step('routine changes go through on their own; risky ones wait', async () => {
  await page.waitForTimeout(1500);
  return ev(() => {
    const s = window.__store.getState();
    const hs = Object.values(s.hunks).filter((h) => h.stepId === s.currentStepId);
    return hs.some((h) => h.tier === 'risky') && hs.filter((h) => h.tier === 'routine').every((h) => h.decision !== 'pending') && hs.filter((h) => h.tier === 'risky').every((h) => h.decision === 'pending');
  });
});
await step('a waiting risky change opens in the Code tab', async () => (await page.getByRole('tab', { name: 'Code' }).getAttribute('aria-selected')) === 'true' && (await page.locator('.vx-brief-editor .monaco-editor').count()) === 1);
await step('Changes lists each change with its reason', async () => {
  await page.getByRole('tab', { name: /Changes/ }).click();
  return (await page.locator('.vx-brief-change').count()) > 0;
});
await step('a map node opens its code and Ask about this fills the message box', async () => {
  await page.getByRole('tab', { name: 'Map' }).click();
  await page.locator('.vx-brief .vx-node').first().click();
  await page.getByRole('button', { name: 'Ask about this' }).click();
  return /^What does /.test(await page.locator('#vx-cmp').inputValue());
});
await step('finishing the task opens the report', async () => {
  await page.locator('#vx-cmp').fill('');
  for (let i = 0; i < 12; i++) {
    const done = await ev(() => {
      const s = window.__store.getState();
      if (s.plan.steps.every((x) => x.status === 'applied' || x.status === 'skipped')) return true;
      const id = s.currentStepId;
      const st = id && s.plan.steps.find((x) => x.id === id);
      if (!st || st.status !== 'reviewing') return false;
      Object.values(s.hunks).filter((h) => h.stepId === id && h.decision === 'pending').forEach((h) => s.decide(h.id, 'accepted'));
      s.applyStep(id);
      return false;
    });
    if (done) break;
    await page.waitForTimeout(3000);
  }
  await page.waitForTimeout(1000);
  return (await page.getByRole('tab', { name: 'Report' }).getAttribute('aria-selected')) === 'true' && (await page.locator('.vx-brief-stats').count()) === 1;
});
await step('the report leads with one plain sentence', async () => ((await page.locator('.vx-brief-lead').textContent()) ?? '').startsWith('Done'));
const drag = async (sel, dx) => {
  const b = await page.locator(sel).boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + dx, b.y + b.height / 2, { steps: 5 });
  await page.mouse.up();
};
await step('the briefing and thread list resize by dragging', async () => {
  const w0 = (await page.locator('.vx-brief').boundingBox()).width;
  const r0 = (await page.locator('.vx-rail').boundingBox()).width;
  await drag('[role=separator][aria-label="Resize briefing"]', -120);
  await drag('[role=separator][aria-label="Resize thread list"]', 60);
  const w1 = (await page.locator('.vx-brief').boundingBox()).width;
  const r1 = (await page.locator('.vx-rail').boundingBox()).width;
  return Math.abs(w1 - w0 - 120) < 4 && Math.abs(r1 - r0 - 60) < 4;
});
await step('switching back to the editor keeps the work', async () => {
  await page.getByRole('radio', { name: 'Editor' }).click();
  await page.locator('.vx-activity').waitFor({ timeout: 3000 });
  return (await page.locator('.vx-agent:not(.center)').count()) === 1;
});
await step('the side bar resizes by dragging', async () => {
  const w0 = (await page.locator('.vx-side').boundingBox()).width;
  await drag('[role=separator][aria-label="Resize side bar"]', 80);
  return Math.abs((await page.locator('.vx-side').boundingBox()).width - w0 - 80) < 4;
});
await step('split editors resize by dragging', async () => {
  await ev(() => window.__store.getState().splitRight());
  const sep = page.locator('[role=separator][aria-label="Resize editors 1 and 2"]');
  await sep.waitFor({ timeout: 3000 });
  const w0 = (await page.locator('.vx-group').first().boundingBox()).width;
  await drag('[role=separator][aria-label="Resize editors 1 and 2"]', 100);
  return Math.abs((await page.locator('.vx-group').first().boundingBox()).width - w0 - 100) < 6;
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
