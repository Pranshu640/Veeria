// Loaded only by the website's generated Taskly build.
window.addEventListener(
  "load",
  () => {
    const store = window.__store;
    const state = store?.getState();
    if (!state || state.core || state.project?.id !== "demo") return;
    const params = new URLSearchParams(location.search);
    const walkthrough = params.get("scene") === "walk";
    const unsubscribe = store.subscribe((next) => {
      const ready = walkthrough
        ? next.tour?.walk.stops.length > 0
        : next.feed.some((item) => item.kind === "clarify");
      if (!ready) return;
      unsubscribe();
      // Let React and Monaco lay out the first actionable view before positioning the iframe.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => window.parent.postMessage("taskly-ready", location.origin));
      });
    });
    state.setTheme(params.get("theme") === "dark" ? "dark" : "light");
    const available = window.frameElement?.parentElement?.clientWidth;
    if (available && available < state.agentWidth) state.setAgentWidth(available);
    if (walkthrough)
      void state.startWalkthrough("GET /tasks");
    else {
      state.open("src/routes/auth.ts");
      state.send("Add login with email and password");
    }
  },
  { once: true },
);
