import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { monaco, languageOf } from '../editor/monaco';
import { useStore } from '../state/store';
import { onEvent } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { sendOrQueue } from '../agent/turns';
import { showChord } from '../commands/registry';
import { blocksOf, markOf, rowsOf, taskChanges, type Block, type Row, type Scope, type TaskFile } from './taskChanges';
import { draftOf, findLine, forgetReview, reviewMessage, textOf, useReview, type ReviewComment } from './comments';
import '../styles/task-review.css';

onEvent((ev) => { if (ev.type === 'thread.deleted') forgetReview(ev.threadId); });

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const clean = (e: unknown) => String(e).replace(/^Error: /, '');
const linesOf = (t?: string) => (t == null ? [] : t.split('\n'));
const fileId = (path: string) => `vx-rv-${encodeURIComponent(path)}`;

/** Where a comment sits in a file's diff now, or null when its line is gone. */
const placeOf = (c: ReviewComment, f?: TaskFile) => (f ? findLine(c, linesOf(c.side === 'now' ? f.now : f.before)) : null);

/** Everything the task changed, file by file, with comments on lines that go to veeria as one message. */
export function TaskReview() {
  const threadId = useStore((s) => s.threadId);
  const plan = useStore((s) => s.plan);
  const theme = useStore((s) => s.theme);
  const [scope, setScope] = useState<Scope>('thread');
  const [data, setData] = useState<{ key: string; files: TaskFile[]; plans: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const draft = useReview(draftOf(threadId));
  const key = `${threadId}:${scope}`;

  // The colours come from the editor's theme, which nothing has set yet when no file is open.
  useEffect(() => monaco.editor.setTheme(theme === 'dark' ? 'veeria-dark' : 'veeria-light'), [theme]);

  const seq = useRef(0);
  const load = useCallback(() => {
    if (!threadId) return;
    const n = ++seq.current;
    taskChanges(threadId, scope)
      .then((r) => { if (n === seq.current) { setData({ key, ...r }); setErr(null); } })
      .catch((e) => { if (n === seq.current) setErr(clean(e)); });
  }, [threadId, scope, key]);

  // A step applied or rewound changes the plan; a file edited anywhere changes what is on disk.
  useEffect(() => { load(); return () => { seq.current++; }; }, [load, plan]);
  const saved = useStore((s) => (data?.files ?? []).map((f) => s.saved[f.path]).join('\0'));
  useEffect(() => {
    const t = setTimeout(load, 150);
    return () => clearTimeout(t);
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const off = onEvent((ev) => { if (ev.type === 'fs.changed') { clearTimeout(t); t = setTimeout(load, 250); } });
    return () => { off(); clearTimeout(t); };
  }, [load]);
  const ready = draft.comments.filter(textOf);
  // The note about the last send goes once there is something new to send, or another thread is open.
  useEffect(() => setSent(null), [threadId]);
  useEffect(() => { if (ready.length) setSent(null); }, [ready.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const files = data?.key === key ? data.files : null;
  const rows = useMemo(() => new Map((files ?? []).map((f) => [f.path, rowsOf(f)])), [files]);
  if (err && !files) return <div className="vx-rv-empty"><p>Couldn't work out what this task changed. {err}</p><button className="btn sm" onClick={load}>Try again</button></div>;
  if (!threadId || !files) return <div className="vx-rv-empty muted">{threadId ? 'Working out what this task changed…' : 'Open a thread to review what it changed.'}</div>;

  const count = (k: Row['kind']) => [...rows.values()].reduce((n, r) => n + (r?.filter((x) => x.kind === k).length ?? 0), 0);
  const viewed = files.filter((f) => draft.viewed[f.path] === markOf(f)).length;
  const lost = draft.comments.filter((c) => !files.some((f) => f.path === c.path));

  return (
    <div className="vx-rv">
      <div className="vx-crumbs">
        <h2 className="vx-rv-title">{plural(files.length, 'file')} changed</h2>
        <span className="mono"><span className="vx-tl-add">+{count('+')}</span> <span className="vx-tl-del">−{count('-')}</span></span>
        {files.length > 0 && <span className="muted">{viewed} of {files.length} viewed</span>}
        <span style={{ flex: 1 }} />
        {(data?.plans ?? 0) > 1 && (
          <div className="vx-seg" role="group" aria-label="Which changes">
            <button className={scope === 'thread' ? 'on' : ''} aria-pressed={scope === 'thread'} onClick={() => setScope('thread')}>Whole thread</button>
            <button className={scope === 'plan' ? 'on' : ''} aria-pressed={scope === 'plan'} onClick={() => setScope('plan')}>Latest plan</button>
          </div>
        )}
      </div>
      <div className="vx-rv-scroll">
        {sent && <p className="vx-rv-note" role="status">{sent}</p>}
        {err && <p className="vx-rv-note" role="alert">Couldn't refresh. {err}</p>}
        {files.length === 0 && <p className="vx-rv-note muted">Nothing to review yet. Each step you apply in this thread adds its changes here.</p>}
        {files.map((f) => (
          <FileDiff key={f.path} file={f} rows={rows.get(f.path) ?? null} threadId={threadId} comments={draft.comments.filter((c) => c.path === f.path)} viewed={draft.viewed[f.path] === markOf(f)} />
        ))}
        {lost.length > 0 && (
          <section className="vx-rv-file">
            <p className="vx-rv-note muted">Comments on files this view no longer shows:</p>
            {lost.map((c) => <CommentCard key={c.id} c={c} threadId={threadId} where={`${c.path}, line ${c.line}`} />)}
          </section>
        )}
      </div>
      {ready.length > 0 && <SendBar key={threadId} threadId={threadId} comments={ready} files={files} onSent={setSent} />}
    </div>
  );
}

function SendBar({ threadId, comments, files, onSent }: { threadId: string; comments: ReviewComment[]; files: TaskFile[]; onSent: (note: string) => void }) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async () => {
    setBusy(true); setErr(null);
    try {
      const how = await sendOrQueue(reviewMessage(comments, note, (c) => placeOf(c, files.find((f) => f.path === c.path))));
      useReview.getState().clear(threadId);
      onSent(how === 'sent' ? `${plural(comments.length, 'comment')} sent to veeria.` : `${plural(comments.length, 'comment')} waiting in the chat. veeria gets ${comments.length === 1 ? 'it' : 'them'} when it is free.`);
      useStore.setState({ agentOpen: true });
    } catch (e) { setErr(clean(e)); setBusy(false); }
  };
  return (
    <div className="vx-rv-send">
      {err && <p className="vx-rv-err" role="alert">Not sent. {err}</p>}
      <div className="vx-rv-send-row">
        {asking ? (
          <>
            <span>Delete {comments.length === 1 ? 'this comment' : `all ${comments.length} comments`}?</span>
            <span style={{ flex: 1 }} />
            <button className="btn sm ghost" onClick={() => setAsking(false)}>Keep</button>
            <button className="btn sm danger" onClick={() => useReview.getState().clear(threadId)}>Delete</button>
          </>
        ) : (
          <>
            <input className="vx-rv-input" aria-label="Overall note" placeholder="Add an overall note (optional)" value={note} onChange={(e) => setNote(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && !busy) void send(); }} />
            <button className="btn sm ghost" disabled={busy} onClick={() => setAsking(true)}>Discard</button>
            <button className="btn sm primary" disabled={busy} onClick={() => void send()}><Icon name="send" size={13} /> Send {plural(comments.length, 'comment')}</button>
          </>
        )}
      </div>
    </div>
  );
}

/** Above this many changed lines a file starts folded, so a lockfile does not bury the rest. */
const LARGE = 800;

function FileDiff({ file, rows, threadId, comments, viewed }: { file: TaskFile; rows: Row[] | null; threadId: string; comments: ReviewComment[]; viewed: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const box = useRef<HTMLElement>(null);
  const added = rows?.filter((r) => r.kind === '+').length ?? 0;
  const removed = rows?.filter((r) => r.kind === '-').length ?? 0;
  const large = added + removed > LARGE;
  const isOpen = open ?? (!viewed && !large);

  const placed = useMemo(() => {
    const at = new Map<string, ReviewComment[]>();
    const gone: ReviewComment[] = [];
    for (const c of comments) {
      const line = placeOf(c, file);
      if (line == null) gone.push(c);
      else at.set(`${c.side}:${line}`, [...(at.get(`${c.side}:${line}`) ?? []), c]);
    }
    return { at, gone };
  }, [comments, file]);
  const on = (r: Row) => [...(r.now != null ? placed.at.get(`now:${r.now}`) ?? [] : []), ...(r.before != null ? placed.at.get(`before:${r.before}`) ?? [] : [])];
  const blocks = useMemo(() => (isOpen && rows ? blocksOf(rows, (r) => on(r).length > 0) : []), [isOpen, rows, placed]); // eslint-disable-line react-hooks/exhaustive-deps
  const html = useColors(file, isOpen && !!rows);

  /** Arrow keys move between the lines' comment buttons, so Tab goes from file to file. */
  const onKey = (e: React.KeyboardEvent) => {
    const cur = (e.target as HTMLElement).closest<HTMLElement>('.vx-rv-add');
    if (!cur || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    const all = [...(box.current?.querySelectorAll<HTMLElement>('.vx-rv-add') ?? [])];
    const to = all[all.indexOf(cur) + (e.key === 'ArrowDown' ? 1 : -1)];
    if (!to) return;
    e.preventDefault();
    to.focus();
  };
  const keyOf = (r: Row) => (r.kind === '-' ? `before:${r.before}` : `now:${r.now}`);
  const refocus = (k: string) => requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(`[data-line="${k}"]`)?.focus());
  const write = (r: Row) => {
    const open = on(r).find((c) => !c.body);
    if (open) { focusBox(open.id); return; }
    const side = r.kind === '-' ? 'before' as const : 'now' as const;
    const id = `c${Date.now()}`;
    useReview.getState().save(threadId, { id, path: file.path, side, line: (side === 'now' ? r.now : r.before)!, code: r.text, body: '', draft: '' });
    focusBox(id);
  };

  let firstButton = true;
  const row = (r: Row) => {
    const k = keyOf(r);
    const label = r.kind === '-' ? `Comment on removed line ${r.before}` : `Comment on line ${r.now}`;
    const code = r.kind === '-' ? html?.before[r.before! - 1] : html?.now[r.now! - 1];
    const tab = firstButton ? 0 : -1;
    firstButton = false;
    return (
      <div key={k}>
        <div className={`vx-rv-row ${r.kind === '+' ? 'add' : r.kind === '-' ? 'del' : ''}`}>
          <span className="vx-rv-n">{r.before}</span>
          <span className="vx-rv-n">{r.now}</span>
          <button className="vx-rv-add" data-line={k} tabIndex={tab} aria-label={label} title={label} onClick={() => write(r)}><Icon name="plus" size={12} /></button>
          <span className="vx-rv-sign" aria-hidden="true">{r.kind}</span>
          {/* Monaco escapes the code it colours. */}
          {code != null ? <code dangerouslySetInnerHTML={{ __html: code }} /> : <code>{r.text}</code>}
        </div>
        {on(r).map((c) => <CommentCard key={c.id} c={c} threadId={threadId} onClose={() => refocus(k)} />)}
      </div>
    );
  };
  const block = (b: Block, i: number) =>
    'rows' in b ? <div key={`r${i}`}>{b.rows.map(row)}</div>
      : shown.has(b.id) ? <div key={`g${b.id}`}>{b.gap.map(row)}</div>
        : <button key={`g${b.id}`} className="vx-rv-gap" onClick={() => setShown(new Set([...shown, b.id]))}>Show {plural(b.gap.length, 'unchanged line')}</button>;

  return (
    <section className="vx-rv-file" id={fileId(file.path)} aria-label={file.path} ref={box}>
      <div className="vx-rv-head">
        <button className="vx-rv-fold" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
          <Icon name={isOpen ? 'chevd' : 'chev'} size={12} />
          <span className="mono vx-rv-path" title={file.path}>{file.path}</span>
        </button>
        {file.before == null ? <span className="tag">new</span> : file.now == null ? <span className="tag">deleted</span> : null}
        {rows && <span className="mono vx-rv-count"><span className="vx-tl-add">+{added}</span> <span className="vx-tl-del">−{removed}</span></span>}
        {!isOpen && comments.length > 0 && <span className="muted vx-rv-count">{plural(comments.length, 'comment')}</span>}
        <span style={{ flex: 1 }} />
        {file.now != null && <button className="btn ghost sm" onClick={() => useStore.getState().open(file.path)}>Open file</button>}
        <label className="vx-rv-viewed">
          <input type="checkbox" checked={viewed} onChange={(e) => { useReview.getState().setViewed(threadId, file.path, e.target.checked ? markOf(file) : null); setOpen(null); }} /> Viewed
        </label>
      </div>
      {isOpen && (
        <>
          {file.steps.length > 0 && <ul className="vx-rv-why">{file.steps.map((s) => <li key={s.id}>{s.intent}</li>)}</ul>}
          {placed.gone.map((c) => <CommentCard key={c.id} c={c} threadId={threadId} where="This line has changed since you wrote this" />)}
          {!rows ? <p className="vx-rv-note muted">Too much of this file changed to show line by line. Open the file to read it.</p>
            : added + removed === 0 ? <p className="vx-rv-note muted">Only the end of the file changed.</p>
              : <div className="vx-rv-code mono" onKeyDown={onKey}>{blocks.map(block)}</div>}
        </>
      )}
      {!isOpen && large && !viewed && <p className="vx-rv-note muted">A large change, folded to keep the rest in view.</p>}
    </section>
  );
}

const focusBox = (id: string) => requestAnimationFrame(() => document.getElementById(`vx-rv-box-${id}`)?.focus());

function CommentCard({ c, threadId, where, onClose }: { c: ReviewComment; threadId: string; where?: string; onClose?: () => void }) {
  const { save, remove } = useReview.getState();
  const place = where && <div className="muted vx-rv-where">{where}: <span className="mono">{c.code.trim()}</span></div>;
  if (c.draft == null) {
    return (
      <div className="vx-rv-comment">
        {place}
        <p>{c.body}</p>
        <div className="vx-rv-actions">
          <button className="btn ghost sm" onClick={() => { save(threadId, { ...c, draft: c.body }); focusBox(c.id); }}>Edit</button>
          <button className="btn ghost sm" onClick={() => remove(threadId, c.id)}>Delete</button>
        </div>
      </div>
    );
  }
  const text = textOf(c);
  const keep = () => { if (text) { save(threadId, { ...c, body: text, draft: undefined }); onClose?.(); } };
  const cancel = () => { if (c.body) save(threadId, { ...c, draft: undefined }); else remove(threadId, c.id); onClose?.(); };
  return (
    <div className="vx-rv-comment">
      {place}
      <textarea
        id={`vx-rv-box-${c.id}`} className="vx-rv-input" data-own-enter="" rows={3} aria-label="Comment" placeholder="What should change here?" value={c.draft}
        onChange={(e) => save(threadId, { ...c, draft: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); keep(); }
          // Escape closes a box with nothing new in it; written text is only dropped by Cancel.
          else if (e.key === 'Escape' && text === c.body) { e.stopPropagation(); cancel(); }
        }}
      />
      <div className="vx-rv-actions">
        <button className="btn sm primary" disabled={!text} onClick={keep}>{c.body ? 'Save' : 'Add comment'} <kbd>{showChord('mod+enter')}</kbd></button>
        <button className="btn ghost sm" onClick={cancel}>Cancel</button>
      </div>
    </div>
  );
}

const MAX_COLOR = 300_000;

/** Both sides of a file as highlighted lines; null until ready, or when the file is too big to colour. */
function useColors(f: TaskFile, wanted: boolean) {
  const [html, setHtml] = useState<{ before: string[]; now: string[]; of: TaskFile } | null>(null);
  useEffect(() => {
    if (!wanted || (f.before?.length ?? 0) + (f.now?.length ?? 0) > MAX_COLOR) return;
    const lang = languageOf(f.path);
    if (lang === 'plaintext') return;
    let live = true;
    const color = async (t?: string) => (t ? (await monaco.editor.colorize(t, lang, { tabSize: 4 })).split('<br/>') : []);
    Promise.all([color(f.before), color(f.now)]).then(([before, now]) => { if (live) setHtml({ before, now, of: f }); }).catch(() => undefined);
    return () => { live = false; };
  }, [f, wanted]);
  return html?.of === f ? html : null;
}
