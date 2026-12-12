import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resetDb } from '../src/db.js';
import { SESSION_TTL_MS, createSession, findSession } from '../src/sessions.js';

beforeEach(resetDb);

test('a sign-in lasts seven days', () => {
  assert.equal(SESSION_TTL_MS, 7 * 24 * 60 * 60 * 1000);
});

test('an expired session is gone', () => {
  const now = Date.now();
  const s = createSession('ana', now);
  assert.equal(findSession(s.id, now + 1000)?.userId, 'ana');
  assert.equal(findSession(s.id, now + SESSION_TTL_MS), null);
  assert.equal(findSession(s.id, now), null, 'expired sessions are deleted');
});
