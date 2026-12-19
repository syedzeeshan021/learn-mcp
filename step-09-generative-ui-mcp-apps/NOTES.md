# Step 09 notes: Generative UI with MCP Apps

Live server: https://learn-mcp-step-09.syedzeeshan021.workers.dev/mcp
Route: [needs confirmation]
Hours: in class ___ · at home ___ · total ___
Defence video: not required for this step

## What I built and how to run it

Step 9 builds on the step-8 server by adding standard MCP Apps widgets with React. The same multi-tenant sales tools now return interactive screens in the chat: an orders table for `list_orders`, a sales chart for `get_sales_summary`, and an order-entry form that calls `create_order` back through the host. All widgets use only the standard `@modelcontextprotocol/ext-apps` APIs, with no Claude-only or ChatGPT-only calls.

The widget build uses Vite with `vite-plugin-singlefile`. Each widget under `widgets/<name>/` is bundled with React and the ext-apps runtime into one self-contained HTML file under `widgets/dist/`, so the sandbox needs no CDN scripts or external CSS. `src/widgets.ts` imports the built HTML as raw strings and registers each file as a `ui://widgets/<name>.html` resource using `registerAppResource` and `RESOURCE_MIME_TYPE` (`text/html;profile=mcp-app`). `registerWidgetResources(server)` is called from `createServer()` in `src/server.ts`.

Widgets and tool links:

- `ui://widgets/orders-table.html` (OrdersTable), linked to `list_orders`.
- `ui://widgets/sales-chart.html` (SalesChart), linked to `get_sales_summary`.
- `ui://widgets/order-form.html` (OrderForm), linked to the new model-visible `open_order_form` tool. Its Submit button calls `create_order` with `app.callServerTool(...)` through the host.

The new tool `open_order_form` accepts optional `customer_email`, `order_date` and `items` prefill fields, returns a short text fallback plus structured `{ today, prefill }`, and is marked read-only because opening the form writes nothing. `create_order` remains visible to both the model and the app.

Commands to run:

```bash
npm install
npm run build:widgets   # builds widgets/dist/*.html
npm run dev             # local Worker with cf dev
npm test                # Vitest in the Workers runtime
npm run typecheck       # cf workers types, Worker tsc, widget tsc
npm run build           # builds widgets, then cf build
npm run deploy          # builds widgets, then cf deploy
npm run seed -- --production <company-id>  # seeds demo sales data into a production company
```

`package.json` runs `build:widgets` automatically through `predev`, `prebuild`, `predeploy`, `pretest` and `pretypecheck`. `typecheck` checks both the Worker/Node code and the widget TSX via `tsconfig.widgets.json`.

Key files added or changed:

- `scripts/build-widgets.ts` — discovers `widgets/*/index.html`, bundles each with Vite and `vite-plugin-singlefile`, writes `widgets/dist/<name>.html`, and checks that the output has no external scripts, stylesheets, assets or CSS URLs.
- `src/widgets.ts` — widget URIs, human-readable titles/descriptions, raw HTML import and `registerWidgetResources`.
- `widgets/orders-table/`, `widgets/sales-chart/`, `widgets/order-form/` — React widgets, HTML shells and CSS.
- `src/server.ts` — `registerAppTool` links, `open_order_form`, and improved tool descriptions.
- `test/widgets.test.ts` — resource, tool-link and `open_order_form` tests.
- `db/seed.ts` — added `--production` support so a production company can be seeded from the demo company.

## My decisions

- I used fixed, single-purpose widgets chosen by the model through tool descriptions, not model-generated HTML.
- I used only `@modelcontextprotocol/ext-apps` and standard MCP APIs. No `window.openai`, client-specific APIs, external chart libraries, CDNs or remote fonts.
- I kept `create_order` as the actual write tool and added `open_order_form` as a model-visible form-opening tool. The form never receives a token and never calls `/mcp` directly; it calls `app.callServerTool` so the host brokers the call as the signed-in user and the server still re-checks the company and role.
- All widgets use `useApp` and `useHostStyles` from `@modelcontextprotocol/ext-apps/react`, host CSS variables with `light-dark()` fallbacks, transparent backgrounds, and accessible labels/semantic HTML. They render untrusted text through React, not `innerHTML`.
- I kept payloads small: OrdersTable renders only the rows returned by `list_orders` (server-capped at 50) and SalesChart renders only the rows returned by `get_sales_summary`.
- I improved tool descriptions with explicit user-intent phrases so the model chooses Orders table, Sales chart or Order entry form. Example prompts:
  - Orders table: “Show me my latest orders.”
  - Sales chart: “Show my sales by month as a chart.”
  - Order entry form: “Open an order form so I can enter a new order.”
- For the OrderForm error path, I added `readableHostError` because ChatGPT wraps an `isError` tool result as a `RuntimeException` JSON string. The widget now extracts the plain server sentence for display.
- I kept step 9's resources separate from step 8: its own Worker, D1 database, KV namespace, four Neon branches and two Hyperdrive configs. I reused the same `APP_DB_PASSWORD`, `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` values from step 8 and set the connector role password on the new dev branches.

## Deployment, testing and screenshots

### Deployed resources

- Worker: `learn-mcp-step-09` — https://learn-mcp-step-09.syedzeeshan021.workers.dev
- Current deployment version: `20f7a5fc-2c94-4bdd-9f39-c47db6e8099c` (an earlier deploy was `7e32d2b8-f0be-49f5-bafc-0edc02c9e1e1`).
- D1 auth database: `learn-mcp-step-09-auth` (`a35a61e1-6464-4343-8d10-86ccea0cbc3b`); migrations `0001_auth.sql`, `0002_tenants.sql`, `0003_sso.sql` applied with `--local` and then remotely.
- KV namespace: `learn-mcp-step-09-cache` (`ba6719e746da4fc19a17c131bdde49e8`).
- Neon branches created from step 8's branches: `step-09-dev`, `step-09`, `step-09-enterprise-dev`, `step-09-enterprise`; `npm run migrate:all` and `npm run migrate:all -- --production` confirmed all 12 migrations were present.
- Hyperdrive configs (query caching off, origin user `stockroom_app`):
  - `learn-mcp-step-09` (`e854644d287c4814bab24fa61937f89a`) — shared production branch
  - `learn-mcp-step-09-enterprise` (`a99852be0c014dbdaa1542e172ecd9ba`) — enterprise production branch
- First deploy needed `npm run deploy -- --secrets-file .dev.vars` because `BETTER_AUTH_SECRET` was not set on the brand-new Worker. That command temporarily uploaded every `.dev.vars` key as a Worker secret; I deleted the extra local-only secrets with `npx cf workers secrets delete <NAME> --worker learn-mcp-step-09 --force` and confirmed only `BETTER_AUTH_SECRET` remained.
- The deployed `/mcp` endpoint returns `401` without authentication, as expected.

### Test company and seeded data

- I created the step-09 account `test1@learnmcp.com` in a browser; it created the company `Test Customer's company` with org ID `c3ZPeqAOJGDhXsAEzCiFLuYnqpsqsvzA` (my role: admin).
- The first ChatGPT chart prompts returned zero rows because this new company had no business rows in the copied Neon branches.
- I ran `npm run seed -- --production c3ZPeqAOJGDhXsAEzCiFLuYnqpsqsvzA`. It copied 244 staging rows, 11 customers, 5 categories, 9 products, 84 orders and 247 order items into the production shared branch for that company.
- `npm run which-database -- c3ZPeqAOJGDhXsAEzCiFLuYnqpsqsvzA` confirmed 84 orders in the shared production branch, 0 in the enterprise branch, and 0 visible with no company set due to RLS.
- A valid seeded example for OrderForm testing is customer `ayesha.khan@example.com` and product `Ergonomic Chair`.

### Verification

- `npm run typecheck` passes.
- `npm test` passed: 21 test files, 194 tests, including `test/widgets.test.ts` (resources, self-contained HTML, tool links, `open_order_form` payload) and the cross-tenant suite covering every registered tool, including `open_order_form`.
- After the final OrderForm error-display change and the `db/seed.ts --production` addition, `npm run typecheck` and `npx vitest run test/widgets.test.ts` (3 tests) passed.
- `npm run build` succeeds; widget bundles produced:
  - `widgets/dist/orders-table.html` (~456.8 kB)
  - `widgets/dist/sales-chart.html` (~456.7 kB)
  - `widgets/dist/order-form.html` (~461.5 kB)
- ChatGPT connector flow reached the deployed server: OAuth client, consent, refresh tokens, session and user/organization rows were created in the step-09 D1 database. ChatGPT opened the Sales chart and OrderForm widgets.
- During client testing ChatGPT showed zero rows for the initial chart prompts and returned `No customer with that email in your company...` on an OrderForm submission; both were caused by the new company having no seeded rows at that time. I fixed the data with the production seed and improved the widget's host-error parsing; final client re-test results after that fix are not recorded in this folder.
- Test checklist provided for Claude web, Claude Desktop and ChatGPT covering rendering, theming, tool callbacks, error states and client differences. Light/dark theme testing depends on the client's Appearance/Theme setting or the operating system theme; there is no per-widget theme toggle.
- Screenshots are saved under `screenshots/`: 17 Claude PNGs (`claude1.png`–`claude17.png`) and 9 ChatGPT PNGs (`chatgpt1.png`–`chatgpt9.png`).

## Practice

Practice: skipped — I did not attempt the practice questions.

Form submission: not submitted.

## Reflection

- What I learned: MCP Apps links each tool to a `ui://` resource through `_meta.ui.resourceUri`; React widgets can be bundled into one self-contained HTML file with Vite and served by a Worker, while standard `useApp`, `useHostStyles` and `app.callServerTool` keep them portable across Claude and ChatGPT. Widget callbacks still go through the host, so server-side auth, tenant resolution and row-level security apply exactly as they do to model-initiated tool calls.
- What was hard and how I got past it: The first deploy needed `BETTER_AUTH_SECRET` via `--secrets-file`, which also uploaded other `.dev.vars` values, so I cleaned up the extra Worker secrets. ChatGPT initially showed empty charts and a raw wrapped `RuntimeException` for an unknown customer because the new step-09 company had not been seeded and ChatGPT wraps tool errors; I seeded the company with the new `--production` seed option and added error parsing in the OrderForm widget.
- What I will learn next on my own: Step 10 skills over MCP: how to serve a shared skill and per-company skills safely, and how client support and testing differ for skills versus tools.
