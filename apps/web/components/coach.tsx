"use client";

import { useState } from "react";
import { Desktop } from "./desktop";
import { Lumi } from "./lumi";

export function Coach() {
  const [hint, setHint] = useState(false);
  return (
    <section className="wrap split coach" id="coach">
      <div className="copy">
        <div className="eyebrow">Coach mode</div>
        <h2>
          Take over <em>when you want to.</em>
        </h2>
        <p>
          Pick a step you want to write yourself. Veeria can give you a hint on
          the line you’re working on. Leave the other steps with the agent.
        </p>
        <Desktop>Try Coach in the IDE ↗</Desktop>
      </div>
      <div className="coach-example">
        <Lumi
          pose="play"
          tip="I left a hint beside the route. The yarn is mine."
        />
        <div className="coach-editor">
          <div className="coach-tab">
            auth.ts <span>Coach mode</span>
          </div>
          <div className="coach-line">
            <span aria-hidden="true">7</span>
            <code>
              {hint
                ? "authRouter.post('/login', postLogin);"
                : "// Add the sign-in route here"}
            </code>
          </div>
          <div className="coach-hint">
            <p aria-live="polite">
              {hint
                ? "A sign-in form sends credentials in the request body. Use POST and let postLogin handle it."
                : "Your turn. Connect the sign-in request to the login handler."}
            </p>
            <button onClick={() => setHint(!hint)} aria-expanded={hint}>
              {hint ? "Hide example" : "Show a hint"}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
