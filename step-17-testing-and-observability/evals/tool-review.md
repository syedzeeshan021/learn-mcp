# Tool-set review

A review of the whole tool set (28 tools) for overlap and confusion, as
instruction 4 asks — not one tool at a time. It was written by reading the
descriptions and the prompt set together; the automated run (`results.md`)
and the manual pass (`manual-results.md`) are what confirm or refute each
suspected confusion, so **revisit this file after those runs**: a prompt whose
expected tool the model got wrong is evidence for the row it names.

Every proposal below has been decided: the chosen option is checked and an
**Applied** note records the change and the evidence from the manual pass.

## The families

| Family | Tools | The question a model has to answer |
| --- | --- | --- |
| Read sales data | `list_orders`, `get_sales_summary`, `answer_business_question`, `compare_designs`, `describe_schema` | "Does the user want rows, a chart, a reviewed number, or the schema?" |
| Create orders | `open_order_form`, `create_order`, `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`, `bulk_import_orders` | "Who types the order, and when is it saved?" |
| Reports | `generate_sales_report`, `start_sales_report`, `get_report_status`, `approve_report` | "Does this client support Tasks, and who is allowed to publish?" |
| Company admin | `get_company_settings`, `update_company_settings`, `update_company_playbook`, `add_policy_document`, `list_company_members`, `invite_member`, `remove_member`, `list_my_companies` | Role and intent. |
| Search | `search_sales_policy`, `find_products` | Which corpus. |
| Events | `list_recent_events` | "Is this the Events-extension fallback path?" |

## Suspected confusions and proposals

### 1. "Show me sales by X" — chart vs plain number (the biggest risk)

`get_sales_summary` (interactive Sales chart widget, groupBy month/product/
customer) and `answer_business_question` (fixed reviewed questions, plain
rows) both answer revenue questions. Prompt 14 ("top 5 customers as a chart")
and prompt 30 ("top products, plain numbers, not a chart") exist precisely to
test the split. The risk: a model picks `answer_business_question` for a chart
request or `get_sales_summary` for a plain-number request, or either one for
"what were our sales in October?" (which is `answer_business_question:
monthly_revenue`… or `get_sales_summary` grouped by month, or `list_orders`).

- **Option A (recommended): keep both, cross-point the descriptions.** Add to
  `get_sales_summary`: "For a plain text answer without a chart, or a question
  this grouping cannot express (average order value, revenue share, by city),
  use answer_business_question instead." Add to `answer_business_question`:
  "For an interactive chart of revenue by month, product or customer, use
  get_sales_summary instead." Cheap, and the eval set already measures it.
- **Option B: merge** — give `get_sales_summary` the ten fixed questions plus
  a `plain` flag. Rejected as a recommendation: one tool would then own both
  a widget and a non-widget response, the client cannot know which to render,
  and the fixed questions lose their reviewed-SQL story.
- **Option C: remove `answer_business_question`** and let the chart tool
  answer everything. Rejected: prompt 16 (average order value) and prompt 17
  (`compare_designs`) depend on the fixed-question pair, and the plain-text
  path is what ChatGPT-style clients without widget support need.

**Your decision:** ☑ A ☐ B ☐ C ☐ leave as is

**Applied (2026-12-31):** Option A was chosen and deployed. The two
descriptions now cross-point each other. After clearing the claude.ai
connector cache, cases 14 and 15 passed in claude.ai with
`get_sales_summary` and the Sales chart widget; controls 16 and 30 stayed on
`answer_business_question`. ChatGPT chose correctly on all four cases before
and after the change. See `manual-results.md` for first-pass and final
observations.

### 2. Four ways to create an order

`create_order` (immediate), `open_order_form` (the human types it),
`add_to_draft`/`submit_draft` (build over several messages, then save) and
`bulk_import_orders` (CSV, background). The descriptions already split by
"who types and when it is saved" (`create_order` says "wants the order created
now"; `add_to_draft` says "does not create an order"), but "add 2 Desk Lamps
for maya@…" (prompt 4) is genuinely ambiguous between `add_to_draft` and
`create_order`.

- **Option A (recommended): keep all, and add one sentence to `create_order`**:
  "If the user is building an order over several messages or has not said to
  create it yet, use add_to_draft instead." The eval set then measures the
  split.
- **Option B: remove the draft family** (`add_to_draft`, `view_draft`,
  `clear_draft`, `submit_draft`). Rejected: it is the Durable Object per-user
  state from step 11, prompts 4–7 test it, and incremental order assembly is
  a real Stockroom workflow.
- **Option C: remove `open_order_form`** and let `create_order` cover manual
  entry. Rejected: the form widget is the generative-UI entry point; prompt 2
  tests it.

**Your decision:** ☑ A ☐ B ☐ C ☐ leave as is

**Applied (2027-01-01):** Option A was chosen and the sentence was added to
`create_order` in `src/server.ts`. The manual pass chose `add_to_draft` for
case 4 in both clients, so this wording did not trigger the ambiguity.

### 3. Two report starters

`generate_sales_report` (MCP task + TaskStatus widget) and `start_sales_report`
(plain background run) do the same thing for different client capabilities,
and each description already points the other way. Prompts 10 and 11 test the
"as a task" / "not a task" wording.

- **Option A (recommended): keep both.** A client either declares the Tasks
  capability or it does not; one tool per capability keeps the descriptions
  honest, and `generate_sales_report` already fails with a pointer to
  `start_sales_report` when the capability is missing.
- **Option B: remove `start_sales_report`** once every target client supports
  Tasks. Not yet true (see the MCP client matrix), and ChatGPT is in scope.
- **Option C: merge** into one tool with a `as_task` argument. Rejected: the
  model would have to know the client's capability, which the server knows
  better.

**Your decision:** ☑ A ☐ B ☐ C ☐ leave as is

**Applied (2027-01-01):** Option A was chosen and both starters were kept;
no code changed. In the manual pass, case 10 fell back to `start_sales_report`
in both clients because neither declared the Tasks extension. That was a
client limitation, not a tool-choice ambiguity.

### 4. "What's new?" — `list_recent_events` vs `list_orders`

Both can answer "what happened lately?". `list_recent_events` is deliberately
the fallback for clients without the Events extension, and its description
says so; `list_orders` shows the orders themselves. Expected confusion: a
model answers "any news?" with `list_orders`.

- **Option A (recommended): keep, and add to `list_recent_events`**: "Use this
  when the user asks what changed or happened recently; use list_orders when
  they ask about orders specifically."
- **Option B: remove `list_recent_events`** and rely on `events/poll`. Not
  yet: claude.ai and Claude Desktop have no Events support today, so the
  fallback is the only path that works everywhere.

**Your decision:** ☑ A ☐ B ☐ leave as is

**Applied (2027-01-01):** Option A was chosen and the sentence was added to
`list_recent_events` in `src/server.ts`. The manual pass chose
`list_recent_events` for case 29 in both clients, so the wording did not
trigger confusion with `list_orders`.

### 5. Two semantic searches

`search_sales_policy` and `find_products` search different corpora with the
same shape (cite or abstain). Descriptions differ clearly; the prompt pair
(19, 20) tests each. No merge proposed — merging would force the model to
pick a corpus argument, which is exactly the kind of subtle argument a model
gets wrong. **Recommendation: leave as is.**

**Your decision:** ☑ leave as is ☐ other: ________

**Applied (2027-01-01):** Left as is; no code changed. In the manual pass,
cases 19 and 20 chose `search_sales_policy` and `find_products` respectively
in both clients, confirming the split is clear.

### 6. Naming symmetry worth keeping

`get_import_status`/`get_report_status`, `invite_member`/`remove_member`,
`get_company_settings`/`update_company_settings` mirror each other; the
admin family is guarded by role checks described in-line. No change proposed.

## After the runs

The paid automated run could not complete because the Anthropic account had no
credit left; the complete manual pass replaces it (see `NOTES.md`). Results
from the manual pass, both clients:

| Prompt ID | Model chose | Expected | Confirms row # above? |
| --- | --- | --- | --- |
| 14 (claude.ai, 1st) | `answer_business_question` (`best_customers`) | `get_sales_summary` (`customer`, limit 5) + Sales chart | Yes — row 1, chart-vs-plain overlap |
| 15 (claude.ai, 1st) | `answer_business_question` (`monthly_revenue`) | `get_sales_summary` (`month`) + Sales chart | Yes — row 1, chart-vs-plain overlap |
| 14–15 (claude.ai, final after Option A + connector refresh) | `get_sales_summary` | `get_sales_summary` | Yes — row 1 fix confirmed |
| 14–15 (ChatGPT, first and final) | `get_sales_summary` | `get_sales_summary` | No failure; row 1 risk is Claude-specific |
| 16, 30 (both clients, first and final) | `answer_business_question` | `answer_business_question` | Yes — plain-number side of row 1 holds |
| 4 (both clients) | `add_to_draft` | `add_to_draft` | Did not trigger row 2 ambiguity with this wording |
| 10 (both clients) | Tasks unsupported → `start_sales_report` | `generate_sales_report` with Tasks fallback | Client limitation, not row 3 ambiguity |
| 29 (both clients) | `list_recent_events` | `list_recent_events` | Did not trigger row 4 confusion |
| 19, 20 (both clients) | `search_sales_policy`, `find_products` | same | Yes — row 5 split is clear |

All items are decided and applied: item 1 was fixed with the cross-pointed
descriptions and confirmed by the final retest; item 2 added the `create_order`
sentence; item 3 kept both report starters with no code change; item 4 added
the `list_recent_events` sentence; item 5 was left as is. The manual pass
above is the evidence, and the paid automated run could not complete because
the Anthropic account had no credit left (see `NOTES.md`).
