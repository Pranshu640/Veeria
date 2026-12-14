import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentCli, ModelInfo } from '@veeria/contracts';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../state/store';
import { usePrefs, type Prefs } from '../state/prefs';
import { Icon } from '../shell/Icon';

export type Mode = Prefs['modelMode'];

/** The three ways to power veeria (VEE-092). */
export const MODES: { id: Mode; name: string; line: string }[] = [
  { id: 'free', name: 'Free', line: 'A pool of free compute. When one model hits its limit, veeria moves to the next.' },
  { id: 'premium', name: 'Premium', line: 'Your own API keys. veeria calls the provider directly.' },
  { id: 'sub', name: 'Sub', line: 'Your coding plan, through Codex, Claude Code or the Gemini CLIs.' },
];

/**
 * Providers that take an API key. id is the provider part of a model id.
 * native: veeria calls the API itself; the rest go through OpenCode.
 */
export const KEY_PROVIDERS: { id: string; name: string; where: string; note?: string; modes: Mode[]; native?: boolean }[] = [
  { id: 'freeai', name: 'Free.ai', where: 'free.ai/api', note: '30,000 free tokens a day', modes: ['free'], native: true },
  { id: 'openrouter', name: 'OpenRouter', where: 'openrouter.ai/keys', note: 'free models with any key', modes: ['free', 'premium'], native: true },
  { id: 'groq', name: 'Groq', where: 'console.groq.com/keys', note: 'free tier', modes: ['free', 'premium'], native: true },
  { id: 'google', name: 'Google Gemini', where: 'aistudio.google.com/apikey', note: 'billed by your Google project', modes: ['premium'], native: true },
  { id: 'openai', name: 'OpenAI', where: 'platform.openai.com/api-keys', modes: ['premium'], native: true },
  { id: 'anthropic', name: 'Anthropic', where: 'console.anthropic.com', modes: ['premium'], native: true },
  { id: 'gmi', name: 'GMI Cloud', where: 'console.gmicloud.ai', modes: ['premium'], native: true },
  { id: 'deepseek', name: 'DeepSeek', where: 'platform.deepseek.com', note: 'through OpenCode', modes: ['premium'] },
  { id: 'mistral', name: 'Mistral', where: 'console.mistral.ai', note: 'through OpenCode', modes: ['premium'] },
  { id: 'xai', name: 'xAI', where: 'console.x.ai', note: 'through OpenCode', modes: ['premium'] },
];

/** Agent CLIs that run on the person's own plan. id is the provider part of a model id. */
export const AGENT_PROVIDERS: Record<string, string> = {
  codex: 'Codex',
  'claude-code': 'Claude Code',
  'gemini-cli': 'Gemini CLI',
  antigravity: 'Antigravity',
};

const NAMES: Record<string, string> = { opencode: 'OpenCode', ...AGENT_PROVIDERS, ...Object.fromEntries(KEY_PROVIDERS.map((p) => [p.id, p.name])) };
export const providerName = (id: string) => NAMES[id] ?? id;
export const shortModel = (model: string) => model.split('/').pop()!.replace(/[-:]free$/, '');
export function splitFull(full: string) {
  const i = full.indexOf('/');
  return i < 0 ? { provider: 'opencode', model: full } : { provider: full.slice(0, i), model: full.slice(i + 1) };
}

/** Which mode a model belongs to. */
export function modeOf(m: Pick<ModelInfo, 'provider' | 'free'>): Mode {
  if (m.provider in AGENT_PROVIDERS) return 'sub';
  if (m.free) return 'free';
  return 'premium';
}

/** Providers listed in a mode's rail. */
function railFor(mode: Mode, agents: AgentCli[]): { id: string; name: string }[] {
  if (mode === 'sub') {
    const known = agents.length ? agents.map((a) => ({ id: a.id, name: a.name })) : Object.entries(AGENT_PROVIDERS).map(([id, name]) => ({ id, name }));
    return known;
  }
  const keyed = KEY_PROVIDERS.filter((p) => p.modes.includes(mode)).map((p) => ({ id: p.id, name: p.name }));
  return mode === 'free' ? [{ id: 'opencode', name: 'OpenCode' }, ...keyed] : keyed;
}

/** The chip in the title bar and status bar: provider · model, opens the picker. */
export function ModelChip({ compact, inComposer }: { compact?: boolean; inComposer?: boolean }) {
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
      className={`vx-model-chip mono ${compact ? 'compact' : ''} ${inComposer ? 'in-composer' : ''}`}
      onClick={(e) => {
        // In the message box the picker opens just above the chip, like other chat apps.
        const r = e.currentTarget.getBoundingClientRect();
        useStore.getState().setPicker(true, 'strong', inComposer ? { left: r.left, bottom: window.innerHeight - r.top + 8 } : null);
      }}
      title={fellBack ? `Last reply came from ${usage.provider}/${usage.model} because ${shortModel(model)} was busy or limited` : 'Change model'}
    >
      {compact && <Icon name="models" size={12} />}
      {!inComposer && <span className="muted">{providerName(provider)}</span>}
      {!inComposer && <span className="vx-model-sep">:</span>}
      <span>{shortModel(model)}</span>
      {free && <span className="vx-free">free</span>}
      {fellBack && <span className="vx-fell" />}
      {!compact && <Icon name="chevd" size={12} color="var(--text-4)" />}
    </button>
  );
}

export function ModelPicker() {
  const open = useStore((s) => s.pickerOpen);
  const at = useStore((s) => s.pickerAt);
  if (!open) return null;
  // Keep a picker opened from the message box inside the window.
  const style = at ? { top: 'auto', right: 'auto', bottom: at.bottom, left: Math.max(8, Math.min(at.left, window.innerWidth - 648)), maxHeight: Math.min(640, window.innerHeight - at.bottom - 16) } : undefined;
  return (
    <div className="vx-picker-scrim" onMouseDown={(e) => e.target === e.currentTarget && useStore.getState().setPicker(false)} onKeyDown={(e) => e.key === 'Escape' && useStore.getState().setPicker(false)}>
      <div className={`vx-picker card ${at ? 'from-composer' : ''}`} style={style} role="dialog" aria-label="Choose a model">
        <ModelList autoFocus onPicked={() => useStore.getState().setPicker(false)} />
      </div>
    </div>
  );
}

/**
 * The model picker: mode tabs on top (Free, Premium, Sub), a provider rail on the
 * left, the models on the right. A provider that isn't connected yet shows how to
 * connect it in place of its models. Used in the popover and the Models side panel.
 */
export function ModelList({ autoFocus, onPicked }: { autoFocus?: boolean; onPicked?: () => void }) {
  const { models, agents, keyed, modelsState, modelsError, settings, project, core } = useStore(useShallow((s) => ({ models: s.models, agents: s.agents, keyed: s.keyed, modelsState: s.modelsState, modelsError: s.modelsError, settings: s.settings, project: s.project, core: s.core })));
  const mode = usePrefs((s) => s.modelMode);
  const setMode = (m: Mode) => { usePrefs.getState().setPref('modelMode', m); setProv(null); };
  const [role, setRole] = useState<'strong' | 'fast'>(() => useStore.getState().pickerRole);
  const [prov, setProv] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (modelsState === 'idle') void useStore.getState().loadModels();
  }, [modelsState]);
  useEffect(() => { if (autoFocus) input.current?.focus(); }, [autoFocus]);

  const current = role === 'strong' ? settings?.model : settings?.fastModel;
  const currentInfo = models.find((m) => `${m.provider}/${m.model}` === current);
  const rail = useMemo(() => railFor(mode, agents), [mode, agents]);
  const connected = (id: string) =>
    id === 'opencode' || models.some((m) => m.provider === id) || keyed.includes(id) || agents.some((a) => a.id === id && a.state === 'ready');

  const inMode = useMemo(() => models.filter((m) => modeOf(m) === mode || (mode === 'premium' && m.free && m.provider !== 'opencode' && !(m.provider in AGENT_PROVIDERS))), [models, mode]);
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return inMode.filter((m) => {
      if (prov && m.provider !== prov) return false;
      const hay = `${m.provider} ${providerName(m.provider)} ${m.model} ${m.name} ${m.free ? 'free' : ''}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [inMode, q, prov]);
  const groups = useMemo(() => {
    const g = new Map<string, ModelInfo[]>();
    for (const m of shown) g.set(m.provider, [...(g.get(m.provider) ?? []), m]);
    const order = rail.map((r) => r.id);
    const at = (p: string) => { const i = order.indexOf(p); return i < 0 ? order.length : i; };
    return [...g.entries()].sort((a, b) => at(a[0]) - at(b[0]));
  }, [shown, rail]);
  const flat = groups.flatMap(([, ms]) => ms);
  useEffect(() => setCursor(0), [q, role, mode, prov]);
  useEffect(() => {
    listRef.current?.querySelector('.vx-mrow.cur')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const pick = (m: ModelInfo) => {
    void useStore.getState().setModel(role, `${m.provider}/${m.model}`);
    onPicked?.();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('.vx-key-form')) return;
    if (e.key === 'Escape') { e.preventDefault(); useStore.getState().setPicker(false); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(flat.length - 1, c + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(0, c - 1)); }
    else if (e.key === 'Enter' && flat[cursor]) { e.preventDefault(); pick(flat[cursor]); }
    else if (e.key === 'Tab' && e.ctrlKey) {
      e.preventDefault();
      const i = MODES.findIndex((x) => x.id === mode);
      setMode(MODES[(i + (e.shiftKey ? MODES.length - 1 : 1)) % MODES.length].id);
    }
  };
  const selected = prov ? rail.find((r) => r.id === prov) : null;
  const showConnect = selected && !connected(selected.id);
  const disabled = core && !project;

  return (
    <div className="vx-mlist" onKeyDown={onKey}>
      <div className="vx-mlist-top">
        <div className="vx-modes" role="tablist" aria-label="How veeria gets its models">
          {MODES.map((m) => (
            <button key={m.id} role="tab" aria-selected={mode === m.id} className={mode === m.id ? 'on' : ''} onClick={() => setMode(m.id)}>
              {m.name}
            </button>
          ))}
        </div>
        <div className="vx-seg vx-role" role="radiogroup" aria-label="Which model to set">
          <button role="radio" aria-checked={role === 'strong'} className={role === 'strong' ? 'on' : ''} onClick={() => setRole('strong')} title="Plans the change and proposes each file">Writes code</button>
          <button role="radio" aria-checked={role === 'fast'} className={role === 'fast' ? 'on' : ''} onClick={() => setRole('fast')} title="Answers your questions on cards and grades Coach mode">Explains</button>
        </div>
      </div>
      <div className="vx-mlist-line muted">{MODES.find((m) => m.id === mode)!.line}</div>
      <div className="vx-mlist-search">
        <Icon name="search" size={14} color="var(--text-4)" />
        <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={`Search ${MODES.find((m) => m.id === mode)!.name.toLowerCase()} models`} spellCheck={false} aria-label="Search models" />
        {current && current !== 'auto' && (
          <span className="vx-mlist-cur mono muted" title={`Current: ${current}`}>{shortModel(splitFull(current).model)}</span>
        )}
      </div>
      <div className="vx-mlist-split">
        <nav className="vx-mrail" aria-label="Providers">
          <button className={`vx-mrail-item ${prov === null ? 'on' : ''}`} onClick={() => setProv(null)}>
            <span className="vx-mrail-dot" style={{ visibility: 'hidden' }} />
            <span className="vx-mrail-name">All</span>
            <span className="vx-mrail-count muted">{inMode.length}</span>
          </button>
          {rail.map((r) => {
            const on = connected(r.id);
            const n = inMode.filter((m) => m.provider === r.id).length;
            return (
              <button key={r.id} className={`vx-mrail-item ${prov === r.id ? 'on' : ''}`} onClick={() => setProv(prov === r.id ? null : r.id)} title={on ? `${r.name}: connected` : `${r.name}: not connected`}>
                <span className={`vx-mrail-dot ${on ? 'ok' : ''}`} />
                <span className="vx-mrail-name">{r.name}</span>
                {on ? <span className="vx-mrail-count muted">{n || ''}</span> : <Icon name="plus" size={11} color="var(--text-4)" />}
              </button>
            );
          })}
        </nav>
        <div className="vx-mlist-body" ref={listRef}>
          {showConnect ? (
            mode === 'sub' ? <Subscription agent={agents.find((a) => a.id === selected!.id)} name={selected!.name} /> : <KeyForm key={selected!.id} id={selected!.id} disabled={!!disabled} />
          ) : (
            <>
              {role === 'fast' && !q && !prov && (
                <div className="vx-mgroup">
                  <button
                    className={`vx-mrow ${current === 'auto' ? 'on' : ''}`}
                    onClick={() => { void useStore.getState().setModel('fast', 'auto'); onPicked?.(); }}
                    title="Explains and grades with the service that writes code, and falls back to any other service that is signed in"
                  >
                    <span className="vx-mrow-check">{current === 'auto' && <Icon name="check" size={13} stroke={2.2} />}</span>
                    <span className="vx-mrow-name">Same service as Writes code</span>
                    <span style={{ flex: 1 }} />
                    <span className="muted vx-mrow-tag">auto</span>
                  </button>
                </div>
              )}
              {modelsState === 'loading' && models.length === 0 && <div className="vx-mlist-empty muted">Loading models…</div>}
              {modelsState === 'error' && <div className="vx-mlist-empty" style={{ color: 'var(--removed)' }}>Couldn't load models. {modelsError}</div>}
              {modelsState === 'ready' && flat.length === 0 && (
                <div className="vx-mlist-empty muted">{q ? `No model matches "${q}".` : <EmptyMode mode={mode} onConnect={(id) => setProv(id)} />}</div>
              )}
              {groups.map(([p, ms]) => (
                <div key={p} className="vx-mgroup">
                  {!prov && (
                    <div className="vx-mgroup-head">
                      <span>{providerName(p)}</span>
                      <span className="muted">{groupNote(p, mode, agents)}</span>
                    </div>
                  )}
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
                        {m.privacy !== 'private' && !(m.provider in AGENT_PROVIDERS) && <span className="vx-mrow-warn" title={m.privacy === 'may-train' ? 'The provider may train on your code' : 'The provider keeps prompts for a while'}>{m.privacy === 'may-train' ? 'may train' : 'keeps logs'}</span>}
                        {m.role === 'fast' && <span className="muted vx-mrow-tag">fast</span>}
                        {mode === 'premium' && m.free && <span className="vx-free">free</span>}
                      </button>
                    );
                  })}
                </div>
              ))}
              {prov && prov !== 'opencode' && mode !== 'sub' && <KeyFoot key={prov} id={prov} empty={flat.length === 0} />}
              {current && current !== 'auto' && !currentInfo && modelsState === 'ready' && !q && !prov && (
                <div className="vx-mlist-empty muted">Current: <span className="mono">{current}</span> (its provider isn't connected)</div>
              )}
              {currentInfo && modeOf(currentInfo) !== mode && !q && !prov && (
                <div className="vx-mlist-empty muted">You're on {currentInfo.name} from {MODES.find((x) => x.id === modeOf(currentInfo))!.name}. Pick a model here to switch.</div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function groupNote(p: string, mode: Mode, agents: AgentCli[]) {
  if (p === 'opencode') return 'no key needed';
  const a = agents.find((x) => x.id === p);
  if (a) return `your ${a.plan}${a.detail && a.detail !== a.plan ? ` (${a.detail})` : ''}`;
  const k = KEY_PROVIDERS.find((x) => x.id === p);
  if (mode === 'free') return k?.note ?? 'free';
  return k?.native === false ? 'through OpenCode' : 'your key';
}

/** What to do when a mode has no models yet. */
function EmptyMode({ mode, onConnect }: { mode: Mode; onConnect: (id: string) => void }) {
  if (mode === 'sub') return <span>No coding plan is signed in. Pick Codex or Claude Code on the left to see how to connect it.</span>;
  const first = mode === 'free' ? 'openrouter' : 'anthropic';
  return (
    <span>
      No {mode} models yet. Add a key on the left, for example{' '}
      <button className="vx-link" onClick={() => onConnect(first)}>{providerName(first)}</button>.
    </span>
  );
}

/** Paste a key for a provider that isn't connected. */
function KeyForm({ id, disabled }: { id: string; disabled: boolean }) {
  const p = KEY_PROVIDERS.find((x) => x.id === id)!;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const save = async () => {
    if (!key.trim()) return;
    setBusy(true); setErr(null);
    try {
      await useStore.getState().setKey(id, key.trim());
      setKey('');
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="vx-key-form vx-connect">
      <div className="vx-connect-title">Connect {p.name}</div>
      <div className="muted">
        Get a key at <span className="mono">{p.where}</span>{p.note ? `, ${p.note}` : ''}. {p.native === false ? 'veeria hands it to OpenCode for this provider.' : 'veeria calls the provider directly.'} The key goes in your keychain, never in the project.
      </div>
      <div className="vx-key-row">
        <input
          type="password"
          autoFocus
          value={key}
          disabled={disabled}
          onChange={(e) => setKey(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); void save(); } if (e.key === 'Escape') e.stopPropagation(); }}
          placeholder={`${p.name} API key`}
          spellCheck={false}
          autoComplete="off"
          aria-label={`${p.name} API key`}
        />
        <button className="btn primary sm" disabled={disabled || busy || !key.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Save key'}</button>
      </div>
      {disabled && <div className="muted">Open a project first.</div>}
      {err && <div style={{ color: 'var(--removed)' }}>{err}</div>}
    </div>
  );
}

/** Under a connected provider's models: replace or remove its key. */
function KeyFoot({ id, empty }: { id: string; empty: boolean }) {
  const [replacing, setReplacing] = useState(false);
  const keyed = useStore((s) => s.keyed.includes(id));
  if (!keyed) return null;
  if (replacing) return <KeyForm id={id} disabled={false} />;
  return (
    <div className="vx-key-foot">
      <span className="muted">{empty ? `No models came back for this key. Check it, or replace it. Details are in the Output panel.` : 'Key saved in your keychain.'}</span>
      <button className="vx-link" onClick={() => setReplacing(true)}>Replace</button>
      <button className="vx-link" onClick={() => void useStore.getState().removeKey(id)}>Remove</button>
    </div>
  );
}

const STATE_LINE: Record<string, string> = {
  'not-installed': 'not installed',
  'signed-out': 'not signed in',
  error: "couldn't check",
};

/** A coding plan's CLI that isn't ready: what is missing and the command that fixes it. */
function Subscription({ agent, name }: { agent?: AgentCli; name: string }) {
  const [busy, setBusy] = useState(false);
  const recheck = async () => {
    setBusy(true);
    try { await useStore.getState().loadModels(true); } finally { setBusy(false); }
  };
  return (
    <div className="vx-key-form vx-connect">
      <div className="vx-connect-title">Connect {name}</div>
      <div className="muted">
        {agent ? `${agent.plan}, ${STATE_LINE[agent.state] ?? agent.state}.` : 'Not checked yet.'} veeria starts the app you already use, and it signs in with its own login. veeria never sees your password or token.
      </div>
      {agent?.fix && <div className="mono vx-sub-fix" title="Run this in a terminal">{agent.fix}</div>}
      <div><button className="btn sm" disabled={busy} onClick={() => void recheck()}>{busy ? 'Checking…' : 'Check again'}</button></div>
    </div>
  );
}
