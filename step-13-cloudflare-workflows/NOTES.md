# Step 13 notes: Durable Jobs with Cloudflare Workflows

Live server: https://learn-mcp-step-13.syedzeeshan021.workers.dev/mcp
Route: On my own
Hours: total 2.75
Defence video: not required for step 13

## What I built and how to run it

I copied step 12 into `step-13-cloudflare-workflows/` and set it up as its own step with its own resources. The Worker is `learn-mcp-step-13`. Its auth database is D1 `learn-mcp-step-13-auth` (ID `394c5f23-2063-4e6e-815b-424cd31bc0ed`), with migrations `0001_auth.sql`, `0002_tenants.sql` and `0003_sso.sql` applied locally and remotely. The KV namespace is `learn-mcp-step-13-cache` (ID `4c4c3b85512f487f8882fcfffa8f6965`). The queues copied from step 12 are `learn-mcp-step-13-order-imports` (ID `d9d96a78ace6420abf5cf487df0a4803`) and `learn-mcp-step-13-order-imports-dlq` (ID `e0f0e1de8d6440c59877f684c92dd3f2`). The business database is the step-13 Neon branch copied from step 12, with `neondb`, `step10_shared_dev`, `step10_enterprise` and `step10_enterprise_dev`. Its two Hyperdrive configs have query caching off: `learn-mcp-step-13` (shared, ID `734dd6c041224122bdd0bc446d6caf84`) and `learn-mcp-step-13-enterprise` (enterprise, ID `6172ee0eee4b4c9c983de59af1916c6f`). I filled the git-ignored `.dev.vars` with the new branch URLs, the connector password, local Hyperdrive strings and a new `BETTER_AUTH_SECRET`. I set `compatibilityDate` to `2026-12-21`, the newest date supported by the pinned local Workers runtime.

After reading the Cloudflare Workflows docs, I planned the year-end report around a durable `generate_sales_report` Workflow that reads one year of orders in pages, computes totals by month, product and customer, saves the report to Neon, waits for a manager's approval event, and only then publishes it.

**Migration.** `db/migrations/0015_reports.sql` adds `public.reports` with forced row-level security, the `tenant_isolation` policy and `stockroom_app` grants. A row is keyed by `(org_id, report_id)`, where `report_id` is also the Workflow instance ID. It stores `created_by_user_id`, `report_year`, status, current step, pages read, orders read, summary JSON, refusal/failure reasons and approval/publication fields. I applied it to both dev databases with `npm run migrate:all` and to both production databases with `npm run migrate:all -- --production`; both runs applied `0015_reports.sql`.

**Workflow.** `src/reports/workflow.ts` defines `GenerateSalesReportWorkflow`, exported from `src/index.ts` and declared in `cloudflare.config.ts` with:

```ts
GenerateSalesReportWorkflow: exports.workflow({
  name: "learn-mcp-step-13-generate-sales-report",
})
```

It is bound for this Worker's tools with `bindings.workflow` as `REPORT_WORKFLOW` (`worker: "learn-mcp-step-13"`, `exportName: "GenerateSalesReportWorkflow"`). The Workflow receives `{ reportId, year, envelope }`, where `envelope` is the step 7 tenant envelope `{ orgId, userId, requestId }` built by the server from the verified token. The named steps are:

1. `authorize request` — validates the payload with Zod, re-checks the starter's membership/role and database routing from D1 with `resolveBackgroundTenant()`, and ensures the `reports` row exists and belongs to the starter.
2. `read orders page N` — reads a year's orders with keyset pagination on `(order_date, order_id)` in pages of `REPORT_PAGE_SIZE = 100`. Each page returns only compact partial totals by month, product and customer plus the next cursor, and updates `pages_read`/`orders_read` with `GREATEST(...)`.
3. `compute report totals` — pure `computeReportSummary()` in `src/reports/summary.ts` merges the page totals in integer cents, sorts monthly/product/customer totals and caps top products/customers at 10.
4. `save report` — writes the summary to `reports` with an upsert on `(org_id, report_id)` and sets `status = awaiting_approval`.
5. `wait for manager approval` — sleeps durably with `step.waitForEvent` for event type `report-approval` with a `7 days` timeout. While waiting, the instance is in the waiting state, uses no CPU and does not count as a running concurrent instance; an approval event wakes it.
6. `publish report` — validates the event payload, re-checks in D1 that the approver is still an admin (`tenantRole` maps owner/admin to admin) and the starter is still a member via `checkReportPublishAuthority()`, then marks the report `published`. If either right was lost, it records `refused` with a clear `refusal_reason` and does not publish. If the approval times out, an `expire report` step marks the report `expired` with the reason.

Each step is retry-safe: `ensureReportRecord` and `saveReport` upsert by the deterministic `(org_id, report_id)` key; page reads are read-only and progress updates use `GREATEST`; the compute step is a pure function of saved page results; `publishReport` and `expireReport` are guarded idempotent updates; step names are deterministic so Workflows reuses saved results. Every step re-checks D1 authority and runs its SQL through the tenant router `withTenant()`, so forced RLS and shared/dedicated routing apply without tool code knowing the tier.

**Tools.** In `src/server.ts`:

- `start_sales_report` takes `{ year }`, checks the per-user write rate limit, records a `queued` row in `reports` through `withTenant`, creates the Workflow instance with `id = runId` and the tenant envelope in `params`, and returns `{ runId, year, status: "queued" }` immediately. If instance creation fails, it marks the row `failed`. Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`.
- `get_report_status` takes `{ run_id }`, reads the report row through `withTenant` filtered by both `org_id` and `created_by_user_id`, combines it with the live Workflow instance status (with fallback to the saved row), and returns the current step, any error, `refusalReason`, `finished`, and the saved short summary when available. Only the signed-in user's own runs in their company are visible. Annotation: `readOnlyHint: true`.
- `approve_report` takes `{ run_id }`, is admin-only from the step 4 role, checks the report is in the caller's company and `awaiting_approval`, sends the `report-approval` event with the approver's user ID and request ID, and returns `{ runId, status: "approval_sent" }`. The publish step does the final DB re-check. Annotations: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`.

**New/updated files.** New: `db/migrations/0015_reports.sql`, `src/reports/schema.ts`, `src/reports/store.ts`, `src/reports/summary.ts`, `src/reports/workflow.ts`, `src/reports/status.ts`, `test/sales-report-workflow.test.ts` and `test/sales-report-tools.test.ts`. Updated: `src/server.ts`, `src/index.ts`, `src/tenant.ts`, `cloudflare.config.ts`, `test/no-tier-in-tools.test.ts`, `test/tenancy/isolation.test.ts` and `test/tenancy/fixtures.ts`.

**Commands and results.**

```powershell
npm install
npm run migrate:all
npm run migrate:all -- --production
npm run typecheck
npm test
npm run build
npm run deploy -- --secrets-file <temporary-secrets-file>
```

- `npm run typecheck` — passed.
- `npm test` — final run passed: **29 test files, 256 tests**.
- New tests cover the Workflow steps, pagination and idempotent upserts, tool contracts and annotations, admin approval, member rejection, starter-removed refusal, approver-demoted refusal, same-company/other-company visibility, cross-tenant isolation and the architecture guard.
- `npm run deploy -- --secrets-file <temporary file>` — I used a temporary file containing only `BETTER_AUTH_SECRET`, then deleted it. The deploy created the `learn-mcp-step-13` Worker at `https://learn-mcp-step-13.syedzeeshan021.workers.dev` (version `6198e48a-7f77-45a5-8df6-ce0aac5c2046`), the Workflow `learn-mcp-step-13-generate-sales-report`, the `UserState` Durable Object, and the queue triggers. `POST /mcp` without a token returned `401` with the OAuth `WWW-Authenticate` challenge.

To run locally: `npm run dev`; local tests: `npm test`; watch deployed runs with:

```powershell
npx cf workflows instances list --workflow-name learn-mcp-step-13-generate-sales-report
npx cf workflows instances get <run-id> --workflow-name learn-mcp-step-13-generate-sales-report
```

## My decisions

- I copied step 12 unchanged in structure and only changed the step number, resource names/IDs, queue names, Workflow name and `BETTER_AUTH_URL` so earlier steps keep their own resources.
- I used keyset pagination and compact partial aggregates instead of loading a year of orders into memory; this keeps each saved step result small and works on both tiers.
- I merged money in integer cents in `computeReportSummary()` so retries produce the same totals without floating-point drift.
- I made the Workflow name step-numbered (`learn-mcp-step-13-generate-sales-report`) because Workflow names are unique per account and later steps copy this config.
- I used `step.waitForEvent` with a 7-day timeout for the manager approval and handled the timeout explicitly by marking the report `expired` rather than leaving it in a failed state. I did not add a separate `step.sleep` review-window step; the approval wait handles the long pause.
- I restricted `get_report_status` and `approve_report` to the caller's company through RLS/`withTenant`; `get_report_status` additionally filters by `created_by_user_id` so another member of the same company cannot read someone else's report. Admins of the company may approve a waiting report.
- I left `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` as placeholders in `.dev.vars.example` (and in the local `.dev.vars`); the Worker uses the `AI` binding and tests use `EMBEDDER=test`, while only `npm run embed` needs the REST credentials.
- I freed two Hyperdrive slots by deleting the already-graded `learn-mcp-step-08` and `learn-mcp-step-08-enterprise` configs after checking the account was at the 10-config limit; the account has D1 and Hyperdrive at 10/10 again for the next step.

## Tenant isolation

- Every Workflow run gets `params.envelope = tenantEnvelope(tenant, requestId)` built from the verified token, plus `reportId` equal to the Workflow instance ID. No tool accepts a company or user ID from model input.
- The Workflow re-checks the starter's current membership and database routing from D1 inside each step and runs all queries through `withTenant`, so forced RLS and shared/enterprise routing apply to every read and write.
- `get_report_status` queries `reports` by `org_id`, `report_id` and `created_by_user_id`; another company or another user in the same company gets the same “No report run with that ID” error. `approve_report` is scoped to the caller's company and requires the admin role.
- `test/sales-report-workflow.test.ts` checks upsert/refusal idempotency and RLS isolation between companies. `test/sales-report-tools.test.ts` and `test/tenancy/isolation.test.ts` check same-company and cross-company visibility, wrong-company approval attempts and the cross-tenant suite over the shared and enterprise databases.

## Authority at run time

- `resolveBackgroundTenant` is used at the start and before progress/save steps; a starter removed or an unknown role is marked `refused` with a reason and no further work is written.
- The publish step calls `checkReportPublishAuthority()` in D1 immediately before setting `published`: the approver must still be an owner/admin of the company and the starter must still be a member. If either check fails, the report row becomes `refused` with the clear reason and is not published.
- `test/sales-report-tools.test.ts` proves both cases: removing the starter after the report is awaiting approval, and demoting the approver after the approval event is sent, both end as `refused` with no publication.

## Testing in Claude and ChatGPT

I connected the deployed server at `https://learn-mcp-step-13.syedzeeshan021.workers.dev/mcp` and tested the report flow with these prompts:

- Start a 2025 year-end report with `start_sales_report`, show the run ID, then poll `get_report_status` until `awaiting_approval`.
- Check the same run with `get_report_status` without approving it.
- Approve the run with `approve_report`, then poll `get_report_status` until `published` and `finished: true`.

I created a test account (`Step 13 Admin`, `step13.admin.20261226@example.com`) for this test, which created a fresh personal company with no orders. Its first report (`fd160759-9be9-4941-95ea-33d24eb3f527`) correctly completed with zero totals and remains waiting for approval. I seeded the demo sales data into that company with `npm run seed -- --production oQwbwPErumEoC3JK2W6gpT0ErOuPso4M`. The next report, `4bc6c684-a4ac-43b9-8ea7-ccc819cbc744`, reported 84 orders, total revenue 9,219,300 and average order value 109,753.57. After `approve_report`, the Workflow instance was verified with `npx cf workflows instances get 4bc6c684-a4ac-43b9-8ea7-ccc819cbc744 --workflow-name learn-mcp-step-13-generate-sales-report`: status `complete`, all six steps successful, final status `published`, with the `reports` row showing `status = published`, `current_step = published`, `approved_by_user_id` set and `published_at` populated. The database also confirmed the same 2025 order count and revenue.

Screenshots are saved in `screenshots/` as `claude1.png`–`claude5.png` and `chatgpt1.png`–`chatgpt14.png`.

The retry test was planned as a temporary first-attempt failure in the `compute report totals` step (`if (ctx.attempt === 1) throw new Error(...)`) followed by a deploy and `cf workflows instances get` to see the failed attempt and the retry. No temporary failure change or retry test result is present in the folder yet.

## Practice

Practice: skipped — I will attempt the practice questions before submitting.

## Form submission

Skipped — I have not submitted the bootcamp Google form for this step yet.

## Reflection:

- What I learned: Cloudflare Workflows keeps a year-end report durable as named saved steps inside the same Worker; `step.waitForEvent` lets the run wait for a manager's `report-approval` event without using CPU, and retries mean every step needs an idempotent write keyed by `(org_id, report_id)` plus a fresh D1 authority check before publish.
- What was hard and how I got past it: I hit the 10-Hyperdrive-config limit and freed the step-08 pair, matched `compatibilityDate` to the pinned Workers runtime, handled Miniflare reporting a waiting instance as running while the saved row was `awaiting_approval`, and kept the Workflow retry-safe across page reads, refusals and publication.
- What I will learn next on my own: I will learn step 14's MCP Tasks extension and how to run the temporary failed-step retry test in the deployed Workflow so I can watch a failed attempt and its successful retry in `cf workflows instances get`.
