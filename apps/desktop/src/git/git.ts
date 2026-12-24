import { create } from 'zustand';
import { isDemo } from '../core/bridge';
import { useStore } from '../state/store';
import { TASKLY_FILES } from '../demo/taskly';
import type { PrInfo, PrLookup, OpenPr } from './pullRequest';

export type GitFile = { path: string; index: string; worktree: string; from?: string };
export type GitStatus = { branch: string; upstream: string | null; ahead: number; behind: number; remotes: string[]; files: GitFile[] };
export type SyncOp = 'fetch' | 'pull' | 'push';
export type GitBranch = { name: string; current: boolean };
export type GitCommit = { hash: string; subject: string; author: string; at: number };

async function inv<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, { cwd: useStore.getState().project?.rootPath ?? '.', ...args });
}

// Browser preview: a pretend repository built from the demo's unsaved and applied files.
const demoCommits: GitCommit[] = [
  { hash: 'a1c9e02', subject: 'Task list paging', author: 'you', at: Date.now() / 1000 - 3600 * 5 },
  { hash: '77f3b1d', subject: 'Sessions in Postgres', author: 'you', at: Date.now() / 1000 - 86400 * 2 },
];
let demoStaged = new Set<string>();
const demoBranches = ['main', 'login-page'];
let demoBranch = 'main';
const demoPublished = new Set(['main']);
const demoAhead: Record<string, number> = {};
/** What each branch adds to origin/main, and the pull requests opened from them. */
const demoAdds: Record<string, { commits: { subject: string; body: string }[]; files: string[] }> = {};
const demoPrs: Record<string, OpenPr> = {};
/** The committed text of each file, kept apart from `saved` (disk): the demo project as shipped,
 *  moved on by each commit. Null: not in the last commit (a file a step created). */
const demoHead: Record<string, string | null> = {};
function demoBaseline() {
  for (const p of Object.keys(useStore.getState().saved)) if (!(p in demoHead)) demoHead[p] = TASKLY_FILES[p] ?? null;
}
function demoStatus(): GitStatus {
  demoBaseline();
  const s = useStore.getState();
  const changed = Object.keys(s.files).filter((p) => s.saved[p] != null && s.files[p] !== demoHead[p]);
  const upstream = demoPublished.has(demoBranch) ? `origin/${demoBranch}` : null;
  return {
    branch: demoBranch, upstream, ahead: upstream ? demoAhead[demoBranch] ?? 0 : 0, behind: 0, remotes: ['origin'],
    files: changed.map((p) => (demoStaged.has(p) ? { path: p, index: 'M', worktree: ' ' } : { path: p, index: ' ', worktree: 'M' })),
  };
}

export const git = {
  status: () => (isDemo ? Promise.resolve(demoStatus()) : inv<GitStatus>('git_status', {})),
  headText: (path: string) => (isDemo ? (demoBaseline(), Promise.resolve(demoHead[path] ?? '')) : inv<string>('git_head_text', { path })),
  stage: (paths: string[]) => (isDemo ? (paths.forEach((p) => demoStaged.add(p)), Promise.resolve()) : inv<void>('git_stage', { paths })),
  unstage: (paths: string[]) => (isDemo ? (paths.forEach((p) => demoStaged.delete(p)), Promise.resolve()) : inv<void>('git_unstage', { paths })),
  commit: (message: string, all: boolean) => {
    if (!isDemo) return inv<string>('git_commit', { message, all });
    demoCommits.unshift({ hash: Math.random().toString(16).slice(2, 9), subject: message.split('\n')[0], author: 'you', at: Date.now() / 1000 });
    const s = useStore.getState();
    const paths = all ? demoStatus().files.map((f) => f.path) : [...demoStaged];
    const [subject, ...rest] = message.split('\n');
    const adds = (demoAdds[demoBranch] ??= { commits: [], files: [] });
    adds.commits.push({ subject, body: rest.join('\n').trim() });
    adds.files.push(...paths);
    for (const p of paths) demoHead[p] = s.files[p] ?? s.saved[p] ?? null;
    demoStaged = new Set();
    demoAhead[demoBranch] = (demoAhead[demoBranch] ?? 0) + 1;
    return Promise.resolve(demoCommits[0].hash);
  },
  branches: () => (isDemo ? Promise.resolve(demoBranches.map((name) => ({ name, current: name === demoBranch }))) : inv<GitBranch[]>('git_branches', {})),
  checkout: (name: string, create: boolean) => {
    if (!isDemo) return inv<void>('git_checkout', { name, create });
    if (create) { demoBranches.push(name); demoAdds[name] = structuredClone(demoAdds[demoBranch] ?? { commits: [], files: [] }); }
    demoBranch = name;
    return Promise.resolve();
  },
  /** Throws away unstaged changes to these files (untracked files are deleted). */
  discard: (paths: string[]) => {
    if (!isDemo) return inv<void>('git_discard', { paths });
    demoBaseline();
    const s = useStore.getState();
    const made = paths.filter((p) => demoHead[p] == null);
    for (const p of paths) { const head = demoHead[p]; if (head != null) s.setDisk(p, head); }
    if (made.length) { s.forgetPaths(made); for (const p of made) delete demoHead[p]; }
    return Promise.resolve();
  },
  sync: (op: SyncOp) => {
    if (!isDemo) return inv<string>('git_sync', { op });
    if (op === 'push') { demoPublished.add(demoBranch); demoAhead[demoBranch] = 0; if (demoBranch === 'main') delete demoAdds.main; }
    return new Promise<string>((r) => setTimeout(() => r(''), 400));
  },
  /** What a pull request from this branch would hold; null when the remote isn't on a known host. */
  prInfo: (base?: string): Promise<PrInfo | null> => {
    if (!isDemo) return inv<PrInfo | null>('pr_info', { base });
    const adds = demoAdds[demoBranch] ?? { commits: [], files: [] };
    return Promise.resolve({ host: 'github', domain: 'github.com', baseRepo: 'you/taskly', headRepo: 'you/taskly', branch: demoBranch, base: base ?? 'main', ...structuredClone(adds), template: null });
  },
  /** The pull request already open from this branch, asked of the host. */
  prFind: (): Promise<PrLookup> => (isDemo ? Promise.resolve({ gh: 'ready', pr: demoPrs[demoBranch] ?? null }) : inv<PrLookup>('pr_find', {})),
  /** Opens a pull request from the current, pushed branch; returns its address. */
  prCreate: (pr: { base: string; title: string; body: string; draft: boolean }): Promise<string> => {
    if (!isDemo) return inv<string>('pr_create', pr);
    const number = 12 + Object.keys(demoPrs).length;
    const url = `https://github.com/you/taskly/pull/${number}`;
    demoPrs[demoBranch] = { number, title: pr.title, url, draft: pr.draft, review: '', checks: { passed: 0, failed: 0, pending: 2 } };
    return Promise.resolve(url);
  },
  log: (limit = 30) => (isDemo ? Promise.resolve(demoCommits.slice(0, limit)) : inv<GitCommit[]>('git_log', { limit })),
};

type GitState = {
  /** A commit message waiting in the commit box (from "Commit these steps"). */
  draft: string | null;
  status: GitStatus | null;
  log: GitCommit[];
  error: string | null;
  busy: boolean;
  refresh(): Promise<void>;
};

export const useGit = create<GitState>((set) => ({
  draft: null,
  status: null,
  log: [],
  error: null,
  busy: false,
  async refresh() {
    if (!useStore.getState().project) return;
    try {
      const [status, log] = await Promise.all([git.status(), git.log(30)]);
      set({ status, log, error: null });
    } catch (e) {
      set({ error: String(e) });
    }
  },
}));

/** Whether a status letter pair counts as staged. */
/** A commit message for a finished plan: its goal, then one line per applied step. */
export function planMessage(plan: { goal: string; steps: { file: string; intent: string; status: string }[] }) {
  const goal = plan.goal.replace(/\.$/, '');
  const subject = goal.length > 68 ? goal.slice(0, 67).trimEnd() + '…' : goal;
  const body = plan.steps.filter((s) => s.status === 'applied').map((s) => `- ${s.file}: ${s.intent.replace(/\.$/, '')}`).join('\n');
  return body ? `${subject}\n\n${body}\n\nReviewed step by step in veeria.` : subject;
}

export function commitPlanSteps(plan: Parameters<typeof planMessage>[0]) {
  useGit.setState({ draft: planMessage(plan) });
  useStore.getState().setPanel('changes');
}

export const isStaged = (f: GitFile) => f.index !== ' ' && f.index !== '?';
export const isUnstaged = (f: GitFile) => f.worktree !== ' ' || f.index === '?';
export function label(f: GitFile, staged: boolean) {
  const c = staged ? f.index : f.index === '?' ? 'U' : f.worktree;
  return { M: 'M', A: 'A', D: 'D', R: 'R', C: 'C', U: 'U', '?': 'U' }[c] ?? c;
}

// Keep status fresh: after project open, saves, applied steps, and when the window regains focus.
let wired = false;
export function wireGitRefresh() {
  if (wired) return;
  wired = true;
  let t: ReturnType<typeof setTimeout> | null = null;
  const soon = () => { if (t) clearTimeout(t); t = setTimeout(() => void useGit.getState().refresh(), 250); };
  useStore.subscribe((s, prev) => {
    if (s.project !== prev.project || s.saved !== prev.saved || s.tree !== prev.tree || s.plan !== prev.plan) soon();
  });
  window.addEventListener('focus', soon);
  setInterval(() => { if (document.hasFocus()) void useGit.getState().refresh(); }, 5000);
  soon();
}
