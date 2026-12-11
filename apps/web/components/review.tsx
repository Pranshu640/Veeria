import { useEffect, useRef, useState, type Dispatch } from "react";
import Image from "next/image";
import { motion } from "framer-motion";
import {
  type Action,
  type State,
  files,
  keys,
  labels,
  trace,
} from "@/lib/review";
import { Icon } from "./icons";

function Code({ line }: { line: string }) {
  return line
    .split(
      /(\/\/.*|'[^']*'|"[^"]*"|\b(?:return|function|export|import|from|const|boolean|true|false|\d+)\b|\w+(?=\())/g,
    )
    .map((t, i) => {
      if (!(i % 2)) return t;
      const name = t.startsWith("//")
        ? "comment"
        : /^['"]/.test(t)
          ? "string"
          : /^(true|false|\d+)$/.test(t)
            ? "literal"
            : /^(sessionDays|RememberMe|expect|it|toBe)$/.test(t)
              ? "fn"
              : "keyword";
      return (
        <span key={i} className={name}>
          {t}
        </span>
      );
    });
}
export function Review({
  state,
  dispatch,
}: {
  state: State;
  dispatch: Dispatch<Action>;
}) {
  const [why, setWhy] = useState(false);
  const full = useRef<HTMLDialogElement>(null);
  const { current, file, history } = state;
  const f = files[file],
    status = current[keys[file]],
    { count } = trace(state);
  function act(action: Action) {
    setWhy(false);
    dispatch(action);
  }
  const next =
    [1, 2, 3]
      .map((n) => (file + n) % 3)
      .find((i) => current[keys[i]] === "pending") ?? 0;
  function chooser(mode: "tabs" | "tree" | "plan") {
    return (
      <div id={mode}>
        {files.map((item, i) => {
          const decision = current[keys[i]];
          return (
            <button
              key={item.name}
              data-file={i}
              aria-pressed={i === file}
              aria-label={item.name + ", " + labels[decision]}
              onClick={() => act({ type: "select", file: i })}
            >
              {mode === "plan" ? (
                <>
                  <span>
                    {
                      { accept: "✓", reject: "×", pending: "○", edited: "✎" }[
                        decision
                      ]
                    }
                  </span>
                  {item.title}
                </>
              ) : (
                <>
                  <b>{i === 1 ? "TSX" : "TS"}</b>
                  {item.name}
                </>
              )}
            </button>
          );
        })}
      </div>
    );
  }
  const rows: [string, string][] = f.top.map((t) => [t, ""]);
  if (status === "pending" || status === "reject")
    rows.push([f.before, status === "pending" ? "minus" : ""]);
  if (status !== "reject")
    rows.push([
      status === "edited" ? "  return " + current.expression + ";" : f.after,
      status === "pending" ? "plus" : "kept",
    ]);
  for (const t of f.bottom) rows.push([t, ""]);
  const [expanded, setExpanded] = useState(false);
  const expandButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (expanded) full.current?.showModal();
  }, [expanded]);
  const panel = (
    <div className="ide">
      <div className="window">
        <div className="lights" aria-hidden="true">
          <i />
          <i />
          <i />
        </div>
        <strong>
          Taskly <span>/</span> Remember me
        </strong>
        <div className="row">
          <button
            aria-label="Restart demo"
            title="Restart demo"
            onClick={() => act({ type: "reset" })}
          >
            <Icon name="reset" />
          </button>
          <button
            ref={expandButton}
            aria-label={expanded ? "Exit focus" : "Expand review"}
            onClick={() => {
              if (expanded) full.current?.close();
              else {
                setExpanded(true);
              }
            }}
          >
            <Icon name={expanded ? "close" : "expand"} />
          </button>
        </div>
      </div>
      <div className="workspace">
        <aside>
          <div className="label">Explorer</div>
          <b>⌄ &nbsp; taskly</b>
          {chooser("tree")}
        </aside>
        <div className="editor">
          {chooser("tabs")}
          <div className="crumb">
            <span>
              src / {f.folder} / {f.name}
            </span>
            <span id="risk">
              {status === "pending" ? f.risk : labels[status]}
            </span>
          </div>
          <div className="mobileBrief">
            Keep me signed in for 30 days only if I opt in.
          </div>
          <motion.div
            className="listing"
            key={f.name + status}
            initial={{ opacity: 0.82 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.16 }}
            aria-label="Code preview"
            tabIndex={0}
          >
            {rows.map(([line, kind], i) => (
              <div className={kind} key={i}>
                <i aria-hidden="true">{i + 1}</i>
                <b>{kind === "minus" ? "−" : kind === "plus" ? "+" : " "}</b>
                <Code line={line} />
              </div>
            ))}
          </motion.div>
          <div className="decide">
            <button
              id="accept"
              disabled={status === "accept"}
              onClick={() => act({ type: "decide", value: "accept" })}
            >
              ✓ &nbsp;Accept
            </button>
            <button
              id="reject"
              disabled={status === "reject"}
              onClick={() => act({ type: "decide", value: "reject" })}
            >
              ✕ &nbsp;Reject
            </button>
            <button aria-expanded={why} onClick={() => setWhy(!why)}>
              {why ? "Hide why" : "Ask why"}
            </button>
            <button
              disabled={!history.length}
              onClick={() => act({ type: "undo" })}
            >
              Undo
            </button>
          </div>
          {why && (
            <motion.div
              initial={{ opacity: 0, y: -4 }}
              animate={{ opacity: 1, y: 0 }}
              id="explanation"
            >
              {status === "edited"
                ? "Your condition branches on the checkbox. Try both values in Flow."
                : f.reason}{" "}
              {file === 0 && (
                <a href="#coach" onClick={() => full.current?.close()}>
                  Open Coach ↘
                </a>
              )}
            </motion.div>
          )}
          <div className="progress">
            <span aria-live="polite">{count} / 3 reviewed</span>
            {count === 3 ? (
              <a href="#flow" onClick={() => full.current?.close()}>
                Trace result ↘
              </a>
            ) : file === next ? (
              <a href="#flow" onClick={() => full.current?.close()}>
                Trace in Flow ↘
              </a>
            ) : (
              <button onClick={() => act({ type: "select", file: next })}>
                Next file →
              </button>
            )}
          </div>
        </div>
        <div className="agent">
          <div className="label">
            <Image src="/lumi.svg" width={21} height={21} alt="" />
            Veeria
          </div>
          <p className="brief">
            Keep me signed in for 30 days only if I check “Remember me”.
          </p>
          <p>
            {count === 3
              ? "Review complete. Try the checkbox in Flow."
              : "I’ve drafted three edits. Check how long a session lasts."}
          </p>
          <strong>Review plan</strong>
          {chooser("plan")}
          <a href="#flow" onClick={() => full.current?.close()}>
            Trace in Flow ↘
          </a>
        </div>
      </div>
      <div className="status">
        <span>
          <Icon name="branch" />
          feature/remember-me
        </span>
        <span>Interactive demo</span>
        <span>TypeScript</span>
      </div>
    </div>
  );
  return (
    <section id="review" aria-label="Review a proposed change" tabIndex={-1}>
      {!expanded && panel}
      <dialog
        ref={full}
        id="full"
        aria-label="Expanded review"
        onClose={() => {
          setExpanded(false);
          requestAnimationFrame(() =>
            expandButton.current?.focus({ preventScroll: true }),
          );
        }}
      >
        {expanded && panel}
      </dialog>
    </section>
  );
}
