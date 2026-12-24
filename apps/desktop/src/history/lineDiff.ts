export type DiffLine = { kind: ' ' | '+' | '-'; text: string };

/** Past this many changed lines the two texts have little in common, and comparing them gets slow. */
const MAX_EDITS = 4000;

/** Line-by-line diff from `a` to `b` (Myers), removed lines before added ones; null when they differ too much to compare. */
export function lineOps(a: string | undefined, b: string | undefined): DiffLine[] | null {
  const x = a ? a.split('\n') : [];
  const y = b ? b.split('\n') : [];
  // One side empty needs no comparing, however long the other is.
  if (!x.length || !y.length) return [...x.map((text): DiffLine => ({ kind: '-', text })), ...y.map((text): DiffLine => ({ kind: '+', text }))];
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const same = (text: string): DiffLine => ({ kind: ' ', text });
  const mid = middle(x.slice(head, x.length - tail), y.slice(head, y.length - tail));
  return mid && [...x.slice(0, head).map(same), ...mid, ...x.slice(x.length - tail).map(same)];
}

function middle(x: string[], y: string[]): DiffLine[] | null {
  const n = x.length, m = y.length;
  if (!n || !m) return [...x.map((text): DiffLine => ({ kind: '-', text })), ...y.map((text): DiffLine => ({ kind: '+', text }))];
  const max = Math.min(n + m, MAX_EDITS);
  // v[k + off]: how far down `x` the best path on diagonal k has come. One copy per edit count, to walk back.
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let i = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      while (i < n && i - k < m && x[i] === y[i - k]) i++;
      v[off + k] = i;
      if (i >= n && i - k >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;
  const back: DiffLine[] = [];
  let i = n, j = m;
  for (let d = found; d > 0; d--) {
    // trace[d] starts at diagonal -d-1.
    const at = (k: number) => trace[d][k + d + 1];
    const k = i - j;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pi = at(down ? k + 1 : k - 1);
    const pj = pi - (down ? k + 1 : k - 1);
    while (i > pi && j > pj && x[i - 1] === y[j - 1] && !(down ? i === pi && j === pj + 1 : i === pi + 1 && j === pj)) { back.push({ kind: ' ', text: x[--i] }); j--; }
    if (down) back.push({ kind: '+', text: y[--j] });
    else back.push({ kind: '-', text: x[--i] });
  }
  while (i > 0) back.push({ kind: ' ', text: x[--i] });
  return grouped(back.reverse());
}

/** Within a run of changes, everything removed comes before everything added. */
function grouped(ops: DiffLine[]): DiffLine[] {
  const out: DiffLine[] = [];
  let plus: DiffLine[] = [];
  for (const o of ops) {
    if (o.kind === '+') { plus.push(o); continue; }
    if (o.kind === ' ') { out.push(...plus); plus = []; }
    out.push(o);
  }
  return [...out, ...plus];
}

/** Lines added and removed going from `a` to `b`; texts too different to compare fall back to a set count. */
export function lineDiff(a: string | undefined, b: string | undefined): { added: number; removed: number } {
  const ops = lineOps(a, b);
  if (ops) return { added: ops.filter((o) => o.kind === '+').length, removed: ops.filter((o) => o.kind === '-').length };
  const x = a!.split('\n'), y = b!.split('\n');
  const xs = new Set(x), ys = new Set(y);
  return { added: y.filter((l) => !xs.has(l)).length, removed: x.filter((l) => !ys.has(l)).length };
}
