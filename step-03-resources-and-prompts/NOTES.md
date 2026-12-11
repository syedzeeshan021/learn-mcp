https://learn-mcp-step-03.syedzeeshan021.workers.dev/mcp

# Step 03 notes: Resources and Prompts

## What this step adds

The step 2 notes server now exposes the same notes three ways:

- **Tools** (model-controlled): `list_notes`, `get_note`, `create_note`, `delete_note`.
- **Resources** (app- or user-controlled): every note at `note://{id}`, listed by
  `resources/list` and read by `resources/read`.
- **Prompt** (user-controlled): `summarize_notes`, with an optional `tag` argument.

The Worker is `learn-mcp-step-03`, with its own KV namespace
`learn-mcp-step-03-notes`, so step 2 keeps working while this step is graded.

## The three primitives and who controls each

| Primitive | Who decides to use it | What it is |
| --- | --- | --- |
| Tool | The model | An action with parameters, possibly side effects, called through `tools/call`. |
| Resource | The host app or the user | Read-only data at a URI, browsed with `resources/list` and read with `resources/read`. |
| Prompt | The user | A named message template with arguments, fetched with `prompts/get` and usually shown as a slash command. |

"Control" means who decides *when* it is used: the server authors all three, but
only tools are chosen by the model. Hosts vary in how much of this they surface.

## Notes as resources

- One `ResourceTemplate("note://{id}")` covers every note.
- Its `list` callback enumerates the `note:` keys in KV and returns each note as
  a resource, newest first, titled with the note's title and typed
  `text/markdown`.
- Its read callback returns the note as `# <title>` plus the body. A missing note
  throws `ResourceNotFoundError`, which reaches the client as the protocol's
  not-found error (`-32602`); the server never returns an empty `contents` array.
- A URI is an address, not a permission: once sign-in arrives (step 4), every
  read must be checked against the caller, and a foreign note should look the
  same as a missing one.

## The `summarize_notes` prompt

The prompt builds one user message, with no data access of its own:

> Summarize my notes about "&lt;tag&gt;" (skip notes that do not mention it in the
> title or body). Start with `list_notes`, then read each note with `get_note`
> or its `note://` resource. Give me a short overview, the main themes, and any
> open action items, citing each note by title.

Notes have no tag field, so `tag` is a topic filter over title and body. Adding
real tags would change the stored note shape and need backward-compatible
parsing, which this step does not ask for.

## Why MCP prompts are rarely used today

- **They need client UI.** A prompt is user-controlled: the host must show a
  slash command or menu. Support varies, and where a client does not render
  prompts, the server's prompts are invisible.
- **The model cannot pick them.** The user has to know a prompt exists and
  choose it; nothing in the model's flow triggers it.
- **They are only message templates.** A prompt handler builds messages; it has
  no tools, state or side effects. Anything a prompt does can also be typed by
  the user, returned by a tool, or loaded from a skill.
- **They do not load on demand or compose.** Each prompt is a separate entry
  point that fills the conversation when invoked.
- **The ecosystem has moved on.** Prompts are still in the spec and not
  deprecated, but MCP's maintainers say they have largely fallen out of use.

## How a skill served over MCP differs (step 10)

- **Who picks it.** A prompt is picked by the user from a menu; a skill is
  picked by the model when the task calls for it.
- **When it loads.** A prompt is fetched at the start, when invoked; a skill
  loads on demand, so it costs no context until needed.
- **Why it works better across clients.** A prompt depends on the client's
  prompt UI. A skill is ordinary MCP content (`skill://` read with
  `resources/read`, or a tool), so any client that reads resources or calls
  tools can use it. Step 10 can also scope skills per company, which prompts
  cannot do.

## Tool, resource or prompt? (review of the whole server)

| Feature | Primitive | Why |
| --- | --- | --- |
| `list_notes` | Tool | The model chooses when to look, and it takes `limit` and `sort`. |
| `get_note` | Tool | Parameterized lookup the model makes mid-answer. |
| `create_note` | Tool | Writes data: a side effect. |
| `delete_note` | Tool | Destructive write, with `destructiveHint` so hosts can confirm. |
| `note://{id}` | Resource | Stable, read-only data a person attaches to the conversation. |
| `summarize_notes` | Prompt | A ready-made message the user starts a task with. |

Nothing needs to move. The tools stay because ChatGPT exposes tools most
reliably, and the same note is reachable by tool, resource and prompt on
purpose. In step 10 `summarize_notes` is a good candidate to become a skill.

## Verification

- `npm run typecheck` passes.
- `npm test`: 6 tests pass, including resources/list, resources/read, a missing
  note returning `-32602`, and prompts/list plus prompts/get with and without
  `tag`.
- Live on the deployed `/mcp`: 4 notes tools, `resources/list`, and the
  `summarize_notes` prompt are served.
- Locally, a held-open `subscriptions/listen` stream received
  `notifications/subscriptions/acknowledged` and then
  `notifications/resources/list_changed` after a note was created.
- A malformed URI that nests `note://` inside the `{id}` field fails cleanly
  with a not-found protocol error; use a bare UUID.

## Where things stand

| Item | Status |
| --- | --- |
| Step 2 code copied and set up as `learn-mcp-step-03` | Done |
| Own KV namespace `learn-mcp-step-03-notes` | Done |
| Deployed to Cloudflare | Done |
| Notes as resources, with template | Done |
| List-changed notification on create/delete | Done |
| `summarize_notes` prompt | Done |
| Tests and typecheck | Done (6 passing) |
| claude.ai | Done |
| ChatGPT | Done |
| `claude.png` and `chatgpt.png` screenshots | Stored in a folder name screenshot |
| Tagged `step-03-done` and pushed | done |
| Submitted through the form | done |

## Reflection

**What I learned:** The three MCP primitives are separated by who controls
them, not by what they return: the model picks tools, the app or user attaches
resources, and the user picks prompts. A resource is just data at a URI, and a
prompt is just a message template, so both stay small on the server while the
client does the showing. The list-changed notification is only a hint on an open
`subscriptions/listen` stream, and clients that miss it simply re-list.

**What was hard and how I got past it:** Watching the list-changed event was
the hard part. A bare `subscriptions/listen` request was treated as 2025-era
traffic and answered "Method not found"; I got past it by sending the
2026-07-28 `_meta` envelope, the `MCP-Protocol-Version` header and the
`Mcp-Method: subscriptions/listen` header, then creating a note while the
stream was held open. Finishing the move from Wrangler to the Cloudflare CLI
(Vitest reading `cloudflare.config.ts`, the Vite plugin for `cf dev`) and
reading a double-encoded `note://` URI were the other rough spots.

**What I will learn next on my own:** How `ui://` widgets and `skill://` skills
reuse resources in steps 9 and 10, and how tenant scoping changes every
resource read once sign-in lands in step 4.
