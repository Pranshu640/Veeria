// Projects, drafts and saves stay separate (VEE-074) against the browser demo, with the store
// switched to "core" mode so saves go through fs_write. window.__demo records every call and
// makes a named call fail.
//   CHROME=/path/to/chrome URL=http://127.0.0.1:1420/ node e2e/unsaved.mjs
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
const calls = (name) => ev((n) => window.__demo.calls.filter((c) => c.name === n).map((c) => c.args), name);
const reset = () => ev(() => { window.__demo.calls.length = 0; window.__demo.fail = {}; });
const composer = page.locator('#vx-cmp');
const sendAsk = page.locator('[data-testid="send-ask"]');
const typeAndSend = async (text) => { await composer.fill(text); await page.getByRole('button', { name: 'Send' }).click(); };

const [p, q] = await ev(() => {
  const s = window.__store;
  s.setState({ core: true, agentOpen: true });
  const keys = Object.keys(s.getState().saved);
  return [keys[0], keys[1]];
});
const dirty = (path, text) => ev(([x, t]) => { const s = window.__store.getState(); s.setFile(x, (s.saved[x] ?? '') + t); }, [path, text]);

// #7: a message never bulk-saves without asking.
await step('sending with an unsaved file asks first and sends nothing yet', async () => {
  await reset();
  await dirty(p, '\n// mine');
  await typeAndSend('Explain this');
  await sendAsk.waitFor({ timeout: 3000 });
  return (await calls('thread_send')).length === 0 && (await calls('fs_write')).length === 0 && (await composer.inputValue()) === 'Explain this';
});
await step('Cancel keeps the draft and the unsaved file', async () => {
  await sendAsk.getByRole('button', { name: 'Cancel' }).click();
  return (await sendAsk.count()) === 0 && (await composer.inputValue()) === 'Explain this' && (await ev((x) => { const s = window.__store.getState(); return s.files[x] !== s.saved[x]; }, p));
});
await step('Send without saving sends and writes nothing', async () => {
  await page.getByRole('button', { name: 'Send' }).click();
  await sendAsk.getByRole('button', { name: 'Send without saving' }).click();
  await page.waitForTimeout(200);
  return (await calls('thread_send')).length === 1 && (await calls('fs_write')).length === 0 && (await composer.inputValue()) === '';
});
await step('a second send never replaces the message waiting on the card', async () => {
  await reset();
  await dirty(p, '\n// parked');
  await typeAndSend('First message');
  await sendAsk.waitFor({ timeout: 3000 });
  const r = await ev(() => window.__store.getState().send('Explain src'));
  const kept = await ev(() => window.__store.getState().sendAsk?.text);
  const shown = await sendAsk.innerText();
  await sendAsk.getByRole('button', { name: 'Cancel' }).click();
  await composer.fill('');
  return r === 'asked' && kept === 'First message' && shown.includes('waiting message') && (await calls('thread_send')).length === 0;
});
await step('a file with a disk conflict is never saved by a message', async () => {
  await reset();
  await ev((x) => window.__store.setState((s) => ({ conflicts: { ...s.conflicts, [x]: 'their version' } })), p);
  await dirty(q, '\n// also mine');
  await typeAndSend('Hi');
  await sendAsk.waitFor({ timeout: 3000 });
  const text = await sendAsk.innerText();
  await sendAsk.getByRole('button', { name: /and send/ }).click();
  await page.waitForTimeout(200);
  const writes = (await calls('fs_write')).map((a) => a.path);
  return text.includes('changed on disk') && writes.length === 1 && writes[0] === q && (await calls('thread_send')).length === 1;
});
await step('a save finds the file changed on disk since it was read: conflict, no write', async () => {
  await reset();
  await ev(() => window.__store.setState({ conflicts: {} }));
  await dirty(q, '\n// again');
  await ev((x) => { window.__demo.files[x] = 'changed by another editor'; }, q);
  const r = await ev((x) => window.__store.getState().saveFile(x), q);
  const st = await ev((x) => ({ c: window.__store.getState().conflicts[x] }), q);
  return r.ok === false && r.reason === 'conflict' && st.c === 'changed by another editor' && (await calls('fs_write')).length === 0;
});

// #11: a failed save stops the send and keeps the draft and attachments.
await step('a failed save stops the send; draft and attachment stay', async () => {
  await reset();
  await ev((x) => { const s = window.__store; s.setState({ conflicts: {} }); window.__demo.files[x] = s.getState().saved[x]; window.__demo.fail.fs_write = 'disk full'; s.getState().attach('log', 'boom'); }, q);
  await typeAndSend('Ship it');
  await sendAsk.waitFor({ timeout: 3000 });
  await sendAsk.getByRole('button', { name: /and send/ }).click();
  await page.locator('[data-testid="send-ask"] [role="alert"]').waitFor({ timeout: 3000 });
  const err = await page.locator('[data-testid="send-ask"] [role="alert"]').innerText();
  return err.includes('disk full') && (await calls('thread_send')).length === 0 && (await composer.inputValue()) === 'Ship it' && (await ev(() => window.__store.getState().attachments.length)) === 1;
});
await step('a failed save stops the commit and keeps the message', async () => {
  await sendAsk.getByRole('button', { name: 'Cancel' }).click();
  await ev(() => window.__store.getState().setPanel('changes'));
  await page.locator('.vx-scm-commit textarea').waitFor({ timeout: 3000 });
  const before = await ev(() => window.__git?.getState().status?.files.length ?? -1);
  await page.locator('.vx-scm-commit textarea').fill('Save first');
  await page.locator('.vx-scm-commit button.primary').click();
  await page.locator('.vx-scm-err').waitFor({ timeout: 3000 });
  const err = await page.locator('.vx-scm-err').innerText();
  const after = await ev(() => window.__git?.getState().status?.files.length ?? -1);
  return err.includes('Nothing was committed') && (await page.locator('.vx-scm-commit textarea').inputValue()) === 'Save first' && before === after;
});

// #6: switching projects asks about drafts and resets everything in one go.
const leave = page.locator('[data-testid="leave-dialog"]');
const projectId = () => ev(() => window.__store.getState().project?.id);
await step('switching with unsaved files asks; Cancel keeps everything', async () => {
  await reset();
  await ev((x) => window.__store.setState((s) => ({ conflicts: { ...s.conflicts, [x]: 'disk' }, currentStepId: 's1' })), p);
  await ev(() => void window.__openFolder('/demo/other'));
  await leave.waitFor({ timeout: 3000 });
  await leave.getByRole('button', { name: 'Cancel' }).click();
  const s = await ev((x) => { const st = window.__store.getState(); return { dirty: st.files[x] !== st.saved[x], atts: st.attachments.length }; }, q);
  return (await leave.count()) === 0 && (await projectId()) === 'demo' && s.dirty && s.atts === 1 && (await calls('project_open')).length === 0;
});
await step('Save and switch stops on a conflict or a failed save and stays put', async () => {
  await ev(() => void window.__openFolder('/demo/other'));
  await leave.getByRole('button', { name: 'Save and switch' }).click();
  await leave.locator('[role="alert"]').waitFor({ timeout: 3000 });
  const conflictMsg = await leave.locator('[role="alert"]').innerText();
  await ev(() => { window.__store.setState({ conflicts: {} }); window.__demo.fail = { fs_write: 'disk full' }; });
  await leave.getByRole('button', { name: 'Save and switch' }).click();
  await page.waitForTimeout(300);
  const failMsg = await leave.locator('[role="alert"]').innerText();
  return conflictMsg.includes('changed on disk') && failMsg.includes('disk full') && (await projectId()) === 'demo';
});
await step('a failed switch loses nothing', async () => {
  await ev(() => { window.__demo.fail = { project_open: 'cannot open' }; });
  await leave.getByRole('button', { name: 'Discard and switch' }).click();
  await page.waitForTimeout(300);
  const s = await ev((x) => { const st = window.__store.getState(); return { dirty: st.files[x] !== st.saved[x], atts: st.attachments.length, pid: st.project?.id }; }, q);
  return s.pid === 'demo' && s.dirty && s.atts === 1;
});
await step('Discard and switch resets drafts, conflicts, step, composer and attachments', async () => {
  await reset();
  await ev((x) => window.__store.setState((s) => ({ conflicts: { ...s.conflicts, [x]: 'disk' }, currentStepId: 's1', draft: 'half typed' })), p);
  await ev(() => void window.__openFolder('/demo/other'));
  await leave.getByRole('button', { name: 'Discard and switch' }).click();
  await page.waitForFunction(() => window.__store.getState().project?.id === 'proj_other' && window.__store.getState().threadId, null, { timeout: 3000 });
  const s = await ev(() => { const st = window.__store.getState(); return { files: Object.keys(st.files).length, conflicts: Object.keys(st.conflicts).length, atts: st.attachments.length, step: st.currentStepId, draft: st.draft, thread: st.threadId, plan: st.plan, feed: st.feed.length }; });
  return s.files === 0 && s.conflicts === 0 && s.atts === 0 && s.step === null && s.draft === '' && s.thread && s.thread !== 't1' && s.plan === null && s.feed === 0;
});
await step('a message in the new project carries nothing from the old one', async () => {
  // The demo's second project has no files, so the shell shows its empty state: send from the store.
  const r = await ev(() => window.__store.getState().send('Hi'));
  await page.waitForTimeout(200);
  const sent = (await calls('thread_send')).pop();
  const thread = await ev(() => window.__store.getState().threadId);
  return r === 'sent' && sent && sent.threadId === thread && !sent.text.includes('boom') && !sent.files;
});

await step('a message that fails says why, without naming the call', async () => {
  await ev(() => { window.__demo.fail = { thread_send: 'No GMI Cloud key saved. Add one in the model picker.' }; });
  await ev(() => window.__store.getState().send('Hi again'));
  const said = await ev(() => window.__store.getState().feed.filter((f) => f.kind === 'agent').map((f) => f.text));
  await ev(() => { window.__demo.fail = {}; });
  return said.includes('That did not work: No GMI Cloud key saved. Add one in the model picker.');
});

// #5: every file call names its project.
await step('every file call names the open project', async () => {
  await ev(() => window.__store.getState().open('src/routes/tasks.ts'));
  await page.waitForTimeout(300);
  const fs = await ev(() => window.__demo.calls.filter((c) => c.name.startsWith('fs_')));
  return fs.length > 0 && fs.every((c) => c.args.projectId === 'proj_other');
});

check('no page errors', errs.length === 0);
if (errs.length) console.log(errs.join('\n'));
await browser.close();
process.exit(failed ? 1 : 0);
