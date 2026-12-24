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
- Steps are reviewed in order; a proposal for another step or another file is refused with an explanation the agent can act on. The exception is a draft of the next step, see "Working ahead".
- Changes become hunks grouped by function (a new file is split into one card per function).
- Tiers: **mechanical** only when a tool proves it (whitespace/formatting, import order; Python indentation counts as code) and is applied automatically; **routine** and **risky** are the agent's call per `assets/risk-guidelines.md` (v1), plus raise-only checks: no annotation, risky path from settings, "review everything", removing a function other files call, and patterns for the guideline rules. Nothing lowers a tier. Raises are logged to the `tier_corrections` table in veeria.db to tune the guidelines.
- Risky hunks cannot be confirmed as a group. `step_apply` refuses while anything is pending, and refuses (marks stale) if the file changed on disk meanwhile.
- After each step: tree-sitter syntax check, the project's check command if set, and a checkpoint under `refs/veeria/checkpoints/` (the person's index and branches are untouched). A failed check adds a fix step for the same file.
- "Answers required" (project setting, off by default): new messages are refused until the comprehension questions are answered (correctly, or twice).

Project settings live in `.veeria/settings.json`; extra risk rules for the agent in `.veeria/guidelines.md`.

After every step the core runs these checks: syntax (tree-sitter), types
(VEE-045), and the project's check command when it is set. The types check
asks the file's language server (ty, or TypeScript 7) for errors in the text
before and after the step. Only errors the step added fail it, matched by code
and message. With no server, or no answer within 30 s, the check is skipped
and the skip is noted in the Output panel.

## The agent's project map

`map.rs` turns the call graph into something the agent can start from. A session's first
message carries a ranked outline (about 1,500 tokens): files that match the words, names and
open file of the message, the files they call and are called by, and the code the rest of the
project leans on. The `veeria_map` tool answers later questions at once: a file's outline, a
function with its callers and callees, or the closest files for a few words. Edges known
only by name are marked `?`, and left out when the name is a common one.

Try it on a project: `cargo run -p veeria-engine --example map -- <folder> "<message>"`.

## Trust per folder

`folderTrust` in the project settings gives a folder a level; the longest matching folder
wins and `.` is the whole project. It is a personal setting: veeria ignores it in a repo's
`.veeria/settings.json`, which can only ask for more review.

- **Careful**: every change in it is risky, so each needs its own decision.
- **Balanced**: the rules above.
- **Autopilot**: routine changes are accepted on their own, and a step with nothing else is
  applied. They are marked `auto`, count as unread, and so land in Learn's catch-up list.

Autopilot never covers a change any rule made risky, one that fails the checks before
review, a second step for the same file in a plan (mostly a fix for a failed check), or a
file that decides what runs: dotfiles, manifests, build config, scripts, agent rules.

## Working ahead

While the person reviews a step, the agent drafts the next ones (`ahead.rs`), so the next
file is ready when they finish. `veeria_propose` then returns at once with the step to
draft instead of blocking. The agent gets up to two steps ahead, then its call waits.

- Drafts stay in the engine and the step shows as `proposed` ("drafted"). A draft becomes a
  proposal, with the same checks before review, once the steps before it are applied, so
  review stays one step at a time and in order.
- A draft assumes the steps before it went through as proposed. When one is rejected,
  edited, fails a check or no longer fits its file, later drafts are dropped and the agent
  is told why before it proposes them again.
- Only steps veeria writes, for a file no open step touches, can be drafted.
- A new message, cancel, rewind or a new plan drops the drafts. They are not kept across
  restarts.
- If the agent's turn ends early, the outcome of the review starts its next one.

`workAhead` in the project settings turns this off.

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
| thread_send | threadId, text, mode, context?, files? | – (a message while a plan/clarify card is open answers it; `context` = {activeFile?, selection?: {start, end, text}, openFiles, problems?} adds a "[veeria editor context]" block before the text; `files` are absolute paths: images and PDFs go to the model as file parts, text files are inlined) |
| thread_cancel | threadId | – |
| thread_rename | threadId, title | Thread (whitespace collapsed, max 120 chars; also sent as thread.updated) |
| thread_delete | threadId | – (cancels a working thread and abandons its unfinished plans; refused while one of its steps is under review; then `thread.deleted {threadId, projectId}`. Plans, proposals, quiz results and checkpoints stay, so ownership doesn't change) |
| clarify_answer | threadId, answers | – |
| plan_update | planId, steps, comment? | Plan |
| plan_approve | planId | Plan |
| hunk_decide | hunkId, decision, userText?, reason? | Hunk |
| hunk_reject_with_dependents | hunkId, reason? | Hunk[] (that hunk, then every hunk of the step that uses what it defines, transitively; each emits `hunk.updated`) |
| hunk_confirm_symbol | stepId, symbol | Hunk[] (one confirm per routine function; skips risky) |
| hunk_ask | hunkId, question | string (also emits hunk.answered) |
| hunk_raise | hunkId | Hunk |
| hunk_viewed | hunkId | Hunk |
| step_apply | stepId | – |
| step_set_mode | stepId, mode | Step |
| coach_submit | stepId, text | CoachFeedback |
| coach_handoff | stepId | – (the agent's version is shown for review) |
| questions_answer | setId, answers | AnswerFeedback[] |
| checkpoint_rewind | stepId | restored file paths (the tree before the rewind is kept so it can be undone) |
| checkpoints_list | threadId | CheckpointInfo[] (applied steps, newest first; `canUndoRewind`) |
| checkpoint_preview | stepId | RewindPreview: each file's text now and after the rewind (None = missing/deleted) |
| checkpoint_undo_rewind | stepId | restored file paths (files and step states back as before the latest rewind) |
| graph_get | scope (step, plan, symbol), id | GraphDelta (symbol id: `file::Qualified.name`) |
| fs_read / fs_list | path | string / FsEntry[] |
| fs_write | path, text | – (refused while that file is in review) |
| fs_create | path, dir? | – (refuses to replace anything) |
| fs_rename | from, to | – (refused while a step touching either path is in review) |
| fs_delete | path, permanent? | – (to the OS Trash unless permanent; same gate; never falls back to a permanent delete) |
| fs_copy | from, to | – (Duplicate; refuses to replace anything) |
| fs_import | paths (absolute, from anywhere), dir (project-relative, "" = root) | string[] (created paths; a taken name gets " 2", " 3"…; never replaces; .git refused) |
| search_text | projectId, query, regex?, caseSensitive?, glob? | SearchResult (≤2000 hits, honours .gitignore; glob like `*.ts, src/**`) |
| projects_recent | – | ProjectSummary[] (newest first; `exists` false when the folder is gone) |
| projects_forget | projectId | – (hides it from projects_recent until it's opened again; nothing is deleted) |
| threads_list | projectId | ThreadSummary[] (most recently active first; `messageCount` 0 = never used). A thread named "New thread" takes its title from the first message (thread.updated). |
| thread_load | threadId | ThreadFeed: messages and events in time order, plus the latest plan |
| usage_summary | days? (30) | UsageDay[] |
| walkthrough_create | projectId, entry (function/route name, node id or file), title? | Walkthrough (stops in call order; notes follow in `walkthrough.updated`) |
| walkthrough_list / walkthrough_get | projectId / walkthroughId | Walkthrough[] (newest first) / Walkthrough |
| walkthrough_quiz | walkthroughId, threadId | QuestionSet (1 to 3 questions with walkthroughId set, also sent as `questions.asked`; answer with questions_answer) |
| ownership_get | projectId | ProjectOwnership (score 0 to 100 per touched file and for the project, from decided hunks, applied Coach steps and cleared questions in veeria.db) |
| module_graph | projectId, folder? | ModuleGraph (files with ownership score, cross-file call edges; at most 400 files, `truncated` when cut) |
| log_recent | projectId? | LogLine[] (last 1000 Output panel lines, oldest first) |
| settings_get | projectId? | SettingsSnapshot {app, project? (effective), projectSource?, fileKeys} |
| settings_update | projectId?, app?, project? | SettingsSnapshot (applied live; emits `settings.changed`) |
| lsp_sync | projectId, path, text | – (opens or updates a Python or JS/TS file in its language server; diagnostics follow as `lsp.diagnostics`) |
| lsp_close | projectId, path | – |
| lsp_hover | projectId, path, line, col (1-based) | string? (markdown) |
| lsp_definition | projectId, path, line, col | LspLocation[] {path, start, end} |
| lsp_completion | projectId, path, line, col | LspCompletionList {items: LspCompletion[] (label, kind, detail?, documentation?, insertText, snippet, range?, additionalEdits (auto-imports), sortText?, filterText?, resolve?), incomplete} |
| lsp_completion_resolve | projectId, path, resolve (from an item) | LspCompletion with docs and auto-import edits filled in |
| lsp_signature_help | projectId, path, line, col | LspSignatureHelp? {signatures: {label, documentation?, parameters: {label, documentation?}[]}[], activeSignature, activeParameter} |
| lsp_references | projectId, path, line, col | LspLocation[] (declaration included) |
| lsp_rename | projectId, path, line, col, newName | LspRenameResult {files: {path, edits: {start, end, newText}[]}[], skipped}: edits only, nothing is written; edits outside the project or in node_modules are dropped and counted in `skipped` |
| lsp_document_symbols | projectId, path | LspSymbol[] (tree: name, detail?, kind, start, end, selectionStart, selectionEnd, children) |
| lsp_format | projectId, path, range? {start, end}, tabSize? (2), insertSpaces? (true) | LspTextEdit[] (nothing is written) |
| lsp_code_actions | projectId, path, start, end, diagnostics? | LspCodeAction[] {title, kind?, preferred, edits?: LspFileEdit[], resolve?, disabledReason?}; the server's own diagnostics in range are sent along |
| lsp_code_action_resolve | projectId, path, resolve | LspCodeAction with `edits` filled in |
| command_answer | runId, approve, note? | – (approve runs it now; decline tells the agent, with the note) |
| command_cancel | runId | – (stops a running command; declines a pending one) |
| commands_list | threadId | CommandRun[] (oldest first, from veeria.db) |
| models_list | projectId | ModelInfo[] |
| models_set_key | projectId, provider, key | – (saved in the OS keychain; OpenCode restarts with it when no turn is running) |
| models_keys | – | ProviderKey[] {provider, storedIn: "keychain" or "file"} (never the key) |
| models_remove_key | provider | – (deleted from the keychain; idle OpenCode runs restart without it) |

Events on `veeria://event`: `thread.updated`, `thread.deleted`, `agent.delta` (`done: true` ends a
turn), `agent.tool`, `agent.status`, `agent.error`, `clarify.asked`,
`plan.proposed`, `plan.updated`, `step.proposed`, `hunk.updated`,
`hunk.answered`, `step.applied`, `check.result`, `coach.hints` (coach-mode steps
arrive as hints instead of `step.proposed`), `coach.feedback`,
`questions.asked`, `questions.graded`, `usage.updated`, `provider.limited`,
`settings.changed`, `fs.changed` {projectId, paths} (files changed on disk by
anything, batched over 150 ms, .gitignore respected; the call graph updates for
files not in review), `log.line` {line: LogLine} (Output panel: the core's notes on
OpenCode starts, restarts, limits and agent errors, plus OpenCode's own run log
without debug noise; kept in memory only), `walkthrough.updated` {walkthrough}, `command.requested` {run: CommandRun}
(status `pending`: show the approval card with the exact command, cwd and
reason; `blocked`: veeria refused it, show `blockedReason`), `command.output`
{threadId, runId, stream: stdout|stderr, chunk} (live output, not stored),
`command.updated` {run} (running, rejected, done, failed, timed-out, cancelled;
`exitCode`, `durationMs` and `outputTail`, the last 16 KB, when it ends), `lsp.diagnostics` {projectId, path,
diagnostics: LspDiagnostic[]}. One language server per project and language:
Python (.py, .pyi) uses Astral's `ty server`, found via `VEERIA_PY_LSP`, a `ty`
bundled next to the app, then PATH (ty, basedpyright-langserver,
pyright-langserver). JS/TS (.ts .tsx .mts .cts .js .jsx .mjs .cjs, VEE-041) uses
TypeScript 7's native `tsc --lsp --stdio`, found via `VEERIA_TS_LSP`, the
project's own `node_modules/@typescript/typescript-<platform>/lib/tsc`, the copy
shipped with the app (`typescript/lib/tsc` in its resources, fetched by
`scripts/fetch-typescript.mjs`), the dev copy that script leaves in
src-tauri/resources/typescript, then a `tsc` on PATH that is version 7 or later.
TypeScript 7 only answers pull requests (`textDocument/diagnostic`), so the core
pulls after each sync and re-checks other open files. The event is the same
either way. With no server, the lsp calls fail with "no Python language server
found" or "no TypeScript 7 language server found").

Project settings precedence, strongest first, merged key by key: the repo's
`.veeria/settings.json` (only the keys it sets; listed in `fileKeys`), the project's
own settings in veeria.db, the app's `projectDefaults`, built-in defaults. App
settings (theme, fonts, wrap, minimap, terminal, coach default) live in veeria.db.

## Commands the agent runs (VEE-032)

The agent asks through its `veeria_run` tool. Every command needs the
person's approval, every time; there is no allow list. Some commands are never
run whatever the person clicks (`commands.rs`): deleting files (rm, find
-delete, git clean), discarding work (git reset --hard, checkout -- .),
publishing (git push, npm/cargo publish, docker push, gh pr/release),
sudo, piping into a shell, recursive chmod, and anything that writes or moves
outside the project. Every part of a pipeline, `$(...)`, backticks, `sh -c`
and `eval` is checked. Approved commands run through `sh -c` (`cmd /C` on
Windows) in the project folder with stdin closed, CI=1, NO_COLOR=1 and no
pager, for at most 10 minutes; the agent gets the exit code and the last 12 KB
of output. Cancelling the turn stops the command's whole process group. A
message typed while a command card is open declines it, with the message as
the note. OpenCode's own bash tool stays limited to read-only git and ls.

## Hunks that depend on each other (VEE-031)

Each hunk carries `dependsOn?: [{hunkId, names}]`: other hunks of the same step
whose new definitions (functions, classes, constants, imports) it reads.
Before a reject, the UI can check which kept hunks list the rejected one and
offer "reject those too" (`hunk_reject_with_dependents`) or "keep them and let
veeria fix it". If the person keeps them, the agent's step report says which
kept change uses which rejected name, and the undefined-name check after apply
turns a real break into a fix step.

## Models

Zero setup: OpenCode's free models (`opencode/big-pickle` plans and proposes).
Explaining and grading (`fastModel`, default `"auto"`) follow the service that
writes code: on OpenCode's free models `opencode/deepseek-v4.1-flash-free` goes
first, on an agent CLI that CLI answers, then other signed-in CLIs, then the
free chain (VEE-066). On a rate limit or an
unavailable model the thread continues on the next free model in a fresh
OpenCode session (context rebuilt from veeria.db) and emits `provider.limited`.
`models_set_key` saves OpenRouter or Groq keys in the OS keychain (VEE-034:
macOS Keychain, Windows Credential Manager, Secret Service on Linux; service
"veeria", one entry per provider). veeria.db keeps only the list of providers
with a key. Keys are read when an OpenCode run starts and handed over in memory
through `OPENCODE_AUTH_CONTENT`; OpenCode's own auth store is never written. On
first start with a keychain, an old `keys.json` is moved into it and deleted.
Where no keychain works (headless Linux), keys stay in `keys.json` (0600) and
`models_keys` says `storedIn: "file"`; `VEERIA_KEYSTORE=file` forces that.

OpenCode's anonymous free tier is one shared budget. When it runs out, OpenCode
answers "Free usage limit reached" and retries quietly, which looks like a hung
turn. veeria catches this four ways (a `retry` status with a limit message, the
error itself, the stream error in OpenCode's own run log, and a 90 s stall
watchdog; after a stall the OpenCode process is restarted, because a turn
cancelled before it streams leaves that process cancelling every later turn), skips every other `opencode/*` model,
and continues on `fallback_models` (OpenRouter free models by default; used only
once an OpenRouter key is set). In testing from one IP the cap tripped after
roughly 40 agent requests within an hour.

## When OpenCode runs

One OpenCode process takes several hundred MB to more than 1 GB, so veeria
keeps it only while something needs it:

- Opening a project starts it only when the project's model runs on OpenCode.
  Otherwise the first call that needs one of its models does.
- The model picker reads a saved copy of its model list (refreshed on every
  start) instead of starting it.
- After 15 minutes unused it is stopped, after 2 minutes in a project that is
  no longer the one on screen. A turn in progress or an open card keeps it. The
  next message starts it again, with the thread's history from veeria.db.
- It never outlives veeria, even after a crash or a SIGKILL (`proc::Leash`: a
  pipe on unix, a job object on Windows).

## Packaged OpenCode (VEE-033)

`pnpm --filter @veeria/desktop bundle` runs `scripts/fetch-opencode.mjs` and then
`tauri build --config src-tauri/tauri.bundle.conf.json`. The script downloads
OpenCode's per-platform npm package for the pinned version, checks its sha512
against the value pinned in the script, and writes
`src-tauri/binaries/opencode-<target>` (Tauri `externalBin`, installed next to
the app's executable). It also pre-installs `@opencode-ai/plugin` into
`src-tauri/resources/opencode-deps`, which the core copies into each project's
OpenCode config folder, so the first start needs no download. Dev builds and
CI don't need either: the bundle config is only merged for packaged builds.

Lookup order for the binary: `VEERIA_OPENCODE_BIN`, the sidecar next to the
executable, in dev builds `src-tauri/binaries/opencode-<host>` (so
`node scripts/fetch-opencode.mjs --skip-deps` is enough for `pnpm tauri dev`),
then `opencode` on PATH. At project open the core runs
`opencode --version`: a binary that fails is an error in the Output panel and
on `project_open`; another version than the pinned one is a warning.
OpenCode is MIT licensed and credited in `resources/licenses/`.

## Storage: veeria.db

Everything a person expects to find again is in one SQLite file that veeria owns:
`<app data dir>/engine/veeria.db` (macOS: `~/Library/Application Support/<app id>/engine/`,
Linux: `$XDG_DATA_HOME/<app id>/engine/`). Nothing is written into the person's repo
except opt-in `.veeria/guidelines.md` (an old `.veeria/settings.json` is imported once).

| Table | What |
| --- | --- |
| schema_migrations | applied migration versions (forward only, `store::MIGRATIONS`) |
| projects | id, root path, name, settings JSON, last opened |
| threads | thread, mode, status, created/updated |
| messages | the person's messages and veeria's finished replies (role, text, model) |
| plans | latest plan JSON per plan id, decisions included |
| proposals | per step: before, after, hunks with every decision |
| checkpoints | per step: git refs before/after (the file contents live under `refs/veeria/checkpoints` in the project's own repo) |
| question_sets | comprehension questions, attempts, cleared |
| events | every `veeria://event` except streaming deltas, status pings and usage ticks, per thread, for replay |
| usage | requests per model per day |
| tier_corrections | raised tiers and rejected routine hunks, for tuning the guidelines |

WAL mode, `synchronous=NORMAL`. A file written by a newer veeria is refused rather
than guessed at. Old `events.jsonl` / `tier-corrections.jsonl` files are imported
once and renamed `*.imported`. Provider keys are **not** in the database.

Backup: copy `veeria.db` (and `veeria.db-wal` if veeria is running). Keys are in
the OS keychain under "veeria" and are not part of the backup.
Reset: quit veeria and delete the `engine/` folder; projects and their git
checkpoints are untouched.

## OpenCode stores nothing

veeria runs OpenCode as inference only. Each sidecar gets a throwaway
`engine/runtime/<pid>-<rand>/` with its own `XDG_DATA_HOME`, `XDG_STATE_HOME`,
`XDG_CONFIG_HOME` and `TMPDIR`, so OpenCode's session database, snapshots, logs,
`auth.json` and global config all land there and are deleted when the sidecar stops
(`Engine::shutdown`, called on app exit) or, after a crash, on the next start.
Also set: `OPENCODE_DISABLE_PROJECT_CONFIG`, `OPENCODE_DISABLE_CLAUDE_CODE`,
`OPENCODE_DISABLE_EXTERNAL_SKILLS`, `OPENCODE_DISABLE_AUTOUPDATE`; `OPENCODE_CONFIG`
and `OPENCODE_CONFIG_CONTENT` are cleared so the person's own OpenCode setup never
leaks in. Kept between runs, inside veeria's data dir only: the package cache
(`engine/cache/opencode`, OpenCode's bun/npm downloads, no user content) and the
generated per-project config dir with its installed `@opencode-ai/plugin`.

Audit of what OpenCode 1.19.6 writes (verified on Linux by pointing the XDG vars at
a temp dir): `XDG_DATA_HOME/opencode/{opencode.db, log/, snapshot/, repos/, auth.json}`,
`XDG_CONFIG_HOME/opencode/{opencode.jsonc, package.json, node_modules}`,
`XDG_CACHE_HOME/opencode/bin`, and the npm cache (`npm_config_cache`). macOS uses
the same XDG variables when they are set. Threads survive restarts because veeria
rebuilds context from veeria.db into the first prompt of a fresh session.

No sidecar outlives veeria. The app's exit event and SIGTERM, SIGINT or SIGHUP
(`Engine::stop_on_signals`) both run `shutdown`. Each run also writes its
sidecar's pid to `opencode.pid`. After a crash, a force quit or a SIGKILL, the
next start stops any `opencode serve` still running from a dead veeria and
removes its runtime dir. Language servers exit on their own when their pipe
closes.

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
