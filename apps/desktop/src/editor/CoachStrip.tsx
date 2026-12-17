import { useStore, type CoachState } from '../state/store';
import { coachBridge } from './coachParts';
import { showChord } from '../commands/registry';

/** Coach mode in the file: one quiet line above the part being written. The goal, help and checks are in the chat. */
export function CoachStrip({ coach }: { coach: CoachState }) {
  const n = coach.hints.length;
  const i = coach.index;
  const st = useStore.getState();
  return (
    <div className="vx-coach-strip" data-testid="coach-strip">
      <span className="px" style={{ color: 'var(--accent-text)' }}>your turn</span>
      <span className="muted">part {i + 1} of {n}</span>
      {i > 0 && <button className="vx-link" onClick={() => st.coachPart(i - 1)}>‹ back</button>}
      {i < n - 1 && <button className="vx-link" onClick={() => st.coachPart(i + 1)} data-testid="coach-next">next part ›</button>}
      <span style={{ flex: 1 }} />
      <button className="vx-link" disabled={coach.checking} onClick={() => coachBridge.check()}>check <kbd>{showChord('mod+enter')}</kbd></button>
    </div>
  );
}
