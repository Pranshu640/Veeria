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
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    onStart();
    const x0 = e.clientX;
    const move = (ev: PointerEvent) => onDrag(ev.clientX - x0);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('vx-dragging');
    };
    document.body.classList.add('vx-dragging');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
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
