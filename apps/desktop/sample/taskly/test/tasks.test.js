import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb } from '../src/db.js';
import { completeTask, createTask, listTasks } from '../src/tasks.js';

beforeEach(resetDb);

test('lists only your own tasks, newest first', async () => {
  createTask('ana', 'first');
  await new Promise((r) => setTimeout(r, 2));
  createTask('ana', 'second');
  createTask('ben', 'not yours');
  assert.deepEqual(listTasks('ana').map((t) => t.title), ['second', 'first']);
});

test('limits the list', () => {
  for (let i = 0; i < 30; i++) createTask('ana', `task ${i}`);
  assert.equal(listTasks('ana').length, 20);
  assert.equal(listTasks('ana', 5).length, 5);
});

test('a task needs a title', () => {
  assert.throws(() => createTask('ana', '   '), /needs a title/);
});

test('only the owner can complete a task', () => {
  const t = createTask('ana', 'water plants');
  assert.equal(completeTask('ben', t.id), null);
  assert.equal(completeTask('ana', t.id)?.done, true);
});
