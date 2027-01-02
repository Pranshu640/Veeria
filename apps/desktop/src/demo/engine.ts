import type { ClientCalls, CoachHint, Hunk, ServerEvent, Step, SymbolHit, ThreadFeed, ThreadSummary, Worktree, Walkthrough, CommandRun } from '@veeria/contracts';
import { compose } from '../core/compose';
import { fuzzy } from '../palette/fuzzy';
import { symbolsOf } from '../palette/symbols';
import { TASKLY_FILES } from './taskly';
import { demoTour } from './tour';
import { COACH, COACH_CASES, COACH_LADDER, PLAN, PLAN_GRAPH, STEP_HUNKS } from './scenario';
import { DEMO_SETTINGS } from './models';

// Scripted stand-in for the veeria core, so the UI can be built and shown before the engine lands.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let msgSeq = 0;

/**
 * Files dropped on the browser demo, by the stand-in path fs_import receives (the demo has no
 * disk). Filled by shell/importFiles.ts.
 */
export const demoUploads = new Map<string, string>();

export function createDemoEngine(emit: (ev: ServerEvent) => void) {
  const files: Record<string, string> = { ...TASKLY_FILES };
  const plan = structuredClone(PLAN);
  const hunks = new Map<string, Hunk>();
  const befores = new Map<string, string>();
  let stage: 'idle' | 'clarifying' | 'planned' | 'running' | 'done' = 'idle';
  const T = 't1';
  // History: the live demo thread plus two canned past ones.
  const HOUR = 3600000;
  const now = Date.now();
  let current = { id: T, title: 'New thread', createdAt: now, updatedAt: now };
  let made = 1;
  const walks: Walkthrough[] = [];
  const PAST: ThreadFeed[] = [
    {
      thread: { id: 'past-1', projectId: 'demo', title: 'Validate task titles on create', mode: 'review', status: 'done', createdAt: now - 26 * HOUR, updatedAt: now - 25 * HOUR, messageCount: 2 },
      items: [
        { kind: 'message', role: 'user', text: 'Reject empty task titles when a task is created', at: now - 26 * HOUR },
        { kind: 'event', at: now - 26 * HOUR + 1000, event: { type: 'agent.tool', threadId: 'past-1', activity: { id: 'x1', label: 'Reading src/controllers/taskController.ts', state: 'done' } } },
        { kind: 'message', role: 'assistant', text: 'createTask now trims the title and answers 400 with "Title is required" when nothing is left. One routine step in taskController.ts; you confirmed it.', at: now - 25 * HOUR },
      ],
    },
    {
      thread: { id: 'past-2', projectId: 'demo', title: 'Why does the task list sort by id?', mode: 'review', status: 'idle', createdAt: now - 5 * 24 * HOUR, updatedAt: now - 5 * 24 * HOUR, messageCount: 2 },
      items: [
        { kind: 'message', role: 'user', text: 'Why does the task list sort by id?', at: now - 5 * 24 * HOUR },
        { kind: 'message', role: 'assistant', text: 'listTasks reads the in-memory array in insertion order, and ids are increasing numbers, so the order looks like it is by id. Nothing sorts on purpose.', at: now - 5 * 24 * HOUR + 4000 },
      ],
    },
  ];

  const status = (s: 'working' | 'awaiting-you' | 'idle' | 'done', mood: 'awake' | 'look' | 'happy' | 'sleep', line: string) =>
    emit({ type: 'agent.status', threadId: T, status: s, mood, line });

  async function say(text: string, id = `m${++msgSeq}`) {
    const words = text.split(/(\s+)/);
    for (let i = 0; i < words.length; i += 4) {
      emit({ type: 'agent.delta', threadId: T, messageId: id, text: words.slice(i, i + 4).join('') });
      await sleep(18);
    }
    emit({ type: 'agent.delta', threadId: T, messageId: id, text: '', done: true });
  }

  /* ---------- Commands the agent asks to run (VEE-032) ---------- */
  const runs = new Map<string, CommandRun>();
  const cancelled = new Set<string>();
  let runSeq = 0;
  const setRun = (run: CommandRun) => { runs.set(run.id, run); emit({ type: 'command.updated', run }); };

  async function demoCommand(text: string) {
    status('working', 'awake', 'thinking');
    await sleep(400);
    const wantsDelete = /\b(rm|delete|clean)\b/i.test(text);
    const run: CommandRun = {
      id: `run${++runSeq}`, threadId: T, projectId: 'demo', at: Date.now(), cwd: '',
      command: wantsDelete ? 'rm -rf dist' : 'npm test -- --run',
      reason: wantsDelete ? 'Clear the old build before rebuilding' : 'Run the test suite to see what passes before changing anything',
      status: wantsDelete ? 'blocked' : 'pending',
      blockedReason: wantsDelete ? 'veeria never deletes files with a command. Delete them from the explorer (they go to the Trash), or ask for a change instead.' : undefined,
    };
    runs.set(run.id, run);
    emit({ type: 'command.requested', run });
    if (wantsDelete) {
      await say('I wanted to clear the build folder, but deleting files by command is off limits. I will leave dist alone.');
      status('idle', 'sleep', 'resting');
    } else status('awaiting-you', 'look', 'your turn');
  }

  async function runDemoCommand(run0: CommandRun) {
    const t0 = Date.now();
    let run: CommandRun = { ...run0, status: 'running' };
    setRun(run);
    status('working', 'awake', 'running npm test');
    const lines = [
      '\n> taskly-api@0.1.0 test\n> vitest --run\n\n',
      ' RUN  v2.1.8 /taskly\n\n',
      ' ✓ src/models/task.test.ts (4 tests) 12ms\n',
      ' ✓ src/routes/tasks.test.ts (6 tests) 41ms\n',
      ' ✓ src/controllers/authController.test.ts (5 tests) 33ms\n',
      '\n Test Files  3 passed (3)\n      Tests  15 passed (15)\n   Duration  612ms\n',
    ];
    let out = '';
    for (const chunk of lines) {
      await sleep(350);
      if (cancelled.has(run.id)) {
        setRun({ ...run, status: 'cancelled', durationMs: Date.now() - t0, outputTail: out });
        await say('Stopped. Nothing else ran.');
        status('idle', 'sleep', 'resting');
        return;
      }
      out += chunk;
      emit({ type: 'command.output', threadId: T, runId: run.id, stream: 'stdout', chunk });
    }
    run = { ...run, status: 'done', exitCode: 0, durationMs: Date.now() - t0, outputTail: out };
    setRun(run);
    await say('All 15 tests pass, so we start from green. Tell me what to change and I will keep them passing.');
    status('idle', 'sleep', 'resting');
  }

  async function tool(label: string, ms = 380) {
    const id = `a${++msgSeq}`;
    emit({ type: 'agent.tool', threadId: T, activity: { id, label, state: 'run' } });
    await sleep(ms);
    emit({ type: 'agent.tool', threadId: T, activity: { id, label, state: 'done' } });
  }

  /** Same rule and wording as the core's gated_path. */
  function inReview(path: string): Step | undefined {
    const p = path.replace(/\/+$/, '');
    return plan.steps.find((s) => s.status === 'reviewing' && (s.file === p || s.file.startsWith(p + '/')));
  }
  function lockCheck(path: string) {
    const s = inReview(path);
    if (s) throw new Error(`${s.file} has step ${s.order} under review; finish or cancel that step first`);
  }
  // Exposed for the dev console and scripted checks.
  if (typeof window !== 'undefined') (window as unknown as { __demoInReview?: typeof inReview }).__demoInReview = inReview;

  function setStep(s: Step, patch: Partial<Step>) {
    Object.assign(s, patch);
  }

  async function propose(order: number) {
    const s = plan.steps.find((x) => x.order === order);
    if (!s) return wrapUp();
    plan.status = 'in-progress';
    status('working', 'awake', 'writing');
    await tool(s.mode === 'coach' ? `Preparing hints for ${s.file}` : `Writing ${s.file}`, 650);
    const before = files[s.file] ?? '';
    befores.set(s.id, before);
    const hs = (STEP_HUNKS[s.id] ?? []).map((h) => structuredClone(h));
    hs.forEach((h) => hunks.set(h.id, h));
    setStep(s, { status: 'reviewing' });
    // Like the core: a coach-mode step arrives as hints only; a review step as a proposal.
    if (s.mode === 'coach') {
      // Like the core: one part at a time, so the file opens with only the first part's comment.
      const hints = [...(COACH[s.id] ?? [])].sort((a, b) => a.line - b.line);
      const sc = scaffold(before, hints.slice(0, 1));
      emit({ type: 'coach.hints', stepId: s.id, file: s.file, before, hints, task: { intent: s.intent, why: s.why, required: [], cases: [] }, scaffold: sc.text });
      // Like the core: the behaviour checks arrive a moment later.
      setTimeout(() => emit({ type: 'coach.cases', stepId: s.id, cases: COACH_CASES[s.id] ?? [] }), 700);
    }
    else emit({ type: 'step.proposed', step: { ...s }, hunks: hs, before, graph: PLAN_GRAPH });
    status('awaiting-you', 'look', 'your turn');
  }

  // Checkpoints: the text of a step's file before it was applied, and the last rewind per step for undo.
  const appliedAt = new Map<string, number>();
  const undoBackups: Record<string, string | undefined>[] = [];
  const rewinds = new Map<string, { files: Record<string, string | undefined>; after: Record<string, string | undefined>; steps: string[] }>();
  /** Applied steps from `stepId` on, in plan order: what a rewind to before `stepId` undoes. */
  function rewindScope(stepId: string) {
    const from = plan.steps.find((x) => x.id === stepId);
    return from ? plan.steps.filter((x) => x.order >= from.order && x.status === 'applied') : [];
  }

  async function applied(s: Step, after: string) {
    appliedAt.set(s.id, Date.now());
    files[s.file] = after;
    setStep(s, { status: 'applied' });
    emit({ type: 'step.applied', stepId: s.id, after });
    status('working', 'awake', 'checking');
    await tool('Running tsc --noEmit', 700);
    emit({ type: 'check.result', result: { stepId: s.id, name: 'tsc --noEmit', passed: true, detail: 'No type errors' } });
    status('working', 'happy', 'got it');
    await sleep(900);
    await propose(s.order + 1);
  }

  async function wrapUp() {
    stage = 'done';
    plan.status = 'done';
    await say(
      'Done. Login runs from the form through POST /auth/login to postLogin, then login, which checks the password with bcrypt and starts a session. You reviewed every risky hunk line by line and wrote the route yourself. The Flow view shows the whole path.',
      'wrap',
    );
    status('done', 'happy', 'got it');
    await sleep(500);
    await askQuestions();
  }

  // Comprehension questions after the plan, graded on keywords here (the core asks a model).
  const QS = {
    id: 'qs1',
    questions: [
      { id: 'q1', question: 'Why does login compare against a dummy hash when no user has that email?', choices: [], file: 'src/services/authService.ts', range: { start: 7, end: 9 } },
      { id: 'q2', question: 'What does httpOnly on the session cookie protect against?', choices: ['Cross-site request forgery', 'Scripts on the page reading the session id', 'The cookie being sent over plain http'], file: 'src/controllers/authController.ts' },
    ],
  };
  const attempts: Record<string, number> = {};
  let cleared = false;
  const required = () => !!(globalThis as unknown as { __store?: { getState(): { settings?: { answersRequired?: boolean } } } }).__store?.getState().settings?.answersRequired;

  async function askQuestions() {
    cleared = false;
    emit({ type: 'questions.asked', set: { id: QS.id, threadId: T, planId: plan.id, required: required(), questions: QS.questions } });
  }

  function grade(id: string, a: string) {
    if (id === 'q1') {
      const ok = /tim(e|ing)|how long|fast|slow|exist|enumerat/i.test(a);
      return { questionId: id, correct: ok, feedback: ok ? 'Right. Both paths spend the same bcrypt time, so response timing does not reveal which emails have accounts.' : 'Not quite. Think about how long the request takes with and without a real user: bcrypt is slow, so skipping it would let an attacker tell which emails exist.' };
    }
    const ok = a === 'Scripts on the page reading the session id';
    return { questionId: id, correct: ok, feedback: ok ? 'Right. document.cookie cannot see an httpOnly cookie, so injected scripts cannot steal the session.' : 'Not this one. httpOnly hides the cookie from JavaScript; sameSite is what limits cross-site requests and secure limits plain http.' };
  }

  // End-of-tour questions for the GET /tasks walkthrough (VEE-029 T5).
  const TOUR_QS = [
    { id: 'tq1', question: 'Why can the GET /tasks handler use req.user without checking it?', choices: [], file: 'src/routes/tasks.ts', range: { start: 7, end: 11 } },
    { id: 'tq2', question: 'Where is ?limit applied?', choices: ['In the SQL query', 'In memory, after every row was loaded', 'In requireSession'], file: 'src/models/task.ts', range: { start: 10, end: 13 } },
  ];
  const tourRight: Record<string, string[]> = {};
  function gradeTour(id: string, a: string) {
    if (id === 'tq1') {
      const ok = /session|middleware|before|401/i.test(a);
      return { questionId: id, correct: ok, feedback: ok ? 'Right. requireSession runs first and ends the request with 401 when there is no session, so the handler only runs with a user.' : 'Not quite. Look at what runs before the handler on this route: requireSession.' };
    }
    const ok = a === 'In memory, after every row was loaded';
    return { questionId: id, correct: ok, feedback: ok ? 'Right. listTasks has no LIMIT; the handler slices the full result.' : 'Not this one. listTasks has no LIMIT, so the slice happens in the handler after all rows came back.' };
  }

  const copies: Worktree[] = [];
  // Test hook for UI tests (VEE-074): every call is recorded, and a call named in `fail` throws.
  const hook = { calls: [] as { name: string; args: unknown }[], fail: {} as Record<string, string>, files, emit, copies, clash: '' };
  (globalThis as unknown as { __demo: typeof hook }).__demo = hook;

  async function call<K extends keyof ClientCalls>(name: K, args: ClientCalls[K]): Promise<unknown> {
    hook.calls.push({ name, args: structuredClone(args) });
    if (hook.fail[name]) throw new Error(hook.fail[name]);
    switch (name) {
      case 'fs_write': {
        const { path, text } = args as ClientCalls['fs_write'];
        files[path] = text;
        return;
      }
      case 'project_open': {
        const { rootPath } = args as ClientCalls['project_open'];
        const name = rootPath.split('/').filter(Boolean).pop() ?? 'project';
        return { project: { id: `proj_${name}`, name: copies.find((c) => c.rootPath === rootPath)?.name ?? name, rootPath, languages: ['typescript'], branch: 'main', worktreeOf: copies.some((c) => c.rootPath === rootPath) ? 'taskly' : undefined }, settings: structuredClone(DEMO_SETTINGS), gitInitialised: false };
      }
      // Parallel copies, kept in memory. `clash` names a file both sides changed.
      case 'worktree_create': {
        const task = (args as ClientCalls['worktree_create']).name;
        const slug = task.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
        const w: Worktree = { id: `proj_${slug}`, name: task, branch: `veeria/${slug}`, rootPath: `/demo/worktrees/${slug}`, createdAt: Date.now(), changed: 0, status: 'idle' };
        copies.push(w);
        return w;
      }
      case 'worktrees_list':
        return { main: { id: 'proj_taskly', name: 'taskly', rootPath: '/demo/taskly', openedAt: 0, exists: true }, worktrees: structuredClone(copies) };
      case 'worktree_apply':
      case 'worktree_update': {
        const w = copies.find((c) => c.id === (args as ClientCalls['worktree_apply']).worktreeId);
        if (!w) throw new Error('that copy is gone');
        const bring = name === 'worktree_apply';
        if (hook.clash) return { files: bring ? [] : [hook.clash], conflicts: [hook.clash] };
        const moved = Array.from({ length: bring ? w.changed : 0 }, (_, i) => `src/file${i + 1}.ts`);
        if (bring) w.changed = 0;
        return { files: moved, conflicts: [] };
      }
      case 'worktree_remove': {
        const { worktreeId } = args as ClientCalls['worktree_remove'];
        copies.splice(copies.findIndex((c) => c.id === worktreeId), 1);
        return;
      }
      case 'questions_answer': {
        const { answers, setId } = args as ClientCalls['questions_answer'];
        await sleep(900);
        if (setId.startsWith('tq-')) {
          const feedback = Object.entries(answers).map(([id, a]) => gradeTour(id, a));
          tourRight[setId] = [...new Set([...(tourRight[setId] ?? []), ...feedback.filter((f) => f.correct).map((f) => f.questionId)])];
          emit({ type: 'questions.graded', setId, feedback, cleared: TOUR_QS.every((q) => tourRight[setId].includes(q.id)) });
          return feedback;
        }
        const feedback = Object.entries(answers).map(([id, a]) => { attempts[id] = (attempts[id] ?? 0) + 1; return grade(id, a); });
        cleared = cleared || QS.questions.every((q) => (attempts[q.id] ?? 0) >= 2 || (attempts[q.id] && (feedback.find((f) => f.questionId === q.id)?.correct ?? true)));
        // A question answered right earlier stays right.
        emit({ type: 'questions.graded', setId: QS.id, feedback, cleared });
        return feedback;
      }
      // Files, with the core's review lock: a file (or folder holding one) with a step in review is refused.
      case 'fs_create': {
        const { path, dir } = args as ClientCalls['fs_create'];
        lockCheck(path);
        if (path in files) throw new Error(`${path} already exists`);
        if (!dir) files[path] = '';
        return;
      }
      case 'fs_rename': {
        const { from, to } = args as ClientCalls['fs_rename'];
        lockCheck(from);
        lockCheck(to);
        if (to in files) throw new Error(`${to} already exists`);
        for (const k of Object.keys(files)) {
          if (k === from || k.startsWith(from + '/')) { files[to + k.slice(from.length)] = files[k]; delete files[k]; }
        }
        return;
      }
      case 'fs_copy': {
        const { from, to } = args as ClientCalls['fs_copy'];
        lockCheck(to);
        if (to in files) throw new Error(`${to} already exists`);
        if (!(from in files)) throw new Error(`${from} does not exist`);
        files[to] = files[from];
        return;
      }
      case 'fs_import': {
        const { paths, dir } = args as ClientCalls['fs_import'];
        const out: string[] = [];
        for (const src of paths) {
          const name = src.split('/').pop() ?? 'file';
          const taken = (n: string) => Object.keys(files).some((k) => k === (dir ? `${dir}/${n}` : n) || k.startsWith((dir ? `${dir}/${n}` : n) + '/'));
          const dot = name.lastIndexOf('.');
          const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
          let n = name;
          for (let i = 2; taken(n); i++) n = `${stem} ${i}${ext}`;
          const rel = dir ? `${dir}/${n}` : n;
          lockCheck(rel);
          files[rel] = demoUploads.get(src) ?? '';
          out.push(rel);
        }
        return out;
      }
      case 'fs_delete': {
        const { path } = args as ClientCalls['fs_delete'];
        lockCheck(path);
        for (const k of Object.keys(files)) if (k === path || k.startsWith(path + '/')) delete files[k];
        return;
      }
      case 'walkthrough_create': {
        const { projectId, entry } = args as ClientCalls['walkthrough_create'];
        await tool('Finding the route for /tasks', 400);
        await tool('Following calls from tasksRouter.get', 500);
        // Like the core: stops at once, notes a moment later in walkthrough.updated.
        const full = demoTour(projectId, entry);
        const bare = { ...full, notesReady: false, stops: full.stops.map((x) => ({ ...x, note: '' })) };
        walks.unshift(full);
        setTimeout(() => emit({ type: 'walkthrough.updated', walkthrough: full }), 900);
        return bare;
      }
      case 'walkthrough_quiz': {
        const { walkthroughId, threadId } = args as ClientCalls['walkthrough_quiz'];
        await sleep(700);
        const set = { id: `tq-${walkthroughId}-${Date.now().toString(36)}`, threadId, walkthroughId, required: false, questions: TOUR_QS };
        emit({ type: 'questions.asked', set });
        return set;
      }
      case 'ownership_get': {
        const { projectId } = args as ClientCalls['ownership_get'];
        // Loaded lazily: these read the store, and the store loads this engine (via the
        // bridge), so a static import is a cycle that breaks the production bundle.
        const { demoOwnership } = await import('./ownership');
        return demoOwnership(projectId);
      }
      case 'module_graph': {
        const { projectId, folder } = args as ClientCalls['module_graph'];
        const [{ demoOwnership }, { demoModuleGraph }] = await Promise.all([import('./ownership'), import('./imports')]);
        const own = demoOwnership(projectId);
        return demoModuleGraph((f) => own.files.find((x) => x.file === f)?.score ?? 0, folder);
      }
      case 'walkthrough_list':
        return walks;
      case 'walkthrough_get': {
        const { walkthroughId } = args as ClientCalls['walkthrough_get'];
        const w = walks.find((x) => x.id === walkthroughId);
        if (!w) throw new Error('unknown walkthrough');
        return w;
      }
      case 'thread_create': {
        made += 1;
        current = { id: `t${made}`, title: 'New thread', createdAt: Date.now(), updatedAt: Date.now() };
        stage = 'idle';
        cleared = false;
        Object.assign(plan, structuredClone(PLAN));
        hunks.clear();
        befores.clear();
        return { id: current.id };
      }
      case 'threads_list': {
        const live: ThreadSummary = { ...current, projectId: 'demo', mode: 'review', messageCount: stage === 'idle' ? 0 : 2, status: stage === 'done' ? 'done' : stage === 'idle' ? 'idle' : 'awaiting-you' };
        return [live, ...PAST.map((p) => p.thread)];
      }
      case 'thread_load': {
        const { threadId } = args as ClientCalls['thread_load'];
        const p = PAST.find((x) => x.thread.id === threadId);
        if (!p) throw new Error('This demo only keeps the canned threads');
        return p;
      }
      case 'thread_rename': {
        const { threadId, title } = args as ClientCalls['thread_rename'];
        const t = title.split(/\s+/).filter(Boolean).join(' ').slice(0, 120);
        if (!t) throw new Error('a chat needs a title');
        const p = PAST.find((x) => x.thread.id === threadId);
        if (p) p.thread = { ...p.thread, title: t, updatedAt: Date.now() };
        else if (threadId === current.id) current = { ...current, title: t, updatedAt: Date.now() };
        else throw new Error(`unknown thread ${threadId}`);
        const thread = { id: threadId, projectId: 'demo', title: t, mode: 'review' as const, status: p ? p.thread.status : ('idle' as const) };
        // The UI drops events of other threads only on the real core, so the demo only tells about its live one.
        if (threadId === current.id) emit({ type: 'thread.updated', thread });
        return thread;
      }
      case 'thread_delete': {
        // As the core: refused while one of the thread's steps is under review.
        const { threadId } = args as ClientCalls['thread_delete'];
        const i = PAST.findIndex((x) => x.thread.id === threadId);
        if (i >= 0) PAST.splice(i, 1);
        else if (threadId === current.id) {
          if (stage === 'running') throw new Error('this chat has a change under review: finish or skip that step before deleting the chat');
          current = { ...current, title: 'New thread', updatedAt: Date.now() };
          stage = 'idle';
        } else throw new Error(`unknown thread ${threadId}`);
        emit({ type: 'thread.deleted', threadId, projectId: 'demo' });
        return;
      }
      case 'command_answer': {
        const { runId, approve, note } = args as ClientCalls['command_answer'];
        const run = runs.get(runId);
        if (!run || run.status !== 'pending') throw new Error('That command is no longer waiting for an answer');
        if (!approve) {
          setRun({ ...run, status: 'rejected' });
          await say(note ? `Fine, I won't run it. You said: "${note}". I'll work with that.` : "Fine, I won't run it. Tell me if you want me to try something else.");
          status('idle', 'sleep', 'resting');
          return;
        }
        void runDemoCommand(run);
        return;
      }
      case 'command_cancel': {
        const { runId } = args as ClientCalls['command_cancel'];
        const run = runs.get(runId);
        if (run?.status === 'pending') setRun({ ...run, status: 'rejected' });
        if (run?.status === 'running') cancelled.add(runId);
        return;
      }
      case 'attach_paste': {
        // As the core: images only; the path is where the core would have saved it.
        const { name } = args as ClientCalls['attach_paste'];
        if (!/\.(png|jpe?g|gif|webp)$/i.test(name)) throw new Error('Only images can be pasted (PNG, JPEG, GIF or WebP)');
        return `/demo/pasted/${++runSeq}/${name}`;
      }
      case 'commands_list':
        return [...runs.values()].filter((r) => r.threadId === (args as ClientCalls['commands_list']).threadId);
      case 'thread_cancel': {
        // As the core: waiting commands are declined and the thread rests.
        for (const r of runs.values()) if (r.status === 'pending') setRun({ ...r, status: 'rejected' });
        for (const r of runs.values()) if (r.status === 'running') cancelled.add(r.id);
        status('idle', 'sleep', 'resting');
        return;
      }
      case 'thread_send': {
        const { text } = args as ClientCalls['thread_send'];
        if (current.title === 'New thread') current.title = text.split('\n')[0].slice(0, 60);
        current.updatedAt = Date.now();
        // A message typed while a command waits declines it, with the message as the note (as the core does).
        for (const r of runs.values()) if (r.status === 'pending') setRun({ ...r, status: 'rejected' });
        // "Run the tests" (or anything starting with "run"): the command approval flow (VEE-032).
        if (/^\s*run\b/i.test(text)) { void demoCommand(text); return; }
        if (stage === 'done' && required() && !cleared) throw new Error("Answers required is on: answer veeria's questions first");
        if (stage === 'idle') {
          stage = 'clarifying';
          status('working', 'awake', 'reading');
          await sleep(300);
          await tool('Reading src/routes/auth.ts');
          await tool('Reading src/controllers/authController.ts');
          await tool('Reading src/models/user.ts');
          await tool('Finding callers of createSession', 500);
          await say('I read the auth route, the controller and the user model. Sign-up already hashes with bcrypt and starts a cookie session, so login can reuse both. Two quick questions first.');
          emit({
            type: 'clarify.asked',
            threadId: T,
            questions: [
              { id: 'q1', question: 'What should the error say when sign-in fails?', suggestions: ['One message for any failure', 'Say which field was wrong'] },
              { id: 'q2', question: 'Where should the form send people after sign-in?', suggestions: ['The task list', 'Back where they came from'] },
            ],
          });
          status('awaiting-you', 'look', 'your turn');
        } else {
          status('working', 'awake', 'thinking');
          await sleep(500);
          await say(text.trim().endsWith('?') ? 'Good question. Ask it on a card with ? and I will answer next to the code it is about.' : 'Noted. I will take that into the next step.');
          status(stage === 'done' ? 'done' : 'awaiting-you', stage === 'done' ? 'happy' : 'look', stage === 'done' ? 'got it' : 'your turn');
        }
        return;
      }
      case 'clarify_answer': {
        stage = 'planned';
        status('working', 'awake', 'planning');
        await tool('Tracing the call path from the form to the database', 700);
        await say('Here is the plan: five steps, one file each, starting from the data and ending at the form. Steps 1 to 3 touch auth and SQL, so those hunks are yours to decide one by one. Step 4 is one line next to /register, so I set it to Coach mode: you write it and I check.');
        emit({ type: 'plan.proposed', plan: structuredClone(plan), graph: PLAN_GRAPH });
        status('awaiting-you', 'look', 'your turn');
        return;
      }
      case 'plan_update': {
        const { steps } = args as ClientCalls['plan_update'];
        plan.steps = structuredClone(steps);
        return;
      }
      case 'checkpoints_list':
        return plan.steps.filter((x) => befores.has(x.id) && (x.status === 'applied' || rewinds.has(x.id))).map((x) => ({
          stepId: x.id, planId: plan.id, order: x.order, file: x.file, intent: x.intent, at: appliedAt.get(x.id) ?? 0, status: x.status, canUndoRewind: rewinds.has(x.id),
        }));
      case 'checkpoint_preview': {
        const { stepId, undo } = args as ClientCalls['checkpoint_preview'];
        if (undo) {
          const rw = rewinds.get(stepId);
          if (!rw) throw new Error('No rewind to undo');
          return { stepId, steps: rw.steps, files: Object.entries(rw.files).map(([path, restored]) => ({ path, current: files[path], restored, changedSince: files[path] !== rw.after[path] })) };
        }
        const scope = rewindScope(stepId);
        // The earliest step in scope decides what each file goes back to.
        const back: Record<string, string> = {};
        for (const x of [...scope].reverse()) back[x.file] = befores.get(x.id) ?? '';
        return { stepId, steps: scope.map((x) => x.id), files: Object.entries(back).map(([path, restored]) => ({ path, current: files[path], restored: restored || undefined })) };
      }
      case 'checkpoint_rewind': {
        const { stepId } = args as ClientCalls['checkpoint_rewind'];
        const scope = rewindScope(stepId);
        if (!scope.length) throw new Error('Nothing to rewind: no applied step from here on');
        const keep: Record<string, string> = {};
        for (const x of scope) if (!(x.file in keep)) keep[x.file] = files[x.file];
        for (const x of [...scope].reverse()) files[x.file] = befores.get(x.id) ?? '';
        scope.forEach((x) => setStep(x, { status: 'planned' }));
        const after: Record<string, string> = {};
        for (const f of Object.keys(keep)) after[f] = files[f];
        rewinds.set(stepId, { files: keep, after, steps: scope.map((x) => x.id) });
        emit({ type: 'plan.updated', plan: structuredClone(plan) });
        return Object.keys(keep);
      }
      case 'checkpoint_undo_rewind': {
        const a = args as ClientCalls['checkpoint_undo_rewind'];
        const { stepId } = a, keep = a.keep ?? [], replace = a.replace ?? [];
        const rw = rewinds.get(stepId);
        if (!rw) throw new Error('No rewind to undo');
        const open = Object.keys(rw.files).filter((f) => files[f] !== rw.after[f] && !keep.includes(f) && !replace.includes(f));
        if (open.length) throw new Error(`${open.join(', ')} changed after the rewind. Open Undo rewind again to keep or replace those edits.`);
        const back = Object.keys(rw.files).filter((f) => !keep.includes(f));
        // Replaced edits stay recoverable in the demo too.
        const replaced = Object.fromEntries(replace.filter((f) => files[f] !== rw.after[f]).map((f) => [f, files[f]]));
        if (Object.keys(replaced).length) undoBackups.push(replaced);
        for (const f of back) {
          if (rw.files[f] === undefined) delete files[f];
          else files[f] = rw.files[f];
        }
        plan.steps.filter((x) => rw.steps.includes(x.id)).forEach((x) => setStep(x, { status: 'applied' }));
        rewinds.delete(stepId);
        emit({ type: 'plan.updated', plan: structuredClone(plan) });
        return back;
      }
      case 'fs_read': {
        const { path } = args as ClientCalls['fs_read'];
        if (!(path in files)) throw new Error(`${path} not found`);
        return files[path];
      }
      case 'search_symbols': {
        const { query, limit } = args as ClientCalls['search_symbols'];
        const max = Math.min(limit ?? 80, 200);
        const needle = query.trim().toLowerCase();
        const hits: { hit: SymbolHit; score: number }[] = [];
        for (const [path, text] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
          for (const s of symbolsOf(path, text)) {
            if (s.kind !== 'function' && s.kind !== 'method' && s.kind !== 'class' && s.kind !== 'component' && s.kind !== 'route') continue;
            const short = s.name.toLowerCase();
            let score = 1;
            if (needle) {
              if (short === needle) score = 1000;
              else if (short.startsWith(needle)) score = 800 - Math.min(short.length - needle.length, 100);
              else {
                const f = fuzzy(needle, short);
                if (f <= 0) continue;
                score = f;
              }
            }
            hits.push({
              score,
              hit: { path, name: s.name, qualified: s.name, kind: s.kind, line: s.line },
            });
          }
        }
        if (needle) hits.sort((a, b) => b.score - a.score || a.hit.name.length - b.hit.name.length || a.hit.path.localeCompare(b.hit.path) || a.hit.line - b.hit.line);
        return hits.slice(0, max).map((x) => x.hit);
      }
      case 'plan_approve': {
        stage = 'running';
        plan.status = 'approved';
        await propose(1);
        return;
      }
      case 'hunk_decide': {
        const a = args as ClientCalls['hunk_decide'];
        const h = hunks.get(a.hunkId);
        if (!h) return;
        h.decision = a.decision;
        if (a.userText != null) h.userText = a.userText;
        if (a.decision === 'pending') h.rejectReason = undefined;
        if (a.reason) h.rejectReason = a.reason;
        emit({ type: 'hunk.updated', hunk: structuredClone(h) });
        return;
      }
      case 'hunk_reject_with_dependents': {
        // Same rule as the core: the hunk, then every kept hunk of the step that uses it, transitively.
        const { hunkId, reason } = args as ClientCalls['hunk_reject_with_dependents'];
        const first = hunks.get(hunkId);
        if (!first) return [];
        const out = [first];
        for (let i = 0; i < out.length; i++) {
          for (const h of hunks.values()) {
            if (h.stepId === first.stepId && h.decision !== 'rejected' && !out.includes(h) && h.dependsOn?.some((d) => d.hunkId === out[i].id)) out.push(h);
          }
        }
        for (const h of out) {
          h.decision = 'rejected';
          if (h === first && reason) h.rejectReason = reason;
          emit({ type: 'hunk.updated', hunk: structuredClone(h) });
        }
        return out.map((h) => structuredClone(h));
      }
      case 'hunk_viewed': {
        const h = hunks.get((args as ClientCalls['hunk_viewed']).hunkId);
        if (h) h.viewedAt ??= Date.now();
        return;
      }
      case 'learn_brief': {
        const { file, symbol } = args as ClientCalls['learn_brief'];
        await sleep(500);
        const { demoBrief } = await import('./briefs');
        return demoBrief(file, symbol);
      }
      case 'learn_since': {
        const { file, symbol } = args as ClientCalls['learn_since'];
        const { demoSince } = await import('./ownership');
        return demoSince(file, symbol);
      }
      case 'learn_story': {
        const { file, line } = args as ClientCalls['learn_story'];
        const { demoStory } = await import('./ownership');
        return demoStory(file, line);
      }
      case 'learn_start': {
        const { demoStart } = await import('./ownership');
        return demoStart();
      }
      case 'learn_history':
        return 0;
      case 'learn_mark': {
        const { file, symbol, mark } = args as ClientCalls['learn_mark'];
        const { demoMark } = await import('./ownership');
        demoMark(file, symbol, mark);
        return;
      }
      case 'hunk_confirm_symbol': {
        const { stepId, symbol } = args as ClientCalls['hunk_confirm_symbol'];
        for (const h of hunks.values()) {
          if (h.stepId === stepId && h.symbol === symbol && h.decision === 'pending' && h.tier === 'routine') {
            h.decision = 'accepted';
            emit({ type: 'hunk.updated', hunk: structuredClone(h) });
          }
        }
        return;
      }
      case 'step_set_mode': {
        const { stepId, mode } = args as ClientCalls['step_set_mode'];
        const s = plan.steps.find((x) => x.id === stepId);
        if (s) s.mode = mode;
        return;
      }
      case 'coach_handoff': {
        const s = plan.steps.find((x) => x.id === (args as ClientCalls['coach_handoff']).stepId);
        if (!s) return;
        s.mode = 'review';
        const hs: Hunk[] = [{
          id: 'h4a', stepId: s.id, symbol: 'POST /auth/login', range: { start: 2, end: 2 },
          oldText: "import { postRegister } from '../controllers/authController';",
          newText: "import { postLogin, postRegister } from '../controllers/authController';",
          title: 'Import postLogin', reason: 'The new route needs the handler.', tags: [], concepts: [], tier: 'routine', tierReason: 'one import, no logic', decision: 'pending',
        }, {
          id: 'h4b', stepId: s.id, symbol: 'POST /auth/login', range: { start: 7, end: 6 },
          oldText: '', newText: "authRouter.post('/login', postLogin);",
          title: 'Register POST /login', reason: 'Same shape as /register.', tags: ['routes'], concepts: [], tier: 'routine', tierReason: 'wires an existing handler', decision: 'pending',
        }];
        hs.forEach((h) => hunks.set(h.id, h));
        emit({ type: 'step.proposed', step: { ...s }, hunks: hs, before: befores.get(s.id) ?? '', graph: PLAN_GRAPH });
        return;
      }
      case 'hunk_raise': {
        const h = hunks.get((args as ClientCalls['hunk_raise']).hunkId);
        if (!h) return;
        h.tier = 'risky';
        h.tierReason = 'raised by you';
        emit({ type: 'hunk.updated', hunk: structuredClone(h) });
        return;
      }
      case 'hunk_ask': {
        const { hunkId, question } = args as ClientCalls['hunk_ask'];
        const h = hunks.get(hunkId);
        status('working', 'awake', 'thinking');
        await sleep(400);
        const answer = ANSWERS[hunkId] ?? `Short version: ${h?.reason ?? ''} If that does not answer "${question}", ask me in the chat and I will go deeper.`;
        await sleep(600);
        emit({ type: 'hunk.answered', hunkId, question, answer });
        status('awaiting-you', 'look', 'your turn');
        return;
      }
      case 'step_apply': {
        const s = plan.steps.find((x) => x.id === (args as ClientCalls['step_apply']).stepId);
        if (!s) return;
        const hs = [...hunks.values()].filter((h) => h.stepId === s.id);
        await applied(s, compose(befores.get(s.id) ?? '', hs).text);
        return;
      }
      case 'coach_check': {
        const { stepId, text } = args as ClientCalls['coach_check'];
        return { stepId, notes: unbalanced(text), required: [] };
      }
      case 'coach_hint_ask': {
        const { hintId, level } = args as ClientCalls['coach_hint_ask'];
        return COACH_LADDER[hintId]?.[level - 1] ?? 'Look at the line above it: the same shape fits here.';
      }
      case 'coach_submit': {
        const { stepId, text: raw, finishRest } = args as ClientCalls['coach_submit'];
        // Clean up: veeria's guide comments never reach the file.
        const text = stripTodos(raw);
        const s = plan.steps.find((x) => x.id === stepId);
        if (!s) return;
        status('working', 'awake', 'checking your code');
        await tool(`Checking your version of ${s.file}`, 600);
        // The demo judges behaviour loosely, like the core: any name, quotes or order are fine.
        // Only the login route step has scripted checks; any other step passes on syntax alone.
        // The name postLogin is imported under (an alias counts), and the handler POST /login uses.
        const loginImport = (() => {
          const m = text.match(/import\s*\{([^}]*)\}\s*from/g)?.join(' ').match(/\bpostLogin\b(?:\s+as\s+(\w+))?/);
          return m ? m[1] ?? 'postLogin' : undefined;
        })();
        const loginRoute = text.match(/\.post\(\s*['"`]\/login['"`]\s*,\s*(\w+)/)?.[1];
        const checks = s.id === 's4'
          ? [
            { ok: !!loginRoute && loginRoute === loginImport, why: loginRoute ? 'POST /login does not use the login handler' : 'no POST /login route yet' },
            { ok: !!loginImport, why: 'postLogin is not imported' },
          ]
          : [];
        const cases = (COACH_CASES[s.id] ?? []).map((c, i) => ({ case: c, passed: checks[i]?.ok ?? true, note: checks[i]?.ok === false ? checks[i].why : '' }));
        const syntax = unbalanced(text);
        const passed = checks.every((c) => c.ok) && syntax.length === 0;
        const notes = passed
          ? [{ line: 1, text: 'Does what the step needs. Express runs routes in order, and nothing earlier matches /login.', severity: 'info' as const }]
          : [...syntax, { line: 1, text: 'Not quite yet: see the checks above.', severity: 'error' as const }];
        const handedRest = !passed && !!finishRest;
        emit({ type: 'coach.feedback', feedback: { stepId, passed: passed || handedRest, notes, behaviorChecked: true, stale: false, cases, handedRest } });
        if (passed) await applied(s, text);
        // Handed back: the person's version is written as it is (the core then adds a Review step to finish it).
        else if (handedRest) await applied(s, text);
        else status('awaiting-you', 'look', 'your turn');
        return;
      }
      default:
        return;
    }
  }

  /** Like the core: the file with a TODO(veeria) comment above each place the person writes. */
  function scaffold(before: string, hints: CoachHint[]) {
    const lines = before.split('\n');
    // Top-down (ties keep hint order); each hint records where its comment really went.
    const order = hints.map((h, i) => i).sort((x, y) => Math.max(hints[x].line, 1) - Math.max(hints[y].line, 1) || x - y);
    const moved = hints.map((h) => ({ ...h }));
    order.forEach((i, added) => {
      const h = hints[i];
      const at = Math.min(Math.max(h.line, 1) - 1 + added, lines.length);
      const indent = (lines[at] ?? lines[at - 1] ?? '').match(/^\s*/)?.[0] ?? '';
      lines.splice(at, 0, `${indent}// TODO(veeria): ${h.text.replace(/\.$/, '')}.`);
      moved[i].line = at + 1;
    });
    return { text: lines.join('\n'), hints: moved };
  }

  function stripTodos(text: string) {
    // Only lines that are nothing but a guide comment; code that mentions the marker stays.
    return text.split('\n').filter((l) => !/^\s*(\/\/|#|<!--|\/\*|--)\s*TODO\(veeria\)/.test(l)).join('\n');
  }

  /** Rough syntax check for the demo: unbalanced brackets. */
  function unbalanced(text: string) {
    const pairs: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
    const stack: { c: string; line: number }[] = [];
    let line = 1;
    let quote = '';
    let comment = '';
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === '\n') { line++; if (comment === '//') comment = ''; continue; }
      // Skip strings and comments.
      if (comment) { if (comment === '/*' && ch === '*' && text[i + 1] === '/') { comment = ''; i++; } continue; }
      if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = ''; continue; }
      if (ch === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) { comment = '/' + text[i + 1]; i++; continue; }
      if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
      if ('([{'.includes(ch)) stack.push({ c: ch, line });
      else if (ch in pairs) {
        if (stack.pop()?.c !== pairs[ch]) return [{ line, text: 'Syntax error here.', severity: 'error' as const }];
      }
    }
    return stack.length ? [{ line: stack[stack.length - 1].line, text: 'Syntax error here.', severity: 'error' as const }] : [];
  }

  // Dev hook for UI tests: ask the questions without walking the whole plan.
  if (import.meta.env.DEV) (globalThis as unknown as { __demoAsk: () => Promise<void> }).__demoAsk = () => { stage = 'done'; return askQuestions(); };

  return { call };
}

const ANSWERS: Record<string, string> = {
  h1b: 'If the email were pasted into the SQL string, an email like x\' OR 1=1 -- would end the string early and change the query. With $1 the database receives the email as data, separately from the SQL, so it can never be run as code.',
  h2b: 'Without the dummy hash, a request for an unknown email returns almost instantly while a real one waits for bcrypt (about 100 ms at cost 12). Timing those responses tells an attacker which emails have accounts. Comparing against a dummy hash makes both paths take the same time.',
  h3a: 'httpOnly means document.cookie cannot see the session id, so an injected script cannot steal it. sameSite lax means the browser does not send the cookie on cross-site POSTs, which blocks most CSRF. secure only in production, because local dev runs over plain http.',
};
