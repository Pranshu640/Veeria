import { BUILD_INFO, buildLabel } from '../buildInfo';
import { openExternal } from '../core/external';
import { checkForUpdate, downloadUpdate, restartToUpdate, useUpdate } from '../shell/updates';
import { useTurns } from '../agent/turns';
import { ProjectRulesFiles } from './projectRules';
import { answerCheckTrust, originLabel, useCheckTrust } from './checkTrust';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { usePrefs } from '../state/prefs';
import { SHORTCUTS_TAB } from '../commands/registry';
import type { FolderTrust, ProjectSettings, TrustLevel } from '@veeria/contracts';
import { useStore, projectId } from '../state/store';
import { call } from '../core/bridge';
import { Icon } from '../shell/Icon';
import { providerName, shortModel, splitFull } from '../models/ModelPicker';

const Query = createContext('');

/** App preferences plus project settings (saved to .veeria/settings.json by the core on every change). */
export function SettingsView() {
  const settings = useStore((s) => s.settings);
  const project = useStore((s) => s.project);
  const prefs = usePrefs();
  const [err, setErr] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [q, setQ] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);

  const save = async (patch: Partial<ProjectSettings>) => {
    if (!project) return;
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
  const setPref: typeof prefs.setPref = (k, v) => { prefs.setPref(k, v); setSavedAt(Date.now()); };

  return (
    <div className="vx-settings">
      <div className="vx-settings-inner">
        <header className="vx-settings-head">
          <h1 className="display">Settings</h1>
          <span style={{ flex: 1 }} />
          {err ? <span style={{ color: 'var(--removed)' }}>{err}</span> : savedAt && <SavedNote at={savedAt} />}
        </header>
        <div className="vx-set-search">
          <Icon name="search" size={14} />
          <input
            ref={search}
            className="vx-input"
            aria-label="Search settings"
            placeholder="Search settings"
            value={q}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          />
        </div>

        <Query.Provider value={q.trim().toLowerCase()}>
          <div className="vx-set-body">
            <Section title="General" note="For veeria on this computer, in every project.">
              <Row label="Theme" hint="System follows your computer's light or dark setting." keys="appearance dark light mode color">
                <div className="vx-seg">
                  {(['light', 'dark', 'system'] as const).map((m) => (
                    <button key={m} className={prefs.themeMode === m ? 'on' : ''} onClick={() => setPref('themeMode', m)}>{m[0].toUpperCase() + m.slice(1)}</button>
                  ))}
                </div>
              </Row>
              <Row label="Editor font size" keys="text zoom code">
                <Stepper value={prefs.editorFontSize} min={10} max={24} onChange={(v) => setPref('editorFontSize', v)} />
              </Row>
              <Row label="Wrap long lines" hint="Wraps lines at the edge of the editor instead of scrolling sideways." keys="word wrap editor">
                <Toggle on={prefs.wordWrap} onChange={(v) => setPref('wordWrap', v)} />
              </Row>
              <Row label="Format on save" hint="Formats JavaScript, TypeScript and Python files with their language server each time you save." keys="format prettier save editor">
                <Toggle on={prefs.formatOnSave} onChange={(v) => setPref('formatOnSave', v)} />
              </Row>
              <Row label="Minimap" hint="A small overview of the file beside the scrollbar." keys="editor overview">
                <Toggle on={prefs.minimap} onChange={(v) => setPref('minimap', v)} />
              </Row>
              <Row label="Start threads in Coach mode" hint="You write each change yourself with hints, and veeria checks it. You can switch any thread back." keys="coach learn practice">
                <Toggle on={prefs.coachByDefault} onChange={(v) => setPref('coachByDefault', v)} />
              </Row>
              <Row label="Apply routine steps on their own" hint="A step with only routine changes is accepted and applied without waiting for you, and still listed in the thread. Anything risky waits as usual." keys="fast review routine trust autopilot">
                <Toggle on={prefs.fastRoutine} onChange={(v) => setPref('fastRoutine', v)} />
              </Row>
              <Row label="Offer to catch me up" hint="One line after a task and above the commit button when code landed that you haven't read. The list itself is always in Learn." keys="learn understand brief unread catch up">
                <Toggle on={prefs.catchUpHints} onChange={(v) => setPref('catchUpHints', v)} />
              </Row>
              <Row label="Notify me when veeria needs me" hint="When veeria is in the background, a system notification says which thread has a question, a plan or a change waiting, or is done. The dock badge counts the threads waiting." keys="notification alert badge sound away background">
                <Toggle on={prefs.notifyWhenAway} onChange={(v) => setPref('notifyWhenAway', v)} />
              </Row>
            </Section>

            {project && settings && (
              <>
                <Section title="Models" note={`veeria uses these for ${project.name}. Free OpenCode models need no key.`}>
                  <Row label="Writes code" hint="Plans the change and proposes each file." keys="model provider strong">
                    <ModelButton full={settings.model} role="strong" />
                  </Row>
                  <Row label="Explains and grades" hint="Answers questions on cards and grades Coach mode. Follows the service that writes code unless you pick a model." keys="model provider fast">
                    <ModelButton full={settings.fastModel} role="fast" />
                  </Row>
                  <Row label="When a free model is busy" hint="Tried in order once OpenCode's free models hit their limit. Only providers with a key are used." keys="fallback model openrouter">
                    <ListEditor
                      items={settings.fallbackModels}
                      placeholder="provider/model, e.g. openrouter/qwen/qwen3-coder:free"
                      mono
                      onChange={(fallbackModels) => void save({ fallbackModels })}
                    />
                  </Row>
                  <Row label="API keys" hint="Stored by veeria on this computer, never in the project." keys="key provider openrouter groq anthropic openai">
                    <button className="btn sm" onClick={() => useStore.getState().setPicker(true, 'strong')}>Manage keys</button>
                  </Row>
                </Section>

                <Section title="Review" note="How much of each change you look at">
                  <Row label="Project rules" hint="veeria's agent follows these files from the project root. Add AGENTS.md or .veeria/guidelines.md to set coding rules. Changes apply to new threads." keys="agents.md claude.md guidelines instructions rules">
                    <ProjectRulesFiles />
                  </Row>
                  <Row label="Apply mechanical changes without asking" hint="Formatting-only changes in JavaScript, TypeScript, Python, Go, Rust and Java that the parser proves identical. Never for always-risky paths or code the agent marks risky. They still show in the step log." keys="auto apply">
                    <Toggle on={settings.autoApplyMechanical} onChange={(v) => void save({ autoApplyMechanical: v })} />
                  </Row>
                  <Row label="Review everything hunk by hunk" hint="Treat routine code like risky code. Slower, for code you are new to." keys="strict">
                    <Toggle on={settings.reviewEverything} onChange={(v) => void save({ reviewEverything: v })} />
                  </Row>
                  <Row label="Draft the next steps while you review" hint="The agent works up to two steps ahead, so the next file is ready when you finish one. You still review one at a time, in order. Drafts are redone if you reject or edit something, which uses more tokens." keys="work ahead speed parallel drafts">
                    <Toggle on={settings.workAhead} onChange={(v) => void save({ workAhead: v })} />
                  </Row>
                  <Row label="Trust by folder" hint="Careful: every change waits for you, one by one. Balanced: the usual review. Autopilot: routine changes apply on their own and wait in Learn for you to read later. Risky changes, failed checks, scripts and project config always wait. The closest folder wins. Type . for the whole project." keys="autopilot careful balanced folder trust level auto approve permission">
                    <TrustEditor items={settings.folderTrust} onChange={(folderTrust) => void save({ folderTrust })} />
                  </Row>
                  <Row label="Always-risky paths" hint="Any change under these paths is reviewed hunk by hunk, even formatting. The strictest rule always wins." keys="risky folders">
                    <ListEditor items={settings.riskyPaths} placeholder="src/auth/" mono onChange={(riskyPaths) => void save({ riskyPaths })} />
                  </Row>
                  <Row label="Explanations" hint="How much veeria says on each card." keys="brief detailed depth">
                    <div className="vx-seg">
                      {(['brief', 'detailed'] as const).map((d) => (
                        <button key={d} className={settings.explanationDepth === d ? 'on' : ''} onClick={() => void save({ explanationDepth: d })}>{d === 'brief' ? 'Brief' : 'Detailed'}</button>
                      ))}
                    </div>
                  </Row>
                  <Row label="Answers required" hint="veeria's comprehension questions must be answered before the next task starts." keys="questions quiz">
                    <Toggle on={settings.answersRequired} onChange={(v) => void save({ answersRequired: v })} />
                  </Row>
                </Section>

                <Section title="Checks" note="Run after every applied step. A failing check stops the plan until you decide.">
                  <Row label="Check command" hint="Runs in the project folder. Leave empty for a syntax check only." keys="test lint">
                    <TextField value={settings.checkCommand ?? ''} placeholder="npm test -- --run" mono onCommit={(v) => void save({ checkCommand: v.trim() || undefined })} />
                  </Row>
                  <CheckTrustRow />
                </Section>
              </>
            )}

            <Section title="Keyboard">
              <Row label="Keyboard shortcuts" hint="See and change every shortcut." keys="keybindings keys hotkeys">
                <button className="btn sm" onClick={() => useStore.getState().open(SHORTCUTS_TAB)}>Open shortcuts</button>
              </Row>
            </Section>

            <Section title="Terminal">
              <Row label="Font size" keys="terminal text">
                <Stepper value={prefs.terminalFontSize} min={9} max={22} step={0.5} onChange={(v) => setPref('terminalFontSize', v)} />
              </Row>
              <Row label="Shell" hint="Leave empty to use your login shell, so your PATH and aliases work. Applies to new terminals." keys="zsh bash fish">
                <TextField value={prefs.terminalShell} placeholder="$SHELL" mono onCommit={(v) => setPref('terminalShell', v.trim())} />
              </Row>
            </Section>

            <Section title="Data" note="veeria keeps everything on this computer. OpenCode only runs the models and stores nothing.">
              {project && (
                <>
                  <Row label="Project folder" keys="path location">
                    <span className="mono muted vx-set-path">{project.rootPath}</span>
                  </Row>
                  <SettingsFileRow />
                </>
              )}
              <Row label="Threads and history" hint="Saved in veeria's own database on this computer." keys="storage database chats sqlite">
                <span className="mono muted">veeria.db</span>
              </Row>
              <Row label="Reset app preferences" hint="Theme, font sizes and editor options go back to their defaults. Project settings stay." keys="defaults">
                <ConfirmButton label="Reset" onConfirm={() => { prefs.reset(); setSavedAt(Date.now()); }} />
              </Row>
            </Section>

            <Section title="About">
              <Row label="Version" hint={`Built ${BUILD_INFO.date}. Include this line when you report a problem.`} keys="build revision commit">
                <span className="mono muted vx-set-build">
                  veeria {buildLabel()}
                  <button className="btn ghost xs" onClick={() => void navigator.clipboard.writeText(`veeria ${buildLabel()}`)}>Copy</button>
                </span>
              </Row>
              <UpdateRow />
              <Row label="Tell me about new versions" hint="Asks GitHub once a day whether a newer veeria is out. Nothing about you or your code is sent, and nothing downloads or installs until you ask." keys="update upgrade release automatic">
                <Toggle on={prefs.checkForUpdates} onChange={(v) => setPref('checkForUpdates', v)} />
              </Row>
              <Row label="Engine" hint="Inference runs through OpenCode (MIT licence). Thank you to its authors." keys="opencode licence credits">
                <span className="mono muted">OpenCode</span>
              </Row>
              <Row label="Editor" hint="Monaco (MIT) and xterm.js (MIT)." keys="licence credits">
                <span className="mono muted">Monaco, xterm.js</span>
              </Row>
            </Section>
            <p className="muted vx-set-none">No settings match “{q}”.</p>
          </div>
        </Query.Provider>
      </div>
    </div>
  );
}

function UpdateRow() {
  const { update, state, error, install, progress, installError } = useUpdate();
  const busy = useTurns((s) => Object.keys(s.turns).length > 0);
  const page = update && <button className="btn sm" onClick={() => void openExternal(update.url)}>What's new</button>;
  const keep = 'Your projects, threads and settings stay.';
  let hint = 'Look for a newer version on GitHub.';
  let action = <button className="btn sm" disabled={state === 'checking'} onClick={() => void checkForUpdate()}>{state === 'checking' ? 'Checking…' : 'Check now'}</button>;
  if (!update) {
    if (state === 'failed') hint = `Could not check: ${error}`;
    else if (state === 'current') hint = 'This is the newest version.';
  } else if (!update.installs) {
    hint = `veeria ${update.version} is out. Download it and install it over this one. ${keep}`;
    action = <button className="btn primary sm" onClick={() => void openExternal(update.url)}>Get {update.version}</button>;
  } else if (install === 'downloading') {
    hint = `${progress < 100 ? 'Downloading' : 'Checking the signature of'} veeria ${update.version}. You can keep working.`;
    action = <>{page}<button className="btn sm" disabled>{progress < 100 ? `${progress}%` : 'Checking…'}</button></>;
  } else if (install === 'ready' || install === 'restarting') {
    hint = busy ? `veeria ${update.version} is ready. Restarting would stop the work in progress, so wait for it or stop it first.` : `veeria ${update.version} is ready and starts after a restart. ${keep}`;
    action = <>{page}<button className="btn primary sm" disabled={busy || install === 'restarting'} onClick={restartToUpdate}>{install === 'restarting' ? 'Restarting…' : 'Restart now'}</button></>;
  } else if (install === 'failed') {
    hint = `Could not install veeria ${update.version}: ${installError} You can try again or download it from its page.`;
    action = <><button className="btn sm" onClick={() => void openExternal(update.url)}>Open the page</button><button className="btn primary sm" onClick={() => void downloadUpdate()}>Try again</button></>;
  } else {
    hint = `veeria ${update.version} is out. It downloads while you work and starts after a restart. ${keep}`;
    action = <>{page}<button className="btn primary sm" onClick={() => void downloadUpdate()}>Download {update.version}</button></>;
  }
  return <Row label="Updates" hint={hint} keys="update upgrade version release download restart install"><span className="vx-set-update">{action}</span></Row>;
}

function Stepper({ value, min, max, step = 1, onChange }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  return (
    <div className="vx-stepper">
      <button className="btn ghost icon sm" aria-label="Smaller" disabled={value <= min} onClick={() => onChange(clamp(value - step))}>−</button>
      <span className="mono">{value}</span>
      <button className="btn ghost icon sm" aria-label="Larger" disabled={value >= max} onClick={() => onChange(clamp(value + step))}>+</button>
    </div>
  );
}

function ConfirmButton({ label, onConfirm }: { label: string; onConfirm: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button className="btn sm" onClick={() => setAsking(true)}>{label}</button>;
  return (
    <span className="vx-confirm">
      <span className="muted">Sure?</span>
      <button className="btn sm" onClick={() => { setAsking(false); onConfirm(); }}>{label}</button>
      <button className="btn ghost sm" onClick={() => setAsking(false)}>Cancel</button>
    </span>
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

/** The row's label, so a switch or field inside it has an accessible name. */
const RowLabel = createContext('');

function Row({ label, hint, keys, children }: { label: string; hint?: string; keys?: string; children: React.ReactNode }) {
  const q = useContext(Query);
  if (q && !`${label} ${hint ?? ''} ${keys ?? ''}`.toLowerCase().includes(q)) return null;
  return (
    <RowLabel.Provider value={label}>
    <div className="vx-set-row">
      <div className="vx-set-label">
        <div>{label}</div>
        {hint && <div className="muted">{hint}</div>}
      </div>
      <div className="vx-set-control">{children}</div>
    </div>
    </RowLabel.Provider>
  );
}

function Toggle({ on, onChange }: { on: boolean; onChange: (v: boolean) => void }) {
  const name = useContext(RowLabel);
  return (
    <button role="switch" aria-checked={on} aria-label={name} className={`vx-switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

function ModelButton({ full, role }: { full: string; role: 'strong' | 'fast' }) {
  if (full === 'auto') {
    return (
      <button className="btn sm" onClick={() => useStore.getState().setPicker(true, role)}>
        Same service as Writes code <Icon name="chevd" size={12} />
      </button>
    );
  }
  const { provider, model } = splitFull(full);
  return (
    <button className="btn sm mono" onClick={() => useStore.getState().setPicker(true, role)}>
      <span className="muted">{providerName(provider)}</span> : {shortModel(model)} <Icon name="chevd" size={12} />
    </button>
  );
}

function TextField({ value, placeholder, mono, onCommit }: { value: string; placeholder?: string; mono?: boolean; onCommit: (v: string) => void }) {
  const [v, setV] = useState(value);
  const name = useContext(RowLabel);
  useEffect(() => setV(value), [value]);
  return (
    <input
      aria-label={name}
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
  const name = useContext(RowLabel);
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
          {i > 0 && <button className="btn ghost icon sm" aria-label={`Move ${it} up`} onClick={() => { const n = [...items]; [n[i - 1], n[i]] = [n[i], n[i - 1]]; onChange(n); }}><span style={{ display: 'inline-flex', transform: 'rotate(-90deg)' }}><Icon name="chev" size={12} /></span></button>}
          <button className="btn ghost icon sm" aria-label={`Remove ${it}`} onClick={() => onChange(items.filter((x) => x !== it))}><Icon name="close" size={12} /></button>
        </div>
      ))}
      <div className="vx-list-add">
        <input aria-label={`Add to ${name}`} className={`vx-input ${mono ? 'mono' : ''}`} value={draft} placeholder={placeholder} spellCheck={false} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn sm" aria-label={`Add to ${name}`} disabled={!draft.trim()} onClick={add}>Add</button>
      </div>
    </div>
  );
}

const LEVELS: { id: TrustLevel; label: string }[] = [
  { id: 'careful', label: 'Careful' },
  { id: 'balanced', label: 'Balanced' },
  { id: 'autopilot', label: 'Autopilot' },
];

function TrustEditor({ items, onChange }: { items: FolderTrust[]; onChange: (items: FolderTrust[]) => void }) {
  const [draft, setDraft] = useState('');
  const path = draft.trim();
  const known = items.some((x) => x.path === path);
  const add = () => {
    if (!path || known) return;
    // Starts as it already is; the person picks the level next.
    onChange([...items, { path, level: 'balanced' }]);
    setDraft('');
  };
  return (
    <div className="vx-list-ed">
      {items.map((it) => (
        <div key={it.path} className="vx-list-item trust">
          <span className="mono" title={it.path}>{it.path === '.' ? 'Whole project' : it.path}</span>
          <span style={{ flex: 1 }} />
          <div className="vx-seg" role="group" aria-label={`Trust for ${it.path}`}>
            {LEVELS.map((l) => (
              <button key={l.id} className={it.level === l.id ? 'on' : ''} aria-pressed={it.level === l.id} onClick={() => onChange(items.map((x) => (x === it ? { ...x, level: l.id } : x)))}>{l.label}</button>
            ))}
          </div>
          <button className="btn ghost icon sm" aria-label={`Remove ${it.path}`} onClick={() => onChange(items.filter((x) => x !== it))}><Icon name="close" size={12} /></button>
        </div>
      ))}
      <div className="vx-list-add">
        <input aria-label="Add a folder" className="vx-input mono" value={draft} placeholder="src/ui/" spellCheck={false} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <button className="btn sm" aria-label="Add this folder" disabled={!path || known} onClick={add}>Add</button>
      </div>
    </div>
  );
}

const SETTINGS_FILE = '.veeria/settings.json';

/** Opens .veeria/settings.json, or offers to create it from the review rules in use (VEE-081). */
function SettingsFileRow() {
  const settings = useStore((s) => s.settings);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openFile = async () => {
    setError(null);
    if (!useStore.getState().core) return useStore.getState().open(SETTINGS_FILE);
    try {
      await call('fs_read', { projectId: projectId(), path: SETTINGS_FILE });
      setMissing(false);
      useStore.getState().open(SETTINGS_FILE);
    } catch (err) {
      if (/no such file|not found|os error 2/i.test(String(err))) setMissing(true);
      else setError(`Couldn't open it: ${String(err)}`);
    }
  };
  const create = async () => {
    setError(null);
    // Only the review rules a team shares; models and the check command stay personal.
    const shared = settings
      ? { riskyPaths: settings.riskyPaths, reviewEverything: settings.reviewEverything, autoApplyMechanical: settings.autoApplyMechanical, answersRequired: settings.answersRequired }
      : {};
    try {
      await call('fs_create', { projectId: projectId(), path: '.veeria', dir: true }).catch(() => { /* already there */ });
      await call('fs_write', { projectId: projectId(), path: SETTINGS_FILE, text: `${JSON.stringify(shared, null, 2)}\n` });
      setMissing(false);
      useStore.getState().open(SETTINGS_FILE);
    } catch (err) {
      setError(`Couldn't create it: ${String(err)}`);
    }
  };
  return (
    <Row label="Project settings file" hint={missing ? 'This project has no .veeria/settings.json yet. Create one with your current review rules; values in it win over the settings here.' : 'Commit it to share review rules with your team.'} keys="settings.json">
      <div className="vx-set-file">
        {missing
          ? <><button className="btn sm primary" onClick={() => void create()}>Create settings.json</button><button className="btn sm ghost" onClick={() => setMissing(false)}>Cancel</button></>
          : <button className="btn sm" onClick={() => void openFile()}>Open settings.json</button>}
        {error && <span className="vx-set-err" role="alert">{error}</span>}
      </div>
    </Row>
  );
}

/** Where the check command came from and whether it may run (VEE-080). */
function CheckTrustRow() {
  const { trust, busy } = useCheckTrust();
  if (!trust || trust.origin !== 'file') return null;
  const state = trust.state === 'trusted' ? 'Trusted: runs after each step.' : trust.state === 'declined' ? 'Not trusted: it won’t run.' : 'Not trusted yet: it won’t run until you say so.';
  return (
    <Row label="Command from the repository" hint={`${originLabel(trust)} sets ${trust.command}. ${state}`} keys="trust check">
      {trust.state === 'trusted'
        ? <button className="btn sm" disabled={busy} onClick={() => void answerCheckTrust(false)}>Stop trusting</button>
        : <button className="btn sm" disabled={busy} onClick={() => void answerCheckTrust(true)}>Trust and run</button>}
    </Row>
  );
}
