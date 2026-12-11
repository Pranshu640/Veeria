// Clickable file paths in the terminal (VEE-054) against the demo shell: tsc, node and
// Python styles link to project files; ⌘/Ctrl-click opens the file at the line.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/terminal-links.mjs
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
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';

const rowOf = async (text) => {
  const rows = page.locator('.xterm-rows > div');
  const n = await rows.count();
  for (let i = n - 1; i >= 0; i--) if ((await rows.nth(i).textContent()).includes(text)) return rows.nth(i);
  return null;
};
const clickText = async (row, text, modifiers) => {
  const box = await row.boundingBox();
  const full = await row.textContent();
  const cw = box.width / Math.max(full.length, 1);
  const charW = await page.evaluate(() => { const m = document.querySelector('.xterm-char-measure-element'); return m ? m.getBoundingClientRect().width / Math.max(m.textContent.length, 1) : 0; });
  const x = box.x + (full.indexOf(text) + 2) * (charW || cw);
  await page.mouse.move(x, box.y + box.height / 2);
  await page.waitForTimeout(150);
  for (const k of modifiers) await page.keyboard.down(k);
  await page.mouse.down(); await page.mouse.up();
  for (const k of modifiers) await page.keyboard.up(k);
};

await step('terminal opens', async () => {
  await ev(() => { const s = window.__store.getState(); s.setTerm(true); s.setBottom('terminal'); });
  await page.locator('.xterm-rows').first().waitFor({ timeout: 5000 });
  await page.locator('.xterm-helper-textarea').first().focus();
});
const say = async (line) => { await page.keyboard.type(`echo ${line}`); await page.keyboard.press('Enter'); await page.waitForTimeout(200); };

await step('a plain click on a path does nothing', async () => {
  await say('src/models/user.ts:5:3 error TS2322');
  const row = await rowOf('user.ts:5:3 error');
  await clickText(row, 'src/models/user.ts', []);
  await page.waitForTimeout(300);
  return (await ev(() => window.__store.getState().active)) !== 'src/models/user.ts';
});
await step('mod-click opens node-style path:line:col', async () => {
  const row = await rowOf('user.ts:5:3 error');
  await clickText(row, 'src/models/user.ts', [mod]);
  await page.waitForFunction(() => window.__store.getState().active === 'src/models/user.ts' && window.__store.getState().revealLine?.line === 5, null, { timeout: 3000 });
});
await step('tsc-style path(line,col) links', async () => {
  await ev(() => window.__store.getState().setBottom('terminal'));
  await page.locator('.xterm-helper-textarea').first().focus();
  await say('src/routes/tasks.ts(7,2): error');
  const row = await rowOf('tasks.ts(7,2)');
  await clickText(row, 'src/routes/tasks.ts', [mod]);
  await page.waitForFunction(() => window.__store.getState().active === 'src/routes/tasks.ts' && window.__store.getState().revealLine?.line === 7, null, { timeout: 3000 });
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
