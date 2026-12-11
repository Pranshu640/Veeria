"use client";
import { useState } from "react";
import Image from "next/image";
import { Lumi } from "./lumi";
import { Desktop } from "./desktop";

const paths = [
  {
    label: "I’ll write it",
    image: "coach",
    title: "Get a hint while you work.",
    text: "Take the login route yourself. When the request uses the wrong method, Lumi shows you what to check right beside the line you wrote.",
    alt: "Coach flags the incorrect request method and hints at the right one",
  },
  {
    label: "Lumi writes it",
    image: "review",
    title: "Read the reason before you decide.",
    text: "Let the agent draft a change. Veeria explains what the session cookie does and lets you ask a question, edit the proposal, accept it or reject it.",
    alt: "A real inline review showing the reason for the new session cookie settings",
  },
];
export function Coach() {
  const [index, set] = useState(0);
  const item = paths[index];
  return (
    <section className="wrap split coach" id="coach">
      <div className="copy">
        <div className="eyebrow">Coach mode</div>
        <h2>
          Keep the part <em>you want to learn.</em>
        </h2>
        <p>
          Hand off the familiar work. Pick one step to write yourself and get
          feedback in the editor.
        </p>
        <div className="choice">
          {paths.map(({ label }, i) => (
            <button
              key={label}
              aria-pressed={index === i}
              onClick={() => set(i)}
            >
              {label}
            </button>
          ))}
        </div>
        <Desktop>Try the login project ↗</Desktop>
      </div>
      <div className="coach-example">
        <Lumi
          pose="play"
          tip="I left a hint on line seven. And some fur on the keyboard."
        />
        <div className={"lesson " + item.image}>
          <Image
            key={item.image}
            src={"/tour/" + item.image + ".png"}
            width={1440}
            height={900}
            unoptimized
            alt={item.alt}
          />
        </div>
        <div className="lesson-note" aria-live="polite">
          <strong>{item.title}</strong> {item.text}
        </div>
      </div>
    </section>
  );
}
