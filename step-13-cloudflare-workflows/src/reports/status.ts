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

/**
 * Combine the durable Neon row with the live Workflow instance state.
 *
 * The row proves ownership and keeps the finished report after the Workflow
 * instance's short retention period ends. The Workflow status adds the live
 * platform state and any error. A run that ended errored or was terminated is
 * reported as failed; a refused, expired or published report keeps its saved
 * outcome.
 */
export async function getReportStatus(
  env: Env,
  tenant: Tenant,
  runId: string,
): Promise<ReportStatusResult | null> {
  const record = await withTenant(env, tenant, (client, orgId) =>
    readReportStatusRecord(client, orgId, tenant.userId, runId),
  );
  if (!record) return null;

  let platformStatus: string | null = null;
  let platformError: string | null = null;
  // Terminal rows and still-queued rows need no live lookup: the first is
  // already decided, and the second may not have an engine started yet.
  if (record.status === "running" || record.status === "awaiting_approval") {
    try {
      const instance = await env.REPORT_WORKFLOW.get(runId);
      const status = await instance.status();
      platformStatus = status.status;
      platformError =
        status.error?.message ??
        (status.status === "errored" ? "The report run failed." : null);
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
    platformStatus === "complete";

  return {
    runId: record.reportId,
    year: record.year,
    status,
    finished,
    currentStep: record.currentStep,
    error: platformError ?? record.failureReason ?? null,
    refusalReason: record.refusalReason,
    summary,
  };
}
