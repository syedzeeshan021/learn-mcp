import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { listOrders } from "../src/sales/orders";
import { getSalesSummary } from "../src/sales/summary";
import { addMember, callTool, createUser, mintToken } from "./helpers";

/**
 * The list and summary tools against the dev branch.
 *
 * These are integration checks: they need real rows, so they use the demo
 * company that every branch has (set
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars) and
 * are skipped without one. Every query runs through forTenant, because
 * row-level security hides rows from a connection with no company set.
 */

declare const __HAS_DEV_BRANCH__: boolean;

const DEMO_ORG = "00000000-0000-0000-0000-000000000001";

describe.skipIf(!__HAS_DEV_BRANCH__)("sales tools", () => {
  it("pages with a cursor: newest first, no repeats across pages", async () => {
    const first = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, { limit: 3 }),
    );
    expect(first.orders).toHaveLength(3);
    expect(first.nextCursor).toBeTruthy();

    const second = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, {
        limit: 3,
        cursor: first.nextCursor ?? undefined,
      }),
    );

    const firstIds = new Set(first.orders.map((order) => order.orderId));
    expect(second.orders.every((order) => !firstIds.has(order.orderId))).toBe(
      true,
    );

    const dates = [...first.orders, ...second.orders].map((o) => o.orderDate);
    expect(dates).toEqual([...dates].sort().reverse());
  });

  it("filters by one exact order id, and only that order", async () => {
    const byId = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, { orderId: "ORD-9001", limit: 10 }),
    );
    expect(byId.orders.map((order) => order.orderId)).toEqual(["ORD-9001"]);

    const missing = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, { orderId: "ORD-9999", limit: 10 }),
    );
    expect(missing.orders).toEqual([]);
  });

  it("refuses a cursor it did not make", async () => {
    await expect(
      forTenant(env, DEMO_ORG, (client) =>
        listOrders(client, DEMO_ORG, { limit: 3, cursor: "not-a-cursor" }),
      ),
    ).rejects.toThrow(/invalid cursor/);
  });

  it("filters by date range, customer and product", async () => {
    const all = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, { limit: 50 }),
    );
    // Another test file creates and deletes its own orders in this company
    // while this one runs, so take the oldest row on the page: those are seeded
    // rows that nothing deletes, and a date query for them cannot race.
    const sample = all.orders.at(-1);
    if (!sample) throw new Error("the demo company has no orders");

    // Date range: every row is inside it.
    const sameDay = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, {
        from: sample.orderDate,
        to: sample.orderDate,
        limit: 50,
      }),
    );
    expect(sameDay.orders.length).toBeGreaterThan(0);
    expect(sameDay.orders.every((o) => o.orderDate === sample.orderDate)).toBe(
      true,
    );

    // Customer: every row's customer name contains the filter.
    const byCustomer = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, { customer: sample.customer, limit: 50 }),
    );
    expect(byCustomer.orders.length).toBeGreaterThan(0);
    expect(
      byCustomer.orders.every((o) =>
        o.customer.toLowerCase().includes(sample.customer.toLowerCase()),
      ),
    ).toBe(true);

    // Product: a real product name returns only orders that contain it.
    const productName = await forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{ name: string }>(
        `SELECT p.name
           FROM order_items oi
           JOIN products p
             ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = $1
          LIMIT 1`,
        [DEMO_ORG],
      );
      return rows[0]?.name;
    });
    expect(productName).toBeTruthy();

    const byProduct = await forTenant(env, DEMO_ORG, (client) =>
      listOrders(client, DEMO_ORG, { product: productName, limit: 10 }),
    );
    expect(byProduct.orders.length).toBeGreaterThan(0);

    // Every returned order really has that product, checked in one query.
    const ordersWithoutProduct = await forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n
           FROM orders o
          WHERE o.org_id = $1
            AND o.order_id = ANY($2)
            AND NOT EXISTS (
              SELECT 1
                FROM order_items oi
                JOIN products p
                  ON p.org_id = oi.org_id AND p.product_id = oi.product_id
               WHERE oi.org_id = o.org_id AND oi.order_id = o.order_id
                 AND p.name ILIKE '%' || $3 || '%'
            )`,
        [DEMO_ORG, byProduct.orders.map((order) => order.orderId), productName],
      );
      return rows[0].n;
    });
    expect(ordersWithoutProduct).toBe(0);
  }, 60_000);

  it("summarizes by month, product and customer, and caps the rows", async () => {
    const month = await forTenant(env, DEMO_ORG, (client) =>
      getSalesSummary(client, DEMO_ORG, "month", 50),
    );
    expect(month.columns).toEqual(["month", "revenue"]);
    expect(month.rows.length).toBeGreaterThan(0);

    const product = await forTenant(env, DEMO_ORG, (client) =>
      getSalesSummary(client, DEMO_ORG, "product", 50),
    );
    expect(product.columns).toEqual(["product", "units", "revenue"]);

    const customer = await forTenant(env, DEMO_ORG, (client) =>
      getSalesSummary(client, DEMO_ORG, "customer", 50),
    );
    expect(customer.columns).toEqual(["customer", "orders", "revenue"]);

    // One group only: the cap is reported, not silently applied.
    const capped = await forTenant(env, DEMO_ORG, (client) =>
      getSalesSummary(client, DEMO_ORG, "customer", 1),
    );
    expect(capped.rows).toHaveLength(1);
    expect(capped.truncated).toBe(customer.rows.length > 1);
  }, 60_000);

  it("returns the cursor in the text content, not only structuredContent", async () => {
    // The model reads content; some hosts never show it structuredContent.
    // This calls the real MCP tool, so it proves what a client would receive.
    // The demo company lives in Neon; D1 needs the row before a membership
    // can point at it, or the insert fails its foreign key.
    const user = await createUser("cursor reader");
    await env.AUTH_DB.prepare(
      "insert or ignore into organization (id, name, slug, createdAt) values (?, ?, ?, ?)",
    )
      .bind(DEMO_ORG, "Demo company", "demo-company", new Date().toISOString())
      .run();
    await addMember(DEMO_ORG, user.id, "member");
    const token = await mintToken(user, { orgId: DEMO_ORG });

    const response = await callTool(token, "list_orders", { limit: 2 });
    expect(response.body.result.isError).toBeFalsy();

    const page = response.body.result.structuredContent as {
      nextCursor: string | null;
    };
    expect(page.nextCursor).toBeTruthy();
    const text = response.body.result.content[0]?.text ?? "";
    expect(text).toContain(`cursor "${page.nextCursor}"`);
  }, 60_000);
});

