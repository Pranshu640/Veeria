/** Symbols by pattern, until the core's call-graph symbol query (VEE-019 T3) is wired. */
export type Sym = { name: string; kind: 'function' | 'class' | 'method' | 'const' | 'type' | 'component' | 'route'; line: number; path: string };

const TS: [RegExp, Sym['kind']][] = [
  [/^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/, 'function'],
  [/^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, 'class'],
  [/^\s*(?:export\s+)?(?:interface|type|enum)\s+([A-Za-z_$][\w$]*)/, 'type'],
  [/^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::[^=]+)?=>/, 'function'],
  [/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=/, 'const'],
  [/^\s+(?:public\s+|private\s+|protected\s+|static\s+|async\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{]+)?\{\s*$/, 'method'],
  [/^\s*\w+\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)/, 'route'],
];
const PY: [RegExp, Sym['kind']][] = [
  [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, 'function'],
  [/^\s*class\s+([A-Za-z_]\w*)/, 'class'],
  [/^([A-Z][A-Z0-9_]+)\s*=/, 'const'],
];
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'function', 'return', 'constructor']);

export function symbolsOf(path: string, text: string): Sym[] {
  const rules = /\.py$/.test(path) ? PY : /\.(m?[jt]sx?|cjs|mts|cts)$/.test(path) ? TS : null;
  if (!rules) return [];
  const out: Sym[] = [];
  text.split('\n').forEach((l, i) => {
    for (const [re, kind] of rules) {
      const m = re.exec(l);
      if (!m) continue;
      if (kind === 'route') { out.push({ name: `${m[1].toUpperCase()} ${m[2]}`, kind, line: i + 1, path }); break; }
      const name = m[1];
      if (KEYWORDS.has(name)) break;
      out.push({ name, kind: kind === 'function' && /^[A-Z]/.test(name) && /\.(jsx|tsx)$/.test(path) ? 'component' : kind, line: i + 1, path });
      break;
    }
  });
  return out;
}
