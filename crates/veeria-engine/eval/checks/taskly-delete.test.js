import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb } from '../src/db.js';
import { createTask, deleteTask, listTasks } from '../src/tasks.js';

beforeEach(resetDb);

test('deletes your own task only', () => {
  const t = createTask('ana', 'water plants');
  assert.equal(deleteTask('ben', t.id), false);
  assert.equal(listTasks('ana').length, 1);
  assert.equal(deleteTask('ana', t.id), true);
  assert.equal(listTasks('ana').length, 0);
  assert.equal(deleteTask('ana', t.id), false);
});
