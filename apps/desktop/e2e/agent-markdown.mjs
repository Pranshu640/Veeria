// veeria's replies render as Markdown (VEE-060), in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/agent-markdown.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForFunction(() => !!window.__store?.getState().project, null, { timeout: 15000 });
const reply = [
  "Tests can't run yet. Here's what I found:",
  '',
  '- `npm test` runs `vitest run`, but **vitest isn\'t installed**.',
  '- There are **no `node_modules`** at all.',
  '  - nested under the second',
  '',
  'To fix it:',
  '1. Add `vitest` as a devDependency.',
  '2. Install: `npm install`.',
  '',
  '```ts',
  'const a = 1 < 2 && "<b>not html</b>";',
  '```',
  'Keep snake_case_names and 2 * 3 * 4 as they are. <img src=x onerror=alert(1)> See [the docs](https://vitest.dev) or [this](javascript:alert(1)).',
].join('\n');
await page.evaluate((text) => {
  const s = window.__store;
  s.setState({ agentOpen: true, feed: [...s.getState().feed, { kind: 'agent', id: 'md-test', text, done: true }] });
}, reply);
const body = page.locator('.vx-msg-agent .vx-chat-md').last();
await body.waitFor({ timeout: 5000 });
check('bullet list has two items', (await body.locator(':scope > ul > li').count()) === 2);
check('nested list under the second item', (await body.locator(':scope > ul > li').nth(1).locator('ul > li').count()) === 1);
check('numbered list has two items', (await body.locator(':scope > ol > li').count()) === 2);
check('bold renders', (await body.locator('strong').first().innerText()) === "vitest isn't installed");
check('code inside bold renders', (await body.locator('strong .vx-chat-md-code').count()) === 1);
check('inline code renders', (await body.locator('.vx-chat-md-code', { hasText: 'vitest run' }).count()) === 1);
check('no stray markers', !(await body.innerText()).includes('**') && !(await body.innerText()).includes('`'));
check('code block keeps its text', (await body.locator('pre').innerText()).includes('"<b>not html</b>"'));
const copy = body.getByRole('button', { name: 'Copy code' });
await page.evaluate(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async text => { window.copiedCode = text; } },
  });
});
await copy.focus();
await copy.press('Enter');
await copy.getByText('Copied', { exact: true }).waitFor();
check('keyboard copies exact text', await page.evaluate(() => window.copiedCode) === await body.locator('pre code').textContent());
await copy.getByText('Copy', { exact: true }).waitFor({ timeout: 4000 });
check('copy feedback resets', await copy.isVisible());
check('no HTML from the reply', (await body.locator('img, b').count()) === 0);
check('snake_case and maths stay plain', (await body.innerText()).includes('snake_case_names and 2 * 3 * 4'));
check('web link is a link', (await body.locator('a.vx-chat-md-link').getAttribute('href')) === 'https://vitest.dev');
check('other schemes are not links', (await body.locator('a').count()) === 1);
// Half-streamed: an open fence and an unclosed bold stay readable.
await page.evaluate(() => {
  const s = window.__store;
  s.setState({ feed: [...s.getState().feed, { kind: 'agent', id: 'md-stream', text: 'Working on **it\n```js\nlet x', done: false }] });
});
const live = page.locator('.vx-msg-agent .vx-chat-md').last();
check('streaming: open fence becomes code', (await live.locator('pre').innerText()).includes('let x'));
check('streaming: unclosed bold stays literal', (await live.innerText()).includes('**it'));
check('streaming: caret shown', (await page.locator('.vx-msg-agent').last().locator('.vx-caret').count()) === 1);
// GFM tables (issue 58): alignment, code and escaped pipes in cells, short rows, streaming.
const table = [
  'Each one gets through:',
  '',
  '| Command | Why it isn\'t refused | Line |',
  '|---|:---|---:|',
  '| `nice -n 10 rm -rf src` | `program()` skips **one** value | `:235` |',
  '| `echo x >\\| ~/.zshrc` | the redirect is a\\|b |',
  '| `bash -ec \'rm\'` | flags are combined | `:384` |',
  '',
  'After the table.',
].join('\n');
await page.evaluate((text) => {
  const s = window.__store;
  s.setState({ feed: [...s.getState().feed, { kind: 'agent', id: 'md-table', text, done: true }] });
}, table);
const tb = page.locator('.vx-msg-agent .vx-chat-md').last();
check('table: renders a table', (await tb.locator('table').count()) === 1);
check('table: header has three cells', (await tb.locator('th').count()) === 3);
check('table: three body rows', (await tb.locator('tbody tr').count()) === 3);
check('table: no raw pipe rows', !(await tb.innerText()).includes('|---|'));
check('table: code in a cell', (await tb.locator('td .vx-chat-md-code', { hasText: 'nice -n 10' }).count()) === 1);
check('table: bold in a cell', (await tb.locator('td strong').innerText()) === 'one');
check('table: escaped pipe stays text', (await tb.locator('tbody tr').nth(1).locator('td').nth(1).innerText()) === 'the redirect is a|b');
check('table: short row gets an empty cell', (await tb.locator('tbody tr').nth(1).locator('td').count()) === 3);
check('table: right alignment', (await tb.locator('th').nth(2).evaluate((e) => e.style.textAlign)) === 'right');
check('table: text after it is a paragraph', (await tb.locator(':scope > p').last().innerText()) === 'After the table.');
await page.evaluate(() => {
  const s = window.__store;
  s.setState({ feed: [...s.getState().feed, { kind: 'agent', id: 'md-table-live', text: '| A | B |\n|---|---|\n| 1 | tw', done: false }] });
});
const lt = page.locator('.vx-msg-agent .vx-chat-md').last();
check('table: streaming row shows', (await lt.locator('tbody td').nth(1).innerText()) === 'tw');
await page.evaluate(() => {
  const s = window.__store;
  s.setState({ feed: [...s.getState().feed, { kind: 'agent', id: 'md-table-edge', text: '| A | B |\n|---|---|\n| ` | keep |\nonly-one-cell', done: true }] });
});
const et = page.locator('.vx-msg-agent .vx-chat-md').last();
check('table: lone backtick keeps cells apart', (await et.locator('tbody tr').first().locator('td').nth(1).innerText()) === 'keep');
check('table: a row with one cell and no pipe', (await et.locator('tbody tr').count()) === 2);
await tb.screenshot({ path: '/tmp/agent-table.png' }).catch(() => {});
await page.locator('.vx-msg-agent').nth(-2).screenshot({ path: process.env.SHOT ?? '/tmp/agent-markdown.png' }).catch(() => {});
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
