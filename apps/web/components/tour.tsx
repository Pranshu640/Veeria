"use client";
import Image from "next/image";
import { useState, useRef, useEffect } from "react";
import {
  motion,
  MotionConfig,
  useReducedMotion,
  useInView,
} from "framer-motion";
import { Icon } from "./icons";
import { Lumi } from "./lumi";

const shots = [
  {
    name: "Plan",
    text: "A login request becomes five steps. You can choose who writes each file.",
    origin: "100% 31%",
    scale: 1.48,
  },
  {
    name: "Review",
    text: "A change to the session cookie affects sign-in. Veeria pauses at the line that matters.",
    origin: "46% 36%",
    scale: 1.85,
  },
  {
    name: "Coach",
    text: "Take the keyboard for one route. Lumi checks your attempt and offers a hint.",
    origin: "46% 22%",
    scale: 1.92,
  },
  {
    name: "Flow",
    text: "See the whole sign-in path, from the form to the code that checks a password.",
    origin: "43% 45%",
    scale: 1.24,
  },
];
function Shot({
  index,
  priority = false,
}: {
  index: number;
  priority?: boolean;
}) {
  const { name } = shots[index];
  return (
    <Image
      src={"/tour/" + name.toLowerCase() + ".png"}
      alt={name + " in the Veeria desktop app with the Taskly sample"}
      width={1440}
      height={900}
      priority={priority}
      unoptimized
    />
  );
}

export function Tour() {
  const [index, set] = useState(1);
  const [mode, setMode] = useState<"auto" | "play" | "stop">("auto");
  const [detail, focus] = useState(false);
  const zoom = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const visible = useInView(stage, { amount: 0.22 });
  const reduced = useReducedMotion();
  const playing = mode === "play" || (mode === "auto" && reduced === false);
  const shot = shots[index];
  function select(n: number) {
    setMode("stop");
    set((n + shots.length) % shots.length);
    focus(true);
  }
  useEffect(() => {
    if (!visible || !playing) return;
    const t = setTimeout(
      () => {
        if (!detail) {
          focus(true);
          return;
        }
        if (mode === "auto") {
          setMode("stop");
          return;
        }
        focus(false);
        set((n) => (n + 1) % shots.length);
      },
      detail ? 4600 : 2300,
    );
    return () => clearTimeout(t);
  }, [visible, playing, detail, mode]);
  return (
    <MotionConfig reducedMotion="user">
      <div id="review" ref={stage} className="product-view">
        <Lumi
          pose="look"
          tip="I stop here because this edit changes how Taskly keeps you signed in."
        />
        <div className="capture">
          <button
            className="camera"
            aria-label={detail ? "Show full app" : "Zoom into " + shot.name}
            onClick={() => {
              setMode("stop");
              focus(!detail);
            }}
          >
            <motion.span
              className="photo"
              key={index}
              initial={{ opacity: 0.88, scale: 1 }}
              animate={{ opacity: 1, scale: detail ? shot.scale : 1 }}
              style={{ transformOrigin: shot.origin }}
              transition={{
                scale: {
                  duration: reduced ? 0 : 1.05,
                  ease: [0.2, 0.75, 0.22, 1],
                },
                opacity: { duration: 0.25 },
              }}
            >
              <Shot index={index} priority={index === 1} />
            </motion.span>
          </button>
          <button
            className="enlarge"
            aria-label="Enlarge desktop capture"
            onClick={() => {
              setMode("stop");
              zoom.current?.showModal();
            }}
          >
            <Icon name="expand" />
          </button>
        </div>
        <div className="tour-controls">
          <div className="tour-switch">
            <button
              className="autoplay"
              aria-label={playing ? "Pause tour" : "Play tour"}
              onClick={() => {
                if (playing) setMode("stop");
                else {
                  focus(false);
                  setMode("play");
                }
              }}
            >
              {playing ? (
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path strokeWidth="3" d="M6 4v12m8-12v12" />
                </svg>
              ) : (
                <Icon name="play" />
              )}
            </button>
            {shots.map(({ name }, i) => (
              <button
                key={name}
                onClick={() => select(i)}
                aria-pressed={i === index}
              >
                {i === index && (
                  <motion.span className="selection" layoutId="shot-active" />
                )}
                {name}
              </button>
            ))}
          </div>
          <p aria-live={playing ? "off" : "polite"}>{shot.text}</p>
        </div>
        <dialog
          id="zoom"
          ref={zoom}
          aria-label="Desktop captures"
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") select(index - 1);
            if (e.key === "ArrowRight") select(index + 1);
          }}
        >
          <button
            aria-label="Close"
            className="close"
            onClick={() => zoom.current?.close()}
          >
            <Icon name="close" />
          </button>
          <Shot index={index} />
          <div className="row">
            <button onClick={() => select(index - 1)}>← Previous</button>
            <span aria-live="polite">
              {shot.name} · {index + 1} / 4
            </span>
            <button onClick={() => select(index + 1)}>Next →</button>
          </div>
        </dialog>
      </div>
    </MotionConfig>
  );
}
