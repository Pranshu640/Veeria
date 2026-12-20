import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb } from '../src/db.js';
import { createTask, renameTask } from '../src/tasks.js';

beforeEach(resetDb);

test('renames your own task', () => {
  const t = createTask('ana', 'old');
  assert.equal(renameTask('ana', t.id, '  new title ')?.title, 'new title');
  assert.equal(renameTask('ben', t.id, 'x'), null);
  assert.throws(() => renameTask('ana', t.id, '   '), /needs a title/);
});
