/** Lines added and removed going from `a` to `b` (LCS on lines; large files fall back to a set count). */
export function lineDiff(a: string | undefined, b: string | undefined): { added: number; removed: number } {
  const x = a ? a.split('\n') : [];
  const y = b ? b.split('\n') : [];
  if (x.length * y.length > 4_000_000) {
    const ys = new Set(y);
    const xs = new Set(x);
    return { added: y.filter((l) => !xs.has(l)).length, removed: x.filter((l) => !ys.has(l)).length };
  }
  // One row of the LCS table at a time.
  let prev = new Array<number>(y.length + 1).fill(0);
  for (let i = 1; i <= x.length; i++) {
    const cur = new Array<number>(y.length + 1).fill(0);
    for (let j = 1; j <= y.length; j++) cur[j] = x[i - 1] === y[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  const common = prev[y.length];
  return { added: y.length - common, removed: x.length - common };
}

export type DiffLine = { kind: ' ' | '+' | '-'; text: string };

/** Line-by-line diff from `a` to `b` for showing; null when the files are too large to compare here. */
export function lineOps(a: string | undefined, b: string | undefined): DiffLine[] | null {
  const x = a ? a.split('\n') : [];
  const y = b ? b.split('\n') : [];
  if (x.length * y.length > 1_000_000 || x.length + y.length > 20_000) return null;
  // Full LCS table, walked from the start.
  const w = y.length + 1;
  const t = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--)
    for (let j = y.length - 1; j >= 0; j--)
      t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
  const out: DiffLine[] = [];
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ kind: ' ', text: x[i] }); i++; j++; }
    else if (j < y.length && (i >= x.length || t[i * w + j + 1] >= t[(i + 1) * w + j])) out.push({ kind: '+', text: y[j++] });
    else out.push({ kind: '-', text: x[i++] });
  }
  return out;
}
