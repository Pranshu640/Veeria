import type { CoachHint } from '@veeria/contracts';
import { useStore, type CoachState } from '../state/store';
import { coachBridge } from '../editor/coachParts';
import { showChord } from '../commands/registry';

const RUNGS = ['Nudge', 'The idea', 'Pseudocode', 'Show me the code'];

/** Runs an editor action, opening the step's file first when it is not open. */
function viaEditor(file: string, run: () => void) {
  if (coachBridge.ready) return run();
  useStore.getState().open(file);
  setTimeout(run, 300);
}

/**
 * Coach mode in the chat: the part the person is on, help for that part only, and the
 * checks. The longer lists stay folded so a beginner reads one thing at a time.
 */
export function CoachCard({ coach }: { coach: CoachState }) {
  const { task, live, feedback, checking, hints, index } = coach;
  const st = useStore.getState();
  const hint: CoachHint | undefined = hints[index];
  const rung = hint ? coach.ladder[hint.id] ?? { level: 0, texts: [] } : undefined;
  const required = live?.required ?? task.required.map((name) => ({ name, done: false }));
  const have = required.filter((r) => r.done).length;
  const syntax = live?.notes.length ?? 0;
  const failed = feedback && !feedback.passed && !feedback.stale;
  const ungraded = failed && !feedback.behaviorChecked && !feedback.notes.some((n) => n.severity === 'error');
  const check = (opts?: { applyUngraded?: boolean; finishRest?: boolean }) => viaEditor(coach.file, () => coachBridge.check(opts));
  const passedCases = feedback?.cases.filter((c) => c.passed).length;

  return (
    <div className={`vx-coach-chat ${failed ? 'wrong' : ''}`} data-testid="coach-card">
      {hint && (
        <div className="vx-coach-now">
          <div className="muted" style={{ fontSize: 11.5 }}>Now · part {index + 1} of {hints.length}</div>
          <div style={{ fontWeight: 500 }}>{hint.text}</div>
          {hint.reason && <div className="soft" style={{ fontSize: 12.5 }}>{hint.reason}</div>}
          {rung!.texts.map((t, i) => (
            <div key={i} className="vx-coach-rung">
              <span className="muted">{RUNGS[i]}: </span>
              <span style={{ whiteSpace: 'pre-wrap' }}>{t}</span>
            </div>
          ))}
          {rung!.error && <div className="vx-coach-rung" style={{ color: 'var(--removed)' }}>{rung!.error}</div>}
          {rung!.level >= 4 && (
            <div className="vx-coach-rung">
              <pre className="mono">{hint.ghost}</pre>
              <button className="vx-link" style={{ fontSize: 11.5 }} onClick={() => viaEditor(coach.file, () => coachBridge.insert(hint))}>Put it in the file</button>
            </div>
          )}
          <div className="vx-coach-keys">
            {rung!.level < 4 && (
              <button className="vx-link" disabled={rung!.loading} onClick={() => st.coachHelp(hint.id)}>
                {rung!.loading ? 'thinking…' : rung!.level === 0 ? `Stuck? ${RUNGS[0]}` : RUNGS[rung!.level]}
              </button>
            )}
            <span style={{ flex: 1 }} />
            {index > 0 && <button className="vx-link" onClick={() => st.coachPart(index - 1)}>‹ Back</button>}
            {index < hints.length - 1 && <button className="vx-link" onClick={() => st.coachPart(index + 1)} data-testid="coach-next-chat">Next part ›</button>}
          </div>
        </div>
      )}

      {syntax > 0 && <div className="vx-coach-line bad">✕ {syntax === 1 ? `Syntax error on line ${live!.notes[0].line}` : `${syntax} syntax errors`}</div>}
      {checking && <div className="vx-coach-line muted">veeria is checking your version…</div>}
      {failed && feedback.notes.filter((n) => n.severity !== 'info').slice(0, 3).map((n, i) => (
        <div key={i} className={`vx-coach-line ${n.severity === 'error' ? 'bad' : ''}`} data-testid="coach-notes">
          {n.severity === 'error' ? '✕' : '!'} {n.line > 1 && <span className="mono muted">L{n.line} </span>}{n.text}
        </div>
      ))}

      <details className="vx-coach-more">
        <summary>
          Done when · {task.cases.length ? (passedCases != null ? `${passedCases} of ${task.cases.length} pass` : `${task.cases.length} checks`) : coach.casesDone ? 'judged by the goal' : 'writing checks…'}
        </summary>
        <div className="vx-coach-list" data-testid="coach-cases">
          {task.cases.map((c, i) => {
            const r = feedback?.cases[i];
            return (
              <div key={i} className={r?.passed === true ? 'done' : r?.passed === false ? 'bad' : ''}>
                <span className="vx-coach-tick">{r?.passed === true ? '✓' : r?.passed === false ? '✕' : '○'}</span>
                <span>{c}{r?.note && r.passed === false && <span className="muted"> · {r.note}</span>}</span>
              </div>
            );
          })}
        </div>
      </details>
      {required.length > 0 && (
        <details className="vx-coach-more">
          <summary>Names the plan needs · {have} of {required.length}</summary>
          <div className="vx-coach-list" data-testid="coach-required">
            {required.map((r) => (
              <div key={r.name} className={r.done ? 'done' : ''}><span className="vx-coach-tick">{r.done ? '✓' : '○'}</span><code>{r.name}</code></div>
            ))}
          </div>
        </details>
      )}
      {hints.length > 1 && (
        <details className="vx-coach-more">
          <summary>All parts · {hints.length}</summary>
          <div className="vx-coach-list">
            {hints.map((h, i) => (
              <button key={h.id} className={`vx-coach-part ${i === index ? 'on' : ''}`} onClick={() => st.coachPart(i)}>
                <span className="vx-coach-tick">{i < index ? '✓' : i === index ? '›' : '○'}</span>{h.text}
              </button>
            ))}
          </div>
        </details>
      )}

      <div className="vx-coach-keys" style={{ marginTop: 8 }}>
        <button className="btn primary sm" disabled={checking || syntax > 0} onClick={() => check()} data-testid="coach-check">
          {checking ? 'Checking…' : 'Check and clean up'} <kbd>{showChord('mod+enter')}</kbd>
        </button>
        {failed && !ungraded && <button className="btn sm" disabled={checking} onClick={() => check({ finishRest: true })} data-testid="coach-finish">Apply mine, veeria finishes</button>}
        {ungraded && <button className="btn sm ghost" disabled={checking} onClick={() => check({ applyUngraded: true })} data-testid="coach-ungraded">Apply without a check</button>}
        <span style={{ flex: 1 }} />
        <button className="vx-link" style={{ fontSize: 11.5 }} onClick={() => st.coachHandoff()}>Let veeria write it</button>
      </div>
    </div>
  );
}
