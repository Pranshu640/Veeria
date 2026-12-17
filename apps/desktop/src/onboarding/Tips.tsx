import { useState } from 'react';
import { useStore, stepHunks } from '../state/store';
import { usePrefs } from '../state/prefs';
import { Lumi } from '../lumi/Lumi';
import { Icon } from '../shell/Icon';
import { shortcutOf, showChord } from '../commands/registry';

/**
 * The guided first task: one short tip at a time, the first time each part of the loop shows up.
 * Each tip is shown once; "Turn off tips" stops them, Help brings them back.
 */
type TipId = 'plan' | 'routine' | 'risky' | 'coach' | 'check' | 'questions' | 'done';

const SEEN = 'veeria.tipsSeen';
const seenList = (): TipId[] => { try { return JSON.parse(localStorage.getItem(SEEN) ?? '[]'); } catch { return []; } };

function tipText(id: TipId): string {
  switch (id) {
    case 'plan': return `This is the plan: one file per step, in order. Edit or reorder steps, switch a step to Coach if you want to write it yourself, then approve (${shortcutOf('lumi.apply') ?? showChord('mod+enter')}).`;
    case 'routine': return 'Routine code comes one function at a time. Read the card, then confirm the whole function with Enter, or reject it with R.';
    case 'risky': return 'Risky code (auth, data, payments, concurrency) is shown hunk by hunk. A accepts, R rejects, ? asks veeria why. Apply once every hunk is decided.';
    case 'coach': return `Coach mode: you write this step your own way. veeria checks as you type, helps in small steps when you ask, and judges what your code does on ${showChord('mod+enter')}, not how it is spelled.`;
    case 'check': return 'After each applied step veeria runs a check. A failing check stops the plan until you decide what to do.';
    case 'questions': return 'A few questions to check what you just read stuck. Questions about a change become mandatory when you turn on Answers required in Settings; walkthrough questions stay optional.';
    case 'done': return 'That is the whole loop. The Flow view shows every function the change touched, and the git panel can commit the steps.';
  }
}

function useCurrentTip(): TipId | null {
  const on = usePrefs((p) => p.tips);
  const pick = useStore((s) => {
    const step = s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId) : undefined;
    const hs = step ? stepHunks(s.hunks, step.id) : [];
    const want: TipId[] = [];
    if (s.plan?.status === 'draft') want.push('plan');
    if (s.coach) want.push('coach');
    if (step?.mode === 'review' && hs.some((h) => h.tier === 'risky' && h.decision === 'pending')) want.push('risky');
    if (step?.mode === 'review' && hs.some((h) => h.tier === 'routine' && h.decision === 'pending')) want.push('routine');
    if (s.feed.some((f) => f.kind === 'questions' && !f.cleared && !f.skipped)) want.push('questions');
    if (s.feed.some((f) => f.kind === 'check')) want.push('check');
    if (s.plan?.status === 'done') want.push('done');
    return want.join(',');
  });
  if (!on || !pick) return null;
  const seen = seenList();
  return (pick.split(',') as TipId[]).find((t) => !seen.includes(t)) ?? null;
}

export function Tip() {
  const id = useCurrentTip();
  const [, force] = useState(0);
  if (!id) return null;
  const dismiss = () => {
    localStorage.setItem(SEEN, JSON.stringify([...new Set([...seenList(), id])]));
    force((n) => n + 1);
  };
  return (
    <div className="vx-tip" role="note">
      <Lumi mood="look" />
      <span className="vx-tip-text">{tipText(id)}</span>
      <div className="vx-tip-actions">
        <button className="btn ghost xs" onClick={dismiss}>Got it</button>
        <button className="btn ghost xs muted" onClick={() => usePrefs.getState().setPref('tips', false)}>Turn off tips</button>
      </div>
    </div>
  );
}
