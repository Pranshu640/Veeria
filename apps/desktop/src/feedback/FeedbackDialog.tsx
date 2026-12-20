import { Component, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useFeedback, buildReport, issueUrl, markCrashesSeen, recordError, type FeedbackKind } from './report';
import { openExternal } from '../core/external';
import { Icon } from '../shell/Icon';

/** Send feedback (VEE-067): the person writes what happened, sees exactly what the report
 *  holds, and opens it as a GitHub issue or copies it. Nothing is sent by veeria itself. */
export function FeedbackDialog() {
  const { open, crash, hide, recent } = useFeedback();
  const [kind, setKind] = useState<FeedbackKind>('bug');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [diag, setDiag] = useState(true);
  const [preview, setPreview] = useState('');
  // The preview belongs to the newest inputs only; Copy and Send wait until it does.
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState('');
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const gen = useRef(0);

  useEffect(() => {
    if (!open) return;
    setNote('');
    if (crash) { setKind('bug'); setTitle((t) => t || 'veeria closed unexpectedly'); }
    // Focus moves into the dialog and goes back to whatever opened it on close.
    const opener = document.activeElement as HTMLElement | null;
    setTimeout(() => area.current?.focus(), 0);
    return () => { if (opener?.isConnected) opener.focus(); };
  }, [open, crash]);
  useEffect(() => {
    if (!open) return;
    const mine = ++gen.current;
    setReady(false);
    void buildReport(kind, text, diag, crash)
      .catch(async (e: unknown) => {
        // Diagnostics are extra: without them the person can still send what they wrote.
        const plain = await buildReport(kind, text, false, null);
        return `${plain}\n\n(veeria could not add diagnostics: ${e instanceof Error ? e.message : String(e)})`;
      })
      .then((r) => {
        if (mine !== gen.current) return;
        setPreview(r);
        setReady(true);
      });
  }, [open, kind, text, diag, crash, recent]);
  if (!open) return null;

  const toClipboard = async () => {
    try { await navigator.clipboard.writeText(preview); return true; } catch { return false; }
  };
  const copy = async () => {
    setNote(await toClipboard()
      ? 'Copied. Paste it wherever you talk to the veeria team.'
      : 'Could not copy. Open "See exactly what will be sent", select the text and copy it, or try again.');
  };
  const send = async () => {
    const { url, cut } = issueUrl(kind, title.trim(), preview);
    const copied = cut ? await toClipboard() : false;
    let opened = false;
    try { opened = await openExternal(url); } catch { opened = false; }
    if (!opened) {
      setNote(copied ? 'Could not open the browser. The report is on your clipboard: paste it into a new issue on GitHub.'
        : 'Could not open the browser. Use Copy report and paste it into a new issue on GitHub.');
      return;
    }
    setNote(!cut ? 'Opened GitHub in your browser. Check it there, then submit.'
      : copied ? 'Opened GitHub. The report was long, so the full text is on your clipboard too.'
      : 'Opened GitHub with a shortened report. Copying the full text failed: use Copy report, or copy it from the preview.');
  };
  // Tab stays inside the dialog while it is open.
  const trap = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { hide(); return; }
    if (e.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>('button:not([disabled]), input, textarea, summary, [tabindex]:not([tabindex="-1"])')];
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  return (
    <div className="vx-picker-scrim vx-fb-scrim" onMouseDown={(e) => e.target === e.currentTarget && hide()} onKeyDown={trap}>
      <div ref={box} className="vx-fb card" role="dialog" aria-modal="true" aria-label="Send feedback">
        <div className="vx-fb-head">
          <h2>{crash ? 'Report a crash' : 'Send feedback'}</h2>
          <button className="btn ghost icon sm" aria-label="Close" onClick={hide}><Icon name="x" size={14} /></button>
        </div>
        {crash && <p className="muted vx-fb-lede">veeria closed unexpectedly last time. The crash report below stays on this computer unless you send it.</p>}
        <div className="vx-seg" role="radiogroup" aria-label="Kind of feedback">
          {(['bug', 'idea', 'other'] as const).map((k) => (
            <button key={k} role="radio" aria-checked={kind === k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
              {k === 'bug' ? 'Something broke' : k === 'idea' ? 'Idea' : 'Other'}
            </button>
          ))}
        </div>
        <input className="vx-input" aria-label="Title" placeholder="Short title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea
          ref={area}
          className="vx-input vx-fb-text"
          aria-label="What happened"
          placeholder={kind === 'bug' ? 'What did you do, what did you expect, and what happened instead?' : 'Tell us what you have in mind.'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <label className="vx-fb-check">
          <input type="checkbox" checked={diag} onChange={(e) => setDiag(e.target.checked)} />
          Include version, OS{crash ? ', the crash report' : ''} and errors from this session
        </label>
        <details className="vx-fb-preview">
          <summary>See exactly what will be sent</summary>
          <pre className="mono">{preview}</pre>
        </details>
        <p className="muted vx-fb-small">Your code and files are never included. Opening GitHub needs a free account; Copy works anywhere.</p>
        {note && <p className="vx-fb-note" role="status">{note}</p>}
        <div className="vx-fb-actions">
          <button className="btn sm" disabled={!ready} onClick={() => void copy()}>Copy report</button>
          <button className="btn sm primary" disabled={!ready || (!text.trim() && !crash)} onClick={() => void send()}>Open as GitHub issue</button>
        </div>
      </div>
    </div>
  );
}

/** Offered once on start when the app crashed last time. */
export function CrashNotice() {
  const pending = useFeedback((s) => s.pending);
  if (!pending.length) return null;
  // The reports count as seen only once the person answered the notice.
  const dismiss = () => { markCrashesSeen(pending); useFeedback.setState({ pending: [] }); };
  return (
    <div className="vx-crash-note card" role="alert">
      <Icon name="ask" size={14} />
      <span>veeria closed unexpectedly last time. Want to send the crash report?</span>
      <button className="btn sm primary" onClick={() => { useFeedback.getState().show(pending[0]); dismiss(); }}>Review report</button>
      <button className="btn sm ghost" onClick={dismiss}>Not now</button>
    </div>
  );
}

/** Catches a render crash so the window shows a way out instead of going blank. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: { componentStack?: string | null }) {
    recordError(`Render crash: ${error.message}`, `${error.stack ?? ''}\n${info.componentStack ?? ''}`);
  }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="vx-crashed">
        <h1>Something went wrong</h1>
        <p className="muted">veeria hit an error and couldn't draw this window. Your files are safe; unsaved edits may be lost.</p>
        <pre className="mono">{error.message}</pre>
        <div className="vx-fb-actions">
          <button className="btn primary" onClick={() => location.reload()}>Reload veeria</button>
          <button className="btn" onClick={() => useFeedback.getState().show({ name: 'this session', at: Date.now(), text: `${error.message}\n\n${error.stack ?? ''}` })}>Report it</button>
        </div>
        <FeedbackDialog />
      </div>
    );
  }
}
