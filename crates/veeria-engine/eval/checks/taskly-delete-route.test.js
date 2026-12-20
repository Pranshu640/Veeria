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

test('DELETE /tasks/:id', async () => {
  const reg = await fetch(base + '/auth/register', { method: 'POST', body: JSON.stringify({ email: 'a@x.io', password: 'pw' }) });
  const cookie = reg.headers.get('set-cookie').split(';')[0];
  const made = await (await fetch(base + '/tasks', { method: 'POST', headers: { cookie }, body: JSON.stringify({ title: 't' }) })).json();
  assert.equal((await fetch(base + `/tasks/${made.id}`, { method: 'DELETE', headers: { cookie } })).status, 204);
  assert.equal((await fetch(base + `/tasks/${made.id}`, { method: 'DELETE', headers: { cookie } })).status, 404);
  assert.equal((await fetch(base + `/tasks/${made.id}`, { method: 'DELETE' })).status, 401);
});
