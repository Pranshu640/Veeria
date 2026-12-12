// The HTTP API: a tiny router over node:http, so there is nothing to install.
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { checkPassword, createUser, findUserByEmail } from './users.js';
import { createSession, findSession } from './sessions.js';
import { completeTask, createTask, listTasks } from './tasks.js';

const PAGE = new URL('../public/index.html', import.meta.url);

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} body */
function json(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** @param {import('node:http').IncomingMessage} req */
async function readBody(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

/** @param {import('node:http').IncomingMessage} req */
function cookie(req, name) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

/** The signed-in user's id, or null after sending 401. */
function requireSession(req, res) {
  const session = findSession(cookie(req, 'sid'));
  if (!session) {
    json(res, 401, { error: 'Sign in first' });
    return null;
  }
  return session.userId;
}

const sessionCookie = (id) => `sid=${id}; HttpOnly; SameSite=Lax; Path=/`;

/** @type {import('node:http').RequestListener} */
export async function handle(req, res) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const route = `${req.method} ${url.pathname}`;

  if (route === 'GET /') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(await readFile(PAGE));
  }

  if (route === 'POST /auth/register') {
    const { email, name, password } = await readBody(req);
    if (!email || !password) return json(res, 400, { error: 'Email and password are required' });
    if (findUserByEmail(email)) return json(res, 409, { error: 'That email is taken' });
    const user = await createUser(email, name ?? '', password);
    const session = createSession(user.id);
    return json(res, 201, { id: user.id, name: user.name }, { 'Set-Cookie': sessionCookie(session.id) });
  }

  if (route === 'POST /auth/login') {
    const { email, password } = await readBody(req);
    const user = email ? findUserByEmail(email) : null;
    if (!user || !(await checkPassword(String(password ?? ''), user.passwordHash))) {
      return json(res, 401, { error: 'Wrong email or password' });
    }
    const session = createSession(user.id);
    return json(res, 200, { id: user.id, name: user.name }, { 'Set-Cookie': sessionCookie(session.id) });
  }

  if (route === 'GET /tasks') {
    const userId = requireSession(req, res);
    if (!userId) return;
    const limit = Number(url.searchParams.get('limit') ?? 20);
    return json(res, 200, listTasks(userId, limit));
  }

  if (route === 'POST /tasks') {
    const userId = requireSession(req, res);
    if (!userId) return;
    const { title } = await readBody(req);
    try {
      return json(res, 201, createTask(userId, title));
    } catch (e) {
      return json(res, 400, { error: /** @type {Error} */ (e).message });
    }
  }

  const done = /^\/tasks\/([^/]+)\/done$/.exec(url.pathname);
  if (req.method === 'POST' && done) {
    const userId = requireSession(req, res);
    if (!userId) return;
    const task = completeTask(userId, done[1]);
    return task ? json(res, 200, task) : json(res, 404, { error: 'No such task' });
  }

  json(res, 404, { error: 'Not found' });
}

export const createApp = () => createServer(handle);
