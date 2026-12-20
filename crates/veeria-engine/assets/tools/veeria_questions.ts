import { tool } from "@opencode-ai/plugin"

// veeria bridge: forwards this tool call to the veeria core and waits for the
// person's decision (long-poll, so a slow review never times out the call).
async function veeria(name: string, args: unknown, ctx: { sessionID: string; abort: AbortSignal }): Promise<string> {
  const base = process.env.VEERIA_BRIDGE_URL
  const headers = { "content-type": "application/json", "x-veeria-token": process.env.VEERIA_BRIDGE_TOKEN ?? "" }
  if (!base) return "veeria is not running, so this tool is unavailable. Tell the person."
  const cancelled = "Cancelled by the person."
  let id: string
  try {
    const start = await fetch(`${base}/call`, { method: "POST", headers, body: JSON.stringify({ tool: name, sessionID: ctx.sessionID, args }), signal: ctx.abort })
    if (!start.ok) return `veeria refused the call: ${await start.text()}`
    id = ((await start.json()) as { id: string }).id
  } catch (e) {
    if (ctx.abort.aborted) return cancelled
    throw e
  }
  const onAbort = () => { fetch(`${base}/cancel/${id}`, { method: "POST", headers }).catch(() => {}) }
  ctx.abort.addEventListener("abort", onAbort)
  try {
    while (!ctx.abort.aborted) {
      try {
        // The signal ends the long-poll as soon as the call is cancelled.
        const r = await fetch(`${base}/wait/${id}`, { headers, signal: ctx.abort })
        // veeria restarted or dropped the call: no answer will come.
        if (r.status === 404 || r.status === 401) return "veeria lost track of this call (it may have restarted). Call the tool again."
        const body = (await r.json()) as { done: boolean; output?: string }
        if (body.done) return body.output ?? ""
      } catch {
        if (ctx.abort.aborted) break
        await new Promise((res) => setTimeout(res, 1000))
      }
    }
    return cancelled
  } finally {
    ctx.abort.removeEventListener("abort", onAbort)
  }
}

export default tool({
  description:
    "After the last step of a plan, ask one to three short comprehension questions about what changed, so the person can check they " +
    "understand it (e.g. 'What happens if the session expires?'). Returns immediately; veeria grades the answers.",
  args: {
    questions: tool.schema
      .array(
        tool.schema.object({
          question: tool.schema.string(),
          expected: tool.schema.string().describe("What a good answer mentions (for grading, not shown up front)"),
          choices: tool.schema.array(tool.schema.string()).optional().describe("Optional multiple-choice options"),
          file: tool.schema.string().optional(),
          startLine: tool.schema.number().optional(),
          endLine: tool.schema.number().optional(),
        }),
      )
      .min(1)
      .max(3),
  },
  async execute(args, ctx) {
    return veeria("veeria_questions", args, ctx)
  },
})
