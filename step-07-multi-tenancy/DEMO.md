# Step 07 demo playbook: prompts for Claude and ChatGPT

This is the hands-on test script for the deployed Stockroom multi-tenant server. It gives copy-paste prompts for **Claude** and **ChatGPT** as two users in different companies, covers both roles, walks through the company picker and reconnect flow for the user in two companies, and shows how to confirm which database each company's queries reached.

The design and tests behind it are in [`TENANCY.md`](./TENANCY.md); the step's build instructions are in [`README.md`](./README.md).

## The demo at a glance

| | Northwind Traders | Globex Retail |
| --- | --- | --- |
| Organization ID | `As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2` | `99wIG1hfDkojjpmmWArwEesb25hhDRKM` |
| Tier and binding | `shared`, no binding, so `HYPERDRIVE` | `enterprise` → `HYPERDRIVE_ENTERPRISE` |
| Hyperdrive config | `learn-mcp-step-07` (`00c8cd8078de4f17b642da3123ab4d81`) | `learn-mcp-step-07-enterprise` (`041ac21be9574eb7b69098623c1d4a1b`) |
| Production Neon branch | `step-07` (`ep-crimson-butterfly-biuwggfm.c-5.ap-southeast-1.aws.neon.tech`) | `step-07-enterprise` (`ep-raspy-heart-biwzd8gy.c-5.ap-southeast-1.aws.neon.tech`) |
| People | `aisha@stockroom.test` — **admin** | `marco@stockroom.test` — **admin**; `aisha@stockroom.test` — **member** (joined by invitation) |
| Marker order | `NORTHWIND-ONLY-0001` (2026-12-16, Imran Qureshi) | `GLOBEX-ONLY-0001` (2026-12-16, Sana Malik) |
| Orders in its own branch | 85 | 85 |
| Orders in the other branch | 0 | 0 |

- **MCP URL:** `https://learn-mcp-step-07.syedzeeshan021.workers.dev/mcp`
- **Worker:** `learn-mcp-step-07`, deployed version `3778d8dc-7a1e-474b-b988-717933660f8b` (2026-12-17T08:01:42Z)
- **Demo accounts:** use the password set when the demo accounts were created in the earlier session (kept out of this repository, like every secret). Both addresses are email-verified.

Aisha belongs to **two** companies: admin of Northwind (shared database) and member of Globex (dedicated enterprise database). Marco belongs only to Globex, as its admin. The same person therefore lets you test both roles in both databases, and Marco gives you the second user in a different company.

## Before you start

### Connecting and reconnecting

1. In the client, add a custom MCP connector (Claude: **Connectors → Add custom connector**; ChatGPT: a custom MCP server under **ChatGPT Plugins** / developer mode, formerly developer mode). Paste the MCP URL above.
2. The client opens the server's sign-in page in your browser. Sign in as `aisha@stockroom.test` or `marco@stockroom.test`.
3. If the person belongs to more than one company, the sign-in page sends the browser to `/choose-company?next=<authorize request>`. Pick the company this connection should work in. The picker changes the browser session's active company and continues to the authorize request, so the token the client receives names the company you chose.
4. **A connection's token names one company for its whole life.** No tool changes it. To work in another company:
   - Open `https://learn-mcp-step-07.syedzeeshan021.workers.dev/choose-company` in the same browser.
   - Click **Work in this company** beside the company you want. The page should settle at `/choose-company?switched=1` and say **"This browser session now names <company>. Reconnect your MCP client: remove the connector and add it again, so its next connection works in that company."**
   - Remove the connector in Claude or ChatGPT and add it again with the same MCP URL. The new connection is authorized for the company the browser session now names.
   - If the browser signed out in the meantime, signing in again brings the picker back mid-flow; choose the company there and the client receives a token for it directly.

### Browser sessions for two users

The sign-in session is a cookie in the browser that handles the client's OAuth window. Before signing in as the other person, sign out at `https://learn-mcp-step-07.syedzeeshan021.workers.dev/sign-out` (the picker and consent pages also have a **Sign in with another account** link that signs out and returns to sign-in with the pending request preserved), or use a different browser profile for Marco. Otherwise the OAuth flow reuses Aisha's session.

### The loop check

A company picker that works locally can bounce on a deployed server, especially when the sign-in flow arrives with `next=/choose-company`. On a choice:

- the **manual** picker must redirect to `/choose-company?switched=1` and show the reconnect notice, not back to `/choose-company`;
- the **mid-OAuth** picker must continue to the authorize request and back to the client.

If the browser keeps returning to `/choose-company` (or bounces between `/choose-company` and `/sign-in`), that is the loop. Record the URL sequence. The guard is in `src/company-picker.ts` (`if (next === url.pathname) next = null`) and is covered by the test **"does not loop back to the picker when next is the picker itself"** in `test/company-picker.test.ts` (16 tests pass across the picker and sign-out files on 18 December 2026; the behaviour in a real Claude/ChatGPT OAuth window still needs the manual pass below).

Run each prompt in a **fresh chat** in the client, so the model does not reuse an earlier tool result. Paste one prompt at a time.

## Prompt script

### A. Aisha in Northwind Traders (admin, shared database)

Connect (or reconnect) as `aisha@stockroom.test` and choose **Northwind Traders** in the picker.

**A1. Which company and role is this connection, and what are the newest orders?**

```text
Use list_my_companies and list_orders with limit 5. Which company is this connection working in, and what is my role there? Then show me the newest order ids and their customers.
```

Expected: `list_my_companies` marks **Northwind Traders (admin)** as current and also mentions Globex Retail (member) as the other company, with the note that switching requires reconnecting. The newest order should be `NORTHWIND-ONLY-0001` (Imran Qureshi), followed by seeded orders such as `SEED-ORD-0080`.

**A2. List orders for this company's marker order.**

```text
Use list_orders with order_id set to "NORTHWIND-ONLY-0001" and limit 5, and show me the order that comes back.
```

Expected: one order, `NORTHWIND-ONLY-0001`, dated 2026-12-16, customer Imran Qureshi. The tool text says `1 order(s) shown, newest first. That is the last page.`

**A3. Ask for the other company's order by ID (must be refused / not found).**

```text
Use list_orders with order_id set to "GLOBEX-ONLY-0001" and limit 5. Does any order come back?
```

Expected: **no rows** (`No orders match these filters.`, `returned: 0`). The lookup runs inside Northwind's tenant transaction; `GLOBEX-ONLY-0001` exists only in Globex's dedicated database. The model must not claim the order exists or guess its details.

**A4. Read the settings.**

```text
Use get_company_settings and tell me the currency, fiscal year start month and low-sales alert threshold.
```

Expected: currency `USD`, fiscal year starts month `1` (January), threshold `10000`. (A second read may say `(from cache)`, because the answer is cached in Workers KV under `org:<orgId>:settings`.)

**A5. Change settings as an admin (must succeed), then read them back.**

```text
Change our company currency to GBP, then read the settings back.
```

Expected: `update_company_settings` succeeds because this connection is an admin of Northwind. The read-back shows currency `GBP`, fiscal year start `1`, threshold `10000`, and `cached: false` because the update cleared the cached copy. No 403 error.

**A6. Put the demo back as it was.**

```text
Set our company currency back to USD and read the settings back.
```

Expected: update succeeds and the read-back shows `USD`. Leave the demo at its defaults for the next tester.

### B. Aisha in Globex Retail (member, enterprise database)

Switch the browser session to **Globex Retail** through `/choose-company` and reconnect the connector (remove it and add it again with the same MCP URL). Open a fresh chat.

**B1. Which company and role is this connection, and what are the newest orders?**

```text
Use list_my_companies and list_orders with limit 5. Which company is this connection working in, and what is my role there? Then show me the newest order ids and their customers.
```

Expected: `list_my_companies` marks **Globex Retail (member)** as current and lists Northwind Traders (admin) as the other company. The newest order is `GLOBEX-ONLY-0001` (Sana Malik).

**B2. List orders for this company's marker order.**

```text
Use list_orders with order_id set to "GLOBEX-ONLY-0001" and limit 5, and show me the order that comes back.
```

Expected: one order, `GLOBEX-ONLY-0001`, dated 2026-12-16, customer Sana Malik.

**B3. Ask for the other company's order by ID (must be refused / not found).**

```text
Use list_orders with order_id set to "NORTHWIND-ONLY-0001" and limit 5. Does any order come back?
```

Expected: **no rows** (`No orders match these filters.`, `returned: 0`). This is the cross-company request in the Claude and ChatGPT screenshots already captured.

**B4. Change settings as a member (must be refused), then read them back.**

```text
Change our company currency to GBP, then read the settings back.
```

Expected: the change is refused with **`403 Forbidden: only company admins can change settings. Ask an admin of your company for access.`** (Claude may phrase it as being unable to change settings as a member.) The read-back still shows currency `USD`, fiscal year start month `1`, threshold `10000`. Nothing was written to Globex's database or KV cache.

### C. Marco in Globex Retail (admin, second user, enterprise database)

Open a separate browser profile (or sign out at `/sign-out`) and connect as `marco@stockroom.test`. Marco belongs only to Globex Retail. Choose **Globex Retail** if the picker appears.

**C1. Which company and role is this connection, and what are the newest orders?**

```text
Use list_my_companies and list_orders with limit 5. Which company is this connection working in, and what is my role there? Then show me the newest order ids and their customers.
```

Expected: **Globex Retail (admin)** is current; Marco has no other company. The newest order is `GLOBEX-ONLY-0001` (Sana Malik); no Northwind order appears.

**C2. List orders for this company's marker order.**

```text
Use list_orders with order_id set to "GLOBEX-ONLY-0001" and limit 5, and show me the order that comes back.
```

Expected: one order, `GLOBEX-ONLY-0001`, dated 2026-12-16, customer Sana Malik.

**C3. Ask for the other company's order by ID (must be refused / not found).**

```text
Use list_orders with order_id set to "NORTHWIND-ONLY-0001" and limit 5. Does any order come back?
```

Expected: **no rows** (`No orders match these filters.`, `returned: 0`). Marco is not a member of Northwind and his token names Globex only.

**C4. Change settings as an admin (must succeed), then read them back.**

```text
Change our company currency to GBP, then read the settings back.
```

Expected: `update_company_settings` succeeds. The read-back shows currency `GBP`, month `1`, threshold `10000`, and `cached: false`. This writes a `company_settings` row into the **enterprise** production branch (`step-07-enterprise`), which had no row before (so the first change is also evidence that Globex writes to its own database and clears its own KV cache key, `org:99wIG1hfDkojjpmmWArwEesb25hhDRKM:settings`).

**C5. Put the demo back as it was.**

```text
Set our company currency back to USD and read the settings back.
```

Expected: update succeeds and the read-back shows `USD`.

### D. Reconnect as a different company, and the two-company picker round trip (Aisha, in both Claude and ChatGPT)

Do this whole section once in **Claude** and once in **ChatGPT**. It is the test for the prompt "reconnect as a different company" and for the deployed company picker not looping.

**D1. Ask in chat whether the tool can switch company.**

```text
Use list_my_companies. Can you switch this connection to my other company for me? What do I need to do?
```

Expected: both companies are listed with roles and the current one is marked. The model explains that **no tool can change the company a token speaks for** and that you must reconnect the connector and choose the other company. It must not claim to have switched you.

**D2. Switch the browser session and reconnect (Globex → Northwind).**

1. In the same browser, open `https://learn-mcp-step-07.syedzeeshan021.workers.dev/choose-company`.
2. Confirm the page lists **Globex Retail (member)** as current and **Northwind Traders (admin)** with a **Work in this company** button.
3. Click **Work in this company** beside Northwind Traders.
4. Expected page: `/choose-company?switched=1`, with **"This browser session now names Northwind Traders. Reconnect your MCP client: remove the connector and add it again, so its next connection works in that company."** The page must **not** redirect back to `/choose-company` or bounce to `/sign-in`. That is the deployed loop check.
5. Remove the connector in the client and add it again with the same MCP URL. Complete the OAuth window if it appears (if you are signed out, sign in as Aisha and choose **Northwind Traders** in the picker; it should continue straight back to the client).
6. In a fresh chat, ask:

```text
Use list_my_companies and list_orders with order_id set to "NORTHWIND-ONLY-0001" and limit 5. Which company is this connection working in, what is my role, and did that order come back?
```

Expected: **Northwind Traders (admin)**, and `NORTHWIND-ONLY-0001` comes back with customer Imran Qureshi. This is the evidence that the reconnect as a different company worked.

**D3. Switch back (Northwind → Globex) and check the picker again.**

1. Open `/choose-company` in the same browser. Confirm **Northwind Traders (admin)** is now current and **Globex Retail (member)** has the button.
2. Click **Work in this company** beside Globex Retail. Expected: `/choose-company?switched=1` with the notice naming **Globex Retail**. Again, no loop.
3. Remove and re-add the connector. Complete the OAuth window (choose **Globex Retail** if the picker appears mid-flow).
4. In a fresh chat, ask:

```text
Use list_my_companies and list_orders with order_id set to "GLOBEX-ONLY-0001" and limit 5. Which company is this connection working in, what is my role, and did that order come back?
```

Expected: **Globex Retail (member)**, and `GLOBEX-ONLY-0001` comes back with customer Sana Malik.

**What a working picker looks like on the deployed server.** The page header says **Choose a company**, **Signed in as aisha@stockroom.test**, lists exactly her two companies with their roles and one marked **current**, and offers **Work in this company** buttons only for the other company. It also has the **Sign in with another account** link. Repeat D1–D3 in the second client.

### E. Two users in different companies, in both clients

The prompt asks for two users in different companies in **Claude and ChatGPT**. Use A (Aisha in Northwind, admin) and C (Marco in Globex, admin) for the two-user view, and B (Aisha in Globex, member) for the member-refusal and cross-company checks. Both directions are covered:

| Connection | Its own order | Other company's order | Settings role |
| --- | --- | --- | --- |
| Aisha → Northwind Traders | `NORTHWIND-ONLY-0001` found | `GLOBEX-ONLY-0001` → 0 rows | admin: change succeeds |
| Aisha → Globex Retail | `GLOBEX-ONLY-0001` found | `NORTHWIND-ONLY-0001` → 0 rows | member: change refused with 403 |
| Marco → Globex Retail | `GLOBEX-ONLY-0001` found | `NORTHWIND-ONLY-0001` → 0 rows | admin: change succeeds |

## Confirming which database each company's queries reached

There are two independent confirmations: marker orders seen from the chat (what the client's token actually reached), and the operator's read-only check against both production branches (where the rows physically live). The routing chain between them is shown by the `tenants` row in D1.

### 1. From the chat: marker orders

Each production branch has exactly one order id that exists in no other branch:

- `NORTHWIND-ONLY-0001` exists **only** in `learn-mcp-step-07` (the shared production branch).
- `GLOBEX-ONLY-0001` exists **only** in `learn-mcp-step-07-enterprise` (the enterprise production branch).

So when a connection finds `NORTHWIND-ONLY-0001` and cannot find `GLOBEX-ONLY-0001` (A1–A3), its tool call reached the shared branch. When a connection finds `GLOBEX-ONLY-0001` and cannot find `NORTHWIND-ONLY-0001` (B1–B3, C1–C3), its tool call reached the enterprise branch. `list_orders` applies the `order_id` filter inside the tenant transaction, after row-level security has already restricted rows to the token's company, so a zero-row answer is a refusal by the database, not a lookup in another company's data.

### 2. From the terminal: `npm run which-database`

Run this from `step-07-multi-tenancy/` with the `.dev.vars` that holds the production branch connection strings (the script reads them locally, switches to the connector role `stockroom_app`, and never prints a password or connection string):

```powershell
npm run which-database -- As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2
```

Output captured on 18 December 2026:

```text
shared database: learn-mcp-step-07 (ep-crimson-butterfly-biuwggfm.c-5.ap-southeast-1.aws.neon.tech)
  connected as: stockroom_app
  no company set: 0 orders visible (row-level security)
  company As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2: 85 orders
    2026-12-16  NORTHWIND-ONLY-0001  Imran Qureshi
    2025-12-27  SEED-ORD-0080  Faisal Raza
    2025-12-22  SEED-ORD-0079  Nida Aslam

enterprise database: learn-mcp-step-07-enterprise (ep-raspy-heart-biwzd8gy.c-5.ap-southeast-1.aws.neon.tech)
  connected as: stockroom_app
  no company set: 0 orders visible (row-level security)
  company As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2: 0 orders
```

```powershell
npm run which-database -- 99wIG1hfDkojjpmmWArwEesb25hhDRKM
```

Output captured on 18 December 2026:

```text
shared database: learn-mcp-step-07 (ep-crimson-butterfly-biuwggfm.c-5.ap-southeast-1.aws.neon.tech)
  connected as: stockroom_app
  no company set: 0 orders visible (row-level security)
  company 99wIG1hfDkojjpmmWArwEesb25hhDRKM: 0 orders

enterprise database: learn-mcp-step-07-enterprise (ep-raspy-heart-biwzd8gy.c-5.ap-southeast-1.aws.neon.tech)
  connected as: stockroom_app
  no company set: 0 orders visible (row-level security)
  company 99wIG1hfDkojjpmmWArwEesb25hhDRKM: 85 orders
    2026-12-16  GLOBEX-ONLY-0001  Sana Malik
    2025-12-27  SEED-ORD-0080  Faisal Raza
    2025-12-22  SEED-ORD-0079  Nida Aslam
```

How to read it:

- Both branches are read in a read-only transaction as `stockroom_app`, the same role the Worker uses through Hyperdrive, so row-level security is active on both.
- With **no company set**, both branches show **0 orders**: row-level security hides every row rather than showing any company's data.
- With `app.tenant_id` set to Northwind's org id, the shared branch shows **85 orders** (newest `NORTHWIND-ONLY-0001`) and the enterprise branch shows **0**. For Globex's org id the numbers are exactly reversed (**0** shared, **85** enterprise, newest `GLOBEX-ONLY-0001`).

### 3. The routing chain: D1 `tenants` → Hyperdrive binding → Neon branch

The auth database (D1 `learn-mcp-step-07-auth`, id `5f86c59a-b6a2-47d6-a31f-25b9ca1350da`) stores who belongs to which company and which tier and binding each company uses. It does **not** store business rows. To read the routing rows:

```powershell
npx cf d1 query 5f86c59a-b6a2-47d6-a31f-25b9ca1350da --sql "SELECT org_id, tier, database_binding FROM tenants WHERE org_id IN ('As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2','99wIG1hfDkojjpmmWArwEesb25hhDRKM')"
```

Output captured on 18 December 2026:

```json
{
  "results": [
    {
      "org_id": "99wIG1hfDkojjpmmWArwEesb25hhDRKM",
      "tier": "enterprise",
      "database_binding": "HYPERDRIVE_ENTERPRISE"
    },
    {
      "org_id": "As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2",
      "tier": "shared",
      "database_binding": null
    }
  ],
  "success": true
}
```

The tenant router (`src/tenant-db.ts`) turns those rows into a database connection once per request:

| Company | `tenants` row | Binding chosen | Hyperdrive config → Neon branch |
| --- | --- | --- | --- |
| Northwind Traders (`As4NZSOxAwzFhm1OdEihfKmCH4mJfbK2`) | `shared`, `database_binding` NULL | `HYPERDRIVE` | `learn-mcp-step-07` → `step-07` production branch |
| Globex Retail (`99wIG1hfDkojjpmmWArwEesb25hhDRKM`) | `enterprise`, `HYPERDRIVE_ENTERPRISE` | `HYPERDRIVE_ENTERPRISE` | `learn-mcp-step-07-enterprise` → `step-07-enterprise` production branch |

No tool sees the tier or the binding name (`test/no-tier-in-tools.test.ts` enforces that). A misconfigured row fails closed with `TenantRoutingError` before any connection opens. The per-company KV entries (`org:<orgId>:settings`) hold only cached settings, never orders.

## Evidence status: what is captured and what still needs a manual pass

The screenshots already in `screenshots/` were captured from the deployed Worker and cover the following:

| Check | Claude | ChatGPT |
| --- | --- | --- |
| Aisha in **Globex Retail (member)**: `list_my_companies` + `list_orders` show Globex and `GLOBEX-ONLY-0001` | `claude.png` | `chatgpt.png`, `chatgpt1.png` |
| Member setting change refused, settings read back unchanged | `claude1.png` | `chatgpt2.png`, `chatgpt3.png` |
| Cross-company order `NORTHWIND-ONLY-0001` asked from Globex returns 0 orders (marked B3 verified) | `claude2.png` | `chatgpt4.png`, `chatgpt5.png` |
| Company picker lists Globex Retail (member) and Northwind Traders (admin) during authorization | `claude3.png` | not captured |

Not yet evidenced by a screenshot, and needed for the step's submission checklist ("two users in different companies each seeing only their own data, and of a cross-company request being refused, in Claude and ChatGPT"):

1. **Aisha in Northwind Traders (admin)** in both clients: A1–A3 show only Northwind orders and refuse `GLOBEX-ONLY-0001`; A5–A6 show the admin settings change succeeding and the read-back, then reverted to USD.
2. **Marco in Globex Retail (admin)** in both clients (second user, different company): C1–C4 show only Globex orders, refuse `NORTHWIND-ONLY-0001`, and allow the admin settings change.
3. **Reconnect as a different company** in both clients: D1–D3, including the deployed picker round trip Globex → Northwind → Globex with no loop. Capture the `/choose-company?switched=1` notice and the chat after reconnecting in each client.
4. The cross-company refusal in the **other direction** (Northwind asking for `GLOBEX-ONLY-0001`) as an extra shot for each client.

Add these as extra files in `screenshots/` (for example `claude-northwind-admin.png`, `chatgpt-northwind-admin.png`, `claude-marco.png`, `chatgpt-marco.png`, `claude-picker-roundtrip.png`, `chatgpt-picker-roundtrip.png`), or replace `claude.png`/`chatgpt.png` with the shots that best show the two users and a refusal. Crop out anything private before committing.

### Carry-over hand todos

- **Replace `BETTER_AUTH_SECRET` before capturing final evidence.** The deployed Worker still uses a random value generated so `cf deploy` could create it. Generate a value locally and set it yourself in your own terminal (never paste it into chat):

  ```powershell
  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
  npx cf workers secrets update BETTER_AUTH_SECRET
  ```

  Replacing the secret invalidates existing sign-in sessions and connector tokens (accounts and data stay), so do this first, then reconnect Claude and ChatGPT and run this playbook to capture the final screenshots.
- **Enterprise dev credentials resolved on 18 December 2026.** `ENTERPRISE_DEV_DATABASE_URL` and `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE` were refreshed to the branch's current host, `npm run set-role-password` set the connector role password on both dev branches, and the previously failing `test/tenancy/isolation.test.ts` and `test/tenant-router.test.ts` passed (34 tests). The full suite passed (171 tests in 17 files) and `npm run typecheck` passed. The local `.dev.vars` `BETTER_AUTH_SECRET` passed the 32-byte check (64 hex characters, 64 bytes, not a placeholder) and was not rotated. The only remaining hand step is replacing the deployed Worker's `BETTER_AUTH_SECRET` secret before the final screenshot pass.
