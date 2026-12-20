import { useEffect, useRef, useState, type ReactNode } from 'react';
import { create } from 'zustand';
import type { ThreadSummary } from '@veeria/contracts';
import { useStore } from '../state/store';
import { call, onEvent } from '../core/bridge';
import { Icon } from '../shell/Icon';
import '../styles/thread-actions.css';

/** Bumped when a thread is renamed or deleted anywhere, so every thread list reloads. */
export const useThreadsVersion = create<{ v: number }>(() => ({ v: 0 }));
const bump = () => useThreadsVersion.setState((s) => ({ v: s.v + 1 }));
onEvent((ev) => { if (ev.type === 'thread.deleted' || ev.type === 'thread.updated') bump(); });

const clean = (e: unknown) => String(e).replace(/^Error: /, '');

export async function renameThread(id: string, title: string) {
  await call('thread_rename', { threadId: id, title });
  const s = useStore.getState();
  if (s.threadId === id) useStore.setState({ thread: { ...s.thread, title: title.trim().split(/\s+/).join(' ') } });
  bump();
}

/** Deletes a chat. The open one is replaced by a new thread. */
export async function deleteThread(id: string) {
  await call('thread_delete', { threadId: id });
  if (useStore.getState().threadId === id) await useStore.getState().newThread();
  bump();
}

/**
 * A thread row with rename and delete. `children` is the row's content; the row button
 * opens the thread. F2 renames and Delete asks to delete while the row has focus.
 */
export function ThreadRow({ thread, name, className, disabled, onOpen, children }: {
  thread: ThreadSummary; name: string; className: string; disabled?: boolean; onOpen: () => void; children: ReactNode;
}) {
  const [mode, setMode] = useState<'view' | 'rename' | 'confirm'>('view');
  const [draft, setDraft] = useState(name);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const row = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (mode === 'rename') input.current?.select(); }, [mode]);

  const back = () => { setMode('view'); requestAnimationFrame(() => row.current?.focus()); };
  const startRename = () => { setErr(null); setDraft(name === 'Untitled thread' ? '' : name); setMode('rename'); };
  const saveRename = async () => {
    const t = draft.trim();
    if (!t || t === name) return back();
    setBusy(true);
    try { await renameThread(thread.id, t); back(); } catch (e) { setErr(clean(e)); } finally { setBusy(false); }
  };
  const confirmDelete = async () => {
    setBusy(true);
    try { await deleteThread(thread.id); } catch (e) { setErr(clean(e)); setMode('view'); } finally { setBusy(false); }
  };

  return (
    <div className={`vx-trow ${mode !== 'view' ? 'editing' : ''}`} data-thread={thread.id}>
      {mode === 'rename' ? (
        <input
          ref={input}
          className="vx-trow-input"
          aria-label="Thread name"
          value={draft}
          disabled={busy}
          maxLength={120}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={() => void saveRename()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); void saveRename(); }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); back(); }
          }}
        />
      ) : (
        <button
          ref={row}
          className={className}
          disabled={disabled}
          onClick={onOpen}
          title={name}
          onKeyDown={(e) => {
            if (e.key === 'F2') { e.preventDefault(); startRename(); }
            if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) { e.preventDefault(); setErr(null); setMode('confirm'); }
          }}
        >
          {children}
        </button>
      )}
      {mode === 'view' && (
        <span className="vx-trow-acts">
          <button className="vx-icon-btn" aria-label={`Rename ${name}`} title="Rename (F2)" onClick={startRename}><Icon name="edit" size={12} /></button>
          <button className="vx-icon-btn" aria-label={`Delete ${name}`} title="Delete (Del)" onClick={() => { setErr(null); setMode('confirm'); }}><Icon name="close" size={12} /></button>
        </span>
      )}
      {mode === 'confirm' && (
        <div className="vx-trow-confirm" role="alertdialog" aria-label={`Delete ${name}?`}>
          <span>Delete this chat? Its plans, checkpoints and review history stay.</span>
          <span className="vx-trow-confirm-btns">
            <button className="btn sm danger" disabled={busy} onClick={() => void confirmDelete()} autoFocus>Delete</button>
            <button className="btn sm ghost" disabled={busy} onClick={back}>Cancel</button>
          </span>
        </div>
      )}
      {err && <p className="vx-trow-err" role="alert">{err}</p>}
    </div>
  );
}
