import { create } from 'zustand';

/** A note on one line of the task's changes, kept until it is sent. */
export interface ReviewComment {
  id: string;
  path: string;
  /** The line is in the file as it is now, or (for a removed line) as it was before the task. */
  side: 'now' | 'before';
  line: number;
  /** The line's text when the comment was written, to find it again after the file changes. */
  code: string;
  body: string;
  /** What is in the comment's open box, kept so that nothing typed is lost when the view closes. */
  draft?: string;
}

export const textOf = (c: ReviewComment) => (c.draft ?? c.body).trim();

interface Draft {
  comments: ReviewComment[];
  /** Files marked as viewed, with a fingerprint of what was viewed. */
  viewed: Record<string, string>;
}

interface ReviewState {
  threads: Record<string, Draft>;
  save(threadId: string, c: ReviewComment): void;
  remove(threadId: string, id: string): void;
  /** Forgets the comments; what was viewed stays viewed. */
  clear(threadId: string): void;
  setViewed(threadId: string, path: string, mark: string | null): void;
}

const KEY = 'veeria.review';
const NONE: Draft = { comments: [], viewed: {} };

function saved(): Record<string, Draft> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Draft>; } catch { return {}; }
}

export const useReview = create<ReviewState>((set, get) => {
  const put = (threadId: string, d: Draft) => {
    const { [threadId]: _, ...rest } = get().threads;
    const threads = d.comments.length || Object.keys(d.viewed).length ? { ...rest, [threadId]: d } : rest;
    set({ threads });
    try { localStorage.setItem(KEY, JSON.stringify(threads)); } catch { /* full: the comments still work until veeria closes */ }
  };
  const of = (t: string) => get().threads[t] ?? NONE;
  return {
    threads: saved(),
    save(t, c) {
      const d = of(t);
      const known = d.comments.some((x) => x.id === c.id);
      put(t, { ...d, comments: known ? d.comments.map((x) => (x.id === c.id ? c : x)) : [...d.comments, c] });
    },
    remove(t, id) { const d = of(t); put(t, { ...d, comments: d.comments.filter((x) => x.id !== id) }); },
    clear(t) { put(t, { ...of(t), comments: [] }); },
    setViewed(t, path, mark) {
      const d = of(t);
      const { [path]: _, ...viewed } = d.viewed;
      put(t, { ...d, viewed: mark == null ? viewed : { ...viewed, [path]: mark } });
    },
  };
});

export const draftOf = (threadId: string | null) => (s: ReviewState) => (threadId ? s.threads[threadId] : undefined) ?? NONE;

/** Where a comment's line is now: the same line, else the nearest one with the same text, else null. */
export function findLine(c: Pick<ReviewComment, 'line' | 'code'>, lines: string[]): number | null {
  if (lines[c.line - 1] === c.code) return c.line;
  if (!c.code.trim()) return null;
  let best: number | null = null;
  lines.forEach((l, i) => { if (l === c.code && (best == null || Math.abs(i + 1 - c.line) < Math.abs(best - c.line))) best = i + 1; });
  return best;
}

/** The comments as one message: each names its file and line and quotes the code it is about. */
export function reviewMessage(comments: ReviewComment[], note: string, lineNow: (c: ReviewComment) => number | null): string {
  const byFile = comments.filter(textOf).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  const items = byFile.map((c, i) => {
    const now = lineNow(c);
    const where = c.side === 'before' ? 'a line you removed' : now == null ? `near line ${c.line}, which has changed since` : `line ${now}`;
    const code = c.code.trim() ? `\n   > ${c.code.trim()}` : '';
    return `${i + 1}. ${c.path}, ${where}${code}\n${textOf(c).split('\n').map((l) => `   ${l}`).join('\n')}`;
  });
  const head = items.length ? `I reviewed the changes of this task and left ${items.length === 1 ? 'a comment' : `${items.length} comments`}. Please address ${items.length === 1 ? 'it' : 'each one'}, or say why not.` : '';
  return [head, note.trim(), ...items].filter(Boolean).join('\n\n');
}

// A deleted chat takes its unsent comments with it.
export const forgetReview = (threadId: string) => {
  const { [threadId]: gone, ...threads } = useReview.getState().threads;
  if (!gone) return;
  useReview.setState({ threads });
  try { localStorage.setItem(KEY, JSON.stringify(threads)); } catch { /* storage full */ }
};

