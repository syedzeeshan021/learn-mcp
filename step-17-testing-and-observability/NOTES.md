# Step 17 notes

**Live server:** `https://learn-mcp-step-17.learn-mcp-step-15-and-onwards.workers.dev/mcp`
_(deployed; `tools/list` and OAuth sign-in confirmed working by `npm run evals -- --check-prompts`)_

## What this step added

- `test/unit/core-logic.test.ts` (8 unit tests) and `test/two-users.test.ts`
  (3 integration tests over `/mcp` as two users), on top of the suite copied
  from step 16 (345 tests before this step's additions).
- `evals/`: the 30-prompt set (`prompts.json`), the comparison helpers
  (`lib.ts`, unit-tested in `test/evals-lib.test.ts`), the eval OAuth flow
  (`oauth.ts`, integration-tested in `test/evals-oauth.test.ts`), and
  `npm run evals` (`scripts/evals.ts`) in two parts: a choice-only run over
  the staging `tools/list`, and a short read-only run through the Claude API
  MCP connector. Results go to `evals/results.md` / `results.json`; the
  manual pass is `evals/manual-results.md`; the whole-tool-set review with
  proposals to decide on is `evals/tool-review.md`.
- Observability: `src/observability.ts` (structured `tool_call` JSON log lines
  and `withSpan`), Workers Logs and traces enabled in `cloudflare.config.ts`,
  custom spans around database, queue and workflow calls, and
  `OBSERVABILITY.md`.
- `ARCHITECTURE.md` with six greppable boundaries, and
  `scripts/check-architecture.sh` which fails naming the rule, file and line;
  run in CI by `.github/workflows/test-step-17.yml` together with the full
  test suite.

## Architecture check: deliberate driver import

As instruction 6 asks, a direct value import of the `pg` driver was added to
`src/sales/summary.ts` **without committing it**, the check was run, and the
edit was undone. The check failed with exactly this output:

```text
ARCHITECTURE VIOLATION [rule 1: only src/db.ts imports the pg driver] src/sales/summary.ts:1
    tool or query code imports the database driver as a value; import the Client type instead and receive it from withTenant (ARCHITECTURE.md rule 1)

Architecture check FAILED with 1 violation(s).
```

After reverting the edit, the check passes:

```text
Architecture check passed: 6 rules, no violations.
```

So the check does enforce rule 1: a tool module that imports the driver fails
CI. `src/sales/summary.ts` is back to `import type { Client } from "pg"`
(type-only, erased at build time) and was not otherwise changed.

## Automated eval run — no-credit route

Reason: no Claude API credits are available for the automated run. An earlier
attempt with the provided key passed the 30 choice-only prompts (30/30) and
then stopped at the first read-only MCP connector call with `Your credit
balance is too low to access the Anthropic API`.

Following the bootcamp's accepted no-credit route, the complete manual pass in
`evals/manual-results.md` replaces the automated run: all 30 numbered cases in
claude.ai (or Claude Desktop) and ChatGPT, with first-pass and final results.
The `npm run evals` script remains complete and makes **no paid calls by
default**: it validates the 30 numbered cases against the staging server's
`tools/list`, skips the Claude API, and exits 0. Paid calls require the
explicit `--paid` flag (`npm run evals -- --paid`), and `--dry-run` makes no
requests at all. `--check-prompts` still validates the prompt set against
`tools/list` with no Claude API calls.

## Manual pass

**Pending observations from the learner.** Table: `evals/manual-results.md`
(claude.ai, Claude Desktop and ChatGPT, first-pass and final per client).
Nothing has been recorded yet; the table is marked pending until the learner
tests each numbered case in Claude and ChatGPT.

## Practice questions

_(Write your answers on one line here before opening the answers, for example
`Practice: 1 B, 2 D, 3 A, ...`, then mark them.)_

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
