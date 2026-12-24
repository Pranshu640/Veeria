import { create } from 'zustand';
import type { ServerEvent, ThreadStatus } from '@veeria/contracts';
import { call, onEvent } from '../core/bridge';
import { useQueue, type Queued } from '../state/queue';
import { dirtyPaths, messageText, openCard, useStore } from '../state/store';

/** The running turn of a thread: when it started, and when the agent was last heard from. */
interface Turn { since: number; heard: number | null }

export const useTurns = create<{ turns: Record<string, Turn> }>(() => ({ turns: {} }));

const status: Record<string, ThreadStatus> = {};
/** Threads whose last turn said something went wrong. */
const failed = new Set<string>();
const timers: Record<string, ReturnType<typeof setTimeout>> = {};

/** A turn that was stopped can report its end late, so a rest only counts once it lasts. */
const SETTLE_MS = 400;

const threadOf = (ev: ServerEvent) => ('threadId' in ev ? ev.threadId : ev.type === 'plan.proposed' ? ev.plan.threadId : null);

function setTurn(threadId: string, turn: Turn | null) {
  const { [threadId]: _, ...rest } = useTurns.getState().turns;
  useTurns.setState({ turns: turn ? { ...rest, [threadId]: turn } : rest });
}

onEvent((ev) => {
  const tid = threadOf(ev);
  if (!tid) return;
  if (ev.type === 'thread.deleted') {
    clearTimeout(timers[tid]);
    setTurn(tid, null);
    useQueue.getState().drop(tid);
    return;
  }
  if (ev.type === 'agent.error') failed.add(tid);
  if (ev.type !== 'agent.status') {
    const t = useTurns.getState().turns[tid];
    // Text arrives many times a second; the clock on screen moves once a second.
    if (t && Date.now() - (t.heard ?? 0) > 1000) setTurn(tid, { ...t, heard: Date.now() });
    return;
  }
  const was = status[tid];
  status[tid] = ev.status;
  clearTimeout(timers[tid]);
  if (ev.status === 'working') {
    if (was !== 'working') { failed.delete(tid); setTurn(tid, { since: Date.now(), heard: null }); }
    return;
  }
  setTurn(tid, null);
  if (ev.status === 'idle' || ev.status === 'done') timers[tid] = setTimeout(() => void sendNext(tid), SETTLE_MS);
});

async function sendNext(threadId: string) {
  const next = useQueue.getState().threads[threadId]?.[0];
  if (!next || next.held) return;
  if (failed.has(threadId)) return useQueue.getState().hold(threadId, 'The last turn ended with an error.');
  await deliver(threadId, next);
}

async function deliver(threadId: string, m: Queued) {
  const q = useQueue.getState();
  const s = useStore.getState();
  if (s.threadId !== threadId) {
    // The thread is not on screen, so nobody can answer a question about unsaved files.
    if (dirtyPaths(s).length) return q.putBack(threadId, m, 'You have unsaved files.');
    q.take(threadId, m.id);
    try {
      const files = m.attachments.flatMap((a) => (a.path ? [a.path] : []));
      await call('thread_send', { threadId, text: messageText(m.text, m.attachments), mode: m.mode, context: m.context, ...(files.length ? { files } : {}) });
    } catch (e) {
      useQueue.getState().putBack(threadId, m, `It could not be sent: ${String(e).replace(/^Error: /, '')}`);
    }
    return;
  }
  if (s.feed.some((f) => f.kind === 'questions' && f.set.required && !f.cleared)) return q.putBack(threadId, m, 'Answer the questions above first.');
  q.take(threadId, m.id);
  const r = await s.send(m.text, { queued: m });
  // "asked": the unsaved-files card has the message now.
  if (r === 'failed' && useStore.getState().sendAsk?.queued?.id !== m.id) useQueue.getState().putBack(threadId, m, 'It could not be sent.');
}

/** Sends a waiting message right away, ending the running turn first. */
export async function sendNow(threadId: string, id: string) {
  const m = useQueue.getState().threads[threadId]?.find((x) => x.id === id);
  if (!m) return;
  if (useStore.getState().thread.status === 'working') {
    try { await call('thread_cancel', { threadId }); } catch { return useQueue.getState().putBack(threadId, m, 'The running turn could not be stopped.'); }
    clearTimeout(timers[threadId]);
    // Let the stopped turn finish reporting before a new one starts.
    await new Promise((r) => setTimeout(r, SETTLE_MS));
    clearTimeout(timers[threadId]);
  }
  if (useStore.getState().threadId === threadId) await deliver(threadId, m);
}

/** Sends a message written outside the message box. It waits its turn if veeria is working or asking
 *  something, and what is in the box stays there. A message that can't go out stays in the queue. */
export async function sendOrQueue(text: string): Promise<'sent' | 'queued'> {
  const s = useStore.getState();
  const threadId = s.threadId;
  if (!threadId) throw new Error('Open a thread first.');
  const m: Queued = { id: `q${Date.now()}-r`, text, attachments: [], context: null, mode: s.thread.mode };
  useQueue.getState().add(threadId, m);
  if (s.thread.status === 'working' || openCard(s)) return 'queued';
  await deliver(threadId, m);
  return useQueue.getState().threads[threadId]?.some((x) => x.id === m.id) ? 'queued' : 'sent';
}
