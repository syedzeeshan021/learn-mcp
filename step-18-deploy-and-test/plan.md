# Production Setup Plan: Step 18 (revised 2027-01-01)

This plan replaces the earlier draft that used placeholder resource IDs and
could not deploy. It is based on what actually exists in the Cloudflare account
("learn-mcp-step-15 and onwards", `2a965636f588d0c21a519a1f294e6861`) and the
Neon project on 2027-01-01. **Nothing below is created or changed until the
learner approves this plan.**

## 1. What exists today (verified)

| Resource | Existing | Free-plan limit | Used after this plan |
| --- | --- | --- | --- |
| Cloudflare D1 | 3 (`learn-mcp-step-15-auth`, `-16-auth`, `-17-auth`) | 10 databases | 6 (3 new for step 18) |
| Cloudflare KV | 3 (`learn-mcp-step-15-cache`, `-16-cache`, `-17-cache`) | 1,000 namespaces | 6 (3 new for step 18) |
| Cloudflare Queues | 16 (steps 15-17 + the 4 step-18 production queues already made) | 10,000 | 24 (8 new: 4 staging, 4 dev) |
| Hyperdrive | 6 (steps 15-17, shared + enterprise each) | **10 configurations** | **10** (4 new: staging + production, shared + enterprise) |
| Workers | step 15, 16, 17, and `learn-mcp-step-18` (currently pointing at step-17's D1/KV/Hyperdrive) | - | step-18 production + staging (dev is local only) |
| Neon branch | `step-18` branch (host `ep-fancy-hill-bnymxi3u...`) with 17 migrations and seed data in `neondb`, `step10_shared_dev`, `step10_enterprise`, `step10_enterprise_dev` | 10 branches per project | +1 branch (`step-18-staging`) |

Limits that shape the plan:

- **Hyperdrive free plan allows 10 configurations.** Six exist for steps 15-17,
  so only **four** remain. They go to staging and production (shared +
  enterprise). Development therefore uses `cf dev` locally with
  `.dev.vars` connection strings, not a deployed dev Worker.
- **Neon free plan allows 10 branches per project.** The learner can create
  only **one more branch** and does not want to delete older steps' branches.
  So **one new branch (`step-18-staging`)** is created from the existing
  `step-18` branch. Development reuses the separate dev databases
  (`step10_shared_dev`, `step10_enterprise_dev`) already on the `step-18`
  branch, exactly as in steps 10-17. Development and production share a
  branch but not a database or any data.

## 2. Environments and modes

`cloudflare.config.ts` becomes `defineConfig(({ mode }) => ...)`:

| Mode | Worker name | Where it runs | Database / secrets |
| --- | --- | --- | --- |
| `development` (default for `cf dev`) | `learn-mcp-step-18-dev` | Local `cf dev` only | Local Hyperdrive connection strings to `step10_shared_dev` / `step10_enterprise_dev` on the `step-18` branch; `.dev.vars` secrets; local D1/KV/Queues/DO simulation |
| `staging` | `learn-mcp-step-18-staging` | Cloudflare, deployed from `main` by CI | Staging D1, KV, 4 queues, Workflow, staging Hyperdrive pair, `step-18-staging` Neon branch, its own Worker secrets |
| `production` (default for `cf build` / `cf deploy`) | `learn-mcp-step-18` | Cloudflare, manual approval only | Production D1, KV, 4 queues (already exist), Workflow (exists), production Hyperdrive pair, `step-18` Neon branch, its own Worker secrets |

Each mode returns a **complete** configuration (nothing is inherited).

## 3. Resources to create for step 18

### Cloudflare (Claude creates after approval)

| Resource | Dev | Staging | Production |
| --- | --- | --- | --- |
| D1 auth database | `learn-mcp-step-18-dev-auth` | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` (new) |
| KV namespace | `learn-mcp-step-18-dev-cache` | `learn-mcp-step-18-staging-cache` | `learn-mcp-step-18-cache` (new) |
| Queue order imports | `learn-mcp-step-18-dev-order-imports` (local sim) | `learn-mcp-step-18-staging-order-imports` | `learn-mcp-step-18-order-imports` (exists) |
| Queue order imports DLQ | `learn-mcp-step-18-dev-order-imports-dlq` (local sim) | `learn-mcp-step-18-staging-order-imports-dlq` | `learn-mcp-step-18-order-imports-dlq` (exists) |
| Queue events | `learn-mcp-step-18-dev-events` (local sim) | `learn-mcp-step-18-staging-events` | `learn-mcp-step-18-events` (exists) |
| Queue events DLQ | `learn-mcp-step-18-dev-events-dlq` (local sim) | `learn-mcp-step-18-staging-events-dlq` | `learn-mcp-step-18-events-dlq` (exists) |
| Workflow | `learn-mcp-step-18-dev-generate-sales-report` (local) | `learn-mcp-step-18-staging-generate-sales-report` | `learn-mcp-step-18-generate-sales-report` (exists) |
| Durable Objects | `UserState`, `EventsState` (per-Worker namespace) | same | same |
| Hyperdrive shared | local connection string only | `learn-mcp-step-18-staging` (`bc3910f00899494ca878db0067eafdf4`) | `learn-mcp-step-18` (`0aa2a1cdadd84d6aa65b856a32cee365`) |
| Hyperdrive enterprise | local connection string only | `learn-mcp-step-18-staging-enterprise` (`61ca529f1aa34def9525534882085c31`) | `learn-mcp-step-18-enterprise` (`9f7eb26479bd43849dda3b64137c79b0`) |

After creating D1 databases, apply the 4 D1 auth migrations from
`migrations/` (`cf d1 migrations apply <database-id>`) to staging and production
(and optionally dev's remote D1, though `cf dev` uses local simulation).

### Neon (the learner does this in the Neon Console)

Current branch: the step-18 branch (`ep-fancy-hill-bnymxi3u...`) is the
**production + development** branch; database names used in it:
`neondb` (production shared), `step10_enterprise` (production enterprise),
`step10_shared_dev` (development shared), `step10_enterprise_dev`
(development enterprise).

1. Create **one** branch `step-18-staging` from `step-18` (copies schema and
   seed data).
2. Give Claude only the new branch **host name** (no password).

Then `.dev.vars` is corrected (never committed) to point at real databases on
the right branches:

- production: `neondb` (shared), `step10_enterprise` (enterprise) on `step-18`
- staging: `neondb` (shared), `step10_enterprise` (enterprise) on `step-18-staging`
- development: `step10_shared_dev` (shared), `step10_enterprise_dev`
  (enterprise) on `step-18`

The current `.dev.vars` points at `step18_shared_dev`, `step18_enterprise`,
`step18_enterprise_dev`, which **do not exist**; those names are replaced with
the real ones above.

After the connector role password is set on each branch
(`npm run set-role-password` with `APP_DB_PASSWORD`), the Step 18 migrations and
seed data are verified on all three branches (they are copied from the
production branch, so they should already have 17 migrations each).

### Secrets per environment (the learner runs these in their own terminal)

`BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` per deployed Worker:

- Production `learn-mcp-step-18` already has them set.
- Staging `learn-mcp-step-18-staging` gets new values, generated separately,
  typed by the learner at `cf workers secrets update` prompts. No value goes
  through chat or a committed file.
- Dev uses `.dev.vars`.
- `SSO_TRUSTED_ORIGINS` stays empty for now (no SSO provider configured).

### Hyperdrive (the learner runs these in their own terminal)

Four configs, because the `--body` request contains a database password:
`learn-mcp-step-18`, `learn-mcp-step-18-enterprise`,
`learn-mcp-step-18-staging`, `learn-mcp-step-18-staging-enterprise`.
Claude writes the four request files with `PASTE-PASSWORD-HERE`, confirms they
are git-ignored, gives the exact commands for PowerShell, and the learner
returns only the IDs printed. Query caching is disabled on all four.

## 4. Code changes

- `cloudflare.config.ts`: mode callback (`development` / `staging` /
  `production`) returning the complete config for that environment, real IDs.
- `package.json`: scripts `dev`, `deploy:staging`, `deploy:production`,
  `build:staging`, `build:production`, `deploy:prebuilt:staging`,
  `deploy:prebuilt:production` using `cf --mode`.
- Restore files missed in the copy from step 17: `migrations/`,
  `vitest.config.ts`, `auth.config.ts` (done in the copy-fix step).
- Remove the misplaced `.github/workflows/ci.yml` inside the step folder.
- Root `.github/workflows/test-step-18.yml`: tests + architecture check on
  every push (same layout as `test-step-17.yml`), then on `main`:
  build (`--mode staging`) → deploy staging (`--prebuilt --mode staging`) →
  eval gate → production job guarded by GitHub environment `production`
  (manual approval) → build + deploy production (`--mode production`).
  CI secrets needed in the GitHub repo: `CLOUDFLARE_API_TOKEN`,
  `CLOUDFLARE_ACCOUNT_ID`, and for the paid eval gate
  `ANTHROPIC_API_KEY` (optional: the no-credit route validates prompts
  against staging `tools/list` and skips paid calls).
- `.dev.vars.example`: update the stale step-17 defaults to step-18, add the
  staging variables and branch notes.
- `.gitignore`: ignore `secrets.txt` (done).

## 5. Custom domain

The README asks for production on a custom domain (declared as `domains` under
`worker` in `cloudflare.config.ts`). This account has no domain attached yet.

- If the learner owns a Cloudflare zone, give the two hostnames
  (for example `sales.example.com` and `staging-sales.example.com`) and they
  are declared in the mode config; `cf deploy` attaches DNS and certificates.
- If not, this plan records the deviation: deploy on the `workers.dev` URLs
  and keep the domain as a documented deviation. **Decided 2027-01-01:** the
  learner chose the `workers.dev` route (no cost). This does not block the
  step's submission checklist, which asks for a working `/mcp` URL.

## 6. Order of work

1. Approve this plan.
2. Learner creates the one Neon branch `step-18-staging` from `step-18` and
   gives its host name; Claude fixes `.dev.vars` and sets the connector role
   password on the staging branch (and on the step-18 branch).
3. Claude creates D1 databases (x3), KV namespaces (x3), staging Queues (x4),
   and copies `migrations/` into the D1 databases.
4. Learner creates the four Hyperdrive configs and returns the IDs.
5. Claude rewrites `cloudflare.config.ts` with modes and real IDs, updates
   scripts and `.dev.vars.example`, removes the misplaced CI file, and adds the
   root CI workflow.
6. Learner sets the staging Worker secrets. Deploy staging with
   `cf deploy --mode staging`; verify `/mcp` responds and the
   `tools/list` check passes. Then deploy production with
   `cf deploy --mode production` and verify.
7. Run the step-17 test suite and architecture check; run the staging oracle
   and browser checks; update `VERIFICATION.md` for the commit.
8. Then proceed to Phase 2 and 3: rebuild the evidence files (oracle, browser,
   manual results), `NOTES.md`, `RELEASE-CHECKLIST.md`, and `REVIEW.md` for
   approval.

## 7. Deviations from the earlier draft plan

| Earlier draft | Revised | Why |
| --- | --- | --- |
| Placeholder IDs like `dev-d1-id`, `step18-shared-hyperdrive-id` | Real resource names/IDs created in step 3-4 | Placeholder IDs are rejected by `cf deploy` ("must be a valid UUID") |
| Separate Hyperdrive config for dev | Dev is local-only (`cf dev` + `.dev.vars` connection strings) | Hyperdrive free limit is 10; only 4 remain after steps 15-17 |
| Neon branches `step18_dev`, `step18_staging`, `step18` | Keep existing `step-18` branch as production; add only `step-18-staging`; dev uses separate databases (`step10_shared_dev`, `step10_enterprise_dev`) on the `step-18` branch | Learner can create only one more branch on the Neon free plan and does not want to delete older steps; dev still has its own databases, matching steps 10-17 |
| Custom domain `yourdomain.com` | Hostnames from the learner if they own a zone, else documented deviation | Placeholder domain cannot be attached |
| `.dev.vars` DB names `step18_shared_dev`, `step18_enterprise`, `step18_enterprise_dev` | Real DB names `neondb` and `step10_enterprise` on each environment branch | Those `step18_*` databases were never created |

## 8. Status after implementation (2027-01-01)

- **Approved and implemented.** The table above was followed. Real resource IDs
  created:
  - D1: production `8fb86382-0ae0-4edd-8c8b-d6d5782e6cba`, staging
    `0a2f04a6-3bf7-4a28-b0c3-e7f9e1928120`, dev `0ad887b0-1a41-42e0-ab03-7aa0f05debba`
    (4 auth migrations applied to each).
  - KV: production `17e5f09892f34e0e82d299c548c27257`, staging
    `b2ba723cff3a4028861f77b4beb0a808`, dev `59ad561867004acca3b12960787248ba`.
  - Hyperdrive: the four IDs in the table above (all with query caching off).
  - Staging queues: `learn-mcp-step-18-staging-{order-imports,order-imports-dlq,events,events-dlq}`.
  - Neon branch `step-18-staging` created from `step-18`.
- **Compatibility date:** `2026-12-21` (the newest date the pinned workerd
  accepts; `2027-01-01` is rejected by the local server binary).
- **Staging deployed and verified:** `learn-mcp-step-18-staging` is live at
  `https://learn-mcp-step-18-staging.learn-mcp-step-15-and-onwards.workers.dev`
  (version `b110e37e-47ff-4237-a2cc-99713cfb8`). Unauthenticated `POST /mcp`
  returns 401; `npm run evals -- --check-prompts` validated 30 prompts against
  the staging `tools/list` (28 tools) with no paid calls.
- **Staging Level 4 oracle:** 10/10 cases passed against the staging server
  (test users `verify-a@example.com` and `verify-b@example.com` in two staging
  companies, seeded from the demo company plus the two fixture orders expected
  by `verification/oracle.md`).
- **Not yet done (blocking production):** manual cross-client test plan in
  claude.ai, Claude Desktop and ChatGPT; rerun of Level 3 browser check against
  staging; `VERIFICATION.md`, `RELEASE-CHECKLIST.md`, `REVIEW.md` rebuilt and
  approved; production deploy with `--mode production`; practice rollback.
- **Custom domain:** decided 2027-01-01. The learner chose the documented
  no-cost deviation and will use the `workers.dev` addresses Cloudflare gives
  the Workers (production `learn-mcp-step-18` and staging
  `learn-mcp-step-18-staging`). No custom-domain zone is attached.
