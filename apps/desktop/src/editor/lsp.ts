import type { LspCodeAction, LspCompletion, LspCompletionKind, LspCompletionList, LspDiagnostic, LspFileEdit, LspLocation, LspRenameResult, LspSignatureHelp, LspSymbol, LspSymbolKind, LspTextEdit, ServerEvent } from '@veeria/contracts';
import { monaco } from './monaco';
import { call, onEvent } from '../core/bridge';
import { log } from '../state/log';
import { useStore, setBeforeSave, projectId as openProjectId } from '../state/store';
import { usePrefs } from '../state/prefs';
import { create } from 'zustand';

/**
 * Language intelligence from the core's language servers (VEE-023): Python (ty, or pyright) and,
 * since VEE-041, JavaScript and TypeScript (TypeScript 7's native `tsc --lsp`, project-wide, with
 * tsconfig and node_modules types). Open models are synced to the server as whole text; its
 * diagnostics become Monaco markers, so they show as squiggles and in Problems. Hover and go to
 * definition ask the server.
 *
 * Since VEE-044 the servers also answer completion (with auto-imports on resolve), signature help,
 * find references and rename. Since VEE-047: document symbols (outline, ⌘⇧O, the symbol trail in
 * the crumbs), formatting (with an optional format on save) and quick fixes / code actions.
 *
 * For JS/TS the core takes over from Monaco's in-browser TS worker: the worker's language
 * features are switched off so nothing shows twice, and switched back on when the core has no
 * TypeScript server (or in the browser demo). The worker keeps highlights and inlay hints.
 */

type Lang = 'python' | 'typescript';
const TS_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const langOf = (m: monaco.editor.ITextModel): Lang | null =>
  m.uri.scheme !== 'file' ? null : m.uri.path.endsWith('.py') ? 'python' : TS_FILE.test(m.uri.path) && !m.uri.path.endsWith('.d.ts') ? 'typescript' : null;
const pathOf = (m: monaco.editor.ITextModel) => m.uri.path.replace(/^\//, '');

/** Languages the core has no server for: we stop asking and say so once. */
const unavailable = new Set<Lang>();
const synced = new Map<string, { projectId: string; lang: Lang; timer?: ReturnType<typeof setTimeout> }>();

const ts = monaco.typescript;
const WORKER_ALL = {
  completionItems: true, hovers: true, documentSymbols: true, definitions: true, references: true, documentHighlights: true,
  rename: true, diagnostics: true, documentRangeFormattingEdits: true, signatureHelp: true, onTypeFormattingEdits: true, codeActions: true, inlayHints: true,
};
let tsByCore: boolean | null = null;
/** Who answers diagnostics, hover and definitions for JS/TS: the core's server, or Monaco's worker. */
function setTsByCore(on: boolean) {
  if (tsByCore === on) return;
  tsByCore = on;
  const mode = on
    ? { ...WORKER_ALL, diagnostics: false, hovers: false, definitions: false, completionItems: false, signatureHelp: false, references: false, rename: false, documentSymbols: false, documentRangeFormattingEdits: false, onTypeFormattingEdits: false, codeActions: false }
    : WORKER_ALL;
  for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) d.setModeConfiguration(mode);
  if (!on) for (const m of monaco.editor.getModels()) if (langOf(m) === 'typescript') monaco.editor.setModelMarkers(m, 'typescript', []);
}

function projectId(lang: Lang) {
  const s = useStore.getState();
  return s.core && !unavailable.has(lang) ? s.project?.id ?? null : null;
}

const MISSING: Record<Lang, RegExp> = { python: /no Python language server/i, typescript: /no TypeScript 7 language server|the language server stopped/i };
const HELP: Record<Lang, string> = {
  python: 'Python: no language server found, so no Python hover, go to definition or diagnostics. Install ty (`uv tool install ty` or `pip install ty`) and reopen the project.',
  typescript: 'TypeScript: the core\'s TypeScript 7 language server is missing or stopped, so the editor\'s built-in checker is used instead (no node_modules types). Add typescript@7 to the project, or set VEERIA_TS_LSP, and reopen it.',
};

type LspCall = 'lsp_sync' | 'lsp_close' | 'lsp_hover' | 'lsp_definition' | 'lsp_completion' | 'lsp_completion_resolve' | 'lsp_signature_help' | 'lsp_references' | 'lsp_rename' | 'lsp_document_symbols' | 'lsp_format' | 'lsp_code_actions' | 'lsp_code_action_resolve';

async function lsp<T>(lang: Lang, name: LspCall, args: Record<string, unknown>): Promise<T | null> {
  try {
    return (await call(name, args as never)) as T;
  } catch (err) {
    if (MISSING[lang].test(String(err)) && !unavailable.has(lang)) {
      unavailable.add(lang);
      log('app', 'warn', HELP[lang]);
      if (lang === 'typescript') setTsByCore(false);
    }
    return null;
  }
}

/** Paths open in any editor group. Only those are sent to a server: the servers read the rest of
 * the project from disk, and Monaco's TS worker holds every project file as a model. */
function openPaths(): Set<string> {
  const s = useStore.getState();
  return new Set([...s.tabs, ...s.groups.flatMap((g) => g.tabs)]);
}

function modelAt(path: string) {
  return monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + path }));
}

/** Opens newly opened files on the server and closes the ones no tab shows any more. */
function syncOpen() {
  const open = openPaths();
  for (const p of [...synced.keys()]) if (!open.has(p)) close(p);
  for (const p of open) { const m = modelAt(p); if (m && !synced.has(p)) sync(m, true); }
}

function sync(m: monaco.editor.ITextModel, now = false) {
  const lang = langOf(m);
  const pid = lang && projectId(lang);
  if (!lang || !pid || m.isDisposed()) return;
  const path = pathOf(m);
  const entry = synced.get(path) ?? { projectId: pid, lang };
  synced.set(path, entry);
  clearTimeout(entry.timer);
  const send = () => { if (!m.isDisposed()) void lsp(lang, 'lsp_sync', { projectId: pid, path, text: m.getValue() }); };
  if (now) send();
  else entry.timer = setTimeout(send, 300);
}

function close(path: string) {
  const entry = synced.get(path);
  if (!entry) return;
  clearTimeout(entry.timer);
  synced.delete(path);
  // The server stops reporting on a closed file, so its old squiggles go too.
  const m = modelAt(path);
  if (m) monaco.editor.setModelMarkers(m, entry.lang, []);
  void lsp(entry.lang, 'lsp_close', { projectId: entry.projectId, path });
}

const SEVERITY: Record<LspDiagnostic['severity'], monaco.MarkerSeverity> = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Info,
};

function onDiagnostics(ev: Extract<ServerEvent, { type: 'lsp.diagnostics' }>) {
  if (ev.projectId !== useStore.getState().project?.id) return;
  // A late result for a file that was closed meanwhile must not bring its squiggles back.
  if (!synced.has(ev.path)) return;
  const model = monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + ev.path }));
  const lang = model && langOf(model);
  if (!model || !lang) return;
  monaco.editor.setModelMarkers(model, lang, ev.diagnostics.map((d) => ({
    severity: SEVERITY[d.severity] ?? monaco.MarkerSeverity.Info,
    message: d.message,
    code: d.code,
    source: d.source ?? (lang === 'python' ? 'python' : 'ts'),
    startLineNumber: d.start.line,
    startColumn: d.start.col,
    endLineNumber: d.end.line,
    endColumn: Math.max(d.end.col, d.end.line === d.start.line ? d.start.col + 1 : d.end.col),
  })));
}

/** Only files in the project open in a tab; library paths come back absolute. */
const inProject = (l: LspLocation) => !l.path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(l.path);

const rangeOf = (e: { start: { line: number; col: number }; end: { line: number; col: number } }) => new monaco.Range(e.start.line, e.start.col, e.end.line, e.end.col);
const textEdit = (e: LspTextEdit) => ({ range: rangeOf(e), text: e.newText });

const K = monaco.languages.CompletionItemKind;
const KIND: Record<LspCompletionKind, monaco.languages.CompletionItemKind> = {
  text: K.Text, method: K.Method, function: K.Function, constructor: K.Constructor, field: K.Field, variable: K.Variable,
  class: K.Class, interface: K.Interface, module: K.Module, property: K.Property, unit: K.Unit, value: K.Value, enum: K.Enum,
  keyword: K.Keyword, snippet: K.Snippet, color: K.Color, file: K.File, reference: K.Reference, folder: K.Folder,
  'enum-member': K.EnumMember, constant: K.Constant, struct: K.Struct, event: K.Event, operator: K.Operator, 'type-parameter': K.TypeParameter,
};
type Item = monaco.languages.CompletionItem & { veeria?: { lang: Lang; projectId: string; path: string; resolve: string } };

function toItem(c: LspCompletion, fallback: monaco.IRange, ctx: { lang: Lang; projectId: string; path: string }): Item {
  return {
    label: c.label,
    kind: KIND[c.kind] ?? K.Text,
    detail: c.detail,
    documentation: c.documentation ? { value: c.documentation } : undefined,
    insertText: c.insertText,
    insertTextRules: c.snippet ? monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
    range: c.range ? rangeOf(c.range) : fallback,
    additionalTextEdits: c.additionalEdits.map(textEdit),
    sortText: c.sortText,
    filterText: c.filterText,
    veeria: c.resolve ? { ...ctx, resolve: c.resolve } : undefined,
  };
}

/**
 * A rename's edits in other files go into veeria's buffers, like the person's own typing: the
 * files show as unsaved and ⌘S (or Save all) writes them. Edits in the file being edited go back
 * to Monaco, so ⌘Z undoes them there.
 */
async function applyElsewhere(res: { files: LspFileEdit[]; skipped?: number }, here: string, what = 'Rename') {
  let files = 0;
  for (const f of res.files) {
    if (f.path === here || !f.edits.length || !inProject({ path: f.path, start: f.edits[0].start, end: f.edits[0].end })) continue;
    // Read state fresh after every await: the person may have typed in another file meanwhile.
    let text = useStore.getState().files[f.path];
    if (text == null) {
      try { text = (await call('fs_read', { projectId: openProjectId(), path: f.path })) as string; } catch { continue; }
      if (useStore.getState().files[f.path] == null) useStore.getState().setDisk(f.path, text);
      text = useStore.getState().files[f.path] ?? text;
    }
    const live = modelAt(f.path);
    // An open editor holds the newest text: never reset it to an older copy.
    if (live && live.getValue() !== text) { log('app', 'warn', `${what} skipped ${f.path}: it changed while the edits were computed.`); continue; }
    const m = live ?? monaco.editor.createModel(text, undefined, monaco.Uri.from({ scheme: 'file', path: '/' + f.path }));
    m.pushEditOperations([], f.edits.map(textEdit), () => null);
    useStore.getState().setFile(f.path, m.getValue());
    files++;
  }
  if (files) log('app', 'info', `${what} changed ${files} other file${files === 1 ? '' : 's'}; they are unsaved until you save them.`);
  if (res.skipped) log('app', 'warn', `${what} skipped ${res.skipped} location${res.skipped === 1 ? '' : 's'} outside the project.`);
}


/* ---------- VEE-047: outline, formatting, code actions ---------- */

const SK = monaco.languages.SymbolKind;
const SYMBOL_KIND: Record<LspSymbolKind, monaco.languages.SymbolKind> = {
  file: SK.File, module: SK.Module, namespace: SK.Namespace, package: SK.Package, class: SK.Class, method: SK.Method,
  property: SK.Property, field: SK.Field, constructor: SK.Constructor, enum: SK.Enum, interface: SK.Interface,
  function: SK.Function, variable: SK.Variable, constant: SK.Constant, string: SK.String, number: SK.Number,
  boolean: SK.Boolean, array: SK.Array, object: SK.Object, key: SK.Key, null: SK.Null, 'enum-member': SK.EnumMember,
  struct: SK.Struct, event: SK.Event, operator: SK.Operator, 'type-parameter': SK.TypeParameter,
};
const toSymbol = (s: LspSymbol): monaco.languages.DocumentSymbol => ({
  name: s.name,
  detail: s.detail ?? '',
  kind: SYMBOL_KIND[s.kind] ?? SK.Variable,
  tags: [],
  range: rangeOf(s),
  selectionRange: rangeOf({ start: s.selectionStart, end: s.selectionEnd }),
  children: s.children.map(toSymbol),
});

/** Symbols per file, cached by model version, for the crumbs' symbol trail. */
const symbolCache = new Map<string, { version: number; symbols: LspSymbol[] }>();
async function symbolsOf(model: monaco.editor.ITextModel): Promise<LspSymbol[] | null> {
  const lang = langOf(model);
  const pid = lang && projectId(lang);
  if (!lang || !pid) return null;
  const path = pathOf(model);
  const hit = symbolCache.get(path);
  if (hit && hit.version === model.getVersionId()) return hit.symbols;
  const version = model.getVersionId();
  await flush(model, lang, pid);
  const symbols = await lsp<LspSymbol[]>(lang, 'lsp_document_symbols', { projectId: pid, path });
  if (symbols) symbolCache.set(path, { version, symbols });
  return symbols;
}

/** Sends pending edits before a request that reads the file. */
async function flush(model: monaco.editor.ITextModel, lang: Lang, pid: string) {
  const path = pathOf(model);
  if (synced.has(path)) { clearTimeout(synced.get(path)!.timer); await lsp(lang, 'lsp_sync', { projectId: pid, path, text: model.getValue() }); }
}

/** The names of the symbols around a position, outermost first ("UserService › login"). */
export async function symbolTrail(path: string, line: number, col: number): Promise<string[]> {
  const m = modelAt(path);
  const syms = m && (await symbolsOf(m));
  const trail: string[] = [];
  let level = syms ?? [];
  const inside = (s: LspSymbol) => (line > s.start.line || (line === s.start.line && col >= s.start.col)) && (line < s.end.line || (line === s.end.line && col <= s.end.col));
  for (;;) {
    const hit = level.find(inside);
    if (!hit) break;
    trail.push(hit.name);
    level = hit.children;
  }
  return trail;
}

/** The symbol trail at the cursor of the editor last moved, for the crumbs bar. */
export const useTrail = create<{ path: string | null; trail: string[] }>(() => ({ path: null, trail: [] }));

function trackTrail(ed: monaco.editor.ICodeEditor) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Each lookup gets a number; only the newest may publish, so a slow old one can't win.
  let gen = 0;
  const update = () => {
    clearTimeout(timer);
    const mine = ++gen;
    timer = setTimeout(async () => {
      const m = ed.getModel();
      const pos = ed.getPosition();
      if (!m || !pos || !langOf(m) || m.uri.scheme !== 'file') return;
      const path = pathOf(m);
      const trail = await symbolTrail(path, pos.lineNumber, pos.column);
      if (mine === gen && ed.getModel() === m) useTrail.setState({ path, trail });
    }, 200);
  };
  ed.onDidChangeCursorPosition(update);
  ed.onDidFocusEditorText(update);
  ed.onDidChangeModelContent(update);
  ed.onDidChangeModel(() => { gen++; });
  ed.onDidDispose(() => { gen++; clearTimeout(timer); });
}

async function formatEdits(model: monaco.editor.ITextModel, range: monaco.IRange | null, opts: { tabSize: number; insertSpaces: boolean }) {
  const lang = langOf(model);
  const pid = lang && projectId(lang);
  if (!lang || !pid) return null;
  await flush(model, lang, pid);
  const r = range ? { start: { line: range.startLineNumber, col: range.startColumn }, end: { line: range.endLineNumber, col: range.endColumn } } : null;
  return lsp<LspTextEdit[]>(lang, 'lsp_format', { projectId: pid, path: pathOf(model), range: r, tabSize: opts.tabSize, insertSpaces: opts.insertSpaces });
}

/** Format on save (a preference): the server's edits are applied as one undoable edit first. */
async function formatBeforeSave(path: string) {
  if (!usePrefs.getState().formatOnSave) return;
  const m = modelAt(path);
  if (!m || !langOf(m)) return;
  const o = m.getOptions();
  const text = m.getValue();
  const edits = await formatEdits(m, null, { tabSize: o.tabSize, insertSpaces: o.insertSpaces });
  // The edits fit the text sent with the request: skip them if the person typed meanwhile.
  if (!edits?.length || m.isDisposed() || m.getValue() !== text) return;
  m.pushStackElement();
  m.pushEditOperations([], edits.map(textEdit), () => null);
  m.pushStackElement();
  useStore.getState().setFile(path, m.getValue());
}

const APPLY_ELSEWHERE = 'veeria.applyEditsElsewhere';
let applyCmd: string | null = null;

function toAction(a: LspCodeAction, model: monaco.editor.ITextModel, markers: monaco.editor.IMarkerData[], ctx: { lang: Lang; projectId: string }): monaco.languages.CodeAction & { veeria?: { resolve: string; lang: Lang; projectId: string; path: string } } {
  const path = pathOf(model);
  const mine = a.edits?.find((f) => f.path === path)?.edits ?? [];
  const others = (a.edits ?? []).filter((f) => f.path !== path && f.edits.length);
  return {
    title: a.title,
    kind: a.kind ?? 'quickfix',
    isPreferred: a.preferred,
    diagnostics: a.kind?.startsWith('quickfix') ? markers : undefined,
    disabled: a.disabledReason,
    edit: a.edits ? { edits: mine.map((e) => ({ resource: model.uri, textEdit: textEdit(e), versionId: undefined })) } : undefined,
    command: others.length && applyCmd ? { id: applyCmd, title: a.title, arguments: [{ files: others }, path] } : undefined,
    veeria: !a.edits && a.resolve ? { resolve: a.resolve, ...ctx, path } : undefined,
  };
}

const toLspDiagnostic = (m: monaco.editor.IMarkerData): LspDiagnostic => ({
  start: { line: m.startLineNumber, col: m.startColumn },
  end: { line: m.endLineNumber, col: m.endColumn },
  severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : m.severity === monaco.MarkerSeverity.Warning ? 'warning' : 'info',
  message: m.message,
  code: typeof m.code === 'string' ? m.code : m.code?.value,
  source: m.source,
});

function wireEditing(languageId: string, lang: Lang) {
  monaco.languages.registerDocumentSymbolProvider(languageId, {
    displayName: 'veeria',
    async provideDocumentSymbols(model) {
      if (langOf(model) !== lang) return null;
      const syms = await symbolsOf(model);
      return syms ? syms.map(toSymbol) : null;
    },
  });
  monaco.languages.registerDocumentFormattingEditProvider(languageId, {
    displayName: 'veeria',
    async provideDocumentFormattingEdits(model, opts) {
      if (langOf(model) !== lang) return null;
      return (await formatEdits(model, null, opts))?.map(textEdit) ?? null;
    },
  });
  monaco.languages.registerDocumentRangeFormattingEditProvider(languageId, {
    displayName: 'veeria',
    async provideDocumentRangeFormattingEdits(model, range, opts) {
      if (langOf(model) !== lang) return null;
      return (await formatEdits(model, range, opts))?.map(textEdit) ?? null;
    },
  });
  monaco.languages.registerCodeActionProvider(languageId, {
    async provideCodeActions(model, range, context) {
      const pid = projectId(lang);
      if (!pid || langOf(model) !== lang) return null;
      await flush(model, lang, pid);
      const markers = context.markers;
      const list = await lsp<LspCodeAction[]>(lang, 'lsp_code_actions', {
        projectId: pid,
        path: pathOf(model),
        start: { line: range.startLineNumber, col: range.startColumn },
        end: { line: range.endLineNumber, col: range.endColumn },
        diagnostics: markers.length ? markers.map(toLspDiagnostic) : null,
      });
      if (!list?.length) return { actions: [], dispose() {} };
      return { actions: list.map((a) => toAction(a, model, markers, { lang, projectId: pid })), dispose() {} };
    },
    async resolveCodeAction(action: monaco.languages.CodeAction & { veeria?: { resolve: string; lang: Lang; projectId: string; path: string } }) {
      const v = action.veeria;
      if (!v) return action;
      const r = await lsp<LspCodeAction>(v.lang, 'lsp_code_action_resolve', { projectId: v.projectId, path: v.path, resolve: v.resolve });
      const model = modelAt(v.path);
      if (!r || !model) return action;
      const full = toAction(r, model, (action.diagnostics as monaco.editor.IMarkerData[]) ?? [], v);
      return { ...action, edit: full.edit, command: full.command };
    },
  }, { providedCodeActionKinds: ['quickfix', 'refactor', 'source'] });
}

let wired = false;

export function wireLsp() {
  if (wired) return;
  wired = true;
  setTsByCore(!!useStore.getState().core);

  monaco.editor.onDidCreateModel((m) => {
    if (!langOf(m)) return;
    if (openPaths().has(pathOf(m))) sync(m, true);
    m.onDidChangeContent(() => { if (synced.has(pathOf(m))) sync(m); });
    m.onWillDispose(() => { symbolCache.delete(pathOf(m)); close(pathOf(m)); });
  });

  onEvent((ev) => { if (ev.type === 'lsp.diagnostics') onDiagnostics(ev); });
  setBeforeSave(formatBeforeSave);
  monaco.editor.onDidCreateEditor(trackTrail);
  applyCmd = monaco.editor.registerCommand(APPLY_ELSEWHERE, (_a, edits: { files: LspFileEdit[] }, here: string) => void applyElsewhere(edits, here, 'Quick fix')) ? APPLY_ELSEWHERE : null;

  // A new project starts with fresh servers; models of the old one are disposed elsewhere.
  let root = useStore.getState().project?.rootPath;
  let tabs = useStore.getState().tabs;
  let groups = useStore.getState().groups;
  useStore.subscribe((s) => {
    if (s.project?.rootPath !== root) {
      root = s.project?.rootPath;
      unavailable.clear();
      setTsByCore(!!s.core);
      for (const p of [...synced.keys()]) close(p);
    }
    if (s.tabs !== tabs || s.groups !== groups) { tabs = s.tabs; groups = s.groups; queueMicrotask(syncOpen); }
  });

  for (const languageId of ['python', 'typescript', 'javascript']) {
    const lang: Lang = languageId === 'python' ? 'python' : 'typescript';
    wireEditing(languageId, lang);
    monaco.languages.registerHoverProvider(languageId, {
      async provideHover(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        await flush(model, lang, pid);
        const md = await lsp<string | null>(lang, 'lsp_hover', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
        if (!md) return null;
        const word = model.getWordAtPosition(pos);
        return {
          contents: [{ value: md }],
          range: word ? new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn) : undefined,
        };
      },
    });
    monaco.languages.registerCompletionItemProvider(languageId, {
      triggerCharacters: lang === 'python' ? ['.'] : ['.', '"', "'", '`', '/', '@', '<', '#'],
      async provideCompletionItems(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        // The server must see the text as typed so far.
        const path = pathOf(model);
        if (synced.has(path)) { clearTimeout(synced.get(path)!.timer); await lsp(lang, 'lsp_sync', { projectId: pid, path, text: model.getValue() }); }
        const list = await lsp<LspCompletionList>(lang, 'lsp_completion', { projectId: pid, path, line: pos.lineNumber, col: pos.column });
        if (!list) return null;
        const w = model.getWordUntilPosition(pos);
        const fallback = new monaco.Range(pos.lineNumber, w.startColumn, pos.lineNumber, w.endColumn);
        return { suggestions: list.items.map((c) => toItem(c, fallback, { lang, projectId: pid, path })), incomplete: list.incomplete };
      },
      async resolveCompletionItem(item: Item) {
        const v = item.veeria;
        if (!v) return item;
        const r = await lsp<LspCompletion>(v.lang, 'lsp_completion_resolve', { projectId: v.projectId, path: v.path, resolve: v.resolve });
        if (!r) return item;
        return {
          ...item,
          detail: r.detail ?? item.detail,
          documentation: r.documentation ? { value: r.documentation } : item.documentation,
          additionalTextEdits: r.additionalEdits.length ? r.additionalEdits.map(textEdit) : item.additionalTextEdits,
        };
      },
    });
    monaco.languages.registerSignatureHelpProvider(languageId, {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [')'],
      async provideSignatureHelp(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        const path = pathOf(model);
        if (synced.has(path)) { clearTimeout(synced.get(path)!.timer); await lsp(lang, 'lsp_sync', { projectId: pid, path, text: model.getValue() }); }
        const h = await lsp<LspSignatureHelp | null>(lang, 'lsp_signature_help', { projectId: pid, path, line: pos.lineNumber, col: pos.column });
        if (!h || !h.signatures.length) return null;
        return {
          value: {
            signatures: h.signatures.map((sg) => ({
              label: sg.label,
              documentation: sg.documentation ? { value: sg.documentation } : undefined,
              parameters: sg.parameters.map((p) => ({ label: p.label, documentation: p.documentation ? { value: p.documentation } : undefined })),
            })),
            activeSignature: h.activeSignature,
            activeParameter: h.activeParameter,
          },
          dispose() {},
        };
      },
    });
    monaco.languages.registerReferenceProvider(languageId, {
      async provideReferences(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        await flush(model, lang, pid);
        const locs = await lsp<LspLocation[]>(lang, 'lsp_references', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
        return (locs ?? []).filter(inProject).map((l) => ({ uri: monaco.Uri.from({ scheme: 'file', path: '/' + l.path }), range: rangeOf(l) }));
      },
    });
    monaco.languages.registerRenameProvider(languageId, {
      async provideRenameEdits(model, pos, newName) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        const path = pathOf(model);
        await flush(model, lang, pid);
        const res = await lsp<LspRenameResult>(lang, 'lsp_rename', { projectId: pid, path, line: pos.lineNumber, col: pos.column, newName });
        if (!res || !res.files.length) return { edits: [], rejectReason: 'Nothing to rename here.' };
        await applyElsewhere(res, path);
        const mine = res.files.find((f) => f.path === path)?.edits ?? [];
        return { edits: mine.map((e) => ({ resource: model.uri, textEdit: textEdit(e), versionId: undefined })) };
      },
    });
    monaco.languages.registerDefinitionProvider(languageId, {
      async provideDefinition(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        await flush(model, lang, pid);
        const locs = await lsp<LspLocation[]>(lang, 'lsp_definition', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
        return (locs ?? []).filter(inProject).map((l) => ({
          uri: monaco.Uri.from({ scheme: 'file', path: '/' + l.path }),
          range: new monaco.Range(l.start.line, l.start.col, l.end.line, l.end.col),
        }));
      },
    });
  }
}
