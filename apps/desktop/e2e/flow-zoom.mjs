// Zoom, fit, pointer-wheel zoom, reduced motion, and keyboard focus details in Code map and Flow view.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/flow-zoom.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const pct = () => page.locator('.vx-zoom-pct').innerText();

await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);

// 1. Open Code map
await page.evaluate(() => window.__store.getState().open('veeria://learn'));
await page.waitForSelector('.vx-node', { timeout: 10000 });
await page.waitForSelector('.vx-zoom-bar', { timeout: 5000 });

check('code map starts at 100%', (await pct()).trim() === '100%');

const baseSize = await page.evaluate(() => {
  const s = document.querySelector('.vx-flow-sizer');
  return { w: s.clientWidth, h: s.clientHeight };
});

// Zoom in button grows sizer so edges remain reachable
await page.getByRole('button', { name: 'Zoom in' }).click();
check('code map zoom in updates percentage', (await pct()).trim() === '125%');
const zoomedSize = await page.evaluate(() => {
  const s = document.querySelector('.vx-flow-sizer');
  return { w: s.clientWidth, h: s.clientHeight };
});
check('scroll area grows with zoom', zoomedSize.w > baseSize.w && zoomedSize.h > baseSize.h);

// Reduced motion disables stage transition
await page.emulateMedia({ reducedMotion: 'reduce' });
const transitionDur = await page.evaluate(() => getComputedStyle(document.querySelector('.vx-flow-stage')).transitionDuration);
check('reduced motion disables animation', transitionDur === '0s');
await page.emulateMedia({ reducedMotion: 'no-preference' });

// 100% reset button
await page.getByRole('button', { name: 'Reset zoom to 100%' }).click();
check('code map 100% resets zoom', (await pct()).trim() === '100%');

// Zoom out button
await page.getByRole('button', { name: 'Zoom out' }).click();
check('code map zoom out updates percentage', (await pct()).trim() === '80%');

// Fit button shows whole drawing in the panel
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(200);
const fitCheck = await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas').getBoundingClientRect();
  const st = document.querySelector('.vx-flow-stage').getBoundingClientRect();
  return st.width <= c.width && st.height <= c.height;
});
check('code map fit shows whole drawing in panel', fitCheck);

// Reset to 100% then test Ctrl+wheel zooms and normal wheel does not
await page.getByRole('button', { name: 'Reset zoom to 100%' }).click();
const canvasBox = await page.locator('.vx-flow-canvas').boundingBox();
await page.mouse.move(canvasBox.x + canvasBox.width / 2, canvasBox.y + canvasBox.height / 2);
await page.mouse.wheel(0, -120);
await page.waitForTimeout(100);
check('normal wheel does not zoom', (await pct()).trim() === '100%');

await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas');
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new WheelEvent('wheel', { deltaY: -150, ctrlKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(100);
check('ctrl+wheel zooms in', Number((await pct()).replace('%', '')) > 100);

// Fit button twice, then Ctrl+wheel should not jump to top-left
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(200);
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(200);
await page.getByRole('button', { name: 'Reset zoom to 100%' }).click();
await page.waitForTimeout(200);
await page.getByRole('button', { name: 'Zoom in' }).click();
await page.waitForTimeout(200);
await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas');
  c.scrollLeft = 40;
  c.scrollTop = 40;
});
// Fit twice at same zoom, then zoom in & Ctrl+wheel at center
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(150);
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(150);
await page.getByRole('button', { name: 'Zoom in' }).click();
await page.getByRole('button', { name: 'Zoom in' }).click();
await page.waitForTimeout(200);
await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas');
  c.scrollLeft = 50;
  c.scrollTop = 50;
  const r = c.getBoundingClientRect();
  c.dispatchEvent(new WheelEvent('wheel', { deltaY: -150, ctrlKey: true, clientX: r.left + r.width * 0.75, clientY: r.top + r.height * 0.75, bubbles: true, cancelable: true }));
});
await page.waitForTimeout(100);
const afterFitTwice = await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas');
  return { left: c.scrollLeft, top: c.scrollTop };
});
check('fit twice followed by ctrl+wheel keeps pointer anchor instead of jumping to 0,0', afterFitTwice.left > 0 || afterFitTwice.top > 0);

// Fit on a large map (short panel forces scale < 20% while staying >= 5% min)
await page.setViewportSize({ width: 1280, height: 260 });
await page.waitForTimeout(150);
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(200);
const largeMapFit = await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas').getBoundingClientRect();
  const st = document.querySelector('.vx-flow-stage').getBoundingClientRect();
  const z = Number(document.querySelector('.vx-zoom-pct').textContent.replace('%', ''));
  return { z, fits: st.width <= c.width && st.height <= c.height };
});
check('fit scales below 20% on a large map', largeMapFit.z < 20 && largeMapFit.fits);
await page.setViewportSize({ width: 1280, height: 760 });
await page.waitForTimeout(150);

// Keyboard shortcut resets to 100%
const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
await page.keyboard.press(`${mod}+Alt+0`);
await page.waitForTimeout(100);
check('keyboard shortcut resets zoom to 100%', (await pct()).trim() === '100%');

// Hover node A, then Tab/focus to node B: focus must win over stale hover
const nodes = page.locator('.vx-node');
await nodes.nth(0).hover();
await page.waitForTimeout(100);
const tipA = await page.locator('.vx-node-tip').innerText();
await nodes.nth(1).focus();
await page.waitForTimeout(100);
const tipB = await page.locator('.vx-node-tip').innerText();
check('code map node focus shows details and replaces stale hover', tipA !== tipB && tipB.length > 0);
check('code map node focus highlights connected edges', (await page.locator('.vx-edge.hot').count()) > 0);

// 2. Flow view
await page.evaluate(() => window.__store.getState().closeTab('veeria://learn'));
await page.getByText('Add login with email and password').click();
await page.getByText('Answer and plan').click({ timeout: 15000 });
await page.getByText('Approve plan').click({ timeout: 15000 });
await page.waitForFunction(() => !!window.__store.getState().graph && Object.keys(window.__store.getState().hunks).length > 0, null, { timeout: 15000 });
await page.evaluate(() => window.__store.getState().open('flow://plan'));
await page.waitForSelector('.vx-node', { timeout: 10000 });

check('flow view has zoom controls', (await page.locator('.vx-zoom-bar button').count()) === 4);
await page.getByRole('button', { name: 'Zoom in' }).click();
check('flow view zoom in works', (await pct()).trim() === '125%');
await page.getByRole('button', { name: 'Fit to window' }).click();
await page.waitForTimeout(200);
const flowFit = await page.evaluate(() => {
  const c = document.querySelector('.vx-flow-canvas').getBoundingClientRect();
  const st = document.querySelector('.vx-flow-stage').getBoundingClientRect();
  return st.width <= c.width && st.height <= c.height;
});
check('flow view fit works', flowFit);

// Hover node A then focus node B in Flow view
const flowNodes = page.locator('.vx-node');
await flowNodes.nth(0).hover();
await page.waitForTimeout(100);
await flowNodes.nth(1).focus();
await page.waitForTimeout(100);
check('flow view node focus highlights edges', (await page.locator('.vx-edge.hot').count()) > 0);

check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
