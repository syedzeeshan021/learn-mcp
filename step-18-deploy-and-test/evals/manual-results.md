# Manual pass results (step 18)

The same 30 numbered cases from `prompts.json`, asked by hand in each client using the checklist in [`manual-test-plan.md`](manual-test-plan.md). This is the bootcamp's accepted **no-credit route** for the eval gate: `npm run evals` validates the prompt set against `tools/list` without calling the paid Claude API.

**Status: NOT RUN YET on the step 18 staging server. Fill this table as you run each case; do not copy step 17 results.**

**Staging server:** `https://learn-mcp-step-18-staging.learn-mcp-step-15-and-onwards.workers.dev/mcp`
**Production server (after approval):** `https://learn-mcp-step-18.learn-mcp-step-15-and-onwards.workers.dev/mcp`
**Dates run:** _fill in_

## How to record results

1. Follow `manual-test-plan.md` with the staging connector added in each client. Sign in as a staging test user (`verify-a@example.com` or `verify-b@example.com`); never use a real customer account.
2. Ask each prompt exactly as written. Record `PASS`, `FAIL`, or `LIMIT` (client limitation with fallback) per client, and say what the client did differently for any non-pass.
3. A widget counts only when it renders inline in that client. A confirmation case passes when the client asks for confirmation and the tool then succeeds once you confirm.
4. Keep the staging result and the production result separate; production screenshots must come from the deployed production URL after the release is approved.

## Results

`pending` means not tested yet. Update each cell only from your own real run in that client.

| # | Case ID | Expected tool | Expected widget | claude.ai | Claude Desktop | ChatGPT | Notes / what happened instead |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | `orders-acme-january` | `list_orders` | `ui://widgets/orders-table.html` | pending | pending | pending | |
| 2 | `order-form-prefill` | `open_order_form` | `ui://widgets/order-form.html` | pending | pending | pending | |
| 3 | `create-order-explicit` | `create_order` | none | pending | pending | pending | |
| 4 | `draft-add-lines` | `add_to_draft` | none | pending | pending | pending | |
| 5 | `draft-view` | `view_draft` | none | pending | pending | pending | |
| 6 | `draft-clear` | `clear_draft` | none | pending | pending | pending | |
| 7 | `draft-submit` | `submit_draft` | none | pending | pending | pending | |
| 8 | `bulk-import-csv` | `bulk_import_orders` | none | pending | pending | pending | |
| 9 | `import-status-check` | `get_import_status` | none | pending | pending | pending | |
| 10 | `sales-report-task` | `generate_sales_report` | `ui://widgets/task-status.html` | pending | pending | pending | |
| 11 | `sales-report-background-start` | `start_sales_report` | none | pending | pending | pending | |
| 12 | `report-status-check` | `get_report_status` | none | pending | pending | pending | |
| 13 | `report-approve-publish` | `approve_report` | none | pending | pending | pending | |
| 14 | `sales-chart-top-customers` | `get_sales_summary` | `ui://widgets/sales-chart.html` | pending | pending | pending | |
| 15 | `sales-chart-monthly` | `get_sales_summary` | `ui://widgets/sales-chart.html` | pending | pending | pending | |
| 16 | `business-question-average-order` | `answer_business_question` | none | pending | pending | pending | |
| 17 | `compare-designs-monthly-revenue` | `compare_designs` | none | pending | pending | pending | |
| 18 | `describe-sales-schema` | `describe_schema` | none | pending | pending | pending | |
| 19 | `policy-search-restocking-fee` | `search_sales_policy` | none | pending | pending | pending | |
| 20 | `product-search-tea-gift` | `find_products` | none | pending | pending | pending | |
| 21 | `policy-document-add-returns` | `add_policy_document` | none | pending | pending | pending | |
| 22 | `company-settings-read` | `get_company_settings` | none | pending | pending | pending | |
| 23 | `company-settings-update` | `update_company_settings` | none | pending | pending | pending | |
| 24 | `company-playbook-update-terms` | `update_company_playbook` | none | pending | pending | pending | |
| 25 | `company-members-list` | `list_company_members` | none | pending | pending | pending | |
| 26 | `my-companies-list` | `list_my_companies` | none | pending | pending | pending | |
| 27 | `invite-member-sam` | `invite_member` | none | pending | pending | pending | |
| 28 | `remove-member-sam` | `remove_member` | none | pending | pending | pending | |
| 29 | `recent-order-events` | `list_recent_events` | none | pending | pending | pending | |
| 30 | `business-question-top-products` | `answer_business_question` | none | pending | pending | pending | |

## Client-specific notes to keep

- Whether each client supports the MCP Tasks extension (case 10) and what fallback it used (`start_sales_report`).
- Whether elicitation confirmations rendered as forms (cases 6, 8, 13, 21, 28) or used the two-call fallback.
- Whether widgets rendered inline (cases 1, 2, 10, 14, 15) and any client-specific wording or layout differences.
