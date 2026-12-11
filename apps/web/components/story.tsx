"use client";
import { useState } from "react";
import { Lumi, Prints } from "./lumi";
import { Desktop } from "./desktop";

const tiers = [
  {
    label: "Mechanical",
    title: "Bring in an import.",
    copy: "The editor knows which import is missing. Veeria can apply that verified fix and keep it in the history.",
    decision: "Can apply automatically",
  },
  {
    label: "Routine",
    title: "Clean up an email address.",
    copy: "Trim spaces and lowercase the address so it matches the saved account. Confirm the whole helper in one go. You’ll still apply the step before the agent moves on.",
    decision: "Review the function",
  },
  {
    label: "Risky",
    title: "Change how a login persists.",
    copy: "A session cookie keeps a person signed in. Veeria pauses on the lines that change it and explains what each setting means before you decide.",
    decision: "Review each affected block",
  },
];
export function Risk() {
  const [index, set] = useState(2);
  const selected = tiers[index];
  return (
    <section className="wrap risk split" id="attention">
      <div className="copy">
        <div className="eyebrow">Working at your pace</div>
        <h2>
          Will it slow <em>me down?</em>
        </h2>
        <p>
          Veeria writes the code and can apply verified mechanical edits on its
          own. When a change needs approval, it takes you straight to the
          affected code and explains the decision. That can save a second pass
          through the diff when you need to debug or revisit the feature.
        </p>
        <p className="pace-note">
          If you want to leave a multi-file task running unattended, expect it
          to wait at review gates today. Coach mode and comprehension questions
          are optional.
        </p>
      </div>
      <div className="examples">
        <Lumi
          pose="peek"
          tip="I’ll flag a risky edit. You can also ask for a closer review yourself."
        />
        <div className="tier-tabs">
          {tiers.map(({ label }, i) => (
            <button
              key={label}
              onClick={() => set(i)}
              aria-pressed={index === i}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="tier-copy" aria-live="polite" key={index}>
          <h3>{selected.title}</h3>
          <p>{selected.copy}</p>
          <strong>{selected.decision}</strong>
        </div>
      </div>
    </section>
  );
}
const questions = [
  [
    "Where does this data come from?",
    "Walkthroughs",
    "Follow a request from the screen to the database. Each stop opens the relevant code and explains its job. Try it with Taskly to find out why showing twenty tasks can still load every task in the account.",
  ],
  [
    "What did the agent change yesterday?",
    "History",
    "Reopen the conversation and the decisions that produced the change. Preview the effect of rewinding a step before undoing it.",
  ],
  [
    "Which parts have I actually read?",
    "Learn",
    "See which parts of your project you wrote, which you reviewed, and which you haven’t explored. Pick a gap and follow it into the code.",
  ],
];
export function Explore() {
  const [index, set] = useState(0);
  return (
    <section id="explore" className="explore">
      <div className="wrap">
        <div className="eyebrow">After the change</div>
        <h2>
          Come back on <em>Monday.</em>
        </h2>
        <p className="lead">
          You remember shipping the feature. Veeria helps you remember how it
          works.
        </p>
        <div className="notebook">
          <div className="prompts">
            {questions.map(([question], i) => (
              <button
                key={question}
                aria-pressed={index === i}
                onClick={() => set(i)}
              >
                {question}
                <span aria-hidden="true">↗</span>
              </button>
            ))}
          </div>
          <div className="answer">
            <div key={index} aria-live="polite">
              <h3>{questions[index][1]}</h3>
              <p>{questions[index][2]}</p>
            </div>
            {index === 0 ? (
              <Desktop scene="walk">Walk through Taskly ↗</Desktop>
            ) : (
              <Desktop>Explore the sample app ↗</Desktop>
            )}
          </div>
        </div>
        <div className="endnote">
          <Prints />
          <Lumi
            pose="nap"
            tip="I was just resting my eyes. Your checkpoints are still here."
          />
        </div>
      </div>
    </section>
  );
}
