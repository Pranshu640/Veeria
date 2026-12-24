// Catching up on code that landed unread (Learn), in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/catch-up.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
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
await store(() => window.__store.getState().setPanel('learn'));
const card = page.locator('.vx-catch');
// A project you don't know yet: a few functions to start with, then the quiet line.
check('new code offers a place to start', await visible(card.getByText('New to this code?', { exact: false })));
await shot('0-start');
await card.getByRole('button', { name: 'Show me' }).click();
check('it says why this one', await visible(card.getByText('Much of this project runs through it', { exact: false })));
check('with a brief', await visible(card.getByText('Stores a new session', { exact: false })));
await card.getByRole('button', { name: 'Got it' }).click();
await visible(card.getByText('Inserts a user', { exact: false }));
await card.getByRole('button', { name: 'Skip' }).click();
check('then there is nothing to catch up on', await visible(card.getByText("You're caught up.", { exact: false })));

await page.getByText('Add login with email and password').click();
await page.getByText('Answer and plan').click({ timeout: 15000 });
await page.getByText('Approve plan').click({ timeout: 15000 });
// Step 1: open the risky change only, then accept the whole step.
await page.waitForFunction(() => window.__store.getState().hunks.h1b, null, { timeout: 15000 });
await store(() => { const s = window.__store.getState(); s.decide('h1b', 'accepted'); s.acceptRoutine('s1'); });
await store(() => window.__store.getState().setPanel('learn'));
check('an unopened change is listed', await visible(card.getByText('1 function you haven\'t read', { exact: false })));
check('and named', await card.getByText('normalizeEmail').isVisible());
await shot('1-idle');

await card.getByRole('button', { name: 'Catch me up' }).click();
check('the brief arrives', await visible(card.getByText('Trims an email', { exact: false })));
check('the code opens beside it', await store(() => window.__store.getState().active === 'src/models/user.ts'));
await shot('2-brief');
await card.getByRole('button', { name: 'Test me' }).click();
await card.getByRole('button', { name: 'A second account is created' }).click();
check('a wrong answer is explained', await visible(card.getByText('Not quite.')));
check('the right one is marked', await card.locator('.vx-opt.right').innerText() === 'The lookup finds the account');
await shot('3-answer');
await card.getByRole('button', { name: 'Done' }).click();
check('done, back to the quiet line', await visible(card.getByText("You're caught up.", { exact: false })));

// The end-of-task line: only for this plan, only when nothing is running, and it can be dismissed.
await page.waitForFunction(() => window.__store.getState().hunks.h2a, null, { timeout: 15000 });
await store(() => { const s = window.__store.getState(); s.decide('h2b', 'accepted'); s.decide('h2c', 'accepted'); s.acceptRoutine('s2'); });
await visible(card.getByText('LoginError'));
check('no line while the task runs', await page.locator('.vx-catch-line').count() === 0);
await store(() => window.__store.setState((s) => ({ plan: { ...s.plan, status: 'done', steps: s.plan.steps.map((x) => ({ ...x, status: 'applied' })) }, thread: { ...s.thread, status: 'done' } })));
check('one line after the task', await visible(page.locator('.vx-catch-line')));
await shot('4-task-line');
await page.locator('.vx-catch-line').getByRole('button', { name: 'Dismiss' }).click();
check('dismissed', await page.locator('.vx-catch-line').count() === 0);

// Before a commit.
await store(() => window.__store.getState().setPanel('changes'));
const commit = page.getByRole('button', { name: "1 function in here you haven't read" });
check('the commit box says what is unread', await visible(commit));
await shot('5-commit');
await commit.click();
check('and opens it', await visible(card.getByText('this commit', { exact: false })));
await card.getByRole('button', { name: 'Skip' }).click();
check('skipping clears it', await visible(card.getByText("You're caught up.", { exact: false })));

// A function you knew that changed under you: the two versions side by side.
await store(() => {
  const s = window.__store.getState();
  const file = 'src/controllers/authController.ts';
  const h = { ...s.hunks.h1a, id: 'x1', stepId: 's3', symbol: 'postRegister', auto: true, decision: 'accepted', reason: 'Sign-up sets the same cookie.' };
  s.setDisk(file, s.saved[file].replace("res.cookie('sid', session.id", "res.cookie('session', session.id"));
  window.__store.setState({ hunks: { ...s.hunks, x1: h } });
  s.setPanel('learn');
});
await card.getByRole('button', { name: 'Catch me up' }).click();
check('it says you knew it', await visible(card.getByText('Changed since you knew it', { exact: false })));
await card.getByRole('button', { name: 'See what changed' }).click();
check('the two versions open', await visible(page.locator('.vx-diff-host .modified-in-monaco-diff-editor').getByText('session', { exact: false }).first()));
check('the tab is named after the function', await page.getByRole('tab', { name: 'postRegister (what changed)' }).count() === 1 || await page.getByText('postRegister (what changed)').count() > 0);
await page.waitForTimeout(400);
await shot('6-since');

// Source control says it too, once the change is committed.
await card.getByRole('button', { name: 'Stop catching up' }).click();
await store(() => window.__store.getState().setPanel('changes'));
await page.locator('.vx-scm-commit textarea').fill('Rename the cookie');
await page.getByRole('button', { name: 'Commit all' }).click();
const knew = page.getByRole('button', { name: '1 function you knew has changed' });
check('source control lists code you knew that changed', await visible(knew));
await shot('7-pull');
await knew.click();
check('and opens it in Learn', await visible(card.getByText('code you knew', { exact: false })));

// And so does the pull request form, which keeps what was written.
await store(() => window.__store.getState().setPanel('changes'));
await page.locator('.vx-pr-open').click();
const form = page.locator('.vx-pr-form');
await form.getByLabel('Title').fill('Rename it');
const ask = form.getByRole('button', { name: "1 function in here you haven't read" });
check('the pull request form says what is unread', await visible(ask));
await shot('8-pr');
await ask.click();
check('and opens it, without sending the form', await visible(card.getByText('this pull request', { exact: false })) && await page.locator('.vx-pr-link').count() === 0);
await store(() => window.__store.getState().setPanel('changes'));
check('the form is still there', await form.getByLabel('Title').inputValue() === 'Rename it');
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs);
await browser.close();
process.exit(failed ? 1 : 0);
