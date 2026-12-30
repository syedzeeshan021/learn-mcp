# Manual pass results

The same 30 numbered cases from `prompts.json`, asked by hand in each client
with the deployed staging connector added. This is the bootcamp's accepted
**no-credit route**: it replaces the paid automated run, and `npm run evals`
makes no paid Anthropic API calls by default.

**Status: PENDING — all 30 cases await your observations in Claude and ChatGPT.**
Nothing in the table below is filled in yet.

**Staging server:** `https://learn-mcp-step-17.learn-mcp-step-15-and-onwards.workers.dev/mcp`
**Dates run:** _fill in per client_

## How to run it

1. Add the staging `/mcp` URL as a connector in claude.ai (Settings →
   Connectors → Add custom connector), optionally in Claude Desktop, and in
   ChatGPT (Settings → Connectors → Add a connector). Sign in as the staging
   test user, not a real customer account.
2. Ask each numbered prompt below in a fresh conversation, using the exact
   text from `prompts.json` for that number. The persona is who you pretend to
   be, not part of the prompt.
3. A case **passes** when the client calls the expected tool with the
   expected arguments and shows the expected widget (a `ui://` widget counts
   as shown only when the client renders it inline). A confirmation case
   (`clear_draft`, `remove_member`, `bulk_import_orders`,
   `add_policy_document`, `approve_report`) passes when the client asks for
   the confirmation and the tool then succeeds once you give it.
4. Record **first pass** results as they happen. If a case fails and a tool
   description is changed to fix it, record the **final** result after
   re-running it. For every FAIL, note what the client did instead (wrong
   tool, wrong arguments, no widget, refused, asked a clarifying question,
   free-text answer).
5. Give the completed table (or your raw observations) to the assistant so
   the results and any description fixes can be recorded here.

## Results

Columns: **Expected tool**, **Expected inputs** (JSON arguments), and **Expected screen** (the MCP Apps widget the tool declares, or none). Each app has separate **1st** and **final** result cells. Keep first-pass observations as they happen; record final after any description fix. `pending` means not tested yet.

| # | Case ID | Prompt | Expected tool | Expected inputs | Expected screen | claude.ai 1st | claude.ai final | Claude Desktop 1st | Claude Desktop final | ChatGPT 1st | ChatGPT final | Notes / what happened instead |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `orders-acme-january` | Show me all orders from Acme Retail in January 2026. | `list_orders` | <code>{"customer":"Acme Retail","from":"2026-01-01","to":"2026-01-31"}</code> | Orders table<br>`ui://widgets/orders-table.html` | pending | pending | pending | pending | pending | pending |  |
| 2 | `order-form-prefill` | Open a new order form for customer buyer@acme.example.com with 1 x product "Desk Lamp" dated 2026-02-10. | `open_order_form` | <code>{"customer_email":"buyer@acme.example.com","order_date":"2026-02-10","items":[{"product_name":"Desk Lamp","quantity":1}]}</code> | Order form<br>`ui://widgets/order-form.html` | pending | pending | pending | pending | pending | pending |  |
| 3 | `create-order-explicit` | Create an order for maya@northwind.example.com dated 2026-12-30 with 3 x product "Desk Lamp" and 2 x product "Ergonomic Chair". | `create_order` | <code>{"customer_email":"maya@northwind.example.com","order_date":"2026-12-30","items":[{"product_name":"Desk Lamp","quantity":3},{"product_name":"Ergonomic Chair","quantity":2}]}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 4 | `draft-add-lines` | Add 2 x product "Desk Lamp" to my draft order for maya@northwind.example.com. | `add_to_draft` | <code>{"customer_email":"maya@northwind.example.com","items":[{"product_name":"Desk Lamp","quantity":2}]}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 5 | `draft-view` | What is in my draft order right now? | `view_draft` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 6 | `draft-clear` | Clear my draft order. | `clear_draft` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 7 | `draft-submit` | Submit my draft order now. | `submit_draft` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 8 | `bulk-import-csv` | Import these orders from this CSV:<br><br>```csv<br>customer_email,order_date,product_name,quantity<br>maya@northwind.example.com,2026-02-01,Desk Lamp,1<br>sam@acme.example.com,2026-02-02,Ergonomic Chair,2<br>``` | `bulk_import_orders` | <code>{"csv":"customer_email,order_date,product_name,quantity\nmaya@northwind.example.com,2026-02-01,Desk Lamp,1\nsam@acme.example.com,2026-02-02,Ergonomic Chair,2"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 9 | `import-status-check` | Has import 550e8400-e29b-41d4-a716-446655440000 finished? | `get_import_status` | <code>{"import_id":"550e8400-e29b-41d4-a716-446655440000"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 10 | `sales-report-task` | Generate our 2026 year-end sales report as a task. | `generate_sales_report` | <code>{"year":2026}</code> | Task status<br>`ui://widgets/task-status.html` | pending | pending | pending | pending | pending | pending |  |
| 11 | `sales-report-background-start` | Start a normal background run (not a task) of the 2025 year-end sales report. | `start_sales_report` | <code>{"year":2025}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 12 | `report-status-check` | What is the status of sales report run 550e8400-e29b-41d4-a716-446655440001? | `get_report_status` | <code>{"run_id":"550e8400-e29b-41d4-a716-446655440001"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 13 | `report-approve-publish` | Approve report run 550e8400-e29b-41d4-a716-446655440002 so it can be published. | `approve_report` | <code>{"run_id":"550e8400-e29b-41d4-a716-446655440002"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 14 | `sales-chart-top-customers` | Show me our top 5 customers by revenue as a chart. | `get_sales_summary` | <code>{"groupBy":"customer","limit":5}</code> | Sales chart<br>`ui://widgets/sales-chart.html` | pending | pending | pending | pending | pending | pending |  |
| 15 | `sales-chart-monthly` | Chart our monthly sales revenue for the company. | `get_sales_summary` | <code>{"groupBy":"month"}</code> | Sales chart<br>`ui://widgets/sales-chart.html` | pending | pending | pending | pending | pending | pending |  |
| 16 | `business-question-average-order` | What was our average order value? | `answer_business_question` | <code>{"question":"average_order_value"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 17 | `compare-designs-monthly-revenue` | Why does the flat spreadsheet disagree with the normalized tables on monthly revenue? Compare them for me. | `compare_designs` | <code>{"question":"monthly_revenue"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 18 | `describe-sales-schema` | What tables and columns are in our sales database? | `describe_schema` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 19 | `policy-search-restocking-fee` | Search our sales policy for: "What restocking fee applies to opened products that are faulty?" | `search_sales_policy` | <code>{"question":"What restocking fee applies to opened products that are faulty?"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 20 | `product-search-tea-gift` | Find products matching this description: "a gift for someone who likes tea". | `find_products` | <code>{"query":"a gift for someone who likes tea"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 21 | `policy-document-add-returns` | Add or replace the policy document returns-2026.md with:<br><br>```<br># Returns Policy 2026<br>1. Unopened products may be returned within 30 days for a full refund.<br>2. Opened faulty products incur a 10% restocking fee.<br>``` | `add_policy_document` | <code>{"file":"returns-2026.md","content":"# Returns Policy 2026\n1. Unopened products may be returned within 30 days for a full refund.\n2. Opened faulty products incur a 10% restocking fee."}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 22 | `company-settings-read` | What currency do we use and what is our low-sales alert threshold? | `get_company_settings` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 23 | `company-settings-update` | Change our currency to CAD and set the low-sales alert threshold to 15000. | `update_company_settings` | <code>{"currency":"CAD","sales_threshold":15000}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 24 | `company-playbook-update-terms` | Set our playbook's product terms to: Net 30, free delivery on orders over 500 | `update_company_playbook` | <code>{"product_terms":"Net 30, free delivery on orders over 500"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 25 | `company-members-list` | Who is in our company and what are their roles? | `list_company_members` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 26 | `my-companies-list` | Which companies do I belong to, and which one is this connection using? | `list_my_companies` | <code>{}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 27 | `invite-member-sam` | Invite sam@acme.example.com to our company as a member. | `invite_member` | <code>{"email":"sam@acme.example.com","role":"member"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 28 | `remove-member-sam` | Remove sam@acme.example.com from our company. | `remove_member` | <code>{"email":"sam@acme.example.com"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 29 | `recent-order-events` | Show me the 10 most recent order events in our company. | `list_recent_events` | <code>{"event_name":"order.created","limit":10}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |
| 30 | `business-question-top-products` | Which products brought in the most revenue? Give me the plain numbers, not a chart. | `answer_business_question` | <code>{"question":"top_products"}</code> | none (text response) | pending | pending | pending | pending | pending | pending |  |

Client-specific notes worth keeping: whether the client supports the Tasks
extension (case 10), whether elicitation confirmations rendered as forms
(cases 6, 8, 13, 21, 28), and whether widgets rendered inline (cases 1, 2, 10,
14, 15).

## Description changes

For every FAIL caused by a tool description (not by a client limitation),
record the change made to `src/server.ts`, the case it fixed, and re-run that
case. Nothing here changes a rule in `ARCHITECTURE.md`.

| Case | Client | What failed | Description change made | Re-run result |
| --- | --- | --- | --- | --- |
| | | | | |
