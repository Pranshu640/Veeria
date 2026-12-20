import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { resetDb } from '../src/db.js';
import { createTask, listTasks } from '../src/tasks.js';

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(resetDb);

test('listTasks filters by query, ignoring case', () => {
  createTask('ana', 'Buy milk');
  createTask('ana', 'walk dog');
  assert.deepEqual(listTasks('ana', 20, 'MILK').map((t) => t.title), ['Buy milk']);
  assert.equal(listTasks('ana', 20).length, 2);
});

test('GET /tasks?q= searches', async () => {
  const reg = await fetch(base + '/auth/register', { method: 'POST', body: JSON.stringify({ email: 'a@x.io', password: 'pw' }) });
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  for (const title of ['Buy milk', 'walk dog']) {
    await fetch(base + '/tasks', { method: 'POST', headers: { cookie }, body: JSON.stringify({ title }) });
  }
  const res = await fetch(base + '/tasks?q=dog', { headers: { cookie } });
  assert.deepEqual((await res.json()).map((t) => t.title), ['walk dog']);
});
