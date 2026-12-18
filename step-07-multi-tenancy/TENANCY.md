# Tenancy decision record: one server, many companies

Step 07 · Stockroom sales assistant · 12 December 2026

**Status.** The comparison and the decision are recorded here. Prompts 3 to 7 are implemented and provisioned: one tenant context per request, one router in front of the shared and the enterprise database, one migration command that reaches both, company settings and members on top of that context, optional per-company single sign-on, and the cross-tenant suite that attacks all of it. The full suite passes (154 tests, none skipped); the isolation results are in section 11.

**Local setup.** The step has its own Neon branches: `step-07` (the production branch behind `DATABASE_URL`, and behind the step's Hyperdrive config) and `step-07-dev` (behind `DEV_DATABASE_URL`, what `cf dev` and the tests connect to). Both carry migrations 0001 to 0008, and `stockroom_app` connects on both without `BYPASSRLS`, seeing no rows until a transaction sets `app.tenant_id`. The shared Hyperdrive config `learn-mcp-step-07` (`00c8cd8078de4f17b642da3123ab4d81`) points at the `step-07` branch as `stockroom_app`, and `cf hyperdrive list` shows it beside step-06's. Query caching must be off (book chapter 19): the config was first created with caching on, which `cf hyperdrive list` made visible as `"disabled": false`, and was corrected with `npx cf hyperdrive edit <id> --caching-disabled true`. The connector role also answers on the production branch (`current_user = stockroom_app`, 0 visible orders and `app.tenant_id` unset), so the config's origin credentials are proven before any deploy. The enterprise tier gets two more branches of the same project, `step-07-enterprise` (production) and `step-07-enterprise-dev`, both created from `main` so they start empty, with the same migrations applied by `npm run migrate:all` (dev pair) and `npm run migrate:all -- --production`. The enterprise Hyperdrive config `learn-mcp-step-07-enterprise` (`041ac21be9574eb7b69098623c1d4a1b`) points at the `step-07-enterprise` branch as `stockroom_app`, also with query caching off. Both enterprise branches answer `current_user = stockroom_app` with `BYPASSRLS` false, 0 visible orders and 8 recorded migrations.

The company-settings cache uses its own Workers KV namespace, `learn-mcp-step-07-cache` (`262d7267dfea4826b8705fe6a5d6e426`), bound as `TENANT_CACHE`. It holds only cache entries: losing it costs one Neon read per company, not data. The tests use the same binding in the Workers runtime, so every cache assertion exercises the real API.

One detail that cost a run and is worth writing down: on Windows, a multi-line `--body` argument reaches `cf` truncated ("Invalid JSON in --body"), and the create request is rejected without `"scheme": "postgres"` in `origin` ("scheme: cannot be blank"). Write the request as single-line JSON, with `scheme`, `user`, `password`, database and `caching.disabled` all present, or create it in the dashboard and then set `--caching-disabled true` with `cf hyperdrive edit`.

**Single sign-on setup.** The provider table is auth data, so it lives in the same D1 database as the rest (`migrations/0003_sso.sql`, applied to `learn-mcp-step-07-auth` with `npx cf d1 migrations apply <database-id> --dir migrations`). `@better-auth/sso` is pinned in `package.json`. An identity provider's origin is not trusted by default, so it goes in the `SSO_TRUSTED_ORIGINS` binding (comma separated; empty in `cloudflare.config.ts`, documented in `.dev.vars.example`). Without a real provider, section 10's tests stand in for one by serving the token and UserInfo responses on the Worker's own origin; a browser walk-through needs a test identity provider such as a free Okta developer account, with the redirect URI `/sso` prints pasted into its settings.

## 1. The decision in one paragraph

Stockroom's sales assistant keeps **one deployment and one set of tables with row-level security** for every company on the shared plan. A company whose contract requires its own database gets **a dedicated Neon database behind its own Hyperdrive config**, reached through the same tenant router, with the same numbered migrations and the same tool code. No tool, resource or prompt ever accepts a company or user ID. The tenant is resolved once per request from the verified token, and membership and role are re-checked against the database on every call.

## 2. What Stockroom needs from tenancy

- Hundreds of small distributors on a shared plan, each paying little, so the cost per company has to stay close to the cost of its rows.
- One large retailer that insists on its own database and its own sign-in, as a condition of the contract.
- One deployment that serves all of them, so a fix or a new tool ships once.
- No company may ever see another's rows, settings, cached values or background work. One leak ends the business.
- A company's heavy import must not slow everyone else, and the fix must not be "buy a database for every small customer".
- The retailer's data must be restorable on its own and kept where its contract says.
- A company that leaves must have its data removed from every store, with a record that it happened.

## 3. The three models

| | Shared tables with RLS | A schema per company | A database (or Neon project) per company |
| --- | --- | --- | --- |
| **How it works** | One set of tables; every business row carries `org_id`; a policy compares it with `app.tenant_id` | One database, one named set of tables (a schema) per company; the connection's `search_path` picks the schema | One database, usually in its own Neon project, per company; the connection opens that database |
| **What keeps companies apart** | The database itself, on every row | Which schema the connection is set to | Which database the connection opens |
| **A query that forgets its company filter** | Still sees only the current company's rows, because RLS filters them | Reads whichever schema the connection is set to; a wrong or shared connection reads the wrong company | Reads whichever database the connection opened; a wrong connection reads the wrong company |
| **Cost per extra company** | A few rows and a few indexes | A set of tables, plus entries in the database catalog | A database and its compute; Neon scales idle projects to zero, but each project has a plan limit (the Neon guide gives 100 projects on Launch and 1,000 on Scale) |
| **Migrations** | One run, once | The same migration runs once per company; thousands of schemas also enlarge the catalog | The same migration runs once per database, and every database can drift |
| **Noisy neighbour** | Shared compute: one company's heavy queries slow the others, so per-company limits are required | Shared compute: schemas do **not** separate load | Its own compute: a spike stays inside that company |
| **Backups and restore** | The whole database is the restore unit; restoring one company means restoring to a branch and copying its rows out | One schema can be dumped or restored on its own, with care | Per-company point-in-time restore, and the blast radius of a failure is one company |
| **Compliance and region** | Every company in one region unless the fleet is split; deletion is by `org_id` across every table | Same region and same compute; deletion is `DROP SCHEMA` | A project can sit in the customer's region and follow its own backup and retention rules |
| **Closing a company** | Delete its rows by `org_id` in every table, plus its KV keys, objects, messages and auth records | `DROP SCHEMA`, plus the other stores | `DROP DATABASE` or delete the project, plus the other stores |
| **Operational weight** | Lowest: one database, one migration, one backup policy | Medium: many schemas to create, migrate and inspect | Highest: one connection, Hyperdrive config, migration target and backup policy per company |

### Reading the table

The rows that matter most for this server:

- **Shared tables are the only model where a forgotten `WHERE` is caught by the database.** With RLS forced on every table and a connector role that cannot bypass it, a bug in a tool returns no rows instead of another company's rows. With a schema or a database per company, the guard is the connection being pointed at the right place; a bug that reuses the wrong connection reads the wrong company silently. That is why this server also keeps `org_id` as a parameter in every query: two locks, not one (book lesson 19.12, planted bug 3).
- **A schema per company is the weakest fit here.** It shares compute with every other company, it still needs a verified tenant to choose the schema, and it turns one migration into hundreds while growing the catalog. The Neon guide does not recommend it for SaaS.
- **A database per company is the strongest isolation for a contract, and the most expensive to operate.** It buys separate compute, separate restore and a separate region. It also buys one Hyperdrive config, one migration target and one connection limit per company, which is why it is a tier for a few customers, not the default.

## 4. The decision

**Shared tables with row-level security for every company on the shared plan, and a dedicated database for an enterprise tier.** I chose this because:

1. **It fits the shape of the business.** Most customers are small; rows cost almost nothing, and one migration run serves all of them.
2. **It is the safest default against our most likely bug.** A tool that forgets its filter still cannot read another company. Steps 4 to 6 already built the pieces: `org_id` on every row, forced RLS, a connector role without `BYPASSRLS`, and a company set for one transaction.
3. **It keeps one code path.** The retailer's contract is about where its data lives, not about different tools. The router hides the database choice, so no tool tests the tier.
4. **The enterprise tier is still available when a contract needs it.** Separate compute, per-customer restore, a region and its own sign-in can be sold without forking the product.

### What "dedicated database" means in this build

This step creates the enterprise company's **own Neon database** (its own branch or project, separate from the shared one) with its own **Hyperdrive config**, its own connector role, and the same numbered migrations. The router reads the company's tier and opens the right connection.

For a real contract that promises separate compute, per-customer point-in-time restore or a region, the database must live in **its own Neon project**. A branch inside the shared project shares compute and storage with it, so it isolates rows and connections, not load or failure. The router is shaped so that moving an enterprise company from "own database in this project" to "own project" is a new Hyperdrive config, a new binding and a row in the tenants table, with no change to a tool.

### Where the tier is stored

`tenants (org_id, tier, database_binding)` lives in **D1, beside membership**, because the tier has to be read *before* any business connection exists. The business settings themselves live in Neon under RLS.

A Worker's bindings are fixed at deploy time, so `database_binding` names one of the bindings the Worker already has (for example `HYPERDRIVE_ENTERPRISE`), resolved through a small map in code. It is never a connection string: a connection string in a database row would let a mistake point a company at another company's data. Adding an enterprise customer therefore means adding a Hyperdrive config, a binding and a deploy, which is the real operational cost of the silo tier.

Marking a company as enterprise is an operator step, never a tool: after its database is migrated (`npm run migrate:all` for the dev pair, `npm run migrate:all -- --production` for the production pair), set its row in D1, for example with `npx cf d1 query <database-id> --sql "..."`:

```sql
INSERT INTO tenants (org_id, tier, database_binding)
VALUES ('<company id>', 'enterprise', 'HYPERDRIVE_ENTERPRISE')
ON CONFLICT (org_id) DO UPDATE
SET tier = excluded.tier, database_binding = excluded.database_binding;
```

Nothing in the Worker writes this row, because a tool argument must never choose a database. A company with no row is on the shared tier, and moving one back is the same statement with `'shared'` and `NULL`, after its rows are copied.

### Moving a company between tiers

Start every company on shared tables. Move one out only for a reason that can be written in a contract. The move is a data migration, not a code change:

1. Create the dedicated database and apply every migration.
2. Copy the company's rows by `org_id`, in foreign-key order, in one transaction per table group.
3. Compare row counts and a checksum per table against the source.
4. Flip the `tenants` row in one transaction, and keep the source rows read-only for a rollback window.
5. Delete the source rows only after the rollback window, and record the move.

Moving back is the same steps in reverse. A move is never done by hand-editing rows in the Neon console.

### When to revisit this decision

- A contract requires data residency, separate compute, or per-customer restore: move that company to a dedicated project.
- One company's tables pass the size where shared indexes and vacuum need tuning, or its load slows others after per-company limits: move it out.
- A compliance audit cannot accept shared backups: move the affected companies.
- The shared tables reach a size where routine maintenance takes long enough to matter: consider regional shards before a database per small customer.

## 5. What the decision means in code

These are the pieces prompts 3 to 7 add. All of them are in place, including the cross-tenant suite. None of them changes what the tools do; they change where the tenant comes from and where the data goes.

- **One context per request.** `Tenant = { orgId, userId, role, tier, databaseBinding }`. `resolveTenant` reads the user from the token's `sub` and the company only from the token's organization claim or the session it names. It then re-reads the membership row and maps the role (`owner`/`admin` → `admin`, anything else → `member`, so an unknown role fails closed). The tier and the binding name come from the same query. No company, no request.
- **One router.** `withTenant(env, tenant, fn, { readOnly })` validates the binding name against a fixed map and opens either the shared Hyperdrive connection or the enterprise company's own connection. Both run `set_config('app.tenant_id', $1, true)` for the transaction, because both databases have the same migrations and the same policies. The callback sees a `Client` and an `orgId`; it never sees the tier. A shared company that names another binding, an enterprise company with no binding, and a binding name outside the map all fail closed with a `TenantRoutingError`.
- **Cursor bound to the company.** `list_orders`'s `nextCursor` is base64 JSON holding `orgId`, `orderDate` and `orderId`. It is opaque but not secret: anyone can decode the position, so it must not carry authority. `decodeCursor(cursor, orgId)` refuses a cursor whose company is not the caller's, and `list_orders` returns the clear `invalid cursor` error before running SQL. The SQL still has its `WHERE org_id = $1`, so this is a third lock, not the only one.
- **One set of names.** `tenantKey(ctx, ...parts)` builds `org:<orgId>:...` for KV. `tenantObjectName(ctx)` builds `org:<orgId>:user:<userId>` for per-user Durable Objects, or `org:<orgId>` for company-wide state. `TenantEnvelope` is `{ orgId, userId, requestId }` for queue messages, Workflow params, tasks and events; `requestId` is generated by the server, never taken from the client.
- **One migration command.** `npm run migrate:all` applies every pending migration to the shared database and to the enterprise database, recording each file in that database's `schema_migrations`. It defaults to the dev pair and takes `--production` for the production pair. A missing connection string stops the run instead of skipping a database. A step that changes tables in use follows expand-and-contract (book lesson 19.6).
- **Role checks stay in the handlers.** Hiding an admin tool from a list does not stop a caller naming it, so `list_company_members`, `update_company_settings`, `invite_member` and `remove_member` check `tenant.role` on every call and return a 403-style tool error.
- **One cache per company.** `get_company_settings` reads KV at `tenantKey(ctx, "settings")` and falls back to Neon through the router. `update_company_settings` writes Neon first, then deletes the key; a cache entry that is unreadable or the wrong shape is a miss, never an error. The five-minute TTL bounds staleness for the one case a delete cannot reach: another isolate's in-flight value during a tier move.
- **One control plane, two callers.** Company and membership tools write Better Auth's D1 tables, because that is where a person's company lives. A connector call has an OAuth token, so those tools use the organization plugin's database adapter after checking the role themselves; the acceptance page has a browser session, so it calls the plugin's own `acceptInvitation` endpoint with the request's cookies. Both paths produce the same rows, and no tool ever takes a company or user ID.
- **No per-tool tier logic.** The string `enterprise` must not appear in a tool file, only in the router and the tenants table. `test/no-tier-in-tools.test.ts` reads the tool sources and fails if one grows that knowledge.
- **One provider per company.** A `ssoProvider` row names the company a sign-in through it belongs to. The company comes from the admin's session on `/sso`, never from the form; the provider id is prefixed with the company slug; and the landing route re-checks membership before it makes that company active. Section 10 has the details and the trade-offs.

## 6. Every place this server touches company data

This is the audit of the step 6 code this step starts from: **seven tools and no resources or prompts**, and **no KV namespace, Durable Object, queue or Workflow**. Prompt 5 adds five tools and a KV namespace, which the rows below now describe. The "Today" column says where the piece stood at the start; the last column says what this step does with it.

| Where | Company data it touches | Today | Tenant context and plan |
| --- | --- | --- | --- |
| `/mcp` request (src/index.ts) | The token's user and company; membership and role | `requireMcpAuth` verifies the token, `resolveTenant` re-checks membership and returns `{ userId, orgId, role }`; the tenant travels in `authInfo.extra.props` | Add `tier` to the context. Keep the company out of headers, query strings and the request body. Re-check membership on every request so a removal or demotion lands on the next call. On no tenant, answer 403 before the MCP handler runs. |
| `list_company_members` | D1 `member` and `user` rows for one company | Admin-only; `listCompanyMembers(env.AUTH_DB, tenant.orgId)` | Keep the admin check and the `orgId` from the context. Never accept an organization ID. Add a negative test: a member calls it and is refused. |
| `describe_schema` | Table and constraint metadata (no rows) | `forTenant(env, tenant.orgId, …)` | Route through `withTenant`, so an enterprise company sees its own database's schema and the call works after a tier move. |
| `answer_business_question` | Business rows in Neon | Fixed SQL, `WHERE org_id = $1` plus RLS, company set per transaction | Same, through the router. The fixed SQL already names the company; keep that second lock. |
| `compare_designs` | Business rows in normalized and staging tables | Fixed SQL, both scoped by `org_id` | Same. Staging tables carry `org_id` too and are covered by the same policies. |
| `list_orders` | Orders, customers, products | `WHERE org_id = $1`, RLS, cursor pagination | Same. **Cursor:** `nextCursor` is base64 JSON holding `{ orgId, orderDate, orderId }`, and `decodeCursor(cursor, orgId)` refuses a mismatch, so a handle from another company is not accepted at all (book lesson 18.12, rule 4). The SQL keeps its `WHERE org_id = $1`; the cursor check is an extra lock. |
| `create_order` | Customers, products, orders, order items | `WHERE org_id = $1` on lookups, inserts carry `org_id`, one transaction, `{ readOnly: false }` | Same, through the router. The company comes from the context, never from the customer email or product name. Validation failures say which customer or product is unknown, without naming another company's data. |
| `get_sales_summary` | Business rows in Neon | Fixed questions, `WHERE org_id = $1`, RLS | Same. |
| **Resources** | None today | The server registers no resources; step 3's resource example is not part of this copy | When resources return (step 10 skills, step 19 widgets), a URI must never carry a client-supplied company. Use `org://<ctx.orgId>/...`, build the response from `ctx`, refuse a URI whose company is not the token's, and return `cacheScope: "private"` for anything that depends on the caller. Test guessed URIs as another company. |
| **Prompts** | None today | The server registers no prompts; step 3's prompt example is not part of this copy | A prompt handler must close over `ctx`, not read a company from its arguments. A prompt that lists company-specific items is filtered by `ctx` and marked private. No prompt text includes another company's data. |
| Sign-in, consent and invitation pages (`/sign-in`, `/consent`, `/accept-invitation`) | The companies a person may pick, and the invitation they accept | Better Auth pages; the session's `activeOrganizationId` is set from the user's first membership | The company picker lists only companies where the person has a membership. A crafted pick for another company is refused when the token is minted. No company is taken from a URL parameter. The acceptance page checks the invitation, then the signed-in verified address, and joins only on a form POST. |
| Company single sign-on (`/sso`, `/sso/register`, `/sso/delete`, `/sso/start`, `/sso/landing`) | Which company a provider belongs to, and the membership a sign-in grants | New in this step: an admin page, a domain lookup and a landing route | `/sso` takes the company only from the admin's session, re-checked against `member`; the plugin's public registration endpoint is disabled. `/sso/start` resolves the provider by the email domain exactly and refuses an existing local account whose own address is unverified. `/sso/landing` changes the active company only after re-checking membership, leaves the session alone otherwise, and accepts only a same-origin `next`. |
| D1 `ssoProvider` row | One provider per company: issuer, email domain and client credentials | Written only by `/sso/register`, deleted only by `/sso/delete` | Not business data and not readable by any tool. One row per company and one company per domain; the provider id carries the company slug. The client secret never leaves the row and is never rendered. |
| `auth.ts` user and session hooks | The new user's personal company, the session's active company | Creates a personal organization on sign-up and points the session at the first membership | Keep. Sign-up stores `emailVerified: false`; an operator verifies an address with `npm run verify-email -- <address>` before it can accept an invitation. Never auto-join by email domain. |
| D1 auth tables (`user`, `session`, `member`, `organization`, OAuth clients and consents) | People, companies, roles, sessions | Read by Better Auth and `resolveTenant`; `organization` holds every company | Treat as the control plane. Tools read only their own company's rows. `list_my_companies` reads `member` for the signed-in user. Never expose the `organization` table as a business listing. |
| Neon business tables (`customers`, `categories`, `products`, `orders`, `order_items`, `company_settings`, staging tables) | Every business row, and one settings row per company | `org_id` on every row, forced RLS, `app.tenant_id` per transaction, connector role without `BYPASSRLS` | Keep. Route through the tenant router; on the enterprise database the same policies run, so a tier move does not change the data rules. `company_settings` has its own policy from migration `0008`, because `0006` only covered the tables that existed then. |
| **KV** (`TENANT_CACHE`, `learn-mcp-step-07-cache`) | One cached settings object per company | `get_company_settings` reads and writes it; `update_company_settings` deletes the entry after the Neon write | Every key starts with `tenantKey(ctx, …)`, here `org:<orgId>:settings`. A malformed entry is treated as a miss. A KV listing is never returned to a client. |
| **Durable Objects** | None yet (step 11) | Per-user drafts, rate limits, quotas | Name with `tenantObjectName(ctx)`, built from the verified company and user, never from tool input. A company-wide object uses the company alone. |
| **Queues, Workflows, Tasks, Events** | None yet (steps 12 to 15) | Bulk imports, long jobs, events | Every message, run, task and event carries `TenantEnvelope`. The handler re-checks the user's current membership and role before each consequential write, and stops with a recorded reason if either changed. Scheduled work runs under a service identity with the least scope, and the audit log says so. |
| **Logs and traces** | Whatever a log line names | One `console.error` for a Neon connection error, with the Postgres message; tool errors go through `safeError`, which returns only an error code or name | Add one line per tool call naming company, user, client, tool, outcome and duration, and never the token, inputs or results. A call refused before the token check has no tenant, so it writes no line. Move to OpenTelemetry in step 17. |
| Errors and empty results | Whether another company or another row exists | `safeError` strips row details; a missing order returns no rows | Keep replies identical for "not found" and "belongs to another company", and give a company with no data a clear "no data for your company yet" message, never another company's rows. |
| Rate limits and quotas | Calls and spend per company | None yet (step 20) | Count per company, with a smaller per-user limit inside it, keyed through `tenantKey`. A company's limit must not consume another's. |
| `db/migrate.ts`, `db/seed.ts`, `db/set-app-role-password.ts` | Schema and rows, as the owner role | Owner scripts, not on the request path; `ORG_ID` selects the company when RLS is forced | Run migrations against every tenant database. Never run a data script against the shared database without naming the company. The owner connection string stays in `.dev.vars`, never in the Worker. |
| Tests | Fixtures for two companies | `data-matrix`, `query-audit`, `app-role`, tools tests | `test/tenancy/` builds one shared and one dedicated company per run and attacks every surface listed in section 11. |
| Worker memory | Any request state | None: `createServer` builds a new server per request, no module-level business state | Keep it that way. A cache is KV or the database, never a module variable keyed by company. |

## 7. What row-level security does not cover

RLS protects rows in queries. Step 6 already closed the obvious gaps: `TRUNCATE` is revoked, `SECURITY DEFINER` functions cannot be executed by the connector, views are `security_invoker`, and the connector role has no `BYPASSRLS`. This step has to close the rest:

- **Caches and keys.** A KV key without the company prefix is shared by everyone. Every key and Durable Object name is built by the tenant helpers.
- **Page handles.** A cursor that records only a position can be replayed by another company. `list_orders` now binds the cursor to the company and refuses a mismatch, and the suite sends B's cursor to A to prove the refusal. A per-person binding would matter if two people in one company must not share a position; the company boundary is what this step enforces.
- **Logs.** A log line that names a company, a user or an order is company data. Name the company deliberately, and never log the token, inputs or results.
- **Limits and counts.** A rate limit counted only per person lets a large company crowd out a small one. Count per company.
- **Timing and error shape.** A reply that is fast for "not found" and slow for "exists at another company" leaks existence. Use the same reply and the same path.
- **Backups.** RLS does not stop an owner from restoring a backup into the wrong place. Restores are a runbook step with the company named.
- **Owner scripts.** `FORCE ROW LEVEL SECURITY` covers the owner too, but a script can set `app.tenant_id` to any company. Owner scripts are reviewed and recorded.
- **Migrations across databases.** Nothing notices that an enterprise database is two migrations behind. The router and the migration script have to make drift visible.

## 8. A company's life

- **Create.** A new sign-up gets a personal company and an admin membership. Real customer companies are created by the platform operator (Stockroom), not by a tool.
- **Invite.** The server sends no email. An admin invites an address; the invitee accepts on a signed-in page of this server, and only if their **verified** email matches the invitation. Membership and role come from the invitation, never from an email domain and never from a company ID in the URL. This limit is recorded here because a real product would send email and verify a token in the link.
- **Change role.** The role is re-read from `member` on every request, so a demotion applies on the next call. Admin tools check the current role, not the role captured at sign-in.
- **Remove.** Removing the membership makes the next request fail. Without that check, a token would keep working until it expired (up to about 10 minutes in the book's example).
- **Switch company.** A person in two companies makes two connections, each with its own token and company. There is no `switch_company` tool: a tool argument must never choose the company, and a token speaks for one company for its whole life. `list_my_companies` tells the person to reconnect.
- **Close.** Stop new tokens, delete the company's refresh tokens and consents, wait out the last access tokens, delete business rows by `org_id` (or drop the dedicated database), delete KV keys under `org:<orgId>:`, delete Durable Object storage and pending messages for the company, then record the closure in the audit log. Backups age out on their own schedule, and the closure record says so.

## 9. Company settings, invitations and the no-email limit

**Settings are business data.** `company_settings` lives in Neon beside the company's rows, one row per company, with the same forced RLS and the same policy shape as every other table (`0008_company_settings.sql`). The tools read through the tenant router, so an enterprise company's settings follow it to its own database. Workers KV is a cache only: the truth is the row, and deleting the namespace would lose nothing. A read warms `org:<orgId>:settings`; an admin update writes Neon and then deletes that key, so the next read cannot repeat the old answer. The key is built by `tenantKey`, never by hand, and a cache value that cannot be read or does not parse is treated as a miss and overwritten.

**Invitations.** The organization plugin's endpoints expect a signed-in browser session, not the connector's OAuth token. So `invite_member` and `remove_member` write through Better Auth's database adapter inside the tenant context, after checking the caller's admin role themselves. The invitee accepts on the server's own signed-in page.

Because the server sends no email, acceptance is allowed **only** for a signed-in user whose verified email matches the invitation's address. An invitation link or ID alone is not proof of anything. Invitations expire, and a pending invitation is visible only to admins of that company. This is weaker than a real product's emailed, single-use acceptance link, and it is written down here so nobody mistakes it for one.

Sign-up stores `emailVerified: false`, so in this build an operator stands in for the emailed link:

```bash
npm run verify-email -- person@example.com
```

That script is the operator's statement that the address belongs to the person who signed up. It changes `emailVerified` only. The acceptance page (`/accept-invitation`) then checks the invitation's status and expiry, requires a session, compares the signed-in address with the invitation, requires that address to be verified, shows a form, and joins only on the POST. A GET never joins a company: a link preview or a prefetch cannot add a member.

**Removal.** Deleting the `member` row is the access decision; `resolveTenant` re-reads it on every request, so the removed person's next call is refused even though their token has not expired. The tool also clears the company from that person's sessions and deletes any pending invitation to the same address, so an old link cannot bring them back. Removing the last admin is refused, because nobody would be left to manage the company.

## 10. Per-company single sign-on

**What the row means.** A row in `ssoProvider` (D1, with the rest of the auth data) links one identity provider to one company: `organizationId` is the company a successful sign-in lands in, `domain` is the address domain that finds the provider, and `oidcConfig` holds the endpoints and the client credentials. The table is not business data: no tool reads it, and nothing in it is scoped by RLS because no tool can reach it.

**How a provider gets there.** Only the company's admin, only from `/sso`, and only for the company their session already names. The plugin's public `POST /api/auth/sso/register` is disabled in `disabledPaths`; the page calls the plugin's API itself with `organizationId` taken from the session, so a form field cannot choose the company. The provider id is prefixed with the company's slug (`<company-slug>-<name>`), so two companies can both call their provider `okta`. One provider per company and one company per email domain: two rows for the same company would make sign-in depend on row order, and two companies for the same domain would make the company choice ambiguous.

**What a sign-in does.** `sso({ organizationProvisioning: { defaultRole: "member" } })` adds a person who signs in through the provider to the provider's company as a `member`. A new account is created from the provider's claims; an existing membership is left alone, including its role, so a company admin who signs in through SSO stays an admin. The plugin never accepts an invitation on the person's behalf: a pending invitation still has to be accepted on `/accept-invitation`, because an email domain is not proof that this particular address was invited.

**Which company the session names.** A session is created in the person's oldest membership, which for someone new is the personal company every sign-up gets. So the plugin's redirect goes to `/sso/landing?providerId=…`, not straight to the client: the landing route re-reads the session, re-checks that the person is a member of the provider's company, and only then calls `setActiveOrganization` for that company. A person who is not a member gets a page that says so, plus a hint when an invitation to that company is still pending; their session is left exactly as it was. The same route carries the MCP authorize query through `next`, and only a same-origin path is accepted.

**Someone who belongs to two companies.** Signing in with email and password still lands them in their oldest membership, unchanged. Signing in through a company's SSO explicitly names that company, so the landing route makes it active: the connector they authorize next speaks for the company whose identity provider they used. Nothing about their roles changes, their other membership keeps working, and `list_my_companies` shows both. There is still no `switch_company` tool: to work in the other company they reconnect and choose it then.

**Linking an existing account.** Better Auth links an SSO identity to an existing account only when that account's own address is verified (`requireLocalEmailVerified`, its safe default). Without that rule, anyone could sign up with a colleague's address and wait for the colleague's SSO sign-in to land in the account they created. `/sso/start` therefore stops before the handshake when a local account uses the address but is unverified, and tells the person to have an operator run `npm run verify-email`. The plugin's default also distrusts the provider's `email_verified` claim, so this build turns on `trustEmailVerified`. Better Auth calls that a weak signal and discourages it, which is why the rest of the design narrows it: the provider is admin-only, bound to one company, one domain can be claimed once, an existing account still needs its own verified address, and an operator can remove the provider. A production deployment should use the plugin's `domainVerification` instead, which proves control of the domain with a DNS record, and refuse sign-ins whose provider is not verified.

**Outbound origins.** Better Auth checks the discovery, JWKS, token and UserInfo URLs against `trustedOrigins`. The Worker's own origin is always trusted; an identity provider's origin is not, so the operator adds it to `SSO_TRUSTED_ORIGINS` (comma separated). An admin can register a provider with any issuer, but the server will not fetch a URL the operator has not allowed.

**How this differs from step 4.** Step 4's optional SSO adds an identity provider as another way to sign in: a person authenticates with their company account, and the server then applies the same rules as for any signed-in person. Nothing in that setup says what the identity provider means for the company, and the plugin does not grant a membership: a new SSO user still gets only their personal company unless someone invites them. This step makes the provider a statement about the company: it is registered by that company's admin on a page instead of the plugin's public endpoint, it is bound to the company in the row itself, and a sign-in through it provisions a `member` membership in that company and lands the session there. Step 4 answers "how does this person sign in?"; this step answers "which company does this sign-in belong to, and what may that person do there?"

## 11. Evidence

**Branches.** `step-07` and `step-07-dev` both answer as `stockroom_app` with `BYPASSRLS` false and 0 visible orders until `app.tenant_id` is set, so local runs exercise the same row-level security as production. The full suite passes against the dev pair on 18 December 2026 (171 passed, none skipped, 17 files), including the cross-tenant suite, the cross-database router test and the SSO suite; `npm run typecheck` also passed. The picker and sign-out suites (16 tests in `test/company-picker.test.ts` and `test/sign-out.test.ts`) include a new test that a choice whose `next` is `/choose-company` lands on `/choose-company?switched=1` instead of looping back to the picker.

**Tenant module (prompt 3).** 21 tests in `test/tenant.test.ts` pass, plus the rest of the suite:

- the context resolves `{ orgId, userId, role, tier }` from the token, defaults to the shared tier, and reads an `enterprise` row when one exists;
- a removed member's token is refused with 403 on its next call;
- a demoted admin keeps their token but is refused by the admin tool on the next call;
- an unknown role is treated as a member, never an admin;
- a token naming a company the user does not belong to resolves to no tenant, with no fallback;
- a call that adds `org_id` or `user_id` is refused with `Unrecognized key`, because every tool input is a strict object;
- every tool's input schema declares no company or user argument, checked recursively;
- `tenantKey`, `tenantObjectName` and `tenantEnvelope` build and validate the names later steps use.

**Tenant router (prompt 4).** `src/tenant-db.ts` is the only place that chooses a database, and `test/tenant-router.test.ts` covers it:

- a shared company routes to `HYPERDRIVE`, an enterprise company to `HYPERDRIVE_ENTERPRISE`;
- an enterprise company with no binding, an unknown binding, an enterprise company pointed at the shared database, and a shared row that names another binding all fail closed with `TenantRoutingError`, before any connection is opened;
- the integration test seeds an order in the shared database, reads it through `list_orders` with a token, flips the company's tier in D1, seeds a different order in the enterprise database, and then calls the same tool with the same token: it returns the enterprise order only. Direct queries through each binding confirm the shared row is absent from the dedicated database and the dedicated row is absent from the shared one. It passed against `step-07-dev` and `step-07-enterprise-dev`.
- `test/no-tier-in-tools.test.ts` reads every tool source and fails if one mentions a tier, a binding name or `tenant.tier`.

**Company settings and members (prompt 5).** `test/company-settings.test.ts` (8 tests) and `test/company-members.test.ts` (18 tests) pass against the dev pair:

- settings return the defaults before a company changes anything, and a read never creates a row;
- the second read comes from KV under `org:<orgId>:settings`, and the text says so;
- two companies have different keys, and the second company's entry holds its own defaults, never the first company's values;
- a member reads but is refused a change with a 403-style error, and the same change succeeds after the role is restored;
- an admin update writes Neon, deletes the cache key, and the next read returns the committed values with `cached: false`; the row is then read directly from Postgres;
- each company's settings stay apart in Neon;
- an unreadable or malformed cache value is a miss, and the bad value is replaced;
- out-of-range values (`RUPEES`, month 13, a negative threshold) and an empty change are refused before any write;
- `list_my_companies` lists both companies, marks the token's company, and tells the person to reconnect to switch;
- a member's invitation and removal calls are refused and write nothing;
- an invitation is pending, not a membership; re-inviting refreshes the same row; inviting an existing member is a 409;
- removing a member makes their still-valid token fail with 403 on its next call; removal by another company's admin is a 404 and changes nothing; the last admin cannot be removed; a pending invitation for the removed address is deleted; a member cannot remove anyone;
- the acceptance page refuses an unknown id (410) and an expired invitation (410), asks a signed-out visitor to sign in, refuses the wrong signed-in account and an unverified account (403), joins only on the POST, and the joined person's token then works and marks the new company as current;
- removing that person clears the company from their session, so a later sign-in does not land in a company they have left.

**Per-company single sign-on (prompt 6, optional).** `test/sso.test.ts` (13 tests) passes against the dev pair. The OIDC handshake is exercised end to end with the token and UserInfo calls served by a stub on the Worker's own origin (which is always a trusted origin), while every sign-in, callback and landing request goes through this Worker as a browser's would:

- the plugin's own `POST /api/auth/sso/register` answers 404, so the admin page is the only way in;
- a signed-out visitor is sent to `/sign-in` with `next=/sso`, and a plain member of the active company is refused with 403 and writes no provider;
- registration stores the row for the admin's company even when the form carries another company's id, and the provider id is `<company-slug>-<name>`;
- the admin page then shows the provider id and the callback URL to paste into the provider, and never renders the client secret;
- a second provider for the same company, and an email domain another company already linked, are both refused;
- `/sso/start` finds the provider by the work email's exact domain, hands back the provider's authorize URL with `redirect_uri` naming the callback for that provider, and forwards the state cookie; an unlinked domain is a 404 with a plain explanation;
- a whole sign-in creates the account from the provider's claims, adds it as a `member` of the provider's company, and lands the session in that company rather than in the personal company every sign-up gets;
- an existing member who signs in through the provider keeps the role they already had (an `admin` stays an `admin`);
- a local account whose own address is unverified is refused before the handshake, with the `npm run verify-email` instruction, and nothing is linked;
- for a person in two companies, landing changes the session's active company to the provider's and leaves their role untouched; a non-member gets a 403 that names the company, mentions a pending invitation when there is one, and leaves the session exactly where it was.

`npm run migrate:all` was exercised against both pairs: with the enterprise URL missing it refused to run and named `ENTERPRISE_DEV_DATABASE_URL` instead of migrating the shared database and quietly skipping the other; once both branches existed it applied `0001` to `0008` to `step-07-enterprise-dev` (the shared dev database was already current), and `npm run migrate:all -- --production` did the same for `step-07-enterprise` (the shared production database was already current). Each database records its own `schema_migrations`: 8 in all four.

**Cross-tenant suite (prompt 7).** `test/tenancy/isolation.test.ts` and its `fixtures.ts` pass against the dev pair: 25 tests, 24 of them against two live companies. Company A is on the shared tier (`HYPERDRIVE`, `step-07-dev`); company B is on the enterprise tier (`HYPERDRIVE_ENTERPRISE`, `step-07-enterprise-dev`), so the same tool reaches two physically different databases. Each company has its own order, customer, product, settings, dates and an extra plain member whose token is minted before the attacks. The suite cleans up its business rows, cache entries, invitations and tier row after each run.

What it proves:

- **Every tool, listed and covered.** `tools/list` must return exactly the tools the suite knows about, so a new tool fails the suite until it gets an isolation case. Every tool rejects `org_id`, `user_id` and a KV `key` argument with `Unrecognized key`, before its handler runs.
- **No read leaks.** Eight read-only tools answer with company A's data and never B's order id, customer, product, email, user id, company id or price. `list_company_members` shows A's admin and member, not B's; `list_my_companies` marks A and omits B.
- **Guessed order ids.** A direct query for B's exact `order_id`, with and without B's `org_id`, returns no row under A's tenant. `list_orders` returns zero rows when A filters by B's customer or product name.
- **The cursor.** A cursor B made (`orgId`, order date, order id) is refused by A with `invalid cursor`, and a unit test fails if `decodeCursor` stops comparing the company. Normal paging keeps working.
- **KV keys.** A's settings are cached under `org:<A>:settings` and B's under `org:<B>:settings`; each read returns its own values, and the second read is marked cached. A note written under B's key is returned by no tool. No MCP method accepts a key.
- **Resources and prompts.** The server registers none, so `resources/list`, `resources/templates/list`, `prompts/list`, `resources/read` and `prompts/get` all answer JSON-RPC `-32601 Method not found`. A guessed `note://`, `org:<B>:settings` or `kv://` URI has no surface to reach.
- **A query with its `WHERE` removed.** Under A's tenant, `SELECT org_id, order_id FROM orders` (no filter) returns only A's row; `SELECT org_id FROM company_settings` (no filter) returns only A's. The same query on B's dedicated database returns only B's row. With no tenant set at all, the shared database returns zero orders.
- **Writes.** Moving A's own order to B's `org_id`, and inserting a settings row for B, are both refused by `WITH CHECK` with SQLSTATE `42501`. An `UPDATE` or `DELETE` that guesses B's order id matches zero rows, and B's order is still there.
- **Switching.** A JWT that names B for A's user is refused with HTTP 403 on `/mcp`, while the same user's real token still works. A browser session that calls the plugin's set-active endpoint with B is refused, and the session never ends up in B.
- **Removal.** A member's token, minted while they were a member, gets HTTP 403 on the next call after the `member` row is deleted, on both the shared and the enterprise company. A's admin still works.
- **Writes through the other tools.** A's admin can update A's settings and invite an address (the invitation row names A, not B) but cannot remove B's admin: the tool returns 404 and B's membership is unchanged. `create_order` with B's customer email writes nothing to either database.

The demotion check and the stale-token checks that do not need a second company stay in `test/tenant.test.ts`; this suite is about crossing the company line.

## 12. The deployed demo

The Worker is deployed at `https://learn-mcp-step-07.syedzeeshan021.workers.dev` (version `3778d8dc-7a1e-474b-b988-717933660f8b`). Its D1 database holds two demo companies in different tiers:

| Company | `tenants` row | Business data | Demo people |
| --- | --- | --- | --- |
| Northwind Traders (`As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2`) | `shared`, no binding, so `HYPERDRIVE` | the `step-07` production branch | `aisha@stockroom.test`, admin |
| Globex Retail (`99wIG1hfDkojjpmmWArwEesb25hhDRKM`) | `enterprise` → `HYPERDRIVE_ENTERPRISE` | the `step-07-enterprise` production branch | `marco@stockroom.test`, admin; `aisha@stockroom.test`, member (joined by invitation) |

Each company was seeded from the demo company (`npm run seed -- <orgId>`), so both start with the same 84 demo orders. One marker order was then added to each database (`NORTHWIND-ONLY-0001` in the shared one, `GLOBEX-ONLY-0001` in the enterprise one): a connection can name an order id and see it only in the database its company lives in, which tells a client test which database it reached. Northwind has 85 orders in the shared database and none in the enterprise database; Globex is the reverse.

Two things the demo needed beyond prompt 7:

- **The company picker** (`/choose-company`, `src/company-picker.ts`). A connection's token names one company for its whole life (the company is chosen at connect time), so the company has to be chosen in the browser session the connection will use. The page lists only the signed-in person's memberships from the verified session, marks the current one, and hands the choice to the organization plugin, which re-checks membership before changing the session; a company the person does not belong to is refused with 403 and the session stays where it was. A connector's sign-in now ends in this page: the sign-in page asks `/api/auth/organization/list`, and if the person belongs to more than one company it continues to `/choose-company?next=<authorize request>`; the choice is posted back with that `next`, the session's company changes, and the browser continues to the authorize request, so the token the client receives names the company just chosen. `next` is only ever followed as a same-origin path, never an absolute URL, so the page cannot be an open redirect. Without `next` the page keeps its manual flow: choose, then reconnect the client. Because a browser keeps one session per site, both the picker and the consent page also link to `/sign-out` (a POST-only sign-out that clears the session cookie and returns to `/sign-in` with the pending authorize path preserved), so a person can switch to another account in the same browser instead of reusing the previous session.
- **`list_orders` gained an `order_id` filter**, so "show me order GLOBEX-ONLY-0001" is a filter inside the tenant's own rows rather than a lookup that could ignore the tenant. `test/tenancy/isolation.test.ts` asks for B's exact id under A's token and gets zero rows, then asks for A's own id and gets it, and `test/sales-tools.test.ts` covers the filter on the demo company.

`npm run which-database -- <orgId>` answers the "which database did this company reach" question directly: it reads both production branches as `stockroom_app` in a read-only transaction, first with no company set (zero orders, the RLS policy at work) and then with `app.tenant_id` set, and prints the order count and newest orders per branch. For Northwind it reports 85 orders in `learn-mcp-step-07` and 0 in `learn-mcp-step-07-enterprise`; for Globex the numbers are reversed. The D1 `tenants` rows match that routing: Northwind is `(shared, NULL)` and Globex is `(enterprise, HYPERDRIVE_ENTERPRISE)`.

**Prompt playbook and evidence.** `DEMO.md` is the copy-paste playbook for the deployed demo: connection and reconnect steps for Claude and ChatGPT, numbered prompts for both users and both roles (list orders, member refusal, admin settings change and revert, cross-company order lookup, and the two-company picker round trip), the loop check on the deployed picker, the actual `which-database` output and routing table, and a table of what the existing screenshots in `screenshots/` cover and which manual captures are still needed for the submission checklist. The existing screenshots cover Aisha in Globex (member) in both clients, the member settings refusal, the cross-company order returning zero rows, and the picker listing both companies in Claude; still to capture in both clients are Aisha in Northwind (admin settings change, Northwind orders, `GLOBEX-ONLY-0001` refused), Marco in Globex as the second user, and the reconnect round trip without a loop. Replacing the `BETTER_AUTH_SECRET` secret invalidates existing sessions, so do that before the final capture and reconnect the clients.

**One thing still to do by hand.** The Worker secret `BETTER_AUTH_SECRET` still holds a random value generated so that `cf deploy` could create the Worker; replace it with the learner's own before connecting real clients, which invalidates existing sessions but not accounts. (The local `.dev.vars` `BETTER_AUTH_SECRET` was checked without printing it and passes the 32-byte rule: 64 hex characters, 64 bytes, not a placeholder; it was not rotated.) The enterprise development branch credentials that had stopped working were refreshed on 18 December 2026 by replacing `ENTERPRISE_DEV_DATABASE_URL` with the branch's current owner connection string and running `npm run set-role-password` (which now sets the connector password on both dev branches); `test/tenancy/isolation.test.ts` and `test/tenant-router.test.ts` passed (34 tests), and the full suite then passed (171 tests in 17 files). The deployed demo is unaffected, because it uses the production branches.

## 13. Sources

- [Neon: multitenancy](https://neon.com/docs/guides/multitenancy): project-per-user, schema-per-user and shared-schema trade-offs, project limits, per-customer PITR and regions.
- [PostgreSQL: row security policies](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) and [schemas](https://www.postgresql.org/docs/current/ddl-schemas.html).
- Book lessons [18.9](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-a-tenant-is/), [18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/), [18.12](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/what-else-carries-the-company/), [18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/), [19.7](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/), [19.9](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/one-company-per-transaction/), [19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/), [19.12](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/proving-the-data-stays-apart/).
- [Field guide F9, the multi-tenant sign-in checklist](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/field-guide-securing-connectors/#f9-the-multi-tenant-sign-in-checklist) and [F7, the multi-tenant data checklist](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/field-guide-business-data-and-retrieval/#f7-the-multi-tenant-data-checklist).
- [Cloudflare Hyperdrive with Neon](https://developers.cloudflare.com/hyperdrive/examples/connect-to-postgres/postgres-database-providers/neon/) and [Workers KV](https://developers.cloudflare.com/kv/).
