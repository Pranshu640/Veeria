# Contributing to veeria

Thanks for helping. This guide covers setup, how changes flow from a branch to
`main`, the checks every pull request must pass, and the code style we follow.

## Setup

Full instructions, including Linux packages, are in
[docs/dev-setup.md](docs/dev-setup.md). In short:

```sh
git clone https://github.com/Pranshu640/Veeria.git veeria
cd veeria
pnpm install
node scripts/fetch-opencode.mjs --skip-deps   # pinned OpenCode sidecar
node scripts/fetch-typescript.mjs             # pinned TypeScript for the language server
pnpm --filter @veeria/desktop dev             # UI in a browser, on the demo engine
pnpm --filter @veeria/desktop tauri dev       # the desktop app
```

You need Rust (stable), Node 22+, pnpm 10 and, for the desktop shell, the Tauri
system libraries.

## Finding something to work on

- Bugs and feature requests live in [GitHub issues](https://github.com/Pranshu640/Veeria/issues).
- For anything larger than a small fix, open or comment on an issue first so the
  approach can be agreed before you write code.

## Branches

Cut a branch from the latest `main`. One branch per change:

```sh
git checkout main && git pull --ff-only
git checkout -b fix/terminal-scrollback
```

Use a short prefix (`fix/`, `feat/`, `docs/`, `chore/`) and a slug.

## Commits

Small, focused commits are preferred over one large one. Each commit should
build and explain itself:

```
Limit terminal scrollback to 10k lines

Large outputs made the panel sluggish. Older lines are dropped from the
buffer but stay in the log file.
```

- Imperative mood, 72 characters or fewer in the subject.
- Reference the issue in the body or PR (`Fixes #123`), not in every subject.
- Do not commit binaries, build output, keys or `.env` files.

## Keeping your branch current

Merge `main` into your branch rather than rebasing, so pushed commits keep their
hashes and no force-push is needed:

```sh
git fetch origin && git merge origin/main
```

Never force-push a shared branch or rewrite history that is already on GitHub.

## Pull requests

1. Run the checks below and make sure they pass.
2. Push your branch and open a PR against `main` using the template in
   `.github/pull_request_template.md`: what changed and why, how you tested it,
   and any follow-ups.
3. Keep one logical change per PR. Split unrelated fixes into separate PRs.
4. CI runs `pnpm check` on Ubuntu and macOS. Keep it green and answer review
   comments on the branch.
5. PRs are merged with a merge commit (no squash, no rebase-merge), so the
   individual commits stay in history. `git log --first-parent main` reads as a
   list of merged PRs.

## Checks

```sh
pnpm check            # everything CI runs: fmt, UI build, clippy, tests, typecheck, smoke tests
pnpm check --quick    # skips clippy, cargo test and the browser smoke tests
pnpm check --only=ui  # only steps whose name matches
```

Engine only:

```sh
VEERIA_KEYSTORE=memory cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings
```

The Tauri plugin (`crates/tauri-plugin-veeria`) and the desktop shell
(`apps/desktop/src-tauri`) are separate Cargo workspaces; run the same commands
inside them when you change them. The browser smoke tests need Chrome
(`CHROME=/path/to/chrome`).

## Code style

**Rust**
- `cargo fmt` and `clippy -D warnings` must pass.
- No new `lock().unwrap()`; recover from poisoned locks the way existing code does.
- Wire types live in `crates/veeria-protocol`. After changing them, run
  `cargo test -p veeria-protocol` to regenerate `packages/contracts`.

**TypeScript / React**
- Strict TypeScript; `pnpm typecheck` must pass.
- Import engine types from `@veeria/contracts`, never redefine them.
- Keep the demo engine (`apps/desktop/src/demo`) in step with real engine
  events, so the browser build and smoke tests keep working.
- A new UI flow gets a smoke script in `apps/desktop/e2e` and an entry in
  `scripts/check.mjs`.
- Show keyboard shortcuts through the shortcut registry (`useShortcut`), not
  hard-coded strings.

**Design and copy**
- Neutral grey dark theme, one accent colour, 4px spacing grid, font weights 400 and 500.
- Sentence case, short and plain. No emoji or exclamation marks in the UI.

**Product rules the code must keep**
- The agent never writes files directly. Every change goes through
  `veeria_propose` and the Change Gate.
- Checks may raise a hunk's risk tier, never lower it.
- veeria owns all of its storage in `veeria.db`; model providers are used for inference only.

## Undoing changes

- Undo one commit: `git revert <commit>`.
- Undo a merged PR: `git revert -m 1 <merge commit>`.
- Find a regression: `git bisect` across `--first-parent` merges first, then inside the branch.
