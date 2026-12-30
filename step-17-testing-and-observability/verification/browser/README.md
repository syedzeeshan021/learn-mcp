# Browser verification evidence (Level 3)

Store screenshots and console-error notes here for the deployed widget prompts
(`list_orders`, `open_order_form`, `get_sales_summary`, and `generate_sales_report`
where Tasks is supported), signed in **only as test users A and B**. Never let
the agent type a password or use a real customer account.

## Driver options (choose one and record why in `VERIFICATION.md`)

| Driver | How it works | Cost / setup |
| --- | --- | --- |
| **Claude in Chrome** (or Claude Desktop browser) | Drives `claude.ai` with your staging connector added; you sign in first | $0 extra; requires Chrome extension / Claude Desktop |
| **Chrome DevTools for agents** (`chrome-devtools-mcp`) | MCP server giving Claude direct CDP control and console/network inspection | $0; local Node MCP server + Chrome |
| **Playwright** | Scripted browser run (for example against `ext-apps` `basic-host` or staging) | $0; re-runnable in CI/locally, needs Playwright install |

## Run log (fill in during Level 3)

| Prompt / Widget | Test user | What the widget showed | Console errors | Screenshot |
| --- | --- | --- | --- | --- |
| `orders-acme-january` (`orders-table`) | User A | | | |
| `order-form-prefill` (`order-form`) | User A | | | |
| `sales-chart-top-customers` (`sales-chart`) | User A | | | |
| `sales-report-task` (`task-status`) | User A | | | |
| Cross-tenant widget check | User B | | | |
