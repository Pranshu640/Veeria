import type { Walkthrough } from '@veeria/contracts';

/** The demo's walkthrough: a GET /tasks request, from the app to the database and back. */
export function demoTour(projectId: string, entry: string): Walkthrough {
  return {
    id: `walk-${Date.now().toString(36)}`,
    projectId,
    title: 'GET /tasks, from request to rows',
    entry,
    notesReady: true,
    createdAt: Date.now(),
    stops: [
      { id: 'src/server.ts::app', file: 'src/server.ts', name: 'app', kind: 'function', lines: { start: 6, end: 11 }, signature: '', depth: 0, calls: [], note: 'Every request passes the JSON and cookie parsers first, then the path picks a router. Anything under /tasks goes to tasksRouter.' },
      { id: 'src/routes/tasks.ts::GET /tasks handler', file: 'src/routes/tasks.ts', name: 'GET /tasks handler', kind: 'function', lines: { start: 7, end: 11 }, signature: '', depth: 1, calls: [], note: 'requireSession runs before the handler, so the handler can trust req.user. It reads ?limit (20 when missing) and asks the model for this user\'s tasks.' },
      { id: 'src/middleware/session.ts::requireSession', file: 'src/middleware/session.ts', name: 'requireSession', kind: 'function', lines: { start: 23, end: 30 }, signature: '', depth: 2, calls: [], note: 'Reads the sid cookie and looks the session up. A missing or expired session ends here with 401. Otherwise it puts the user id on req.user and calls next().' },
      { id: 'src/models/task.ts::listTasks', file: 'src/models/task.ts', name: 'listTasks', kind: 'function', lines: { start: 10, end: 13 }, signature: '', depth: 3, calls: [], note: 'One query, newest first, scoped to the user id from the session. It has no LIMIT, so every row of the account comes back.' },
      { id: 'src/routes/tasks.ts::res.json(tasks.slice(0, limit))', file: 'src/routes/tasks.ts', name: 'res.json(tasks.slice(0, limit))', kind: 'function', lines: { start: 10, end: 10 }, signature: '', depth: 4, calls: [], note: 'The limit is applied here, in memory, after all rows were loaded. It is also not capped: ?limit=100000 is accepted. Both are worth fixing before accounts grow.' },
    ],
  };
}
