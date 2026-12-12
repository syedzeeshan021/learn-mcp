import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDatabase } from "../src/db";
import { QUESTION_IDS } from "../src/sales/questions";
import { callTool, createUser, mintToken, type TestUser } from "./helpers";

/**
 * The data matrix (book lesson 19.12).
 *
 * Two fresh companies each get one row in every business table. Then company A
 * acts as A, through the tables and through every tool, and must find nothing
 * of company B's - while still finding its own rows, which is what catches a
 * query that never sets a company.
 *
 * It runs against the dev branch and is skipped without one.
 */

declare const __HAS_DEV_BRANCH__: boolean;

const TABLES = [
  "staging.flat_sales",
  "staging.flat_sales_1nf",
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
] as const;

type Company = {
  user: TestUser;
  token: string;
  customerId: string;
  categoryId: string;
  productId: string;
  orderId: string;
  customerName: string;
  productName: string;
  email: string;
};

describe.skipIf(!__HAS_DEV_BRANCH__)("data matrix", () => {
  const suffix = crypto.randomUUID().slice(0, 8);
  let a: Company;
  let b: Company;

  async function setUp(label: string): Promise<Company> {
    const user = await createUser(`Matrix ${label} ${suffix}`);
    const token = await mintToken(user);

    const ids = await forTenant(
      env,
      user.orgId,
      async (client) => {
        const customerId = crypto.randomUUID();
        const categoryId = crypto.randomUUID();
        const productId = crypto.randomUUID();
        const orderId = `MATRIX-${label}-${suffix}`;
        const customerName = `Matrix ${label} Customer ${suffix}`;
        const productName = `Matrix ${label} Product ${suffix}`;
        const email = `matrix-${label.toLowerCase()}-${suffix}@example.com`;

        await client.query(
          "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
          [user.orgId, customerId, customerName, email, "Karachi"],
        );
        await client.query(
          "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
          [user.orgId, categoryId, `Matrix ${label} Category ${suffix}`],
        );
        await client.query(
          "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
          [user.orgId, productId, productName, categoryId, 10],
        );
        await client.query(
          "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
          [user.orgId, orderId, "2026-02-01", customerId],
        );
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
          [user.orgId, orderId, productId, 2, 10],
        );
        await client.query(
          `INSERT INTO staging.flat_sales
             (org_id, order_id, order_date, customer_name, customer_email,
              customer_city, product_name, category, unit_price, quantity)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            user.orgId, orderId, "2026-02-01", customerName, email,
            "Karachi", productName, "Matrix", 10, 2,
          ],
        );
        await client.query(
          `INSERT INTO staging.flat_sales_1nf
             (org_id, order_id, order_date, customer_name, customer_email,
              customer_city, product_name, category, unit_price, quantity)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            user.orgId, orderId, "2026-02-01", customerName, email,
            "Karachi", productName, "Matrix", 10, 2,
          ],
        );

        return {
          customerId, categoryId, productId, orderId,
          customerName, productName, email,
        };
      },
      { readOnly: false },
    );

    return { user, token, ...ids };
  }

  beforeAll(async () => {
    a = await setUp("A");
    b = await setUp("B");
  }, 60_000);

  afterAll(async () => {
    for (const company of [a, b]) {
      if (!company) continue;
      await forTenant(
        env,
        company.user.orgId,
        async (client) => {
          const orgId = company.user.orgId;
          await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM staging.flat_sales_1nf WHERE org_id = $1", [orgId]);
        },
        { readOnly: false },
      );
    }
  }, 60_000);

  it("hides the other company's rows in every table", async () => {
    for (const table of TABLES) {
      const leaked = await forTenant(env, a.user.orgId, async (client) => {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`,
          [b.user.orgId],
        );
        return rows[0].n;
      });
      expect(leaked, `${table} leaked rows`).toBe(0);
    }
  }, 60_000);

  it("shows nothing at all when no company is set", async () => {
    const counts = await withDatabase(env, async (client) => {
      const result: number[] = [];
      for (const table of TABLES) {
        const { rows } = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM ${table}`,
        );
        result.push(rows[0].n);
      }
      return result;
    });
    expect(counts.every((n) => n === 0)).toBe(true);
  }, 60_000);

  it("refuses to write another company's rows in every table", async () => {
    const attempts: Array<[string, string, unknown[]]> = [
      [
        "customers",
        "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
        [b.user.orgId, crypto.randomUUID(), "attack", `attack-${suffix}@example.com`, "Karachi"],
      ],
      [
        "categories",
        "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
        [b.user.orgId, crypto.randomUUID(), `attack-${suffix}`],
      ],
      [
        "products",
        "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
        [b.user.orgId, crypto.randomUUID(), `attack-${suffix}`, b.categoryId, 1],
      ],
      [
        "orders",
        "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
        [b.user.orgId, `ATTACK-${suffix}`, "2026-02-01", b.customerId],
      ],
      [
        "order_items",
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
        [b.user.orgId, b.orderId, b.productId, 1, 1],
      ],
      [
        "staging.flat_sales",
        `INSERT INTO staging.flat_sales
           (org_id, order_id, order_date, customer_name, customer_email,
            customer_city, product_name, category, unit_price, quantity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [b.user.orgId, `ATTACK-${suffix}`, "2026-02-01", "attack", `attack-${suffix}@example.com`, "Karachi", "attack", "Matrix", 1, 1],
      ],
      [
        "staging.flat_sales_1nf",
        `INSERT INTO staging.flat_sales_1nf
           (org_id, order_id, order_date, customer_name, customer_email,
            customer_city, product_name, category, unit_price, quantity)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [b.user.orgId, `ATTACK-${suffix}`, "2026-02-01", "attack", `attack-${suffix}@example.com`, "Karachi", "attack", "Matrix", 1, 1],
      ],
    ];

    for (const [table, sql, params] of attempts) {
      await expect(
        forTenant(env, a.user.orgId, (client) => client.query(sql, params), {
          readOnly: false,
        }),
        `${table} accepted a write for another company`,
      ).rejects.toThrow();
    }
  }, 60_000);

  it("never shows another company's data through a tool", async () => {
    // Positive control: A finds its own order. If a handler reads without a
    // company, RLS returns nothing and this line fails.
    const own = await callTool(a.token, "list_orders", {
      customer: a.customerName,
    });
    const ownOrders = own.body.result.structuredContent?.orders as unknown[];
    expect(ownOrders.length).toBeGreaterThan(0);

    // Negative: B's customer name finds nothing.
    const other = await callTool(a.token, "list_orders", {
      customer: b.customerName,
    });
    expect(other.body.result.structuredContent?.orders).toEqual([]);

    // create_order cannot reach B's customer, and says the same thing as for
    // an email that exists nowhere: the error never reveals which it was.
    const createForB = await callTool(a.token, "create_order", {
      customer_email: b.email,
      items: [{ product_name: a.productName, quantity: 1 }],
    });
    expect(createForB.body.result.isError).toBe(true);

    const createForNobody = await callTool(a.token, "create_order", {
      customer_email: `nobody-${suffix}@example.com`,
      items: [{ product_name: a.productName, quantity: 1 }],
    });
    expect(createForNobody.body.result.isError).toBe(true);
    expect(createForB.body.result.content?.[0]?.text).toBe(
      createForNobody.body.result.content?.[0]?.text,
    );

    // Every fixed question, and the summary, stay inside A.
    for (const question of QUESTION_IDS) {
      const answer = await callTool(a.token, "answer_business_question", {
        question,
      });
      const text = JSON.stringify(answer.body);
      expect(text, question).not.toContain(b.customerName);
      expect(text, question).not.toContain(b.productName);
      expect(text, question).not.toContain(b.orderId);
    }

    const summary = await callTool(a.token, "get_sales_summary", {
      groupBy: "product",
    });
    expect(JSON.stringify(summary.body)).not.toContain(b.productName);
  }, 120_000);
});
