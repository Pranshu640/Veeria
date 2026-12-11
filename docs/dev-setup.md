# Developer setup

How to build and run veeria from a fresh clone. macOS first; Linux notes at
the end.

## Prerequisites (macOS)

| Tool | Version | Install |
|---|---|---|
| Xcode Command Line Tools | current | `xcode-select --install` |
| Rust | 1.88 or newer (stable) | `curl https://sh.rustup.rs -sSf \| sh` |
| Node.js | 22 or newer | `brew install node`, or nvm |
| pnpm | 10 | `corepack enable && corepack prepare pnpm@10 --activate` |
| Python 3 | any recent | ships with macOS; used by the undefined-name check |
| ty (optional) | latest | `uv tool install ty` or `pip install ty`: Python hover, go to definition and diagnostics |

You do not need to install OpenCode. The next step fetches the exact version
veeria pins.

## First run

```sh
git clone https://github.com/Pranshu640/Veeria.git veeria
cd veeria
pnpm install
node scripts/fetch-opencode.mjs --skip-deps   # pinned OpenCode for this Mac, sha512-checked
node scripts/fetch-typescript.mjs             # pinned TypeScript 7 for JS/TS hover, go to definition and diagnostics
pnpm --filter @veeria/desktop tauri dev       # opens the app
```

The first `tauri dev` compiles the Rust side, which takes a few minutes.
Later runs are incremental.

Dev builds find the fetched binary in `apps/desktop/src-tauri/binaries/`.
To use another OpenCode instead, set `VEERIA_OPENCODE_BIN=/path/to/opencode`.
veeria warns in the Output panel if it isn't version 1.19.6.

The first project you open in a dev build waits a few seconds while OpenCode
installs its plugin package. Packaged builds ship it.

## Free models and keys

OpenCode's free models work without an account. When their shared limit runs
out, veeria falls back to OpenRouter free models, which need an OpenRouter
key. Add it in Settings → Models. veeria stores keys in the macOS Keychain
(entry "veeria") and never in a file in the repo.

## Checks before a PR

```sh
pnpm check            # what CI runs: tickets, fmt, clippy, tests, typecheck, build, smoke tests
pnpm check --quick    # skips the slow steps
```

Engine only: `cargo test --workspace` and
`cargo clippy --workspace --all-targets -- -D warnings`. The Tauri plugin is
its own workspace: run the same commands in `crates/tauri-plugin-veeria`.

## A packaged app

```sh
pnpm --filter @veeria/desktop bundle
```

This fetches OpenCode and its plugin package, then runs `tauri build` with
`src-tauri/tauri.bundle.conf.json`. The app lands in
`apps/desktop/src-tauri/target/release/bundle/`.

To share a build with testers, make a signed and notarized DMG instead with
`pnpm release:mac`. See [release-mac.md](release-mac.md).

## Where veeria keeps things

- App data: `~/Library/Application Support/dev.veeria.desktop/engine/`.
  `veeria.db` holds threads, plans, reviews, checkpoints and settings.
  `runtime/` holds OpenCode's throwaway run folders, wiped on quit.
- Keys: the macOS Keychain, entry "veeria".
- Your project gets git refs under `refs/veeria/checkpoints/` and nothing else.

To reset veeria, quit it and delete the `engine/` folder. Your projects are
not touched.

## Common errors

| What you see | What to do |
|---|---|
| "OpenCode was not found" | Run `node scripts/fetch-opencode.mjs --skip-deps`, or set `VEERIA_OPENCODE_BIN`. |
| "OpenCode at … does not run" | The binary is damaged or for another CPU. Delete `apps/desktop/src-tauri/binaries/` and fetch again. |
| "did not install @opencode-ai/plugin within 2 minutes" | The npm registry is unreachable. Check the network or proxy, or use a packaged build. |
| An OpenCode database error (`opencode.db`, "database is locked") | Fixed by VEE-016: each run now gets its own folder under `engine/runtime/`. If it comes back, quit veeria, delete `engine/runtime/`, and send the Output panel log. |
| The model stops answering | The free tier is capped. veeria switches models after 90 s. Add an OpenRouter key for more free models. |
| `xcrun: error: invalid active developer path` | Install the Command Line Tools: `xcode-select --install`. |

## Linux

You also need the WebKit and GTK development packages:
`sudo apt install libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev patchelf`.
Without a Secret Service (a headless box), keys fall back to
`engine/keys.json`, readable by you only.
