// Pasting images into the composer against the demo shell: a screenshot on the
// clipboard becomes a numbered image chip, a named image keeps its name, other files
// are left to the normal paste, and sending carries the image on the message.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/paste-image.mjs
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
const chips = () => page.locator('.vx-attach-chip:not(.vx-ctx-chip)').allTextContents();
// A paste event carrying files, as the browser makes one from the clipboard.
const paste = (files) => ev((fs) => {
  const dt = new DataTransfer();
  for (const f of fs) dt.items.add(new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], f.name, { type: f.type }));
  document.getElementById('vx-cmp').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
}, files);

await step('agent panel is open', async () => {
  await ev(() => window.__store.setState({ agentOpen: true }));
  await page.locator('#vx-cmp').waitFor({ timeout: 5000 });
});

await step('a pasted screenshot becomes a numbered image chip', async () => {
  await paste([{ name: 'image.png', type: 'image/png' }]);
  await page.locator('.vx-attach-chip', { hasText: 'Pasted image 1.png' }).waitFor({ timeout: 3000 });
  return (await page.locator('.vx-attach-chip', { hasText: 'Pasted image 1.png' }).locator('svg').count()) > 0;
});

await step('a named image keeps its name, and the next screenshot gets the next number', async () => {
  await paste([{ name: 'mockup.jpg', type: 'image/jpeg' }, { name: 'image.png', type: 'image/png' }]);
  await page.locator('.vx-attach-chip', { hasText: 'Pasted image 2.png' }).waitFor({ timeout: 3000 });
  const c = await chips();
  return c.length === 3 && c.some((x) => x.includes('mockup.jpg'));
});

await step('a file that is not an image is not attached by a paste', async () => {
  await paste([{ name: 'notes.txt', type: 'text/plain' }]);
  await page.waitForTimeout(300);
  return (await chips()).length === 3 && (await page.getByTestId('paste-error').count()) === 0;
});

await step('sending carries the pasted images on the message', async () => {
  await page.locator('#vx-cmp').fill('What is off in these screenshots?');
  await page.locator('#vx-cmp').press('Enter');
  const ctx = page.locator('.vx-msg-user .vx-msg-ctx').last();
  await ctx.waitFor({ timeout: 3000 });
  const t = await ctx.textContent();
  return t.includes('Pasted image 1.png') && t.includes('mockup.jpg') && (await chips()).length === 0;
});

check(`no page errors${errs.length ? ': ' + errs.join(' | ') : ''}`, errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
