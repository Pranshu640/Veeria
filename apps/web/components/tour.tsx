"use client";
import Image from "next/image";
import { useRef, useState } from "react";
import { motion, MotionConfig } from "framer-motion";
import { Icon } from "./icons";
const shots = [
  ["Plan", "Inspect the proposed work before the first edit."],
  ["Review", "Read a diff in context and decide which lines to keep."],
  ["Flow", "Follow calls across the project to see where a request travels."],
  ["Coach", "Take over part of the task with hints and feedback."],
];
export function Tour() {
  const [index, set] = useState(0);
  const zoom = useRef<HTMLDialogElement>(null);
  const [name, caption] = shots[index];
  const step = (n: number) => set((i) => (i + n + shots.length) % shots.length);
  const picture = (
    <Image
      src={"/tour/" + name.toLowerCase() + ".png"}
      alt={name + " in the Veeria desktop IDE"}
      width={1440}
      height={900}
      sizes="(max-width: 1180px) 96vw, 1140px"
      unoptimized
    />
  );
  return (
    <MotionConfig reducedMotion="user">
      <section className="tour wrap" id="tour">
        <div className="eyebrow">Inside the desktop app</div>
        <h2>
          One change <em>at a time.</em>
        </h2>
        <div className="row" id="modes">
          {shots.map(([label], i) => (
            <button
              key={label}
              className="tour-mode"
              onClick={() => set(i)}
              aria-pressed={i === index}
            >
              {i === index && (
                <motion.span
                  layoutId="tour-background"
                  className="tour-bg"
                  transition={{ type: "spring", stiffness: 390, damping: 34 }}
                />
              )}
              {label}
            </button>
          ))}
        </div>
        <p id="caption" aria-live="polite">
          {caption}
        </p>
        <button
          id="enlarge"
          aria-label="Enlarge screenshot"
          onClick={() => zoom.current?.showModal()}
        >
          <motion.span
            key={index}
            initial={{ opacity: 0.7, y: 5 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22 }}
          >
            {picture}
          </motion.span>
          <Icon name="expand" />
        </button>
        <dialog
          id="zoom"
          ref={zoom}
          aria-label="Desktop tour"
          onKeyDown={(e) => {
            if (e.key === "ArrowLeft") step(-1);
            if (e.key === "ArrowRight") step(1);
          }}
        >
          <button
            aria-label="Close"
            className="close"
            onClick={() => zoom.current?.close()}
          >
            <Icon name="close" />
          </button>
          {picture}
          <div className="row">
            <button onClick={() => step(-1)}>← Previous</button>
            <span aria-live="polite">
              {name} · {index + 1} / 4
            </span>
            <button onClick={() => step(1)}>Next →</button>
          </div>
        </dialog>
      </section>
    </MotionConfig>
  );
}
