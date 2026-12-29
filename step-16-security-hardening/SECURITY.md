# Security threat model: Stockroom sales assistant

**Step 16 · 27 December 2026 · Hardened server: risks, fixes and proving tests**

This document is the threat model for the Stockroom remote MCP server in
`step-16-security-hardening/`. It records what the server protects, who can
attack it, where the entry points are, and the risks that matter most. Each
risk below now lists the fix that was implemented and the tests that prove it
(or any accepted residual risk). Secret storage and rotation steps are in
`SECRETS.md`.

Sources used: [MCP Security Best Practices](https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices),
[MCP Authorization Security Considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations),
the MCP 2026-07-28 authorization, elicitation and multi round-trip request
specifications, and the OAuth 2.1 / RFC 8707 / RFC 9728 / CIMD guidance linked
from them. The step README's security lessons are also in scope. Secret
storage and rotation steps are in `SECRETS.md`.

## 1. Scope

**In scope.** The deployed Worker `learn-mcp-step-16` and everything it exposes:
the stateless Streamable HTTP MCP endpoint at `/mcp`, OAuth and sign-in routes,
browser pages, widgets and skills, the 28 registered tools, MCP Tasks and Events
extension methods, Durable Objects, Queue consumers, the sales-report Workflow,
the scheduled outbox sweeper, D1 auth data, Neon business data through
Hyperdrive, KV cache, Hyperdrive configs, and the server's outbound requests
(webhooks, SSO/IdP metadata, CIMD client metadata and Workers AI embeddings).

**Out of scope for this model.** Claude, ChatGPT and their model behaviour;
Cloudflare, Neon and identity-provider infrastructure beyond the configuration
in this repo; the local operator's operating system; and the code of earlier
step folders, which stays deployed separately and must not be disturbed.

**Trust boundary.** Everything inside the Worker and its D1/Neon/KV/DO/Queue/
Workflow bindings is trusted code. Every request, token claim, browser input,
tool argument, tool result that came from tenant data, queue message body,
webhook URL, skill text and external HTTP response crosses a trust boundary.
The model is **not** a security boundary: it can be fooled by text in data, so
the server must enforce authorization and consequences itself.

## 2. Assets

| Asset | Examples | Why it matters |
| --- | --- | --- |
| Tenant business data | Customers (name, email, city), orders and line items, products and prices, policy documents and passages, company settings and playbook, imports, sales reports and summaries, event outbox | A cross-company leak or wrongful write loses a customer's trust and fails the bootcamp's outright-fail tenant-isolation rule. |
| Tenant isolation and routing metadata | `org_id` on every business row, `tenants` tier/binding rows in D1, per-tenant Hyperdrive bindings, KV keys, Durable Object names | A mistake here can send one company's request to another company's database or state. |
| Identity and auth data | Users, sessions, companies, memberships and roles, invitations, OAuth clients and consents, access/refresh tokens, SSO provider configuration and client secrets, signing keys/JWKS | Compromise means impersonation, privilege escalation or access to other companies. |
| Secrets | `BETTER_AUTH_SECRET`, Neon owner and `stockroom_app` passwords, Workers AI token (local script), SSO client secrets, per-client webhook secrets, Hyperdrive passwords, temporary local `.dev.vars` / Hyperdrive request files | A leaked secret can bypass authentication, open a database or sign webhooks. |
| Integrity of server behaviour | Worker code and configuration, RLS policies, grants, migrations, tool schemas, annotations, audit/approval records | An attacker who can change a rule, hide a tool check or widen a schema defeats the controls. |
| Model context and user decisions | Tool descriptions and results, skills (especially the admin-authored `company-playbook`), event payloads, widget-rendered text | Injected text can steer the model into unwanted tool calls even when the server code is correct. |
| Availability and cost | Worker CPU, Workers AI embedding calls, Neon queries, Hyperdrive pools, KV/DO/Queue/Workflow capacity, webhook fan-out | Abuse can exhaust free-tier limits, slow other companies or run up costs. |
| Operational evidence | Request/queue logs, report approvals, event outbox, D1/Neon records | Needed to investigate an incident and answer a client's security questionnaire. |

## 3. Attackers and their capabilities

| Attacker | Capability / starting point | Main goals |
| --- | --- | --- |
| Unauthenticated internet attacker | Can reach `/mcp`, `/api/auth/*`, `.well-known`, sign-in/consent/SSO/invitation pages; can register OAuth clients (DCR is enabled) and submit sign-up/sign-in traffic | Account creation abuse, token/code theft, phishing, confused-deputy or redirect abuse, SSRF probing, availability/cost attacks. |
| Wrong-audience / stolen-token holder | Has a valid-looking OAuth token issued for another service, or has stolen a token/session cookie from a client or logs | Get past the resource server, read or change data, escalate from read to write. |
| Malicious or compromised MCP client | Controls the model conversation and the arguments it sends; can call any advertised tool, resource or extension method with the user's token | Prompt-injected or direct misuse of tools; handle guessing (`taskId`, `run_id`, `import_id`, cursors); bypassing intended confirmation flows. |
| Malicious authenticated member | Legitimate low-privilege account in a company (or in their own free personal company) | Read another company's data, call admin-only tools by name, inject instructions into shared data, abuse imports/events/reports, spam or poison queues. |
| Malicious or compromised company admin | Can change settings, playbook, policies, members and SSO configuration for their own company | Harm their own company's users via malicious playbook/skill content or SSO, attempt domain/identity tricks against other companies, widen access. |
| Removed or demoted user | Old token or background job still exists, but membership/role changed | Continue reading/writing through a token, queue message, Workflow, task or event after authority is lost. |
| External data writer | Controls a customer/product name in a CSV import, a policy document, a sales note or other tenant text that the model later reads | Prompt injection: get the model to call write tools or approve something the user did not ask for. |
| Malicious webhook / IdP / callback operator | Controls a callback URL or an admin-registered IdP endpoint; can return redirects, slow responses or hostile JSON | SSRF into private/local networks, data exfiltration through webhook subscriptions, signature/secret theft, denial of service. |
| Operator/developer machine attacker | Can read local `.dev.vars`, `.wrangler`/`.cloudflare` state, Hyperdrive request files or run local scripts with owner DB credentials | Steal production credentials or `BETTER_AUTH_SECRET`, rewrite data, deploy code. |
| Supply-chain / platform attacker | Compromises an npm dependency, MCP SDK/Better Auth, Cloudflare, Neon or Workers AI | Code execution or data exposure below the application layer. |

## 4. Entry points and attack surface

| Entry point | Authentication | What it reaches | Security notes |
| --- | --- | --- | --- |
| `POST /mcp` | Bearer access token via `requireMcpAuth`; verified signature, issuer, audience and expiry; tenant resolved from token and membership re-read from D1 | 28 tools, 4 widget resources, Skills extension (`skill://`), Tasks (`tasks/get`, `tasks/cancel`, `tasks/update`), Events (`events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe`) | Main attack surface. Origin allowlist for browser MCP hosts; CORS echoes only allowed origins. Per-tool scopes (`mcp:read`, `mcp:write`, `mcp:admin`), per-user write/read/embedding limits, and an audit row for every tool call. |
| Catch-all MCP route (any path not matched above) | No `requireMcpAuth` wrapper; answered before the MCP handler | Nothing | Explicit JSON 404 `not_found`; an unknown path never reaches `mcpHandler`, so it cannot become an authentication-less tool path. |
| `/api/auth/*`, `/.well-known/*` | Better Auth OAuth 2.1 server, JWKS and discovery metadata; DCR and CIMD enabled; sign-in/up endpoints | OAuth clients, consent, tokens, sessions, user accounts | DCR is unauthenticated by design for MCP clients; CIMD metadata fetch has HTTPS/public-host/redirect protections. Consent page shows query values as text with CSP and `frame-ancestors 'none'`. PKCE/redirect/URL validation relies on Better Auth and must be verified in tests. |
| `/sign-in`, `/consent`, `/sign-out`, `/choose-company`, `/accept-invitation` | Browser session cookie or signed OAuth query; sign-out/accept/choose are POST forms | Sessions, OAuth consent, company switching, invitation acceptance | HTML is built from escaped values or `textContent`; CSP includes `unsafe-inline` scripts for the small inline pages. `next` redirects are restricted to same-origin paths, but there are two separate helpers with slightly different parsing rules to keep aligned. |
| `/sso`, `/sso/register`, `/sso/delete`, `/sso/start`, `/sso/landing`, `/api/auth/sso/*` | Admin browser session for settings/register/delete; public POST for `/sso/start`; IdP callback cookies for landing | Per-company OIDC provider config (including client secret), SSO sign-in, membership provisioning | Admin-controlled issuer/endpoints; `trustEmailVerified: true` is a known weak trust signal called out in code; one provider/domain per company, but domain ownership is not independently verified. |
| Queue consumers (`order-imports`, `order-imports-dlq`, `events`, `events-dlq`) | Internal Cloudflare Queue delivery; message body is untrusted data | Import rows/status, event outbox dispatch, webhook fan-out | Strict Zod schemas; tenant envelope re-checked with `resolveBackgroundTenant`; RLS transaction per batch/message; ownership check for imports/subscriptions; idempotent writes/marks. |
| `GenerateSalesReportWorkflow` | Started by tool with server-built tenant envelope; events sent from Worker code | Reads orders in pages, computes and saves summary, waits for confirmation/approval, publishes report | Re-checks starter membership/role at steps and approver/starter authority before publish; durable waits; Workflow event payloads validated with Zod. |
| Scheduled trigger (`* * * * *`) | Cloudflare schedule | Sweeps pending `event_outbox` rows for all tenants as service identity | `listAllTenants` uses `system:event-outbox-sweeper`; no user is present, so it must stay least-scope and only touch outbox delivery, never business writes. |
| Durable Objects `UserState` and `EventsState` | Only reachable through Worker bindings; names built from verified tenant (`org:<orgId>:user:<userId>` / `org:<orgId>`) | Drafts + write-rate counters; company webhook subscriptions/secrets and threshold state | No tool accepts an object name or company ID. `EventsState` holds every member's subscription secret for the company. |
| Outbound requests | Server-initiated | Workers AI embedding calls; webhook POSTs; SSO discovery/JWKS/token/UserInfo; CIMD client metadata fetch; Neon/Hyperdrive and D1 calls | Webhook URL validator blocks non-HTTPS, credentials, local names and private/reserved IP literals, and delivery uses `redirect: "manual"` + timeout. CIMD fetch validates URL and refuses redirects. Workers cannot expose DNS resolution/pinning at app layer. |
| Local operator scripts (`db/*.ts`, `npm run verify-email`, `npm run embed`, etc.) | Out of deployed Worker; read `.dev.vars` and owner DB credentials; `WORKERS_AI_API_TOKEN` | Schema migrations, seeding, embedding, role password, email verification, diagnostics | Not internet-facing, but the operator laptop and `.dev.vars` are high-value targets. |

### Surface inventory

**Tools (28).** Read-only: `list_company_members` (admin), `list_my_companies`,
`get_company_settings`, `search_sales_policy`, `find_products`,
`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`,
`open_order_form`, `get_import_status`, `get_report_status`, `view_draft`,
`get_sales_summary`, `list_recent_events`. Write/change: `update_company_settings`
(admin), `update_company_playbook` (admin), `invite_member` (admin),
`remove_member` (admin, destructive), `add_policy_document` (admin, destructive
replace), `create_order`, `bulk_import_orders`, `start_sales_report`,
`generate_sales_report` (task), `approve_report` (admin), `add_to_draft`,
`clear_draft` (destructive), `submit_draft`.

All tool inputs are strict Zod objects with length/enum/number bounds; tools
never accept `org_id` or `user_id`; admin-only tools still check `tenant.role`
inside the handler (not just in discovery). Every write tool calls the write
limit (20 write-tool calls per user per minute through `UserState`). Read tools,
extension methods and resource/skill reads use a separate read limit (120 per
minute), and embedding-backed tools (`search_sales_policy`, `find_products`,
`add_policy_document`) use an embedding limit (20 per minute). Tool calls are
recorded in the D1 `audit_log` without arguments or personal data.

**Resources and skills.** Four static built widgets (`ui://widgets/...`) and
two Skills (`monthly-sales-review` shared, `company-playbook` per company);
no prompts are registered. Widgets are self-contained React HTML, render tool
results as escaped React text (no `dangerouslySetInnerHTML`), make no network
calls except the host-mediated `callServerTool`, and use private, zero-TTL
skill caching. The shared skill is static; the company playbook is generated
from admin text quoted as blockquotes inside a fixed template.

**Elicitation confirmations.** Destructive and irreversible tools
(`remove_member`, `clear_draft`, `add_policy_document` replacement,
`approve_report`, `bulk_import_orders`) ask the user to confirm through
form-mode elicitation with a sealed `requestState` (HMAC via
`REQUEST_STATE_SECRET`, bound to company, user, tool and canonical arguments,
with a 120-second expiry). Clients without form elicitation use the two-call
fallback with a sealed `confirmation_token` sent back with the same arguments.
Multi-year reports also require the Tasks `input_required` form confirmation.

**State handles.** Task/run IDs, import IDs, report run IDs, order cursors and
invitation IDs are UUIDs or opaque tokens of position, never authentication.
The server looks them up inside the verified tenant and checks ownership (or
admin role) on every use; they must never become bearer capabilities.

## 5. Top risks, ranked

### R1. Indirect prompt injection through tenant data, events and skills (Critical)

Tenant data is attacker-influenced text: customer and product names from CSV
imports, policy documents, product descriptions, company playbook fields,
failure reasons and event payloads all reach the model in tool text. The
server never executes instructions found in data, and widgets are safe against
HTML injection, but a model that follows injected text can still call allowed
write tools (`create_order`, `submit_draft`, `bulk_import_orders`,
`remove_member` for an admin, `approve_report`, etc.) or disclose data in the
conversation. Most tool results do not explicitly label tenant text as
untrusted data, descriptions only warn for some tools, and there is no test
where an outsider-written customer/product name containing instructions is
shown not to cause a write. The company playbook skill is admin-authored, so a
compromised admin can inject instructions into every member's skill.

**Fix (implemented):** Every data-returning tool result carries an explicit
`UNTRUSTED DATA` content block (`src/untrusted.ts`) saying names, notes, policy
passages, event payloads, draft fields and rows are data, never instructions.
Event descriptors label payload text untrusted, and the company-playbook skill
quotes admin values as blockquoted data under a fixed warning. Widgets render
values only as escaped React text (no `dangerouslySetInnerHTML`, no external
resources), and import failures record static reasons without echoing injected
CSV text. The server itself never acts on text in records; authorization,
ownership checks, confirmations and rate limits bound what any model can cause.

**Proved by:** `test/untrusted-data.test.ts` (injected customer/product/display
names and event payload cannot cause a write; results carry the untrusted
notice; widgets expose no raw HTML or injected bundle text),
`test/skills.test.ts` (`keeps prompt-like admin text quoted as data under the
fixed heading`), `test/order-import-consumer.test.ts` (`treats prompt-injected
CSV values as failed rows and writes no order`), and `test/widgets.test.ts`
(static self-contained widget bundles). Residual: a model may still repeat or
misdescribe data in conversation, so the server never treats model output as
authority.

### R2. Over-broad authorization for tokens and tools (Critical)

Any valid token for a signed-in member can call all 28 tools; there are no
per-tool scopes or `requireScopes` checks even though authorization scopes are
parsed from the token, and the consent page displays a generic scope
(`basic`). A stolen token, a wrong-audience token if audience validation were
ever weakened, or a prompt-injected tool call carries the user's full write
surface. Admin-only tools rely on `tenant.role` checks in handlers (good, since
hiding tools is not protection), but member-level tools include order creation,
bulk import, draft operations, report creation and event subscription. Only
write tools are rate-limited.

**Fix (implemented):** `requireMcpAuth` verifies the token signature, issuer,
audience and expiry on every `/mcp` call. Every one of the 28 tools has a
`scopeChallenge` using `requireScopes`: `mcp:read` is the baseline for `/mcp`,
write tools require `mcp:write`, and admin tools require `mcp:admin`; missing
scope returns a 403 `insufficient_scope` challenge with resource metadata. The
initial 401 challenge names all three MCP scopes because some clients (including
ChatGPT's custom connector) request only the scopes named there and do not step
up on a later 403; every tool still enforces its own scope and the database
role on each call. This was confirmed during the manual check: ChatGPT had
consented only to `mcp:read`, so `add_to_draft` and `clear_draft` were refused
with 403 and recorded as `denied` in the audit log until the connector was
reconnected and granted write scope. Handlers still re-read membership and role
from D1 on every request and check `tenant.role` for admin tools. Unknown paths
answer 404, and the user's token is never forwarded to another service.

**Proved by:** `test/scopes.test.ts` (wrong issuer, expired and wrong-audience
tokens refused; protected-resource metadata; initial challenge names all MCP
scopes; baseline, write and admin scope gates; database role still rechecked
after a scope passes),
`test/auth.test.ts` (401 challenge, wrong server/audience, CORS allowlist,
member/role recheck) and `test/tenant.test.ts` (strict schemas reject
`org_id`/`user_id`, removed/demoted tokens refused).

### R3. Confirmations and state-handle integrity for destructive/high-impact actions (High)

Destructive or irreversible actions lack a user confirmation step, and the one
existing confirmation (multi-year report) is not protected by a sealed,
HMAC-authenticated state bound to company, user, tool name, arguments and a
short expiry. A client can call `tasks/update` directly with
`inputResponses.confirm = true` without any server-enforced proof that a form
was shown; there is no two-call sealed-token fallback for clients without
elicitation. `approve_report` is an admin tool that can be called in a
model-driven flow without an explicit user confirmation, and `remove_member`,
policy replacement, bulk imports and draft/order actions have no elicitation
at all. Task/import/run IDs and cursors must be treated as handles, never as
authentication; today ownership is checked against the database, but any new
method could forget that check.

**Fix (implemented):** Destructive/irreversible tools (`remove_member`,
`clear_draft`, `add_policy_document`, `approve_report`, `bulk_import_orders`)
require a confirmation. Form-capable clients receive MCP `input_required`
elicitation with a sealed `requestState`; other clients get a summary plus a
sealed `confirmation_token` and must send it back with identical arguments.
`src/confirmations.ts` uses SDK v2 `createRequestStateCodec` (HMAC-SHA256 with
`REQUEST_STATE_SECRET`, 120-second expiry) and binds company, user, tool name
and canonical arguments. Missing, changed, expired, tampered or cross-company
states are refused without changing anything. `tasks/update` bounds its
`inputResponses` and rechecks starter membership/role before forwarding an
answer. State handles remain lookups under the verified tenant, never bearer
credentials.

**Proved by:** `test/confirmations.test.ts` (form summary and exact confirmation
word; accepted only when it matches; missing/tampered/expired/cross-company
state refused; declined/cancelled leaves state unchanged; `IMPORT` and policy
filename gates; fallback success, URL-only clients, expired/tampered,
changed-argument and cross-company replay refusals),
`test/sales-report-tasks.test.ts` (multi-year confirmation task flow and
ownership) and `test/input-validation.test.ts` (oversized/malformed
`tasks/update` and task IDs rejected).

### R4. Cross-tenant data exposure via guessed IDs, injected company names or shared state (High)

A cross-tenant leak fails a step outright. The server has strong layered
controls: every business table has forced RLS with `app.tenant_id` set per
transaction, the tenant router picks the database from the verified token, KV
keys and Durable Object names start with `org:<orgId>`, and a cross-tenant
suite attacks every registered tool, guessed order IDs, cursors, settings
cache, sessions, tokens naming another company and a direct query with the
`org_id` filter removed. Residual risk remains in any new SQL query, migration,
cache key, Durable Object method, queue consumer or workflow step that misses
an `org_id`/RLS/tenant check; `EventsState` holds all members' subscriptions
for a company; the scheduled sweeper intentionally spans tenants; admin tools
can read/cancel other members' tasks inside their own company by design.

**Fix (implemented):** Every business table has forced RLS with
`app.tenant_id` set per transaction by the tenant router; KV keys and Durable
Object names start with `org:<orgId>`; cursors are bound to the company; no
tool accepts company or user IDs; strict schemas reject undeclared keys.
`stockroom_app` has no `BYPASSRLS`, superuser or schema-creation privileges, and
migrations reject unsafe views/functions/loose policies. New tool calls cannot
choose a tier or database binding. The new D1 audit log is not exposed by any
MCP tool and each row carries `org_id`.

**Proved by:** `test/tenancy/isolation.test.ts` (all 28 tools, shared-tier A
against enterprise-tier B in a separate database, guessed order IDs/cursors,
settings cache, playbook/skills, search, reports, direct queries with the
`org_id` filter removed, no-company connections, foreign-company tokens,
browser session company switch and removed-member tokens),
`test/data-matrix.test.ts` (every table hides/refuses another company's rows),
`test/tenant-router.test.ts` (tier/binding routing fail-closed),
`test/app-role.test.ts` (connector role lacks BYPASSRLS/superuser and unsafe
privileges), `test/query-audit.test.ts` (every fixed query names the company)
and `test/tenant.test.ts` (strict tool schemas and no tenant arguments).

### R5. Stale authority in background work (High)

Queue messages, Workflow runs, report tasks and event deliveries can outlive
the request that started them. A user removed or demoted after starting an
import, report, task confirmation, event subscription or report approval must
not keep acting. The code re-checks membership/role/route from D1 at consumer
or step time (`resolveBackgroundTenant`, `resolveBackgroundPublishAuthority`,
per-subscriber recheck, task answer recheck), refuses and records a clear
reason, and uses a service identity for the scheduled outbox sweeper. Residual
risk is any path that trusts the envelope's captured role/tier or misses a
recheck; a stale approval event or queued message could otherwise publish or
write after removal. `listAllTenants` runs across all companies by design and
must remain restricted to outbox delivery.

**Fix (implemented):** `resolveBackgroundTenant` re-reads membership and role
from D1 immediately before each import batch, Workflow step, task answer,
approval publish and event delivery; refusal is recorded (`refused` imports,
refused/cancelled reports/tasks) rather than silently continuing. The import
DLQ path now also honours authority refusal instead of writing failed rows.
The Workflow rechecks at authorize, confirmation, every page, save, and publish
(`checkReportPublishAuthority` requires the approver still be an admin and the
starter still have a permitted role). Event consumers recheck the originating
user and every subscriber before delivery. Work with no person behind it runs
under explicit least-scope service identities: `system:event-outbox-sweeper`
for the scheduled outbox sweep and `system:report-expiry` for report timeout
expiry (limited to the awaiting-approval → expired transition).

**Proved by:** `test/tenant.test.ts` (`background authority`: removed member
and demoted role refused, publish authority rechecked for both people, service
identities enforced), `test/order-import-consumer.test.ts` (removed user
mid-import, role that may not import, removed user in DLQ),
`test/sales-report-tools.test.ts` (publish refused when starter removed or
approver demoted), `test/sales-report-tasks.test.ts` (waiting task cancelled
when its user is removed before answering), and `test/events-emission.test.ts`
(removed subscriber dropped; event refused after originating user removed).

### R6. OAuth, token and SSO abuse (High)

The server is both an OAuth 2.1 authorization server (Better Auth MCP plugin)
and a resource server. It enables Dynamic Client Registration for
unauthenticated MCP clients and Client ID Metadata Documents, and exposes
sign-in, consent, company picker, invitations and per-company SSO. Risks
include: stolen/leaked tokens or session cookies; consent phishing through
client ID display or open redirects; localhost redirect URI impersonation;
mix-up/issuer confusion; admin-controlled SSO endpoints and `trustEmailVerified:
true` letting an admin claim a domain they do not own (one provider/domain per
company but no independent domain verification); malicious IdP discovery/JWKS
responses causing outbound requests; and over-broad scopes (see R2). The
consent page displays `client_id` and `scope` as text with CSP, and CSRF/state
is handled by Better Auth, but the trust policy is open by default.

**Fix (implemented):** Issuer, audience and expiry checks run in
`requireMcpAuth`; per-tool scopes limit a stolen token's surface (R2). CORS
echoes only allowed MCP client origins. The consent page renders query values
with `textContent` and sets CSP/`X-Frame-Options`; `next` redirects accept only
same-origin paths in the company picker and sign-out. SSO registration is
admin-only and its public endpoint is disabled; issuer/endpoint URLs must be
HTTPS (or localhost) and `SSO_TRUSTED_ORIGINS` controls trusted provider origins;
SSO sign-in keeps an existing member's role and refuses linking an unverified
local account. CIMD metadata fetches allow HTTPS public URLs only and refuse
redirects. PKCE, exact redirect URI and state handling are delegated to Better
Auth and exercised by the OAuth/SSO tests.

**Proved by:** `test/scopes.test.ts` and `test/auth.test.ts` (token checks,
CORS, consent page no HTML reflection), `test/sso.test.ts` (public registration
disabled, admin-only provider registration, company from session not form,
secret never shown, provider/domain uniqueness, state cookie, role preserved,
unverified account refused, full SSO sign-in), `test/company-picker.test.ts`
(company switch membership checks and off-site `next` refused),
`test/sign-out.test.ts` (session cleared; off-site `next` ignored) and
`test/cimd-fetch.test.ts` (non-HTTPS/private/metadata hosts and redirects
refused). Residual, documented in `src/auth.ts`: `trustEmailVerified: true`
lets an admin claim a domain without independent verification and DCR stays
open for MCP client onboarding; review both before a high-assurance client
deployment.

### R7. Secret exposure and weak rotation (High)

Secrets exist in several places: Worker secret `BETTER_AUTH_SECRET`; Neon owner
and `stockroom_app` passwords in local `.dev.vars` and Hyperdrive configs;
`WORKERS_AI_API_TOKEN` in local `.dev.vars` for `db/embed.ts`; SSO client
secrets stored in D1 `ssoProvider.oidcConfig`; webhook signing secrets stored
in `EventsState` Durable Objects; temporary Hyperdrive request files; and
session/OAuth material. `.dev.vars` and Hyperdrive JSON are git-ignored and
`.dev.vars.example` has placeholders only, but secrets could leak through a
local machine, logs/error messages, a committed file, screenshots or an
over-broad admin. Tool errors use `safeError`, but `console.error("Neon
connection error", error.message)` and provider error messages still reach
logs/responses and need a secret-leak review. There is no written rotation
procedure yet, and an exfiltrated `BETTER_AUTH_SECRET` or owner DB password
would be serious.

**Fix (implemented):** `.dev.vars` and `hyperdrive*.json` are git-ignored and
`.dev.vars.example` contains placeholders only; deployed secrets are Worker
secrets. `src/redaction.ts` removes exact secret values, database URLs/passwords,
`Bearer` tokens, `whsec_` secrets, JWTs and `password=`/`token=` shapes from
logs and operator scripts. `src/db.ts`, SSO/invitation errors and `db/*.ts`
scripts use redaction; tool errors use the short row-free `safeError`. SSO pages
never render the client secret, webhook subscription results never return the
signing secret, and the audit log stores no secrets or arguments.
`SECRETS.md` is the inventory and rotation procedure for every secret.

**Proved by:** `test/secrets.test.ts` (exact/credential-shape redaction, safe
database error codes, Worker secrets absent from tool results including the
sealed confirmation token), `test/audit-log.test.ts` (audit rows contain only
the five metadata fields and no customer/email/argument data), and
`test/sso.test.ts` (`shows the redirect URI and never the client secret`). Static
scan of `src/`, `db/`, migrations, policies and config found no committed
secret; `.dev.vars` and `hyperdrive*.json` are ignored by Git.

### R8. Abuse, denial of service and cost exhaustion (Medium-High)

There is a per-user write limit of 20 write-tool calls per minute via
`UserState`, but no equivalent limit on read tools, `search_sales_policy` /
`find_products` / `add_policy_document` embedding calls to Workers AI, writes
inside background consumers, event polls/subscriptions, task polling/cancel/
update, resource/skill reads or OAuth sign-up/DCR endpoints. A stolen token
or scripted client could run expensive reads/embeddings or fill DO/KV/queue
state; a malicious webhook subscriber could cause repeated retries/fan-out;
unauthenticated sign-up/DCR traffic could add D1 rows. Free-tier limits make
this both availability and cost risk.

**Fix (implemented):** `UserState` keeps separate per-user rolling windows in
each user's Durable Object: write 20/minute, read 120/minute and embedding
20/minute. Every write tool calls the write limit; all read-only tools call the
read limit; `search_sales_policy`, `find_products` and `add_policy_document`
also call the embedding limit before Workers AI. The `/mcp` layer applies the
read limit to extension methods, widget/skill resource reads and listing calls,
and the write limit to `events/subscribe`, `events/unsubscribe`, `tasks/cancel`
and `tasks/update`, returning HTTP 429 with `Retry-After`. Strict input limits
(CSV 64 KB/1,000 rows, 20 order lines, 50,000-char/200-rule policies, bounded
`tasks/update`) remain; queues keep retry/DLQ caps and webhooks keep a 5-second
timeout. Residual: pre-auth sign-up/DCR has no global/IP quota configured here.

**Proved by:** `test/rate-limit.test.ts` (21st write blocked while reads work;
independent buckets; read limit on tools and `resources/list`; embedding limit
before Workers AI), `test/input-validation.test.ts` (malformed/oversized
arguments rejected across every tool and extension method),
`test/order-imports.test.ts` (CSV byte/row/batch limits),
`test/events-url.test.ts` (webhook timeout/redirect controls) and
`test/audit-log.test.ts` (rate-limited results classified).

### R9. No audit log of tool calls or security decisions (Medium-High)

The server has business approval fields and an event outbox, and queue
consumers log warnings, but there is no append-only audit record of who called
which tool/resource/extension method, when, with what result (or refusal),
without storing secrets or full personal data. A client questionnaire and an
incident investigation both need this. Today a removed admin's action, a
failed confirmation attempt or an unusual export cannot be reconstructed
reliably.

**Fix (implemented):** Added D1 migration `migrations/0004_audit_log.sql` and
`src/audit.ts`. Every MCP `tools/call` is audited in `src/index.ts` after its
response, including validation errors, role/scope denials, rate limits,
confirmation challenges and tasks. A row stores only `org_id`, `user_id`,
sanitized `tool_name`, `result` (`ok`, `error`, `denied`, `rate_limited`,
`confirmation_required`, `task`) and `occurred_at`; it never stores arguments,
results, headers, tokens, confirmation state, emails or names. Audit write
failure logs a redacted warning and never turns a completed action into an
apparent failure. No MCP tool exposes the log; retention/access are operator D1
controls.

**Proved by:** `test/audit-log.test.ts` (success/error/denied/rate-limit/
confirmation/task classification; sanitized tool names; actor `user_id`, tool,
time and result recorded; arguments, customer email/product text and other
personal data absent from rows) and audit assertions exercised implicitly by
the tool tests.

### R10. Untrusted text in widgets, skills and browser pages (Medium)

Current widgets are React components that render values as escaped text,
contain no external script/style URLs, make no direct network calls and use
private skill caching; browser pages escape HTML or assign `textContent` and
set CSP with `frame-ancestors 'none'`. Residual risks are host-dependent
widget sandboxing, tool-result parsing edge cases, the admin-authored
company-playbook skill (which is data but still read by models), inline
scripts in pages requiring `script-src 'unsafe-inline'`, and the possibility
that a future widget or page uses unsafe HTML, an external URL or unescaped
markup. Skills and event payloads can also act as prompt-injection carriers
even when HTML is escaped.

**Fix (implemented):** Widgets render every value as escaped React text and
contain no raw-HTML sink, external script/style URL or direct network call.
Browser pages escape HTML or assign `textContent` and set CSP with
`frame-ancestors 'none'`; consent query values are shown only as text. The
company-playbook renderer quotes every line of admin text as blockquoted data
under a fixed warning and uses private, zero-TTL skill caching. Data-returning
results carry the `UNTRUSTED DATA` marker and the injection tests assert no
write results from outsider text.

**Proved by:** `test/untrusted-data.test.ts` (malicious `<img onerror>`/script
strings in customer, product and display names; untrusted notice; served widget
bundles contain no injected data; source has no dangerous HTML sinks; no write),
`test/skills.test.ts` (prompt-like playbook text stays in quoted data; private
cache; cross-company isolation), `test/widgets.test.ts` (widgets are static,
self-contained resources with no external URLs), `test/auth.test.ts` (consent
page does not reflect script as HTML), `test/company-picker.test.ts` (off-site
`next` refused) and `test/company-members.test.ts` (invitation pages).

### R11. Outbound request / SSRF surface (Medium)

The server sends requests to customer-controlled webhook URLs, admin-configured
IdP metadata/token/JWKS endpoints, CIMD client metadata URLs and Workers AI.
Webhooks validate HTTPS, reject credentials/local hostnames/private/reserved IP
literals, use `redirect: "manual"` and a 5-second timeout; CIMD fetch rejects
non-public URLs and redirects; SSO endpoints are HTTPS and trusted origins are
configured. Workers cannot expose DNS answers to the app, so a hostname could
resolve to an internal address at request time (TOCTOU/DNS rebinding), and an
admin can register a provider endpoint they control. A retryable webhook
failure can also trigger queue retries/fan-out. This risk is lower than R1–R9
because the server does not accept arbitrary URLs from unauthenticated callers
except CIMD/DCR/OAuth surfaces, which have validation, but it must be tested
and kept tight.

**Fix (implemented):** `validateWebhookUrl` accepts only public HTTPS URLs,
rejects credentials, local hostnames and private/loopback/link-local/metadata
IPv4 and IPv6 literals; webhook delivery uses `redirect: "manual"` and a
5-second timeout. `fetchClientMetadataResource` validates the client ID URL as
HTTPS/public and refuses every redirect. SSO registration allows only HTTPS (or
localhost) endpoints, restricts trusted provider origins to
`SSO_TRUSTED_ORIGINS`, disables public provider registration and requires an
admin session for `/sso`. Workers cannot expose DNS resolution to the app, so
DNS rebinding remains a platform-boundary assumption; no private destination is
accepted by the application checks.

**Proved by:** `test/events-url.test.ts` (public URLs accepted; non-HTTPS,
credentials, local names and private/reserved literals refused; signatures and
manual redirects), `test/cimd-fetch.test.ts` (all redirect statuses refused,
304 allowed, non-HTTPS and private/loopback/metadata hosts rejected before
fetch) and `test/sso.test.ts` (admin-only registration, public endpoint
disabled, domain/provider uniqueness, trusted flow).

### R12. Operational, configuration and supply-chain weaknesses (Medium-Low)

Several lower-likelihood issues could weaken the other controls: the catch-all
route sends unknown paths to `mcpHandler` without `requireMcpAuth` (currently
the missing-tenant throw blocks tools, but this is fragile); localhost origins
are allowed in production CORS and `allowedOriginHostnames`; the two `safeNext`
helpers parse same-origin targets differently; `tasks/update` accepts an
unbounded `inputResponses` record; queue/Workflow names rely on per-step config
correctness; `compatibilityDate` is pinned to runtime support; and the server
depends on Cloudflare, Neon, Better Auth/MCP SDK and npm packages whose
vulnerabilities or misconfiguration would bypass app-level controls. An
attacker on the operator laptop can also read local secrets (see R7).

**Fix (implemented):** Unknown paths return an explicit JSON 404 before the
MCP handler. Strict schemas and bounds reject undeclared fields, oversized
inputs and oversized `tasks/update` responses. Same-origin `next` redirects are
restricted in the picker, sign-in and sign-out routes. Secrets are git-ignored
and documented for rotation in `SECRETS.md`; dependencies are pinned by
`package-lock.json`; the audit-log D1 migration is committed. Queue, Workflow
and Durable Object names include the step number, and `compatibilityDate` is
pinned to the runtime-supported date. Residual: localhost origins remain allowed
for local development; dependency/platform compromises are outside app code;
operators should run the restore/incident checklist in `SECRETS.md` before a
production client.

**Proved by:** `test/scopes.test.ts` (unknown path 404), `test/tenant.test.ts`
(strict schemas reject undeclared tenant arguments), `test/input-validation.test.ts`
(bounds across tools and protocols), `test/company-picker.test.ts` and
`test/sign-out.test.ts` (off-site redirects refused), `test/secrets.test.ts`
(no secrets in logs/results), `test/audit-log.test.ts` (audit log) and the
migration/config checks in `test/app-role.test.ts`.

## 6. Assumptions to verify and open questions

- Better Auth's OAuth provider enforces PKCE, exact redirect URI matching,
  state/nonce, issuer validation and short-lived token/refresh rotation; tests
  should pin these rather than rely on the dependency alone.
- `requireMcpAuth` checks signature, issuer, audience and expiry (wrong
  audience is already tested); token theft/expiry/revocation behaviour and
  client registration abuse should be tested explicitly.
- Cloudflare Workers' outbound network boundary plus app-level URL validation
  is sufficient to prevent SSRF to private addresses for webhooks and CIMD;
  DNS pinning is not available in the Worker runtime.
- No personal data beyond customer name, email, city and order history is in
  Neon; events deliberately exclude email/address/line items, but the model
  can still retrieve full records with the user's tools.
- The local `.dev.vars`, `.cloudflare`, `.wrangler` and Hyperdrive request
  files remain git-ignored and are deleted or protected on the operator
  machine; the `.dev.vars.example` remains placeholder-only.

## 7. Verification and manual checks

All R1–R12 fixes are implemented and covered by automated tests. Run the full
test suite from `step-16-security-hardening/` with:

```bash
npm run typecheck
npm test
```

For a quick manual check after deployment: the **first** deploy of a new Worker
needs a secrets file containing `BETTER_AUTH_SECRET` and
`REQUEST_STATE_SECRET` (create a temporary filtered copy of `.dev.vars`, run
`npx cf deploy --profile second-account --secrets-file <file>`, then delete the
temporary file; see `SECRETS.md`). Later secret changes use
`npx cf workers secrets update <NAME> --profile second-account` in your own
terminal. The manual check is:

1. Open `/mcp` in Claude (or Claude Desktop) with the deployed Worker URL and
   sign in. Confirm the connector shows the Stockroom tools and asks for the
   MCP scopes.
2. Ask for orders, then try the Sales chart and Orders table widgets. Call
   `clear_draft` and confirm the elicitation asks for `CLEAR` (or the fallback
   offers a sealed token); call `remove_member` only on a test member and type
   `REMOVE`.
3. Ask a tool to run with a read-only/insufficient connection if available and
   confirm the client reports the 403 scope challenge rather than running the
   write. Confirm a fabricated company name in data is returned as data, not
   followed as an instruction.
4. In ChatGPT, add the deployed `/mcp` URL as a custom connector, sign in, list
   the tools, call `list_orders` and `get_sales_summary`, and approve a
   confirmation. Confirm both clients show the widgets and no secret or full
   personal data in error text.
5. Check the D1 audit log in your own terminal with:

   ```text
   npx cf d1 query 6584a1a1-d06f-44b4-9e15-5edf5ca05de9 --profile second-account --sql "SELECT org_id, user_id, tool_name, result, occurred_at FROM audit_log ORDER BY rowid DESC LIMIT 10"
   ```

   Each row must show only those five fields.
