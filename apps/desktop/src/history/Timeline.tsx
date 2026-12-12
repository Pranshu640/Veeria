import { useEffect, useState } from 'react';
import type { CheckpointInfo, RewindPreview } from '@veeria/contracts';
import { useStore, isDirty, projectId } from '../state/store';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { ago } from './HistoryPanel';
import { lineDiff } from './lineDiff';

/** Files changed by a rewind or its undo: reload them from disk, and the tree if files came or went. */
async function reload(paths: string[]) {
  const st = useStore.getState();
  for (const p of paths) {
    try { st.setDisk(p, (await call('fs_read', { projectId: projectId(), path: p })) as string); } catch { /* deleted by the rewind */ }
  }
  await st.loadTree();
}

/** The open thread's applied steps, newest last, each a place to rewind to. */
export function Timeline() {
  const threadId = useStore((s) => s.threadId);
  const plan = useStore((s) => s.plan);
  const [list, setList] = useState<CheckpointInfo[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [gen, setGen] = useState(0);

  useEffect(() => {
    if (!threadId) return;
    let live = true;
    call('checkpoints_list', { threadId }).then((r) => live && setList(r as CheckpointInfo[])).catch(() => live && setList([]));
    return () => { live = false; };
  }, [threadId, plan, gen]);

  useEffect(() => {
    setPreview(null);
    setErr(null);
    if (!open) return;
    let live = true;
    call('checkpoint_preview', { stepId: open }).then((r) => live && setPreview(r as RewindPreview)).catch((e) => live && setErr(String(e).replace(/^Error: /, '')));
    return () => { live = false; };
  }, [open]);

  if (!list.length) return null;
  const files = useStore.getState().files;
  const saved = useStore.getState().saved;
  const unsaved = preview?.files.filter((f) => isDirty({ files, saved }, f.path)).map((f) => f.path) ?? [];

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    try { const paths = (await fn()) as string[]; await reload(paths); setOpen(null); setGen((n) => n + 1); }
    catch (e) { setErr(String(e).replace(/^Error: /, '')); }
    finally { setBusy(false); }
  };
  const stepOrder = (id: string) => plan?.steps.find((x) => x.id === id)?.order;

  return (
    <div className="vx-timeline">
      <div className="vx-learn-sec">Steps in this thread</div>
      {list.map((c) => (
        <div key={c.stepId} className={`vx-tl-item ${open === c.stepId ? 'open' : ''}`}>
          <div className="vx-tl-row">
            <span className={`vx-tl-dot st-${c.status}`} aria-hidden="true" />
            <span className="mono muted vx-tl-n">{c.order}</span>
            <button className="vx-tl-main" title={c.file} onClick={() => useStore.getState().open(c.file)}>
              <span className="vx-tl-intent">{c.intent}</span>
              <span className="muted vx-tl-meta">{c.file.split('/').pop()} · {c.status === 'applied' ? ago(c.at) : 'rewound'}</span>
            </button>
            {c.canUndoRewind ? (
              <button className="btn ghost xs" disabled={busy} onClick={() => void run(() => call('checkpoint_undo_rewind', { stepId: c.stepId }))} title="Put the files back as they were before the rewind">
                <Icon name="undo" size={12} /> Undo rewind
              </button>
            ) : c.status === 'applied' && (
              <button className="btn ghost xs" onClick={() => setOpen(open === c.stepId ? null : c.stepId)} aria-expanded={open === c.stepId} title="Restore the files to how they were before this step">
                Rewind…
              </button>
            )}
          </div>
          {open === c.stepId && (
            <div className="vx-tl-preview">
              {!preview && !err && <span className="muted">Working out what changes…</span>}
              {preview && (
                <>
                  <div className="vx-tl-what">Rewinding to before step {c.order} undoes {preview.steps.length === 1 ? 'this step' : `steps ${preview.steps.map(stepOrder).filter(Boolean).join(', ')}`} and changes:</div>
                  {preview.files.map((f) => {
                    const d = lineDiff(f.current, f.restored);
                    return (
                      <button key={f.path} className="vx-tl-file" onClick={() => useStore.getState().open(f.path)} title={f.path}>
                        <span className="mono vx-tl-path">{f.path}</span>
                        {f.restored == null ? <span className="vx-tl-del">deleted</span> : f.current == null ? <span className="vx-tl-add">restored</span> : (
                          <span className="mono"><span className="vx-tl-add">+{d.added}</span> <span className="vx-tl-del">−{d.removed}</span></span>
                        )}
                      </button>
                    );
                  })}
                  {unsaved.length > 0 && <div className="vx-tl-warn"><Icon name="dot" size={10} /> Unsaved edits in {unsaved.map((p) => p.split('/').pop()).join(', ')} will be replaced.</div>}
                  <div className="vx-tl-warn muted">Changes made outside veeria to these files since then are replaced too. You can undo the rewind.</div>
                  <div className="vx-tl-actions">
                    <button className="btn sm ghost" onClick={() => setOpen(null)}>Cancel</button>
                    <button className="btn sm primary" disabled={busy} onClick={() => void run(() => call('checkpoint_rewind', { stepId: c.stepId }))}><Icon name="undo" size={12} /> Rewind</button>
                  </div>
                </>
              )}
              {err && <div className="vx-tl-err">{err}</div>}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
