import type { Client } from "pg";
import { decodeCursor, encodeCursor } from "../sales/orders";
import {
  REPORT_PAGE_SIZE,
  type CustomerTotal,
  type MonthlyTotal,
  type ProductTotal,
  type ReportPage,
  type ReportStatusValue,
  type ReportSummary,
} from "./schema";

/**
 * Tenant-scoped Neon reads and writes for sales reports.
 *
 * Every query runs on the client `withTenant` provides, so row-level security
 * is set for the company and every query also names org_id explicitly. Writes
 * are upserts or guarded updates keyed by (org_id, report_id), which is what
 * makes retried Workflow steps safe.
 */

const PAGE_ORDERS_SQL = `
  SELECT o.order_id,
         to_char(o.order_date, 'YYYY-MM-DD') AS order_date
    FROM orders o
   WHERE o.org_id = $1
     AND o.order_date >= make_date($2::int, 1, 1)
     AND o.order_date < make_date(($2::int) + 1, 1, 1)
     AND ($3::date IS NULL OR (o.order_date, o.order_id) > ($3::date, $4::text))
   ORDER BY o.order_date ASC, o.order_id ASC
   LIMIT $5
`;

const PAGE_MONTHLY_SQL = `
  SELECT to_char(o.order_date, 'YYYY-MM') AS month,
         count(DISTINCT o.order_id)::int AS orders,
         coalesce(
           round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8,
           0
         ) AS revenue
    FROM orders o
    LEFT JOIN order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
   WHERE o.org_id = $1
     AND o.order_id = ANY($2::text[])
   GROUP BY 1
   ORDER BY 1
`;

const PAGE_PRODUCTS_SQL = `
  SELECT p.name AS product,
         sum(oi.quantity)::int AS units,
         round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
    FROM order_items oi
    JOIN orders o
      ON o.org_id = oi.org_id AND o.order_id = oi.order_id
    JOIN products p
      ON p.org_id = oi.org_id AND p.product_id = oi.product_id
   WHERE o.org_id = $1
     AND o.order_id = ANY($2::text[])
   GROUP BY p.product_id, p.name
   ORDER BY revenue DESC, product ASC
`;

const PAGE_CUSTOMERS_SQL = `
  SELECT c.name AS customer,
         count(DISTINCT o.order_id)::int AS orders,
         coalesce(
           round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8,
           0
         ) AS revenue
    FROM orders o
    JOIN customers c
      ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN order_items oi
      ON oi.org_id = o.org_id AND oi.order_id = o.order_id
   WHERE o.org_id = $1
     AND o.order_id = ANY($2::text[])
   GROUP BY c.customer_id, c.name
   ORDER BY revenue DESC, customer ASC
`;

type OrderKeyRow = { order_id: string; order_date: string };

/**
 * Read one page of a year's orders and return only compact partial totals.
 *
 * Pagination is keyset-based on (order_date, order_id), the indexed order in
 * which the rows are read. The cursor is bound to the company, and because the
 * query is a pure read, a retried step with the same cursor sees the same page
 * (or a later consistent view) without duplicating any stored result.
 */
export async function readOrderPage(
  client: Client,
  orgId: string,
  year: number,
  cursor: string | null,
  pageNumber: number,
  limit: number = REPORT_PAGE_SIZE,
): Promise<ReportPage> {
  const position = cursor ? decodeCursor(cursor, orgId) : null;
  if (cursor && !position) {
    throw new Error("invalid report cursor");
  }

  const pageRows = await client.query<OrderKeyRow>(PAGE_ORDERS_SQL, [
    orgId,
    year,
    position?.orderDate ?? null,
    position?.orderId ?? null,
    limit + 1,
  ]);

  const hasMore = pageRows.rows.length > limit;
  const included = hasMore
    ? pageRows.rows.slice(0, limit)
    : pageRows.rows;
  const last = included.at(-1);

  if (included.length === 0) {
    return {
      pageNumber,
      orderCount: 0,
      nextCursor: null,
      monthly: [],
      products: [],
      customers: [],
    };
  }

  const orderIds = included.map((row) => row.order_id);

  const monthly = await client.query<MonthlyTotal>(
    PAGE_MONTHLY_SQL,
    [orgId, orderIds],
  );
  const products = await client.query<ProductTotal>(
    PAGE_PRODUCTS_SQL,
    [orgId, orderIds],
  );
  const customers = await client.query<CustomerTotal>(
    PAGE_CUSTOMERS_SQL,
    [orgId, orderIds],
  );

  return {
    pageNumber,
    orderCount: included.length,
    nextCursor:
      hasMore && last
        ? encodeCursor(orgId, {
            orderDate: last.order_date,
            orderId: last.order_id,
          })
        : null,
    monthly: monthly.rows,
    products: products.rows,
    customers: customers.rows,
  };
}

/**
 * Make sure the report row exists and is owned by the starter, and mark it
 * running. A retry updates the same row (no duplicate can be created because
 * (org_id, report_id) is the primary key).
 */
export async function ensureReportRecord(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    userId: string;
    year: number;
  },
): Promise<boolean> {
  const result = await client.query<{ report_id: string }>(
    `INSERT INTO reports
       (org_id, report_id, created_by_user_id, report_year, status, current_step)
     VALUES ($1, $2, $3, $4, 'running', 'reading orders')
     ON CONFLICT (org_id, report_id) DO UPDATE
       SET report_year = EXCLUDED.report_year,
           status = CASE
             WHEN reports.status IN ('queued', 'running', 'awaiting_approval')
               THEN 'running'
             ELSE reports.status
           END,
           current_step = CASE
             WHEN reports.status IN ('queued', 'running', 'awaiting_approval')
               THEN 'reading orders'
             ELSE reports.current_step
           END,
           updated_at = now()
     WHERE reports.created_by_user_id = EXCLUDED.created_by_user_id
     RETURNING report_id`,
    [orgId, input.reportId, input.userId, input.year],
  );

  return (result.rowCount ?? 0) > 0;
}

/**
 * Record page progress idempotently. GREATEST means a retried page step with
 * the same page number cannot move progress backwards.
 */
export async function markReportProgress(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    userId: string;
    step: string;
    pagesRead: number;
    ordersRead: number;
  },
): Promise<void> {
  await client.query(
    `UPDATE reports
        SET status = CASE
              WHEN status IN ('published', 'refused', 'expired', 'failed')
                THEN status
              ELSE 'running'
            END,
            current_step = $4,
            pages_read = GREATEST(pages_read, $5),
            orders_read = GREATEST(orders_read, $6),
            updated_at = now()
      WHERE org_id = $1
        AND report_id = $2
        AND created_by_user_id = $3`,
    [
      orgId,
      input.reportId,
      input.userId,
      input.step,
      input.pagesRead,
      input.ordersRead,
    ],
  );
}

/**
 * Record that the starter lost the right to run the report. Repeating the
 * update writes the same terminal status and reason.
 */
export async function recordReportRefusal(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    userId: string;
    year: number;
    reason: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO reports
       (org_id, report_id, created_by_user_id, report_year, status, current_step, refusal_reason)
     VALUES ($1, $2, $3, $4, 'refused', 'refused', $5)
     ON CONFLICT (org_id, report_id) DO UPDATE
       SET status = 'refused',
           current_step = 'refused',
           refusal_reason = EXCLUDED.refusal_reason,
           updated_at = now()
     WHERE reports.created_by_user_id = EXCLUDED.created_by_user_id
       AND reports.status <> 'published'`,
    [orgId, input.reportId, input.userId, input.year, input.reason],
  );
}

/**
 * Save the finished report with an upsert keyed by (org_id, report_id).
 *
 * A retried save step updates the same row with the same summary instead of
 * creating a second report. Terminal rows are not overwritten, so a restart
 * cannot republish or erase a refusal.
 */
export async function saveReport(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    userId: string;
    year: number;
    pagesRead: number;
    ordersRead: number;
    summary: ReportSummary;
  },
): Promise<boolean> {
  const result = await client.query<{ report_id: string }>(
    `INSERT INTO reports
       (org_id, report_id, created_by_user_id, report_year, status, current_step,
        pages_read, orders_read, summary)
     VALUES ($1, $2, $3, $4, 'awaiting_approval', 'awaiting approval', $5, $6, $7::jsonb)
     ON CONFLICT (org_id, report_id) DO UPDATE
       SET report_year = EXCLUDED.report_year,
           status = EXCLUDED.status,
           current_step = EXCLUDED.current_step,
           pages_read = EXCLUDED.pages_read,
           orders_read = EXCLUDED.orders_read,
           summary = EXCLUDED.summary,
           updated_at = now()
     WHERE reports.created_by_user_id = EXCLUDED.created_by_user_id
       AND reports.status NOT IN ('published', 'refused', 'expired', 'failed')
     RETURNING report_id`,
    [
      orgId,
      input.reportId,
      input.userId,
      input.year,
      input.pagesRead,
      input.ordersRead,
      JSON.stringify(input.summary),
    ],
  );

  return (result.rowCount ?? 0) > 0;
}

/** Record a queued run immediately, before its Workflow instance is created. */
export async function createQueuedReport(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    userId: string;
    year: number;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO reports
       (org_id, report_id, created_by_user_id, report_year, status, current_step)
     VALUES ($1, $2, $3, $4, 'queued', 'queued')`,
    [orgId, input.reportId, input.userId, input.year],
  );
}

/**
 * Mark a queued run failed when its Workflow instance could not be created.
 * Only a still-queued row changes, so a late retry cannot overwrite progress.
 */
export async function failReportStart(
  client: Client,
  orgId: string,
  reportId: string,
  reason: string,
): Promise<void> {
  await client.query(
    `UPDATE reports
        SET status = 'failed',
            current_step = 'failed',
            failure_reason = $3,
            updated_at = now()
      WHERE org_id = $1
        AND report_id = $2
        AND status = 'queued'`,
    [orgId, reportId, reason],
  );
}

export type ReportStatusRecord = {
  reportId: string;
  year: number;
  status: ReportStatusValue;
  currentStep: string;
  summary: unknown;
  refusalReason: string | null;
  failureReason: string | null;
};

export type ReportApprovalState = {
  status: ReportStatusValue;
  currentStep: string;
  refusalReason: string | null;
  failureReason: string | null;
};

/**
 * Read a report row for an admin's approval check. The company boundary is
 * enforced by RLS, and any admin of the company may approve a report started
 * inside that company.
 */
export async function readReportForApproval(
  client: Client,
  orgId: string,
  reportId: string,
): Promise<ReportApprovalState | null> {
  const result = await client.query<{
    status: string;
    current_step: string;
    refusal_reason: string | null;
    failure_reason: string | null;
  }>(
    `SELECT status, current_step, refusal_reason, failure_reason
       FROM reports
      WHERE org_id = $1
        AND report_id = $2
      LIMIT 1`,
    [orgId, reportId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    status: row.status as ReportStatusValue,
    currentStep: row.current_step,
    refusalReason: row.refusal_reason,
    failureReason: row.failure_reason,
  };
}

/**
 * Mark a waiting report published. A retried publish step for the same
 * approver updates the same row idempotently; a terminal refusal or another
 * approver cannot overwrite it.
 */
export async function publishReport(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    starterUserId: string;
    approverUserId: string;
  },
): Promise<boolean> {
  const result = await client.query<{ report_id: string }>(
    `UPDATE reports
        SET status = 'published',
            current_step = 'published',
            approved_by_user_id = $4,
            approved_at = COALESCE(approved_at, now()),
            published_at = COALESCE(published_at, now()),
            updated_at = now()
      WHERE org_id = $1
        AND report_id = $2
        AND created_by_user_id = $3
        AND (
          status = 'awaiting_approval'
          OR (status = 'published' AND approved_by_user_id = $4)
        )
      RETURNING report_id`,
    [orgId, input.reportId, input.starterUserId, input.approverUserId],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Mark a waiting report expired when no approval arrives in time. Repeating
 * the update leaves the same terminal row and reason.
 */
export async function expireReport(
  client: Client,
  orgId: string,
  input: {
    reportId: string;
    userId: string;
    reason: string;
  },
): Promise<boolean> {
  const result = await client.query<{ report_id: string }>(
    `UPDATE reports
        SET status = 'expired',
            current_step = 'expired',
            failure_reason = $4,
            updated_at = now()
      WHERE org_id = $1
        AND report_id = $2
        AND created_by_user_id = $3
        AND status IN ('awaiting_approval', 'expired')
      RETURNING report_id`,
    [orgId, input.reportId, input.userId, input.reason],
  );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Read one report row for the signed-in user in their company only.
 *
 * RLS enforces the company and the explicit created_by_user_id filter keeps
 * another member of the same company from seeing someone else's run.
 */
export async function readReportStatusRecord(
  client: Client,
  orgId: string,
  userId: string,
  reportId: string,
): Promise<ReportStatusRecord | null> {
  const result = await client.query<{
    report_id: string;
    report_year: number;
    status: string;
    current_step: string;
    summary: unknown;
    refusal_reason: string | null;
    failure_reason: string | null;
  }>(
    `SELECT report_id,
            report_year,
            status,
            current_step,
            summary,
            refusal_reason,
            failure_reason
       FROM reports
      WHERE org_id = $1
        AND report_id = $2
        AND created_by_user_id = $3
      LIMIT 1`,
    [orgId, reportId, userId],
  );
  const row = result.rows[0];
  if (!row) return null;

  return {
    reportId: row.report_id,
    year: row.report_year,
    status: row.status as ReportStatusValue,
    currentStep: row.current_step,
    summary: row.summary,
    refusalReason: row.refusal_reason,
    failureReason: row.failure_reason,
  };
}
