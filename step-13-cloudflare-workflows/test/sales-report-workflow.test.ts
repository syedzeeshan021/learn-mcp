import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  REPORT_APPROVAL_EVENT,
  REPORT_PAGE_SIZE,
  reportParamsSchema,
  reportSummarySchema,
  type ReportPage,
} from "../src/reports/schema";
import {
  ensureReportRecord,
  markReportProgress,
  readOrderPage,
  recordReportRefusal,
  saveReport,
} from "../src/reports/store";
import { computeReportSummary } from "../src/reports/summary";
import { tenantEnvelope, type Tenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import { createUser } from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

function page(overrides: Partial<ReportPage> = {}): ReportPage {
  return {
    pageNumber: 1,
    orderCount: 0,
    nextCursor: null,
    monthly: [],
    products: [],
    customers: [],
    ...overrides,
  };
}

describe("report parameter schema", () => {
  it("accepts a valid start payload and rejects extra or invalid fields", () => {
    const valid = {
      reportId: "00000000-0000-4000-8000-000000000001",
      year: 2026,
      envelope: {
        orgId: "org-1",
        userId: "user-1",
        requestId: "request-1",
      },
    };
    expect(reportParamsSchema.parse(valid)).toEqual(valid);
    expect(
      reportParamsSchema.safeParse({ ...valid, company: "other" }).success,
    ).toBe(false);
    expect(
      reportParamsSchema.safeParse({ ...valid, year: 1999 }).success,
    ).toBe(false);
  });
});

describe("compute report totals", () => {
  it("merges page partials by month, product and customer with exact cents", () => {
    const summary = computeReportSummary(2026, [
      page({
        pageNumber: 1,
        orderCount: 2,
        monthly: [{ month: "2026-01", orders: 2, revenue: 100.1 }],
        products: [
          { product: "Chair", units: 1, revenue: 100.1 },
          { product: "Lamp", units: 2, revenue: 0.2 },
        ],
        customers: [{ customer: "Ayesha", orders: 2, revenue: 100.3 }],
      }),
      page({
        pageNumber: 2,
        orderCount: 1,
        monthly: [
          { month: "2026-02", orders: 1, revenue: 50.2 },
          { month: "2026-01", orders: 1, revenue: 0.1 },
        ],
        products: [
          { product: "Chair", units: 1, revenue: 0.1 },
          { product: "Desk", units: 1, revenue: 50.1 },
        ],
        customers: [
          { customer: "Ayesha", orders: 1, revenue: 0.1 },
          { customer: "Bilal", orders: 1, revenue: 50.1 },
        ],
      }),
    ]);

    expect(reportSummarySchema.parse(summary)).toEqual(summary);
    expect(summary.orderCount).toBe(3);
    expect(summary.totalRevenue).toBe(150.4);
    expect(summary.averageOrderValue).toBe(50.13);
    expect(summary.monthly).toEqual([
      { month: "2026-01", orders: 3, revenue: 100.2 },
      { month: "2026-02", orders: 1, revenue: 50.2 },
    ]);
    expect(summary.products[0]).toEqual({
      product: "Chair",
      units: 2,
      revenue: 100.2,
    });
    expect(summary.customers[0]).toEqual({
      customer: "Ayesha",
      orders: 3,
      revenue: 100.4,
    });
  });

  it("returns an empty aggregate for a year with no orders", () => {
    expect(computeReportSummary(2020, [])).toEqual({
      year: 2020,
      orderCount: 0,
      totalRevenue: 0,
      averageOrderValue: 0,
      monthly: [],
      products: [],
      customers: [],
    });
  });
});

describe.skipIf(!__HAS_DEV_BRANCH__)("sales report store", () => {
  it("pages a year, merges totals, and upserts the report idempotently", async () => {
    const user = await createUser("Report Workflow Tester");
    const orgId = user.orgId;
    const tenant: Tenant = {
      userId: user.id,
      orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    const reportId = crypto.randomUUID();
    const year = 2026;
    const suffix = crypto.randomUUID().slice(0, 8);
    const customerName = `Report Customer ${suffix}`;
    const productName = `Report Product ${suffix}`;

    await withTenant(
      env,
      tenant,
      async (client) => {
        const customerId = crypto.randomUUID();
        const categoryId = crypto.randomUUID();
        const productId = crypto.randomUUID();
        await client.query(
          "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
          [
            orgId,
            customerId,
            customerName,
            `report-${suffix}@example.com`,
            "Test City",
          ],
        );
        await client.query(
          "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
          [orgId, categoryId, `Report Category ${suffix}`],
        );
        await client.query(
          "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
          [orgId, productId, productName, categoryId, 10],
        );
        await client.query(
          `INSERT INTO orders (org_id, order_id, order_date, customer_id)
           SELECT $1, $2 || lpad(g::text, 4, '0'), date '2026-01-01', $3
             FROM generate_series(1, 105) AS g`,
          [orgId, `RPT-${suffix}-`, customerId],
        );
        await client.query(
          `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
           SELECT org_id, order_id, $2, 1, 10
             FROM orders
            WHERE org_id = $1 AND order_id LIKE $3`,
          [orgId, productId, `RPT-${suffix}-%`],
        );
      },
      { readOnly: false },
    );

    try {
      const { pages, summary } = await withTenant(env, tenant, async (client) => {
        await ensureReportRecord(client, orgId, {
          reportId,
          userId: user.id,
          year,
        });

        const first = await readOrderPage(client, orgId, year, null, 1);
        expect(first.orderCount).toBe(REPORT_PAGE_SIZE);
        expect(first.nextCursor).toBeTruthy();
        await markReportProgress(client, orgId, {
          reportId,
          userId: user.id,
          step: "reading orders (page 1)",
          pagesRead: 1,
          ordersRead: first.orderCount,
        });

        const second = await readOrderPage(
          client,
          orgId,
          year,
          first.nextCursor,
          2,
        );
        expect(second.orderCount).toBe(5);
        expect(second.nextCursor).toBeNull();
        await markReportProgress(client, orgId, {
          reportId,
          userId: user.id,
          step: "reading orders (page 2)",
          pagesRead: 2,
          ordersRead: first.orderCount + second.orderCount,
        });

        const merged = computeReportSummary(year, [first, second]);
        expect(merged.orderCount).toBe(105);
        expect(merged.totalRevenue).toBe(1050);
        expect(merged.averageOrderValue).toBe(10);
        expect(merged.monthly).toEqual([
          { month: "2026-01", orders: 105, revenue: 1050 },
        ]);
        expect(merged.products).toEqual([
          { product: productName, units: 105, revenue: 1050 },
        ]);
        expect(merged.customers).toEqual([
          { customer: customerName, orders: 105, revenue: 1050 },
        ]);

        // Saving twice with the same run ID must update the same row.
        expect(
          await saveReport(client, orgId, {
            reportId,
            userId: user.id,
            year,
            pagesRead: 2,
            ordersRead: merged.orderCount,
            summary: merged,
          }),
        ).toBe(true);
        expect(
          await saveReport(client, orgId, {
            reportId,
            userId: user.id,
            year,
            pagesRead: 2,
            ordersRead: merged.orderCount,
            summary: merged,
          }),
        ).toBe(true);

        const rows = await client.query<{
          status: string;
          current_step: string;
          pages_read: number;
          orders_read: number;
          summary: unknown;
        }>(
          `SELECT status, current_step, pages_read, orders_read, summary
             FROM reports
            WHERE org_id = $1 AND report_id = $2`,
          [orgId, reportId],
        );
        expect(rows.rows).toHaveLength(1);
        expect(rows.rows[0]).toMatchObject({
          status: "awaiting_approval",
          current_step: "awaiting approval",
          pages_read: 2,
          orders_read: 105,
        });
        expect(rows.rows[0].summary).toEqual(merged);

        // A later refusal must not overwrite a row that was already published
        // or refused; a fresh run records the refusal exactly once.
        const refusedId = crypto.randomUUID();
        await recordReportRefusal(client, orgId, {
          reportId: refusedId,
          userId: user.id,
          year,
          reason: "You are no longer a member of this company.",
        });
        await recordReportRefusal(client, orgId, {
          reportId: refusedId,
          userId: user.id,
          year,
          reason: "You are no longer a member of this company.",
        });
        const refused = await client.query<{ status: string; refusal_reason: string }>(
          `SELECT status, refusal_reason FROM reports
            WHERE org_id = $1 AND report_id = $2`,
          [orgId, refusedId],
        );
        expect(refused.rows).toEqual([
          {
            status: "refused",
            refusal_reason: "You are no longer a member of this company.",
          },
        ]);

        return { pages: [first, second], summary: merged };
      }, { readOnly: false });

      expect(pages).toHaveLength(2);
      expect(summary.orderCount).toBe(105);

      // A different company cannot see this company's reports through RLS.
      const other = await createUser("Report Workflow Other");
      const otherTenant: Tenant = {
        userId: other.id,
        orgId: other.orgId,
        role: "admin",
        tier: "shared",
        databaseBinding: null,
      };
      const leaked = await withTenant(env, otherTenant, (client) =>
        client.query("SELECT report_id FROM reports WHERE report_id = $1", [
          reportId,
        ]),
      );
      expect(leaked.rows).toEqual([]);
    } finally {
      await withTenant(
        env,
        tenant,
        async (client) => {
          await client.query("DELETE FROM reports WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
        },
        { readOnly: false },
      );
    }
  }, 60_000);

  it("runs the exported Workflow through the binding and saves a report", async () => {
    const user = await createUser("Report Workflow Runner");
    const orgId = user.orgId;
    const tenant: Tenant = {
      userId: user.id,
      orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    const suffix = crypto.randomUUID().slice(0, 8);
    const productName = `Workflow Product ${suffix}`;
    const customerName = `Workflow Customer ${suffix}`;
    const reportId = crypto.randomUUID();

    await withTenant(
      env,
      tenant,
      async (client) => {
        const customerId = crypto.randomUUID();
        const categoryId = crypto.randomUUID();
        const productId = crypto.randomUUID();
        const orderId = `WFR-${suffix}`;
        await client.query(
          "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
          [
            orgId,
            customerId,
            customerName,
            `workflow-${suffix}@example.com`,
            "Test City",
          ],
        );
        await client.query(
          "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
          [orgId, categoryId, `Workflow Category ${suffix}`],
        );
        await client.query(
          "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
          [orgId, productId, productName, categoryId, 25],
        );
        await client.query(
          "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
          [orgId, orderId, "2026-03-04", customerId],
        );
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
          [orgId, orderId, productId, 2, 25],
        );
      },
      { readOnly: false },
    );

    try {
      const instance = await env.REPORT_WORKFLOW.create({
        id: reportId,
        params: {
          reportId,
          year: 2026,
          envelope: tenantEnvelope(tenant, crypto.randomUUID()),
        },
      });

      let waitingRow:
        | {
            status: string;
            pages_read: number;
            orders_read: number;
            summary: {
              totalRevenue: number;
              products: Array<{ product: string; units: number }>;
            };
          }
        | null = null;
      for (let attempt = 0; attempt < 100; attempt++) {
        const result = await withTenant(env, tenant, (client) =>
          client.query<{
            status: string;
            pages_read: number;
            orders_read: number;
            summary: {
              totalRevenue: number;
              products: Array<{ product: string; units: number }>;
            };
          }>(
            `SELECT status, pages_read, orders_read, summary
               FROM reports
              WHERE org_id = $1 AND report_id = $2`,
            [orgId, reportId],
          ),
        );
        const row = result.rows[0];
        if (row?.status === "awaiting_approval") {
          waitingRow = row;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(waitingRow).not.toBeNull();
      expect(waitingRow?.status).toBe("awaiting_approval");
      expect(waitingRow?.pages_read).toBe(1);
      expect(waitingRow?.orders_read).toBe(1);
      expect(waitingRow?.summary.totalRevenue).toBe(50);
      expect(waitingRow?.summary.products).toEqual([
        { product: productName, units: 2, revenue: 50 },
      ]);

      await instance.sendEvent({
        type: REPORT_APPROVAL_EVENT,
        payload: {
          reportId,
          orgId,
          approverUserId: user.id,
          requestId: crypto.randomUUID(),
        },
      });

      let status = await instance.status();
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          status.status === "complete" ||
          status.status === "errored" ||
          status.status === "terminated"
        ) {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
        status = await instance.status();
      }
      expect(status.status).toBe("complete");

      const publishedRow = await withTenant(env, tenant, (client) =>
        client.query<{
          status: string;
          current_step: string;
          approved_by_user_id: string | null;
        }>(
          `SELECT status, current_step, approved_by_user_id
             FROM reports
            WHERE org_id = $1 AND report_id = $2`,
          [orgId, reportId],
        ),
      );
      expect(publishedRow.rows[0]).toEqual({
        status: "published",
        current_step: "published",
        approved_by_user_id: user.id,
      });
    } finally {
      await withTenant(
        env,
        tenant,
        async (client) => {
          await client.query("DELETE FROM reports WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
        },
        { readOnly: false },
      );
    }
  }, 90_000);
});
