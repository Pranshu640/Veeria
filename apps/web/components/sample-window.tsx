"use client";

import { useEffect, useState } from "react";
import Image from "next/image";
import { Desktop } from "./desktop";
import { Icon } from "./icons";
import { Lumi } from "./lumi";

const steps = [
  {
    name: "Import the login helper",
    file: "authController.ts",
    tier: "Mechanical",
    detail: "The editor can verify the missing import.",
    lines: ["+ import { login } from '../services/authService';"],
  },
  {
    name: "Normalize the email",
    file: "user.ts",
    tier: "Routine",
    detail: "Trim spaces and lowercase the email before looking it up.",
    lines: [
      "  export function normalizeEmail(email: string) {",
      "+   return email.trim().toLowerCase();",
      "  }",
    ],
  },
  {
    name: "Review session settings",
    file: "authController.ts",
    tier: "Risky",
    detail: "These settings affect how the browser keeps a person signed in.",
    lines: [
      "  const SESSION_COOKIE = {",
      "+   httpOnly: true,",
      "+   sameSite: 'lax',",
      "  };",
    ],
  },
] as const;

type Decision = "pending" | "accepted" | "skipped";
const start: Decision[] = ["accepted", "pending", "pending"];

export function SampleWindow() {
  const [selected, select] = useState(2);
  const [decisions, setDecisions] = useState(start);
  const [why, setWhy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [checking, setChecking] = useState(false);
  const item = steps[selected];
  const pending = decisions.filter((status) => status === "pending").length;

  useEffect(() => {
    if (!checking) return;
    const timer = window.setTimeout(() => {
      setChecking(false);
      setApplied(true);
    }, 650);
    return () => window.clearTimeout(timer);
  }, [checking]);

  function reset() {
    setDecisions(start);
    select(2);
    setWhy(false);
    setApplied(false);
    setChecking(false);
  }

  function decide(decision: Decision) {
    setDecisions((previous) =>
      previous.map((value, index) => (index === selected ? decision : value)),
    );
  }

  return (
    <div className="product-view sample-view" id="review">
      <Lumi
        pose="look"
        tip="The import is already handled. I stopped where the session changes."
      />
      <section
        className="sample-window"
        aria-label="Interactive Veeria review sample"
      >
        <header className="sample-title">
          <span className="sample-app">
            <Image src="/lumi.svg" width={19} height={19} alt="" /> veeria
          </span>
          <span className="sample-project">
            taskly <span aria-hidden="true">/</span> Add sign-in
          </span>
          <span className="sample-mode">Guided sample</span>
          <button
            aria-label="Restart review"
            title="Restart review"
            onClick={reset}
          >
            <Icon name="reset" />
          </button>
        </header>
        <div className="sample-workspace">
          <aside className="sample-files" aria-label="Files">
            <strong>EXPLORER</strong>
            <p>⌄ taskly</p>
            <span>⌄ src</span>
            {[1, 2].map((index) => (
              <button
                key={index}
                onClick={() => {
                  select(index);
                  setWhy(false);
                }}
                aria-pressed={selected === index}
              >
                <b>TS</b> {steps[index].file}
              </button>
            ))}
          </aside>
          <div className="sample-editor">
            <div className="sample-tab">
              <b>TS</b> {item.file}
            </div>
            <div className="sample-code" aria-label="Code change">
              {item.lines.map((line, index) => (
                <div className={line.startsWith("+") ? "added" : ""} key={line}>
                  <span aria-hidden="true">{14 + index}</span>
                  <code>{line}</code>
                </div>
              ))}
            </div>
            <div className="sample-review">
              <div className="sample-review-head">
                <span data-tier={item.tier}>{item.tier}</span>
                <strong>{item.name}</strong>
              </div>
              <p>{item.detail}</p>
              <div className="sample-actions">
                {decisions[selected] === "pending" ? (
                  <>
                    <button
                      className="sample-primary"
                      disabled={checking || applied}
                      onClick={() => decide("accepted")}
                    >
                      {selected === 1 ? "Confirm function" : "Accept change"}
                    </button>
                    <button
                      disabled={checking || applied}
                      onClick={() => decide("skipped")}
                    >
                      Skip
                    </button>
                  </>
                ) : (
                  <span className="sample-decision">
                    {selected === 0
                      ? "✓ Applied automatically"
                      : decisions[selected] === "accepted"
                        ? "✓ Accepted"
                        : "– Skipped"}
                    {selected !== 0 && !applied && !checking && (
                      <button onClick={() => decide("pending")}>Undo</button>
                    )}
                  </span>
                )}
                {selected === 2 && (
                  <button aria-expanded={why} onClick={() => setWhy(!why)}>
                    Why pause here?
                  </button>
                )}
              </div>
              {why && (
                <p className="sample-reason">
                  The browser gets a session cookie here. Review cookie settings
                  on both sign-in and sign-up before shipping.
                </p>
              )}
            </div>
          </div>
          <aside className="sample-plan" aria-label="Change plan">
            <strong>Change plan</strong>
            <p>Add sign-in to Taskly</p>
            <ol>
              {steps.map((step, index) => (
                <li key={step.name}>
                  <button
                    aria-pressed={index === selected}
                    onClick={() => {
                      select(index);
                      setWhy(false);
                    }}
                  >
                    <span data-status={decisions[index]} aria-hidden="true">
                      {decisions[index] === "accepted"
                        ? "✓"
                        : decisions[index] === "skipped"
                          ? "–"
                          : "○"}
                    </span>
                    <span>
                      {step.name}
                      <small>{step.tier}</small>
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          </aside>
        </div>
        <div className="sample-status">
          <span aria-live="polite">
            {applied
              ? "Example review complete"
              : checking
                ? "Finishing example review…"
                : pending
                  ? pending +
                    (pending === 1 ? " decision left" : " decisions left")
                  : "Ready to finish review"}
          </span>
          <button
            disabled={checking || applied}
            onClick={() => {
              if (!pending) {
                setChecking(true);
                return;
              }
              select(decisions.findIndex((decision) => decision === "pending"));
              setWhy(false);
            }}
          >
            {pending ? "Go to next decision →" : "Finish sample review →"}
          </button>
        </div>
      </section>
      <div className="sample-foot">
        <span>A short review based on Veeria’s Taskly project.</span>
        <Desktop>Open the full IDE sample ↗</Desktop>
      </div>
    </div>
  );
}
