"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons";

type Scene = "login" | "walk";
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
    const theme = document.documentElement.hasAttribute("data-night")
      ? "dark"
      : "light";
    setUrl("/taskly/index.html?scene=" + scene + "&theme=" + theme);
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
}: {
  scene: Scene;
  url: string;
  close: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [timeout, setTimeoutState] = useState(false);
  const [run, setRun] = useState(0);
  useEffect(() => {
    function receive(e: MessageEvent) {
      if (
        e.source === frame.current?.contentWindow &&
        e.origin === location.origin &&
        e.data === "taskly-ready"
      )
        setReady(true);
    }
    window.addEventListener("message", receive);
    const id = setTimeout(() => setTimeoutState(true), 18000);
    return () => {
      clearTimeout(id);
      window.removeEventListener("message", receive);
    };
  }, [run]);
  return (
    <>
      <div className="demo-bar">
        <strong>{scene === "walk" ? "Explore Taskly" : "Add a login"}</strong>
        <span>Scripted sample · Use sample data only</span>
        <button
          onClick={() => {
            setReady(false);
            setTimeoutState(false);
            setRun((n) => n + 1);
          }}
          aria-label="Restart sample"
        >
          <Icon name="reset" />
        </button>
        <button onClick={close} aria-label="Close sample">
          <Icon name="close" />
        </button>
      </div>
      <div className="desktop-scroll">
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
          : "Lumi will ask two questions. Choose your answers to see the five-file plan."}
        <span> Swipe sideways to explore the editor.</span>
      </div>
    </>
  );
}
