import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore, saveBeforeSend, setSaveBeforeSend } from '../state/store';
import { useQueue } from '../state/queue';
import { answerLeave } from '../state/workspace';

const names = (files: string[], max = 4) => {
  const shown = files.slice(0, max).map((p) => p.split('/').pop());
  return files.length > max ? `${shown.join(', ')} and ${files.length - max} more` : shown.join(', ');
};
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Before a project switch or a restart with unsaved files: save, discard or cancel (VEE-074). */
export function LeaveDialog() {
  const ask = useStore((s) => s.leaveAsk);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ask) box.current?.querySelector<HTMLElement>('button.primary')?.focus(); }, [ask?.go]);
  if (!ask) return null;
  const project = useStore.getState().project?.name ?? 'this project';
  const trap = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { void answerLeave('cancel'); return; }
    if (e.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>('button:not([disabled])')];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  return (
    <div className="vx-picker-scrim vx-fb-scrim" onMouseDown={(e) => e.target === e.currentTarget && void answerLeave('cancel')} onKeyDown={trap}>
      <div ref={box} className="vx-fb card vx-leave" role="alertdialog" aria-modal="true" aria-labelledby="vx-leave-title" data-testid="leave-dialog">
        <div className="vx-fb-head"><h2 id="vx-leave-title">Save changes in {project}?</h2></div>
        <p className="muted vx-fb-lede">{plural(ask.files.length, 'file')} {ask.files.length === 1 ? 'has' : 'have'} unsaved edits: <span className="mono">{names(ask.files)}</span>. {ask.restart ? 'Restarting' : 'Switching projects'} closes them.</p>
        {ask.error && <p className="vx-fb-note vx-unsaved-err" role="alert">{ask.error}</p>}
        <div className="vx-fb-actions">
          <button className="btn sm ghost" disabled={ask.busy} onClick={() => void answerLeave('cancel')}>Cancel</button>
          <span style={{ flex: 1 }} />
          <button className="btn sm" disabled={ask.busy} onClick={() => void answerLeave('discard')}>Discard and {ask.restart ? 'restart' : 'switch'}</button>
          <button className="btn sm primary" disabled={ask.busy} onClick={() => void answerLeave('save')}>{ask.busy ? 'Saving…' : ask.restart ? 'Save and restart' : 'Save and switch'}</button>
        </div>
      </div>
    </div>
  );
}

/** Shown above the composer when a message would go out with unsaved files (VEE-074). */
export function SendAskCard() {
  const ask = useStore((s) => s.sendAsk);
  const [always, setAlways] = useState(saveBeforeSend() === 'always');
  if (!ask) return null;
  const { send } = useStore.getState();
  const savable = ask.files.filter((f) => !ask.conflicted.includes(f));
  const go = (save: 'save' | 'skip') => {
    if (save === 'save') setSaveBeforeSend(always ? 'always' : 'ask');
    void send(ask.text, { save, queued: ask.queued });
  };
  const cancel = () => {
    const { threadId } = useStore.getState();
    if (ask.queued && threadId) useQueue.getState().putBack(threadId, ask.queued, 'You have unsaved files.');
    useStore.setState({ sendAsk: null });
  };
  return (
    <div className="vx-send-ask" role="group" aria-label="Unsaved files" data-testid="send-ask">
      <p>
        veeria reads files from disk. {savable.length > 0 && <>{plural(savable.length, 'file')} {savable.length === 1 ? 'has' : 'have'} unsaved edits: <span className="mono">{names(savable)}</span>. </>}
        {ask.conflicted.length > 0 && <><span className="mono">{names(ask.conflicted)}</span> changed on disk while you were editing, so {ask.conflicted.length === 1 ? 'it is' : 'they are'} not saved: veeria sees the disk version until you choose one. </>}
      </p>
      {ask.error && <p className="vx-unsaved-err" role="alert">{ask.error}</p>}
      <div className="vx-send-ask-row">
        {savable.length > 0 && <button className="btn primary sm" disabled={ask.busy} onClick={() => go('save')}>{ask.busy ? 'Saving…' : `Save ${savable.length === 1 ? 'it' : 'them'} and send`}</button>}
        <button className="btn sm" disabled={ask.busy} onClick={() => go('skip')}>Send without saving</button>
        <button className="btn ghost sm" disabled={ask.busy} onClick={cancel}>Cancel</button>
        {savable.length > 0 && (
          <label className="vx-send-ask-always muted">
            <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} /> Always save before sending
          </label>
        )}
      </div>
    </div>
  );
}
