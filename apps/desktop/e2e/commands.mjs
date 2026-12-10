// Commands the agent asks to run (VEE-032), in the browser demo: approve and watch output,
// stop a running one, decline with a note, a blocked one has no buttons, and typing declines.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/commands.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const card = () => page.locator('.vx-cmd').last();
const send = (t) => page.evaluate((x) => window.__store.getState().send(x), t);

await step('asking shows a pending card with the exact command', async () => {
  await page.getByText('Run the tests').click();
  await card().getByText('Run it').waitFor({ timeout: 5000 });
  return (await card().innerText()).includes('npm test -- --run');
});
await step('approving runs it and streams output to the end', async () => {
  await card().getByText('Run it').click();
  await card().getByText('Running').waitFor({ timeout: 3000 });
  await card().getByText('exit 0').waitFor({ timeout: 8000 });
  return (await card().locator('.vx-cmd-out').innerText()).includes('15 passed');
});
await step('stop ends a running command', async () => {
  await send('Run the tests again');
  await card().getByText('Run it').click({ timeout: 5000 });
  await card().getByText('Stop').click({ timeout: 3000 });
  await card().getByText('Stopped').waitFor({ timeout: 5000 });
});
await step('decline sends the note back', async () => {
  await send('Run the tests once more');
  await card().getByText('Decline…').click({ timeout: 5000 });
  await card().locator('input').fill('Only the auth tests, please');
  await card().getByRole('button', { name: 'Decline', exact: true }).click();
  await card().getByText('Declined').waitFor({ timeout: 3000 });
  await page.getByText('Only the auth tests, please').last().waitFor({ timeout: 5000 });
});
await step('a blocked command has a reason and no buttons', async () => {
  await send('Run a clean: rm the build folder');
  await card().getByText('Blocked').waitFor({ timeout: 5000 });
  const t = await card().innerText();
  return t.includes('never deletes files') && (await card().getByText('Run it').count()) === 0;
});
await step('typing a message declines a pending command', async () => {
  await send('Run the tests');
  await card().getByText('Run it').waitFor({ timeout: 5000 });
  const pending = card();
  await send('Actually, wait');
  await pending.getByText('Declined').waitFor({ timeout: 3000 });
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
