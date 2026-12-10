import { create } from 'zustand';
import { useStore } from './store';

/**
 * App-wide preferences. They live in localStorage until the core's veeria.db
 * settings scope (VEE-020 T1/T2) lands, then they move there unchanged.
 */
export interface Prefs {
  themeMode: 'light' | 'dark' | 'system';
  editorFontSize: number;
  wordWrap: boolean;
  minimap: boolean;
  terminalFontSize: number;
  /** First-run onboarding finished or skipped. */
  onboarded: boolean;
  /** How much to review, chosen in onboarding; applied once to each project that has no choice yet. */
  reviewStyle: 'balanced' | 'careful' | 'everything-shown';
  explanationDepth: 'brief' | 'detailed';
  /** Show veeria's first-task tips in the agent panel. */
  tips: boolean;
}

const KEY = 'veeria.prefs';

export const DEFAULT_PREFS: Prefs = {
  themeMode: 'light',
  editorFontSize: 13,
  wordWrap: false,
  minimap: false,
  terminalFontSize: 12.5,
  onboarded: false,
  reviewStyle: 'balanced',
  explanationDepth: 'brief',
  tips: true,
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

interface PrefsState extends Prefs {
  setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void;
  reset(): void;
}

export const usePrefs = create<PrefsState>((set, get) => ({
  ...load(),
  setPref(key, value) {
    set({ [key]: value } as Partial<Prefs>);
    persist(get());
    if (key === 'themeMode') applyTheme();
  },
  reset() {
    // Resetting appearance should not bring onboarding back.
    set({ ...DEFAULT_PREFS, onboarded: get().onboarded });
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

media?.addEventListener('change', () => usePrefs.getState().themeMode === 'system' && applyTheme());
applyTheme();
