// File previews (VEE-048) against the demo engine: Markdown preview beside the source,
// live updates, raw HTML shown as text, local links, and the binary-file note.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/previews.mjs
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
const md = page.locator('[data-testid="markdown-preview"] .vx-md');

await step('README opens with a Preview button', async () => {
  await ev(() => window.__store.getState().open('README.md'));
  await page.getByRole('button', { name: 'Preview', exact: true }).click({ timeout: 5000 });
});
await step('preview opens beside the source and renders headings', async () => {
  await md.locator('h1, h2').first().waitFor({ timeout: 5000 });
  return ev(() => window.__store.getState().groups.length === 2);
});
await step('preview follows unsaved edits', async () => {
  await ev(() => { const s = window.__store.getState(); s.setFile('README.md', '# Fresh title\n\nSee [the routes](src/routes/tasks.ts) and [docs](#fresh-title).\n\n<script>window.__pwned = 1</script><b>bold?</b>\n'); });
  await md.locator('h1', { hasText: 'Fresh title' }).waitFor({ timeout: 5000 });
});
await step('raw HTML shows as text and never runs', async () => {
  const txt = await md.textContent();
  return txt.includes('<script>') && txt.includes('<b>bold?</b>') && (await ev(() => window.__pwned)) === undefined && (await md.locator('script, b').count()) === 0;
});
await step('a local link opens the file', async () => {
  await md.getByText('the routes').click();
  await page.waitForFunction(() => window.__store.getState().active === 'src/routes/tasks.ts', null, { timeout: 5000 });
});
await step('the preview command toggles back to the source', async () => {
  await ev(() => { const s = window.__store.getState(); s.open('veeria://md/README.md'); });
  // The command is bound to mod+shift+v: Meta on macOS, Control elsewhere.
  await page.keyboard.press('ControlOrMeta+Shift+V');
  await page.waitForFunction(() => window.__store.getState().active === 'README.md', null, { timeout: 5000 });
});
await step('a binary file shows a note, not an editor', async () => {
  await ev(() => { window.__store.setState((s) => ({ binary: { ...s.binary, 'logo.bin': 2048 }, tree: [...s.tree, 'logo.bin'] })); window.__store.getState().open('logo.bin'); });
  await page.locator('[data-testid="binary-preview"]').getByText('is not a text file (2.0 KB)').waitFor({ timeout: 5000 });
});
await step('an image tab explains the demo cannot load it', async () => {
  await ev(() => window.__store.getState().open('web/logo.png'));
  await page.locator('[data-testid="image-preview"]').getByText('desktop app').waitFor({ timeout: 5000 });
});
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
