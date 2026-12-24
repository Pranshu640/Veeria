import type { CheckpointInfo, RewindPreview } from '@veeria/contracts';
import { call } from '../core/bridge';
import { lineOps } from '../history/lineDiff';

/** One file the task changed: how it was before the task's first step in it, and how it is now. */
export interface TaskFile {
  path: string;
  before?: string;
  now?: string;
  /** What each applied step in this file was for, oldest first. */
  steps: { id: string; intent: string }[];
}

export type Scope = 'thread' | 'plan';

/**
 * What a thread's applied steps changed, or only its latest plan's. The snapshot veeria keeps
 * before each step gives the "before" side, so this works without commits, and stays right
 * after them.
 */
export async function taskChanges(threadId: string, scope: Scope): Promise<{ files: TaskFile[]; plans: number }> {
  const all = ((await call('checkpoints_list', { threadId })) as CheckpointInfo[]).filter((c) => c.status === 'applied');
  const plans = new Map<string, CheckpointInfo[]>();
  for (const c of [...all].sort((a, b) => a.at - b.at)) plans.set(c.planId, [...(plans.get(c.planId) ?? []), c]);
  const picked = scope === 'plan' ? [...plans.values()].slice(-1) : [...plans.values()];
  const files = new Map<string, TaskFile>();
  for (const steps of picked) {
    const first = steps.reduce((a, b) => (b.order < a.order ? b : a));
    const p = (await call('checkpoint_preview', { stepId: first.stepId, undo: false })) as RewindPreview;
    for (const f of p.files) {
      const known = files.get(f.path);
      const why = steps.filter((s) => s.file === f.path).map((s) => ({ id: s.stepId, intent: s.intent }));
      // The earliest plan to touch a file says how it was before the task.
      if (known) known.steps.push(...why);
      else files.set(f.path, { path: f.path, before: f.restored ?? undefined, now: f.current ?? undefined, steps: why });
    }
  }
  return { files: [...files.values()].filter((f) => f.before !== f.now).sort((a, b) => a.path.localeCompare(b.path)), plans: plans.size };
}

export interface Row { kind: ' ' | '+' | '-'; text: string; before?: number; now?: number }
export type Block = { rows: Row[] } | { gap: Row[]; id: string };

/** A file's diff as numbered rows; null when the two texts are too different to compare. */
export function rowsOf(f: TaskFile): Row[] | null {
  const ops = lineOps(f.before, f.now);
  if (!ops) return null;
  let b = 0, n = 0;
  const rows = ops.map((o): Row => ({ ...o, before: o.kind === '+' ? undefined : ++b, now: o.kind === '-' ? undefined : ++n }));
  // The split after a final newline is not a line.
  while (rows.length && rows[rows.length - 1].text === '') rows.pop();
  return rows;
}

const CONTEXT = 3;

/** Rows near a change, with the unchanged stretches between them folded. `keep` rows are always shown. */
export function blocksOf(rows: Row[], keep: (r: Row) => boolean): Block[] {
  const show = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => {
    if (r.kind === ' ' && !keep(r)) return;
    for (let j = Math.max(0, i - CONTEXT); j <= Math.min(rows.length - 1, i + CONTEXT); j++) show[j] = true;
  });
  const out: Block[] = [];
  for (let i = 0; i < rows.length;) {
    let j = i;
    while (j < rows.length && show[j] === show[i]) j++;
    const part = rows.slice(i, j);
    // Folding one or two lines saves nothing.
    if (show[i] || part.length <= 2) {
      const last = out[out.length - 1];
      if (last && 'rows' in last) last.rows.push(...part); else out.push({ rows: part });
    } else out.push({ gap: part, id: `${part[0].before}` });
    i = j;
  }
  return out;
}

/** A short fingerprint, so a viewed file shows again once it changes. */
export function markOf(f: TaskFile): string {
  let h = 5381;
  const t = `${f.before ?? ''}\0${f.now ?? ''}`;
  for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
  return `${t.length}:${h}`;
}
