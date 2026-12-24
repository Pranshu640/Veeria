import { useEffect, useState } from 'react';
import type { Walkthrough } from '@veeria/contracts';
import { listWalks, forgetWalk } from '../walkthrough/saved';
import { useStore } from '../state/store';
import { useLearn } from './data';
import { LEARN_TAB } from './CodeMap';
import { CatchUpCard } from './CatchUpCard';
import { StoryCard, useStory } from './StoryCard';
import { Icon } from '../shell/Icon';
import { fileIcon } from '../shell/Explorer';

/** One word per level: "skimmed" would claim you looked at code that landed unopened. */
const LEVEL_WORD = { understood: 'understood', wrote: 'wrote', reviewed: 'read', skimmed: 'not read', unseen: 'not seen' } as const;

/** Learn: what to catch up on, the code map, how well you know each file, and saved walkthroughs. */
export function LearnPanel() {
  const own = useLearn((s) => s.own);
  const asked = useStory((s) => s.asked);
  const [open, setOpen] = useState<string | null>(null);
  const root = useStore((s) => s.project?.rootPath);
  const projectId = useStore((s) => s.project?.id);
  const core = useStore((s) => s.core);
  const [walks, setWalks] = useState<Walkthrough[]>([]);
  useEffect(() => {
    // Only the newest request may fill the list: an older one can finish later, or belong to
    // the project that was open before.
    let gen = 0;
    const on = () => {
      const mine = ++gen;
      if (root && projectId) void listWalks(core, projectId, root).then((w) => { if (mine === gen) setWalks(w); });
      else setWalks([]);
    };
    on();
    window.addEventListener('veeria:walks-changed', on);
    return () => { gen = -1; window.removeEventListener('veeria:walks-changed', on); };
  }, [root, projectId, core]);
  const rows = [...(own?.files ?? [])].sort((a, b) => b.score - a.score || b.at - a.at);
  const code = own?.codeFiles ?? 0;
  const avg = own?.score ?? 0;

  return (
    <div className="vx-learn">
      <div className="vx-side-head">Learn</div>
      <div className="vx-learn-body">
        {asked && asked.projectId === projectId ? <StoryCard /> : <CatchUpCard />}
        <div className="vx-learn-meter">
          <div className="vx-learn-meter-top"><span>How well you know this project</span><span className="mono">{avg}%</span></div>
          <span className="vx-own-bar big"><span style={{ width: `${avg}%` }} /></span>
          <span className="muted">{rows.length} of {code} code files you've worked on</span>
        </div>
        <button className="btn sm vx-learn-map" onClick={() => useStore.getState().open(LEARN_TAB)}><Icon name="flow" size={13} /> Open the code map</button>

        <div className="vx-learn-sec">Files</div>
        {!rows.length && <p className="muted vx-learn-empty">Nothing yet. Files show up here once you review a change, edit or commit one yourself, or follow a walkthrough.</p>}
        {rows.map((f) => {
          const p = f.file;
          const fi = fileIcon(p);
          return (
            <div key={p} className="vx-learn-file">
              <button className="vx-learn-row" onClick={() => setOpen(open === p ? null : p)} onDoubleClick={() => useStore.getState().open(p)} title={p}>
                <Icon name={fi.icon} size={13} color={fi.color} />
                <span className="vx-learn-name">{p.split('/').pop()}</span>
                <span className={`vx-learn-level own-${f.level}`}>{LEVEL_WORD[f.level]}</span>
                <span className="mono muted">{f.score}%</span>
              </button>
              {open === p && (
                <div className="vx-learn-detail">
                  <span className="muted mono">{p}</span>
                  {f.symbols.map((s) => <span key={s.symbol} className="vx-learn-sym"><span className="mono">{s.symbol}</span><span className={`vx-learn-level own-${s.level}`}>{LEVEL_WORD[s.level]}</span></span>)}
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
