import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { useQueue, type Queued } from '../state/queue';
import { Icon } from '../shell/Icon';
import { useShortcut } from '../commands/registry';
import { sendNow, useTurns } from './turns';
import '../styles/turn-bar.css';

/** Silence worth mentioning: most models answer well within this. */
const QUIET_MS = 20_000;

export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

/** Above the message box while veeria works: for how long, whether the model has gone quiet, and Stop. */
export function TurnBar() {
  const threadId = useStore((s) => s.threadId);
  const working = useStore((s) => s.thread.status === 'working');
  const model = useStore((s) => (s.settings?.model ?? s.usage.model).split('/').pop());
  const turn = useTurns((t) => (threadId ? t.turns[threadId] : undefined));
  const stopKeys = useShortcut('lumi.stop');
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!working) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [working, turn?.since]);
  if (!working) return null;
  const quiet = turn ? now - (turn.heard ?? turn.since) : 0;
  return (
    <div className="vx-turn" data-testid="turn-bar">
      <Icon name="spin" size={13} spin color="var(--accent-text)" stroke={2.2} />
      <span className="vx-turn-text">
        Working{turn ? ` for ${duration(now - turn.since)}` : ''}
        {quiet >= QUIET_MS && <span className="muted">. Nothing from {model} for {duration(quiet)}; you can stop and pick another model.</span>}
      </span>
      <button className="btn sm" title={stopKeys ? `Stop veeria (${stopKeys})` : 'Stop veeria'} onClick={() => useStore.getState().stop()}>Stop</button>
    </div>
  );
}

const NONE: Queued[] = [];

/** Messages waiting for the running turn to end. */
export function QueuedMessages() {
  const threadId = useStore((s) => s.threadId);
  const working = useStore((s) => s.thread.status === 'working');
  const draft = useStore((s) => s.draft);
  const queue = useQueue((q) => (threadId && q.threads[threadId]) || NONE);
  if (!threadId || !queue.length) return null;
  const edit = (m: Queued) => {
    if (!useQueue.getState().take(threadId, m.id)) return;
    useStore.setState((s) => ({ draft: m.text, attachments: [...s.attachments, ...m.attachments] }));
    requestAnimationFrame(() => document.getElementById('vx-cmp')?.focus());
  };
  return (
    <ul className="vx-queue" aria-label="Messages waiting to be sent">
      {queue.map((m) => (
        <li key={m.id} className="vx-queue-row">
          <div className="vx-queue-main">
            <span className="vx-ellipsis" title={m.text}>{m.text || m.attachments.map((a) => a.label).join(', ')}</span>
            <span className="muted vx-queue-why">{m.held ?? (working ? 'Sends when this turn ends' : 'Sends when veeria is free')}</span>
          </div>
          <button className="btn ghost xs" title={working ? 'Stops the running turn and sends this' : undefined} onClick={() => void sendNow(threadId, m.id)}>{working ? 'Stop and send' : 'Send'}</button>
          <button className="btn ghost icon xs" aria-label="Edit message" title={draft.trim() ? 'Send or clear the message you are typing first' : 'Edit'} disabled={!!draft.trim()} onClick={() => edit(m)}><Icon name="edit" size={12} /></button>
          <button className="btn ghost icon xs" aria-label="Remove message" title="Remove" onClick={() => useQueue.getState().take(threadId, m.id)}><Icon name="close" size={12} /></button>
        </li>
      ))}
    </ul>
  );
}
