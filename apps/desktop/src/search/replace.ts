/** Escapes `$` so String.replace writes the replacement text exactly as typed. */
export function literalReplacement(repl: string): string {
  return repl.replace(/\$/g, '$$$$');
}

/** The replacement String.replace needs for the current search mode: literal text when regex is off, group codes when it is on. */
export function replacementFor(repl: string, regex: boolean): string {
  return regex ? repl : literalReplacement(repl);
}

/** Replaces the one match that starts at `at`, with the rest of the string around it as context
 *  ($1, lookarounds, ^ and \b work as in a full replace). `out` is what the match became. */
export function replaceAt(s: string, re: RegExp, at: number, repl: string): { text: string; out: string } | null {
  const y = new RegExp(re.source, re.flags.replace(/[gy]/g, '') + 'y');
  y.lastIndex = at;
  const m = y.exec(s);
  if (!m) return null;
  y.lastIndex = at;
  const text = s.replace(y, repl);
  const tail = s.length - (at + m[0].length);
  return { text, out: text.slice(at, text.length - tail) };
}

/** A part of the search result preview. A matched part carries the replacement text when one is given. */
export type HighlightPart = { text: string; matched: boolean; replaced?: string };

/** The raw text of a search result preview around the match: no tab expansion and no trailing-space trim. */
export function previewText(text: string, col: number): string {
  const start = Math.max(0, col - 1 - 10);
  return (start > 0 ? '…' : '') + text.slice(start, start + 240);
}

/** Splits the raw preview text into plain and matched parts, matching against the text exactly as written. */
export function highlightParts(text: string, col: number, re: RegExp | null, repl: string | null = null): HighlightPart[] {
  const shown = previewText(text, col);
  if (!re) return [{ text: shown, matched: false }];
  const parts: HighlightPart[] = [];
  let last = 0;
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  let guard = 0;
  while ((m = re.exec(shown)) && guard++ < 50) {
    if (m[0] === '') { re.lastIndex++; continue; }
    parts.push({ text: shown.slice(last, m.index), matched: false });
    parts.push({
      text: m[0],
      matched: true,
      replaced: repl == null ? undefined : replaceAt(shown, re, m.index, repl)?.out ?? m[0],
    });
    last = m.index + m[0].length;
  }
  parts.push({ text: shown.slice(last), matched: false });
  return parts;
}
