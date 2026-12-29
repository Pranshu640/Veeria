import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LIMITS, OK_LABEL, linkedIssues, report, review, sections } from './pr-rules.mjs';

const template = readFileSync(new URL('../.github/pull_request_template.md', import.meta.url), 'utf8');
const guide = readFileSync(new URL('../CONTRIBUTING.md', import.meta.url), 'utf8');

const BODY = `## Issue

Fixes #205

## What changed

Python problems showed ts() around their code. Each problem now shows its own source.

## How I tested it

Ran pnpm check --only=ui, all steps passed. Opened the Problems panel with a made-up Python problem.

## Proof

![after](https://github.com/user-attachments/assets/abc)

## How to check it

1. Run pnpm dev and open the Problems panel.

## Checklist

- [x] I was assigned
- [x] One thing
- [x] I ran the checks
- [X] I can explain it
`;
const file = (filename, extra = {}) => ({ filename, status: 'modified', additions: 5, deletions: 2, patch: '', ...extra });

function broken({ pr, files, issue, openPulls } = {}) {
  const results = review({
    pr: {
      number: 300, title: 'Show the right language in the Problems panel', body: BODY, draft: false,
      user: { login: 'Newcomer' }, labels: [], base: { ref: 'main' }, ...pr,
    },
    files: files ?? [file('apps/desktop/src/terminal/BottomViews.tsx'), file('apps/desktop/e2e/problems.mjs')],
    issue: issue === undefined ? { number: 205, state: 'open', assignees: [{ login: 'newcomer' }] } : issue,
    openPulls: openPulls ?? [],
  });
  return results.filter((r) => r.problems.length).map((r) => r.rule);
}
const only = (found, pattern) => {
  assert.equal(found.length, 1, `expected one broken rule, got: ${found.join(' | ') || 'none'}`);
  assert.match(found[0], pattern);
};
const label = [{ name: OK_LABEL }];

test('a complete pull request passes', () => assert.deepEqual(broken(), []));

test('the empty form fails on the issue, the sections and the boxes', () => {
  const found = broken({ pr: { body: template }, issue: null }).join('\n');
  assert.match(found, /assigned to you/);
  assert.match(found, /Every section/);
  assert.match(found, /Every box/);
});
test('no description at all fails without crashing', () => assert.ok(broken({ pr: { body: null }, issue: null }).length >= 3));

test('the issue must exist, be open and be assigned to the author', () => {
  only(broken({ issue: null }), /assigned to you/);
  only(broken({ issue: { number: 205, state: 'closed', assignees: [{ login: 'newcomer' }] } }), /assigned to you/);
  only(broken({ issue: { number: 205, state: 'open', assignees: [] } }), /assigned to you/);
  only(broken({ issue: { number: 205, state: 'open', assignees: [{ login: 'someone-else' }] } }), /assigned to you/);
  only(broken({ pr: { body: BODY.replace('Fixes #205', 'Fixes #205, fixes #206') } }), /assigned to you/);
});
test('issue links', () => {
  assert.deepEqual(linkedIssues('Fixes #12'), [12]);
  assert.deepEqual(linkedIssues('closes: #12 and Closes #12'), [12]);
  assert.deepEqual(linkedIssues('see #12, prefixes #13'), []);
  assert.deepEqual(linkedIssues(undefined), []);
});
test('an instruction hidden in a comment does not count', () => {
  only(broken({ pr: { body: BODY.replace('Fixes #205', '<!-- Fixes #205 -->') } }), /assigned to you/);
  assert.equal(sections('## A\r\ntext <!-- x').a.trim(), 'text');
});

test('two open pull requests are the limit, and only the newer one fails', () => {
  const open = (number, login = 'newcomer') => ({ number, user: { login } });
  assert.deepEqual(broken({ openPulls: [open(299), open(300), open(301)] }), []);
  assert.deepEqual(broken({ openPulls: [open(297, 'other'), open(298, 'other')] }), []);
  only(broken({ openPulls: [open(298), open(299), open(300)] }), /open pull requests/);
});

test('size counts code, not tests or lock files', () => {
  const ui = 'apps/desktop/src/a.tsx';
  const big = { additions: LIMITS.lines + 1, deletions: 0 };
  only(broken({ files: [file(ui, big), file('apps/desktop/e2e/a.mjs')] }), /changed lines/);
  assert.deepEqual(broken({ files: [file(ui), file('apps/desktop/e2e/a.mjs', big)] }), []);
  assert.deepEqual(broken({ pr: { labels: label }, files: [file(ui, big), file('apps/desktop/e2e/a.mjs')] }), []);
  only(broken({ files: [...Array(LIMITS.files + 1)].map((_, i) => file(`docs/${i}.md`)) }), /changed lines/);
});

test('checks, dependencies and release files need the label', () => {
  for (const name of ['.github/workflows/check.yml', 'scripts/check.mjs', 'scripts/pr-rules.mjs', 'apps/desktop/package.json', 'Cargo.lock', 'crates/veeria-engine/Cargo.toml', 'apps/desktop/src-tauri/tauri.conf.json', 'LICENSE']) {
    only(broken({ files: [file(name)] }), /Leaves checks/);
    assert.deepEqual(broken({ pr: { labels: label }, files: [file(name)] }), [], name);
  }
  only(broken({ files: [file('docs/old.yml', { status: 'renamed', previous_filename: '.github/workflows/check.yml' })] }), /Leaves checks/);
});

test('keys, archives and build output never pass, label or not', () => {
  for (const name of ['.env', 'apps/web/.env.local', 'apps/desktop/dist/a.js', 'notes.zip', 'AuthKey.p8', 'node_modules/a/index.js']) {
    only(broken({ pr: { labels: label }, files: [file(name)] }), /No build output/);
  }
  assert.deepEqual(broken({ files: [file('apps/web/.env.example')] }), []);
  assert.deepEqual(broken({ files: [file('notes.zip', { status: 'removed' })] }), []);
});

test('titles', () => {
  only(broken({ pr: { title: 'fix' } }), /title/);
  only(broken({ pr: { title: 'x'.repeat(73) } }), /title/);
  only(broken({ pr: { title: 'Update BottomViews.tsx' } }), /title/);
});

test('sections, boxes, pictures and tests', () => {
  only(broken({ pr: { body: BODY.replace(/Python problems.*/, 'done') } }), /Every section/);
  only(broken({ pr: { body: BODY.replace('- [x] One thing', '- [ ] One thing') } }), /Every box/);
  only(broken({ pr: { body: BODY.replace('- [x] One thing\n', '') } }), /Every box/);
  const noPicture = BODY.replace(/!\[after\].*/, 'It works well on my machine');
  only(broken({ pr: { body: noPicture } }), /picture/);
  assert.deepEqual(broken({ pr: { body: noPicture.replace('It works', 'No visible change: only the keyboard order moved. It works') } }), []);
  assert.deepEqual(broken({ pr: { body: noPicture }, files: [file('docs/dev-setup.md')] }), []);
  const code = [file('apps/desktop/src/terminal/BottomViews.tsx')];
  only(broken({ files: code }), /A test/);
  only(broken({ files: code, pr: { body: BODY.replace('Ran pnpm', 'No test because: no\nRan pnpm') } }), /A test/);
  assert.deepEqual(broken({ files: code, pr: { body: BODY.replace('Ran pnpm', 'No test because: the label is text only\nRan pnpm') } }), []);
  for (const [line, met] of [['- **No test because:** the label is text only', true], ['I wrote no test because: the label is text only', false]]) {
    assert.equal(broken({ files: code, pr: { body: BODY.replace('Ran pnpm', `${line}\nRan pnpm`) } }).length, met ? 0 : 1, line);
  }
  const rust = 'crates/veeria-engine/src/gate.rs';
  only(broken({ files: [file(rust, { patch: '+fn a() {}' })] }), /A test/);
  assert.deepEqual(broken({ files: [file(rust, { patch: '+    #[tokio::test]\n+    async fn a() {}' })] }), []);
});

test('a draft is only held to the claim and the files', () => {
  assert.deepEqual(broken({ pr: { draft: true, title: 'wip', body: '## Issue\nFixes #205' } }), []);
  only(broken({ pr: { draft: true, body: 'nothing yet' }, issue: null }), /assigned to you/);
});

test('a file name cannot inject a workflow command or markup', () => {
  const { log, summary, ok } = report([{ rule: 'r', problems: ['Remove: a\n::set-env name=X::y%0A <img src=x>.zip'] }]);
  assert.equal(ok, false);
  assert.equal(log.split('\n').length, 2);
  assert.ok(!log.includes('y%0A'));
  assert.ok(!summary.includes('<img'));
});

test('the form and the guide match the check', () => {
  const s = sections(template);
  for (const name of ['issue', 'what changed', 'how i tested it', 'proof', 'how to check it', 'checklist']) assert.ok(name in s, name);
  assert.equal([...s.checklist.matchAll(/- \[ \]/g)].length, 4);
  assert.ok(guide.includes(`${LIMITS.lines} changed lines`));
  assert.ok(guide.includes(`${LIMITS.files} files`));
  assert.ok(guide.includes(OK_LABEL));
});
