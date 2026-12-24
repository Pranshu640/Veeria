import { useEffect } from 'react';
import type { CatchUpItem } from '@veeria/contracts';
import { askAbout } from '../agent/brief';
import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';
import { Icon } from '../shell/Icon';
import {
  forFiles, forPlan, functions, keyOf, loadStart, nextItem, pickAnswer, REASON, retryBrief, startCatchUp, stopCatchUp, useCatchUp, useCatchUpList,
} from './catchup';
import { useLearn } from './data';
import { openSince } from './SinceView';
import { openStory } from './StoryCard';

/** The top of Learn: one line when there is something to catch up on, then one function at a time. */
export function CatchUpCard() {
  const items = useCatchUp((s) => s.items);
  const at = useCatchUp((s) => s.at);
  const list = useCatchUpList();
  const start = useCatchUp((s) => s.start);
  const own = useLearn((s) => s.own);
  const idle = !items && !list.length;
  useEffect(() => { if (idle) void loadStart(own); }, [idle, own]);
  const item = items?.[at];
  if (item) return <Current key={keyOf(item)} item={item} at={at} total={items!.length} />;
  return (
    <div className="vx-catch idle">
      {list.length ? (
        <>
          <p className="vx-catch-lead">{functions(list.length)} you haven't read as {list.length === 1 ? 'it is' : 'they are'} now.</p>
          <p className="muted vx-catch-next">First: <span className="mono">{list[0].symbol}</span></p>
          <button className="btn primary sm" onClick={() => startCatchUp(list)}>Catch me up</button>
        </>
      ) : start.length ? (
        <>
          <p className="vx-catch-lead">New to this code? Start with {functions(start.length)} much of it runs through.</p>
          <p className="muted vx-catch-next">First: <span className="mono">{start[0].symbol}</span></p>
          <button className="btn sm" onClick={() => startCatchUp(start, 'where to start')}>Show me</button>
        </>
      ) : (
        <p className="muted vx-catch-next">You're caught up. When code lands that you haven't read, it shows up here.</p>
      )}
    </div>
  );
}

function Current({ item, at, total }: { item: CatchUpItem; at: number; total: number }) {
  const state = useCatchUp((s) => s.briefs[keyOf(item)]);
  const scope = useCatchUp((s) => s.scope);
  const asking = useCatchUp((s) => s.asking);
  const picked = useCatchUp((s) => s.picked);
  const b = state?.brief;
  const check = b?.check;
  const facts = [
    REASON[item.reason],
    item.tier === 'risky' ? 'risky change' : null,
    item.callers ? `${item.callers} caller${item.callers === 1 ? '' : 's'}` : null,
  ].filter(Boolean).join(' · ');
  return (
    <section className="vx-catch" aria-label={`Catching up on ${item.symbol}`}>
      <div className="vx-catch-head">
        <button className="vx-link mono vx-ellipsis" title={`${item.file}:${item.lines.start}`} onClick={() => useStore.getState().showRange(item.file, item.lines.start, item.lines.end)}>{item.symbol}</button>
        <span style={{ flex: 1 }} />
        <span className="mono muted vx-catch-n">{at + 1}/{total}</span>
        <button className="btn ghost icon xs" aria-label="Stop catching up" title="Stop" onClick={stopCatchUp}><Icon name="x" size={12} /></button>
      </div>
      <p className="muted vx-catch-facts">{facts}{scope ? ` · ${scope}` : ''}
        {(item.reason === 'changed' || item.reason === 'outside') && <> <span style={{ whiteSpace: 'nowrap' }}>· <button className="vx-link" onClick={() => openSince(item.id)}>See what changed</button></span></>}
      </p>

      {asking && check ? (
        <div className="vx-catch-ask">
          <p className="vx-catch-text">{check.question}</p>
          <div className="vx-catch-opts" role="group" aria-label="Answers">
            {check.choices.map((c, i) => {
              const mark = picked == null ? '' : i === check.answer ? 'right' : i === picked ? 'wrong' : 'rest';
              return <button key={c} className={`vx-opt ${mark}`} disabled={picked != null} onClick={() => pickAnswer(i)}>{c}</button>;
            })}
          </div>
          {picked != null && (
            <p className="vx-catch-text" role="status">
              <b>{picked === check.answer ? 'Right.' : 'Not quite.'}</b> {check.because}
            </p>
          )}
        </div>
      ) : b ? (
        <div className="vx-catch-body">
          <p className="vx-catch-text">{b.what}</p>
          {b.change && <p className="vx-catch-text"><span className="muted">Changed: </span>{b.change}</p>}
          {b.watch && <p className="vx-catch-text"><span className="muted">Watch for: </span>{b.watch}</p>}
        </div>
      ) : (
        <div className="vx-catch-body">
          {item.why && <p className="vx-catch-text">{item.why}</p>}
          {state?.error
            ? <p className="muted vx-catch-facts">No brief this time: the explain model didn't answer. The code is open beside this. <button className="vx-link" onClick={() => retryBrief(item)}>Try again</button></p>
            : <p className="muted vx-catch-facts" role="status"><Icon name="spin" size={12} spin /> Writing a short brief…</p>}
        </div>
      )}

      <div className="vx-catch-actions">
        {picked != null ? (
          <button className="btn primary sm" onClick={() => nextItem(null)}>{at + 1 < total ? 'Next' : 'Done'}</button>
        ) : (
          <>
            <button className="btn primary sm" onClick={() => nextItem('read')}>Got it</button>
            {check && !asking && <button className="btn sm" onClick={() => useCatchUp.setState({ asking: true })}>Test me</button>}
            <button className="btn ghost sm" title="Leave it until this function changes again" onClick={() => nextItem('later')}>Skip</button>
          </>
        )}
        <span style={{ flex: 1 }} />
        <button className="btn ghost icon xs" title="Why this code is here" aria-label={`Why ${item.symbol} is here`} onClick={() => void openStory(item.file, item.lines.start)}><Icon name="history" size={13} /></button>
        <button className="btn ghost icon xs" title={`Ask veeria about ${item.symbol}`} aria-label={`Ask veeria about ${item.symbol}`} onClick={() => { useStore.setState({ agentOpen: true }); askAbout(item.symbol, item.file); }}><Icon name="ask" size={13} /></button>
      </div>
    </section>
  );
}

/** One line under a finished task, only when part of it landed unread. */
export function TaskCatchUp() {
  const on = usePrefs((p) => p.catchUpHints);
  const plan = useStore((s) => s.plan);
  const busy = useStore((s) => s.thread.status === 'working' || s.thread.status === 'awaiting-you');
  const dismissed = useCatchUp((s) => s.dismissed);
  const walking = useCatchUp((s) => s.items != null);
  const list = useCatchUpList();
  if (!on || !plan || busy || walking || dismissed.includes(plan.id)) return null;
  const mine = forPlan(list, plan.id);
  if (!mine.length || !plan.steps.every((x) => x.status === 'applied' || x.status === 'skipped')) return null;
  return (
    <div className="vx-catch-line">
      <span className="muted">{functions(mine.length)} from this task landed without you opening {mine.length === 1 ? 'it' : 'them'}.</span>
      <button className="btn sm" onClick={() => startCatchUp(mine, 'this task')}>Catch me up</button>
      <button className="btn ghost icon xs" aria-label="Dismiss" title="Dismiss" onClick={() => useCatchUp.setState((s) => ({ dismissed: [...s.dismissed, plan.id] }))}><Icon name="x" size={12} /></button>
    </div>
  );
}

/** One line under pull: code you knew that others (or the agent) have changed since. `besides`
 *  are the files about to be committed, which have their own line. */
export function PullCatchUp({ besides }: { besides: string[] }) {
  const on = usePrefs((p) => p.catchUpHints);
  const mine = useCatchUpList().filter((i) => (i.reason === 'outside' || i.reason === 'changed') && !besides.includes(i.file));
  if (!on || !mine.length) return null;
  return (
    <button type="button" className="btn ghost sm vx-scm-suggest" title="What changed in each one, and a short brief" onClick={() => startCatchUp(mine, 'code you knew')}>
      <Icon name="learn" size={12} /> {functions(mine.length)} you knew {mine.length === 1 ? 'has' : 'have'} changed
    </button>
  );
}

/** One line above a commit or pull request button: what a reviewer could ask you about that you haven't read. */
export function FilesCatchUp({ files, scope, note }: { files: string[]; scope: string; note: string }) {
  const on = usePrefs((p) => p.catchUpHints);
  const mine = forFiles(useCatchUpList(), files);
  if (!on || !mine.length) return null;
  return (
    <button type="button" className="btn ghost sm vx-scm-suggest" title={`A short brief on each one. ${note}`} onClick={() => startCatchUp(mine, scope)}>
      <Icon name="learn" size={12} /> {functions(mine.length)} in here you haven't read
    </button>
  );
}
