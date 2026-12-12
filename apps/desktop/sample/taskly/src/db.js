// An in-memory store, so taskly runs without a database.
import { randomUUID } from 'node:crypto';

/** @typedef {{ id: string, email: string, name: string, passwordHash: string, createdAt: Date }} User */
/** @typedef {{ id: string, userId: string, title: string, done: boolean, createdAt: Date }} Task */
/** @typedef {{ id: string, userId: string, expiresAt: Date }} Session */

export const db = {
  /** @type {Map<string, User>} */
  users: new Map(),
  /** @type {Map<string, Task>} */
  tasks: new Map(),
  /** @type {Map<string, Session>} */
  sessions: new Map(),
};

export const newId = () => randomUUID();

/** Empties every table (the tests start from a clean store). */
export function resetDb() {
  db.users.clear();
  db.tasks.clear();
  db.sessions.clear();
}
