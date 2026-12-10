import type { LspDiagnostic, LspLocation, ServerEvent } from '@veeria/contracts';
import { monaco } from './monaco';
import { call, onEvent } from '../core/bridge';
import { log } from '../state/log';
import { useStore } from '../state/store';

/**
 * Language intelligence from the core's language servers (VEE-023): Python (ty, or pyright) and,
 * since VEE-041, JavaScript and TypeScript (TypeScript 7's native `tsc --lsp`, project-wide, with
 * tsconfig and node_modules types). Open models are synced to the server as whole text; its
 * diagnostics become Monaco markers, so they show as squiggles and in Problems. Hover and go to
 * definition ask the server.
 *
 * For JS/TS the core takes over from Monaco's in-browser TS worker: the worker's diagnostics,
 * hover and definitions are switched off so nothing shows twice, and switched back on when the
 * core has no TypeScript server (or in the browser demo). The worker keeps completion, signature
 * help, references and rename until the core offers those (VEE-044).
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
  const mode = on ? { ...WORKER_ALL, diagnostics: false, hovers: false, definitions: false } : WORKER_ALL;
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

async function lsp<T>(lang: Lang, name: 'lsp_sync' | 'lsp_close' | 'lsp_hover' | 'lsp_definition', args: Record<string, unknown>): Promise<T | null> {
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

let wired = false;

export function wireLsp() {
  if (wired) return;
  wired = true;
  setTsByCore(!!useStore.getState().core);

  monaco.editor.onDidCreateModel((m) => {
    if (!langOf(m)) return;
    if (openPaths().has(pathOf(m))) sync(m, true);
    m.onDidChangeContent(() => { if (synced.has(pathOf(m))) sync(m); });
    m.onWillDispose(() => close(pathOf(m)));
  });

  onEvent((ev) => { if (ev.type === 'lsp.diagnostics') onDiagnostics(ev); });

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
    monaco.languages.registerHoverProvider(languageId, {
      async provideHover(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        const md = await lsp<string | null>(lang, 'lsp_hover', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
        if (!md) return null;
        const word = model.getWordAtPosition(pos);
        return {
          contents: [{ value: md }],
          range: word ? new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn) : undefined,
        };
      },
    });
    monaco.languages.registerDefinitionProvider(languageId, {
      async provideDefinition(model, pos) {
        const pid = projectId(lang);
        if (!pid || langOf(model) !== lang) return null;
        const locs = await lsp<LspLocation[]>(lang, 'lsp_definition', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
        return (locs ?? []).filter(inProject).map((l) => ({
          uri: monaco.Uri.from({ scheme: 'file', path: '/' + l.path }),
          range: new monaco.Range(l.start.line, l.start.col, l.end.line, l.end.col),
        }));
      },
    });
  }
}
