# Secrets: storage and rotation

**Step 16 · 27 December 2026**

This page lists every secret this step uses, where it lives, and how to rotate
it. It is the rotation companion to `SECURITY.md`. Never paste a secret value
into a chat, an issue, a commit, a test fixture or a log line.

## Rules that keep secrets out of code, logs and tool results

- `.dev.vars` is git-ignored and `.dev.vars.example` contains placeholders only.
  `hyperdrive.json` and `hyperdrive-enterprise.json` are git-ignored because a
  Hyperdrive create request carries the database password.
- Worker secrets are deployed with `npx cf workers secrets update <NAME>` in
  your own terminal. The value is typed at the hidden prompt, never placed in a
  prompt or a file the agent reads.
- Tool errors use a short, row-free error code or name, never a raw database or
  provider message. Connection-error logs and operator scripts redact exact
  secret values, connection URLs, `Bearer` tokens, `whsec_` secrets, JWTs and
  `password=...`/`token=...` shapes (`src/redaction.ts`).
- Tool results never return `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`,
  connection strings, provider tokens, SSO client secrets or webhook signing
  secrets. The SSO page shows the redirect URI and provider id, never the
  client secret; the event subscription response returns the subscription id
  and refresh time, never the signing secret.
- The audit log records only `org_id`, `user_id`, `tool_name`, `result` and
  `occurred_at`. It never records arguments, results, headers, tokens,
  confirmation state, email addresses or names.
- Rotate immediately if a value appears in a screenshot, terminal history, log,
  issue, shared file or message. Rotate the dependent value too when one secret
  embeds another (for example a new database password also changes the
  Hyperdrive connection string).

## Secret inventory and rotation

| # | Secret | Where it lives / what uses it | Rotation |
| --- | --- | --- | --- |
| 1 | `BETTER_AUTH_SECRET` | Worker secret for `learn-mcp-step-16`; local `.dev.vars`; signs Better Auth sessions, cookies, OAuth state and signed query strings. | Generate a new 32-byte random value (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`), run `npx cf workers secrets update BETTER_AUTH_SECRET` in your terminal and paste it at the prompt. Put the same new value in `.dev.vars` for local work, then redeploy/restart the Worker. Old sessions, cookies and in-flight OAuth flows become invalid: tell users to sign in and reconnect their MCP client. Verify with a fresh sign-in and `/mcp` call. |
| 2 | `REQUEST_STATE_SECRET` | Worker secret for `learn-mcp-step-16`; local `.dev.vars`; HMAC key for sealed confirmation `requestState` and two-call `confirmation_token` values. | Generate a **separate** 32-byte random value, run `npx cf workers secrets update REQUEST_STATE_SECRET`, paste it at the hidden prompt, update `.dev.vars`, and redeploy/restart. Pending confirmations from the old key are refused when retried (they expire within 120 seconds anyway); users simply call the tool again to get a fresh confirmation. Verify an old confirmation token is refused and a new `clear_draft` or `remove_member` challenge succeeds. |
| 3 | `DATABASE_URL`, `DEV_DATABASE_URL`, `ENTERPRISE_DATABASE_URL`, `ENTERPRISE_DEV_DATABASE_URL` | Owner connections in the git-ignored `.dev.vars`; used only by local operator scripts (`migrate`, `migrate:all`, `seed`, `embed`, `set-role-password`, `verify-email`). Never sent to the Worker. | Reset the Neon role password in the Neon console (or with `ALTER ROLE` from a trusted owner session), then update each matching `.dev.vars` URL and any password manager. The production owner URLs are used only explicitly for production migrations/seeds; keep them out of the Worker and code. Verify with `npm run migrate` against the dev branch and, if you use production scripts, with the production owner URL passed explicitly. Rotating the owner password does not affect the Worker's connector role. |
| 4 | `APP_DB_PASSWORD` and the `stockroom_app` role password | `.dev.vars` `APP_DB_PASSWORD`; embedded in `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` and `..._ENTERPRISE`; embedded in the deployed Hyperdrive configs (`HYPERDRIVE` id `4c5e09566481494ab78b34bfea7755e9`, `HYPERDRIVE_ENTERPRISE` id `4dc7c2658aae46d2b9c58d6b6d427569`). The Worker reaches Neon only through those Hyperdrive bindings. | Generate a new strong password. On the shared and enterprise **dev** branches, set `APP_DB_PASSWORD` in `.dev.vars` and run `npm run set-role-password -- --shared` and `npm run set-role-password -- --enterprise` (or pass an explicit branch URL). For production and enterprise databases, change `stockroom_app`'s password in Neon from the Neon console/SQL, then update both Hyperdrive configs' origin URL with the new password in the Cloudflare dashboard (Hyperdrive → edit configuration) or with the Cloudflare CLI, and update the local dev connection strings in `.dev.vars`. Redeploy or allow the Worker to pick up the updated binding. Do shared and enterprise together and expect a brief reconnect while old database connections drain. Verify by running a tenant-scoped tool on the shared and enterprise tiers; `npm run which-database` checks routing without printing the password. |
| 5 | `WORKERS_AI_API_TOKEN` | Local `.dev.vars` only; used by `npm run embed` and `npm run eval:retrieval` to call Workers AI over REST with Workers AI Read permission. Never a Worker binding. | Create a replacement API token in the Cloudflare dashboard with Workers AI Read (and the right account scope), update `WORKERS_AI_API_TOKEN` in `.dev.vars`, verify `npm run eval:retrieval` (or `npm run embed`), then revoke/delete the old token in the dashboard. Do not name it `CLOUDFLARE_API_TOKEN`; `cf` would use it for deploys too. |
| 6 | Per-company SSO client secrets | Stored in the D1 `ssoProvider.oidcConfig` row for each company; entered by the company admin on `/sso`, never returned by the page, a tool or an error. | In the identity provider's admin console, create a new client secret for the existing client. In this app, open `/sso` as that company's admin and register/update the provider with the new client secret (or delete and re-register it), then remove/revoke the old secret at the IdP. Verify a test user can complete SSO sign-in; check that `sso.test.ts` still proves the secret is absent from the page. |
| 7 | Per-subscription webhook signing secrets (`whsec_...`) | Generated by the subscriber and sent in `events/subscribe`; stored only in that company's `EventsState` Durable Object; used to sign outbound webhook deliveries. Never returned in tool/extension results or logs. | Create the new secret on the subscriber side, then call `events/subscribe` again with the same event name, URL and arguments and the new `whsec_...` secret; the subscription id is unchanged and the stored secret is replaced. Make the subscriber accept the new secret for the overlap window (or briefly accept both), then retire the old one. Verify a delivery carries a signature valid under the new secret. |
| 8 | OAuth/session material (passwords, access/refresh tokens, session cookies, OAuth client secrets) | D1 auth tables (`user` password hashes, `session`, `oauthClient`, `oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`) and the user's client/browser; never placed in tool results or audit logs. | A user can sign out and sign in again to replace a session. Rotating `BETTER_AUTH_SECRET` invalidates signed sessions/cookies/OAuth state immediately. To revoke an OAuth client's access, revoke its tokens or delete/re-register the client through Better Auth's OAuth administration; to rotate a confidential OAuth client secret, re-register that client and update the client's configuration. For a suspected password compromise, use the sign-in/account recovery flow appropriate to the deployment and remove active sessions. Verify old sessions/tokens are refused at `/mcp`. |
| 9 | Operator machine and Cloudflare/Neon account credentials | Not in this repo: Cloudflare account login, Operator CLI profile (`--profile second-account` in this workspace), Neon account login, GitHub credentials. | Rotate through the provider's security settings (Cloudflare dashboard → API Tokens/My Profile, Neon account settings, GitHub settings). Sign out of CLI sessions you no longer use and re-authenticate. Review `npx cf whoami` for unexpected accounts. Keep bootcamp-only Cloudflare/Neon accounts separate from production credentials. |

## Applying the audit-log migration

The audit log is a new D1 table in `migrations/0004_audit_log.sql`. Local tests
apply all auth migrations from `test/helpers.ts`. Before deploying this change
to production, apply the migration to the step's D1 database (in your own
terminal, after reviewing the command):

```text
npx cf d1 migrations apply 6584a1a1-d06f-44b4-9e15-5edf5ca05de9 --profile second-account
```

If `npx cf whoami` does not list account `2a965636f588d0c21a519a1f294e6861`,
you are on the wrong profile; add `--profile second-account` (or switch your
default `cf` login to that account). The database id is in
`cloudflare.config.ts` (`AUTH_DB`). Never pass `--local` for the deployed
database; use the deployed database id, because the CLI expects the id rather
than the database name.

## Verifying secret hygiene

```bash
npm run typecheck
npx vitest run test/secrets.test.ts test/audit-log.test.ts
```

The tests check redaction, verify Worker secrets never appear in tool results,
and confirm the audit rows contain only the five allowed fields.
