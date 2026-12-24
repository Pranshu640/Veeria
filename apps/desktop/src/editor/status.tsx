import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { monaco } from './monaco';
import { useStore, isViewTab, groupView } from '../state/store';
import { shortcutOf } from '../commands/registry';

type Editor = monaco.editor.IStandaloneCodeEditor;

/** What the status bar shows about the editor the person last typed in. */
type EditorStatus = {
  path: string | null;
  line: number;
  col: number;
  /** Characters and lines selected (0 when the selection is empty), and the number of cursors. */
  selChars: number;
  selLines: number;
  cursors: number;
  insertSpaces: boolean;
  tabSize: number;
  eol: 'LF' | 'CRLF';
  language: string;
};

export const useEditorStatus = create<EditorStatus>(() => ({ path: null, line: 1, col: 1, selChars: 0, selLines: 0, cursors: 1, insertSpaces: true, tabSize: 2, eol: 'LF', language: 'plaintext' }));

let current: Editor | null = null;

function read(ed: Editor, path: string) {
  const m = ed.getModel();
  if (!m) return;
  const sels = ed.getSelections() ?? [];
  const pos = ed.getPosition();
  let chars = 0;
  let lines = 0;
  for (const s of sels) {
    if (s.isEmpty()) continue;
    chars += m.getValueLengthInRange(s);
    lines += s.endLineNumber - s.startLineNumber + (s.endColumn > 1 ? 1 : 0);
  }
  const o = m.getOptions();
  useEditorStatus.setState({
    path,
    line: pos?.lineNumber ?? 1,
    col: pos?.column ?? 1,
    selChars: chars,
    selLines: lines,
    cursors: Math.max(1, sels.length),
    insertSpaces: o.insertSpaces,
    tabSize: o.tabSize,
    eol: m.getEOL() === '\r\n' ? 'CRLF' : 'LF',
    language: m.getLanguageId(),
  });
}

/** Called by CodeEditor once a file's model is bound. Returns the disposer. */
export function trackEditor(ed: Editor, path: string) {
  const m = ed.getModel();
  const take = () => { current = ed; read(ed, path); };
  const mine = () => current === ed && read(ed, path);
  if (!current || ed.hasTextFocus() || useEditorStatus.getState().path === path) take();
  const subs = [
    ed.onDidFocusEditorText(take),
    ed.onDidChangeCursorSelection(mine),
    m?.onDidChangeOptions(mine),
    m?.onDidChangeLanguage(mine),
    m?.onDidChangeContent((e) => { if (e.eol) mine(); }),
  ];
  return () => {
    subs.forEach((d) => d?.dispose());
    if (current === ed) current = null;
  };
}

/* ---------- Status bar items ---------- */

const LANGS = ['typescript', 'javascript', 'python', 'json', 'markdown', 'css', 'html', 'yaml', 'rust', 'go', 'java', 'shell', 'sql', 'plaintext'];

function langName(id: string) {
  const l = monaco.languages.getLanguages().find((x) => x.id === id);
  return l?.aliases?.[0] ?? id;
}

type MenuKind = 'indent' | 'lang' | null;

export function EditorStatusItems() {
  const s = useEditorStatus();
  const active = useStore((st) => groupView(st, st.focus).active);
  const [menu, setMenu] = useState<MenuKind>(null);
  const [anchor, setAnchor] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('pointerdown', off);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('pointerdown', off); window.removeEventListener('keydown', esc); };
  }, [menu]);
  // Only for the text file in front; image, preview and view tabs have no cursor.
  if (!active || isViewTab(active) || s.path !== active || !current) return null;
  const ed = current;
  const model = ed.getModel();
  const open = (k: MenuKind) => (e: React.MouseEvent) => { setAnchor((e.currentTarget as HTMLElement).getBoundingClientRect().left); setMenu(menu === k ? null : k); };
  const act = (id: string) => { setMenu(null); ed.focus(); void ed.getAction(id)?.run(); };
  const indent = (insertSpaces: boolean, tabSize?: number) => { setMenu(null); model?.updateOptions({ insertSpaces, ...(tabSize ? { tabSize, indentSize: tabSize } : {}) }); ed.focus(); };
  const sel = s.selChars ? (s.cursors > 1 ? ` (${s.selChars} selected in ${s.cursors})` : ` (${s.selChars} selected)`) : s.cursors > 1 ? ` · ${s.cursors} cursors` : '';
  const item = (text: string, fn: () => void, on?: boolean) => (
    <button className="vx-menu-item" role="menuitem" onClick={fn}>
      {text}
      {on && <span className="muted">current</span>}
    </button>
  );
  const langs = [...new Set([...LANGS, s.language])].filter((id) => monaco.languages.getLanguages().some((l) => l.id === id));
  return (
    <div className="vx-status-ed" ref={box}>
      <button className="vx-status-btn" data-testid="status-cursor" title={`Go to line${shortcutOf('go.line') ? ` (${shortcutOf('go.line')})` : ''}`} onClick={() => act('editor.action.gotoLine')}>
        Ln {s.line}, Col {s.col}{sel}
      </button>
      <button className="vx-status-btn" data-testid="status-indent" title="Indentation" onClick={open('indent')}>
        {s.insertSpaces ? `Spaces: ${s.tabSize}` : `Tab size: ${s.tabSize}`}
      </button>
      <button className="vx-status-btn" data-testid="status-eol" title={`Line endings: switch to ${s.eol === 'LF' ? 'CRLF' : 'LF'}`} onClick={() => { model?.pushEOL(s.eol === 'LF' ? monaco.editor.EndOfLineSequence.CRLF : monaco.editor.EndOfLineSequence.LF); ed.focus(); }}>
        {s.eol}
      </button>
      <button className="vx-status-btn" data-testid="status-lang" title="Language mode" onClick={open('lang')}>
        {langName(s.language)}
      </button>
      {menu === 'indent' && (
        <div className="vx-menu card vx-status-menu" role="menu" style={{ left: Math.min(anchor, window.innerWidth - 250) }}>
          {item('Indent using spaces: 2', () => indent(true, 2), s.insertSpaces && s.tabSize === 2)}
          {item('Indent using spaces: 4', () => indent(true, 4), s.insertSpaces && s.tabSize === 4)}
          {item('Indent using tabs', () => indent(false), !s.insertSpaces)}
          <div className="vx-menu-sep" />
          {item('Detect from content', () => act('editor.action.detectIndentation'))}
          {item('Convert indentation to spaces', () => act('editor.action.indentationToSpaces'))}
          {item('Convert indentation to tabs', () => act('editor.action.indentationToTabs'))}
        </div>
      )}
      {menu === 'lang' && (
        <div className="vx-menu card vx-status-menu" role="menu" style={{ left: Math.min(anchor, window.innerWidth - 250) }}>
          <div className="vx-menu-note">Highlighting for this file until it is closed.</div>
          {langs.map((id) => item(langName(id), () => { setMenu(null); if (model) monaco.editor.setModelLanguage(model, id); ed.focus(); }, id === s.language))}
        </div>
      )}
    </div>
  );
}
