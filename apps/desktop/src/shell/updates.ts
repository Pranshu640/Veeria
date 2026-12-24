import { create } from 'zustand';
import { useTurns } from '../agent/turns';
import { isDemo } from '../core/bridge';
import { openExternal } from '../core/external';
import { usePrefs } from '../state/prefs';
import { dirtyPaths, useStore } from '../state/store';
import { saveWorkspace } from '../state/workspace';

/** `installs`: veeria can install it by itself; otherwise the person gets it from the page. */
export interface Update { version: string; url: string; installs: boolean }

interface UpdateState {
  update: Update | null;
  /** "unknown" until the first check; a failed check keeps the last answer. */
  state: 'unknown' | 'checking' | 'current' | 'failed';
  error?: string;
  install: 'idle' | 'downloading' | 'ready' | 'restarting' | 'failed';
  /** Percent downloaded. */
  progress: number;
  installError?: string;
}

export const useUpdate = create<UpdateState>(() => ({ update: null, state: 'unknown', install: 'idle', progress: 0 }));

const DAY_MS = 24 * 60 * 60 * 1000;

export async function checkForUpdate() {
  const { state, install } = useUpdate.getState();
  // A version that is being fetched or waits for its restart stays the one on offer.
  if (isDemo || state === 'checking' || (install !== 'idle' && install !== 'failed')) return;
  useUpdate.setState({ state: 'checking' });
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const update = await invoke<Update | null>('update_check');
    // A download that started meanwhile keeps the version it was started for.
    const { install } = useUpdate.getState();
    const kept = install !== 'idle' && install !== 'failed';
    useUpdate.setState({ ...(kept ? {} : { update }), state: 'current', error: undefined });
  } catch (e) {
    useUpdate.setState({ state: 'failed', error: String(e) });
  }
}

/** The next step towards the new version: download it, restart into it, or open its page. */
export function takeUpdate() {
  const { update, install } = useUpdate.getState();
  if (!update) return;
  if (install === 'ready') restartToUpdate();
  else if (!update.installs || install === 'failed') void openExternal(update.url);
  else void downloadUpdate();
}

export async function downloadUpdate() {
  const { install, update } = useUpdate.getState();
  if (!update || (install !== 'idle' && install !== 'failed')) return;
  useUpdate.setState({ install: 'downloading', progress: 0, installError: undefined });
  try {
    const { invoke, Channel } = await import('@tauri-apps/api/core');
    const progress = new Channel<number>();
    progress.onmessage = (p) => useUpdate.setState({ progress: p });
    const newer = await invoke<Update | null>('update_download', { version: update.version, progress });
    // Another version came out since this one was offered: offer that one, and let the person decide.
    useUpdate.setState(newer ? { update: newer, install: 'idle' } : { install: 'ready' });
  } catch (e) {
    useUpdate.setState({ install: 'failed', installError: String(e) });
  }
}

/** Restarts into the downloaded version. Unsaved files are asked about first. */
export function restartToUpdate() {
  if (useUpdate.getState().install !== 'ready') return;
  const files = dirtyPaths(useStore.getState());
  if (files.length) useStore.setState({ leaveAsk: { restart: true, files, go: restart } });
  else void restart();
}

async function restart() {
  // Work can start while the unsaved-files question is open. The update stays ready until it ends.
  if (Object.keys(useTurns.getState().turns).length) return;
  useUpdate.setState({ install: 'restarting' });
  saveWorkspace();
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('update_restart');
  } catch (e) {
    useUpdate.setState({ install: 'failed', installError: String(e) });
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
