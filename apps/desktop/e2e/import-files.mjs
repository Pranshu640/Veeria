// Files dropped on the file tree are copied into the folder under the pointer (VEE-061), in the
// browser demo. The desktop app gets the same drop as OS paths; the core's fs_import does the copy.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/import-files.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForFunction(() => !!window.__store?.getState().project, null, { timeout: 15000 });
await page.evaluate(() => window.__store.getState().setPanel('files'));
const tree = () => page.evaluate(() => window.__store.getState().tree);
// A drag from the desktop: dragover (the target lights up), then drop.
const drop = async (selector, files) => {
  await page.evaluate(([selector, files]) => {
    const dt = new DataTransfer();
    for (const [name, text] of files) dt.items.add(new File([text], name, { type: 'text/plain' }));
    window.__dt = dt;
    const opts = { bubbles: true, cancelable: true, dataTransfer: dt };
    document.querySelector(selector).dispatchEvent(new DragEvent('dragenter', opts));
    document.querySelector(selector).dispatchEvent(new DragEvent('dragover', opts));
  }, [selector, files]);
  const lit = await page.waitForSelector('.vx-tree-drop, .vx-tree.drop', { timeout: 2000 }).then(() => true, () => false);
  await page.evaluate((selector) => {
    document.querySelector(selector).dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
  }, selector);
  return lit;
};

const routes = '.vx-tree-row.dir[data-path="src/routes"]';
await page.locator(routes).waitFor({ timeout: 10000 });
check('folder lights up while dragging', await drop(routes, [['notes.md', '# hi\n']]));
await page.waitForFunction(() => window.__store.getState().tree.includes('src/routes/notes.md'), null, { timeout: 5000 }).catch(() => {});
check('dropped on a folder lands in it', (await tree()).includes('src/routes/notes.md'));
check('a single import opens', await page.evaluate(() => window.__store.getState().active === 'src/routes/notes.md'));
check('content copied', await page.evaluate(() => (window.__store.getState().files['src/routes/notes.md'] ?? window.__store.getState().saved['src/routes/notes.md']) === '# hi\n'));

// On a file row: into that file's folder; a taken name gets " 2".
await drop('.vx-tree-row[data-path="src/routes/tasks.ts"]', [['notes.md', 'again\n'], ['b.txt', 'b\n']]);
await page.waitForFunction(() => window.__store.getState().tree.includes('src/routes/b.txt'), null, { timeout: 5000 }).catch(() => {});
const t = await tree();
check('dropped on a file lands beside it', t.includes('src/routes/b.txt'));
check('taken name gets " 2"', t.includes('src/routes/notes 2.md'));
check('original kept', await page.evaluate(() => (window.__store.getState().files['src/routes/notes.md'] ?? window.__store.getState().saved['src/routes/notes.md']) === '# hi\n'));
check('imports are selected', (await page.locator('.vx-tree-row.sel').count()) === 2);

// On empty tree space: the project root.
await drop('.vx-tree', [['ROOT.md', 'r\n']]);
await page.waitForFunction(() => window.__store.getState().tree.includes('ROOT.md'), null, { timeout: 5000 }).catch(() => {});
check('dropped on empty space lands in the root', (await tree()).includes('ROOT.md'));
check('highlight cleared', (await page.locator('.vx-tree-drop, .vx-tree.drop').count()) === 0);
check('no page errors', errs.length === 0);
await browser.close();
process.exit(failed ? 1 : 0);
