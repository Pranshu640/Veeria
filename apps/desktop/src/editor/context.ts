import { create } from 'zustand';
import type { EditorContext } from '@veeria/contracts';
import { monaco } from './monaco';
import { useStore, isViewTab, setEditorContext } from '../state/store';

/**
 * What veeria sees of the editor when a message is sent (VEE-051): the active file, the
 * selection or cursor line, and the other open files. The core turns it into a short block in
 * the prompt; the chat keeps the person's own words with a chip naming the file and lines.
 */

const MAX_SELECTION = 20_000;

/** The cursor or selection of the editor last moved, for the composer chip. */
export const useEditorFocus = create<{ path: string | null; start: number; end: number; selected: boolean }>(() => ({ path: null, start: 1, end: 1, selected: false }));

function pathOf(ed: monaco.editor.ICodeEditor) {
  const m = ed.getModel();
  return m && m.uri.scheme === 'file' ? m.uri.path.replace(/^\//, '') : null;
}

function track(ed: monaco.editor.ICodeEditor) {
  const update = () => {
    const path = pathOf(ed);
    const s = ed.getSelection();
    if (!path || !s) return;
    useEditorFocus.setState({ path, start: s.startLineNumber, end: s.endLineNumber, selected: !s.isEmpty() });
  };
  ed.onDidChangeCursorSelection(update);
  ed.onDidFocusEditorText(update);
  ed.onDidChangeModel(update);
}

function editorFor(path: string) {
  const eds = monaco.editor.getEditors().filter((e) => pathOf(e) === path);
  return eds.find((e) => e.hasTextFocus()) ?? eds[0] ?? null;
}

/** Short label for the chip: "user.ts · lines 3–8", "user.ts · line 12". */
export function contextLabel(path: string, start: number, end: number, selected: boolean) {
  const name = path.split('/').pop() ?? path;
  if (!selected) return `${name} · line ${start}`;
  return start === end ? `${name} · line ${start}` : `${name} · lines ${start}–${end}`;
}

function build(): { context: EditorContext; label: string } | null {
  const s = useStore.getState();
  const active = s.active;
  if (!active || isViewTab(active)) return null;
  const ed = editorFor(active);
  const sel = ed?.getSelection();
  const model = ed?.getModel();
  const tabs = [...s.tabs, ...s.groups.flatMap((g) => g.tabs)];
  const openFiles = [...new Set(tabs)].filter((t) => t !== active && !isViewTab(t)).slice(0, 20);
  const context: EditorContext = { activeFile: active, openFiles };
  let label = active.split('/').pop() ?? active;
  if (sel && model) {
    const text = sel.isEmpty() ? '' : model.getValueInRange(sel).slice(0, MAX_SELECTION);
    context.selection = { start: { line: sel.startLineNumber, col: sel.startColumn }, end: { line: sel.endLineNumber, col: sel.endColumn }, text };
    label = contextLabel(active, sel.startLineNumber, sel.endLineNumber, !sel.isEmpty());
  }
  return { context, label };
}

let wired = false;
export function wireEditorContext() {
  if (wired) return;
  wired = true;
  monaco.editor.onDidCreateEditor(track);
  setEditorContext(build);
}
