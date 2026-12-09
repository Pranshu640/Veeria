import type { ClientCalls, ServerEvent } from '@veeria/contracts';
import { EVENT_CHANNEL } from '@veeria/contracts';
import { createDemoEngine } from '../demo/engine';

// The one path between the UI and the veeria core.
// Inside Tauri it calls the veeria plugin and listens to "veeria://event".
// In a plain browser tab (UI development, screenshots) it runs the scripted demo engine.

type Listener = (ev: ServerEvent) => void;
const listeners = new Set<Listener>();
const emit = (ev: ServerEvent) => listeners.forEach((l) => l(ev));

const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const demo = inTauri ? null : createDemoEngine(emit);

if (inTauri) {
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

export const isDemo = !inTauri;
