# Observability

Where to look when a tool call fails, is slow, or a client reports that the
assistant did the wrong thing. The Worker is `learn-mcp-step-17`; its
observability settings are in `cloudflare.config.ts` under `worker.observability`
(Workers Logs and traces both on, persisted, 100% head sampling).

## One structured log line per tool call

Every authenticated `tools/call` writes one JSON line to Workers Logs from
`src/index.ts`, built by `src/observability.ts`:

```json
{
  "event": "tool_call",
  "tool": "list_orders",
  "orgId": "org-northwind",
  "userId": "user-123",
  "requestId": 7,
  "durationMs": 142.318,
  "result": "ok",
  "errorType": null
}
```

| Field | Meaning |
| --- | --- |
| `event` | Always `tool_call`, so a log query can isolate these lines. |
| `tool` | The called tool's name, or `unknown` if the request name is not a declared-tool-shaped identifier. |
| `orgId`, `userId` | Opaque identifiers from the verified request tenant, never from tool input. Truncated to 200 characters. |
| `requestId` | The JSON-RPC request id when it is a string or number, else `null`. |
| `durationMs` | Wall-clock time for the MCP handler's response, rounded to microseconds. |
| `result` | `ok`, `error`, `denied`, `rate_limited`, `confirmation_required` or `task`. |
| `errorType` | `null` for `ok`/`task`; otherwise `tool_error`, `permission_denied`, `rate_limited` or `confirmation_required`. |

The log never contains tool arguments, tool results, prompts, emails, customer
or product records, headers, tokens, confirmation state or secrets. Audit rows
for the same calls are in the auth D1 `audit_log` table (`recordToolCallAudit`),
which stores only the tool name, tenant/user IDs, outcome and timestamp.

## Custom spans

`withSpan` in `src/observability.ts` starts a Workers trace span, sets safe
attributes, marks it `ok` or `error` (the error's name only, never its
message) and always ends it. The spans form one trace per request:

| Span | Where | Attributes |
| --- | --- | --- |
| `mcp.tool.call` | `src/index.ts`, around the MCP handler for `tools/call` | `mcp.tool.name`, `tenant.org_id`, `enduser.id` |
| `db.transaction` | `src/db.ts` `runAsTenant` | `db.system=postgresql`, `db.binding`, `db.read_only`, `tenant.org_id` |
| `db.query` | `src/db.ts` `withDatabase` | `db.system=postgresql`, `db.binding`, `db.read_only` |
| `queue.send` | `src/server.ts` (`ORDER_IMPORTS`), `src/events/outbox.ts` (`EVENTS_QUEUE`) | `messaging.system=cloudflare_queues`, `messaging.destination.name`, `messaging.batch.message_count`, `tenant.org_id` |
| `queue.consume` | `src/index.ts` `queue()` | `messaging.system=cloudflare_queues`, `messaging.destination.name`, `messaging.batch.message_count` |
| `workflow.create` | `src/reports/tasks.ts` | `workflow.name`, `tenant.org_id` |
| `workflow.get_status` | `src/reports/status.ts` | `workflow.name`, `tenant.org_id` |
| `workflow.send_event` | `src/server.ts` (`approve_report`), `src/reports/tasks.ts` | `workflow.name`, `workflow.event.type`, `tenant.org_id` |
| `workflow.cancel` | `src/reports/tasks.ts` | `workflow.name` |

A slow `list_orders` shows `mcp.tool.call` -> `db.transaction`; a write that
triggers an event shows `mcp.tool.call` -> `db.transaction` (business write and
outbox row) -> `db.transaction` (mark queued) -> `queue.send`; the consumer
shows `queue.consume` -> `db.transaction`.

## Where to look

**Cloudflare dashboard:** Workers & Pages -> `learn-mcp-step-17` ->
Observability. Open **Logs** and filter on `tool_call` or a field such as
`result: "error"`; open **Traces** and search by tool name, `traceId` or user
or company id, then expand `mcp.tool.call` to see its database, queue and
workflow child spans. **Metrics** shows requests, errors, CPU time and
invocations for the Worker, Queue consumers, Durable Objects and Workflow.

**From the terminal (agent runs it with `--profile second-account`):**

```bash
# Stream live logs, traces and errors from the deployed Worker
npx cf observability tail --worker learn-mcp-step-17

# Only error-level events
npx cf observability tail --worker learn-mcp-step-17 \
  --filters '{"filterCombination":"and","filters":[{"key":"$metadata.level","type":"string","operation":"eq","value":"error"}]}'

# Discover fields and values available in Workers Logs / traces
npx cf o11y telemetry keys
npx cf o11y telemetry values

# Query telemetry (events, traces, invocations) for this Worker
npx cf o11y telemetry query --help
```

`cf o11y telemetry query` needs the dataset, view and filters; `--help` lists
the current flags, and the dashboard's query box builds the same query. The
Worker's own metrics are also under **Workers metrics** in the dashboard and
through `cf` again after deployment.

## What is not logged, and why

- **No tool arguments or results.** They can hold customer names, emails,
  prices, free-text prompts or policy content. Use the audit row to see who
  called what, then reproduce with a test user.
- **No secrets.** `src/redaction.ts` is a last line of defence for warnings and
  errors (`safeErrorForLog`, `redactSecrets`). Connection URLs, bearer tokens,
  webhook secrets, JWTs and password-shaped fields are redacted if they ever
  reach a message.
- **No raw request bodies.** The MCP handler receives the body; only the
  sanitized tool name, tenant ids and timing are emitted.
- **No prompts or model text.** The eval set and client conversations stay in
  the client and `evals/`.

## What to check when something breaks

1. **A tool returns an error:** filter logs for `event: "tool_call"` and
   `result: "error"`; note `tool`, `orgId`, `userId`, `durationMs`. Open the
   trace with the same time and user, find the failing child span (`db.*`,
   `queue.*`, `workflow.*`), and check whether the database, queue or Workflow
   failed. Remember tool-error responses have `result: "error"`, while a
   permission refusal is `denied` and a rate limit is `rate_limited`.
2. **The model picks the wrong tool:** logs cannot show this (no arguments or
   model text); run `npm run evals` or the manual pass in
   `evals/manual-results.md` and compare the prompt set.
3. **A background import or report is stuck:** check `queue.consume` spans and
   the dead-letter queue in the dashboard, then `workflow.create` /
   `workflow.get_status` for report runs. `get_import_status` and
   `get_report_status` return the durable state from Neon.
4. **Cross-tenant suspicion:** every tool call's log line has the verified
   `orgId`; trace `db.transaction` has `tenant.org_id` and the binding. The
   row-level security session variable is set per transaction in
   `src/db.ts`; run `npm test` (the cross-tenant suite) before changing tenant
   handling.
