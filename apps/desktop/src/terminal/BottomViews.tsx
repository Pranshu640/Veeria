import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { useProblems, useLangs, type Problem } from '../editor/langs';
import { useLog, type LogLine } from '../state/log';
import { Icon } from '../shell/Icon';
import { fileIcon } from '../shell/Explorer';

export function BottomSwitch() {
  const view = useStore((s) => s.bottom);
  const counts = useProblemCounts();
  const set = (v: 'terminal' | 'problems' | 'output') => useStore.getState().setBottom(v);
  return (
    <div className="vx-bottom-switch" role="tablist">
      <button role="tab" aria-selected={view === 'terminal'} className={view === 'terminal' ? 'on' : ''} onClick={() => set('terminal')}>Terminal</button>
      <button role="tab" aria-selected={view === 'problems'} className={view === 'problems' ? 'on' : ''} onClick={() => set('problems')}>
        Problems{counts.errors + counts.warnings > 0 && <span className="vx-bottom-count">{counts.errors + counts.warnings}</span>}
      </button>
      <button role="tab" aria-selected={view === 'output'} className={view === 'output' ? 'on' : ''} onClick={() => set('output')}>Output</button>
    </div>
  );
}

export function useProblemCounts() {
  const items = useProblems((s) => s.items);
  return useMemo(() => ({ errors: items.filter((p) => p.severity === 'error').length, warnings: items.filter((p) => p.severity === 'warning').length }), [items]);
}

export function ProblemsView() {
  const items = useProblems((s) => s.items);
  const loading = useLangs((s) => s.loading);
  const loaded = useLangs((s) => s.loaded);
  const [filter, setFilter] = useState('');
  const [errorsOnly, setErrorsOnly] = useState(false);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const shown = items.filter((p) => (!errorsOnly || p.severity === 'error') && (!filter || `${p.path} ${p.message}`.toLowerCase().includes(filter.toLowerCase())));
  const byFile = new Map<string, Problem[]>();
  for (const p of shown) byFile.set(p.path, [...(byFile.get(p.path) ?? []), p]);

  return (
    <div className="vx-problems">
      <div className="vx-problems-bar">
        <input className="vx-input" placeholder="Filter problems" value={filter} spellCheck={false} onChange={(e) => setFilter(e.target.value)} />
        <button className={`vx-search-opt ${errorsOnly ? 'on' : ''}`} title="Errors only" aria-pressed={errorsOnly} onClick={() => setErrorsOnly(!errorsOnly)}>Errors only</button>
        <span className="muted vx-problems-note">{loading ? `Checking the project… ${loaded} files` : 'TypeScript, JavaScript and Python are checked as you type.'}</span>
      </div>
      <div className="vx-problems-list">
        {!shown.length && <p className="muted vx-problems-empty">{items.length ? 'Nothing matches the filter.' : loading ? 'Checking…' : 'No problems found.'}</p>}
        {[...byFile].map(([path, ps]) => {
          const fi = fileIcon(path);
          const closed = folded.has(path);
          return (
            <div key={path}>
              <button className="vx-problems-file" onClick={() => setFolded((f) => { const n = new Set(f); if (n.has(path)) n.delete(path); else n.add(path); return n; })}>
                <span style={{ display: 'inline-flex', transform: closed ? 'none' : 'rotate(90deg)' }}><Icon name="chev" size={11} /></span>
                <Icon name={fi.icon} size={13} color={fi.color} />
                <span>{path.split('/').pop()}</span>
                <span className="muted mono">{path}</span>
                <span className="vx-bottom-count">{ps.length}</span>
              </button>
              {!closed && ps.map((p, i) => (
                <button key={i} className="vx-problems-row" onClick={() => useStore.getState().open(p.path, p.line)}>
                  <span className={`vx-sev ${p.severity}`} aria-label={p.severity}>{p.severity === 'error' ? '●' : p.severity === 'warning' ? '▲' : 'i'}</span>
                  <span className="vx-problems-msg">{p.message.split('\n')[0]}</span>
                  <span className="muted mono">{p.source === 'typescript' ? 'ts' : p.source}{p.code ? `(${p.code})` : ''} [{p.line}, {p.col}]</span>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

const CHANNELS: ['all' | LogLine['channel'], string][] = [['all', 'All'], ['engine', 'Engine'], ['opencode', 'OpenCode'], ['core', 'Calls'], ['app', 'App']];
const NOTES: Record<'all' | LogLine['channel'], string> = {
  all: 'Everything below, in time order.',
  engine: "veeria's engine: plans, checks, storage and the files it watches.",
  opencode: 'The model runner. Look here when a model is slow or a provider refuses.',
  core: 'Calls from this window to the engine and the events it sends back.',
  app: "This window's own warnings and errors.",
};

export function OutputView() {
  const lines = useLog((s) => s.lines);
  const [channel, setChannel] = useState<'all' | LogLine['channel']>('all');
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shown = channel === 'all' ? lines : lines.filter((l) => l.channel === channel);
  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; }, [shown.length]);
  return (
    <div className="vx-problems">
      <div className="vx-problems-bar">
        <div className="vx-seg">
          {CHANNELS.map(([c, name]) => <button key={c} className={channel === c ? 'on' : ''} onClick={() => setChannel(c)}>{name}</button>)}
        </div>
        <span className="muted vx-problems-note">{NOTES[channel]}</span>
      </div>
      <div ref={box} className="vx-output mono" onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
        {shown.map((l) => (
          <div key={l.n} className={`vx-output-line ${l.level}`}>
            <span className="muted">{new Date(l.at).toLocaleTimeString([], { hour12: false })}</span>{channel === 'all' && l.channel !== 'core' && <span className="muted"> [{l.channel}]</span>} {l.text}
          </div>
        ))}
        {!shown.length && <p className="muted">Nothing yet.</p>}
      </div>
    </div>
  );
}
