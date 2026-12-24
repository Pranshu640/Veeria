import { useEffect, useRef, useState } from 'react';
import type { Worktree } from '@veeria/contracts';
import { useStore } from '../state/store';
import { useParallel } from '../state/parallel';
import { Icon } from '../shell/Icon';
import '../styles/parallel.css';

const files = (n: number) => `${n} changed file${n === 1 ? '' : 's'}`;
const line = (w: Worktree) => (w.status === 'awaiting-you' ? 'Needs you' : w.status === 'working' ? 'Working' : w.changed ? files(w.changed) : 'No changes yet');

/** Tasks that run beside this one, each in its own copy of the project. */
export function Parallel() {
  const project = useStore((s) => s.project);
  const { list, busy, asking, error, note } = useParallel();
  const { show, apply, update, remove, start } = useParallel.getState();
  const [task, setTask] = useState('');
  const [confirm, setConfirm] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (project) void useParallel.getState().refresh(); }, [project?.id]);
  useEffect(() => { if (asking) field.current?.focus(); }, [asking]);
  if (!project) return null;

  const copies = list?.worktrees ?? [];
  const main = list?.main;
  const close = () => { useParallel.setState({ asking: false }); requestAnimationFrame(() => opener.current?.focus()); };
  const go = async () => {
    if (!task.trim() || busy) return;
    if (await start(task.trim())) { setTask(''); useParallel.setState({ asking: false }); }
  };

  return (
    <section className="vx-par" aria-label="Parallel tasks">
      {!asking && (
        <button ref={opener} className="vx-par-new" onClick={() => useParallel.setState({ asking: true })} title="Run a task beside this one, in its own copy of the project">
          <Icon name="branch" size={13} /> New parallel task
        </button>
      )}
      {asking && (
        <form className="vx-par-form" onSubmit={(e) => { e.preventDefault(); void go(); }}>
          <textarea
            ref={field}
            aria-label="What should veeria do in the copy?"
            placeholder="What should veeria do there?"
            rows={3}
            value={task}
            onChange={(e) => setTask(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void go(); }
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
            }}
          />
          <p className="vx-par-hint">It works in a copy of your last commit, on its own branch. Your files here stay as they are.</p>
          <span className="vx-par-btns">
            <button type="submit" className="btn sm primary" disabled={!task.trim() || !!busy}>{busy === 'start' ? 'Making a copy…' : 'Start'}</button>
            <button type="button" className="btn sm ghost" onClick={close}>Cancel</button>
          </span>
        </form>
      )}
      {error && <p className="vx-par-note err" role="alert">{error}</p>}
      {main && copies.length > 0 && (
        <ul className="vx-par-list">
          <li>
            <button className={`vx-par-row ${project.id === main.id ? 'on' : ''}`} aria-current={project.id === main.id || undefined} onClick={() => void show(main.rootPath)}>
              <span className="vx-par-name">{main.name}</span>
              <span className="vx-par-meta">Your project</span>
            </button>
          </li>
          {copies.map((w) => {
            const here = w.id === project.id;
            return (
              <li key={w.id} data-copy={w.id}>
                <button className={`vx-par-row ${here ? 'on' : ''}`} aria-current={here || undefined} title={`${w.name}\nBranch ${w.branch}`} onClick={() => void show(w.rootPath)}>
                  <span className="vx-par-name">{w.name}</span>
                  <span className={`vx-par-meta ${w.status === 'awaiting-you' ? 'wait' : ''}`}>{line(w)}</span>
                </button>
                {here && confirm !== w.id && (
                  <span className="vx-par-btns">
                    <button className="btn sm" disabled={!!busy || !w.changed} onClick={() => void apply(w)}>{busy === 'apply' ? 'Bringing…' : `Bring changes into ${main.name}`}</button>
                    <button className="btn sm ghost" disabled={!!busy} onClick={() => void update(w)}>{busy === 'update' ? 'Getting…' : `Get ${main.name}'s changes`}</button>
                    <button className="btn sm ghost" disabled={!!busy} onClick={() => setConfirm(w.id)}>Remove copy</button>
                  </span>
                )}
                {here && confirm === w.id && (
                  <div className="vx-par-confirm" role="alertdialog" aria-label={`Remove ${w.name}?`}>
                    <p>{w.changed ? `${files(w.changed)} would be lost: ${main.name} doesn't have them.` : `Remove this copy? ${main.name} has everything from it.`}</p>
                    <span className="vx-par-btns">
                      <button className="btn sm danger" autoFocus disabled={!!busy} onClick={() => { setConfirm(null); void remove(w, w.changed > 0); }}>{w.changed ? 'Remove and lose them' : 'Remove'}</button>
                      <button className="btn sm ghost" onClick={() => setConfirm(null)}>Cancel</button>
                    </span>
                  </div>
                )}
                {note?.id === w.id && <p className="vx-par-note" role="status">{note.text}</p>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
