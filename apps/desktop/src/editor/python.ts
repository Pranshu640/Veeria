import type { LspDiagnostic, LspLocation, ServerEvent } from '@veeria/contracts';
import { monaco } from './monaco';
import { call, onEvent } from '../core/bridge';
import { log } from '../state/log';
import { useStore } from '../state/store';

/**
 * Python intelligence from the core's language server (ty, or pyright as a fallback; VEE-023 T3).
 * Open .py models are synced to the server as whole text; its diagnostics become Monaco markers,
 * so they show as squiggles and in Problems. Hover and go to definition ask the server.
 */

const OWNER = 'python';
const isPy = (m: monaco.editor.ITextModel) => m.uri.scheme === 'file' && m.uri.path.endsWith('.py');
const pathOf = (m: monaco.editor.ITextModel) => m.uri.path.replace(/^\//, '');

/** Set once the core says there is no Python server, so we stop asking and say so once. */
let unavailable = false;
const synced = new Map<string, { projectId: string; timer?: ReturnType<typeof setTimeout> }>();

function projectId() {
  const s = useStore.getState();
  return s.core && !unavailable ? s.project?.id ?? null : null;
}

async function lsp<T>(name: 'lsp_sync' | 'lsp_close' | 'lsp_hover' | 'lsp_definition', args: Record<string, unknown>): Promise<T | null> {
  try {
    return (await call(name, args as never)) as T;
  } catch (err) {
    const msg = String(err);
    if (/no Python language server/i.test(msg)) {
      unavailable = true;
      log('app', 'warn', 'Python: no language server found, so no Python hover, go to definition or diagnostics. Install ty (`uv tool install ty` or `pip install ty`) and reopen the project.');
    }
    return null;
  }
}

function sync(m: monaco.editor.ITextModel, now = false) {
  const pid = projectId();
  if (!pid || m.isDisposed()) return;
  const path = pathOf(m);
  const entry = synced.get(path) ?? { projectId: pid };
  synced.set(path, entry);
  clearTimeout(entry.timer);
  const send = () => { if (!m.isDisposed()) void lsp('lsp_sync', { projectId: pid, path, text: m.getValue() }); };
  if (now) send();
  else entry.timer = setTimeout(send, 300);
}

function close(path: string) {
  const entry = synced.get(path);
  if (!entry) return;
  clearTimeout(entry.timer);
  synced.delete(path);
  void lsp('lsp_close', { projectId: entry.projectId, path });
}

const SEVERITY: Record<LspDiagnostic['severity'], monaco.MarkerSeverity> = {
  error: monaco.MarkerSeverity.Error,
  warning: monaco.MarkerSeverity.Warning,
  info: monaco.MarkerSeverity.Info,
};

function onDiagnostics(ev: Extract<ServerEvent, { type: 'lsp.diagnostics' }>) {
  if (ev.projectId !== useStore.getState().project?.id) return;
  const model = monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + ev.path }));
  if (!model) return;
  monaco.editor.setModelMarkers(model, OWNER, ev.diagnostics.map((d) => ({
    severity: SEVERITY[d.severity] ?? monaco.MarkerSeverity.Info,
    message: d.message,
    code: d.code,
    source: d.source ?? 'python',
    startLineNumber: d.start.line,
    startColumn: d.start.col,
    endLineNumber: d.end.line,
    endColumn: Math.max(d.end.col, d.end.line === d.start.line ? d.start.col + 1 : d.end.col),
  })));
}

let wired = false;

export function wirePython() {
  if (wired) return;
  wired = true;

  monaco.editor.onDidCreateModel((m) => {
    if (!isPy(m)) return;
    sync(m, true);
    m.onDidChangeContent(() => sync(m));
    m.onWillDispose(() => close(pathOf(m)));
  });

  onEvent((ev) => { if (ev.type === 'lsp.diagnostics') onDiagnostics(ev); });

  // A new project starts with a fresh server; models of the old one are disposed elsewhere.
  let root = useStore.getState().project?.rootPath;
  useStore.subscribe((s) => {
    if (s.project?.rootPath === root) return;
    root = s.project?.rootPath;
    unavailable = false;
    for (const p of [...synced.keys()]) close(p);
    for (const m of monaco.editor.getModels()) if (isPy(m)) sync(m, true);
  });

  monaco.languages.registerHoverProvider('python', {
    async provideHover(model, pos) {
      const pid = projectId();
      if (!pid || !isPy(model)) return null;
      const md = await lsp<string | null>('lsp_hover', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
      if (!md) return null;
      const word = model.getWordAtPosition(pos);
      return {
        contents: [{ value: md }],
        range: word ? new monaco.Range(pos.lineNumber, word.startColumn, pos.lineNumber, word.endColumn) : undefined,
      };
    },
  });

  monaco.languages.registerDefinitionProvider('python', {
    async provideDefinition(model, pos) {
      const pid = projectId();
      if (!pid || !isPy(model)) return null;
      const locs = await lsp<LspLocation[]>('lsp_definition', { projectId: pid, path: pathOf(model), line: pos.lineNumber, col: pos.column });
      // Only files in the project open in a tab; stdlib and site-packages paths are absolute.
      return (locs ?? []).filter((l) => !l.path.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(l.path)).map((l) => ({
        uri: monaco.Uri.from({ scheme: 'file', path: '/' + l.path }),
        range: new monaco.Range(l.start.line, l.start.col, l.end.line, l.end.col),
      }));
    },
  });
}
