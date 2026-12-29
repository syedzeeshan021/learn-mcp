import type { Client } from "pg";
import { readCompanySettings } from "../company-settings";
import {
  insertOrderCreatedEvent,
  insertSalesThresholdEvent,
  readMonthRevenue,
} from "../events/outbox";
import type { TenantEnvelope } from "../tenant";

/**
 * Create one order and its lines, or nothing at all.
 *
 * Validation happens first and inside the same transaction as the writes:
 * an unknown customer or product stops the whole thing with a message the
 * model can act on, and the transaction rolls back so no half order exists.
 *
 * unit_price is copied from products.list_price at the moment of the sale
 * (the step 5 design): a later catalog price change must not rewrite what the
 * customer was charged.
 */

/** A problem with what the caller asked for, not with the database. */
export class OrderValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrderValidationError";
  }
}

export type NewOrderItem = {
  productName: string;
  quantity: number;
};

export type CreatedOrder = {
  orderId: string;
  orderDate: string;
  customer: string;
  lines: Array<{
    product: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  total: number;
};

/** An order id that cannot collide with the spreadsheet's ORD- ids. */
function newOrderId(orderDate: string): string {
  const day = orderDate.replaceAll("-", "");
  return `WEB-${day}-${crypto.randomUUID().slice(0, 8)}`;
}

// Exported so test/query-audit.test.ts can check that each one names the
// company. Row-level security would hide a missing filter, so only a check of
// the SQL itself catches it.
export const FIND_CUSTOMER =
  "SELECT customer_id, name FROM customers WHERE org_id = $1 AND email = $2";

export const FIND_PRODUCT =
  "SELECT product_id, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND name = $2";

export const INSERT_ORDER =
  "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, $3, $4)";

export const INSERT_ORDER_ITEM =
  `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
   VALUES ($1, $2, $3, $4, $5)`;

export const MAX_ORDER_ITEMS = 20;
export const MAX_ORDER_QUANTITY = 1000;
const ORDER_PRODUCT_NAME_MAX_CHARS = 120;
const ORDER_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Validate a request at the service boundary, not only in the tool schema. */
function validateOrderInput(input: {
  customerEmail: string;
  orderDate: string;
  items: NewOrderItem[];
}): void {
  if (
    typeof input.customerEmail !== "string" ||
    input.customerEmail.length > 254 ||
    !ORDER_EMAIL_PATTERN.test(input.customerEmail)
  ) {
    throw new OrderValidationError(
      "The customer email is not a valid email address.",
    );
  }
  if (
    typeof input.orderDate !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(input.orderDate) ||
    Number.isNaN(Date.parse(`${input.orderDate}T00:00:00Z`)) ||
    new Date(`${input.orderDate}T00:00:00Z`).toISOString().slice(0, 10) !==
      input.orderDate
  ) {
    throw new OrderValidationError(
      "The order date must be a valid date in YYYY-MM-DD format.",
    );
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new OrderValidationError("An order needs at least one product line.");
  }
  if (input.items.length > MAX_ORDER_ITEMS) {
    throw new OrderValidationError(
      `An order can have at most ${MAX_ORDER_ITEMS} product lines.`,
    );
  }
  for (const item of input.items) {
    if (
      typeof item.productName !== "string" ||
      item.productName.trim().length === 0 ||
      item.productName.length > ORDER_PRODUCT_NAME_MAX_CHARS ||
      /[\u0000-\u001F\u007F]/.test(item.productName)
    ) {
      throw new OrderValidationError(
        `Each product name must be 1 to ${ORDER_PRODUCT_NAME_MAX_CHARS} characters with no control characters.`,
      );
    }
    if (
      !Number.isInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > MAX_ORDER_QUANTITY
    ) {
      throw new OrderValidationError(
        `Each quantity must be a whole number from 1 to ${MAX_ORDER_QUANTITY}.`,
      );
    }
  }
}

export async function createOrder(
  client: Client,
  orgId: string,
  input: {
    customerEmail: string;
    orderDate: string;
    items: NewOrderItem[];
  },
  options: { envelope?: TenantEnvelope } = {},
): Promise<CreatedOrder> {
  validateOrderInput(input);
  const customer = await client.query<{ customer_id: string; name: string }>(
    FIND_CUSTOMER,
    [orgId, input.customerEmail],
  );
  const foundCustomer = customer.rows[0];
  if (!foundCustomer) {
    // Same text whether the email is nowhere or belongs to another company:
    // the query is already scoped, and the message must not tell them apart.
    throw new OrderValidationError(
      "No customer with that email in your company. Use the exact email from the customer record.",
    );
  }

  // Resolve every product before writing anything, so the error names the
  // first bad one instead of a foreign-key failure.
  const resolved: Array<{
    productId: string;
    name: string;
    quantity: number;
    unitPrice: number;
  }> = [];
  const seen = new Set<string>();

  for (const item of input.items) {
    const product = await client.query<{
      product_id: string;
      name: string;
      list_price: number;
    }>(FIND_PRODUCT, [orgId, item.productName]);
    const found = product.rows[0];
    if (!found) {
      // Same text for a missing name and for another company's product.
      throw new OrderValidationError(
        "No product with that name in your company. Names are exact and case-sensitive; answer_business_question with top_products lists real ones.",
      );
    }
    if (seen.has(found.product_id)) {
      throw new OrderValidationError(
        `"${found.name}" appears more than once. Give each product one line with the combined quantity.`,
      );
    }
    seen.add(found.product_id);
    resolved.push({
      productId: found.product_id,
      name: found.name,
      quantity: item.quantity,
      unitPrice: found.list_price,
    });
  }

  const orderId = newOrderId(input.orderDate);
  const orderMonth = input.orderDate.slice(0, 7);

  // Read the month's sales total and the company's threshold before the
  // insert, inside this same transaction, so the crossing can be decided
  // atomically. 0 disables the alert.
  let threshold = 0;
  let revenueBefore = 0;
  if (options.envelope) {
    const settings = await readCompanySettings(client, orgId);
    threshold = Number(settings.salesThreshold) || 0;
    if (threshold > 0) {
      revenueBefore = await readMonthRevenue(client, orgId, orderMonth);
    }
  }

  await client.query(INSERT_ORDER, [
    orgId,
    orderId,
    input.orderDate,
    foundCustomer.customer_id,
  ]);

  for (const line of resolved) {
    // The price copied here is the price just read from the catalog, in this
    // same transaction.
    await client.query(INSERT_ORDER_ITEM, [
      orgId,
      orderId,
      line.productId,
      line.quantity,
      line.unitPrice,
    ]);
  }

  const lines = resolved.map((line) => ({
    product: line.name,
    quantity: line.quantity,
    unitPrice: line.unitPrice,
    lineTotal:
      Math.round(line.quantity * line.unitPrice * 100) / 100,
  }));
  const total =
    Math.round(
      lines.reduce((sum, line) => sum + line.lineTotal, 0) * 100,
    ) / 100;

  const created: CreatedOrder = {
    orderId,
    orderDate: input.orderDate,
    customer: foundCustomer.name,
    lines,
    total,
  };

  if (options.envelope) {
    // Transactional outbox: these rows live in the same transaction as the
    // order and its lines. A rolled-back order leaves no event row.
    await insertOrderCreatedEvent(client, orgId, options.envelope, {
      orderId,
      customerName: foundCustomer.name,
      orderDate: input.orderDate,
      total,
    });

    if (threshold > 0) {
      const revenueAfter =
        Math.round((revenueBefore + total) * 100) / 100;
      if (revenueBefore < threshold && revenueAfter >= threshold) {
        await insertSalesThresholdEvent(client, orgId, options.envelope, {
          month: orderMonth,
          total: revenueAfter,
          threshold,
        });
      }
    }
  }

  return created;
}
