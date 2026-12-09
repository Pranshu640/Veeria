import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';
import { TASKLY_FILES } from '../demo/taskly';
import { openFolder } from '../state/workspace';
import { call } from '../core/bridge';
import type { ProjectSettings } from '@veeria/contracts';
import { create } from 'zustand';

/** Set by Help > Show onboarding; first runs open it on their own. */
export const useOnboarding = create<{ open: boolean }>(() => ({ open: false }));

/** True for the onboarding sample project (written under the app's data folder). */
export function isSample(root?: string | null) {
  return !!root && /[\\/]sample[\\/]taskly$/.test(root);
}

/** Writes the sample project (once) and opens it. */
export async function openSample(fresh = false) {
  const { invoke } = await import('@tauri-apps/api/core');
  const files = Object.fromEntries(Object.entries(TASKLY_FILES).filter(([, t]) => t !== ''));
  files['README.md'] ??= '# taskly\n\nA small Express API with a React page, used to try veeria.\n';
  const root = (await invoke('sample_create', { name: 'taskly', files, fresh })) as string;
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
