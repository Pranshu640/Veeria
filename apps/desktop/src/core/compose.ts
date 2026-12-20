import type { Hunk } from '@veeria/contracts';

export interface HunkSpan {
  hunkId: string;
  /** 1-based first display line of the hunk's text. */
  start: number;
  /** Number of display lines the hunk occupies (0 for a pure delete). */
  count: number;
  /** Old lines shown struck through above the span (empty when rejected or a pure insert). */
  removed: string[];
}

/**
 * Builds the text shown while a step is reviewed: the file before the step with each hunk applied
 * the way it stands now (proposal, the person's edit, or the old text when rejected).
 * The same function produces the file written to disk once the step is applied.
 */
export function compose(before: string, hunks: Hunk[]): { text: string; spans: HunkSpan[] } {
  const old = before.split('\n');
  const sorted = [...hunks].sort((a, b) => a.range.start - b.range.start);
  const out: string[] = [];
  const spans: HunkSpan[] = [];
  let cursor = 1;
  for (const h of sorted) {
    while (cursor < h.range.start && cursor <= old.length) out.push(old[cursor - 1]), cursor++;
    const oldLines = h.range.end >= h.range.start ? old.slice(h.range.start - 1, h.range.end) : [];
    let shown: string[];
    let removed: string[];
    if (h.decision === 'rejected') {
      shown = oldLines;
      removed = [];
    } else {
      const text = h.decision === 'edited' && h.userText != null ? h.userText : h.newText;
      // The empty text is no lines (a deletion), as in the engine's apply.
      shown = text === '' ? [] : text.split('\n');
      removed = oldLines;
    }
    spans.push({ hunkId: h.id, start: out.length + 1, count: shown.length, removed });
    out.push(...shown);
    cursor = Math.max(cursor, h.range.end + 1);
  }
  while (cursor <= old.length) out.push(old[cursor - 1]), cursor++;
  return { text: out.join('\n'), spans };
}
