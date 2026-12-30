import { withSpan } from "../observability";
import { withTenant } from "../tenant-db";
import type { Tenant } from "../tenant";
import {
  reportSummarySchema,
  type ReportStatusValue,
  type ReportSummary,
} from "./schema";
import { readReportStatusRecord } from "./store";

export type ReportStatusResult = {
  runId: string;
  year: number;
  status: ReportStatusValue;
  finished: boolean;
  currentStep: string;
  error: string | null;
  refusalReason: string | null;
  summary: ReportSummary | null;
};

export type ReportStatusDetails = ReportStatusResult & {
  months: number;
  createdByUserId: string;
  cancelReason: string | null;
  pagesRead: number;
  ordersRead: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * Combine the durable Neon row with the live Workflow instance state.
 *
 * The row proves ownership and keeps the finished report after the Workflow
 * instance's short retention period ends. The Workflow status adds the live
 * platform state and any error. A run that ended errored or was terminated is
 * reported as failed; a refused, expired, cancelled or published report keeps
 * its saved outcome.
 */
export async function getReportStatusDetails(
  env: Env,
  tenant: Tenant,
  runId: string,
): Promise<ReportStatusDetails | null> {
  return getReportStatusDetailsForOwner(env, tenant, runId, tenant.userId);
}

/**
 * Same detail read, for a specific owner. tasks/get uses it for an admin of
 * the same company; RLS still confines every query to the caller's company.
 */
export async function getReportStatusDetailsForOwner(
  env: Env,
  tenant: Tenant,
  runId: string,
  ownerUserId: string,
): Promise<ReportStatusDetails | null> {
  const record = await withTenant(env, tenant, (client, orgId) =>
    readReportStatusRecord(client, orgId, ownerUserId, runId),
  );
  if (!record) return null;

  let platformStatus: string | null = null;
  let platformError: string | null = null;
  // Terminal rows and still-queued rows need no live lookup: the first is
  // already decided, and the second may not have an engine started yet.
  if (
    record.status === "running" ||
    record.status === "awaiting_approval" ||
    record.status === "awaiting_confirmation"
  ) {
    try {
      await withSpan(
        "workflow.get_status",
        {
          "workflow.name": "learn-mcp-step-17-generate-sales-report",
          "tenant.org_id": tenant.orgId,
        },
        async () => {
          const instance = await env.REPORT_WORKFLOW.get(runId);
          const status = await instance.status();
          platformStatus = status.status;
          platformError =
            status.error?.message ??
            (status.status === "errored" ? "The report run failed." : null);
        },
      );
    } catch {
      // The instance has expired or is unavailable locally. The reports row is
      // the durable source of truth for the saved state and summary.
    }
  }

  let status: ReportStatusValue = record.status;
  if (
    status !== "published" &&
    status !== "refused" &&
    status !== "expired" &&
    status !== "cancelled" &&
    (platformStatus === "errored" || platformStatus === "terminated")
  ) {
    status = "failed";
    if (platformError === null) {
      platformError = "The report run ended before finishing.";
    }
  }

  let summary: ReportSummary | null = null;
  if (record.summary !== null) {
    const parsed = reportSummarySchema.safeParse(record.summary);
    if (parsed.success) summary = parsed.data;
  }

  const finished =
    status === "published" ||
    status === "refused" ||
    status === "expired" ||
    status === "failed" ||
    status === "cancelled" ||
    platformStatus === "complete";

  return {
    runId: record.reportId,
    year: record.year,
    status,
    finished,
    currentStep: record.currentStep,
    error:
      platformError ??
      record.failureReason ??
      record.cancelReason ??
      null,
    refusalReason: record.refusalReason,
    summary,
    months: record.months,
    createdByUserId: record.createdByUserId,
    cancelReason: record.cancelReason,
    pagesRead: record.pagesRead,
    ordersRead: record.ordersRead,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/**
 * The status shape returned by get_report_status. The task path keeps the
 * timestamps and progress counters from details for the MCP Task fields;
 * clients of the fallback tool get the same compact result they got before
 * Tasks existed.
 */
export async function getReportStatus(
  env: Env,
  tenant: Tenant,
  runId: string,
): Promise<ReportStatusResult | null> {
  const details = await getReportStatusDetails(env, tenant, runId);
  if (!details) return null;
  return {
    runId: details.runId,
    year: details.year,
    status: details.status,
    finished: details.finished,
    currentStep: details.currentStep,
    error: details.error,
    refusalReason: details.refusalReason,
    summary: details.summary,
  };
}
