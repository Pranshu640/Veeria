"use client";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Lumi } from "./lumi";
import { Icon } from "./icons";

type Scene = "login" | "walk";
type Pane = "Files" | "Editor" | "Agent";
const panes: Pane[] = ["Files", "Editor", "Agent"];

function showPane(viewport: HTMLDivElement | null, pane: Pane) {
  if (!viewport) return;
  const overflow = viewport.scrollWidth - viewport.clientWidth;
  const stops = { Files: 0, Editor: overflow / 2, Agent: overflow };
  viewport.scrollLeft = stops[pane];
}
function demoUrl(scene: Scene) {
  const theme = document.documentElement.hasAttribute("data-night")
    ? "dark"
    : "light";
  return "/taskly/index.html?scene=" + scene + "&theme=" + theme;
}

export function HeroDemo() {
  const modal = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [url, setUrl] = useState("");
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      setUrl(demoUrl("login") + "&inline=1"),
    );
    return () => cancelAnimationFrame(id);
  }, []);
  function toggle() {
    const el = modal.current;
    if (!el) return;
    // Keep the same iframe and its in-memory project while changing modes.
    el.close();
    if (expanded) {
      el.show();
      el.scrollIntoView({ block: "center", behavior: "instant" });
    } else el.showModal();
    setExpanded(!expanded);
    el.querySelector<HTMLButtonElement>(".resize-demo")?.focus({
      preventScroll: true,
    });
  }
  return (
    <div className="product-view hero-app" id="review">
      <Lumi
        pose="look"
        tip="Choose how sign-in should work. I’ll show you the five files we need to change."
      />
      <dialog
        ref={modal}
        open
        className="desktop embedded"
        aria-label="Veeria with Taskly"
        onCancel={(e) => {
          e.preventDefault();
          if (expanded) toggle();
        }}
      >
        {url && (
          <Workspace
            scene="login"
            url={url}
            close={toggle}
            expanded={expanded}
          />
        )}
      </dialog>
    </div>
  );
}

export function Desktop({
  scene = "login",
  children,
  className = "inline",
}: {
  scene?: Scene;
  children: ReactNode;
  className?: string;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (url) modal.current?.showModal();
  }, [url]);
  function start() {
    setUrl(demoUrl(scene));
  }
  return (
    <>
      <button className={className} onClick={start}>
        {children}
      </button>
      <dialog
        ref={modal}
        className="desktop"
        aria-label="Veeria with Taskly"
        onClose={() => setUrl("")}
      >
        {url && (
          <Workspace
            scene={scene}
            url={url}
            close={() => modal.current?.close()}
          />
        )}
      </dialog>
    </>
  );
}

function Workspace({
  scene,
  url,
  close,
  expanded,
}: {
  scene: Scene;
  url: string;
  close: () => void;
  expanded?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  // The pane picked with the buttons. It holds through resizes, until the demo moves on.
  const picked = useRef<Pane | null>(null);
  const viewportId = useId();
  const [ready, setReady] = useState(false);
  const [timeout, setTimeoutState] = useState(false);
  const embedded = expanded !== undefined;
  const [step, setStep] = useState(0);
  const [run, setRun] = useState(0);
  useEffect(() => {
    const id = setTimeout(() => setTimeoutState(true), 18000);
    function receive(e: MessageEvent) {
      if (
        e.source !== frame.current?.contentWindow ||
        e.origin !== location.origin
      )
        return;
      if (e.data === "taskly-answer") setStep(0);
      if (e.data === "taskly-step") {
        picked.current = null;
        showPane(viewport.current, "Editor");
      }
      if (e.data === "taskly-plan") setStep(1);
      if (e.data === "taskly-review") setStep(2);
      if (e.data === "taskly-ready" || e.data === "taskly-mounted") {
        clearTimeout(id);
        setReady(true);
      }
    }
    window.addEventListener("message", receive);
    return () => {
      clearTimeout(id);
      window.removeEventListener("message", receive);
    };
  }, [run]);
  useLayoutEffect(() => {
    if (!ready || !viewport.current) return;
    const el = viewport.current;
    picked.current = null;
    const position = () =>
      showPane(
        el,
        picked.current ??
          (scene === "walk" || step === 2 ? "Editor" : "Agent"),
      );
    position();
    const resize = new ResizeObserver(position);
    resize.observe(el);
    return () => resize.disconnect();
  }, [ready, scene, step]);
  return (
    <>
      <div className="demo-bar">
        <strong>
          {scene === "walk" ? "Explore Taskly" : "Taskly · Add sign-in"}
        </strong>
        {embedded ? (
          <ol className="demo-steps" aria-label="Sign-in demo progress">
            {["Answer", "Plan", "Review"].map((label, i) => (
              <li key={label} aria-current={i === step ? "step" : undefined}>
                {label}
              </li>
            ))}
          </ol>
        ) : (
          <span>Scripted sample · Use sample data only</span>
        )}
        <button
          onClick={() => {
            setStep(0);
            setReady(false);
            setTimeoutState(false);
            setRun((n) => n + 1);
          }}
          aria-label="Restart sample"
        >
          <Icon name="reset" />
        </button>
        <button
          className="resize-demo"
          onClick={close}
          aria-label={
            embedded
              ? expanded
                ? "Restore inline IDE"
                : "Expand IDE"
              : "Close sample"
          }
        >
          <Icon name={expanded === false ? "expand" : "close"} />
        </button>
      </div>
      <div className="demo-panes" role="group" aria-label="Jump to an IDE pane">
        {panes.map((pane) => (
          <button
            key={pane}
            type="button"
            disabled={!ready}
            aria-controls={viewportId}
            onClick={() => {
              picked.current = pane;
              showPane(viewport.current, pane);
            }}
          >
            {pane}
          </button>
        ))}
      </div>
      <div className="desktop-scroll" id={viewportId} ref={viewport}>
        <iframe
          ref={frame}
          key={run}
          title="Veeria desktop interface"
          src={url}
          allow="camera 'none'; microphone 'none'; geolocation 'none'"
        />
        {!ready && (
          <div className="demo-wait" role="status">
            {timeout ? (
              <>
                <span>The editor is taking a while.</span>
                <a href={url} target="_blank" rel="noopener">
                  Open in a new tab ↗
                </a>
              </>
            ) : (
              <span>Opening Taskly in Veeria…</span>
            )}
          </div>
        )}
      </div>
      <div className="demo-help">
        {scene === "walk"
          ? "Step through the route to see where Taskly loads more data than it needs."
          : [
              "Choose two answers in the agent panel, then select “Answer and plan”.",
              "Check the five files in the agent panel, then approve the plan.",
              "Review the proposed edits in the editor before applying each step.",
            ][step]}
        {embedded && <small>Scripted demo · Use sample data only</small>}
      </div>
    </>
  );
}
