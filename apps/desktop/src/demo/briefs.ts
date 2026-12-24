import type { LearnBrief } from '@veeria/contracts';

/** What the explain model would write about the demo's functions. */
const BRIEFS: Record<string, Omit<LearnBrief, 'file' | 'symbol'>> = {
  normalizeEmail: {
    what: 'Trims an email and lowers its case, so sign-up and login look up the same account.',
    change: '',
    watch: 'Any new lookup by email has to go through it, or " Ada@x.dev" will not match "ada@x.dev".',
    callers: ['src/models/user.ts::createUser', 'src/models/user.ts::findUserByEmail'],
    check: {
      question: 'Someone signs up as "ada@x.dev" and logs in as " ADA@x.dev". What happens?',
      choices: ['The lookup finds the account', 'They get "Email or password is wrong"', 'A second account is created'],
      answer: 0,
      because: 'findUserByEmail cleans its input with normalizeEmail before the query runs.',
    },
  },
  createSession: {
    what: 'Stores a new session for a user, good for seven days, and returns it so the caller can set the cookie.',
    change: '',
    watch: 'It never removes older sessions, so signing in again leaves the previous one valid.',
    callers: ['src/controllers/authController.ts::postRegister'],
  },
  createUser: {
    what: 'Inserts a user and returns the saved row. It expects a password hash, never a password.',
    change: '',
    watch: 'It does not check for an existing account; a duplicate email fails in the database.',
    callers: ['src/controllers/authController.ts::postRegister'],
  },
  LoginError: {
    what: 'The one error for every failed login, with the same message whatever went wrong.',
    change: '',
    watch: 'Adding detail to the message would tell a stranger which emails have accounts.',
    callers: ['src/services/authService.ts::login', 'src/controllers/authController.ts::postLogin'],
  },
  postLogin: {
    what: 'Turns a login into a session cookie and the user, or a 401 when it fails.',
    change: '',
    watch: 'Only LoginError becomes a 401. Anything else, like the database being down, is thrown on.',
    callers: ['src/routes/auth.ts::POST /auth/login'],
    check: {
      question: 'The database is down during a login. What does this handler do?',
      choices: ['Answers 401', 'Throws the error on', 'Retries once'],
      answer: 1,
      because: 'The catch block answers 401 only for LoginError and rethrows everything else.',
    },
  },
};

export function demoBrief(file: string, symbol: string): LearnBrief {
  const b = BRIEFS[symbol];
  if (!b) throw new Error('the demo has no brief for this function');
  return { file, symbol, ...b };
}
