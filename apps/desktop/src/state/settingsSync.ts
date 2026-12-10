import type { AppSettings, ServerEvent, SettingsSnapshot } from '@veeria/contracts';
import { call, onEvent } from '../core/bridge';
import { log } from './log';
import { CORE_KEYS, setCorePush, usePrefs, type Prefs } from './prefs';
import { useStore } from './store';

// App preferences live in veeria.db once the core is on (VEE-020 T7).
// First run with a core that has settings: the prefs kept in localStorage so far go up once,
// so nobody loses their theme. After that the core is the source and localStorage is a boot cache.

const MIGRATED = 'veeria.prefsMigrated';

/** The last app settings the core sent; keeps fields the UI doesn't edit (projectDefaults). */
let last: AppSettings | null = null;

function toPrefs(app: AppSettings): Partial<Prefs> {
  return {
    themeMode: app.themeMode,
    editorFontSize: app.editorFontSize,
    wordWrap: app.wordWrap,
    minimap: app.minimap,
    terminalFontSize: app.terminalFontSize,
    terminalShell: app.terminalShell ?? '',
    coachByDefault: app.coachByDefault,
  };
}

function toApp(p: Prefs): AppSettings {
  const app: AppSettings = {
    ...(last ?? {}),
    themeMode: p.themeMode,
    editorFontSize: p.editorFontSize,
    wordWrap: p.wordWrap,
    minimap: p.minimap,
    terminalFontSize: p.terminalFontSize,
    coachByDefault: p.coachByDefault,
  } as AppSettings;
  if (p.terminalShell.trim()) app.terminalShell = p.terminalShell.trim();
  else delete app.terminalShell;
  return app;
}

function same(a: Partial<Prefs>, b: Prefs) {
  return CORE_KEYS.every((k) => a[k] === undefined || a[k] === b[k]);
}

let timer: ReturnType<typeof setTimeout> | undefined;
function push(p: Prefs) {
  // Steppers fire on every click: send the last value once things settle.
  clearTimeout(timer);
  timer = setTimeout(async () => {
    try {
      const snap = (await call('settings_update', { projectId: null, app: toApp(p), project: null })) as SettingsSnapshot;
      last = snap.app;
    } catch (err) {
      log('app', 'error', `Couldn't save preferences to veeria.db: ${String(err)}`);
    }
  }, 250);
}

function take(snap: SettingsSnapshot) {
  last = snap.app;
  const next = toPrefs(snap.app);
  if (!same(next, usePrefs.getState())) usePrefs.getState().fromCore(next);
}

export async function wireSettings() {
  if (!useStore.getState().core) return;
  let snap: SettingsSnapshot;
  try {
    snap = (await call('settings_get', { projectId: null })) as SettingsSnapshot;
  } catch {
    return; // An older core without settings: prefs stay in localStorage.
  }
  if (!localStorage.getItem(MIGRATED)) {
    last = snap.app;
    localStorage.setItem(MIGRATED, '1');
    if (localStorage.getItem('veeria.prefs')) push(usePrefs.getState());
    else take(snap);
  } else {
    take(snap);
  }
  setCorePush(push);
  onEvent((ev: ServerEvent) => {
    if (ev.type !== 'settings.changed') return;
    if (!ev.projectId) return take(ev.settings);
    // A project's settings changed (for example settings.json edited by hand): show them.
    const s = useStore.getState();
    if (s.project?.id === ev.projectId && ev.settings.project) useStore.setState({ settings: ev.settings.project });
  });
}
