import type { CheckTrust, ServerEvent, SettingsSnapshot } from '@veeria/contracts';
import { create } from 'zustand';
import { call, onEvent } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { useStore } from '../state/store';

// VEE-080: a check command that comes from the repository (.veeria/settings.json) never runs
// until the person trusts that exact command for this project. The core decides; this shows
// the command, folder and origin and records the answer. A changed command asks again.

interface TrustState {
  trust: CheckTrust | null;
  /** The project the trust question belongs to. */
  projectId: string | null;
  busy: boolean;
  error: string | null;
}

export const useCheckTrust = create<TrustState>(() => ({ trust: null, projectId: null, busy: false, error: null }));

const current = () => useStore.getState().project?.id;
/** Takes a snapshot only while its project is still the open one. */
const take = (pid: string, snap: SettingsSnapshot | undefined) => {
  if (pid !== current()) return;
  useCheckTrust.setState({ trust: snap?.checkTrust ?? null, projectId: pid, error: null });
};

async function refresh() {
  const pid = useStore.getState().project?.id;
  if (!pid || !useStore.getState().core) return useCheckTrust.setState({ trust: null, projectId: null });
  try {
    take(pid, (await call('settings_get', { projectId: pid })) as SettingsSnapshot);
  } catch { /* an older core: nothing to ask */ }
}

let wired = false;
export function wireCheckTrust() {
  if (wired) return;
  wired = true;
  window.addEventListener('veeria:project-opened', () => void refresh());
  // The last project's question must not stay up (or be answered) once another project is open.
  useStore.subscribe((s, prev) => {
    if (s.project?.id !== prev.project?.id) useCheckTrust.setState({ trust: null, projectId: null, error: null });
  });
  onEvent((ev: ServerEvent) => {
    if (ev.type !== 'settings.changed' || !ev.projectId) return;
    take(ev.projectId, ev.settings);
  });
  void refresh();
}

export async function answerCheckTrust(trust: boolean) {
  const { trust: t, projectId: pid } = useCheckTrust.getState();
  if (!pid || !t || pid !== current()) return;
  useCheckTrust.setState({ busy: true, error: null });
  try {
    take(pid, (await call('check_trust_set', { projectId: pid, command: t.command, trust })) as SettingsSnapshot);
  } catch (err) {
    useCheckTrust.setState({ error: String(err) });
  } finally {
    useCheckTrust.setState({ busy: false });
  }
}

export const originLabel = (t: CheckTrust) =>
  t.origin === 'file' ? 'this repository’s .veeria/settings.json' : t.origin === 'database' ? 'your settings for this project' : 'your default project settings';

/** Asks once per command, before the first run. */
export function CheckTrustPrompt() {
  const { trust, busy, error } = useCheckTrust();
  if (!trust || trust.state !== 'unknown') return null;
  return (
    <div className="vx-picker-scrim vx-fb-scrim">
      <div className="vx-fb card vx-trust" role="alertdialog" aria-modal="true" aria-labelledby="vx-trust-title">
        <div className="vx-fb-head">
          <Icon name="shield" size={15} />
          <strong id="vx-trust-title">Run this project’s check command?</strong>
        </div>
        <p className="muted">After each applied step veeria can run a check. This one comes from {originLabel(trust)}, so someone else may have written it. It runs with your permissions.</p>
        <dl className="vx-trust-facts">
          <dt>Command</dt><dd><code>{trust.command}</code></dd>
          <dt>Runs in</dt><dd><code>{trust.cwd}</code></dd>
          <dt>From</dt><dd>{originLabel(trust)}</dd>
        </dl>
        <p className="muted">veeria remembers your answer for this exact command in this project, and asks again if it changes.</p>
        {error && <p className="vx-trust-err" role="alert">{error}</p>}
        <div className="vx-trust-actions">
          <button className="btn sm" disabled={busy} onClick={() => void answerCheckTrust(false)}>Don’t run it</button>
          <button className="btn sm primary" disabled={busy} onClick={() => void answerCheckTrust(true)}>Trust and run</button>
        </div>
      </div>
    </div>
  );
}
