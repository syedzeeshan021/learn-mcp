https://learn-mcp-step-04.syedzeeshan021.workers.dev/mcp

# Step 04 notes: Adding Authorization with Better Auth and D1

## What this step adds

The notes server from steps 2 and 3 now sits behind OAuth sign-in:

- Only a request with a valid access token reaches `/mcp`; anything else gets `401` with a discovery challenge.
- Better Auth runs as the OAuth 2.1 authorization server inside the Worker, with **Cloudflare D1** as its database (auth data only).
- Every user belongs to a **company** (tenant) with a role (`admin` or `member`), and a first sign-in creates a personal company.
- Notes are still in Workers KV, but every key is prefixed with the company and owner: `org:<orgId>:user:<userId>:note:<noteId>`.
- A new admin-only `list_company_members` tool shows the role check working.

## Resources for this step

| Resource | Name | Identifier |
| --- | --- | --- |
| Worker | `learn-mcp-step-04` | `https://learn-mcp-step-04.syedzeeshan021.workers.dev` |
| MCP endpoint | `/mcp` | `https://learn-mcp-step-04.syedzeeshan021.workers.dev/mcp` |
| Auth database (D1) | `learn-mcp-step-04-auth` | `d0095b76-5c5e-4c17-8b03-d2496f956e21` |
| Notes store (KV) | `learn-mcp-step-04-notes` | `3fccdab26fc543b88a592d9ee7bff1e3` |
| Auth schema | `migrations/0001_auth.sql` | auth, organization and OAuth tables |

Each step has its own Worker, KV namespace and D1 database, so step 03 keeps working while step 04 is graded.

## Key concepts, in my own words

- **OAuth 2.1 for MCP.** The MCP server is an OAuth *resource server*. When it answers `401`, the client discovers the authorization server, registers (or identifies) itself, sends the user to sign in and consent, then gets an access token bound to this server's resource.
- **Better Auth.** The TypeScript auth library acting as the authorization server here: sign-in, sessions, OAuth clients, consents and token issuance.
- **Cloudflare D1.** SQLite at the edge, used only for auth data (users, sessions, clients, consents, tokens).
- **Identity in tool calls.** The verified token becomes a user ID, company ID and role that tools can trust. The model's arguments are never part of that.
- **Tenant.** A customer company. One server serves many, and no tenant sees another's people or data.
- **Role.** What a member may do inside their company, checked on the server on every call.
- **Single sign-on (SSO).** Signing in with the company account a person already has (OIDC or SAML). It proves *who* they are; the server still decides what they may do.
- **Client registration.** How an AI app identifies itself: **Client ID Metadata Documents (CIMD)** are preferred in the 2026-07-28 spec, with **Dynamic Client Registration (DCR)** as the older fallback.

## Build log, step by step

### 1. Copied step 03 into `step-04-auth/`

- Copied only source and config: `src/`, `test/`, `cloudflare.config.ts`, `package.json`, `package-lock.json`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`.
- Left the bootcamp `README.md` untouched, and did not copy `NOTES.md`, `screenshots/`, `node_modules/` or `.cloudflare/`.
- Renamed `learn-mcp-step-03` to `learn-mcp-step-04` in the Worker name, package name and MCP server name.
- Created a fresh KV namespace `learn-mcp-step-04-notes` and pointed the `NOTES` binding at it.
- `compatibilityDate` stayed `2026-12-11` (the day the step was created, UTC).

### 2. Planned the auth

Choices that shaped the build:

| Decision | Choice | Why |
| --- | --- | --- |
| Sign-in method | Email + password | No extra provider secrets; SSO is the optional extension |
| Consent | Explicit `/consent` page | Shows the OAuth consent step instead of skipping it |
| Client identity | CIMD only, DCR off | The spec prefers CIMD; DCR is only a fallback |
| Roles | `admin` / `member` | Matches the step; the company creator is admin |
| Company source | Verified token / session, re-checked in D1 | Never a tool argument |

### 3. Created the D1 database and binding

```bash
npx cf d1 create --name learn-mcp-step-04-auth
```

Binding added in `cloudflare.config.ts`:

```ts
AUTH_DB: bindings.d1({ id: "d0095b76-5c5e-4c17-8b03-d2496f956e21" }),
```

Migrations were always applied **locally first**, because `cf d1 migrations apply` writes to the remote database by default:

```bash
npx cf d1 migrations apply d0095b76-5c5e-4c17-8b03-d2496f956e21 --local
npx cf d1 migrations apply d0095b76-5c5e-4c17-8b03-d2496f956e21
```

### 4. Configured Better Auth

Packages: `better-auth`, `@better-auth/mcp`, `@better-auth/cimd`.

`src/auth.ts` builds the instance per request (the D1 binding only exists in the request environment) with:

| Option | Meaning |
| --- | --- |
| `database: env.AUTH_DB` | D1 is auto-detected by Better Auth 1.5+ |
| `secret` | Signs sessions/cookies/state; Worker secret in production, `.dev.vars` locally |
| `baseURL` | This Worker's public origin; endpoints live under `/api/auth` |
| `trustedOrigins` | Only our own origin is trusted for browser requests |
| `emailAndPassword.enabled` | The one sign-in method for this step |
| `advanced.ipAddress.ipAddressHeaders: ["cf-connecting-ip"]` | Workers have no `X-Forwarded-For` |
| `disabledPaths: ["/token"]` | The MCP plugin is the only token issuer |
| `databaseHooks.user.create.after` | Creates the personal company and points the session at it |
| `databaseHooks.session.create.before` | Sets `activeOrganizationId` for new sessions |
| `organization({ creatorRole: "admin" })` | Companies, members and roles |
| `jwt({ disableSettingJwtHeader: true })` | Signing keys and `/jwks` for token verification |
| `mcp({ resource, loginPage, consentPage })` | The OAuth server; it already extends `oauthProvider()`, so no second one |
| `cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" })` | Client identity by URL |

The schema was generated with Better Auth's CLI (the `auth` package):

```bash
npx auth generate --config auth.config.ts --output migrations/0001_auth.sql -y
```

`auth.config.ts` exists only for the CLI: it gives the generator an in-memory `node:sqlite` database, because the CLI cannot reach a D1 binding. The Worker's real config stays in `src/auth.ts`.

Better Auth is mounted in `src/index.ts` at `/api/auth/*` and `/.well-known/*`, so both the API and the discovery documents are served.

### 5. Exposed discovery metadata

Checked on the deployed server:

```bash
curl -i https://learn-mcp-step-04.syedzeeshan021.workers.dev/.well-known/oauth-protected-resource
curl -i https://learn-mcp-step-04.syedzeeshan021.workers.dev/.well-known/oauth-authorization-server/api/auth
```

- Protected resource metadata returns `resource: .../mcp` and `authorization_servers: [.../api/auth]`.
- Authorization server metadata advertises `client_id_metadata_document_supported: true`, the authorize/token/JWKS endpoints and `issuer`.

### 6. Protected `/mcp`

- `requireMcpAuth(auth, handler, { resource })` wraps the MCP handler. It verifies the token's signature, issuer, audience, expiry and the `azp` claim.
- Without a token: `401` plus `WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/mcp"`.
- `src/tenant.ts` turns the verified claims into `{ userId, orgId, role }`:
  - user from `sub`;
  - company from the token's organization claim, or from the session named by `sid`;
  - **role re-read from the D1 `member` table on every request**;
  - no company or no membership → `403`, never a guess.
- The tenant travels to the tools through `authInfo.extra.props`; the MCP handler factory reads it per request.

### 7. Made notes per-user and added the admin tool

- `notePrefix(tenant)` = `org:<orgId>:user:<userId>:note:`.
- `list_notes` lists only that prefix; `get_note`, `create_note`, `delete_note` and the `note://` resource all build keys from it.
- A note ID from another user resolves to "not found", the same as a missing note.
- `list_company_members` checks `tenant.role !== "admin"` inside the handler and returns `403 Forbidden: only company admins can list members...` for members; admins get the company's members from D1.

### 8. Deployed and connected clients

Secret set in my own terminal (value never pasted in chat):

```bash
npx cf workers secrets update BETTER_AUTH_SECRET
```

A brand-new Worker needs its secret in the first deploy, so the first deploy used `--secrets-file .dev.vars`; later deploys were plain `npx cf deploy`.

Client identity:

| Client | Client ID (CIMD URL) | Redirect URI |
| --- | --- | --- |
| Claude | `https://claude.ai/oauth/mcp-oauth-client-metadata` | `https://claude.ai/api/mcp/auth_callback` |
| ChatGPT | `https://chatgpt.com/oauth/client.json` | `https://chatgpt.com/connector_platform_oauth_redirect` |

Both identify with CIMD. Dynamic Client Registration is disabled, so an older client that only supports DCR would need it turned on.

### 9. Security review

Fixed:

- **Role mapping failed open:** any role other than `member` used to count as admin. Now only `owner`/`admin` are admin.
- **Tenant fallback:** removed the fallback to the user's first company; a token with no company, or one the user isn't a member of, is refused.
- **CORS preflight:** `OPTIONS` was answered by the auth wrapper with `401` and no CORS headers, so browser-based clients could not connect. Preflights are now answered first (`204` with `Access-Control-Allow-Origin` only for our origin, `claude.ai`, `chatgpt.com` and localhost), and the `401` challenge carries CORS headers with `Access-Control-Expose-Headers: WWW-Authenticate`.
- **Path matching:** `/api/authx` no longer routes to the auth handler (exact path or `/`).
- **CIMD fetcher:** `redirect: "manual"`; refuses `301`, `302`, `303`, `307`, `308`; allows `304` (the plugin revalidates with `If-None-Match`); rejects non-HTTPS and non-public hosts. Tests cover every case.

Known limitations, noted honestly: Workers' `fetch` does not expose DNS, so resolve-once and address pinning happen at Cloudflare's network boundary. Sign-up is open and email verification is off, which is fine for the bootcamp and would need hardening in production.

## How a connection works end to end

1. Claude/ChatGPT posts to `/mcp` without a token.
2. The server answers `401` with `WWW-Authenticate` pointing to protected-resource metadata.
3. The client reads protected-resource metadata, then authorization-server metadata.
4. The client identifies itself with its CIMD document (or registers, if DCR were enabled).
5. The server sends the browser to `/sign-in` with a signed OAuth query.
6. After sign-in, the browser returns to the authorization endpoint, which sends it to `/consent`.
7. Consent approves, and the client receives an authorization code at its redirect URI.
8. The client exchanges the code (PKCE S256) for an access token bound to `.../mcp`.
9. Every later request carries that token; the server resolves the tenant, re-checks the role, and runs the tool.

## Problems I hit and how I fixed them

| Problem | Cause | Fix |
| --- | --- | --- |
| `cf workers secrets update` failed with 404 | The Worker did not exist yet | Deploy once first (the first deploy needed `--secrets-file`) |
| `npx auth generate` failed | The CLI needs a live Kysely database | `auth.config.ts` uses in-memory `node:sqlite` |
| Tests got `401 invalid access token` | `requireMcpAuth` requires the `azp` claim | Test tokens now include `azp` (and `scope`) |
| Tests got `403 Missing Host header` | A Request built in a test has no Host header | The test helper sets `Host` |
| Claude "Couldn't connect" | CORS preflight answered by the auth wrapper | Preflight handled before auth, with CORS headers |
| Token worked but `/mcp` returned `403 No company membership` | Sign-up created the session before the personal company, so `activeOrganizationId` was `NULL` | Set the session's company after creating the company, and backfilled existing sessions |
| PKCE `plain` rejected | The provider requires `S256` | The real clients already use S256; manual tests use S256 |

## Testing and verification

- `npm run typecheck` passes.
- `npm test`: **25 tests passing** in 3 files, including:
  - `401` with discovery info when no token is sent;
  - a token minted for another server is rejected;
  - one user's note is unreadable by another, with the exact KV key checked;
  - a member is refused the admin tool, an admin is allowed;
  - the role is re-checked after a demotion (same token, now refused);
  - a token naming a company the user doesn't belong to is refused;
  - the personal company is created and set active on the session;
  - CIMD fetcher: 301/302/303/307/308 refused, 304 allowed, non-HTTPS rejected.
- Deployed end-to-end check: authorization → consent → token `200` → `/mcp` `200` with `list_notes`, `get_note`, `create_note`, `delete_note`, `list_company_members`.

### ChatGPT result

ChatGPT read all four notes in the Stockroom workspace and returned:

> Notes summary: Inspector note; Karachi Foods contract (legal review pending, Ali requested a signed copy); Lahore Retail demo (inventory synchronization question); Karachi Foods follow-up (Ali wants wholesale pricing, send Monday).
>
> Action items: follow up on the Karachi Foods legal review and send the signed contract to Ali; follow up with Lahore Retail on inventory sync; prepare the wholesale plan pricing and send it to Ali on Monday.

### Screenshots

In `screenshots/`: `claude.png`, `claude1.png`, `claude2.png`, `claude3.png`, `chatgpt.png`, `chatgpt1.png`–`chatgpt4.png`.


## Submission checklist

- [x] Fork synced with the bootcamp repo
- [X] All code for this step is in `step-04-auth/` and pushed to my fork (commit and push from GitHub Desktop)
- [x] No secrets committed (`.dev.vars.example` only; `.dev.vars` is git-ignored)
- [x] Server deployed to my own Cloudflare account and the `/mcp` URL works
- [x] Works in claude.ai and Claude Desktop (after fixing the CORS and tenant issues; see the history)
- [x] Works in ChatGPT (custom MCP server; see the notes summary above)
- [x] Screenshots committed in `screenshots/` as `claude.png` and `chatgpt.png` (plus extra shots), showing sign-in and notes in Claude and ChatGPT
- [x] `NOTES.md` starts with this step's live `/mcp` URL
- [x] Reflection is at the end of this file
- [X] Tagged `step-04-done` and pushed (to do after this file is committed)

## Reflection

**What I learned:** OAuth for MCP is about proving identity on every request, not just letting someone in once: the token names the user and the company, and the server still re-checks membership and role each time. I also learned that CIMD is replacing DCR as the way AI apps identify themselves.

**What was hard and how I got past it:** The connector kept failing even though sign-in looked fine. I reproduced the flow with fetch and real client metadata, then found two separate causes: a CORS preflight answered by the auth wrapper, and sessions whose `activeOrganizationId` was null because they were created before the personal company. I fixed both and verified the full flow end to end against the deployed server.

**What I will learn next on my own:** How SSO and Enterprise-Managed Authorization let a company's own identity provider control access, and how the next step moves business data to Neon with row-level security.
