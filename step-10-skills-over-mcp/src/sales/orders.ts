import type { Client } from "pg";

/**
 * Browse one company's orders, newest first, with filters and cursor
 * (keyset) pagination.
 *
 * Cursor, not OFFSET: OFFSET makes the database produce and throw away every
 * earlier row, and a row inserted while the user pages shifts the window, so
 * one order appears twice and another is missed. "Rows after this one" stays
 * correct and cheap on a large table, as long as the sort columns are
 * indexed (orders has (org_id, order_date)).
 */

export type OrderFilters = {
  /** First order date to include, YYYY-MM-DD. */
  from?: string;
  /** Last order date to include, YYYY-MM-DD. */
  to?: string;
  /** Part of a customer name, case-insensitive. */
  customer?: string;
  /** Part of a product name, case-insensitive. */
  product?: string;
  /** The exact order id, when the user names one. */
  orderId?: string;
  /** Rows per page, already validated by the tool. */
  limit: number;
  /** The previous page's nextCursor. */
  cursor?: string;
};

export type OrderRow = {
  orderId: string;
  orderDate: string;
  customer: string;
  /** Number of order lines in the order. */
  lines: number;
  /** Sum of quantity * unit_price for the order. */
  total: number;
};

export type OrderPage = {
  orders: OrderRow[];
  returned: number;
  /** Pass back as `cursor` for the next page; null on the last page. */
  nextCursor: string | null;
};

/**
 * The position of the last row shown: its sort key, bound to the company.
 *
 * The cursor travels through the model and the chat, so it is not a secret:
 * anyone can decode it and read the order date and id. What it must not do is
 * carry authority. Including the company and checking it in decodeCursor means
 * a cursor that leaked from one company cannot choose another company's page
 * position, even though the SQL also filters by org_id.
 */
type Cursor = { orgId: string; orderDate: string; orderId: string };

export function encodeCursor(
  orgId: string,
  cursor: { orderDate: string; orderId: string },
): string {
  return Buffer.from(
    JSON.stringify({
      orgId,
      orderDate: cursor.orderDate,
      orderId: cursor.orderId,
    }),
  ).toString("base64url");
}

/** Decode a cursor for this company, or null when it was not one of ours. */
export function decodeCursor(value: string, orgId: string): Cursor | null {
  try {
    const parsed: unknown = JSON.parse(
      Buffer.from(value, "base64url").toString("utf8"),
    );
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "orgId" in parsed &&
      "orderDate" in parsed &&
      "orderId" in parsed &&
      typeof parsed.orgId === "string" &&
      typeof parsed.orderDate === "string" &&
      typeof parsed.orderId === "string" &&
      parsed.orgId === orgId
    ) {
      return {
        orgId: parsed.orgId,
        orderDate: parsed.orderDate,
        orderId: parsed.orderId,
      };
    }
    return null;
  } catch {
    return null;
  }
}

// Every filter is optional: `$n IS NULL OR ...` turns it off when the tool
// was called without it. The date is formatted to text in the result so the
// driver does not turn it into a JS Date, and the cursor compares the same
// (order_date, order_id) pair the ORDER BY uses.
export const LIST_ORDERS = `
  SELECT o.order_id,
         to_char(o.order_date, 'YYYY-MM-DD') AS order_date,
         c.name AS customer_name,
         count(*)::int AS lines,
         round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS total
    FROM orders o
    JOIN customers c
      ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
   WHERE o.org_id = $1
     AND ($2::date IS NULL OR o.order_date >= $2)
     AND ($3::date IS NULL OR o.order_date <= $3)
     AND ($4::text IS NULL OR c.name ILIKE '%' || $4 || '%')
     AND ($5::text IS NULL OR EXISTS (
           SELECT 1
             FROM order_items filter_item
             JOIN products p
               ON p.org_id = filter_item.org_id
              AND p.product_id = filter_item.product_id
            WHERE filter_item.org_id = o.org_id
              AND filter_item.order_id = o.order_id
              AND p.name ILIKE '%' || $5 || '%'))
     AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
     AND ($8::text IS NULL OR o.order_id = $8)
   GROUP BY o.order_date, o.order_id, c.name
   ORDER BY o.order_date DESC, o.order_id DESC
   LIMIT $9
`;

type OrderQueryRow = {
  order_id: string;
  order_date: string;
  customer_name: string;
  lines: number;
  total: number;
};

export async function listOrders(
  client: Client,
  orgId: string,
  filters: OrderFilters,
): Promise<OrderPage> {
  const position = filters.cursor
    ? decodeCursor(filters.cursor, orgId)
    : null;
  if (filters.cursor && !position) {
    throw new Error(
      "invalid cursor: pass back the nextCursor from the previous page, or leave it out",
    );
  }

  // One extra row tells us whether another page exists, without a COUNT.
  const { rows } = await client.query<OrderQueryRow>(LIST_ORDERS, [
    orgId,
    filters.from ?? null,
    filters.to ?? null,
    filters.customer ?? null,
    filters.product ?? null,
    position?.orderDate ?? null,
    position?.orderId ?? null,
    filters.orderId ?? null,
    filters.limit + 1,
  ]);

  const hasMore = rows.length > filters.limit;
  const page = hasMore ? rows.slice(0, filters.limit) : rows;
  const last = page.at(-1);

  return {
    orders: page.map((row) => ({
      orderId: row.order_id,
      orderDate: row.order_date,
      customer: row.customer_name,
      lines: row.lines,
      total: row.total,
    })),
    returned: page.length,
    nextCursor:
      hasMore && last
        ? encodeCursor(orgId, {
            orderDate: last.order_date,
            orderId: last.order_id,
          })
        : null,
  };
}

/**
 * The sentence the model reads.
 *
 * The cursor is repeated in the text on purpose. Some hosts show the model
 * only `content` and not `structuredContent`; a cursor that lives only in
 * structured content is then unreachable, and paging stops after one page.
 * Keep the two in step: this sentence is what makes paging work anywhere.
 */
export function ordersPageText(page: OrderPage): string {
  if (page.orders.length === 0) {
    return "No orders match these filters.";
  }
  const head = `${page.returned} order(s) shown, newest first.`;
  if (page.nextCursor === null) {
    return `${head} That is the last page.`;
  }
  return `${head} More available: call list_orders again with cursor "${page.nextCursor}".`;
}


