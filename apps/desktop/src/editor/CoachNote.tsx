import type { CoachHint } from '@veeria/contracts';
import { Lumi } from '../lumi/Lumi';

export function CoachNote({ hint, wrong, index, total }: { hint: CoachHint; wrong: number; index: number; total: number }) {
  return (
    <div className={`vx-coach ${wrong ? 'wrong' : ''}`}>
      <Lumi mood={wrong ? 'look' : 'awake'} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="vx-coach-head">
          <span className="px" style={{ color: 'var(--accent-text)' }}>{wrong ? 'not quite' : 'your line'}</span>
          <span className="mono muted" style={{ fontSize: 11 }}>
            {index + 1}/{total}
          </span>
        </div>
        <div>{wrong ? 'Close. The full line is in the hint now; compare it with yours.' : hint.why}</div>
        <div className="vx-coach-keys muted">
          <span><kbd>↵</kbd> check this line</span>
          {wrong > 0 && <span><kbd>Tab</kbd> fill in the hint</span>}
        </div>
      </div>
    </div>
  );
}
