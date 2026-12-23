# Step 11 notes: Per-User State with Durable Objects

Live server: https://learn-mcp-step-11.syedzeeshan021.workers.dev/mcp
Route: On my own
Hours: in class 21.8 · at home 0 · total 21.8
Defence video: not required for step 11

## What I built and how to run it

I copied step 10 into `step-11-durable-objects` and set it up as a separate step with its own resources, so step 10 stays live while grading. The Worker is `learn-mcp-step-11`. Its auth database is D1 `learn-mcp-step-11-auth` (ID `eb4e07d9-a8f5-49ad-b5b3-6591263cb726`), with the three auth migrations `0001_auth.sql`, `0002_tenants.sql` and `0003_sso.sql` applied locally and remotely. The KV namespace is `learn-mcp-step-11-cache` (ID `85f3f04f75664e4e864827412b0a5ee5`).

The business database is Neon branch `step-11`, copied from step 10's branch. It contains the four databases `neondb`, `step10_shared_dev`, `step10_enterprise` and `step10_enterprise_dev`, all with the 13 business migrations already present. I created two new Hyperdrive configs with query caching off: `learn-mcp-step-11` (shared, ID `f9bfec1bc026498194d3db7dc97cdd3d`) and `learn-mcp-step-11-enterprise` (enterprise, ID `4fb0e57bb60145eaa9e2b4d8e1438b2f`). I seeded my signed-in step-11 company, `Test Customer 2's company` (ID `x4YBZpgp9gnvMP7l9PfpV1shKCxbe2v7`), from the demo company:

```powershell
npm run seed -- --production x4YBZpgp9gnvMP7l9PfpV1shKCxbe2v7
```

I added the `UserState` SQLite-backed Durable Object in `src/user-state.ts`, exported it from `src/index.ts`, and declared it in `cloudflare.config.ts` with `UserState: exports.durableObject({ storage: "sqlite" })`. `userStateFor(tenant)` gets the object through `tenantObjectName(tenant)` (`org:<orgId>:user:<userId>`) and `idFromName()`, using the Worker's own loopback export. The object stores the draft, the rolling write-rate-limit timestamps, and its alarm; business records remain in Neon.

I added four draft tools in `src/server.ts`:

- `add_to_draft`: sets or replaces the draft customer and order date and adds product lines, merging a repeated product by increasing its quantity. It enforces at most 20 product lines and 1,000 units per product.
- `view_draft`: read-only view of the draft; does not create or modify state.
- `clear_draft`: destructive, idempotent clear of the draft and its alarm.
- `submit_draft`: validates the draft, calls the existing `createOrder()` logic inside `withTenant(..., { readOnly: false })`, and clears the draft only after the order is saved. On validation or database failure the draft is kept.

The rate limit is `UserState.consumeWrite()`: a rolling 60-second window allowing at most 20 write-tool calls per user per minute. `checkWriteLimit(tenant)` runs at the start of every write tool: `update_company_settings`, `update_company_playbook`, `invite_member`, `remove_member`, `add_policy_document`, `create_order`, `add_to_draft`, `clear_draft`, and `submit_draft`. When exceeded, the tool returns a recoverable `429 Too Many Requests (RATE_LIMITED)` error with the wait time and ISO retry time. Read-only tools are not counted.

Each draft change sets or moves a single alarm to `updatedAt + 24 hours`. `clear_draft` and a successful `submit_draft` cancel it. `alarm()` deletes a draft untouched for 24 hours and reschedules if the draft is still fresh. The object can hibernate or be evicted when no requests arrive, but its storage and alarm persist; Cloudflare wakes the object to run `alarm()` without a user request.

Commands and results:

- `npm run typecheck` — passed.
- `npx vitest run test/user-state.test.ts test/draft-tools.test.ts test/rate-limit.test.ts` — 14 passed, including the Neon submit tests.
- `npx vitest run test/tenancy/isolation.test.ts` — 27 passed after adding the new tools to the expected tool list.
- `npm test` — final run passed: 25 test files, 222 tests passed.
- `node .\node_modules\cf\bin\cf d1 migrations list eb4e07d9-a8f5-49ad-b5b3-6591263cb726 --dir migrations` — returned `[]`.
- `npm run deploy` / `node .\node_modules\cf\bin\cf deploy --secrets-file ...` — deployed `learn-mcp-step-11` at `https://learn-mcp-step-11.syedzeeshan021.workers.dev`, version `c321fbee-046a-4ab7-b892-abebae6f92e2`. Only `BETTER_AUTH_SECRET` is a Worker secret.
- `cf durable-objects namespaces list` — namespace `learn-mcp-step-11_UserState`, ID `5880a708ffab47a7bc4d93d4f2b99c9d`, class `UserState`, `use_sqlite: true`.
- Screenshots are available in the `screenshots/` folder.

## My decisions

- I named every Durable Object from the verified tenant context with `tenantObjectName(tenant)`; no tool accepts a company or user ID, so one person in two companies cannot share an object.
- I kept all draft, rate-limit and alarm state in `ctx.storage` behind storage transactions, not in module or class fields, because objects can be evicted when idle and a fresh request can reach another instance.
- I used a rolling 60-second rate-limit window rather than a fixed clock minute, so the model gets an exact retry time and a burst at a minute boundary cannot exceed 20 calls in any 60 seconds.
- I made `addToDraft` return a result union instead of throwing validation errors across Durable Object RPC, because an RPC error loses its custom class and would become a generic internal error.
- I made `clearDraft(expectedDraftId)` clear only the version that was submitted, so a late submit cannot delete a newer draft.
- I kept `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` as placeholders in `.dev.vars.example`; step 11 deployment and runtime use the `AI` binding and test run uses `EMBEDDER=test`, so `npm run embed` was not needed.
- I hit the 10-Hyperdrive-config account limit while creating the enterprise config and deleted the `learn-mcp-step-06` Hyperdrive config in the Cloudflare dashboard to free a slot before creating `learn-mcp-step-11-enterprise`.

## Tenant isolation

- Every Durable Object is named `org:<orgId>:user:<userId>` from the verified token context, never from tool input.
- `test/user-state.test.ts` proves two tenants with the same user ID in different companies reach different object IDs with separate storage, and that role/tier changes keep the same object name.
- `test/draft-tools.test.ts` proves each user's draft is isolated, and the cross-tenant suite (`test/tenancy/isolation.test.ts`) passes with all new tools included.

## Practice

Practice: skipped — I did not attempt the practice questions for this step.

## Form submission

I did not submit the bootcamp Google form for this step and will not submit it.

## Reflection

- What I learned: Durable Objects gave me one strongly consistent, single-threaded state holder per verified company and user, with transactional SQLite storage and alarms that can clean up a draft after 24 hours while the stateless `/mcp` handler stays unchanged.
- What was hard and how I got past it: I had to diagnose the empty-company draft failure after seeding the new step-11 company, free a Hyperdrive account slot, fix the stale cross-tenant tool-list test, and make simultaneous-call rate limiting and RPC validation errors behave correctly across the Durable Object boundary.
- What I will learn next on my own: I will learn how to move background work into Cloudflare Queues and Workflows in step 12, including idempotent consumers and tenant envelopes for long-running jobs.
