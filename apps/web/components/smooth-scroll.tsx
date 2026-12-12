"use client";

import Lenis from "lenis";
import { useEffect } from "react";

export function SmoothScroll() {
  useEffect(() => {
    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    let lenis: Lenis | undefined;

    function configure() {
      lenis?.destroy();
      lenis = reduced.matches
        ? undefined
        : new Lenis({
            autoRaf: true,
            anchors: true,
            stopInertiaOnNavigate: true,
            virtualScroll: ({ event, deltaX, deltaY }) =>
              !event.defaultPrevented &&
              !event.metaKey &&
              !event.shiftKey &&
              !event.altKey &&
              Math.abs(deltaY) > Math.abs(deltaX) &&
              !document.querySelector("dialog:modal"),
          });
    }

    // Hand off pending inertia to the keyboard or the IDE.
    const interrupt = () => lenis?.reset();
    const events = ["keydown", "pointerdown", "blur"];
    configure();
    reduced.addEventListener("change", configure);
    for (const event of events) window.addEventListener(event, interrupt);
    return () => {
      reduced.removeEventListener("change", configure);
      for (const event of events) window.removeEventListener(event, interrupt);
      lenis?.destroy();
    };
  }, []);

  return null;
}
