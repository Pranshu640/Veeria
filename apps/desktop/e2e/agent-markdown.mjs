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
await page.locator('.vx-msg-agent').nth(-2).screenshot({ path: process.env.SHOT ?? '/tmp/agent-markdown.png' }).catch(() => {});
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
