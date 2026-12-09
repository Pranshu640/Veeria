import { useMemo } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB, type Panel, stepHunks } from '../state/store';
import { Icon, type IconName } from './Icon';
import { Lumi } from '../lumi/Lumi';
import { ModelChip, ModelList } from '../models/ModelPicker';
import { SearchPanel } from '../search/SearchPanel';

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
  const { setTheme, setPalette } = useStore.getState();
  return (
    <header className="vx-titlebar" data-tauri-drag-region>
      <Wordmark />
      {project && (
        <>
          <span className="vx-sep">/</span>
          <span className="soft">{project.name}</span>
        </>
      )}
      {project && title !== 'New thread' && (
        <>
          <span className="vx-sep">/</span>
          <span className="muted vx-ellipsis" style={{ maxWidth: 320 }}>{title}</span>
        </>
      )}
      <div style={{ flex: 1 }} data-tauri-drag-region />
      <span className="mono vx-title-meta">{mode === 'coach' ? 'coach' : 'review'}</span>
      <span className="vx-vr" />
      {project && <ModelChip />}
      <button className="btn ghost icon sm" aria-label="Switch theme" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>
        <Icon name={theme === 'light' ? 'moon' : 'sun'} size={15} />
      </button>
      <button className="vx-kbd-btn mono" onClick={() => setPalette(true)} aria-label="Open command palette">
        ⌘K
      </button>
    </header>
  );
}

const ACTS: [Panel, IconName, string][] = [
  ['files', 'files', 'Explorer'],
  ['search', 'search', 'Search'],
  ['changes', 'changes', 'Changes'],
  ['flow', 'flow', 'Flow view'],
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
        <button key={k} className={`vx-act ${panel === k ? 'on' : ''}`} aria-label={label} title={label} onClick={() => useStore.getState().setPanel(k)}>
          <Icon name={ic} size={20} />
          {k === 'changes' && open > 0 && <span className="vx-act-badge px">{open}</span>}
        </button>
      ))}
      <div style={{ flex: 1 }} />
      <button className={`vx-act ${active === SETTINGS_TAB ? 'on' : ''}`} aria-label="Settings" title="Settings (⌘,)" onClick={() => useStore.getState().open(SETTINGS_TAB)}>
        <Icon name="settings" size={20} />
      </button>
    </nav>
  );
}

/* ---------- Side panel ---------- */

interface TreeNode { name: string; path: string; children: TreeNode[]; file: boolean }

function buildTree(paths: string[]): TreeNode[] {
  const root: TreeNode = { name: '', path: '', children: [], file: false };
  for (const p of paths) {
    const parts = p.split('/');
    let cur = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join('/');
      let n = cur.children.find((c) => c.name === part);
      if (!n) {
        n = { name: part, path, children: [], file: i === parts.length - 1 };
        cur.children.push(n);
      }
      cur = n;
    });
  }
  const sort = (ns: TreeNode[]) => {
    ns.sort((a, b) => Number(a.file) - Number(b.file) || a.name.localeCompare(b.name));
    ns.forEach((n) => sort(n.children));
  };
  sort(root.children);
  return root.children;
}

export function SidePanel() {
  const panel = useStore((s) => s.panel);
  return (
    <aside className="vx-side">
      {panel === 'files' || panel === 'flow' ? <Explorer /> : panel === 'changes' ? <ChangesPanel /> : panel === 'search' ? <SearchPanel /> : panel === 'models' ? <div className="vx-models-panel"><ModelList /></div> : <Placeholder panel={panel} />}
    </aside>
  );
}

function Explorer() {
  const tree = useStore((s) => s.tree);
  const nodes = useMemo(() => buildTree(tree), [tree]);
  const name = useStore((s) => s.project?.name ?? 'no project');
  return (
    <>
      <div className="vx-side-head">{name}</div>
      <div className="vx-tree" role="tree">
        {nodes.map((n) => <TreeRow key={n.path} node={n} depth={0} />)}
      </div>
    </>
  );
}

function TreeRow({ node, depth }: { node: TreeNode; depth: number }) {
  const active = useStore((s) => s.active === node.path);
  const badgeKey = useStore((s) => {
    const plan = s.plan;
    if (!plan || !node.file) return null;
    const st = plan.steps.find((x) => x.file === node.path);
    if (!st) return null;
    if (st.status === 'reviewing') return st.mode === 'coach' ? 'yours|var(--accent-text)' : 'review|var(--accent-text)';
    if (st.status === 'applied') return (s.stepBefore[st.id] === '' ? 'new' : 'edited') + '|var(--added)';
    if (plan.status !== 'draft') return 'planned|var(--text-4)';
    return null;
  });
  const badge = badgeKey ? { t: badgeKey.split('|')[0], c: badgeKey.split('|')[1] } : null;
  if (!node.file) {
    return (
      <>
        <div className="vx-tree-row dir" style={{ paddingLeft: 12 + depth * 14 }}>
          <Icon name="folder" size={14} color="var(--text-3)" />
          <span>{node.name}</span>
        </div>
        {node.children.map((c) => <TreeRow key={c.path} node={c} depth={depth + 1} />)}
      </>
    );
  }
  return (
    <div
      role="treeitem"
      className={`vx-tree-row ${active ? 'on' : ''}`}
      style={{ paddingLeft: 12 + depth * 14 }}
      onClick={() => useStore.getState().open(node.path)}
    >
      <Icon name="files" size={14} color="var(--text-3)" />
      <span className="vx-ellipsis">{node.name}</span>
      {badge && <span className="vx-tree-badge" style={{ color: badge.c }}>{badge.t}</span>}
    </div>
  );
}

function ChangesPanel() {
  const plan = useStore((s) => s.plan);
  const hunks = useStore((s) => s.hunks);
  return (
    <>
      <div className="vx-side-head">changes</div>
      {!plan && <p className="muted" style={{ padding: '0 16px' }}>Nothing proposed yet. Ask lumi for a change and each file shows up here as it is proposed.</p>}
      {plan?.steps.map((st) => {
        const hs = stepHunks(hunks, st.id).filter((h) => h.tier !== 'mechanical');
        const open = hs.filter((h) => h.decision === 'pending').length;
        return (
          <div key={st.id} className="vx-tree-row" onClick={() => useStore.getState().open(st.file)} style={{ paddingLeft: 12 }}>
            <span className="mono muted" style={{ width: 16 }}>{st.order}</span>
            <span className="vx-ellipsis">{st.file.split('/').pop()}</span>
            <span className="vx-tree-badge" style={{ color: st.status === 'applied' ? 'var(--added)' : open ? 'var(--accent-text)' : 'var(--text-4)' }}>
              {st.status === 'applied' ? 'applied' : st.status === 'reviewing' ? (st.mode === 'coach' ? 'yours' : `${open} open`) : 'planned'}
            </span>
          </div>
        );
      })}
    </>
  );
}

function Placeholder({ panel }: { panel: Panel }) {
  const text: Record<string, string> = {
    search: 'Search across files and symbols. Press ⌘K for the palette.',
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

export function StatusBar() {
  const usage = useStore((s) => s.usage);
  const mode = useStore((s) => s.thread.mode);
  const line = useStore((s) => s.thread.line);
  const mood = useStore((s) => s.thread.mood);
  const project = useStore((s) => s.project);
  const providers = useStore((s) => new Set(s.models.map((m) => m.provider)).size);
  const privacy = useStore((s) => s.models.find((m) => `${m.provider}/${m.model}` === s.settings?.model)?.privacy ?? s.usage.privacy);
  return (
    <footer className="vx-status">
      <span><Icon name="branch" size={12} /> main</span>
      <span>{mode === 'coach' ? 'Coach mode' : 'Review mode'}</span>
      {project && <ModelChip compact />}
      {project && providers > 0 && <span><Icon name="zap" size={12} /> {providers === 1 ? 'OpenCode free models' : `${providers} providers connected`}</span>}
      {project && (privacy === 'private' ? <span><Icon name="lock" size={12} /> Private model</span> : <span style={{ color: 'var(--accent-text)' }}><Icon name="lock" size={12} /> {privacy === 'may-train' ? 'Provider may train on code' : 'Provider keeps logs'}</span>)}
      <span style={{ flex: 1 }} />
      {project && <button className="vx-status-btn" onClick={() => useStore.getState().setTerm(!useStore.getState().termOpen)} title="Toggle terminal (⌃`)"><Icon name="code" size={12} /> Terminal</button>}
      <span className="px" style={{ color: mood === 'look' ? 'var(--accent-text)' : 'var(--text-2)' }}>lumi · {line}</span>
    </footer>
  );
}

/* ---------- Tabs ---------- */

export function Tabs() {
  const tabs = useStore((s) => s.tabs);
  const active = useStore((s) => s.active);
  const reviewFile = useStore((s) => (s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId)?.file : undefined));
  const dirty = useStore((s) => s.tabs.filter((t) => s.files[t] != null && s.saved[t] != null && s.files[t] !== s.saved[t]).join('\n'));
  return (
    <div className="vx-tabs" role="tablist">
      {tabs.map((t) => (
        <div key={t} role="tab" aria-selected={t === active} className={`vx-tab ${t === active ? 'on' : ''}`} onClick={() => useStore.setState({ active: t })}>
          <Icon name={t === FLOW_TAB ? 'flow' : t === SETTINGS_TAB ? 'settings' : 'files'} size={13} />
          <span>{t === FLOW_TAB ? 'Flow view' : t === SETTINGS_TAB ? 'Settings' : t.split('/').pop()}</span>
          {t === reviewFile ? <span className="vx-tab-dot" title="Waiting for your review" /> : dirty.split('\n').includes(t) && <span className="vx-tab-dot unsaved" title="Unsaved changes. ⌘S saves" />}
          <button
            className="vx-tab-x"
            aria-label="Close tab"
            onClick={(e) => { e.stopPropagation(); useStore.getState().closeTab(t); }}
          >
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
