# veeria core (Rust)

The engine behind veeria. It drives a stock, unmodified
[OpenCode](https://github.com/anomalyco/opencode) server (MIT; thank you to the
OpenCode team) and adds the parts that make veeria veeria: one file per step,
review effort matched to risk, a function-level Flow view instead of a diff,
comprehension questions and Coach mode.

| Crate | What it is |
| --- | --- |
| `veeria-protocol` | Wire types. Source of truth for the UI contract; `cargo test -p veeria-protocol` regenerates `packages/contracts/src/generated/veeria.ts`. |
| `veeria-engine` | The engine: OpenCode sidecar and client, tool bridge, Change Gate, risk tiers, call-graph engine, checks, checkpoints, questions, coach mode. |
| `tauri-plugin-veeria` | Tauri 2 plugin exposing the engine to the web UI. Built on its own (needs WebKit system libraries). |

## How it fits together

```
web UI ──invoke("plugin:veeria|…")──▶ tauri-plugin-veeria ──▶ Engine
   ▲                                                         │  │
   └──────────── "veeria://event" (ServerEvent) ◀────────────┘  │
                                                                ▼
                      opencode serve (sidecar, one per project, password-protected)
                       │  agent "veeria" (assets/agent.md + risk guidelines)
                       │  OpenCode edit/write/patch tools: denied
                       ▼
               veeria_plan / veeria_propose / veeria_clarify / veeria_questions
               (OpenCode custom tools in assets/tools/*.ts)
                       │  POST /call, long-poll GET /wait/:id (token-protected, 127.0.0.1)
                       ▼
                    Bridge ──▶ Engine ──▶ Gate (plans, steps, hunks) ──▶ disk + git checkpoint
```

The agent cannot write files. It reads with OpenCode's read/grep/glob, posts a
plan with `veeria_plan`, then proposes one file per step with `veeria_propose`.
Those calls block until the person decides; the tool result tells the agent
what was accepted, rejected (with reasons) or rewritten.

## Rules the engine enforces

- Every plan step names exactly one file inside the project.
- Steps run in order; a proposal for another step or another file is refused with an explanation the agent can act on.
- Changes become hunks grouped by function (a new file is split into one card per function).
- Tiers: **mechanical** only when a tool proves it (whitespace/formatting, import order; Python indentation counts as code) and is applied automatically; **routine** and **risky** are the agent's call per `assets/risk-guidelines.md` (v1), plus raise-only checks: no annotation, risky path from settings, "review everything", removing a function other files call, and patterns for the guideline rules. Nothing lowers a tier. Raises are logged to `tier-corrections.jsonl` to tune the guidelines.
- Risky hunks cannot be confirmed as a group. `step_apply` refuses while anything is pending, and refuses (marks stale) if the file changed on disk meanwhile.
- After each step: tree-sitter syntax check, the project's check command if set, and a checkpoint under `refs/veeria/checkpoints/` (the person's index and branches are untouched). A failed check adds a fix step for the same file.
- "Answers required" (project setting, off by default): new messages are refused until the comprehension questions are answered (correctly, or twice).

Project settings live in `.veeria/settings.json`; extra risk rules for the agent in `.veeria/guidelines.md`.

## Call graph

tree-sitter for JavaScript, TypeScript/TSX and Python: functions, methods,
classes, React components, Express/FastAPI/Flask-style route handlers, and calls.
Other languages get a line-based scanner (every edge "maybe"). Symbol diff
matches by qualified name and detects renames by body similarity. Step graphs
show the changed functions plus one hop of callers and callees; uncertain
edges are `maybe`. The plan graph shows planned functions as `planned` nodes.

## Tauri commands

Invoke as `plugin:veeria|<name>` with camelCase keys; types are in the generated contracts.

| Command | Args | Returns |
| --- | --- | --- |
| project_open | rootPath | ProjectOpened |
| project_settings_update | projectId, settings | ProjectSettings |
| thread_create | projectId, title?, mode | Thread |
| thread_send | threadId, text, mode | – (a message while a plan/clarify card is open answers it) |
| thread_cancel | threadId | – |
| clarify_answer | threadId, answers | – |
| plan_update | planId, steps, comment? | Plan |
| plan_approve | planId | Plan |
| hunk_decide | hunkId, decision, userText?, reason? | Hunk |
| hunk_confirm_symbol | stepId, symbol | Hunk[] (one confirm per routine function; skips risky) |
| hunk_ask | hunkId, question | string (also emits hunk.answered) |
| hunk_raise | hunkId | Hunk |
| hunk_viewed | hunkId | Hunk |
| step_apply | stepId | – |
| step_set_mode | stepId, mode | Step |
| coach_submit | stepId, text | CoachFeedback |
| coach_handoff | stepId | – (the agent's version is shown for review) |
| questions_answer | setId, answers | AnswerFeedback[] |
| checkpoint_rewind | stepId | restored file paths |
| graph_get | scope (step, plan, symbol), id | GraphDelta (symbol id: `file::Qualified.name`) |
| fs_read / fs_list | path | string / FsEntry[] |
| models_list | projectId | ModelInfo[] |
| models_set_key | projectId, provider, key | – |

Events on `veeria://event`: `thread.updated`, `agent.delta` (`done: true` ends a
turn), `agent.tool`, `agent.status`, `agent.error`, `clarify.asked`,
`plan.proposed`, `plan.updated`, `step.proposed`, `hunk.updated`,
`hunk.answered`, `step.applied`, `check.result`, `coach.hints` (coach-mode steps
arrive as hints instead of `step.proposed`), `coach.feedback`,
`questions.asked`, `questions.graded`, `usage.updated`, `provider.limited`.

## Models

Zero setup: OpenCode's free models (`opencode/big-pickle` plans and proposes,
`opencode/deepseek-v4.1-flash-free` explains and grades). On a rate limit or an
unavailable model the thread retries on the next free model and emits
`provider.limited`. `models_set_key` adds OpenRouter or Groq keys through
OpenCode's auth store.

OpenCode's anonymous free tier is one shared budget. When it runs out, OpenCode
answers "Free usage limit reached" and retries quietly, which looks like a hung
turn. veeria catches this three ways (a `retry` status with a limit message, the
error itself, and a 90 s stall watchdog), skips every other `opencode/*` model,
and continues on `fallback_models` (OpenRouter free models by default; used only
once an OpenRouter key is set). In testing from one IP the cap tripped after
roughly 40 agent requests within an hour.

## Running it

```sh
cargo test -p veeria-protocol -p veeria-engine          # unit tests, regenerates TS types
(cd crates/tauri-plugin-veeria && cargo test)            # needs libwebkit2gtk-4.1-dev on Linux

# Live run against a real OpenCode server and a free model:
npm i -g opencode-ai@1.19.6
VEERIA_OPENCODE_BIN=$(which opencode) cargo run -p veeria-engine --example e2e -- opencode/big-pickle
```

OpenCode is pinned to 1.19.6 (`opencode::PINNED_VERSION`); all OpenCode
specifics live in `veeria-engine/src/opencode.rs`.
