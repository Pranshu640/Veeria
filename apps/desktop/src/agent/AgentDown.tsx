import { useState } from 'react';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { useStore } from '../state/store';

/** Shown in the agent panel when OpenCode could not start; the rest of veeria still works (VEE-082). */
export function AgentDown() {
  const error = useStore((s) => s.agentError);
  const [busy, setBusy] = useState(false);
  if (!error) return null;
  const retry = async () => {
    const pid = useStore.getState().project?.id;
    if (!pid) return;
    setBusy(true);
    try {
      await call('agent_start', { projectId: pid });
      useStore.setState({ agentError: null });
      void useStore.getState().loadModels();
    } catch (err) {
      useStore.setState({ agentError: String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vx-agent-down" role="alert">
      <Icon name="ask" size={14} />
      <div>
        <strong>The agent didn’t start.</strong> You can still edit, search and use source control.
        <div className="muted mono vx-agent-down-err">{error}</div>
      </div>
      <button className="btn sm primary" disabled={busy} onClick={() => void retry()}>{busy ? 'Starting…' : 'Retry'}</button>
    </div>
  );
}
