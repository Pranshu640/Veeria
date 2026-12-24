import { create } from 'zustand';
import { useStore } from './store';

/**
 * App-wide preferences. With the core, the keys in CORE_KEYS live in veeria.db
 * (settings_get/update, see settingsSync.ts); localStorage stays as a boot cache so
 * the first frame has the right theme. The rest are UI-only and stay in localStorage.
 */
export interface Prefs {
  themeMode: 'light' | 'dark' | 'system';
  editorFontSize: number;
  wordWrap: boolean;
  /** Format JS/TS and Python files with their language server when saving. */
  formatOnSave: boolean;
  minimap: boolean;
  terminalFontSize: number;
  /** Shell for new terminals; empty means the login shell ($SHELL). */
  terminalShell: string;
  /** New threads start in Coach mode. */
  coachByDefault: boolean;
  /** Steps with only routine changes apply on their own; risky ones still wait for you. */
  fastRoutine: boolean;
  /** Offer to catch you up on unread functions after a task and before a commit. */
  catchUpHints: boolean;
  /** First-run onboarding finished or skipped. */
  onboarded: boolean;
  /** How much to review, chosen in onboarding; applied once to each project that has no choice yet. */
  reviewStyle: 'balanced' | 'careful' | 'everything-shown';
  explanationDepth: 'brief' | 'detailed';
  /** Show veeria's first-task tips in the agent panel. */
  tips: boolean;
  /** Which models veeria offers (VEE-092): free compute, your API keys, or your coding plan. */
  modelMode: 'free' | 'premium' | 'sub';
  /** Agent mode: chat in the middle, a live briefing on the right. Editor mode: the IDE. */
  layout: 'editor' | 'agent';
  /** A system notification (and the dock badge) when a thread needs you while veeria is in the background. */
  notifyWhenAway: boolean;
  /** Ask GitHub once a day whether a newer veeria is out. */
  checkForUpdates: boolean;
}

const KEY = 'veeria.prefs';

export const DEFAULT_PREFS: Prefs = {
  themeMode: 'light',
  editorFontSize: 13,
  wordWrap: false,
  formatOnSave: false,
  minimap: false,
  terminalFontSize: 12.5,
  terminalShell: '',
  coachByDefault: false,
  fastRoutine: false,
  catchUpHints: true,
  onboarded: false,
  reviewStyle: 'balanced',
  explanationDepth: 'brief',
  tips: true,
  modelMode: 'free',
  layout: 'editor',
  notifyWhenAway: true,
  checkForUpdates: true,
};

function load(): Prefs {
  if (typeof localStorage === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>;
    // Older builds kept only the theme, under its own key.
    const legacy = localStorage.getItem('veeria.theme');
    const themeMode = raw.themeMode ?? (legacy === 'dark' ? 'dark' : DEFAULT_PREFS.themeMode);
    return { ...DEFAULT_PREFS, ...raw, themeMode };
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Prefs the core keeps in veeria.db (AppSettings). */
export const CORE_KEYS = ['themeMode', 'editorFontSize', 'wordWrap', 'minimap', 'terminalFontSize', 'terminalShell', 'coachByDefault'] as const;
export type CoreKey = (typeof CORE_KEYS)[number];

/** Set by settingsSync when the core is on: sends changed core keys to veeria.db. */
let pushToCore: ((p: Prefs) => void) | null = null;
export function setCorePush(fn: ((p: Prefs) => void) | null) { pushToCore = fn; }

interface PrefsState extends Prefs {
  setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void;
  reset(): void;
  /** Takes values that came from the core, without sending them back. */
  fromCore(values: Partial<Prefs>): void;
}

export const usePrefs = create<PrefsState>((set, get) => ({
  ...load(),
  setPref(key, value) {
    set({ [key]: value } as Partial<Prefs>);
    persist(get());
    if (key === 'themeMode') applyTheme();
    if ((CORE_KEYS as readonly string[]).includes(key)) pushToCore?.(get());
  },
  reset() {
    // Resetting appearance should not bring onboarding back.
    set({ ...DEFAULT_PREFS, onboarded: get().onboarded });
    persist(get());
    applyTheme();
    pushToCore?.(get());
  },
  fromCore(values) {
    set(values);
    persist(get());
    applyTheme();
  },
}));

function persist(p: Prefs) {
  const out = Object.fromEntries((Object.keys(DEFAULT_PREFS) as (keyof Prefs)[]).map((k) => [k, p[k]]));
  localStorage.setItem(KEY, JSON.stringify(out));
}

const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

/** The theme the mode resolves to right now. */
export function resolvedTheme(mode = usePrefs.getState().themeMode): 'light' | 'dark' {
  if (mode === 'system') return media?.matches ? 'dark' : 'light';
  return mode;
}

export function applyTheme() {
  const t = resolvedTheme();
  if (useStore.getState().theme !== t) useStore.getState().setTheme(t);
}

/** Flips light and dark from the title bar or palette; leaves "system" for an explicit mode. */
export function toggleTheme() {
  usePrefs.getState().setPref('themeMode', useStore.getState().theme === 'light' ? 'dark' : 'light');
}

/** New threads start in the mode Settings names. */
function syncMode() {
  const m = usePrefs.getState().coachByDefault ? 'coach' : 'review';
  if (useStore.getState().defaultMode !== m) useStore.setState({ defaultMode: m });
}
usePrefs.subscribe(syncMode);
syncMode();

media?.addEventListener('change', () => usePrefs.getState().themeMode === 'system' && applyTheme());
applyTheme();
