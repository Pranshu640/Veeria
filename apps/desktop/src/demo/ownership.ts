import { create } from 'zustand';
import type { CatchUpItem, CodeStory, StoryChange, FileOwnership as CoreFileOwnership, Hunk, KnownCode, LearnMark, OwnLevel, ProjectOwnership } from '@veeria/contracts';
import { useStore } from '../state/store';
import { TASKLY_FILES } from './taskly';

/**
 * The browser demo's stand-in for the core's ownership scoring (VEE-028 T1): what you did in
 * the demo (reviewed hunks, Coach steps, answered questions), kept per project in localStorage
 * and answered to ownership_get in the core's shape. The real app scores from veeria.db.
 */
type Level = 'understood' | 'wrote' | 'reviewed' | 'skimmed';

interface FileOwnership {
  wrote: number;
  reviewed: number;
  skimmed: number;
  answered: number;
  /** Per function: the strongest level seen. */
  symbols: Record<string, Level>;
  at: number;
}

const RANK: Record<Level, number> = { understood: 3, wrote: 3, reviewed: 2, skimmed: 1 };

const useOwnership = create<{ root: string | null; files: Record<string, FileOwnership> }>(() => ({ root: null, files: {} }));

const key = (root: string) => `veeria.own:${root}`;

function load(root: string) {
  try {
    useOwnership.setState({ root, files: JSON.parse(localStorage.getItem(key(root)) ?? '{}') });
  } catch {
    useOwnership.setState({ root, files: {} });
  }
}

function bump(file: string, level: Level | 'answered', symbol?: string) {
  const { root, files } = useOwnership.getState();
  if (!root) return;
  const f: FileOwnership = files[file] ?? { wrote: 0, reviewed: 0, skimmed: 0, answered: 0, symbols: {}, at: 0 };
  const next = { ...f, symbols: { ...f.symbols }, at: Date.now() };
  if (level !== 'understood') next[level] += 1;
  if (symbol && level !== 'answered' && (!f.symbols[symbol] || RANK[level] > RANK[f.symbols[symbol]])) next.symbols[symbol] = level;
  const all = { ...files, [file]: next };
  useOwnership.setState({ files: all });
  localStorage.setItem(key(root), JSON.stringify(all));
}

/** 0 to 100: writing counts most, then reviewing, then skimming; answered questions add a little. */
function score(f: FileOwnership): number {
  const syms = Object.values(f.symbols);
  const base = syms.length ? syms.reduce((a, l) => a + RANK[l], 0) / (syms.length * 3) : Math.min(1, (f.wrote * 3 + f.reviewed * 2 + f.skimmed) / 6);
  return Math.round(Math.min(1, base + Math.min(0.2, f.answered * 0.1)) * 100);
}

function levelOf(f: FileOwnership): OwnLevel {
  if (Object.values(f.symbols).includes('understood')) return 'understood';
  if (f.wrote) return 'wrote';
  if (f.reviewed) return 'reviewed';
  if (f.skimmed) return 'skimmed';
  return 'unseen';
}

export const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|py)$/;

/** ownership_get, as the demo answers it. */
export function demoOwnership(projectId: string): ProjectOwnership {
  const tree = useStore.getState().tree;
  const codeFiles = tree.filter((p) => CODE_FILE.test(p) && !p.includes('node_modules/')).length;
  const files: CoreFileOwnership[] = Object.entries(useOwnership.getState().files)
    .filter(([p]) => tree.includes(p))
    .map(([file, f]) => ({
      file, wrote: f.wrote, reviewed: f.reviewed, skimmed: f.skimmed, answered: f.answered,
      symbols: Object.entries(f.symbols).map(([symbol, level]) => ({ symbol, level })),
      score: score(f), level: levelOf(f), at: f.at,
    }));
  const total = files.reduce((a, f) => a + f.score, 0);
  return { projectId, score: codeFiles ? Math.round(total / codeFiles) : 0, codeFiles, files, catchUp: catchUp() };
}

/** Changes that landed without being opened, by function, with the hunk that made them. */
const unread = new Map<string, { file: string; planId: string; hunk: Hunk; at: number }>();

/** The core works this out from the call graph; the demo finds the function in the text. */
function find(text: string, symbol: string) {
  const lines = text.split('\n');
  const at = lines.findIndex((l) => l.includes(symbol) && /function|class|const/.test(l));
  if (at < 0) return null;
  const len = Math.max(0, lines.slice(at).findIndex((l) => /^}/.test(l)));
  return { start: at + 1, end: at + 1 + len, signature: lines[at].trim(), text: lines.slice(at, at + len + 1).join('\n') };
}

/** You know the demo project as it ships, so that is what a changed function is shown against. */
export function demoSince(file: string, symbol: string): KnownCode | null {
  const was = find(TASKLY_FILES[file] ?? '', symbol);
  const is = find(useStore.getState().files[file] ?? '', symbol);
  if (!was || !is || was.text === is.text) return null;
  return { known: was.text, now: is.text, start: is.start, at: Date.now() - 864e5, commit: '' };
}

/** learn_story: the demo's own steps, and one commit from before them. */
export function demoStory(file: string, line: number): CodeStory {
  const s = useStore.getState();
  const text = s.files[file] ?? TASKLY_FILES[file] ?? '';
  const names = [...text.matchAll(/(?:function|class)\s+(\w+)/g)].map((m) => m[1]);
  const symbol = names.find((n) => { const f = find(text, n); return f && f.start <= line && line <= f.end; });
  const f = symbol && find(text, symbol);
  if (!symbol || !f) throw new Error(`There is no function at line ${line} of ${file}.`);
  const changes: StoryChange[] = Object.values(s.hunks)
    .filter((h) => h.symbol === symbol && (h.decision === 'accepted' || h.decision === 'edited') && s.plan?.steps.some((x) => x.id === h.stepId && x.file === file))
    .map((h) => ({ at: Date.now(), title: s.plan!.steps.find((x) => x.id === h.stepId)!.intent, why: h.reason, who: '', commit: '', task: s.plan!.goal, threadId: s.threadId ?? undefined }));
  if (find(TASKLY_FILES[file] ?? '', symbol)) {
    changes.push({ at: Date.now() - 20 * 864e5, title: 'Start with sign-up and tasks', why: 'Enough to try the app with one user.', who: 'Dana Reyes', commit: '4e1c9a2' });
  }
  return { file, symbol, lines: { start: f.start, end: f.end }, changes, more: false };
}

function catchUp(): CatchUpItem[] {
  const s = useStore.getState();
  return [...unread.values()].flatMap(({ file, planId, hunk, at }) => {
    const f = find(s.files[file] ?? '', hunk.symbol);
    if (!f) return [];
    return [{
      id: `${file}::${hunk.symbol}`, file, symbol: hunk.symbol, lines: { start: f.start, end: f.end },
      signature: f.signature, reason: demoSince(file, hunk.symbol) ? 'changed' as const : 'unread' as const, tier: hunk.tier, callers: DEMO_CALLERS[hunk.symbol] ?? 0, why: hunk.reason, planId, at,
    }];
  }).sort((a, b) => b.callers - a.callers);
}
const DEMO_CALLERS: Record<string, number> = { normalizeEmail: 2, LoginError: 2, postLogin: 1 };

/** learn_start: what the core would suggest reading first here, minus what you have met. */
const START = [['src/middleware/session.ts', 'createSession'], ['src/models/user.ts', 'createUser']];
const met = new Set<string>();

export function demoStart(): CatchUpItem[] {
  const own = useOwnership.getState().files;
  return START.flatMap(([file, symbol]) => {
    const id = `${file}::${symbol}`;
    const f = find(useStore.getState().files[file] ?? TASKLY_FILES[file] ?? '', symbol);
    if (!f || met.has(id) || own[file]?.symbols[symbol]) return [];
    return [{ id, file, symbol, lines: { start: f.start, end: f.end }, signature: f.signature, reason: 'central' as const, callers: 1, why: '', at: 0 }];
  });
}

export function demoMark(file: string, symbol: string, mark: LearnMark) {
  unread.delete(`${file}::${symbol}`);
  met.add(`${file}::${symbol}`);
  if (mark === 'later') return;
  bump(file, mark === 'read' ? 'reviewed' : mark === 'missed' ? 'skimmed' : 'understood', symbol);
}

export function wireDemoOwnership() {
  let prev = useStore.getState();
  if (prev.project) load(prev.project.rootPath);
  useStore.subscribe((s) => {
    if (s.core) { prev = s; return; }
    if (s.project?.rootPath !== prev.project?.rootPath && s.project) load(s.project.rootPath);
    const stepFile = (id: string) => s.plan?.steps.find((x) => x.id === id);
    if (s.hunks !== prev.hunks) {
      for (const h of Object.values(s.hunks)) {
        const was = prev.hunks[h.id];
        if (h.decision === 'pending' || (was && was.decision === h.decision)) continue;
        const st = stepFile(h.stepId);
        if (!st) continue;
        const opened = !h.auto && (!!h.viewedAt || h.tier === 'risky' || h.decision !== 'accepted');
        bump(st.file, opened ? 'reviewed' : 'skimmed', h.symbol);
        if (!opened && h.tier !== 'mechanical') unread.set(`${st.file}::${h.symbol}`, { file: st.file, planId: s.plan!.id, hunk: h, at: Date.now() });
      }
    }
    if (s.plan !== prev.plan && s.plan) {
      for (const st of s.plan.steps) {
        const was = prev.plan?.steps.find((x) => x.id === st.id);
        if (st.status === 'applied' && was && was.status !== 'applied' && st.mode === 'coach') {
          for (const sym of st.plannedSymbols ?? []) bump(st.file, 'wrote', sym);
          if (!(st.plannedSymbols ?? []).length) bump(st.file, 'wrote');
        }
      }
    }
    if (s.feed !== prev.feed) {
      for (const f of s.feed) {
        if (f.kind !== 'questions' || !f.cleared) continue;
        const was = prev.feed.find((x) => x.kind === 'questions' && x.set.id === f.set.id);
        if (was && was.kind === 'questions' && was.cleared) continue;
        for (const q of f.set.questions) if (q.file) bump(q.file, 'answered');
      }
    }
    prev = s;
  });
}
