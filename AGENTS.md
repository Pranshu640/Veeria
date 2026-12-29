# AGENTS.md

Instructions for coding agents working in this repository. Read this first,
then `CONTRIBUTING.md` for the long form. Where the two differ, this file wins.

## What veeria is

A desktop IDE for building with AI agents: "know what your agent changed,
without reading every diff". The agent never writes files itself. It plans,
proposes one file per step, and veeria's Change Gate splits each proposal into
hunks grouped by function, sorts them into risk tiers (mechanical, routine,
risky) and puts them in front of the person inside the editor. Coach mode,
comprehension questions and the Flow view (a function-level call graph of a
change) keep the person owning their code.

Stack: Tauri 2 shell, Rust core, React + TypeScript + Monaco UI. Desktop only.

## Architecture

```
React UI (apps/desktop/src)
  │ invoke("plugin:veeria|<command>")        ▲ "veeria://event" (ServerEvent)
  ▼                                          │
tauri-plugin-veeria  ──▶  veeria-engine (crates/veeria-engine)
                            ├─ engine.rs      threads, plans, steps, the outer loop
                            ├─ gate.rs        Change Gate: hunks, tiers, apply
                            ├─ risk.rs        raise-only risk checks
                            ├─ checks.rs      syntax, LSP type errors, project check command
                            ├─ store.rs       SQLite veeria.db (veeria owns ALL storage)
                            ├─ bridge.rs      local HTTP/MCP bridge for veeria_* tools
                            ├─ graph/         tree-sitter call graph (JS/TS/Python)
                            ├─ lsp.rs         ty (Python) and TypeScript 7 servers
                            ├─ opencode.rs    OpenCode sidecar (Free mode), stateless
                            └─ agents/        native.rs (veeria's own loop: Premium keys,
                                              Free.ai), codex.rs, claude.rs, acp.rs (Sub CLIs)
```

Every agent path (OpenCode, native loop, vendor CLIs) reaches the same tools
through the bridge: `veeria_clarify`, `veeria_plan`, `veeria_propose`,
`veeria_run`, `veeria_questions`. A tool call blocks until the person decides.
The agent's own edit and shell tools are always denied.

Model modes in the picker: **Free** (OpenCode free models plus free native
models, rotating on rate limits), **Premium** (the person's API keys, native
loop), **Sub** (Codex, Claude Code, Gemini CLI, Antigravity). See
`docs/providers.md` and `docs/agent-clis.md`.

## Code layout

| Path | What |
| --- | --- |
| `apps/desktop/src` | UI. `state/store.ts` reduces engine events; `agent/` chat, plan and step cards, agent mode; `editor/` Monaco, in-editor review, Coach; `flow/` Flow view; `shell/` chrome and resizable panes; `demo/` scripted demo engine used by the browser build and e2e |
| `apps/desktop/src-tauri` | Rust shell, its own Cargo workspace (needs WebKit libs). `crash.rs` panic reports |
| `apps/desktop/e2e` | Playwright smoke scripts, run against the demo engine |
| `apps/desktop/sample/taskly` | Onboarding sample project (Node only) |
| `apps/web` | Next.js site (veeria.tech): landing, download page, tester signup on Convex |
| `crates/veeria-protocol` | Wire types, source of truth for the UI contract |
| `crates/veeria-engine` | The engine (see above). `assets/` holds the agent prompt, risk guidelines, OpenCode tools, MCP config |
| `crates/tauri-plugin-veeria` | Tauri plugin exposing engine commands. Its own workspace |
| `packages/contracts` | Generated TS types. Regenerate with `cargo test -p veeria-protocol` |
| `scripts/` | `check.mjs`, `fetch-opencode.mjs`, `fetch-typescript.mjs`, `release-mac.sh` |
| `packaging/` | Arch PKGBUILD and repack script |
| `docs/` | dev setup, providers, agent CLIs, mac release |

Project settings: `.veeria/settings.json` and `.veeria/guidelines.md` in the
person's project. App data: `~/Library/Application Support/dev.veeria.desktop/engine/`.

## Commands

```sh
pnpm install
node scripts/fetch-opencode.mjs --skip-deps   # pinned OpenCode sidecar
node scripts/fetch-typescript.mjs             # pinned TypeScript 7 for the LSP
pnpm --filter @veeria/desktop dev             # UI in a browser on the demo engine
pnpm --filter @veeria/desktop tauri dev       # the real app
pnpm --filter @veeria/desktop bundle          # packaged app
pnpm release:mac                              # signed + notarized DMG (Mac only, see docs/release-mac.md)
```

Checks (on a PR, CI runs them only after a maintainer adds the `run-checks` label, so run them yourself first):

```sh
pnpm check                 # everything: fmt, build ui, clippy -D warnings, cargo test, typecheck, sample test, e2e smoke
pnpm check --quick         # skip clippy, cargo test and the browser smoke tests
pnpm check --only=ui       # steps whose name matches
cargo test -p veeria-engine <name>            # one engine test
VEERIA_KEYSTORE=memory cargo test --workspace # engine tests without the OS keychain
cd crates/tauri-plugin-veeria && cargo clippy --all-targets -- -D warnings
```

Smoke tests need Chrome (`CHROME=/path`). Re-run only what failed while you fix it.
`shutdown_stops_running_commands_and_their_children` is known to be flaky in
some containers; it passes in CI.

## Workflow

- Branch from the latest `main`, one branch and one PR per change.
- Small, focused commits; imperative subjects of 72 characters or fewer.
- Stay current with `git fetch origin && git merge origin/main`. Do not rebase
  pushed branches, force-push, or rewrite history that is on GitHub.
- PRs are merged with a merge commit (no squash), so commits stay in history.
- Use `.github/pull_request_template.md` for the PR body and run `pnpm check`
  before opening it.
- Contributors: every PR solves one open issue assigned to its author, stays
  within the size limit and shows proof. `scripts/pr-rules.mjs` checks this on
  each PR; the rules are in `CONTRIBUTING.md`. Never tick a box in the form for
  something the person has not done.
- Planning notes stay out of git (`docs/tickets/` is gitignored).
- Never commit binaries, keys, `.env` files or build output.

## Conventions

- The agent never writes files: anything that changes the person's code goes through `veeria_propose` and the gate. Tiers can be raised by checks, never lowered.
- veeria owns all storage in `veeria.db`. OpenCode is inference only and runs in a throwaway folder.
- Protocol changes start in `crates/veeria-protocol`, then regenerate contracts; the UI imports from `@veeria/contracts`.
- Engine: no new `lock().unwrap()`; handle poisoned locks like the existing code. `clippy -D warnings` must pass.
- UI: keep the demo engine (`src/demo`) in step with real engine events so the browser build and e2e keep working. New UI flows get a script in `apps/desktop/e2e`; `pnpm check` runs them all.
- Design: neutral grey dark theme, one accent (lamp yellow), 4px grid, weights 400/500, sentence case, no pills, glows or emoji. The mascot is an unnamed pixel cat; the agent is named "veeria".
- Copy: professional developer tool. Avoid "student", "coursework", "classroom".
- Keyboard hints use the shortcut registry (`useShortcut`), not hard-coded chords.
