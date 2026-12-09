# veeria desktop

The desktop app: a Tauri 2 window around a Vite + React + TypeScript UI with the Monaco editor.

## Run

```sh
pnpm install            # from the repo root
pnpm --filter @veeria/desktop dev          # UI in a browser tab at http://127.0.0.1:1420 (demo engine)
pnpm --filter @veeria/desktop tauri dev    # the native window (needs Rust and the Tauri system libraries)
```

Until `crates/tauri-plugin-veeria` is wired in, both run a scripted demo ("Add login with email and
password" on a small Express + React project) through the same event contract the core uses.
Set `VITE_VEERIA_CORE=1` to talk to the real core instead.

## Layout

- `src/shell`: title bar, activity bar, file tree, tabs, status bar
- `src/editor`: Monaco setup and themes, review inside the editor (proposed lines, removed lines,
  hunk cards in view zones), Coach mode
- `src/agent`: agent panel (messages, questions, plan card, step card, composer)
- `src/flow`: Flow view, the function-level call graph of a change (ELK layout)
- `src/palette`: command palette (Cmd/Ctrl+K)
- `src/state`: store (reduces core events) and the global keymap
- `src/core`: the bridge to the core and `compose`, which builds the text under review
- `src/demo`: the scripted demo engine and project
- `src-tauri`: the Rust shell (its own Cargo workspace, so the engine workspace does not need WebKit)

## Review keys

J / K next and previous card, A accept a risky hunk, Enter confirm a routine function, R reject,
? ask, E edit, Cmd/Ctrl+Enter apply the step (or approve the plan). Coach mode: Enter checks your
line, Tab shows the hint, then fills it in.
