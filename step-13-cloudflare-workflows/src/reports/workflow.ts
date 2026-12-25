import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import {
  checkReportPublishAuthority,
  resolveBackgroundTenant,
  type Tenant,
} from "../tenant";
import { withTenant } from "../tenant-db";
import {
  REPORT_APPROVAL_EVENT,
  REPORT_APPROVAL_TIMEOUT,
  REPORT_PAGE_SIZE,
  reportApprovalSchema,
  reportParamsSchema,
  type ReportApprovalPayload,
  type ReportPage,
  type ReportParams,
  type ReportRunResult,
} from "./schema";
import {
  ensureReportRecord,
  expireReport,
  markReportProgress,
  publishReport,
  readOrderPage,
  recordReportRefusal,
  saveReport,
} from "./store";
import { computeReportSummary } from "./summary";

/**
 * The generate_sales_report Workflow.
 *
 * The Workflow reads one year of a company's orders in pages, computes totals
 * by month, product and customer, and saves the result in the reports table.
 * Each step re-reads the starter's current membership and database routing
 * from D1, and runs its SQL through the tenant router, so the same code works
 * on both tiers without knowing the tier.
 *
 * Only serializable values returned by steps are kept across restarts. A
 * restart replays the run from the beginning: finished steps return their
 * saved results instead of running again, rebuilding the page list and order
 * count used by later steps.
 */

const AUTHORIZE_STEP = {
  retries: { limit: 3, delay: "2 seconds", backoff: "exponential" },
  timeout: "1 minute",
} as const;

const PAGE_STEP = {
  retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

const COMPUTE_STEP = {
  retries: { limit: 2, delay: "1 second", backoff: "constant" },
  timeout: "1 minute",
} as const;

const SAVE_STEP = {
  retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

const EXPIRE_STEP = {
  retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

const PUBLISH_STEP = {
  retries: { limit: 3, delay: "5 seconds", backoff: "exponential" },
  timeout: "2 minutes",
} as const;

type Refused = { kind: "refused"; reason: string };
type PageResult = { kind: "page"; page: ReportPage } | Refused;

export class GenerateSalesReportWorkflow extends WorkflowEntrypoint<
  Env,
  ReportParams
> {
  async run(
    event: WorkflowEvent<ReportParams>,
    step: WorkflowStep,
  ): Promise<ReportRunResult> {
    const params = reportParamsSchema.parse(event.payload);

    const refused = (reason: string): ReportRunResult => ({
      reportId: params.reportId,
      year: params.year,
      status: "refused",
      reason,
    });

    const refuse = async (
      tenant: Tenant,
      reason: string,
    ): Promise<void> => {
      await withTenant(
        this.env,
        tenant,
        (client, orgId) =>
          recordReportRefusal(client, orgId, {
            reportId: params.reportId,
            userId: params.envelope.userId,
            year: params.year,
            reason,
          }),
        { readOnly: false },
      );
    };

    const authorized = await step.do(
      "authorize request",
      AUTHORIZE_STEP,
      async () => {
        const background = await resolveBackgroundTenant(
          this.env.AUTH_DB,
          params.envelope,
        );

        if (!background.allowed) {
          const reason =
            background.refusalReason ??
            "You are no longer a member of this company.";
          await refuse(background.tenant, reason);
          return { allowed: false as const, reason };
        }

        const owned = await withTenant(
          this.env,
          background.tenant,
          (client, orgId) =>
            ensureReportRecord(client, orgId, {
              reportId: params.reportId,
              userId: params.envelope.userId,
              year: params.year,
            }),
          { readOnly: false },
        );

        if (!owned) {
          throw new NonRetryableError(
            "That report ID belongs to another user.",
          );
        }

        return { allowed: true as const };
      },
    );

    if (!authorized.allowed) {
      return refused(authorized.reason);
    }

    const pages: ReportPage[] = [];
    let cursor: string | null = null;
    let pageNumber = 0;
    let ordersSeen = 0;

    for (;;) {
      pageNumber += 1;
      const currentPage = pageNumber;
      const pageCursor = cursor;
      const ordersBeforeThisPage = ordersSeen;

      const result = await step.do<PageResult>(
        `read orders page ${currentPage}`,
        PAGE_STEP,
        async () => {
          const background = await resolveBackgroundTenant(
            this.env.AUTH_DB,
            params.envelope,
          );

          if (!background.allowed) {
            const reason =
              background.refusalReason ??
              "You are no longer a member of this company.";
            await refuse(background.tenant, reason);
            return { kind: "refused" as const, reason };
          }

          const page = await withTenant(
            this.env,
            background.tenant,
            async (client, orgId) => {
              const data = await readOrderPage(
                client,
                orgId,
                params.year,
                pageCursor,
                currentPage,
                REPORT_PAGE_SIZE,
              );
              await markReportProgress(client, orgId, {
                reportId: params.reportId,
                userId: params.envelope.userId,
                step: `reading orders (page ${currentPage})`,
                pagesRead: currentPage,
                ordersRead: ordersBeforeThisPage + data.orderCount,
              });
              return data;
            },
            { readOnly: false },
          );

          return { kind: "page" as const, page };
        },
      );

      if (result.kind === "refused") {
        return refused(result.reason);
      }

      pages.push(result.page);
      ordersSeen += result.page.orderCount;

      if (result.page.nextCursor === null) {
        break;
      }
      cursor = result.page.nextCursor;
    }

    const summary = await step.do(
      "compute report totals",
      COMPUTE_STEP,
      async () => computeReportSummary(params.year, pages),
    );

    const saved = await step.do<
      { kind: "saved" } | Refused
    >("save report", SAVE_STEP, async () => {
      const background = await resolveBackgroundTenant(
        this.env.AUTH_DB,
        params.envelope,
      );

      if (!background.allowed) {
        const reason =
          background.refusalReason ??
          "You are no longer a member of this company.";
        await refuse(background.tenant, reason);
        return { kind: "refused" as const, reason };
      }

      const wrote = await withTenant(
        this.env,
        background.tenant,
        (client, orgId) =>
          saveReport(client, orgId, {
            reportId: params.reportId,
            userId: params.envelope.userId,
            year: params.year,
            pagesRead: pages.length,
            ordersRead: summary.orderCount,
            summary,
          }),
        { readOnly: false },
      );

      if (!wrote) {
        throw new NonRetryableError(
          "The report is no longer editable; it was already finished or refused.",
        );
      }

      return { kind: "saved" as const };
    });

    if (saved.kind === "refused") {
      return refused(saved.reason);
    }

    // The report is ready. Wait for a manager's approval event. While the
    // instance is waiting it uses no CPU and does not count as running; it
    // wakes when approve_report sends the matching event.
    let approvalPayload: unknown;
    try {
      const approval = await step.waitForEvent<ReportApprovalPayload>(
        "wait for manager approval",
        {
          type: REPORT_APPROVAL_EVENT,
          timeout: REPORT_APPROVAL_TIMEOUT,
        },
      );
      approvalPayload = approval.payload;
    } catch {
      const reason = `Approval was not received within ${REPORT_APPROVAL_TIMEOUT}.`;
      await step.do("expire report", EXPIRE_STEP, async () => {
        const background = await resolveBackgroundTenant(
          this.env.AUTH_DB,
          params.envelope,
        );
        await withTenant(
          this.env,
          background.tenant,
          (client, orgId) =>
            expireReport(client, orgId, {
              reportId: params.reportId,
              userId: params.envelope.userId,
              reason,
            }),
          { readOnly: false },
        );
        return { kind: "expired" as const };
      });
      return {
        reportId: params.reportId,
        year: params.year,
        status: "expired",
        reason,
      };
    }

    const published = await step.do<
      { kind: "published"; approvedByUserId: string } | Refused
    >("publish report", PUBLISH_STEP, async () => {
      const parsedApproval = reportApprovalSchema.safeParse(approvalPayload);
      const background = await resolveBackgroundTenant(
        this.env.AUTH_DB,
        params.envelope,
      );

      if (
        !parsedApproval.success ||
        parsedApproval.data.reportId !== params.reportId ||
        parsedApproval.data.orgId !== params.envelope.orgId
      ) {
        const reason = "The approval event did not match this report run.";
        await refuse(background.tenant, reason);
        return { kind: "refused" as const, reason };
      }

      // Re-check both people in the database immediately before publishing:
      // a demoted approver or a removed starter loses the right to publish.
      const authority = await checkReportPublishAuthority(this.env.AUTH_DB, {
        orgId: params.envelope.orgId,
        starterUserId: params.envelope.userId,
        approverUserId: parsedApproval.data.approverUserId,
      });

      if (!authority.allowed) {
        const reason =
          authority.reason ?? "The publishing authority was lost.";
        await refuse(background.tenant, reason);
        return { kind: "refused" as const, reason };
      }

      const wrote = await withTenant(
        this.env,
        background.tenant,
        (client, orgId) =>
          publishReport(client, orgId, {
            reportId: params.reportId,
            starterUserId: params.envelope.userId,
            approverUserId: parsedApproval.data.approverUserId,
          }),
        { readOnly: false },
      );

      if (!wrote) {
        throw new NonRetryableError(
          "The report is no longer awaiting approval.",
        );
      }

      return {
        kind: "published" as const,
        approvedByUserId: parsedApproval.data.approverUserId,
      };
    });

    if (published.kind === "refused") {
      return refused(published.reason);
    }

    return {
      reportId: params.reportId,
      year: params.year,
      status: "published",
      approvedByUserId: published.approvedByUserId,
      summary,
    };
  }
}
