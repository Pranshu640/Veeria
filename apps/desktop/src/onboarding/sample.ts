import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';
import { openFolder } from '../state/workspace';
import { call } from '../core/bridge';
import type { ProjectSettings } from '@veeria/contracts';
import { create } from 'zustand';
import gitignore from '../../sample/taskly/.gitignore?raw';

/** Set by Help > Show onboarding; first runs open it on their own. */
export const useOnboarding = create<{ open: boolean }>(() => ({ open: false }));

/** True for the onboarding sample project (written under the app's data folder). */
export function isSample(root?: string | null) {
  return !!root && /[\\/]sample[\\/]taskly$/.test(root);
}

// The sample project lives in apps/desktop/sample/taskly as real files (VEE-081): no
// dependencies, working tests (`npm test` is `node --test`), a .gitignore and a lockfile, so
// Git is clean after setup and "Run the tests" works on a machine with only Node installed.
const RAW = import.meta.glob('../../sample/taskly/**/*', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
const PREFIX = '../../sample/taskly/';

/** The sample's files, by project-relative path. */
export const SAMPLE_FILES: Record<string, string> = {
  ...Object.fromEntries(Object.entries(RAW).map(([k, v]) => [k.slice(PREFIX.length), v])),
  // Globs skip dotfiles.
  '.gitignore': gitignore,
};

/** Bumped whenever the sample changes; an older copy on disk is backed up and replaced. */
export const SAMPLE_VERSION = 2;

/** Writes the sample project (once per version) and opens it. `fresh` resets it, keeping a backup. */
export async function openSample(fresh = false) {
  const { invoke } = await import('@tauri-apps/api/core');
  const root = (await invoke('sample_create', { name: 'taskly', files: SAMPLE_FILES, fresh, version: SAMPLE_VERSION })) as string;
  await openFolder(root);
}

const STYLE: Record<'balanced' | 'careful' | 'everything-shown', Pick<ProjectSettings, 'autoApplyMechanical' | 'reviewEverything'>> = {
  balanced: { autoApplyMechanical: true, reviewEverything: false },
  careful: { autoApplyMechanical: false, reviewEverything: true },
  'everything-shown': { autoApplyMechanical: false, reviewEverything: false },
};

/**
 * The review style picked in onboarding becomes each project's starting point: applied once,
 * and only to a project whose review settings are still the defaults.
 */
async function applyDefaults() {
  const st = useStore.getState();
  const p = usePrefs.getState();
  const s = st.settings;
  if (!st.project || !s || !p.onboarded || !st.core) return;
  const key = `veeria.defaultsApplied:${st.project.rootPath}`;
  if (localStorage.getItem(key)) return;
  localStorage.setItem(key, '1');
  const untouched = s.autoApplyMechanical === true && s.reviewEverything === false && s.explanationDepth === 'brief';
  const want = { ...STYLE[p.reviewStyle], explanationDepth: p.explanationDepth };
  if (!untouched || (want.autoApplyMechanical && !want.reviewEverything && want.explanationDepth === 'brief')) return;
  try {
    const saved = (await call('project_settings_update', { projectId: st.project.id, settings: { ...s, ...want } })) as ProjectSettings;
    useStore.setState({ settings: saved });
  } catch (e) {
    console.warn('veeria: could not apply review defaults', e);
  }
}

export function wireOnboardingDefaults() {
  window.addEventListener('veeria:project-opened', () => void applyDefaults());
}
