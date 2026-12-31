# Console and network notes (Level 3, 2027-01-01)

Checked with `chrome-devtools-mcp` (`list_console_messages`, `list_network_requests`) on the test-host page after the User B checks.

## Errors / warnings seen

| Message | Source | Meaning |
| --- | --- | --- |
| `Failed to load resource: 404` for `http://localhost:8080/favicon.ico` | Local basic-host server | Basic-host has no favicon; unrelated to the deployed server or widgets. |
| `Failed to load resource: 405` for `GET http://localhost:9090/mcp` | Local OAuth proxy forwarding to deployed `/mcp` | The MCP client's streamable HTTP transport probe (GET SSE stream) is rejected with 405 by the stateless server; the POST transport connects and all tool calls succeed. |
| `[HOST] Teardown request failed (app may have already closed): ProtocolError: Method not found` (warning) | Basic-host when a closed widget is torn down | Host teardown warning after the tool-call panel was closed; widgets had already rendered their data. |

No widget-origin errors (for example iframe script errors, widget rendering alerts, or failed tool calls) appeared in the console during the User A or User B widget checks. The only in-widget alert seen was the expected message that this test host does not declare the MCP Tasks extension for `generate_sales_report` (screenshot `a-report-task-not-supported.png`).

## Host log notes

The basic-host logs normal AppBridge handshake messages and `[HOST] Calling tool ...` lines; these are not errors.
