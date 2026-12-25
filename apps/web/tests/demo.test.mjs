import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { switchSky } from "../lib/theme.ts";
const launch = readFileSync(
  new URL("../tooling/launch.js", import.meta.url),
  "utf8",
);
function boot(query, core = false, project = "demo") {
  const calls = [];
  const state = { core, project: { id: project }, feed: [] };
  let notify;
  for (const method of ["send", "setTheme", "open", "startWalkthrough"])
    state[method] = (arg) => {
      calls.push([method, arg]);
      assert.ok(!calls.some(([event]) => event === "taskly-ready"));
      if (method === "send") state.feed = [{ kind: "clarify" }];
      if (method === "startWalkthrough") state.tour = { walk: { stops: ["route"] } };
      notify(state);
    };
  const window = {
    __store: {
      getState: () => state,
      subscribe: (listener) => {
        notify = listener;
        return () => { notify = () => {}; };
      },
    },
    addEventListener: (event, callback) => {
      assert.equal(event, "load");
      callback();
    },
    parent: { postMessage: (message, origin) => calls.push([message, origin]) },
  };
  runInNewContext(launch, {
    window,
    location: { search: query, origin: "https://example.test" },
    URLSearchParams,
    requestAnimationFrame: (callback) => callback(),
  });
  return calls;
}
test("login opens the real sample file and uses a fixed prompt", () => {
  assert.deepEqual(boot("?theme=dark&prompt=untrusted"), [
    ["setTheme", "dark"],
    ["open", "src/routes/auth.ts"],
    ["send", "Add login with email and password"],
    ["taskly-ready", "https://example.test"],
  ]);
});
test("walkthrough uses the Taskly example", () => {
  assert.deepEqual(boot("?scene=walk"), [
    ["setTheme", "light"],
    ["startWalkthrough", "GET /tasks"],
    ["taskly-ready", "https://example.test"],
  ]);
});
test("the launcher never operates on a native or unrelated project", () => {
  assert.deepEqual(boot("", true), []);
  assert.deepEqual(boot("", false, "other"), []);
});
test("the sky can be changed using the toggle or an explicit horizon, including without storage", () => {
  let night = false;
  const values = [];
  globalThis.document = {
    documentElement: {
      toggleAttribute: (k, v) => {
        assert.equal(k, "data-night");
        night = v;
      },
      hasAttribute: () => night,
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: { setItem: (_, v) => values.push(v) },
    configurable: true,
  });
  try {
    switchSky();
    assert.equal(night, true);
    switchSky(false);
    assert.equal(night, false);
    assert.deepEqual(values, ["night", "day"]);
    delete globalThis.localStorage;
    switchSky(true);
    assert.equal(night, true);
  } finally {
    delete globalThis.document;
    delete globalThis.localStorage;
  }
});
test("tour pictures match the Veeria desktop captures in the workspace", (t) => {
  const base = new URL("../../../docs/images/", import.meta.url);
  for (const name of ["review", "plan", "coach", "flow"]) {
    const image = readFileSync(
      new URL("../public/tour/" + name + ".png", import.meta.url),
    );
    assert.equal(image.readUInt32BE(16), 2880);
    assert.equal(image.readUInt32BE(20), 1800);
    try {
      assert.ok(image.equals(readFileSync(new URL(name + ".png", base))));
    } catch (err) {
      if (err.code === "ENOENT") {
        t.diagnostic("Standalone package. Only image dimensions checked.");
      } else throw err;
    }
  }
});
