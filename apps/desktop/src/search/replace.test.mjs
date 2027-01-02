import test from 'node:test';
import assert from 'node:assert/strict';
import { highlightParts, previewText, replaceAt, replacementFor } from './replace.ts';

const oneLine = (query, flags) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);

test('literal replacement with regex off keeps $ patterns as typed', () => {
  const re = oneLine('X', 'gi');
  const repl = replacementFor('$&5 $$', false);
  assert.equal('X'.replace(re, repl), '$&5 $$');
  assert.equal('X and x'.replace(new RegExp(re.source, 'gi'), repl), '$&5 $$ and $&5 $$');
  assert.equal('X'.replace(re, replacementFor('$1', false)), '$1');
});

test('replaceAt uses the same literal replacement for one match', () => {
  const re = oneLine('X', 'gi');
  const line = 'const X = 1; // X';
  const got = replaceAt(line, re, 6, replacementFor('$&5 $$', false));
  assert.equal(got?.text, 'const $&5 $$ = 1; // X');
  assert.equal(got?.out, '$&5 $$');
  const second = replaceAt(line, re, 16, replacementFor('$&5 $$', false));
  assert.equal(second?.text, 'const X = 1; // $&5 $$');
  assert.equal(second?.out, '$&5 $$');
});

test('the preview text equals the text that gets written', () => {
  const re = oneLine('X', 'gi');
  const raw = '$&5 $$';
  const line = 'X then X';
  const written = line.replace(re, replacementFor(raw, false));
  let preview = '';
  let last = 0;
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(line))) {
    preview += line.slice(last, m.index) + replaceAt(line, re, m.index, replacementFor(raw, false))?.out;
    last = m.index + m[0].length;
  }
  preview += line.slice(last);
  assert.equal(preview, written);
  assert.equal(preview, '$&5 $$ then $&5 $$');
});

test('regex mode still expands group codes', () => {
  const re = new RegExp('(X)(\\d)', 'g');
  const repl = replacementFor('$2$1', true);
  assert.equal('X1'.replace(re, repl), '1X');
  assert.equal(replaceAt('X1', re, 0, repl)?.out, '1X');
});


test('preview keeps trailing spaces and tabs so it matches what replace writes', () => {
  for (const { line, query, col } of [
    { line: 'a foo ', query: 'foo ', col: 3 },
    { line: 'a\tfoo bar', query: '\tfoo', col: 2 },
  ]) {
    const re = oneLine(query, 'gi');
    const written = line.replace(re, replacementFor('X', false));
    const parts = highlightParts(line, col, re, replacementFor('X', false));
    const preview = parts.map((part) => (part.matched ? part.replaced ?? part.text : part.text)).join('');
    assert.equal(preview, written);
    assert.ok(parts.some((part) => part.matched), `no match highlighted for ${JSON.stringify(query)}`);
  }
  assert.equal(previewText('foo   ', 1), 'foo   ');
  assert.equal(previewText('a\tfoo', 1), 'a\tfoo');
});
