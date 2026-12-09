# Step 01 notes: Hello World

Live MCP URL: **https://learn-mcp-step-01.syedzeeshan021.workers.dev/mcp**

Two tools: `greet` (required `name`) and `get_time` (optional IANA `timezone`, default UTC).

## Run locally

```powershell
cd step-01-hello-world
npm install
npm run dev
```

The Worker starts at `http://127.0.0.1:8787`, with the MCP endpoint at
`http://127.0.0.1:8787/mcp`.

To test it by hand:

```powershell
npx @modelcontextprotocol/inspector
```

In the Inspector set the transport to **Streamable HTTP**, enter the local
`/mcp` URL, click **Connect**, then use the **Tools** tab to list and call
`greet` and `get_time`.

## Test

```powershell
npm test
```

Vitest with Cloudflare's `@cloudflare/vitest-plugin` runs the tests inside the
Workers runtime. The test sends 20 concurrent `tools/call` requests to `greet`
with different names and checks that each response is exactly that caller's
greeting. It would fail if the `McpServer` were created once at module level
and shared between requests.

```powershell
npm run typecheck
```

This runs `wrangler types && tsc`. Wrangler bundles the code, so TypeScript
only checks types (`noEmit`). `worker-configuration.d.ts` is generated - never
edit it by hand, and rerun this script after changing `wrangler.jsonc`.

## Deploy

Log in once:

```powershell
npx wrangler login
```

Then deploy:

```powershell
npm run deploy
```

Wrangler prints the Worker URL, e.g.
`https://learn-mcp-step-01.syedzeeshan021.workers.dev`. The MCP URL clients
need is that URL plus `/mcp`. The account needs a `workers.dev` subdomain
registered first (Cloudflare dashboard, Workers onboarding).

## Connect

- **Claude:** Customize -> Connectors -> Add custom connector, paste the
  `/mcp` URL, sign-in method **No sign-in**, then enable it per chat with the
  **+** menu.
- **ChatGPT (web):** chatgpt.com/plugins -> **+** -> Add custom MCP server,
  paste the URL, authentication **No authentication**, create and install the
  plugin, then mention it with `@` in a chat.

## Notes

- No secrets are needed in this step, so there is no `.dev.vars`.
- The handler is created once at module level; it holds no request data. Every
  request gets a fresh `McpServer` from the factory in `src/server.ts`.
- `README.md` belongs to the bootcamp and was not edited.

## Reflection

- **What I learned:** Following each step's README instructions in order makes
  it simple to build anything from scratch.
- **What was hard and how I got past it:** Nothing was hard in this step, in my
  opinion.
- **What I will learn next on my own:** Read the instructions and book
  references first, without AI help, so I understand what the step and the
  book are teaching.

## Screenshots

- Screenshots are committed in this step's folder in a folder name as screenshot 
  as claude.png and chatgpt.png , showing the model calling greet in Claude and ChatGPT

## Practice Question Answer 
- (1A , 2D , 3A , 4C , 5A OR C , 6C , 7B, 8D , 9B , 10C , 11D , 12A , 13A , 14A , 15D)

