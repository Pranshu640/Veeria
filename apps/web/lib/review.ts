export const files = [
  {
    name: "session.ts",
    folder: "auth",
    title: "Session length",
    risk: "High risk",
    before: "  return 1;",
    after: "  return 30;",
    top: [
      "// Session length in days",
      "export function sessionDays(",
      "  remember: boolean",
      ") {",
    ],
    bottom: ["}"],
    reason:
      "This ignores the checkbox. Even someone using a shared laptop would stay signed in for 30 days. Rejection keeps the old one-day limit for everyone.",
  },
  {
    name: "Login.tsx",
    folder: "ui",
    title: "Checkbox default",
    risk: "Review",
    before: "  const initial = false;",
    after: "  const initial = true;",
    top: ["// Initial checkbox state", "export function RememberMe() {"],
    bottom: [
      "  return <input",
      '    type="checkbox"',
      "    defaultChecked={initial}",
      "  />;",
      "}",
    ],
    reason:
      "Accepting checks the box on page load. Reject this edit to make the longer session an explicit choice.",
  },
  {
    name: "session.test.ts",
    folder: "auth",
    title: "Expiry tests",
    risk: "Tests",
    before: "  expect(sessionDays(true)).toBe(1);",
    after: "  expect(sessionDays(true)).toBe(30);",
    top: [
      "import { sessionDays } from './session';",
      "",
      "it('respects the checkbox', () => {",
      "  expect(sessionDays(false)).toBe(1);",
    ],
    bottom: ["});"],
    reason:
      "The existing test expects one day in both cases. This change checks for 30 days when selected and keeps the one-day test for everyone else.",
  },
] as const;

export type Decision = "pending" | "accept" | "reject";
export type Snapshot = {
  session: Decision | "edited";
  box: Decision;
  test: Decision;
  expression: string;
};
export const empty: Snapshot = {
  session: "pending",
  box: "pending",
  test: "pending",
  expression: "",
};
export const keys = ["session", "box", "test"] as const;
export const labels = {
  pending: "Pending",
  accept: "Accepted",
  reject: "Rejected",
  edited: "Edited",
};
export type State = {
  current: Snapshot;
  history: Snapshot[];
  file: number;
  manual: boolean | null;
  day: number;
};
export const initial: State = {
  current: empty,
  history: [],
  file: 0,
  manual: null,
  day: 7,
};
export type Action =
  | { type: "select"; file: number }
  | { type: "decide"; value: Decision }
  | { type: "edit"; value: string }
  | { type: "day"; value: number }
  | { type: "toggle"; value: boolean | null }
  | { type: "undo" | "reset" | "resetCoach" };

export function check(input: string) {
  const parts = input
    .trim()
    .match(/^(!?)\s*remember\s*\?\s*([1-9]\d*)\s*:\s*([1-9]\d*)\s*;?$/);
  if (!parts)
    return {
      error:
        "Use remember, a question mark and two whole numbers separated by a colon.",
    };
  const [, negated, a, b] = parts;
  const [yes, no] = negated ? [b, a] : [a, b];
  if (yes !== "30")
    return { error: "Checked returned " + yes + ". Expected 30." };
  if (no !== "1")
    return { error: "Unchecked returned " + no + ". Expected 1." };
  return { expression: negated + "remember ? " + a + " : " + b };
}

export function reducer(state: State, action: Action): State {
  const { current, history, file } = state;
  function save(next: Snapshot) {
    const index = keys.findIndex(
      (k) =>
        current[k] !== next[k] ||
        (k === "session" && current.expression !== next.expression),
    );
    return index < 0
      ? state
      : {
          ...state,
          current: next,
          file: index,
          manual: index === 1 ? null : state.manual,
          history: [...history.slice(-49), current],
        };
  }
  switch (action.type) {
    case "select":
      return files[action.file] ? { ...state, file: action.file } : state;
    case "decide":
      return save({
        ...current,
        [keys[file]]: action.value,
        expression: file === 0 ? "" : current.expression,
      });
    case "edit": {
      const { expression } = check(action.value);
      return expression
        ? save({ ...current, session: "edited", expression })
        : state;
    }
    case "resetCoach":
      return current.session === "edited"
        ? save({ ...current, session: "pending", expression: "" })
        : state;
    case "undo": {
      const prev = history.at(-1);
      if (!prev) return state;
      const index = keys.findIndex(
        (k) =>
          current[k] !== prev[k] ||
          (k === "session" && current.expression !== prev.expression),
      );
      return {
        ...state,
        current: prev,
        file: index,
        history: history.slice(0, -1),
        manual: index === 1 ? null : state.manual,
      };
    }
    case "day":
      return { ...state, day: action.value };
    case "toggle":
      return { ...state, manual: action.value };
    case "reset":
      return initial;
  }
}

// Pending edits participate in the preview. Tests and product intent are separate checks.
export function trace({ current, day, manual }: State) {
  const checked = manual ?? current.box !== "reject";
  const duration = (flag: boolean) =>
    current.session === "edited"
      ? flag
        ? 30
        : 1
      : current.session === "reject"
        ? 1
        : 30;
  const days = duration(checked);
  const timing = duration(false) === 1 && duration(true) === 30;
  const tests =
    duration(false) === 1 &&
    duration(true) === (current.test === "reject" ? 1 : 30);
  const count = keys.filter((k) => current[k] !== "pending").length;
  const optIn = current.box === "reject";
  const message =
    duration(false) === 30
      ? "An unchecked box still gets 30 days."
      : !timing
        ? "Checking the box still gives you just one day."
        : !optIn
          ? "The timing works, but the box starts checked."
          : !tests
            ? "The behavior is right. The test still expects one day."
            : count < 3
              ? "Both paths work. Finish reviewing the remaining changes."
              : "Both paths work. Remembering a device is opt-in.";
  return {
    days,
    active: day < days,
    checked,
    timing,
    tests,
    optIn,
    count,
    message,
    complete: timing && optIn && tests && count === 3,
  };
}
