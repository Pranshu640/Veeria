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
    "Run a shell command in the project (tests, builds, linters, installs). The person sees the exact command and approves or declines it every time; " +
    "it then runs through sh -c and you get the exit code and the end of the output. Never use it to change code (use veeria_propose). " +
    "veeria refuses commands that delete files, discard work, publish, need sudo or leave the project.",
  args: {
    command: tool.schema.string().describe("The exact command line, as you would type it in a terminal"),
    cwd: tool.schema.string().optional().describe("Folder relative to the project root; omit for the root"),
    reason: tool.schema.string().describe("One short sentence: why you want to run it"),
  },
  async execute(args, ctx) {
    return veeria("veeria_run", args, ctx)
  },
})
