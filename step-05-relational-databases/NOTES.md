https://learn-mcp-step-05.syedzeeshan021.workers.dev/mcp

# Step 05 notes: Relational Databases and Normal Forms with Neon

## What this step adds

The step 4 server now has a real business database: **Neon Postgres** for sales data, while **D1** keeps auth data only. The KV notes store and its tools are gone. Three read-only tools sit on top of the schema, and the raw spreadsheet stays in `staging.flat_sales` so the two designs can be compared.

## Resources for this step

| Resource | Name | Identifier |
| --- | --- | --- |
| Worker | `learn-mcp-step-05` | `https://learn-mcp-step-05.syedzeeshan021.workers.dev` |
| MCP endpoint | `/mcp` | `https://learn-mcp-step-05.syedzeeshan021.workers.dev/mcp` |
| Auth database (D1) | `learn-mcp-step-05-auth` | `3cf4743c-3940-4d5c-8899-93f3f6700190` |
| Business database (Neon) | branches `step-05` (stable) and `step-05-dev` (experiments) | connection string in `.dev.vars` only, never committed |
| Migrations | `db/migrations/0001` to `0004` | applied by `npm run migrate` |
| Latest deployed version | `learn-mcp-step-05` | `43047687-2457-49ab-b34d-feb2087cff89` |
| Screenshots | Claude and ChatGPT | `screenshots/claude.png`, `screenshots/chatgpt.png` (more files alongside) |

## The walkthrough: from one flat table to five related tables

### The starting point

`staging.flat_sales` is the spreadsheet as it arrived: one row per order line, the customer's name, email and city repeated on every line, the product's name, category and price repeated too, and three rows with several products in one cell. 244 rows for a year of sales, all owned by the demo company.

It has the three classic problems:

- **Update anomaly:** one fact is stored many times, so a partial update leaves copies that disagree.
- **Insert anomaly:** a new product cannot be recorded until someone orders it, because an order line is the only place product facts live.
- **Delete anomaly:** deleting an order line can delete the last copy of a customer or product.

Normalization removes the cause of all three: store each fact once, in the table it describes.

### First normal form (1NF)

**The rule:** every cell holds one value (atomic), there are no repeating groups, and each row can be identified by a key.

**Columns that break it in `staging.flat_sales`:**

| Column | Why it breaks 1NF |
| --- | --- |
| `product_name` | Holds several products in one cell: `'Desk Lamp, Notebook Set'`. |
| `category`, `unit_price`, `quantity` | They describe the whole multi-product cell with one value, so it is unclear which product they belong to. |
| `sheet_row` | A spreadsheet row number, not a key for an order line. |

**The migration (`0002_1nf.sql`):** creates `staging.flat_sales_1nf`, splits multi-valued cells with `regexp_split_to_table`, and keys the table by `(org_id, order_id, product_name)`. A split cell carried only one price, so each split row takes its product's own category and price from the rows where that product appears alone.

**Result:** 247 rows (244 original rows; the three two-product cells become six rows). One product per row, one key per row.

### Second normal form (2NF)

**The rule:** in a table with a composite key, every non-key column depends on the **whole** key, not just part of it.

**Columns that break it in `staging.flat_sales_1nf`** (key: `org_id, order_id, product_name`):

| Column | Depends on | Why that is only part of the key |
| --- | --- | --- |
| `order_date`, `customer_name`, `customer_email`, `customer_city` | `order_id` | An order has one date and one customer. |
| `category`, `unit_price` (catalog price) | `product_name` | They are facts about the product. |
| `quantity` | the whole key | It is how many of this product on this order. |

**The migration (`0003_2nf.sql`)** creates four tables and moves the data:

- `customers`: one row per customer, deduplicated by email (the latest order's city wins).
- `orders`: one row per order, with `customer_id` pointing at its customer.
- `products`: one row per product, with the catalog price as `list_price`.
- `order_items`: one row per order line, with `quantity` and the price charged.

**Result:** 11 customers, 84 orders, 9 products and 247 order lines, with no orphan rows.

### Third normal form (3NF)

**The rule:** no non-key column depends on another non-key column (no transitive dependency).

**Columns that break it in `products`:**

| Column | Why it breaks 3NF |
| --- | --- |
| `category` | The category name is a fact about the category, repeated for every product in it. Renaming a category means updating many rows, and a new category cannot exist until a product uses it. |

**The migration (`0004_3nf.sql`):** creates `categories`, fills it from the distinct categories, adds `products.category_id`, points it at `categories`, makes it `NOT NULL`, adds the foreign key, then drops `products.category`. It also adds the final `CHECK` constraints and the indexes for the tools' queries.

**Result:** 5 categories. The category name is stored once.

### The copy we keep on purpose: `order_items.unit_price`

`order_items.unit_price` looks like it depends on `products.list_price`, which would make it a 3NF violation. It is not, because it means something different:

- `products.list_price` is today's catalog price, which changes over time.
- `order_items.unit_price` is the price the customer was charged on that sale.

If the order line read the price from the catalog, raising a price would rewrite last year's invoices. The price at the time of sale is its own fact about the order line, so it is copied there deliberately. The same idea explains `quantity`: it belongs to the sale, not the product.

## The final schema

Five tables, and **every row is owned by a company through `org_id`**:

- `customers (org_id, customer_id, name, email, city)`
- `categories (org_id, category_id, name)`
- `products (org_id, product_id, name, category_id, list_price)`
- `orders (org_id, order_id, order_date, customer_id)`
- `order_items (org_id, order_id, product_id, quantity, unit_price)`

**`org_id` is in every key**, not only as a column:

- Primary keys: `(org_id, customer_id)`, `(org_id, category_id)`, `(org_id, product_id)`, `(org_id, order_id)`, `(org_id, order_id, product_id)`.
- Foreign keys are composite too: `(org_id, customer_id)`, `(org_id, category_id)`, `(org_id, order_id)`, `(org_id, product_id)`.

Because the foreign key includes `org_id`, a row cannot point at another company's row: a `customer_id` that exists in company B does not satisfy the key for company A. I checked this by joining on the id alone, ignoring the company: 0 cross-company matches.

Other constraints:

- `NOT NULL` on every column.
- `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`, `CHECK (list_price >= 0)`.
- `UNIQUE (org_id, email)`, `UNIQUE (org_id, name)` on products, `UNIQUE (org_id, name)` on categories.
- `ON DELETE RESTRICT` on the foreign keys, so deleting a customer with orders is refused.

```mermaid
erDiagram
    customers ||--o{ orders : places
    categories ||--o{ products : groups
    products ||--o{ order_items : "sold in"
    orders ||--o{ order_items : contains

    customers {
        text org_id PK
        uuid customer_id PK
        text name
        text email
        text city
    }
    categories {
        text org_id PK
        uuid category_id PK
        text name
    }
    products {
        text org_id PK
        uuid product_id PK
        text name
        uuid category_id FK
        numeric list_price
    }
    orders {
        text org_id PK
        text order_id PK
        date order_date
        uuid customer_id FK
    }
    order_items {
        text org_id PK
        text order_id PK
        uuid product_id PK
        integer quantity
        numeric unit_price
    }
```

## The three tools

All three are read-only (`readOnlyHint`) and run inside a `READ ONLY` transaction with a five-second statement timeout, so a tool can never write and a slow query cannot hold the request.

- `describe_schema`: each table's columns, types, nullability and constraints, shaped for the model and with no sample rows.
- `answer_business_question`: one of ten named questions, each a fixed parameterized query. The input is an enum, so the model never writes SQL.
- `compare_designs`: runs the same named question against `staging.flat_sales` and the normalized tables, then reports the differing keys and values plus the anomalies that explain them.

## Demo data and the seed script

The migrations load a year of sample sales for the **demo company** `00000000-0000-0000-0000-000000000001`, so the design can be explored before anyone signs in.

`npm run seed -- <company-id>` copies the demo company's rows into my own company. It keeps the ids (they are unique only inside a company, since every key starts with `org_id`), prefixes order ids with `SEED-`, runs in one transaction, and refuses to run twice. The company id is in the `organization` table of the D1 auth database.

`staging.flat_sales` is kept on purpose: the `compare_designs` tool runs the same question against the flat table and the normalized tables to show what the anomalies do.

## Build log: the errors I hit and how I fixed them

These are the problems that came up while finishing the step, and what fixed each one.

### The first deploy could not set secrets

- **Symptom:** `cf workers secrets update DATABASE_URL` returned 404 "This Worker does not exist".
- **Cause:** a secret belongs to a Worker script that already exists, and this step's Worker had never been deployed.
- **Fix:** deploy once with `cf deploy --secrets-file <file>` (a file of `NAME=value` lines), then update secrets normally.

### The secrets file path was not expanded

- **Symptom:** the CLI looked for a file literally named `$env:TEMP\...`.
- **Cause:** the terminal was `cmd.exe`, where `$env:TEMP` is PowerShell syntax.
- **Fix:** used `%TEMP%` and `findstr` in cmd, or let the agent run the deploy.

### The D1 command was different

- **Symptom:** `cf d1 execute` was an unknown command.
- **Cause:** in `cf` 1.1 the command is `cf d1 query <database-id> --sql "..."`.
- **Fix:** used `cf d1 query`.

### workers.dev timed out

- **Symptom:** the browser said "took too long to respond", and `curl: (28) Failed to connect ... :443`.
- **Cause:** DNS resolved, but TCP to Cloudflare's addresses timed out, and step 04's URL timed out too. So the network path was blocked, not the Worker (which was deployed at 100% traffic).
- **Fix:** connected through a VPN.

### OAuth never opened

- **Symptom:** the connector showed "connected" but no sign-in page appeared.
- **Cause:** the connector was not enabled in the chat, and no sign-in reached the D1 database (0 users, 0 sessions).
- **Fix:** enabled the connector in the chat, opened the server over the VPN, and completed sign-in and consent.

### The same email seemed to already exist

- **Symptom:** sign-up complained that the email existed.
- **Cause:** each step has its own D1 auth database, so an account from step 04 is not an account in step 05 (and the OAuth page may have been step 04's).
- **Fix:** checked the URL, then signed in with a separate test account.

### Tool replies had counts but no values

- **Symptom:** the model saw "12 rows, columns month, revenue" but no numbers.
- **Cause:** the tools returned rows only in `structuredContent`, which the client did not pass to the model.
- **Fix:** each tool now also returns its data as a JSON text block, and the Worker was redeployed.

### The tools returned nothing for my company

- **Symptom:** valid queries returned no rows.
- **Cause:** the demo data belongs to the demo company, and my company had no rows.
- **Fix:** ran the seed script for the signed-in company, and copied the staging rows too so `compare_designs` has both sides.

### The database password was exposed

- The Neon password appeared in the chat and in a CLI command echo.
- **Fix:** rotate it in the Neon console when the step is done, and never commit `.dev.vars`.

## Submission checklist

The checklist lives in the step [README](README.md#submission-checklist). The evidence for it: the live URL at the top of this file, the four migrations in `db/migrations/`, the deployed Worker, and the screenshots in `screenshots/`.

## Reflection (write in my own words)

- What I learned: how a messy flat table becomes five related tables, and why every key needs `org_id`.
- What was hard: the workers.dev connection timeout and tool replies that hid their values; I got past them with a VPN and by returning the data as text too.
- What I will learn next on my own: how Hyperdrive speeds up the Neon connection in step 6.
