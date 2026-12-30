import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  createQueuedReport,
  failReportStart,
} from "../src/reports/store";
import { REPORT_APPROVAL_EVENT } from "../src/reports/schema";
import type { Tenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import {
  addMember,
  callMcp,
  callToolConfirmed as callTool,
  createUser,
  mintToken,
  removeMember,
  setMemberRole,
} from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

type StartedReport = { runId: string; year: number; status: string };
type ReportStatus = {
  runId: string;
  year: number;
  status: string;
  finished: boolean;
  currentStep: string;
  error: string | null;
  refusalReason: string | null;
  summary: {
    totalRevenue: number;
    orderCount: number;
    products: Array<{ product: string }>;
  } | null;
};

describe("sales report tool contracts", () => {
  it("lists both report tools with the right annotations and strict inputs", async () => {
    const user = await createUser("Report Tool Lister");
    const token = await mintToken(user);
    const listed = await callMcp(token, "tools/list", {});
    const tools = listed.body.result.tools ?? [];

    const start = tools.find((tool) => tool.name === "start_sales_report") as
      | {
          annotations?: {
            readOnlyHint?: boolean;
            destructiveHint?: boolean;
            idempotentHint?: boolean;
            openWorldHint?: boolean;
          };
        }
      | undefined;
    expect(start).toBeDefined();
    expect(start?.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    });

    const status = tools.find((tool) => tool.name === "get_report_status") as
      | { annotations?: { readOnlyHint?: boolean } }
      | undefined;
    expect(status).toBeDefined();
    expect(status?.annotations).toMatchObject({ readOnlyHint: true });

    const extra = await callTool(token, "start_sales_report", {
      year: 2026,
      org_id: user.orgId,
    });
    expect(extra.body.result.isError).toBe(true);
    expect(extra.body.result.content[0]?.text).toMatch(/Unrecognized/);
  }, 60_000);
});

describe.skipIf(!__HAS_DEV_BRANCH__)("sales report tools", () => {
  it("starts a run immediately and reports progress, summary and errors", async () => {
    const user = await createUser("Report Tool Starter");
    const orgId = user.orgId;
    const tenant: Tenant = {
      userId: user.id,
      orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    const suffix = crypto.randomUUID().slice(0, 8);
    const productName = `Tool Report Product ${suffix}`;
    const customerName = `Tool Report Customer ${suffix}`;
    const token = await mintToken(user);

    await withTenant(
      env,
      tenant,
      async (client) => {
        const customerId = crypto.randomUUID();
        const categoryId = crypto.randomUUID();
        const productId = crypto.randomUUID();
        const orderId = `TRP-${suffix}`;
        await client.query(
          "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
          [
            orgId,
            customerId,
            customerName,
            `tool-report-${suffix}@example.com`,
            "Test City",
          ],
        );
        await client.query(
          "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
          [orgId, categoryId, `Tool Category ${suffix}`],
        );
        await client.query(
          "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
          [orgId, productId, productName, categoryId, 40],
        );
        await client.query(
          "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
          [orgId, orderId, "2026-04-05", customerId],
        );
        await client.query(
          "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
          [orgId, orderId, productId, 3, 40],
        );
      },
      { readOnly: false },
    );

    try {
      const started = await callTool(token, "start_sales_report", {
        year: 2026,
      });
      expect(started.body.result.isError).toBeFalsy();
      const start = started.body
        .result.structuredContent as unknown as StartedReport;
      expect(start.runId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(start.year).toBe(2026);
      expect(start.status).toBe("queued");

      // The tool has returned, so the queued row already exists before the
      // Workflow has necessarily finished.
      const queuedRow = await withTenant(env, tenant, (client) =>
        client.query<{ status: string; current_step: string }>(
          "SELECT status, current_step FROM reports WHERE org_id = $1 AND report_id = $2",
          [orgId, start.runId],
        ),
      );
      expect(queuedRow.rows).toHaveLength(1);

      // Another member of the same company cannot see this user's run.
      const colleague = await createUser("Report Tool Colleague");
      await addMember(orgId, colleague.id, "member");
      const colleagueToken = await mintToken(colleague, { orgId });

      // A user in another company cannot see it either, and the error does not
      // reveal whether the ID exists anywhere.
      const outsider = await createUser("Report Tool Outsider");
      const outsiderToken = await mintToken(outsider);

      let waiting: ReportStatus | null = null;
      for (let attempt = 0; attempt < 120; attempt++) {
        const response = await callTool(token, "get_report_status", {
          run_id: start.runId,
        });
        expect(response.body.result.isError).toBeFalsy();
        const current = response.body
          .result.structuredContent as unknown as ReportStatus;
        if (current.status === "awaiting_approval" && current.summary) {
          waiting = current;
          const text = response.body.result.content[0]?.text ?? "";
          expect(text).toContain("Total revenue 120");
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(waiting).not.toBeNull();
      expect(waiting).toMatchObject({
        runId: start.runId,
        year: 2026,
        status: "awaiting_approval",
        finished: false,
        currentStep: "awaiting approval",
        error: null,
        refusalReason: null,
      });
      expect(waiting?.summary).toMatchObject({
        totalRevenue: 120,
        orderCount: 1,
        products: [{ product: productName }],
      });
      expect(JSON.stringify(waiting)).toContain(customerName);

      // A member cannot approve, even in the same company.
      const memberApproval = await callTool(
        colleagueToken,
        "approve_report",
        { run_id: start.runId },
      );
      expect(memberApproval.body.result.isError).toBe(true);
      expect(memberApproval.body.result.content[0]?.text).toMatch(
        /403 Forbidden/,
      );

      const colleagueView = await callTool(colleagueToken, "get_report_status", {
        run_id: start.runId,
      });
      expect(colleagueView.body.result.isError).toBe(true);
      expect(colleagueView.body.result.content[0]?.text).toMatch(
        /No report run with that ID/,
      );

      const outsiderView = await callTool(outsiderToken, "get_report_status", {
        run_id: start.runId,
      });
      expect(outsiderView.body.result.isError).toBe(true);
      expect(outsiderView.body.result.content[0]?.text).toMatch(
        /No report run with that ID/,
      );
      expect(JSON.stringify(outsiderView.body)).not.toContain(productName);
      expect(JSON.stringify(outsiderView.body)).not.toContain(customerName);

      const outsiderApproval = await callTool(
        outsiderToken,
        "approve_report",
        { run_id: start.runId },
      );
      expect(outsiderApproval.body.result.isError).toBe(true);
      expect(outsiderApproval.body.result.content[0]?.text).toMatch(
        /No report run with that ID/,
      );

      // The company admin (here the starter, who is an admin) approves it.
      const approved = await callTool(token, "approve_report", {
        run_id: start.runId,
      });
      expect(approved.body.result.isError).toBeFalsy();
      expect(approved.body.result.structuredContent).toEqual({
        runId: start.runId,
        status: "approval_sent",
      });

      let published: ReportStatus | null = null;
      for (let attempt = 0; attempt < 120; attempt++) {
        const response = await callTool(token, "get_report_status", {
          run_id: start.runId,
        });
        expect(response.body.result.isError).toBeFalsy();
        const current = response.body
          .result.structuredContent as unknown as ReportStatus;
        if (current.finished && current.status === "published") {
          published = current;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(published).not.toBeNull();
      expect(published).toMatchObject({
        runId: start.runId,
        year: 2026,
        status: "published",
        finished: true,
        currentStep: "published",
        error: null,
        refusalReason: null,
      });
      expect(published?.summary).toMatchObject({
        totalRevenue: 120,
        orderCount: 1,
      });

      const approvedRow = await withTenant(env, tenant, (client) =>
        client.query<{ status: string; approved_by_user_id: string | null }>(
          "SELECT status, approved_by_user_id FROM reports WHERE org_id = $1 AND report_id = $2",
          [orgId, start.runId],
        ),
      );
      expect(approvedRow.rows[0]).toEqual({
        status: "published",
        approved_by_user_id: user.id,
      });

      // A row that failed to start still explains its error.
      const failedId = crypto.randomUUID();
      await withTenant(
        env,
        tenant,
        async (client) => {
          await createQueuedReport(client, orgId, {
            reportId: failedId,
            userId: user.id,
            year: 2026,
          });
          await failReportStart(
            client,
            orgId,
            failedId,
            "Could not start the report Workflow (Error)",
          );
        },
        { readOnly: false },
      );
      const failed = await callTool(token, "get_report_status", {
        run_id: failedId,
      });
      expect(failed.body.result.isError).toBeFalsy();
      const failedStatus = failed.body
        .result.structuredContent as unknown as ReportStatus;
      expect(failedStatus).toMatchObject({
        runId: failedId,
        status: "failed",
        finished: true,
        currentStep: "failed",
        error: "Could not start the report Workflow (Error)",
        summary: null,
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
  }, 120_000);

  async function waitAwaitingApproval(
    token: string,
    runId: string,
  ): Promise<ReportStatus> {
    for (let attempt = 0; attempt < 120; attempt++) {
      const response = await callTool(token, "get_report_status", {
        run_id: runId,
      });
      expect(response.body.result.isError).toBeFalsy();
      const current = response.body
        .result.structuredContent as unknown as ReportStatus;
      if (current.status === "awaiting_approval" && current.summary) {
        return current;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("report run did not reach awaiting_approval");
  }

  async function waitReportRow(
    tenant: Tenant,
    orgId: string,
    reportId: string,
    wanted: string[],
  ): Promise<{
    status: string;
    current_step: string;
    refusal_reason: string | null;
    approved_by_user_id: string | null;
  }> {
    for (let attempt = 0; attempt < 120; attempt++) {
      const row = await withTenant(env, tenant, async (client) => {
        const result = await client.query<{
          status: string;
          current_step: string;
          refusal_reason: string | null;
          approved_by_user_id: string | null;
        }>(
          `SELECT status, current_step, refusal_reason, approved_by_user_id
             FROM reports
            WHERE org_id = $1 AND report_id = $2`,
          [orgId, reportId],
        );
        return result.rows[0] ?? null;
      });
      if (row && wanted.includes(row.status)) return row;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error("report row did not reach the expected status");
  }

  it("refuses to publish when the starter is no longer a member", async () => {
    const starter = await createUser("Report Starter Removed");
    const approver = await createUser("Report Starter Removed Approver");
    const orgId = starter.orgId;
    await addMember(orgId, approver.id, "admin");
    const starterToken = await mintToken(starter);
    const approverToken = await mintToken(approver, { orgId });
    const approverTenant: Tenant = {
      userId: approver.id,
      orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };

    try {
      const started = await callTool(starterToken, "start_sales_report", {
        year: 2026,
      });
      expect(started.body.result.isError).toBeFalsy();
      const runId = (
        started.body.result.structuredContent as unknown as StartedReport
      ).runId;

      await waitAwaitingApproval(starterToken, runId);
      await removeMember(orgId, starter.id);

      const approval = await callTool(approverToken, "approve_report", {
        run_id: runId,
      });
      expect(approval.body.result.isError).toBeFalsy();

      const row = await waitReportRow(approverTenant, orgId, runId, [
        "refused",
        "published",
        "failed",
      ]);
      expect(row).toEqual({
        status: "refused",
        current_step: "refused",
        refusal_reason:
          "The report's starter is no longer a member of this company.",
        approved_by_user_id: null,
      });
    } finally {
      await withTenant(
        env,
        approverTenant,
        (client) => client.query("DELETE FROM reports WHERE org_id = $1", [orgId]),
        { readOnly: false },
      );
    }
  }, 120_000);

  it("refuses to publish when the approver is no longer an admin", async () => {
    const starter = await createUser("Report Demoted Approver Starter");
    const approver = await createUser("Report Demoted Approver");
    const orgId = starter.orgId;
    await addMember(orgId, approver.id, "admin");
    const starterToken = await mintToken(starter);
    const starterTenant: Tenant = {
      userId: starter.id,
      orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };

    try {
      const started = await callTool(starterToken, "start_sales_report", {
        year: 2026,
      });
      expect(started.body.result.isError).toBeFalsy();
      const runId = (
        started.body.result.structuredContent as unknown as StartedReport
      ).runId;

      await waitAwaitingApproval(starterToken, runId);
      const instance = await env.REPORT_WORKFLOW.get(runId);
      for (let attempt = 0; attempt < 120; attempt++) {
        const status = await instance.status();
        if (status.status === "waiting") break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }

      await setMemberRole(orgId, approver.id, "member");
      await instance.sendEvent({
        type: REPORT_APPROVAL_EVENT,
        payload: {
          reportId: runId,
          orgId,
          approverUserId: approver.id,
          requestId: crypto.randomUUID(),
        },
      });

      const row = await waitReportRow(starterTenant, orgId, runId, [
        "refused",
        "published",
        "failed",
      ]);
      expect(row).toEqual({
        status: "refused",
        current_step: "refused",
        refusal_reason: "The approver is no longer an admin of this company.",
        approved_by_user_id: null,
      });
    } finally {
      await withTenant(
        env,
        starterTenant,
        (client) => client.query("DELETE FROM reports WHERE org_id = $1", [orgId]),
        { readOnly: false },
      );
    }
  }, 120_000);
});
