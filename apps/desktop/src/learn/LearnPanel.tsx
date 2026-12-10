import { useEffect, useMemo, useState } from 'react';
import type { Walkthrough } from '@veeria/contracts';
import { listWalks, forgetWalk } from '../walkthrough/saved';
import { useStore } from '../state/store';
import { useOwnership, score, levelOf } from './ownership';
import { LEARN_TAB } from './CodeMap';
import { Icon } from '../shell/Icon';
import { fileIcon } from '../shell/Explorer';

/** Learn: the code map, how well you know each file, and saved walkthroughs. */
export function LearnPanel() {
  const own = useOwnership((s) => s.files);
  const tree = useStore((s) => s.tree);
  const [open, setOpen] = useState<string | null>(null);
  const root = useStore((s) => s.project?.rootPath);
  const projectId = useStore((s) => s.project?.id);
  const core = useStore((s) => s.core);
  const [walks, setWalks] = useState<Walkthrough[]>([]);
  useEffect(() => {
    const on = () => { if (root && projectId) void listWalks(core, projectId, root).then(setWalks); else setWalks([]); };
    on();
    window.addEventListener('veeria:walks-changed', on);
    return () => window.removeEventListener('veeria:walks-changed', on);
  }, [root, projectId, core]);
  const rows = useMemo(() => Object.entries(own).filter(([p]) => tree.includes(p)).sort((a, b) => score(b[1]) - score(a[1]) || b[1].at - a[1].at), [own, tree]);
  const code = tree.filter((p) => /\.(ts|tsx|js|jsx|mjs|cjs|py)$/.test(p) && !p.includes('node_modules/')).length;
  const avg = code ? Math.round(rows.reduce((a, [, f]) => a + score(f), 0) / code) : 0;

  return (
    <div className="vx-learn">
      <div className="vx-side-head">Learn</div>
      <div className="vx-learn-body">
        <div className="vx-learn-meter">
          <div className="vx-learn-meter-top"><span>How well you know this project</span><span className="mono">{avg}%</span></div>
          <span className="vx-own-bar big"><span style={{ width: `${avg}%` }} /></span>
          <span className="muted">{rows.length} of {code} code files touched in veeria</span>
        </div>
        <button className="btn sm vx-learn-map" onClick={() => useStore.getState().open(LEARN_TAB)}><Icon name="flow" size={13} /> Open the code map</button>

        <div className="vx-learn-sec">Files you know</div>
        {!rows.length && <p className="muted vx-learn-empty">Nothing yet. Review a change, write a step in Coach mode or answer veeria's questions, and the files show up here.</p>}
        {rows.map(([p, f]) => {
          const fi = fileIcon(p);
          const syms = Object.entries(f.symbols);
          return (
            <div key={p} className="vx-learn-file">
              <button className="vx-learn-row" onClick={() => setOpen(open === p ? null : p)} onDoubleClick={() => useStore.getState().open(p)} title={p}>
                <Icon name={fi.icon} size={13} color={fi.color} />
                <span className="vx-learn-name">{p.split('/').pop()}</span>
                <span className={`vx-learn-level own-${levelOf(f)}`}>{levelOf(f)}</span>
                <span className="mono muted">{score(f)}%</span>
              </button>
              {open === p && (
                <div className="vx-learn-detail">
                  <span className="muted mono">{p}</span>
                  {syms.map(([s, l]) => <span key={s} className="vx-learn-sym"><span className="mono">{s}</span><span className={`vx-learn-level own-${l}`}>{l}</span></span>)}
                  <span className="muted">{f.reviewed} reviewed · {f.wrote} written · {f.answered} questions</span>
                  <button className="btn ghost xs" onClick={() => useStore.getState().open(p)}>Open file</button>
                </div>
              )}
            </div>
          );
        })}

        <div className="vx-learn-sec">Walkthroughs</div>
        {!walks.length && <p className="muted vx-learn-empty">None yet. Ask veeria to "walk me through" a route, a file or a folder, or use the Explain buttons on the code map.</p>}
        {walks.map((w) => (
          <div key={w.id} className="vx-learn-walk">
            <button className="vx-learn-row" onClick={() => useStore.getState().playWalkthrough(w)} title={`${w.title}: ${w.stops.length} stops`}>
              <Icon name="play" size={12} />
              <span className="vx-learn-name">{w.title}</span>
              <span className="mono muted">{w.stops.length}</span>
            </button>
            {!core && <button className="btn ghost icon xs vx-learn-walk-x" aria-label={`Remove ${w.title}`} title="Remove" onClick={() => root && forgetWalk(root, w.id)}><Icon name="x" size={12} /></button>}
          </div>
        ))}
      </div>
    </div>
  );
}
