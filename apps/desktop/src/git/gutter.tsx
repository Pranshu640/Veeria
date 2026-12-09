import { useEffect } from 'react';
import { monaco } from '../editor/monaco';
import { git, useGit } from './git';

type Editor = monaco.editor.IStandaloneCodeEditor;
export type LineChange = { kind: 'added' | 'modified' | 'deleted'; start: number; end: number };

/** Line diff between HEAD and the buffer: common prefix and suffix, then LCS on the middle (capped). */
export function lineChanges(before: string, after: string): LineChange[] {
  const a = before.split('\n');
  const b = after.split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const A = a.slice(pre, a.length - suf);
  const B = b.slice(pre, b.length - suf);
  if (!A.length && !B.length) return [];
  if (!A.length) return [{ kind: 'added', start: pre + 1, end: pre + B.length }];
  if (!B.length) return [{ kind: 'deleted', start: Math.max(1, pre), end: Math.max(1, pre) }];
  if (A.length * B.length > 4_000_000) return [{ kind: 'modified', start: pre + 1, end: pre + B.length }];
  // LCS table, then walk it to mark kept lines of B.
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const out: LineChange[] = [];
  let i = 0, j = 0;
  let delRun = 0, addStart = -1;
  const flush = () => {
    if (addStart >= 0) out.push({ kind: delRun ? 'modified' : 'added', start: pre + addStart + 1, end: pre + j });
    else if (delRun) out.push({ kind: 'deleted', start: Math.max(1, pre + j), end: Math.max(1, pre + j) });
    delRun = 0; addStart = -1;
  };
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { flush(); i++; j++; }
    else if (j < m && (i >= n || dp[i][j + 1] >= dp[i + 1][j])) { if (addStart < 0) addStart = j; j++; }
    else { delRun++; i++; }
  }
  flush();
  return out;
}

/** Coloured bars in the gutter for lines changed since the last commit. */
export function useGitGutter(editor: Editor | null, path: string, enabled: boolean) {
  const statusKey = useGit((s) => (s.status ? `${s.log[0]?.hash ?? ''}|${s.status.files.find((f) => f.path === path)?.index ?? ''}` : null));
  useEffect(() => {
    if (!editor || !enabled || statusKey == null) return;
    let head: string | null = null;
    let live = true;
    const deco = editor.createDecorationsCollection();
    let t: ReturnType<typeof setTimeout> | null = null;
    const paint = () => {
      const m = editor.getModel();
      if (!m || head == null) return;
      const changes = lineChanges(head, m.getValue());
      deco.set(changes.map((c) => ({
        range: new monaco.Range(c.start, 1, c.end, 1),
        options: { isWholeLine: true, linesDecorationsClassName: `vx-gut vx-gut-${c.kind}`, overviewRuler: { color: c.kind === 'added' ? '#2F8A4E' : c.kind === 'deleted' ? '#C8432F' : '#D9A520', position: monaco.editor.OverviewRulerLane.Left } },
      })));
    };
    void git.headText(path).then((h) => {
      if (!live) return;
      // A file git does not know yet has no HEAD; mark nothing rather than every line.
      head = h;
      if (h === '' ) return;
      paint();
    }).catch(() => {});
    const sub = editor.onDidChangeModelContent(() => { if (t) clearTimeout(t); t = setTimeout(paint, 250); });
    return () => { live = false; sub.dispose(); deco.clear(); if (t) clearTimeout(t); };
  }, [editor, path, enabled, statusKey]);
}
