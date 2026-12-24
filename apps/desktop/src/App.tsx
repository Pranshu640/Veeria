import { ModelPicker } from './models/ModelPicker';
import { useEffect } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB, REVIEW_TAB, isViewTab, groupView } from './state/store';
import { SettingsView } from './settings/SettingsView';
import { ShortcutsView } from './commands/ShortcutsView';
import { CodeMap, LEARN_TAB } from './learn/CodeMap';
import { SHORTCUTS_TAB, showChord, shortcutOf, useShortcut } from './commands/registry';
import { DiffView } from './git/DiffView';
import { TaskReview } from './review/TaskReview';
import { DIFF_PREFIX } from './git/SourceControl';
import { SINCE_PREFIX, SinceView } from './learn/SinceView';
import { wireGitRefresh } from './git/git';
import { useGlobalKeys } from './state/keys';
import { TitleBar, ActivityBar, SidePanel, StatusBar } from './shell/Shell';
import { Tabs } from './shell/Tabs';
import { CodeEditor } from './editor/CodeEditor';
import { ImageView, BinaryView, MarkdownView } from './preview/Preview';
import { MD_PREFIX, isImage, isMarkdown } from './preview/kinds';
import { FlowView } from './flow/FlowView';
import { AgentPanel } from './agent/AgentPanel';
import { AgentMode } from './agent/AgentMode';
import { CommandPalette } from './palette/CommandPalette';
import { Icon } from './shell/Icon';
import { Welcome } from './shell/Welcome';
import { Splitter, usePanes, clamp, fitSide, fitAgentPanel } from './shell/panes';
import { Fragment, useRef } from 'react';
import { TerminalPanel } from './terminal/Terminal';
import { usePrefs } from './state/prefs';
import { Onboarding } from './onboarding/Onboarding';
import { useTrail } from './editor/lsp';
import { useOnboarding } from './onboarding/sample';

import { FeedbackDialog, CrashNotice } from './feedback/FeedbackDialog';
import { LeaveDialog } from './shell/Unsaved';
import { wireUpdates } from './shell/updates';
import { CheckTrustPrompt, wireCheckTrust } from './settings/checkTrust';
export function App() {
  const theme = useStore((s) => s.theme);
  const agentOpen = useStore((s) => s.agentOpen);
  const hasProject = useStore((s) => !!s.project);
  const projectName = useStore((s) => s.project?.name);
  const rootPath = useStore((s) => s.project?.rootPath);
  useGlobalKeys();
  useEffect(() => { if (hasProject) wireGitRefresh(); }, [hasProject]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const core = useStore((s) => s.core);
  useEffect(() => { if (core) wireCheckTrust(); }, [core]);
  useEffect(wireUpdates, []);
  const onboarded = usePrefs((p) => p.onboarded);
  const agentMode = usePrefs((p) => p.layout === 'agent');
  const asked = useOnboarding((s) => s.open);
  const onboarding = asked || (core && !onboarded && !hasProject);

  return (
    <div className="vx-app">
      <TitleBar />
      {onboarding ? (
        <div className="vx-body"><Onboarding onDone={() => useOnboarding.setState({ open: false })} /></div>
      ) : !hasProject ? (
        <div className="vx-body"><Welcome /></div>
      ) : (
      <>
      {agentMode && <div className="vx-body"><AgentMode /></div>}
      {/* The editor stays mounted in agent mode, only hidden, so terminals keep their shells. */}
      <div className="vx-body" hidden={agentMode} style={agentMode ? { display: 'none' } : undefined}>
        <ActivityBar />
        <SidePanel />
        <main className="vx-main">
          {/* Inside main so it sits in a landmark; it overlays the side bar's edge. */}
          <SideSplitter />
          <h1 className="sr-only">{projectName ? `${projectName} in veeria` : 'veeria'}</h1>
          <Groups />
          {/* New project, new shells: terminals start in the project folder. */}
          <TerminalPanel key={rootPath} />
        </main>
        {agentOpen && !agentMode && <AgentPanel />}
      </div>
      </>
      )}
      <StatusBar />
      <CommandPalette />
      <ModelPicker />
      <FeedbackDialog />
      <LeaveDialog />
      <CrashNotice />
      <CheckTrustPrompt />
    </div>
  );
}

function SideSplitter() {
  const agentW = useStore((s) => (s.agentOpen ? fitAgentPanel(window.innerWidth, s.agentWidth) : 0));
  const side = usePanes((p) => p.side);
  const start = useRef(side);
  // Start from the width on screen, which a narrow window may have cut down.
  const shown = () => fitSide(window.innerWidth, usePanes.getState().side, agentW);
  return (
    <Splitter
      className="vx-split-edge"
      label="Resize side bar"
      value={fitSide(window.innerWidth, side, agentW)}
      onStart={() => { start.current = shown(); }}
      onDrag={(dx) => usePanes.getState().set({ side: fitSide(window.innerWidth, start.current + dx, agentW) })}
      onReset={() => usePanes.getState().set({ side: 260 })}
    />
  );
}

function Groups() {
  const count = useStore((s) => s.groups.length);
  const focus = useStore((s) => s.focus);
  const saved = usePanes((p) => p.groups);
  const sizes = saved.length === count ? saved : Array.from({ length: count }, () => 1);
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<number[]>(sizes);
  // Dragging the edge between two editors moves space between just those two.
  const drag = (g: number, dx: number) => {
    const s = [...start.current];
    const total = s.reduce((a, b) => a + b, 0);
    const width = box.current?.clientWidth ?? 0;
    if (!width || !total) return;
    const d = (dx / width) * total;
    const pair = s[g] + s[g + 1];
    // 160px each, but never more than half the pair, so neither side goes negative.
    const min = Math.min((160 / width) * total, pair / 2);
    const a = clamp(s[g] + d, min, pair - min);
    s[g + 1] = s[g] + s[g + 1] - a;
    s[g] = a;
    usePanes.getState().set({ groups: s });
  };
  return (
    <div className="vx-groups" ref={box}>
      {Array.from({ length: count }, (_, g) => (
        <Fragment key={g}>
        {g > 0 && (
          <Splitter
            label={`Resize editors ${g} and ${g + 1}`}
            value={(box.current?.clientWidth ?? 0) * (sizes[g - 1] / sizes.reduce((a, b) => a + b, 0))}
            onStart={() => { start.current = sizes; }}
            onDrag={(dx) => drag(g - 1, dx)}
            onReset={() => usePanes.getState().set({ groups: [] })}
          />
        )}
        <section
          style={{ flexGrow: sizes[g] }}
          className={`vx-group ${count > 1 && g === focus ? 'focused' : ''}`}
          onPointerDownCapture={() => useStore.getState().focusGroup(g)}
          onFocusCapture={() => useStore.getState().focusGroup(g)}
        >
          <Tabs g={g} />
          <EditorHeader g={g} />
          <div className="vx-center"><Center g={g} /></div>
        </section>
        </Fragment>
      ))}
    </div>
  );
}

function Center({ g }: { g: number }) {
  const active = useStore((s) => groupView(s, g).active);
  const binary = useStore((s) => (active ? s.binary[active] : undefined));
  if (!active) {
    return (
      <div className="vx-flow-empty">
        <p className="muted">Open a file from the tree, or press <kbd>{shortcutOf('view.commands') ?? showChord('mod+k')}</kbd>.</p>
      </div>
    );
  }
  if (active === FLOW_TAB) return <FlowView />;
  if (active === SETTINGS_TAB) return <SettingsView />;
  if (active === SHORTCUTS_TAB) return <ShortcutsView />;
  if (active === REVIEW_TAB) return <TaskReview />;
  if (active === LEARN_TAB) return <CodeMap />;
  if (active.startsWith(DIFF_PREFIX)) return <DiffView key={active} path={active.slice(DIFF_PREFIX.length)} />;
  if (active.startsWith(SINCE_PREFIX)) return <SinceView key={active} id={active.slice(SINCE_PREFIX.length)} />;
  if (active.startsWith(MD_PREFIX)) return <MarkdownView key={active} path={active.slice(MD_PREFIX.length)} />;
  if (isImage(active)) return <ImageView key={active} path={active} />;
  if (binary != null) return <BinaryView path={active} size={binary} />;
  return <CodeEditor path={active} />;
}

function EditorHeader({ g }: { g: number }) {
  const active = useStore((s) => groupView(s, g).active);
  const step = useStore((s) => (s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId) : undefined));
  const total = useStore((s) => s.plan?.steps.length ?? 0);
  const applyKey = useShortcut('lumi.apply');
  const previewKey = useShortcut('view.markdownPreview');
  const conflict = useStore((s) => (active ? s.conflicts[active] : undefined));
  const open = useStore((s) => (s.currentStepId ? Object.values(s.hunks).filter((h) => h.stepId === s.currentStepId && h.decision === 'pending').length : 0));
  const trailState = useTrail();
  if (!active || isViewTab(active)) return null;
  if (conflict != null) return <ConflictBar path={active} />;
  const crumbs = active.split('/');
  const trail = trailState.path === active ? trailState.trail : [];
  const here = step && step.file === active;
  return (
    <div className={`vx-crumbs ${here ? 'step' : ''}`}>
      <span className="muted vx-crumbs-path">{crumbs.join(' › ')}{trail.length ? <span className="vx-crumbs-sym" data-testid="crumbs-symbols">{' › ' + trail.join(' › ')}</span> : null}</span>
      <span style={{ flex: 1 }} />
      {isMarkdown(active) && !here && (
        <button className="btn ghost sm" title={`Open preview to the side (${previewKey ?? showChord('mod+shift+v')})`} onClick={() => useStore.getState().splitRight(MD_PREFIX + active)}>
          Preview
        </button>
      )}
      {here && step.mode === 'review' && (
        <>
          <span className="muted vx-crumbs-step" title={step.intent}>Step {step.order} of {total} · {step.intent}</span>
          <span className="px" style={{ color: open ? 'var(--accent-text)' : 'var(--added)' }}>{open ? `${open} open` : 'all decided'}</span>
          <button className="btn primary sm" disabled={open > 0} onClick={() => useStore.getState().applyStep(step.id)}>
            Apply {applyKey && <kbd>{applyKey}</kbd>}
          </button>
        </>
      )}
      {here && step.mode === 'coach' && (
        <span className="px" style={{ color: 'var(--accent-text)' }}>
          <Icon name="coach" size={12} /> coach mode
        </span>
      )}
    </div>
  );
}

function ConflictBar({ path }: { path: string }) {
  return (
    <div className="vx-crumbs step vx-conflict">
      <Icon name="ask" size={13} />
      <span><span className="mono">{path.split('/').pop()}</span> changed on disk while you had unsaved edits.</span>
      <span style={{ flex: 1 }} />
      <button className="btn sm" onClick={() => useStore.getState().resolveConflict(path, 'disk')}>Load the disk version</button>
      <button className="btn primary sm" onClick={() => useStore.getState().resolveConflict(path, 'mine')}>Keep mine</button>
    </div>
  );
}
