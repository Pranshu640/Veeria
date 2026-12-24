// Keyboard flow around the composer against the demo shell: a shortcut focuses the
// message box, Up and Down walk through earlier messages (a typed draft is kept), a
// shortcut stops veeria, and shortcuts move to the next and previous thread.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/composer-keys.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.addInitScript(() => {
  if (!sessionStorage.getItem('seeded')) {
    localStorage.setItem('veeria.promptHistory', JSON.stringify(['older prompt', 'newest prompt']));
    sessionStorage.setItem('seeded', '1');
  }
});
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
const ev = (f, a) => page.evaluate(f, a);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const box = page.locator('#vx-cmp');
const value = () => box.inputValue();
const st = (k) => ev((key) => window.__store.getState()[key], k);

await step('the shortcut opens the agent panel and focuses the message box', async () => {
  await ev(() => window.__store.setState({ agentOpen: false }));
  await page.locator('body').click({ position: { x: 600, y: 400 } });
  await page.keyboard.press('ControlOrMeta+Alt+KeyI');
  await box.waitFor({ timeout: 3000 });
  await page.waitForTimeout(100);
  return ev(() => document.activeElement?.id === 'vx-cmp');
});

await step('Up recalls the newest message, then older ones, and stops at the oldest', async () => {
  await box.press('ArrowUp');
  const a = await value();
  await box.press('ArrowUp');
  const b = await value();
  await box.press('ArrowUp');
  return a === 'newest prompt' && b === 'older prompt' && (await value()) === 'older prompt';
});

await step('Down walks forward and then back to the empty draft', async () => {
  await box.press('ArrowDown');
  const a = await value();
  await box.press('ArrowDown');
  return a === 'newest prompt' && (await value()) === '';
});

await step('a typed draft is not replaced by Up', async () => {
  await box.fill('my draft');
  await box.press('ArrowUp');
  return (await value()) === 'my draft';
});

await step('a sent message joins the history', async () => {
  await box.fill('Add login with email and password');
  await box.press('Enter');
  await page.waitForFunction(() => window.__store.getState().thread.status === 'awaiting-you', null, { timeout: 8000 });
  await box.press('ArrowUp');
  const v = await value();
  const ok = v === 'Add login with email and password';
  // What the box, the store and the saved history held, for a run that cannot be repeated.
  if (!ok) console.log(JSON.stringify(await ev((read) => ({
    read, box: document.querySelector('#vx-cmp')?.value, draft: window.__store.getState().draft,
    focus: document.activeElement?.id || document.activeElement?.className,
    history: localStorage.getItem('veeria.promptHistory'), sends: window.__store.getState().feed.filter((f) => f.kind === 'user').length,
  }), v)));
  await box.fill('');
  return ok;
});

await step('the stop shortcut ends a turn that waits on the person', async () => {
  await page.keyboard.press('ControlOrMeta+Alt+Period');
  await page.waitForFunction(() => window.__store.getState().thread.status === 'idle', null, { timeout: 3000 });
});

await step('next and previous thread shortcuts move through the thread list', async () => {
  await page.keyboard.press('ControlOrMeta+Alt+BracketRight');
  await page.waitForFunction(() => window.__store.getState().threadId === 'past-1', null, { timeout: 3000 });
  // A repeat of one command within 150 ms counts once (the native menu and the page both see keys).
  await page.waitForTimeout(200);
  await page.keyboard.press('ControlOrMeta+Alt+BracketRight');
  await page.waitForFunction(() => window.__store.getState().threadId === 'past-2', null, { timeout: 3000 });
  await page.keyboard.press('ControlOrMeta+Alt+BracketLeft');
  await page.waitForFunction(() => window.__store.getState().threadId === 'past-1', null, { timeout: 3000 });
  return (await st('agentOpen')) === true;
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
