// "Why is this code here?": the tasks and commits behind a function, in the browser demo.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/why.mjs
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: process.env.SHOTS ? 2 : 1 });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const shot = (n) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${n}.png` }) : null);
const store = (fn, arg) => page.evaluate(fn, arg);
const visible = (loc, timeout = 8000) => loc.waitFor({ timeout }).then(() => true, () => false);

await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForFunction(() => window.__store?.getState().project, null, { timeout: 15000 });

// Code from before veeria: the commit tells.
const user = 'src/models/user.ts';
await store((f) => window.__store.getState().open(f), user);
const code = page.locator('.vx-monaco .view-line');
await code.filter({ hasText: 'function createUser' }).click({ button: 'right' });
const item = page.getByRole('menuitem', { name: 'Why is this code here?' });
await item.waitFor();
// Monaco's menu ignores clicks in its first 100 ms, faster than a person's second click.
await page.waitForTimeout(250);
await item.click();
const old = page.getByRole('region', { name: 'Why createUser is here' });
check('the editor menu opens the story', await visible(old));
check('with the commit behind it', await visible(old.getByText('Start with sign-up and tasks')));
check('who and which one', await old.getByText('Dana Reyes').isVisible() && await old.getByText('4e1c9a2').isVisible());
await old.getByRole('button', { name: 'Close' }).click();
check('it closes', await page.getByRole('region', { name: /^Why/ }).count() === 0);

// Code from a task: the reason given then, and the conversation.
await page.getByText('Add login with email and password').click();
await page.getByText('Answer and plan').click({ timeout: 15000 });
await page.getByText('Approve plan').click({ timeout: 15000 });
await page.waitForFunction(() => window.__store.getState().hunks.h1b, null, { timeout: 15000 });
await store(() => { const s = window.__store.getState(); s.decide('h1b', 'accepted'); s.acceptRoutine('s1'); });
await store(() => window.__store.getState().setPanel('learn'));
await page.getByRole('button', { name: 'Catch me up' }).click();
await page.getByRole('button', { name: 'Why normalizeEmail is here' }).click();
const mine = page.getByRole('region', { name: 'Why normalizeEmail is here' });
const reason = await store(() => window.__store.getState().hunks.h1a.reason);
check('a task shows its reason', await visible(mine.getByText(reason)));
check('and that it is not committed', await mine.getByText('not committed', { exact: false }).isVisible());
await shot('why');
check('one card at a time', await page.locator('.vx-catch').count() === 1);
await store(() => window.__store.setState({ agentOpen: false }));
await mine.getByRole('button', { name: 'Open the conversation' }).click();
check('the conversation opens', await store(() => window.__store.getState().agentOpen));

await mine.getByRole('button', { name: 'Close' }).click();
check('closing goes back to catching up', await visible(page.getByRole('region', { name: 'Catching up on normalizeEmail' })));

// A line outside any function says so.
await store((f) => window.__store.getState().open(f), 'src/server.ts');
await code.first().click();
await page.keyboard.press('ControlOrMeta+k');
await page.keyboard.type('Why is this code');
await page.keyboard.press('Enter');
check('no function there', await visible(page.getByText('There is no function at line', { exact: false })));
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs);
await browser.close();
process.exit(failed ? 1 : 0);
