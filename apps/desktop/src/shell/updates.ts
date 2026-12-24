import { create } from 'zustand';
import { isDemo } from '../core/bridge';
import { usePrefs } from '../state/prefs';

export interface Update { version: string; url: string }

/** "unknown" until the first check; a failed check keeps the last answer. */
export const useUpdate = create<{ update: Update | null; state: 'unknown' | 'checking' | 'current' | 'failed'; error?: string }>(() => ({ update: null, state: 'unknown' }));

const DAY_MS = 24 * 60 * 60 * 1000;

export async function checkForUpdate() {
  if (isDemo || useUpdate.getState().state === 'checking') return;
  useUpdate.setState({ state: 'checking' });
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    useUpdate.setState({ update: await invoke<Update | null>('update_check'), state: 'current', error: undefined });
  } catch (e) {
    useUpdate.setState({ state: 'failed', error: String(e) });
  }
}

let wired = false;
/** Looks once after start and once a day, unless the person turned it off. */
export function wireUpdates() {
  if (wired) return;
  wired = true;
  const look = () => { if (usePrefs.getState().checkForUpdates) void checkForUpdate(); };
  // Not while the app is still drawing its first screen.
  setTimeout(look, 10_000);
  setInterval(look, DAY_MS);
}

// The browser demo's smoke script sets a version here.
if (isDemo) Object.assign(window, { __update: useUpdate });
