import { create } from 'zustand';
import type {
  CheckResult, ClarifyQuestion, CoachFeedback, CoachHint, CoachLive, CoachTask, GraphDelta, Hunk, LumiMood, Plan, ServerEvent, Step, ThreadMode, ThreadStatus, ToolActivity, UsageInfo,
  ModelInfo, AgentCli, ProviderKey, ProjectOpened, ProjectSettings, QuestionSet, AnswerFeedback,
  ThreadFeed, ThreadSummary, Walkthrough, CommandRun, EditorContext,
} from '@veeria/contracts';
import { saveWalk } from '../walkthrough/saved';
import { TASKLY_FILES, TASKLY_TREE } from '../demo/taskly';
import { DEMO_MODELS, DEMO_SETTINGS, DEMO_AGENTS, DEMO_KEYED } from '../demo/models';
import { call, onEvent, isDemo } from '../core/bridge';
import { useQueue, type Queued } from './queue';
import { isImage, absPath } from '../preview/kinds';

export type FeedItem =
  | { kind: 'user'; id: string; text: string; context?: string[] }
  | { kind: 'agent'; id: string; text: string; done: boolean }
  | { kind: 'tools'; id: string; items: ToolActivity[] }
  | { kind: 'clarify'; id: string; questions: ClarifyQuestion[]; answers?: Record<string, string> }
  | { kind: 'plan'; id: string }
  | { kind: 'step'; id: string; stepId: string }
  | { kind: 'check'; id: string; result: CheckResult }
  | { kind: 'tour'; id: string; walk: Walkthrough }
  /** A command the agent asked to run (VEE-032); `out` is the live output, newest last. */
  | { kind: 'command'; id: string; run: CommandRun; out: string }
  | { kind: 'questions'; id: string; set: QuestionSet & { walkthroughId?: string }; answers?: Record<string, string>; feedback?: AnswerFeedback[]; cleared?: boolean; grading?: boolean; skipped?: boolean; error?: string };

export type Panel = 'files' | 'search' | 'changes' | 'flow' | 'history' | 'learn' | 'models';
export const FLOW_TAB = 'flow://plan';
export const SETTINGS_TAB = 'veeria://settings';
/** Everything the open thread changed, in one view. */
export const REVIEW_TAB = 'veeria://review';
/** Tabs that are views, not files on disk. */
export const isViewTab = (t: string) => t.includes('://');

/** One hint's place on the help ladder: 0 none yet, 1 nudge, 2 idea, 3 pseudocode, 4 the code. */
export interface CoachRung { level: number; texts: string[]; loading?: boolean; error?: string }

export interface CoachState {
  stepId: string;
  hints: CoachHint[];
  file: string;
  task: CoachTask;
  /** The part the person is on: its TODO(veeria) is the only one in the file. */
  index: number;
  ladder: Record<string, CoachRung>;
  /** The behaviour checks arrived (possibly none). */
  casesDone?: boolean;
  /** Quick checks of the text as it is now. */
  live?: CoachLive;
  /** A check is running. */
  checking?: boolean;
  feedback?: CoachFeedback;
  /** The last version sent for checking, kept so an ungraded check can be retried. */
  text?: string;
}

export interface OpenProject {
  id: string;
  name: string;
  rootPath: string;
  /** For a parallel copy: the project it was made from. */
  worktreeOf?: string;
}

export interface State {
  /** True when talking to the real veeria core (Tauri plugin), false for the scripted demo. */
  core: boolean;
  project: OpenProject | null;
  threadId: string | null;
  opening: boolean;
  openError: string | null;
  /** Why the agent (OpenCode) could not start for this project; the editor works anyway (VEE-082). */
  agentError: string | null;
  theme: 'light' | 'dark';
  panel: Panel;
  files: Record<string, string>;
  /** Text as last read from or written to disk. A file whose text differs has unsaved edits. */
  saved: Record<string, string>;
  /** Context the next message carries: text (terminal output, a selection) or, with
   * path set, a file from anywhere on disk that the core reads and sends. */
  attachments: Attachment[];
  /** Messages carry the editor's file and selection (VEE-051). The composer chip turns it off for one message. */
  sendEditorContext: boolean;
  /** The message being typed. Kept here so a send that stops (a failed save) never loses it. */
  draft: string;
  /** A send waiting for the person to say what happens to unsaved files (VEE-074). */
  sendAsk: SendAsk | null;
  /** A project switch waiting on unsaved files: save, discard or cancel (VEE-074). */
  leaveAsk: LeaveAsk | null;
  /** Files whose disk text changed while they had unsaved edits: path -> disk text. */
  conflicts: Record<string, string>;
  /** Files that are not text: path -> size in bytes. They open as a short description. */
  binary: Record<string, number>;
  tree: string[];
  /** Every folder, so empty ones show in the explorer. */
  dirs: string[];
  /** Files and folders .gitignore excludes: greyed in the explorer, left out of quick open. */
  ignored: Set<string>;
  /** The project has more files than the index lists. */
  treeTruncated: boolean;
  tabs: string[];
  active: string | null;
  /** The tab a single click in the explorer opened; the next single click replaces it. */
  preview: string | null;
  /** Pinned tabs stay at the left and are not closed by "close others". */
  pinned: string[];
  /** Recently closed tabs, newest last, for ⌘⇧T. */
  closed: string[];
  bottom: 'terminal' | 'problems' | 'output';
  /** Editor groups side by side. tabs/active/preview/pinned above mirror groups[focus]. */
  groups: EditorGroup[];
  focus: number;
  agentWidth: number;
  agentOpen: boolean;
  paletteOpen: boolean;
  /** What the palette input starts with: '' files, '>' commands, '@' symbols, ':' line. */
  palettePrefix: string;
  revealLine: { path: string; line: number; end?: number; n: number } | null;

  thread: { title: string; status: ThreadStatus; mood: LumiMood; line: string; mode: ThreadMode };
  /** Mode for new threads (Settings: Start threads in Coach mode); prefs.ts keeps it in step. */
  defaultMode: ThreadMode;
  feed: FeedItem[];
  plan: Plan | null;
  graph: GraphDelta | null;
  hunks: Record<string, Hunk>;
  stepBefore: Record<string, string>;
  currentStepId: string | null;
  focusedHunk: string | null;
  /** A keyboard command for one card (open Ask or Edit), consumed by that card. */
  cardCmd: { unitId: string; cmd: 'ask' | 'edit' | 'deps'; n: number } | null;
  asks: Record<string, { question: string; answer: string; done: boolean }>;
  coach: CoachState | null;
  usage: UsageInfo;
  settings: ProjectSettings | null;
  models: ModelInfo[];
  /** Agent CLIs that bring the person's own plan (Codex, Claude Code, Gemini CLI, Antigravity). */
  agents: AgentCli[];
  /** Providers that have a saved key (never the key). */
  keyed: string[];
  modelsState: 'idle' | 'loading' | 'ready' | 'error';
  modelsError: string | null;
  pickerOpen: boolean;
  pickerRole: 'strong' | 'fast';
  /** Where the picker opens: above the composer's chip, or the default spot under the title bar. */
  pickerAt: { left: number; bottom: number } | null;
  termOpen: boolean;
  termHeight: number;

  /** `resume` goes back to the project's last thread instead of a new one. */
  openProject(rootPath: string, resume?: boolean): Promise<void>;
  loadTree(): Promise<void>;
  /** Lists an ignored folder that the index left closed, when the person opens it. */
  loadDir(path: string): Promise<void>;
  setTheme(t: 'light' | 'dark'): void;
  setPanel(p: Panel): void;
  open(path: string, line?: number, preview?: boolean): void;
  closeTab(path: string): void;
  /** Reads files that have tabs but no text yet. */
  ensureFiles(paths: string[]): void;
  closeTabs(which: 'others' | 'right' | 'all' | 'saved', path?: string): void;
  keepTab(path: string): void;
  pinTab(path: string, pinned: boolean): void;
  moveTab(path: string, to: number): void;
  reopenClosed(): void;
  focusGroup(i: number): void;
  splitRight(path?: string): void;
  moveToGroup(path: string, to: number, index?: number): void;
  setFile(path: string, text: string): void;
  attach(label: string, text: string): void;
  /** Attaches files from disk (absolute paths) to the next message. */
  attachFiles(paths: string[]): void;
  detach(id: string): void;
  setPicker(open: boolean, role?: 'strong' | 'fast', at?: { left: number; bottom: number } | null): void;
  createPath(path: string, dir: boolean): Promise<void>;
  renamePath(from: string, to: string): Promise<void>;
  /** Duplicates a file on disk (fs_copy) and opens the copy. */
  copyPath(from: string, to: string): Promise<void>;
  deletePath(path: string): Promise<void>;
  /** Drops paths (and anything under them) that are gone from disk: buffers, tabs and the tree. */
  forgetPaths(paths: string[]): void;
  /** Re-read open files from disk: reload clean ones, flag edited ones. */
  checkDisk(paths?: string[]): Promise<void>;
  resolveConflict(path: string, keep: 'disk' | 'mine'): void;
  setTerm(open: boolean): void;
  /** Opens the bottom panel on one of its views. */
  setBottom(view: 'terminal' | 'problems' | 'output'): void;
  setTermHeight(h: number): void;
  /** refreshAgents asks the agent CLIs again (after the person signed in). */
  loadModels(refreshAgents?: boolean): Promise<void>;
  /** role "strong" plans and writes code; "fast" explains and grades. Value is "provider/model". */
  setModel(role: 'strong' | 'fast', full: string): Promise<void>;
  setKey(provider: string, key: string): Promise<void>;
  removeKey(provider: string): Promise<void>;
  /** Set the text as it is on disk (read, applied or saved). */
  setDisk(path: string, text: string): void;
  /** Saves one file. Refuses a file with an unresolved disk conflict, and one that changed on
   *  disk since it was read (it becomes a conflict). Never throws: the result says what happened. */
  saveFile(path: string): Promise<SaveResult>;
  setAgentWidth(w: number): void;
  toggleAgent(): void;
  setPalette(open: boolean, prefix?: string): void;
  setMode(m: ThreadMode): void;
  /** Stops the thread's running turn and releases any card waiting on the person. */
  stop(): void;
  focusHunk(id: string | null): void;
  /** Remembers that these changes were looked at before they were decided. */
  viewHunks(ids: string[]): void;

  /** Sends a message. With unsaved files it first asks (sendAsk) unless `save` says what to do;
   *  files with a disk conflict are never saved. A failed save stops the send and keeps the draft.
   *  While veeria is working the message waits in the queue; `queued` is one that waited. */
  send(text: string, opts?: { save?: 'save' | 'skip'; queued?: Queued }): Promise<SendResult>;
  /** Starts a fresh thread in the open project. */
  newThread(): Promise<void>;
  /** Opens a saved thread and replays it into the feed; sending continues it. */
  loadThread(id: string): Promise<void>;
  /** Where the current thread came from: started here, or opened from history. */
  threadOrigin: 'new' | 'history';
  loadingThread: boolean;
  /** The walkthrough being played: which stop is shown. */
  tour: { walk: Walkthrough; index: number } | null;
  /** Asks the core for a walkthrough of a route, file, folder or question, then plays it. */
  startWalkthrough(target: string): Promise<void>;
  /** Plays a walkthrough already built (from Learn or a card in the thread). */
  playWalkthrough(walk: Walkthrough, index?: number): void;
  tourGo(index: number): void;
  endTour(): void;
  /** Walkthrough id whose end-of-tour questions are being written. */
  quizzing: string | null;
  /** Ends the tour and asks the core for a few questions about it (VEE-029 T5). */
  quizTour(walkId: string): Promise<void>;
  answerClarify(feedId: string, answers: Record<string, string>): void;
  answerQuestions(setId: string, answers: Record<string, string>): void;
  skipQuestions(setId: string): void;
  /** Runs (approve) or declines a command the agent asked for; a note goes back to the agent. */
  answerCommand(runId: string, approve: boolean, note?: string): void;
  /** Stops a running command (or declines a pending one). */
  cancelCommand(runId: string): void;
  /** Opens a file with a range selected, for code a card points at. */
  showRange(path: string, start: number, end: number): void;
  updateStep(stepId: string, patch: Partial<Step>): void;
  approvePlan(): void;
  decide(hunkId: string, decision: Hunk['decision'], extra?: { userText?: string; reason?: string }): void;
  raise(hunkId: string): void;
  /** Rejects hunks and every kept hunk of the step that uses what they define (VEE-031). */
  rejectWithDependents(hunkIds: string[], reason?: string): void;
  ask(hunkId: string, question: string): void;
  applyStep(stepId: string): void;
  coachHelp(hintId: string): void;
  /** Move to another part of the coach step (one TODO(veeria) in the file at a time). */
  coachPart(index: number): void;
  coachLive(text: string): void;
  coachSubmit(text: string, opts?: { applyUngraded?: boolean; finishRest?: boolean }): void;
  coachHandoff(): void;
  confirmSymbol(stepId: string, symbol: string): void;
  /** One key for a whole step: confirms every routine function, then applies the step if nothing risky is left. */
  acceptRoutine(stepId: string): void;
}

/** A kept hunk that reads something the given hunks define, and the names it uses. */
export interface Dependent { hunk: Hunk; names: string[] }

/**
 * Hunks of the same step, not rejected and not among `ids`, that use what `ids` define,
 * following the chain (a hunk that uses a dependent is a dependent too).
 */
export function dependentsOf(hunks: Record<string, Hunk>, ids: string[]): Dependent[] {
  const start = new Set(ids);
  const stepIds = new Set(ids.map((id) => hunks[id]?.stepId).filter(Boolean));
  const out = new Map<string, Dependent>();
  const frontier = [...ids];
  while (frontier.length) {
    const src = frontier.pop()!;
    for (const h of Object.values(hunks)) {
      if (!stepIds.has(h.stepId) || start.has(h.id) || h.decision === 'rejected') continue;
      const dep = h.dependsOn?.find((d) => d.hunkId === src);
      if (!dep) continue;
      const prev = out.get(h.id);
      if (prev) { prev.names = [...new Set([...prev.names, ...dep.names])]; continue; }
      out.set(h.id, { hunk: h, names: [...dep.names] });
      frontier.push(h.id);
    }
  }
  return [...out.values()];
}

/** A group's tabs: the live mirror for the focused group, the stored copy for the others. */
export function groupView(s: State, g: number): EditorGroup {
  if (g === s.focus) return { tabs: s.tabs, active: s.active, preview: s.preview, pinned: s.pinned };
  return s.groups[g] ?? { tabs: [], active: null, preview: null, pinned: [] };
}

export interface EditorGroup {
  tabs: string[];
  active: string | null;
  preview: string | null;
  pinned: string[];
}

export function isDirty(s: Pick<State, 'files' | 'saved'>, p: string) {
  return s.files[p] != null && s.saved[p] != null && s.files[p] !== s.saved[p];
}

/** Every file with unsaved edits, open in a tab or not. */
export function dirtyPaths(s: Pick<State, 'files' | 'saved'>) {
  return Object.keys(s.files).filter((p) => isDirty(s, p));
}

export type SaveResult = { ok: true } | { ok: false; path: string; reason: 'conflict' | 'error' | 'moved'; message: string };
export type SendResult = 'sent' | 'queued' | 'asked' | 'failed' | 'empty';
export interface SendAsk { text: string; queued?: Queued; files: string[]; conflicted: string[]; error?: string; busy?: boolean }
/** What the unsaved files stand in the way of: `go` runs once they are saved or given up. */
export interface LeaveAsk { files: string[]; go: () => Promise<void>; restart?: boolean; error?: string; busy?: boolean }

/** The open project's id, for file calls (every fs_* call names its project, VEE-074). */
export function projectId() {
  return useStore.getState().project?.id ?? '';
}

const SAVE_PREF = 'veeria.saveBeforeSend';
/** "always": sending saves unsaved files without asking (files with a disk conflict still ask). */
export const saveBeforeSend = () => (typeof localStorage !== 'undefined' && localStorage.getItem(SAVE_PREF) === 'always' ? 'always' : 'ask');
export const setSaveBeforeSend = (v: 'always' | 'ask') => (v === 'always' ? localStorage.setItem(SAVE_PREF, v) : localStorage.removeItem(SAVE_PREF));
const baseName = (p: string) => p.split('/').pop() ?? p;

/** What a message says to the agent: its text, then attached text as fenced blocks. */
export function messageText(typed: string, atts: Attachment[]) {
  const texts = atts.filter((a) => !a.path);
  return [typed || 'Look at this.', ...texts.map((a) => `${a.label}:\n\`\`\`\n${a.text}\n\`\`\``)].join('\n\n');
}

/** The open card a typed message would answer, if any. */
export type OpenCard = 'plan' | 'command' | 'clarify' | null;
export function openCard(s: Pick<State, 'plan' | 'feed'>): OpenCard {
  if (s.plan?.status === 'draft') return 'plan';
  if (s.feed.some((f) => f.kind === 'command' && f.run.status === 'pending')) return 'command';
  for (let i = s.feed.length - 1; i >= 0; i--) {
    const f = s.feed[i];
    if (f.kind === 'user') return null;
    if (f.kind === 'clarify') return f.answers ? null : 'clarify';
  }
  return null;
}

let seq = 0;
const nid = (p: string) => `${p}${++seq}`;

const savedTheme = (typeof localStorage !== 'undefined' && localStorage.getItem('veeria.theme')) as 'light' | 'dark' | null;

const DEMO_PROJECT: OpenProject = { id: 'demo', name: 'taskly', rootPath: '/demo/taskly' };

/** Calls the core and reports failures in the thread instead of dropping them. */
export type Attachment = { id: string; label: string; text: string; path?: string };

/** Sequence of live coach checks; only the newest result is used. */
let liveSeq = 0;

/** What went wrong, in the core's words. The Output panel's log names the call. */
const reason = (err: unknown) => String(err).replace(/^Error: /, '');

/** Calls the core; a failure is said in the chat. `undo` first puts back what the caller showed ahead of the answer. */
function safeCall<K extends Parameters<typeof call>[0]>(name: K, args: Parameters<typeof call<K>>[1], undo?: () => void) {
  return call(name, args).catch((err: unknown) => {
    undo?.();
    const s = useStore.getState();
    useStore.setState({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: `That did not work: ${reason(err)}`, done: true }] });
    return undefined;
  });
}

/** Reads a file into the editor. A file that is not text is noted as binary instead of
 *  showing a read error in the chat. */
async function readText(path: string) {
  const pid = useStore.getState().project?.id;
  if (!pid) return;
  // A read that finishes after a project switch belongs to the old project: drop it.
  const moved = () => useStore.getState().project?.id !== pid;
  try {
    const text = await call('fs_read', { projectId: pid, path });
    if (moved()) return;
    if (typeof text === 'string' && useStore.getState().files[path] == null) useStore.getState().setDisk(path, text);
  } catch (err) {
    if (moved()) return;
    const root = useStore.getState().project?.rootPath;
    const probe = root
      ? await import('@tauri-apps/api/core')
          .then(({ invoke }) => invoke<{ size: number; binary: boolean }>('file_probe', { path: absPath(root, path) }))
          .catch(() => null)
      : null;
    if (moved()) return;
    if (probe?.binary) {
      useStore.setState((s) => ({ binary: { ...s.binary, [path]: probe.size } }));
      return;
    }
    const s = useStore.getState();
    useStore.setState({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: `Couldn't open ${path}: ${reason(err)}`, done: true }] });
  }
}

/** Builds the editor context a message carries (VEE-051), set by editor/context.ts. */
let editorContext: (() => { context: EditorContext; label: string } | null) | null = null;
export function setEditorContext(fn: typeof editorContext) { editorContext = fn; }

/** Runs before a file is saved (format on save, set by the language wiring). */
let beforeSave: ((path: string) => Promise<void>) | null = null;
export function setBeforeSave(fn: ((path: string) => Promise<void>) | null) { beforeSave = fn; }

export const useStore = create<State>((set, get) => ({
  core: !isDemo,
  project: isDemo ? DEMO_PROJECT : null,
  threadId: isDemo ? 't1' : null,
  opening: false,
  openError: null,
  agentError: null,
  theme: savedTheme ?? 'light',
  panel: 'files',
  files: isDemo ? { ...TASKLY_FILES } : {},
  saved: isDemo ? { ...TASKLY_FILES } : {},
  conflicts: {},
  binary: {},
  attachments: [],
  sendEditorContext: true,
  draft: '',
  sendAsk: null,
  leaveAsk: null,
  tree: isDemo ? [...TASKLY_TREE] : [],
  dirs: [],
  ignored: new Set<string>(),
  treeTruncated: false,
  tabs: isDemo ? ['src/routes/tasks.ts'] : [],
  active: isDemo ? 'src/routes/tasks.ts' : null,
  preview: null,
  pinned: [],
  closed: [],
  groups: [{ tabs: isDemo ? ['src/routes/tasks.ts'] : [], active: isDemo ? 'src/routes/tasks.ts' : null, preview: null, pinned: [] }],
  focus: 0,
  agentWidth: 420,
  agentOpen: true,
  paletteOpen: false,
  palettePrefix: '',
  revealLine: null,

  thread: { title: 'New thread', status: 'idle', mood: 'sleep', line: 'resting', mode: 'review' },
  defaultMode: 'review',
  feed: [],
  plan: null,
  graph: null,
  hunks: {},
  stepBefore: {},
  currentStepId: null,
  focusedHunk: null,
  cardCmd: null,
  asks: {},
  coach: null,
  threadOrigin: 'new',
  loadingThread: false,
  tour: null,
  quizzing: null,
  usage: { provider: 'opencode', model: 'big-pickle', free: true, privacy: 'private', requestsToday: 0 },
  settings: isDemo ? { ...DEMO_SETTINGS } : null,
  models: [],
  agents: [],
  keyed: [],
  modelsState: 'idle',
  modelsError: null,
  pickerOpen: false,
  pickerRole: 'strong',
  pickerAt: null,
  termOpen: false,
  bottom: 'terminal',
  termHeight: Number(localStorage.getItem('veeria.termHeight')) || 260,

  async openProject(rootPath, resume) {
    set({ opening: true, openError: null });
    threadSeq++;
    try {
      const opened = (await call('project_open', { rootPath })) as ProjectOpened;
      const p = opened.project;
      const down = agentDown[p.id];
      delete agentDown[p.id];
      // One reset, so nothing of the last project (drafts, conflicts, the step under review,
      // attachments, the thread) survives into this one (VEE-074).
      fsPending = [];
      clearTimeout(fsTimer);
      set({ ...freshProject(get().defaultMode), loadingThread: false, project: { id: p.id, name: p.name, rootPath: p.rootPath, worktreeOf: p.worktreeOf }, settings: opened.settings, agentError: opened.agentError ?? down ?? null, models: [], modelsState: 'idle' });
      // Reuse the last thread if nobody wrote in it, so reopening a project does not pile up empty threads.
      let reuse: string | null = null;
      let resumed: string | null = null;
      try {
        const list = (await call('threads_list', { projectId: p.id })) as ThreadSummary[];
        const last = list[0];
        // Coming back to a parallel copy or its project goes on where it was.
        if (resume) resumed = list.find((t) => t.messageCount > 0)?.id ?? null;
        if (last && last.status === 'idle' && (last.messageCount === 0 || (last.title === 'New thread' && last.updatedAt <= last.createdAt))) reuse = last.id;
      } catch { /* an older core: make a new one */ }
      const mode = get().defaultMode;
      // A thread that cannot be made now does not stop the project opening: the editor works,
      // and the first message tries again (send).
      let threadId = resumed ? null : reuse;
      if (!threadId && !resumed) {
        try { threadId = ((await call('thread_create', { projectId: p.id, title: null, mode })) as { id: string }).id; } catch { /* send retries */ }
      }
      set({ threadId, threadOrigin: 'new', tour: null, thread: { title: 'New thread', status: 'idle', mood: 'sleep', line: 'resting', mode } });
      localStorage.setItem('veeria.lastProject', rootPath);
      void get().loadModels();
      if (resumed) await get().loadThread(resumed);
      await get().loadTree();
      window.dispatchEvent(new Event('veeria:project-opened'));
    } catch (err) {
      set({ openError: String(err) });
      throw err;
    } finally {
      set({ opening: false });
    }
  },
  async loadTree() {
    const project = get().project;
    if (!project || !get().core) return;
    const root = project.rootPath.replace(/\/+$/, '');
    // One gitignore-aware walk in the desktop shell (VEE-043).
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const ix = await invoke<{ files: string[]; dirs: string[]; ignored: string[]; truncated: boolean }>('files_index', { root });
      if (get().project?.id !== project.id) return;
      // Ignored folders opened earlier keep their listing.
      const under = (p: string) => ix.ignored.some((i) => p.startsWith(i + '/'));
      const prev = get();
      const keepFiles = prev.tree.filter((f) => prev.ignored.has(f) && under(f));
      const open = prev.dirs.filter((d) => prev.ignored.has(d) && under(d));
      const ignored = new Set([...ix.ignored, ...open, ...keepFiles]);
      set({ tree: [...ix.files, ...keepFiles], dirs: [...ix.dirs, ...open], ignored, treeTruncated: ix.truncated });
      return;
    } catch {
      // Older shell or the plain browser: walk with fs_list below.
    }
    const out: string[] = [];
    const dirs: string[] = [];
    const walk = async (dir: string, depth: number) => {
      if (depth > 6 || out.length > 3000) return;
      const entries = ((await call('fs_list', { projectId: project.id, path: dir })) as { name: string; path: string; dir: boolean }[]) ?? [];
      for (const e of entries) {
        const rel = e.path.startsWith(root + '/') ? e.path.slice(root.length + 1) : e.path;
        if (e.dir) { dirs.push(rel); await walk(e.path, depth + 1); }
        else out.push(rel);
      }
    };
    await walk(root, 0);
    if (get().project?.id !== project.id) return;
    set({ tree: out, dirs });
  },
  async loadDir(path) {
    const project = get().project;
    if (!project || !get().core) return;
    const root = project.rootPath.replace(/\/+$/, '');
    const entries = ((await call('fs_list', { projectId: project.id, path: `${root}/${path}` })) as { name: string; path: string; dir: boolean }[]) ?? [];
    if (get().project?.id !== project.id) return;
    const kids = entries.map((e) => ({ rel: `${path}/${e.name}`, dir: e.dir }));
    set((s) => {
      const ignored = new Set(s.ignored);
      kids.forEach((k) => ignored.add(k.rel));
      return {
        tree: [...new Set([...s.tree, ...kids.filter((k) => !k.dir).map((k) => k.rel)])],
        dirs: [...new Set([...s.dirs, ...kids.filter((k) => k.dir).map((k) => k.rel)])],
        ignored,
      };
    });
  },
  async createPath(path, dir) {
    const { core } = get();
    await call('fs_create', { projectId: projectId(), path, dir });
    if (!core && !dir) get().setDisk(path, '');
    set((s) => (dir ? { dirs: [...new Set([...s.dirs, path])].sort() } : { tree: [...new Set([...s.tree, path])].sort() }));
    if (!dir) get().open(path);
  },
  async copyPath(from, to) {
    // Unsaved edits go with the copy, so save them first; the core copies what is on disk.
    if (isDirty(get(), from)) {
      const saved = await get().saveFile(from);
      if (!saved.ok) throw new Error(saved.message);
    }
    await call('fs_copy', { projectId: projectId(), from, to });
    const text = get().files[from] ?? get().saved[from];
    if (text != null) get().setDisk(to, text);
    set((s) => ({ tree: [...new Set([...s.tree, to])].sort() }));
    get().open(to);
  },
  async renamePath(from, to) {
    await call('fs_rename', { projectId: projectId(), from, to });
    const movePath = (p: string) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
    // Diff tabs carry the path after a prefix; they follow the file too.
    const move = (p: string) => (p.startsWith('diff://') ? 'diff://' + movePath(p.slice(7)) : movePath(p));
    const remap = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [move(k), v]));
    // Cursor and scroll go with the file, so the renamed tab opens where it was. Moved before the
    // tabs change, so the editor finds them when it switches to the new path.
    const { viewStates, saveWorkspaceSoon } = await import('./workspace');
    for (const [p, v] of [...viewStates]) {
      const q = move(p);
      if (q !== p) { viewStates.delete(p); viewStates.set(q, v); }
    }
    set((s) => ({
      tree: s.tree.map(move).sort(),
      dirs: s.dirs.map(move).sort(),
      tabs: s.tabs.map(move),
      active: s.active ? move(s.active) : s.active,
      preview: s.preview ? move(s.preview) : null,
      pinned: s.pinned.map(move),
      closed: s.closed.map(move),
      groups: s.groups.map((g) => ({ tabs: g.tabs.map(move), active: g.active ? move(g.active) : null, preview: g.preview ? move(g.preview) : null, pinned: g.pinned.map(move) })),
      files: remap(s.files),
      saved: remap(s.saved),
      conflicts: remap(s.conflicts),
      binary: remap(s.binary),
      revealLine: s.revealLine ? { ...s.revealLine, path: move(s.revealLine.path) } : null,
    }));
    saveWorkspaceSoon();
  },
  async checkDisk(paths) {
    const { core, tabs, currentStepId, plan, project } = get();
    if (!core || !project) return;
    const busy = currentStepId ? plan?.steps.find((x) => x.id === currentStepId)?.file : undefined;
    const want = (paths ?? tabs).filter((p) => !isViewTab(p) && p !== busy && get().saved[p] != null);
    for (const p of want) {
      let disk: string;
      try { disk = (await call('fs_read', { projectId: project.id, path: p })) as string; } catch { continue; }
      const s = get();
      if (s.project?.id !== project.id) return;
      if (disk === s.saved[p]) continue;
      if (s.files[p] === s.saved[p]) s.setDisk(p, disk);
      else set({ conflicts: { ...s.conflicts, [p]: disk } });
    }
  },
  resolveConflict(path, keep) {
    const disk = get().conflicts[path];
    const { [path]: _, ...rest } = get().conflicts;
    set({ conflicts: rest });
    if (disk == null) return;
    if (keep === 'disk') get().setDisk(path, disk);
    // Keeping mine: treat the disk text as the new base so ⌘S overwrites it knowingly.
    else set((s) => ({ saved: { ...s.saved, [path]: disk } }));
  },
  async deletePath(path) {
    await call('fs_delete', { projectId: projectId(), path });
    get().forgetPaths([path]);
  },
  forgetPaths(paths) {
    const gone = (p: string) => paths.some((path) => p === path || p.startsWith(path + '/'));
    const keep = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).filter(([k]) => !gone(k)));
    set((s) => {
      const tabs = s.tabs.filter((t) => !gone(t));
      return { tree: s.tree.filter((p) => !gone(p)), dirs: s.dirs.filter((p) => !gone(p)), tabs, active: s.active && gone(s.active) ? tabs[tabs.length - 1] ?? null : s.active, preview: s.preview && gone(s.preview) ? null : s.preview, pinned: s.pinned.filter((p) => !gone(p)), closed: s.closed.filter((p) => !gone(p)), groups: s.groups.map((g) => { const t = g.tabs.filter((x) => !gone(x)); return { tabs: t, active: g.active && gone(g.active) ? t[t.length - 1] ?? null : g.active, preview: g.preview && gone(g.preview) ? null : g.preview, pinned: g.pinned.filter((x) => !gone(x)) }; }), files: keep(s.files), saved: keep(s.saved), conflicts: keep(s.conflicts), binary: keep(s.binary) };
    });
  },
  setTheme(theme) {
    localStorage.setItem('veeria.theme', theme);
    set({ theme });
  },
  setPanel(panel) {
    if (panel === 'flow') {
      get().open(FLOW_TAB);
    }
    set({ panel });
  },
  open(path, line, preview) {
    const { core, files } = get();
    let { tabs } = get();
    const had = tabs.includes(path);
    const old = get().preview;
    if (!had && preview && old && old !== path && tabs.includes(old) && !isDirty(get(), old)) {
      // The new preview takes the old one's place.
      tabs = tabs.map((t) => (t === old ? path : t));
    }
    if (core && !isViewTab(path) && !isImage(path) && files[path] == null && get().binary[path] == null) void readText(path);
    set((s) => ({
      tabs: tabs.includes(path) ? tabs : [...tabs, path],
      active: path,
      preview: preview ? (had && s.preview !== path ? s.preview : path) : s.preview === path ? null : tabs.includes(s.preview ?? '') ? s.preview : null,
    }));
    if (line) set({ revealLine: { path, line, n: Date.now() } });
  },
  ensureFiles(paths) {
    const { core, files } = get();
    if (!core) return;
    for (const path of new Set(paths)) {
      if (isViewTab(path) || isImage(path) || files[path] != null || get().binary[path] != null) continue;
      void readText(path);
    }
  },
  closeTab(path) {
    const { tabs, active } = get();
    const i = tabs.indexOf(path);
    if (i < 0) return;
    const next = tabs.filter((t) => t !== path);
    set((s) => ({
      tabs: next,
      active: active === path ? next[Math.min(i, next.length - 1)] ?? null : active,
      preview: s.preview === path ? null : s.preview,
      pinned: s.pinned.filter((t) => t !== path),
      closed: [...s.closed.filter((t) => t !== path), path].slice(-20),
    }));
  },
  closeTabs(which, path) {
    const s = get();
    const i = path ? s.tabs.indexOf(path) : -1;
    const drop = s.tabs.filter((t, j) => {
      if (s.pinned.includes(t) && which !== 'all') return false;
      if (which === 'others') return t !== path;
      if (which === 'right') return j > i;
      if (which === 'saved') return !isDirty(s, t);
      return true;
    });
    for (const t of drop) get().closeTab(t);
    if (path && get().tabs.includes(path)) set({ active: path });
  },
  keepTab(path) {
    if (get().preview === path) set({ preview: null });
  },
  pinTab(path, pin) {
    set((s) => {
      const pinned = pin ? [...s.pinned.filter((t) => t !== path), path] : s.pinned.filter((t) => t !== path);
      // Pinned tabs sit first, in pin order.
      const tabs = [...pinned.filter((t) => s.tabs.includes(t)), ...s.tabs.filter((t) => !pinned.includes(t))];
      return { pinned, tabs, preview: s.preview === path ? null : s.preview };
    });
  },
  moveTab(path, to) {
    set((s) => {
      const from = s.tabs.indexOf(path);
      if (from < 0) return {};
      const pinCount = s.pinned.filter((t) => s.tabs.includes(t)).length;
      const isPinned = s.pinned.includes(path);
      // Pinned and unpinned tabs each stay in their own group.
      const lo = isPinned ? 0 : pinCount;
      const hi = isPinned ? pinCount - 1 : s.tabs.length - 1;
      const target = Math.max(lo, Math.min(hi, to));
      const tabs = [...s.tabs];
      tabs.splice(from, 1);
      tabs.splice(target, 0, path);
      return { tabs, preview: s.preview === path ? null : s.preview };
    });
  },
  focusGroup(i) {
    const { focus, groups } = get();
    if (i === focus || !groups[i]) return;
    const g = groups[i];
    set({ focus: i, tabs: g.tabs, active: g.active, preview: g.preview, pinned: g.pinned });
  },
  splitRight(path) {
    const { groups, active } = get();
    const p = path ?? active;
    if (groups.length >= 2) {
      // Two groups at most: the other group takes the file.
      const other = get().focus === 0 ? 1 : 0;
      if (p) get().moveToGroup(p, other); else get().focusGroup(other);
      return;
    }
    const g: EditorGroup = { tabs: p ? [p] : [], active: p ?? null, preview: null, pinned: [] };
    set({ groups: [...groups, g] });
    get().focusGroup(groups.length);
  },
  moveToGroup(path, to, index) {
    const from = get().focus;
    if (to === from) return;
    if (!get().groups[to]) { get().splitRight(path); return; }
    get().focusGroup(to);
    get().open(path);
    if (index == null) return; // Splitting keeps the file open on both sides; dragging moves it.
    get().moveTab(path, index);
    set((s) => {
      const groups = s.groups.slice();
      const src = groups[from];
      const i = src.tabs.indexOf(path);
      const tabs = src.tabs.filter((t) => t !== path);
      groups[from] = { tabs, active: src.active === path ? tabs[Math.max(0, i - 1)] ?? null : src.active, preview: src.preview === path ? null : src.preview, pinned: src.pinned.filter((t) => t !== path) };
      return { groups };
    });
  },
  reopenClosed() {
    const { closed, tabs, tree } = get();
    const path = [...closed].reverse().find((p) => !tabs.includes(p) && (isViewTab(p) || tree.includes(p)));
    if (!path) return;
    set({ closed: closed.filter((p) => p !== path) });
    get().open(path);
  },
  setFile(path, text) {
    // Editing a preview tab keeps it.
    set((s) => ({ files: { ...s.files, [path]: text }, preview: s.preview === path && s.saved[path] != null && s.saved[path] !== text ? null : s.preview }));
  },
  setBottom(view) {
    set({ bottom: view, termOpen: true });
  },
  setTerm(open) {
    set({ termOpen: open });
  },
  setTermHeight(h) {
    set({ termHeight: h });
    localStorage.setItem('veeria.termHeight', String(Math.round(h)));
  },
  setPicker(open, role = 'strong', at = null) {
    set({ pickerOpen: open, pickerRole: role, pickerAt: open ? at : null });
    if (open && get().modelsState !== 'ready') void get().loadModels();
  },
  async loadModels(refreshAgents = false) {
    const { project, core } = get();
    if (!core) { set((s) => ({ models: DEMO_MODELS.filter((m) => !DEMO_KEYED.includes(m.provider) || s.keyed.includes(m.provider) || (s.keyed.length === 0 && m.provider === 'openrouter')), agents: DEMO_AGENTS, keyed: s.keyed.length ? s.keyed : ['openrouter'], modelsState: 'ready' })); return; }
    if (!project) return;
    set({ modelsState: 'loading', modelsError: null });
    try {
      // The CLI check first: models_list reuses it for the CLIs' models.
      const agents = (await call('agents_status', { refresh: refreshAgents }).catch(() => [])) as AgentCli[];
      const models = (await call('models_list', { projectId: project.id })) as ModelInfo[];
      const keyed = ((await call('models_keys', {}).catch(() => [])) as ProviderKey[]).map((k) => k.provider);
      set({ models, agents, keyed, modelsState: 'ready' });
    } catch (err) {
      set({ modelsState: 'error', modelsError: String(err) });
    }
  },
  async setModel(role, full) {
    const { project, settings, core } = get();
    if (!settings) return;
    const next = role === 'strong' ? { ...settings, model: full } : { ...settings, fastModel: full };
    set({ settings: next });
    if (core && project) {
      try {
        const saved = (await call('project_settings_update', { projectId: project.id, settings: next })) as ProjectSettings;
        set({ settings: saved });
      } catch (err) {
        set({ settings, modelsError: `Couldn't switch model. ${String(err)}` });
      }
    }
  },
  async setKey(provider, key) {
    const { project, core } = get();
    if (core && project) await call('models_set_key', { projectId: project.id, provider, key });
    else set((s) => ({ keyed: [...new Set([...s.keyed, provider])] }));
    await get().loadModels();
  },
  async removeKey(provider) {
    if (get().core) await call('models_remove_key', { provider });
    set((s) => ({ keyed: s.keyed.filter((p) => p !== provider) }));
    await get().loadModels();
  },
  setDisk(path, text) {
    set((s) => ({ files: { ...s.files, [path]: text }, saved: { ...s.saved, [path]: text } }));
  },
  async saveFile(path) {
    const pid = get().project?.id;
    const name = baseName(path);
    const fail = (reason: 'conflict' | 'error' | 'moved', message: string): SaveResult => ({ ok: false, path, reason, message });
    const conflict = () => fail('conflict', `${name} changed on disk while you had unsaved edits. Load the disk version or keep yours first.`);
    if (get().conflicts[path] != null) return conflict();
    if (beforeSave && get().files[path] != null) await beforeSave(path).catch(() => undefined);
    const moved = () => get().project?.id !== pid;
    if (moved()) return fail('moved', `${name} belongs to a project that is no longer open.`);
    const { core, files, saved } = get();
    const text = files[path];
    if (text == null || text === saved[path]) return { ok: true };
    if (core && pid) {
      // Never write over an edit made elsewhere since this file was read: compare first,
      // and turn a difference into a conflict the person resolves (VEE-074).
      let disk: string | null = null;
      try { disk = (await call('fs_read', { projectId: pid, path })) as string; } catch { /* gone or unreadable: saving recreates it */ }
      if (moved()) return fail('moved', `${name} belongs to a project that is no longer open.`);
      if (get().conflicts[path] != null) return conflict();
      const base = get().saved[path];
      if (disk != null && base != null && disk !== base && disk !== text) {
        set((s) => ({ conflicts: { ...s.conflicts, [path]: disk } }));
        return conflict();
      }
      try {
        await call('fs_write', { projectId: pid, path, text });
      } catch (err) {
        const message = `Couldn't save ${name}. ${String(err).replace(/^Error: /, '')}`;
        if (!moved()) set((s) => ({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: message, done: true }], agentOpen: true }));
        return fail('error', message);
      }
      if (moved()) return { ok: true };
    }
    set((s) => ({ saved: { ...s.saved, [path]: text } }));
    return { ok: true };
  },
  setAgentWidth(w) {
    set({ agentWidth: Math.max(340, Math.min(640, w)) });
  },
  toggleAgent() {
    set((s) => ({ agentOpen: !s.agentOpen }));
  },
  setPalette(paletteOpen, palettePrefix = '') {
    set({ paletteOpen, palettePrefix });
  },
  setMode(mode) {
    set((s) => ({ thread: { ...s.thread, mode } }));
  },
  stop() {
    const threadId = get().threadId;
    if (!threadId) return;
    useQueue.getState().hold(threadId, 'You stopped veeria.');
    void safeCall('thread_cancel', { threadId });
  },
  focusHunk(id) {
    set({ focusedHunk: id });
    if (id) get().viewHunks([id]);
  },
  viewHunks(ids) {
    const fresh = ids.map((id) => get().hunks[id]).filter((h) => h && !h.viewedAt);
    if (!fresh.length) return;
    const at = Date.now();
    set((s) => ({ hunks: { ...s.hunks, ...Object.fromEntries(fresh.map((h) => [h.id, { ...s.hunks[h.id], viewedAt: at }])) } }));
    for (const h of fresh) void safeCall('hunk_viewed', { hunkId: h.id });
  },

  attach(label, text) {
    set((s) => ({ attachments: [...s.attachments, { id: nid('a'), label, text: text.length > 20000 ? text.slice(-20000) : text }], agentOpen: true }));
  },
  attachFiles(paths) {
    if (!paths.length) return;
    set((s) => {
      const have = new Set(s.attachments.map((a) => a.path).filter(Boolean));
      const add = paths.filter((p) => !have.has(p)).map((p) => ({ id: nid('a'), label: p.split(/[\\/]/).pop() || p, text: '', path: p }));
      return { attachments: [...s.attachments, ...add], agentOpen: true };
    });
  },
  detach(id) {
    set((s) => ({ attachments: s.attachments.filter((a) => a.id !== id) }));
  },
  async startWalkthrough(target) {
    const p = get().project;
    const t = target.trim();
    if (!p || !t) return;
    let walk: Walkthrough;
    set((s) => ({ feed: [...s.feed, { kind: 'user', id: nid('u'), text: `Walk me through ${t}` }], thread: s.thread.title === 'New thread' ? { ...s.thread, title: titleFrom(`Walk through ${t}`) } : s.thread }));
    try {
      // The core answers at once with the stops; notes follow in walkthrough.updated.
      walk = (await call('walkthrough_create', { projectId: p.id, entry: t, title: null })) as Walkthrough;
    } catch (err) {
      // A core without walkthroughs: veeria explains it in the thread instead.
      const threadId = get().threadId;
      if (/not found|unknown|command/i.test(String(err)) && threadId) {
        void safeCall('thread_send', { threadId, text: `Walk me through ${t}, function by function, in the order the code runs.`, mode: get().thread.mode, context: null });
      } else set((s) => ({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: `Couldn't build that walkthrough. ${String(err).replace(/^Error: /, '')}`, done: true }] }));
      return;
    }
    if (!walk.stops.length) {
      set((s) => ({ feed: [...s.feed, { kind: 'agent', id: nid('a'), text: `I found nothing to walk through for "${t}". Try a route like GET /tasks, a function name or a file.`, done: true }] }));
      return;
    }
    if (!get().core) saveWalk(p.rootPath, walk);
    window.dispatchEvent(new Event('veeria:walks-changed'));
    get().playWalkthrough(walk);
  },
  playWalkthrough(walk, index = 0) {
    set((s) => ({
      tour: { walk, index },
      agentOpen: true,
      feed: s.feed.some((f) => f.kind === 'tour' && f.walk.id === walk.id) ? s.feed : [...s.feed, { kind: 'tour', id: nid('w'), walk }],
    }));
    get().tourGo(index);
  },
  tourGo(index) {
    const tour = get().tour;
    if (!tour) return;
    const i = Math.max(0, Math.min(index, tour.walk.stops.length - 1));
    const stop = tour.walk.stops[i];
    set({ tour: { ...tour, index: i } });
    // A preview tab, so a tour of five files does not leave five tabs behind.
    get().open(stop.file, undefined, true);
  },
  endTour() {
    set({ tour: null });
  },
  async quizTour(walkId) {
    const p = get().project;
    if (!p || get().quizzing) return;
    set({ tour: null, quizzing: walkId });
    // The quiz lands in the thread it started in: if you open another thread or project
    // while it is being written, it is dropped here (the core still saves it to its thread).
    let threadId = get().threadId;
    const still = () => get().project?.id === p.id && get().threadId === threadId;
    try {
      if (!threadId) {
        const made = ((await call('thread_create', { projectId: p.id, title: null, mode: get().defaultMode })) as { id: string }).id;
        if (!still()) return;
        threadId = made;
        set({ threadId, threadOrigin: 'new' });
      }
      const qs = (await call('walkthrough_quiz', { walkthroughId: walkId, threadId })) as QuestionSet;
      if (!still()) return;
      // questions.asked usually lands first; this covers a core that only returns the set.
      set((s) => (s.feed.some((f) => f.kind === 'questions' && f.set.id === qs.id) ? {} : { feed: [...s.feed, { kind: 'questions', id: nid('q'), set: { walkthroughId: walkId, ...qs } }] }));
    } catch (err) {
      if (!still()) return;
      const old = /not found|unknown|command/i.test(String(err));
      set((s) => ({ feed: [...s.feed, { kind: 'agent', id: nid('a'), text: old ? 'This version of veeria can\'t write questions about a walkthrough yet.' : `Couldn't write questions about that walkthrough. ${String(err).replace(/^Error: /, '')}`, done: true }] }));
    } finally {
      set({ quizzing: null });
    }
  },
  async newThread() {
    const p = get().project;
    if (!p) return;
    const mode = get().defaultMode;
    const seq = ++threadSeq;
    const thread = (await call('thread_create', { projectId: p.id, title: null, mode })) as { id: string };
    if (seq !== threadSeq || get().project?.id !== p.id) return;
    set({ loadingThread: false, ...FRESH_THREAD, threadId: thread.id, threadOrigin: 'new', thread: { title: 'New thread', status: 'idle', mood: 'sleep', line: 'resting', mode } });
  },
  async loadThread(id) {
    if (id === get().threadId) return;
    const seq = ++threadSeq;
    const pid = get().project?.id;
    set({ loadingThread: true });
    try {
      const tf = (await call('thread_load', { threadId: id })) as ThreadFeed;
      // Another thread, a new thread or another project was opened meanwhile: that one wins.
      if (seq !== threadSeq || get().project?.id !== pid) return;
      const t = tf.thread;
      set({
        ...FRESH_THREAD,
        threadId: t.id,
        threadOrigin: 'history',
        thread: { title: t.title, status: t.status, mode: t.mode, ...MOOD_OF[t.status] },
      });
      replaying = true;
      try {
        for (const it of tf.items) {
          if (it.kind === 'message') {
            const s = get();
            set({ feed: [...s.feed, it.role === 'user' ? { kind: 'user', id: nid('u'), text: stripContext(it.text) } : { kind: 'agent', id: nid('a'), text: it.text, done: true }] });
          } else reduce(it.event);
        }
      } finally { replaying = false; }
      // The saved plan carries every decision made since, so it wins over the replayed one.
      if (tf.plan) set({ plan: tf.plan });
      const first = tf.items.find((i) => i.kind === 'message' && i.role === 'user');
      const title = t.title === 'New thread' && first?.kind === 'message' ? titleFrom(stripContext(first.text)) : t.title;
      set((s) => ({ feed: settleTools(s.feed), thread: { ...s.thread, title, status: t.status, mode: t.mode } }));
    } finally {
      if (seq === threadSeq) set({ loadingThread: false });
    }
  },
  async send(text, opts = {}) {
    const typed = text.trim();
    const queued = opts.queued;
    const atts = queued ? queued.attachments : get().attachments;
    if (!typed && !atts.length) return 'empty';
    // A message is already parked on the unsaved-files card. Another send (a suggestion, Explain,
    // the palette, an edited draft, a walkthrough) must not silently replace it: the card gets answered first.
    const parked = get().sendAsk;
    if (parked && !opts.save && (queued || parked.text !== text)) {
      set({ sendAsk: { ...parked, error: 'Choose what happens to the unsaved files for the waiting message first, or cancel it.' } });
      return queued ? 'failed' : 'asked';
    }
    // "Walk me through …" and "/walk …" start a walkthrough instead of a task.
    const walk = !atts.length && !queued && typed.match(/^(?:\/walk\s+|walk me through\s+)([\s\S]+)/i);
    if (walk) {
      set((s) => ({ sendEditorContext: true, draft: s.draft === text ? '' : s.draft, sendAsk: null }));
      void get().startWalkthrough(walk[1].replace(/[.?]+$/, ''));
      return 'sent';
    }
    // A message in the middle of a turn would cut the turn short, so it waits for the end of it.
    // An open card (a plan, a question, a command) takes the message as its answer instead.
    const busy = get().threadId;
    if (busy && !queued && get().thread.status === 'working' && !openCard(get())) {
      const ed = get().sendEditorContext ? editorContext?.() ?? null : null;
      useQueue.getState().add(busy, { id: `q${Date.now()}-${nid('')}`, text: typed, attachments: atts, context: ed?.context ?? null, label: ed?.label, mode: get().thread.mode });
      set((s) => ({ attachments: [], sendEditorContext: true, sendAsk: null, draft: s.draft === text ? '' : s.draft }));
      return 'queued';
    }
    // veeria reads files from disk. Unsaved files are saved only when the person says so (or
    // chose "always"), and a file with a disk conflict is never saved by a message (VEE-074).
    const pid = get().project?.id;
    const dirty = dirtyPaths(get());
    const conflicted = dirty.filter((p) => get().conflicts[p] != null);
    let save = opts.save;
    if (dirty.length && !save) {
      if (saveBeforeSend() === 'always' && !conflicted.length) save = 'save';
      else { set({ sendAsk: { text, queued, files: dirty, conflicted } }); return 'asked'; }
    }
    if (save === 'save') {
      const want = dirty.filter((p) => get().conflicts[p] == null);
      set((s) => ({ sendAsk: s.sendAsk ? { ...s.sendAsk, busy: true, error: undefined } : null }));
      const bad = (await Promise.all(want.map((p) => get().saveFile(p)))).filter((r): r is Extract<SaveResult, { ok: false }> => !r.ok);
      if (get().project?.id !== pid) return 'failed';
      if (bad.length) {
        // Nothing is sent: the draft and the attachments stay for another try.
        const left = dirtyPaths(get());
        set({ sendAsk: { text, queued, files: left, conflicted: left.filter((p) => get().conflicts[p] != null), error: `Nothing was sent. ${bad.map((b) => b.message).join(' ')}` } });
        return 'failed';
      }
    }
    // No thread yet (making one failed when the project opened): make it now. If that fails too,
    // nothing is sent and the draft stays, so the next send tries again.
    if (get().core && !get().threadId && pid) {
      try {
        const made = ((await call('thread_create', { projectId: pid, title: null, mode: get().thread.mode })) as { id: string }).id;
        if (get().project?.id !== pid) return 'failed';
        if (!get().threadId) set({ threadId: made, threadOrigin: 'new' });
      } catch (err) {
        if (get().project?.id !== pid) return 'failed';
        set((s) => ({ sendAsk: null, feed: [...s.feed, { kind: 'agent', id: nid('err'), text: `Your message was not sent: veeria could not start a thread (${String(err)}). Send it again to retry.`, done: true }] }));
        return 'failed';
      }
    }
    const t0 = typed || 'Look at this.';
    // Attached context rides below the message as fenced blocks; the feed shows chips instead.
    const paths = atts.flatMap((a) => (a.path ? [a.path] : []));
    const t = messageText(typed, atts);
    // The editor's file, selection and open tabs go along unless the person switched it off.
    const ed = queued ? (queued.context ? { context: queued.context, label: queued.label ?? 'editor' } : null) : get().sendEditorContext ? editorContext?.() ?? null : null;
    const chips = [...(ed ? [ed.label] : []), ...atts.map((a) => a.label)];
    const sent = new Set(atts.map((a) => a.id));
    set((s) => ({
      attachments: s.attachments.filter((a) => !sent.has(a.id)),
      sendEditorContext: queued ? s.sendEditorContext : true,
      sendAsk: null,
      draft: !queued && s.draft === text ? '' : s.draft,
      feed: [...s.feed, { kind: 'user', id: nid('u'), text: t0, context: chips.length ? chips : undefined }],
      thread: s.thread.title === 'New thread' ? { ...s.thread, title: titleFrom(t0) } : s.thread,
    }));
    const threadId = get().threadId;
    if (threadId) void safeCall('thread_send', { threadId, text: t, mode: queued?.mode ?? get().thread.mode, context: ed?.context ?? null, ...(paths.length ? { files: paths } : {}) });
    return 'sent';
  },
  answerQuestions(setId, answers) {
    const mark = (patch: Partial<Extract<FeedItem, { kind: 'questions' }>>) =>
      set((s) => ({ feed: s.feed.map((f) => (f.kind === 'questions' && f.set.id === setId ? { ...f, ...patch } : f)) }));
    mark({ answers, grading: true, error: undefined });
    call('questions_answer', { setId, answers }).catch((err) => mark({ grading: false, error: String(err) }));
  },
  answerCommand(runId, approve, note) {
    // Show the choice at once; the core's command.updated confirms it.
    const shown = approve ? 'running' : 'rejected';
    set((s) => ({ feed: s.feed.map((f) => (f.kind === 'command' && f.run.id === runId && f.run.status === 'pending' ? { ...f, run: { ...f.run, status: shown } } : f)) }));
    // If the core never took the answer, the card asks again instead of staying on "Running".
    void safeCall('command_answer', { runId, approve, note: note?.trim() || null }, () =>
      set((s) => ({ feed: s.feed.map((f) => (f.kind === 'command' && f.run.id === runId && f.run.status === shown ? { ...f, run: { ...f.run, status: 'pending' } } : f)) })));
  },
  cancelCommand(runId) {
    void safeCall('command_cancel', { runId });
  },
  skipQuestions(setId) {
    set((s) => ({ feed: s.feed.map((f) => (f.kind === 'questions' && f.set.id === setId && !f.set.required ? { ...f, skipped: true } : f)) }));
  },
  showRange(path, start, end) {
    get().open(path);
    set({ revealLine: { path, line: start, end, n: Date.now() } });
  },
  answerClarify(feedId, answers) {
    const threadId = get().threadId;
    if (!threadId) {
      // Nowhere to send it: say so instead of showing the card as answered.
      set((s) => ({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: 'That answer was not sent: there is no open thread. Start a new thread and ask again.', done: true }] }));
      return;
    }
    const before = get().feed.find((f) => f.id === feedId && f.kind === 'clarify');
    if (!before || before.kind !== 'clarify') return;
    const shown = { ...before, answers };
    set((s) => ({ feed: s.feed.map((f) => (f === before ? shown : f)) }));
    // If the core did not take the answers, the card asks again.
    void safeCall('clarify_answer', { threadId, answers }, () =>
      set((s) => ({ feed: s.feed.map((f) => (f === shown ? before : f)) })));
  },
  updateStep(stepId, patch) {
    const plan = get().plan;
    if (!plan) return;
    const steps = plan.steps.map((s) => (s.id === stepId ? { ...s, ...patch } : s));
    set({ plan: { ...plan, steps } });
    if (patch.mode) void safeCall('step_set_mode', { stepId, mode: patch.mode });
    else void safeCall('plan_update', { planId: plan.id, steps, comment: null });
  },
  approvePlan() {
    const plan = get().plan;
    if (!plan) return;
    set({ plan: { ...plan, status: 'approved' } });
    void safeCall('plan_approve', { planId: plan.id }, () => {
      const now = get().plan;
      if (now?.id === plan.id && now.status === 'approved') set({ plan: { ...now, status: plan.status } });
    });
  },
  decide(hunkId, decision, extra) {
    const h = get().hunks[hunkId];
    if (!h) return;
    const shown: Hunk = { ...h, decision, userText: extra?.userText ?? h.userText, rejectReason: extra?.reason };
    set((s) => ({ hunks: { ...s.hunks, [hunkId]: shown } }));
    // Put the card back as it was if the core did not take the decision (unless something newer replaced it).
    void safeCall('hunk_decide', { hunkId, decision, userText: extra?.userText ?? null, reason: extra?.reason ?? null }, () => {
      if (get().hunks[hunkId] === shown) set((s) => ({ hunks: { ...s.hunks, [hunkId]: h } }));
    });
  },
  rejectWithDependents(hunkIds, reason) {
    const s = get();
    const gone = new Set([...hunkIds, ...dependentsOf(s.hunks, hunkIds).map((d) => d.hunk.id)]);
    const was = s.hunks;
    const hunks = Object.fromEntries(Object.entries(was).map(([id, h]) => [id, gone.has(id) ? { ...h, decision: 'rejected' as const, rejectReason: id === hunkIds[0] ? reason : h.rejectReason } : h]));
    set({ hunks });
    // Cards the core did not reject go back as they were (unless something newer replaced them).
    const undo = () => set((now) => ({ hunks: Object.fromEntries(Object.entries(now.hunks).map(([id, h]) => [id, gone.has(id) && h === hunks[id] && was[id] ? was[id] : h])) }));
    for (const id of hunkIds) void safeCall('hunk_reject_with_dependents', { hunkId: id, reason: reason ?? null }, undo);
  },
  raise(hunkId) {
    void safeCall('hunk_raise', { hunkId });
  },
  ask(hunkId, question) {
    set((s) => ({ asks: { ...s.asks, [hunkId]: { question, answer: '', done: false } } }));
    void safeCall('hunk_ask', { hunkId, question });
  },
  applyStep(stepId) {
    void safeCall('step_apply', { stepId });
  },
  coachPart(index) {
    const c = get().coach;
    if (!c || !c.hints.length) return;
    set({ coach: { ...c, index: Math.max(0, Math.min(index, c.hints.length - 1)) } });
  },
  coachHelp(hintId) {
    const c = get().coach;
    if (!c) return;
    const r = c.ladder[hintId] ?? { level: 0, texts: [] };
    if (r.loading || r.level >= 4) return;
    const index = c.index;
    const level = r.level + 1;
    if (level === 4) return set({ coach: { ...c, index, ladder: { ...c.ladder, [hintId]: { ...r, level } } } });
    set({ coach: { ...c, index, ladder: { ...c.ladder, [hintId]: { ...r, loading: true, error: undefined } } } });
    void call('coach_hint_ask', { stepId: c.stepId, hintId, level })
      .then((t) => ({ ok: true, text: String(t) }))
      .catch((err: unknown) => ({ ok: false, text: `veeria could not write that hint just now (${String(err).replace(/^Error: /, '')}). Try again.` }))
      .then(({ ok, text }) => {
        const cur = get().coach;
        if (!cur || cur.stepId !== c.stepId) return;
        const now = cur.ladder[hintId] ?? { level: 0, texts: [] };
        const rung = ok && level > now.level ? { level, texts: [...now.texts, text] } : { level: now.level, texts: now.texts, error: ok ? undefined : text };
        set({ coach: { ...cur, ladder: { ...cur.ladder, [hintId]: { ...rung, loading: false } } } });
      });
  },
  coachLive(text) {
    const c = get().coach;
    if (!c) return;
    const seq = ++liveSeq;
    void call('coach_check', { stepId: c.stepId, text })
      .then((live) => {
        const cur = get().coach;
        // Only the newest check counts; an older one can finish later.
        if (seq === liveSeq && cur && cur.stepId === c.stepId) set({ coach: { ...cur, live: live as CoachLive } });
      })
      .catch(() => undefined);
  },
  coachSubmit(text, opts) {
    const c = get().coach;
    if (!c || c.checking) return;
    set({ coach: { ...c, text, checking: true, feedback: undefined } });
    void safeCall('coach_submit', { stepId: c.stepId, text, applyUngraded: opts?.applyUngraded ?? null, finishRest: opts?.finishRest ?? null }).then(() => {
      const cur = get().coach;
      if (cur && cur.stepId === c.stepId && cur.checking) set({ coach: { ...cur, checking: false } });
    });
  },
  coachHandoff() {
    const c = get().coach;
    if (!c) return;
    set({ coach: null });
    void safeCall('coach_handoff', { stepId: c.stepId });
  },
  confirmSymbol(stepId, symbol) {
    // Confirming one function from its card means it was looked at; accepting a whole step does not.
    get().viewHunks(Object.values(get().hunks).filter((h) => h.stepId === stepId && h.symbol === symbol).map((h) => h.id));
    set((s) => {
      const hunks = { ...s.hunks };
      for (const h of Object.values(hunks)) if (h.stepId === stepId && h.symbol === symbol && h.tier === 'routine' && h.decision === 'pending') hunks[h.id] = { ...h, decision: 'accepted' };
      return { hunks };
    });
    void safeCall('hunk_confirm_symbol', { stepId, symbol });
  },
  acceptRoutine(stepId) {
    const pending = Object.values(get().hunks).filter((h) => h.stepId === stepId && h.decision === 'pending');
    const symbols = [...new Set(pending.filter((h) => h.tier === 'routine').map((h) => h.symbol))];
    if (!symbols.length) return;
    set((s) => {
      const hunks = { ...s.hunks };
      for (const h of pending) if (h.tier === 'routine') hunks[h.id] = { ...h, decision: 'accepted' };
      return { hunks };
    });
    const risky = pending.some((h) => h.tier !== 'routine');
    void Promise.all(symbols.map((symbol) => safeCall('hunk_confirm_symbol', { stepId, symbol }))).then((rs) => {
      const failed = isDemo ? [] : symbols.filter((_, i) => rs[i] === undefined);
      if (failed.length) {
        // The core did not take these: show them as open again so ⇧↵ can retry.
        set((s) => {
          const hunks = { ...s.hunks };
          for (const h of pending) if (h.tier === 'routine' && failed.includes(h.symbol) && hunks[h.id]?.decision === 'accepted') hunks[h.id] = { ...hunks[h.id], decision: 'pending' };
          return { hunks };
        });
        return;
      }
      // Apply only once the core has every confirm, and only if nothing else is open.
      if (risky) return;
      const left = Object.values(get().hunks).some((h) => h.stepId === stepId && h.decision === 'pending');
      if (!left) get().applyStep(stepId);
    });
  },
}));

function titleFrom(t: string) {
  const s = t.replace(/\s+/g, ' ').slice(0, 48);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function eventThread(ev: ServerEvent): string | undefined {
  if ('threadId' in ev) return ev.threadId;
  if (ev.type === 'thread.updated') return ev.thread.id;
  if (ev.type === 'plan.proposed' || ev.type === 'plan.updated') return ev.plan.threadId;
  if (ev.type === 'questions.asked') return ev.set.threadId;
  if (ev.type === 'command.requested' || ev.type === 'command.updated') return ev.run.threadId;
  return undefined;
}

// When the agent hands over (plan, step, hints, idle), nothing it was doing is still running.
/** How veeria looks for a thread opened in a given state. */
const MOOD_OF: Record<ThreadStatus, { mood: LumiMood; line: string }> = {
  idle: { mood: 'sleep', line: 'resting' },
  working: { mood: 'awake', line: 'working' },
  'awaiting-you': { mood: 'look', line: 'your turn' },
  done: { mood: 'happy', line: 'done' },
};

/** Thread state that a new or loaded thread starts from. */
const FRESH_THREAD = { tour: null, feed: [] as FeedItem[], plan: null, graph: null, hunks: {}, stepBefore: {}, currentStepId: null, focusedHunk: null, cardCmd: null, asks: {}, coach: null, attachments: [] };

/** Everything that belongs to one open project, as it is before anything is opened in it. */
function freshProject(mode: ThreadMode): Partial<State> {
  return {
    ...FRESH_THREAD,
    files: {}, saved: {}, conflicts: {}, binary: {},
    attachments: [], sendEditorContext: true, draft: '', sendAsk: null, leaveAsk: null,
    tree: [], dirs: [], ignored: new Set<string>(), treeTruncated: false,
    tabs: [], active: null, preview: null, pinned: [], closed: [],
    groups: [{ tabs: [], active: null, preview: null, pinned: [] }], focus: 0,
    revealLine: null, quizzing: null,
    threadId: null, threadOrigin: 'new',
    thread: { title: 'New thread', status: 'idle', mood: 'sleep', line: 'resting', mode },
  };
}

let fsPending: string[] = [];
let fsTimer: ReturnType<typeof setTimeout> | undefined;
/** The last background OpenCode start failure per project (agent.unavailable). */
const agentDown: Record<string, string> = {};

/** Bumped by every thread switch (new thread, opened thread, opened project). A switch whose
 *  core call finishes after a later one started is dropped, so the last click wins. */
let threadSeq = 0;

/** True while a saved thread is replayed, so replayed events skip side effects such as opening tabs. */
let replaying = false;
export const isReplaying = () => replaying;

/** Context blocks ride below a sent message; the feed shows only what was typed. */
function stripContext(t: string): string {
  const i = t.search(/\n\n[^\n]+:\n```/);
  return i > 0 ? t.slice(0, i) : t;
}

function settleTools(feed: FeedItem[]): FeedItem[] {
  return feed.map((f) => (f.kind === 'tools' && f.items.some((t) => t.state === 'run') ? { ...f, items: f.items.map((t) => (t.state === 'run' ? { ...t, state: 'done' as const } : t)) } : f));
}

/** Events about a step name no thread. One from a plan that isn't on screen belongs to a
 *  thread working in the background: opening that thread shows it. */
function stepElsewhere(ev: ServerEvent, s: State): boolean {
  switch (ev.type) {
    case 'step.proposed': return ev.step.planId !== s.plan?.id;
    case 'step.applied':
    case 'coach.hints':
    case 'coach.cases': return !s.plan?.steps.some((x) => x.id === ev.stepId);
    case 'coach.feedback': return !s.plan?.steps.some((x) => x.id === ev.feedback.stepId);
    case 'check.result': return !s.plan?.steps.some((x) => x.id === ev.result.stepId);
    case 'hunk.updated': return !(ev.hunk.id in s.hunks);
    case 'hunk.answered': return !(ev.hunkId in s.hunks);
    default: return false;
  }
}

function reduce(ev: ServerEvent) {
  const s0 = useStore.getState();
  const tid = eventThread(ev);
  if (s0.core && tid && s0.threadId && tid !== s0.threadId) return;
  if (!replaying && stepElsewhere(ev, s0)) return;
  if (ev.type === 'plan.proposed' || ev.type === 'step.proposed' || ev.type === 'coach.hints' || (ev.type === 'agent.status' && ev.status !== 'working')) {
    useStore.setState({ feed: settleTools(s0.feed) });
  }
  const s = useStore.getState();
  const set = useStore.setState;
  switch (ev.type) {
    case 'command.requested':
    case 'command.updated': {
      const run = ev.run;
      const i = s.feed.findIndex((f) => f.kind === 'command' && f.run.id === run.id);
      if (i < 0) set({ feed: [...s.feed, { kind: 'command', id: nid('cmd'), run, out: '' }], agentOpen: true });
      else set({ feed: s.feed.map((f, j) => (j === i && f.kind === 'command' ? { ...f, run } : f)) });
      break;
    }
    case 'command.output': {
      // Live output only; the core keeps the last 16 KB as outputTail when the command ends.
      set({ feed: s.feed.map((f) => (f.kind === 'command' && f.run.id === ev.runId ? { ...f, out: (f.out + ev.chunk).slice(-64 * 1024) } : f)) });
      break;
    }
    case 'agent.status':
      set({ thread: { ...s.thread, status: ev.status, mood: ev.mood, line: ev.line } });
      break;
    case 'agent.delta': {
      if (ev.messageId.startsWith('ask:')) {
        const id = ev.messageId.slice(4);
        const a = s.asks[id];
        if (a) set({ asks: { ...s.asks, [id]: { ...a, answer: ev.text, done: !!ev.done } } });
        break;
      }
      // text is an increment. An empty messageId with done closes every open message.
      if (!ev.messageId) {
        if (ev.done) set({ feed: s.feed.map((f) => (f.kind === 'agent' && !f.done ? { ...f, done: true } : f)) });
        break;
      }
      const i = s.feed.findIndex((f) => f.id === ev.messageId);
      if (i >= 0) {
        const feed = [...s.feed];
        const prev = feed[i] as Extract<FeedItem, { kind: 'agent' }>;
        feed[i] = { ...prev, text: prev.text + ev.text, done: !!ev.done };
        set({ feed });
      } else set({ feed: [...s.feed, { kind: 'agent', id: ev.messageId, text: ev.text, done: !!ev.done }] });
      break;
    }
    case 'agent.tool': {
      // A late "run" after veeria handed over (plan or step shown) is already finished.
      const act = ev.activity.state === 'run' && s.thread.status === 'awaiting-you' ? { ...ev.activity, state: 'done' as const } : ev.activity;
      const last = s.feed[s.feed.length - 1];
      if (last?.kind === 'tools') {
        const exists = last.items.some((x) => x.id === act.id);
        const items = exists ? last.items.map((x) => (x.id === act.id ? act : x)) : [...last.items, act];
        set({ feed: [...s.feed.slice(0, -1), { ...last, items }] });
      } else set({ feed: [...s.feed, { kind: 'tools', id: nid('t'), items: [act] }] });
      break;
    }
    case 'clarify.asked':
      set({ feed: [...s.feed, { kind: 'clarify', id: nid('c'), questions: ev.questions }] });
      break;
    case 'plan.proposed':
      set({ plan: ev.plan, graph: ev.graph, feed: [...s.feed, { kind: 'plan', id: nid('p') }] });
      break;
    case 'step.proposed': {
      const hunks = { ...s.hunks };
      ev.hunks.forEach((h) => (hunks[h.id] = h));
      const plan = s.plan && { ...s.plan, status: 'in-progress' as const, steps: s.plan.steps.map((x) => (x.id === ev.step.id ? ev.step : x)) };
      const firstOpen = ev.hunks.find((h) => h.decision === 'pending');
      set({
        hunks,
        plan,
        graph: ev.graph,
        currentStepId: ev.step.id,
        stepBefore: { ...s.stepBefore, [ev.step.id]: ev.before },
        feed: s.feed.some((f) => f.kind === 'step' && f.stepId === ev.step.id) ? s.feed : [...s.feed, { kind: 'step', id: nid('s'), stepId: ev.step.id }],
        focusedHunk: firstOpen?.id ?? null,
        coach: null,
        tree: s.tree.includes(ev.step.file) ? s.tree : [...s.tree, ev.step.file].sort(),
      });
      if (!replaying) useStore.getState().open(ev.step.file);
      // Fast review: a step with nothing but routine changes goes through on its own.
      if (!replaying && ev.step.mode === 'review') {
        const open = ev.hunks.filter((h) => h.decision === 'pending');
        // Agent mode goes further: routine changes go through even when the step also has
        // risky ones, so only the risky ones stop you (they stay listed in the briefing).
        if (open.some((h) => h.tier === 'routine')) {
          void import('./prefs').then(({ usePrefs }) => {
            const agentMode = usePrefs.getState().layout === 'agent';
            const allRoutine = open.every((h) => h.tier === 'routine');
            if (!agentMode && !(allRoutine && usePrefs.getState().fastRoutine)) return;
            const st = useStore.getState();
            if (st.currentStepId !== ev.step.id) return;
            // Agent mode lists these in the briefing panel, so the chat stays quiet about them.
            if (!agentMode) useStore.setState({ feed: [...st.feed, { kind: 'agent', id: nid('a'), text: `Step ${ev.step.order} (${ev.step.file}) had only routine changes, so it went through on its own. Turn this off in Settings, "Apply routine steps on their own".`, done: true }] });
            st.acceptRoutine(ev.step.id);
          });
        }
      }
      break;
    }
    case 'coach.hints': {
      const plan = s.plan && { ...s.plan, status: 'in-progress' as const, steps: s.plan.steps.map((x) => (x.id === ev.stepId ? { ...x, status: 'reviewing' as const, mode: 'coach' as const } : x)) };
      set({
        plan,
        currentStepId: ev.stepId,
        stepBefore: { ...s.stepBefore, [ev.stepId]: ev.before },
        // A replayed thread must not put old text over the file as it is now.
        // The person starts from veeria's scaffold: the file with TODO(veeria) comments where they write.
        // It is not on disk, so the disk baseline stays `before`.
        ...(replaying ? {} : { files: { ...s.files, [ev.file]: ev.scaffold || ev.before }, saved: { ...s.saved, [ev.file]: ev.before } }),
        coach: { stepId: ev.stepId, file: ev.file, hints: [...ev.hints].sort((a, b) => a.line - b.line), task: ev.task, index: 0, ladder: {} },
        feed: s.feed.some((f) => f.kind === 'step' && f.stepId === ev.stepId) ? s.feed : [...s.feed, { kind: 'step', id: nid('s'), stepId: ev.stepId }],
        tree: s.tree.includes(ev.file) ? s.tree : [...s.tree, ev.file].sort(),
      });
      if (!replaying) useStore.getState().open(ev.file);
      break;
    }
    case 'coach.feedback':
      if (s.coach?.stepId === ev.feedback.stepId) set({ coach: { ...s.coach, feedback: ev.feedback, checking: false } });
      break;
    case 'coach.cases':
      if (s.coach?.stepId === ev.stepId) set({ coach: { ...s.coach, task: { ...s.coach.task, cases: ev.cases }, casesDone: true } });
      break;
    case 'hunk.answered':
      set({ asks: { ...s.asks, [ev.hunkId]: { question: ev.question, answer: ev.answer, done: true } } });
      break;
    case 'agent.error':
      set({ feed: [...s.feed, { kind: 'agent', id: nid('err'), text: ev.message, done: true }] });
      break;
    case 'thread.updated':
      // The core keeps "New thread" until it names the thread; the title made from the first message stays until then.
      set({ thread: { ...s.thread, title: ev.thread.title === 'New thread' ? s.thread.title : ev.thread.title, mode: ev.thread.mode, status: ev.thread.status } });
      break;
    case 'plan.updated':
      set({ plan: ev.plan });
      break;
    case 'questions.asked':
      set({ feed: [...s.feed.filter((f) => !(f.kind === 'questions' && f.set.id === ev.set.id)), { kind: 'questions', id: nid('q'), set: ev.set }] });
      break;
    case 'questions.graded':
      set({
        feed: s.feed.map((f) => (f.kind === 'questions' && f.set.id === ev.setId
          ? { ...f, grading: false, feedback: [...(f.feedback ?? []).filter((x) => !ev.feedback.some((y) => y.questionId === x.questionId)), ...ev.feedback], cleared: ev.cleared }
          : f)),
      });
      break;
    case 'hunk.updated':
      set({ hunks: { ...s.hunks, [ev.hunk.id]: ev.hunk } });
      break;
    case 'step.applied': {
      const plan = s.plan && {
        ...s.plan,
        steps: s.plan.steps.map((x) => (x.id === ev.stepId ? { ...x, status: 'applied' as const } : x)),
      };
      const step = s.plan?.steps.find((x) => x.id === ev.stepId);
      set({
        plan,
        files: step && !replaying ? { ...s.files, [step.file]: ev.after } : s.files,
        saved: step && !replaying ? { ...s.saved, [step.file]: ev.after } : s.saved,
        currentStepId: s.currentStepId === ev.stepId ? null : s.currentStepId,
        focusedHunk: null,
        coach: s.coach?.stepId === ev.stepId ? null : s.coach,
      });
      break;
    }
    case 'check.result':
      set({ feed: [...s.feed, { kind: 'check', id: nid('k'), result: ev.result }] });
      break;
    case 'fs.changed': {
      if (s.project?.id !== ev.projectId) break;
      // Changes made outside veeria (terminal, git, another editor): open files reload or ask, the tree refreshes.
      fsPending.push(...ev.paths);
      clearTimeout(fsTimer);
      fsTimer = setTimeout(() => {
        const paths = [...new Set(fsPending.splice(0))];
        const st = useStore.getState();
        const known = new Set([...st.tree, ...st.dirs]);
        // A path that is new, or gone from disk, changes the tree; plain edits do not.
        if (paths.some((p) => !known.has(p)) || paths.some((p) => known.has(p) && !(p in st.saved) && st.tree.includes(p))) void st.loadTree();
        void st.checkDisk(paths.filter((p) => p in st.saved));
      }, 120);
      break;
    }
    case 'walkthrough.updated': {
      const w = ev.walkthrough;
      set({
        tour: s.tour && s.tour.walk.id === w.id ? { ...s.tour, walk: w } : s.tour,
        feed: s.feed.map((f) => (f.kind === 'tour' && f.walk.id === w.id ? { ...f, walk: w } : f)),
      });
      if (!s.core && s.project) saveWalk(s.project.rootPath, w);
      if (w.notesReady) window.dispatchEvent(new Event('veeria:walks-changed'));
      break;
    }
    case 'usage.updated':
      if (!replaying) set({ usage: ev.usage });
      break;
    case 'provider.limited':
      break;
    case 'agent.unavailable':
      // Can arrive before project_open has returned; openProject picks it up then.
      if (s.project?.id === ev.projectId) set({ agentError: ev.message });
      else agentDown[ev.projectId] = ev.message;
      break;
  }
}

onEvent(reduce);

// Keep groups[focus] in step with the focused group's tabs, and close a group once its last tab closes.
useStore.subscribe((s) => {
  const g = s.groups[s.focus];
  if (!g) return;
  if (s.groups.length > 1 && s.tabs.length === 0) {
    const groups = s.groups.filter((_, i) => i !== s.focus);
    const focus = Math.max(0, s.focus - 1);
    const n = groups[focus];
    useStore.setState({ groups, focus, tabs: n.tabs, active: n.active, preview: n.preview, pinned: n.pinned });
    return;
  }
  const empty = s.groups.findIndex((x, i) => i !== s.focus && !x.tabs.length);
  if (s.groups.length > 1 && empty >= 0) {
    useStore.setState({ groups: s.groups.filter((_, i) => i !== empty), focus: empty < s.focus ? s.focus - 1 : s.focus });
    return;
  }
  if (g.tabs === s.tabs && g.active === s.active && g.preview === s.preview && g.pinned === s.pinned) return;
  const groups = s.groups.slice();
  groups[s.focus] = { tabs: s.tabs, active: s.active, preview: s.preview, pinned: s.pinned };
  useStore.setState({ groups });
});
(window as unknown as { __store: typeof useStore }).__store = useStore;

/** Hunks of a step, in file order. */
export function stepHunks(hunks: Record<string, Hunk>, stepId: string) {
  return Object.values(hunks)
    .filter((h) => h.stepId === stepId)
    .sort((a, b) => a.range.start - b.range.start || a.id.localeCompare(b.id));
}

/** Review units: risky hunks one by one, routine hunks grouped per symbol, mechanical hidden. */
export interface ReviewUnit {
  id: string;
  tier: 'routine' | 'risky';
  symbol: string;
  hunkIds: string[];
}
export function reviewUnits(hs: Hunk[]): ReviewUnit[] {
  const units: ReviewUnit[] = [];
  for (const h of hs) {
    if (h.tier === 'mechanical') continue;
    if (h.tier === 'risky') units.push({ id: h.id, tier: 'risky', symbol: h.symbol, hunkIds: [h.id] });
    else {
      const u = units.find((x) => x.tier === 'routine' && x.symbol === h.symbol);
      if (u) u.hunkIds.push(h.id);
      else units.push({ id: h.id, tier: 'routine', symbol: h.symbol, hunkIds: [h.id] });
    }
  }
  return units;
}
