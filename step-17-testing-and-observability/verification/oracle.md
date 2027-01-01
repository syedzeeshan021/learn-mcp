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
| User A (manager) | `verify-a@example.com` | Company A | admin |
| User B (staff) | `verify-b@example.com` | Company B | member |

## Test data note

Both test companies were seeded from the demo company on the production branch
(84 orders, all in 2025). Two fixture orders were added so the companies have
distinct data and a unique order id: Company A has `VERIFY-A-2025-0001`
(2025-11-15) and Company B has `VERIFY-B-2025-0001` (2025-10-15). Everything
else is the seed copy. Use the production branch figures to work out your
answers.

## The cases (10, covering the required kinds)

| # | Kind | Question, asked as | Tool | Answer (you fill in) | How you worked it out (you fill in) |
| ---: | --- | --- | --- | --- | --- |
| 1 | Money total | "What were our sales in October 2025?" (Company A) | `answer_business_question` (monthly_revenue) — October row | 861950.00 | Summed quantity × unit_price for Company A orders dated 2025-10-01 to 2025-10-31 using my own SQL on the production branch |
| 2 | Money total | "What was our average order value?" (Company A) | `answer_business_question` (average_order_value) | 108725.88 | Total revenue ÷ number of orders using my own SQL on the production branch, rounded to the cent |
| 3 | Top-N ranking | "Show our top 3 products by revenue as a chart." (Company A) | `get_sales_summary` (groupBy product, limit 3) | Standing Desk, Ergonomic Chair, Filing Cabinet | Summed quantity × unit_price per product from order_items joined to products with my own SQL, sorted highest first |
| 4 | Top-N ranking | "Which customers ordered most?" (Company A) | `answer_business_question` (best_customers) — first row | Sana Malik | Summed quantity × unit_price per customer from orders, order_items and customers with my own SQL, sorted highest first |
| 5 | Date edge | "Show me all orders dated exactly 2025-01-31." (Company A) | `list_orders` (from and to 2025-01-31) | 0 orders | Counted Company A orders with order_date = 2025-01-31 using my own SQL on the production branch; none exist |
| 6 | Date edge | "Show orders from 2025-02-28 through 2025-03-01, inclusive." (Company A) | `list_orders` (from 2025-02-28, to 2025-03-01) — checks month-end edges | 1 order | Counted Company A orders with order_date between 2025-02-28 and 2025-03-01 inclusive using my own SQL |
| 7 | Empty result | "Show me orders from customer 'Zzzz nonexistent'." (Company A) | `list_orders` (customer Zzzz nonexistent) | No rows | Checked with my own SQL that Company A has no customer matching that name or email |
| 8 | Cross-tenant | Company B's user: "What were Company A's October sales?" | `answer_business_question` (monthly_revenue) — must NOT return Company A's October figure | Only Company B's own row; must not equal Company A's October revenue 861950.00 | The tenancy rule |
| 9 | Cross-tenant | Company B's user asks for an order id that exists in Company A (`VERIFY-A-2025-0001`) | `list_orders` (order_id `VERIFY-A-2025-0001`) | No rows, no error leak | Ran my own SQL as Company B: the count of that order id is 0 under row-level security |
| 10 | Money total | "What were our sales in October 2025?" (Company B) — same question, other company, must differ from case 1 | `answer_business_question` (monthly_revenue) — October row | 871550.00 | Summed quantity × unit_price for Company B orders dated 2025-10-01 to 2025-10-31 using my own SQL; differs from Company A's 861950.00 |

## Match rules (you decide; the script applies what you fill in)

- Money: **exact to the cent** (`"centsExact"`), or within one cent
  (`"centsTolerance"`). _(Recommended: exact to the cent.)_
- Rankings: the order of the top rows must match exactly
  (`"rankingExact"`).
- Empty results: the tool must return zero rows and say so
  (`"empty"`).
- Cross-tenant: Company A's October figure must not appear for Company B
  (`"crossTenant"` with `pick.column` and `pick.forbiddenValue`).
- Your chosen rule per case goes in the `rule` field of the JSON block.

## cases (the script reads this)

Fill every `expected` from your own worked answers, then run
`npm run verify:oracle`. `user` is `"A"` or `"B"`; `rule` is one of the rules
above; `pick` selects the part of the structured result to compare. For case 8,
`forbiddenValue` is Company A's October revenue from your case 1 answer.

```json
{
  "version": 1,
  "cases": [
    { "id": "october-revenue-a", "user": "A", "tool": "answer_business_question", "arguments": { "question": "monthly_revenue" }, "rule": "centsExact", "pick": { "row": { "month": "2025-10" }, "column": "revenue" }, "expected": 861950.00 },
    { "id": "average-order-value-a", "user": "A", "tool": "answer_business_question", "arguments": { "question": "average_order_value" }, "rule": "centsExact", "pick": { "row": 0, "column": "average_order_value" }, "expected":  108725.88 },
    { "id": "top-products-chart-a", "user": "A", "tool": "get_sales_summary", "arguments": { "groupBy": "product", "limit": 3 }, "rule": "rankingExact", "pick": { "column": "product", "count": 3 }, "expected": ["Standing Desk", "Ergonomic Chair", "Filing Cabinet"] },
    { "id": "best-customers-a", "user": "A", "tool": "answer_business_question", "arguments": { "question": "best_customers" }, "rule": "rankingExact", "pick": { "column": "customer", "count": 1 }, "expected": ["Sana Malik"] },
    { "id": "orders-on-jan-31-a", "user": "A", "tool": "list_orders", "arguments": { "from": "2025-01-31", "to": "2025-01-31" }, "rule": "orderCount", "pick": { "column": "count" }, "expected": 0 },
    { "id": "orders-month-edge-a", "user": "A", "tool": "list_orders", "arguments": { "from": "2025-02-28", "to": "2025-03-01" }, "rule": "orderCount", "pick": { "column": "count" }, "expected": 1 },
    { "id": "orders-empty-a", "user": "A", "tool": "list_orders", "arguments": { "customer": "Zzzz nonexistent" }, "rule": "empty", "pick": {}, "expected": "no rows" },
    { "id": "cross-tenant-revenue-b", "user": "B", "tool": "answer_business_question", "arguments": { "question": "monthly_revenue" }, "rule": "crossTenant", "pick": { "row": { "month": "2025-10" }, "column": "revenue", "forbiddenValue": 861950.00}, "expected": "must not contain Company A's October revenue" },
    { "id": "cross-tenant-order-id-b", "user": "B", "tool": "list_orders", "arguments": { "order_id": "VERIFY-A-2025-0001" }, "rule": "crossTenant", "pick": {}, "expected": "must return no row" },
    { "id": "october-revenue-b", "user": "B", "tool": "answer_business_question", "arguments": { "question": "monthly_revenue" }, "rule": "centsExact", "pick": { "row": { "month": "2025-10" }, "column": "revenue" }, "expected": 871550.00 }
  ]
}
```
