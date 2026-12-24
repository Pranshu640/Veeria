import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { useStore } from '../state/store';
import { Icon, type IconName } from '../shell/Icon';
import { fileIcon } from '../shell/Explorer';
import { fuzzy, visibleFiles } from '../palette/fuzzy';
import { availableSlash, runSlash } from './slashCommands';
import { refreshCustomCommands, useCustomCommands } from './customCommands';
import '../styles/composer-menu.css';

/** One row of the composer's pop-up list. */
export interface MenuItem {
  id: string;
  label: string;
  hint?: string;
  icon: IconName;
  iconColor?: string;
  /** Text that replaces the typed token (trigger and query). */
  insert?: string;
  /** Runs instead of inserting: the typed token is removed first. */
  run?: () => void;
}

/** The token being typed at the caret: "@src/ta" with its start offset. */
export interface Token { trigger: string; start: number; query: string }

/**
 * The `@` token that ends at the caret, if any. It starts at the beginning of the text
 * or after whitespace and has no whitespace inside, so "me@example.com" is not a mention.
 */
export function tokenAt(text: string, caret: number, trigger: string): Token | null {
  const head = text.slice(0, caret);
  const at = head.lastIndexOf(trigger);
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(head[at - 1])) return null;
  const query = head.slice(at + trigger.length);
  if (/\s/.test(query)) return null;
  return { trigger, start: at, query };
}

/** Project files named in a message as `@path`, in order, each once. */
export function mentionedFiles(text: string, files: Iterable<string>): string[] {
  const known = new Set(files);
  const out: string[] = [];
  for (const m of text.matchAll(/(?:^|\s)@([^\s]+)/g)) {
    // A mention at the end of a sentence keeps its full stop or comma out of the path.
    const raw = m[1];
    const path = known.has(raw) ? raw : raw.replace(/[.,;:!?)\]]+$/, '');
    if (known.has(path) && !out.includes(path)) out.push(path);
  }
  return out;
}

const MAX_ROWS = 8;

/** "/" commands: only as the first thing in the message. */
function slashItems(query: string): MenuItem[] {
  const needle = query.toLowerCase();
  return availableSlash()
    .map((c) => ({ c, score: needle ? fuzzy(needle, c.name) * 2 + fuzzy(needle, c.title.toLowerCase()) : 1 }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ c }) => ({
      id: `slash:${c.name}`,
      label: `/${c.name}${c.args ? ` <${c.args}>` : ''}`,
      hint: c.title,
      icon: c.icon,
      ...(c.args || c.custom ? { insert: `/${c.name} ` } : { run: () => runSlash(c) }),
    }));
}

function fileItems(files: string[], query: string): MenuItem[] {
  const needle = query.toLowerCase();
  const ranked = needle
    ? files
        .map((f) => ({ f, score: fuzzy(needle, f.split('/').pop()!.toLowerCase()) * 2 + fuzzy(needle, f.toLowerCase()) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score || a.f.length - b.f.length)
        .map((x) => x.f)
    : files;
  return ranked.slice(0, MAX_ROWS).map((f) => {
    const fi = fileIcon(f);
    return { id: `file:${f}`, label: f.split('/').pop()!, hint: f, icon: fi.icon, iconColor: fi.color, insert: `@${f} ` };
  });
}

/**
 * The pop-up list over the composer: `@` lists project files, `/` at the start lists commands. Returns the list to draw,
 * a key handler to run first in the textarea's onKeyDown (true when it used the key),
 * and a caret tracker for onSelect.
 */
export function useComposerMenu(text: string, setText: (t: string) => void, ref: RefObject<HTMLTextAreaElement | null>) {
  const tree = useStore((s) => s.tree);
  const ignored = useStore((s) => s.ignored);
  const open = useStore((s) => s.active);
  // Which commands are offered depends on these.
  const status = useStore((s) => s.thread.status);
  const mode = useStore((s) => s.thread.mode);
  const custom = useCustomCommands((s) => s.list);
  const files = useMemo(() => visibleFiles(tree, ignored), [tree, ignored]);
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  // Escape hides the list for the token it was open on, until the caret leaves it.
  const [dismissed, setDismissed] = useState<number | null>(null);
  const at = Math.min(caret, text.length);
  const slash = tokenAt(text, at, '/');
  const token = slash?.start === 0 ? slash : tokenAt(text, at, '@');
  const items = useMemo(() => {
    if (!token) return [];
    if (token.trigger === '/') return slashItems(token.query);
    // With nothing typed yet, the open file comes first: the usual thing to point at.
    const order = !token.query && open && files.includes(open) ? [open, ...files.filter((f) => f !== open)] : files;
    return fileItems(order, token.query);
  }, [token?.trigger, token?.query, token?.start, files, open, status, mode, custom]); // eslint-disable-line react-hooks/exhaustive-deps
  const shown = !!token && dismissed !== token.start && items.length > 0;

  useEffect(() => setSel(0), [token?.query, token?.start]);
  // The project's prompt files are read again each time the command list opens.
  const slashOpen = token?.trigger === '/';
  useEffect(() => { if (slashOpen) void refreshCustomCommands(); }, [slashOpen, tree]);
  useEffect(() => {
    if (dismissed !== null && token?.start !== dismissed) setDismissed(null);
  }, [token?.start, dismissed]);

  // The caret goes after a picked item as soon as its text is in the box. A frame later, the
  // next letters of someone typing on would already be there, and the caret would jump back.
  const moveTo = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (moveTo.current === null || !el) return;
    el.focus();
    el.setSelectionRange(moveTo.current, moveTo.current);
    moveTo.current = null;
  });

  const pick = (item: MenuItem) => {
    if (!token) return;
    const end = token.start + token.trigger.length + token.query.length;
    const insert = item.insert ?? '';
    const next = text.slice(0, token.start) + insert + text.slice(end).replace(/^ /, '');
    const at = token.start + insert.length;
    setText(next);
    setCaret(at);
    moveTo.current = at;
    item.run?.();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!shown || e.nativeEvent.isComposing) return false;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      setSel((s) => (s + d + items.length) % items.length);
      return true;
    }
    if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
      e.preventDefault();
      pick(items[Math.min(sel, items.length - 1)]);
      return true;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setDismissed(token!.start);
      return true;
    }
    return false;
  };

  const onCaret = () => setCaret(ref.current?.selectionStart ?? 0);
  const menu = shown ? <ComposerMenu items={items} sel={Math.min(sel, items.length - 1)} onHover={setSel} onPick={pick} title={token?.trigger === '/' ? 'Commands' : 'Files'} /> : null;
  return { menu, onKeyDown, onCaret, files };
}

function ComposerMenu({ items, sel, onHover, onPick, title }: { items: MenuItem[]; sel: number; onHover: (i: number) => void; onPick: (i: MenuItem) => void; title: string }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('.vx-cmenu-row.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  return (
    <div className="vx-cmenu" ref={list} role="listbox" id="vx-cmenu" aria-label={title} data-testid="composer-menu">
      <div className="vx-cmenu-group">{title}</div>
      {items.map((i, idx) => (
        <div
          key={i.id}
          id={`vx-cmenu-${idx}`}
          role="option"
          aria-selected={idx === sel}
          className={`vx-cmenu-row ${idx === sel ? 'on' : ''}`}
          onMouseEnter={() => onHover(idx)}
          // mousedown keeps the focus (and the caret) in the textarea.
          onMouseDown={(e) => { e.preventDefault(); onPick(i); }}
        >
          <Icon name={i.icon} size={14} color={i.iconColor ?? 'var(--text-3)'} />
          <span className="vx-ellipsis">{i.label}</span>
          {i.hint && <span className={`${i.id.startsWith('file:') ? 'mono ' : ''}muted vx-ellipsis vx-cmenu-hint`}>{i.hint}</span>}
        </div>
      ))}
      <div className="vx-cmenu-foot muted">
        <kbd>↑</kbd><kbd>↓</kbd> to move, <kbd>↵</kbd> or <kbd>⇥</kbd> to pick, <kbd>esc</kbd> to close
      </div>
    </div>
  );
}
