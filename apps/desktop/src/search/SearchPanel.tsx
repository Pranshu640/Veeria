import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, projectId } from '../state/store';
import { isDemo } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { showChord } from '../commands/registry';
import type { SearchResult } from '@veeria/contracts';

export type Hit = { path: string; line: number; col: number; text: string };
const MAX_HITS = 2000;

/** Project-wide text search. Uses the core's search_text when it has one, else scans files itself. */
async function searchCore(projectId: string, query: string, regex: boolean, caseSensitive: boolean, glob: string): Promise<{ hits: Hit[]; truncated: boolean }> {
  const { invoke } = await import('@tauri-apps/api/core');
  const r = await invoke<SearchResult | Hit[]>('plugin:veeria|search_text', { projectId, query, regex, caseSensitive, glob: glob || null });
  // Older cores returned a bare array.
  return Array.isArray(r) ? { hits: r, truncated: r.length >= MAX_HITS } : r;
}

const TEXT_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|json|md|py|rs|go|java|kt|rb|php|css|scss|html|vue|svelte|toml|yaml|yml|sql|sh|txt|c|h|cpp|hpp|cs|swift)$/i;

async function searchLocal(query: string, regex: boolean, caseSensitive: boolean, glob: string, signal: { stop: boolean }): Promise<Hit[]> {
  const st = useStore.getState();
  let re: RegExp;
  try {
    re = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), caseSensitive ? 'g' : 'gi');
  } catch {
    throw new Error('That regular expression does not parse.');
  }
  const globRe = glob ? new RegExp(glob.split(',').map((g) => g.trim().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '§').replace(/\*/g, '[^/]*').replace(/§/g, '.*')).join('|')) : null;
  const hits: Hit[] = [];
  const { call } = await import('../core/bridge');
  for (const path of st.tree) {
    if (signal.stop || hits.length >= MAX_HITS) break;
    if (!TEXT_EXT.test(path) || (globRe && !globRe.test(path))) continue;
    let text = useStore.getState().files[path];
    if (text == null && !isDemo) {
      try { text = (await call('fs_read', { projectId: projectId(), path })) as string; } catch { continue; }
    }
    if (text == null) continue;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length && hits.length < MAX_HITS; i++) {
      re.lastIndex = 0;
      const m = re.exec(lines[i]);
      if (m) hits.push({ path, line: i + 1, col: m.index + 1, text: lines[i] });
    }
  }
  return hits;
}

export function SearchPanel() {
  const project = useStore((s) => s.project);
  const [q, setQ] = useState('');
  const [regex, setRegex] = useState(false);
  const [cs, setCs] = useState(false);
  const [glob, setGlob] = useState('');
  const [showGlob, setShowGlob] = useState(false);
  const [hits, setHits] = useState<Hit[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [showRepl, setShowRepl] = useState(false);
  const [repl, setRepl] = useState('');
  useEffect(() => {
    // Replace in files (⌘⇧H) may open this panel and ask for the replace row in one go.
    const on = () => { sessionStorage.removeItem('vx-search-replace'); setShowRepl(true); };
    if (sessionStorage.getItem('vx-search-replace')) on();
    window.addEventListener('vx-search-replace', on);
    return () => window.removeEventListener('vx-search-replace', on);
  }, []);
  const [confirmAll, setConfirmAll] = useState(false);
  const [gen, setGen] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  // The "Replaced N" note answers the last replace; a new search shows its own count.
  useEffect(() => setNote(null), [q, regex, cs, glob, project]);

  useEffect(() => {
    // A search cancelled by clearing the box never reaches its finally, so reset busy here.
    if (!q.trim() || !project) { setHits([]); setErr(null); setBusy(false); setTruncated(false); return; }
    const signal = { stop: false };
    const t = setTimeout(async () => {
      setBusy(true); setErr(null);
      try {
        let res: Hit[];
        let cut = false;
        const local = async () => { res = await searchLocal(q, regex, cs, glob, signal); cut = res.length >= MAX_HITS; };
        if (!isDemo) {
          try { const r = await searchCore(project.id, q, regex, cs, glob); res = r.hits; cut = r.truncated; }
          catch (e) {
            if (!/not found|unknown|command/i.test(String(e))) throw e;
            await local();
          }
        } else await local();
        if (!signal.stop) { setHits(res!); setTruncated(cut); }
      } catch (e) {
        if (!signal.stop) { setErr(e instanceof Error ? e.message : String(e)); setHits([]); }
      } finally {
        if (!signal.stop) setBusy(false);
      }
    }, 180);
    return () => { signal.stop = true; clearTimeout(t); };
  }, [q, regex, cs, glob, project, gen]);

  const groups = useMemo(() => {
    const g = new Map<string, Hit[]>();
    for (const h of hits) g.set(h.path, [...(g.get(h.path) ?? []), h]);
    return [...g.entries()];
  }, [hits]);
  const re = useMemo(() => {
    try { return q ? new RegExp(regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? 'g' : 'gi') : null; } catch { return null; }
  }, [q, regex, cs]);

  const replacing = showRepl && re != null;
  const busyFile = useStore((s) => (s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId)?.file : undefined));

  // Replace in one file: every match, or only the one at line:col. Saves through fs_write.
  const replaceIn = async (path: string, only?: Hit) => {
    if (!re) return 0;
    if (path === busyFile) throw new Error(`${path.split('/').pop()} is under review. Finish that step first.`);
    const st = useStore.getState();
    let text = st.files[path];
    if (text == null) text = isDemo ? '' : ((await (await import('../core/bridge')).call('fs_read', { projectId: projectId(), path })) as string);
    const lines = text.split('\n');
    let n = 0;
    const r = new RegExp(re.source, re.flags);
    const targets = only ? [only.line - 1] : lines.map((_, i) => i);
    // Replace against the whole line, not the matched text alone, so lookarounds, anchors and
    // \b still see their context (re-matching just the match missed them and left it as it was).
    for (const i of targets) {
      if (lines[i] == null) continue;
      if (only) {
        const one = replaceAt(lines[i], re, only.col - 1, repl);
        if (!one) continue;
        lines[i] = one.text;
        n++;
      } else {
        const count = [...lines[i].matchAll(r)].length;
        if (!count) continue;
        lines[i] = lines[i].replace(r, repl);
        n += count;
      }
    }
    if (!n) return 0;
    st.setFile(path, lines.join('\n'));
    await st.saveFile(path);
    return n;
  };
  const doReplace = async (paths: string[], only?: Hit) => {
    setErr(null); setNote(null); setConfirmAll(false);
    let total = 0, files = 0;
    const failed: string[] = [];
    for (const p of paths) {
      try { const n = await replaceIn(p, only); if (n) { total += n; files++; } }
      catch (e) { failed.push(e instanceof Error ? e.message : String(e)); }
    }
    if (failed.length) setErr(failed.join(' '));
    setNote(`Replaced ${total} in ${files} file${files === 1 ? '' : 's'}. ${showChord('mod+z')} in a file undoes it there; the git panel shows every change.`);
    setGen((g) => g + 1);
  };

  return (
    <>
      <div className="vx-side-head">Search</div>
      <div className="vx-search">
        <div className="vx-search-box">
          <button className="vx-search-opt vx-search-toggle" title={showRepl ? 'Hide replace' : 'Replace'} aria-expanded={showRepl} onClick={() => setShowRepl(!showRepl)}>
            <span style={{ display: 'inline-flex', transform: showRepl ? 'rotate(90deg)' : 'none' }}><Icon name="chev" size={11} /></span>
          </button>
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the project" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
          <button className={`vx-search-opt ${cs ? 'on' : ''}`} title="Match case" aria-pressed={cs} onClick={() => setCs(!cs)}>Aa</button>
          <button className={`vx-search-opt mono ${regex ? 'on' : ''}`} title="Regular expression" aria-pressed={regex} onClick={() => setRegex(!regex)}>.*</button>
          <button className={`vx-search-opt ${showGlob || glob ? 'on' : ''}`} title="Only some files" aria-pressed={showGlob} onClick={() => setShowGlob(!showGlob)}>…</button>
        </div>
        {showRepl && (
          <div className="vx-search-box">
            <input value={repl} onChange={(e) => { setRepl(e.target.value); setConfirmAll(false); }} placeholder={regex ? 'Replace with, $1 for groups' : 'Replace with'} spellCheck={false} />
            <button className="vx-search-opt" title="Replace all" disabled={!hits.length} onClick={() => setConfirmAll(true)}>All</button>
          </div>
        )}
        {confirmAll && (
          <div className="vx-search-confirm">
            <span>Replace {hits.length} matches in {groups.length} files with <span className="mono">{repl || '(nothing)'}</span>? Files are saved.</span>
            <div>
              <button className="btn primary sm" onClick={() => void doReplace(groups.map(([p]) => p))}>Replace all</button>
              <button className="btn ghost sm" onClick={() => setConfirmAll(false)}>Cancel</button>
            </div>
          </div>
        )}
        {showGlob && (
          <input className="vx-input mono vx-search-glob" value={glob} onChange={(e) => setGlob(e.target.value)} placeholder="files to include, e.g. src/**/*.ts" spellCheck={false} />
        )}
        <div className="vx-search-meta muted">
          {err ? <span style={{ color: 'var(--removed)' }}>{err}</span>
            : busy ? 'Searching…'
            : note ? note
            : q ? `${hits.length}${truncated ? '+' : ''} results in ${groups.length} files` : ''}
        </div>
      </div>
      <div className="vx-search-results">
        {groups.map(([path, hs]) => {
          const open = !folded.has(path);
          return (
            <div key={path}>
              <button className="vx-sr-file" onClick={() => setFolded((f) => { const n = new Set(f); if (n.has(path)) n.delete(path); else n.add(path); return n; })}>
                <span style={{ display: 'inline-flex', transform: open ? 'rotate(90deg)' : 'none' }}><Icon name="chev" size={11} /></span>
                <span>{path.split('/').pop()}</span>
                <span className="muted vx-sr-dir">{path.split('/').slice(0, -1).join('/')}</span>
                <span style={{ flex: 1 }} />
                <span className="muted mono">{hs.length}</span>
                {replacing && <span className="vx-sr-act" role="button" title="Replace in this file" onClick={(e) => { e.stopPropagation(); void doReplace([path]); }}>Replace</span>}
              </button>
              {open && hs.map((h) => (
                <button key={`${h.line}:${h.col}`} className="vx-sr-hit" onClick={() => useStore.getState().open(h.path, h.line)} title={`${h.path}:${h.line}`}>
                  <span className="muted mono vx-sr-ln">{h.line}</span>
                  <span className="mono vx-sr-text">{highlight(h.text, h.col, re, replacing ? repl : null)}</span>
                  {replacing && <span className="vx-sr-act" role="button" title="Replace this one" onClick={(e) => { e.stopPropagation(); void doReplace([h.path], h); }}>Replace</span>}
                </button>
              ))}
            </div>
          );
        })}
        {!q && <p className="muted vx-search-empty">Find text across every file. Click a result to jump to it.</p>}
      </div>
    </>
  );
}

/** Replaces the one match that starts at `at`, with the rest of the string around it as context
 *  ($1, lookarounds, ^ and \b work as in a full replace). `out` is what the match became. */
function replaceAt(s: string, re: RegExp, at: number, repl: string): { text: string; out: string } | null {
  const y = new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'y');
  y.lastIndex = at;
  const m = y.exec(s);
  if (!m) return null;
  y.lastIndex = at;
  const text = s.replace(y, repl);
  const tail = s.length - (at + m[0].length);
  return { text, out: text.slice(at, text.length - tail) };
}

function highlight(text: string, col: number, re: RegExp | null, repl: string | null = null) {
  const t = text.replace(/\t/g, '  ');
  // Show the match near the start when the line is long.
  const start = Math.max(0, col - 1 - 10);
  const shown = (start > 0 ? '…' : '') + t.slice(start, start + 240).trimEnd();
  if (!re) return shown;
  const parts: React.ReactNode[] = [];
  let last = 0;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = re.exec(shown)) && guard++ < 50) {
    if (m[0] === '') { re.lastIndex++; continue; }
    parts.push(shown.slice(last, m.index), repl == null ? <mark key={m.index}>{m[0]}</mark> : <span key={m.index}><del>{m[0]}</del><ins>{replaceAt(shown, re, m.index, repl)?.out ?? m[0]}</ins></span>);
    last = m.index + m[0].length;
  }
  parts.push(shown.slice(last));
  return parts;
}
