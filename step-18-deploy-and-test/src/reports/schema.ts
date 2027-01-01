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
export const REPORT_CONFIRMATION_EVENT = "report-confirmation";
export const REPORT_CONFIRMATION_TIMEOUT = "24 hours";
export const REPORT_MONTHS_DEFAULT = 12;
export const REPORT_MONTHS_MAX = 36;

export const REPORT_STATUS_VALUES = [
  "queued",
  "running",
  "awaiting_confirmation",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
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
  months: z.number().int().min(1).max(REPORT_MONTHS_MAX).optional(),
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
    }
  | {
      reportId: string;
      year: number;
      status: "cancelled";
      reason: string;
    };

export const reportApprovalSchema = z.strictObject({
  reportId: z.uuid(),
  orgId: z.string().min(1).max(200),
  approverUserId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
});

export type ReportApprovalPayload = z.infer<typeof reportApprovalSchema>;

export const reportConfirmationSchema = z.strictObject({
  reportId: z.uuid(),
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  confirmed: z.boolean(),
  requestId: z.string().min(1).max(200),
});

export type ReportConfirmationPayload = z.infer<
  typeof reportConfirmationSchema
>;

/**
 * The calendar months a report covers: `months` consecutive months starting
 * in January of `year`. A 12-month report is the familiar year-end report;
 * an 18-month report covers January of year through June of the next year.
 */
export function reportPeriod(
  year: number,
  months: number = REPORT_MONTHS_DEFAULT,
): {
  months: number;
  startDate: string;
  endDateExclusive: string;
  endDate: string;
  startLabel: string;
  endLabel: string;
} {
  const pad = (value: number) => String(value).padStart(2, "0");
  const endYear = year + Math.floor((months - 1) / 12);
  const endMonth = ((months - 1) % 12) + 1;
  const lastDay = new Date(Date.UTC(endYear, endMonth, 0)).getUTCDate();
  const nextYear = year + Math.floor(months / 12);
  const nextMonth = (months % 12) + 1;

  return {
    months,
    startDate: `${year}-01-01`,
    endDateExclusive: `${nextYear}-${pad(nextMonth)}-01`,
    endDate: `${endYear}-${pad(endMonth)}-${pad(lastDay)}`,
    startLabel: `${year}-01`,
    endLabel: `${endYear}-${pad(endMonth)}`,
  };
}

export function confirmationMessage(year: number, months: number): string {
  const period = reportPeriod(year, months);
  return `This report will cover ${period.months} months of orders, from ${period.startLabel} to ${period.endLabel} (${period.startDate} to ${period.endDate}). This is more than a year. Confirm that you want to generate it.`;
}

/** The form the client shows when the task moves to input_required. */
export function confirmationInputRequest(year: number, months: number) {
  const message = confirmationMessage(year, months);
  return {
    method: "elicitation/create" as const,
    params: {
      mode: "form" as const,
      message,
      requestedSchema: {
        type: "object" as const,
        properties: {
          confirm: {
            type: "boolean" as const,
            title: "Confirm report",
            description:
              "Tick to confirm generating this multi-year sales report.",
          },
        },
        required: ["confirm"],
      },
    },
  };
}
