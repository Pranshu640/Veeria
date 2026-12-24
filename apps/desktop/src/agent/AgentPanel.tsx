import { SendAskCard } from '../shell/Unsaved';
import { CoachCard } from './CoachCard';
import { TaskCatchUp } from '../learn/CatchUpCard';
import { AgentDown } from './AgentDown';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ClarifyQuestion, ToolActivity, Walkthrough } from '@veeria/contracts';
import { commitPlanSteps } from '../git/git';
import { useStore, isViewTab, FLOW_TAB, stepHunks, reviewUnits, openCard, type FeedItem } from '../state/store';
import { Lumi, DeskLamp } from '../lumi/Lumi';
import { Icon } from '../shell/Icon';
import { unitDecision } from '../editor/HunkCard';
import { isSample } from '../onboarding/sample';
import { useEditorFocus, contextLabel } from '../editor/context';
import { Tip } from '../onboarding/Tips';
import { Markdown } from './Markdown';
import { CommandCard } from './CommandCard';
import { isImageName, listenForOsDrops, pickAttachments } from './attachFiles';
import { pasteImages } from './pasteImages';
import { mentionedFiles, useComposerMenu } from './composerMenu';
import { expandSlash, runSlash, slashOf } from './slashCommands';
import { rememberPrompt, usePromptHistory } from './promptHistory';
import { QueuedMessages, TurnBar } from './TurnBar';
import { ModelChip } from '../models/ModelPicker';
import { openReview, reveal, useBrief } from './brief';
import { fitAgentPanel, useWinWidth } from '../shell/panes';
import { showChord, useShortcut } from '../commands/registry';

/** The chat: a side panel in editor mode, the middle column in agent mode (`center`). */
export function AgentPanel({ center }: { center?: boolean } = {}) {
  const width = fitAgentPanel(useWinWidth(), useStore((s) => s.agentWidth));
  const feed = useStore((s) => s.feed);
  const thread = useStore((s) => s.thread);
  const origin = useStore((s) => s.threadOrigin);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [dropOn, setDropOn] = useState(false);
  useEffect(() => listenForOsDrops(setDropOn), []);
  // The browser demo sees file drops as page events; the desktop app gets them above.
  const hasFiles = (e: React.DragEvent) => e.dataTransfer.types.includes('Files');

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });

  return (
    <aside
      className={'vx-agent' + (center ? ' center' : '') + (dropOn ? ' vx-drop-on' : '')}
      style={center ? undefined : { width }}
      aria-label="veeria"
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setDropOn(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropOn(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setDropOn(false);
        useStore.getState().attachFiles([...e.dataTransfer.files].map((f) => f.name));
      }}
    >
      {!center && <Resizer />}
      <header className="vx-agent-head">
        <Lumi mood={thread.mood} />
        <span className="vx-ellipsis" style={{ flex: 1, fontWeight: 500 }}>{thread.title}</span>
        <span className="px" style={{ fontSize: 12, color: thread.mood === 'look' ? 'var(--accent-text)' : 'var(--text-2)' }}>{thread.line}</span>
        {center
          ? <button className="btn ghost icon xs vx-rail-toggle" title="Threads" aria-label="Threads" onClick={() => useBrief.setState((b) => ({ railOpen: !b.railOpen }))}><Icon name="history" size={13} /></button>
          : <button className="btn ghost icon xs" title="Thread history" aria-label="Thread history" onClick={() => useStore.getState().setPanel('history')}><Icon name="history" size={13} /></button>}
        <button className="btn ghost icon xs" title="New thread" aria-label="New thread" onClick={() => void useStore.getState().newThread()}><Icon name="plus" size={14} /></button>
      </header>
      <AgentDown />
      {origin === 'history' && <div className="vx-history-banner"><Icon name="history" size={12} /> Opened from history</div>}
      <div
        className="vx-feed"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        <div className="vx-feed-col">
          {feed.length === 0 ? <EmptyThread /> : feed.map((f) => <FeedRow key={f.id} item={f} />)}
          <TaskCatchUp />
        </div>
      </div>
      <Tip />
      <Composer />
    </aside>
  );
}

function Resizer() {
  const onDown = (e: React.PointerEvent) => {
    const startX = e.clientX;
    // Start from the width on screen, which a narrow window may have cut down, and stop where the editor would get too narrow.
    const startW = fitAgentPanel(window.innerWidth, useStore.getState().agentWidth);
    const move = (ev: PointerEvent) => useStore.getState().setAgentWidth(fitAgentPanel(window.innerWidth, startW + (startX - ev.clientX)));
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = 'col-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div className="vx-resizer" onPointerDown={onDown} role="separator" aria-orientation="vertical" aria-label="Resize agent panel" />;
}

/** A walkthrough in the thread: its stops, the one being shown, and a way back in. */
function TourCard({ walk }: { walk: Walkthrough }) {
  const tour = useStore((s) => s.tour);
  const playing = tour?.walk.id === walk.id;
  const quizzing = useStore((s) => s.quizzing === walk.id);
  const quizzed = useStore((s) => s.feed.some((f) => f.kind === 'questions' && f.set.walkthroughId === walk.id));
  const st = useStore.getState;
  return (
    <div className="vx-card vx-tour-card">
      <div className="vx-tour-card-head">
        <Icon name="play" size={13} />
        <span style={{ flex: 1, fontWeight: 500 }}>{walk.title}</span>
        <span className="mono muted" style={{ fontSize: 11 }}>{walk.stops.length} stops</span>
      </div>
      <ol className="vx-tour-stops">
        {walk.stops.map((s, i) => (
          <li key={s.id}>
            <button className={`vx-tour-stop ${playing && tour!.index === i ? 'on' : ''}`} onClick={() => (playing ? st().tourGo(i) : st().playWalkthrough(walk, i))}>
              <span className="mono muted vx-tour-n">{i + 1}</span>
              <span className="mono vx-tour-stop-sym">{s.name}</span>
              <span className="muted vx-tour-stop-file">{s.file.split('/').pop()}:{s.lines.start}</span>
            </button>
          </li>
        ))}
      </ol>
      <div className="vx-tour-card-foot">
        {playing && <button className="btn sm ghost" onClick={() => st().open(FLOW_TAB)}><Icon name="flow" size={12} /> Flow view</button>}
        {playing
          ? <button className="btn sm ghost" onClick={() => st().endTour()}>End walkthrough</button>
          : <button className="btn sm" onClick={() => st().playWalkthrough(walk)}><Icon name="play" size={12} /> Play again</button>}
        {quizzing
          ? <span className="muted px" style={{ fontSize: 12 }}>writing questions…</span>
          : !playing && !quizzed && walk.notesReady && <button className="btn sm ghost" onClick={() => void st().quizTour(walk.id)}><Icon name="ask" size={12} /> Check my understanding</button>}
      </div>
    </div>
  );
}

function EmptyThread() {
  const send = useStore.getState().send;
  const core = useStore((s) => s.core);
  const sample = useStore((s) => isSample(s.project?.rootPath));
  const ideas = !core
    ? ['Add login with email and password', 'Walk me through GET /tasks', 'Run the tests']
    : sample
      ? ['Make sign-ins last 30 days', 'Walk me through GET /tasks', 'Run the tests']
      : ['Walk me through how this project starts', 'Find the riskiest function in this codebase', 'Add tests for the main entry point'];
  return (
    <div className="vx-empty">
      <div className="vx-empty-scene">
        <DeskLamp scale={4} />
        <Lumi mood="sleep" scale={4} />
      </div>
      <h2 className="display">What are we building?</h2>
      <div className="vx-suggest">
        {ideas.map((s) => (
          <button key={s} className="vx-suggest-row" onClick={() => send(s)}>
            <span>{s}</span>
            <Icon name="chev" size={14} />
          </button>
        ))}
      </div>
    </div>
  );
}

function FeedRow({ item }: { item: FeedItem }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="vx-msg-user">
          {item.text}
          {item.context && <div className="vx-msg-ctx">{item.context.map((c) => <span key={c} className="mono"><Icon name={isImageName(c) ? 'file-image' : 'code'} size={11} /> {c}</span>)}</div>}
        </div>
      );
    case 'agent':
      if (!/[\p{L}\p{N}]/u.test(item.text)) return null; // nothing worth showing yet (a lone "." or whitespace)
      return (
        <div className="vx-msg-agent">
          <div className="vx-avatar"><Lumi mood={item.done ? 'awake' : 'awake'} /></div>
          <div className="vx-msg-body"><Markdown text={item.text} tail={!item.done && <span className="vx-caret" />} /></div>
        </div>
      );
    case 'tools':
      return <Tools items={item.items} />;
    case 'clarify':
      return <ClarifyCard id={item.id} questions={item.questions} answers={item.answers} />;
    case 'questions':
      return <QuestionsCard item={item} />;
    case 'tour':
      return <TourCard walk={item.walk} />;
    case 'command':
      return <CommandCard run={item.run} out={item.out} />;
    case 'plan':
      return <PlanCard />;
    case 'step':
      return <StepCard stepId={item.stepId} />;
    case 'check':
      return (
        <div className="vx-check">
          <Icon name={item.result.passed ? 'check' : 'x'} size={14} stroke={2.2} color={item.result.passed ? 'var(--added)' : 'var(--removed)'} />
          <span className="mono">{item.result.name}</span>
          <span className="muted">{item.result.detail}</span>
          {item.result.passed && <span style={{ marginLeft: 'auto' }}><Lumi mood="happy" /></span>}
        </div>
      );
  }
}

const PAST: [RegExp, string][] = [[/^Running /, 'Ran '], [/^Reading /, 'Read '], [/^Finding /, 'Found '], [/^Searching /, 'Searched '], [/^Listing /, 'Listed '], [/^Editing /, 'Edited '], [/^Writing /, 'Wrote ']];
const pastTense = (label: string) => PAST.reduce((l, [re, to]) => l.replace(re, to), label);

function Tools({ items }: { items: ToolActivity[] }) {
  const [open, setOpen] = useState(false);
  const running = items.filter((t) => t.state === 'run');
  const done = items.filter((t) => t.state !== 'run');
  const fold = !open && done.length > 4;
  const shown = fold ? [...done.slice(-2), ...running] : items;
  return (
    <div className="vx-tools">
      {fold && (
        <button className="vx-tool vx-tool-more" onClick={() => setOpen(true)}>
          <Icon name="chev" size={13} color="var(--text-4)" stroke={2.2} />
          <span className="muted">{done.length - 2} earlier steps</span>
        </button>
      )}
      {shown.map((t) => (
        <div key={t.id} className="vx-tool" title={t.label}>
          {t.state === 'run' ? <Icon name="spin" size={13} spin color="var(--accent-text)" stroke={2.2} /> : <Icon name="check" size={13} color="var(--text-4)" stroke={2.2} />}
          <span className={t.state === 'run' ? 'vx-tool-label' : 'vx-tool-label muted'}>{t.state === 'run' ? t.label : pastTense(t.label)}</span>
        </div>
      ))}
    </div>
  );
}

/**
 * veeria's questions before it plans, one at a time (issue 57): picking an answer moves to
 * the next question. "Answer and plan" is always there and uses the picks so far (each
 * question starts on its first suggestion). Once answered, the card lists every answer.
 */
function ClarifyCard({ id, questions, answers }: { id: string; questions: ClarifyQuestion[]; answers?: Record<string, string> }) {
  const [pick, setPick] = useState<Record<string, string>>(() => Object.fromEntries(questions.map((q) => [q.id, q.suggestions[0]])));
  const [step, setStep] = useState(0);
  const done = !!answers;
  const n = questions.length;
  const optsRef = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  useEffect(() => {
    // After moving on, keyboard focus goes to the next question's picked option.
    if (!moved.current) return;
    moved.current = false;
    optsRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
  }, [step]);
  // ⌘↵ answers with the picks so far, as the button says. Only the newest open card listens,
  // and only for a key nothing else took (the composer sends on it, the editor uses it).
  const latest = useStore((s) => [...s.feed].reverse().find((f) => f.kind === 'clarify')?.id === id);
  const pickRef = useRef(pick);
  pickRef.current = pick;
  useEffect(() => {
    if (done || !latest) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.closest?.('.monaco-editor'))) return;
      e.preventDefault();
      useStore.getState().answerClarify(id, n ? pickRef.current : {});
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [done, latest, id, n]);
  if (done) {
    return (
      <div className="card vx-block vx-clarify">
        <div className="vx-block-head">
          <span className="vx-block-title">Before I plan</span>
          <span className="muted">{n === 1 ? '1 answer' : `${n} answers`}</span>
        </div>
        <dl className="vx-clarify-done">
          {questions.map((q) => (
            <div key={q.id}>
              <dt>{q.question}</dt>
              <dd>{answers[q.id] || <span className="muted">veeria decides</span>}</dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }
  if (!n) {
    // No questions came: still let the person send the plan on its way.
    return (
      <div className="card vx-block vx-clarify">
        <div className="vx-block-head"><span className="vx-block-title">Before I plan</span></div>
        <div className="vx-block-actions">
          <button className="btn primary sm" onClick={() => useStore.getState().answerClarify(id, {})}>Plan it</button>
        </div>
      </div>
    );
  }
  const q = questions[Math.min(step, n - 1)];
  const choose = (s: string) => {
    setPick((p) => ({ ...p, [q.id]: s }));
    if (step < n - 1) { moved.current = true; setStep(step + 1); }
  };
  const arrows = (e: React.KeyboardEvent, k: number) => {
    const d = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    const next = (k + d + q.suggestions.length) % q.suggestions.length;
    setPick((p) => ({ ...p, [q.id]: q.suggestions[next] }));
    optsRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  };
  return (
    <div className="card vx-block vx-clarify">
      <div className="vx-block-head">
        <span className="vx-block-title">Before I plan</span>
        {n > 1 && (
          <span className="vx-clarify-steps" aria-label={`Question ${step + 1} of ${n}`}>
            {questions.map((x, k) => (
              <button key={x.id} className={`vx-clarify-dot ${k === step ? 'on' : ''} ${k < step ? 'seen' : ''}`} onClick={() => setStep(k)} aria-label={`Question ${k + 1}`} />
            ))}
            <span className="muted">{step + 1} of {n}</span>
          </span>
        )}
      </div>
      <div className="vx-q" key={q.id}>
        <div className="vx-q-text">{q.question}</div>
        <div className="vx-q-opts" role="radiogroup" aria-label={q.question} ref={optsRef}>
          {q.suggestions.map((s, k) => {
            const on = pick[q.id] === s;
            return (
              <button key={s} role="radio" aria-checked={on} tabIndex={on ? 0 : -1} className={`vx-opt ${on ? 'on' : ''}`} onClick={() => choose(s)} onKeyDown={(e) => arrows(e, k)}>
                <span className="vx-opt-mark" aria-hidden="true" />
                <span>{s}</span>
              </button>
            );
          })}
        </div>
      </div>
      <div className="vx-block-actions">
        {step > 0 && <button className="btn ghost sm" onClick={() => setStep(step - 1)}>Back</button>}
        {step < n - 1 && <button className="btn sm" onClick={() => setStep(step + 1)}>Next</button>}
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm" onClick={() => useStore.getState().answerClarify(id, {})}>Skip, you decide</button>
        <button className={`btn sm ${step === n - 1 ? 'primary' : ''}`} onClick={() => useStore.getState().answerClarify(id, pick)}>
          Answer and plan <kbd>{showChord('mod+enter')}</kbd>
        </button>
      </div>
    </div>
  );
}

function QuestionsCard({ item }: { item: Extract<FeedItem, { kind: 'questions' }> }) {
  const { set } = item;
  const [draft, setDraft] = useState<Record<string, string>>(() => item.answers ?? {});
  const fb = (id: string) => item.feedback?.find((f) => f.questionId === id);
  const right = (id: string) => fb(id)?.correct === true;
  // A question is open until it is graded right, or the set is cleared.
  const open = (id: string) => !item.cleared && !right(id);
  const ready = set.questions.every((q) => !open(q.id) || (draft[q.id] ?? '').trim());
  const changed = set.questions.some((q) => open(q.id) && (draft[q.id] ?? '').trim() !== (item.answers?.[q.id] ?? '').trim());
  const done = item.cleared || item.skipped;
  const submit = () => {
    const answers = Object.fromEntries(set.questions.filter((q) => open(q.id)).map((q) => [q.id, (draft[q.id] ?? '').trim()]));
    useStore.getState().answerQuestions(set.id, answers);
  };
  const graded = set.questions.filter((q) => fb(q.id)).length;
  const correct = set.questions.filter((q) => right(q.id)).length;

  if (item.skipped) {
    return (
      <div className="vx-check">
        <Icon name="ask" size={14} color="var(--text-4)" />
        <span className="muted">Skipped {set.questions.length} question{set.questions.length === 1 ? '' : 's'} about this {set.walkthroughId ? 'walkthrough' : 'change'}.</span>
        <button className="btn ghost xs" style={{ marginLeft: 'auto' }} onClick={() => useStore.setState((s) => ({ feed: s.feed.map((f) => (f.id === item.id && f.kind === 'questions' ? { ...f, skipped: false } : f)) }))}>Answer now</button>
      </div>
    );
  }

  return (
    <div className={`card vx-block vx-qs ${set.required && !item.cleared ? 'required' : ''}`}>
      <div className="vx-block-head">
        <span className="vx-block-title">Check your understanding</span>
        <span className="muted">
          {item.cleared ? `${correct} of ${set.questions.length} right · done` : set.required ? 'Required before the next task' : 'Optional'}
        </span>
      </div>
      {set.questions.map((q, i) => {
        const f = fb(q.id);
        const locked = !open(q.id) || item.grading || done;
        return (
          <div key={q.id} className="vx-q">
            <div className="vx-q-text">
              <span className="mono muted">{i + 1}</span> {q.question}
            </div>
            {q.file && (
              <button className="vx-q-code mono" onClick={() => useStore.getState().showRange(q.file!, q.range?.start ?? 1, q.range?.end ?? q.range?.start ?? 1)} title="Show this code in the editor">
                <Icon name="code" size={12} /> {q.file.split('/').pop()}{q.range ? `:${q.range.start}${q.range.end > q.range.start ? `-${q.range.end}` : ''}` : ''}
              </button>
            )}
            {q.choices.length > 0 ? (
              <div className="vx-q-opts">
                {q.choices.map((c) => (
                  <button key={c} disabled={locked} className={`vx-opt ${draft[q.id] === c ? 'on' : ''}`} onClick={() => setDraft((d) => ({ ...d, [q.id]: c }))}>{c}</button>
                ))}
              </div>
            ) : (
              <textarea
                className="vx-q-answer"
                rows={2}
                placeholder="In your own words"
                disabled={locked}
                value={draft[q.id] ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, [q.id]: e.target.value }))}
                onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && ready && !item.grading) { e.preventDefault(); e.stopPropagation(); submit(); } }}
              />
            )}
            {f && (
              <div className={`vx-q-feedback ${f.correct === true ? 'ok' : f.correct === false ? 'no' : ''}`}>
                <Icon name={f.correct === true ? 'check' : f.correct === false ? 'x' : 'ask'} size={13} stroke={2.2} />
                <span>{f.feedback}</span>
              </div>
            )}
          </div>
        );
      })}
      {item.error && <p className="vx-q-error">{item.error}</p>}
      {!done && (
        <div className="vx-block-actions">
          <button className="btn primary sm" disabled={!ready || item.grading || (graded > 0 && !changed)} onClick={submit}>
            {item.grading ? 'veeria is grading…' : graded ? 'Try again' : 'Check answers'}
          </button>
          {!set.required && <button className="btn ghost sm" disabled={item.grading} onClick={() => useStore.getState().skipQuestions(set.id)}>Skip</button>}
          {graded > 0 && !item.grading && <span className="muted vx-q-tally">{correct} of {set.questions.length} right</span>}
        </div>
      )}
    </div>
  );
}

function PlanCard() {
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  const applyKey = useShortcut('lumi.apply');
  if (!plan) return null;
  const draft = plan.status === 'draft';
  const { updateStep, approvePlan, open } = useStore.getState();
  return (
    <div className="card vx-block">
      <div className="vx-block-head">
        <span className="vx-block-title">Change plan</span>
        <span className="muted">{plan.steps.length} steps</span>
      </div>
      <div className="vx-plan-goal">
        <span>{plan.goal}</span>
        <span className="mono muted" style={{ fontSize: 11.5 }}>entry {plan.entrySymbol}</span>
      </div>
      <ol className="vx-steps">
        {plan.steps.map((st) => {
          const hs = stepHunks(hunks, st.id).filter((h) => h.tier !== 'mechanical');
          const decided = hs.filter((h) => h.decision !== 'pending').length;
          return (
            <li key={st.id} className={`vx-step ${st.status}`}>
              <span className="vx-step-n mono">
                {st.status === 'applied' ? <Icon name="check" size={13} stroke={2.2} color="var(--added)" /> : st.order}
              </span>
              <div className="vx-step-main">
                <div className="vx-step-line">
                  <button className="vx-link mono" onClick={() => open(st.file)}>{st.file}</button>
                  <span style={{ flex: 1 }} />
                  <span className={`tag ${st.tier}`}>{st.tier}</span>
                </div>
                <div>{st.intent}</div>
                <div className="muted" style={{ fontSize: 12 }}>Why: {st.why}</div>
                <div className="vx-step-line" style={{ marginTop: 4 }}>
                  {draft ? (
                    <div className="vx-seg" role="radiogroup" aria-label="Who writes this step">
                      <button className={st.mode === 'review' ? 'on' : ''} onClick={() => updateStep(st.id, { mode: 'review' })}>veeria writes</button>
                      <button className={st.mode === 'coach' ? 'on' : ''} onClick={() => updateStep(st.id, { mode: 'coach' })}>you write</button>
                    </div>
                  ) : (
                    <span className="muted" style={{ fontSize: 11.5 }}>
                      {st.mode === 'coach' ? 'you write' : st.status === 'reviewing' ? `${decided} of ${hs.length} decided` : st.status === 'proposed' ? 'drafted' : st.status}
                    </span>
                  )}
                  <span className="mono muted vx-step-syms" title={st.plannedSymbols.join(', ')}>{st.plannedSymbols.join(', ')}</span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="vx-block-actions">
        {draft ? (
          <>
            <button className="btn primary sm" onClick={approvePlan}>Approve plan {applyKey && <kbd>{applyKey}</kbd>}</button>
            <button className="btn sm" onClick={() => open(FLOW_TAB)}><Icon name="flow" size={13} /> Flow view</button>
          </>
        ) : (
          <>
            {plan.steps.length > 0 && plan.steps.every((x) => x.status === 'applied' || x.status === 'skipped') && (
              <button className="btn primary sm" onClick={() => commitPlanSteps(plan)}><Icon name="branch" size={13} /> Commit these steps</button>
            )}
            {plan.steps.some((x) => x.status === 'applied') && <button className="btn sm" onClick={openReview}><Icon name="changes" size={13} /> Review all changes</button>}
            <button className="btn sm" onClick={() => open(FLOW_TAB)}><Icon name="flow" size={13} /> Flow view</button>
          </>
        )}
      </div>
    </div>
  );
}

function StepCard({ stepId }: { stepId: string }) {
  const step = useStore((s) => s.plan?.steps.find((x) => x.id === stepId));
  const total = useStore((s) => s.plan?.steps.length ?? 0);
  const hunks = useStore((s) => s.hunks);
  const focused = useStore((s) => s.focusedHunk);
  const applyKey = useShortcut('lumi.apply');
  const coach = useStore((s) => s.coach);
  if (!step) return null;
  const hs = stepHunks(hunks, stepId);
  const units = reviewUnits(hs);
  const auto = hs.filter((h) => h.tier === 'mechanical');
  const open = units.filter((u) => unitDecision(u.hunkIds.map((id) => hunks[id])) === 'pending').length;
  const applied = step.status === 'applied';
  const later = hs.filter((h) => h.auto && h.tier === 'routine').length;
  const pendingUnits = units.filter((u) => unitDecision(u.hunkIds.map((id) => hunks[id])) === 'pending');
  const routineOpen = pendingUnits.filter((u) => u.tier === 'routine').length;
  const riskyOpen = pendingUnits.length - routineOpen;
  const { applyStep } = useStore.getState();
  const openFile = (file: string) => reveal(file);

  if (applied) {
    return (
      <div className="vx-step-done" onClick={() => openFile(step.file)}>
        <Icon name="check" size={14} stroke={2.2} color="var(--added)" />
        <span>Step {step.order} applied</span>
        <span className="mono muted vx-ellipsis">{step.file}</span>
        {later > 0 && <span className="tag" title="Applied on its own: this folder is on Autopilot. It waits in Learn until you have read it.">read later</span>}
      </div>
    );
  }

  return (
    <div className="card vx-block lamp">
      <div className="vx-block-head">
        <span className="vx-block-title">Step {step.order} of {total}</span>
        <button className="vx-link mono muted" onClick={() => openFile(step.file)}>{step.file}</button>
      </div>
      <div>{step.intent}</div>
      {step.mode === 'coach' ? (
        coach?.stepId === step.id ? <CoachCard coach={coach} /> : null
      ) : (
        <div className="vx-units">
          {units.map((u) => {
            const d = unitDecision(u.hunkIds.map((id) => hunks[id]));
            const h = hunks[u.hunkIds[0]];
            return (
              <button key={u.id} className={`vx-unit ${focused === u.id ? 'on' : ''}`} onClick={() => reveal(step.file, { symbol: u.symbol, hunkId: u.id })}>
                <Icon
                  name={d === 'pending' ? 'ring' : d === 'rejected' ? 'x' : 'check'}
                  size={13}
                  stroke={2}
                  color={d === 'pending' ? 'var(--text-3)' : d === 'rejected' ? 'var(--removed)' : 'var(--added)'}
                />
                <span className="mono vx-ellipsis">{u.symbol}</span>
                <span className="muted vx-ellipsis" style={{ flex: 1 }}>{h.title}</span>
                <span className={`tag ${u.tier}`}>{u.tier}</span>
              </button>
            );
          })}
          {auto.length > 0 && (
            <div className="vx-unit auto">
              <Icon name="zap" size={13} color="var(--added)" />
              <span className="muted vx-ellipsis" style={{ flex: 1 }}>
                {auto.length} mechanical change applied: {auto.map((a) => a.title.toLowerCase()).join(', ')}
              </span>
              <span className="tag mechanical">auto</span>
            </div>
          )}
        </div>
      )}
      {step.mode === 'review' && (
        <div className="vx-block-actions">
          {routineOpen > 0 ? (
            <button className="btn primary sm" onClick={() => useStore.getState().acceptRoutine(step.id)} data-testid="accept-routine">
              {riskyOpen ? `Accept ${routineOpen} routine` : 'Accept and apply'} <kbd>{showChord('shift+enter')}</kbd>
            </button>
          ) : (
            <button className="btn primary sm" disabled={open > 0} onClick={() => applyStep(step.id)}>
              Apply step {applyKey && <kbd>{applyKey}</kbd>}
            </button>
          )}
          <span className="muted" style={{ fontSize: 12 }}>
            {routineOpen > 0 && riskyOpen > 0 ? `${riskyOpen} risky left` : open > 0 ? `${open} open` : null}
          </span>
        </div>
      )}
    </div>
  );
}

/** The card a typed message answers, if one is open: the engine takes the next message as its reply. */
type ReplyTo = 'plan' | 'command' | 'clarify' | null;
const replyHint: Record<Exclude<ReplyTo, null>, { hint: string; placeholder: string }> = {
  plan: { hint: 'Your message goes to the plan above as feedback, and veeria revises it. Use the approve button to go ahead as is.', placeholder: 'What should change in the plan?' },
  command: { hint: 'Your message declines the command above and tells veeria why. Use Run it to allow it.', placeholder: 'Why not, or what to run instead?' },
  clarify: { hint: "Your message answers veeria's question above.", placeholder: 'Answer in your own words' },
};
function useReplyTo(): ReplyTo {
  return useStore(openCard);
}

function Composer() {
  // The draft lives in the store, so a send that stops (unsaved files, a failed save) keeps it.
  const text = useStore((s) => s.draft);
  const setText = (draft: string) => useStore.setState({ draft });
  const mode = useStore((s) => s.thread.mode);
  const status = useStore((s) => s.thread.status);
  const ref = useRef<HTMLTextAreaElement>(null);
  const { send, setMode } = useStore.getState();
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(160, el.scrollHeight) + 'px';
  }, [text]);
  const atts = useStore((s) => s.attachments);
  const active = useStore((s) => s.active);
  const sendCtx = useStore((s) => s.sendEditorContext);
  const focus = useEditorFocus();
  const ctxLabel = active && !isViewTab(active) ? (focus.path === active ? contextLabel(active, focus.start, focus.end, focus.selected) : active.split('/').pop()!) : null;
  // "Answers required": the core refuses new work until the open set is answered.
  const gate = useStore((s) => s.feed.some((f) => f.kind === 'questions' && f.set.required && !f.cleared));
  const replyTo = useReplyTo();
  const picker = useRef<HTMLInputElement>(null);
  const [pasteErr, setPasteErr] = useState<string | null>(null);
  // The desktop app asks the OS for paths; the browser demo only has file names.
  const attachClick = () => void pickAttachments().then((done) => done || picker.current?.click());
  const cmenu = useComposerMenu(text, setText, ref);
  const history = usePromptHistory(text, setText);
  const submit = () => {
    if (gate || (!text.trim() && !atts.length)) return;
    // "/new" or "/stop" typed out in full runs the command instead of sending it.
    rememberPrompt(text);
    history.reset();
    const slash = !atts.length && slashOf(text);
    if (slash) {
      setText('');
      runSlash(slash);
      return;
    }
    // Files named with @ go along as attachments. A reply to an open card cannot carry
    // files, so there the @path stays plain text and veeria reads the file itself.
    const root = useStore.getState().project?.rootPath;
    const named = mentionedFiles(text, cmenu.files);
    if (root && named.length && !replyTo) useStore.getState().attachFiles(named.map((p) => `${root.replace(/[\\/]+$/, '')}/${p}`));
    // A project command ("/review-route tasks") goes out as its expanded prompt.
    const expanded = expandSlash(text);
    if (expanded === null) { void send(text); return; }
    void send(expanded).then((r) => { if ((r === 'sent' || r === 'queued' || r === 'asked') && useStore.getState().draft === text) setText(''); });
  };
  // Mid-turn, a message waits for the end of the turn.
  const queues = status === 'working' && !replyTo;
  return (
    <div className="vx-composer">
      <TurnBar />
      <QueuedMessages />
      {gate && (
        <div className="vx-composer-gate">
          <Icon name="ask" size={13} /> Answer veeria's questions above to start the next task. Answers required is on for this project.
        </div>
      )}
      {!gate && replyTo && (
        <div className="vx-composer-gate" data-testid="composer-reply-to">
          <Icon name="ask" size={13} /> {replyHint[replyTo].hint}
        </div>
      )}
      {pasteErr && (
        <div className="vx-composer-gate" role="alert" data-testid="paste-error">
          <Icon name="ask" size={13} /> {pasteErr}
        </div>
      )}
      <SendAskCard />
      <div className="vx-composer-box">
        {cmenu.menu}
        {(atts.length > 0 || ctxLabel) && (
          <div className="vx-attach">
            {ctxLabel && (
              <button
                className={`vx-attach-chip vx-ctx-chip ${sendCtx ? '' : 'off'}`}
                data-testid="editor-context-chip"
                aria-pressed={sendCtx}
                title={sendCtx ? 'veeria sees this file, your selection and your open tabs. Click to leave them out of this message.' : 'Left out of this message. Click to include the editor context.'}
                onClick={() => useStore.setState((s) => ({ sendEditorContext: !s.sendEditorContext }))}
              >
                <Icon name="target" size={11} /> {ctxLabel}
              </button>
            )}
            {atts.map((a) => (
              <span key={a.id} className="vx-attach-chip" title={a.path ?? a.text.slice(-600)}>
                <Icon name={a.path ? (isImageName(a.label) ? 'file-image' : 'file-text') : 'code'} size={11} /> {a.label}
                {!a.path && <span className="muted">{a.text.split('\n').length} lines</span>}
                <button aria-label={`Remove ${a.label}`} onClick={() => useStore.getState().detach(a.id)}><Icon name="close" size={10} /></button>
              </span>
            ))}
          </div>
        )}
        <label htmlFor="vx-cmp" className="sr-only">Message veeria</label>
        <textarea
          id="vx-cmp"
          ref={ref}
          rows={2}
          value={text}
          placeholder={replyTo ? replyHint[replyTo].placeholder : queues ? 'Write the next message. It is sent when this turn ends' : 'Ask veeria, or describe a change. @ for files, / for commands'}
          onPaste={(e) => { setPasteErr(null); void pasteImages(e).then(setPasteErr); }}
          onChange={(e) => { setText(e.target.value); cmenu.onCaret(); }}
          onSelect={cmenu.onCaret}
          aria-controls={cmenu.menu ? 'vx-cmenu' : undefined}
          onKeyDown={(e) => {
            if (cmenu.onKeyDown(e) || history.onKeyDown(e)) return;
            // Enter that confirms an IME composition (Chinese, Japanese, Korean input) picks
            // the text; it must not send. WebKit reports that Enter with keyCode 229.
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="vx-composer-row">
          <div className="vx-seg" role="radiogroup" aria-label="Mode">
            <button className={mode === 'review' ? 'on' : ''} onClick={() => setMode('review')}>Review</button>
            <button className={mode === 'coach' ? 'on' : ''} onClick={() => setMode('coach')}>Coach</button>
          </div>
          <button className="btn ghost icon sm" aria-label="Attach files" title="Attach files (images, PDFs, text)" onClick={attachClick}>
            <Icon name="clip" size={14} />
          </button>
          <input ref={picker} type="file" multiple hidden onChange={(e) => {
            useStore.getState().attachFiles([...(e.target.files ?? [])].map((f) => f.name));
            e.target.value = '';
          }} />
          <span style={{ flex: 1 }} />
          <ModelChip inComposer />
          <button className="btn primary icon sm" aria-label={queues ? 'Queue message' : 'Send'} title={queues ? 'Queue message' : 'Send'} disabled={gate || (!text.trim() && !atts.length)} onClick={submit}>
            <Icon name="send" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}
