"use client";
import { useRef, type PointerEvent } from "react";
import { switchSky } from "@/lib/theme";

export function Sundial() {
  const drag = useRef<{
    start: number;
    phase: number;
    pointer: number;
    width: number;
  } | null>(null);
  const moved = useRef(false);
  function begin(e: PointerEvent<HTMLButtonElement>) {
    if (!e.isPrimary || e.button !== 0) return;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    moved.current = false;
    drag.current = {
      start: e.clientX,
      phase: parseFloat(getComputedStyle(el).getPropertyValue("--orbit")),
      pointer: e.pointerId,
      width: el.parentElement!.clientWidth * 0.68,
    };
  }
  function track(e: PointerEvent<HTMLButtonElement>) {
    const el = e.currentTarget;
    const d = drag.current;
    if (d && d.pointer === e.pointerId) {
      const delta = e.clientX - d.start;
      if (Math.abs(delta) > 5) moved.current = true;
      if (!moved.current) return;
      el.dataset.dragging = "";
      el.style.setProperty(
        "--orbit",
        String(Math.max(0, Math.min(1, d.phase + delta / d.width))),
      );
    } else if (!d && e.pointerType === "mouse") {
      const b = el.getBoundingClientRect();
      el.style.setProperty(
        "--lean",
        ((e.clientX - b.left) / b.width - 0.5) * 24 + "px",
      );
      el.style.setProperty(
        "--tilt",
        ((e.clientY - b.top) / b.height - 0.5) * 18 + "px",
      );
    }
  }
  function release(e: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointer !== e.pointerId) return;
    const el = e.currentTarget;
    if (moved.current && e.type === "pointerup")
      switchSky(Number(el.style.getPropertyValue("--orbit")) < 0.5);
    delete el.dataset.dragging;
    el.style.removeProperty("--orbit");
    drag.current = null;
  }
  return (
    <button
      type="button"
      className="sun-track"
      title="Drag the sky or click to switch themes"
      aria-label="Switch between sunrise and moonlight"
      onPointerDown={begin}
      onPointerMove={track}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onPointerLeave={(e) => {
        e.currentTarget.style.removeProperty("--lean");
        e.currentTarget.style.removeProperty("--tilt");
      }}
      onClick={(e) => {
        if (!moved.current || !e.detail) switchSky();
        moved.current = false;
      }}
    >
      <span className="orb">
        <svg aria-hidden="true" viewBox="0 0 128 128">
          <g fill="currentColor">
            {Array.from({ length: 12 }, (_, i) => (
              <rect
                key={i}
                transform={"rotate(" + i * 30 + " 64 64)"}
                x="62.7"
                y="2"
                width="2.6"
                height={i % 2 ? 6 : 10}
                rx="1.3"
              />
            ))}
          </g>
          <circle cx="64" cy="64" r="49" fill="currentColor" />
          <g
            className="glint"
            fill="none"
            stroke="#fff2b8"
            strokeWidth="2.5"
            strokeLinecap="round"
          >
            <path d="M31 47Q36 36 48 31M54 29L56 28" />
          </g>
          <g className="craters" fill="#decb97">
            <circle cx="84" cy="79" r="8" />
            <circle cx="71" cy="93" r="4" />
            <circle cx="35" cy="65" r="5" />
          </g>
        </svg>
      </span>
    </button>
  );
}
