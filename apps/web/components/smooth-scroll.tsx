"use client";

import { useEffect } from "react";

export function SmoothScroll() {
  useEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const listeners = new AbortController();
    const { signal } = listeners;
    let frame = 0;
    let target = 0;
    let position = 0;
    let last = 0;

    function stop() {
      cancelAnimationFrame(frame);
      frame = 0;
    }

    function glide(now: number) {
      frame = 0;
      // Yield to native navigation, focus changes and scrollbar drags.
      if (
        Math.abs(scrollY - position) > 1 ||
        document.querySelector("dialog:modal")
      )
        return;
      // Exponential easing keeps the same feel at 60 Hz and 120 Hz.
      const remaining =
        (target - position) * Math.exp(-Math.max(0, now - last) / 75);
      last = now;
      position = Math.abs(remaining) < 1 ? target : target - remaining;
      window.scrollTo({ top: position, behavior: "instant" });
      if (position !== target) frame = requestAnimationFrame(glide);
    }

    function wheel(event: WheelEvent) {
      if (
        reduced.matches ||
        !event.cancelable ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        event.altKey ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY) ||
        document.querySelector("dialog:modal")
      )
        return;
      const panel =
        event.target instanceof Element &&
        event.target.closest("pre, .desktop-scroll");
      if (panel && panel.scrollHeight > panel.clientHeight) return;

      const unit =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE
          ? 16
          : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
            ? innerHeight
            : 1;
      const delta = event.deltaY * unit;
      const limit =
        document.documentElement.scrollHeight -
        document.documentElement.clientHeight;
      if (!frame || Math.abs(scrollY - position) > 1) {
        position = target = scrollY;
        last = performance.now();
      }
      // Reverse immediately instead of having to fight the previous glide.
      if ((target - position) * delta < 0) target = position;
      target = Math.max(0, Math.min(limit, target + delta));
      if (target === position) return stop();
      event.preventDefault();
      if (!frame) frame = requestAnimationFrame(glide);
    }

    window.addEventListener("wheel", wheel, { passive: false, signal });
    for (const input of [
      "pointerdown",
      "keydown",
      "touchstart",
      "blur",
      "hashchange",
      "popstate",
    ]) {
      window.addEventListener(input, stop, { passive: true, signal });
    }
    reduced.addEventListener("change", stop, { signal });
    return () => {
      stop();
      listeners.abort();
    };
  }, []);

  return null;
}
