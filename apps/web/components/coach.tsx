import { useState, type Dispatch } from "react";
import { check, type Action } from "@/lib/review";
import { Icon } from "./icons";
const hints = [
  "Use a JavaScript ternary expression.",
  "Start with the boolean parameter remember.",
  "Use condition ? valueIfTrue : valueIfFalse.",
  "Try remember ? 30 : 1.",
];
export function Coach({
  expression,
  dispatch,
}: {
  expression: string;
  dispatch: Dispatch<Action>;
}) {
  const [answer, setAnswer] = useState(expression);
  const [hint, setHint] = useState(0);
  const [error, setError] = useState("");
  const applied = expression !== "" && answer === expression;
  return (
    <section className="feature wrap" id="coach">
      <div className="copy">
        <div className="eyebrow">02 / Coach</div>
        <h2>
          Take the <em>keys.</em>
        </h2>
        <p>
          Write the fix yourself. Return 30 days if <code>remember</code> is
          true and 1 day otherwise. Ask for a hint if you get stuck.
        </p>
        <a className="inline" href="#review">
          Revisit the proposal ↑
        </a>
      </div>
      <form
        className="practice"
        onSubmit={(e) => {
          e.preventDefault();
          const result = check(answer);
          if (result.expression === undefined) {
            setError(result.error);
            return;
          }
          setAnswer(result.expression);
          setError("");
          dispatch({ type: "edit", value: answer });
        }}
      >
        <div className="file">
          <b>TS</b>session.ts <span>Practice</span>
        </div>
        <div className="exerciseBody">
          <code>
            <span>function</span> sessionDays(remember) {"{"}
            <br /> &nbsp;<span>return</span>{" "}
            <input
              id="answer"
              aria-label="Session days expression"
              aria-describedby="feedback"
              value={answer}
              onChange={(e) => {
                setAnswer(e.target.value);
                setError("");
              }}
              maxLength={64}
              autoCapitalize="off"
              autoComplete="off"
              spellCheck={false}
              placeholder="your expression"
            />
            ;<br />
            {"}"}
          </code>
          <div className="row">
            <button className="primary" id="check">
              Check &amp; apply
            </button>
            <button
              type="button"
              onClick={() => {
                setError("");
                setHint((h) => Math.min(h + 1, 3));
              }}
              disabled={applied || hint === 3}
            >
              Get a hint
            </button>
            <button
              type="button"
              id="clear"
              aria-label="Reset exercise"
              onClick={() => {
                setAnswer("");
                setError("");
                setHint(0);
                dispatch({ type: "resetCoach" });
              }}
            >
              <Icon name="reset" />
            </button>
          </div>
          <div id="feedback" aria-live="polite">
            {applied
              ? "Applied to session.ts. Both checkbox states pass."
              : error || hints[hint]}
          </div>
          {applied && (
            <a id="again" href="#flow">
              Trace the fix ↑
            </a>
          )}
        </div>
      </form>
    </section>
  );
}
