// Attaching files from outside the project to a message (VEE-062) against the demo
// shell: the paperclip picks files, a drop over the agent panel attaches them, chips
// show and can be removed, and sending carries them as context on the message.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/attach-files.mjs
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
// The editor-context chip (VEE-051) sits in the same row; count only attachments.
const chips = () => page.locator('.vx-attach-chip:not(.vx-ctx-chip)').allTextContents();

await step('agent panel is open', async () => {
  await ev(() => window.__store.setState({ agentOpen: true }));
  await page.locator('.vx-agent').waitFor({ timeout: 5000 });
});

await step('the paperclip attaches picked files', async () => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 3000 }), page.getByRole('button', { name: 'Attach files' }).click()]);
  await chooser.setFiles([
    { name: 'mock.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# notes\n') },
  ]);
  await page.locator('.vx-attach-chip', { hasText: 'notes.md' }).waitFor({ timeout: 3000 });
  const c = await chips();
  return c.length === 2 && c[0].includes('mock.png') && !c[0].includes('lines');
});

await step('the same file is not attached twice', async () => {
  await ev(() => window.__store.getState().attachFiles(['mock.png']));
  return (await chips()).length === 2;
});

await step('dragging files over the panel shows the drop hint, and a drop attaches them', async () => {
  const dt = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'spec.pdf', { type: 'application/pdf' })); return d; });
  await page.dispatchEvent('.vx-agent-head', 'dragover', { dataTransfer: dt });
  await page.locator('.vx-agent.vx-drop-on').waitFor({ timeout: 2000 });
  await page.dispatchEvent('.vx-agent-head', 'drop', { dataTransfer: dt });
  await page.locator('.vx-attach-chip', { hasText: 'spec.pdf' }).waitFor({ timeout: 2000 });
  return (await page.locator('.vx-agent.vx-drop-on').count()) === 0;
});

await step('a chip can be removed', async () => {
  await page.getByRole('button', { name: 'Remove notes.md' }).click();
  const c = await chips();
  return c.length === 2 && !c.some((t) => t.includes('notes.md'));
});

await step('sending carries the files on the message and clears the chips', async () => {
  await page.locator('#vx-cmp').fill('What is wrong in this screenshot?');
  await page.getByRole('button', { name: 'Send' }).click();
  const ctx = page.locator('.vx-msg-user .vx-msg-ctx').last();
  await ctx.waitFor({ timeout: 3000 });
  const t = await ctx.textContent();
  return t.includes('mock.png') && t.includes('spec.pdf') && (await chips()).length === 0;
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
