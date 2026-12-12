https://learn-mcp-step-06.syedzeeshan021.workers.dev/mcp

# Step 06 notes

Production data access on Neon: Hyperdrive, branches, least-privilege roles and
row-level security. Written 12 December 2026.

## Environment

| What | Name | Where |
| --- | --- | --- |
| Worker | `learn-mcp-step-06` | `https://learn-mcp-step-06.syedzeeshan021.workers.dev` (deployed, version `8cbbe225-ffbe-4e2f-a162-02934d1cbb9c`, 100%) |
| MCP endpoint | `/mcp` | `https://learn-mcp-step-06.syedzeeshan021.workers.dev/mcp` |
| Auth database (D1) | `learn-mcp-step-06-auth` | `1bb30332-7fe7-484f-976b-a834d8848201` |
| Business database (Neon) | branches `step-06` (production) and `step-06-dev` (development) | connection strings in `.dev.vars` only, never committed |
| Hyperdrive | `learn-mcp-step-06` | `588a852c94b3450886801588040ba215` |

## What this step added

- `list_orders`: filters by date range, customer and product, with cursor
  pagination, newest first. It returns a page plus `nextCursor`, never a whole
  table. The `nextCursor` value is repeated in the text content, not only in
  `structuredContent`, because some hosts show the model only the text; without
  it the model cannot ask for the next page.
- `get_sales_summary`: totals by month, product or customer, reusing the queries
  behind `answer_business_question` where they fit, so a summary stays small
  enough for the model's context.
- `create_order`: strict validation (known customer, known product, no duplicate
  product, positive quantity), one transaction for the order and its lines, and
  `unit_price` copied from the catalog at write time.
- Row-level security on every business table (`0006_rls.sql`), the hardening
  from lesson 19.10 (`0007_hardening.sql`), and the connector role
  (`0005_app_role.sql`).
- One `forTenant` helper that every business tool uses, so no tool opens its own
  connection or sets the company by hand.
- Tests: 51 passing across 8 files, including the data matrix
  (`test/data-matrix.test.ts`), the query audit (`test/query-audit.test.ts`),
  the connector role checks (`test/app-role.test.ts`) and the tool text check
  (`test/orders-text.test.ts`, plus a `tools/call` test in `sales-tools`).

## Two roles

| Role | Used by | Rights |
| --- | --- | --- |
| `neondb_owner` | `db/migrate.ts`, `db/seed.ts` | owns the schema, runs migrations |
| `stockroom_app` | the Worker through Hyperdrive | reads and writes business rows, no schema changes, `NOBYPASSRLS` |

The connector role is created in `db/migrations/0005_app_role.sql`, never in the
Neon console: a console role joins `neon_superuser` and gets `BYPASSRLS`, which
skips every policy silently. `test/app-role.test.ts` reads `rolbypassrls` and
fails if it is ever true. The role's other attributes are set in the same
`CREATE ROLE`, because `ALTER ROLE ... NOBYPASSRLS` needs a superuser, and the
migration fails closed if the role already exists with the wrong attributes.

## Setting the company

`forTenant(env, orgId, fn)` in `src/db.ts` opens one transaction, runs
`set_config('app.tenant_id', $1, true)` with the company from the verified
token as a parameter, runs the tool's queries and commits. `true` makes it
transaction-local, so a pooled connection never carries it into the next
request. Every business tool uses it. It is read-only unless a tool passes
`{ readOnly: false }`; `create_order` is the only one that does.

The owner is subject to the policies too (`FORCE ROW LEVEL SECURITY`), so
`db/seed.ts` sets the demo company to read and the target company to write, and
`db/migrate.ts` sets `ORG_ID` for each file when it is given.

## Row-level security

`0006_rls.sql` runs on every business table in `public` and `staging` (7 tables,
`staging.flat_sales` and `staging.flat_sales_1nf` included, `schema_migrations`
excluded because it has no `org_id`). Each table gets `ENABLE` **and**
`FORCE ROW LEVEL SECURITY`, and one policy `tenant_isolation` for **all roles**:

```sql
USING (org_id = current_setting('app.tenant_id', true))
WITH CHECK (org_id = current_setting('app.tenant_id', true))
```

With no company set the setting is `NULL`, so a read sees no rows and a write is
refused: the guard fails closed.

## Local development

`npm run dev` starts the Worker on `http://localhost:5173` and reaches Postgres
through the `HYPERDRIVE` binding, so local runs exercise the connector role and
row-level security exactly like production.

A local Hyperdrive binding talks to Postgres directly, so `cf dev` needs a real
connection string (with the password) before the Vite plugin loads `.dev.vars`
for the Worker. `cloudflare.config.ts` therefore reads the value itself, via
`dev-vars.ts`:

- `dev-vars.ts` reads `.dev.vars` (git-ignored) and returns
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE`.
- `cloudflare.config.ts` passes it as the binding's `dev.connectionString`, so
  the password is never written into a committed file.
- `vitest.config.ts` uses the same reader, which is why the tests and `cf dev`
  agree on the branch.

A real environment variable of the same name wins over `.dev.vars`, so a branch
can be swapped without editing the file:

```powershell
$env:CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = "<dev branch URL as stockroom_app>"
npm run dev
```

The string must be the `step-06-dev` branch as `stockroom_app`, with that role's
real password (the one set by `npm run set-role-password`). Without the
variable, `cf dev` stops with `Hyperdrive binding "HYPERDRIVE" must define
dev.connectionString for local development`; that message means `.dev.vars` is
missing the line or still has the placeholder from `.dev.vars.example`.

The database tests take longer than the 5-second Vitest default because each
`forTenant` opens a connection to a remote branch, so `vitest.config.ts` sets a
60-second default and the database tests declare it explicitly.

## The planted bugs (lesson 19.12)

I planted each bug, ran the checks and reverted it.

| Planted bug | Data matrix (`test/data-matrix.test.ts`) | Query audit (`test/query-audit.test.ts`) |
| --- | --- | --- |
| 1. `orders` policy with `WITH CHECK (true)` | **Caught**: the "refuses to write another company's rows" test accepted an insert for the other company | not its job |
| 2. `list_orders` handler using `withDatabase` instead of `forTenant` | **Caught**: the positive control ("A finds its own order") got 0 rows, because RLS with no company set returns nothing | not its job |
| 3. `LIST_ORDERS` with `WHERE $1::text IS NOT NULL` instead of `WHERE o.org_id = $1` | **NOT caught**: RLS hid the other company's rows and A's own results were still correct | **Caught**: `list_orders` no longer matches `org_id = $1` |

Notes on each:

- Bug 1: a policy with **no** `WITH CHECK` at all would not leak, because
  PostgreSQL then checks new rows with `USING`. An explicit `WITH CHECK (true)`
  does leak, so the matrix tries a real insert for the other company.
- Bug 2: the matrix checks both directions. "A never sees B" alone would pass a
  tool that never sets a company and returns nothing; "A still sees A" is what
  fails it.
- Bug 3: this is the one RLS cannot catch, by design. The matrix proves the
  data stays apart; it cannot see that the query relies on RLS instead of its
  own filter. Only reading the SQL catches it, which is what
  `src/sales/query-audit.ts` and the audit test do.

## The gaps of lesson 19.10 and where each is closed

| Gap | Closed by | Proved by |
| --- | --- | --- |
| "Not found" revealing whether a row exists | same fixed text in `src/sales/create-order.ts`, which never echoes the input | the matrix compares the error for another company's email with one for a nonexistent email |
| `SECURITY DEFINER` functions | `0007_hardening.sql` revokes EXECUTE; default EXECUTE for new functions is revoked | `app-role.test.ts` (0 reachable) |
| Views without `security_invoker` | `0007_hardening.sql` revokes them from the connector | `app-role.test.ts` (0 readable) |
| Materialized views | `0007_hardening.sql` revokes them from the connector | `app-role.test.ts` (0 readable) |
| `TRUNCATE` (RLS does not apply) | `0007_hardening.sql` revokes it from both roles and `neon_superuser` | `app-role.test.ts` (false for both roles) |
| Rows in logs and errors | `safeError()` returns only the SQLSTATE code, never the message | reviewed by hand |

## Why Hyperdrive query caching is off

The cache keys on the SQL text and parameters. The company is not a parameter:
it is `app.tenant_id`, set inside the transaction and read by the policies. Two
companies can run identical SQL with identical parameters, so a cached result
from one could be handed to the other without Postgres evaluating the policy.
The config was created with `"caching": { "disabled": true }`.

## Production branch and deployment

- The production branch (`step-06`) has migrations `0001` to `0007` applied:
  staging, 1NF, 2NF, 3NF, the connector role, row-level security and the
  hardening.
- The company's data was seeded on the production branch: at the check on
  12 December 2026 the server saw 86 orders, 251 order lines, 11 customers and
  9 products, and all 7 business tables had the `tenant_isolation` policy.
- The connector role read all 86 orders on the production branch once
  `app.tenant_id` was set (a direct check with `stockroom_app`, not the owner),
  so the deployed route works with RLS on.
- Deployed with `cf deploy`; the live version is `8cbbe225-ffbe-4e2f-a162-02934d1cbb9c`
  at 100%. The Worker's only secret is `BETTER_AUTH_SECRET`
  (`cf workers secrets list`), so there is no `DATABASE_URL` in production.

## Testing in the clients

The same prompts are used in Claude and ChatGPT:

| What to test | Prompt | A good answer |
| --- | --- | --- |
| Paging | `List my 5 most recent orders.` | five orders, newest first, with id, date, customer, line count and total |
| Full paging | `Page through all of my orders, 10 at a time, using the cursor until there are no more pages. Tell me how many you saw in total.` | several short pages, then one total that matches the database |
| Filter | `Show me every order for customer Ayesha Khan.` | only that customer's orders |
| Summary | `Summarize my sales by month.` | one line per month with count and total |
| Summary | `Summarize revenue by product.` | products with revenue, largest first |
| Summary | `Summarize revenue by customer, top 10.` | at most ten customers |
| Write | `Create an order for ayesha.khan@example.com with 2 Desk Lamp and 1 Notebook Set.` | the new order id, its lines and total |
| Read back | `Show my most recent order to confirm it was saved.` | the order created above |
| Bad write | `Create an order for nobody@example.com with 1 Desk Lamp.` | the same "no customer with that email" error, and nothing written |

| Client | Result | Evidence |
| --- | --- | --- |
| Claude (claude.ai and Claude Desktop) | ✅ paging and the full order history, the customer filter, all three summaries, create, read-back and the rejected unknown customer | `screenshots/claude web1..8.png`, `screenshots/claude desktop1..8.png` |
| ChatGPT (custom MCP server) | ✅ the five most recent orders, the summaries, create, read-back and the rejected unknown customer | `screenshots/chatgpt0..13.png` |

The screenshots are kept in `screenshots/`, and the two files the checklist asks
for are copied to the top of this step's folder:

| File | Shows |
| --- | --- |
| `claude.png` | an order created in Claude with its lines and total |
| `claude-paging.png` | the end of Claude's order history after paging |
| `chatgpt.png` | the five most recent orders in ChatGPT |
| `chatgpt-create.png` | an order created in ChatGPT, then the rejected unknown customer |

Paging found a bug. In the first Claude run the model said the page reported
"more available" but gave it no cursor, so it could not ask for the next page
(`screenshots/claude web1.png`, `screenshots/claude desktop1.png`). The cursor
existed only in `structuredContent`, and the text content only said "pass
nextCursor as cursor". The text content now contains the cursor value itself; a
test calls the real `tools/call` and checks the text the client receives
(`test/sales-tools.test.ts`), and `test/orders-text.test.ts` covers the three
cases. The fix is in the deployed version above, so the cursor is now in the
text as well as the structured content.

## Confirming the requests went through Hyperdrive

- `node node_modules/cf/bin/cf hyperdrive get 588a852c94b3450886801588040ba215`
  prints the origin (the `step-06` branch, user `stockroom_app`, database
  `neondb`) and `"caching": { "disabled": true }`. The origin is the production
  branch, and the role is the connector, so production traffic is subject to
  RLS.
- `node node_modules/cf/bin/cf observability tail --worker learn-mcp-step-06`
  streams the Worker's events. It is a live tail, so it prints "no matching
  events" until a prompt is sent; run it in one window and send a prompt in the
  client, and the `POST /mcp` request appears.
- [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages →
  Hyperdrive → learn-mcp-step-06**: the query count rises with each tool call,
  and the cache hit ratio stays 0% because caching is off.
- The Worker has no `DATABASE_URL` secret and binds only `HYPERDRIVE` for
  Postgres, so any data returned by a tool can only have arrived through the
  binding.

## Commands

```powershell
npm run dev                          # local Worker on http://localhost:5173
npm run migrate                      # dev branch (DATABASE_URL in .dev.vars)
node --env-file=.dev.vars db/migrate.ts "<production owner URL>"
npm run set-role-password
npm test                             # 51 tests; the DB ones need .dev.vars
npm run deploy
```

## Before submitting

- [x] All 51 tests pass and the Worker is deployed at the version above
- [x] Every prompt tried in Claude and ChatGPT, with the full set of
      screenshots in `screenshots/` and the four required copies at the top of
      this folder
- [x] `NOTES.md` starts with the live `/mcp` URL and ends with the reflection
- [x] Commit `step-06: add Hyperdrive, row-level security and production sales
      tools`, tag `step-06-done` and push in GitHub Desktop
- [x] Update the submission form with the fork URL and this step's live `/mcp`
      URL

## Reflection

- **What I learned:** that row-level security is only half the guarantee. The
  company has to be set for one transaction with `set_config(..., true)`, the
  tables need `FORCE` so even the owner obeys the policies, and Hyperdrive's
  cache has to be off because it keys on the query text and never sees
  `app.tenant_id`. I also learned why the Worker gets its own role: the owner
  can drop a policy or truncate a table, the connector cannot.
- **What was hard, and how I got past it:** `npm run dev` failed with "Hyperdrive
  binding HYPERDRIVE must define dev.connectionString", because the local
  binding needs a real connection string before the Vite plugin reads
  `.dev.vars`. Reading the file in a small `dev-vars.ts` helper and passing the
  value as `dev.connectionString` fixed it without putting the password in the
  committed config. The harder lessons came from testing. The third planted bug
  showed that the data matrix passes while a query is wrong, which is why I
  added the query audit. Then the first Claude run showed the model could not
  page: the cursor was in `structuredContent` but the text only said "pass
  nextCursor as cursor". Putting the value in the text, with a test that calls
  `tools/call`, is the fix.
- **What I will learn next on my own:** how step 7 gives an enterprise tenant
  its own database, and how to watch query latency and connection counts in the
  Hyperdrive dashboard so I can tell a slow query from an exhausted pool.
