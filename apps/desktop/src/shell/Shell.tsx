import { useUpdate } from './updates';
import { openExternal } from '../core/external';
import { useMemo } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB, type Panel, stepHunks } from '../state/store';
import { toggleTheme } from '../state/prefs';
import { Icon, type IconName } from './Icon';
import { Lumi } from '../lumi/Lumi';
import { ModelChip, ModelList } from '../models/ModelPicker';
import { usePrefs } from '../state/prefs';
import { usePanes, useWinWidth, fitSide, fitAgentPanel } from './panes';
import { SearchPanel } from '../search/SearchPanel';
import { Explorer, fileIcon } from './Explorer';
import { SourceControl, DIFF_PREFIX } from '../git/SourceControl';
import { useGit } from '../git/git';
import { HistoryPanel } from '../history/HistoryPanel';
import { LearnPanel } from '../learn/LearnPanel';
import { useProblemCounts } from '../terminal/BottomViews';
import { EditorStatusItems } from '../editor/status';
import { runCommand, shortcutOf, showChord } from '../commands/registry';

const paletteKey = () => shortcutOf('view.commands') ?? showChord('mod+k');

export function Wordmark() {
  return (
    <span className="vx-wordmark">
      <Lumi mood="awake" />
      <span className="display">veeria</span>
    </span>
  );
}

export function TitleBar() {
  const title = useStore((s) => s.thread.title);
  const mode = useStore((s) => s.thread.mode);
  const theme = useStore((s) => s.theme);
  const project = useStore((s) => s.project);
  const { setPalette } = useStore.getState();
  return (
    <header className="vx-titlebar" data-tauri-drag-region>
      <Wordmark />
      {project && (
        <>
          <span className="vx-sep">/</span>
          {project.worktreeOf && <><span className="soft">{project.worktreeOf}</span><span className="vx-sep">/</span></>}
          <span className="soft vx-ellipsis" style={{ maxWidth: 260 }}>{project.name}</span>
        </>
      )}
      {project && title !== 'New thread' && (
        <>
          <span className="vx-sep">/</span>
          <span className="muted vx-ellipsis" style={{ maxWidth: 320 }}>{title}</span>
        </>
      )}
      <div style={{ flex: 1 }} data-tauri-drag-region />
      {project && <LayoutSwitch />}
      <span className="mono vx-title-meta">{mode === 'coach' ? 'coach' : 'review'}</span>
      <button className="btn ghost icon sm" aria-label="Switch theme" onClick={toggleTheme}>
        <Icon name={theme === 'light' ? 'moon' : 'sun'} size={15} />
      </button>
      <button className="vx-kbd-btn mono" onClick={() => setPalette(true, '>')} aria-label={`${paletteKey()}, open command palette`} title="Command palette">
        {paletteKey()}
      </button>
    </header>
  );
}

/** Agent mode (chat first, live briefing) or Editor mode (the IDE). */
export function LayoutSwitch() {
  const layout = usePrefs((p) => p.layout);
  const set = (v: 'agent' | 'editor') => usePrefs.getState().setPref('layout', v);
  // A radio group: one Tab stop, arrow keys move the choice.
  const keys = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const group = e.currentTarget;
    const next = layout === 'agent' ? 'editor' : 'agent';
    set(next);
    requestAnimationFrame(() => group.querySelector<HTMLButtonElement>(`[data-layout="${next}"]`)?.focus());
  };
  return (
    <div className="vx-seg vx-layout-switch" role="radiogroup" aria-label="Layout" onKeyDown={keys}>
      <button role="radio" data-layout="agent" aria-checked={layout === 'agent'} tabIndex={layout === 'agent' ? 0 : -1} className={layout === 'agent' ? 'on' : ''} onClick={() => set('agent')}>Agent</button>
      <button role="radio" data-layout="editor" aria-checked={layout === 'editor'} tabIndex={layout === 'editor' ? 0 : -1} className={layout === 'editor' ? 'on' : ''} onClick={() => set('editor')}>Editor</button>
    </div>
  );
}

const ACTS: [Panel, IconName, string][] = [
  ['files', 'files', 'Explorer'],
  ['search', 'search', 'Search'],
  ['changes', 'changes', 'Changes'],
  ['flow', 'flow', 'Flow view'],
  ['history', 'history', 'History'],
  ['learn', 'learn', 'Learn'],
  ['models', 'models', 'Models'],
];

export function ActivityBar() {
  const panel = useStore((s) => s.panel);
  const active = useStore((s) => s.active);
  const open = useStore((s) => {
    const id = s.currentStepId;
    return id ? stepHunks(s.hunks, id).filter((h) => h.decision === 'pending').length : 0;
  });
  return (
    <nav className="vx-activity" aria-label="Views">
      {ACTS.map(([k, ic, label]) => (
        <button key={k} className={`vx-act ${panel === k ? 'on' : ''}`} aria-label={k === 'changes' && open > 0 ? `${label}, ${open} waiting for review` : label} title={label} onClick={() => useStore.getState().setPanel(k)}>
          <Icon name={ic} size={20} />
          {k === 'changes' && open > 0 && <span className="vx-act-badge px">{open}</span>}
        </button>
      ))}
      <div style={{ flex: 1 }} />
      <button className={`vx-act ${active === SETTINGS_TAB ? 'on' : ''}`} aria-label="Settings" title={`Settings (${shortcutOf('file.settings') ?? showChord('mod+,')})`} onClick={() => useStore.getState().open(SETTINGS_TAB)}>
        <Icon name="settings" size={20} />
      </button>
    </nav>
  );
}

/* ---------- Side panel ---------- */

export function SidePanel() {
  const panel = useStore((s) => s.panel);
  const saved = usePanes((p) => p.side);
  const agentW = useStore((s) => (s.agentOpen ? s.agentWidth : 0));
  const win = useWinWidth();
  const side = fitSide(win, saved, agentW && fitAgentPanel(win, agentW));
  return (
    <aside className="vx-side" style={{ width: side }}>
      {panel === 'files' || panel === 'flow' ? <Explorer /> : panel === 'changes' ? <SourceControl /> : panel === 'search' ? <SearchPanel /> : panel === 'models' ? <div className="vx-models-panel"><ModelList /></div> : panel === 'learn' ? <LearnPanel /> : panel === 'history' ? <HistoryPanel /> : <Placeholder panel={panel} />}
    </aside>
  );
}

function Placeholder({ panel }: { panel: Panel }) {
  const text: Record<string, string> = {
    search: `Search across files and symbols. Press ${paletteKey()} for the palette.`,
    learn: 'Saved walkthroughs, the code map and the ownership meter live here.',
    models: 'Free models are ready: OpenCode free pool, with OpenRouter, Groq and Gemini as fallbacks.',
  };
  return (
    <>
      <div className="vx-side-head">{panel}</div>
      <div className="vx-empty-side">
        <Lumi mood="sleep" scale={3} />
        <p className="muted">{text[panel]}</p>
      </div>
    </>
  );
}

/* ---------- Status bar ---------- */

function ProblemsButton() {
  const { errors, warnings } = useProblemCounts();
  return (
    <button className="vx-status-btn" onClick={() => runCommand('view.problems', 'menu')} title={`Problems (${shortcutOf('view.problems') ?? ''})`}>
      <span style={{ color: errors ? 'var(--removed)' : undefined }}>● {errors}</span>
      <span style={{ color: warnings ? '#B7791F' : undefined }}>▲ {warnings}</span>
    </button>
  );
}

export function StatusBar() {
  const update = useUpdate((s) => s.update);
  const usage = useStore((s) => s.usage);
  const mode = useStore((s) => s.thread.mode);
  const line = useStore((s) => s.thread.line);
  const mood = useStore((s) => s.thread.mood);
  const project = useStore((s) => s.project);
  const branch = useGit((s) => s.status?.branch);
  const dirtyCount = useGit((s) => s.status?.files.length ?? 0);
  const providers = useStore((s) => new Set(s.models.map((m) => m.provider)).size);
  const privacy = useStore((s) => s.models.find((m) => `${m.provider}/${m.model}` === s.settings?.model)?.privacy ?? s.usage.privacy);
  return (
    <footer className="vx-status">
      <button className="vx-status-btn" onClick={() => useStore.getState().setPanel('changes')} title="Source control"><Icon name="branch" size={12} /> {branch ?? 'no git'}{dirtyCount ? ` · ${dirtyCount} changed` : ''}</button>
      <span>{mode === 'coach' ? 'Coach mode' : 'Review mode'}</span>
      {project && <ModelChip compact />}
      {project && providers > 0 && <span className="vx-status-shrink"><Icon name="zap" size={12} /> <span className="vx-ell">{providers === 1 ? 'OpenCode free models' : `${providers} providers connected`}</span></span>}
      {project && (privacy === 'private' ? <span className="vx-status-shrink"><Icon name="lock" size={12} /> <span className="vx-ell">Private model</span></span> : <span className="vx-status-shrink" style={{ color: 'var(--accent-text)' }} title={privacy === 'may-train' ? 'Provider may train on code' : 'Provider keeps logs'}><Icon name="lock" size={12} /> <span className="vx-ell">{privacy === 'may-train' ? 'Provider may train on code' : 'Provider keeps logs'}</span></span>)}
      <span style={{ flex: 1 }} />
      {project && <EditorStatusItems />}
      {project && <ProblemsButton />}
      {project && <button className="vx-status-btn" onClick={() => runCommand('view.terminal', 'menu')} title={`Toggle terminal (${shortcutOf('view.terminal') ?? ''})`}><Icon name="code" size={12} /> Terminal</button>}
      {update && <button className="vx-status-btn vx-status-update" onClick={() => void openExternal(update.url)} title="Opens the download page. Your projects, threads and settings stay.">veeria {update.version} is out</button>}
      <button className="vx-status-btn" onClick={() => runCommand('help.feedback', 'menu')} title="Send feedback or report a bug"><Icon name="ask" size={12} /> Feedback</button>
      <span className="px" style={{ color: mood === 'look' ? 'var(--accent-text)' : 'var(--text-2)' }}>veeria · {line}</span>
    </footer>
  );
}

