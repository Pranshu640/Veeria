import type { ServerEvent, ThreadSummary } from '@veeria/contracts';
import { call, isTauri, onEvent } from '../core/bridge';
import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';

/**
 * Tells the person when a thread needs them while veeria is not in front: a system
 * notification and the dock badge (the number of threads waiting). The badge clears when
 * the window comes back. Every thread counts, not only the open one.
 */

type Status = 'idle' | 'working' | 'awaiting-you' | 'done';

const last = new Map<string, Status>();
/** Why a thread waits, from the card it last showed. */
const why = new Map<string, string>();
const titles = new Map<string, string>();
const waiting = new Set<string>();
/** step.proposed has no thread id: it applies to the next thread that hands over. */
let stepPending = false;

const away = () => document.visibilityState === 'hidden' || !document.hasFocus();

async function send(title: string, body: string) {
  if (isTauri) {
    const n = await import('@tauri-apps/plugin-notification');
    let ok = await n.isPermissionGranted();
    if (!ok) ok = (await n.requestPermission()) === 'granted';
    if (ok) n.sendNotification({ title, body });
    return;
  }
  if (typeof Notification === 'undefined') return;
  if (Notification.permission === 'default') await Notification.requestPermission();
  if (Notification.permission === 'granted') new Notification(title, { body });
}

async function badge(count: number) {
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setBadgeCount(count > 0 ? count : undefined);
  } catch {
    // Not every platform has a badge (Windows); the notification is enough.
  }
}

async function titleOf(threadId: string): Promise<string> {
  const s = useStore.getState();
  if (s.threadId === threadId && s.thread.title !== 'New thread') return s.thread.title;
  const known = titles.get(threadId);
  if (known) return known;
  if (s.project && s.core) {
    try {
      const list = (await call('threads_list', { projectId: s.project.id })) as ThreadSummary[];
      for (const t of list) if (t.title !== 'New thread') titles.set(t.id, t.title);
    } catch { /* the title is a nicety */ }
  }
  return titles.get(threadId) ?? 'A thread';
}

function note(ev: ServerEvent) {
  switch (ev.type) {
    case 'thread.updated': if (ev.thread.title !== 'New thread') titles.set(ev.thread.id, ev.thread.title); break;
    case 'clarify.asked': why.set(ev.threadId, 'has a question for you'); break;
    case 'plan.proposed': why.set(ev.plan.threadId, 'has a plan for you to approve'); break;
    case 'command.requested': if (ev.run.status === 'pending') why.set(ev.run.threadId, 'wants to run a command'); break;
    case 'questions.asked': why.set(ev.set.threadId, 'has questions about the change'); break;
    case 'step.proposed': stepPending = true; break;
    case 'thread.deleted': last.delete(ev.threadId); waiting.delete(ev.threadId); break;
  }
}

async function onStatus(threadId: string, status: Status) {
  const prev = last.get(threadId);
  last.set(threadId, status);
  if (status !== 'awaiting-you') waiting.delete(threadId);
  if (prev !== 'working' || (status !== 'awaiting-you' && status !== 'done')) return;
  let reason = why.get(threadId);
  why.delete(threadId);
  if (!reason && stepPending && status === 'awaiting-you') reason = 'has a change for you to review';
  stepPending = false;
  if (!away() || !usePrefs.getState().notifyWhenAway) return;
  const title = await titleOf(threadId);
  if (status === 'awaiting-you') {
    waiting.add(threadId);
    void badge(waiting.size);
    await send('veeria needs you', `${title}: veeria ${reason ?? 'is waiting for you'}.`);
  } else {
    await send('veeria is done', `${title}: the task is finished.`);
  }
}

export function wireNotifications() {
  onEvent((ev) => {
    note(ev);
    if (ev.type === 'agent.status') void onStatus(ev.threadId, ev.status as Status).catch(() => undefined);
  });
  const back = () => { if (!away()) { waiting.clear(); void badge(0); } };
  window.addEventListener('focus', back);
  document.addEventListener('visibilitychange', back);
}
