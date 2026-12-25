<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="72" alt="veeria">
</p>

<h1 align="center">veeria</h1>

<p align="center"><b>Can you still understand your code when AI writes it at lightning speed?</b><br>
veeria is a desktop app built around that question. The agent does the work, and you keep knowing what it changed, how the parts connect and why.</p>

<p align="center">
  <a href="https://veeria.tech/download"><b>Download</b></a> ·
  <a href="https://github.com/Pranshu640/Veeria/releases/tag/v0.2.0">Release notes</a> ·
  <a href="https://veeria.tech">Website</a>
</p>

<p align="center">
  <img src="docs/images/review.png" alt="veeria reviewing a risky change hunk by hunk, inside the editor" width="900">
</p>

## Why veeria

AI agents write code across modules faster than anyone can read it. You skim a diff, click accept, and a week later nothing in your own system feels familiar.

The question behind veeria is whether that has to be the price of speed. Its answer has three parts:

- **Look where it matters.** veeria decides how closely you need to read each change, and shows the risky ones at the exact lines.
- **See systems, not diffs.** A change is a map of functions and how they call each other, across files.
- **Keep track of what you know.** veeria remembers which functions you have read, in the version that is on disk, and catches you up on the rest a few minutes at a time.

It is for developers who use agents every day and want to stay the owner of what ships.

## Download

veeria is in early testing. Grab the latest build from [veeria.tech/download](https://veeria.tech/download) or the [v0.2.0 release](https://github.com/Pranshu640/Veeria/releases/tag/v0.2.0).

| Platform | File | Signing |
| --- | --- | --- |
| macOS, Apple Silicon, macOS 11+ | `veeria-0.2.0-macos-arm64.dmg` | Signed and notarized by Apple |
| Windows 10/11, 64-bit | `veeria-0.2.0-windows-x64-setup.exe` or `.msi` | Not signed yet (SmartScreen: More info, then Run anyway) |
| Linux x86_64 | `.AppImage`, `.deb`, `.rpm` | Not signed |
| Arch Linux | `veeria-0.2.0-linux-x86_64.pkg.tar.zst` | Not signed |

Version 0.1.0 can't update itself, so install 0.2.0 over it once by hand. Your projects, threads and settings stay.

veeria runs on free models out of the box, so you need no account and no API key to try it. Expect rough edges and try it on a project you don't mind experimenting with.

## Two ways to work

**Agent mode** is chat first, for when you hand the work to the agent. Threads sit on the left, the conversation gets a roomy reading column in the middle, and a briefing panel on the right keeps you on top of what the agent is doing:

- **Map**: a live map of the functions the agent touched and how they call each other.
- **Changes**: every change with the reason it was made.
- **Code**: the code behind anything you click.
- **Report**: an end-of-task report that opens with one plain sentence ("Done, and the checks pass.") before the details.

Routine changes go through on their own, and only the risky ones stop you. Switch modes from the title bar or with <kbd>⌘</kbd><kbd>⇧</kbd><kbd>A</kbd>.

<p align="center">
  <img src="docs/images/agent.png" alt="Agent mode: the conversation in the middle and a live map of the changed functions on the right" width="900">
</p>

**Parallel tasks** run beside the one you are in. "New parallel task" gives a task its own copy of the project (a git worktree on its own branch, made from your last commit), so the agent never touches the files you have open. When it is done, bring its changes into your project as uncommitted edits. If both sides changed the same lines nothing is written: get your project's changes into the copy, settle them there, then bring them back. Installed packages such as `node_modules` are not part of a commit, so a copy may need its own install.

**Editor mode** is a full IDE with the agent beside it, for when you want to be in the code. Every pane in both modes resizes with the mouse, remembers its size, and resets on double-click.

## How it works

1. **You ask for a change.** Describe it in the chat panel, like you would with any agent.
2. **The agent plans first.** You get a short plan: which files, in what order, and why each step is needed. Each step is tagged by risk. You can edit or approve the plan before a line is written.
3. **One file at a time.** The agent works through the plan step by step, never touching more than one file per step, so every change stays small enough to understand.
4. **Review matches the risk.**
   - **Mechanical** changes (formatting only, in JavaScript, TypeScript, Python, Go, Rust and Java) apply on their own when the parser proves the code is identical. Anything else, any always-risky path and anything the agent marks risky is always shown to you.
   - **Routine** changes need one confirm per function.
   - **Risky** changes (auth, data, payments, concurrency, public APIs) are reviewed hunk by hunk, inline in the editor, with the agent's reasoning next to each one.
5. **Checks run after each step.** Type checks and diagnostics run automatically, so problems surface at the step that caused them, not at the end.
6. **See the whole change as a flow.** Instead of a long diff, the Flow view shows the functions that changed and how they call each other.

<p align="center">
  <img src="docs/images/plan.png" alt="A plan with five steps, each tagged routine or risky, with a reason for every step" width="900">
</p>

## Features

**Review that fits the change**
- Risk-tiered review: mechanical, routine and risky, decided by the agent from a written set of guidelines.
- Inline hunk cards in the editor. Accept, reject, ask a question, or mark a hunk as more risky than the agent thought.
- Reject a change and veeria shows every later change that depends on it, so nothing is left half applied.
- Review everything a task changed in one view, comment on any line, and send all the comments to the agent together.
- Set how much to trust the agent, folder by folder: Careful, Balanced or Autopilot. Risky changes always wait for you, and so does a change that fails the syntax or type check. Your own check command runs after a change is applied; if it fails, the fix becomes the next step.
- A full history with checkpoints. Rewind a project to any step and preview it first.
- Commit, and open a pull request that describes the change, from source control.

**Understand what you ship**
- **Flow view**: a call graph of the changed functions, built from a real parse of your code.
- **Walkthroughs**: a guided tour of a change or a part of the codebase.
- **Learn**: knows which functions you have read or committed yourself, and notices when one changes after that. "Catch me up" walks you through the rest one function at a time: what it does, what changed and what to watch for, with the code beside it.
- **Code map**: how the files connect, coloured by how well you know each one.
- **Comprehension questions** after a change. Optional by default, or required per project.

<p align="center">
  <img src="docs/images/learn.png" alt="Learn explains a function that landed without being opened, next to the code" width="900">
</p>

**Coach mode**

When you want to learn by writing a piece yourself, switch to Coach. The agent plans the work and you take it one step at a time: you type the code, veeria checks your attempt, and you can ask for a hint whenever you are stuck.

<p align="center">
  <img src="docs/images/coach.png" alt="Coach mode: you type the line, veeria checks it and offers a hint" width="900">
</p>

**A real IDE around it**
- Monaco editor with tabs, split view, find and replace, and a command palette.
- Language smarts for TypeScript, JavaScript and Python: diagnostics, completion, hover, go to definition, references, rename and an outline.
- Integrated terminal, project search, file explorer and source control.
- The agent can run commands too, but each one shows up as an approval card first. Nothing runs until you say yes.
- You see how long the agent has been working, can stop it at any time, and can queue the next message while it works.
- veeria tells you when a new version is out and installs it after a click. On Linux that works in the AppImage; package installs open the download page.

**Free models, your keys, your data**
- Runs on OpenCode's free models out of the box, no account needed. Add an OpenRouter key or your own provider keys whenever you like, and pick the provider and model from the composer.
- Already pay for ChatGPT, Claude or Google AI? Use that plan. veeria drives your own installed Codex, Claude Code, Gemini CLI or Antigravity CLI with its own login, and their models show up in the model picker. Reviews work the same way. See [docs/agent-clis.md](docs/agent-clis.md).
- Keys live in your system keychain, never in a file in your project.
- Everything veeria knows (threads, plans, reviews, checkpoints, settings) is stored in a local database on your machine. The model provider is only used for inference and keeps nothing.

<p align="center">
  <img src="docs/images/flow.png" alt="Flow view in the dark theme: changed functions and how they call each other" width="900">
</p>

## Design

veeria has a calm, paper-like light theme and a neutral dark theme. A small pixel cat in round glasses sits in the corner and tells you, in one short line, whose turn it is. That is the only pixel art in the app; everything else stays out of your way.

## Status

veeria is in early development. The core loop works end to end: agent mode, plan, step by step changes, tiered review, checks, Flow view, Coach mode, history and rewind. JavaScript, TypeScript and Python get first-class support. Go, Rust and Java get the parser-backed Flow view, code map and per-function review, without language server features yet; other languages open and edit fine with basic support. Early builds are out for macOS (signed and notarized), Windows and Linux. See [Download](#download).

## Run it from source

You need Rust (stable), Node.js 22+, pnpm 10 and, on macOS, the Xcode Command Line Tools.

```sh
git clone https://github.com/Pranshu640/Veeria.git veeria
cd veeria
pnpm install
node scripts/fetch-opencode.mjs --skip-deps   # fetches the pinned OpenCode engine
pnpm --filter @veeria/desktop tauri dev       # builds and opens the app
```

The first build compiles the Rust side and takes a few minutes. Full setup, Linux notes and troubleshooting are in [docs/dev-setup.md](docs/dev-setup.md).

To try the interface without the Rust side, run `pnpm dev` and open the printed address in a browser. It runs a scripted demo engine.

## How it is built

- **Desktop shell**: Tauri 2, so the app is small and native.
- **Core**: a Rust engine that owns the plan, the review gate, checkpoints, the local SQLite store and the code graph (tree-sitter).
- **Interface**: React and Monaco.
- **Inference**: [OpenCode](https://github.com/anomalyco/opencode), run as a sandboxed sidecar. veeria drives it and stores nothing in it.
- **Your own plans**: Codex (`codex app-server`), Claude Code (`claude -p`, stream JSON) and Gemini CLI or Antigravity (Agent Client Protocol) run as providers next to OpenCode. They get veeria's tools over a local MCP server.

```
apps/desktop          the desktop app (interface in src/, Tauri shell in src-tauri/)
crates/               the Rust core: protocol, engine, Tauri plugin
packages/contracts    TypeScript types generated from the Rust protocol
```

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you start. In short: one branch and one pull request per change, one commit per task, and `pnpm check` before you open the PR.

## Thanks

veeria runs on [OpenCode](https://github.com/anomalyco/opencode) for inference and uses [Monaco](https://github.com/microsoft/monaco-editor) for editing. Both are MIT licensed.
