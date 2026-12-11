"use client";

import { useState } from "react";
import { Lumi } from "./lumi";

const stops = [
  {
    title: "Sign-in form",
    tag: "New",
    detail:
      "A customer enters their email and password. Follow the request through the app to see what this change affects.",
  },
  {
    title: "Login route",
    tag: "New",
    detail:
      "The form reaches the server through the new login route. This is where to look if the form submits but nothing happens.",
  },
  {
    title: "Password check",
    tag: "Changed",
    detail:
      "The server checks the password and decides whether sign-in is allowed. This is the place to verify how failed sign-ins are handled.",
  },
  {
    title: "Start a session",
    tag: "Shared",
    detail:
      "Sign-up uses the same session code. Before changing how long people stay signed in, test both paths.",
  },
] as const;

export function Flow() {
  const [active, setActive] = useState(0);
  return (
    <section id="flow" className="flow-band">
      <div className="wrap split">
        <div className="copy">
          <div className="eyebrow">Flow</div>
          <h2>
            See what else <em>the edit touches.</em>
          </h2>
          <p>
            Adding sign-in changes the form, the route and the way an account
            stays signed in. Flow follows those connections so you can see what
            needs retesting.
          </p>
        </div>
        <div className="map-side">
          <Lumi
            pose="walk"
            tip="Sign-in and sign-up share this code. Check both before changing it."
          />
          <div className="flow-editor">
            <div className="flow-title">
              Flow <span aria-hidden="true">/</span> Add sign-in
            </div>
            <div className="flow-nodes" aria-label="Example sign-in path">
              {stops.map((stop, index) => (
                <button
                  key={stop.title}
                  aria-pressed={index === active}
                  onClick={() => setActive(index)}
                >
                  <span>{stop.title}</span>
                  <small>{stop.tag}</small>
                </button>
              ))}
              <span className="flow-shared">Also used by sign-up ↗</span>
            </div>
            <p className="flow-detail" aria-live="polite">
              {stops[active].detail}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
