import { useEffect, useState } from 'react';
import { useStore, stepHunks } from '../state/store';
import { Icon } from '../shell/Icon';
import { git, useGit, isStaged, isUnstaged, label, planMessage, type GitFile } from './git';

export const DIFF_PREFIX = 'diff://';

const COLORS: Record<string, string> = { M: 'var(--accent-text)', A: 'var(--added)', U: 'var(--added)', D: 'var(--removed)', R: 'var(--accent-text)' };

export function SourceControl() {
  const status = useGit((s) => s.status);
  const log = useGit((s) => s.log);
  const error = useGit((s) => s.error);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [opErr, setOpErr] = useState<string | null>(null);
  useEffect(() => { void useGit.getState().refresh(); }, []);
  const draft = useGit((s) => s.draft);
  useEffect(() => { if (draft) { setMsg(draft); useGit.setState({ draft: null }); } }, [draft]);
  const plan = useStore((s) => s.plan);
  const applied = plan?.steps.filter((x) => x.status === 'applied').length ?? 0;

  const files = status?.files ?? [];
  const staged = files.filter(isStaged);
  const unstaged = files.filter(isUnstaged);
  const op = async (fn: () => Promise<unknown>) => {
    setOpErr(null);
    try { await fn(); } catch (e) { setOpErr(String(e)); }
    await useGit.getState().refresh();
  };
  const commit = async () => {
    if (!msg.trim() || busy) return;
    // Like most editors: with nothing staged, commit every change.
    const all = staged.length === 0;
    if (all && unstaged.length === 0) return;
    setBusy(true); setOpErr(null);
    try {
      // veeria and the editor read from disk, so save first.
      const st = useStore.getState();
      await Promise.all(Object.keys(st.files).filter((p) => st.saved[p] != null && st.files[p] !== st.saved[p]).map((p) => st.saveFile(p)));
      const hash = await git.commit(msg.trim(), all);
      setMsg('');
      setNote(`Committed ${hash}`);
      setTimeout(() => setNote(null), 2500);
    } catch (e) {
      setOpErr(String(e));
    } finally {
      setBusy(false);
      await useGit.getState().refresh();
    }
  };

  return (
    <div className="vx-scm">
      <PlanSection />
      <div className="vx-side-head vx-scm-head">
        <span>Source control</span>
        <span style={{ flex: 1 }} />
        {status && <BranchSwitcher branch={status.branch} ahead={status.ahead} behind={status.behind} onError={setOpErr} />}
        <button className="btn ghost icon xs" title="Refresh" aria-label="Refresh git status" onClick={() => void useGit.getState().refresh()}><Icon name="undo" size={13} /></button>
      </div>
      {error ? (
        <p className="muted vx-scm-empty">{/not a git repository/i.test(error) ? 'This folder is not a git repository.' : error}</p>
      ) : (
        <>
          <div className="vx-scm-commit">
            <textarea
              rows={msg.includes('\n') ? Math.min(8, msg.split('\n').length + 1) : 2}
              value={msg}
              onChange={(e) => setMsg(e.target.value)}
              placeholder={staged.length ? `Message for ${staged.length} staged file${staged.length > 1 ? 's' : ''}` : 'Commit message (commits every change)'}
              spellCheck
              onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); void commit(); } }}
            />
            {!msg && plan && applied > 0 && files.length > 0 && (
              <button className="btn ghost sm vx-scm-suggest" onClick={() => setMsg(planMessage(plan))}>
                <Icon name="edit" size={12} /> Use veeria's plan as the message
              </button>
            )}
            <button className="btn primary sm" disabled={!msg.trim() || busy || files.length === 0} onClick={() => void commit()}>
              {busy ? 'Committing…' : staged.length ? 'Commit staged' : 'Commit all'} <kbd>⌘↵</kbd>
            </button>
            {note && <span className="muted vx-scm-note"><Icon name="check" size={12} color="var(--added)" /> {note}</span>}
            {opErr && <span className="vx-scm-err">{opErr}</span>}
          </div>
          {staged.length > 0 && (
            <FileGroup title="Staged" files={staged} staged onAll={() => void op(() => git.unstage(staged.map((f) => f.path)))} onOne={(f) => void op(() => git.unstage([f.path]))} />
          )}
          <FileGroup title="Changes" files={unstaged} staged={false} onAll={() => void op(() => git.stage(unstaged.map((f) => f.path)))} onOne={(f) => void op(() => git.stage([f.path]))} />
          {log.length > 0 && (
            <>
              <div className="vx-scm-group">History</div>
              {log.slice(0, 15).map((c) => (
                <div key={c.hash} className="vx-scm-log" title={`${c.hash} · ${c.author}`}>
                  <span className="mono muted">{c.hash}</span>
                  <span className="vx-ellipsis">{c.subject}</span>
                  <span className="muted vx-scm-ago">{ago(c.at)}</span>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );
}

function FileGroup({ title, files, staged, onAll, onOne }: { title: string; files: GitFile[]; staged: boolean; onAll: () => void; onOne: (f: GitFile) => void }) {
  return (
    <>
      <div className="vx-scm-group">
        <span>{title}</span>
        <span className="muted mono">{files.length}</span>
        <span style={{ flex: 1 }} />
        {files.length > 0 && <button className="btn ghost xs vx-scm-all" onClick={onAll}>{staged ? 'Unstage all' : 'Stage all'}</button>}
      </div>
      {files.length === 0 && !staged && <p className="muted vx-scm-empty">No changes since the last commit.</p>}
      {files.map((f) => {
        const l = label(f, staged);
        const name = f.path.split('/').pop();
        const dir = f.path.split('/').slice(0, -1).join('/');
        return (
          <div key={f.path} className="vx-tree-row vx-scm-row" onClick={() => useStore.getState().open(l === 'D' ? DIFF_PREFIX + f.path : DIFF_PREFIX + f.path)} title={f.from ? `${f.from} → ${f.path}` : f.path}>
            <span className={`vx-ellipsis ${l === 'D' ? 'vx-scm-deleted' : ''}`}>{name}</span>
            <span className="muted vx-scm-dir">{dir}</span>
            <span style={{ flex: 1 }} />
            <button className="btn ghost icon xs vx-scm-act" title={staged ? 'Unstage' : 'Stage'} aria-label={staged ? `Unstage ${name}` : `Stage ${name}`} onClick={(e) => { e.stopPropagation(); onOne(f); }}>
              <Icon name={staged ? 'x' : 'plus'} size={12} />
            </button>
            <span className="mono vx-scm-letter" style={{ color: COLORS[l] ?? 'var(--text-3)' }}>{l}</span>
          </div>
        );
      })}
    </>
  );
}

function BranchSwitcher({ branch, ahead, behind, onError }: { branch: string; ahead: number; behind: number; onError: (e: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<{ name: string; current: boolean }[]>([]);
  const [draft, setDraft] = useState('');
  useEffect(() => {
    if (!open) return;
    void git.branches().then(setList).catch((e) => onError(String(e)));
    const close = () => setOpen(false);
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async (name: string, create: boolean) => {
    setOpen(false);
    onError(null);
    try { await git.checkout(name, create); } catch (e) { onError(String(e)); }
    await useGit.getState().refresh();
    await useStore.getState().loadTree();
  };
  return (
    <span className="vx-branch-wrap">
      <button className="muted mono vx-scm-branch" title="Switch branch" onClick={() => setOpen(!open)}>
        <Icon name="branch" size={11} /> {branch || 'detached'}{ahead ? ` ↑${ahead}` : ''}{behind ? ` ↓${behind}` : ''}
      </button>
      {open && (
        <div className="vx-menu card vx-branch-menu" onPointerDown={(e) => e.stopPropagation()}>
          <input
            className="vx-input mono"
            autoFocus
            value={draft}
            placeholder="New branch name"
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value.replace(/\s+/g, '-'))}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && draft.trim()) void go(draft.trim(), true); if (e.key === 'Escape') setOpen(false); }}
          />
          <div className="vx-menu-note muted">Enter creates it from here. Or switch to:</div>
          {list.map((b) => (
            <button key={b.name} className="vx-menu-item" disabled={b.current} onClick={() => void go(b.name, false)}>
              <span className="mono">{b.name}</span>{b.current && <Icon name="check" size={12} />}
            </button>
          ))}
        </div>
      )}
    </span>
  );
}

/** veeria's current plan, one row per step, above git. */
function PlanSection() {
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  if (!plan) return null;
  return (
    <>
      <div className="vx-side-head">veeria's plan</div>
      {plan.steps.map((st) => {
        const hs = stepHunks(hunks, st.id).filter((h) => h.tier !== 'mechanical');
        const open = hs.filter((h) => h.decision === 'pending').length;
        return (
          <div key={st.id} className="vx-tree-row" onClick={() => useStore.getState().open(st.file)} style={{ paddingLeft: 12 }}>
            <span className="mono muted" style={{ width: 16 }}>{st.order}</span>
            <span className="vx-ellipsis">{st.file.split('/').pop()}</span>
            <span className="vx-tree-badge" style={{ color: st.status === 'applied' ? 'var(--added)' : open ? 'var(--accent-text)' : 'var(--text-4)' }}>
              {st.status === 'applied' ? 'applied' : st.status === 'reviewing' ? (st.mode === 'coach' ? 'yours' : `${open} open`) : 'planned'}
            </span>
          </div>
        );
      })}
      <div style={{ height: 12 }} />
    </>
  );
}

function ago(sec: number) {
  const d = Date.now() / 1000 - sec;
  if (d < 60) return 'now';
  if (d < 3600) return `${Math.floor(d / 60)}m`;
  if (d < 86400) return `${Math.floor(d / 3600)}h`;
  if (d < 86400 * 30) return `${Math.floor(d / 86400)}d`;
  return new Date(sec * 1000).toLocaleDateString();
}
