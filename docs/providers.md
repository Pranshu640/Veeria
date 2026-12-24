# Free, Premium and Sub

The model picker has three modes. Each one shows only its own providers and
models, and the first-run setup asks which one you want.

| Mode | What powers veeria | Needs |
| --- | --- | --- |
| Free | A pool of free compute: OpenCode's free models, then the free models of every provider you connected (OpenRouter's free models, Groq's free tier, Free.ai). Google keys are billed by their project, which veeria can't see, so Google stays in Premium | Nothing for OpenCode; a free key for the others |
| Premium | Your own API keys | A key for OpenRouter, OpenAI, Anthropic, Google Gemini, Groq or GMI Cloud (DeepSeek, Mistral and xAI go through OpenCode) |
| Sub | Your coding plan through its own CLI | Codex, Claude Code, Gemini CLI or Antigravity, signed in (see [agent-clis.md](agent-clis.md)) |

## Native connections

veeria calls these providers itself. OpenCode never sees their keys:

| Provider | API | Base URL |
| --- | --- | --- |
| OpenRouter | OpenAI chat completions | `https://openrouter.ai/api/v1` |
| OpenAI | OpenAI chat completions | `https://api.openai.com/v1` |
| Anthropic | Messages | `https://api.anthropic.com/v1` |
| Google Gemini | OpenAI compatibility | `https://generativelanguage.googleapis.com/v1beta/openai` |
| Groq | OpenAI chat completions | `https://api.groq.com/openai/v1` |
| GMI Cloud | OpenAI chat completions | `https://api.gmi-serving.com/v1` |
| Free.ai | OpenAI chat format at `/v1/chat/` | `https://api.free.ai/v1` |

- Keys live in the OS keychain (or `keys.json` where there is none), never in
  veeria.db or the project.
- Models come from each provider's own `/models` with your key, refreshed every
  10 minutes. veeria hides embedding, speech and image models, and on
  OpenRouter the models that can't call tools.
- The agent loop (`crates/veeria-engine/src/agents/native.rs`) streams the
  reply, gives the model read-only `read`, `list` and `grep` tools scoped to the
  project, and sends veeria's own tools (plan, propose, run, questions) to the
  bridge, so every change still goes through review.
- A busy or failing server, a dropped connection or a short rate limit is tried
  again after a moment (up to three times, or as long as the provider asks, at most
  30 seconds). A bad key, missing credit or a daily limit comes back at once.
- Tool calls with small slips are understood: other tools' argument names, raw line
  breaks in JSON, a list sent as text. A call that was cut off is never guessed.
  Edits that differ from the file only in white space or line endings are placed
  if there is one such place; otherwise the agent gets the closest text.
- A reply that hits the output limit is continued and an empty one is asked for again, up
  to three times in a row. A model that stops with steps of the plan left is told once
  which step is next, unless something is waiting for you or it asked you a question.
- A model that makes the same call five times in a row is told, then stopped.
- For a question that takes reading many files, the agent can send helpers with the
  `explore` tool. A helper runs on the same model and key in a history of its own, can
  only read (`read`, `list`, `grep`, `veeria_map`), and hands back a short answer. Up to
  three run at once. They are API calls inside veeria, not extra processes.
- On a free model, a rate limit moves the thread to the next model of the free
  pool, with its history handed over. A paid model never switches on its own.

## Turning it off

`VEERIA_PROVIDERS_VIA_OPENCODE=1` sends these providers through OpenCode again,
as before. `VEERIA_API_BASE_<ID>` (for example `VEERIA_API_BASE_GMI`) points a
provider at another URL, such as a proxy.
