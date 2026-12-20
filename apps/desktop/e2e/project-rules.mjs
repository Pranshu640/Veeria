// The project rules row in Settings against the demo shell: it says when the project has
// no rules files, lists AGENTS.md, CLAUDE.md and .veeria/guidelines.md in the order
// the agent reads them, and settings search finds it by file name.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/project-rules.mjs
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
const files = page.getByTestId('rules-files');

await step('the row says when the project has no rules files', async () => {
  await ev(() => window.__store.getState().open('veeria://settings'));
  await files.waitFor({ timeout: 5000 });
  return (await files.textContent()).includes('None yet');
});

await step('rules files at the root are listed in the order the agent reads them', async () => {
  await ev(() => window.__store.setState((s) => ({ tree: ['CLAUDE.md', ...s.tree, 'AGENTS.md', '.veeria/guidelines.md', 'docs/AGENTS.md'] })));
  const names = await files.getByRole('button').allTextContents();
  return names.map((n) => n.trim()).join(',') === '.veeria/guidelines.md,AGENTS.md,CLAUDE.md';
});

await step('settings search finds the row by file name', async () => {
  await page.getByPlaceholder(/search/i).first().fill('agents.md');
  await page.waitForTimeout(100);
  return (await files.count()) === 1 && (await page.getByText('Always-risky paths').count()) === 0;
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
