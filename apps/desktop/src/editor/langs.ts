import { create } from 'zustand';
import { monaco, modelFor } from './monaco';
import { useStore, projectId } from '../state/store';
import { call } from '../core/bridge';

/**
 * TypeScript and JavaScript intelligence from Monaco's own TS worker: every source file of the
 * project is loaded as a model, tsconfig's options are applied, and the markers feed Problems.
 */

const ts = monaco.typescript;
const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const MAX_FILES = 2000;
const MAX_BYTES = 512 * 1024;

// Without node_modules in the worker, these only say a package's types are missing.
const IGNORE = [2307, 2792, 7016, 2875, 2580, 2584, 2503];

for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
  d.setDiagnosticsOptions({ noSemanticValidation: false, noSyntaxValidation: false, noSuggestionDiagnostics: true, diagnosticCodesToIgnore: IGNORE });
  d.setEagerModelSync(true);
}
ts.javascriptDefaults.setCompilerOptions({ ...ts.javascriptDefaults.getCompilerOptions(), checkJs: false, allowJs: true });

/** A JSON-with-comments reader good enough for tsconfig. */
function parseJsonc(text: string): unknown {
  const noComments = text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_m, s) => s ?? '');
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, '$1'));
}

const ENUMS: Record<string, Record<string, number>> = {
  target: { es3: 0, es5: 1, es2015: 2, es6: 2, es2016: 3, es2017: 4, es2018: 5, es2019: 6, es2020: 7, es2021: 8, es2022: 9, es2023: 10, esnext: 99 },
  module: { none: 0, commonjs: 1, amd: 2, umd: 3, system: 4, es2015: 5, es6: 5, es2020: 6, es2022: 7, esnext: 99, node16: 100, nodenext: 199, preserve: 200 },
  jsx: { preserve: 1, react: 2, 'react-native': 3, 'react-jsx': 4, 'react-jsxdev': 5 },
  moduleResolution: { classic: 1, node: 2, node10: 2, node16: 3, nodenext: 99, bundler: 100 },
};

/** tsconfig compilerOptions, translated to what the worker takes. */
export function compilerOptionsFrom(raw: Record<string, unknown>): monaco.typescript.CompilerOptions {
  const out: Record<string, unknown> = {};
  const keep = ['strict', 'noImplicitAny', 'strictNullChecks', 'esModuleInterop', 'allowSyntheticDefaultImports', 'baseUrl', 'paths', 'experimentalDecorators', 'noUnusedLocals', 'noUnusedParameters', 'allowJs', 'checkJs', 'resolveJsonModule', 'jsxImportSource', 'useDefineForClassFields', 'noImplicitReturns', 'exactOptionalPropertyTypes'];
  for (const k of keep) if (k in raw) out[k] = raw[k];
  for (const [k, table] of Object.entries(ENUMS)) {
    const v = raw[k];
    if (typeof v === 'string' && table[v.toLowerCase()] != null) out[k] = table[v.toLowerCase()];
  }
  // Paths in the worker are rooted at "/".
  if (typeof out.baseUrl === 'string') out.baseUrl = '/' + String(out.baseUrl).replace(/^\.?\/?/, '');
  else if (out.paths) out.baseUrl = '/';
  return out as monaco.typescript.CompilerOptions;
}

const BASE: monaco.typescript.CompilerOptions = {
  target: ts.ScriptTarget.ES2020,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.NodeJs,
  jsx: ts.JsxEmit.ReactJSX,
  allowNonTsExtensions: true,
  allowJs: true,
  esModuleInterop: true,
  skipLibCheck: true,
};

async function readText(path: string): Promise<string | null> {
  const st = useStore.getState();
  if (st.files[path] != null) return st.files[path];
  if (!st.core) return null;
  try {
    const t = await call('fs_read', { projectId: projectId(), path });
    return typeof t === 'string' && t.length <= MAX_BYTES ? t : null;
  } catch {
    return null;
  }
}

export const useLangs = create<{ loaded: number; loading: boolean }>(() => ({ loaded: 0, loading: false }));

let loadedFor: string | null = null;

/** Loads tsconfig and every TS/JS file of the open project into the worker. */
export async function loadProjectIntoWorker() {
  const st = useStore.getState();
  const root = st.project?.rootPath ?? null;
  if (!root || loadedFor === root) return;
  loadedFor = root;
  useLangs.setState({ loading: true, loaded: 0 });

  // Models of the previous project would otherwise still be type-checked.
  for (const m of monaco.editor.getModels()) if (m.uri.scheme === 'file') m.dispose();

  let opts = BASE;
  const cfg = st.tree.find((p) => p === 'tsconfig.json') ?? st.tree.find((p) => /(^|\/)tsconfig\.json$/.test(p));
  const cfgText = cfg ? await readText(cfg) : null;
  if (cfgText) {
    try {
      const raw = (parseJsonc(cfgText) as { compilerOptions?: Record<string, unknown> }).compilerOptions ?? {};
      opts = { ...BASE, ...compilerOptionsFrom(raw) };
    } catch { /* a broken tsconfig keeps the defaults */ }
  }
  ts.typescriptDefaults.setCompilerOptions(opts);
  ts.javascriptDefaults.setCompilerOptions({ ...opts, checkJs: !!opts.checkJs });

  const files = st.tree.filter((p) => SOURCE.test(p) && !p.includes('node_modules/') && !p.endsWith('.d.ts.map')).slice(0, MAX_FILES);
  let i = 0;
  let n = 0;
  const worker = async () => {
    while (i < files.length) {
      const p = files[i++];
      if (useStore.getState().project?.rootPath !== root) return;
      const text = await readText(p);
      if (text != null && !monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + p }))) modelFor(p, text);
      useLangs.setState({ loaded: ++n });
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  useLangs.setState({ loading: false });
}

/* ---------- Problems ---------- */

export interface Problem {
  path: string;
  line: number;
  col: number;
  severity: 'error' | 'warning' | 'info';
  message: string;
  code?: string;
  source: string;
}

export const useProblems = create<{ items: Problem[] }>(() => ({ items: [] }));

// Expose diagnostics for browser demo smoke tests.
if (!('__TAURI_INTERNALS__' in window)) {
  (window as unknown as { __problems: typeof useProblems }).__problems = useProblems;
}


function collect() {
  const items: Problem[] = [];
  for (const m of monaco.editor.getModelMarkers({})) {
    if (m.resource.scheme !== 'file') continue;
    if (m.severity < monaco.MarkerSeverity.Info) continue;
    items.push({
      path: m.resource.path.replace(/^\//, ''),
      line: m.startLineNumber,
      col: m.startColumn,
      severity: m.severity === monaco.MarkerSeverity.Error ? 'error' : m.severity === monaco.MarkerSeverity.Warning ? 'warning' : 'info',
      message: m.message,
      code: typeof m.code === 'string' ? m.code : m.code?.value,
      source: m.source ?? m.owner,
    });
  }
  items.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.col - b.col);
  useProblems.setState({ items });
}

let markerTimer: ReturnType<typeof setTimeout> | undefined;
monaco.editor.onDidChangeMarkers(() => {
  clearTimeout(markerTimer);
  markerTimer = setTimeout(collect, 150);
});

/* ---------- Wiring ---------- */

/** Go to definition into another file opens it in a veeria tab. */
monaco.editor.registerEditorOpener({
  openCodeEditor(_source, resource, sel) {
    if (resource.scheme !== 'file') return false;
    const path = resource.path.replace(/^\//, '');
    const line = sel && 'startLineNumber' in sel ? sel.startLineNumber : sel && 'lineNumber' in sel ? sel.lineNumber : undefined;
    useStore.getState().open(path, line);
    return true;
  },
});

/** Disposes a file's model once no editor shows it. The tab of a deleted file closes on the
 *  next render, so a model still on screen is tried again shortly after. */
function dropModel(path: string, tries = 20) {
  const m = monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + path }));
  if (!m || m.isDisposed()) return;
  if (useStore.getState().tree.includes(path)) return; // it came back
  if (!m.isAttachedToEditor()) { m.dispose(); return; }
  if (tries > 0) setTimeout(() => dropModel(path, tries - 1), 50);
}

export function wireLangs() {
  let prev = useStore.getState();
  const kick = () => { if (useStore.getState().project && useStore.getState().tree.length) void loadProjectIntoWorker(); };
  useStore.subscribe((s) => {
    if (s.project?.rootPath !== prev.project?.rootPath) loadedFor = null;
    if (s.tree !== prev.tree && s.tree.length) {
      if (loadedFor !== s.project?.rootPath) kick();
      else {
        // Files that showed up later (created in the explorer or a terminal) join the worker.
        const fresh = s.tree.filter((p) => SOURCE.test(p) && !prev.tree.includes(p));
        for (const p of fresh) void readText(p).then((t) => { if (t != null) modelFor(p, t); });
      }
      // Files that left the tree (deleted or renamed away) leave the worker too, so their old text
      // is no longer type-checked and a new file at the same path starts from what is on disk.
      if (loadedFor === s.project?.rootPath && s.project?.rootPath === prev.project?.rootPath) {
        const now = new Set(s.tree);
        for (const p of prev.tree) if (!now.has(p)) dropModel(p);
      }
    }
    // Text from disk or the core keeps closed files' models current; the bound editor writes its own.
    if (s.files !== prev.files) {
      for (const [p, t] of Object.entries(s.files)) {
        if (t === prev.files[p] || !SOURCE.test(p)) continue;
        const m = monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + p }));
        if (m && m.getValue() !== t && !m.isAttachedToEditor()) m.setValue(t);
      }
    }
    prev = s;
  });
  kick();
}
