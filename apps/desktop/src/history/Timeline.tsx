import { useEffect, useState } from 'react';
import type { CheckpointInfo, RewindPreview } from '@veeria/contracts';
import { useStore, isDirty, projectId } from '../state/store';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { ago } from './HistoryPanel';
import { lineDiff, lineOps } from './lineDiff';

/** Files changed by a rewind or its undo: reload them from disk, and the tree if files came or went.
 *  A file the rewind deleted (`deleted`, from the preview) and that is gone from disk loses its tab
 *  and buffer, so the old text is not left open where a save would write it back. */
async function reload(paths: string[], deleted: string[]) {
  const st = useStore.getState();
  const gone: string[] = [];
  for (const p of paths) {
    try { st.setDisk(p, (await call('fs_read', { projectId: projectId(), path: p })) as string); } catch { if (deleted.includes(p)) gone.push(p); }
  }
  if (gone.length) st.forgetPaths(gone);
  await st.loadTree();
}

/** A file's change as lines, shown under its row on request. */
function InlineDiff({ from, to }: { from?: string; to?: string }) {
  const ops = lineOps(from, to);
  if (!ops) return <div className="vx-tl-diff muted">Too large to compare here. Open the file to see it.</div>;
  // Changed lines with one line of context, capped so the panel stays usable.
  const keep = ops.map((o, i) => o.kind !== ' ' || ops[i - 1]?.kind !== ' ' && ops[i - 1] != null || ops[i + 1]?.kind !== ' ' && ops[i + 1] != null);
  const shown = ops.filter((_, i) => keep[i]).slice(0, 200);
  return (
    <pre className="vx-tl-diff mono">
      {shown.length === 0 ? <span className="muted">No difference.</span> : shown.map((o, i) => (
        <div key={i} className={o.kind === '+' ? 'vx-tl-add' : o.kind === '-' ? 'vx-tl-del' : 'muted'}>{o.kind} {o.text}</div>
      ))}
    </pre>
  );
}

/** The open thread's applied steps, newest last, each a place to rewind to. */
export function Timeline() {
  const threadId = useStore((s) => s.threadId);
  const plan = useStore((s) => s.plan);
  const [list, setList] = useState<CheckpointInfo[]>([]);
  const [open, setOpen] = useState<{ stepId: string; undo: boolean } | null>(null);
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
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
    setDiff(null);
    if (!open) return;
    let live = true;
    call('checkpoint_preview', { stepId: open.stepId, undo: open.undo }).then((r) => live && setPreview(r as RewindPreview)).catch((e) => live && setErr(String(e).replace(/^Error: /, '')));
    return () => { live = false; };
  }, [open]);

  const files = useStore((s) => s.files);
  const saved = useStore((s) => s.saved);
  if (!list.length) return null;
  const unsaved = preview?.files.filter((f) => isDirty({ files, saved }, f.path)).map((f) => f.path) ?? [];
  // Undo: files edited after the rewind, on disk or in an unsaved tab.
  const changed = preview?.files.filter((f) => f.changedSince || unsaved.includes(f.path)).map((f) => f.path) ?? [];
  const names = (ps: string[]) => ps.map((p) => p.split('/').pop()).join(', ');

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr(null);
    const deleted = preview?.files.filter((f) => f.restored == null).map((f) => f.path) ?? [];
    try { const paths = (await fn()) as string[]; await reload(paths, deleted); setOpen(null); setGen((n) => n + 1); }
    catch (e) { setErr(String(e).replace(/^Error: /, '')); }
    finally { setBusy(false); }
  };
  /** Unsaved edits go to disk first, so the snapshot taken before writing keeps them. */
  const saveFirst = async (paths: string[]) => {
    for (const p of paths) {
      const r = await useStore.getState().saveFile(p);
      if (!r.ok) throw new Error(`${r.message} Nothing was changed.`);
    }
  };
  /** Unsaved tabs among these files right now, not when the preview opened. */
  const dirtyNow = () => {
    const st = useStore.getState();
    return (preview?.files ?? []).filter((f) => isDirty(st, f.path)).map((f) => f.path);
  };
  const rewind = (stepId: string) => run(async () => {
    await saveFirst(dirtyNow());
    return call('checkpoint_rewind', { stepId });
  });
  const undo = (stepId: string, how: 'keep' | 'replace' | null) => run(async () => {
    const dirty = dirtyNow();
    const fresh = dirty.filter((p) => !changed.includes(p));
    if (fresh.length) throw new Error(`${names(fresh)} got unsaved edits just now. Choose again.`);
    if (how === null && dirty.length) throw new Error(`${names(dirty)} has unsaved edits. Choose again.`);
    if (how === 'replace') await saveFirst(dirty);
    return call('checkpoint_undo_rewind', { stepId, keep: how === 'keep' ? changed : [], replace: how === 'replace' ? changed : [] });
  });
  const stepOrder = (id: string) => plan?.steps.find((x) => x.id === id)?.order;
  const toggle = (stepId: string, isUndo: boolean) =>
    setOpen(open?.stepId === stepId && open.undo === isUndo ? null : { stepId, undo: isUndo });

  return (
    <div className="vx-timeline">
      <div className="vx-learn-sec">Steps in this thread</div>
      {list.map((c) => {
        const isOpen = open?.stepId === c.stepId;
        return (
        <div key={c.stepId} className={`vx-tl-item ${isOpen ? 'open' : ''}`}>
          <div className="vx-tl-row">
            <span className={`vx-tl-dot st-${c.status}`} aria-hidden="true" />
            <span className="mono muted vx-tl-n">{c.order}</span>
            <button className="vx-tl-main" title={c.file} onClick={() => useStore.getState().open(c.file)}>
              <span className="vx-tl-intent">{c.intent}</span>
              <span className="muted vx-tl-meta">{c.file.split('/').pop()} · {c.status === 'applied' ? ago(c.at) : 'rewound'}</span>
            </button>
            {c.canUndoRewind ? (
              <button className="btn ghost xs" onClick={() => toggle(c.stepId, true)} aria-expanded={isOpen} title="Put the files back as they were before the rewind">
                <Icon name="undo" size={12} /> Undo rewind…
              </button>
            ) : c.status === 'applied' && (
              <button className="btn ghost xs" onClick={() => toggle(c.stepId, false)} aria-expanded={isOpen} title="Restore the files to how they were before this step">
                Rewind…
              </button>
            )}
          </div>
          {isOpen && (
            <div className="vx-tl-preview">
              {!preview && !err && <span className="muted">Working out what changes…</span>}
              {preview && (
                <>
                  <div className="vx-tl-what">
                    {open.undo
                      ? 'Undoing the rewind puts these files back as they were before it:'
                      : <>Rewinding to before step {c.order} undoes {preview.steps.length === 1 ? 'this step' : `steps ${preview.steps.map(stepOrder).filter(Boolean).join(', ')}`} and changes:</>}
                  </div>
                  {preview.files.map((f) => {
                    // An unsaved tab is what the person sees, so compare against it.
                    const now = unsaved.includes(f.path) ? files[f.path] : f.current;
                    const d = lineDiff(now, f.restored);
                    const edited = open.undo && changed.includes(f.path);
                    return (
                      <div key={f.path}>
                        <div className="vx-tl-filerow">
                          <button className="vx-tl-file" onClick={() => useStore.getState().open(f.path)} title={f.path}>
                            <span className="mono vx-tl-path">{f.path}</span>
                            {edited && <span className="vx-tl-edited">edited since</span>}
                            {f.restored == null ? <span className="vx-tl-del">deleted</span> : now == null ? <span className="vx-tl-add">restored</span> : (
                              <span className="mono"><span className="vx-tl-add">+{d.added}</span> <span className="vx-tl-del">−{d.removed}</span></span>
                            )}
                          </button>
                          <button className="btn ghost xs" onClick={() => setDiff(diff === f.path ? null : f.path)} aria-expanded={diff === f.path}>Diff</button>
                        </div>
                        {diff === f.path && <InlineDiff from={now} to={f.restored} />}
                      </div>
                    );
                  })}
                  {open.undo ? (
                    <>
                      {changed.length > 0 && <div className="vx-tl-warn"><Icon name="dot" size={10} /> {names(changed)} changed after the rewind{unsaved.length ? ' (including unsaved edits)' : ''}. Keep that newer work, or replace it. Replaced edits are saved under refs/veeria/checkpoints first.</div>}
                      <div className="vx-tl-actions">
                        <button className="btn sm ghost" onClick={() => setOpen(null)}>Cancel</button>
                        {changed.length > 0 ? (
                          <>
                            <button className="btn sm ghost" disabled={busy} onClick={() => void undo(c.stepId, 'replace')}>Undo and replace them</button>
                            <button className="btn sm primary" disabled={busy} onClick={() => void undo(c.stepId, 'keep')}><Icon name="undo" size={12} /> Undo, keep my edits</button>
                          </>
                        ) : (
                          <button className="btn sm primary" disabled={busy} onClick={() => void undo(c.stepId, null)}><Icon name="undo" size={12} /> Undo rewind</button>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      {unsaved.length > 0 && <div className="vx-tl-warn"><Icon name="dot" size={10} /> Unsaved edits in {names(unsaved)} are saved first, so undoing the rewind brings them back.</div>}
                      <div className="vx-tl-warn muted">Changes made outside veeria to these files since then are replaced too. You can undo the rewind.</div>
                      <div className="vx-tl-actions">
                        <button className="btn sm ghost" onClick={() => setOpen(null)}>Cancel</button>
                        <button className="btn sm primary" disabled={busy} onClick={() => void rewind(c.stepId)}><Icon name="undo" size={12} /> Rewind</button>
                      </div>
                    </>
                  )}
                </>
              )}
              {err && <div className="vx-tl-err">{err}</div>}
            </div>
          )}
        </div>
        );
      })}
    </div>
  );
}
