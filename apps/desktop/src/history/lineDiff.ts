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
