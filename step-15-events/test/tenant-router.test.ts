import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import {
  databaseBindingName,
  TenantRoutingError,
  withTenant,
} from "../src/tenant-db";
import type { Tenant } from "../src/tenant";
import {
  callTool,
  createUser,
  mintToken,
  setTenantTier,
  type McpResponse,
} from "./helpers";

/**
 * The tenant router: one place decides which database a company's queries run
 * on, and no tool knows the answer.
 *
 * The unit tests need no database. The integration test flips a company from
 * the shared tier to the enterprise tier between two calls to the same tool
 * with the same token: the tool code does not change, so if the answer changes
 * database, the router made that choice. It also checks each database
 * directly, so a router that merely returned empty results would fail.
 */

declare const __HAS_DEV_BRANCH__: boolean;
declare const __HAS_ENTERPRISE_BRANCH__: boolean;

const base: Tenant = {
  orgId: "11111111-1111-1111-1111-111111111111",
  userId: "22222222-2222-2222-2222-222222222222",
  role: "member",
  tier: "shared",
  databaseBinding: null,
};

describe("databaseBindingName", () => {
  it("sends a shared company to the shared pool", () => {
    expect(databaseBindingName(base)).toBe("HYPERDRIVE");
  });

  it("treats an explicit shared binding as the shared pool", () => {
    expect(
      databaseBindingName({ ...base, databaseBinding: "HYPERDRIVE" }),
    ).toBe("HYPERDRIVE");
  });

  it("sends an enterprise company to its named binding", () => {
    expect(
      databaseBindingName({
        ...base,
        tier: "enterprise",
        databaseBinding: "HYPERDRIVE_ENTERPRISE",
      }),
    ).toBe("HYPERDRIVE_ENTERPRISE");
  });

  it("refuses an enterprise company with no binding", () => {
    expect(() =>
      databaseBindingName({
        ...base,
        tier: "enterprise",
        databaseBinding: null,
      }),
    ).toThrow(TenantRoutingError);
  });

  it("refuses a binding name that is not in the map", () => {
    expect(() =>
      databaseBindingName({
        ...base,
        tier: "enterprise",
        databaseBinding: "HYPERDRIVE_SOMEONE_ELSE",
      }),
    ).toThrow(/unknown database binding/);
  });

  it("refuses an enterprise company pointed at the shared database", () => {
    expect(() =>
      databaseBindingName({
        ...base,
        tier: "enterprise",
        databaseBinding: "HYPERDRIVE",
      }),
    ).toThrow(/shared database/);
  });

  it("refuses a shared row that names another binding", () => {
    expect(() =>
      databaseBindingName({
        ...base,
        databaseBinding: "HYPERDRIVE_ENTERPRISE",
      }),
    ).toThrow(/shared tier/);
  });
});

describe("withTenant", () => {
  it("refuses to connect when the tenant cannot be routed", async () => {
    const unroutable: Tenant = {
      ...base,
      tier: "enterprise",
      databaseBinding: "HYPERDRIVE_UNKNOWN",
    };

    await expect(
      withTenant(env, unroutable, async () => "unreachable"),
    ).rejects.toBeInstanceOf(TenantRoutingError);
  });
});

function orderIds(response: McpResponse): string[] {
  const orders = response.body.result.structuredContent?.orders;
  if (!Array.isArray(orders)) return [];
  return orders.map((order) =>
    String((order as { orderId: unknown }).orderId),
  );
}

async function seedOrder(
  client: Client,
  input: {
    orgId: string;
    orderId: string;
    orderDate: string;
    customerName: string;
    suffix: string;
  },
): Promise<void> {
  const customerId = crypto.randomUUID();
  const categoryId = crypto.randomUUID();
  const productId = crypto.randomUUID();

  await client.query(
    "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
    [
      input.orgId,
      customerId,
      input.customerName,
      `router-${input.suffix}@example.com`,
      "Karachi",
    ],
  );
  await client.query(
    "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
    [input.orgId, categoryId, `Router Category ${input.suffix}`],
  );
  await client.query(
    "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
    [input.orgId, productId, `Router Product ${input.suffix}`, categoryId, 10],
  );
  await client.query(
    "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
    [input.orgId, input.orderId, input.orderDate, customerId],
  );
  await client.query(
    "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
    [input.orgId, input.orderId, productId, 1, 10],
  );
}

async function countOrder(
  client: Client,
  orgId: string,
  orderId: string,
): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id = $2",
    [orgId, orderId],
  );
  return rows[0].n;
}

async function deleteCompany(client: Client, orgId: string): Promise<void> {
  await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
}

describe.skipIf(!__HAS_DEV_BRANCH__)("the router in front of real databases", () => {
  it.skipIf(!__HAS_ENTERPRISE_BRANCH__)(
    "follows a company to its dedicated database when its tier changes",
    async () => {
      const suffix = crypto.randomUUID().slice(0, 8);
      const customerName = `Router Customer ${suffix}`;
      const sharedOrder = `ROUTE-SHARED-${suffix}`;
      const dedicatedOrder = `ROUTE-DEDICATED-${suffix}`;

      const user = await createUser(`Router flip ${suffix}`);
      const token = await mintToken(user);
      const orgId = user.orgId;

      const sharedTenant: Tenant = {
        userId: user.id,
        orgId,
        role: "admin",
        tier: "shared",
        databaseBinding: null,
      };
      const dedicatedTenant: Tenant = {
        ...sharedTenant,
        tier: "enterprise",
        databaseBinding: "HYPERDRIVE_ENTERPRISE",
      };

      try {
        // One order in the shared database, read through the real tool.
        await withTenant(
          env,
          sharedTenant,
          (client) =>
            seedOrder(client, {
              orgId,
              orderId: sharedOrder,
              orderDate: "2026-03-01",
              customerName,
              suffix,
            }),
          { readOnly: false },
        );

        const before = await callTool(token, "list_orders", {
          customer: customerName,
        });
        expect(before.body.result.isError).toBeFalsy();
        expect(orderIds(before)).toEqual([sharedOrder]);

        // Physically, the shared row is not in the dedicated database.
        expect(
          await withTenant(env, dedicatedTenant, (client) =>
            countOrder(client, orgId, sharedOrder),
          ),
        ).toBe(0);

        // Flip the company to the enterprise tier. The token and the tool are
        // unchanged; the next request resolves the new tier from D1.
        await setTenantTier(orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");

        // The dedicated database has an order of its own.
        await withTenant(
          env,
          dedicatedTenant,
          (client) =>
            seedOrder(client, {
              orgId,
              orderId: dedicatedOrder,
              orderDate: "2026-03-02",
              customerName,
              suffix,
            }),
          { readOnly: false },
        );

        const after = await callTool(token, "list_orders", {
          customer: customerName,
        });
        expect(after.body.result.isError).toBeFalsy();
        // Only the dedicated database's order: the tool followed the router.
        expect(orderIds(after)).toEqual([dedicatedOrder]);

        // And the dedicated row is not in the shared database.
        expect(
          await withTenant(env, sharedTenant, (client) =>
            countOrder(client, orgId, dedicatedOrder),
          ),
        ).toBe(0);

        // The dedicated order really is in the dedicated database.
        expect(
          await withTenant(env, dedicatedTenant, (client) =>
            countOrder(client, orgId, dedicatedOrder),
          ),
        ).toBe(1);
      } finally {
        await withTenant(
          env,
          sharedTenant,
          (client) => deleteCompany(client, orgId),
          { readOnly: false },
        ).catch(() => {});
        await withTenant(
          env,
          dedicatedTenant,
          (client) => deleteCompany(client, orgId),
          { readOnly: false },
        ).catch(() => {});
      }
    },
    120_000,
  );
});
