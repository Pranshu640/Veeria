import { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm, type ITheme } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { useStore } from '../state/store';
import { isTauri, isDemo } from '../core/bridge';
import { Icon } from '../shell/Icon';

type PtyEvent = { id: number; data?: string; exit?: boolean };
type Tab = { key: number; title: string };

// One listener for all terminals; each terminal registers its pty id here.
const sinks = new Map<number, (ev: PtyEvent) => void>();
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
  await listen<PtyEvent>('veeria://pty', (e) => sinks.get(e.payload.id)?.(e.payload));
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

export function TerminalPanel() {
  const open = useStore((s) => s.termOpen);
  const height = useStore((s) => s.termHeight);
  const [tabs, setTabs] = useState<Tab[]>([{ key: 1, title: 'zsh' }]);
  const [active, setActive] = useState(1);
  const seq = useRef(1);

  const add = () => {
    const key = ++seq.current;
    setTabs((t) => [...t, { key, title: 'shell' }]);
    setActive(key);
  };
  const close = (key: number) => {
    setTabs((t) => {
      const next = t.filter((x) => x.key !== key);
      if (next.length === 0) useStore.getState().setTerm(false);
      if (active === key && next.length) setActive(next[next.length - 1].key);
      return next.length ? next : [{ key: ++seq.current, title: 'shell' }];
    });
  };
  useEffect(() => {
    if (open && tabs.length === 0) add();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="vx-term" style={{ height, display: open ? 'flex' : 'none' }} aria-label="Terminal">
      <Resizer />
      <div className="vx-term-bar">
        <span className="vx-term-label">Terminal</span>
        <div className="vx-term-tabs" role="tablist">
          {tabs.map((t, i) => (
            <div key={t.key} role="tab" aria-selected={t.key === active} className={`vx-term-tab ${t.key === active ? 'on' : ''}`} onClick={() => setActive(t.key)}>
              <span className="mono">{i + 1}</span> {t.title}
              <button className="vx-tab-x" aria-label="Kill terminal" onClick={(e) => { e.stopPropagation(); close(t.key); }}><Icon name="close" size={11} /></button>
            </div>
          ))}
        </div>
        <button className="btn ghost icon sm" aria-label="New terminal" title="New terminal" onClick={add}><Icon name="plus" size={14} /></button>
        <span style={{ flex: 1 }} />
        <span className="muted vx-term-hint"><kbd>⌃`</kbd> toggles</span>
        <button className="btn ghost icon sm" aria-label="Hide terminal" onClick={() => useStore.getState().setTerm(false)}><Icon name="chevd" size={14} /></button>
      </div>
      <div className="vx-term-body">
        {tabs.map((t) => (
          <Term key={t.key} visible={open && t.key === active} onTitle={(title) => setTabs((ts) => ts.map((x) => (x.key === t.key ? { ...x, title } : x)))} />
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

function Term({ visible, onTitle }: { visible: boolean; onTitle: (t: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const term = useRef<XTerm | null>(null);
  const fit = useRef<FitAddon | null>(null);
  const pty = useRef<number | null>(null);
  const theme = useStore((s) => s.theme);
  const root = useStore((s) => s.project?.rootPath);
  const shown = useRef(visible);
  shown.current = visible;

  useEffect(() => {
    const t = new XTerm({
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace',
      fontSize: 12.5,
      lineHeight: 1.3,
      cursorBlink: true,
      allowProposedApi: true,
      scrollback: 5000,
      theme: themeFromCss(),
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current!);
    term.current = t;
    fit.current = f;
    t.onTitleChange((s) => onTitle(s.split(/[:/\\]/).pop()?.trim() || 'shell'));
    let disposed = false;

    if (!isTauri || isDemo) {
      t.writeln('\x1b[2mThe terminal runs in the veeria desktop app. This is the browser preview.\x1b[0m');
    } else {
      void (async () => {
        await listenPty();
        try { f.fit(); } catch { /* hidden */ }
        const id = await invoke<number>('pty_open', { cwd: root ?? '.', cols: t.cols, rows: t.rows });
        if (disposed) { void invoke('pty_close', { id }); return; }
        pty.current = id;
        sinks.set(id, (ev) => {
          if (ev.data) t.write(ev.data);
          if (ev.exit) { t.writeln('\r\n\x1b[2m[process exited]\x1b[0m'); pty.current = null; }
        });
        t.onData((d) => { if (pty.current != null) void invoke('pty_write', { id: pty.current, data: d }); });
        if (pending && shown.current) { void invoke('pty_write', { id, data: pending }); pending = null; }
        t.onResize(({ cols, rows }) => { if (pty.current != null) void invoke('pty_resize', { id: pty.current, cols, rows }); });
      })().catch((err) => t.writeln(`\x1b[31mCouldn't start a shell: ${String(err)}\x1b[0m`));
    }
    const ro = new ResizeObserver(() => { try { if (host.current?.offsetParent) f.fit(); } catch { /* hidden */ } });
    ro.observe(host.current!);
    return () => {
      disposed = true;
      ro.disconnect();
      if (pty.current != null) { sinks.delete(pty.current); void invoke('pty_close', { id: pty.current }); }
      t.dispose();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (term.current) term.current.options.theme = themeFromCss();
  }, [theme]);
  useEffect(() => {
    if (!visible) return;
    typeIntoVisible = (s) => { if (pty.current == null) return false; void invoke('pty_write', { id: pty.current, data: s }); return true; };
    requestAnimationFrame(() => { try { fit.current?.fit(); } catch { /* */ } term.current?.focus(); });
  }, [visible]);

  return <div ref={host} className="vx-term-host" style={{ display: visible ? 'block' : 'none' }} />;
}
