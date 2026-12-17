import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';

/** Pane sizes you set by dragging, kept between launches. */
interface Panes {
  side: number;
  rail: number;
  brief: number;
  /** Relative widths of the split editors, one per group. */
  groups: number[];
  set(p: Partial<Omit<Panes, 'set'>>): void;
}

const KEY = 'veeria.panes';
const saved = (() => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Panes>; } catch { return {}; }
})();

export const usePanes = create<Panes>((set, get) => ({
  side: 260,
  rail: 232,
  brief: 480,
  groups: [],
  ...saved,
  set(p) {
    set(p);
    const { side, rail, brief, groups } = get();
    localStorage.setItem(KEY, JSON.stringify({ side, rail, brief, groups }));
  },
}));

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The window's width, kept current on resize. */
export function useWinWidth() {
  const [w, setW] = useState(window.innerWidth);
  useEffect(() => {
    const f = () => setW(window.innerWidth);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return w;
}

/** Space the chat and the editor always keep, whatever the side panes ask for. */
export const CHAT_MIN = 480;
export const EDITOR_MIN = 360;
const ACTIVITY_W = 48;
/** At or below this width the thread list becomes a drawer over the chat. */
export const RAIL_DRAWER_AT = 1180;

/**
 * The widths agent mode actually uses: saved sizes, cut down so the thread list
 * and briefing together still leave the chat CHAT_MIN wide.
 */
export function fitAgent(w: number, rail: number, brief: number) {
  const docked = w > RAIL_DRAWER_AT;
  let r = clamp(rail, 180, 420);
  const b = clamp(brief, 320, Math.max(320, w - (docked ? r : 0) - CHAT_MIN));
  r = docked ? clamp(r, 180, Math.max(180, w - b - CHAT_MIN)) : Math.min(r, w - 40);
  return { rail: r, brief: b, docked };
}

/** The agent panel's width, cut down so the narrowest side bar and EDITOR_MIN still fit beside it. */
export const fitAgentPanel = (w: number, agentW: number) =>
  clamp(agentW, 340, Math.max(340, Math.min(640, w - ACTIVITY_W - 180 - EDITOR_MIN)));

/** The side bar's width, cut down so the editor keeps EDITOR_MIN next to an open agent panel. */
export const fitSide = (w: number, side: number, agentW: number) =>
  clamp(side, 180, Math.max(180, Math.min(640, w - ACTIVITY_W - agentW - EDITOR_MIN)));

/**
 * A drag handle on a pane's edge. onDrag gets the pointer's distance from where the
 * drag started; arrow keys nudge by 16px; double-click resets.
 */
export function Splitter({ label, value, onStart, onDrag, onReset, className = '' }: {
  label: string;
  /** The size it controls, in px, for screen readers. */
  value: number;
  onStart: () => void;
  onDrag: (dx: number) => void;
  onReset?: () => void;
  className?: string;
}) {
  // Ends a drag in progress; also runs if the handle unmounts mid-drag.
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    onStart();
    const x0 = e.clientX;
    const move = (ev: PointerEvent) => onDrag(ev.clientX - x0);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      document.body.classList.remove('vx-dragging');
      stop.current = null;
    };
    stop.current?.();
    stop.current = up;
    document.body.classList.add('vx-dragging');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  const key = (e: React.KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
    if (!d) return;
    e.preventDefault();
    onStart();
    onDrag(d);
  };
  return (
    <div
      className={`vx-split ${className}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={4000}
      tabIndex={0}
      onPointerDown={down}
      onKeyDown={key}
      onDoubleClick={onReset}
    />
  );
}
