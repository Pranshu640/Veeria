import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore, FLOW_TAB, SETTINGS_TAB } from '../state/store';
import { Icon, type IconName } from '../shell/Icon';

interface Item { id: string; group: string; label: string; hint?: string; icon: IconName; run: () => void }

export function CommandPalette() {
  const open = useStore((s) => s.paletteOpen);
  const files = useStore((s) => s.tree);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      setTimeout(() => input.current?.focus(), 0);
    }
  }, [open]);

  const items = useMemo<Item[]>(() => {
    const st = useStore.getState();
    const close = () => st.setPalette(false);
    const cmds: Item[] = [
      { id: 'c-explain', group: 'Commands', label: 'Explain this function', hint: 'lumi', icon: 'ask', run: () => { close(); st.send('Explain the function under my cursor'); } },
      { id: 'c-tour', group: 'Commands', label: 'Start codebase walkthrough', hint: 'lumi', icon: 'play', run: () => { close(); st.send('How does this project start?'); } },
      { id: 'c-model', group: 'Commands', label: 'Change model', hint: 'provider : model', icon: 'models', run: () => { close(); st.setPicker(true); } },
      { id: 'c-term', group: 'Commands', label: 'Toggle terminal', hint: '⌃`', icon: 'code', run: () => { close(); st.setTerm(!st.termOpen); } },
      { id: 'c-settings', group: 'Commands', label: 'Open settings', hint: '⌘,', icon: 'settings', run: () => { close(); st.open(SETTINGS_TAB); } },
      { id: 'c-flow', group: 'Commands', label: 'Open Flow view', icon: 'flow', run: () => { close(); st.open(FLOW_TAB); } },
      { id: 'c-theme', group: 'Commands', label: `Switch to ${st.theme === 'light' ? 'dark' : 'light'} theme`, icon: st.theme === 'light' ? 'moon' : 'sun', run: () => { close(); st.setTheme(st.theme === 'light' ? 'dark' : 'light'); } },
      { id: 'c-coach', group: 'Commands', label: 'Switch to Coach mode', hint: 'you write, lumi checks', icon: 'coach', run: () => { close(); st.setMode('coach'); } },
      { id: 'c-agent', group: 'Commands', label: 'Toggle agent panel', hint: '⌘J', icon: 'grip', run: () => { close(); st.toggleAgent(); } },
    ];
    const fileItems: Item[] = files.map((f) => ({ id: 'f-' + f, group: 'Files', label: f.split('/').pop()!, hint: f, icon: 'files', run: () => { close(); st.open(f); } }));
    const all = [...cmds, ...fileItems];
    if (!q.trim()) return all.slice(0, 12);
    const needle = q.toLowerCase();
    return all
      .map((i) => ({ i, score: fuzzy(needle, (i.label + ' ' + (i.hint ?? '')).toLowerCase()) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((x) => x.i)
      .slice(0, 14);
  }, [q, files, open]);

  if (!open) return null;
  const groups = [...new Set(items.map((i) => i.group))];
  return (
    <div className="vx-scrim" onMouseDown={() => useStore.getState().setPalette(false)}>
      <div className="vx-palette" onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label="Command palette">
        <div className="vx-palette-input">
          <Icon name="search" size={16} color="var(--text-3)" />
          <input
            ref={input}
            value={q}
            placeholder="Files, symbols, commands"
            onChange={(e) => { setQ(e.target.value); setSel(0); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') useStore.getState().setPalette(false);
              if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(items.length - 1, s + 1)); }
              if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              if (e.key === 'Enter') items[sel]?.run();
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="vx-palette-list">
          {items.length === 0 && <div className="vx-palette-empty muted">Nothing matches "{q}". Press Enter to ask lumi instead.</div>}
          {groups.map((g) => (
            <div key={g}>
              <div className="vx-palette-group">{g}</div>
              {items.filter((i) => i.group === g).map((i) => {
                const idx = items.indexOf(i);
                return (
                  <div key={i.id} className={`vx-palette-row ${idx === sel ? 'on' : ''}`} onMouseEnter={() => setSel(idx)} onClick={i.run}>
                    <Icon name={i.icon} size={14} color="var(--text-3)" />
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
  if (hay.includes(needle)) return 100 - hay.indexOf(needle);
  let i = 0;
  for (const ch of hay) if (ch === needle[i]) i++;
  return i === needle.length ? 10 : 0;
}
