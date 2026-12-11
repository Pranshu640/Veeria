import { useRef } from "react";
import { motion, useInView } from "framer-motion";
import type { Dispatch } from "react";
import { trace, type State, type Action } from "@/lib/review";
export function Flow({
  state,
  dispatch,
}: {
  state: State;
  dispatch: Dispatch<Action>;
}) {
  const route = useRef<HTMLDivElement>(null);
  const visible = useInView(route, { once: true, amount: 0.5 });
  const {
    checked,
    days,
    count,
    tests,
    timing,
    optIn,
    active,
    message,
    complete,
  } = trace(state);
  const target = !optIn ? 1 : !tests ? 2 : 0;
  return (
    <section className="feature wrap" id="flow">
      <div className="copy">
        <div className="eyebrow">01 / Flow</div>
        <h2>
          Follow the <em>call.</em>
        </h2>
        <p>
          Flow maps the functions a change touches. Try both checkbox states,
          then move time forward to see when the session expires.
        </p>
        <a className="inline" href="#tour">
          Explore the desktop app ↘
        </a>
      </div>
      <div className="trace">
        <div className="row tracehead">
          <strong>Sign in to Taskly</strong>
          <button onClick={() => dispatch({ type: "toggle", value: null })}>
            Use app default ↺
          </button>
        </div>
        <label>
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) =>
              dispatch({ type: "toggle", value: e.currentTarget.checked })
            }
          />{" "}
          Remember me
        </label>
        <div
          ref={route}
          className={visible ? "route moving" : "route"}
          key={String(checked) + days}
        >
          <div className="node">
            login()<small>{String(checked)}</small>
          </div>
          <i />
          <div className="node">
            sessionDays()
            <small>{timing ? "conditional" : "return " + days}</small>
          </div>
          <i />
          <div className="node">
            expiresIn<small>{days === 1 ? "1 day" : "30 days"}</small>
          </div>
        </div>
        <div className="scrub">
          <label htmlFor="day">
            Time since sign-in{" "}
            <output id="elapsed" htmlFor="day">
              {state.day} {state.day === 1 ? "day" : "days"}
            </output>
          </label>
          <div className="timeline">
            <div className="sessionBar">
              <motion.div
                animate={{ width: (days / 31) * 100 + "%" }}
                transition={{ duration: 0.35 }}
              />
            </div>
            <input
              id="day"
              aria-valuetext={
                state.day +
                " days since sign-in. " +
                (active ? "Still signed in" : "Sign-in required")
              }
              type="range"
              min="0"
              max="31"
              value={state.day}
              onChange={(e) =>
                dispatch({ type: "day", value: e.currentTarget.valueAsNumber })
              }
            />
          </div>
          <div className="ruler">
            <span>Sign-in</span>
            <motion.span
              id="sessionState"
              key={String(active)}
              initial={{ opacity: 0.65 }}
              animate={{ opacity: 1 }}
              aria-live="polite"
            >
              {active ? "Still signed in" : "Sign-in required"}
            </motion.span>
            <span>Day 31</span>
          </div>
          <button
            className="jump"
            onClick={() =>
              dispatch({
                type: "day",
                value: active ? days : Math.max(0, days - 1),
              })
            }
          >
            {active ? "Jump to expiry →" : "← One day before expiry"}
          </button>
        </div>
        <p id="result" aria-live="polite">
          {message}{" "}
          <strong>{tests ? "Sample tests pass." : "Sample tests fail."}</strong>
        </p>
        {count < 3 && (
          <p className="note">Pending edits are previewed as proposed.</p>
        )}
        {!timing ? (
          <a href="#coach">Fix the function ↓</a>
        ) : (
          <a
            href="#review"
            onClick={() => dispatch({ type: "select", file: target })}
          >
            {complete
              ? "Back to review ↑"
              : !optIn
                ? "Review Login.tsx ↑"
                : !tests
                  ? "Check the test ↑"
                  : "Finish review ↑"}
          </a>
        )}
      </div>
    </section>
  );
}
