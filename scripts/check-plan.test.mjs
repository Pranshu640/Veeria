import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { gate, plan } from './check-plan.mjs';

const names = (...list) => list.map((filename) => ({ filename }));
const show = (p) => [p.desktop && (p.allSystems ? 'desktop on all systems' : 'desktop on Linux'), p.web && 'web'].filter(Boolean).join(' + ') || 'nothing';
const workflow = (name) => readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');

test('each area runs only what it can affect', () => {
  for (const [file, expected] of [
    ['docs/dev-setup.md', 'nothing'],
    ['README.md', 'nothing'],
    ['docs/images/flow.png', 'web'],
    ['apps/web/app/page.tsx', 'web'],
    ['apps/desktop/src/agent/Markdown.tsx', 'desktop on Linux + web'],
    ['apps/desktop/e2e/smoke.mjs', 'desktop on Linux + web'],
    ['CONTRIBUTING.md', 'desktop on Linux'],
    ['crates/veeria-engine/src/gate.rs', 'desktop on all systems'],
    ['crates/veeria-engine/assets/agent.md', 'desktop on all systems'],
    ['apps/desktop/src-tauri/src/git.rs', 'desktop on all systems'],
    // Rust tests read the sample project.
    ['apps/desktop/sample/taskly/src/a.js', 'desktop on all systems + web'],
    ['packages/contracts/src/index.ts', 'desktop on all systems + web'],
    ['pnpm-lock.yaml', 'desktop on all systems + web'],
    ['.github/workflows/check.yml', 'desktop on all systems + web'],
    ['somewhere/new.txt', 'desktop on all systems + web'],
  ]) assert.equal(show(plan(names(file))), expected, file);
});

test('several files add up, and a moved file counts in both places', () => {
  assert.equal(show(plan(names('docs/a.md', 'apps/web/a.ts', 'crates/a/src/a.rs'))), 'desktop on all systems + web');
  assert.equal(show(plan([{ filename: 'docs/a.md', previous_filename: 'crates/a/src/a.rs' }])), 'desktop on all systems');
});

test('an empty or cut-off list runs everything', () => {
  assert.equal(show(plan([])), 'desktop on all systems + web');
  assert.equal(show(plan(Array(3000).fill({ filename: 'README.md' }))), 'desktop on all systems + web');
});

test('the gate passes only when everything planned ran and passed', () => {
  const run = (planResult, d, dr, w, wr) => gate({ planResult, desktop: { planned: d, result: dr }, web: { planned: w, result: wr } }).length === 0;
  assert.ok(run('success', 'true', 'success', 'true', 'success'));
  assert.ok(run('success', 'true', 'success', 'false', 'skipped'));
  assert.ok(run('success', 'false', 'skipped', 'false', 'skipped'));
  for (const bad of ['failure', 'cancelled', 'skipped', '', undefined]) {
    assert.ok(!run('success', 'true', bad, 'false', 'skipped'), `desktop ${bad}`);
    assert.ok(!run('success', 'false', 'skipped', 'true', bad), `web ${bad}`);
    assert.ok(!run(bad, 'false', 'skipped', 'false', 'skipped'), `plan ${bad}`);
  }
  assert.ok(!run('success', '', 'skipped', '', 'skipped'));
});

test('no heavy workflow starts by itself on a pull request', () => {
  for (const name of ['check.yml', 'web.yml', 'full-checks.yml']) assert.doesNotMatch(workflow(name), /^ {2}pull_request/m, name);
  const caller = workflow('pull-request.yml');
  assert.match(caller, /types: \[labeled\]/);
  assert.match(caller, /name: Full checks\n {4}if: github\.event\.label\.name == 'run-checks'\n {4}uses: /);
  assert.match(workflow('full-checks.yml'), /^ {2}passed:\n {4}needs: \[plan, desktop, web\]\n {4}if: always\(\)/m);
  assert.match(workflow('release.yml'), /pull_request:\n {4}types: \[labeled\]/);
});
