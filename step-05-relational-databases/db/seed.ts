import { Client } from "pg";

/**
 * Copies the demo company's sales data into my own company, so my signed-in
 * account sees something in the tools.
 *
 * Usage:
 *   npm run seed -- <your-company-id>
 *
 * The company id lives in the D1 auth database (the organization table).
 * Sign in to this step's server once first, so your company exists.
 *
 * It refuses to run twice: if the company already has customers, nothing is
 * copied. Everything happens in one transaction, so a failure copies nothing.
 */

const DEMO_ORG = "00000000-0000-0000-0000-000000000001";

const targetOrg = process.argv[2] ?? process.env.ORG_ID;

if (!targetOrg) {
  throw new Error(
    "Usage: npm run seed -- <your-company-id> (or set ORG_ID). Find it in the organization table of the D1 auth database.",
  );
}
if (targetOrg === DEMO_ORG) {
  throw new Error("That is the demo company: pass your own company id.");
}

const client = new Client({ connectionString: process.env.DATABASE_URL });
client.on("error", (error) => {
  console.error("connection error:", error.message);
});
await client.connect();

try {
  await client.query("BEGIN");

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
         FROM staging.flat_sales
        WHERE org_id = $2
          AND NOT EXISTS (SELECT 1 FROM staging.flat_sales WHERE org_id = $1)`,
    ],
    [
      "customers",
      `INSERT INTO customers (org_id, customer_id, name, email, city)
       SELECT $1, customer_id, name, email, city
         FROM customers WHERE org_id = $2`,
    ],
    [
      "categories",
      `INSERT INTO categories (org_id, category_id, name)
       SELECT $1, category_id, name
         FROM categories WHERE org_id = $2`,
    ],
    [
      "products",
      `INSERT INTO products (org_id, product_id, name, category_id, list_price)
       SELECT $1, product_id, name, category_id, list_price
         FROM products WHERE org_id = $2`,
    ],
    [
      "orders",
      `INSERT INTO orders (org_id, order_id, order_date, customer_id)
       SELECT $1, 'SEED-' || order_id, order_date, customer_id
         FROM orders WHERE org_id = $2`,
    ],
    [
      "order_items",
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, 'SEED-' || order_id, product_id, quantity, unit_price
         FROM order_items WHERE org_id = $2`,
    ],
  ];

  for (const [table, sql] of copies) {
    const result = await client.query(sql, [targetOrg, DEMO_ORG]);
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
