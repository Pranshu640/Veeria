import { useEffect, useMemo, useState } from 'react';
import type { ThreadSummary } from '@veeria/contracts';
import { useStore } from '../state/store';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { Parallel } from '../agent/Parallel';
import { Timeline } from './Timeline';
import { ThreadRow, useThreadsVersion } from './threadActions';

const STATUS: Record<ThreadSummary['status'], string> = { idle: 'Idle', working: 'Working', 'awaiting-you': 'Your turn', done: 'Done' };

/** "3 min ago", "yesterday", "12 Dec". */
export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 2 * 86400) return 'yesterday';
  if (s < 7 * 86400) return `${Math.round(s / 86400)} days ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Past threads of this project, newest first. Opening one replays it; sending continues it. */
export function HistoryPanel() {
  const project = useStore((s) => s.project);
  const threadId = useStore((s) => s.threadId);
  const status = useStore((s) => s.thread.status);
  const title = useStore((s) => s.thread.title);
  const loading = useStore((s) => s.loadingThread);
  const [list, setList] = useState<ThreadSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const version = useThreadsVersion((v) => v.v);

  useEffect(() => {
    if (!project) return;
    let live = true;
    call('threads_list', { projectId: project.id })
      .then((r) => { if (live) { setList(r as ThreadSummary[]); setErr(null); } })
      .catch((e) => { if (live) setErr(String(e)); });
    return () => { live = false; };
  }, [project, threadId, status, title, version]);

  // Until the core names a thread, the open one shows the title made from its first message.
  const nameOf = (t: ThreadSummary) => (t.id === threadId && t.title === 'New thread' ? title : t.title === 'New thread' ? 'Untitled thread' : t.title);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // A thread nobody wrote in is noise, unless it is the open one.
    const empty = (t: ThreadSummary) => t.id !== threadId && (t.messageCount === 0 || (t.title === 'New thread' && t.updatedAt <= t.createdAt));
    return (list ?? []).filter((t) => !empty(t) && (!needle || nameOf(t).toLowerCase().includes(needle)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list, q, threadId, title]);

  const groups = useMemo(() => {
    const day = 86400000;
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const t0 = start.getTime();
    const out: [string, ThreadSummary[]][] = [['Today', []], ['Yesterday', []], ['This week', []], ['Earlier', []]];
    for (const t of rows) out[t.updatedAt >= t0 ? 0 : t.updatedAt >= t0 - day ? 1 : t.updatedAt >= t0 - 6 * day ? 2 : 3][1].push(t);
    return out.filter(([, v]) => v.length);
  }, [rows]);

  const open = async (id: string) => {
    try { await useStore.getState().loadThread(id); useStore.setState({ agentOpen: true }); }
    catch (e) { setErr(String(e)); }
  };

  return (
    <div className="vx-history">
      <div className="vx-side-head vx-history-head">
        <span>History</span>
        <button className="vx-icon-btn" title="New thread" aria-label="New thread" onClick={() => void useStore.getState().newThread()}><Icon name="plus" size={14} /></button>
      </div>
      <div className="vx-history-body">
        <div className="vx-search-box">
          <Icon name="search" size={12} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search threads" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
        </div>
        <Parallel />
        <Timeline />
        {err && <p className="vx-history-note err">Couldn't load threads. {err}</p>}
        {!project && <p className="vx-history-note muted">Open a project to see its threads.</p>}
        {project && list && !rows.length && <p className="vx-history-note muted">{q ? 'No thread matches.' : 'No threads yet. Ask veeria for something and it shows up here.'}</p>}
        {groups.map(([label, items]) => (
          <div key={label} className="vx-history-group">
            <div className="vx-learn-sec">{label}</div>
            {items.map((t) => (
              <ThreadRow key={t.id} thread={t} name={nameOf(t)} className={`vx-history-row ${t.id === threadId ? 'on' : ''}`} onOpen={() => void open(t.id)} disabled={loading}>
                <span className={`vx-history-dot st-${t.status}`} aria-hidden="true" />
                <span className={`vx-history-title ${nameOf(t) === 'Untitled thread' ? 'muted' : ''}`}>{nameOf(t)}</span>
                <span className="vx-history-meta muted">
                  {t.mode === 'coach' && <span>Coach · </span>}
                  <span>{t.id === threadId ? 'open' : STATUS[t.status] === 'Idle' ? ago(t.updatedAt) : `${STATUS[t.status]} · ${ago(t.updatedAt)}`}</span>
                </span>
              </ThreadRow>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
