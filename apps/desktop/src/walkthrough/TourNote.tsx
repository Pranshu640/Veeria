import type { WalkStop } from '@veeria/contracts';
import { Lumi } from '../lumi/Lumi';
import { useStore } from '../state/store';
import { Icon } from '../shell/Icon';
import { shortcutOf } from '../commands/registry';

/** The note card above a walkthrough stop: what this code does, then back and next. */
export function TourNote({ stop, index, total }: { stop: WalkStop; index: number; total: number }) {
  const st = useStore.getState;
  const last = index === total - 1;
  return (
    <div className="vx-tour">
      <Lumi mood="awake" />
      <div className="vx-tour-body">
        <div className="vx-tour-head">
          <span className="px vx-tour-tag">walkthrough</span>
          <span className="mono vx-tour-sym">{stop.name}</span>
          <span style={{ flex: 1 }} />
          <span className="mono muted" style={{ fontSize: 11 }}>{index + 1}/{total}</span>
        </div>
        <div className="vx-tour-note">{stop.note || <span className="muted">Writing a note for this stop…</span>}</div>
        {stop.signature && <div className="mono muted vx-tour-sig">{stop.signature}</div>}
        <div className="vx-tour-keys">
          <button className="btn sm ghost" disabled={index === 0} onClick={() => st().tourGo(index - 1)} title={shortcutOf('tour.prev') ? `Back (${shortcutOf('tour.prev')})` : 'Back'}>
            <span style={{ display: 'inline-flex', transform: 'rotate(180deg)' }}><Icon name="chev" size={12} /></span> Back
          </button>
          {last ? (
            <>
              <button className="btn sm primary" onClick={() => st().endTour()}><Icon name="check" size={12} /> Finish</button>
              <button className="btn sm" onClick={() => { const w = st().tour?.walk; if (w) void st().quizTour(w.id); }} title="Finish, then answer a few questions about what you just read">
                <Icon name="ask" size={12} /> Check my understanding
              </button>
            </>
          ) : (
            <button className="btn sm primary" onClick={() => st().tourGo(index + 1)} title={shortcutOf('tour.next') ? `Next (${shortcutOf('tour.next')})` : 'Next'}>
              Next <Icon name="chev" size={12} />
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button className="vx-link muted" style={{ fontSize: 11.5 }} onClick={() => st().endTour()}>End walkthrough</button>
        </div>
      </div>
    </div>
  );
}
