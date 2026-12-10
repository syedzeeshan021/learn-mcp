# Tool design: a bad version and a good one

The model never reads our code. It chooses a tool from three things: its
**name**, its **description** and its **input schema**. This comparison puts a
deliberately bad version of a note-reading tool beside the real `get_note` in
`src/server.ts`.

## The bad version (`src/bad-tool-example.ts`)

```ts
server.registerTool("thing", {
  inputSchema: z.object({
    data: z.string().optional(),
    id: z.any().optional(),
  }),
}, handler);
```

- **Vague name:** `thing` shares no words with how a user talks ("read my note
  about Karachi Foods").
- **No description:** the model has nothing that says what the tool does, what
  it returns, or when to use it instead of `list_notes`.
- **Loose schema:** both fields are optional and unconstrained, so a call with
  no arguments, or with `id: 42`, is accepted and fails later.
- **No error path:** a miss returns raw input text instead of telling the model
  what to try next.
- **No annotations or structured output:** the host cannot tell whether the
  tool is safe to auto-run, and no client can parse the result.

## The good version (`get_note` in `src/server.ts`)

```ts
server.registerTool("get_note", {
  description: "Read one note by ID, including its full body. Use list_notes first if you do not know the ID.",
  inputSchema: z.object({ id: z.string().uuid().describe("The note ID, as returned by list_notes or create_note") }),
  outputSchema: noteSchema,
  annotations: { readOnlyHint: true },
}, handler);
```

- **Name matches the vocabulary:** `get_note` is what the user means by "read
  that note".
- **Description is the contract:** it says what the tool does, what it returns
  and which sibling to use when the ID is unknown.
- **Tight schema:** `id` is required, a UUID, and described, so invalid calls
  fail immediately with a clear validation message.
- **Recoverable errors:** a missing note returns `isError: true` with "Call
  list_notes to see the available IDs", which turns a dead end into a next step.
- **Typed output and hints:** `structuredContent` is machine-readable, and
  `readOnlyHint` lets Claude and ChatGPT skip write confirmations.

## Side by side

| | `thing` (bad) | `get_note` (good) |
| --- | --- | --- |
| Name | Vague, not in the user's words | Says the action and the object |
| Description | Missing | Says what, what it returns, when to use it |
| Schema | All optional, `z.any()` | Required UUID with a description |
| Returns | A string built from the input | Typed note + short text summary |
| On failure | Nothing useful | Recoverable error with a next step |
| Annotations | None | `readOnlyHint: true` |

## Why the good version gets called correctly more often

A model picks the tool whose name, description and schema best match the user's
request. The bad version gives it almost nothing to match on: "thing" could be
anything, and nothing says it reads notes. Even when it is picked, the loose
schema lets a wrong call through, and the unhelpful result gives the model no
signal to correct itself. The good version matches the request in all three
places, rejects malformed arguments early, and hands back a result, or an
error, that tells the model what to do next.
