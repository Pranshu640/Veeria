import type { CoachHint } from '@veeria/contracts';
import { Lumi } from '../lumi/Lumi';
import { useStore, type CoachState } from '../state/store';

const RUNGS = ['Nudge', 'The idea', 'Pseudocode', 'Show me the code (last resort)'];

/**
 * Coach mode task card, at the top of the file. The person writes the step their own way;
 * veeria checks syntax and the names the plan needs as they type, and judges behaviour on ⌘↵.
 */
export function CoachNote({ coach, onCheck, onInsert }: { coach: CoachState; onCheck: (opts?: { applyUngraded?: boolean; finishRest?: boolean }) => void; onInsert: (h: CoachHint) => void }) {
  const { task, live, feedback, checking } = coach;
  const required = live?.required ?? task.required.map((name) => ({ name, done: false }));
  const syntax = live?.notes.length ?? 0;
  const failed = feedback && !feedback.passed && !feedback.stale;
  const ungraded = failed && !feedback.behaviorChecked && !feedback.notes.some((n) => n.severity === 'error');
  const st = useStore.getState();
  return (
    <div className={`vx-coach ${failed ? 'wrong' : ''}`} data-testid="coach-card">
      <Lumi mood={checking ? 'look' : failed ? 'look' : 'awake'} />
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="vx-coach-head">
          <span className="px" style={{ color: failed ? 'var(--removed)' : 'var(--accent-text)' }}>
            {checking ? 'checking' : failed ? 'not quite yet' : 'your step'}
          </span>
          <span className="mono muted" style={{ fontSize: 11 }}>follow the TODO(veeria) comments</span>
        </div>
        <div style={{ fontWeight: 500 }}>{task.intent}</div>
        {task.why && <div className="soft">{task.why}</div>}
        <div className="soft" style={{ fontSize: 12 }}>Write it your way: names, quotes and order are up to you. The TODO(veeria) comments are removed when you check.</div>

        {(required.length > 0 || syntax > 0) && (
          <div className="vx-coach-list" data-testid="coach-required">
            {required.map((r) => (
              <div key={r.name} className={r.done ? 'done' : ''}>
                <span className="vx-coach-tick">{r.done ? '✓' : '○'}</span>
                <code>{r.name}</code>
              </div>
            ))}
            {syntax > 0 && (
              <div className="bad">
                <span className="vx-coach-tick">✕</span>
                {syntax === 1 ? `Syntax error on line ${live!.notes[0].line}` : `${syntax} syntax errors`}
              </div>
            )}
          </div>
        )}

        <div className="vx-coach-sub muted">Done when</div>
        {task.cases.length === 0 ? (
          <div className="muted" style={{ fontSize: 12 }}>
            {coach.casesDone ? 'No behaviour checks this time: veeria judges your version by the goal above.' : 'veeria is writing the behaviour checks…'}
          </div>
        ) : (
          <div className="vx-coach-list" data-testid="coach-cases">
            {task.cases.map((c, i) => {
              const r = feedback?.cases[i];
              return (
                <div key={i} className={r?.passed === true ? 'done' : r?.passed === false ? 'bad' : ''}>
                  <span className="vx-coach-tick">{r?.passed === true ? '✓' : r?.passed === false ? '✕' : '○'}</span>
                  <span>
                    {c}
                    {r?.note && r.passed === false && <span className="muted"> · {r.note}</span>}
                  </span>
                </div>
              );
            })}
          </div>
        )}

        {feedback && feedback.notes.length > 0 && (
          <div className="vx-coach-list" data-testid="coach-notes" style={{ marginTop: 6 }}>
            {feedback.notes.map((n, i) => (
              <div key={i} className={n.severity === 'error' ? 'bad' : ''}>
                <span className="vx-coach-tick">{n.severity === 'error' ? '✕' : n.severity === 'warning' ? '!' : '·'}</span>
                <span>{n.line > 1 && <span className="mono muted">L{n.line} </span>}{n.text}</span>
              </div>
            ))}
          </div>
        )}

        {coach.hints.length > 0 && (
          <>
            <div className="vx-coach-sub muted">Stuck? Help comes one rung at a time</div>
            {coach.hints.map((h) => {
              const r = coach.ladder[h.id] ?? { level: 0, texts: [] };
              return (
                <div key={h.id} className="vx-coach-hint">
                  <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                    <span className="mono muted" style={{ fontSize: 11, flex: 'none' }}>near L{h.line}</span>
                    <span style={{ flex: 1, minWidth: 0 }}>{h.text}</span>
                    {r.level < 4 && (
                      <button className="vx-link" style={{ fontSize: 11.5, flex: 'none' }} disabled={r.loading} onClick={() => st.coachHelp(h.id)}>
                        {r.loading ? 'thinking…' : RUNGS[r.level]}
                      </button>
                    )}
                  </div>
                  {r.error && <div className="vx-coach-rung" style={{ color: 'var(--removed)' }}>{r.error}</div>}
                  {r.texts.map((t, i) => (
                    <div key={i} className="vx-coach-rung">
                      <span className="muted">{RUNGS[i]}: </span>
                      <span style={{ whiteSpace: 'pre-wrap' }}>{t}</span>
                    </div>
                  ))}
                  {r.level >= 4 && (
                    <div className="vx-coach-rung">
                      <pre className="mono">{h.ghost}</pre>
                      <button className="vx-link" style={{ fontSize: 11.5 }} onClick={() => onInsert(h)}>Insert at line {h.line}</button>
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}

        <div className="vx-coach-keys" style={{ marginTop: 10 }}>
          <button className="btn primary sm" disabled={checking || syntax > 0} onClick={() => onCheck()} data-testid="coach-check">
            {checking ? 'Checking…' : 'Check and clean up'} <kbd>⌘↵</kbd>
          </button>
          {failed && !ungraded && (
            <button className="btn sm" disabled={checking} onClick={() => onCheck({ finishRest: true })} data-testid="coach-finish">
              Apply mine, veeria finishes the rest
            </button>
          )}
          {ungraded && (
            <button className="btn sm ghost" disabled={checking} onClick={() => onCheck({ applyUngraded: true })} data-testid="coach-ungraded">
              Apply without a check
            </button>
          )}
          <span style={{ flex: 1 }} />
          <button className="vx-link" style={{ fontSize: 11.5 }} onClick={() => st.coachHandoff()}>Let veeria write this step</button>
        </div>
      </div>
    </div>
  );
}
