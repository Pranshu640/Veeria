import { useState } from 'react';
import { useStore } from '../state/store';
import { Lumi, DeskLamp } from '../lumi/Lumi';
import { Icon } from './Icon';

/** First screen with the real core: pick a project folder. veeria runs git init if it is not a repository. */
export function Welcome() {
  const opening = useStore((s) => s.opening);
  const [localError, setError] = useState<string | null>(null);
  const storeError = useStore((s) => s.openError);
  const error = localError ?? storeError;
  const last = localStorage.getItem('veeria.lastProject');

  const open = async (path?: string | null) => {
    setError(null);
    let root = path;
    if (!root) {
      const { open: pick } = await import('@tauri-apps/plugin-dialog');
      const picked = await pick({ directory: true, multiple: false, title: 'Open a project folder' });
      root = typeof picked === 'string' ? picked : null;
    }
    if (!root) return;
    try {
      await useStore.getState().openProject(root);
    } catch {
      // shown from the store
    }
  };

  return (
    <div className="vx-welcome">
      <div className="vx-welcome-scene" aria-hidden="true">
        <DeskLamp scale={6} />
        <Lumi mood={opening ? 'awake' : 'sleep'} scale={6} />
      </div>
      <h1 className="display">A second pair of eyes for your code</h1>
      <p className="soft">Open a project and ask lumi for a change. It plans, writes one file at a time and stops you only where your judgement matters.</p>
      <div className="vx-welcome-actions">
        <button className="btn primary" disabled={opening} onClick={() => open()}>
          <Icon name="folder" size={15} /> {opening ? 'Opening…' : 'Open a project folder'}
        </button>
        {last && (
          <button className="btn" disabled={opening} onClick={() => open(last)}>
            Reopen <span className="mono">{last.split(/[\\/]/).pop()}</span>
          </button>
        )}
      </div>
      {error && <p className="vx-welcome-error">{error}</p>}
      <p className="muted vx-welcome-foot">Free models work out of the box through OpenCode. Not a git repository yet? veeria runs git init for you.</p>
    </div>
  );
}
