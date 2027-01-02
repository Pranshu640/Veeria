// Problems panel diagnostic labels against the browser demo.
import { chromium } from 'playwright-core';

const browser = await chromium.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  args: ['--no-sandbox'],
});

const page = await browser.newPage({
  viewport: { width: 1440, height: 900 },
});

const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

let failed = 0;
const check = (label, ok) => {
  console.log(ok ? 'ok  ' : 'FAIL', label);
  if (!ok) failed++;
};

try {
  await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
  await page.waitForTimeout(1500);

  await page.waitForFunction(
    () => !!window.__store && !!window.__problems
  );

  await page.evaluate(() => {
    const s = window.__store.getState();
    s.setTerm(true);
    s.setBottom('problems');
  });

  await page.waitForFunction(() =>
    document.querySelector('.vx-problems-note')
      ?.textContent.includes('as you type.')
  );

  const cases = [
    ['ts', '2322', 'ts(2322)'],
    ['typescript', '2322', 'ts(2322)'],
    ['pyright', 'reportUndefinedVariable', 'pyright(reportUndefinedVariable)'],
    ['python', undefined, 'python'],
  ];

  await page.evaluate((cases) => {
    window.__problems.setState({
      items: cases.map(([source, code], i) => ({
        path: 'example.py',
        line: i + 1,
        col: 1,
        severity: 'error',
        message: `Sample diagnostic ${i + 1}`,
        source,
        code,
      })),
    });
  }, cases);

  const rows = page.locator('.vx-problems-row');

  await rows.nth(3).waitFor();

  for (const [i, [source, code, expected]] of cases.entries()) {
    const label = await rows
      .filter({ hasText: `Sample diagnostic ${i + 1}` })
      .locator('.muted.mono')
      .textContent();

    check(
      `${source} ${code ?? 'without code'}`,
      label?.trim() === `${expected} [${i + 1}, 1]`
    );
  }

  const note = await page.locator('.vx-problems-note').textContent();
  check('note includes Python', note?.includes('Python'));
  check('no page errors', errs.length === 0);

  if (errs.length) console.log(errs.join('\n'));
} finally {
  await browser.close();
}

process.exit(failed ? 1 : 0);