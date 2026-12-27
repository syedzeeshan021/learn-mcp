# Step 15 notes: Events

Live server: https://learn-mcp-step-15.learn-mcp-step-15-and-onwards.workers.dev/mcp
Route: On my own
Hours: at home 3 h (total 3 h)
Defence video: not recorded yet

## What I built and how to run it

I copied step 14 into `step-15-events/` and set it up as an independent step on its own Cloudflare account (`learn-mcp-step-15 and onwards`, account id `2a965636f588d0c21a519a1f294e6861`), so earlier steps keep their D1 databases and Hyperdrive configs. The new Worker is `learn-mcp-step-15`, deployed at `https://learn-mcp-step-15.learn-mcp-step-15-and-onwards.workers.dev/mcp` (version `0474a814-d06c-4414-8b04-1858b1b6bed8`).

**Own resources.**

- D1 auth database: `learn-mcp-step-15-auth` (`3dcfc74c-a71e-4227-b1f7-408f6c2585d4`), with the three auth migrations applied locally and remotely.
- KV namespace: `learn-mcp-step-15-cache` (`fe46a224bacf4203a8f3ac7d1f9daf7e`).
- Hyperdrive configs (query caching off, origin user `stockroom_app`): `learn-mcp-step-15` (`ba7b86d2acd4461f8a3b3e68e1aee7b9`) and `learn-mcp-step-15-enterprise` (`bae63268e89b458ca239a1918724f5d7`), pointing at the new Neon branch host `ep-lucky-glade-bnrzmiz7-pooler.c-10.us-east-2.aws.neon.tech` (`neondb`, `step10_shared_dev`, `step10_enterprise`, `step10_enterprise_dev`).
- Queues: `learn-mcp-step-15-order-imports`, `learn-mcp-step-15-order-imports-dlq`, `learn-mcp-step-15-events`, `learn-mcp-step-15-events-dlq`.
- Durable Objects: `UserState` and the new company-scoped `EventsState`.
- Workflow: `learn-mcp-step-15-generate-sales-report`.
- Scheduled trigger: every minute (`* * * * *`) to sweep pending outbox rows.

**Events added.** Two event types are defined in `src/events/schema.ts` with strict Zod payload schemas, small payloads and JSON Schema descriptors for `events/list`:

- `order.created`: `{ orderId, customerName, orderDate, total }`. Fired when `create_order` (and `submit_draft`) commits an order. It carries no email, address, phone or line-item data.
- `sales.threshold_reached`: `{ month, total, threshold }`. Fired once per company/month/threshold when a new order moves that month's sales from below the company's `sales_threshold` to at or above it. `0` disables the alert, and the default threshold is 10000.

**Database and outbox.** `db/migrations/0017_events.sql` adds `event_outbox` with forced row-level security on `org_id`, a unique `event_id` per company, and a unique `(org_id, event_type, dedupe_key)` constraint. I applied it with `npm run migrate:all` and `npm run migrate:all -- --production` to both the shared and enterprise databases.

`createOrder` in `src/sales/create-order.ts` writes the event rows inside the same transaction as the order and its lines. A rolled-back order leaves no outbox row. After commit, the tool publishes `{ envelope, outboxId }` messages to `learn-mcp-step-15-events`; if the queue send fails, `queued_at` stays null and the scheduled sweeper retries it. The queue consumer in `src/events/consumer.ts` re-checks the tenant envelope with `resolveBackgroundTenant`, loads the row under `withTenant`/RLS, delivers only to that company's webhook subscribers, re-checks each subscriber's membership, and marks the row dispatched. Duplicate queue delivery is ignored once dispatched, and every occurrence has a stable `eventId`.

**Events extension and fallback.** `src/server.ts` advertises `io.modelcontextprotocol/events` alongside Tasks and registers custom handlers for `events/list`, `events/poll`, `events/subscribe` and `events/unsubscribe` (implemented in `src/events/protocol.ts`). Poll and webhook delivery are advertised; `events/stream` push is not advertised because the stateless handler cannot hold a per-subscription SSE stream open. Webhook callbacks are validated in `src/events/url.ts` (HTTPS only, no credentials, no localhost/local hostnames or private/loopback/link-local/multicast/reserved IP literals), re-validated at delivery time, and called with `redirect: "manual"` and a timeout. Deliveries follow Standard Webhooks signing (`src/events/webhook.ts`).

`list_recent_events` (`src/events/recent.ts`, registered in `src/server.ts`) is the fallback tool for clients without Events support. It takes optional `event_name` (`order.created` or `sales.threshold_reached`) and `limit` (1–50, default 20), returns the same occurrence shape (`eventId`, `name`, `timestamp`, `data`) as poll/webhook delivery, scoped to the signed-in company through `withTenant`/RLS, with read-only annotations.

**Tasks and widgets example.** `skills/monthly-sales-review/SKILL.md` now includes a **Reacting to events** section with example flows:

- `sales.threshold_reached` -> `get_company_settings` -> `generate_sales_report` (Tasks-capable clients, opens TaskStatus widget) or `start_sales_report` + `get_report_status` fallback, or `get_sales_summary` (Sales chart) and `list_orders` (Orders table) for immediate widgets.
- `order.created` -> `list_orders` with `order_id` (Orders table), without calling `create_order` again.

Event descriptions in `src/events/schema.ts` also name the follow-up tools and widgets. `NOTES.md` records the example flow below.

**Commands I ran.**

```powershell
npm install
npm run typecheck
npm run migrate:all
npm run migrate:all -- --production
npx vitest run test/events-schema.test.ts test/events-url.test.ts test/query-audit.test.ts test/events-emission.test.ts
npx vitest run test/skills.test.ts test/events-schema.test.ts
npx vitest run test/tenancy/isolation.test.ts -t "covers every registered tool"
npm run verify-email -- step15.admin.20261227@example.com
npm run seed -- --production K4U46IDGBhUi5RXiICn498MM4CG10B2l
npm run deploy -- --secrets-file <temporary secrets file>
```

The temporary secrets file was deleted after deploy. `.dev.vars` and the temporary Hyperdrive JSON files are git-ignored; `.dev.vars.example` contains placeholders only.

**Deployment check.** `npm run deploy` uploaded `learn-mcp-step-15`, reconciled `EventsState` and `UserState`, started the Workflow and queue consumers, and registered the event queue, DLQ and scheduled trigger. An unauthenticated `POST /mcp` returned `401` with the OAuth `WWW-Authenticate` header.

**Test results.**

- `npm run typecheck` passed.
- Events/schema/url/query-audit suite: 39 tests passed.
- Skills + events-schema suite: 18 tests passed.
- Tenancy registered-tool coverage test: passed.
- Full `npm test` run: 32 of 33 test files passed and 288 of 289 tests passed. The one failure was `test/create-order.test.ts > refuses the same product twice` (`expected 86 to be 85`): `test/draft-tools.test.ts` also writes an order for the shared demo company during parallel runs, so the demo order count changes mid-test (the same known parallel-test interference noted in step 14). Rerunning `npx vitest run test/create-order.test.ts` alone passed 4/4.

**Test account and manual trigger evidence.**

- Created and verified test admin `Step 15 Admin` (`step15.admin.20261227@example.com`) in the step-15 D1 database. Its company is `K4U46IDGBhUi5RXiICn498MM4CG10B2l`; I seeded it with the demo data (`npm run seed -- --production ...` copied 11 customers, 5 categories, 9 products, 84 orders and 247 order items).
- In AITOPIA I triggered `order.created` with `create_order` (`ayesha.khan@example.com`, `2026-12-27`, 1 x Desk Lamp): order `WEB-20261227-8712afea`, total `3200`; the newest `order.created` event carried the matching order ID, customer name, date and total.
- I set `sales_threshold` to `1`, created an order for an empty month (`2027-01-15`, Desk Lamp): order `WEB-20270115-9a5b6bbd`, total `3200`; the `sales.threshold_reached` event was `{ month: "2027-01", total: 3200, threshold: 1 }` with event ID `sales.threshold_reached:K4U46IDGBhUi5RXiICn498MM4CG10B2l:2027-01:1.00`.
- I reset `sales_threshold` to `10000`; the database showed both orders, three outbox events (`order.created` x2 and `sales.threshold_reached` x1) and settings `{ currency: "USD", fiscalYearStartMonth: 1, salesThreshold: 10000 }`.
- In Claude.ai, `list_recent_events` initially returned no recent events before any orders existed, then returned the same 3 events (newest first) after AITOPIA created them. This confirmed the fallback tool reads the same outbox as poll/webhook delivery.

## My decisions

- **One Durable Object per company** (`EventsState`, named `org:<orgId>` with `tenantObjectName(tenant, "company")`) holds subscriptions and the last threshold sent per month.
  - **Why:** both events are company-wide. One object gives the consumer one place to list subscribers for fan-out and one place to record the last threshold sent, without scanning every member.
  - **Trade-off:** this object holds every member's subscriptions, so it must stay strictly tenant-scoped. Its name comes only from the verified company ID, never from tool input, and no tool exposes another member's subscriptions. The alternative was storing subscriptions in each user's `UserState` Durable Object, which isolates each person's state more naturally but makes company-wide events (`order.created`, `sales.threshold_reached`) find every subscribed user first.
- **Transactional outbox plus queue:** `order.created` and `sales.threshold_reached` are written in the same transaction as the order, then published through a queue after commit. This keeps a slow subscriber out of `create_order`, prevents a rolled-back order from sending an event, and lets the scheduled sweeper retry a failed post-commit send.
- **Duplicate prevention:** stable deterministic `eventId`s, unique outbox keys, and the consumer's `dispatched_at` check handle duplicate queue delivery; webhook deliveries also get a fresh `webhook-id` per message and Standard Webhooks HMAC signatures. Threshold events use `month:threshold` dedupe keys so they fire once per company/month/threshold.
- **Why `events/stream` push is not advertised:** the deployed stateless `createMcpHandler` cannot hold a per-subscription SSE stream open; I advertised only the delivery modes implemented (`poll`, `webhook`) rather than promising push. The client support matrix lists Claude web/Desktop with no Events support, Claude Code with poll/push, and ChatGPT with webhook-only support; the fallback `list_recent_events` works in clients without Events today.
- **Security:** webhook URLs are checked in the Worker itself for HTTPS, credentials, local/private hostnames and IP ranges, with `redirect: "manual"`; the consumer re-checks membership before every send and drops removed subscribers without sending them events. Payloads stay minimal and are returned as data, not instructions.

## Setup notes

- Worker `learn-mcp-step-15` runs on its own Cloudflare account (`learn-mcp-step-15 and onwards`) with its own D1, KV, queues and Hyperdrive configs, so earlier steps remain live.
- The Cloudflare CLI uses the `second-account` auth profile bound to `F:\learn-mcp\step-15-events`; the account id is pinned in `cloudflare.config.ts`.
- Local development and tests use the step-15 Neon branch through `.dev.vars` (git-ignored) and the `HYPERDRIVE` / `HYPERDRIVE_ENTERPRISE` local connection strings.

## Event state decision (step 15 prompt 4)

I chose **one Durable Object per company** (`EventsState`, named `org:<orgId>` with the tenant helper from the verified company ID) to hold event subscriptions and the last threshold sent for each month.

- **Why:** both events are company-wide. `order.created` notifies everyone in the company who subscribed, and `sales.threshold_reached` is a single company/month fact that must fire once. One company object gives the queue consumer one place to list subscribers for fan-out and one place to record the last threshold sent, without scanning every member.
- **Trade-off:** this object holds every member's subscriptions, so it must stay strictly tenant-scoped. Its name comes only from the verified company ID (never tool input), a subscription belongs to the company's object, and no tool exposes another member's subscription. The alternative was keeping subscriptions in each user's `UserState` Durable Object, which isolates each person's state more naturally but makes a company-wide event (`order.created` or `sales.threshold_reached`) find every subscribed user first.
- **Delivery authorization:** every outbox row and queue message carries the step 7 tenant envelope (`orgId`, `userId`, `requestId`). The consumer re-checks the company and, before each webhook send, re-checks the subscriber's current membership; a removed subscriber is dropped without sending the event.

## Outbox and delivery

- `db/migrations/0017_events.sql` adds `event_outbox` with forced row-level security by `org_id`, unique `event_id`, and a unique `(org_id, event_type, dedupe_key)` constraint so a threshold crossing fires once per company/month/threshold.
- `createOrder` writes `order.created` and, when a month crosses the company's `sales_threshold`, `sales.threshold_reached` in the same transaction as the order. A rolled-back order writes no outbox row.
- After commit, the server sends `{ envelope, outboxId }` messages to the `learn-mcp-step-15-events` queue (DLQ `learn-mcp-step-15-events-dlq`). If the send fails, `queued_at` stays null and the scheduled sweeper retries pending rows. The consumer marks an outbox row dispatched before acking, so duplicate queue delivery is ignored; every occurrence also has a stable `eventId`.
- Webhook deliveries are signed with Standard Webhooks (`v1,` HMAC-SHA256) and use `redirect: "manual"`. Callback URLs are checked in the Worker: HTTPS only, no embedded credentials, and no localhost/local hostname or private/loopback/link-local/multicast IP literal.
- `events/poll` reads the outbox after an opaque cursor, supports `maxAgeMs`/`maxEvents`/`hasMore`/`truncated`, and `list_recent_events` reads the newest rows directly for clients without Events.

## Example flow: an event leads to a report task or a widget

The server does not run tools from an event. The model receives the event occurrence, treats the payload as data, and then calls an ordinary tool; the tool call keeps the normal signed-in company authorization.

**Threshold flow.** Suppose the company's `sales_threshold` is `100` and its currency is `USD`. Two orders of `60` in `2026-12` cross the threshold, so the outbox contains:

```json
{
  "eventId": "sales.threshold_reached:<orgId>:2026-12:100.00",
  "name": "sales.threshold_reached",
  "data": { "month": "2026-12", "total": 120, "threshold": 100 }
}
```

A client receives it through `events/poll` with its cursor or through its `events/subscribe` webhook. The model then:

1. Calls `get_company_settings` for the currency and threshold context.
2. **Report task:** on a Tasks-capable client, calls `generate_sales_report` with `year: 2026`. The tool returns a `taskId` and opens the **TaskStatus** widget (`ui://widgets/task-status.html`); the model follows `tasks/get` and can answer `input_required` with `tasks/update`. Without Tasks support it calls `start_sales_report` and then `get_report_status`.
3. **Immediate widgets:** alternatively or in addition, calls `get_sales_summary` with `groupBy: "month"` to open the **Sales chart** widget (`ui://widgets/sales-chart.html`), and calls `list_orders` with `from: "2026-12-01"` and `to: "2026-12-31"` to open the **Orders table** widget (`ui://widgets/orders-table.html`).

**Order flow.** An `order.created` occurrence with `{ "orderId": "WEB-...", "customerName": "Sana Malik", "orderDate": "2026-12-27", "total": 1234.50 }` leads the model to call `list_orders` with `order_id: "WEB-..."`, which opens the **Orders table** widget for that saved order. It must not call `create_order` again from the event.

The shared `monthly-sales-review` skill includes both example flows so the model has the reaction procedure, and each event's `events/list` description names the follow-up tools and widgets.

## Trigger each event and confirm it arrived

1. Connect `https://learn-mcp-step-15.learn-mcp-step-15-and-onwards.workers.dev/mcp` in Claude or ChatGPT and sign in; this creates your company in the step-15 D1 database. Find its id:

   ```powershell
   node .\node_modules\cf\bin\cf d1 query 3dcfc74c-a71e-4227-b1f7-408f6c2585d4 --sql "SELECT id, name FROM organization"
   ```

   Copy the demo sales data into that company on the production branch if it has none yet:

   ```powershell
   npm run seed -- --production <company-id>
   ```

2. **`order.created`:** in Claude/ChatGPT call `create_order` with `customer_email: "ayesha.khan@example.com"`, an order date such as `2026-12-27`, and `items: [{"product_name":"Desk Lamp","quantity":1}]`. Then call `list_recent_events` with `{"event_name":"order.created","limit":5}`: the newest event has the new `orderId`, `customerName`, `orderDate` and `total` (no email or address).

3. **`sales.threshold_reached`:** an admin calls `update_company_settings` with `{"sales_threshold":1}`, then calls `create_order` with an order date in a month that has no earlier orders (for example `2027-01-15`) and a product such as `Desk Lamp`. Confirm with `list_recent_events {"event_name":"sales.threshold_reached","limit":5}`: the payload is `{ "month": "2027-01", "total": <order total>, "threshold": 1 }`. The event fires once per company/month/threshold; use another empty month (or change the threshold) to trigger it again. `sales_threshold: 0` turns the alert off; set it back to `10000` when finished.

`list_recent_events` reads the same outbox rows as `events/poll` and webhook delivery, so the `eventId` and payload match whichever delivery mode a client uses. An Events-capable client can instead poll with a cursor or subscribe by webhook before creating the order.

## Client testing and support status

- **Claude.ai:** no Events extension support is listed in the client support matrix; the rest of the server works and the `list_recent_events` fallback returned the empty baseline before the triggers and then the 3 outbox events after they were created.
- **AITOPIA:** used to trigger both events through the deployed connector and confirm the returned event data.
- **ChatGPT (custom MCP server):** tested with the deployed connector; the client support matrix lists webhook-only Events support, and the `list_recent_events` fallback was used to trigger/confirm the events. Screenshots are saved in `screenshots/chatgpt1.png` through `chatgpt16.png`.

## Screenshots

- Claude.ai testing screenshots: `screenshots/claude1.png` through `screenshots/claude5.png` (5 files), covering the deployed step-15 connector and the `list_recent_events` fallback.
- ChatGPT custom MCP server testing screenshots: `screenshots/chatgpt1.png` through `screenshots/chatgpt16.png` (16 files), covering the step-15 testing flow and event results.
- These files are saved in the `screenshots/` folder of `step-15-events/` and are part of the submitted folder.

## Practice

Practice: skipped — I will attempt all fifteen practice questions at the end before final submission.

## Form submission

Skipped — I am not submitting the bootcamp form step by step; I will submit once at the end.

## Reflection:

- What I learned: MCP Events combines capability negotiation, poll/webhook delivery, stable event IDs and cursors with a transactional outbox and a queue, and a company-scoped Durable Object keeps subscription and threshold state isolated per tenant.
- What was hard and how I got past it: the pinned Workers runtime rejected `2026-12-27` until I used `2026-12-21`, `npx` mangled the Hyperdrive JSON body and exposed the password in its notice, and local queue tests auto-consumed messages; I used the local `cf` binary directly, reset the compatibility date, and made consumer tests inject a fake fetch with direct order creation.
- What I will learn next on my own: I will explore Events push/SSE streaming and ChatGPT webhook subscriptions, and practise reading the client support matrix before promising a delivery mode.
