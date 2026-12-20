import type { ThreadSummary } from '@veeria/contracts';
import { call } from '../core/bridge';
import { useStore } from '../state/store';

/** Puts the caret in the message box, opening the agent panel first. */
export function focusComposer() {
  useStore.setState({ agentOpen: true });
  requestAnimationFrame(() => document.getElementById('vx-cmp')?.focus());
}

/**
 * Opens the next (+1) or previous (-1) thread in the order the thread lists show them,
 * most recently active first. Threads nobody wrote in are skipped, as in the lists.
 */
export async function cycleThread(dir: 1 | -1) {
  const s = useStore.getState();
  if (!s.project || s.loadingThread) return;
  const list = (await call('threads_list', { projectId: s.project.id })) as ThreadSummary[];
  const rows = list.filter((t) => t.id === s.threadId || (t.messageCount > 0 && !(t.title === 'New thread' && t.updatedAt <= t.createdAt)));
  if (rows.length < 2) return;
  const i = rows.findIndex((t) => t.id === s.threadId);
  const next = rows[(i + dir + rows.length) % rows.length];
  await useStore.getState().loadThread(next.id);
  useStore.setState({ agentOpen: true });
}
