// A small demo project ("taskly": Express API + React web) used until the veeria core is wired in.

export const TASKLY_FILES: Record<string, string> = {
  'src/models/user.ts': `import { db } from '../db';

export interface User {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  createdAt: Date;
}

export async function findUserById(id: string): Promise<User | null> {
  const result = await db.query('SELECT * FROM users WHERE id = $1', [id]);
  return result.rows[0] ?? null;
}

export async function createUser(email: string, name: string, passwordHash: string): Promise<User> {
  const result = await db.query(
    'INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING *',
    [email, name, passwordHash],
  );
  return result.rows[0];
}
`,
  'src/models/task.ts': `import { db } from '../db';

export interface Task {
  id: string;
  userId: string;
  title: string;
  done: boolean;
}

export async function listTasks(userId: string): Promise<Task[]> {
  const result = await db.query('SELECT * FROM tasks WHERE user_id = $1 ORDER BY created_at DESC', [userId]);
  return result.rows;
}

export async function createTask(userId: string, title: string): Promise<Task> {
  const result = await db.query(
    'INSERT INTO tasks (user_id, title) VALUES ($1, $2) RETURNING *',
    [userId, title],
  );
  return result.rows[0];
}
`,
  'src/routes/auth.ts': `import { Router } from 'express';
import { postRegister } from '../controllers/authController';

export const authRouter = Router();

authRouter.post('/register', postRegister);
`,
  'src/routes/tasks.ts': `import { Router } from 'express';
import { listTasks, createTask } from '../models/task';
import { requireSession } from '../middleware/session';

export const tasksRouter = Router();

tasksRouter.get('/', requireSession, async (req, res) => {
  const limit = Number(req.query.limit ?? 20);
  const tasks = await listTasks(req.user.id);
  res.json(tasks.slice(0, limit));
});

tasksRouter.post('/', requireSession, async (req, res) => {
  const task = await createTask(req.user.id, req.body.title);
  res.status(201).json(task);
});
`,
  'src/controllers/authController.ts': `import type { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import { createUser } from '../models/user';
import { createSession } from '../middleware/session';

export async function postRegister(req: Request, res: Response) {
  const { email, name, password } = req.body;
  const passwordHash = await bcrypt.hash(password, 12);
  const user = await createUser(email, name, passwordHash);
  const session = await createSession(user.id);
  res.cookie('sid', session.id);
  res.status(201).json({ id: user.id, name: user.name });
}
`,
  'src/services/authService.ts': '',
  'src/middleware/session.ts': `import type { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import { db } from '../db';

export interface Session {
  id: string;
  userId: string;
  expiresAt: Date;
}

const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

export async function createSession(userId: string): Promise<Session> {
  const session = { id: randomUUID(), userId, expiresAt: new Date(Date.now() + SESSION_TTL_MS) };
  await db.query('INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)', [
    session.id,
    session.userId,
    session.expiresAt,
  ]);
  return session;
}

export async function requireSession(req: Request, res: Response, next: NextFunction) {
  const sid = req.cookies?.sid;
  if (!sid) return res.status(401).json({ error: 'Sign in first' });
  const result = await db.query('SELECT * FROM sessions WHERE id = $1 AND expires_at > now()', [sid]);
  if (!result.rows[0]) return res.status(401).json({ error: 'Session expired' });
  req.user = { id: result.rows[0].user_id };
  next();
}
`,
  'src/server.ts': `import express from 'express';
import cookieParser from 'cookie-parser';
import { authRouter } from './routes/auth';
import { tasksRouter } from './routes/tasks';

const app = express();
app.use(express.json());
app.use(cookieParser());

app.use('/auth', authRouter);
app.use('/tasks', tasksRouter);

app.listen(3000, () => {
  console.log('taskly api on http://localhost:3000');
});
`,
  'web/src/pages/Login.tsx': '',
  'web/src/pages/Tasks.tsx': `import { useEffect, useState } from 'react';
import { api } from '../api';

interface Task {
  id: string;
  title: string;
  done: boolean;
}

export function TasksPage() {
  const [tasks, setTasks] = useState<Task[]>([]);

  useEffect(() => {
    api.get<Task[]>('/tasks?limit=20').then(setTasks);
  }, []);

  return (
    <main>
      <h1>Tasks</h1>
      <ul>
        {tasks.map((t) => (
          <li key={t.id}>{t.title}</li>
        ))}
      </ul>
    </main>
  );
}
`,
  'web/src/api.ts': `export const api = {
  async get<T>(path: string): Promise<T> {
    const res = await fetch(path, { credentials: 'include' });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  async post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetch(path, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
};
`,
  'package.json': `{
  "name": "taskly",
  "private": true,
  "scripts": {
    "dev": "tsx watch src/server.ts",
    "test": "vitest run"
  },
  "dependencies": {
    "bcrypt": "^5.1.1",
    "cookie-parser": "^1.4.7",
    "express": "^4.21.2",
    "pg": "^8.13.1"
  }
}
`,
  'README.md': `# taskly

A small task list. Express API in src/, React web app in web/.

Run \`npm run dev\` and open http://localhost:3000.
`,
  '.veeria/commands/review-route.md': `---
description: Review a route for missing session checks
---
Review the $1 route in src/routes for missing session checks and input validation. Focus on $2.
`,
  '.claude/commands/summarize.md': `Summarize what changed in this thread so far, file by file.
`,
};

/** Files that exist in the project tree (empty strings above are files the plan creates). */
export const TASKLY_TREE = Object.keys(TASKLY_FILES).filter((p) => TASKLY_FILES[p] !== '');
