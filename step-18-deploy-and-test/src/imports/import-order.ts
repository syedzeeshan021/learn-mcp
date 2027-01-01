import type { Client } from "pg";
import { z } from "zod";
import type { ImportRow } from "./messages";

/**
 * Import one CSV row into the company's orders, idempotently.
 *
 * A row is keyed by (import_id, row_number). The import_rows primary key is
 * the row's receipt: a redelivered message sees the receipt and skips the row.
 * The order id is derived from the same two values, and orders/order_items
 * inserts use ON CONFLICT DO NOTHING, so even a race that reaches the insert
 * twice cannot create a duplicate order or line.
 *
 * Validation and reference failures are recorded as failed rows with a short
 * reason and are not retried. Database errors are thrown so the whole message
 * transaction rolls back and the queue retries it.
 */

export const MAX_IMPORT_QUANTITY = 1000;
const MAX_PRODUCT_NAME_CHARS = 200;

const emailSchema = z.email().max(254);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** The deterministic order id for one CSV row; safe across retries. */
export function importOrderId(importId: string, rowNumber: number): string {
  return `IMP-${importId}-${String(rowNumber).padStart(6, "0")}`;
}

export type ValidatedImportRow = {
  customerEmail: string;
  orderDate: string;
  productName: string;
  quantity: number;
};

export type ImportRowValidation =
  | { ok: true; values: ValidatedImportRow }
  | { ok: false; reason: string };

export function validateImportRow(row: ImportRow): ImportRowValidation {
  if (row.fieldCount !== 4) {
    return {
      ok: false,
      reason: `Expected 4 columns (customer_email, order_date, product_name, quantity); got ${row.fieldCount}.`,
    };
  }

  const customerEmail = row.customerEmail.trim();
  if (!emailSchema.safeParse(customerEmail).success) {
    return {
      ok: false,
      reason: "customer_email is not a valid email address.",
    };
  }

  const orderDate = row.orderDate.trim();
  if (
    !DATE_PATTERN.test(orderDate) ||
    Number.isNaN(Date.parse(`${orderDate}T00:00:00Z`)) ||
    new Date(`${orderDate}T00:00:00Z`).toISOString().slice(0, 10) !== orderDate
  ) {
    return {
      ok: false,
      reason: "order_date must be a valid date in YYYY-MM-DD format.",
    };
  }

  const productName = row.productName.trim();
  if (!productName) {
    return { ok: false, reason: "product_name is empty." };
  }
  if (productName.length > MAX_PRODUCT_NAME_CHARS) {
    return {
      ok: false,
      reason: `product_name is longer than ${MAX_PRODUCT_NAME_CHARS} characters.`,
    };
  }
  // Postgres text rejects NUL bytes, and control characters would corrupt
  // downstream reports and widgets. Refuse the row with a readable reason
  // instead of letting a bad CSV value abort the whole batch transaction.
  if (/[\u0000-\u001F\u007F]/.test(productName)) {
    return {
      ok: false,
      reason: "product_name contains control characters.",
    };
  }

  const quantityText = row.quantity.trim();
  if (!/^\d+$/.test(quantityText)) {
    return {
      ok: false,
      reason: `quantity must be a whole number from 1 to ${MAX_IMPORT_QUANTITY}.`,
    };
  }
  const quantity = Number(quantityText);
  if (
    !Number.isSafeInteger(quantity) ||
    quantity < 1 ||
    quantity > MAX_IMPORT_QUANTITY
  ) {
    return {
      ok: false,
      reason: `quantity must be a whole number from 1 to ${MAX_IMPORT_QUANTITY}.`,
    };
  }

  return {
    ok: true,
    values: { customerEmail, orderDate, productName, quantity },
  };
}

async function rowAlreadyProcessed(
  client: Client,
  orgId: string,
  importId: string,
  rowNumber: number,
): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1
       FROM import_rows
      WHERE org_id = $1 AND import_id = $2 AND row_number = $3
      LIMIT 1`,
    [orgId, importId, rowNumber],
  );
  return rows.length > 0;
}

export async function recordFailedImportRow(
  client: Client,
  orgId: string,
  importId: string,
  rowNumber: number,
  reason: string,
): Promise<void> {
  await client.query(
    `INSERT INTO import_rows
       (org_id, import_id, row_number, status, reason)
     VALUES ($1, $2, $3, 'failed', $4)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [orgId, importId, rowNumber, reason.slice(0, 500)],
  );
}

async function recordDoneImportRow(
  client: Client,
  orgId: string,
  importId: string,
  rowNumber: number,
  orderId: string,
): Promise<void> {
  await client.query(
    `INSERT INTO import_rows
       (org_id, import_id, row_number, status, order_id)
     VALUES ($1, $2, $3, 'done', $4)
     ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
    [orgId, importId, rowNumber, orderId],
  );
}

export async function importOrderRow(
  client: Client,
  orgId: string,
  importId: string,
  row: ImportRow,
): Promise<"done" | "failed" | "skipped"> {
  if (await rowAlreadyProcessed(client, orgId, importId, row.rowNumber)) {
    return "skipped";
  }

  const validation = validateImportRow(row);
  if (!validation.ok) {
    await recordFailedImportRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      validation.reason,
    );
    return "failed";
  }
  const values = validation.values;

  const customer = await client.query<{ customer_id: string }>(
    "SELECT customer_id FROM customers WHERE org_id = $1 AND email = $2",
    [orgId, values.customerEmail],
  );
  const foundCustomer = customer.rows[0];
  if (!foundCustomer) {
    await recordFailedImportRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      "No customer with that email in your company.",
    );
    return "failed";
  }

  const product = await client.query<{
    product_id: string;
    list_price: number;
  }>(
    `SELECT product_id, list_price::float8 AS list_price
       FROM products
      WHERE org_id = $1 AND name = $2`,
    [orgId, values.productName],
  );
  const foundProduct = product.rows[0];
  if (!foundProduct) {
    await recordFailedImportRow(
      client,
      orgId,
      importId,
      row.rowNumber,
      "No product with that name in your company.",
    );
    return "failed";
  }

  const orderId = importOrderId(importId, row.rowNumber);

  await client.query(
    `INSERT INTO orders (org_id, order_id, order_date, customer_id)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, order_id) DO NOTHING`,
    [orgId, orderId, values.orderDate, foundCustomer.customer_id],
  );

  await client.query(
    `INSERT INTO order_items
       (org_id, order_id, product_id, quantity, unit_price)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (org_id, order_id, product_id) DO NOTHING`,
    [
      orgId,
      orderId,
      foundProduct.product_id,
      values.quantity,
      foundProduct.list_price,
    ],
  );

  await recordDoneImportRow(client, orgId, importId, row.rowNumber, orderId);
  return "done";
}
