"use client";
import { useRef, useState } from "react";
const providers = [
  ["Codex", "codex login"],
  ["Claude Code", "claude auth login"],
  ["Gemini", "gemini"],
];
export function CopyBlock({ code }: { code: string }) {
  const pre = useRef<HTMLElement>(null);
  const [status, set] = useState("Copy commands");
  return (
    <div className="commands">
      <pre>
        <code ref={pre}>{code}</code>
      </pre>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(code);
            set("Copied ✓");
          } catch {
            if (!pre.current) return;
            const range = document.createRange();
            range.selectNodeContents(pre.current);
            window.getSelection()?.removeAllRanges();
            window.getSelection()?.addRange(range);
            set("Selected · press ⌘C");
          }
          setTimeout(() => set("Copy commands"), 2500);
        }}
        aria-live="polite"
      >
        {status}
      </button>
    </div>
  );
}
export function Providers() {
  const [active, set] = useState(0);
  return (
    <>
      <div id="providers" className="row">
        {providers.map(([name], i) => (
          <button key={name} onClick={() => set(i)} aria-pressed={i === active}>
            {name}
          </button>
        ))}
      </div>
      <CopyBlock key={active} code={providers[active][1]} />
    </>
  );
}
