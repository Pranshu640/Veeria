"use client";
import { useReducer, useState } from "react";
import { MotionConfig } from "framer-motion";
import { initial, reducer, trace } from "@/lib/review";
import { Landscape } from "./landscape";
import { Review } from "./review";
import { Flow } from "./flow";
import { Coach } from "./coach";

export function Playground() {
  const [round, setRound] = useState(0);
  const [state, dispatch] = useReducer(reducer, initial);
  const result = trace(state);
  return (
    <MotionConfig reducedMotion="user">
      <section className="hero" aria-label="Interactive example">
        <div className="stage">
          <Landscape />
          <div id="dock">
            <Review
              state={state}
              dispatch={(action) => {
                if (action.type === "reset") setRound((r) => r + 1);
                dispatch(action);
              }}
            />
          </div>
        </div>
        <div className="below wrap">
          <span>
            <b>
              {result.complete ? "You caught it." : "Can you spot the bug?"}
            </b>{" "}
            {result.complete
              ? "Only people who opt in get 30 days."
              : "A longer session should require an explicit choice."}
          </span>
          <a href="#tour">See the real IDE ↘</a>
        </div>
      </section>
      <Flow state={state} dispatch={dispatch} />
      <Coach
        key={round + state.current.expression}
        expression={state.current.expression}
        dispatch={dispatch}
      />
    </MotionConfig>
  );
}
