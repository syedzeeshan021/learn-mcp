# Verification: step-17-testing-and-observability, 2027-01-01, commit _to be filled after commit_

Four-level evidence package following
[`docs/agentic-app-verification.md`](../docs/agentic-app-verification.md).

## Design calls (yours)

- **Browser driver:** Chrome DevTools for agents (`chrome-devtools-mcp`). Reason: Playwright has not been used before, and Claude in Chrome only drives Claude's own browser.
- **Oracle cases and match rule:** 10 cases in [`verification/oracle.md`](verification/oracle.md); money exact to the cent (`centsExact`), rankings exact (`rankingExact`), date-edge row counts exact (`orderCount`), empty results zero rows (`empty`), cross-tenant no other-company data (`crossTenant` with Company A's October figure as the forbidden value for Company B).

## Four levels

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| **1. Source code** | `npm run typecheck` (`cf workers types && tsc && tsc -p tsconfig.widgets.json`), `bash scripts/check-architecture.sh` (7 rules) | pass (local; CI pending push) | [`ARCHITECTURE.md`](ARCHITECTURE.md), `NOTES.md`, CI run _link_ |
| **2. Automated tests** | `npm test` in Workers runtime (44 files, 358 tests incl. cross-tenant & eval lib/OAuth); `npm run evals` (validates 30 prompts against deployed `tools/list`, skips paid calls by default); complete manual pass in claude.ai and ChatGPT | 358/358 tests pass locally; manual eval pass 30/30 final in both clients; automated paid run skipped (Anthropic credit exhausted, documented in `NOTES.md`) | [`evals/manual-results.md`](evals/manual-results.md), [`evals/tool-review.md`](evals/tool-review.md), CI run _link_ |
| **3. Browser** | Chrome DevTools for agents (`chrome-devtools-mcp` 1.17.0) driving Chrome on an MCP Apps basic-host test host connected to the deployed `/mcp`; learner signed in as User A (Company A) and User B (Company B); 8 widget checks covering `get_sales_summary` (product top 3, month), `list_orders` (date edge, empty, cross-tenant order id, own order), `open_order_form` prefill, and `generate_sales_report` | pass: all widget figures matched the oracle (Company A top 3 revenue 6,709,000; 1 order on 2025-02-28..2025-03-01; no orders for nonexistent customer; form prefilled; Company B saw no Company A order, saw its own 9,600.00 order, and October 871,550); `generate_sales_report` showed the expected "client does not declare Tasks" message (client limitation) | [`verification/browser/README.md`](verification/browser/README.md), [`console-notes.md`](verification/browser/console-notes.md), `verification/browser/*.png` |
| **4. Domain (oracle)** | `npm run verify:oracle` (10 cases in `verification/oracle.md` worked out independently by the learner with read-only SQL against the production branch; 10/10 passed) | pass, 10/10; planted wrong value failed as expected (10/11, exit 1) | [`verification/oracle.md`](verification/oracle.md), [`verification/oracle-results.md`](verification/oracle-results.md), [`verification/oracle-results-planted-failure.md`](verification/oracle-results-planted-failure.md) |

## What failed and what I changed

- **Level 2 manual eval (first pass, 2026-12-31).** In claude.ai, cases 14 (`sales-chart-top-customers`) and 15 (`sales-chart-monthly`) called `answer_business_question` and drew a summary instead of calling `get_sales_summary` and rendering the Sales chart widget. Fix: Option A cross-point tool descriptions in `src/server.ts` (tool-review item 1), deployed, then the claude.ai connector was removed and re-added to clear cached tool definitions. Final retest: both cases passed (30/30 in claude.ai and ChatGPT); see [`evals/manual-results.md`](evals/manual-results.md) and [`evals/tool-review.md`](evals/tool-review.md). No oracle or architecture rule changed.
- **Level 3 browser check.** No code changes. The test host's input form initially dropped the `open_order_form` arguments (`{}`) after a tool switch; re-entering the JSON and calling again produced the prefilled form, so this was a test-host timing issue, not a server or widget defect. `generate_sales_report` could not render a task handle because the basic-host does not declare the MCP Tasks extension; the Task status widget showed that limitation clearly.
- **Level 4 planted failing case.** Because all 10 oracle cases passed on the first run, a temporary 11th case `planted-wrong-october-a` was added with expected revenue `861950.01` instead of `861950.00` (one cent off). `npm run verify:oracle` reported `FAIL: expected 86195001 cents, got 86195000 (diff 1)` and wrote 10/11 passed with exit code 1 ([`verification/oracle-results-planted-failure.md`](verification/oracle-results-planted-failure.md)). The planted case was then removed and the run repeated: 10/10 passed ([`verification/oracle-results.md`](verification/oracle-results.md)). No code changed.

## What this does not prove

- **Level 3 client coverage.** The browser pass ran in Chrome through the MCP Apps basic-host test host, not in claude.ai or ChatGPT. It does not prove how the widgets look or behave inside those clients, nor in other browsers or on mobile.
- **Tasks widget.** `generate_sales_report` returned the expected "client did not declare Tasks" message because the basic-host does not support the Tasks extension; the Task status widget with a real task handle was not exercised in the browser.
- **Tool selection through a model.** Level 3 called tools directly through the test host, and the paid automated eval did not run (Anthropic credit exhausted); model tool choice was checked only by the manual pass in `evals/manual-results.md`, not by an automated paid run.
- **Data scale and real users.** Test data is the 2025 demo seed plus two fixture orders in two test companies; this does not prove behaviour at real customer volumes, with many companies, with production SSO/real accounts, or under load/performance limits.
- **Every tool and error path.** Only the widget prompts and cross-tenant checks listed in `verification/browser/README.md` were exercised in the browser; non-widget tools and write confirmations were covered only by tests and the manual eval pass, and were not clicked through in the browser.
- **CI run.** The CI workflow result is not included yet until this work is committed and pushed.
