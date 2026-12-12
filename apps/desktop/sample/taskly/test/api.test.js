import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { resetDb } from '../src/db.js';

let server;
let base;
before(async () => {
  server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());
beforeEach(resetDb);

const post = (path, body, cookie) =>
  fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });

test('sign up, add a task, list it', async () => {
  const reg = await post('/auth/register', { email: 'ana@example.com', name: 'Ana', password: 'correct horse' });
  assert.equal(reg.status, 201);
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  assert.equal((await post('/tasks', { title: 'Buy milk' }, cookie)).status, 201);
  const list = await (await fetch(`${base}/tasks`, { headers: { cookie } })).json();
  assert.deepEqual(list.map((t) => t.title), ['Buy milk']);
});

test('tasks need a session', async () => {
  assert.equal((await fetch(`${base}/tasks`)).status, 401);
});

test('log in checks the password', async () => {
  await post('/auth/register', { email: 'ana@example.com', password: 'correct horse' });
  assert.equal((await post('/auth/login', { email: 'ana@example.com', password: 'wrong' })).status, 401);
  assert.equal((await post('/auth/login', { email: 'ANA@example.com', password: 'correct horse' })).status, 200);
});
