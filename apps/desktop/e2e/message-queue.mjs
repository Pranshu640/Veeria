// While veeria works: how long it has been, a Stop button, and messages that wait for
// the end of the turn, against the browser demo.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/message-queue.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.addInitScript(() => { if (!localStorage.getItem('veeria.prefs')) localStorage.setItem('veeria.prefs', JSON.stringify({ onboarded: true, tips: false })); });
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const box = page.locator('#vx-cmp');
const bar = page.getByTestId('turn-bar');
const rows = page.locator('.vx-queue-row');
const said = () => page.evaluate(() => window.__store.getState().feed.filter((f) => f.kind === 'user').map((f) => f.text));
const send = async (text) => { await box.fill(text); await box.press('Enter'); };
const runTests = async () => {
  await page.locator('.vx-cmd, .vx-card').getByRole('button', { name: /^Run/ }).last().click({ timeout: 8000 });
  await bar.waitFor({ timeout: 3000 });
};

await step('a resting thread has no turn bar', async () => (await bar.count()) === 0);
await step('the bar shows how long veeria has been working', async () => {
  await send('Run the tests');
  await runTests();
  return /Working for \d+ s/.test(await bar.innerText());
});
await step('a message sent mid-turn waits, out of the conversation', async () => {
  await send('Run the tests again');
  // Checked in one go: on a slow machine the turn can end between two looks.
  await page.waitForFunction(() => document.querySelector('.vx-queue-row')?.textContent.includes('Sends when this turn ends')
    && document.querySelector('#vx-cmp').value === ''
    && window.__store.getState().feed.filter((f) => f.kind === 'user').length === 1, null, { timeout: 3000 });
});
await step('it goes out on its own when the turn ends', async () => {
  await page.waitForFunction(() => window.__store.getState().feed.some((f) => f.kind === 'user' && f.text === 'Run the tests again'), null, { timeout: 8000 });
  return (await rows.count()) === 0;
});
await step('Stop keeps the waiting messages', async () => {
  await runTests();
  await send('Then add a test for paging');
  await send('And one for sorting');
  await bar.getByRole('button', { name: 'Stop' }).click();
  await page.waitForTimeout(1500);
  return (await rows.count()) === 2 && /You stopped veeria/.test(await rows.first().innerText()) && (await said()).length === 2;
});
await step('Edit puts a waiting message back in the box', async () => {
  await rows.nth(1).getByRole('button', { name: 'Edit message' }).click();
  return (await box.inputValue()) === 'And one for sorting' && (await rows.count()) === 1;
});
await step('waiting messages survive a restart, and wait for you', async () => {
  await page.reload();
  await page.waitForTimeout(1500);
  return (await rows.count()) === 1 && /last time/.test(await rows.first().innerText());
});
await step('Send sends it, and Remove removes one', async () => {
  await rows.first().getByRole('button', { name: 'Send', exact: true }).click();
  await page.waitForFunction(() => window.__store.getState().feed.some((f) => f.kind === 'user' && f.text === 'Then add a test for paging'), null, { timeout: 3000 });
  await bar.waitFor({ timeout: 3000 });
  await send('Never mind');
  await rows.first().getByRole('button', { name: 'Remove message' }).click();
  return (await rows.count()) === 0;
});
await step('a model that has gone quiet is named', async () => {
  await page.reload();
  await page.waitForTimeout(1500);
  await page.evaluate(() => {
    window.__demo.emit({ type: 'agent.status', threadId: window.__store.getState().threadId, status: 'working', mood: 'awake', line: 'working' });
    const real = Date.now;
    Date.now = () => real() + 45000;
  });
  await bar.getByText(/Nothing from big-pickle for 4\d s/).waitFor({ timeout: 3000 });
  if (process.env.SHOT) { await send('Then add a test for paging'); await page.screenshot({ path: process.env.SHOT }); }
});
check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
