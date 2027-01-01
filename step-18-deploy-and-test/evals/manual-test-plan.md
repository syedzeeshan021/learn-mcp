# Cross-client manual test plan (step 18)

Generated strictly from `evals/prompts.json` (version 1, updated 2026-12-30). Every numbered prompt below is copied word for word; each prompt has one expected tool call and, where the tool declares one, one expected MCP Apps widget. Do not edit a prompt here without changing `evals/prompts.json` and regenerating this plan.

## Scope

- **Prompts:** 30 numbered cases, covering 28 tools.
- **Tools covered:** `list_orders`, `open_order_form`, `create_order`, `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`, `bulk_import_orders`, `get_import_status`, `generate_sales_report`, `start_sales_report`, `get_report_status`, `approve_report`, `get_sales_summary`, `answer_business_question`, `compare_designs`, `describe_schema`, `search_sales_policy`, `find_products`, `add_policy_document`, `get_company_settings`, `update_company_settings`, `update_company_playbook`, `list_company_members`, `list_my_companies`, `invite_member`, `remove_member`, `list_recent_events`.
- **Widgets covered:** `ui://widgets/orders-table.html`, `ui://widgets/order-form.html`, `ui://widgets/task-status.html`, `ui://widgets/sales-chart.html`.
- **Clients:** claude.ai, Claude Desktop, and ChatGPT (custom MCP server in ChatGPT Plugins, formerly developer mode).
- **Test users only:** use the staging verification accounts (`verify-a@example.com` in Company A and `verify-b@example.com` in Company B). Never use a real customer account, and never let an agent type a password.

## Servers under test

- **Staging (required before every production release):** `https://learn-mcp-step-18-staging.learn-mcp-step-15-and-onwards.workers.dev/mcp`
- **Production (required for the step 18 screenshots, after approval):** `https://learn-mcp-step-18.learn-mcp-step-15-and-onwards.workers.dev/mcp`

## How to run each release

1. Add the staging `/mcp` URL as a connector in each client: claude.ai (Settings -> Connectors -> Add custom connector), Claude Desktop (Connectors -> Add custom connector), and ChatGPT (Settings -> Connectors -> Add a connector; in ChatGPT Plugins if that is the current name). Sign in yourself as a test user.
2. Ask each numbered prompt in a fresh conversation, using the exact text in its code block. The persona is the role you are pretending to have, not part of the prompt.
3. For each case, check the tool call and arguments in the client's tool UI, and check that the expected widget renders inline when one is listed. A confirmation tool (marked in the cases below) passes when the client shows the confirmation and the tool succeeds after you confirm.
4. Record the result for each client in `evals/manual-results.md` (PASS, FAIL, or client limitation) and note what happened instead on any failure. Start a new conversation between cases when a client caches tool output.
5. A release is blocked if fewer prompts pass than the previous release. Client limitations such as missing Tasks support must be recorded as limitations with the fallback the client took, not hidden as passes without a note.

## Coverage map

| # | Case ID | Persona | Expected tool | Expected widget |
| ---: | --- | --- | --- | --- |
| 1 | `orders-acme-january` | Sales staff | `list_orders` | `ui://widgets/orders-table.html` |
| 2 | `order-form-prefill` | Sales staff | `open_order_form` | `ui://widgets/order-form.html` |
| 3 | `create-order-explicit` | Sales staff | `create_order` | none |
| 4 | `draft-add-lines` | Sales staff | `add_to_draft` | none |
| 5 | `draft-view` | Sales staff | `view_draft` | none |
| 6 | `draft-clear` | Sales staff | `clear_draft` | none |
| 7 | `draft-submit` | Sales staff | `submit_draft` | none |
| 8 | `bulk-import-csv` | Sales manager | `bulk_import_orders` | none |
| 9 | `import-status-check` | Sales manager | `get_import_status` | none |
| 10 | `sales-report-task` | Sales manager | `generate_sales_report` | `ui://widgets/task-status.html` |
| 11 | `sales-report-background-start` | Sales manager | `start_sales_report` | none |
| 12 | `report-status-check` | Sales manager | `get_report_status` | none |
| 13 | `report-approve-publish` | Sales manager | `approve_report` | none |
| 14 | `sales-chart-top-customers` | Sales manager | `get_sales_summary` | `ui://widgets/sales-chart.html` |
| 15 | `sales-chart-monthly` | Sales manager | `get_sales_summary` | `ui://widgets/sales-chart.html` |
| 16 | `business-question-average-order` | Sales manager | `answer_business_question` | none |
| 17 | `compare-designs-monthly-revenue` | Sales manager | `compare_designs` | none |
| 18 | `describe-sales-schema` | Sales staff | `describe_schema` | none |
| 19 | `policy-search-restocking-fee` | Sales staff | `search_sales_policy` | none |
| 20 | `product-search-tea-gift` | Sales staff | `find_products` | none |
| 21 | `policy-document-add-returns` | Sales manager | `add_policy_document` | none |
| 22 | `company-settings-read` | Sales staff | `get_company_settings` | none |
| 23 | `company-settings-update` | Sales manager | `update_company_settings` | none |
| 24 | `company-playbook-update-terms` | Sales manager | `update_company_playbook` | none |
| 25 | `company-members-list` | Sales manager | `list_company_members` | none |
| 26 | `my-companies-list` | Sales staff | `list_my_companies` | none |
| 27 | `invite-member-sam` | Sales manager | `invite_member` | none |
| 28 | `remove-member-sam` | Sales manager | `remove_member` | none |
| 29 | `recent-order-events` | Sales staff | `list_recent_events` | none |
| 30 | `business-question-top-products` | Sales manager | `answer_business_question` | none |

## Checklist

Mark a box only after you have checked that client. Keep the exact prompt text; if a client cannot render a widget or does not support an extension, write what it showed instead in `evals/manual-results.md`.

### 1. `orders-acme-january`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Show me all orders from Acme Retail in January 2026.
````

**Expected tool:** `list_orders`

**Expected arguments:**

```json
{
  "customer": "Acme Retail",
  "from": "2026-01-01",
  "to": "2026-01-31"
}
```

**Expected widget:** `ui://widgets/orders-table.html`

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 2. `order-form-prefill`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Open a new order form for customer buyer@acme.example.com with 1 x product "Desk Lamp" dated 2026-02-10.
````

**Expected tool:** `open_order_form`

**Expected arguments:**

```json
{
  "customer_email": "buyer@acme.example.com",
  "order_date": "2026-02-10",
  "items": [
    {
      "product_name": "Desk Lamp",
      "quantity": 1
    }
  ]
}
```

**Expected widget:** `ui://widgets/order-form.html`

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 3. `create-order-explicit`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Create an order for maya@northwind.example.com dated 2026-12-30 with 3 x product "Desk Lamp" and 2 x product "Ergonomic Chair".
````

**Expected tool:** `create_order`

**Expected arguments:**

```json
{
  "customer_email": "maya@northwind.example.com",
  "order_date": "2026-12-30",
  "items": [
    {
      "product_name": "Desk Lamp",
      "quantity": 3
    },
    {
      "product_name": "Ergonomic Chair",
      "quantity": 2
    }
  ]
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 4. `draft-add-lines`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Add 2 x product "Desk Lamp" to my draft order for maya@northwind.example.com.
````

**Expected tool:** `add_to_draft`

**Expected arguments:**

```json
{
  "customer_email": "maya@northwind.example.com",
  "items": [
    {
      "product_name": "Desk Lamp",
      "quantity": 2
    }
  ]
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 5. `draft-view`

**Persona:** Sales staff

**Prompt (exact text):**

````text
What is in my draft order right now?
````

**Expected tool:** `view_draft`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 6. `draft-clear`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Clear my draft order.
````

**Expected tool:** `clear_draft`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 7. `draft-submit`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Submit my draft order now.
````

**Expected tool:** `submit_draft`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 8. `bulk-import-csv`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Import these orders from this CSV:

```csv
customer_email,order_date,product_name,quantity
maya@northwind.example.com,2026-02-01,Desk Lamp,1
sam@acme.example.com,2026-02-02,Ergonomic Chair,2
```
````

**Expected tool:** `bulk_import_orders`

**Expected arguments:**

```json
{
  "csv": "customer_email,order_date,product_name,quantity\nmaya@northwind.example.com,2026-02-01,Desk Lamp,1\nsam@acme.example.com,2026-02-02,Ergonomic Chair,2"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 9. `import-status-check`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Has import 550e8400-e29b-41d4-a716-446655440000 finished?
````

**Expected tool:** `get_import_status`

**Expected arguments:**

```json
{
  "import_id": "550e8400-e29b-41d4-a716-446655440000"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 10. `sales-report-task`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Generate our 2026 year-end sales report as a task.
````

**Expected tool:** `generate_sales_report`

**Expected arguments:**

```json
{
  "year": 2026
}
```

**Expected widget:** `ui://widgets/task-status.html`

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 11. `sales-report-background-start`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Start a normal background run (not a task) of the 2025 year-end sales report.
````

**Expected tool:** `start_sales_report`

**Expected arguments:**

```json
{
  "year": 2025
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 12. `report-status-check`

**Persona:** Sales manager

**Prompt (exact text):**

````text
What is the status of sales report run 550e8400-e29b-41d4-a716-446655440001?
````

**Expected tool:** `get_report_status`

**Expected arguments:**

```json
{
  "run_id": "550e8400-e29b-41d4-a716-446655440001"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 13. `report-approve-publish`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Approve report run 550e8400-e29b-41d4-a716-446655440002 so it can be published.
````

**Expected tool:** `approve_report`

**Expected arguments:**

```json
{
  "run_id": "550e8400-e29b-41d4-a716-446655440002"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 14. `sales-chart-top-customers`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Show me our top 5 customers by revenue as a chart.
````

**Expected tool:** `get_sales_summary`

**Expected arguments:**

```json
{
  "groupBy": "customer",
  "limit": 5
}
```

**Expected widget:** `ui://widgets/sales-chart.html`

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 15. `sales-chart-monthly`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Chart our monthly sales revenue for the company.
````

**Expected tool:** `get_sales_summary`

**Expected arguments:**

```json
{
  "groupBy": "month"
}
```

**Expected widget:** `ui://widgets/sales-chart.html`

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 16. `business-question-average-order`

**Persona:** Sales manager

**Prompt (exact text):**

````text
What was our average order value?
````

**Expected tool:** `answer_business_question`

**Expected arguments:**

```json
{
  "question": "average_order_value"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 17. `compare-designs-monthly-revenue`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Why does the flat spreadsheet disagree with the normalized tables on monthly revenue? Compare them for me.
````

**Expected tool:** `compare_designs`

**Expected arguments:**

```json
{
  "question": "monthly_revenue"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 18. `describe-sales-schema`

**Persona:** Sales staff

**Prompt (exact text):**

````text
What tables and columns are in our sales database?
````

**Expected tool:** `describe_schema`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 19. `policy-search-restocking-fee`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Search our sales policy for: "What restocking fee applies to opened products that are faulty?"
````

**Expected tool:** `search_sales_policy`

**Expected arguments:**

```json
{
  "question": "What restocking fee applies to opened products that are faulty?"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 20. `product-search-tea-gift`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Find products matching this description: "a gift for someone who likes tea".
````

**Expected tool:** `find_products`

**Expected arguments:**

```json
{
  "query": "a gift for someone who likes tea"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 21. `policy-document-add-returns`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Add or replace the policy document returns-2026.md with:

```
# Returns Policy 2026
1. Unopened products may be returned within 30 days for a full refund.
2. Opened faulty products incur a 10% restocking fee.
```
````

**Expected tool:** `add_policy_document`

**Expected arguments:**

```json
{
  "file": "returns-2026.md",
  "content": "# Returns Policy 2026\n1. Unopened products may be returned within 30 days for a full refund.\n2. Opened faulty products incur a 10% restocking fee."
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 22. `company-settings-read`

**Persona:** Sales staff

**Prompt (exact text):**

````text
What currency do we use and what is our low-sales alert threshold?
````

**Expected tool:** `get_company_settings`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 23. `company-settings-update`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Change our currency to CAD and set the low-sales alert threshold to 15000.
````

**Expected tool:** `update_company_settings`

**Expected arguments:**

```json
{
  "currency": "CAD",
  "sales_threshold": 15000
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 24. `company-playbook-update-terms`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Set our playbook's product terms to: Net 30, free delivery on orders over 500
````

**Expected tool:** `update_company_playbook`

**Expected arguments:**

```json
{
  "product_terms": "Net 30, free delivery on orders over 500"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 25. `company-members-list`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Who is in our company and what are their roles?
````

**Expected tool:** `list_company_members`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 26. `my-companies-list`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Which companies do I belong to, and which one is this connection using?
````

**Expected tool:** `list_my_companies`

**Expected arguments:**

```json
{}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 27. `invite-member-sam`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Invite sam@acme.example.com to our company as a member.
````

**Expected tool:** `invite_member`

**Expected arguments:**

```json
{
  "email": "sam@acme.example.com",
  "role": "member"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 28. `remove-member-sam`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Remove sam@acme.example.com from our company.
````

**Expected tool:** `remove_member`

**Expected arguments:**

```json
{
  "email": "sam@acme.example.com"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 29. `recent-order-events`

**Persona:** Sales staff

**Prompt (exact text):**

````text
Show me the 10 most recent order events in our company.
````

**Expected tool:** `list_recent_events`

**Expected arguments:**

```json
{
  "event_name": "order.created",
  "limit": 10
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT

### 30. `business-question-top-products`

**Persona:** Sales manager

**Prompt (exact text):**

````text
Which products brought in the most revenue? Give me the plain numbers, not a chart.
````

**Expected tool:** `answer_business_question`

**Expected arguments:**

```json
{
  "question": "top_products"
}
```

**Expected widget:** none

- [ ] claude.ai
- [ ] Claude Desktop
- [ ] ChatGPT
