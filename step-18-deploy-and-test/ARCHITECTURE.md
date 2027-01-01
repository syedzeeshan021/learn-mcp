# Architecture

The boundaries this server keeps, and the check that enforces them. From this
step on, coding agents write most changes to this code, and nobody reads every
line, so the shape of the server is the control: `scripts/check-architecture.sh`
fails any change that crosses a boundary below, naming the rule, file and
line, and CI runs it on every push. An agent may propose changing a rule, but
never changes a rule and the code it governs in one commit.

## The layers

```text
src/index.ts                 entrypoint: auth gate, then one McpServer per request
src/server.ts                tool, resource and prompt registrations
src/tenant.ts                the one tenant module: resolve, key/object-name helpers
src/db.ts                    the one place a Postgres connection opens (Hyperdrive)
src/tenant-db.ts             the tenant router: withTenant -> db.runAsTenant
src/sales/ retrieval/ reports/ events/ imports/
                             query code: takes a Client, never opens one
src/auth.ts companies.ts     auth and member queries (D1, auth data only)
widgets/                     standalone React widgets: no imports from src/, test/ or scripts/
```

- **The entrypoint** (`src/index.ts`) verifies the token, resolves the tenant
  once per request, builds the MCP handler, and forwards queue and scheduled
  events to the consumers. It never runs business SQL.
- **Registrations** (`src/server.ts`, `src/skills.ts`, `src/widgets.ts`) describe
  tools, resources and prompts with strict Zod schemas, and call query modules.
  Tool handlers never touch a database driver or a connection; they call
  `withTenant` (or `AUTH_DB` for membership) and pure helpers.
- **The tenant module** (`src/tenant.ts`) is the only place the verified
  context is turned into storage names: `tenantKey` for KV,
  `tenantObjectName` for Durable Objects, `tenantEnvelope` for background work.
  `tenant-db.ts` is the only router from tenant to a database binding.
- **Query modules** (`src/sales`, `src/retrieval`, `src/reports`,
  `src/events`, `src/imports`) receive a connected `Client` inside an
  open transaction and run SQL. They never import the driver, never see a
  binding, never name the tier, and never build a storage key.

## Rules the check enforces

Each rule below maps to a search in `scripts/check-architecture.sh`. Rules the
reader must judge (naming, description quality) cannot be grepped; the check's
header comment says so.

1. **Only `src/db.ts` imports the `pg` driver, and only it constructs a
   `Client`.** Query modules may `import type { Client } from "pg"` — the type
   only says "a connected client was handed to me" — but a value import would
   let tool code open its own connection, outside the tenant transaction and
   row-level security.
2. **Only `src/db.ts` runs transaction control** (`BEGIN`, `COMMIT`,
   `ROLLBACK`) **or calls `set_config`**, so the tenant can only be set for one
   transaction by `runAsTenant`, and no callback can commit another company's
   setting or hold a transaction open across requests.
3. **Only `src/tenant-db.ts` calls `runAsTenant`** (the tenant router). Every
   tool's queries go through `withTenant`; nothing else picks a binding.
4. **KV keys and Durable Object names are built only by the tenant helpers**
   (`tenantKey`, `tenantObjectName`). A bare string key such as `"settings"`
   could hand one company another company's entry. Callers may pass the helper
   inline as the KV method's first argument; they may not store a key in a
   variable or constant first.
5. **Only the modules that need a secret may touch it.** `src/index.ts` and
   `src/server.ts` read `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` from
   the Worker `env`. `src/auth.ts` and `src/confirmations.ts` read those
   values only from their typed env arguments (`AuthEnv`, `ConfirmationEnv`)
   and never import the Worker env themselves. `src/redaction.ts` may name
   both secrets only to redact them. No other module may read or name either
   secret.
6. **`orgId` or `userId` never appears in a tool input schema.** The company
   and user come only from the verified token. Every tool input is a
   `z.strictObject`, so an undeclared key is rejected, and the runtime check
   (test/tenant.test.ts) proves it.
7. **Folder imports keep the layers apart.** `src/index.ts` is the only module
   that imports `src/server.ts`, and nothing in `src/` imports
   `src/index.ts`. `src/tenant-db.ts` is the only module (apart from
   `src/db.ts` itself) that imports `src/db.ts`. Query modules in `src/sales`,
   `src/retrieval`, `src/reports`, `src/events` and `src/imports` never import
   `src/auth.ts`, `src/index.ts` or `src/server.ts`. `src/` and `widgets/`
   never import from `test/` or `scripts/`, `widgets/` never imports from
   `src/`, and neither folder may value-import the `pg` driver. Only
   `src/widgets.ts` may read the built HTML under `widgets/dist/`.

## What a change may not do

- Cross two boundaries in one commit (for example, adding a `pg` import to a
  tool *and* relaxing rule 1 so it passes).
- Edit both `ARCHITECTURE.md`/the check *and* the code a rule governs in the
  same change; a person decides each rule change on its own.
- Add a file to an allowlist in the check to make it pass. That list changes
  only when a person moves real code.

## Deliberate violation, kept as evidence

`NOTES.md` records the failure the check printed when a direct `pg` import was
temporarily added to `src/sales/summary.ts` and then reverted. If the check had
passed, it would not enforce rule 1 yet.
