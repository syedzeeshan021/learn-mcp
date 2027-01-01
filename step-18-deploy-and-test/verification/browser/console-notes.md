# Console and network notes (Level 3, 2027-01-01, staging rerun)

Checked with Playwright (`playwright-core` 1.60.0) over CDP against the headed Chrome running the MCP Apps basic-host, while capturing `console`, `pageerror`, and `requestfailed` events during the User A and User B widget checks.

## Errors / warnings seen

| Message | Source | Meaning |
| --- | --- | --- |
| `Failed to load resource: 405 (Method Not Allowed)` for `GET http://localhost:9090/mcp` | Local OAuth proxy forwarding to staging `/mcp` | The MCP client's streamable HTTP transport probe (GET SSE stream) is rejected with 405 by the stateless server; the POST transport connects and all tool calls succeed. One appears per host page load. |
| `[HOST] Tool call failed, sending cancellation to MCP App: TypeError: Failed to fetch` (once during User A run) | Local basic-host while the page was being reloaded between tool calls | Reload timing noise from the test harness; the affected checks were rerun and passed, and the error did not appear in the User B run. |
| `requestfailed` for `GET http://localhost:9090/mcp` (`net::ERR_ABORTED`) and `GET http://localhost:8080/api/servers` (`net::ERR_ABORTED`) | Local browser aborting in-flight requests when the test harness reloaded the host page between checks | Test-harness navigation only; no failed requests to the deployed staging server. |

## What was not seen

- No widget-origin errors (iframe script errors, rendering alerts, or failed tool calls).
- No uncaught page errors.
- Specifically, none of the widget frames logged errors during the 8 checks. The only in-widget message was the expected notice that this test host does not declare the MCP Tasks extension for `generate_sales_report` (screenshot `a-report-task-not-supported.png`).

## Host log notes

The basic-host logs normal AppBridge handshake messages and `[HOST] Calling tool ...` lines; these are not errors. `/status` on the local proxy reported `signedIn: true` for both the User A and User B sessions.
