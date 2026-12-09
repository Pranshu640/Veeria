import type { ClientCalls, ServerEvent } from '@veeria/contracts';
import { EVENT_CHANNEL } from '@veeria/contracts';
import { createDemoEngine } from '../demo/engine';

// The one path between the UI and the veeria core.
// With the core (Tauri + tauri-plugin-veeria) it invokes "plugin:veeria|<command>" and listens to "veeria://event".
// Otherwise (a plain browser tab, or Tauri before the plugin is wired in) it runs the scripted demo engine.
// Set VITE_VEERIA_CORE=1 to talk to the real core.

type Listener = (ev: ServerEvent) => void;
const listeners = new Set<Listener>();
const emit = (ev: ServerEvent) => listeners.forEach((l) => l(ev));

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const useCore = inTauri && import.meta.env.VITE_VEERIA_CORE === '1';
const demo = useCore ? null : createDemoEngine(emit);

if (useCore) {
  void import('@tauri-apps/api/event').then(({ listen }) => listen<ServerEvent>(EVENT_CHANNEL, (e) => emit(e.payload)));
}

export function onEvent(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function call<K extends keyof ClientCalls>(name: K, args: ClientCalls[K]): Promise<unknown> {
  if (demo) return demo.call(name, args);
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(`plugin:veeria|${name}`, args as Record<string, unknown>);
}

export const isDemo = !useCore;
export const isTauri = inTauri;
