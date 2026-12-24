import { useEffect, useState } from 'react';
import { useStore, stepHunks, projectId, dirtyPaths } from '../state/store';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { git, useGit, isStaged, isUnstaged, label, planMessage, type GitFile, type GitStatus, type SyncOp } from './git';
import { PullRequest } from './PullRequest';
import { FilesCatchUp, PullCatchUp } from '../learn/CatchUpCard';
import { showChord } from '../commands/registry';

export const DIFF_PREFIX = 'diff://';

const COLORS: Record<string, string> = { M: 'var(--accent-text)', A: 'var(--added)', U: 'var(--added)', D: 'var(--removed)', R: 'var(--accent-text)' };

/** Like the core's review lock: a file with a step in review can't be thrown away under veeria. */
function reviewLock(plan: ReturnType<typeof useStore.getState>['plan']): string | null {
  return plan?.steps.find((x) => x.status === 'reviewing' || x.status === 'proposed')?.file ?? null;
}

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
  const inReview = reviewLock(plan);

  const files = status?.files ?? [];
  const staged = files.filter(isStaged);
  const unstaged = files.filter(isUnstaged);
  const op = async (fn: () => Promise<unknown>) => {
    setOpErr(null);
    try { await fn(); } catch (e) { setOpErr(String(e)); }
    await useGit.getState().refresh();
  };
  const discard = (paths: string[]) => op(async () => {
    // Check the review lock again now: a step may have reached review since the confirmation opened.
    const locked = reviewLock(useStore.getState().plan);
    if (locked && paths.includes(locked)) throw new Error(`veeria is reviewing a step in ${locked}, so its changes can't be discarded right now.`);
    await git.discard(paths);
    // The person asked for the last committed text, so open buffers drop their edits too, and
    // deleted (never committed) files leave the editor so a later save can't bring them back.
    const gone: string[] = [];
    for (const p of paths) {
      const st = useStore.getState();
      if (st.saved[p] == null || !st.core) continue;
      try { st.setDisk(p, (await call('fs_read', { projectId: projectId(), path: p })) as string); } catch (e) { if (/os error 2\b|not found|no such file/i.test(String(e))) gone.push(p); }
    }
    if (gone.length) useStore.getState().forgetPaths(gone);
    await useStore.getState().loadTree();
  });
  const commit = async () => {
    if (!msg.trim() || busy) return;
    // Like most editors: with nothing staged, commit every change.
    const all = staged.length === 0;
    if (all && unstaged.length === 0) return;
    setBusy(true); setOpErr(null);
    try {
      // Git reads from disk, so save first. A file with a disk conflict, or a save that fails,
      // stops the commit: the message and every draft stay as they are (VEE-074).
      const st = useStore.getState();
      const dirty = dirtyPaths(st);
      const conflicted = dirty.filter((p) => st.conflicts[p] != null);
      if (conflicted.length) throw new Error(`Nothing was committed. ${conflicted.map((p) => p.split('/').pop()).join(', ')} changed on disk while you had unsaved edits: load the disk version or keep yours first.`);
      const bad = (await Promise.all(dirty.map((p) => st.saveFile(p)))).filter((r) => !r.ok);
      if (bad.length) throw new Error(`Nothing was committed. ${bad.map((r) => (r.ok ? '' : r.message)).join(' ')}`);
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
            <FilesCatchUp files={(staged.length ? staged : unstaged).map((f) => f.path)} scope="this commit" note="You can commit without it." />
            <button className="btn primary sm" disabled={!msg.trim() || busy || files.length === 0} onClick={() => void commit()}>
              {busy ? 'Committing…' : staged.length ? 'Commit staged' : 'Commit all'} <kbd>{showChord('mod+enter')}</kbd>
            </button>
            {note && <span className="muted vx-scm-note"><Icon name="check" size={12} color="var(--added)" /> {note}</span>}
            {opErr && <span className="vx-scm-err">{opErr}</span>}
          </div>
          {status && <SyncBar status={status} onError={setOpErr} />}
          {status && <PullRequest status={status} />}
          <PullCatchUp besides={(staged.length ? staged : unstaged).map((f) => f.path)} />
          {staged.length > 0 && (
            <FileGroup title="Staged" files={staged} staged onAll={() => void op(() => git.unstage(staged.map((f) => f.path)))} onOne={(f) => void op(() => git.unstage([f.path]))} />
          )}
          <FileGroup
            title="Changes" files={unstaged} staged={false} locked={inReview}
            onAll={() => void op(() => git.stage(unstaged.map((f) => f.path)))} onOne={(f) => void op(() => git.stage([f.path]))}
            onDiscard={(paths) => void discard(paths)}
          />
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

function FileGroup({ title, files, staged, onAll, onOne, onDiscard, locked }: {
  title: string; files: GitFile[]; staged: boolean; onAll: () => void; onOne: (f: GitFile) => void;
  onDiscard?: (paths: string[]) => void; locked?: string | null;
}) {
  // Discarding can't be undone, so it asks once, in place: one file, or every change.
  const [ask, setAsk] = useState<{ kind: 'all' } | { kind: 'file'; path: string } | null>(null);
  const free = files.filter((f) => f.path !== locked).map((f) => f.path);
  // A file that becomes locked for review while its confirmation is open loses the confirmation.
  useEffect(() => { if (ask?.kind === 'file' && ask.path === locked) setAsk(null); }, [ask, locked]);
  const confirm = (what: string, paths: string[]) => (
    <div className="vx-scm-confirm" role="group" aria-label="Confirm discard">
      <span>{what}</span>
      <span style={{ flex: 1 }} />
      <button className="btn sm danger" onClick={() => { setAsk(null); onDiscard!(paths); }}>Discard</button>
      <button className="btn ghost sm" autoFocus onClick={() => setAsk(null)}>Cancel</button>
    </div>
  );
  return (
    <>
      <div className="vx-scm-group">
        <span>{title}</span>
        <span className="muted mono">{files.length}</span>
        <span style={{ flex: 1 }} />
        {onDiscard && free.length > 0 && <button className="btn ghost xs vx-scm-all" onClick={() => setAsk({ kind: 'all' })}>Discard all</button>}
        {files.length > 0 && <button className="btn ghost xs vx-scm-all" onClick={onAll}>{staged ? 'Unstage all' : 'Stage all'}</button>}
      </div>
      {ask?.kind === 'all' && confirm(`Throw away changes to ${free.length} file${free.length === 1 ? '' : 's'}? New files are deleted. This can't be undone.`, free)}
      {files.length === 0 && !staged && <p className="muted vx-scm-empty">No changes since the last commit.</p>}
      {files.map((f) => {
        const l = label(f, staged);
        const name = f.path.split('/').pop();
        const dir = f.path.split('/').slice(0, -1).join('/');
        return (
          <div key={f.path}>
          <div
            className="vx-tree-row vx-scm-row"
            role="button"
            tabIndex={0}
            aria-label={`Open changes to ${f.path}`}
            onClick={() => useStore.getState().open(DIFF_PREFIX + f.path)}
            onKeyDown={(e) => {
              // The row's own Enter or Space opens the diff; keys on its buttons are theirs.
              if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
              e.preventDefault();
              useStore.getState().open(DIFF_PREFIX + f.path);
            }}
            title={f.from ? `${f.from} → ${f.path}` : f.path}
          >
            <span className={`vx-ellipsis ${l === 'D' ? 'vx-scm-deleted' : ''}`}>{name}</span>
            <span className="muted vx-scm-dir">{dir}</span>
            <span style={{ flex: 1 }} />
            {onDiscard && (
              <button
                className="btn ghost icon xs vx-scm-act"
                disabled={f.path === locked}
                title={f.path === locked ? 'veeria is reviewing a step in this file' : 'Discard changes'}
                aria-label={`Discard changes to ${name}`}
                onClick={(e) => { e.stopPropagation(); setAsk({ kind: 'file', path: f.path }); }}
              >
                <Icon name="undo" size={12} />
              </button>
            )}
            <button className="btn ghost icon xs vx-scm-act" title={staged ? 'Unstage' : 'Stage'} aria-label={staged ? `Unstage ${name}` : `Stage ${name}`} onClick={(e) => { e.stopPropagation(); onOne(f); }}>
              <Icon name={staged ? 'x' : 'plus'} size={12} />
            </button>
            <span className="mono vx-scm-letter" style={{ color: COLORS[l] ?? 'var(--text-3)' }}>{l}</span>
          </div>
          {ask?.kind === 'file' && ask.path === f.path && confirm(l === 'U' ? `Delete ${name}? It was never committed, so this can't be undone.` : `Throw away your changes to ${name}? This can't be undone.`, [f.path])}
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

/** Where this branch stands against its remote, with pull, push and fetch. */
function SyncBar({ status, onError }: { status: GitStatus; onError: (e: string | null) => void }) {
  const [busy, setBusy] = useState<SyncOp | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (!status.remotes.length || !status.branch) return null;
  const run = async (op: SyncOp) => {
    setBusy(op); onError(null); setDone(null);
    try {
      await git.sync(op);
      setDone(op === 'pull' ? 'Pulled' : op === 'push' ? (status.upstream ? 'Pushed' : 'Published') : 'Fetched');
      setTimeout(() => setDone(null), 2500);
      if (op === 'pull') {
        const st = useStore.getState();
        await st.loadTree();
        // Every cached file, open or not: closed ones keep their text and the watcher skips ignored paths.
        await st.checkDisk(Object.keys(useStore.getState().saved));
      }
    } catch (e) {
      onError(String(e).replace(/^Error: /, ''));
    } finally {
      setBusy(null);
      await useGit.getState().refresh();
    }
  };
  const where = status.upstream
    ? [status.behind && `${status.behind} to pull`, status.ahead && `${status.ahead} to push`].filter(Boolean).join(' · ') || 'Up to date'
    : 'Not on the remote yet';
  return (
    <div className="vx-scm-sync">
      <span className="vx-scm-sync-state" title={status.upstream ? `Tracking ${status.upstream}` : `Remote: ${status.remotes[0]}`}>{busy ? `${{ fetch: 'Fetching', pull: 'Pulling', push: status.upstream ? 'Pushing' : 'Publishing' }[busy]}…` : done ?? where}</span>
      {status.upstream ? (
        <>
          <button className="btn ghost xs" disabled={!!busy} onClick={() => void run('fetch')} title="Check the remote for new commits">Fetch</button>
          <button className="btn ghost xs" disabled={!!busy} onClick={() => void run('pull')} title="Fast-forward only: never makes a merge commit">Pull{status.behind ? ` ${status.behind}` : ''}</button>
          <button className={`btn xs ${status.ahead ? '' : 'ghost'}`} disabled={!!busy || !status.ahead} onClick={() => void run('push')}>Push{status.ahead ? ` ${status.ahead}` : ''}</button>
        </>
      ) : (
        <button className="btn xs" disabled={!!busy} onClick={() => void run('push')}>Publish branch</button>
      )}
    </div>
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
