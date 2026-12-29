import { useParallel } from '../state/parallel';
import { useSyncExternalStore } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB, REVIEW_TAB, stepHunks, isViewTab } from '../state/store';
import { toggleTheme, usePrefs } from '../state/prefs';
import { openFolder } from '../state/workspace';
import { useFeedback } from '../feedback/report';
import { pickAndImport } from '../shell/importFiles';
import { useOnboarding, openSample } from '../onboarding/sample';
import type { IconName } from '../shell/Icon';
import { MD_PREFIX, isMarkdown } from '../preview/kinds';
import { monaco } from '../editor/monaco';
import { startCatchUp } from '../learn/catchup';
import { useLearn } from '../learn/data';
import { openStory } from '../learn/StoryCard';
import { openReview, useBrief } from '../agent/brief';
import { cycleThread, focusComposer } from '../agent/threadNav';

function activeEditor() {
  const path = '/' + useStore.getState().active;
  return monaco.editor.getEditors().find((e) => e.getModel()?.uri.path === path);
}

/** Runs a Monaco action in the editor showing the active file. */
function editorAction(id: string) {
  const ed = activeEditor();
  if (!ed) return;
  ed.focus();
  void ed.getAction(id)?.run();
}

export const SHORTCUTS_TAB = 'veeria://shortcuts';

export type MenuName = 'file' | 'edit' | 'view' | 'go' | 'agent' | 'help';

/**
 * Every action in veeria, once. The palette, the keyboard, the native menu bar and the
 * shortcuts reference all read this list.
 */
export interface Command {
  id: string;
  title: string;
  category: 'File' | 'Edit' | 'View' | 'Go' | 'Agent' | 'Help' | 'Terminal' | 'Git';
  /** Default shortcut: "mod" is ⌘ on macOS and Ctrl elsewhere, "ctrl" is always Control. */
  keys?: string[];
  icon?: IconName;
  hint?: string;
  /** Hidden from the palette (numbered tab jumps and the like). */
  palette?: false;
  menu?: MenuName;
  /** Starts a new group in its menu. */
  sep?: boolean;
  when?: () => boolean;
  /** Its shortcut only fires with focus in the terminal panel, where it wins over the shell (find, as in VS Code). */
  scope?: 'terminal';
  run: () => void;
}

const st = () => useStore.getState();
const hasProject = () => !!st().project;
const hasFile = () => !!st().active && !isViewTab(st().active!);
const hasDiagram = () => {
  const s = st();
  if (!s.project) return false;
  if (usePrefs.getState().layout === 'agent') {
    return useBrief.getState().tab === 'map' && !!(s.tour || (s.graph && s.plan));
  }
  return s.active === FLOW_TAB || s.active === 'veeria://learn';
};
const flowZoom = (detail: 'in' | 'out' | 'reset' | 'fit') => window.dispatchEvent(new CustomEvent('vx-flow-zoom', { detail }));
const zoom = (d: number) => {
  const p = usePrefs.getState();
  p.setPref('editorFontSize', Math.min(24, Math.max(10, p.editorFontSize + d)));
};
const canApply = () => {
  // In a box where the same keys save what is being written, they only do that.
  if (document.activeElement?.closest('[data-own-enter]')) return false;
  const s = st();
  if (s.plan?.status === 'draft') return true;
  const sid = s.currentStepId;
  if (!sid) return false;
  const hs = stepHunks(s.hunks, sid);
  return hs.length > 0 && !hs.some((h) => h.decision === 'pending');
};

const tabJumps: Command[] = Array.from({ length: 9 }, (_, i) => ({
  id: `go.tab${i + 1}`,
  title: i === 8 ? 'Go to last tab' : `Go to tab ${i + 1}`,
  category: 'Go' as const,
  keys: [`mod+alt+${i + 1}`],
  palette: false as const,
  when: () => st().tabs.length > 0,
  run: () => {
    const t = st().tabs;
    const p = i === 8 ? t[t.length - 1] : t[i];
    if (p) useStore.setState({ active: p });
  },
}));

export const COMMANDS: Command[] = [
  // File
  { id: 'file.openFolder', title: 'Open folder…', category: 'File', keys: ['mod+o'], icon: 'folder', menu: 'file', when: () => st().core, run: () => void openFolder() },
  { id: 'file.import', title: 'Import files…', category: 'File', keys: ['mod+i'], icon: 'plus', menu: 'file', when: () => st().core && !!st().project, run: () => { st().setPanel('files'); void pickAndImport().catch((e) => window.dispatchEvent(new CustomEvent('vx-explorer-error', { detail: String(e).replace(/^Error: /, '') }))); } },
  { id: 'file.save', title: 'Save', category: 'File', keys: ['mod+s'], icon: 'files', menu: 'file', sep: true, when: hasFile, run: () => { const a = st().active; if (a) void st().saveFile(a); } },
  {
    id: 'file.saveAll', title: 'Save all', category: 'File', keys: ['mod+alt+s'], icon: 'files', menu: 'file',
    when: hasProject,
    run: () => {
      const s = st();
      for (const p of Object.keys(s.files)) if (s.saved[p] != null && s.files[p] !== s.saved[p]) void s.saveFile(p);
    },
  },
  { id: 'file.closeTab', title: 'Close tab', category: 'File', keys: ['mod+w'], icon: 'close', menu: 'file', sep: true, when: () => !!st().active, run: () => { const a = st().active; if (a) st().closeTab(a); } },
  { id: 'file.closeAll', title: 'Close all tabs', category: 'File', icon: 'close', menu: 'file', when: () => st().tabs.length > 0, run: () => st().closeTabs('all') },
  { id: 'file.closeSaved', title: 'Close saved tabs', category: 'File', icon: 'close', when: () => st().tabs.length > 0, run: () => st().closeTabs('saved') },
  { id: 'file.reopenClosed', title: 'Reopen closed tab', category: 'File', keys: ['mod+shift+t'], icon: 'undo', menu: 'file', when: () => st().closed.length > 0, run: () => st().reopenClosed() },
  { id: 'file.settings', title: 'Settings', category: 'File', keys: ['mod+,'], icon: 'settings', menu: 'file', sep: true, run: () => st().open(SETTINGS_TAB) },
  { id: 'help.shortcuts', title: 'Keyboard shortcuts', category: 'Help', keys: ['mod+alt+k'], icon: 'code', menu: 'help', run: () => st().open(SHORTCUTS_TAB) },

  // Edit
  { id: 'edit.findInFiles', title: 'Find in files', category: 'Edit', keys: ['mod+shift+f'], icon: 'search', menu: 'edit', when: hasProject, run: () => st().setPanel('search') },
  { id: 'edit.replaceInFiles', title: 'Replace in files', category: 'Edit', keys: ['mod+shift+h'], icon: 'search', menu: 'edit', when: hasProject, run: () => { sessionStorage.setItem('vx-search-replace', '1'); st().setPanel('search'); window.dispatchEvent(new Event('vx-search-replace')); } },

  // View
  { id: 'view.commands', title: 'Show all commands', category: 'View', keys: ['mod+k', 'mod+shift+p'], icon: 'chev', menu: 'view', palette: false, run: () => st().setPalette(!st().paletteOpen, '>') },
  { id: 'view.explorer', title: 'Explorer', category: 'View', keys: ['mod+shift+e'], icon: 'files', menu: 'view', sep: true, when: hasProject, run: () => st().setPanel('files') },
  { id: 'view.search', title: 'Search', category: 'View', icon: 'search', menu: 'view', when: hasProject, run: () => st().setPanel('search') },
  { id: 'view.scm', title: 'Source control', category: 'Git', keys: ['ctrl+shift+g'], icon: 'branch', hint: 'commit, branches', menu: 'view', when: hasProject, run: () => st().setPanel('changes') },
  { id: 'view.flow', title: 'Flow view', category: 'View', icon: 'flow', menu: 'view', when: hasProject, run: () => st().open(FLOW_TAB) },
  { id: 'view.taskReview', title: 'Review all changes in this thread', category: 'View', keys: ['mod+alt+r'], icon: 'changes', hint: 'comment on lines', menu: 'view', when: hasProject, run: openReview },
  { id: 'view.history', title: 'Thread history', category: 'View', keys: ['mod+shift+y'], icon: 'history', hint: 'past threads', menu: 'view', when: hasProject, run: () => st().setPanel('history') },
  { id: 'view.learn', title: 'Learn', category: 'View', icon: 'learn', menu: 'view', when: hasProject, run: () => st().setPanel('learn') },
  { id: 'view.codeMap', title: 'Code map', category: 'View', icon: 'flow', menu: 'view', when: hasProject, run: () => st().open('veeria://learn') },
  { id: 'view.models', title: 'Models', category: 'View', icon: 'models', menu: 'view', when: hasProject, run: () => st().setPanel('models') },
  { id: 'view.agentMode', title: 'Switch between Agent and Editor mode', category: 'View', keys: ['mod+shift+a'], icon: 'grip', menu: 'view', when: hasProject, run: () => { const p = usePrefs.getState(); p.setPref('layout', p.layout === 'agent' ? 'editor' : 'agent'); } },
  { id: 'view.agent', title: 'Toggle agent panel', category: 'View', keys: ['mod+j'], icon: 'grip', menu: 'view', sep: true, when: hasProject, run: () => st().toggleAgent() },
  { id: 'view.terminal', title: 'Toggle terminal', category: 'Terminal', keys: ['ctrl+`'], icon: 'code', menu: 'view', when: hasProject, run: () => { const s = st(); if (s.termOpen && s.bottom !== 'terminal') s.setBottom('terminal'); else { useStore.setState({ bottom: 'terminal' }); s.setTerm(!s.termOpen); } } },
  { id: 'view.problems', title: 'Problems', category: 'View', keys: ['mod+shift+m'], icon: 'ask', menu: 'view', when: hasProject, run: () => { const s = st(); if (s.termOpen && s.bottom === 'problems') s.setTerm(false); else s.setBottom('problems'); } },
  { id: 'view.output', title: 'Output', category: 'View', keys: ['mod+shift+u'], icon: 'code', menu: 'view', when: hasProject, run: () => { const s = st(); if (s.termOpen && s.bottom === 'output') s.setTerm(false); else s.setBottom('output'); } },
  { id: 'terminal.new', title: 'New terminal', category: 'Terminal', keys: ['ctrl+shift+`'], icon: 'code', when: hasProject, run: () => { st().setBottom('terminal'); window.dispatchEvent(new Event('vx-terminal-new')); } },
  { id: 'terminal.find', title: 'Find in terminal', category: 'Terminal', keys: ['mod+f'], icon: 'search', scope: 'terminal', when: () => { const s = st(); return !!s.project && s.termOpen && s.bottom === 'terminal'; }, run: () => window.dispatchEvent(new Event('vx-terminal-find')) },
  { id: 'view.markdownPreview', title: 'Open Markdown preview to the side', category: 'View', keys: ['mod+shift+v'], icon: 'learn', when: () => { const a = st().active; return !!a && (isMarkdown(a) || a.startsWith(MD_PREFIX)); }, run: () => { const a = st().active!; if (a.startsWith(MD_PREFIX)) st().open(a.slice(MD_PREFIX.length)); else st().splitRight(MD_PREFIX + a); } },
  { id: 'editor.format', title: 'Format document', category: 'Edit', icon: 'code', hint: 'language server', when: () => !!st().active && !isViewTab(st().active!), run: () => editorAction('editor.action.formatDocument') },
  { id: 'editor.outline', title: 'Go to symbol in file', category: 'Go', icon: 'code', get hint() { return showChord('mod+shift+o'); }, when: () => !!st().active && !isViewTab(st().active!), run: () => editorAction('editor.action.quickOutline') },
  { id: 'editor.quickFix', title: 'Quick fix', category: 'Edit', icon: 'code', get hint() { return showChord('mod+.'); }, when: () => !!st().active && !isViewTab(st().active!), run: () => editorAction('editor.action.quickFix') },
  { id: 'view.split', title: 'Split editor right', category: 'View', keys: ['mod+\\'], icon: 'split', menu: 'view', sep: true, when: () => !!st().active, run: () => st().splitRight() },
  { id: 'view.group1', title: 'Focus first editor group', category: 'View', keys: ['mod+1'], when: () => st().groups.length > 1, run: () => st().focusGroup(0) },
  { id: 'view.group2', title: 'Focus second editor group', category: 'View', keys: ['mod+2'], when: () => st().groups.length > 1, run: () => st().focusGroup(1) },
  { id: 'view.theme', title: 'Toggle light and dark theme', category: 'View', icon: 'moon', menu: 'view', sep: true, run: toggleTheme },
  { id: 'view.zoomIn', title: 'Larger editor text', category: 'View', keys: ['mod+='], menu: 'view', run: () => zoom(1) },
  { id: 'view.zoomOut', title: 'Smaller editor text', category: 'View', keys: ['mod+-'], menu: 'view', run: () => zoom(-1) },
  { id: 'view.zoomReset', title: 'Reset editor text size', category: 'View', keys: ['mod+0'], menu: 'view', run: () => usePrefs.getState().setPref('editorFontSize', 13) },
  { id: 'flow.zoomIn', title: 'Diagram: zoom in', category: 'View', keys: ['mod+alt+='], when: hasDiagram, run: () => flowZoom('in') },
  { id: 'flow.zoomOut', title: 'Diagram: zoom out', category: 'View', keys: ['mod+alt+-'], when: hasDiagram, run: () => flowZoom('out') },
  { id: 'flow.zoomReset', title: 'Diagram: reset zoom (100%)', category: 'View', keys: ['mod+alt+0'], when: hasDiagram, run: () => flowZoom('reset') },
  { id: 'flow.fit', title: 'Diagram: fit to window', category: 'View', keys: ['mod+alt+f'], when: hasDiagram, run: () => flowZoom('fit') },
  { id: 'view.reloadTree', title: 'Reload file tree', category: 'View', icon: 'undo', when: hasProject, run: () => void st().loadTree() },

  // Go
  { id: 'go.file', title: 'Go to file…', category: 'Go', keys: ['mod+p'], icon: 'files', menu: 'go', palette: false, when: hasProject, run: () => st().setPalette(true, '') },
  { id: 'go.symbol', title: 'Go to symbol in file…', category: 'Go', keys: ['mod+shift+o'], icon: 'code', menu: 'go', when: hasFile, run: () => st().setPalette(true, '@') },
  { id: 'go.projectSymbol', title: 'Go to symbol in project…', category: 'Go', keys: ['mod+t'], icon: 'code', menu: 'go', when: hasProject, run: () => st().setPalette(true, '#') },
  { id: 'go.line', title: 'Go to line…', category: 'Go', keys: ['ctrl+g'], icon: 'chev', menu: 'go', when: hasFile, run: () => st().setPalette(true, ':') },
  {
    id: 'go.nextTab', title: 'Next tab', category: 'Go', keys: ['ctrl+tab', 'mod+alt+right'], menu: 'go', sep: true, when: () => st().tabs.length > 1,
    run: () => { const s = st(); const i = s.active ? s.tabs.indexOf(s.active) : 0; useStore.setState({ active: s.tabs[(i + 1) % s.tabs.length] }); },
  },
  {
    id: 'go.prevTab', title: 'Previous tab', category: 'Go', keys: ['ctrl+shift+tab', 'mod+alt+left'], menu: 'go', when: () => st().tabs.length > 1,
    run: () => { const s = st(); const n = s.tabs.length; const i = s.active ? s.tabs.indexOf(s.active) : 0; useStore.setState({ active: s.tabs[(i + n - 1) % n] }); },
  },
  ...tabJumps,

  // veeria
  { id: 'lumi.newThread', title: 'New thread', category: 'Agent', keys: ['mod+alt+n'], icon: 'plus', menu: 'agent', when: hasProject, run: () => { void st().newThread(); useStore.setState({ agentOpen: true }); } },
  { id: 'lumi.parallel', title: 'New parallel task', category: 'Agent', icon: 'branch', hint: 'in its own copy of the project', menu: 'agent', when: hasProject, run: () => { if (usePrefs.getState().layout !== 'agent') st().setPanel('history'); useParallel.setState({ asking: true }); } },
  { id: 'lumi.stop', title: 'Stop veeria', category: 'Agent', keys: ['mod+alt+.'], icon: 'close', hint: 'ends the running turn', menu: 'agent', when: () => hasProject() && (st().thread.status === 'working' || st().thread.status === 'awaiting-you'), run: () => st().stop() },
  { id: 'lumi.focus', title: 'Message veeria', category: 'Agent', keys: ['mod+alt+i'], icon: 'send', hint: 'focus the message box', menu: 'agent', when: hasProject, run: focusComposer },
  { id: 'lumi.nextThread', title: 'Next thread', category: 'Agent', keys: ['mod+alt+]'], icon: 'history', when: hasProject, run: () => void cycleThread(1).catch(() => undefined) },
  { id: 'lumi.prevThread', title: 'Previous thread', category: 'Agent', keys: ['mod+alt+['], icon: 'history', when: hasProject, run: () => void cycleThread(-1).catch(() => undefined) },
  { id: 'lumi.apply', title: 'Approve plan or apply step', category: 'Agent', keys: ['mod+enter'], icon: 'check', menu: 'agent', when: canApply, run: () => { const s = st(); if (s.plan?.status === 'draft') s.approvePlan(); else if (s.currentStepId) s.applyStep(s.currentStepId); } },
  { id: 'lumi.explain', title: 'Explain this function', category: 'Agent', icon: 'ask', menu: 'agent', sep: true, when: hasProject, run: () => st().send('Explain the function under my cursor') },
  { id: 'lumi.walkthrough', title: 'Start codebase walkthrough', category: 'Agent', icon: 'play', hint: 'how this project starts', menu: 'agent', when: hasProject, run: () => void st().startWalkthrough(st().active && !isViewTab(st().active!) ? st().active! : 'how this project starts') },
  { id: 'learn.catchUp', title: 'Catch me up', category: 'Agent', icon: 'learn', hint: 'code you haven\'t read yet', menu: 'agent', when: hasProject, run: () => { st().setPanel('learn'); startCatchUp(useLearn.getState().own?.catchUp ?? []); } },
  { id: 'learn.why', title: 'Why is this code here?', category: 'Agent', icon: 'history', hint: 'the tasks and commits behind this function', menu: 'agent', when: hasFile, run: () => { const s = st(); void openStory(s.active!, activeEditor()?.getPosition()?.lineNumber ?? 1); } },
  { id: 'tour.next', title: 'Walkthrough: next stop', category: 'Agent', keys: ['alt+shift+right'], when: () => !!st().tour, run: () => { const t = st().tour!; if (t.index < t.walk.stops.length - 1) st().tourGo(t.index + 1); else st().endTour(); } },
  { id: 'tour.prev', title: 'Walkthrough: previous stop', category: 'Agent', keys: ['alt+shift+left'], when: () => !!st().tour, run: () => st().tourGo(st().tour!.index - 1) },
  { id: 'tour.end', title: 'End walkthrough', category: 'Agent', when: () => !!st().tour, run: () => st().endTour() },
  {
    id: 'lumi.mode', title: 'Switch between Review and Coach mode', category: 'Agent', icon: 'coach', menu: 'agent', sep: true, when: hasProject,
    run: () => st().setMode(st().thread.mode === 'coach' ? 'review' : 'coach'),
  },
  { id: 'lumi.model', title: 'Change model', category: 'Agent', icon: 'models', hint: 'provider : model', menu: 'agent', when: hasProject, run: () => st().setPicker(true) },

  // Help
  { id: 'help.onboarding', title: 'Show onboarding', category: 'Help', menu: 'help', run: () => useOnboarding.setState({ open: true }) },
  { id: 'help.sample', title: 'Open the sample project', category: 'Help', icon: 'play', menu: 'help', when: () => st().core, run: () => void openSample() },
  { id: 'help.sampleReset', title: 'Reset the sample project (keeps a backup)', category: 'Help', icon: 'play', when: () => st().core, run: () => void openSample(true) },
  { id: 'help.tips', title: 'Show veeria’s tips again', category: 'Help', menu: 'help', run: () => { localStorage.removeItem('veeria.tipsSeen'); usePrefs.getState().setPref('tips', true); } },
  { id: 'help.feedback', title: 'Send feedback or report a bug…', category: 'Help', icon: 'ask', menu: 'help', run: () => useFeedback.getState().show() },
  { id: 'help.about', title: 'About veeria', category: 'Help', menu: 'help', run: () => st().open(SETTINGS_TAB) },
];

export const byId = new Map(COMMANDS.map((c) => [c.id, c]));

/* ---------- Shortcuts: defaults, user overrides, matching and display ---------- */

const OVERRIDES = 'veeria.keybindings';

/** User overrides: command id -> shortcuts ([] means none). */
export function loadOverrides(): Record<string, string[]> {
  try { return JSON.parse(localStorage.getItem(OVERRIDES) ?? '{}'); } catch { return {}; }
}

let overrides = loadOverrides();
const listeners = new Set<() => void>();
export function onKeysChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }

export function setOverride(id: string, keys: string[] | null) {
  if (keys === null) delete overrides[id];
  else overrides[id] = keys;
  localStorage.setItem(OVERRIDES, JSON.stringify(overrides));
  overrides = { ...overrides };
  listeners.forEach((f) => f());
}

export function keysOf(c: Command): string[] {
  return overrides[c.id] ?? c.keys ?? [];
}

export function isOverridden(c: Command) {
  return c.id in overrides;
}

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/** Key name from a keyboard event, layout-independent where it matters. */
export function keyName(e: KeyboardEvent): string {
  const c = e.code;
  if (c.startsWith('Key')) return c.slice(3).toLowerCase();
  if (c.startsWith('Digit')) return c.slice(5);
  const map: Record<string, string> = {
    Backquote: '`', Backslash: '\\', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'",
    BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Enter: 'enter', NumpadEnter: 'enter', Tab: 'tab',
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Escape: 'escape', Space: 'space',
    Backspace: 'backspace', Delete: 'delete',
  };
  return map[c] ?? e.key.toLowerCase();
}

/** The chord an event makes, in registry notation. */
export function chordOf(e: KeyboardEvent): string | null {
  const k = keyName(e);
  if (['meta', 'control', 'shift', 'alt'].includes(k)) return null;
  const parts: string[] = [];
  // On macOS ⌘ is "mod" and Control is "ctrl"; elsewhere Ctrl is "mod".
  if (isMac ? e.metaKey : e.ctrlKey) parts.push('mod');
  if (isMac && e.ctrlKey) parts.push('ctrl');
  if (!isMac && e.metaKey) parts.push('meta');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  parts.push(k);
  return parts.join('+');
}

/** Normalises a written chord so "shift+mod+T" and "mod+shift+t" compare equal. */
export function normChord(chord: string): string {
  const parts = chord.toLowerCase().split('+');
  // "+" itself would split; nobody binds it.
  const key = parts.pop()!;
  const order = ['mod', 'ctrl', 'meta', 'alt', 'shift'];
  let mods = order.filter((m) => parts.includes(m));
  // Off macOS, Control is the "mod" key.
  if (!isMac && mods.includes('ctrl')) mods = [...new Set(mods.map((m) => (m === 'ctrl' ? 'mod' : m)))];
  return [...mods, key].join('+');
}

export function matches(e: KeyboardEvent, chord: string): boolean {
  const got = chordOf(e);
  if (!got) return false;
  return got === normChord(chord);
}

const SYM: Record<string, string> = { enter: '↵', tab: '⇥', left: '←', right: '→', up: '↑', down: '↓', escape: 'Esc', space: 'Space', backspace: '⌫', delete: '⌦' };
// Windows and Linux spell these keys out, as their keyboards and other apps do.
const WORDS: Record<string, string> = { ...SYM, enter: 'Enter', tab: 'Tab', backspace: 'Backspace', delete: 'Delete' };

/** "mod+shift+t" as ⌘⇧T on macOS and Ctrl+Shift+T elsewhere. */
export function showChord(chord: string): string {
  const parts = chord.toLowerCase().split('+');
  // A chord ending in the plus key ("+" or "mod++") splits into empty parts.
  let key = parts.pop()!;
  if (key === '') { key = '+'; while (parts.length && parts[parts.length - 1] === '') parts.pop(); }
  const k = (isMac ? SYM : WORDS)[key] ?? (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
  if (isMac) {
    const m: Record<string, string> = { ctrl: '⌃', alt: '⌥', shift: '⇧', mod: '⌘', meta: '⌘' };
    const order = ['ctrl', 'alt', 'shift', 'mod', 'meta'];
    return order.filter((o) => parts.includes(o)).map((o) => m[o]).join('') + k;
  }
  const m: Record<string, string> = { mod: 'Ctrl', ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', meta: 'Super' };
  return [...new Set(parts.map((p) => m[p]))].concat(k).join('+');
}

/** "mod+shift+t" as WAI-ARIA aria-keyshortcuts tokens ("Meta+Shift+T" / "Control+Shift+T"). */
export function ariaChord(chord: string): string {
  const parts = chord.toLowerCase().split('+');
  let key = parts.pop()!;
  if (key === '') { key = '+'; while (parts.length && parts[parts.length - 1] === '') parts.pop(); }
  const modMap: Record<string, string> = {
    mod: isMac ? 'Meta' : 'Control',
    ctrl: 'Control',
    meta: 'Meta',
    alt: 'Alt',
    shift: 'Shift',
  };
  const keyMap: Record<string, string> = {
    enter: 'Enter', tab: 'Tab', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown',
    escape: 'Escape', space: 'Space', backspace: 'Backspace', delete: 'Delete',
  };
  const mods = parts.map((p) => modMap[p]).filter(Boolean);
  const k = keyMap[key] ?? (key.length === 1 ? key : key[0].toUpperCase() + key.slice(1));
  return [...mods, k].join('+');
}

export function shortcutOf(id: string): string | undefined {
  const c = byId.get(id);
  const k = c && keysOf(c)[0];
  return k ? showChord(k) : undefined;
}

export function ariaShortcutOf(id: string): string | undefined {
  const c = byId.get(id);
  const k = c && keysOf(c)[0];
  return k ? ariaChord(k) : undefined;
}

/** shortcutOf for a component: re-renders when the user rebinds the command. */
export function useShortcut(id: string): string | undefined {
  return useSyncExternalStore((fn) => { const off = onKeysChange(fn); return () => { off(); }; }, () => shortcutOf(id));
}

export function useAriaShortcut(id: string): string | undefined {
  return useSyncExternalStore((fn) => { const off = onKeysChange(fn); return () => { off(); }; }, () => ariaShortcutOf(id));
}

/* ---------- Running ---------- */

const RECENT = 'veeria.recentCommands';
export function recentCommands(): string[] {
  try { return JSON.parse(localStorage.getItem(RECENT) ?? '[]'); } catch { return []; }
}

let lastRun = { id: '', at: 0, from: '' };
const SAME_KEY_MS = 150;

/** Runs a command once even if the native menu and the page both saw the key. Two quick clicks
 *  on a button are two runs. */
export function runCommand(id: string, from: 'key' | 'palette' | 'menu' = 'palette'): boolean {
  const c = byId.get(id);
  if (!c || (c.when && !c.when())) return false;
  const now = performance.now();
  const byKey = (from === 'key' && lastRun.from !== 'palette') || (from === 'menu' && lastRun.from === 'key');
  if (byKey && lastRun.id === id && now - lastRun.at < SAME_KEY_MS) return true;
  lastRun = { id, at: now, from };
  if (from !== 'key' && c.palette !== false) {
    const r = [id, ...recentCommands().filter((x) => x !== id)].slice(0, 8);
    localStorage.setItem(RECENT, JSON.stringify(r));
  }
  c.run();
  return true;
}

/** The command a key event triggers, if any (enabled ones only). */
/** True while the shortcuts editor waits for a new chord. */
export const recorder = { on: false };

export function commandForKey(e: KeyboardEvent): Command | undefined {
  if (recorder.on) return undefined;
  // Off macOS "mod" is Ctrl, which shells need (Ctrl+W, Ctrl+K ...): in a terminal only
  // chords with Shift or the backquote reach veeria.
  const target = e.target as HTMLElement | null;
  const inTerm = !isMac && !!target?.closest?.('.xterm');
  const inPanel = !!target?.closest?.('.vx-term');
  for (const c of COMMANDS) {
    if (c.scope === 'terminal' ? !inPanel : inTerm && !keysOf(c).some((k) => k.includes('shift') || k.includes('`'))) continue;
    if (keysOf(c).some((k) => matches(e, k)) && (!c.when || c.when())) return c;
  }
  return undefined;
}

/** Shortcuts used by more than one command. */
export function conflicts(): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const c of COMMANDS) for (const k of keysOf(c)) {
    const n = normChord(k);
    m.set(n, [...(m.get(n) ?? []), c.id]);
  }
  return new Map([...m].filter(([, ids]) => ids.length > 1));
}
