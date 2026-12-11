// Loaded only by the website's generated Taskly build.
window.addEventListener(
  "load",
  () => {
    const state = window.__store?.getState();
    if (!state || state.core || state.project?.id !== "demo") return;
    const params = new URLSearchParams(location.search);
    state.setTheme(params.get("theme") === "dark" ? "dark" : "light");
    if (params.get("scene") === "walk")
      void state.startWalkthrough("GET /tasks");
    else {
      state.open("src/routes/auth.ts");
      state.send("Add login with email and password");
    }
    window.parent.postMessage("taskly-ready", location.origin);
  },
  { once: true },
);
