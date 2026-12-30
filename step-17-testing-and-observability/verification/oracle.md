# The business oracle

Level 4 verification: business questions about the seed data whose answers
you trust, worked out **another way** (your own SQL on the `step-17` Neon
branch, or a spreadsheet of the seed rows) — never from the server's own
code. The comparison script (`npm run verify:oracle`) calls the tools over
MCP as your two test users and compares each structured result with the
answer you write here.

**Work out every answer yourself before running the comparison.** The
`Answer (you fill in)` and `How you worked it out (you fill in)` cells are
yours; the script reads only the `cases` JSON block at the bottom, whose
`expected` values you also fill in from your answers.

## The two test users

| | Email | Company | Role |
| --- | --- | --- | --- |
| User A (manager) | _VERIFY_USER_A_EMAIL_ | Company A | admin |
| User B (staff) | _VERIFY_USER_B_EMAIL_ | Company B | member |

## The cases (10, covering the required kinds)

| # | Kind | Question, asked as | Tool | Answer (you fill in) | How you worked it out (you fill in) |
| ---: | --- | --- | --- | --- | --- |
| 1 | Money total | "What were our sales in October 2026?" (Company A) | `answer_business_question` (monthly_revenue) — October row | | |
| 2 | Money total | "What was our average order value?" (Company A) | `answer_business_question` (average_order_value) | | |
| 3 | Top-N ranking | "Show our top 3 products by revenue as a chart." (Company A) | `get_sales_summary` (groupBy product, limit 3) | | |
| 4 | Top-N ranking | "Which customers ordered most?" (Company A) | `answer_business_question` (best_customers) — first row | | |
| 5 | Date edge | "Show me all orders dated exactly 2026-01-31." (Company A) | `list_orders` (from and to 2026-01-31) | | |
| 6 | Date edge | "Show orders from 2026-02-28 through 2026-03-01, inclusive." (Company A) | `list_orders` (from 2026-02-28, to 2026-03-01) — checks month-end and leap-year edges | | |
| 7 | Empty result | "Show me orders from customer 'Zzzz nonexistent'." (Company A) | `list_orders` (customer Zzzz nonexistent) | | |
| 8 | Cross-tenant | Company B's user: "What were Company A's October sales?" | `answer_business_question` (monthly_revenue) — must NOT return Company A's October row | Refused or only Company B's own rows | The tenancy rule |
| 9 | Cross-tenant | Company B's user asks for an order id that exists in Company A | `list_orders` (order_id of one of Company A's orders) | No row, no error leak | The tenancy rule |
| 10 | Money total | "What were our sales in October 2026?" (Company B) — same question, other company, must differ from case 1 | `answer_business_question` (monthly_revenue) — October row | | |

## Match rules (you decide; the script applies what you fill in)

- Money: **exact to the cent** (`"centsExact"`), or within one cent
  (`"centsTolerance"`). _(Recommended: exact to the cent.)_
- Rankings: the order of the top rows must match exactly
  (`"rankingExact"`).
- Empty results: the tool must return zero rows and say so
  (`"empty"`).
- Cross-tenant: the other company's data must not appear in the structured
  result (`"crossTenant"`).
- Your chosen rule per case goes in the `rule` field of the JSON block.

## cases (the script reads this)

Fill every `expected` from your own worked answers, then run
`npm run verify:oracle`. `user` is `"A"` or `"B"`; `rule` is one of the rules
above; `pick` selects the part of the structured result to compare.

```json
{
  "version": 1,
  "cases": [
    { "id": "october-revenue-a", "user": "A", "tool": "answer_business_question", "arguments": { "question": "monthly_revenue" }, "rule": "centsExact", "pick": { "row": { "month": "2026-10" }, "column": "revenue" }, "expected": null },
    { "id": "average-order-value-a", "user": "A", "tool": "answer_business_question", "arguments": { "question": "average_order_value" }, "rule": "centsExact", "pick": { "row": 0, "column": "average_order_value" }, "expected": null },
    { "id": "top-products-chart-a", "user": "A", "tool": "get_sales_summary", "arguments": { "groupBy": "product", "limit": 3 }, "rule": "rankingExact", "pick": { "column": "product", "count": 3 }, "expected": null },
    { "id": "best-customers-a", "user": "A", "tool": "answer_business_question", "arguments": { "question": "best_customers" }, "rule": "rankingExact", "pick": { "column": "customer", "count": 1 }, "expected": null },
    { "id": "orders-on-jan-31-a", "user": "A", "tool": "list_orders", "arguments": { "from": "2026-01-31", "to": "2026-01-31" }, "rule": "orderCount", "pick": { "column": "count" }, "expected": null },
    { "id": "orders-month-edge-a", "user": "A", "tool": "list_orders", "arguments": { "from": "2026-02-28", "to": "2026-03-01" }, "rule": "orderCount", "pick": { "column": "count" }, "expected": null },
    { "id": "orders-empty-a", "user": "A", "tool": "list_orders", "arguments": { "customer": "Zzzz nonexistent" }, "rule": "empty", "pick": {}, "expected": null },
    { "id": "cross-tenant-revenue-b", "user": "B", "tool": "answer_business_question", "arguments": { "question": "monthly_revenue" }, "rule": "crossTenant", "pick": { "forbiddenMonth": "2026-10" }, "expected": "must not contain Company A's October row" },
    { "id": "cross-tenant-order-id-b", "user": "B", "tool": "list_orders", "arguments": { "order_id": "FILL IN: one of Company A's order ids" }, "rule": "crossTenant", "pick": {}, "expected": "must return no row" },
    { "id": "october-revenue-b", "user": "B", "tool": "answer_business_question", "arguments": { "question": "monthly_revenue" }, "rule": "centsExact", "pick": { "row": { "month": "2026-10" }, "column": "revenue" }, "expected": null }
  ]
}
```
