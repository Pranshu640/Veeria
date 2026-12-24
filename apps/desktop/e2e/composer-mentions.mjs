// @-mentions in the composer against the demo shell: typing @ lists project files,
// the arrow keys and Enter pick one, Escape closes the list, an email address is not a
// mention, and sending carries the named file on the message.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/composer-mentions.mjs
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

await step('agent panel is open', async () => {
  await ev(() => window.__store.setState({ agentOpen: true, active: null }));
  await box.waitFor({ timeout: 5000 });
});

await step('typing @ lists project files', async () => {
  await box.click();
  await box.pressSequentially('Why does @');
  await menu.waitFor({ timeout: 2000 });
  return (await rows()).length > 0;
});

await step('the query narrows the list, best match first', async () => {
  await box.pressSequentially('authcon');
  await page.waitForTimeout(100);
  const r = await rows();
  return r.length >= 1 && r[0].includes('authController.ts');
});

await step('Enter picks the highlighted file and closes the list', async () => {
  await box.press('Enter');
  const v = await box.inputValue();
  return v === 'Why does @src/controllers/authController.ts ' && (await menu.count()) === 0;
});

await step('typing on right after a pick lands after it', async () => {
  // Both keys in one frame, as from a fast typist or a busy machine.
  const v = await page.evaluate(() => new Promise((done) => {
    const el = document.querySelector('#vx-cmp');
    const type = (t) => document.execCommand('insertText', false, t);
    const at = el.value.length;
    type('@task');
    requestAnimationFrame(() => {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      queueMicrotask(() => { type('x'); type('y'); requestAnimationFrame(() => requestAnimationFrame(() => { type('z'); done(el.value.slice(at)); })); });
    });
  }));
  await box.press('Backspace'); await box.press('Backspace'); await box.press('Backspace');
  return /^@\S+ xyz$/.test(v);
});

await step('the arrow keys move the highlight', async () => {
  await box.pressSequentially('and @task');
  await menu.waitFor({ timeout: 2000 });
  const first = await menu.locator('[aria-selected=true]').textContent();
  await box.press('ArrowDown');
  const second = await menu.locator('[aria-selected=true]').textContent();
  return first !== second;
});

await step('Escape closes the list and keeps the text', async () => {
  const before = await box.inputValue();
  await box.press('Escape');
  await page.waitForTimeout(100);
  return (await menu.count()) === 0 && (await box.inputValue()) === before && (await page.locator('.vx-agent').count()) === 1;
});

await step('an email address does not open the list', async () => {
  await box.fill('');
  await box.pressSequentially('mail me@task');
  await page.waitForTimeout(100);
  return (await menu.count()) === 0;
});

await step('sending attaches the named file and keeps the @path in the message', async () => {
  await box.fill('Why does @src/controllers/authController.ts reject empty emails?');
  await box.press('Enter');
  const msg = page.locator('.vx-msg-user').last();
  await msg.waitFor({ timeout: 3000 });
  const ctx = await msg.locator('.vx-msg-ctx').textContent();
  const text = await msg.textContent();
  const atts = await ev(() => window.__store.getState().attachments.length);
  return ctx.includes('authController.ts') && text.includes('@src/controllers/authController.ts') && atts === 0;
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
