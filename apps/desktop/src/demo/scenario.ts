import type { CoachHint, GraphDelta, Hunk, Plan, Step, Tier } from '@veeria/contracts';
import { TASKLY_FILES } from './taskly';

// The scripted "add login" change used by the demo engine. Real plans come from the veeria core.

interface HunkSpec {
  id: string;
  symbol: string;
  /** Insert before / replace starting at this 1-based line of the file before the step. */
  at: number;
  /** Number of old lines replaced (0 = pure insert). */
  del?: number;
  add: string;
  title: string;
  reason: string;
  focus?: number;
  tags?: string[];
  concepts?: string[];
  tier: Tier;
  tierReason: string;
  /** Other hunks of the step whose new names this one reads (VEE-031). */
  dependsOn?: { hunkId: string; names: string[] }[];
}

function build(stepId: string, before: string, specs: HunkSpec[]): Hunk[] {
  const lines = before === '' ? [] : before.split('\n');
  return specs.map((s) => {
    const del = s.del ?? 0;
    const oldText = lines.slice(s.at - 1, s.at - 1 + del).join('\n');
    return {
      id: s.id,
      stepId,
      symbol: s.symbol,
      range: { start: s.at, end: s.at + del - 1 },
      oldText,
      newText: s.add,
      title: s.title,
      reason: s.reason,
      focusLine: s.focus,
      tags: s.tags ?? [],
      concepts: s.concepts ?? [],
      tier: s.tier,
      tierReason: s.tierReason,
      decision: s.tier === 'mechanical' ? 'accepted' : 'pending',
      auto: s.tier === 'mechanical' ? true : undefined,
      dependsOn: s.dependsOn,
    };
  });
}

const step = (order: number, file: string, intent: string, why: string, plannedSymbols: string[], tier: Tier, mode: Step['mode'] = 'review'): Step => ({
  id: `s${order}`,
  planId: 'p1',
  order,
  file,
  intent,
  why,
  plannedSymbols,
  tier,
  status: 'planned',
  mode,
});

export const PLAN: Plan = {
  id: 'p1',
  threadId: 't1',
  goal: 'Add login with email and password',
  entrySymbol: 'POST /auth/login',
  status: 'draft',
  steps: [
    step(1, 'src/models/user.ts', 'Look users up by email', 'login needs to find the account before it can check a password', ['normalizeEmail', 'findUserByEmail'], 'risky'),
    step(2, 'src/services/authService.ts', 'Check the password in one place', 'keeps bcrypt and timing details out of the controller', ['LoginError', 'verifyPassword', 'login'], 'risky'),
    step(3, 'src/controllers/authController.ts', 'Handle the login request', 'turns a login result into a session cookie or a 401', ['SESSION_COOKIE', 'postLogin'], 'risky'),
    step(4, 'src/routes/auth.ts', 'Expose POST /auth/login', 'one line next to /register; a good one to write yourself', ['POST /auth/login'], 'routine', 'coach'),
    step(5, 'web/src/pages/Login.tsx', 'Add the sign-in form', 'calls the new route and shows one error for any failure', ['LoginPage'], 'routine'),
  ],
};

export const STEP_HUNKS: Record<string, Hunk[]> = {
  s1: build('s1', TASKLY_FILES['src/models/user.ts'], [
    {
      id: 'h1a', symbol: 'normalizeEmail', at: 10, tier: 'routine', tierReason: 'pure string helper, no I/O',
      title: 'Add normalizeEmail', tags: ['helper'], concepts: ['normalisation'],
      reason: 'Emails are saved trimmed and lower-case, so a lookup has to clean its input the same way.',
      add: `
/** Emails are stored trimmed and lower-case, so lookups must match that. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}`,
    },
    {
      id: 'h1b', symbol: 'findUserByEmail', at: 15, tier: 'risky', tierReason: 'runs a query with input from the request',
      dependsOn: [{ hunkId: 'h1a', names: ['normalizeEmail'] }],
      title: 'Add findUserByEmail', tags: ['SQL', 'auth'], concepts: ['parameterised queries'], focus: 3,
      reason: 'The email goes in as $1, never pasted into the SQL string, so a crafted email cannot change the query.',
      add: `
export async function findUserByEmail(email: string): Promise<User | null> {
  const result = await db.query('SELECT * FROM users WHERE email = $1', [normalizeEmail(email)]);
  return result.rows[0] ?? null;
}`,
    },
  ]),
  s2: build('s2', '', [
    {
      id: 'h2a', symbol: 'LoginError', at: 1, tier: 'routine', tierReason: 'error type only, no logic',
      title: 'Add LoginError', tags: ['errors'],
      reason: 'One error for every failed login. The message is the same whether the email or the password was wrong.',
      add: `import bcrypt from 'bcrypt';
import { findUserByEmail, type User } from '../models/user';

export class LoginError extends Error {
  constructor() {
    super('Email or password is wrong');
  }
}`,
    },
    {
      id: 'h2b', symbol: 'verifyPassword', at: 1, tier: 'risky', tierReason: 'checks a password',
      title: 'Add verifyPassword', tags: ['auth', 'timing'], concepts: ['constant-time checks', 'bcrypt'], focus: 6,
      reason: 'Runs bcrypt even when no user exists, so response time does not reveal which emails have accounts.',
      add: `
const DUMMY_HASH = '$2b$12$C6UzMDM.H6dfI/f/IKcEeO5vGHDOX0Aw2BTGkjKXmXDK3cYq8YxE2';

export async function verifyPassword(user: User | null, password: string): Promise<boolean> {
  // Compare against a dummy hash when there is no user, so timing reveals nothing.
  const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  return user !== null && ok;
}`,
    },
    {
      id: 'h2c', symbol: 'login', at: 1, tier: 'risky', tierReason: 'decides who is signed in',
      dependsOn: [{ hunkId: 'h2a', names: ['LoginError'] }, { hunkId: 'h2b', names: ['verifyPassword'] }],
      title: 'Add login', tags: ['auth'], focus: 4,
      reason: 'Looks the user up, checks the password and throws the same LoginError for both kinds of failure.',
      add: `
export async function login(email: string, password: string): Promise<User> {
  const user = await findUserByEmail(email);
  if (!(await verifyPassword(user, password))) throw new LoginError();
  return user!;
}
`,
    },
  ]),
  s3: build('s3', TASKLY_FILES['src/controllers/authController.ts'], [
    {
      id: 'h3m', symbol: 'imports', at: 5, tier: 'mechanical', tierReason: 'added by the language server quick fix',
      title: 'Import login and LoginError', reason: 'Language server quick fix.',
      add: `import { login, LoginError } from '../services/authService';`,
    },
    {
      id: 'h3a', symbol: 'SESSION_COOKIE', at: 6, tier: 'risky', tierReason: 'changes how the session cookie is sent',
      title: 'Add session cookie options', tags: ['auth', 'cookies'], concepts: ['httpOnly', 'sameSite'], focus: 1,
      reason: 'httpOnly keeps page scripts from reading the session id; sameSite lax blocks most cross-site form posts.',
      add: `const SESSION_COOKIE = { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' } as const;
`,
    },
    {
      id: 'h3b', symbol: 'postRegister', at: 11, del: 1, tier: 'risky', tierReason: 'changes an existing auth flow',
      title: 'Use the same cookie options on sign-up', tags: ['auth', 'cookies'], focus: 1,
      reason: 'Sign-up was setting a cookie that scripts could read. This makes it match login.',
      add: `  res.cookie('sid', session.id, SESSION_COOKIE);`,
    },
    {
      id: 'h3c', symbol: 'postLogin', at: 14, tier: 'routine', tierReason: 'request handling only; the risky parts live in authService',
      title: 'Add postLogin', tags: ['handler'],
      reason: 'Calls login, starts a session on success and answers 401 with the same message on any failure.',
      add: `
export async function postLogin(req: Request, res: Response) {
  try {
    const user = await login(req.body.email, req.body.password);
    const session = await createSession(user.id);
    res.cookie('sid', session.id, SESSION_COOKIE);
    res.json({ id: user.id, name: user.name });
  } catch (err) {
    if (err instanceof LoginError) return res.status(401).json({ error: err.message });
    throw err;
  }
}`,
    },
  ]),
  s5: build('s5', '', [
    {
      id: 'h5a', symbol: 'LoginPage', at: 1, tier: 'routine', tierReason: 'UI only; the server does the checking',
      title: 'Add LoginPage', tags: ['react', 'form'], concepts: ['controlled inputs'],
      reason: 'A plain form with controlled inputs. Any failure shows one message, matching the server.',
      add: `import { useState, type FormEvent } from 'react';
import { api } from '../api';

export function LoginPage({ onSignedIn }: { onSignedIn: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await api.post('/auth/login', { email, password });
      onSignedIn();
    } catch {
      setError('Email or password is wrong');
    }
  }

  return (
    <form onSubmit={handleSubmit}>
      <h1>Sign in</h1>
      <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      {error && <p role="alert">{error}</p>}
      <button type="submit">Sign in</button>
    </form>
  );
}
`,
    },
  ]),
};

export const COACH: Record<string, CoachHint[]> = {
  s4: [
    {
      id: 'c1', stepId: 's4', line: 7, symbol: 'POST /auth/login',
      text: 'Register POST /login and point it at postLogin.',
      reason: 'Same shape as the /register line above it.',
      ghost: "authRouter.post('/login', postLogin);",
      old: '',
    },
    {
      id: 'c2', stepId: 's4', line: 2, symbol: 'imports',
      text: 'Import postLogin next to postRegister.',
      reason: 'The route uses postLogin now, but nothing imports it yet.',
      ghost: "import { postLogin, postRegister } from '../controllers/authController';",
      old: "import { postRegister } from '../controllers/authController';\n",
    },
  ],
};

/** Coach behaviour checks per step (written from the goal, not from the code). */
export const COACH_CASES: Record<string, string[]> = {
  s4: ['POST /login is routed to the login handler.', 'The login handler is imported where the router uses it.'],
};

/** The hint ladder for the demo: nudge, idea, pseudocode. */
export const COACH_LADDER: Record<string, string[]> = {
  c1: ['Look at how /register is wired two lines up.', 'Express routers take a path and a handler; a login route is the same call with a different path and handler.', 'on the auth router:\n  when POST /login arrives -> call the login handler'],
  c2: ['The route needs a name that this file does not know yet.', 'Bring the login handler in from the auth controller, the same place postRegister comes from.', 'import the login handler (and keep postRegister) from the auth controller'],
};

export const PLAN_GRAPH: GraphDelta = {
  scope: 'plan',
  rootId: 'LoginPage',
  nodes: [
    { id: 'LoginPage', name: 'LoginPage', file: 'web/src/pages/Login.tsx', kind: 'component', layer: 'web', status: 'planned', stepId: 's5', reason: 'The sign-in form' },
    { id: 'api.post', name: 'api.post', file: 'web/src/api.ts', kind: 'method', layer: 'web', status: 'unchanged' },
    { id: 'route', name: 'POST /auth/login', file: 'src/routes/auth.ts', kind: 'route', layer: 'routes', status: 'planned', stepId: 's4', reason: 'Entry point on the server' },
    { id: 'postLogin', name: 'postLogin', file: 'src/controllers/authController.ts', kind: 'function', layer: 'controllers', status: 'planned', stepId: 's3', signatureAfter: 'postLogin(req, res): Promise<void>' },
    { id: 'postRegister', name: 'postRegister', file: 'src/controllers/authController.ts', kind: 'function', layer: 'controllers', status: 'planned', stepId: 's3', signatureBefore: 'postRegister(req, res)', signatureAfter: 'postRegister(req, res)', reason: 'cookie options change' },
    { id: 'login', name: 'login', file: 'src/services/authService.ts', kind: 'function', layer: 'services', status: 'planned', stepId: 's2', signatureAfter: 'login(email, password): Promise<User>' },
    { id: 'verifyPassword', name: 'verifyPassword', file: 'src/services/authService.ts', kind: 'function', layer: 'services', status: 'planned', stepId: 's2', signatureAfter: 'verifyPassword(user, password): Promise<boolean>' },
    { id: 'createSession', name: 'createSession', file: 'src/middleware/session.ts', kind: 'function', layer: 'services', status: 'unchanged' },
    { id: 'findUserByEmail', name: 'findUserByEmail', file: 'src/models/user.ts', kind: 'function', layer: 'models', status: 'planned', stepId: 's1', signatureAfter: 'findUserByEmail(email): Promise<User | null>' },
    { id: 'normalizeEmail', name: 'normalizeEmail', file: 'src/models/user.ts', kind: 'function', layer: 'models', status: 'planned', stepId: 's1', signatureAfter: 'normalizeEmail(email): string' },
    { id: 'db.query', name: 'db.query', file: 'src/db.ts', kind: 'method', layer: 'models', status: 'unchanged' },
  ],
  edges: [
    { id: 'e1', from: 'LoginPage', to: 'api.post', status: 'new' },
    { id: 'e2', from: 'api.post', to: 'route', status: 'maybe' },
    { id: 'e3', from: 'route', to: 'postLogin', status: 'new' },
    { id: 'e4', from: 'postLogin', to: 'login', status: 'new' },
    { id: 'e5', from: 'postLogin', to: 'createSession', status: 'new' },
    { id: 'e6', from: 'postRegister', to: 'createSession', status: 'existing' },
    { id: 'e7', from: 'login', to: 'findUserByEmail', status: 'new' },
    { id: 'e8', from: 'login', to: 'verifyPassword', status: 'new' },
    { id: 'e9', from: 'findUserByEmail', to: 'normalizeEmail', status: 'new' },
    { id: 'e10', from: 'findUserByEmail', to: 'db.query', status: 'new' },
  ],
};
