import { useEffect, useRef, useState } from 'react';
import type { Hunk } from '@veeria/contracts';
import { useShallow } from 'zustand/react/shallow';
import { useStore, dependentsOf, type ReviewUnit } from '../state/store';
import { Icon } from '../shell/Icon';
import { Lumi } from '../lumi/Lumi';

const DECIDED_LABEL: Record<Hunk['decision'], string> = {
  pending: 'open',
  accepted: 'accepted',
  rejected: 'rejected',
  edited: 'edited by you',
};

export function unitDecision(hs: Hunk[]): Hunk['decision'] {
  if (hs.some((h) => h.decision === 'pending')) return 'pending';
  if (hs.every((h) => h.decision === 'rejected')) return 'rejected';
  if (hs.some((h) => h.decision === 'edited')) return 'edited';
  return 'accepted';
}

export function HunkCard({ unit, index, total }: { unit: ReviewUnit; index: number; total: number }) {
  const hunks = useStore(useShallow((s) => unit.hunkIds.map((id) => s.hunks[id])));
  const focused = useStore((s) => s.focusedHunk === unit.id);
  const ask = useStore((s) => s.asks[unit.hunkIds[0]]);
  const { decide, focusHunk, raise, confirmSymbol } = useStore.getState();
  const h = hunks[0];
  const decision = unitDecision(hunks);
  const [mode, setMode] = useState<'none' | 'ask' | 'edit' | 'reason' | 'deps'>('none');
  // Kept hunks of this step that use what this card adds (VEE-031).
  const deps = useStore(useShallow((s) => dependentsOf(s.hunks, unit.hunkIds).map((d) => `${d.hunk.id}\u0000${d.hunk.symbol}\u0000${d.names.join(',')}`)));
  const risky = unit.tier === 'risky';

  // Ask and Edit opened from the keyboard (? and E).
  const cmd = useStore((s) => (s.cardCmd?.unitId === unit.id ? s.cardCmd : null));
  useEffect(() => {
    if (cmd) setMode(cmd.cmd);
  }, [cmd]);

  if (!h) return null;
  const decideAll = (d: Hunk['decision']) => unit.hunkIds.forEach((id) => decide(id, d));
  const reject = () => (deps.length ? setMode('deps') : decideAll('rejected'));

  if (decision !== 'pending' && mode !== 'reason') {
    const col = decision === 'rejected' ? 'var(--removed)' : 'var(--added)';
    return (
      <div id={`card-${unit.id}`} className={`vx-card decided ${focused ? 'focused' : ''}`} onMouseDown={() => focusHunk(unit.id)}>
        <Icon name={decision === 'rejected' ? 'x' : 'check'} size={14} color={col} stroke={2.2} />
        <span className="mono vx-card-sym">{h.symbol}</span>
        <span style={{ color: col }}>{DECIDED_LABEL[decision]}</span>
        {h.rejectReason && <span className="muted vx-ellipsis">· {h.rejectReason}</span>}
        <span style={{ flex: 1 }} />
        {decision === 'rejected' && !h.rejectReason && (
          <button className="btn ghost sm" onClick={() => setMode('reason')}>Tell veeria why</button>
        )}
        <button className="btn ghost sm" onClick={() => decideAll('pending')}>
          <Icon name="undo" size={12} /> Undo
        </button>
      </div>
    );
  }

  const focusText = h.focusLine ? h.newText.split('\n')[h.focusLine - 1]?.trim() : null;

  return (
    <div
      id={`card-${unit.id}`}
      className={`vx-card ${risky ? 'risky' : 'routine'} ${focused ? 'focused' : ''}`}
      onMouseDown={() => focusHunk(unit.id)}
    >
      <div className="vx-card-head">
        <span className={`tag ${risky ? 'risky' : 'routine'}`}>
          {risky ? <Icon name="shield" size={11} /> : <Icon name="check" size={11} />}
          {risky ? 'risky' : 'routine'}
        </span>
        <span className="vx-card-title">{h.title}</span>
        <span style={{ flex: 1 }} />
        <span className="mono muted" style={{ fontSize: 11 }}>
          {index + 1}/{total}
        </span>
      </div>

      <p className="vx-card-reason">{h.reason}</p>

      {focusText && (
        <div className="vx-callout">
          <span className="mono vx-callout-n">line {h.focusLine}</span>
          <code className="vx-ellipsis">{focusText}</code>
        </div>
      )}

      <div className="vx-card-meta">
        <span className="muted">
          {risky ? 'Hunk by hunk' : 'One confirm'} · {h.tierReason.replace(/^(it|this) /i, '').replace(/\.$/, '')}
        </span>
        {h.tags.map((t) => (
          <span key={t} className="tag">{t}</span>
        ))}
      </div>

      {ask && (
        <div className="vx-ask">
          <div className="vx-ask-q">
            <Icon name="ask" size={13} /> {ask.question}
          </div>
          <div className="vx-ask-a">
            <Lumi mood={ask.done ? 'happy' : 'awake'} />
            <span>{ask.answer || <span className="muted px">reading…</span>}</span>
          </div>
        </div>
      )}

      {mode === 'ask' && <AskBox onSubmit={(q) => { useStore.getState().ask(h.id, q); setMode('none'); }} onCancel={() => setMode('none')} />}
      {mode === 'edit' && (
        <EditBox
          initial={h.userText ?? h.newText}
          onSave={(text) => { decide(h.id, 'edited', { userText: text }); setMode('none'); }}
          onCancel={() => setMode('none')}
        />
      )}
      {mode === 'reason' && (
        <AskBox
          placeholder="Why not? veeria uses this for the next step (optional)"
          cta="Send"
          onSubmit={(r) => { decide(h.id, 'rejected', { reason: r }); setMode('none'); }}
          onCancel={() => setMode('none')}
        />
      )}

      {mode === 'deps' && (
        <div className="vx-deps" role="group" aria-label="Changes that use this one">
          <p className="vx-deps-text">
            {deps.length === 1 ? 'Another change in this step uses' : `${deps.length} other changes in this step use`} what this one adds:
          </p>
          <ul className="vx-deps-list">
            {deps.map((d) => {
              const [id, symbol, names] = d.split('\u0000');
              return (
                <li key={id}>
                  <button className="vx-link mono" onClick={() => focusHunk(id)}>{symbol}</button>
                  <span className="muted"> uses </span>
                  {names.split(',').filter(Boolean).map((n, i) => <span key={n}>{i > 0 && ', '}<code>{n}</code></span>)}
                </li>
              );
            })}
          </ul>
          <div className="vx-card-actions">
            <button className="btn sm danger" onClick={() => { useStore.getState().rejectWithDependents(unit.hunkIds); setMode('none'); }}>
              Reject {deps.length === 1 ? 'both' : `all ${deps.length + 1}`}
            </button>
            <button className="btn sm" onClick={() => { decideAll('rejected'); setMode('none'); }}>Reject only this, veeria fixes the rest</button>
            <button className="btn ghost sm" onClick={() => setMode('none')}>Cancel</button>
          </div>
        </div>
      )}

      {mode === 'none' && (
        <div className="vx-card-actions">
          {risky ? (
            <button className="btn primary sm" onClick={() => decideAll('accepted')}>
              <Icon name="check" size={13} /> Accept <kbd>A</kbd>
            </button>
          ) : (
            <button className="btn primary sm" onClick={() => confirmSymbol(h.stepId, h.symbol)}>
              <Icon name="check" size={13} /> Confirm {h.symbol === 'imports' ? '' : <code>{h.symbol}</code>} <kbd>↵</kbd>
            </button>
          )}
          <button className="btn sm danger" onClick={reject}>
            <Icon name="x" size={13} /> Reject <kbd>R</kbd>
          </button>
          <button className="btn sm" onClick={() => setMode('ask')}>
            <Icon name="ask" size={13} /> Ask <kbd>?</kbd>
          </button>
          <button className="btn sm" onClick={() => setMode('edit')}>
            <Icon name="edit" size={13} /> Edit <kbd>E</kbd>
          </button>
          <span style={{ flex: 1 }} />
          {!risky && (
            <button className="btn ghost sm" onClick={() => raise(h.id)} title="Review this hunk by hunk">
              Review hunk by hunk
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function AskBox({ onSubmit, onCancel, placeholder = 'Ask about this change', cta = 'Ask' }: { onSubmit: (q: string) => void; onCancel: () => void; placeholder?: string; cta?: string }) {
  const [q, setQ] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <form className="vx-inline-form" onSubmit={(e) => { e.preventDefault(); onSubmit(q.trim() || 'Why is this needed?'); }}>
      <input
        ref={ref}
        value={q}
        placeholder={placeholder}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onCancel(); }}
      />
      <button className="btn primary sm" type="submit">{cta}</button>
      <button className="btn ghost sm" type="button" onClick={onCancel}>Cancel</button>
    </form>
  );
}

function EditBox({ initial, onSave, onCancel }: { initial: string; onSave: (t: string) => void; onCancel: () => void }) {
  const [t, setT] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div className="vx-edit">
      <textarea
        ref={ref}
        className="mono"
        value={t}
        spellCheck={false}
        rows={Math.min(14, t.split('\n').length + 1)}
        onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) onSave(t);
        }}
      />
      <div className="vx-card-actions">
        <button className="btn primary sm" onClick={() => onSave(t)}>Use my version <kbd>⌘↵</kbd></button>
        <button className="btn ghost sm" onClick={onCancel}>Cancel</button>
        <span className="muted" style={{ fontSize: 11.5 }}>Your version replaces the proposal and is marked as yours.</span>
      </div>
    </div>
  );
}
