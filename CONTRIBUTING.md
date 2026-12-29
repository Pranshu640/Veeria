# Contributing to veeria

Thanks for helping. This guide covers the rules every pull request must meet,
setup, how changes flow from a branch to `main`, and the code style we follow.

## The rules

A pull request that breaks one of these is not merged.

1. **Be assigned first.** Every pull request solves one open issue that is
   assigned to you.
2. **Do one thing.** Change what the issue asks for and nothing else.
3. **Keep it small.** At most 400 changed lines in 15 files, not counting tests.
4. **Fill in the whole form.** Say what changed, how you tested it and how a
   reviewer can check it in about two minutes.
5. **Show proof.** A screenshot or recording for anything people can see, and a
   test for any change to code. If either makes no sense, the form asks you why.
6. **Understand your change.** AI tools are welcome. You must still have read
   every line, tested it yourself and be able to explain it in review.
7. **Run the checks yourself.** Do it before you ask for a review. Never skip,
   weaken or delete a test to make it pass.

The **PR rules** check reads your pull request and says what to fix. Once it is
green, a maintainer reviews your change and starts the full checks.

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
- Found something that has no issue? Open one and wait for a maintainer's answer
  before you write code.

### Claiming an issue

1. Comment on the issue with **how you would fix it** and **how you would test
   it**, in your own words. A comment that only asks to be assigned is not a
   claim. For an issue labelled `Hard`, also say which files you would change.
2. Wait until a maintainer assigns it to you. The best plan gets the issue, not
   the first comment. Pull requests for an issue assigned to someone else are
   closed.
3. Hold one issue at a time. You can claim the next one once your pull request
   is ready for review.
4. Open a draft pull request within 7 days. After 7 days with no draft and no
   update on the issue, it goes back to everyone.

If you can't finish, say so on the issue. That's fine, and it frees it for
someone else.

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

1. Run the checks for the parts you changed and make sure they pass.
2. Push your branch and open a pull request against `main`. Open it as a draft
   while you are still working.
3. Fill in every section of the form. Write `Fixes #` and the issue number under
   **Issue**, so the issue closes when the change is merged.
4. Mark it ready for review only when PR rules is green, the checks pass on your
   machine and your branch has no conflicts with `main`.
5. Answer every review comment, with a commit or a reason. After 7 days without
   an answer the pull request is closed, and you can reopen it when you're back.
6. Keep at most 2 pull requests open at once.

Pull requests are merged with a merge commit (no squash, no rebase-merge), so
the individual commits stay in history. `git log --first-parent main` reads as a
list of merged pull requests.

### When the full checks run

The build and tests on Linux, macOS and Windows don't start by themselves. After
reading your change, a maintainer adds the `run-checks` label, and GitHub runs
what your change can affect. Until **Full checks / passed** is green on your
latest commit, the pull request can't be merged.

New commits need a new run, which a maintainer starts by taking the label off
and adding it again. So collect your fixes and push them together.

### What needs a maintainer's OK first

Ask in the issue before you change any of these:

- anything in `.github/` or `scripts/`, or this guide
- dependencies: `package.json`, `Cargo.toml` and the lock files
- Tauri config and permissions, packaging and licence files
- more than 400 changed lines or 15 files

If the answer is yes, a maintainer adds the `maintainer-ok` label to your pull
request, and the PR rules check lets it through.

### What is closed without a review

- No assigned issue, or an issue assigned to someone else.
- Changes nobody asked for, such as reformatting, renaming or rewording.
- Code or answers its author can't explain.
- The same change opened again after it was declined.

## Checks

The full checks run `pnpm check` on Ubuntu and macOS, and the build, clippy and
engine tests on Windows. Before you ask for a review, run at least the row for what you
changed:

| You changed | Run |
| --- | --- |
| The interface (`apps/desktop/src`) | `pnpm check --only=ui` (no Rust needed) |
| The engine (`crates/`) or desktop shell | `pnpm check` |
| The website (`apps/web`) | `pnpm --filter @veeria/web check` |
| Only documents | Nothing. Read your change once on GitHub. |

`pnpm check` doesn't run on Windows yet. There, use `pnpm build`,
`pnpm typecheck` and the engine commands below, and say so in the form.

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
- A new UI flow gets a smoke script in `apps/desktop/e2e`. `pnpm check` runs
  every script in that folder.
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
