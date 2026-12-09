# veeria

A desktop IDE for developers who build with AI agents. Tauri 2 shell, Monaco editor, OpenCode engine.

- apps/desktop: the desktop app (web UI in src/, Rust shell in src-tauri/)
- crates: Rust core (protocol, engine, Tauri plugin)
- packages/contracts: TypeScript types generated from the Rust protocol

## Tickets and workflow

All work is tracked as tickets in [docs/tickets](docs/tickets/README.md). Read [CONTRIBUTING.md](CONTRIBUTING.md) before starting: a branch per ticket, a commit per task, a merge commit per ticket.

```sh
pnpm tickets list todo      # what is open
pnpm tickets log VEE-015    # commits for a ticket
pnpm tickets index          # regenerate the index
```
