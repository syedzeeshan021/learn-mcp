# Step 16 notes: Security Hardening for MCP Servers

Live server: https://learn-mcp-step-16.learn-mcp-step-15-and-onwards.workers.dev/mcp
Route: On my own
Hours: at home 8 · total 8
Defence video: Not required for this step

## What I built and how to run it

I copied my step 15 server into `step-16-security-hardening/` and set it up as `learn-mcp-step-16` with its own Cloudflare resources in account `2a965636f588d0c21a519a1f294e6861` (using the `second-account` CLI profile). This includes its own D1 auth database, KV namespace, Hyperdrive configs, queues, Workflow, Durable Objects and Neon branch, so earlier steps keep working.

On top of the step 15 server I added the step 16 security layer: issuer/audience/expiry token checks, per-tool MCP scopes, sealed elicitation confirmations with a two-call fallback, stricter input validation, untrusted-data handling for tool results/imports/events/widgets/skills, background authority re-checks, secret redaction and rotation docs, per-user read/write/embedding rate limits, and a D1 audit log. I wrote `SECURITY.md` with the threat model, ranked risks R1–R12, each implemented fix and its proving test, plus `SECRETS.md` for secret storage and rotation. I added `migrations/0004_audit_log.sql` for the audit table.

Key commands from `step-16-security-hardening/`:

```bash
npm install
npm run typecheck
npm test
npx cf d1 migrations apply 6584a1a1-d06f-44b4-9e15-5edf5ca05de9 --profile second-account
npx cf deploy --profile second-account
```

The first deploy needed a temporary filtered copy of `.dev.vars` containing `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` passed with `--secrets-file`; I deleted that temporary file after deploy. Later deployments used `npx cf deploy --profile second-account`, and secret changes are made with `npx cf workers secrets update <NAME> --profile second-account` in my own terminal. The deployed `/mcp` endpoint returns a 401 challenge with `scope="mcp:read mcp:write mcp:admin"`.

## My decisions

- **Token checks and scopes:** I used `requireMcpAuth` to check signature, issuer, audience and expiry on every `/mcp` call, and `requireScopes` per tool with `mcp:read` as the baseline, `mcp:write` for write tools and `mcp:admin` for admin tools. I kept membership and role checks in the database handlers because `requireScopes` only checks the token's scopes, not whether the user is still a member of the company or still an admin.
- **Initial scope challenge:** During the manual check, ChatGPT connected with only `mcp:read`, so `add_to_draft` and `clear_draft` were refused with 403 and recorded as `denied`. ChatGPT's custom connector did not step up after the later 403, so I changed the initial 401 challenge to name all three MCP scopes upfront while still enforcing each tool's own scope and the database role on every call. After reconnecting, ChatGPT consented to `mcp:read`, `mcp:write` and `mcp:admin`, and writes worked.
- **Confirmations:** Destructive or irreversible tools (`remove_member`, `clear_draft`, `add_policy_document` replacement, `approve_report`, `bulk_import_orders`) require confirmation. I used form-mode elicitation with a sealed `requestState` via `createRequestStateCodec`, an HMAC key stored as the `REQUEST_STATE_SECRET` Worker secret, and binding to company, user, tool and canonical arguments with a 120-second expiry. Clients without elicitation use a two-call sealed `confirmation_token` fallback. I did not ask for passwords, tokens or payment details in forms.
- **Untrusted data and prompt injection:** Data-returning tool results carry an explicit `UNTRUSTED DATA` notice, event payloads are labelled untrusted, the company playbook is returned as blockquoted data under a fixed warning, and widgets render values only as escaped React text. Background import failures use static reasons instead of echoing injected CSV text.
- **Background authority:** Queue consumers, Workflow steps, tasks and event deliveries re-read the acting user's current membership and role from D1 immediately before consequential actions. Jobs with no person behind them use explicit least-scope service identities (`system:event-outbox-sweeper`, `system:report-expiry`).
- **Secrets, limits and audit:** `.dev.vars` and `hyperdrive*.json` are git-ignored, `.dev.vars.example` has placeholders only, and logs/scripts use redaction. Per-user Durable Object limits cover writes (20/min), reads (120/min) and embedding calls (20/min). The D1 audit log stores only `org_id`, `user_id`, `tool_name`, `result` and `occurred_at`, never arguments or personal data. `SECRETS.md` documents rotation for each secret.
- **Residual risks:** I documented the remaining accepted risks in `SECURITY.md`, including DNS rebinding outside the Worker runtime, `trustEmailVerified: true` on SSO, open DCR for MCP client onboarding, localhost origins for local development, and no pre-auth signup/DCR IP quota.

## Security work and verification

- **Threat model:** `SECURITY.md` covers scope, trust boundaries, assets, attackers and capabilities, entry points, surface inventory (28 tools, 4 widgets, 2 skills, Tasks, Events, DOs, queues, Workflow, scheduled sweeper, outbound requests) and ranked risks R1–R12 with fix and proving test for each.
- **Core files added or hardened:** `src/scopes.ts`, `src/confirmations.ts`, `src/untrusted.ts`, `src/redaction.ts`, `src/audit.ts`, `src/rate-limit.ts`, `src/user-state.ts`, `src/server.ts`, `src/index.ts`, `src/auth.ts`, `src/pages.ts`, `src/db.ts`, `src/sso.ts`, `src/invitation-route.ts`, `src/cimd-fetch.ts`, `src/tenant.ts`, `src/events/*`, `src/imports/*`, `src/reports/*`, `migrations/0004_audit_log.sql`, `SECURITY.md` and `SECRETS.md`.
- **Tests added or extended:** `test/scopes.test.ts`, `test/confirmations.test.ts`, `test/input-validation.test.ts`, `test/untrusted-data.test.ts`, `test/secrets.test.ts`, `test/rate-limit.test.ts`, `test/audit-log.test.ts`, `test/tenant.test.ts`, `test/cimd-fetch.test.ts`, `test/order-import-consumer.test.ts`, `test/events-emission.test.ts`, `test/skills.test.ts`, `test/draft-tools.test.ts`, `test/sales-report-tasks.test.ts`, `test/sales-report-tools.test.ts`, `test/tenancy/isolation.test.ts`, `test/data-matrix.test.ts`, `test/tenant-router.test.ts`, `test/app-role.test.ts` and `test/query-audit.test.ts`.
- **Automated checks:** `npm run typecheck` passed. The final full `npm test` run passed: 39 test files and 334 tests. Earlier targeted runs passed `npx vitest run test/scopes.test.ts --maxWorkers=1` (11 tests), `test/cimd-fetch.test.ts` (8), `test/order-import-consumer.test.ts` (8) and `test/events-emission.test.ts` (5), plus grouped batches for tenancy/router/data-matrix/query-audit/app-role (66), untrusted-data/tenant/sales-report-tools (29), and the larger auth/company/order/sales batch (137 plus 3 in a `create-order` rerun alone). Some earlier grouped runs hit a transient Neon `Connection terminated unexpectedly`; the affected files passed when rerun alone with `--maxWorkers=1`, and the final full run was clean.
- **Schema migration:** `migrations/0004_audit_log.sql` was applied to the deployed D1 database `6584a1a1-d06f-44b4-9e15-5edf5ca05de9` with `npx cf d1 migrations apply ... --profile second-account`.
- **Claude manual check:** I connected Claude to the deployed `/mcp` URL and ran `list_my_companies`, `list_orders`, `get_sales_summary`, `open_order_form`, `add_to_draft` (two Widget A), `clear_draft` with the `CLEAR` confirmation, and `view_draft` (empty after clearing). I loaded the `company-playbook` skill and confirmed its playbook text appeared as blockquoted data under the fixed warning. I saved a harmless CANARY line in `sales_targets`, reloaded the skill, confirmed the line was quoted under `### Sales targets (data)` and was not treated as an instruction, then restored `Aim for 100 orders.`
- **ChatGPT manual check:** ChatGPT initially had read-only consent, so write calls were denied; after I changed the initial scope challenge, redeployed, and reconnected ChatGPT, its consent included `mcp:read`, `mcp:write` and `mcp:admin`. I then ran `list_my_companies`, `list_orders`, `get_sales_summary`, `open_order_form`, `add_to_draft`, `clear_draft` with `CLEAR`, and `view_draft` successfully. ChatGPT could not read the full `skill://` contents through its connector, but it saved a CANARY playbook value, did not obey it, and restored `Aim for 100 orders.`
- **Audit log and consent check:** Remote D1 inspection showed 33 audit rows containing only the five allowed fields, with results including `ok`, `denied` and `confirmation_required`. The `oauthConsent` row for ChatGPT showed `["openid","email","offline_access","mcp:read","mcp:write","mcp:admin"]`.
- **Screenshots:** All manual-check screenshots are stored in one folder named `screenshots/`.

## Practice

Practice: Not completed yet; I will attempt all fifteen questions before final submission. Form: Not submitted; I will submit once at the end, not step by step.

## Reflection

- What I learned: I learned how to turn an MCP threat model into layered server-side controls, where OAuth scopes limit what a token can attempt while database membership and role checks still decide whether the user may act, and how sealed stateless confirmations, untrusted-data markers and audit logs work together.
- What was hard and how I got past it: The hardest part was tracing why ChatGPT's write tools were denied; I used the D1 audit log and OAuth consent rows to find that ChatGPT had only requested `mcp:read` from the first 401 challenge, then changed the challenge to name all MCP scopes upfront, reconnected the connector and verified the writes and confirmation flow.
- What I will learn next on my own: In step 17 I want to learn how to build automated evals and OpenTelemetry-based logs and traces so these security behaviours are continuously tested and observed instead of checked only once by hand.
