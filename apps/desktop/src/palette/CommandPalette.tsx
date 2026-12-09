import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB } from '../state/store';
import { toggleTheme } from '../state/prefs';
import { openFolder, recentProjects } from '../state/workspace';
import { Icon, type IconName } from '../shell/Icon';
import { fileIcon } from '../shell/Explorer';
import { symbolsOf } from './symbols';

interface Item { id: string; group: string; label: string; hint?: string; icon: IconName; iconColor?: string; run: () => void; score?: number }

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

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const initial = useStore((s) => s.palettePrefix);
  const files = useStore((s) => s.tree);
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

  const items = useMemo<Item[]>(() => {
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
      const cmds: Item[] = [
        { id: 'c-explain', group: 'Commands', label: 'Explain this function', hint: 'lumi', icon: 'ask', run: () => { close(); st.send('Explain the function under my cursor'); } },
        { id: 'c-tour', group: 'Commands', label: 'Start codebase walkthrough', hint: 'lumi', icon: 'play', run: () => { close(); st.send('How does this project start?'); } },
        { id: 'c-model', group: 'Commands', label: 'Change model', hint: 'provider : model', icon: 'models', run: () => { close(); st.setPicker(true); } },
        { id: 'c-term', group: 'Commands', label: 'Toggle terminal', hint: '⌃`', icon: 'code', run: () => { close(); st.setTerm(!st.termOpen); } },
        { id: 'c-settings', group: 'Commands', label: 'Open settings', hint: '⌘,', icon: 'settings', run: () => { close(); st.open(SETTINGS_TAB); } },
        { id: 'c-search', group: 'Commands', label: 'Search in files', hint: '⌘⇧F', icon: 'search', run: () => { close(); st.setPanel('search'); } },
        { id: 'c-scm', group: 'Commands', label: 'Source control', hint: 'commit, branches', icon: 'branch', run: () => { close(); st.setPanel('changes'); } },
        { id: 'c-flow', group: 'Commands', label: 'Open Flow view', icon: 'flow', run: () => { close(); st.open(FLOW_TAB); } },
        { id: 'c-save', group: 'Commands', label: 'Save file', hint: '⌘S', icon: 'files', run: () => { close(); if (st.active) void st.saveFile(st.active); } },
        { id: 'c-close', group: 'Commands', label: 'Close tab', hint: '⌘W', icon: 'close', run: () => { close(); if (st.active) st.closeTab(st.active); } },
        { id: 'c-theme', group: 'Commands', label: `Switch to ${st.theme === 'light' ? 'dark' : 'light'} theme`, icon: st.theme === 'light' ? 'moon' : 'sun', run: () => { close(); toggleTheme(); } },
        { id: 'c-coach', group: 'Commands', label: st.thread.mode === 'coach' ? 'Switch to Review mode' : 'Switch to Coach mode', hint: st.thread.mode === 'coach' ? 'lumi writes' : 'you write, lumi checks', icon: 'coach', run: () => { close(); st.setMode(st.thread.mode === 'coach' ? 'review' : 'coach'); } },
        { id: 'c-agent', group: 'Commands', label: 'Toggle agent panel', hint: '⌘J', icon: 'grip', run: () => { close(); st.toggleAgent(); } },
        { id: 'c-reload', group: 'Commands', label: 'Reload file tree', icon: 'undo', run: () => { close(); void st.loadTree(); } },
        { id: 'c-split', group: 'Commands', label: 'Split editor right', hint: '⌘\\', icon: 'split', run: () => { close(); st.splitRight(); } },
        { id: 'c-reopen', group: 'Commands', label: 'Reopen closed tab', hint: '⌘⇧T', icon: 'undo', run: () => { close(); st.reopenClosed(); } },
        { id: 'c-closeall', group: 'Commands', label: 'Close all tabs', icon: 'close', run: () => { close(); st.closeTabs('all'); } },
        ...(st.core ? [{ id: 'c-open', group: 'Commands', label: 'Open folder…', hint: '⌘O', icon: 'folder' as const, run: () => { close(); void openFolder(); } }] : []),
        ...recentProjects().filter((r) => r.path !== st.project?.rootPath).map((r) => ({ id: `c-recent-${r.path}`, group: 'Commands', label: `Open recent: ${r.name}`, hint: r.path, icon: 'folder' as const, run: () => { close(); void openFolder(r.path); } })),
      ];
      return rank(cmds);
    }

    if (mode === ':') {
      const n = parseInt(text, 10);
      const path = st.active;
      if (!path || path.includes('://')) return [{ id: 'l-none', group: 'Go to line', label: 'Open a file first', icon: 'files', run: close }];
      const lines = (st.files[path] ?? '').split('\n').length;
      return [{ id: 'l', group: 'Go to line', label: n ? `Line ${Math.min(n, lines)}` : `Type a line number, 1 to ${lines}`, hint: path, icon: 'chev', run: () => { if (n) { close(); st.open(path, Math.min(n, lines)); } } }];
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
      if (mode === '#' && !items.length) return [{ id: 's-none', group: 'Symbols', label: 'Open files to index their symbols', hint: 'project-wide symbols come from lumi\'s code map soon', icon: 'code', run: close }];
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
        <div className="vx-palette-list" ref={listRef}>
          {items.length === 0 && (
            <div className="vx-palette-empty muted">
              Nothing matches "{text}". {text && <>Press <kbd>↵</kbd> to ask lumi instead.</>}
            </div>
          )}
          {groups.map((g) => (
            <div key={g}>
              <div className="vx-palette-group">{g}</div>
              {items.filter((i) => i.group === g).map((i) => {
                const idx = items.indexOf(i);
                return (
                  <div key={i.id} className={`vx-palette-row ${idx === sel ? 'on' : ''}`} onMouseEnter={() => setSel(idx)} onClick={i.run}>
                    <Icon name={i.icon} size={14} color={i.iconColor ?? 'var(--text-3)'} />
                    <span>{i.label}</span>
                    {i.hint && <span className="mono muted vx-ellipsis" style={{ marginLeft: 'auto', fontSize: 11.5 }}>{i.hint}</span>}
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
