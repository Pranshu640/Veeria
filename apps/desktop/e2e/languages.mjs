// Files open in their own language, coloured, against the browser demo.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/languages.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.waitForTimeout(1500);
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };

const FILES = [
  ['cmd/main.go', 'Go', 'package main\n\nfunc main() {}\n'],
  ['src/lib.rs', 'Rust', 'pub fn run() -> u32 { 1 }\n'],
  ['src/App.java', 'Java', 'public class App { int n = 1; }\n'],
  ['app.rb', 'Ruby', 'def run\n  "x"\nend\n'],
  ['src/a.mts', 'TypeScript', 'export const a: number = 1;\n'],
  ['ci.yml', 'YAML', 'on: push\n'],
  ['Dockerfile', 'Dockerfile', 'FROM node:22\n'],
  ['Cargo.toml', 'Ini', '[package]\nname = "x"\n'],
  ['index.html', 'HTML', '<p class="a">x</p>\n'],
  ['a.scss', 'Sass', '.a { color: red; }\n'],
  ['NOTES', 'Plain Text', 'just words\n'],
];
for (const [path, name, text] of FILES) {
  await page.evaluate(([p, t]) => { const s = window.__store.getState(); s.setDisk(p, t); s.open(p); }, [path, text]);
  const ok = await page.waitForFunction(([p, n]) => {
    const lang = document.querySelector('[data-testid="status-lang"]')?.textContent.trim();
    const colours = new Set([...document.querySelectorAll('.monaco-editor .view-line span[class^="mtk"]')].map((x) => x.className));
    return window.__store.getState().active === p && lang === n && (n === 'Plain Text' || colours.size > 1);
  }, [path, name], { timeout: 8000 }).then(() => true, async () => { console.log(await page.getByTestId('status-lang').textContent().catch(() => 'no status')); return false; });
  check(`${path} opens as ${name}`, ok);
}
await page.waitForTimeout(500);
check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
