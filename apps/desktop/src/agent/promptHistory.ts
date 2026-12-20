import { useRef, type KeyboardEvent } from 'react';

const KEY = 'veeria.promptHistory';
const MAX = 50;

function load(): string[] {
  try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
}

/** Remembers a sent message, newest last. The same message twice in a row is kept once. */
export function rememberPrompt(text: string) {
  const t = text.trim();
  if (!t) return;
  const list = load().filter((x) => x !== t);
  list.push(t);
  localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX)));
}

/**
 * Up and Down in the composer walk through earlier messages, as in a shell. Up only acts
 * with the caret on the first line and Down on the last, so moving in a long draft still
 * works. Leaving the history with Down puts back what was being typed.
 */
export function usePromptHistory(text: string, setText: (t: string) => void) {
  const at = useRef(-1);
  const saved = useRef('');
  const reset = () => { at.current = -1; };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.nativeEvent.isComposing) return false;
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return false;
    const list = load();
    if (e.key === 'ArrowUp') {
      if (text.slice(0, el.selectionStart).includes('\n') || !list.length) return false;
      // A draft that is not from the history is only replaced when it is empty.
      if (at.current < 0 && text.trim()) return false;
      if (at.current < 0) { saved.current = text; at.current = list.length; }
      if (at.current === 0) { e.preventDefault(); return true; }
      at.current -= 1;
    } else {
      if (at.current < 0 || text.slice(el.selectionEnd).includes('\n')) return false;
      at.current += 1;
    }
    e.preventDefault();
    const next = at.current >= list.length ? saved.current : list[at.current];
    if (at.current >= list.length) at.current = -1;
    setText(next);
    requestAnimationFrame(() => { el.setSelectionRange(next.length, next.length); });
    return true;
  };
  return { onKeyDown, reset };
}
