import { useEffect, useMemo, useRef, useState } from 'react';
import type { ModelInfo } from '@veeria/contracts';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../state/store';
import { Icon } from '../shell/Icon';

/** Providers that take an API key. id is OpenCode's provider id. */
export const KEY_PROVIDERS: { id: string; name: string; where: string; note?: string }[] = [
  { id: 'openrouter', name: 'OpenRouter', where: 'openrouter.ai/keys', note: 'has free models' },
  { id: 'groq', name: 'Groq', where: 'console.groq.com/keys', note: 'has a free tier' },
  { id: 'anthropic', name: 'Anthropic', where: 'console.anthropic.com' },
  { id: 'openai', name: 'OpenAI', where: 'platform.openai.com/api-keys' },
  { id: 'google', name: 'Google Gemini', where: 'aistudio.google.com/apikey', note: 'has a free tier' },
  { id: 'deepseek', name: 'DeepSeek', where: 'platform.deepseek.com' },
  { id: 'mistral', name: 'Mistral', where: 'console.mistral.ai' },
  { id: 'xai', name: 'xAI', where: 'console.x.ai' },
];

const NAMES: Record<string, string> = { opencode: 'OpenCode', ...Object.fromEntries(KEY_PROVIDERS.map((p) => [p.id, p.name])) };
export const providerName = (id: string) => NAMES[id] ?? id;
export const shortModel = (model: string) => model.split('/').pop()!.replace(/[-:]free$/, '');
export function splitFull(full: string) {
  const i = full.indexOf('/');
  return i < 0 ? { provider: 'opencode', model: full } : { provider: full.slice(0, i), model: full.slice(i + 1) };
}

/** The chip in the title bar and status bar: provider · model, opens the picker. */
export function ModelChip({ compact }: { compact?: boolean }) {
  const settings = useStore((s) => s.settings);
  const usage = useStore((s) => s.usage);
  const models = useStore((s) => s.models);
  const full = settings?.model ?? `${usage.provider}/${usage.model}`;
  const { provider, model } = splitFull(full);
  const info = models.find((m) => `${m.provider}/${m.model}` === full);
  const free = info ? info.free : provider === 'opencode';
  // The engine may have fallen back to another model when this one hit its limit.
  const fellBack = settings && usage.requestsToday > 0 && `${usage.provider}/${usage.model}` !== full && usage.model !== '';
  return (
    <button
      className={`vx-model-chip mono ${compact ? 'compact' : ''}`}
      onClick={() => useStore.getState().setPicker(true)}
      title={fellBack ? `Last reply came from ${usage.provider}/${usage.model} because ${shortModel(model)} was busy or limited` : undefined}
      aria-label="Change model"
    >
      {compact && <Icon name="models" size={12} />}
      <span className="muted">{providerName(provider)}</span>
      <span className="vx-model-sep">:</span>
      <span>{shortModel(model)}</span>
      {free && <span className="vx-free">free</span>}
      {fellBack && <span className="vx-fell" />}
      {!compact && <Icon name="chevd" size={12} color="var(--text-4)" />}
    </button>
  );
}

export function ModelPicker() {
  const open = useStore((s) => s.pickerOpen);
  if (!open) return null;
  return (
    <div className="vx-picker-scrim" onMouseDown={(e) => e.target === e.currentTarget && useStore.getState().setPicker(false)}>
      <div className="vx-picker card" role="dialog" aria-label="Choose a model">
        <ModelList autoFocus onPicked={() => useStore.getState().setPicker(false)} />
      </div>
    </div>
  );
}

/** Provider and model list with key entry. Used in the popover and the Models side panel. */
export function ModelList({ autoFocus, onPicked }: { autoFocus?: boolean; onPicked?: () => void }) {
  const { models, modelsState, modelsError, settings, project, core } = useStore(useShallow((s) => ({ models: s.models, modelsState: s.modelsState, modelsError: s.modelsError, settings: s.settings, project: s.project, core: s.core })));
  const [role, setRole] = useState<'strong' | 'fast'>(() => useStore.getState().pickerRole);
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (modelsState === 'idle') void useStore.getState().loadModels();
  }, [modelsState]);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);

  const current = role === 'strong' ? settings?.model : settings?.fastModel;
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return models.filter((m) => {
      const hay = `${m.provider} ${providerName(m.provider)} ${m.model} ${m.name} ${m.free ? 'free' : ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [models, q]);
  const groups = useMemo(() => {
    const g = new Map<string, ModelInfo[]>();
    for (const m of shown) g.set(m.provider, [...(g.get(m.provider) ?? []), m]);
    // OpenCode's free models first, then the order the engine gave.
    return [...g.entries()].sort((a, b) => (a[0] === 'opencode' ? -1 : b[0] === 'opencode' ? 1 : 0));
  }, [shown]);
  const flat = groups.flatMap(([, ms]) => ms);
  useEffect(() => setCursor(0), [q, role]);
  useEffect(() => {
    listRef.current?.querySelector('.vx-mrow.cur')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const pick = (m: ModelInfo) => {
    void useStore.getState().setModel(role, `${m.provider}/${m.model}`);
    onPicked?.();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { e.preventDefault(); useStore.getState().setPicker(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(flat.length - 1, c + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); }
    else if (e.key === 'Enter' && flat[cursor]) { e.preventDefault(); pick(flat[cursor]); }
  };
  const connected = new Set(models.map((m) => m.provider));

  return (
    <div className="vx-mlist" onKeyDown={onKey}>
      <div className="vx-mlist-head">
        <div className="vx-seg" role="radiogroup" aria-label="Which model to set">
          <button className={role === 'strong' ? 'on' : ''} onClick={() => setRole('strong')}>Writes code</button>
          <button className={role === 'fast' ? 'on' : ''} onClick={() => setRole('fast')}>Explains and grades</button>
        </div>
        <span className="muted vx-mlist-hint">
          {role === 'strong' ? 'Plans the change and proposes each file.' : 'Answers your questions on cards and checks Coach mode. A fast model is enough.'}
        </span>
      </div>
      <div className="vx-mlist-search">
        <Icon name="search" size={14} color="var(--text-4)" />
        <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search models, or type free" spellCheck={false} />
      </div>
      <div className="vx-mlist-body" ref={listRef}>
        {modelsState === 'loading' && models.length === 0 && <div className="vx-mlist-empty muted">Asking OpenCode for models…</div>}
        {modelsState === 'error' && <div className="vx-mlist-empty" style={{ color: 'var(--removed)' }}>Couldn't load models. {modelsError}</div>}
        {modelsState === 'ready' && flat.length === 0 && <div className="vx-mlist-empty muted">No model matches "{q}".</div>}
        {groups.map(([prov, ms]) => (
          <div key={prov} className="vx-mgroup">
            <div className="vx-mgroup-head">
              <span>{providerName(prov)}</span>
              <span className="muted">{prov === 'opencode' ? 'free, no key needed' : `${ms.length} models`}</span>
            </div>
            {ms.map((m) => {
              const full = `${m.provider}/${m.model}`;
              const i = flat.indexOf(m);
              return (
                <button
                  key={full}
                  className={`vx-mrow ${i === cursor ? 'cur' : ''} ${full === current ? 'on' : ''}`}
                  onMouseMove={() => setCursor(i)}
                  onClick={() => pick(m)}
                  title={full}
                >
                  <span className="vx-mrow-check">{full === current && <Icon name="check" size={13} stroke={2.2} />}</span>
                  <span className="vx-mrow-name">{m.name}</span>
                  <span className="mono muted vx-mrow-id">{m.model}</span>
                  <span style={{ flex: 1 }} />
                  {m.privacy !== 'private' && <span className="vx-mrow-warn" title={m.privacy === 'may-train' ? 'The provider may train on your code' : 'The provider keeps prompts for a while'}>{m.privacy === 'may-train' ? 'may train' : 'keeps logs'}</span>}
                  {m.role === 'fast' && <span className="muted vx-mrow-tag">fast</span>}
                  {m.free ? <span className="vx-free">free</span> : <span className="muted vx-mrow-tag">paid</span>}
                </button>
              );
            })}
          </div>
        ))}
        {settings && current && !models.some((m) => `${m.provider}/${m.model}` === current) && modelsState === 'ready' && !q && (
          <div className="vx-mlist-empty muted">Current: <span className="mono">{current}</span> (its provider isn't connected)</div>
        )}
      </div>
      <Keys connected={connected} disabled={core && !project} />
    </div>
  );
}

function Keys({ connected, disabled }: { connected: Set<string>; disabled: boolean }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const save = async (id: string) => {
    if (!key.trim()) return;
    setBusy(true); setErr(null);
    try {
      await useStore.getState().setKey(id, key.trim());
      setDone(id); setOpenId(null); setKey('');
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vx-keys">
      <div className="vx-mgroup-head"><span>Providers</span><span className="muted">Keys stay on this computer, in OpenCode's auth store.</span></div>
      <div className="vx-keys-grid">
        {KEY_PROVIDERS.map((p) => {
          const on = connected.has(p.id);
          return (
            <button key={p.id} className={`vx-key-chip ${openId === p.id ? 'open' : ''}`} disabled={disabled} onClick={() => { setOpenId(openId === p.id ? null : p.id); setErr(null); setKey(''); }}>
              {on ? <Icon name="check" size={12} stroke={2.2} color="var(--added)" /> : <Icon name="plus" size={12} color="var(--text-4)" />}
              <span>{p.name}</span>
            </button>
          );
        })}
      </div>
      {openId && (() => {
        const p = KEY_PROVIDERS.find((x) => x.id === openId)!;
        return (
          <div className="vx-key-form">
            <div className="muted">
              {connected.has(p.id) ? `Replace the ${p.name} key.` : `Paste a ${p.name} key.`} Get one at <span className="mono">{p.where}</span>{p.note ? `, ${p.note}` : ''}.
            </div>
            <div className="vx-key-row">
              <input
                type="password"
                autoFocus
                value={key}
                onChange={(e) => setKey(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); void save(p.id); } }}
                placeholder={`${p.name} API key`}
                spellCheck={false}
                autoComplete="off"
              />
              <button className="btn primary sm" disabled={busy || !key.trim()} onClick={() => void save(p.id)}>{busy ? 'Saving…' : 'Save key'}</button>
            </div>
            {err && <div style={{ color: 'var(--removed)' }}>{err}</div>}
          </div>
        );
      })()}
      {done && !openId && <div className="muted vx-key-done">{providerName(done)} key saved. {connected.has(done) ? 'Its models are listed above.' : 'If its models do not show yet, reopen the project.'}</div>}
    </div>
  );
}
