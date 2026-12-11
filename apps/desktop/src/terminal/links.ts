import type { ILink, ILinkProvider, Terminal } from '@xterm/xterm';
import { useStore } from '../state/store';

/**
 * File paths in terminal output become links: tsc's `src/a.ts(12,5)`, eslint's and node's
 * `src/a.ts:12:5`, Python's `File "app/main.py", line 12`, or a bare `src/a.ts`. Only paths
 * that are files of the open project are linked, so ordinary words never are. ⌘/Ctrl-click
 * opens the file at that line, as in other editors.
 */

const PATH = String.raw`(?:[A-Za-z]:)?[\w.@~+-]*(?:[\\/][\w.@~+-]+)*\.[A-Za-z0-9]{1,8}`;
const PATTERNS: RegExp[] = [
  // File "app/main.py", line 12
  new RegExp(String.raw`File "(${PATH})", line (\d+)`, 'g'),
  // src/a.ts(12,5)
  new RegExp(String.raw`(${PATH})\((\d+),(\d+)\)`, 'g'),
  // src/a.ts:12:5, src/a.ts:12, src/a.ts
  new RegExp(String.raw`(${PATH})(?::(\d+)(?::(\d+))?)?`, 'g'),
];

/** A path as the project knows it (relative, forward slashes), or null if it isn't a project file. */
export function projectPath(raw: string, root: string | undefined, tree: Set<string>): string | null {
  let p = raw.replace(/\\/g, '/');
  const r = root?.replace(/\\/g, '/').replace(/\/+$/, '');
  if (r && p.startsWith(r + '/')) p = p.slice(r.length + 1);
  p = p.replace(/^\.\//, '');
  if (tree.has(p)) return p;
  // Output from a sub-folder (`cd web && npm test`) names paths relative to it.
  if (!p.startsWith('/') && !p.includes('..')) {
    const hits = [...tree].filter((t) => t.endsWith('/' + p));
    if (hits.length === 1) return hits[0];
  }
  return null;
}

export type FoundLink = { start: number; end: number; path: string; line?: number; col?: number };

/** Finds file links in one line of text; `start`/`end` are 0-based string offsets. */
export function findLinks(text: string, root: string | undefined, tree: Set<string>): FoundLink[] {
  const out: FoundLink[] = [];
  const taken = (a: number, b: number) => out.some((l) => a < l.end && b > l.start);
  for (const re of PATTERNS) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      if (!m[0]) { re.lastIndex++; continue; }
      const start = m.index;
      const end = start + m[0].length;
      if (taken(start, end)) continue;
      const path = projectPath(m[1], root, tree);
      if (!path) continue;
      out.push({ start, end, path, line: m[2] ? Number(m[2]) : undefined, col: m[3] ? Number(m[3]) : undefined });
    }
  }
  return out;
}

let treeRef: string[] | null = null;
let treeSet = new Set<string>();
function projectFiles() {
  const t = useStore.getState().tree;
  if (t !== treeRef) { treeRef = t; treeSet = new Set(t); }
  return treeSet;
}

export function fileLinkProvider(term: Terminal): ILinkProvider {
  return {
    provideLinks(y, callback) {
      const line = term.buffer.active.getLine(y - 1);
      if (!line) return callback(undefined);
      const text = line.translateToString(true);
      const found = findLinks(text, useStore.getState().project?.rootPath, projectFiles());
      if (!found.length) return callback(undefined);
      const mac = navigator.platform.toLowerCase().includes('mac');
      callback(found.map((f): ILink => ({
        range: { start: { x: f.start + 1, y }, end: { x: f.end, y } },
        text: text.slice(f.start, f.end),
        decorations: { pointerCursor: true, underline: true },
        activate(e) {
          if (!(mac ? e.metaKey : e.ctrlKey)) return;
          const s = useStore.getState();
          if (f.line) s.showRange(f.path, f.line, f.line);
          else s.open(f.path);
        },
        hover(e) {
          const el = e.target as HTMLElement | null;
          if (el) el.title = `${mac ? '⌘' : 'Ctrl'}-click to open ${f.path}${f.line ? ` at line ${f.line}` : ''}`;
        },
      })));
    },
  };
}
