import { create } from 'zustand';
import type { EditorContext, ThreadMode } from '@veeria/contracts';
import type { Attachment } from './store';

/** A message written while veeria was working. It goes out, as it was, when the turn ends. */
export interface Queued {
  id: string;
  text: string;
  attachments: Attachment[];
  /** What the editor showed when the message was written. */
  context: EditorContext | null;
  label?: string;
  mode: ThreadMode;
  /** Why it waits for the person instead of going out on its own. */
  held?: string;
}

interface QueueState {
  threads: Record<string, Queued[]>;
  add(threadId: string, m: Queued): void;
  /** Puts a message back at the front, waiting for the person. */
  putBack(threadId: string, m: Queued, held: string): void;
  take(threadId: string, id: string): Queued | undefined;
  /** Nothing in this thread goes out on its own until the person says so. */
  hold(threadId: string, why: string): void;
  drop(threadId: string): void;
}

const KEY = 'veeria.queued';

/** Messages left from the last run wait for the person: what they followed up on may be long gone. */
function saved(): Record<string, Queued[]> {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, Queued[]>;
    return Object.fromEntries(Object.entries(all).map(([t, q]) => [t, q.map((m) => ({ ...m, held: 'Kept from the last time veeria was open.' }))]));
  } catch { return {}; }
}

export const useQueue = create<QueueState>((set, get) => {
  const put = (threadId: string, q: Queued[]) => {
    const { [threadId]: _, ...rest } = get().threads;
    const threads = q.length ? { ...rest, [threadId]: q } : rest;
    set({ threads });
    try { localStorage.setItem(KEY, JSON.stringify(threads)); } catch { /* full: the queue still works until veeria closes */ }
  };
  const of = (threadId: string) => get().threads[threadId] ?? [];
  return {
    threads: saved(),
    add: (t, m) => put(t, [...of(t), m]),
    putBack: (t, m, held) => put(t, [{ ...m, held }, ...of(t).filter((x) => x.id !== m.id)]),
    take(t, id) {
      const m = of(t).find((x) => x.id === id);
      if (m) put(t, of(t).filter((x) => x !== m));
      return m;
    },
    hold(t, why) { if (of(t).length) put(t, of(t).map((m) => ({ ...m, held: m.held ?? why }))); },
    drop(t) { if (of(t).length) put(t, []); },
  };
});
