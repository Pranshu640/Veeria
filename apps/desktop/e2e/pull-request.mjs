// Opening a pull request from source control, in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/pull-request.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForFunction(() => Object.keys(window.__store?.getState().saved ?? {}).length > 0);
const edit = (n) => page.evaluate((n) => { const s = window.__store.getState(); const p = Object.keys(s.saved)[n]; s.setFile(p, s.saved[p] + '\n// edit'); }, n);
const commit = async (message) => {
  await page.locator('.vx-scm-commit textarea').fill(message);
  await page.locator('.vx-scm-commit button.primary').click();
  await page.locator('.vx-scm-note', { hasText: 'Committed' }).waitFor();
};
await page.evaluate(() => window.__store.getState().setPanel('changes'));
await page.locator('.vx-scm-sync').waitFor();
const open = page.locator('.vx-pr-open');
check('no button with nothing to merge', (await open.count()) === 0);

// Commits made on main go to a new branch.
await edit(0);
await page.locator('.vx-scm-row').first().waitFor();
await commit('Fix the login page\n\nIt kept the old session.');
await open.click();
const form = page.locator('.vx-pr-form');
const title = form.getByLabel('Title');
check('title from the commit', (await title.inputValue()) === 'Fix the login page');
check('description from the commit', (await form.getByLabel('Description').inputValue()) === 'It kept the old session.');
check('suggests a branch', (await form.getByLabel('New branch').inputValue()) === 'fix-the-login-page');
await title.fill('');
check('needs a title', await form.locator('button[type=submit]').isDisabled());
await title.fill('Fix the login page');
await form.getByLabel('Description').fill('Half written');
await page.evaluate(() => window.__store.getState().setPanel('files'));
await page.evaluate(() => window.__store.getState().setPanel('changes'));
check('the text survives a look at another view', (await form.getByLabel('Description').inputValue()) === 'Half written');
await page.locator('.vx-scm').screenshot({ path: process.env.SHOT ?? '/tmp/pr-form.png' }).catch(() => {});
await form.getByLabel('Open as a draft').check();
await form.locator('button[type=submit]').click();
const link = page.locator('.vx-pr-link');
await link.waitFor();
check('shows the open pull request', (await link.innerText()).includes('#12') && (await link.innerText()).includes('Fix the login page'));
check('and its state', (await page.locator('.vx-pr-state').innerText()) === 'Draft · 2 checks running');
check('on the new branch, pushed', (await page.locator('.vx-scm-branch').innerText()).includes('fix-the-login-page') && !(await page.locator('.vx-scm-sync').innerText()).includes('to push'));

// The description comes from the plan and review when the branch holds that work.
const draft = await page.evaluate(() => window.__draftPr(
  { host: 'github', domain: 'github.com', baseRepo: 'a/b', headRepo: 'a/b', branch: 'x', base: 'main', commits: [{ subject: 's', body: '' }], files: ['a.ts'], template: '## Why' },
  {
    plan: { goal: 'Limit logins.', steps: [{ id: '1', file: 'a.ts', intent: 'Count tries', status: 'applied' }, { id: '2', file: 'other.ts', intent: 'Not here', status: 'applied' }] },
    hunks: { h: { stepId: '1', symbol: 'login', tier: 'risky', tierReason: 'Changes sign-in', decision: 'accepted' }, r: { stepId: '1', symbol: 'gone', tier: 'risky', tierReason: 'x', decision: 'rejected' } },
    checks: [{ name: 'tsc', passed: false }, { name: 'tsc', passed: true }],
  },
));
check('description from the plan and review', draft.title === 'Limit logins' && draft.body === '## What changed\n\n- `a.ts`: Count tries\n\n## Please look closely at\n\n- `login`: Changes sign-in\n\n## Checks\n\n- tsc: passed\n\n## Why');
const urls = await page.evaluate(() => {
  const info = { host: 'github', domain: 'github.com', baseRepo: 'team/app', headRepo: 'me/app', branch: 'fix/a', base: 'main', commits: [], files: [], template: null };
  const pr = { branch: 'fix/a', base: 'main', title: 'A & b', body: 'c', draft: false };
  return [window.__prFormUrl(info, pr), window.__prFormUrl({ ...info, host: 'gitlab', domain: 'gitlab.com', headRepo: 'team/app' }, pr), window.__prFormUrl(info, { ...pr, body: 'x'.repeat(9000) })];
});
check('GitHub form from a fork', urls[0].whole && urls[0].url === 'https://github.com/team/app/compare/main...me:fix/a?expand=1&title=A+%26+b&body=c');
check('GitLab form', urls[1].url.startsWith('https://gitlab.com/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=fix%2Fa&merge_request%5Btarget_branch%5D=main'));
check('a long description is left out', !urls[2].whole && urls[2].url.length < 200);
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
