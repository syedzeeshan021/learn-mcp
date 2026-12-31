# Browser verification evidence (Level 3)

Store screenshots and console-error notes here for the deployed widget prompts
(`list_orders`, `open_order_form`, `get_sales_summary`, and `generate_sales_report`
where Tasks is supported), signed in **only as test users A and B**. Never let
the agent type a password or use a real customer account.

## Driver options (chosen: Chrome DevTools for agents)

| Driver | How it works | Cost / setup |
| --- | --- | --- |
| **Claude in Chrome** (or Claude Desktop browser) | Drives `claude.ai` with your staging connector added; you sign in first | $0 extra; requires Chrome extension / Claude Desktop |
| **Chrome DevTools for agents** (`chrome-devtools-mcp`) | MCP server giving Claude direct CDP control and console/network inspection | $0; local Node MCP server + Chrome |
| **Playwright** | Scripted browser run (for example against `ext-apps` `basic-host` or staging) | $0; re-runnable in CI/locally, needs Playwright install |

## Run log (filled 2027-01-01)

Deployed server: `https://learn-mcp-step-17.learn-mcp-step-15-and-onwards.workers.dev/mcp`.
Test host: MCP Apps basic-host (`ext-apps` 2.2.0) at `http://localhost:8080`, connected through a local OAuth proxy to the deployed `/mcp`. The learner signed in in Chrome as User A (`verify-a@example.com`, Company A) and then User B (`verify-b@example.com`, Company B); the agent never typed a password.

| Prompt / Widget | Test user | What the widget showed | Console errors | Screenshot |
| --- | --- | --- | --- | --- |
| `get_sales_summary` `{"groupBy":"product","limit":3}` (oracle case 3) — Sales chart | User A | "Sales by product"; Revenue shown 6,709,000; Standing Desk 4,080,000 (60 units); Ergonomic Chair 1,317,500 (31 units); Filing Cabinet 1,311,500 (61 units); "More groups exist; only the groups shown are charted." Matches oracle case 3 order and sum. | No widget/app error; host console had benign `/favicon.ico` 404 and `GET /mcp` 405 probe (see `console-notes.md`) | `a-top-products-chart.png` |
| `list_orders` `{"from":"2025-02-28","to":"2025-03-01"}` (oracle case 6) — Orders table | User A | "Orders"; 1 shown; SEED-ORD-0014, 2025-03-01, Usman Ali, 3 lines, total 188,100.00. Row count matches oracle case 6. | Same host-only messages; no widget errors | `a-orders-date-edge.png` |
| `list_orders` `{"customer":"Zzzz nonexistent"}` (oracle case 7) — Orders table | User A | "Orders"; "No orders match these filters." Matches oracle empty result. | Same host-only messages; no widget errors | `a-orders-empty.png` |
| `open_order_form` `{"customer_email":"ayesha.khan@example.com","order_date":"2025-11-20","items":[{"product_name":"Desk Lamp","quantity":2}]}` — Order form | User A | "New order" form prefilled: Customer email ayesha.khan@example.com; Order date 2025-11-20; Product 1 Desk Lamp, Qty 2; Add line and Create order controls present. No order created without clicking Create order. | Same host-only messages; no widget errors | `a-open-order-form.png` |
| `generate_sales_report` `{"year":2025}` — Task status | User A | Task status widget showed: "This client did not declare the MCP Tasks extension (io.modelcontextprotocol/tasks), so generate_sales_report cannot return a task handle. Use start_sales_report and get_report_status instead." Client limitation (test host lacks Tasks), not a server error. | Same host-only messages; no widget errors | `a-report-task-not-supported.png` |
| `list_orders` `{"order_id":"VERIFY-A-2025-0001"}` — cross-tenant widget check | User B | Orders table showed "No orders match these filters." Company B cannot see Company A's fixture order (oracle case 9). | Same host-only messages; no widget errors | `b-cross-tenant-order-id.png` |
| `list_orders` `{"order_id":"VERIFY-B-2025-0001"}` — own data check | User B | Orders table showed 1 order: VERIFY-B-2025-0001, 2025-10-15, Ayesha Khan, 1 line, total 9,600.00. Shows B's own fixture data, not A's. | Same host-only messages; no widget errors | `b-own-order.png` |
| `get_sales_summary` `{"groupBy":"month","limit":12}` — Sales chart | User B | "Sales by month"; Revenue shown 9,228,900; 2025-10 = 871,550 (matches oracle case 10; differs from Company A's 861,950). | Same host-only messages; no widget errors | `b-sales-by-month.png` |

## Console notes

- Chrome DevTools for agents console check on the final User B page found **no widget/application errors**.
- Host-only messages: `GET http://localhost:8080/favicon.ico` returned 404 (basic-host has no favicon), and `GET http://localhost:9090/mcp` returned 405 once after the streamable HTTP connection probe. Neither came from the deployed server or the widgets.
- Closing a widget produced a host warning `[HOST] Teardown request failed (app may have already closed): ProtocolError: Method not found`; this is basic-host teardown noise after the widget had closed, not a widget rendering error.
- The Chrome window reconnected during the switch from User A to User B, so the User A snapshots and screenshots above were captured before that reconnect; the console check was taken on the User B session. No error alert appeared in any User A widget snapshot.
