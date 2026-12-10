https://learn-mcp-step-02.syedzeeshan021.workers.dev/mcp

# Step 02 notes: Designing Good Tools

## Submission checklist

- [x] Your fork is synced with the bootcamp repo
- [x] All code for this step is in `step-02-tool-design/` and pushed to your fork
- [x] No secrets are committed (this step needs none, so there is no `.dev.vars.example`)
- [x] The server is deployed to your own Cloudflare account and the `/mcp` URL works
- [x] It works in claude.ai (screenshot submitted as proof)
- [x] It works in ChatGPT (custom MCP server) (screenshot submitted as proof)
- [x] Screenshots are saved in `step-02-tool-design/screenshots/` (`claude-*.png` and `chatgpt-*.png`)
- [x] `NOTES.md` starts with this step's live `/mcp` URL

## Bad tool vs good tool: why `get_note` is called correctly more often

Models never read server implementation code—they select and invoke tools strictly from their **name**, **description**, and **input schema**.

| Aspect | Bad Tool (`src/bad-tool-example.ts`) | Good Tool (`get_note` in `src/server.ts`) |
| :--- | :--- | :--- |
| **Name** | `thing` — generic, no domain keywords for client search | `get_note` — matches how users naturally ask for notes |
| **Description** | None | Explains what it fetches, what fields it returns, and directs the model to call `list_notes` when the ID is unknown |
| **Input Schema** | All optional: `data: z.string().optional()`, `id: z.any().optional()` | Required, described `id` validated as a strict UUID so malformed calls fail immediately |
| **Output Format** | Unstructured / minimal text | Typed `structuredContent` alongside a concise human-readable text summary |
| **Annotations** | None | `readOnlyHint: true` (signals safe read access to the host) |
| **Error Handling** | No actionable error path | Recoverable error stating no note matched that ID and naming `list_notes` as the next call |

`thing` gives the client nothing to match against user intent, accepts invalid arguments silently, and leaves the model stuck on failure. `get_note` aligns with user language across its name, description, and schema, and turns a missing ID into a self-correcting `list_notes` call.

## Verification & client testing

- **Stateless KV persistence:** Verified against the deployed Worker using 20 concurrent `create_note` requests followed by `list_notes`, confirming all 20 notes persisted in Workers KV across isolates rather than living in Worker memory.
- **Natural-language tool selection (Claude.ai & ChatGPT):** Tested realistic sales-rep requests without naming any tools:
  - Creating an account note (e.g., logging a follow-up for Ali at Karachi Foods) triggered `create_note`.
  - Asking to review saved notes triggered `list_notes`.
  - Asking for a specific note's details triggered `get_note`.
  - Requesting removal of a note triggered `delete_note`, with `destructiveHint: true` prompting user confirmation before execution.

## Reflection

### What I learned

- **Isolating steps on Cloudflare Workers:** Copying a step into a new Worker while keeping earlier steps live requires renaming the Worker, setting a fresh compatibility date, and provisioning a dedicated KV namespace (`learn-mcp-step-02-notes`) instead of sharing state across steps.
- **Tool design as the MCP interface:** Clear tool names act as search keys for on-demand tool loading, tight Zod schemas act as guardrails against bad arguments, annotations (`readOnlyHint`, `destructiveHint`) govern host safety prompts, and recoverable error messages keep the model from stalling.
- **Stateless testing:** Validating a deployed `/mcp` endpoint with 20 concurrent requests proves that shared state works reliably across multiple Worker instances.

### What was hard and how I got past it

- **KV binding & TypeScript types:** After creating `learn-mcp-step-02-notes`, I had to bind it as `NOTES` in the Cloudflare configuration (`wrangler.jsonc` / `cloudflare.config.ts`) and run `npm run typecheck` to regenerate `worker-configuration.d.ts` before `env.NOTES` was properly typed.
- **Updating the concurrency test:** The starter concurrency test called `greet`, which was removed when replacing the demo tools with the notes toolset. I updated the test to fire 20 concurrent `create_note` calls and then verified via `list_notes` that every record was stored in KV.