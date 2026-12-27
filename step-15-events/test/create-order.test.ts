import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { createOrder, OrderValidationError } from "../src/sales/create-order";

/**
 * create_order against the dev branch.
 *
 * A valid order is written and read back, a bad customer or product writes
 * nothing, and everything the test creates is deleted afterwards. It uses the
 * demo company every branch has, and needs the dev branch
 * (CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars);
 * it is skipped without one.
 */

declare const __HAS_DEV_BRANCH__: boolean;

const DEMO_ORG = "00000000-0000-0000-0000-000000000001";

describe.skipIf(!__HAS_DEV_BRANCH__)("create_order", () => {
  let customerEmail: string;
  let productA: { name: string; price: number };
  let productB: { name: string; price: number };
  const created: string[] = [];

  beforeAll(async () => {
    customerEmail = await forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{ email: string }>(
        "SELECT email FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
        [DEMO_ORG],
      );
      return rows[0].email;
    });

    [productA, productB] = await forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{ name: string; price: number }>(
        `SELECT name, list_price::float8 AS price
           FROM products WHERE org_id = $1 ORDER BY name LIMIT 2`,
        [DEMO_ORG],
      );
      return rows as [{ name: string; price: number }, { name: string; price: number }];
    });
  });

  afterAll(async () => {
    for (const orderId of created) {
      await forTenant(
        env,
        DEMO_ORG,
        async (client) => {
          await client.query(
            "DELETE FROM order_items WHERE org_id = $1 AND order_id = $2",
            [DEMO_ORG, orderId],
          );
          await client.query(
            "DELETE FROM orders WHERE org_id = $1 AND order_id = $2",
            [DEMO_ORG, orderId],
          );
        },
        { readOnly: false },
      );
    }
  });

  function orderCount(): Promise<number> {
    return forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM orders WHERE org_id = $1",
        [DEMO_ORG],
      );
      return rows[0].n;
    });
  }

  function create(input: Parameters<typeof createOrder>[2]) {
    return forTenant(
      env,
      DEMO_ORG,
      (client) => createOrder(client, DEMO_ORG, input),
      { readOnly: false },
    );
  }

  it("writes the order and its lines, copying the catalog price", async () => {
    const before = await orderCount();

    const order = await create({
      customerEmail,
      orderDate: "2026-01-15",
      items: [
        { productName: productA.name, quantity: 2 },
        { productName: productB.name, quantity: 1 },
      ],
    });
    created.push(order.orderId);

    expect(order.lines).toHaveLength(2);
    expect(order.lines[0].unitPrice).toBe(productA.price);
    expect(order.lines[1].unitPrice).toBe(productB.price);
    expect(order.total).toBe(
      Math.round((2 * productA.price + productB.price) * 100) / 100,
    );

    // Read it back from the database, not just from the return value.
    expect(await orderCount()).toBe(before + 1);

    const priceByName = await forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{
        product: string;
        unit_price: number;
      }>(
        `SELECT p.name AS product, oi.unit_price::float8 AS unit_price
           FROM order_items oi
           JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          WHERE oi.org_id = $1 AND oi.order_id = $2`,
        [DEMO_ORG, order.orderId],
      );
      return new Map(rows.map((row) => [row.product, row.unit_price]));
    });

    expect(priceByName.size).toBe(2);
    expect(priceByName.get(productA.name)).toBe(productA.price);
    expect(priceByName.get(productB.name)).toBe(productB.price);
  }, 60_000);

  it("writes nothing for an unknown product", async () => {
    const before = await orderCount();

    await expect(
      create({
        customerEmail,
        orderDate: "2026-01-15",
        items: [
          { productName: productA.name, quantity: 1 },
          { productName: "No Such Product", quantity: 1 },
        ],
      }),
    ).rejects.toBeInstanceOf(OrderValidationError);

    expect(await orderCount()).toBe(before);
  }, 60_000);

  it("writes nothing for an unknown customer", async () => {
    const before = await orderCount();

    await expect(
      create({
        customerEmail: "nobody@example.com",
        orderDate: "2026-01-15",
        items: [{ productName: productA.name, quantity: 1 }],
      }),
    ).rejects.toBeInstanceOf(OrderValidationError);

    expect(await orderCount()).toBe(before);
  }, 60_000);

  it("refuses the same product twice", async () => {
    const before = await orderCount();

    await expect(
      create({
        customerEmail,
        orderDate: "2026-01-15",
        items: [
          { productName: productA.name, quantity: 1 },
          { productName: productA.name, quantity: 3 },
        ],
      }),
    ).rejects.toBeInstanceOf(OrderValidationError);

    expect(await orderCount()).toBe(before);
  }, 60_000);
});

