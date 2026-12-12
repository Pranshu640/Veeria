<p align="center">
  <img src="apps/desktop/src-tauri/icons/128x128.png" width="72" alt="veeria">
</p>

<h1 align="center">veeria</h1>

<p align="center"><b>A second pair of eyes for your code.</b><br>
A desktop IDE for building with AI agents that keeps you knowing every change, without slowing you down.</p>

<p align="center">
  <img src="docs/images/review.png" alt="veeria reviewing a risky change hunk by hunk, inside the editor" width="900">
</p>

## Why veeria

AI agents write code fast. The catch is that you stop knowing your own codebase: changes land across ten files, you skim a diff, click accept, and a week later nothing feels familiar.

veeria finds the balance between shipping code blind and reading every line yourself. The agent still does the work. veeria decides how closely you need to look at each change, shows it to you where it lives in the code, and checks that you followed along before it moves on.

It is built for professional developers who use agents every day and want to stay the owner of what ships.

## How it works

1. **You ask for a change.** Describe it in the chat panel, like you would with any agent.
2. **The agent plans first.** You get a short plan: which files, in what order, and why each step is needed. Each step is tagged by risk. You can edit or approve the plan before a line is written.
3. **One file at a time.** The agent works through the plan step by step, never touching more than one file per step, so every change stays small enough to understand.
4. **Review matches the risk.**
   - **Mechanical** changes (formatting only, in JavaScript, TypeScript and Python) apply on their own when the parser proves the code is identical. Anything else, any always-risky path and anything the agent marks risky is always shown to you.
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
- A full history with checkpoints. Rewind a project to any step and preview it first.

**Understand what you ship**
- **Flow view**: a call graph of the changed functions, built from a real parse of your code.
- **Walkthroughs**: a guided tour of a change or a part of the codebase.
- **Learn**: see which parts of the codebase you wrote, reviewed or have never looked at, and a module map of how they connect.
- **Comprehension questions** after a change. Optional by default, or required per project.

**Coach mode**

When you want to write a piece yourself, switch to Coach. The agent plans and hints, you type the code, and veeria checks it line by line.

<p align="center">
  <img src="docs/images/coach.png" alt="Coach mode: you type the line, veeria checks it and offers a hint" width="900">
</p>

**A real IDE around it**
- Monaco editor with tabs, split view, find and replace, and a command palette.
- Language smarts: TypeScript and JavaScript diagnostics, and Python diagnostics, hover and go to definition. Completion, rename, references and outline are on the way.
- Integrated terminal, project search, file explorer and source control.
- The agent can run commands too, but each one shows up as an approval card first. Nothing runs until you say yes.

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

veeria is in early development. The core loop works end to end: plan, step by step changes, tiered review, checks, Flow view, Coach mode, history and rewind. JavaScript, TypeScript and Python get first-class support; other languages open and edit fine with basic support. macOS is the main target, with Linux working for development. There is no packaged release yet.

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
