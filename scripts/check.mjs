#!/usr/bin/env node
// One-command check for veeria (VEE-037). Runs every step, then prints a summary; exits 1 if any failed.
//   pnpm check              everything
//   pnpm check --quick      skip clippy, cargo test and the browser smoke tests
//   pnpm check --only=ui    only steps whose name contains "ui" (comma-separated)
// The smoke tests need Chrome (CHROME=/path, default /usr/bin/google-chrome); without it they are skipped, not failed.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'apps/desktop');
const tauri = join(desktop, 'src-tauri');
const plugin = join(root, 'crates/tauri-plugin-veeria');
const args = process.argv.slice(2);
const quick = args.includes('--quick');
const only = args.find((a) => a.startsWith('--only='))?.slice(7).split(',');
const chrome = process.env.CHROME ?? '/usr/bin/google-chrome';

const steps = [
  { name: 'fmt engine', cmd: 'cargo fmt --all --check', cwd: root },
  { name: 'fmt desktop shell', cmd: 'cargo fmt --check', cwd: tauri },
  { name: 'fmt plugin', cmd: 'cargo fmt --check', cwd: plugin },
  // The desktop shell embeds the built UI at compile time, so build it before clippy.
  { name: 'build ui', cmd: 'pnpm -s build', cwd: root },
  { name: 'clippy engine', cmd: 'cargo clippy --workspace --all-targets -- -D warnings', cwd: root, slow: true },
  { name: 'clippy desktop shell', cmd: 'cargo clippy --all-targets -- -D warnings', cwd: tauri, slow: true },
  // The plugin is its own workspace, so the shell's clippy and tests do not cover it.
  { name: 'clippy plugin', cmd: 'cargo clippy --all-targets -- -D warnings', cwd: plugin, slow: true },
  { name: 'test engine', cmd: 'VEERIA_KEYSTORE=memory cargo test --workspace', cwd: root, slow: true },
  { name: 'test desktop shell', cmd: 'cargo test', cwd: tauri, slow: true },
  { name: 'test plugin', cmd: 'VEERIA_KEYSTORE=memory cargo test', cwd: plugin, slow: true },
  { name: 'typecheck ui', cmd: 'pnpm -s typecheck', cwd: root },
  // The onboarding sample must work on a machine with only Node (VEE-081).
  { name: 'test sample', cmd: 'node --test', cwd: join(desktop, 'sample/taskly') },
  { name: 'smoke ui', smoke: ['e2e/smoke.mjs', 'e2e/review-lock.mjs', 'e2e/a11y.mjs', 'e2e/agent-markdown.mjs', 'e2e/terminal-theme.mjs', 'e2e/import-files.mjs', 'e2e/attach-files.mjs', 'e2e/editor-context.mjs', 'e2e/feedback.mjs', 'e2e/unsaved.mjs', 'e2e/coach.mjs', 'e2e/agent-mode.mjs', 'e2e/project-rules.mjs', 'e2e/paste-image.mjs', 'e2e/notifications.mjs', 'e2e/commands.mjs', 'e2e/editor-status.mjs', 'e2e/learn.mjs', 'e2e/catch-up.mjs', 'e2e/previews.mjs', 'e2e/reject-deps.mjs', 'e2e/source-control.mjs', 'e2e/terminal-find.mjs', 'e2e/terminal-links.mjs', 'e2e/tour-questions.mjs', 'e2e/thread-actions.mjs', 'e2e/platform-labels.mjs', 'e2e/composer-mentions.mjs', 'e2e/slash-commands.mjs', 'e2e/composer-keys.mjs', 'e2e/custom-commands.mjs', 'e2e/message-queue.mjs'], slow: true },
];

function run(cmd, cwd, env = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env }, maxBuffer: 64 << 20 });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}`, ms: Date.now() - t0 };
}

/** Serves the built UI (demo engine) and runs each smoke script against it. */
async function smoke(scripts) {
  // A script left out of the list would never run: fail instead of skipping it quietly.
  const missing = readdirSync(join(desktop, 'e2e'))
    .filter((f) => f.endsWith('.mjs') && !scripts.includes(`e2e/${f}`));
  if (missing.length) return { ok: false, out: `e2e scripts not listed in scripts/check.mjs: ${missing.join(', ')}`, ms: 0 };
  if (!existsSync(chrome)) return { skipped: `no Chrome at ${chrome} (set CHROME=)` };
  if (!existsSync(join(desktop, 'dist/index.html'))) run('pnpm -s build', root);
  const port = 4173 + Math.floor(Math.random() * 500);
  const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { cwd: desktop, stdio: 'ignore', detached: true });
  const url = `http://127.0.0.1:${port}/`;
  try {
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(url)).ok) break; } catch { /* not up yet */ }
      await new Promise((r) => setTimeout(r, 200));
    }
    let out = '';
    let ok = true;
    const t0 = Date.now();
    for (const s of scripts) {
      const r = run(`node ${s}`, desktop, { URL: url, CHROME: chrome });
      // Only failing scripts: with every script's output the tail hid the failure.
      if (!r.ok) out += `── ${s}\n${r.out}`;
      ok &&= r.ok;
    }
    return { ok, out, ms: Date.now() - t0 };
  } finally {
    try { process.kill(-server.pid); } catch { /* gone */ }
  }
}

const results = [];
for (const s of steps) {
  if (only && !only.some((o) => s.name.includes(o))) continue;
  if (quick && s.slow) { results.push({ name: s.name, skipped: '--quick' }); continue; }
  if (process.stdout.isTTY) process.stdout.write(`… ${s.name}\r`);
  const r = s.smoke ? await smoke(s.smoke) : run(s.cmd, s.cwd);
  results.push({ name: s.name, ...r });
  if (r.skipped) console.log(`skip ${s.name} (${r.skipped})`);
  else {
    console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${s.name} (${(r.ms / 1000).toFixed(1)} s)`);
    if (!r.ok) console.log(r.out.trim().split('\n').slice(-40).map((l) => '     ' + l).join('\n'));
  }
}
const failed = results.filter((r) => r.ok === false);
console.log(failed.length ? `\n${failed.length} of ${results.length} steps failed: ${failed.map((r) => r.name).join(', ')}` : `\nAll ${results.filter((r) => r.ok).length} steps passed.`);
process.exit(failed.length ? 1 : 0);
