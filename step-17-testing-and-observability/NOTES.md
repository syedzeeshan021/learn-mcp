# Step 17 notes

**Live server:** `https://learn-mcp-step-17.learn-mcp-step-15-and-onwards.workers.dev/mcp`
_(deployed; `tools/list` and OAuth sign-in confirmed)_

## What this step added

- `test/unit/core-logic.test.ts` (8 unit tests) and `test/two-users.test.ts` (3 integration tests over `/mcp` as two users), on top of the suite copied from step 16 (345 tests before this step's additions).
- `evals/`: the 30-prompt set (`prompts.json`), the comparison helpers (`lib.ts`, unit-tested in `test/evals-lib.test.ts`), the eval OAuth flow (`oauth.ts`, integration-tested in `test/evals-oauth.test.ts`), and `npm run evals` (`scripts/evals.ts`) in two parts: a choice-only run over the staging `tools/list`, and a short read-only run through the Claude API MCP connector. Results go to `evals/results.md` / `results.json`; the manual pass is `evals/manual-results.md`; the whole-tool-set review with proposals to decide on is `evals/tool-review.md`.
- Observability: `src/observability.ts` (structured `tool_call` JSON log lines and `withSpan`), Workers Logs and traces enabled in `cloudflare.config.ts`, custom spans around database, queue and workflow calls, and `OBSERVABILITY.md`.
- `ARCHITECTURE.md` with seven greppable boundaries, and `scripts/check-architecture.sh` which fails naming the rule, file and line; run in CI by `.github/workflows/test-step-17.yml` together with the full test suite.

## Architecture check: deliberate driver import

As instruction 6 asks, a direct value import of the `pg` driver was added to `src/sales/summary.ts` **without committing it**, the check was run, and the edit was undone. The check failed with exactly this output:

```
ARCHITECTURE VIOLATION [rule 1: only src/db.ts imports the pg driver] src/sales/summary.ts:1
    tool or query code imports the database driver as a value; import the Client type instead and receive it from withTenant (ARCHITECTURE.md rule 1)

Architecture check FAILED with 1 violation(s).
```

After reverting the edit, the check passes:

```
Architecture check passed: 7 rules, no violations.
```

So the check does enforce rule 1: a tool module that imports the driver fails CI. `src/sales/summary.ts` is back to `import type { Client } from "pg"` (type-only, erased at build time) and was not otherwise changed.

## Automated eval run — no-credit route

Reason: no Claude API credits are available for the automated run. An earlier attempt with the provided key passed the 30 choice-only prompts (30/30) and then stopped at the first read-only MCP connector call with `Your credit balance is too low to access the Anthropic API`.

Following the bootcamp's accepted no-credit route, the complete manual pass in `evals/manual-results.md` replaces the automated run: all 30 numbered cases in claude.ai (or Claude Desktop) and ChatGPT, with first-pass and final results. The `npm run evals` script remains complete and makes **no paid calls by default**: it validates the 30 numbered cases against the staging server's `tools/list`, skips the Claude API, and exits 0. Paid calls require the explicit `--paid` flag (`npm run evals -- --paid`), and `--dry-run` makes no requests at all. `--check-prompts` still validates the prompt set against `tools/list` with no Claude API calls.

## Manual pass

Completed on 2026-12-31 using the no-credit route in `evals/manual-results.md` (all 30 numbered cases; first-pass and final results per client):

- **claude.ai:** first pass 28 PASS / 2 FAIL (cases 14 and 15). Both failed the same way: for chart requests Claude called `answer_business_question` instead of `get_sales_summary`, so no Sales chart widget rendered.
- **ChatGPT:** first pass 30 PASS.
- **Fix (tool-review item 1, Option A):** cross-pointed the descriptions of `get_sales_summary` and `answer_business_question` in `src/server.ts`, then redeployed. `tools/list` on the deployed server confirmed the new wording.
- **Final retest:** after removing and re-adding the claude.ai connector to clear cached tool definitions, cases 14 and 15 in claude.ai passed with `get_sales_summary` and the Sales chart widget. Control cases 16 and 30 passed in claude.ai and were rechecked in both clients; cases 14 and 15 were also rechecked in ChatGPT. **Final: 30/30 PASS in both claude.ai and ChatGPT.** Claude Desktop was not tested (optional third client).
- Case 10 passed in both clients through the documented Tasks fallback (`start_sales_report`): neither web client declares the MCP Tasks extension, so the TaskStatus widget could not render.

## Observability checks (instruction 7)

Checked against the deployed `learn-mcp-step-17` Worker with the `second-account` profile:

- **Structured logs:** `cf o11y telemetry query --view events` filtered on `event = "tool_call"` returned recent tool calls with `tool`, `orgId`, `userId`, `result`, `requestId`, `durationMs` and `traceId` (for example `answer_business_question`, `get_sales_summary`), with no arguments, results, prompts or secrets.
- **Trace:** the trace for one `answer_business_question` call (`d935f2e098ab611e9f464141c7fff6e0`) had 16 spans, from root `POST` to `mcp.tool.call` (1966 ms) with child `db.transaction` (1552 ms) and `connect`, total 2338 ms.
- **Metrics:** a `--view calculations` query over the same 24 hours returned 68 `tool_call` events and an average `durationMs` of 1016.38 ms.
- **Live tail:** `cf observability tail --worker learn-mcp-step-17` connected and streamed live `POST /mcp` (401) and `GET /.well-known/oauth-protected-resource` (200) events while a request was sent.
- **CI:** `.github/workflows/test-step-17.yml` runs two jobs on every push. **Tests and architecture check** runs `bash scripts/check-architecture.sh` and `npm test` (269 passed, 90 skipped with placeholder Hyperdrive strings). **Cross-tenant isolation** starts a `pgvector/pgvector:pg17` service container, creates the `neondb_owner`/`neon_superuser` roles and `ci_shared`/`ci_enterprise` databases, installs pgvector, applies the migrations to both databases, makes `stockroom_app` able to log in, and runs `test/tenancy/isolation.test.ts` with local Hyperdrive URLs. Both jobs passed in run 53207624049 (commit 4c5bf92): https://github.com/syedzeeshan021/learn-mcp/actions/runs/53207624049. The first runs failed on the sign-in tests because CI has no `.dev.vars` to supply `BETTER_AUTH_SECRET`. `vitest.config.ts` now sets a deterministic test secret when that variable is unset, so a fresh clone and CI sign in normally. The one policy-save confirmation test that writes to Neon is now guarded by `__HAS_DEV_BRANCH__` like the other database-backed tests.

## Vitest and CI testing (instruction 8)

- **Local test results:** `npm test` in the Workers runtime passes: **44 test files, 359 tests passed** (the policy-write confirmation test was split out so CI can skip it without a Neon branch). Architecture check `bash scripts/check-architecture.sh` passes: **7 rules, no violations**.
- **Evals replace automated CI:** No Claude API credits are available for the automated run, so the complete manual pass in `evals/manual-results.md` replaces the automated run: all 30 numbered cases in claude.ai (or Claude Desktop) and ChatGPT, with first-pass and final results. The `npm run evals` script remains complete and makes **no paid calls by default**: it validates the 30 numbered cases against the staging server's `tools/list`, skips the Claude API, and exits 0. Paid calls require the explicit `--paid` flag (`npm run evals -- --paid`), and `--dry-run` makes no requests at all.
- **CI status:** The workflow runs two jobs on every push: **Tests and architecture check** (`bash scripts/check-architecture.sh` and `npm test` with placeholder Hyperdrive URLs; 269 passed, 90 skipped) and **Cross-tenant isolation** (a local Postgres service with two databases, migrations on both, then `test/tenancy/isolation.test.ts`). Both jobs passed in run 53207624049 (commit 4c5bf92): https://github.com/syedzeeshan021/learn-mcp/actions/runs/53207624049. Earlier runs failed on the sign-in tests because CI had no `BETTER_AUTH_SECRET`; `vitest.config.ts` now supplies a deterministic test secret when it is unset, and the Neon policy-save test is guarded by `__HAS_DEV_BRANCH__`. The manual eval results (30/30 PASS in both claude.ai and ChatGPT) remain the evaluation evidence.

## Verification (instruction 8)

- **Test users/companies:** `verify-a@example.com` in Company A (admin) and `verify-b@example.com` in Company B (member), both seeded from the 2025 demo seed on the production branch, plus one fixture order each so their data differs: `VERIFY-A-2025-0001` (2025-11-15, 7 x first product) and `VERIFY-B-2025-0001` (2025-10-15, 3 x first product). Passwords are kept in the git-ignored `.dev.vars` and were entered by the learner during browser sign-in.
- **Level 4 oracle:** the 10 answers in `verification/oracle.md` were worked out by the learner with read-only SQL through `npm run oracle:sql -- A|B "SELECT ..."` (connector role `stockroom_app`, so RLS applied). `npm run verify:oracle` passed 10/10 first run. A planted 11th case with expected revenue `861950.01` instead of `861950.00` failed as expected (`diff 1`, 10/11, exit 1); saved as `verification/oracle-results-planted-failure.md`. After removing the planted case, 10/10 passed in `verification/oracle-results.md`.
- **Level 3 browser:** Chrome DevTools for agents (`chrome-devtools-mcp` 1.17.0) drove Chrome against the MCP Apps basic-host test host connected to the deployed `/mcp` through a local OAuth proxy; the learner signed in as User A and User B and the agent never typed a password. Widgets matched the oracle: Sales by product top 3 with revenue shown 6,709,000; 1 order on 2025-03-01; no orders for nonexistent customer; prefilled New order form; Company B saw no Company A order, saw its own order (9,600.00), and its monthly chart showed October 871,550 (not Company A's 861,950). `generate_sales_report` showed that this test host does not declare the Tasks extension. Screenshots and console notes are in `verification/browser/`.
- **Full evidence package:** `VERIFICATION.md`, with local test host details in `verification/browser/README.md` and `console-notes.md`.

### Tool-review decisions (instruction 8)

All four items from the review file were decided on 2027-01-01:

| Item | Decision | Change made |
| --- | --- | --- |
| 2 (create_order) | **A** — add one sentence | Added to description: "If the user is building an order over several messages or has not said to create it yet, use `add_to_draft` instead." |
| 3 (report starters) | **A** — keep both | No code change; kept `generate_sales_report` (Tasks widget) and `start_sales_report` (plain background). |
| 4 (list_recent_events vs list_orders) | **A** — add one sentence | Added to `list_recent_events` description: "Use this when the user asks what changed or happened recently; use list_orders when they ask about orders specifically." |
| 5 (semantic search) | **leave as is** | No change. |

## Practice questions

The fifteen CCDV-F-style practice questions are intended to be answered on one's own, without AI and without code open, in about two minutes each, as described in the step's README (lines 170-173). They add nothing to this step's submission checklist. The learner will attempt them after this review and before final submission.

_(Write your answers on one line here before opening the answers, for example
`Practice: 1 B, 2 D, 3 A, ...`, then mark them.)_

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

- What I learned: how the four-level verification framework separates code correctness from model behaviour, and how an independent oracle (own SQL) stays stable when tool descriptions change.
- What was hard and how I got past it: keeping the oracle answers independent of the server's code, and resolving the 2025 vs 2026 date mismatch between seed data and draft oracle cases; fixing it by grounding answers in the actual production branch figures.
- What I will learn next on my own: how Cloudflare Workers observability (Logs, Traces, Metrics) integrates with real client passes, and how the architecture check scales as more rules are added.