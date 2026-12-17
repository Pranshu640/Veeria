import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { COMMANDS, keysOf, showChord, chordOf, normChord, setOverride, isOverridden, onKeysChange, conflicts, recorder, type Command } from './registry';
import { Icon } from '../shell/Icon';

const subscribe = (fn: () => void) => { const off = onKeysChange(fn); return () => { off(); }; };
let version = 0;
onKeysChange(() => { version++; });

/** Every command with its shortcut. Click a shortcut to record a new one. */
export function ShortcutsView() {
  useSyncExternalStore(subscribe, () => version);
  const [q, setQ] = useState('');
  const [rec, setRec] = useState<string | null>(null);
  const clash = conflicts();

  useEffect(() => {
    recorder.on = !!rec;
    if (!rec) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { setRec(null); return; }
      const chord = chordOf(e);
      if (!chord) return; // a modifier on its own
      setOverride(rec, [chord]);
      setRec(null);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { recorder.on = false; window.removeEventListener('keydown', onKey, true); };
  }, [rec]);

  const rows = useMemo(() => {
    const n = q.trim().toLowerCase();
    const list = COMMANDS.filter((c) => !c.id.startsWith('go.tab') || c.id === 'go.tab1');
    if (!n) return list;
    return list.filter((c) => `${c.title} ${c.category} ${keysOf(c).map(showChord).join(' ')} ${keysOf(c).join(' ')}`.toLowerCase().includes(n));
  }, [q, version]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="vx-settings">
      <div className="vx-settings-inner">
        <header className="vx-settings-head">
          <h1 className="display">Keyboard shortcuts</h1>
          <span className="muted">Click a shortcut to change it. Esc cancels.</span>
        </header>
        <div className="vx-set-search">
          <Icon name="search" size={14} />
          <input className="vx-input" autoFocus placeholder="Search by name or keys" value={q} spellCheck={false} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="vx-keys">
          {rows.map((c) => <Row key={c.id} c={c} recording={rec === c.id} onRecord={() => setRec(c.id)} clash={keysOf(c).some((k) => clash.has(normChord(k)))} />)}
          {!rows.length && <p className="muted">No command matches “{q}”.</p>}
        </div>
        <p className="muted vx-keys-foot">{showChord('mod+alt+1')} to {showChord('mod+alt+9')} jump to a tab. In review: J and K move between changes, A accepts, R rejects, Enter confirms a function, ? asks veeria, E edits.</p>
      </div>
    </div>
  );
}

function Row({ c, recording, onRecord, clash }: { c: Command; recording: boolean; onRecord: () => void; clash: boolean }) {
  const keys = keysOf(c);
  return (
    <div className="vx-keys-row">
      <div className="vx-keys-name">
        <span>{c.id === 'go.tab1' ? 'Go to tab 1 to 9' : c.title}</span>
        <span className="muted">{c.category}</span>
      </div>
      <button className={`vx-keys-chord ${recording ? 'rec' : ''}`} onClick={onRecord} title={clash ? 'Another command uses this shortcut' : 'Change shortcut'}>
        {recording ? <span className="muted">Press keys…</span> : keys.length ? keys.map((k) => <kbd key={k}>{showChord(k)}</kbd>) : <span className="muted">None</span>}
        {clash && !recording && <span className="vx-keys-clash">Used twice</span>}
      </button>
      <div className="vx-keys-actions">
        {keys.length > 0 && <button className="btn ghost icon xs" title="Remove shortcut" aria-label={`Remove shortcut for ${c.title}`} onClick={() => setOverride(c.id, [])}><Icon name="close" size={12} /></button>}
        {isOverridden(c) && <button className="btn ghost xs" onClick={() => setOverride(c.id, null)}>Reset</button>}
      </div>
    </div>
  );
}
