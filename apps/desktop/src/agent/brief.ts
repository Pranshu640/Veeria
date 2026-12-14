import { create } from 'zustand';
import { useStore } from '../state/store';
import { usePrefs } from '../state/prefs';

export type BriefTab = 'map' | 'changes' | 'code' | 'report';

/** What agent mode's briefing panel shows: a tab, and for Code the function you picked. */
interface Brief {
  tab: BriefTab;
  file: string | null;
  symbol: string | null;
  setTab(tab: BriefTab): void;
  show(file: string, symbol?: string | null): void;
}

export const useBrief = create<Brief>((set) => ({
  tab: 'map',
  file: null,
  symbol: null,
  setTab: (tab) => set({ tab }),
  show: (file, symbol = null) => set({ tab: 'code', file, symbol }),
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
  if (agentMode()) useBrief.getState().show(file, opts.symbol ?? null);
}

/** Put a question about a function in the message box, ready to send or edit. */
export function askAbout(symbol: string, file: string) {
  useStore.setState({ draft: `What does ${symbol} in ${file} do, and why did it change?` });
  requestAnimationFrame(() => document.getElementById('vx-cmp')?.focus());
}
