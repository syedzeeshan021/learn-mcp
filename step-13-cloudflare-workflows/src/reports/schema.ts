import { z } from "zod";

/**
 * Contracts for the year-end sales report Workflow.
 *
 * The company and user travel only in the tenant envelope built by the server
 * from the verified token. The Workflow validates its event payload at run
 * time with Zod, because TypeScript types are erased and Workflows does not
 * validate the shape passed to create().
 */

export const REPORT_PAGE_SIZE = 100;
export const TOP_PRODUCTS_LIMIT = 10;
export const TOP_CUSTOMERS_LIMIT = 10;
export const REPORT_APPROVAL_EVENT = "report-approval";
export const REPORT_APPROVAL_TIMEOUT = "7 days";

export const REPORT_STATUS_VALUES = [
  "queued",
  "running",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
] as const;

export type ReportStatusValue = (typeof REPORT_STATUS_VALUES)[number];

export const reportEnvelopeSchema = z.strictObject({
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
});

export const reportParamsSchema = z.strictObject({
  reportId: z.uuid(),
  year: z.number().int().min(2000).max(2100),
  envelope: reportEnvelopeSchema,
});

export type ReportEnvelope = z.infer<typeof reportEnvelopeSchema>;
export type ReportParams = z.infer<typeof reportParamsSchema>;

export type MonthlyTotal = {
  month: string;
  orders: number;
  revenue: number;
};

export type ProductTotal = {
  product: string;
  units: number;
  revenue: number;
};

export type CustomerTotal = {
  customer: string;
  orders: number;
  revenue: number;
};

export type ReportSummary = {
  year: number;
  orderCount: number;
  totalRevenue: number;
  averageOrderValue: number;
  monthly: MonthlyTotal[];
  products: ProductTotal[];
  customers: CustomerTotal[];
};

export const reportSummarySchema = z.object({
  year: z.number().int(),
  orderCount: z.number().int().nonnegative(),
  totalRevenue: z.number().nonnegative(),
  averageOrderValue: z.number().nonnegative(),
  monthly: z.array(
    z.object({
      month: z.string(),
      orders: z.number().int().nonnegative(),
      revenue: z.number().nonnegative(),
    }),
  ),
  products: z.array(
    z.object({
      product: z.string(),
      units: z.number().int().nonnegative(),
      revenue: z.number().nonnegative(),
    }),
  ),
  customers: z.array(
    z.object({
      customer: z.string(),
      orders: z.number().int().nonnegative(),
      revenue: z.number().nonnegative(),
    }),
  ),
});

/**
 * The compact partial totals saved by one page step. Raw order rows are never
 * returned, so each step's saved state stays tiny even when the year has many
 * orders.
 */
export type ReportPage = {
  pageNumber: number;
  orderCount: number;
  nextCursor: string | null;
  monthly: MonthlyTotal[];
  products: ProductTotal[];
  customers: CustomerTotal[];
};

export type ReportRunResult =
  | {
      reportId: string;
      year: number;
      status: "refused";
      reason: string;
    }
  | {
      reportId: string;
      year: number;
      status: "published";
      approvedByUserId: string;
      summary: ReportSummary;
    }
  | {
      reportId: string;
      year: number;
      status: "expired";
      reason: string;
    };

export const reportApprovalSchema = z.strictObject({
  reportId: z.uuid(),
  orgId: z.string().min(1).max(200),
  approverUserId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
});

export type ReportApprovalPayload = z.infer<typeof reportApprovalSchema>;
