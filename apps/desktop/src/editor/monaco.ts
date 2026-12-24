import * as monaco from 'monaco-editor';
import { isWebLink, openExternal } from '../core/external';
import EditorWorker from 'monaco-editor/editor/editor.worker?worker';
import TsWorker from 'monaco-editor/language/typescript/ts.worker?worker';
import JsonWorker from 'monaco-editor/language/json/json.worker?worker';
import CssWorker from 'monaco-editor/language/css/css.worker?worker';
import HtmlWorker from 'monaco-editor/language/html/html.worker?worker';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_id: string, label: string) {
    if (label === 'typescript' || label === 'javascript') return new TsWorker();
    if (label === 'json') return new JsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker();
    return new EditorWorker();
  },
};

// Web links in code open in the person's browser, never inside the app window.
monaco.editor.registerLinkOpener({
  open(uri) {
    if (!isWebLink(uri.toString(true))) return false;
    void openExternal(uri.toString(true));
    return true;
  },
});

// Diagnostics and project loading for TS/JS live in ./langs.ts.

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

// Colours for Monaco's own widgets (suggest, hover, peek, find, rename, menus,
// diff), so none of them fall back to the stock blue theme. One accent (lamp),
// selection rows in the panel tone with ink text, borders instead of shadows.
type Tone = { bg: string; panel: string; card: string; row: string; border: string; strong: string; ink: string; soft: string; faint: string; lamp: string; add: string; del: string; warn: string };
const widgetColors = (t: Tone): Record<string, string> => ({
  focusBorder: t.strong,
  'widget.shadow': '#00000000',
  'widget.border': t.border,
  'editorWidget.background': t.card,
  'editorWidget.foreground': t.ink,
  'editorWidget.border': t.border,
  'editorWidget.resizeBorder': t.strong,
  'editorSuggestWidget.background': t.card,
  'editorSuggestWidget.border': t.border,
  'editorSuggestWidget.foreground': t.ink,
  'editorSuggestWidget.selectedBackground': t.row,
  'editorSuggestWidget.selectedForeground': t.ink,
  'editorSuggestWidget.selectedIconForeground': t.ink,
  'editorSuggestWidget.highlightForeground': t.ink,
  'editorSuggestWidget.focusHighlightForeground': t.ink,
  'editorSuggestWidgetStatus.foreground': t.soft,
  'editorHoverWidget.background': t.card,
  'editorHoverWidget.foreground': t.ink,
  'editorHoverWidget.border': t.border,
  'editorHoverWidget.statusBarBackground': t.panel,
  'editorHoverWidget.highlightForeground': t.ink,
  'list.activeSelectionBackground': t.row,
  'list.activeSelectionForeground': t.ink,
  'list.activeSelectionIconForeground': t.ink,
  'list.inactiveSelectionBackground': t.row,
  'list.inactiveSelectionForeground': t.ink,
  'list.focusBackground': t.row,
  'list.focusForeground': t.ink,
  'list.focusOutline': '#00000000',
  'list.inactiveFocusOutline': '#00000000',
  'list.hoverBackground': t.panel,
  'list.hoverForeground': t.ink,
  'list.highlightForeground': t.ink,
  'list.focusHighlightForeground': t.ink,
  'list.errorForeground': t.del,
  'list.warningForeground': t.warn,
  'tree.indentGuidesStroke': t.border,
  'peekView.border': t.strong,
  'peekViewTitle.background': t.panel,
  'peekViewTitleLabel.foreground': t.ink,
  'peekViewTitleDescription.foreground': t.soft,
  'peekViewResult.background': t.panel,
  'peekViewResult.fileForeground': t.ink,
  'peekViewResult.lineForeground': t.soft,
  'peekViewResult.selectionBackground': t.row,
  'peekViewResult.selectionForeground': t.ink,
  'peekViewResult.matchHighlightBackground': t.lamp + '55',
  'peekViewEditor.background': t.bg,
  'peekViewEditorGutter.background': t.bg,
  'peekViewEditor.matchHighlightBackground': t.lamp + '55',
  'peekViewEditor.matchHighlightBorder': '#00000000',
  'input.background': t.bg,
  'input.foreground': t.ink,
  'input.border': t.border,
  'input.placeholderForeground': t.faint,
  'inputOption.activeBorder': t.strong,
  'inputOption.activeBackground': t.row,
  'inputOption.activeForeground': t.ink,
  'inputOption.hoverBackground': t.panel,
  'inputValidation.errorBackground': t.card,
  'inputValidation.errorBorder': t.del,
  'inputValidation.errorForeground': t.ink,
  'inputValidation.infoBackground': t.card,
  'inputValidation.infoBorder': t.strong,
  'inputValidation.warningBackground': t.card,
  'inputValidation.warningBorder': t.warn,
  'editor.findMatchBackground': t.lamp + '88',
  'editor.findMatchBorder': '#00000000',
  'editor.findMatchHighlightBackground': t.lamp + '40',
  'editor.findMatchHighlightBorder': '#00000000',
  'editor.findRangeHighlightBackground': t.panel,
  'editor.wordHighlightBackground': t.strong + '55',
  'editor.wordHighlightStrongBackground': t.strong + '88',
  'editor.wordHighlightTextBackground': t.strong + '55',
  'editor.selectionHighlightBackground': t.ink + '14',
  'editor.hoverHighlightBackground': t.lamp + '26',
  'editor.rangeHighlightBackground': t.panel,
  'editorLink.activeForeground': t.ink,
  'editorError.foreground': t.del,
  'editorWarning.foreground': t.warn,
  'editorInfo.foreground': t.soft,
  'editorOverviewRuler.errorForeground': t.del,
  'editorOverviewRuler.warningForeground': t.warn,
  'editorOverviewRuler.findMatchForeground': t.lamp,
  'editorCodeLens.foreground': t.faint,
  'badge.background': t.row,
  'badge.foreground': t.ink,
  'button.background': t.ink,
  'button.foreground': t.bg,
  'button.hoverBackground': t.soft,
  'keybindingLabel.background': t.panel,
  'keybindingLabel.foreground': t.ink,
  'keybindingLabel.border': t.border,
  'keybindingLabel.bottomBorder': t.border,
  'menu.background': t.card,
  'menu.foreground': t.ink,
  'menu.border': t.border,
  'menu.selectionBackground': t.row,
  'menu.selectionForeground': t.ink,
  'menu.separatorBackground': t.border,
  'quickInput.background': t.card,
  'quickInput.foreground': t.ink,
  'quickInputList.focusBackground': t.row,
  'quickInputList.focusForeground': t.ink,
  'pickerGroup.border': t.border,
  'pickerGroup.foreground': t.soft,
  'diffEditor.insertedTextBackground': t.add + '26',
  'diffEditor.removedTextBackground': t.del + '26',
  'diffEditor.insertedLineBackground': t.add + '14',
  'diffEditor.removedLineBackground': t.del + '14',
  'diffEditorGutter.insertedLineBackground': t.add + '26',
  'diffEditorGutter.removedLineBackground': t.del + '26',
  'diffEditor.diagonalFill': t.border,
  'diffEditor.border': t.border,
  'editorBracketHighlight.foreground1': t.soft,
  'editorBracketHighlight.foreground2': t.soft,
  'editorBracketHighlight.foreground3': t.soft,
  'editorBracketHighlight.unexpectedBracket.foreground': t.del,
});

const LIGHT: Tone = { bg: '#FFFDF8', panel: '#F8F4EC', card: '#FFFFFF', row: '#F4EFE5', border: '#E6DFD1', strong: '#DDD4C3', ink: '#1F1C17', soft: '#6B6458', faint: '#B3AB9C', lamp: '#F5C542', add: '#2F8A4E', del: '#C8432F', warn: '#B07A12' };
const DARK: Tone = { bg: '#141414', panel: '#1A1A1A', card: '#1F1F1F', row: '#2A2A2A', border: '#2A2A2A', strong: '#3A3A3A', ink: '#EDEDED', soft: '#A8A8A8', faint: '#5C5C5C', lamp: '#F5C542', add: '#2F8A4E', del: '#C8432F', warn: '#E6C17A' };

monaco.editor.defineTheme('veeria-light', {
  base: 'vs',
  inherit: true,
  rules: rules({ comment: '736B5E', string: '2F7A4A', keyword: '9C3D7A', type: '8A5A12', number: 'B04A2E', delim: '6B6458' }),
  colors: {
    ...widgetColors(LIGHT),
    'editor.background': '#FFFDF8',
    'editor.foreground': '#3D3830',
    'editorLineNumber.foreground': '#C4BCAD',
    'editorLineNumber.activeForeground': '#6B6458',
    'editor.lineHighlightBackground': '#F8F4EC',
    'editor.lineHighlightBorder': '#00000000',
    // Selection is neutral; the lamp yellow stays for find matches and veeria's own highlights.
    'editor.selectionBackground': '#1F1C1724',
    'editor.inactiveSelectionBackground': '#1F1C1714',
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
    'editorBracketMatch.background': '#1F1C1714',
    'editorBracketMatch.border': '#00000000',
    'editorOverviewRuler.border': '#00000000',
    'editorGhostText.foreground': '#B3AB9C',
  },
});

monaco.editor.defineTheme('veeria-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: rules({ comment: '8C8C8C', string: '9FD4A8', keyword: 'D4A0C8', type: 'E6C17A', number: 'F0A487', delim: 'A8A8A8' }),
  colors: {
    ...widgetColors(DARK),
    'editor.background': '#141414',
    'editor.foreground': '#D6D6D6',
    'editorLineNumber.foreground': '#4A4A4A',
    'editorLineNumber.activeForeground': '#A8A8A8',
    'editor.lineHighlightBackground': '#1A1A1A',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#FFFFFF26',
    'editor.inactiveSelectionBackground': '#FFFFFF14',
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
    'editorBracketMatch.background': '#FFFFFF14',
    'editorBracketMatch.border': '#00000000',
    'editorOverviewRuler.border': '#00000000',
    'editorGhostText.foreground': '#5C5C5C',
  },
});

/** Common files Monaco has no entry for, shown with the closest grammar it does have. */
const CLOSEST: [RegExp, string][] = [
  [/\.(toml|env|conf|cfg)$|^\.env(\..+)?$|^\.(editorconfig|npmrc|gitconfig)$/, 'ini'],
  [/\.(vue|svelte|astro)$/, 'html'],
  [/\.(jsonc|json5|webmanifest)$/, 'json'],
  [/\.(zsh|fish|ksh)$|^\.(bashrc|zshrc|profile)$/, 'shell'],
  [/^Dockerfile\..+|^Containerfile$/, 'dockerfile'],
  [/^(Gemfile|Rakefile)$/, 'ruby'],
];

let byEnding: Map<string, string> | null = null;
let byName: Map<string, string> | null = null;

/** The language of a file, from Monaco's own list of names and endings. */
export function languageOf(path: string) {
  if (!byEnding || !byName) {
    byEnding = new Map();
    byName = new Map();
    for (const l of monaco.languages.getLanguages()) {
      for (const e of l.extensions ?? []) if (!byEnding.has(e.toLowerCase())) byEnding.set(e.toLowerCase(), l.id);
      for (const f of l.filenames ?? []) if (!byName.has(f.toLowerCase())) byName.set(f.toLowerCase(), l.id);
    }
  }
  const name = path.split('/').pop() ?? path;
  const known = byName.get(name.toLowerCase());
  if (known) return known;
  // The longest ending wins: "x.html.hbs" before ".hbs", never just the last letter.
  for (let i = name.indexOf('.'); i >= 0; i = name.indexOf('.', i + 1)) {
    const id = byEnding.get(name.slice(i).toLowerCase());
    if (id) return id;
  }
  return CLOSEST.find(([re]) => re.test(name))?.[1] ?? 'plaintext';
}

export function modelFor(path: string, text: string, scheme = 'file') {
  const uri = monaco.Uri.from({ scheme, path: '/' + path });
  let m = monaco.editor.getModel(uri);
  if (!m) m = monaco.editor.createModel(text, languageOf(path), uri);
  else if (m.getValue() !== text) m.setValue(text);
  return m;
}

export { monaco };
