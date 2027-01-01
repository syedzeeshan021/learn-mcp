import { Client } from "pg";
import {
  connectionSecretValues,
  redactSecrets,
} from "../src/redaction.ts";

/**
 * Shows the three anomalies the flat spreadsheet has, with real queries.
 *
 * Everything runs in one transaction that is rolled back at the end, so the
 * demo never leaves the data changed. Run it with:
 *
 *   node --env-file=.dev.vars db/anomalies.ts
 */

const url = process.env.DEV_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  throw new Error(
    "Set DEV_DATABASE_URL (the dev branch's owner connection) in .dev.vars.",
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

async function select(label: string, sql: string): Promise<unknown[]> {
  const { rows } = await client.query(sql);
  console.log(`\n=== ${label} ===`);
  console.log(sql.trim().replace(/\s+/g, " "));
  console.table(rows);
  return rows;
}

async function change(label: string, sql: string): Promise<void> {
  console.log(`\n--- ${label} ---`);
  console.log(sql.trim().replace(/\s+/g, " "));
  await client.query(sql);
}

try {
  await client.query("BEGIN");

  // 1. Update anomaly: one fact (where Ayesha lives) is stored on every line,
  // so a partial update leaves the same customer with two cities.
  const ayeshaCities = `
    SELECT customer_city, count(*)::int AS order_lines
      FROM staging.flat_sales
     WHERE customer_name = 'Ayesha Khan'
     GROUP BY customer_city
     ORDER BY customer_city`;

  await select("Update anomaly: Ayesha's city before she moves", ayeshaCities);

  await change(
    "Update anomaly: she moves to Lahore, but only one of her rows is updated",
    `UPDATE staging.flat_sales
        SET customer_city = 'Lahore'
      WHERE sheet_row = (
        SELECT min(sheet_row) FROM staging.flat_sales
         WHERE customer_name = 'Ayesha Khan'
      )`,
  );

  await select("Update anomaly: now the same customer has two cities", ayeshaCities);

  // 2. Insert anomaly: a product that has not been ordered yet has nowhere to
  // live. Its only home is an order line, which needs a customer and an order.
  await client.query("SAVEPOINT before_insert");
  try {
    await client.query(`
      INSERT INTO staging.flat_sales (
        org_id, order_id, order_date,
        customer_name, customer_email, customer_city,
        product_name, category, unit_price, quantity
      ) VALUES (
        '00000000-0000-0000-0000-000000000001', 'ORD-NEW', '2025-12-31',
        NULL, NULL, NULL,
        'Monitor Stand', 'Office', 9800.00, 1
      )`);
    console.log("\n=== Insert anomaly: the insert unexpectedly succeeded ===");
  } catch (error) {
    console.log("\n=== Insert anomaly: a new product cannot be recorded alone ===");
    console.log(
      "INSERT ... VALUES (..., NULL, NULL, NULL, 'Monitor Stand', 'Office', 9800.00, 1)",
    );
    console.log(
      `Postgres: ${redactSecrets(
        error instanceof Error ? error.message : String(error),
        connectionSecrets,
      )}`,
    );
  } finally {
    // The failed statement aborted the transaction; undo just that attempt.
    await client.query("ROLLBACK TO SAVEPOINT before_insert");
  }

  // 3. Delete anomaly: the product's and customer's facts live only on this
  // one order line, so deleting the line deletes them too.
  const oneRow = `
    SELECT sheet_row, customer_name, product_name, category, unit_price
      FROM staging.flat_sales
     WHERE product_name = 'Monitor Stand'`;

  await select("Delete anomaly: the only row for this product and customer", oneRow);

  await change(
    "Delete anomaly: delete that one order line",
    `DELETE FROM staging.flat_sales WHERE product_name = 'Monitor Stand'`,
  );

  await select("Delete anomaly: the product and the customer are gone too", oneRow);

  console.log("\nRolling back: the demo leaves the data unchanged.");
} finally {
  await client.query("ROLLBACK").catch(() => {});
  await client.end().catch(() => {});
}
