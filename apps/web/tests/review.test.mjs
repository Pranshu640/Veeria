import test from "node:test";
import assert from "node:assert/strict";
import { check, initial, reducer, trace } from "../lib/review.ts";

test("all 2,304 preview combinations respect checkbox, session length and expiry", () => {
  let count = 0;
  for (const session of ["pending", "accept", "reject", "edited"])
    for (const box of ["pending", "accept", "reject"])
      for (const test of ["pending", "accept", "reject"])
        for (const manual of [true, false])
          for (let day = 0; day <= 31; day++) {
            const state = {
              ...initial,
              current: {
                session,
                box,
                test,
                expression: session === "edited" ? "remember ? 30 : 1" : "",
              },
              day,
              manual,
            };
            const result = trace(state);
            const expires =
              session === "reject" || (session === "edited" && !manual)
                ? 1
                : 30;
            assert.equal(result.days, expires);
            assert.equal(result.active, day < expires);
            assert.equal(
              result.tests,
              session === "edited"
                ? test !== "reject"
                : session === "reject" && test === "reject",
            );
            assert.equal(
              result.complete,
              session === "edited" && box === "reject" && test === "accept",
            );
            count++;
          }
  assert.equal(count, 2304);
});
test("no user-supplied code is executed", () => {
  for (const input of [
    "",
    "remember?1:30",
    "remember?30:3",
    "remember?030:1",
    "remember?30:1; throw 1",
    "process.exit(1)",
    "x?30:1",
    "remember ? 30 : 1.1",
  ]) {
    assert.ok(check(input).error);
    assert.equal(reducer(initial, { type: "edit", value: input }), initial);
  }
  assert.equal(check(" !remember ? 1:30; ").expression, "!remember ? 1 : 30");
});
test("full review, undo across files and restart", () => {
  const actions = [
    { type: "select", file: 1 },
    { type: "decide", value: "reject" },
    { type: "select", file: 2 },
    { type: "decide", value: "accept" },
    { type: "edit", value: "remember?30:1" },
  ];
  const done = actions.reduce(reducer, initial);
  assert.equal(trace(done).complete, true);
  assert.equal(trace(done).checked, false);
  const undo = reducer(done, { type: "undo" });
  assert.equal(undo.current.session, "pending");
  assert.equal(reducer(undo, { type: "undo" }).file, 2);
  assert.equal(reducer(done, { type: "reset" }), initial);
});
test("passing the original tests does not satisfy opt-in", () => {
  const result = trace({
    ...initial,
    current: {
      ...initial.current,
      session: "reject",
      box: "reject",
      test: "reject",
    },
  });
  assert.equal(result.tests, true);
  assert.equal(result.complete, false);
});
test("manual selection overrides default until reset or a new checkbox decision", () => {
  const state = reducer(initial, { type: "toggle", value: false });
  assert.equal(trace(state).checked, false);
  assert.equal(
    trace(reducer(state, { type: "toggle", value: null })).checked,
    true,
  );
  assert.equal(
    trace(reducer({ ...state, file: 1 }, { type: "decide", value: "accept" }))
      .checked,
    true,
  );
});
