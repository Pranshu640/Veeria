# Using your ChatGPT, Claude or Google plan

veeria can run a chat on an agent CLI you already have and are signed in to, so
your own subscription pays for it. Pick its model in the model picker like any
other.

| In the picker | What it runs | Plan it uses | Sign in with |
| --- | --- | --- | --- |
| Codex | `codex app-server` | ChatGPT (or an OpenAI API key) | `codex login` |
| Claude Code | `claude -p --output-format stream-json` | Claude (or an Anthropic API key) | `claude auth login` |
| Gemini CLI | `gemini --acp` | Google account (or a Gemini API key) | run `gemini` and choose Log in with Google |
| Antigravity | `agy acp` | Google account | `agy acp --login` |

## How it works

- veeria never reads, copies or stores these logins. It starts the CLI you
  installed and the CLI signs in the way it always does.
- The CLI keeps its own read and search tools. Its editing tools, and commands
  that change anything, are turned off or refused:
  - Codex runs with a read-only sandbox, and veeria declines every request to
    edit or to run outside it.
  - Claude Code gets only Read, Grep and Glob.
  - Gemini CLI and Antigravity get no file system or terminal from veeria, and
    veeria refuses their requests to edit or run.
- Every CLI gets veeria's tools (plan, propose, clarify, questions, run) from a
  local MCP server inside veeria. So the CLI still plans first, proposes one
  file at a time, and waits for your review, exactly like the built-in agent.
- veeria keeps the chat in its own database. When you switch a chat between
  OpenCode and a CLI, or between CLIs, the new one gets the chat so far.

## What is different from OpenCode models

- No automatic fallback: when your plan hits its limit, veeria says so and
  you choose another model. It never moves your chat to a free model on its own.
- Attached images reach every CLI (Codex as image inputs, Claude Code as
  image blocks, Gemini CLI and Antigravity when the agent says it takes
  images). PDFs reach Claude Code, and ACP agents that take embedded files.
  Codex gets no PDFs: veeria tells the agent which files it could not send.
- Explanations and grading follow the service that writes code (the
  "Explains and grades" model is "Same service as Writes code" by default).
  On a plan they run on that CLI; if it can't answer, veeria tries your other
  signed-in CLIs, then OpenCode's free models. Pick a model in the picker to
  pin one instead.
- Claude Code has no model list, so veeria offers its aliases: opus, sonnet
  and haiku, which always point at the latest model of each family.

## Terms

Each CLI is the vendor's own app, run unmodified with your own login, the way
editors such as Zed run them. Your plan's usage limits apply. Check your plan's
terms if you are unsure. In particular, Anthropic does not allow other apps to
reuse a Claude login directly, which is why veeria only starts the official
Claude Code and never touches its credentials. Google allows Antigravity's ACP
mode in editors for personal use.

## Troubleshooting

- The picker's "Your subscriptions" box shows each CLI that is not ready and
  the command that fixes it. Run it in a terminal, then press Check again.
- veeria looks for the CLIs on your PATH, your login shell's PATH and the usual
  install folders (Homebrew, npm, nvm, Volta, bun, ~/.local/bin). If yours is
  elsewhere, point veeria at it with `VEERIA_CODEX_BIN`, `VEERIA_CLAUDE_BIN`,
  `VEERIA_GEMINI_BIN` or `VEERIA_AGY_BIN`.
- `cargo run -p veeria-engine --example agents` prints what veeria sees.
- To try the whole loop live: `cargo run -p veeria-engine --example e2e -- codex/<model>`
  (or `claude-code/sonnet`).
