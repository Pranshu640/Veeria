"use client";
import Image from "next/image";
import { useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Lumi } from "./lumi";

const steps = [
  {
    title: "Someone clicks Sign in",
    body: "Start at the form a customer sees. Follow its request to find out which parts of the app need to work together.",
    x: 34,
    y: 9,
    w: 32,
    h: 11,
  },
  {
    title: "The request reaches the server",
    body: "The new sign-in route connects the form to the server. A small edit here can break the journey even if the form looks perfect.",
    x: 34,
    y: 41,
    w: 32,
    h: 11,
  },
  {
    title: "The password gets checked",
    body: "The sign-in handler asks a separate service to check the password. That’s where to look if a correct password keeps failing.",
    x: 43,
    y: 86,
    w: 29,
    h: 11,
  },
  {
    title: "A session starts",
    body: "Sign-up and sign-in both create sessions. Now you know to test both paths before changing how long someone stays signed in.",
    x: 6,
    y: 86,
    w: 29,
    h: 11,
  },
];
export function Flow() {
  const [index, set] = useState(0);
  const reduced = useReducedMotion();
  const step = steps[index];
  return (
    <section id="flow" className="flow-band">
      <div className="wrap split">
        <div className="copy">
          <div className="eyebrow">Flow · Taskly</div>
          <h2>
            One button. <br />
            <em>What else changes?</em>
          </h2>
          <p>
            Follow a sign-in across five files. Flow shows where the new code
            connects to what you already have, so you know what to test.
          </p>
          <div className="path-options">
            {steps.map(({ title }, i) => (
              <div className="path-item" key={title}>
                <button onClick={() => set(i)} aria-pressed={i === index}>
                  <span>0{i + 1}</span>
                  {title}
                </button>
                {index === i && (
                  <motion.p initial={{ opacity: 0.6 }} animate={{ opacity: 1 }}>
                    {step.body}
                  </motion.p>
                )}
              </div>
            ))}
          </div>
        </div>
        <div className="map-side">
          <Lumi
            pose="walk"
            tip="Two paths lead to the same session code. I’d try a brand-new account, too."
          />
          <div className="call-map">
            <Image
              src="/tour/flow.png"
              alt="Veeria Flow showing sign-in and registration sharing the session service"
              width={1440}
              height={900}
              unoptimized
            />
            <motion.div
              className="map-focus"
              aria-hidden="true"
              initial={false}
              animate={{
                left: step.x + "%",
                top: step.y + "%",
                width: step.w + "%",
                height: step.h + "%",
              }}
              transition={{
                duration: reduced ? 0 : 0.43,
                ease: [0.2, 0.7, 0.2, 1],
              }}
            />
            {steps.map(({ title, x, y, w, h }, i) => (
              <button
                key={title}
                aria-label={"Highlight " + title}
                aria-pressed={index === i}
                onClick={() => set(i)}
                style={{
                  left: x + "%",
                  top: y + "%",
                  width: w + "%",
                  height: h + "%",
                }}
              />
            ))}
          </div>
          <div className="map-controls">
            <span aria-live="polite">
              {index + 1} / 4 · {step.title}
            </span>
            <button onClick={() => set((index + 1) % steps.length)}>
              {index === 3 ? "Replay ↺" : "Next →"}
            </button>
          </div>
          <p className="mobile-path" aria-live="polite">
            {step.body}
          </p>
        </div>
      </div>
    </section>
  );
}
