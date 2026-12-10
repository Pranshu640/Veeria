import type { ClientCalls, LogLine as LogLineWire, ServerEvent } from '@veeria/contracts';
import { EVENT_CHANNEL } from '@veeria/contracts';
import { createDemoEngine } from '../demo/engine';
import { backfill, log } from '../state/log';

// The one path between the UI and the veeria core.
// With the core (Tauri + tauri-plugin-veeria) it invokes "plugin:veeria|<command>" and listens to "veeria://event".
// In a plain browser tab (UI work, screenshots) it runs the scripted demo engine.
// Set VITE_VEERIA_DEMO=1 to run the demo inside Tauri too.

type Listener = (ev: ServerEvent) => void;
const listeners = new Set<Listener>();
let deltas = 0;
const emit = (ev: ServerEvent) => {
  // agent.delta arrives per token; the log notes the stream, not every piece.
  if (ev.type === 'agent.delta') { if (deltas++ === 0) log('core', 'info', '← agent.delta (streaming)'); }
  // The engine's and OpenCode's own log lines get their own channels, not an event line each.
  else if (ev.type === 'log.line') log(ev.line.source, ev.line.level, redact(ev.line.text), ev.line.at);
  else { deltas = 0; log('core', ev.type.includes('error') || ev.type.includes('failed') ? 'error' : 'info', `← ${ev.type} ${brief(ev)}`); }
  listeners.forEach((l) => l(ev));
};

/** Keys never reach the Output panel, even when a provider echoes one in an error. */
function redact(text: string) {
  return text.replace(/\b(sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9]{8,}|(?:api[_-]?key|token|secret|authorization)["'=: ]+(?:Bearer )?)[A-Za-z0-9._-]{8,}/gi, (m, p) => (p.startsWith('sk-') || p.startsWith('gsk_') ? p.slice(0, 4) + '••••' : p + '••••'));
}

/** Fills the Output panel with what the core logged before this window was listening. */
export async function loadRecentLog() {
  if (!useCore) return;
  try {
    const lines = (await call('log_recent', { projectId: null })) as LogLineWire[];
    backfill(lines.map((l) => ({ at: l.at, channel: l.source, level: l.level, text: redact(l.text) })));
  } catch { /* an older core without log_recent */ }
}

function brief(v: unknown): string {
  const s = JSON.stringify(v, (k, x) => (k === 'type' ? undefined : /key|token|secret|password/i.test(k) && typeof x === 'string' ? '••••' : typeof x === 'string' && x.length > 120 ? x.slice(0, 120) + '…' : x));
  return s && s.length > 300 ? s.slice(0, 300) + '…' : s ?? '';
}

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const useCore = inTauri && import.meta.env.VITE_VEERIA_DEMO !== '1';
const demo = useCore ? null : createDemoEngine(emit);

if (useCore) {
  void import('@tauri-apps/api/event').then(({ listen }) => listen<ServerEvent>(EVENT_CHANNEL, (e) => emit(e.payload)));
}

export function onEvent(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function call<K extends keyof ClientCalls>(name: K, args: ClientCalls[K]): Promise<unknown> {
  const t0 = performance.now();
  const quiet = name === 'fs_read';
  try {
    let r: unknown;
    if (demo) r = await demo.call(name, args);
    else {
      const { invoke } = await import('@tauri-apps/api/core');
      r = await invoke(`plugin:veeria|${name}`, args as Record<string, unknown>);
    }
    if (!quiet) log('core', 'info', `→ ${name} ${brief(args)} (${Math.round(performance.now() - t0)} ms)`);
    return r;
  } catch (err) {
    log('core', 'error', `→ ${name} ${brief(args)} failed: ${String(err)}`);
    throw err;
  }
}

export const isDemo = !useCore;
export const isTauri = inTauri;
