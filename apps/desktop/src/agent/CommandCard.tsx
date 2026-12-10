import { useLayoutEffect, useRef, useState } from 'react';
import type { CommandRun } from '@veeria/contracts';
import { useStore } from '../state/store';
import { Icon } from '../shell/Icon';

/**
 * A command the agent asked to run (VEE-032). Nothing runs until the person approves this exact
 * command; blocked ones never run. Output streams into a read-only terminal-style area.
 */

const STATUS: Record<CommandRun['status'], string> = {
  pending: 'Waiting for you',
  blocked: 'Blocked',
  rejected: 'Declined',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
  'timed-out': 'Timed out after 10 minutes',
};

function duration(ms?: number) {
  if (ms == null) return '';
  return ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export function CommandCard({ run, out }: { run: CommandRun; out: string }) {
  const [note, setNote] = useState('');
  const [declining, setDeclining] = useState(false);
  const ended = run.status === 'done' || run.status === 'failed' || run.status === 'cancelled' || run.status === 'timed-out';
  const text = out || run.outputTail || '';
  const [open, setOpen] = useState(true);
  const box = useRef<HTMLPreElement>(null);
  const stick = useRef(true);
  useLayoutEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [text]);
  const st = useStore.getState;
  const tone = run.status === 'pending' ? 'lamp' : run.status === 'blocked' || run.status === 'failed' || run.status === 'timed-out' ? 'bad' : '';

  return (
    <div className={`card vx-block vx-cmd ${tone}`} role="group" aria-label={`Command: ${run.command}`}>
      <div className="vx-block-head">
        <span className="vx-block-title">{run.status === 'blocked' ? 'veeria won’t run this command' : run.status === 'pending' ? 'veeria wants to run a command' : 'Command'}</span>
        <span className={`vx-cmd-status ${run.status}`}>
          {run.status === 'running' && <Icon name="spin" size={12} spin />}
          {STATUS[run.status]}
          {ended && run.exitCode != null && ` · exit ${run.exitCode}`}
          {ended && run.durationMs != null && ` · ${duration(run.durationMs)}`}
        </span>
      </div>
      <pre className="vx-cmd-line mono"><span className="muted">$ </span>{run.command}</pre>
      <div className="vx-cmd-meta muted">
        {run.cwd ? <>in <span className="mono">{run.cwd}</span></> : 'in the project folder'}
        {run.reason && <> · {run.reason}</>}
      </div>
      {run.status === 'blocked' && run.blockedReason && <p className="vx-cmd-why">{run.blockedReason}</p>}

      {run.status === 'pending' && !declining && (
        <div className="vx-block-actions">
          <button className="btn primary sm" onClick={() => st().answerCommand(run.id, true)}>
            <Icon name="play" size={12} /> Run it
          </button>
          <button className="btn ghost sm" onClick={() => setDeclining(true)}>Decline…</button>
          <span className="muted vx-cmd-hint">Runs once, exactly as shown. Typing a message declines it.</span>
        </div>
      )}
      {run.status === 'pending' && declining && (
        <form className="vx-cmd-decline" onSubmit={(e) => { e.preventDefault(); st().answerCommand(run.id, false, note); }}>
          <input className="vx-input" autoFocus aria-label="Why not, or what to run instead (optional)" placeholder="Why not, or what to run instead (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn sm" type="submit">Decline</button>
          <button className="btn ghost sm" type="button" onClick={() => setDeclining(false)}>Back</button>
        </form>
      )}

      {(run.status === 'running' || (ended && text)) && (
        <>
          {ended && (
            <button className="vx-link vx-cmd-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {open ? 'Hide output' : 'Show output'}
            </button>
          )}
          {open && (
            <pre
              ref={box}
              className="vx-cmd-out mono"
              tabIndex={0}
              aria-label="Command output"
              onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 16; }}
            >
              {text || <span className="muted">Waiting for output…</span>}
            </pre>
          )}
        </>
      )}
      {run.status === 'running' && (
        <div className="vx-block-actions">
          <button className="btn sm" onClick={() => st().cancelCommand(run.id)}><Icon name="close" size={12} /> Stop</button>
        </div>
      )}
    </div>
  );
}
