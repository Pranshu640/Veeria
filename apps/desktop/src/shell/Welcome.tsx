import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { Lumi, DeskLamp } from '../lumi/Lumi';
import { Icon } from './Icon';
import { recentProjects, forgetProject, openFolder, loadCoreRecent } from '../state/workspace';

/** First screen with the real core: pick a project folder. veeria runs git init if it is not a repository. */
export function Welcome() {
  const opening = useStore((s) => s.opening);
  const [localError, setError] = useState<string | null>(null);
  const storeError = useStore((s) => s.openError);
  const error = localError ?? storeError;
  const [recent, setRecent] = useState(recentProjects);
  useEffect(() => { void loadCoreRecent().then(setRecent); }, []);

  const open = (path?: string | null) => { setError(null); void openFolder(path); };

  return (
    <div className="vx-welcome">
      <div className="vx-welcome-scene" aria-hidden="true">
        <DeskLamp scale={6} />
        <Lumi mood={opening ? 'awake' : 'sleep'} scale={6} />
      </div>
      <h1 className="display">A second pair of eyes for your code</h1>
      <p className="soft">Open a project and ask veeria for a change. It plans, writes one file at a time and stops you only where your judgement matters.</p>
      <div className="vx-welcome-actions">
        <button className="btn primary" disabled={opening} onClick={() => open()}>
          <Icon name="folder" size={15} /> {opening ? 'Opening…' : 'Open a project folder'}
        </button>
      </div>
      {recent.length > 0 && (
        <div className="vx-recent">
          <div className="vx-recent-head muted">Recent</div>
          {recent.map((r) => (
            <div key={r.path} className="vx-recent-row">
              <button className="vx-recent-open" disabled={opening} onClick={() => open(r.path)} title={r.path}>
                <Icon name="folder" size={14} />
                <span className="vx-recent-name">{r.name}</span>
                <span className="mono muted vx-recent-path">{r.path.replace(/^\/(Users|home)\/[^/]+/, '~')}</span>
              </button>
              <button className="btn ghost icon xs" aria-label={`Remove ${r.name} from recent`} title="Remove from list" onClick={() => { forgetProject(r.path); setRecent(recentProjects()); }}>
                <Icon name="close" size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {error && <p className="vx-welcome-error">{error}</p>}
      <p className="muted vx-welcome-foot">Free models work out of the box through OpenCode. Not a git repository yet? veeria runs git init for you.</p>
    </div>
  );
}
