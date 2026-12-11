import type { ModuleGraph } from '@veeria/contracts';
import { monaco } from '../editor/monaco';
import { useStore } from '../state/store';

/**
 * The browser demo's stand-in for the core's module_graph (VEE-028 T2): files linked by their
 * import statements, in the core's shape. The real app builds it from the call graph.
 */

const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/;
const EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '/index.ts', '/index.tsx', '/index.js', '/__init__.py'];
const MAX = 400;

function textOf(path: string): string | null {
  const m = monaco.editor.getModel(monaco.Uri.from({ scheme: 'file', path: '/' + path }));
  return m?.getValue() ?? useStore.getState().files[path] ?? null;
}

function join(dir: string, rel: string) {
  const out = dir ? dir.split('/') : [];
  for (const part of rel.split('/')) {
    if (part === '.' || part === '') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function specifiers(path: string, text: string): string[] {
  const out: string[] = [];
  if (path.endsWith('.py')) {
    // from .models import x / from ..a.b import c / import pkg.mod
    for (const m of text.matchAll(/^\s*from\s+(\.+)([\w.]*)\s+import/gm)) {
      const ups = m[1].length - 1;
      out.push(`${'../'.repeat(ups) || './'}${m[2].replace(/\./g, '/')}`);
    }
    for (const m of text.matchAll(/^\s*(?:from|import)\s+([A-Za-z_][\w.]*)/gm)) out.push('py:' + m[1].replace(/\./g, '/'));
    return out;
  }
  for (const m of text.matchAll(/(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+['"]([^'"]+)['"]/gm)) {
    out.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  }
  return out;
}

export function demoModuleGraph(scoreOf: (file: string) => number, folder: string | null): ModuleGraph {
  const tree = useStore.getState().tree;
  const set = new Set(tree);
  const all = tree.filter((p) => CODE.test(p) && !p.includes('node_modules/') && !p.endsWith('.d.ts') && (!folder || p.startsWith(folder + '/')));
  const files = all.slice(0, MAX);
  const inGraph = new Set(files);
  const edges: ModuleGraph['edges'] = [];
  const symbols: Record<string, number> = {};
  const seen = new Set<string>();
  for (const f of files) {
    const text = textOf(f);
    if (!text) continue;
    symbols[f] = [...text.matchAll(/^\s*(?:export\s+)?(?:async\s+)?(?:function|def|class)\s+\w+|^\s*(?:export\s+)?const\s+\w+\s*=\s*(?:async\s*)?\(/gm)].length;
    const dir = f.split('/').slice(0, -1).join('/');
    for (const spec of specifiers(f, text)) {
      let base: string | null = null;
      if (spec.startsWith('.')) base = join(dir, spec);
      else if (spec.startsWith('py:')) base = spec.slice(3);
      else if (spec.startsWith('@/') || spec.startsWith('~/')) base = join('src', spec.slice(2));
      if (base == null) continue;
      const hit = EXTS.map((e) => base + e).find((c) => set.has(c) && inGraph.has(c));
      if (!hit || hit === f) continue;
      const k = `${f}>${hit}`;
      if (seen.has(k)) continue;
      seen.add(k);
      edges.push({ from: f, to: hit, calls: 1, certain: true });
    }
  }
  const modules = files.map((id) => ({
    id, name: id.split('/').pop()!, folder: id.split('/').slice(0, -1).join('/'),
    language: id.endsWith('.py') ? 'python' : /\.(ts|tsx|mts|cts)$/.test(id) ? 'typescript' : 'javascript',
    symbols: symbols[id] ?? 0, score: scoreOf(id),
  }));
  return { modules, edges, truncated: all.length > files.length };
}
