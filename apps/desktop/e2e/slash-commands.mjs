// The / command menu in the composer against the demo shell: "/" at the start lists
// commands, the query narrows them, picking one runs it (or inserts it when it takes
// text), a full "/name" sent with Enter runs it, and "/stop" ends a running turn.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/slash-commands.mjs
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
const box = page.locator('#vx-cmp');
const menu = page.getByTestId('composer-menu');
const rows = () => menu.locator('[role=option]').allTextContents();
const fresh = async (t) => { await box.fill(''); await box.click(); await box.pressSequentially(t); await page.waitForTimeout(100); };

await step('agent panel is open', async () => {
  await ev(() => window.__store.setState({ agentOpen: true }));
  await box.waitFor({ timeout: 5000 });
});

await step('"/" at the start lists commands', async () => {
  await fresh('/');
  await menu.waitFor({ timeout: 2000 });
  const r = await rows();
  return (await menu.textContent()).includes('Commands') && r.some((x) => x.includes('/new')) && r.some((x) => x.includes('/walk'));
});

await step('a stop command is not offered while veeria rests', async () => !(await rows()).some((x) => x.startsWith('/stop')));

await step('"/" inside a message is not a command', async () => {
  await fresh('use src/ or /');
  return (await menu.count()) === 0;
});

await step('the query narrows the list', async () => {
  await fresh('/coa');
  const r = await rows();
  return r[0].includes('/coach');
});

await step('picking a command runs it and clears the text', async () => {
  await box.press('Enter');
  await page.waitForTimeout(100);
  return (await ev(() => window.__store.getState().thread.mode)) === 'coach' && (await box.inputValue()) === '';
});

await step('a command that takes text is inserted, not run', async () => {
  await fresh('/wal');
  await box.press('Tab');
  await page.waitForTimeout(100);
  return (await box.inputValue()) === '/walk ' && (await menu.count()) === 0;
});

await step('a full "/review" sent with Enter runs it instead of sending', async () => {
  await fresh('/review');
  await box.press('Escape');
  const before = await page.locator('.vx-msg-user').count();
  await box.press('Enter');
  await page.waitForTimeout(150);
  return (await ev(() => window.__store.getState().thread.mode)) === 'review' && (await page.locator('.vx-msg-user').count()) === before && (await box.inputValue()) === '';
});

await step('"/stop" ends a turn that waits on the person', async () => {
  await fresh('Add login with email and password');
  await box.press('Enter');
  await page.waitForFunction(() => window.__store.getState().thread.status === 'awaiting-you', null, { timeout: 8000 });
  await fresh('/sto');
  const r = await rows();
  if (!r[0]?.includes('/stop')) return false;
  await box.press('Enter');
  await page.waitForFunction(() => window.__store.getState().thread.status === 'idle', null, { timeout: 3000 });
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
