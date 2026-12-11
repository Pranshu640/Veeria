// End-of-tour questions (VEE-029 T5) in the browser demo.
// Run with the dev server up (pnpm dev) and Chrome installed:
//   CHROME=/path/to/chrome node e2e/tour-questions.mjs   (default URL http://127.0.0.1:1420/, override with URL=)
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/'); await page.waitForTimeout(2000);
await page.getByText('Walk me through GET /tasks').click();
await page.waitForFunction(() => window.__store.getState().tour?.walk.notesReady, null, { timeout: 15000 });
const n = await page.evaluate(() => window.__store.getState().tour.walk.stops.length);
await page.evaluate((i) => window.__store.getState().tourGo(i), n - 1);
await page.waitForTimeout(400);
const ask = page.locator('.vx-tour button', { hasText: 'Check my understanding' });
check('last stop offers questions', await ask.isVisible());
await ask.click();
check('tour ends', await page.evaluate(() => window.__store.getState().tour === null));
const card = page.locator('.vx-qs');
await card.waitFor({ timeout: 10000 });
check('one question card', (await card.count()) === 1);
check('card is optional', (await card.innerText()).includes('Optional'));
check('tied to the walkthrough', await page.evaluate(() => window.__store.getState().feed.some((f) => f.kind === 'questions' && f.set.walkthroughId)));
check('tour card drops the offer', !(await page.locator('.vx-tour-card button', { hasText: 'Check my understanding' }).isVisible()));
// Answer: one right, one wrong.
await card.locator('textarea').first().fill('requireSession runs before it and returns 401 without a session');
await card.locator('button', { hasText: 'In the SQL query' }).click();
await card.locator('button.btn.primary').click();
const quiz = () => page.evaluate(() => window.__store.getState().feed.find((f) => f.kind === 'questions'));
// Grading lands a moment later: wait for it (bounded), then check.
await page.waitForFunction(() => (window.__store.getState().feed.find((f) => f.kind === 'questions')?.feedback ?? []).length === 2, null, { timeout: 10000 }).catch(() => {});
const fb = await page.evaluate(() => window.__store.getState().feed.find((f) => f.kind === 'questions')?.feedback ?? []);
check('graded both', fb.length === 2);
check('tq1 right, tq2 wrong', fb.find((f) => f.questionId === 'tq1')?.correct === true && fb.find((f) => f.questionId === 'tq2')?.correct === false);
await card.locator('button', { hasText: 'In memory, after every row was loaded' }).click();
await card.locator('button.btn.primary').click();
await page.waitForFunction(() => window.__store.getState().feed.find((f) => f.kind === 'questions')?.cleared === true, null, { timeout: 10000 }).catch(() => {});
check('cleared after fixing', (await quiz())?.cleared === true);
check('no page errors', errs.length === 0);
await page.locator('.vx-qs').screenshot({ path: process.env.SHOT ?? '/tmp/tour-questions.png' }).catch(() => {});
await browser.close();
process.exit(failed ? 1 : 0);
