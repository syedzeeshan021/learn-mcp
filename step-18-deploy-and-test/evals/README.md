# The eval set

Thirty realistic Stockroom prompts, each with the expected tool, arguments and
widget, plus the runs that check the model chooses them.

| File | What it is |
| --- | --- |
| `prompts.json` | The 30 numbered cases (`number` 1–30, `id`, persona, prompt). `expected.tool`/`arguments`/`widget` is the call a good assistant should make; `connector: true` marks the 8 read-only prompts the connector run may execute. |
| `lib.ts` | Pure comparison and validation helpers, unit-tested in `test/evals-lib.test.ts`. |
| `oauth.ts` | Signs the eval user in (or up) and gets an `mcp:read` token through the server's real OAuth flow. |
| `../scripts/evals.ts` | `npm run evals`: the two automated parts below. |
| `results.md` / `results.json` | Written by the automated run. Not committed until a real run has produced them. |
| `manual-results.md` | The manual pass in claude.ai, Claude Desktop and ChatGPT, recorded per client. |
| `tool-review.md` | The whole-tool-set review: overlaps, confusions, and the proposed merges, renames and removals. |

## The two automated parts

1. **Choice-only** (30 prompts): the script reads the tool definitions from the
   staging server's `tools/list`, sends each prompt to the Claude API with
   those definitions as client tools and `tool_choice: any`, and compares the
   tool name and arguments the model picks. Nothing executes, so prompts that
   write data change nothing.
2. **Read-only MCP connector** (8 prompts): the staging server is attached
   through the Messages API MCP connector, so the tools really run. Only
   read-only, non-admin tools are enabled in the toolset (the token holds only
   `mcp:read`), and the connector returns no MCP Apps widgets — widgets are
   checked in the manual pass.

## Running it — paid calls are OFF by default

`npm run evals` **never calls the paid Claude API unless you pass `--paid`**,
even when `ANTHROPIC_API_KEY` exists in `.dev.vars`. By default it validates
the 30 numbered cases against the deployed staging server's `tools/list`, then
prints that paid calls were skipped and exits 0. `--dry-run` makes **no
requests at all** (not even to the staging server).

```bash
npm run evals -- --dry-run        # offline: print the plan, zero requests, zero API calls
npm run evals -- --check-prompts  # validate cases against tools/list; zero Claude API calls
npm run evals                     # validate, then skip paid calls and exit 0
npm run evals -- --paid           # explicit opt-in for the paid Claude API run
npm run evals -- --paid --model=claude-haiku-5-5 --out=evals/results.md
```

`ANTHROPIC_API_KEY` and the staging settings go in `.dev.vars` (see
`.dev.vars.example`); never in a committed file. A paid `--paid` run is about
38 short Messages API calls and costs a few cents at Haiku 5.5 list prices.

### No-credit route

With no Claude API credits, skip `--paid` entirely: `npm run evals` still
validates the prompt set (or use `--check-prompts`) and makes no Anthropic API
requests. Do the complete manual pass in `evals/manual-results.md` — all 30
numbered cases in claude.ai/Claude Desktop and ChatGPT, with first-pass and
final results — and record the reason in `NOTES.md`. The script stays written
and ready for a later `--paid` run.

## How a choice counts as a pass

- The tool name must match exactly.
- Every expected argument must match. Free text is compared leniently
  (whitespace, case, trailing full stop); multi-line `content` and `csv` keep
  their line breaks; numbers must stay numbers; array items may arrive in any
  order.
- A defaulted argument may be omitted or stated (`list_orders.limit` = 20,
  `get_sales_summary.limit` = 12, `list_recent_events.limit` = 20,
  `generate_sales_report.months` = 12, `invite_member.role` = "member").
- Any other extra argument fails the prompt: the strict schemas would reject
  it at runtime anyway.
- In the connector run, the tool must also have executed without an error,
  and only one tool may be called.
