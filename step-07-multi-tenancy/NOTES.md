https://learn-mcp-step-07.syedzeeshan021.workers.dev/mcp

# Step 07 notes

Multi-tenancy: one tenant context per request from the verified token, shared
schema with row-level security for most companies, a dedicated Neon database
for the enterprise tier, and a browser company picker for a user in two
companies. Written 18 December 2026.

## Environment

| What | Name | Where |
| --- | --- | --- |
| Worker | `learn-mcp-step-07` | `https://learn-mcp-step-07.syedzeeshan021.workers.dev` (deployed version `3778d8dc-7a1e-474b-b988-717933660f8b`, 2026-12-17T08:01:42Z) |
| MCP endpoint | `/mcp` | `https://learn-mcp-step-07.syedzeeshan021.workers.dev/mcp` |
| Auth database (D1) | `learn-mcp-step-07-auth` | `5f86c59a-b6a2-47d6-a31f-25b9ca1350da` |
| Shared business database (Neon) | production branch `step-07` | through `HYPERDRIVE` (`learn-mcp-step-07`, `00c8cd8078de4f17b642da3123ab4d81`) |
| Enterprise business database (Neon) | production branch `step-07-enterprise` | through `HYPERDRIVE_ENTERPRISE` (`learn-mcp-step-07-enterprise`, `041ac21be9574eb7b69098623c1d4a1b`) |
| Tenant cache (KV) | `TENANT_CACHE` | `262d7267dfea4826b8705fe6a5d6e426`; settings cached under `org:<orgId>:settings` |

## Deployed demo

| Company | Org ID | Tier and binding | People | Marker order |
| --- | --- | --- | --- | --- |
| Northwind Traders | `As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2` | `shared` → `HYPERDRIVE` | `aisha@stockroom.test` (admin) | `NORTHWIND-ONLY-0001` |
| Globex Retail | `99wIG1hfDkojjpmmWArwEesb25hhDRKM` | `enterprise` → `HYPERDRIVE_ENTERPRISE` | `marco@stockroom.test` (admin), `aisha@stockroom.test` (member) | `GLOBEX-ONLY-0001` |

Each production branch has 85 orders, including its own marker order and none
of the other company's. The demo account password is kept out of the repo.

- `TENANCY.md` is the tenancy decision record, tests and deployed-demo design.
- `DEMO.md` is the copy-paste prompt playbook for Claude and ChatGPT, the
  reconnect and picker loop check, and the "which database" confirmation.

## Which database did each company reach?

- Northwind (`As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2`): 85 orders in the shared
  branch `learn-mcp-step-07`, 0 in `learn-mcp-step-07-enterprise`; newest
  `NORTHWIND-ONLY-0001` (Imran Qureshi).
- Globex (`99wIG1hfDkojjpmmWArwEesb25hhDRKM`): 0 orders in the shared branch,
  85 in `learn-mcp-step-07-enterprise`; newest `GLOBEX-ONLY-0001` (Sana Malik).
- With no tenant set, both branches show 0 orders as `stockroom_app` (row-level
  security).
- Confirmed with `npm run which-database -- <orgId>` and the D1 `tenants` rows
  (`shared`/NULL for Northwind, `enterprise`/`HYPERDRIVE_ENTERPRISE` for
  Globex); full output is in `DEMO.md`.

## Evidence and what is still to do

Captured in `screenshots/`: Aisha in Globex (member) listing companies and
orders in both Claude and ChatGPT, the member settings change being refused in
both, the cross-company order `NORTHWIND-ONLY-0001` returning zero rows in
both, and the picker listing Globex Retail and Northwind Traders in Claude.

Still to capture in both Claude and ChatGPT (see `DEMO.md` for the prompts):
Aisha in Northwind as admin (orders, admin settings change and read-back,
`GLOBEX-ONLY-0001` refused), Marco in Globex as the second user (own orders,
cross-company refusal, admin settings change), and the reconnect round trip
Globex → Northwind → Globex through `/choose-company` on the deployed server
with no loop.

By hand:

- Replace the Worker secret `BETTER_AUTH_SECRET` in your own terminal
  (`npx cf workers secrets update BETTER_AUTH_SECRET` after generating a value);
  this invalidates existing sessions, so do it before the final screenshot pass
  and reconnect the clients.
- On 18 December the `step-07-enterprise-dev` owner connection string in
  `ENTERPRISE_DEV_DATABASE_URL` was refreshed to the branch's current host.
  `npm run set-role-password` then set the connector role password on both
  dev branches (the script now updates both `DEV_DATABASE_URL` and
  `ENTERPRISE_DEV_DATABASE_URL` by default). `test/tenancy/isolation.test.ts`
  and `test/tenant-router.test.ts` passed (34 tests), and the full suite passed
  (171 tests in 17 files); `npm run typecheck` also passed.
- `BETTER_AUTH_SECRET` in `.dev.vars` was checked without printing it: present,
  not a placeholder, 64 hex characters (64 bytes), so it passes the 32-byte
  rule. No secrets were rotated locally. Replacing the deployed Worker's
  `BETTER_AUTH_SECRET` secret remains a separate manual Cloudflare step.

## Reflection

- **What I learned:** A multi-tenant MCP server has to take the company from the verified token and re-check membership and role on every request, because a token outlives a role change or removal. The same tool code can serve a shared database with row-level security and an enterprise company's own database when one tenant router chooses the connection and every tool just calls the tenant helper.
- **What was hard and how I got past it:** Proving that the company picker would not loop once deployed, and proving which database each company's queries reached, was harder than writing the tools. I worked through the sign-in and authorize redirects, added a guard and test for a `next` that pointed back at the picker, and checked the routing with marker orders, the `which-database` script and the D1 `tenants` rows instead of trusting the UI alone.
- **What I will learn next on my own:** How to keep the same tenant context flowing through background work, such as Durable Objects, queues and Workflows, and how the workflow and task steps carry the company and re-check authority before a consequential action.
