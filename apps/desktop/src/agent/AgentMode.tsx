import { useEffect, useMemo, useRef, useState } from 'react';
import { ThreadRow, useThreadsVersion } from '../history/threadActions';
import { Splitter, usePanes, useWinWidth, fitAgent } from '../shell/panes';
import type { CheckResult, Hunk, ThreadSummary } from '@veeria/contracts';
import { useStore, stepHunks, FLOW_TAB } from '../state/store';
import { usePrefs } from '../state/prefs';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { Parallel } from './Parallel';
import { ago } from '../history/HistoryPanel';
import { FlowView } from '../flow/FlowView';
import { CodeEditor } from '../editor/CodeEditor';
import { AgentPanel } from './AgentPanel';
import { useBrief, askAbout, openReview, type BriefTab } from './brief';

/**
 * Agent mode: your threads on the left, the conversation in the middle, and a live
 * briefing on the right (the map of touched functions, every change with its reason,
 * the code on demand, and a report at the end). Routine steps go through on their own;
 * risky ones stop in the chat for you.
 */
export function AgentMode() {
  return (
    <div className="vx-agent-mode">
      <ThreadRail />
      <AgentPanel center />
      <Briefing />
    </div>
  );
}

/** The edge of the thread list (drag right to widen) or of the briefing (drag left to widen). */
function PaneSplit({ pane }: { pane: 'rail' | 'brief' }) {
  const value = usePanes((p) => p[pane]);
  const start = useRef(value);
  // Every size goes through fitAgent, so the two panes together always leave the chat room.
  const shown = (p = usePanes.getState()) => fitAgent(window.innerWidth, p.rail, p.brief)[pane];
  return (
    <Splitter
      label={pane === 'rail' ? 'Resize thread list' : 'Resize briefing'}
      className={pane === 'rail' ? 'vx-split-edge right' : 'vx-split-edge'}
      value={shown()}
      onStart={() => { start.current = shown(); }}
      onDrag={(dx) => {
        const p = usePanes.getState();
        const want = start.current + (pane === 'rail' ? dx : -dx);
        p.set({ [pane]: shown({ ...p, [pane]: want }) });
      }}
      onReset={() => usePanes.getState().set({ [pane]: pane === 'rail' ? 232 : 480 })}
    />
  );
}

/* ---------- Threads ---------- */

function ThreadRail() {
  const project = useStore((s) => s.project);
  const threadId = useStore((s) => s.threadId);
  const status = useStore((s) => s.thread.status);
  const title = useStore((s) => s.thread.title);
  const loading = useStore((s) => s.loadingThread);
  const [list, setList] = useState<ThreadSummary[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const version = useThreadsVersion((v) => v.v);
  const railOpen = useBrief((b) => b.railOpen);
  const railW = fitAgent(useWinWidth(), usePanes((p) => p.rail), usePanes((p) => p.brief)).rail;

  useEffect(() => {
    if (!project) return;
    let live = true;
    call('threads_list', { projectId: project.id })
      .then((r) => { if (live) setList(r as ThreadSummary[]); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [project, threadId, status, title, version]);

  const nameOf = (t: ThreadSummary) => (t.id === threadId && t.title === 'New thread' ? title : t.title === 'New thread' ? 'Untitled thread' : t.title);
  const rows = list.filter((t) => t.id === threadId || (t.messageCount > 0 && !(t.title === 'New thread' && t.updatedAt <= t.createdAt)));
  const open = (id: string) => {
    setErr(null);
    useStore.getState().loadThread(id).then(() => useBrief.setState({ railOpen: false })).catch((e) => setErr(String(e)));
  };
  const line = (t: ThreadSummary) => (t.id === threadId ? (status === 'working' ? 'Working' : status === 'awaiting-you' ? 'Needs you' : 'Open') : t.status === 'awaiting-you' ? 'Needs you' : ago(t.updatedAt));

  return (
    <nav className={`vx-rail ${railOpen ? 'open' : ''}`} aria-label="Threads" style={{ width: railW }}>
      <PaneSplit pane="rail" />
      <button className="vx-rail-new" onClick={() => void useStore.getState().newThread()}>
        <Icon name="plus" size={14} /> New task
      </button>
      <Parallel />
      <div className="vx-rail-list">
        {err && <p className="vx-rail-note err" role="alert">Couldn't open that thread. {err.replace(/^Error: /, '')} Click it to try again.</p>}
        {rows.length === 0 && <p className="vx-rail-note">Your tasks show up here.</p>}
        {rows.map((t) => {
          const waiting = line(t) === 'Needs you';
          return (
            <ThreadRow key={t.id} thread={t} name={nameOf(t)} className={`vx-rail-row ${t.id === threadId ? 'on' : ''}`} disabled={loading} onOpen={() => open(t.id)}>
              <span className="vx-rail-title">{nameOf(t)}</span>
              <span className={`vx-rail-meta ${waiting ? 'wait' : ''}`}>{line(t)}</span>
            </ThreadRow>
          );
        })}
      </div>
    </nav>
  );
}

/* ---------- Briefing ---------- */

const TABS: [BriefTab, string][] = [['map', 'Map'], ['changes', 'Changes'], ['code', 'Code'], ['report', 'Report']];

/** Arrow keys, Home and End move between the briefing tabs. */
function tabKeys(e: React.KeyboardEvent) {
  const i = TABS.findIndex(([id]) => id === useBrief.getState().tab);
  const n = TABS.length;
  const to = e.key === 'ArrowRight' ? (i + 1) % n : e.key === 'ArrowLeft' ? (i - 1 + n) % n : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
  if (to < 0) return;
  e.preventDefault();
  useBrief.getState().setTab(TABS[to][0]);
  document.getElementById(`vx-brief-tab-${TABS[to][0]}`)?.focus();
}

function Briefing() {
  const tab = useBrief((b) => b.tab);
  const briefW = fitAgent(useWinWidth(), usePanes((p) => p.rail), usePanes((p) => p.brief)).brief;
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  const currentStepId = useStore((s) => s.currentStepId);
  const count = useMemo(() => Object.values(hunks).filter((h) => plan?.steps.some((x) => x.id === h.stepId)).length, [hunks, plan]);
  const finished = !!plan && plan.steps.length > 0 && plan.steps.every((x) => x.status === 'applied' || x.status === 'skipped');

  // Follow the work: a risky change waiting on you opens its code; a finished plan opens the report.
  const waiting = useStore((s) => {
    const id = s.currentStepId;
    if (!id) return null;
    const h = stepHunks(s.hunks, id).find((x) => x.decision === 'pending' && x.tier === 'risky');
    return h ? h.id : null;
  });
  useEffect(() => {
    if (!waiting) return;
    const st = useStore.getState();
    const h = st.hunks[waiting];
    const step = h && st.plan?.steps.find((x) => x.id === h.stepId);
    if (step) useBrief.getState().show(step.file, h.symbol, h.id);
  }, [waiting]);
  useEffect(() => { if (finished) useBrief.getState().setTab('report'); }, [finished]);
  useEffect(() => { if (currentStepId && useBrief.getState().tab === 'report') useBrief.getState().setTab('map'); }, [currentStepId]);

  return (
    <aside className="vx-brief" aria-label="Briefing" style={{ width: briefW }}>
      <PaneSplit pane="brief" />
      <div className="vx-brief-tabs" role="tablist" aria-label="Briefing" onKeyDown={tabKeys}>
        {TABS.map(([id, label]) => (
          <button key={id} id={`vx-brief-tab-${id}`} role="tab" aria-selected={tab === id} aria-controls="vx-brief-panel" tabIndex={tab === id ? 0 : -1} className={tab === id ? 'on' : ''} onClick={() => useBrief.getState().setTab(id)}>
            {label}{id === 'changes' && count > 0 && <span className="vx-brief-n">{count}</span>}
          </button>
        ))}
      </div>
      <div className="vx-brief-body" role="tabpanel" id="vx-brief-panel" aria-labelledby={`vx-brief-tab-${tab}`}>
        {tab === 'map' && <MapTab />}
        {tab === 'changes' && <ChangesTab />}
        {tab === 'code' && <CodeTab />}
        {tab === 'report' && <ReportTab />}
      </div>
    </aside>
  );
}

function MapTab() {
  const plan = useStore((s) => s.plan);
  return (
    <div className="vx-brief-map">
      {plan && <h2 className="vx-brief-title">{plan.goal}</h2>}
      <FlowView compact />
    </div>
  );
}

const decisionIcon = (h: Hunk) =>
  h.decision === 'pending' ? <Icon name="ring" size={13} color="var(--accent-text)" /> : h.decision === 'rejected' ? <Icon name="x" size={13} color="var(--removed)" stroke={2.2} /> : <Icon name="check" size={13} color="var(--added)" stroke={2.2} />;

const decisionText = (h: Hunk) => (h.decision === 'pending' ? (h.tier === 'risky' ? 'waiting on you' : 'in review') : h.decision === 'rejected' ? 'rejected' : h.auto || h.tier === 'mechanical' ? 'applied' : h.decision);

/** Every change veeria made or wants to make, grouped by file and function, each with its reason. */
function ChangesTab() {
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  const show = useBrief((b) => b.show);
  if (!plan) return <p className="vx-brief-empty">Nothing changed yet. Each change and the reason for it will be listed here.</p>;
  return (
    <div className="vx-brief-scroll">
      {plan.steps.map((st) => {
        const hs = stepHunks(hunks, st.id);
        return (
          <section key={st.id} className="vx-brief-step">
            <div className="vx-brief-step-head">
              <span className="mono">{st.file}</span>
              <span className={`tag ${st.tier}`}>{st.tier}</span>
            </div>
            <p className="vx-brief-why">{st.why}</p>
            {hs.length === 0 && <p className="vx-brief-meta">{st.status === 'planned' ? 'Planned' : st.status}</p>}
            {hs.map((h) => (
              <button key={h.id} className="vx-brief-change" onClick={() => show(st.file, h.symbol, h.id)}>
                <span className="vx-brief-change-head">
                  {decisionIcon(h)}
                  <span className="mono">{h.symbol}</span>
                  <span className="vx-brief-meta">{h.tier} · {decisionText(h)}</span>
                </span>
                <span className="vx-brief-change-text">{h.reason || h.title}</span>
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}

/** The code behind a node or a change, with the review cards on it, and a way to ask about it. */
function CodeTab() {
  const brief = useBrief();
  const step = useStore((s) => (s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId) : undefined));
  const file = brief.file ?? step?.file ?? null;
  const graph = useStore((s) => s.graph);
  const node = graph?.nodes.find((n) => n.file === file && n.name === brief.symbol);
  // A file whose step hasn't been written yet has nothing to show.
  const notYet = useStore((s) => !!file && !!s.plan?.steps.some((x) => x.file === file && x.status === 'planned') && !s.tree.includes(file));
  useEffect(() => { if (file && !notYet) useStore.getState().open(file); }, [file, notYet]);
  // The picked change decides where the editor scrolls, not whichever card was focused before.
  useEffect(() => { if (brief.hunkId && useStore.getState().hunks[brief.hunkId]) useStore.getState().focusHunk(brief.hunkId); }, [brief.hunkId]);
  if (!file) return <p className="vx-brief-empty">Pick a function on the map or a change in the list to see its code here.</p>;
  const callers = graph && node ? graph.edges.filter((e) => e.to === node.id).map((e) => graph.nodes.find((n) => n.id === e.from)).filter(Boolean) : [];
  const callees = graph && node ? graph.edges.filter((e) => e.from === node.id).map((e) => graph.nodes.find((n) => n.id === e.to)).filter(Boolean) : [];
  const openEditor = () => {
    usePrefs.getState().setPref('layout', 'editor');
    useStore.getState().open(file);
  };
  return (
    <div className="vx-brief-code">
      <div className="vx-brief-code-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="mono vx-ellipsis vx-brief-code-sym">{brief.symbol ?? file.split('/').pop()}</div>
          <div className="vx-brief-meta vx-ellipsis">{file}</div>
        </div>
        {brief.symbol && <button className="btn sm" onClick={() => askAbout(brief.symbol!, file)}>Ask about this</button>}
        <button className="btn ghost sm" onClick={openEditor}>Open in editor</button>
      </div>
      {(node?.reason || callers.length > 0 || callees.length > 0) && (
        <div className="vx-brief-rel">
          {node?.reason && <p className="vx-brief-why">{node.reason}</p>}
          {callers.length > 0 && <p className="vx-brief-meta">Called by <span className="mono">{callers.map((n) => n!.name).join(', ')}</span></p>}
          {callees.length > 0 && <p className="vx-brief-meta">Calls <span className="mono">{callees.map((n) => n!.name).join(', ')}</span></p>}
        </div>
      )}
      {notYet
        ? <p className="vx-brief-empty">veeria hasn't written this file yet. It shows up here when its step starts.</p>
        : <div className="vx-brief-editor"><CodeEditor key={file} path={file} /></div>}
    </div>
  );
}

const lines = (t: string) => (t ? t.split('\n').length : 0);

/** The end-of-task summary, built from what actually happened, plus a written one on request. */
function ReportTab() {
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  const feed = useStore((s) => s.feed);
  // Only the checks run since the latest plan count toward this one.
  const checks = useMemo(() => {
    const out: CheckResult[] = [];
    for (const f of feed) {
      if (f.kind === 'plan') out.length = 0;
      else if (f.kind === 'check') out.push(f.result);
    }
    return out;
  }, [feed]);
  const working = useStore((s) => s.thread.status === 'working');
  const r = useMemo(() => {
    if (!plan) return null;
    const hs = Object.values(hunks).filter((h) => plan.steps.some((x) => x.id === h.stepId));
    const kept = hs.filter((h) => h.decision !== 'rejected' && h.decision !== 'pending');
    return {
      files: new Set(plan.steps.map((x) => x.file)).size,
      functions: new Set(hs.map((h) => `${h.stepId}:${h.symbol}`)).size,
      added: kept.reduce((n, h) => n + lines(h.decision === 'edited' ? h.userText ?? h.newText : h.newText), 0),
      removed: kept.reduce((n, h) => n + lines(h.oldText), 0),
      risky: hs.filter((h) => h.tier === 'risky' && h.decision !== 'pending'),
      routine: hs.filter((h) => h.tier !== 'risky' && (h.decision === 'accepted' || h.decision === 'edited')).length,
      rejected: hs.filter((h) => h.decision === 'rejected'),
      applied: plan.steps.filter((x) => x.status === 'applied').length,
    };
  }, [plan, hunks]);
  if (!plan || !r) return <p className="vx-brief-empty">When a task finishes, its report shows up here: what changed, what you decided, and what to check before you ship.</p>;
  const passed = checks.filter((c) => c.passed).length;
  const writeUp = () =>
    void useStore.getState().send('Write me a short report of this task: what you changed and why, the decisions you made for me, and what I should check before I ship it.');
  // The lead judges each check by its latest run, so a failure a later fix step cleared no longer counts.
  const latest = new Map(checks.map((c) => [c.name, c.passed]));
  const failing = [...latest.values()].filter((ok) => !ok).length;
  const finished = plan.steps.every((x) => x.status === 'applied' || x.status === 'skipped');
  // One plain sentence first; the numbers and lists sit below it.
  const lead = !finished
    ? `${r.applied} of ${plan.steps.length} steps in so far.`
    : working
      ? 'Done. Checks are still running.'
      : failing
        ? `Done, but ${failing} ${failing === 1 ? 'check fails' : 'checks fail'}.`
        : latest.size ? 'Done, and the checks pass.' : 'Done.';
  return (
    <div className="vx-brief-scroll">
      <p className="vx-brief-lead">{lead}</p>
      <h2 className="vx-brief-goal">{plan.goal}</h2>
      <p className="vx-brief-meta">
        {r.files} {r.files === 1 ? 'file' : 'files'} · {r.functions} {r.functions === 1 ? 'function' : 'functions'} · <span style={{ color: 'var(--added)' }}>+{r.added}</span> <span style={{ color: 'var(--removed)' }}>−{r.removed}</span> · {r.applied} of {plan.steps.length} steps applied
      </p>
      <div className="vx-brief-stats">
        <div><b>{r.risky.length}</b><span>risky, decided by you</span></div>
        <div><b>{r.routine}</b><span>routine, went through</span></div>
        <div><b>{checks.length ? `${passed}/${checks.length}` : '–'}</b><span>checks passing</span></div>
      </div>
      {r.risky.length > 0 && (
        <section className="vx-brief-sec">
          <h3>Worth a second look</h3>
          {r.risky.map((h) => (
            <button key={h.id} className="vx-brief-change" onClick={() => useBrief.getState().show(plan.steps.find((x) => x.id === h.stepId)?.file ?? '', h.symbol, h.id)}>
              <span className="vx-brief-change-head">{decisionIcon(h)}<span className="mono">{h.symbol}</span></span>
              <span className="vx-brief-change-text">{h.tierReason || h.reason}</span>
            </button>
          ))}
        </section>
      )}
      {r.rejected.length > 0 && (
        <section className="vx-brief-sec">
          <h3>You turned down</h3>
          {r.rejected.map((h) => <p key={h.id} className="vx-brief-why"><span className="mono">{h.symbol}</span>{h.rejectReason ? `: ${h.rejectReason}` : ''}</p>)}
        </section>
      )}
      <section className="vx-brief-sec">
        <h3>By file</h3>
        {plan.steps.map((x) => (
          <p key={x.id} className="vx-brief-why"><span className="mono">{x.file}</span> {x.intent}</p>
        ))}
      </section>
      <div className="vx-brief-actions">
        <button className="btn sm" disabled={working} onClick={writeUp}>Write it up in chat</button>
        {r.applied > 0 && <button className="btn sm" onClick={openReview}>Review all changes</button>}
        <button className="btn ghost sm" onClick={() => { usePrefs.getState().setPref('layout', 'editor'); useStore.getState().open(FLOW_TAB); }}>Full flow view</button>
      </div>
    </div>
  );
}
