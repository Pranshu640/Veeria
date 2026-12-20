// Notifications when veeria needs you, against the demo shell (browser Notification API,
// stubbed): nothing while the window is in front; in the background a thread that
// asks a question or shows a plan sends one that says why; the setting turns them off.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/notifications.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.addInitScript(() => {
  window.__sent = [];
  window.__away = false;
  class Stub { constructor(title, opts) { window.__sent.push({ title, body: opts?.body ?? '' }); } }
  Stub.permission = 'granted';
  Stub.requestPermission = async () => 'granted';
  window.Notification = Stub;
  document.hasFocus = () => !window.__away;
});
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
const ev = (f, a) => page.evaluate(f, a);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const sent = () => ev(() => window.__sent);
const status = (s) => page.waitForFunction((x) => window.__store.getState().thread.status === x, s, { timeout: 8000 });

await step('nothing is sent while veeria is in front', async () => {
  await ev(() => window.__store.setState({ agentOpen: true }));
  await page.getByText('Add login with email and password').click();
  await status('awaiting-you');
  await page.waitForTimeout(300);
  return (await sent()).length === 0;
});

await step('in the background, a plan waiting sends a notification that says so', async () => {
  await ev(() => { window.__away = true; });
  await page.getByRole('button', { name: 'Answer and plan' }).click();
  await page.waitForFunction(() => window.__sent.length > 0, null, { timeout: 8000 });
  const [n] = await sent();
  return n.title === 'veeria needs you' && n.body.includes('has a plan for you to approve');
});

await step('the setting turns notifications off', async () => {
  await ev(() => { window.__sent.length = 0; });
  await ev(() => window.__store.getState().open('veeria://settings'));
  await ev(() => { window.__away = false; });
  const sw = page.getByRole('switch', { name: 'Notify me when veeria needs me' });
  await sw.click();
  if ((await sw.getAttribute('aria-checked')) !== 'false') return false;
  await ev(() => { window.__away = true; });
  await page.getByRole('button', { name: 'Approve plan' }).click();
  await page.waitForTimeout(2500);
  return (await sent()).length === 0;
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
