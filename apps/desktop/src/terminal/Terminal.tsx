import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { fileLinkProvider } from './links';
import '@xterm/xterm/css/xterm.css';
import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';
import { BottomSwitch, ProblemsView, OutputView } from './BottomViews';
import { clearLog } from '../state/log';
import { isTauri, isDemo } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { FindBar } from './FindBar';
import { showChord, useShortcut } from '../commands/registry';

type PtyEvent = { id: number; data?: string; exit?: boolean };

// One listener for all terminals; each terminal registers its pty id here.
const sinks = new Map<number, (ev: PtyEvent) => void>();
const early = new Map<number, PtyEvent[]>();
// Text to type into the visible terminal ("Open in terminal" from the explorer), kept until a shell is ready.
let pending: string | null = null;
let typeIntoVisible: ((s: string) => boolean) | null = null;
window.addEventListener('vx-terminal-run', (e) => {
  const s = (e as CustomEvent<string>).detail;
  if (!typeIntoVisible?.(s)) pending = s;
});
let listening = false;
async function listenPty() {
  if (listening || !isTauri) return;
  listening = true;
  const { listen } = await import('@tauri-apps/api/event');
  await listen<PtyEvent>('veeria://pty', (e) => {
    const sink = sinks.get(e.payload.id);
    // The shell's first prompt can arrive before pty_open has returned its id: hold it.
    if (sink) sink(e.payload);
    else early.set(e.payload.id, [...(early.get(e.payload.id) ?? []), e.payload]);
  });
}
async function invoke<T>(cmd: string, args: Record<string, unknown>) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

function themeFromCss(): ITheme {
  const css = getComputedStyle(document.documentElement);
  const v = (n: string) => css.getPropertyValue(n).trim();
  const dark = document.documentElement.dataset.theme === 'dark';
  return {
    background: v('--panel'),
    foreground: v('--text'),
    cursor: v('--text'),
    cursorAccent: v('--panel'),
    selectionBackground: dark ? '#3a3a3a' : '#e9dfc9',
    black: dark ? '#1f1f1f' : '#1f1c17',
    red: v('--removed'),
    green: v('--added'),
    yellow: dark ? '#d9b44a' : '#9a6b00',
    blue: dark ? '#7aa2f7' : '#2b5aa8',
    magenta: dark ? '#c59af0' : '#8a3fa8',
    cyan: dark ? '#6cc4c4' : '#1f7a7a',
    white: dark ? '#d0d0d0' : '#6b6458',
    brightBlack: dark ? '#6e6e6e' : '#8c8577',
    brightWhite: dark ? '#ededed' : '#1f1c17',
  };
}

type Tab = { key: number; title: string; custom?: boolean; panes: number[] };

// The terminal that last had focus answers "Ask veeria" and Clear.
const handles = new Map<number, { selection: () => string; tail: (n: number) => string; clear: () => void; focus: () => void; visible: () => boolean }>();
let lastFocused: number | null = null;

/** The pane "Find in terminal" opens in: the last focused one if it is on screen, else the first visible. */
function findTarget(): number | null {
  if (lastFocused != null && handles.get(lastFocused)?.visible()) return lastFocused;
  for (const [id, h] of handles) if (h.visible()) return id;
  return null;
}

export function TerminalPanel() {
  const open = useStore((s) => s.termOpen);
  const height = useStore((s) => s.termHeight);
  const view = useStore((s) => s.bottom);
  const seq = useRef(1);
  const [tabs, setTabs] = useState<Tab[]>([{ key: 1, title: 'shell', panes: [1] }]);
  const [active, setActive] = useState(1);
  const [renaming, setRenaming] = useState<number | null>(null);
  const newKey = useShortcut('terminal.new');
  const hideKey = useShortcut('view.terminal');

  const add = () => {
    const key = ++seq.current;
    setTabs((t) => [...t, { key, title: 'shell', panes: [key] }]);
    setActive(key);
  };
  const close = (key: number) => {
    setTabs((t) => {
      const next = t.filter((x) => x.key !== key);
      if (next.length === 0) {
        useStore.getState().setTerm(false);
        const k = ++seq.current;
        setActive(k);
        return [{ key: k, title: 'shell', panes: [k] }];
      }
      if (active === key) setActive(next[next.length - 1].key);
      return next;
    });
  };
  const split = () => setTabs((t) => t.map((x) => (x.key === active && x.panes.length < 3 ? { ...x, panes: [...x.panes, ++seq.current] } : x)));
  const closePane = (tabKey: number, pane: number) => setTabs((t) => t.flatMap((x) => {
    if (x.key !== tabKey) return [x];
    const panes = x.panes.filter((p) => p !== pane);
    return panes.length ? [{ ...x, panes }] : [];
  }));
  const ask = () => {
    const h = lastFocused != null ? handles.get(lastFocused) : undefined;
    if (!h) return;
    const sel = h.selection().trim();
    useStore.getState().attach(sel ? 'Terminal selection' : 'Terminal output', sel || h.tail(80));
    (document.getElementById('vx-cmp') as HTMLTextAreaElement | null)?.focus();
  };

  // ⌃⇧` (the terminal.new command) opens another terminal, as in VS Code.
  useEffect(() => {
    const on = () => add();
    window.addEventListener('vx-terminal-new', on);
    return () => window.removeEventListener('vx-terminal-new', on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const cur = tabs.find((t) => t.key === active) ?? tabs[0];
  const isTerm = view === 'terminal';
  return (
    <section className="vx-term" style={{ height, display: open ? 'flex' : 'none' }} aria-label="Bottom panel">
      <Resizer />
      <div className="vx-term-bar">
        <BottomSwitch />
        {isTerm ? (<>
        <div className="vx-term-tabs" role="tablist">
          {tabs.map((t, i) => (
            <div key={t.key} role="tab" aria-selected={t.key === active} className={`vx-term-tab ${t.key === active ? 'on' : ''}`} onClick={() => setActive(t.key)} onDoubleClick={() => setRenaming(t.key)} title="Double-click to rename">
              <span className="mono">{i + 1}</span>
              {renaming === t.key ? (
                <input
                  className="vx-term-rename"
                  autoFocus
                  defaultValue={t.title}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter' || e.key === 'Escape') {
                      const v = (e.target as HTMLInputElement).value.trim();
                      if (e.key === 'Enter' && v) setTabs((ts) => ts.map((x) => (x.key === t.key ? { ...x, title: v, custom: true } : x)));
                      setRenaming(null);
                    }
                  }}
                  onBlur={(e) => { const v = e.target.value.trim(); if (v) setTabs((ts) => ts.map((x) => (x.key === t.key ? { ...x, title: v, custom: true } : x))); setRenaming(null); }}
                />
              ) : <span>{t.title}{t.panes.length > 1 ? ` ×${t.panes.length}` : ''}</span>}
              <button className="vx-tab-x" aria-label="Kill terminal" title="Kill terminal" onClick={(e) => { e.stopPropagation(); close(t.key); }}><Icon name="close" size={11} /></button>
            </div>
          ))}
        </div>
        <button className="btn ghost icon sm" aria-label="New terminal" title={`New terminal (${newKey ?? showChord('ctrl+shift+`')})`} onClick={add}><Icon name="plus" size={14} /></button>
        <button className="btn ghost icon sm" aria-label="Split terminal" title="Split terminal" disabled={cur.panes.length >= 3} onClick={split}><Icon name="grip" size={14} /></button>
        <span style={{ flex: 1 }} />
        <button className="btn ghost sm vx-term-ask" title="Attach the selection, or the last lines, to your next message" onClick={ask}><Icon name="ask" size={13} /> Ask veeria</button>
        <button className="btn ghost icon sm" aria-label="Clear terminal" title="Clear" onClick={() => lastFocused != null && handles.get(lastFocused)?.clear()}><Icon name="x" size={13} /></button>
        </>) : <span style={{ flex: 1 }} />}
        {view === 'output' && <button className="btn ghost icon sm" aria-label="Clear output" title="Clear output" onClick={clearLog}><Icon name="x" size={13} /></button>}
        <button className="btn ghost icon sm" aria-label="Hide panel" title={`Hide (${hideKey ?? showChord('ctrl+`')})`} onClick={() => useStore.getState().setTerm(false)}><Icon name="chevd" size={14} /></button>
      </div>
      {view === 'problems' && <ProblemsView />}
      {view === 'output' && <OutputView />}
      <div className="vx-term-body" style={{ display: isTerm ? undefined : 'none' }}>
        {tabs.map((t) => (
          <div key={t.key} className="vx-term-split" style={{ display: t.key === cur.key ? 'flex' : 'none' }}>
            {t.panes.map((p, i) => (
              <div key={p} className="vx-term-pane">
                {t.panes.length > 1 && <button className="vx-term-pane-x" aria-label="Close pane" title="Close pane" onClick={() => closePane(t.key, p)}><Icon name="close" size={10} /></button>}
                <Term
                  id={p}
                  visible={open && isTerm && t.key === cur.key}
                  focusOnShow={i === t.panes.length - 1}
                  onTitle={(title) => setTabs((ts) => ts.map((x) => (x.key === t.key && !x.custom && i === 0 ? { ...x, title } : x)))}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}

function Resizer() {
  const onDown = (e: React.PointerEvent) => {
    const startY = e.clientY;
    const start = useStore.getState().termHeight;
    const move = (ev: PointerEvent) => useStore.getState().setTermHeight(Math.min(window.innerHeight - 200, Math.max(120, start + startY - ev.clientY)));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div className="vx-term-resize" onPointerDown={onDown} />;
}

function Term({ id, visible, focusOnShow, onTitle }: { id: number; visible: boolean; focusOnShow: boolean; onTitle: (t: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const pty = useRef<number | null>(null);
  const [search, setSearch] = useState<SearchAddon | null>(null);
  const [finding, setFinding] = useState(false);
  const root = useStore((s) => s.project?.rootPath);
  const shown = useRef(visible);
  shown.current = visible;

  useEffect(() => {
    const t = new XTerm({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace',
      fontSize: usePrefs.getState().terminalFontSize,
      lineHeight: 1.3,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: themeFromCss(),
    });
    const f = new FitAddon();
    t.loadAddon(f);
    const sa = new SearchAddon({ highlightLimit: 2000 });
    t.loadAddon(sa);
    setSearch(sa);
    t.open(host.current!);
    const links = t.registerLinkProvider(fileLinkProvider(t));
    term.current = t;
    fit.current = f;
    t.onTitleChange((s) => onTitle(s.split(/[:/\\]/).pop()?.trim() || 'shell'));
    t.textarea?.addEventListener('focus', () => { lastFocused = id; });
    handles.set(id, {
      selection: () => t.getSelection(),
      tail: (n) => {
        const b = t.buffer.active;
        const out: string[] = [];
        for (let y = Math.max(0, b.length - n); y < b.length; y++) out.push(b.getLine(y)?.translateToString(true) ?? '');
        return out.join('\n').replace(/\n+$/, '');
      },
      clear: () => t.clear(),
      focus: () => t.focus(),
      visible: () => shown.current,
    });
    if (lastFocused == null) lastFocused = id;
    let disposed = false;

    if (!isTauri || isDemo) {
      fakeShell(t);
    } else {
      void (async () => {
        await listenPty();
        try { f.fit(); } catch { /* hidden */ }
        const id = await invoke<number>('pty_open', { cwd: root ?? '.', cols: t.cols, rows: t.rows, shell: usePrefs.getState().terminalShell || null });
        if (disposed) { void invoke('pty_close', { id }); return; }
        pty.current = id;
        sinks.set(id, (ev) => {
          if (ev.data) t.write(ev.data);
          if (ev.exit) { t.writeln('\r\n\x1b[2m[process exited]\x1b[0m'); pty.current = null; }
        });
        early.get(id)?.forEach((ev) => sinks.get(id)?.(ev));
        early.delete(id);
        t.onData((d) => { if (pty.current != null) void invoke('pty_write', { id: pty.current, data: d }); });
        if (pending && shown.current) { void invoke('pty_write', { id, data: pending }); pending = null; }
        t.onResize(({ cols, rows }) => { if (pty.current != null) void invoke('pty_resize', { id: pty.current, cols, rows }); });
      })().catch((err) => t.writeln(`\x1b[31mCouldn't start a shell: ${String(err)}\x1b[0m`));
    }
    const ro = new ResizeObserver(() => { try { if (host.current?.offsetParent) f.fit(); } catch { /* hidden */ } });
    ro.observe(host.current!);
    return () => {
      disposed = true;
      handles.delete(id);
      if (lastFocused === id) lastFocused = null;
      ro.disconnect();
      links.dispose();
      if (pty.current != null) { sinks.delete(pty.current); void invoke('pty_close', { id: pty.current }); }
      t.dispose();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-read the colours once the new theme is on <html>. The store's theme changes first and
  // App sets data-theme in its own effect, which runs after this component's, so reading the
  // CSS on the store change picked up the old theme's colours.
  useEffect(() => {
    const el = document.documentElement;
    const mo = new MutationObserver(() => { if (term.current) term.current.options.theme = themeFromCss(); });
    mo.observe(el, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  const termFont = usePrefs((p) => p.terminalFontSize);
  useEffect(() => {
    if (!term.current || term.current.options.fontSize === termFont) return;
    term.current.options.fontSize = termFont;
    if (shown.current) fit.current?.fit();
  }, [termFont]);
  useEffect(() => {
    if (!visible) return;
    const type = (s: string) => { if (pty.current == null) return false; void invoke('pty_write', { id: pty.current, data: s }); return true; };
    typeIntoVisible = type;
    // Text that arrived while no terminal was on screen ("Open in terminal" with the panel hidden).
    if (pending && type(pending)) pending = null;
    requestAnimationFrame(() => { try { fit.current?.fit(); } catch { /* */ } if (focusOnShow) term.current?.focus(); });
    // A hidden or closed terminal must not take the text: it would go to a shell no one sees, or one already closed.
    return () => { if (typeIntoVisible === type) typeIntoVisible = null; };
  }, [visible]);

  useEffect(() => {
    const on = () => {
      if (findTarget() !== id) return;
      if (finding) window.dispatchEvent(new Event('vx-terminal-find-focus'));
      else setFinding(true);
    };
    window.addEventListener('vx-terminal-find', on);
    return () => window.removeEventListener('vx-terminal-find', on);
  }, [id, finding]);

  return (
    <>
      {finding && visible && search && <FindBar search={search} onClose={() => { setFinding(false); term.current?.focus(); }} />}
      <div ref={host} className="vx-term-host" style={{ display: visible ? 'block' : 'none' }} />
    </>
  );
}

/** Browser preview: a pretend shell over the demo project, so the panel can be tried without the app. */
function fakeShell(t: XTerm) {
  const prompt = () => t.write('\x1b[32mtaskly\x1b[0m \x1b[2m$\x1b[0m ');
  t.writeln('\x1b[2mBrowser preview: a pretend shell. The desktop app runs your real one.\x1b[0m');
  prompt();
  let line = '';
  t.onData((d) => {
    for (const ch of d) {
      if (ch === '\r') {
        t.write('\r\n');
        const [cmd, ...args] = line.trim().split(/\s+/);
        const st = useStore.getState();
        const out: string[] = [];
        if (!cmd) { /* empty */ }
        else if (cmd === 'pwd') out.push('/Users/you/taskly');
        else if (cmd === 'ls') {
          const dir = (args[0] ?? '').replace(/\/$/, '');
          const names = new Set(st.tree.filter((p) => !dir || p.startsWith(dir + '/')).map((p) => p.slice(dir ? dir.length + 1 : 0).split('/')[0]));
          out.push([...names].sort().join('  '));
        } else if (cmd === 'cat' && args[0]) out.push(...(st.files[args[0]] ?? `cat: ${args[0]}: No such file`).split('\n'));
        else if (cmd === 'echo') out.push(args.join(' '));
        else if (cmd === 'clear') { t.clear(); }
        else if (cmd === 'git' && args[0] === 'status') out.push('On branch main', 'nothing to commit, working tree clean');
        else out.push(`${cmd}: runs in the desktop app`);
        out.forEach((l) => t.writeln(l));
        line = '';
        prompt();
      } else if (ch === '\x7f') {
        if (line) { line = line.slice(0, -1); t.write('\b \b'); }
      } else if (ch === '\x03') {
        t.write('^C\r\n'); line = ''; prompt();
      } else if (ch >= ' ') {
        line += ch; t.write(ch);
      }
    }
  });
}
