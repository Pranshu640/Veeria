// Parallel tasks against the demo shell: a task starts in its own copy of the project, its
// changes come back or clash, the copy is removed only after a confirm, and a thread at work
// in the background never draws over the one on screen.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/parallel-tasks.mjs
import { chromium } from 'playwright-core';

const browser = await chromium.launch({ executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args: ['--no-sandbox'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(process.env.URL ?? 'http://127.0.0.1:1420/');
await page.locator('.vx-status-btn', { hasText: 'Feedback' }).waitFor({ timeout: 15000 });
let failed = 0;
const check = (label, ok) => { console.log(ok ? 'ok  ' : 'FAIL', label); if (!ok) failed++; };
const step = async (label, fn) => { try { check(label, (await fn()) !== false); } catch (e) { check(`${label}: ${String(e).split('\n')[0]}`, false); } };
const ev = (f, a) => page.evaluate(f, a);
const panel = page.getByRole('region', { name: 'Parallel tasks' });
const calls = (name) => ev((n) => window.__demo.calls.filter((c) => c.name === n).map((c) => c.args), name);
const wait = (f, a) => page.waitForFunction(f, a, { timeout: 10000 });

await ev(() => window.__openFolder('/demo/taskly'));
await wait(() => window.__store.getState().project?.rootPath === '/demo/taskly' && !window.__store.getState().opening);
await ev(() => window.__store.getState().setPanel('history'));

await step('a background step does not replace the one on screen', async () => {
  await ev(() => window.__demo.emit({
    type: 'step.proposed', before: '', graph: { nodes: [], edges: [] }, hunks: [],
    step: { id: 'elsewhere', planId: 'another-plan', order: 1, file: 'src/other.ts', symbols: [], intent: '', dependsOn: [], status: 'reviewing', mode: 'review' },
  }));
  return ev(() => { const s = window.__store.getState(); return s.currentStepId !== 'elsewhere' && !s.tabs.includes('src/other.ts'); });
});

await step('Escape closes the new task field', async () => {
  await panel.getByRole('button', { name: 'New parallel task' }).click();
  await panel.getByRole('textbox').press('Escape');
  await panel.getByRole('button', { name: 'New parallel task' }).waitFor({ timeout: 5000 });
});

await step('a task starts in its own copy and is sent there', async () => {
  await panel.getByRole('button', { name: 'New parallel task' }).click();
  await panel.getByRole('textbox').fill('Add due dates');
  await panel.getByRole('button', { name: 'Start' }).click();
  await wait(() => window.__store.getState().project?.rootPath === '/demo/worktrees/add-due-dates');
  await wait(() => window.__demo.calls.some((c) => c.name === 'thread_send'));
  return (await calls('thread_send'))[0].text.startsWith('Add due dates') && (await page.locator('.vx-titlebar').innerText()).includes('Add due dates');
});

await step('a copy is not listed as a recent project', async () => !(await ev(() => localStorage.getItem('veeria.recentProjects'))).includes('worktrees'));

const setCopy = async (patch) => {
  await ev((p) => Object.assign(window.__demo.copies[0], p), patch);
  await ev(() => window.dispatchEvent(new Event('veeria:project-opened')));
};
await step('a clash writes nothing and says what to do', async () => {
  await setCopy({ changed: 2 });
  await panel.getByText('2 changed files').waitFor({ timeout: 5000 });
  await ev(() => { window.__demo.clash = 'src/routes.ts'; });
  await panel.getByRole('button', { name: 'Bring changes into taskly' }).click();
  await panel.getByRole('status').filter({ hasText: 'Nothing was written: src/routes.ts' }).waitFor({ timeout: 5000 });
});

await step("getting the project's changes drafts a message to settle them", async () => {
  await panel.getByRole('button', { name: "Get taskly's changes" }).click();
  await panel.getByRole('status').filter({ hasText: 'conflict markers' }).waitFor({ timeout: 5000 });
  return ev(() => window.__store.getState().draft.includes('src/routes.ts'));
});

await step('changes come back into the project', async () => {
  await ev(() => { window.__demo.clash = ''; });
  await panel.getByRole('button', { name: 'Bring changes into taskly' }).click();
  await panel.getByRole('status').filter({ hasText: '2 files brought into taskly' }).waitFor({ timeout: 5000 });
});

await step('removing a copy with changes asks first, then goes back to the project', async () => {
  await setCopy({ changed: 1 });
  await panel.getByText('1 changed file', { exact: true }).waitFor({ timeout: 5000 });
  await panel.getByRole('button', { name: 'Remove copy' }).click();
  const ask = panel.getByRole('alertdialog');
  await ask.getByText('would be lost').waitFor({ timeout: 5000 });
  await ask.getByRole('button', { name: 'Remove and lose them' }).click();
  await wait(() => window.__demo.calls.some((c) => c.name === 'worktree_remove'));
  const [args] = await calls('worktree_remove');
  return args.discard === true && (await ev(() => window.__store.getState().project.rootPath)) === '/demo/taskly';
});

check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
