import { useEffect, useRef, useState } from 'react';
import type { SearchAddon, ISearchOptions } from '@xterm/addon-search';
import { Icon } from '../shell/Icon';
import { isMac } from '../commands/registry';

/** Match colours: read from the theme so light and dark both work. */
function decorations(): ISearchOptions['decorations'] {
  const css = getComputedStyle(document.documentElement);
  const lamp = css.getPropertyValue('--lamp').trim() || '#F5C542';
  const dark = document.documentElement.dataset.theme === 'dark';
  return {
    matchBackground: dark ? '#4a4128' : '#f6e7b0',
    matchOverviewRuler: lamp,
    activeMatchBackground: lamp,
    activeMatchBorder: dark ? '#ededed' : '#1f1c17',
    activeMatchColorOverviewRuler: lamp,
  };
}

/** Find in one terminal pane (VEE-056): Enter / Shift+Enter step, Esc closes. */
export function FindBar({ search, onClose }: { search: SearchAddon; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState('');
  const [opts, setOpts] = useState({ caseSensitive: false, regex: false, wholeWord: false });
  const [res, setRes] = useState<{ i: number; n: number } | null>(null);
  const [bad, setBad] = useState(false);

  useEffect(() => {
    const sub = search.onDidChangeResults((e) => setRes({ i: e.resultIndex, n: e.resultCount }));
    input.current?.focus();
    input.current?.select();
    const refocus = () => { input.current?.focus(); input.current?.select(); };
    window.addEventListener('vx-terminal-find-focus', refocus);
    return () => { sub.dispose(); window.removeEventListener('vx-terminal-find-focus', refocus); search.clearDecorations(); };
  }, [search]);

  const options = (incremental = false): ISearchOptions => ({ ...opts, incremental, decorations: decorations() });
  const find = (dir: 'next' | 'prev', incremental = false) => {
    if (!q) { search.clearDecorations(); setRes(null); setBad(false); return; }
    if (opts.regex) {
      try { new RegExp(q); } catch { setBad(true); search.clearDecorations(); setRes(null); return; }
    }
    setBad(false);
    const found = dir === 'next' ? search.findNext(q, options(incremental)) : search.findPrevious(q, options());
    if (!found) setRes({ i: -1, n: 0 });
  };

  // Typing searches from the current match; changing a toggle searches again. The addon
  // records the new options before comparing them, so it misses a toggle: clear first.
  const lastOpts = useRef(opts);
  useEffect(() => {
    if (lastOpts.current !== opts) { search.clearDecorations(); lastOpts.current = opts; }
    find('next', true);
  }, [q, opts]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (k: keyof typeof opts) => setOpts((o) => ({ ...o, [k]: !o[k] }));
  const count = bad ? 'Invalid pattern' : !q || !res ? '' : res.n === 0 ? 'No results' : res.i < 0 ? `${res.n}+ results` : `${res.i + 1} of ${res.n}`;
  const mod = isMac ? '⌥⌘' : 'Alt+';

  return (
    <div className="vx-term-find" role="search" aria-label="Find in terminal" onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key === 'Enter') { e.preventDefault(); find(e.shiftKey ? 'prev' : 'next'); return; }
      if (e.altKey && (isMac ? e.metaKey : true)) {
        const k = e.code === 'KeyC' ? 'caseSensitive' : e.code === 'KeyR' ? 'regex' : e.code === 'KeyW' ? 'wholeWord' : null;
        if (k) { e.preventDefault(); toggle(k); }
      }
    }}>
      <input
        ref={input}
        className={`vx-term-find-q mono ${bad || res?.n === 0 ? 'none' : ''}`}
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Find"
        aria-label="Find"
        spellCheck={false}
      />
      <button className={`vx-term-find-opt ${opts.caseSensitive ? 'on' : ''}`} aria-pressed={opts.caseSensitive} title={`Match case (${mod}C)`} onClick={() => toggle('caseSensitive')}>Aa</button>
      <button className={`vx-term-find-opt ${opts.wholeWord ? 'on' : ''}`} aria-pressed={opts.wholeWord} title={`Whole word (${mod}W)`} onClick={() => toggle('wholeWord')}><u>ab</u></button>
      <button className={`vx-term-find-opt mono ${opts.regex ? 'on' : ''}`} aria-pressed={opts.regex} title={`Regular expression (${mod}R)`} onClick={() => toggle('regex')}>.*</button>
      <span className="vx-term-find-count" aria-live="polite">{count}</span>
      <button className="btn ghost icon sm" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={!q || bad} onClick={() => find('prev')}><span className="vx-rot-up"><Icon name="chevd" size={12} /></span></button>
      <button className="btn ghost icon sm" aria-label="Next match" title="Next match (Enter)" disabled={!q || bad} onClick={() => find('next')}><Icon name="chevd" size={12} /></button>
      <button className="btn ghost icon sm" aria-label="Close find" title="Close (Esc)" onClick={onClose}><Icon name="close" size={11} /></button>
    </div>
  );
}
