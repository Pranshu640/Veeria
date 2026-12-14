import { useEffect } from 'react';
import { useStore, stepHunks, reviewUnits, dependentsOf } from './store';
import { unitDecision } from '../editor/HunkCard';
import { commandForKey, runCommand } from '../commands/registry';

/** Global keyboard: ⌘K palette, ⌘J agent panel, and the review keymap (J/K, A, R, ?, E, Enter, ⇧Enter, ⌘Enter). */
export function useGlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      const mod = e.metaKey || e.ctrlKey;
      // Registered commands first (palette, files, tabs, panels, ⌘↵ ...).
      const cmd = commandForKey(e);
      if (cmd) {
        e.preventDefault();
        e.stopPropagation();
        runCommand(cmd.id, 'key');
        return;
      }
      if (st.paletteOpen) return;

      const t = e.target as HTMLElement;
      // Inputs inside cards live in Monaco view zones but are ours, not the editor's.
      const inMonaco = !!t.closest?.('.monaco-editor') && !t.closest?.('.vx-zone');
      const typing = (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) && !inMonaco;

      if (mod && e.key === 'Enter') return;

      const sid = st.currentStepId;
      const step = sid ? st.plan?.steps.find((x) => x.id === sid) : undefined;
      if (typing || !step || step.mode !== 'review' || st.active !== step.file || mod || e.altKey) return;
      if (inMonaco && !t.closest('.vx-review-ro')) return;

      const units = reviewUnits(stepHunks(st.hunks, step.id));
      if (!units.length) return;
      const idx = Math.max(0, units.findIndex((u) => u.id === st.focusedHunk));
      const cur = units[idx];
      const decided = (u: (typeof units)[number]) => unitDecision(u.hunkIds.map((id) => st.hunks[id])) !== 'pending';
      const nextOpen = (from: number) => {
        for (let i = 1; i <= units.length; i++) {
          const u = units[(from + i) % units.length];
          if (!decided(u)) return u.id;
        }
        return null;
      };
      const k = e.key;
      const handled = () => { e.preventDefault(); e.stopPropagation(); };

      if (k === 'j' || (k === 'ArrowDown' && !inMonaco)) { handled(); st.focusHunk(units[Math.min(units.length - 1, idx + 1)].id); return; }
      if (k === 'k' || (k === 'ArrowUp' && !inMonaco)) { handled(); st.focusHunk(units[Math.max(0, idx - 1)].id); return; }
      if (!cur) return;
      const decideAll = (d: 'accepted' | 'rejected') => {
        cur.hunkIds.forEach((id) => st.decide(id, d));
        const n = nextOpen(idx);
        if (n) setTimeout(() => useStore.getState().focusHunk(n), 120);
      };
      if (k === 'Enter' && e.shiftKey) { handled(); st.acceptRoutine(step.id); return; }
      if (k === 'a' && cur.tier === 'risky') { handled(); decideAll('accepted'); return; }
      if (k === 'Enter' && cur.tier === 'routine') {
        handled();
        st.confirmSymbol(step.id, cur.symbol);
        const n = nextOpen(idx);
        if (n) setTimeout(() => useStore.getState().focusHunk(n), 120);
        return;
      }
      if (k === 'r') {
        handled();
        // Kept changes that use what this one adds: ask first (VEE-031).
        if (dependentsOf(st.hunks, cur.hunkIds).length) useStore.setState({ cardCmd: { unitId: cur.id, cmd: 'deps', n: Date.now() } });
        else decideAll('rejected');
        return;
      }
      if (k === '?' || k === 'e') {
        handled();
        useStore.setState({ cardCmd: { unitId: cur.id, cmd: k === '?' ? 'ask' : 'edit', n: Date.now() } });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
