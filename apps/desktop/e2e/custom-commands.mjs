// Project commands in the composer against the demo shell: prompt files under
// .veeria/commands (and .claude/commands) show in the "/" list with their description,
// picking one inserts it, and sending expands $1, $2 into the prompt.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/custom-commands.mjs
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
  await ev(() => window.__store.setState({ agentOpen: true }));
  await box.waitFor({ timeout: 5000 });
});

await step('the project commands are listed after the built-ins, with their descriptions', async () => {
  await box.click();
  await box.pressSequentially('/');
  await menu.locator('[role=option]', { hasText: '/review-route' }).waitFor({ timeout: 3000 });
  const r = await rows();
  const route = r.findIndex((x) => x.includes('/review-route'));
  return route > r.findIndex((x) => x.includes('/new')) && r[route].includes('Review a route for missing session checks') && r.some((x) => x.includes('/summarize'));
});

await step('picking a project command inserts it for its arguments', async () => {
  await box.pressSequentially('review-r');
  await box.press('Enter');
  await page.waitForTimeout(100);
  return (await box.inputValue()) === '/review-route ' && (await menu.count()) === 0;
});

await step('sending expands the arguments into the prompt and clears the composer', async () => {
  await box.pressSequentially('tasks error handling');
  await box.press('Enter');
  const msg = page.locator('.vx-msg-user').last();
  await msg.waitFor({ timeout: 3000 });
  const t = await msg.textContent();
  await page.waitForTimeout(100);
  return t.includes('Review the tasks route in src/routes') && t.includes('Focus on error handling.') && (await box.inputValue()) === '';
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
