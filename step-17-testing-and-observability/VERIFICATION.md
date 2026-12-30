# Verification: step-17-testing-and-observability, _date_, commit _short-hash_

Four-level evidence package following
[`docs/agentic-app-verification.md`](../docs/agentic-app-verification.md).

## Design calls (yours)

- **Browser driver:** _Choose one: Claude in Chrome / Chrome DevTools for agents (`chrome-devtools-mcp`) / Playwright — and say why._
- **Oracle cases and match rule:** _10 cases in [`verification/oracle.md`](verification/oracle.md); money exact to the cent (`centsExact`), rankings exact (`rankingExact`), empty results zero rows (`empty`), cross-tenant zero rows from the other company (`crossTenant`)._

## Four levels

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| **1. Source code** | `npm run typecheck` (`cf workers types && tsc && tsc -p tsconfig.widgets.json`), `bash scripts/check-architecture.sh` (6 rules) | pass (local; CI pending push) | [`ARCHITECTURE.md`](ARCHITECTURE.md), `NOTES.md`, CI run _link_ |
| **2. Automated tests** | `npm test` in Workers runtime (44 files, 358 tests incl. cross-tenant & eval lib/OAuth); `npm run evals` (30 choice + 8 connector) and manual pass | 358/358 tests pass locally; eval run pending deploy & API key | `evals/results.md`, [`evals/manual-results.md`](evals/manual-results.md), CI run _link_ |
| **3. Browser** | _Chosen driver against deployed `/mcp` as test users A and B on widget prompts_ | _pending deploy + sign-in_ | `verification/browser/*.png`, console notes |
| **4. Domain (oracle)** | `npm run verify:oracle` (10 cases in `verification/oracle.md` worked out independently) | _pending user-filled oracle answers + deploy_ | [`verification/oracle.md`](verification/oracle.md), `verification/oracle-results.md` |

## What failed and what I changed

_(Record every bug, mismatch or failing deliberate-error test each level caught, and what you changed — or whether the oracle or the code was wrong. Also include the planted failing oracle case from instruction 8 to prove the comparison catches mismatches.)_

## What this does not prove

- _(Fill in honestly after levels 3 and 4 run: e.g. real customer data volumes, ChatGPT at level 3 if only claude.ai ran in the browser, clients without Tasks or Events support, etc.)_
