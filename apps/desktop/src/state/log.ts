import { create } from 'zustand';

/** The Output panel's lines: calls into the core, events back, and the app's own warnings. */
export interface LogLine {
  n: number;
  at: number;
  channel: 'core' | 'app';
  level: 'info' | 'warn' | 'error';
  text: string;
}

const MAX = 2000;
let n = 0;

export const useLog = create<{ lines: LogLine[] }>(() => ({ lines: [] }));

let queue: LogLine[] = [];
let scheduled = false;

export function log(channel: LogLine['channel'], level: LogLine['level'], text: string) {
  queue.push({ n: ++n, at: Date.now(), channel, level, text: text.length > 2000 ? text.slice(0, 2000) + ' …' : text });
  if (scheduled) return;
  scheduled = true;
  // Batched, so a burst of events is one render.
  setTimeout(() => {
    scheduled = false;
    const add = queue;
    queue = [];
    useLog.setState((s) => {
      const lines = s.lines.concat(add);
      return { lines: lines.length > MAX ? lines.slice(lines.length - MAX) : lines };
    });
  }, 50);
}

export function clearLog() {
  useLog.setState({ lines: [] });
}

// The app's own warnings and errors land here too.
if (typeof window !== 'undefined') {
  const orig = { warn: console.warn.bind(console), error: console.error.bind(console) };
  console.warn = (...a: unknown[]) => { orig.warn(...a); log('app', 'warn', a.map(String).join(' ')); };
  console.error = (...a: unknown[]) => { orig.error(...a); log('app', 'error', a.map(String).join(' ')); };
  window.addEventListener('error', (e) => log('app', 'error', `${e.message} (${e.filename?.split('/').pop()}:${e.lineno})`));
  window.addEventListener('unhandledrejection', (e) => log('app', 'error', `Unhandled: ${String(e.reason)}`));
}
