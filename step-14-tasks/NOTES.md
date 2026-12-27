# Step 14 notes: Long-Running Work with Tasks

Live server: https://learn-mcp-step-14.syedzeeshan021.workers.dev/mcp
Route: On my own
Hours: at home 6.75 h (total 6.75 h)
Defence video: not required for step 14

## What I built and how to run it

I copied step 13 into `step-14-tasks/` and set it up as its own step. The Worker is `learn-mcp-step-14`, deployed at `https://learn-mcp-step-14.syedzeeshan021.workers.dev` (version `cc768841-590b-4504-9e27-a9de978ea77f`).

**Own resources.** The step has its own D1 auth database `learn-mcp-step-14-auth` (ID `841507a6-86e8-45dd-8127-8e9976383469`), with `0001_auth.sql`, `0002_tenants.sql` and `0003_sso.sql` applied locally and remotely. Its KV namespace is `learn-mcp-step-14-cache` (ID `b0c2d70750be4e4a8859b566971f4808`). Its queues are `learn-mcp-step-14-order-imports` and `learn-mcp-step-14-order-imports-dlq`. Its two Hyperdrive configs have query caching off: `learn-mcp-step-14` (ID `a33f01d4d86b4473a5fc6bad113021ca`) and `learn-mcp-step-14-enterprise` (ID `fedd33faa2b44f418a17f7d6dc39c7f1`). The business database is the copied Neon branch with `neondb`, `step10_shared_dev`, `step10_enterprise` and `step10_enterprise_dev`. The `.dev.vars` file is git-ignored and holds the new branch URLs, the connector password, local Hyperdrive strings and a new `BETTER_AUTH_SECRET`.

**Migration.** `db/migrations/0016_report_tasks.sql` adds `awaiting_confirmation` and `cancelled` to the report status check, adds `report_months` (default 12, range 1 to 36) and adds `cancel_reason`. I applied migrations with `npm run migrate:all` and `npm run migrate:all -- --production`; both dev and production databases applied `0016_report_tasks.sql`.

**Workflow.** `GenerateSalesReportWorkflow` in `src/reports/workflow.ts` now:

1. Authorises the request, checks membership and creates/updates the `reports` row.
2. For reports over 12 months, marks the row `awaiting_confirmation`, waits for the `report-confirmation` event with `step.waitForEvent` and a 24-hour timeout, then re-checks that the starter is still a member. A timeout, mismatch or declined answer cancels the run with a clear reason.
3. Reads orders in pages using keyset pagination. The page query now covers the requested number of months, and each page updates `pages_read`, `orders_read` and `current_step`.
4. Computes totals by month, product and customer in integer cents, saves the report, waits for manager approval with `step.waitForEvent` (`report-approval`, 7 days), then publishes or expires/refuses as in step 13.

**Tasks extension.** `src/reports/tasks.ts` adds:

- `generate_sales_report` as a task tool with inputs `year` and optional `months` (1 to 36, default 12). It checks that the client declares `io.modelcontextprotocol/tasks`, starts the Workflow instance with `id = runId`, and returns a task handle (`resultType: "task"`, `taskId = runId`, `working`, timestamps, TTL and poll interval) immediately. The task ID is also the Workflow instance ID and `reports.report_id`.
- `tasks/get` to read the durable Neon row plus the live Workflow instance status. It maps active states to `working`, awaiting confirmation to `input_required` with an `elicitation/create` form, finished outcomes to `completed` with the saved summary as the result, failures to `failed` and cancellations to `cancelled`. It returns `inputRequests` for the 18-month confirmation and includes the current step and pages/orders read in `statusMessage`.
- `tasks/cancel` to mark the report `cancelled` with a reason and call `WorkflowInstance.terminate()`.
- `tasks/update` to accept or decline the confirmation response. It checks that the task belongs to the caller's company, that the starter is still a member and that the caller is the starter. A removed starter cancels the waiting task with a clear reason; a declined answer cancels and terminates it; an accepted answer sends the confirmation event to the Workflow.

The step 13 fallback tools remain: `start_sales_report`, `get_report_status` and `approve_report`. `start_sales_report` remains year-only and both start paths share `startReportRun`.

**TaskStatus widget.** `widgets/task-status/` adds an MCP Apps widget built as `ui://widgets/task-status.html`. It reads the task ID from `generate_sales_report`, polls `get_report_status` every 2 seconds, shows a progress bar, current Workflow step and waiting/error states, and displays the saved report totals, top products, top customers and monthly totals when available. `generate_sales_report` is linked to it through `_meta.ui.resourceUri`.

**New/updated files.** New: `db/migrations/0016_report_tasks.sql`, `src/reports/tasks.ts`, `widgets/task-status/index.html`, `widgets/task-status/main.tsx`, `widgets/task-status/style.css`, `test/sales-report-tasks.test.ts`. Updated: `src/server.ts`, `src/widgets.ts`, `src/reports/schema.ts`, `src/reports/store.ts`, `src/reports/status.ts`, `src/reports/workflow.ts`, `test/helpers.ts`, `test/widgets.test.ts`, `test/no-tier-in-tools.test.ts`, `test/tenancy/isolation.test.ts`, `cloudflare.config.ts`, `db/migrations/0015_reports.sql` (inherited from step 13).

**Commands and results.**

```powershell
npm install
npm run migrate:all
npm run migrate:all -- --production
npm run typecheck
npx vitest run test/sales-report-tasks.test.ts
npx vitest run test/widgets.test.ts
npm test
npm run deploy -- --secrets-file <temporary-secrets-file>
```

- `npm run migrate:all` and `npm run migrate:all -- --production` applied `0016_report_tasks.sql` to the dev and production databases.
- `npm run typecheck` passed.
- `npx vitest run test/sales-report-tasks.test.ts` passed 8/8 tests.
- `npx vitest run test/widgets.test.ts` passed 3/3 tests.
- A full `npm test` run passed 29 of 30 files (263/264 tests). The one failure was the existing `test/create-order.test.ts` sharing the demo company with `test/draft-tools.test.ts` during parallel runs; `test/create-order.test.ts` passes 4/4 on its own.
- `npm run deploy -- --secrets-file <temporary file>` deployed `learn-mcp-step-14` with its Workflow, D1, KV, queue and Hyperdrive bindings. The temporary secrets file was deleted after deploy. `POST /mcp` without a token returned `401` with the OAuth `WWW-Authenticate` challenge.

To run locally: `npm run dev`. To watch deployed Workflow runs from `step-14-tasks`:

```powershell
node .\node_modules\cf\bin\cf workflows instances list --workflow-name learn-mcp-step-14-generate-sales-report
node .\node_modules\cf\bin\cf workflows instances get <run-id> --workflow-name learn-mcp-step-14-generate-sales-report
```

## My decisions

- I kept step 13's report structure and made step 14 a separate Worker with its own D1, KV, queues, Workflow name, Hyperdrive configs and Neon branch so earlier steps stay independent.
- I stored task state in the existing Neon `reports` row and used the Workflow instance ID as the task ID, so any stateless Worker copy can answer `tasks/get`, `tasks/cancel` and `tasks/update` without in-memory task state.
- I made `generate_sales_report` strict about client capability: it returns the explicit `io.modelcontextprotocol/tasks` error and never returns a task handle to a client that did not declare support.
- I added `months` (1 to 36) to the task tool so a report can cover more than one year; values over 12 require confirmation. I kept `start_sales_report` year-only so clients without Tasks support do not get stuck waiting for a confirmation they cannot answer.
- Cancellation marks the report `cancelled` with a clear reason before terminating the Workflow, so a cancelled run cannot later publish. The owner or a company admin may cancel.
- Confirmation is checked both in `tasks/update` and again inside the Workflow after the event; the starter's current membership is checked at answer time, and a removed starter cancels the waiting task with a clear reason.
- The TaskStatus widget polls the existing `get_report_status` tool through the MCP Apps host, which keeps the widget compatible with clients that do not expose raw Tasks methods, and it also accepts status results forwarded by the host.
- I set `compatibilityDate` to `2026-12-21`, the newest date accepted by the pinned Workers runtime; `2026-12-25` was rejected by the runtime. I also freed Cloudflare resource slots by deleting older graded resources and rotated the connector password after setup.

## Tenant isolation

- Every report and task lookup runs through `withTenant`, which applies forced row-level security. `getReportTask` and `getReportStatusDetails` filter by `org_id` and the owner's user ID; an admin of the same company may read a task, but another company gets the same opaque “No report task with that ID” error as a missing task.
- `tasks/cancel` checks company, owner or admin role. `tasks/update` checks company, owner and the starter's current membership in D1. No tool accepts a company or user ID from model input.
- `test/sales-report-tasks.test.ts` includes `refuses a task ID from another company on tasks/get, tasks/cancel and tasks/update`, which verifies all three methods refuse a company B token against company A's task and leave the owner's task unchanged.
- `test/tenancy/isolation.test.ts` covers cross-company isolation across tools, including the new `generate_sales_report` tool.

## Authority at run time

- The Workflow re-checks the starter's membership with `resolveBackgroundTenant` in its steps and again after the confirmation event. The existing publish step re-checks the approver's admin role and the starter's membership before publishing.
- `test/sales-report-tasks.test.ts` includes `cancels a waiting task when its user was removed before answering`: the starter is removed while the 18-month task waits in `input_required`; the admin's answer triggers cancellation, the Workflow is terminated, and the task is `cancelled` with a reason containing “no longer a member of this company”.
- The same test file verifies that cancelling a task terminates its Workflow run and that the `reports` row becomes `cancelled`.

## Testing in Claude and ChatGPT

I created a test admin account `Step 14 Admin` (`step14.admin.20261226@example.com`) and used its personal company `M8sKLRX61E4QLfyoKjeYMMKarLshlHkD` with seeded demo sales data (84 orders for 2025).

**Claude (claude.ai).** I connected the deployed server as the `learn-mcp-step-14` connector and tested the fallback flow. `start_sales_report` returned run `eea1b81f-1186-4f35-82af-96b0b8df2516` with status `queued`; `get_report_status` showed progress and the saved report; `approve_report` sent approval; `get_report_status` then returned `published` with 84 orders, total revenue 9,219,300 and average order value 109,753.57. The saved report shows Standing Desk as the top product (60 units, 4,080,000), Sana Malik as the top customer (9 orders, 1,133,500), April and October as the best months (861,950 each) and February as the weakest month (640,450). I verified the production `reports` row and Workflow instance for this run: all steps succeeded, `status = published`, `current_step = published` and `approved_by_user_id` was set.

**ChatGPT (custom MCP server).** I connected the same `/mcp` URL as `learn-mcp-step-14` and tested the fallback flow there too. Run `e1b05933-2b62-4e66-a813-c8a97db83179` completed and is `published` in the production `reports` table with the same 84 orders, total revenue 9,219,300 and average order value 109,753.57.

**Tasks extension support in these clients.** Both clients in my testing did not declare `io.modelcontextprotocol/tasks`. Calling `generate_sales_report` with year 2025 and with year 2025 and months 18 returned the server error: “This client did not declare the MCP Tasks extension (io.modelcontextprotocol/tasks), so generate_sales_report cannot return a task handle. Use start_sales_report and get_report_status instead.” No task was created and no confirmation form appeared in these clients. The TaskStatus widget is built and its resource and tool link are covered by tests; I could not see the widget or task cancellation UI in these clients because they did not support Tasks. The client support limitation is recorded here as the checklist allows.

Screenshots are in `screenshots/` as `claude1.png` through `claude8.png` and `chatgpt1.png` through `chatgpt12.png`. They show the fallback start/status/approve flow and the Tasks capability errors for `generate_sales_report`.

## Practice

Practice: skipped — I will attempt the practice questions before final submission.

## Form submission

Skipped — I have not submitted the bootcamp Google form for this step yet.

## Reflection:

- What I learned: The MCP Tasks extension needs capability negotiation and durable state; I mapped each task ID to both a Cloudflare Workflow instance and a Neon report row, used `tasks/get` for status and results, used `tasks/update` with an elicitation form for the 18-month confirmation, and terminated the Workflow on cancellation.
- What was hard and how I got past it: Keeping task state correct across stateless requests and the pinned MCP SDK required explicit request schemas for `tasks/get`, `tasks/cancel` and `tasks/update`, careful handling of `inputResponses`, and a durable confirmation/authority check. I also had to fix the Workers compatibility date, rotate the connector password, free Cloudflare resource slots and verify the deployed reports in the production database.
- What I will learn next on my own: I will learn how to test Tasks and the TaskStatus widget in a Tasks-capable client, and I will continue with the next step on Events.
