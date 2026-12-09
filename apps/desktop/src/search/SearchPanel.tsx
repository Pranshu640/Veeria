import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { isDemo } from '../core/bridge';
import { Icon } from '../shell/Icon';

export type Hit = { path: string; line: number; col: number; text: string };
const MAX_HITS = 2000;

/** Project-wide text search. Uses the core's search_text when it has one, else scans files itself. */
async function searchCore(projectId: string, query: string, regex: boolean, caseSensitive: boolean, glob: string): Promise<Hit[]> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<Hit[]>('plugin:veeria|search_text', { projectId, query, regex, caseSensitive, glob: glob || null });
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
      try { text = (await call('fs_read', { path })) as string; } catch { continue; }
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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  useEffect(() => {
    if (!q.trim() || !project) { setHits([]); setErr(null); return; }
    const signal = { stop: false };
    const t = setTimeout(async () => {
      setBusy(true); setErr(null);
      try {
        let res: Hit[];
        if (!isDemo) {
          try { res = await searchCore(project.id, q, regex, cs, glob); }
          catch (e) {
            if (!/not found|unknown|command/i.test(String(e))) throw e;
            res = await searchLocal(q, regex, cs, glob, signal);
          }
        } else res = await searchLocal(q, regex, cs, glob, signal);
        if (!signal.stop) setHits(res);
      } catch (e) {
        if (!signal.stop) { setErr(e instanceof Error ? e.message : String(e)); setHits([]); }
      } finally {
        if (!signal.stop) setBusy(false);
      }
    }, 180);
    return () => { signal.stop = true; clearTimeout(t); };
  }, [q, regex, cs, glob, project]);

  const groups = useMemo(() => {
    const g = new Map<string, Hit[]>();
    for (const h of hits) g.set(h.path, [...(g.get(h.path) ?? []), h]);
    return [...g.entries()];
  }, [hits]);
  const re = useMemo(() => {
    try { return q ? new RegExp(regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), cs ? 'g' : 'gi') : null; } catch { return null; }
  }, [q, regex, cs]);

  return (
    <>
      <div className="vx-side-head">Search</div>
      <div className="vx-search">
        <div className="vx-search-box">
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the project" spellCheck={false} onKeyDown={(e) => e.key === 'Escape' && setQ('')} />
          <button className={`vx-search-opt ${cs ? 'on' : ''}`} title="Match case" aria-pressed={cs} onClick={() => setCs(!cs)}>Aa</button>
          <button className={`vx-search-opt mono ${regex ? 'on' : ''}`} title="Regular expression" aria-pressed={regex} onClick={() => setRegex(!regex)}>.*</button>
          <button className={`vx-search-opt ${showGlob || glob ? 'on' : ''}`} title="Only some files" aria-pressed={showGlob} onClick={() => setShowGlob(!showGlob)}>…</button>
        </div>
        {showGlob && (
          <input className="vx-input mono vx-search-glob" value={glob} onChange={(e) => setGlob(e.target.value)} placeholder="files to include, e.g. src/**/*.ts" spellCheck={false} />
        )}
        <div className="vx-search-meta muted">
          {err ? <span style={{ color: 'var(--removed)' }}>{err}</span>
            : busy ? 'Searching…'
            : q ? `${hits.length}${hits.length >= MAX_HITS ? '+' : ''} results in ${groups.length} files` : ''}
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
              </button>
              {open && hs.map((h) => (
                <button key={`${h.line}:${h.col}`} className="vx-sr-hit" onClick={() => useStore.getState().open(h.path, h.line)} title={`${h.path}:${h.line}`}>
                  <span className="muted mono vx-sr-ln">{h.line}</span>
                  <span className="mono vx-sr-text">{highlight(h.text, h.col, re)}</span>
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

function highlight(text: string, col: number, re: RegExp | null) {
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
    parts.push(shown.slice(last, m.index), <mark key={m.index}>{m[0]}</mark>);
    last = m.index + m[0].length;
  }
  parts.push(shown.slice(last));
  return parts;
}
