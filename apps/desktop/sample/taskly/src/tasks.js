import { db, newId } from './db.js';

/** Newest first, at most `limit`. @param {string} userId */
export function listTasks(userId, limit = 20) {
  return [...db.tasks.values()]
    .filter((t) => t.userId === userId)
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}

/** @param {string} userId @param {string} title */
export function createTask(userId, title) {
  const clean = String(title ?? '').trim();
  if (!clean) throw new Error('A task needs a title');
  const task = { id: newId(), userId, title: clean, done: false, createdAt: new Date() };
  db.tasks.set(task.id, task);
  return task;
}

/** @param {string} userId @param {string} id */
export function completeTask(userId, id) {
  const t = db.tasks.get(id);
  if (!t || t.userId !== userId) return null;
  t.done = true;
  return t;
}
