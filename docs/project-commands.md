# Project commands

Type `/` at the start of a message to see veeria's commands and the project's own.
A project command is a Markdown prompt file:

```
.veeria/commands/review-route.md     ->  /review-route
.veeria/commands/team/audit.md       ->  /team:audit
```

veeria also reads `.claude/commands/` and `.opencode/commands/`, so commands a team
already keeps for other tools work too. When two folders have the same name,
`.veeria/commands/` wins. A built-in command (`/new`, `/walk` ...) wins over a file
with the same name.

```md
---
description: Review a route for missing session checks
---
Review the $1 route in src/routes for missing session checks. Focus on $2.
```

- `description` is the line shown in the list. Without it, the first line of the prompt is shown.
- `$ARGUMENTS` is everything typed after the command name.
- `$1`, `$2` ... are its words. Quotes group words. The highest number used takes the rest.
- A prompt without placeholders gets the typed text after a blank line.

Picking a command puts `/name ` in the composer. Sending expands it, and the
message in the thread shows the full prompt that was sent. veeria never runs
shell blocks (`` !`cmd` ``) from prompt files: they are sent as plain text. Every
change the agent makes still goes through review.
