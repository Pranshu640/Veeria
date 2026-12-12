// Loaded only by the website's generated Taskly build.
window.addEventListener(
  "load",
  () => {
    const store = window.__store;
    const state = store?.getState();
    if (!state || state.core || state.project?.id !== "demo") return;
    const params = new URLSearchParams(location.search);
    const walkthrough = params.get("scene") === "walk";
    if (params.has("inline") && window.frameElement) {
      // Wheel events do not bubble across the iframe boundary. Give the
      // page its usual glide until the visitor focuses or expands Taskly.
      const frame = window.frameElement;
      window.addEventListener(
        "wheel",
        (event) => {
          if (
            document.hasFocus() ||
            frame.closest("dialog:modal") ||
            event.ctrlKey
          )
            return;
          if (!frame.dispatchEvent(new WheelEvent("wheel", event))) {
            event.preventDefault();
            event.stopPropagation();
          } else if (event.target.closest?.(".monaco-editor")) {
            // With reduced motion the browser handles scroll chaining.
            event.stopPropagation();
          }
        },
        { capture: true, passive: false },
      );
      // Let the editor and explorer finish their own scrolling first.
      const afterLayout = (message) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() =>
            requestAnimationFrame(() =>
              window.parent.postMessage(message, location.origin),
            ),
          ),
        );
      afterLayout("taskly-mounted");
      let stage, step;
      store.subscribe((next) => {
        const current = !next.plan
          ? "taskly-answer"
          : ["approved", "in-progress", "done"].includes(next.plan.status)
            ? "taskly-review"
            : "taskly-plan";
        if (current !== stage)
          window.parent.postMessage(current, location.origin);
        if (next.currentStepId && next.currentStepId !== step)
          afterLayout("taskly-step");
        stage = current;
        step = next.currentStepId;
      });
      const root = window.frameElement.ownerDocument.documentElement;
      const sync = () =>
        state.setTheme(root.hasAttribute("data-night") ? "dark" : "light");
      const observer = new MutationObserver(sync);
      observer.observe(root, {
        attributes: true,
        attributeFilter: ["data-night"],
      });
      window.addEventListener("pagehide", () => observer.disconnect(), {
        once: true,
      });
    }
    const unsubscribe = store.subscribe((next) => {
      const ready = walkthrough
        ? next.tour?.walk.stops.length > 0
        : next.feed.some((item) => item.kind === "clarify");
      if (!ready) return;
      unsubscribe();
      // Let React and Monaco lay out the first actionable view before positioning the iframe.
      requestAnimationFrame(() => {
        requestAnimationFrame(() =>
          window.parent.postMessage("taskly-ready", location.origin),
        );
      });
    });
    const root = window.frameElement?.ownerDocument.documentElement;
    const night = root
      ? root.hasAttribute("data-night")
      : params.get("theme") === "dark";
    state.setTheme(night ? "dark" : "light");
    const available = window.frameElement?.parentElement?.clientWidth;
    if (available && available < state.agentWidth)
      state.setAgentWidth(available);
    if (walkthrough) void state.startWalkthrough("GET /tasks");
    else {
      state.open("src/routes/auth.ts");
      state.send("Add login with email and password");
    }
  },
  { once: true },
);
