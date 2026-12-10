// Accessibility check (VEE-040): axe-core over the main screens in the browser demo, light and dark,
// plus keyboard movement between editor tabs. Monaco's line-number gutter is left out on purpose
// (faint by design, and screen readers get line numbers from the editor itself).
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/a11y.mjs
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/'); await page.waitForTimeout(2000);
const ev = (f, a) => page.evaluate(f, a);
const all = {};
const scans = [];
async function scan(label) {
  scans.push(label);
  await page.addScriptTag({ content: axe });
  const r = await ev(async () => (await window.axe.run({ exclude: [['.monaco-editor .margin']] }, { resultTypes: ['violations'] })).violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, n: v.nodes.length, ex: v.nodes.slice(0, 40).map((x) => x.target.join(' ') + ' :: ' + x.failureSummary.split('\n').slice(1, 2).join('')) })));
  for (const v of r) { const k = v.id; all[k] ??= { ...v, where: [] }; all[k].where.push(`${label}(${v.n})`); }
}
await scan('home');
const f = await ev(() => window.__store.getState().tree.find((p) => p.endsWith('.ts')));
await ev((p) => window.__store.getState().open(p), f); await page.waitForTimeout(800); await scan('editor');
for (const p of ['search', 'git', 'history', 'learn']) { await ev((x) => window.__store.getState().setPanel(x), p); await page.waitForTimeout(300); await scan(p); }
await ev(() => window.__store.getState().open('veeria://settings')); await page.waitForTimeout(500); await scan('settings');
await ev(() => { const s = window.__store.getState(); s.setTerm(true); s.setBottom('problems'); }); await page.waitForTimeout(500); await scan('problems');
await ev(() => window.__store.getState().setPalette(true, '>')); await page.waitForTimeout(300); await scan('palette'); await page.keyboard.press('Escape');
await ev(() => document.documentElement.dataset.theme = 'dark'); await ev(() => window.__store.getState().setTheme('dark')); await page.waitForTimeout(300); await scan('dark');
await ev(() => document.documentElement.dataset.theme = 'light'); await ev(() => window.__store.getState().setTheme('light'));
await page.getByText('Add login with email and password').click();
await page.getByText('Answer and plan').waitFor({ timeout: 15000 }); await scan('clarify');
await page.getByText('Answer and plan').click();
await page.getByText('Approve plan').waitFor({ timeout: 15000 }); await scan('plan');
await page.getByText('Approve plan').click(); await page.waitForTimeout(5000); await scan('review');
await ev(() => window.__store.getState().open('veeria://flow')); await page.waitForTimeout(800); await scan('flow');
// keyboard: tabs
await ev(() => { const s = window.__store.getState(); for (const p of s.tree.filter((x) => x.endsWith('.ts')).slice(0, 3)) s.open(p); });
await page.locator('[role=tab][tabindex="0"]').first().focus();
const a0 = await ev(() => window.__store.getState().active); await page.keyboard.press('ArrowLeft'); const a1 = await ev(() => window.__store.getState().active);
const tabKeys = a0 !== a1 && (await ev(() => document.activeElement?.dataset.tab === window.__store.getState().active));
console.log(tabKeys ? 'ok  ' : 'FAIL', 'arrow keys move between editor tabs');
const found = Object.values(all);
for (const v of found) console.log(`FAIL ${v.impact} ${v.id}: ${v.help} [${v.where.join(' ')}]\n   ${v.ex.slice(0, 12).join('\n   ')}`);
if (!found.length) console.log('ok   no axe violations on', scans.join(', '));
await browser.close();
process.exit(found.length || !tabKeys ? 1 : 0);
