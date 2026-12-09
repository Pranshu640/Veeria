import { tool } from "@opencode-ai/plugin"

// veeria bridge: forwards this tool call to the veeria core and waits for the
// person's decision (long-poll, so a slow review never times out the call).
async function veeria(name: string, args: unknown, ctx: { sessionID: string; abort: AbortSignal }): Promise<string> {
  const base = process.env.VEERIA_BRIDGE_URL
  const headers = { "content-type": "application/json", "x-veeria-token": process.env.VEERIA_BRIDGE_TOKEN ?? "" }
  if (!base) return "veeria is not running, so this tool is unavailable. Tell the person."
  const start = await fetch(`${base}/call`, { method: "POST", headers, body: JSON.stringify({ tool: name, sessionID: ctx.sessionID, args }) })
  if (!start.ok) return `veeria refused the call: ${await start.text()}`
  const { id } = (await start.json()) as { id: string }
  const onAbort = () => { fetch(`${base}/cancel/${id}`, { method: "POST", headers }).catch(() => {}) }
  ctx.abort.addEventListener("abort", onAbort)
  try {
    while (!ctx.abort.aborted) {
      try {
        const r = await fetch(`${base}/wait/${id}`, { headers })
        const body = (await r.json()) as { done: boolean; output?: string }
        if (body.done) return body.output ?? ""
      } catch {
        await new Promise((res) => setTimeout(res, 1000))
      }
    }
    return "Cancelled by the person."
  } finally {
    ctx.abort.removeEventListener("abort", onAbort)
  }
}

export default tool({
  description:
    "Ask the person up to three clarifying questions in one card, each with suggested answers they can click. " +
    "Only use it when the request is genuinely ambiguous. Blocks until they answer.",
  args: {
    questions: tool.schema
      .array(
        tool.schema.object({
          question: tool.schema.string(),
          suggestions: tool.schema.array(tool.schema.string()).describe("Two to four likely answers"),
        }),
      )
      .max(3),
  },
  async execute(args, ctx) {
    return veeria("veeria_clarify", args, ctx)
  },
})
