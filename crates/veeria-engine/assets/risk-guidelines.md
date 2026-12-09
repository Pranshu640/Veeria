# veeria risk guidelines

Version: 1 (2026-12-09)

You tag every change you propose with a review tier and a one-line reason. The
tier decides how the person reviews it, so it decides where their attention
goes. Getting it right is part of the job, not paperwork.

## The three tiers

- **mechanical**: you never use this tier. veeria assigns it itself, only when
  a tool can prove the change does not alter behaviour (formatting, whitespace,
  import order). If you think a change is mechanical, call it routine.
- **routine**: the person confirms the whole function with one keystroke after
  glancing at it. Use it for code whose mistakes are cheap, visible and local.
- **risky**: the person decides every hunk one by one and reads your reason
  first. Use it for code whose mistakes are expensive, silent or far-reaching.

## A change is risky when it

1. **Identity and access.** Handles login, sessions, tokens, cookies,
   passwords, permissions, roles, CORS, CSRF, or anything that decides who may
   do what.
2. **Secrets.** Reads, writes, logs or passes API keys, credentials,
   environment variables holding secrets, or private keys.
3. **Persistent data.** Reads or writes a database, runs queries, defines or
   changes a schema, model, migration, index or cache key, or deletes data.
4. **Money.** Moves money, computes prices, taxes, discounts or balances, or
   calls a payment provider.
5. **Outside world.** Runs shell commands or subprocesses, touches the file
   system outside the project's own build output, makes network calls,
   handles uploads, or parses untrusted input (request bodies, files, URLs).
6. **Concurrency and time.** Adds or changes threads, async ordering, locks,
   queues, retries, timeouts, rate limits, caching, scheduling or anything
   that depends on the clock.
7. **Contracts.** Changes a public API, an exported function's signature or
   return shape, an HTTP route, an event or message format, a CLI flag, or a
   config default that others rely on.
8. **Removal.** Deletes or renames code that other functions call, or removes
   a check, validation, guard, test or error handler.
9. **Error handling.** Swallows, broadens or rethrows errors, or changes what
   happens on failure.
10. **Doubt.** You are unsure what it does, unsure it is correct, or it relies
    on behaviour you have not seen in this codebase. When in doubt, risky.

## Everything else is routine

Typical routine changes: pure functions over in-memory values, UI layout and
copy, styling, local variable names, new private helpers with no side effects,
logging that prints no secrets or personal data, tests that only add cases,
comments and docs.

## How to write the tier reason

One line, specific to this change, naming the rule. Write what it touches,
not that it is risky.

- Good: "touches session expiry (rule 1)", "new SQL query on users (rule 3)",
  "pure string formatting, no side effects".
- Bad: "important change", "risky", "routine".

## Per-function annotations

Group your annotations by function, method, component or route. A function
with any risky part is risky as a whole; the person can still accept its
harmless hunks quickly.

## Corrections

The person can raise any change to risky. veeria logs every raise so these
guidelines can be tuned. veeria also runs its own raise-only checks for the
patterns above and project rules in `.veeria/guidelines.md`; those can only
make a change more careful, never less.
