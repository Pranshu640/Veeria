import type { CoachHint } from '@veeria/contracts';

/** Coach mode, one part at a time: helpers shared by the editor and the chat card. */

export const COACH_TODO = 'TODO(veeria)';

/** Line comment for a file, by extension (same table as the core). */
export function commentStyle(file: string): [string, string] {
  const ext = (file.split('.').pop() ?? '').toLowerCase();
  if (['py', 'rb', 'sh', 'bash', 'zsh', 'yml', 'yaml', 'toml', 'r', 'pl', 'ex', 'exs'].includes(ext)) return ['#', ''];
  if (['html', 'htm', 'xml', 'svg', 'md', 'vue', 'svelte'].includes(ext)) return ['<!--', ' -->'];
  if (ext === 'css') return ['/*', ' */'];
  if (['sql', 'lua', 'hs'].includes(ext)) return ['--', ''];
  return ['//', ''];
}

/** A line that is nothing but one of veeria's guide comments (code that mentions the marker is not). */
export function isCoachTodo(line: string) {
  return /^\s*(\/\/|#|<!--|\/\*|--)\s*TODO\(veeria\)/.test(line);
}

/** The guide comment for a part, kept short: the why and the help live in the chat. */
export function todoText(file: string, h: CoachHint, indent: string) {
  const [open, close] = commentStyle(file);
  return `${indent}${open} ${COACH_TODO}: ${h.text.trim().replace(/\.+$/, '')}.${close}`;
}

/**
 * Where a part's comment goes in the text as it is now (1-based line it is inserted before).
 * Hints carry lines in the file as it was before the step; the person has written code since,
 * so find the hint's own lines, else the line it sat above, nearest to where it should be now.
 */
export function partLine(lines: string[], before: string[], h: CoachHint): number {
  const shift = lines.filter((l) => !isCoachTodo(l)).length - before.length;
  const guess = Math.max(1, Math.min(h.line + shift, lines.length + 1));
  const near = (want: string) => {
    let best = -1;
    lines.forEach((l, i) => {
      if (l.trim() === want.trim() && (best < 0 || Math.abs(i + 1 - guess) < Math.abs(best + 1 - guess))) best = i;
    });
    return best < 0 ? undefined : best + 1;
  };
  const old = h.old.split('\n').find((l) => l.trim());
  const anchor = before[h.line - 1];
  return (old && near(old)) || (anchor?.trim() ? near(anchor) : undefined) || guess;
}

/** Commands the chat card runs in the open editor. Set while the coach step's file is open. */
export const coachBridge: {
  check?: (opts?: { applyUngraded?: boolean; finishRest?: boolean }) => void;
  insert?: (h: CoachHint) => void;
} = {};
