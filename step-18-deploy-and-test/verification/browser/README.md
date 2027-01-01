# Browser verification evidence (Level 3)

Store screenshots and console-error notes here for the deployed widget prompts
(`list_orders`, `open_order_form`, `get_sales_summary`, and `generate_sales_report`
where Tasks is supported), signed in **only as test users A and B**. Never let
the agent type a password or use a real customer account.

## Drivers

| Driver | How it works | Cost / setup |
| --- | --- | --- |
| **Claude in Chrome** (or Claude Desktop browser) | Drives `claude.ai` with your staging connector added; you sign in first | $0 extra; requires Chrome extension / Claude Desktop |
| **Chrome DevTools for agents** (`chrome-devtools-mcp`) | MCP server giving Claude direct CDP control and console/network inspection | $0; local Node MCP server + Chrome |
| **Playwright** (used for this run) | Scripted browser run against `ext-apps` `basic-host` | $0; `playwright-core` driving installed Chrome over CDP |

## Run log (staging rerun, 2027-01-01)

Deployed server: `https://learn-mcp-step-18-staging.learn-mcp-step-15-and-onwards.workers.dev/mcp` (staging Worker version `b110e37e-47ff-4237-a2cc-99713cfb8`).
Test host: MCP Apps basic-host (`ext-apps` 2.2.0) at `http://localhost:8080`, connected through a local OAuth proxy to the deployed staging `/mcp`. The learner signed in manually in Chrome as User A (`verify-a@example.com`, Company A) and then User B (`verify-b@example.com`, Company B); the agent never typed a password. Playwright (`playwright-core` 1.60.0) connected over CDP to drive the tool-call form (select tool, set JSON input, click Call Tool), read the rendered widget frame, and take screenshots.

| Prompt / Widget | Test user | What the widget showed | Console errors | Screenshot |
| --- | --- | --- | --- | --- |
| `get_sales_summary` `{"groupBy":"product","limit":3}` (oracle case 3) — Sales chart | User A | "Sales by product"; Revenue shown 6,709,000; Standing Desk 4,080,000 (60 units); Ergonomic Chair 1,317,500 (31 units); Filing Cabinet 1,311,500 (61 units); "More groups exist; only the groups shown are charted." Matches oracle case 3 order and sum. | No widget/app error; host-only `/mcp` 405 probe (see `console-notes.md`) | `a-top-products-chart.png` |
| `list_orders` `{"from":"2025-02-28","to":"2025-03-01"}` (oracle case 6) — Orders table | User A | "Orders"; 1 shown; SEED-ORD-0014, 2025-03-01, Usman Ali, 3 lines, total 188,100.00. Row count matches oracle case 6. | Same host-only message; no widget errors | `a-orders-date-edge.png` |
| `list_orders` `{"customer":"Zzzz nonexistent"}` (oracle case 7) — Orders table | User A | "Orders"; "No orders match these filters." Matches oracle empty result. | Same host-only message; no widget errors | `a-orders-empty.png` |
| `open_order_form` `{"customer_email":"ayesha.khan@example.com","order_date":"2025-11-20","items":[{"product_name":"Desk Lamp","quantity":2}]}` — Order form | User A | "New order" form prefilled with Customer email `ayesha.khan@example.com`; Order date `2025-11-20`; Product 1 name `Desk Lamp`, Qty `2`; Add line and Create order controls present. No order created without clicking Create order. | Same host-only message; no widget errors | `a-open-order-form.png` |
| `generate_sales_report` `{"year":2025}` — Task status | User A | Task status widget showed: "This client did not declare the MCP Tasks extension (io.modelcontextprotocol/tasks), so generate_sales_report cannot return a task handle. Use start_sales_report and get_report_status instead." Client limitation (test host lacks Tasks), not a server error. | Same host-only message; no widget errors | `a-report-task-not-supported.png` |
| `list_orders` `{"order_id":"VERIFY-A-2025-0001"}` — cross-tenant widget check | User B | Orders table showed "No orders match these filters." Company B cannot see Company A's fixture order (oracle case 9). | Same host-only message; no widget errors | `b-cross-tenant-order-id.png` |
| `list_orders` `{"order_id":"VERIFY-B-2025-0001"}` — own data check | User B | Orders table showed 1 order: VERIFY-B-2025-0001, 2025-10-15, Ayesha Khan, 1 line, total 9,600.00. Shows B's own fixture data, not A's. | Same host-only message; no widget errors | `b-own-order.png` |
| `get_sales_summary` `{"groupBy":"month","limit":12}` — Sales chart | User B | "Sales by month"; Revenue shown 9,228,900; 2025-10 = 871,550 (matches oracle case 10; differs from Company A's 861,950). | Same host-only message; no widget errors | `b-sales-by-month.png` |

## Console notes

- Console check during the staging Playwright/CDP run found **no widget/application errors** and no uncaught page errors.
- Host-only message: `GET http://localhost:9090/mcp` returned 405 on the host's streamable HTTP probe; POST transport calls and all tool calls succeed.
- No `requestfailed` entries came from the deployed staging server or widgets; the aborted `/mcp` probes are from reloading the host page between checks. In the User A run, one `[HOST] Tool call failed, sending cancellation to MCP App: TypeError: Failed to fetch` appeared when the host page was being reloaded between calls; it did not recur during User B's run and no widget failed to render. Treat it as test-host reload timing noise unless it appears without navigation.
- `generate_sales_report` showed the expected "client does not declare Tasks" limitation message; this is not a server error.
