import { create } from 'zustand';
import { useStore } from '../state/store';

/**
 * How well you know each file, from what you did in veeria: reviewed hunks, code you wrote in
 * Coach mode, questions you answered. Kept per project in localStorage until the core scores it
 * from veeria.db (VEE-028 T1).
 */
export type Level = 'wrote' | 'reviewed' | 'skimmed';

export interface FileOwnership {
  wrote: number;
  reviewed: number;
  skimmed: number;
  answered: number;
  /** Per function: the strongest level seen. */
  symbols: Record<string, Level>;
  at: number;
}

const RANK: Record<Level, number> = { wrote: 3, reviewed: 2, skimmed: 1 };

export const useOwnership = create<{ root: string | null; files: Record<string, FileOwnership> }>(() => ({ root: null, files: {} }));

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
  next[level] += 1;
  if (symbol && level !== 'answered' && (!f.symbols[symbol] || RANK[level] > RANK[f.symbols[symbol]])) next.symbols[symbol] = level;
  const all = { ...files, [file]: next };
  useOwnership.setState({ files: all });
  localStorage.setItem(key(root), JSON.stringify(all));
}

/** 0 to 100: writing counts most, then reviewing, then skimming; answered questions add a little. */
export function score(f?: FileOwnership): number {
  if (!f) return 0;
  const syms = Object.values(f.symbols);
  const base = syms.length ? syms.reduce((a, l) => a + RANK[l], 0) / (syms.length * 3) : Math.min(1, (f.wrote * 3 + f.reviewed * 2 + f.skimmed) / 6);
  return Math.round(Math.min(1, base + Math.min(0.2, f.answered * 0.1)) * 100);
}

export function levelOf(f?: FileOwnership): Level | 'unseen' {
  if (!f) return 'unseen';
  if (f.wrote) return 'wrote';
  if (f.reviewed) return 'reviewed';
  if (f.skimmed) return 'skimmed';
  return 'unseen';
}

export function wireOwnership() {
  let prev = useStore.getState();
  if (prev.project) load(prev.project.rootPath);
  useStore.subscribe((s) => {
    if (s.project?.rootPath !== prev.project?.rootPath && s.project) load(s.project.rootPath);
    const stepFile = (id: string) => s.plan?.steps.find((x) => x.id === id);
    if (s.hunks !== prev.hunks) {
      for (const h of Object.values(s.hunks)) {
        const was = prev.hunks[h.id];
        if (h.decision === 'pending' || (was && was.decision === h.decision)) continue;
        const st = stepFile(h.stepId);
        if (!st) continue;
        bump(st.file, h.auto ? 'skimmed' : 'reviewed', h.symbol);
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
