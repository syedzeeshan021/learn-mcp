import { Client } from "pg";
import { connectionSecretValues, redactSecrets } from "../src/redaction.ts";

/**
 * Copies the demo company's sales data into my own company, so my signed-in
 * account sees something in the tools.
 *
 * Usage:
 *   npm run seed -- <your-company-id>               (the dev branch)
 *   npm run seed -- --production <your-company-id>  (the production branch)
 *
 * The company id lives in the D1 auth database (the organization table).
 * Sign in to this step's server once first, so your company exists.
 *
 * It refuses to run twice: if the company already has customers, nothing is
 * copied. Everything happens in one transaction, so a failure copies nothing.
 *
 * Row-level security is forced on the owner too (step 6), so this script sets
 * app.tenant_id for each half of the work: first the demo company, to read its
 * rows into temp tables, then your company, to write the copies.
 */

const DEMO_ORG = "00000000-0000-0000-0000-000000000001";

const args = process.argv.slice(2);
const production = args.includes("--production");
const targetOrg = args.find((arg) => !arg.startsWith("--")) ?? process.env.ORG_ID;

if (!targetOrg) {
  throw new Error(
    "Usage: npm run seed -- <your-company-id> (or set ORG_ID). Find it in the organization table of the D1 auth database.",
  );
}
if (targetOrg === DEMO_ORG) {
  throw new Error("That is the demo company: pass your own company id.");
}

const url = production
  ? process.env.DATABASE_URL
  : (process.env.DEV_DATABASE_URL ?? process.env.DATABASE_URL);
if (!url) {
  throw new Error(
    production
      ? "Set DATABASE_URL (the production branch's owner connection) in .dev.vars."
      : "Set DEV_DATABASE_URL (the dev branch's owner connection) in .dev.vars.",
  );
}

const client = new Client({ connectionString: url });
const connectionSecrets = connectionSecretValues(url);
client.on("error", (error) => {
  console.error(
    "connection error:",
    redactSecrets(error.message, connectionSecrets),
  );
});
await client.connect();

/** Set the company for the rest of this transaction only. */
async function setTenant(orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
}

try {
  await client.query("BEGIN");

  // 1. Read the demo company's rows. The policies apply to the owner, so the
  //    demo company must be the current tenant for these SELECTs.
  await setTenant(DEMO_ORG);

  const snapshots = [
    ["flat_sales", "staging.flat_sales"],
    ["customers", "customers"],
    ["categories", "categories"],
    ["products", "products"],
    ["orders", "orders"],
    ["order_items", "order_items"],
  ] as const;

  for (const [copy, table] of snapshots) {
    // Temp tables are not business tables, so no policy filters them later.
    await client.query(
      `CREATE TEMP TABLE copy_${copy} ON COMMIT DROP AS
        SELECT * FROM ${table} WHERE org_id = $1`,
      [DEMO_ORG],
    );
  }

  // 2. Write as your company.
  await setTenant(targetOrg);

  const existing = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM customers WHERE org_id = $1",
    [targetOrg],
  );
  if (existing.rows[0].n > 0) {
    throw new Error(
      `Company ${targetOrg} already has sales data, so nothing was copied.`,
    );
  }

  // Ids are unique only inside a company (every key starts with org_id), so
  // the copy can keep them. Seeded order ids get a SEED- prefix, so a real
  // order can never collide with one.
  const copies: Array<[string, string]> = [
    [
      "staging rows",
      `INSERT INTO staging.flat_sales (
         org_id, order_id, order_date,
         customer_name, customer_email, customer_city,
         product_name, category, unit_price, quantity
       )
       SELECT $1, order_id, order_date,
              customer_name, customer_email, customer_city,
              product_name, category, unit_price, quantity
         FROM copy_flat_sales`,
    ],
    [
      "customers",
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city FROM copy_customers`,
    ],
    [
      "categories",
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name FROM copy_categories`,
    ],
    [
      "products",
      `INSERT INTO products (org_id, product_id, name, category_id, list_price, description)
       SELECT $1, product_id, name, category_id, list_price, description FROM copy_products`,
    ],
    [
      "orders",
      `INSERT INTO orders (org_id, order_id, order_date, customer_id)
       SELECT $1, 'SEED-' || order_id, order_date, customer_id FROM copy_orders`,
    ],
    [
      "order_items",
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, 'SEED-' || order_id, product_id, quantity, unit_price
         FROM copy_order_items`,
    ],
  ];

  for (const [table, sql] of copies) {
    const result = await client.query(sql, [targetOrg]);
    console.log(`copied ${result.rowCount} row(s) into ${table}`);
  }

  await client.query("COMMIT");
  console.log(`Seeded company ${targetOrg}.`);
} catch (error) {
  await client.query("ROLLBACK").catch(() => {});
  throw error;
} finally {
  await client.end().catch(() => {});
}
