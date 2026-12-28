import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useAriaShortcut, useShortcut } from '../commands/registry';

const MIN_ZOOM = 0.2;
const FIT_MIN_ZOOM = 0.05;
const MAX_ZOOM = 3;
const STEP_FACTOR = 1.25;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type ZoomAction = 'in' | 'out' | 'reset' | 'fit';

/** Shared scrollable, zoomable canvas for Flow view and Code map. */
export function ZoomCanvas({ width, height, children }: { width: number; height: number; children: ReactNode }) {
  const [zoom, setZoom] = useState(1);
  const [animate, setAnimate] = useState(false);
  const zoomRef = useRef(1);
  const canvasRef = useRef<HTMLDivElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const anchorRef = useRef<{ cx: number; cy: number; px: number; py: number } | null>(null);
  const resetScrollRef = useRef(false);

  const zoomInKey = useShortcut('flow.zoomIn');
  const zoomOutKey = useShortcut('flow.zoomOut');
  const resetKey = useShortcut('flow.zoomReset');
  const fitKey = useShortcut('flow.fit');

  const zoomInAria = useAriaShortcut('flow.zoomIn');
  const zoomOutAria = useAriaShortcut('flow.zoomOut');
  const resetAria = useAriaShortcut('flow.zoomReset');
  const fitAria = useAriaShortcut('flow.fit');

  const zoomIn = useCallback(() => {
    anchorRef.current = null;
    resetScrollRef.current = false;
    setAnimate(true);
    const next = clamp(+(zoomRef.current * STEP_FACTOR).toFixed(2), MIN_ZOOM, MAX_ZOOM);
    zoomRef.current = next;
    setZoom(next);
  }, []);

  const zoomOut = useCallback(() => {
    anchorRef.current = null;
    resetScrollRef.current = false;
    setAnimate(true);
    const next = clamp(+(zoomRef.current / STEP_FACTOR).toFixed(2), MIN_ZOOM, MAX_ZOOM);
    zoomRef.current = next;
    setZoom(next);
  }, []);

  const zoomReset = useCallback(() => {
    anchorRef.current = null;
    resetScrollRef.current = false;
    setAnimate(true);
    zoomRef.current = 1;
    setZoom(1);
  }, []);

  const fit = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || !width || !height) return;
    const availW = Math.max(1, canvas.clientWidth - 16);
    const availH = Math.max(1, canvas.clientHeight - 16);
    const next = clamp(Math.min(1, availW / width, availH / height), FIT_MIN_ZOOM, MAX_ZOOM);
    anchorRef.current = null;
    setAnimate(true);
    if (next === zoomRef.current) {
      resetScrollRef.current = false;
      canvas.scrollLeft = 0;
      canvas.scrollTop = 0;
      return;
    }
    resetScrollRef.current = true;
    zoomRef.current = next;
    setZoom(next);
  }, [width, height]);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const sizer = sizerRef.current;
      if (!sizer) return;
      const rect = el.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * 0.004);
      const prev = zoomRef.current;
      const next = clamp(prev * factor, MIN_ZOOM, MAX_ZOOM);
      if (next === prev) return;
      resetScrollRef.current = false;
      setAnimate(false);
      if (anchorRef.current) {
        anchorRef.current.px = px;
        anchorRef.current.py = py;
      } else {
        anchorRef.current = {
          cx: (el.scrollLeft + px - sizer.offsetLeft) / prev,
          cy: (el.scrollTop + py - sizer.offsetTop) / prev,
          px,
          py,
        };
      }
      zoomRef.current = next;
      setZoom(next);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useLayoutEffect(() => {
    zoomRef.current = zoom;
    const el = canvasRef.current;
    const sizer = sizerRef.current;
    if (!el || !sizer) return;
    if (resetScrollRef.current) {
      resetScrollRef.current = false;
      anchorRef.current = null;
      el.scrollLeft = 0;
      el.scrollTop = 0;
      return;
    }
    const a = anchorRef.current;
    if (!a) return;
    anchorRef.current = null;
    el.scrollLeft = Math.max(0, a.cx * zoom + sizer.offsetLeft - a.px);
    el.scrollTop = Math.max(0, a.cy * zoom + sizer.offsetTop - a.py);
  }, [zoom]);

  useEffect(() => {
    const onZoom = (e: Event) => {
      const el = canvasRef.current;
      if (!el || el.offsetParent === null) return;
      const groupEl = el.closest('.vx-group');
      if (groupEl?.parentElement?.querySelector('.vx-group.focused') && !groupEl.classList.contains('focused')) return;
      const action = (e as CustomEvent<ZoomAction>).detail;
      if (action === 'in') zoomIn();
      else if (action === 'out') zoomOut();
      else if (action === 'reset') zoomReset();
      else if (action === 'fit') fit();
    };
    window.addEventListener('vx-flow-zoom', onZoom);
    return () => window.removeEventListener('vx-flow-zoom', onZoom);
  }, [zoomIn, zoomOut, zoomReset, fit]);

  return (
    <div className="vx-flow-wrap">
      <div className="vx-flow-canvas" ref={canvasRef}>
        <div
          className="vx-flow-sizer"
          ref={sizerRef}
          style={{ width: Math.ceil(width * zoom), height: Math.ceil(height * zoom) }}
        >
          <div
            className={`vx-flow-stage${animate ? ' animate' : ''}`}
            style={{ width, height, transform: `scale(${zoom})`, transformOrigin: '0 0' }}
          >
            {children}
          </div>
        </div>
      </div>
      <div className="vx-zoom-bar" role="toolbar" aria-label="Diagram zoom">
        <button
          type="button"
          className="btn ghost sm"
          onClick={zoomOut}
          disabled={zoom <= MIN_ZOOM}
          aria-label="Zoom out"
          aria-keyshortcuts={zoomOutAria}
          title={zoomOutKey ? `Zoom out (${zoomOutKey})` : 'Zoom out'}
        >
          −
        </button>
        <button
          type="button"
          className="btn ghost sm mono vx-zoom-pct"
          onClick={zoomReset}
          aria-label="Reset zoom to 100%"
          aria-keyshortcuts={resetAria}
          title={resetKey ? `Reset zoom to 100% (${resetKey})` : 'Reset zoom to 100%'}
        >
          {Math.round(zoom * 100)}%
        </button>
        <button
          type="button"
          className="btn ghost sm"
          onClick={zoomIn}
          disabled={zoom >= MAX_ZOOM}
          aria-label="Zoom in"
          aria-keyshortcuts={zoomInAria}
          title={zoomInKey ? `Zoom in (${zoomInKey})` : 'Zoom in'}
        >
          +
        </button>
        <button
          type="button"
          className="btn ghost sm"
          onClick={fit}
          aria-label="Fit to window"
          aria-keyshortcuts={fitAria}
          title={fitKey ? `Fit to window (${fitKey})` : 'Fit to window'}
        >
          Fit
        </button>
      </div>
    </div>
  );
}
