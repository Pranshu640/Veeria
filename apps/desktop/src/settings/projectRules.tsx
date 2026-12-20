import { useStore } from '../state/store';
import { Icon } from '../shell/Icon';

/** Rules files veeria gives the agent, in its order (crates/veeria-engine/src/rules.rs). */
export const RULES_FILES = ['.veeria/guidelines.md', 'AGENTS.md', 'CLAUDE.md'];

/** The project's rules files that exist, each opening in the editor. */
export function ProjectRulesFiles() {
  const tree = useStore((s) => s.tree);
  const found = RULES_FILES.filter((f) => tree.includes(f));
  if (!found.length) return <span className="muted" data-testid="rules-files">None yet</span>;
  return (
    <span className="vx-rules-files" data-testid="rules-files" style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}>
      {found.map((f) => (
        <button key={f} className="btn sm ghost mono" onClick={() => useStore.getState().open(f)} title={`Open ${f}`}>
          <Icon name="file-text" size={12} /> {f}
        </button>
      ))}
    </span>
  );
}
