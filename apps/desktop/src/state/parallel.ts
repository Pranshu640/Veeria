import { create } from 'zustand';
import type { Worktree, WorktreeList, WorktreeSync } from '@veeria/contracts';
import { call, onEvent } from '../core/bridge';
import { useStore } from './store';
import { openFolder } from './workspace';

/**
 * Tasks side by side: each runs in its own copy of the project (a git worktree), opened
 * like a project. This keeps the list of copies fresh and starts, settles and removes them.
 */
interface ParallelState {
  list: WorktreeList | null;
  busy: string | null;
  /** The field for a new task is open. */
  asking: boolean;
  error: string | null;
  /** What the last move of changes did, said under the copy it was about. */
  note: { id: string; text: string } | null;
  refresh(): Promise<void>;
  /** Makes a copy, opens it and sends `task` there. */
  start(task: string): Promise<boolean>;
  show(rootPath: string): Promise<void>;
  /** Copy to project. */
  apply(w: Worktree): Promise<void>;
  /** Project to copy. */
  update(w: Worktree): Promise<void>;
  remove(w: Worktree, discard: boolean): Promise<boolean>;
}

const clean = (e: unknown) => String(e).replace(/^Error: /, '');
const files = (n: number) => `${n} file${n === 1 ? '' : 's'}`;
const names = (list: string[]) => (list.length > 3 ? `${list.slice(0, 3).join(', ')} and ${list.length - 3} more` : list.join(', '));

/** A task waiting for its copy to open. */
let pending: { root: string; task: string } | null = null;

export const useParallel = create<ParallelState>((set, get) => {
  /** Runs one change to the copies at a time; an error is shown in the panel. */
  const work = async <T,>(what: string, fn: () => Promise<T>): Promise<T | undefined> => {
    if (get().busy) return undefined;
    set({ busy: what, error: null, note: null });
    try {
      return await fn();
    } catch (e) {
      set({ error: clean(e) });
      return undefined;
    } finally {
      set({ busy: null });
      void get().refresh();
    }
  };
  return {
    list: null,
    busy: null,
    asking: false,
    error: null,
    note: null,
    async refresh() {
      const p = useStore.getState().project;
      if (!p) return set({ list: null });
      try {
        const list = (await call('worktrees_list', { projectId: p.id })) as WorktreeList;
        if (useStore.getState().project?.id === p.id) set({ list });
      } catch { /* an older core: no copies */ }
    },
    async start(task) {
      const p = useStore.getState().project;
      if (!p) return false;
      const w = await work('start', async () => (await call('worktree_create', { projectId: p.id, name: task })) as Worktree);
      if (!w) return false;
      pending = { root: w.rootPath, task };
      await openFolder(w.rootPath);
      return true;
    },
    async show(rootPath) {
      if (useStore.getState().project?.rootPath === rootPath) return;
      set({ error: null, note: null });
      await openFolder(rootPath, false, true);
    },
    async apply(w) {
      const main = get().list?.main.name ?? 'the project';
      const r = await work('apply', async () => (await call('worktree_apply', { worktreeId: w.id })) as WorktreeSync);
      if (!r) return;
      set({ note: { id: w.id, text: r.conflicts.length
        ? `Nothing was written: ${names(r.conflicts)} changed in ${main} too. Get ${main}'s changes here, settle them, then bring yours back.`
        : r.files.length ? `${files(r.files.length)} brought into ${main}, not committed.` : `${main} already has everything.` } });
    },
    async update(w) {
      const main = get().list?.main.name ?? 'the project';
      const r = await work('update', async () => (await call('worktree_update', { worktreeId: w.id })) as WorktreeSync);
      if (!r) return;
      if (r.conflicts.length) {
        // The person reads it before it goes: a draft, not a message.
        const ask = `These files have conflict markers after getting the latest changes from the project: ${r.conflicts.join(', ')}. Settle them so both sides' intent is kept.`;
        useStore.setState((s) => ({ draft: s.draft.trim() ? `${s.draft}\n\n${ask}` : ask, agentOpen: true }));
        set({ note: { id: w.id, text: `${names(r.conflicts)} changed on both sides and now ${r.conflicts.length === 1 ? 'has' : 'have'} conflict markers. A message asking veeria to settle them is ready to send.` } });
      } else set({ note: { id: w.id, text: r.files.length ? `${files(r.files.length)} updated from ${main}.` : `This copy already has everything from ${main}.` } });
    },
    async remove(w, discard) {
      const list = get().list;
      // Its folder is about to go: leave it first.
      if (useStore.getState().project?.id === w.id) {
        if (!list) return false;
        await openFolder(list.main.rootPath, false, true);
        if (useStore.getState().project?.id === w.id) return false;
      }
      return (await work('remove', async () => { await call('worktree_remove', { worktreeId: w.id, discard }); return true; })) ?? false;
    },
  };
});

let timer: ReturnType<typeof setTimeout> | undefined;
const soon = (ms: number) => { clearTimeout(timer); timer = setTimeout(() => void useParallel.getState().refresh(), ms); };

window.addEventListener('veeria:project-opened', () => {
  void useParallel.getState().refresh();
  const p = useStore.getState().project;
  if (pending && p?.rootPath === pending.root) void useStore.getState().send(pending.task);
  pending = null;
});
// Counting changed files asks git, so it only follows along where copies exist.
onEvent((ev) => {
  if (!useParallel.getState().list?.worktrees.length) return;
  if (ev.type === 'agent.status') soon(300);
  else if (ev.type === 'fs.changed') soon(1500);
});
