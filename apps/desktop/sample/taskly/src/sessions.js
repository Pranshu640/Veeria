import { db, newId } from './db.js';

/** How long a sign-in lasts. */
export const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

/** @param {string} userId */
export function createSession(userId, now = Date.now()) {
  const session = { id: newId(), userId, expiresAt: new Date(now + SESSION_TTL_MS) };
  db.sessions.set(session.id, session);
  return session;
}

/** The session for this id, or null when it is unknown or expired. */
export function findSession(id, now = Date.now()) {
  const s = id ? db.sessions.get(id) : undefined;
  if (!s) return null;
  if (s.expiresAt.getTime() <= now) {
    db.sessions.delete(id);
    return null;
  }
  return s;
}
