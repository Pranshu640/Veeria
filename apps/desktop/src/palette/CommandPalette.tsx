import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { COMMANDS, keysOf, showChord, recentCommands, runCommand } from '../commands/registry';
import { openFolder, recentProjects } from '../state/workspace';
import { Icon, type IconName } from '../shell/Icon';
import { fileIcon } from '../shell/Explorer';
import { symbolsOf } from './symbols';

interface Item { id: string; group: string; label: string; hint?: string; keys?: string; icon: IconName; iconColor?: string; run: () => void; score?: number }

// Prefixes, as in most editors: none = files, ">" commands, "@" symbols here, "#" symbols everywhere, ":" line.
const MODES: { p: string; label: string }[] = [
  { p: '>', label: 'commands' },
  { p: '@', label: 'symbols in this file' },
  { p: '#', label: 'symbols in the project' },
  { p: ':', label: 'go to line' },
];

// Recently opened files float to the top of quick open.
const recent: string[] = JSON.parse(localStorage.getItem('veeria.recentFiles') || '[]');
useStore.subscribe((s, prev) => {
  if (s.active && s.active !== prev.active && !s.active.includes('://')) {
    const i = recent.indexOf(s.active);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(s.active);
    recent.length = Math.min(recent.length, 30);
    localStorage.setItem('veeria.recentFiles', JSON.stringify(recent));
  }
});

function isUnderIgnored(path: string, ignored: Set<string>) {
  for (let i = path.indexOf('/'); i > 0; i = path.indexOf('/', i + 1)) if (ignored.has(path.slice(0, i))) return true;
  return false;
}

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const initial = useStore((s) => s.palettePrefix);
  const tree = useStore((s) => s.tree);
  const ignored = useStore((s) => s.ignored);
  // Like most editors, quick open leaves out what .gitignore excludes (build output, deps).
  const files = useMemo(() => (ignored.size ? tree.filter((f) => !ignored.has(f) && !isUnderIgnored(f, ignored)) : tree), [tree, ignored]);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (open) {
      setQ(initial);
      setSel(0);
      input.current?.focus();
    }
  }, [open, initial]);
  useEffect(() => { listRef.current?.querySelector('.vx-palette-row.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);

  const mode = MODES.find((m) => q.startsWith(m.p))?.p ?? '';
  const text = mode ? q.slice(1).trim() : q.trim();

  const ranked = useMemo<Item[]>(() => {
    if (!open) return [];
    const st = useStore.getState();
    const close = () => st.setPalette(false);
    const rank = (all: Item[], max = 50) => {
      if (!text) return all.slice(0, max);
      const needle = text.toLowerCase();
      return all
        .map((i) => ({ ...i, score: fuzzy(needle, i.label.toLowerCase()) * 2 + fuzzy(needle, (i.hint ?? '').toLowerCase()) }))
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score! - a.score!)
        .slice(0, max);
    };

    if (mode === '>') {
      const recentIds = recentCommands();
      const cmds: Item[] = COMMANDS.filter((c) => c.palette !== false && (!c.when || c.when())).map((c) => ({
        id: c.id,
        group: !text && recentIds.includes(c.id) ? 'Recently used' : c.category === 'Agent' ? 'Agent' : 'Commands',
        label: c.title,
        hint: c.hint,
        keys: keysOf(c)[0] ? showChord(keysOf(c)[0]) : undefined,
        icon: c.icon ?? 'chev',
        run: () => { close(); runCommand(c.id, 'palette'); },
      }));
      cmds.push(...recentProjects().filter((r) => r.path !== st.project?.rootPath && st.core).map((r) => ({ id: `c-recent-${r.path}`, group: 'Commands', label: `Open recent: ${r.name}`, hint: r.path, icon: 'folder' as const, run: () => { close(); void openFolder(r.path); } })));
      if (!text) cmds.sort((x, y) => {
        const rx = recentIds.indexOf(x.id), ry = recentIds.indexOf(y.id);
        return (rx < 0 ? 99 : rx) - (ry < 0 ? 99 : ry);
      });
      return rank(cmds);
    }

    if (mode === ':') {
      // Only a whole number from 1 counts: "-5", "0" or "12abc" are not a line.
      const n = /^\d+$/.test(text) ? parseInt(text, 10) : 0;
      const path = st.active;
      if (!path || path.includes('://')) return [{ id: 'l-none', group: 'Go to line', label: 'Open a file first', icon: 'files', run: close }];
      const lines = (st.files[path] ?? '').split('\n').length;
      const label = n >= 1 ? `Line ${Math.min(n, lines)}` : text ? `"${text}" is not a line number. Type 1 to ${lines}` : `Type a line number, 1 to ${lines}`;
      return [{ id: 'l', group: 'Go to line', label, hint: path, icon: 'chev', run: () => { if (n >= 1) { close(); st.open(path, Math.min(n, lines)); } } }];
    }

    if (mode === '@' || mode === '#') {
      const paths = mode === '@' ? (st.active && !st.active.includes('://') ? [st.active] : []) : files;
      const syms = paths.flatMap((p) => (st.files[p] != null ? symbolsOf(p, st.files[p]) : []));
      const items: Item[] = syms.map((s, i) => ({
        id: `s-${i}`,
        group: mode === '@' ? 'Symbols in this file' : 'Symbols',
        label: s.name,
        hint: `${s.kind} · ${s.path.split('/').pop()}:${s.line}`,
        icon: s.kind === 'class' || s.kind === 'type' ? 'shield' : s.kind === 'route' ? 'zap' : s.kind === 'component' ? 'flow' : 'code',
        run: () => { close(); st.open(s.path, s.line); },
      }));
      if (mode === '#' && !items.length) return [{ id: 's-none', group: 'Symbols', label: 'Open files to index their symbols', hint: 'project-wide symbols come from veeria\'s code map soon', icon: 'code', run: close }];
      return mode === '@' && !text ? items : rank(items, 80);
    }

    // Quick open: recent first when empty, fuzzy over paths otherwise.
    const order = text ? files : [...recent.filter((r) => files.includes(r) && r !== st.active), ...files.filter((f) => !recent.includes(f))];
    const fileItems: Item[] = order.map((f) => {
      const fi = fileIcon(f);
      return { id: 'f-' + f, group: text ? 'Files' : 'Recently opened', label: f.split('/').pop()!, hint: f, icon: fi.icon, iconColor: fi.color, run: () => { close(); st.open(f); } };
    });
    return rank(fileItems, 40);
  }, [q, files, open]); // eslint-disable-line react-hooks/exhaustive-deps
  // Rows are drawn group by group, so keep the list in that order too: the arrow keys and
  // Enter follow it, and an interleaved list made the highlight jump between groups.
  const items = useMemo(() => {
    const order = [...new Set(ranked.map((i) => i.group))];
    return order.flatMap((g) => ranked.filter((i) => i.group === g));
  }, [ranked]);

  if (!open) return null;
  const groups = [...new Set(items.map((i) => i.group))];
  const askLumi = () => { const st = useStore.getState(); st.setPalette(false); st.send(text); };
  return (
    <div className="vx-scrim" onMouseDown={() => useStore.getState().setPalette(false)}>
      <div className="vx-palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <div className="vx-palette-input">
          <Icon name={mode === '>' ? 'chev' : mode === ':' ? 'chev' : mode ? 'code' : 'search'} size={16} color="var(--text-3)" />
          <input
            ref={input}
            autoFocus
            role="combobox"
            aria-label="Search files, commands and symbols"
            aria-expanded={items.length > 0}
            aria-controls="vx-palette-list"
            aria-activedescendant={items[sel] ? `vx-pal-${sel}` : undefined}
            value={q}
            placeholder="Go to file. Type > for commands, @ symbols, # project symbols, : line"
            spellCheck={false}
            onChange={(e) => { setQ(e.target.value); setSel(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') useStore.getState().setPalette(false);
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) items[sel].run(); else if (text) askLumi(); }
            }}
          />
          <kbd>esc</kbd>
        </div>
        {!q && (
          <div className="vx-palette-modes">
            {MODES.map((m) => <button key={m.p} onMouseDown={(e) => { e.preventDefault(); setQ(m.p); }}><kbd>{m.p}</kbd> {m.label}</button>)}
          </div>
        )}
        <div className="vx-palette-list" ref={listRef} id="vx-palette-list" role="listbox" aria-label="Results" tabIndex={-1}>
          {items.length === 0 && (
            <div className="vx-palette-empty muted">
              Nothing matches "{text}". {text && <>Press <kbd>{showChord('enter')}</kbd> to ask veeria instead.</>}
            </div>
          )}
          {groups.map((g, gi) => (
            <div key={g} role="group" aria-labelledby={`vx-palg-${gi}`}>
              <div className="vx-palette-group" id={`vx-palg-${gi}`}>{g}</div>
              {items.filter((i) => i.group === g).map((i) => {
                const idx = items.indexOf(i);
                return (
                  <div key={i.id} id={`vx-pal-${idx}`} role="option" aria-selected={idx === sel} className={`vx-palette-row ${idx === sel ? 'on' : ''}`} onMouseEnter={() => setSel(idx)} onClick={i.run}>
                    <Icon name={i.icon} size={14} color={i.iconColor ?? 'var(--text-3)'} />
                    <span>{i.label}</span>
                    {i.hint && <span className="mono muted vx-ellipsis" style={{ marginLeft: 'auto', fontSize: 11.5 }}>{i.hint}</span>}
                    {i.keys && <kbd className="vx-palette-kbd" style={i.hint ? undefined : { marginLeft: 'auto' }}>{i.keys}</kbd>}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function fuzzy(needle: string, hay: string) {
  if (!hay) return 0;
  const at = hay.indexOf(needle);
  if (at >= 0) return 100 - Math.min(at, 50) + (at === 0 ? 20 : 0);
  let i = 0;
  let gaps = 0;
  for (const ch of hay) { if (ch === needle[i]) i++; else if (i > 0 && i < needle.length) gaps++; }
  return i === needle.length ? Math.max(1, 30 - gaps) : 0;
}
