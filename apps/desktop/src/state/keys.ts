import { useEffect } from 'react';
import { useStore, stepHunks, reviewUnits, SETTINGS_TAB } from './store';
import { unitDecision } from '../editor/HunkCard';
import { openFolder } from './workspace';

/** Global keyboard: ⌘K palette, ⌘J agent panel, and the review keymap (J/K, A, R, ?, E, Enter, ⌘Enter). */
export function useGlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const st = useStore.getState();
      const mod = e.metaKey || e.ctrlKey;
      // ⌘K and ⌘⇧P: commands. ⌘P: files. ⌘⇧O: symbols here. ⌃G: go to line.
      if (mod && (e.key.toLowerCase() === 'k' || (e.shiftKey && e.key.toLowerCase() === 'p'))) {
        e.preventDefault();
        st.setPalette(!st.paletteOpen, '>');
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        st.setPalette(true, '');
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        st.setPalette(true, '@');
        return;
      }
      if (e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'g') {
        e.preventDefault();
        st.setPalette(true, ':');
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        void openFolder();
        return;
      }
      if (mod && !e.shiftKey && e.key === '\\') {
        e.preventDefault();
        st.splitRight();
        return;
      }
      if (mod && !e.shiftKey && !e.altKey && (e.key === '1' || e.key === '2') && st.groups.length > 1) {
        e.preventDefault();
        st.focusGroup(Number(e.key) - 1);
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        st.reopenClosed();
        return;
      }
      if (e.ctrlKey && e.key === 'Tab' && st.tabs.length > 1) {
        e.preventDefault();
        const i = st.active ? st.tabs.indexOf(st.active) : 0;
        const n = st.tabs.length;
        useStore.setState({ active: st.tabs[(i + (e.shiftKey ? n - 1 : 1)) % n] });
        return;
      }
      if (mod && e.altKey && /^[1-9]$/.test(e.code.replace('Digit', ''))) {
        // ⌥⌘1–9 jumps to a tab; 9 is always the last.
        const d = Number(e.code.replace('Digit', ''));
        const t = d === 9 ? st.tabs[st.tabs.length - 1] : st.tabs[d - 1];
        if (t) { e.preventDefault(); useStore.setState({ active: t }); }
        return;
      }
      if (mod && !e.shiftKey && e.key.toLowerCase() === 'w' && st.active) {
        e.preventDefault();
        st.closeTab(st.active);
        return;
      }
      if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        st.toggleAgent();
        return;
      }
      if (mod && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        st.setPanel('search');
        return;
      }
      if (mod && e.key === ',') {
        e.preventDefault();
        st.open(SETTINGS_TAB);
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (st.active) void st.saveFile(st.active);
        return;
      }
      if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) {
        e.preventDefault();
        st.setTerm(!st.termOpen);
        return;
      }
      if (st.paletteOpen) return;

      const t = e.target as HTMLElement;
      // Inputs inside cards live in Monaco view zones but are ours, not the editor's.
      const inMonaco = !!t.closest?.('.monaco-editor') && !t.closest?.('.vx-zone');
      const typing = (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) && !inMonaco;

      // ⌘↵ approves the plan or applies the step, wherever focus is.
      if (mod && e.key === 'Enter') {
        if (st.plan?.status === 'draft') { e.preventDefault(); st.approvePlan(); return; }
        const sid = st.currentStepId;
        if (sid) {
          const hs = stepHunks(st.hunks, sid);
          if (hs.length && !hs.some((h) => h.decision === 'pending')) { e.preventDefault(); st.applyStep(sid); }
        }
        return;
      }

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
      if (k === 'a' && cur.tier === 'risky') { handled(); decideAll('accepted'); return; }
      if (k === 'Enter' && cur.tier === 'routine') {
        handled();
        st.confirmSymbol(step.id, cur.symbol);
        const n = nextOpen(idx);
        if (n) setTimeout(() => useStore.getState().focusHunk(n), 120);
        return;
      }
      if (k === 'r') { handled(); decideAll('rejected'); return; }
      if (k === '?' || k === 'e') {
        handled();
        useStore.setState({ cardCmd: { unitId: cur.id, cmd: k === '?' ? 'ask' : 'edit', n: Date.now() } });
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
}
