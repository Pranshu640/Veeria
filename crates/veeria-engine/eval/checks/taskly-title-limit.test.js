import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb } from '../src/db.js';
import { createTask } from '../src/tasks.js';

beforeEach(resetDb);

test('titles have a length limit', () => {
  assert.equal(createTask('ana', 'x'.repeat(200)).title.length, 200);
  assert.throws(() => createTask('ana', 'x'.repeat(201)), /at most 200 characters/);
});
