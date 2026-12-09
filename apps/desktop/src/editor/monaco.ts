import * as monaco from 'monaco-editor';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (label === 'json') return new JsonWorker();
    return new EditorWorker();
  },
};

// The demo project has no node_modules, so semantic errors would be noise. Syntax errors still show.
const ts = monaco.typescript;
for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  d.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false, noSuggestionDiagnostics: true });
  d.setCompilerOptions({ target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, allowNonTsExtensions: true, module: ts.ModuleKind.ESNext });
}

const rules = (c: Record<string, string>): monaco.editor.ITokenThemeRule[] => [
  { token: 'comment', foreground: c.comment },
  { token: 'string', foreground: c.string },
  { token: 'string.escape', foreground: c.string },
  { token: 'keyword', foreground: c.keyword },
  { token: 'type', foreground: c.type },
  { token: 'type.identifier', foreground: c.type },
  { token: 'number', foreground: c.number },
  { token: 'regexp', foreground: c.string },
  { token: 'delimiter', foreground: c.delim },
  { token: 'tag', foreground: c.keyword },
  { token: 'attribute.name', foreground: c.type },
  { token: 'attribute.value', foreground: c.string },
];

monaco.editor.defineTheme('veeria-light', {
  base: 'vs',
  inherit: true,
  rules: rules({ comment: 'A39B8B', string: '2F7A4A', keyword: '9C3D7A', type: '8A5A12', number: 'B04A2E', delim: '6B6458' }),
  colors: {
    'editor.background': '#FFFDF8',
    'editor.foreground': '#3D3830',
    'editorLineNumber.foreground': '#C4BCAD',
    'editorLineNumber.activeForeground': '#6B6458',
    'editor.lineHighlightBackground': '#F8F4EC',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#F5C54255',
    'editor.inactiveSelectionBackground': '#F5C54233',
    'editorCursor.foreground': '#1F1C17',
    'editorIndentGuide.background1': '#EFE9DD',
    'editorIndentGuide.activeBackground1': '#DDD4C3',
    'editorWhitespace.foreground': '#E6DFD1',
    'editorGutter.background': '#FFFDF8',
    'scrollbarSlider.background': '#DDD4C366',
    'scrollbarSlider.hoverBackground': '#DDD4C3AA',
    'editorWidget.background': '#FFFFFF',
    'editorWidget.border': '#E6DFD1',
    'editorSuggestWidget.background': '#FFFFFF',
    'editorSuggestWidget.border': '#E6DFD1',
    'editorSuggestWidget.selectedBackground': '#F4EFE5',
    'editorHoverWidget.background': '#FFFFFF',
    'editorHoverWidget.border': '#E6DFD1',
    'editorBracketMatch.background': '#F5C54233',
    'editorBracketMatch.border': '#00000000',
    'editorOverviewRuler.border': '#00000000',
    'editorGhostText.foreground': '#B3AB9C',
  },
});

monaco.editor.defineTheme('veeria-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: rules({ comment: '6E6E6E', string: '9FD4A8', keyword: 'D4A0C8', type: 'E6C17A', number: 'F0A487', delim: 'A8A8A8' }),
  colors: {
    'editor.background': '#141414',
    'editor.foreground': '#D6D6D6',
    'editorLineNumber.foreground': '#4A4A4A',
    'editorLineNumber.activeForeground': '#A8A8A8',
    'editor.lineHighlightBackground': '#1A1A1A',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#F5C54240',
    'editor.inactiveSelectionBackground': '#F5C54222',
    'editorCursor.foreground': '#EDEDED',
    'editorIndentGuide.background1': '#222222',
    'editorIndentGuide.activeBackground1': '#353535',
    'editorGutter.background': '#141414',
    'scrollbarSlider.background': '#35353566',
    'scrollbarSlider.hoverBackground': '#353535AA',
    'editorWidget.background': '#1F1F1F',
    'editorWidget.border': '#2A2A2A',
    'editorSuggestWidget.background': '#1F1F1F',
    'editorSuggestWidget.border': '#2A2A2A',
    'editorSuggestWidget.selectedBackground': '#262626',
    'editorHoverWidget.background': '#1F1F1F',
    'editorHoverWidget.border': '#2A2A2A',
    'editorBracketMatch.background': '#F5C54226',
    'editorBracketMatch.border': '#00000000',
    'editorOverviewRuler.border': '#00000000',
    'editorGhostText.foreground': '#5C5C5C',
  },
});

export function languageOf(path: string) {
  if (/\.(ts|tsx)$/.test(path)) return 'typescript';
  if (/\.(js|jsx|mjs|cjs)$/.test(path)) return 'javascript';
  if (path.endsWith('.py')) return 'python';
  if (path.endsWith('.json')) return 'json';
  if (path.endsWith('.md')) return 'markdown';
  if (path.endsWith('.css')) return 'css';
  return 'plaintext';
}

export function modelFor(path: string, text: string, scheme = 'file') {
  const uri = monaco.Uri.from({ scheme, path: '/' + path });
  let m = monaco.editor.getModel(uri);
  if (!m) m = monaco.editor.createModel(text, languageOf(path), uri);
  else if (m.getValue() !== text) m.setValue(text);
  return m;
}

export { monaco };
