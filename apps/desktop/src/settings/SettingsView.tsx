import { useEffect, useState } from 'react';
import type { ProjectSettings } from '@veeria/contracts';
import { useStore } from '../state/store';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { providerName, shortModel, splitFull } from '../models/ModelPicker';

/** Project settings, saved to .veeria/settings.json by the core on every change. */
export function SettingsView() {
  const settings = useStore((s) => s.settings);
  const project = useStore((s) => s.project);
  const theme = useStore((s) => s.theme);
  const [err, setErr] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  if (!settings || !project) return <div className="vx-flow-empty"><p className="muted">Open a project to see its settings.</p></div>;

  const save = async (patch: Partial<ProjectSettings>) => {
    const prev = useStore.getState().settings!;
    const next = { ...prev, ...patch };
    useStore.setState({ settings: next });
    setErr(null);
    if (!useStore.getState().core) { setSavedAt(Date.now()); return; }
    try {
      const saved = (await call('project_settings_update', { projectId: project.id, settings: next })) as ProjectSettings;
      useStore.setState({ settings: saved });
      setSavedAt(Date.now());
    } catch (e) {
      useStore.setState({ settings: prev });
      setErr(String(e));
    }
  };

  return (
    <div className="vx-settings">
      <div className="vx-settings-inner">
        <header className="vx-settings-head">
          <h1 className="display">Settings</h1>
          <span className="muted">{project.name} · saved in <span className="mono">.veeria/settings.json</span></span>
          <span style={{ flex: 1 }} />
          {err ? <span style={{ color: 'var(--removed)' }}>{err}</span> : savedAt && <SavedNote at={savedAt} />}
        </header>

        <Section title="Models" note="lumi uses these for this project. Free OpenCode models need no key.">
          <Row label="Writes code" hint="Plans the change and proposes each file.">
            <ModelButton full={settings.model} role="strong" />
          </Row>
          <Row label="Explains and grades" hint="Answers questions on cards and checks Coach mode.">
            <ModelButton full={settings.fastModel} role="fast" />
          </Row>
          <Row label="When a free model is busy" hint="Tried in order once OpenCode's free models hit their limit. Only providers with a key are used.">
            <ListEditor
              items={settings.fallbackModels}
              placeholder="provider/model, e.g. openrouter/qwen/qwen3-coder:free"
              mono
              onChange={(fallbackModels) => void save({ fallbackModels })}
            />
          </Row>
        </Section>

        <Section title="Review" note="How much of each change you look at. Risky code is always shown hunk by hunk.">
          <Row label="Apply mechanical changes without asking" hint="Renames, imports and formatting that a tool can prove safe. They still show in the step log.">
            <Toggle on={settings.autoApplyMechanical} onChange={(v) => void save({ autoApplyMechanical: v })} />
          </Row>
          <Row label="Review everything hunk by hunk" hint="Treat routine code like risky code. Slower, for code you are new to.">
            <Toggle on={settings.reviewEverything} onChange={(v) => void save({ reviewEverything: v })} />
          </Row>
          <Row label="Always-risky paths" hint="Any change under these paths is reviewed hunk by hunk.">
            <ListEditor items={settings.riskyPaths} placeholder="src/auth/" mono onChange={(riskyPaths) => void save({ riskyPaths })} />
          </Row>
          <Row label="Explanations" hint="How much lumi says on each card.">
            <div className="vx-seg">
              {(['brief', 'detailed'] as const).map((d) => (
                <button key={d} className={settings.explanationDepth === d ? 'on' : ''} onClick={() => void save({ explanationDepth: d })}>{d === 'brief' ? 'Brief' : 'Detailed'}</button>
              ))}
            </div>
          </Row>
          <Row label="Answers required" hint="lumi's comprehension questions must be answered before the next task starts.">
            <Toggle on={settings.answersRequired} onChange={(v) => void save({ answersRequired: v })} />
          </Row>
        </Section>

        <Section title="Checks" note="Run after every applied step. A failing check stops the plan until you decide.">
          <Row label="Check command" hint="Runs in the project folder. Leave empty for a syntax check only.">
            <TextField value={settings.checkCommand ?? ''} placeholder="npm test -- --run" mono onCommit={(v) => void save({ checkCommand: v.trim() || undefined })} />
          </Row>
        </Section>

        <Section title="Appearance">
          <Row label="Theme">
            <div className="vx-seg">
              <button className={theme === 'light' ? 'on' : ''} onClick={() => useStore.getState().setTheme('light')}>Light</button>
              <button className={theme === 'dark' ? 'on' : ''} onClick={() => useStore.getState().setTheme('dark')}>Dark</button>
            </div>
          </Row>
        </Section>

        <Section title="About">
          <p className="muted vx-settings-about">
            veeria 0.1. Inference runs through <span className="mono">OpenCode</span> (MIT). Your projects, threads and settings stay on this computer.
          </p>
        </Section>
      </div>
    </div>
  );
}

function SavedNote({ at }: { at: number }) {
  const [show, setShow] = useState(true);
  useEffect(() => { setShow(true); const t = setTimeout(() => setShow(false), 1600); return () => clearTimeout(t); }, [at]);
  return show ? <span className="muted"><Icon name="check" size={12} color="var(--added)" /> Saved</span> : null;
}

function Section({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="vx-set-sec">
      <div className="vx-set-sec-head">
        <h2>{title}</h2>
        {note && <p className="muted">{note}</p>}
      </div>
      <div className="vx-set-rows">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="vx-set-row">
      <div className="vx-set-label">
        <div>{label}</div>
        {hint && <div className="muted">{hint}</div>}
      </div>
      <div className="vx-set-control">{children}</div>
    </div>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button role="switch" aria-checked={on} className={`vx-switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

function ModelButton({ full, role }: { full: string; role: 'strong' | 'fast' }) {
  const { provider, model } = splitFull(full);
  return (
    <button className="btn sm mono" onClick={() => useStore.getState().setPicker(true, role)}>
      <span className="muted">{providerName(provider)}</span> : {shortModel(model)} <Icon name="chevd" size={12} />
    </button>
  );
}

function TextField({ value, placeholder, mono, onCommit }: { value: string; placeholder?: string; mono?: boolean; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className={`vx-input ${mono ? 'mono' : ''}`}
      value={v}
      placeholder={placeholder}
      spellCheck={false}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setV(value); }}
    />
  );
}

function ListEditor({ items, placeholder, mono, onChange }: { items: string[]; placeholder: string; mono?: boolean; onChange: (items: string[]) => void }) {
  const [draft, setDraft] = useState('');
  const add = () => {
    const v = draft.trim();
    if (!v || items.includes(v)) return;
    onChange([...items, v]);
    setDraft('');
  };
  return (
    <div className="vx-list-ed">
      {items.map((it, i) => (
        <div key={it} className="vx-list-item">
          <span className={mono ? 'mono' : ''}>{it}</span>
          <span style={{ flex: 1 }} />
          {i > 0 && <button className="btn ghost icon sm" aria-label="Move up" onClick={() => { const n = [...items]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; onChange(n); }}><span style={{ display: 'inline-flex', transform: 'rotate(-90deg)' }}><Icon name="chev" size={12} /></span></button>}
          <button className="btn ghost icon sm" aria-label={`Remove ${it}`} onClick={() => onChange(items.filter((x) => x !== it))}><Icon name="close" size={12} /></button>
        </div>
      ))}
      <div className="vx-list-add">
        <input className={`vx-input ${mono ? 'mono' : ''}`} value={draft} placeholder={placeholder} spellCheck={false} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn sm" disabled={!draft.trim()} onClick={add}>Add</button>
      </div>
    </div>
  );
}
