import { create } from 'zustand';
import { useStore, isViewTab, REVIEW_TAB } from '../state/store';
import { usePrefs } from '../state/prefs';

export type BriefTab = 'map' | 'changes' | 'code' | 'report';

/** What agent mode's briefing panel shows: a tab, and for Code the function you picked. */
interface Brief {
  tab: BriefTab;
  file: string | null;
  symbol: string | null;
  /** The review card to scroll to in the Code tab, if any. */
  hunkId: string | null;
  /** The thread list as a drawer, for windows too narrow to show it beside the chat. */
  railOpen: boolean;
  setTab(tab: BriefTab): void;
  show(file: string, symbol?: string | null, hunkId?: string | null): void;
  reset(): void;
}

const EMPTY = { tab: 'map' as BriefTab, file: null, symbol: null, hunkId: null, railOpen: false };

export const useBrief = create<Brief>((set) => ({
  ...EMPTY,
  setTab: (tab) => set({ tab }),
  show: (file, symbol = null, hunkId = null) => set({ tab: 'code', file, symbol, hunkId }),
  reset: () => set(EMPTY),
}));

export const agentMode = () => usePrefs.getState().layout === 'agent';

/**
 * Show a file (and a review card in it). In agent mode it opens in the briefing
 * panel's Code tab; in editor mode, in the editor as before.
 */
export function reveal(file: string, opts: { symbol?: string | null; hunkId?: string | null } = {}) {
  const st = useStore.getState();
  // open() loads the file's text, so the Code tab has it. A file not written yet is left alone.
  if (!agentMode() || st.tree.includes(file)) st.open(file);
  if (opts.hunkId) st.focusHunk(opts.hunkId);
  if (agentMode()) useBrief.getState().show(file, opts.symbol ?? null, opts.hunkId ?? null);
}

/** Everything the open thread changed, in one tab. Agent mode has no tabs, so it leaves for the editor. */
export function openReview() {
  if (agentMode()) usePrefs.getState().setPref('layout', 'editor');
  useStore.getState().open(REVIEW_TAB);
}

/** Put a question about a function in the message box, ready to send or edit. */
export function askAbout(symbol: string, file: string) {
  useStore.setState({ draft: `What does ${symbol} in ${file} do, and why did it change?` });
  requestAnimationFrame(() => document.getElementById('vx-cmp')?.focus());
}

// A picked function belongs to its project and thread: start clean on a switch.
useStore.subscribe((s, prev) => {
  if (s.project?.id !== prev.project?.id || s.threadId !== prev.threadId) useBrief.getState().reset();
  if (!agentMode()) return;
  // Agent mode has no side bar or editor tabs: views that live there send you to the editor,
  // and a file opened from the palette shows in the Code tab.
  if (s.panel !== prev.panel) return usePrefs.getState().setPref('layout', 'editor');
  if (s.active && s.active !== prev.active) {
    if (isViewTab(s.active)) return usePrefs.getState().setPref('layout', 'editor');
    const stepFile = s.currentStepId ? s.plan?.steps.find((x) => x.id === s.currentStepId)?.file : undefined;
    if (s.active !== stepFile && s.active !== useBrief.getState().file) useBrief.getState().show(s.active);
  }
});
