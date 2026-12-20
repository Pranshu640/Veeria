import { useEffect, useState } from 'react';
import { useStore } from '../state/store';
import { usePrefs, type Prefs } from '../state/prefs';
import { Lumi, DeskLamp } from '../lumi/Lumi';
import { Icon } from '../shell/Icon';
import { openFolder, recentProjects } from '../state/workspace';
import { openSample } from './sample';
import { showChord } from '../commands/registry';

const STEPS = ['how you review', 'how it looks', 'how it runs', 'first project'] as const;

/** First run: review style, theme, models, then the sample project or a folder. Skippable at every step. */
export function Onboarding({ onDone }: { onDone: () => void }) {
  const [i, setI] = useState(0);
  const prefs = usePrefs();
  const opening = useStore((s) => s.opening);
  const err = useStore((s) => s.openError);
  const [busy, setBusy] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);
  const finish = () => { prefs.setPref('onboarded', true); onDone(); };
  const next = () => (i < STEPS.length - 1 ? setI(i + 1) : finish());

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'BUTTON') return;
      if (e.key === 'Enter' && i < STEPS.length - 1) { e.preventDefault(); next(); }
      if (e.key === 'Escape' && i > 0) setI(i - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const start = async (fn: () => Promise<void>) => {
    setBusy(true);
    setLocalErr(null);
    try {
      prefs.setPref('onboarded', true);
      await fn();
      onDone();
    } catch (e) {
      setLocalErr(String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="vx-onb">
      <aside className="vx-onb-scene" aria-hidden="true">
        <div className="vx-onb-stars" />
        <div className="vx-onb-desk">
          <DeskLamp scale={9} />
          <Lumi mood={i === STEPS.length - 1 ? 'happy' : 'awake'} scale={9} />
        </div>
        <div className="px vx-onb-step">{i + 1} / {STEPS.length} · {STEPS[i]}</div>
      </aside>
      <main className="vx-onb-main">
        <div className="vx-onb-hi">
          <Lumi mood="look" scale={3} />
          <div>
            <div className="px vx-onb-hi-name">hi, i’m veeria</div>
            <div className="soft">A second pair of eyes for your code. I write one file at a time and stop you where your judgement matters.</div>
          </div>
        </div>

        {i === 0 && (
          <>
            <h1 className="display">How much do you want to review?</h1>
            <div className="vx-onb-opts" role="radiogroup">
              <Opt on={prefs.reviewStyle === 'balanced'} onPick={() => prefs.setPref('reviewStyle', 'balanced')} title="By risk" tag="Recommended"
                text="Renames and imports apply on their own. Routine code is one confirm per function. Risky code (auth, data, payments, concurrency) goes hunk by hunk." />
              <Opt on={prefs.reviewStyle === 'everything-shown'} onPick={() => prefs.setPref('reviewStyle', 'everything-shown')} title="By risk, and show mechanical changes"
                text="The same, but renames, imports and formatting wait for a click too." />
              <Opt on={prefs.reviewStyle === 'careful'} onPick={() => prefs.setPref('reviewStyle', 'careful')} title="Everything hunk by hunk"
                text="Slower. Good for a codebase or language you are new to." />
            </div>
            <div className="vx-onb-row">
              <span>Explanations on each card</span>
              <div className="vx-seg">
                {(['brief', 'detailed'] as const).map((d) => <button key={d} className={prefs.explanationDepth === d ? 'on' : ''} onClick={() => prefs.setPref('explanationDepth', d)}>{d === 'brief' ? 'Brief' : 'Detailed'}</button>)}
              </div>
            </div>
            <p className="muted vx-onb-note">You can change this per project in Settings.</p>
          </>
        )}

        {i === 1 && (
          <>
            <h1 className="display">Light or dark?</h1>
            <div className="vx-onb-themes">
              {(['light', 'dark', 'system'] as Prefs['themeMode'][]).map((m) => (
                <button key={m} className={`vx-onb-theme ${m} ${prefs.themeMode === m ? 'on' : ''}`} onClick={() => prefs.setPref('themeMode', m)} aria-pressed={prefs.themeMode === m}>
                  <span className="vx-onb-swatch" />
                  <span>{m === 'light' ? 'Light paper' : m === 'dark' ? 'Dark' : 'Match my computer'}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {i === 2 && (
          <>
            <h1 className="display">How do you want to power veeria?</h1>
            <div className="vx-onb-opts" role="radiogroup">
              <Opt on={prefs.modelMode === 'free'} onPick={() => prefs.setPref('modelMode', 'free')} title="Free" tag="Works right away"
                text="OpenCode's free models need no key. Add free keys (OpenRouter, Groq, Free.ai) and veeria pools them, moving on when one hits its limit." />
              <Opt on={prefs.modelMode === 'premium'} onPick={() => prefs.setPref('modelMode', 'premium')} title="Premium"
                text="Your own API keys for OpenAI, Anthropic, Google, Groq, OpenRouter or GMI Cloud. veeria calls them directly." />
              <Opt on={prefs.modelMode === 'sub'} onPick={() => prefs.setPref('modelMode', 'sub')} title="Sub"
                text="Your coding plan: veeria drives Codex, Claude Code or Gemini CLI with their own login." />
            </div>
            <div className="vx-onb-models">
              <div className="vx-onb-model"><Icon name="lock" size={14} /> <span>Keys stay in your keychain. Each model shows whether its provider may keep or train on your code. Switch any time from the model picker.</span></div>
            </div>
          </>
        )}

        {i === 3 && (
          <>
            <h1 className="display">Pick something to work on</h1>
            <div className="vx-onb-starts">
              <button className="vx-onb-start primary" disabled={busy || opening} onClick={() => void start(() => openSample())}>
                <span className="vx-onb-start-title"><Icon name="play" size={15} /> Try the sample project</span>
                <span className="soft">A small Express API with a React page. Ask veeria to add login and walk through one real review.</span>
              </button>
              <button className="vx-onb-start" disabled={busy || opening} onClick={() => void start(() => openFolder())}>
                <span className="vx-onb-start-title"><Icon name="folder" size={15} /> Open a project folder</span>
                <span className="soft">Not a git repository yet? veeria runs git init for you.</span>
              </button>
              {recentProjects().slice(0, 3).map((r) => (
                <button key={r.path} className="vx-onb-start small" disabled={busy || opening} onClick={() => void start(() => openFolder(r.path))}>
                  <span className="vx-onb-start-title"><Icon name="folder" size={13} /> {r.name}</span>
                </button>
              ))}
            </div>
            {(localErr || err) && <p className="vx-welcome-error">{localErr ?? err}</p>}
          </>
        )}

        <div className="vx-onb-nav">
          {i > 0 && <button className="btn ghost" onClick={() => setI(i - 1)}>Back</button>}
          {i < STEPS.length - 1 && <button className="btn primary" onClick={next}>Continue <kbd>{showChord('enter')}</kbd></button>}
          <span style={{ flex: 1 }} />
          <button className="btn ghost vx-onb-skip" onClick={finish}>{i < STEPS.length - 1 ? 'Skip setup' : 'Not now'}</button>
        </div>
      </main>
    </div>
  );
}

function Opt({ on, onPick, title, text, tag }: { on: boolean; onPick: () => void; title: string; text: string; tag?: string }) {
  return (
    <button role="radio" aria-checked={on} className={`vx-onb-opt ${on ? 'on' : ''}`} onClick={onPick}>
      <span className="vx-onb-radio" />
      <span>
        <span className="vx-onb-opt-title">{title}{tag && <span className="vx-onb-tag">{tag}</span>}</span>
        <span className="soft">{text}</span>
      </span>
    </button>
  );
}
