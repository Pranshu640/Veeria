// Shortcut labels follow the platform: Mac symbols on macOS, words (Ctrl+Enter, Backspace) on
// Windows and Linux. The demo runs once as each platform by overriding navigator.platform.
//   CHROME=/path/to/chrome node e2e/platform-labels.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
let failed = 0;
const check = (label, ok, detail = '') => { console.log(ok ? 'ok  ' : 'FAIL', label, ok ? '' : detail); if (!ok) failed++; };
const MAC = /[⌘⌥⇧⌃↵⌫⌦⇥]/;

for (const platform of ['Win32', 'Linux x86_64', 'MacIntel']) {
  const mac = platform === 'MacIntel';
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.addInitScript((p) => { Object.defineProperty(Navigator.prototype, 'platform', { get: () => p }); }, platform);
  await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
  await page.waitForFunction(() => !!window.__store?.getState().project, null, { timeout: 15000 });

  // Every shortcut in the shortcuts view.
  await page.evaluate(() => window.__store.getState().open('veeria://shortcuts'));
  await page.locator('.vx-keys kbd').first().waitFor({ timeout: 10000 });
  const keys = await page.locator('.vx-keys kbd').allTextContents();
  const foot = await page.locator('.vx-keys-foot').textContent();
  if (mac) {
    check(`${platform}: shortcuts use Mac symbols`, keys.some((k) => k.includes('⌘')), keys.slice(0, 5).join(' '));
  } else {
    const bad = keys.filter((k) => MAC.test(k));
    check(`${platform}: no Mac symbols in the shortcuts view`, bad.length === 0 && !MAC.test(foot ?? ''), bad.join(' '));
    check(`${platform}: shortcuts spell out Ctrl`, keys.some((k) => k.startsWith('Ctrl+')), keys.slice(0, 5).join(' '));
  }

  // The command palette lists commands with their keys.
  await page.keyboard.press(mac ? 'Meta+k' : 'Control+k');
  const palette = page.locator('.vx-palette');
  await palette.waitFor({ timeout: 5000 }).catch(() => {});
  const shown = await palette.isVisible();
  check(`${platform}: the palette opens with ${mac ? '⌘K' : 'Ctrl+K'}`, shown);
  if (shown && !mac) {
    const text = (await palette.locator('kbd').allTextContents()).join(' ');
    check(`${platform}: no Mac symbols in the palette`, !MAC.test(text), text.slice(0, 200));
  }
  check(`${platform}: no page errors`, errs.length === 0, errs.join('\n'));
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
