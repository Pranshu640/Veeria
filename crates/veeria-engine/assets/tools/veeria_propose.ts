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
    "Propose the edits for ONE plan step (one file). This is the only way to change files. Give either 'content' (the whole new file) " +
    "or 'edits' (exact search/replace pairs), plus one entry in 'changes' per function/method/component you touch, each with a review tier " +
    "and a one-line tier reason that follows the veeria risk guidelines. Blocks until the person has reviewed the step; returns what they " +
    "accepted, rejected (with reasons) or rewrote, and check results. Or it returns at once and asks you to draft the " +
    "next step while they review; do that right away.",
  args: {
    stepId: tool.schema.string().describe("The stepId from the approved plan"),
    file: tool.schema.string().describe("The step's file (must match the plan)"),
    content: tool.schema.string().optional().describe("Whole new file content. Use for new files or large rewrites"),
    edits: tool.schema
      .array(
        tool.schema.object({
          oldString: tool.schema.string().describe("Exact text currently in the file (copy it exactly, with enough lines to be unique)"),
          newString: tool.schema.string().describe("Replacement text"),
          replaceAll: tool.schema.boolean().optional(),
        }),
      )
      .optional()
      .describe("Search/replace edits on the current file"),
    changes: tool.schema
      .array(
        tool.schema.object({
          symbol: tool.schema.string().describe("Function, method (Class.method), component or route this change is in; '(top level)' for imports"),
          title: tool.schema.string().describe("Short title, sentence case"),
          reason: tool.schema.string().describe("Why, in plain words, one or two sentences"),
          tier: tool.schema.enum(["routine", "risky"]),
          tierReason: tool.schema.string().describe("One line naming the guideline, e.g. 'new SQL query on users (rule 3)'"),
          concepts: tool.schema.array(tool.schema.string()).optional().describe("Concepts a reader should know, e.g. 'JWT expiry'"),
          tags: tool.schema.array(tool.schema.string()).optional().describe("Short tags like 'SQL', 'auth'"),
        }),
      )
      .describe("One annotation per changed function"),
  },
  async execute(args, ctx) {
    return veeria("veeria_propose", args, ctx)
  },
})
