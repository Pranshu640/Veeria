import type { editor as MonacoEditor } from 'monaco-editor';
import { useStore, isViewTab, dirtyPaths, type EditorGroup, type Panel } from './store';
import { call } from '../core/bridge';
import type { ProjectSummary } from '@veeria/contracts';

const DIFF_PREFIX = 'diff://';

/**
 * Where you were in each project: groups and tabs, cursors and scroll, panels.
 * Kept in localStorage per project folder until the core's workspace storage lands (VEE-015).
 */
interface Workspace {
  groups: EditorGroup[];
  focus: number;
  panel: Panel;
  agentOpen: boolean;
  termOpen: boolean;
  views: Record<string, MonacoEditor.ICodeEditorViewState>;
  closed: string[];
}

export interface RecentProject {
  path: string;
  name: string;
  at: number;
}

const RECENT = 'veeria.recentProjects';
const wsKey = (root: string) => `veeria.ws:${root}`;

/** Cursor and scroll per file, shared by the editors. */
export const viewStates = new Map<string, MonacoEditor.ICodeEditorViewState>();

const HIDDEN = 'veeria.recentHidden';
/** Projects the core remembers (veeria.db), loaded by loadCoreRecent. */
let coreRecent: RecentProject[] = [];

function local(): RecentProject[] {
  try {
    const list = JSON.parse(localStorage.getItem(RECENT) ?? '[]') as RecentProject[];
    if (list.length) return list;
  } catch { /* fall through */ }
  const last = localStorage.getItem('veeria.lastProject');
  return last ? [{ path: last, name: last.split(/[\\/]/).pop() ?? last, at: 0 }] : [];
}

function hidden(): string[] {
  try { return JSON.parse(localStorage.getItem(HIDDEN) ?? '[]') as string[]; } catch { return []; }
}

/** Recent projects, newest first: the core's list merged with the local one, minus those removed by hand. */
export function recentProjects(): RecentProject[] {
  const byPath = new Map<string, RecentProject>();
  for (const p of [...coreRecent, ...local()]) {
    const had = byPath.get(p.path);
    if (!had || p.at > had.at) byPath.set(p.path, p);
  }
  const hide = new Set(hidden());
  return [...byPath.values()].filter((p) => !hide.has(p.path)).sort((a, b) => b.at - a.at).slice(0, 10);
}

/** Reads projects_recent from the core. Older cores without it keep the local list. */
export async function loadCoreRecent(): Promise<RecentProject[]> {
  if (!useStore.getState().core) return recentProjects();
  try {
    const list = (await call('projects_recent', {})) as ProjectSummary[];
    coreRecent = list.filter((p) => p.exists).map((p) => ({ path: p.rootPath, name: p.name, at: p.openedAt }));
  } catch { /* keep the local list */ }
  return recentProjects();
}

export function rememberProject(path: string, name: string) {
  const list = [{ path, name, at: Date.now() }, ...local().filter((p) => p.path !== path)].slice(0, 10);
  localStorage.setItem(RECENT, JSON.stringify(list));
  localStorage.setItem(HIDDEN, JSON.stringify(hidden().filter((p) => p !== path)));
}

/** Removes a project from the list. The core keeps its row, so the path is also hidden here. */
export function forgetProject(path: string) {
  localStorage.setItem(RECENT, JSON.stringify(local().filter((p) => p.path !== path)));
  localStorage.setItem(HIDDEN, JSON.stringify([...new Set([...hidden(), path])]));
}

let timer: ReturnType<typeof setTimeout> | undefined;
let restoring = false;
/** The project whose workspace has been put back; nothing is saved for a project before that. */
let ready: string | null = null;

export function saveWorkspaceSoon() {
  if (restoring || !ready || ready !== useStore.getState().project?.rootPath) return;
  clearTimeout(timer);
  timer = setTimeout(saveWorkspace, 400);
}

export function saveWorkspace() {
  const s = useStore.getState();
  if (!s.project || ready !== s.project.rootPath || s.opening) return;
  const groups = s.groups.map((g, i) => (i === s.focus ? { tabs: s.tabs, active: s.active, preview: s.preview, pinned: s.pinned } : g));
  const open = new Set(groups.flatMap((g) => g.tabs));
  const views: Workspace['views'] = {};
  for (const [p, v] of viewStates) if (open.has(p)) views[p] = v;
  const ws: Workspace = { groups, focus: s.focus, panel: s.panel, agentOpen: s.agentOpen, termOpen: s.termOpen, views, closed: s.closed };
  try {
    localStorage.setItem(wsKey(s.project.rootPath), JSON.stringify(ws));
  } catch { /* storage full: the next save tries again */ }
}

/** Puts back the tabs that still exist after the tree has loaded. */
export function restoreWorkspace() {
  const s = useStore.getState();
  if (!s.project) return;
  clearTimeout(timer);
  ready = s.project.rootPath;
  let ws: Workspace;
  try {
    ws = JSON.parse(localStorage.getItem(wsKey(s.project.rootPath)) ?? 'null') as Workspace;
  } catch { return; }
  if (!ws?.groups?.length) return;
  const exists = new Set(s.tree);
  const ok = (t: string) => (t.startsWith(DIFF_PREFIX) ? exists.has(t.slice(DIFF_PREFIX.length)) : isViewTab(t) || exists.has(t));
  const groups = ws.groups
    .map((g) => {
      const tabs = g.tabs.filter(ok);
      return { tabs, active: g.active && tabs.includes(g.active) ? g.active : tabs[tabs.length - 1] ?? null, preview: g.preview && tabs.includes(g.preview) ? g.preview : null, pinned: g.pinned.filter((t) => tabs.includes(t)) };
    })
    .filter((g, i, all) => g.tabs.length || all.length === 1);
  if (!groups.length) return;
  const focus = Math.min(ws.focus, groups.length - 1);
  for (const [p, v] of Object.entries(ws.views ?? {})) viewStates.set(p, v);
  restoring = true;
  const f = groups[focus];
  useStore.setState({
    groups,
    focus,
    tabs: f.tabs,
    active: f.active,
    preview: f.preview,
    pinned: f.pinned,
    closed: (ws.closed ?? []).filter(ok),
    panel: ws.panel ?? s.panel,
    agentOpen: ws.agentOpen ?? s.agentOpen,
    termOpen: ws.termOpen ?? s.termOpen,
  });
  restoring = false;
  useStore.getState().ensureFiles(groups.flatMap((g) => g.tabs));
}

/** Saves on every layout change while a project is open. */
export function wireWorkspace() {
  // The palette reads the list synchronously, so fetch the core's copy up front and after each open.
  void loadCoreRecent();
  window.addEventListener('veeria:project-opened', () => void loadCoreRecent());
  let prev = useStore.getState();
  useStore.subscribe((s) => {
    if (s.opening && !prev.opening) { clearTimeout(timer); ready = null; }
    if (s.project && (s.groups !== prev.groups || s.focus !== prev.focus || s.panel !== prev.panel || s.agentOpen !== prev.agentOpen || s.termOpen !== prev.termOpen || s.closed !== prev.closed)) saveWorkspaceSoon();
    prev = s;
  });
  window.addEventListener('beforeunload', saveWorkspace);
  // The store announces a project once its tree has loaded.
  window.addEventListener('veeria:project-opened', () => {
    const p = useStore.getState().project;
    if (!p) return;
    // A parallel copy is listed with its project, not as one.
    if (!p.worktreeOf) rememberProject(p.rootPath, p.name);
    restoreWorkspace();
  });
  if (prev.project && prev.tree.length) restoreWorkspace();
}

/** Opens a project folder, asking for one when no path is given. Saves the current workspace first.
 *  With unsaved files it asks first (leaveAsk): save, discard or cancel (VEE-074).
 *  `resume` goes back to its last thread instead of a new one. */
export async function openFolder(path?: string | null, force = false, resume = false) {
  let root = path;
  if (!root) {
    if (!useStore.getState().core) return;
    const { open: pick } = await import('@tauri-apps/plugin-dialog');
    const picked = await pick({ directory: true, multiple: false, title: 'Open a project folder' });
    root = typeof picked === 'string' ? picked : null;
  }
  if (!root) return;
  const dirty = dirtyPaths(useStore.getState());
  if (!force && dirty.length) {
    useStore.setState({ leaveAsk: { files: dirty, go: () => openFolder(root, true, resume) } });
    return;
  }
  saveWorkspace();
  try {
    await useStore.getState().openProject(root, resume);
  } catch {
    // shown from the store
  }
}

/** Answers the unsaved-files question before a project switch or a restart. "save" stops if any file has a
 *  disk conflict or fails to save; "discard" switches and the drafts go with the old project
 *  (only once the new one has opened, so a failed switch loses nothing). */
export async function answerLeave(choice: 'save' | 'discard' | 'cancel') {
  const ask = useStore.getState().leaveAsk;
  if (!ask || ask.busy) return;
  if (choice === 'cancel') { useStore.setState({ leaveAsk: null }); return; }
  if (choice === 'save') {
    const st = useStore.getState();
    const dirty = dirtyPaths(st);
    const conflicted = dirty.filter((p) => st.conflicts[p] != null);
    if (conflicted.length) {
      const names = conflicted.map((p) => p.split('/').pop()).join(', ');
      useStore.setState({ leaveAsk: { ...ask, files: dirty, error: `${names} changed on disk while you had unsaved edits. Choose a version in the editor first, or discard.` } });
      return;
    }
    useStore.setState({ leaveAsk: { ...ask, busy: true, error: undefined } });
    const results = await Promise.all(dirty.map((p) => st.saveFile(p)));
    const bad = results.flatMap((r) => (r.ok ? [] : [r.message]));
    if (bad.length) {
      useStore.setState({ leaveAsk: { ...ask, files: dirtyPaths(useStore.getState()), busy: false, error: bad.join(' ') } });
      return;
    }
  }
  useStore.setState({ leaveAsk: null });
  await ask.go();
}

// Test hook for UI tests (VEE-074): switch projects the way the palette and Welcome do.
(window as unknown as { __openFolder: typeof openFolder }).__openFolder = openFolder;
