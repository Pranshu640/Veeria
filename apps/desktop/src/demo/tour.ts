import type { Walkthrough } from '@veeria/contracts';

/** The demo's walkthrough: a GET /tasks request, from the app to the database and back. */
export function demoTour(projectId: string, target: string): Walkthrough {
  return {
    id: `walk-${Date.now().toString(36)}`,
    projectId,
    title: 'GET /tasks, from request to rows',
    target,
    createdAt: Date.now(),
    stops: [
      { id: 's1', file: 'src/server.ts', symbol: 'app', line: 6, endLine: 11, note: 'Every request passes the JSON and cookie parsers first, then the path picks a router. Anything under /tasks goes to tasksRouter.' },
      { id: 's2', file: 'src/routes/tasks.ts', symbol: 'GET /tasks handler', line: 7, endLine: 11, note: 'requireSession runs before the handler, so the handler can trust req.user. It reads ?limit (20 when missing) and asks the model for this user\'s tasks.' },
      { id: 's3', file: 'src/middleware/session.ts', symbol: 'requireSession', line: 23, endLine: 30, note: 'Reads the sid cookie and looks the session up. A missing or expired session ends here with 401. Otherwise it puts the user id on req.user and calls next().' },
      { id: 's4', file: 'src/models/task.ts', symbol: 'listTasks', line: 10, endLine: 13, note: 'One query, newest first, scoped to the user id from the session. It has no LIMIT, so every row of the account comes back.' },
      { id: 's5', file: 'src/routes/tasks.ts', symbol: 'res.json(tasks.slice(0, limit))', line: 10, endLine: 10, note: 'The limit is applied here, in memory, after all rows were loaded. It is also not capped: ?limit=100000 is accepted. Both are worth fixing before accounts grow.' },
    ],
  };
}
