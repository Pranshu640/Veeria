// Coach mode in the browser demo (VEE-094): the person writes the step their own way
// (other quotes, order and layout than veeria's version) and it passes; help comes in rungs;
// live checks flag a syntax error while typing.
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

await step('plan approved', async () => {
  await page.getByText('Add login with email and password').click();
  await page.getByText('Answer and plan').click({ timeout: 15000 });
  await page.getByText('Approve plan').click({ timeout: 15000 });
});
await step('one key accepts every routine change of a step', async () => {
  await page.waitForFunction(() => { const s = window.__store.getState(); return s.currentStepId && Object.values(s.hunks).some((h) => h.stepId === s.currentStepId); }, null, { timeout: 20000 });
  const routine = () => ev(() => { const s = window.__store.getState(); return Object.values(s.hunks).filter((h) => h.stepId === s.currentStepId && h.tier === 'routine' && h.decision === 'pending').length; });
  if ((await routine()) === 0) return true;
  await page.getByTestId('accept-routine').click({ timeout: 5000 });
  await page.waitForTimeout(300);
  return (await routine()) === 0;
});
await step('review steps applied until the coach step', async () => {
  for (let i = 0; i < 6; i++) {
    await page.waitForFunction(() => { const s = window.__store.getState(); return s.coach || (s.currentStepId && Object.values(s.hunks).some((h) => h.stepId === s.currentStepId && h.decision === 'pending')); }, null, { timeout: 20000 });
    if (await ev(() => !!window.__store.getState().coach)) return true;
    const id = await ev(() => {
      const s = window.__store.getState();
      for (const h of Object.values(s.hunks)) if (h.stepId === s.currentStepId && h.decision === 'pending') s.decide(h.id, 'accepted');
      return s.currentStepId;
    });
    await page.waitForTimeout(200);
    await ev((sid) => window.__store.getState().applyStep(sid), id);
    await page.waitForFunction((sid) => window.__store.getState().plan.steps.find((x) => x.id === sid)?.status === 'applied', id, { timeout: 20000 });
  }
  return ev(() => !!window.__store.getState().coach);
});
await step('task card shows the goal and the behaviour checks', async () => {
  await page.getByTestId('coach-card').waitFor({ timeout: 10000 });
  await page.waitForFunction(() => { const s = window.__store.getState(); return (s.files[s.coach.file] ?? '').includes('TODO(veeria)'); }, null, { timeout: 5000 });
  await page.getByTestId('coach-cases').waitFor({ state: 'attached', timeout: 5000 });
});
const todos = () => ev(() => { const s = window.__store.getState(); return (s.files[s.coach.file] ?? '').split('\n').filter((l) => l.includes('TODO(veeria)')); });
await step('the file has only the current part: one guide comment and a small strip', async () => {
  await page.getByTestId('coach-strip').waitFor({ timeout: 5000 });
  const t = await todos();
  return t.length === 1 && t[0].includes('Import postLogin');
});
await step('help ladder in the chat, for the current part only', async () => {
  await page.getByTestId('coach-card').getByRole('button', { name: /Nudge/ }).click();
  await page.getByTestId('coach-card').getByRole('button', { name: 'The idea' }).click({ timeout: 5000 });
  await page.getByText('Bring the login handler in').waitFor({ timeout: 5000 });
});
await step('next part moves the one guide comment to where that part goes', async () => {
  await page.getByTestId('coach-next').click();
  await page.waitForFunction(() => { const s = window.__store.getState(); return (s.files[s.coach.file] ?? '').includes('TODO(veeria): Register POST'); }, null, { timeout: 5000 });
  const t = await todos();
  const text = await ev(() => { const s = window.__store.getState(); return s.files[s.coach.file]; });
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes('TODO(veeria)'));
  return t.length === 1 && lines[at - 1].includes("'/register'");
});
const file = await ev(() => window.__store.getState().coach.file);
const setText = async (t) => {
  await page.locator('.monaco-editor .view-lines').first().click({ position: { x: 300, y: 5 } }).catch(() => undefined);
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.insertText(t);
};
await step('live check flags a syntax error while typing', async () => {
  await setText('import { Router } from "express";\nauthRouter.post("/login", (\n');
  await page.waitForFunction(() => window.__store.getState().coach?.live?.notes.length > 0, null, { timeout: 5000 });
});
await step('a version with other quotes, order and layout passes and is applied', async () => {
  await setText(`import { Router } from "express";\n// TODO(veeria): Import postLogin next to postRegister.\nimport {\n  postRegister,\n  postLogin,\n} from "../controllers/authController";\n\nexport const authRouter = Router();\n\nauthRouter.post("/register", postRegister);\nauthRouter.post( "/login",postLogin );\n`);
  await page.waitForTimeout(800);
  await page.getByTestId('coach-check').click();
  const sid = await ev(() => window.__store.getState().currentStepId);
  await page.waitForFunction((sid) => window.__store.getState().plan.steps.find((x) => x.id === sid)?.status === 'applied', sid, { timeout: 15000 });
  // Clean up: the saved file has no guide comments left.
  return ev((f) => !(window.__store.getState().files[f] ?? 'TODO(veeria)').includes('TODO(veeria)'), file);
});
check(`no page errors (${file})`, errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
