# Step 12 notes: Background Work with Queues

Live server: https://learn-mcp-step-12.syedzeeshan021.workers.dev/mcp
Route: On my own
Hours: in class 2.5 · at home 0 · total 2.5
Defence video: not required for step 12

## What I built and how to run it

I copied step 11 into `step-12-queues/` and set it up as its own step with its own resources. The Worker is `learn-mcp-step-12`. Its auth database is D1 `learn-mcp-step-12-auth` (ID `c9d2bf0b-d796-46d1-b420-2d7271e2a701`), with migrations `0001_auth.sql`, `0002_tenants.sql` and `0003_sso.sql` applied locally and remotely. The KV namespace is `learn-mcp-step-12-cache` (ID `046795de77ae431d9df6e9fabaa39e6d`). The business database is the step-12 Neon branch copied from step 11, with `neondb`, `step10_shared_dev`, `step10_enterprise` and `step10_enterprise_dev`. Its two Hyperdrive configs have query caching off: `learn-mcp-step-12` (shared, ID `80baba11e3734204aeb3fde633b857be`) and `learn-mcp-step-12-enterprise` (enterprise, ID `fa66ac12ae4e493185309c6c9cb8f883`). I filled `.dev.vars` with the branch URLs, the connector password and local Hyperdrive strings for `stockroom_app`.

After reading the Cloudflare Queues docs, I planned the import around a producer tool that answers immediately, a queue with a dead-letter queue (DLQ), and an idempotent consumer that re-checks company membership before writing.

**Queues and config.** I created two queues with Cloudflare CLI:

```powershell
npx cf queues create --queue-name learn-mcp-step-12-order-imports
npx cf queues create --queue-name learn-mcp-step-12-order-imports-dlq
```

- `learn-mcp-step-12-order-imports` — ID `3a4e1e694a604376a96d646e50120cca`
- `learn-mcp-step-12-order-imports-dlq` — ID `a6da8dfe544246d5b475a9278f462290`

In `cloudflare.config.ts`, I bound `ORDER_IMPORTS` as a producer (`bindings.queue`) to the imports queue, and added two consumer triggers (`triggers.queue`): one for the imports queue and one for the DLQ. The imports consumer uses `maxBatchSize: 10`, `maxBatchTimeout: 5`, `maxRetries: 3`, `retryDelay: 30` and `deadLetterQueue: "learn-mcp-step-12-order-imports-dlq"`. Ten messages per invocation is at most 500 rows, while each 50-row message is still its own transaction; the 5-second timeout avoids waiting for a full batch on small imports. Three retries cover transient Neon/Hyperdrive failures, and the DLQ keeps them from being deleted. The DLQ consumer uses the same small batch settings, three retries and no further DLQ so it cannot loop. A queue has one consumer, so the step number in both names keeps later steps from taking this step's messages.

**Migration.** `db/migrations/0014_order_imports.sql` adds `public.imports` and `public.import_rows` with the same forced row-level security, `tenant_isolation` policy and `stockroom_app` grants as the existing business tables. `imports` stores `org_id`, `import_id`, `created_by_user_id`, status, terminal reasons, total rows and timestamps. `import_rows` stores one outcome per `(org_id, import_id, row_number)` with status `done` or `failed`, the deterministic `order_id` or a short `reason`. I applied it to both dev databases with `npm run migrate:all` and to both production databases with `npm run migrate:all -- --production`: both runs skipped migrations 0001–0013 and applied `0014_order_imports.sql`.

**`bulk_import_orders`.** I added the tool in `src/server.ts` with its CSV and queue-message helpers in `src/imports/csv.ts`, `src/imports/messages.ts` and `src/imports/store.ts`. It takes CSV text with the exact header `customer_email,order_date,product_name,quantity`, rejects a wrong header, empty files, files over 64 KB or 1,000 data rows, and checks the 120 KB message headroom before writing anything. It checks the write rate limit, parses rows with a small CSV parser (BOM, CRLF, quotes, escaped quotes), creates a UUID import ID and inserts a `queued` row in `imports` for the signed-in company and user through `withTenant`. It splits rows into batches of 50, wraps each message with `tenantEnvelope(tenant, requestId)`, sends them with `env.ORDER_IMPORTS.sendBatch()`, and returns `{ importId, totalRows, batches, status: "queued" }` immediately. On a queue-send failure it marks the import `failed` with a reason. Its annotations are `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`.

**Queue consumer.** `src/index.ts` exports a `queue()` handler that calls `handleQueueBatch()` in `src/imports/consumer.ts`. For each message it parses the shared strict Zod schema, reads the company and user from the envelope, resolves their current membership/role and database routing fresh from D1 through `resolveBackgroundTenant()` in `src/tenant.ts`, and opens one transaction with `withTenant`. It checks that the import exists for that company and was started by that user. Allowed roles are the known company roles `owner`, `admin` and `member` (the same authority as `create_order`); an unknown role fails closed. If authority is gone, it sets the import to `refused` with `refusal_reason`, writes no orders, and acknowledges; later batches see the terminal state and are acknowledged without writes.

For each row, `src/imports/import-order.ts` validates four columns, email format, a real `YYYY-MM-DD` date, product name and a quantity from 1 to 1,000, resolves the customer and product inside the company, and records a failed row with a reason when anything is wrong. Valid rows are inserted through the tenant router with the catalog `list_price` copied at sale time. Idempotency has three layers: deterministic order ID `IMP-<importId>-<padded row number>`, `ON CONFLICT DO NOTHING` on `orders` and `order_items`, and an `import_rows` receipt keyed by `(org_id, import_id, row_number)`; a redelivered message skips rows already recorded and never creates a duplicate order. Each message is acknowledged or retried individually, not the whole batch.

**Retry policy.** Transient database/infrastructure errors (dropped connection, timeout, deadlock/serialization, temporary outage) call `message.retry()`; the 30-second delay and three retries apply, then the message moves to the DLQ. Permanent outcomes are acknowledged without retry: malformed message schema (logged without row data), row validation or reference errors (recorded as failed rows), duplicate or already-processed rows, a missing/foreign/wrong-user import, and an authority refusal. The DLQ consumer marks each message's rows `failed` with “Message exhausted retries and was moved to the dead-letter queue.”, preserves rows already `done`, and acknowledges; it retries only a temporary database failure.

**`get_import_status`.** I added the read-only tool in `src/server.ts` with `getImportStatus()` in `src/imports/store.ts`. It takes `{ import_id: uuid }`, queries `imports` by `org_id`, `import_id` and `created_by_user_id = tenant.userId` (so only the signed-in user's own imports are visible), counts done/failed rows, derives `finished` and status (`queued`, `processing`, `completed`, `completed_with_errors`, `refused`, `failed`), and returns total/done/failed/not-processed counts, refusal or failure reason, up to 10 failed rows with reasons, a truncation flag and remaining count, plus up to 5 top failure reasons with counts. The text summary repeats the import ID, counts and a short failure summary; unknown or another user's import returns a recoverable “No import with that ID in your imports” error.

**Commands and results.**

- `npm run typecheck` — passed.
- `npm test` — final full run passed: **27 test files, 241 tests passed** against the real step-12 Neon branch. New tests are in `test/order-imports.test.ts` and `test/order-import-consumer.test.ts`; I also updated `test/tenancy/isolation.test.ts` and `test/no-tier-in-tools.test.ts`.
- `npm run seed -- --production pDa5EzQNmZD1YrJeBbRhmWauHHnmDZ99` — seeded my signed-in step-12 company with the demo data: 244 staging rows, 11 customers, 5 categories, 9 products, 84 orders and 247 order items.
- `npm run deploy -- --secrets-file ...` (temporary git-ignored secret file, deleted after deploy) — deployed `learn-mcp-step-12` at `https://learn-mcp-step-12.syedzeeshan021.workers.dev`, version `301aa659-424b-4a00-8fb6-48c10c61a7e9`, with the producer and both queue consumers and `UserState` Durable Object created. Only `BETTER_AUTH_SECRET` is a Worker secret.
- `npx cf queues list` — confirmed `learn-mcp-step-12-order-imports` has 1 producer and 1 consumer with the DLQ set, and the DLQ has 1 consumer.
- `npx cf queues metrics get 3a4e1e694a604376a96d646e50120cca` and `npx cf queues metrics get a6da8dfe544246d5b475a9278f462290` — initial check after deploy showed `backlog_count: 0`, `backlog_bytes: 0`, `oldest_message_timestamp_ms: 0` for both.
- `POST /mcp` without a token returned `401` with the OAuth `WWW-Authenticate` challenge, as expected.

## My decisions

- I kept one consumer per queue and step-numbered queue names so this Worker owns its messages and later copies cannot take them.
- I made each queue message carry 50 rows plus the step 7 tenant envelope; the CSV never chooses the company or user.
- I kept CSV limits small (64 KB, 1,000 rows) because the CSV travels through the model's context as tool text.
- I used explicit per-message `ack()`/`retry()` so a bad message does not force already-processed messages in the same batch to be written again.
- I made the consumer re-check membership and role from D1 on every message, not trust the role captured when the import started; an unknown role fails closed.
- I used the deterministic `importId + rowNumber` order ID and `import_rows` receipt instead of relying on delivery happening once, because Queues is at-least-once.
- I used the existing `withTenant` router for both imports and status reads so RLS applies on the shared and enterprise tiers without tool code knowing the tier.
- I used the known roles `owner`, `admin` and `member` for imports (same authority as `create_order`); if imports should be admin-only, `canImportOrders()` is the single place to tighten.
- I left `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` as placeholders in `.dev.vars.example`; step 12 deployment uses the `AI` binding and tests use `EMBEDDER=test`.
- I hit the 10-Hyperdrive-config account limit. After confirming, I deleted `learn-mcp-step-07` and `learn-mcp-step-07-enterprise` to free two slots for the step-12 configs, keeping the step-11 configs while they are graded.
- On Windows, `npx cf hyperdrive create --body ...` failed to parse multi-line JSON through the `npx` shim; I ran the local `cf` through Node directly with `Get-Content ... | ConvertFrom-Json | ConvertTo-Json -Compress -Depth 5`, and the two configs were created with caching disabled.
- I separated the consumer tests into their own temporary companies and org IDs so they would not race with `create-order.test.ts` over the shared demo company's order count.

## File uploads: what would change once clients support them

Right now the CSV is sent as text inside the `bulk_import_orders` tool call, so it passes through the model's context and must stay under 64 KB and 1,000 rows. With MCP's experimental File Uploads extension, `bulk_import_orders` would first return/accept a pre-signed upload target, for example a short-lived pre-signed PUT URL for Cloudflare R2 under a tenant-scoped key beginning `org:<orgId>:` such as `tenantKey(tenant, "imports", importId, "file.csv")`. The client would upload the CSV bytes directly over HTTPS to R2, so the bytes never pass through the model. The tool would then take the import ID or object key rather than CSV text, verify the object exists under the verified company's prefix, check the same size and row limits server-side, create the `imports` row and queue batch messages that reference the object key and row range (or have the consumer stream the object in batches) instead of embedding rows. The tenant envelope, D1 authority re-check, deterministic `importId + rowNumber` idempotency, retry/DLQ handling and `get_import_status` would stay the same; the R2 object would be deleted when the import finishes or expires.

## Testing in Claude and ChatGPT

I connected the deployed server at `https://learn-mcp-step-12.syedzeeshan021.workers.dev/mcp` in Claude and ChatGPT and tested the bulk import flow. The sample CSV had two valid rows (`ayesha.khan@example.com` / `Desk Lamp`, `bilal.ahmed@example.com` / `Notebook Set`) and six deliberately bad rows for invalid email, invalid date, unknown product, zero quantity, wrong column count and unknown customer. The prompt asks the model to call `bulk_import_orders`, then call `get_import_status` repeatedly until `finished` is true and report failed row numbers and reasons. Screenshots are saved in this step's `screenshots/` folder: `claude1.png`–`claude7.png` and `chatgpt1.png`–`chatgpt9.png`.

## Tenant isolation

- Every queue message carries `envelope: { orgId, userId, requestId }` built by `tenantEnvelope()` from the verified token, never from CSV values.
- The consumer re-reads the user's membership, role and company database routing from D1 on every message, and opens the tenant database through `withTenant`, so row-level security is set per transaction and enterprise/shared routing is chosen fresh.
- It checks that the import row exists for the envelope's company and `created_by_user_id` matches the envelope's user before writing.
- `test/order-import-consumer.test.ts` covers bad-row reporting, duplicate redelivery idempotency, removed-user refusal, disallowed-role refusal, DLQ row marking and a `get_import_status` test proving another user in the same company and a user in another company cannot see the import. The cross-tenant suite (`test/tenancy/isolation.test.ts`) includes `bulk_import_orders` and `get_import_status` in its tool list and argument checks, and passed.

## Authority at run time

`test/order-import-consumer.test.ts` processes one batch for a user, removes that user from the company with `removeMember()`, then delivers a second batch with the same envelope. The consumer checks D1, marks the import `refused` with “You are no longer a member of this company.”, writes no order for the second row, and acknowledges the message. A second test changes the member's role to an unknown role and proves the import is refused with no order written.

## Practice

Practice: skipped — I will attempt the practice questions at the end of all steps completed.

## Form submission

I did not submit the bootcamp Google form for this step and will not submit it.

## Reflection

- What I learned: Cloudflare Queues lets a tool answer immediately while the same Worker's `queue()` handler processes batches later, and at-least-once delivery means every write needs an idempotency key such as `importId` plus row number, backed by a DLQ consumer so failed imports still finish and report why.
- What was hard and how I got past it: I had to free two Hyperdrive slots at the 10-config account limit, work around Windows `npx` mangling `--body` JSON for Hyperdrive creation, correct `.dev.vars` URLs that all pointed at `neondb`, and isolate the new consumer tests from the shared demo company so concurrent tests did not race; each issue was fixed and the full suite passed.
- What I will learn next on my own: I will learn Cloudflare Workflows in step 13 and how to choose between Queues for many independent pieces of work and Workflows for one durable job with ordered steps, waits and a queryable status.
