import type { CoachHint } from '@veeria/contracts';
import { Lumi } from '../lumi/Lumi';
import { useStore } from '../state/store';

export function CoachNote({ hint, wrong, revealed, index, total }: { hint: CoachHint; wrong: number; revealed: boolean; index: number; total: number }) {
  const shown = wrong > 0 || revealed;
  return (
    <div className={`vx-coach ${wrong ? 'wrong' : ''}`}>
      <Lumi mood={wrong ? 'look' : 'awake'} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="vx-coach-head">
          <span className="px" style={{ color: wrong ? 'var(--removed)' : 'var(--accent-text)' }}>{wrong ? 'not quite' : 'your line'}</span>
          <span className="mono muted" style={{ fontSize: 11 }}>{index + 1}/{total}</span>
        </div>
        <div style={{ fontWeight: 500 }}>{hint.text}</div>
        <div className="soft">{wrong ? 'Close. The code is shown as a hint now; compare it with yours.' : hint.reason}</div>
        <div className="vx-coach-keys muted">
          <span><kbd>↵</kbd> check</span>
          <span style={{ flex: 1 }} />
          <button className="vx-link" style={{ fontSize: 11.5 }} onClick={() => useStore.getState().coachHandoff()}>Let veeria write this step</button>
        </div>
        <div className="vx-coach-keys muted" style={{ marginTop: 2 }}>
          {shown ? <span><kbd>Tab</kbd> fill in the hint</span> : (
            <button className="vx-link" style={{ fontSize: 11.5 }} onClick={() => useStore.getState().coachReveal()}>
              <kbd>Tab</kbd> show me the code
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
