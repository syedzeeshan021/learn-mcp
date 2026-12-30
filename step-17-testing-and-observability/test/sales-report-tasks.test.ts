import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { TASKS_EXTENSION_ID } from "../src/reports/tasks";
import type { Tenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import {
  addMember,
  callMcp,
  callToolConfirmed as callTool,
  createUser,
  mintToken,
  removeMember,
} from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

const TASKS_CAPABILITIES = {
  extensions: { [TASKS_EXTENSION_ID]: {} },
};

type TaskHandle = {
  resultType: string;
  taskId: string;
  status: string;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  ttlMs: number | null;
  pollIntervalMs?: number;
};

type TaskState = TaskHandle & {
  inputRequests?: Record<
    string,
    {
      method?: string;
      params?: {
        mode?: string;
        message?: string;
        requestedSchema?: Record<string, unknown>;
      };
    }
  >;
  result?: {
    content?: Array<{ type: string; text: string }>;
    structuredContent?: {
      runId: string;
      year: number;
      status: string;
      summary: { totalRevenue: number; orderCount: number } | null;
    };
  };
  error?: { code: number; message: string };
};

function taskTool(
  token: string,
  name: string,
  args: Record<string, unknown>,
) {
  return callMcp(
    token,
    "tools/call",
    { name, arguments: args },
    1,
    { modern: true, capabilities: TASKS_CAPABILITIES },
  );
}

function taskGet(token: string, taskId: string) {
  return callMcp(
    token,
    "tasks/get",
    { taskId },
    1,
    { modern: true, capabilities: TASKS_CAPABILITIES },
  );
}

function taskCancel(token: string, taskId: string) {
  return callMcp(
    token,
    "tasks/cancel",
    { taskId },
    1,
    { modern: true, capabilities: TASKS_CAPABILITIES },
  );
}

function taskUpdate(
  token: string,
  taskId: string,
  inputResponses: Record<string, unknown>,
) {
  return callMcp(
    token,
    "tasks/update",
    { taskId, inputResponses },
    1,
    { modern: true, capabilities: TASKS_CAPABILITIES },
  );
}

async function waitForTaskStatus(
  token: string,
  taskId: string,
  wanted: string[],
): Promise<TaskState> {
  for (let attempt = 0; attempt < 120; attempt++) {
    const response = await taskGet(token, taskId);
    expect(response.body.error).toBeUndefined();
    const current = response.body.result as unknown as TaskState;
    if (wanted.includes(current.status)) return current;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`task did not reach ${wanted.join(" or ")}`);
}

async function waitWorkflowTerminated(taskId: string): Promise<string> {
  const instance = await env.REPORT_WORKFLOW.get(taskId);
  for (let attempt = 0; attempt < 120; attempt++) {
    const status = await instance.status();
    if (status.status === "terminated") return status.status;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("workflow instance was not terminated");
}

describe("sales report Tasks capability", () => {
  it("advertises the Tasks extension and lists the task tool", async () => {
    const user = await createUser("Task Discovery User");
    const token = await mintToken(user);

    const discovered = await callMcp(
      token,
      "server/discover",
      {},
      1,
      { modern: true, capabilities: TASKS_CAPABILITIES },
    );
    expect(discovered.status).toBe(200);
    expect(discovered.body.error).toBeUndefined();
    const capabilities = discovered.body.result.capabilities as
      | { extensions?: Record<string, unknown> }
      | undefined;
    expect(capabilities?.extensions?.[TASKS_EXTENSION_ID]).toEqual({});

    const listed = await callMcp(token, "tools/list", {});
    const names = (listed.body.result.tools ?? []).map((tool) => tool.name);
    expect(names).toContain("generate_sales_report");
    expect(names).toContain("start_sales_report");
    expect(names).toContain("get_report_status");
  }, 60_000);

  it("refuses generate_sales_report when the client did not declare Tasks", async () => {
    const user = await createUser("Task Capability Gate User");
    const token = await mintToken(user);

    const response = await callMcp(
      token,
      "tools/call",
      { name: "generate_sales_report", arguments: { year: 2026 } },
      1,
      { modern: true },
    );
    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(
      /Tasks extension|start_sales_report/,
    );
  }, 60_000);
});

describe.skipIf(!__HAS_DEV_BRANCH__)("sales report Tasks flow", () => {
  it("starts a task, tracks the Workflow, completes it, and hides it from other users", async () => {
    const starter = await createUser("Task Report Starter");
    const colleague = await createUser("Task Report Colleague");
    const outsider = await createUser("Task Report Outsider");
    await addMember(starter.orgId, colleague.id, "member");
    const starterToken = await mintToken(starter);
    const colleagueToken = await mintToken(colleague, { orgId: starter.orgId });
    const outsiderToken = await mintToken(outsider);
    const tenant: Tenant = {
      userId: starter.id,
      orgId: starter.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };

    let taskId: string | null = null;
    try {
      const started = await taskTool(starterToken, "generate_sales_report", {
        year: 2021,
      });
      expect(started.status).toBe(200);
      expect(started.body.error).toBeUndefined();
      expect(started.body.result.isError).toBeFalsy();
      const handle = started.body.result as unknown as TaskHandle;
      expect(handle.resultType).toBe("task");
      taskId = handle.taskId;
      expect(taskId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(handle.status).toBe("working");
      expect(handle.createdAt).toBeTruthy();
      expect(handle.lastUpdatedAt).toBeTruthy();
      expect(handle.ttlMs).toBeGreaterThan(0);
      expect(handle.pollIntervalMs).toBeGreaterThan(0);

      // The task handle maps to the report row and Workflow instance.
      const row = await withTenant(env, tenant, (client) =>
        client.query<{ report_id: string; report_year: number }>(
          "SELECT report_id, report_year FROM reports WHERE org_id = $1 AND report_id = $2",
          [starter.orgId, taskId],
        ),
      );
      expect(row.rows).toEqual([
        { report_id: taskId, report_year: 2021 },
      ]);

      // Another member and another company see the same opaque missing-task
      // error, and no report data.
      for (const token of [colleagueToken, outsiderToken]) {
        const denied = await taskGet(token, taskId);
        expect(denied.body.error?.message).toMatch(/No report task with that ID/);
        expect(JSON.stringify(denied.body)).not.toContain("Task Report");
      }

      // The fallback tool still works on the same Workflow run.
      let awaiting = false;
      for (let attempt = 0; attempt < 120; attempt++) {
        const status = await callTool(starterToken, "get_report_status", {
          run_id: taskId,
        });
        expect(status.body.result.isError).toBeFalsy();
        const current = status.body
          .result.structuredContent as unknown as { status: string };
        if (current.status === "awaiting_approval") {
          awaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(awaiting).toBe(true);

      // tasks/get reads the live Workflow/row while it is still working.
      const working = await taskGet(starterToken, taskId);
      expect(working.body.error).toBeUndefined();
      const workingTask = working.body.result as unknown as TaskState;
      expect(workingTask.resultType).toBe("complete");
      expect(workingTask.taskId).toBe(taskId);
      expect(workingTask.status).toBe("working");
      expect(workingTask.statusMessage).toMatch(/awaiting_approval/);
      expect(workingTask.statusMessage).toMatch(/Progress: 1 page\(s\)/);

      const approved = await callTool(starterToken, "approve_report", {
        run_id: taskId,
      });
      expect(approved.body.result.isError).toBeFalsy();

      let completed: TaskState | null = null;
      for (let attempt = 0; attempt < 120; attempt++) {
        const response = await taskGet(starterToken, taskId);
        expect(response.body.error).toBeUndefined();
        const current = response.body.result as unknown as TaskState;
        if (current.status === "completed") {
          completed = current;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(completed).not.toBeNull();
      expect(completed?.resultType).toBe("complete");
      expect(completed?.statusMessage).toMatch(/published/);
      expect(completed?.result?.structuredContent).toMatchObject({
        runId: taskId,
        year: 2021,
        status: "published",
        summary: { totalRevenue: 0, orderCount: 0 },
      });
    } finally {
      if (taskId) {
        await withTenant(
          env,
          tenant,
          (client) =>
            client.query(
              "DELETE FROM reports WHERE org_id = $1 AND report_id = $2",
              [starter.orgId, taskId],
            ),
          { readOnly: false },
        );
      }
    }
  }, 120_000);

  it("cancelling a task terminates its Workflow run", async () => {
    const user = await createUser("Task Cancel User");
    const token = await mintToken(user);
    const tenant: Tenant = {
      userId: user.id,
      orgId: user.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    let taskId: string | null = null;

    try {
      const started = await taskTool(token, "generate_sales_report", {
        year: 2025,
        months: 18,
      });
      taskId = (started.body.result as unknown as TaskHandle).taskId;
      const waiting = await waitForTaskStatus(token, taskId, ["input_required"]);
      expect(waiting.status).toBe("input_required");

      const cancelled = await taskCancel(token, taskId);
      expect(cancelled.status).toBe(200);
      expect(cancelled.body.error).toBeUndefined();
      expect(cancelled.body.result.resultType).toBe("complete");

      expect(await waitWorkflowTerminated(taskId)).toBe("terminated");
      const after = await taskGet(token, taskId);
      const state = after.body.result as unknown as TaskState;
      expect(state.status).toBe("cancelled");
      expect(state.statusMessage).toMatch(/Cancelled by the user/);

      const row = await withTenant(env, tenant, (client) =>
        client.query<{ status: string; cancel_reason: string | null }>(
          "SELECT status, cancel_reason FROM reports WHERE org_id = $1 AND report_id = $2",
          [user.orgId, taskId],
        ),
      );
      expect(row.rows[0]).toEqual({
        status: "cancelled",
        cancel_reason: "Cancelled by the user.",
      });
    } finally {
      if (taskId) {
        await withTenant(
          env,
          tenant,
          (client) =>
            client.query(
              "DELETE FROM reports WHERE org_id = $1 AND report_id = $2",
              [user.orgId, taskId],
            ),
          { readOnly: false },
        );
      }
    }
  }, 120_000);

  it("waits for confirmation over a year, rejects other users, and completes after tasks/update", async () => {
    const starter = await createUser("Task Confirm Starter");
    const colleague = await createUser("Task Confirm Colleague");
    const outsider = await createUser("Task Confirm Outsider");
    await addMember(starter.orgId, colleague.id, "member");
    const starterToken = await mintToken(starter);
    const colleagueToken = await mintToken(colleague, { orgId: starter.orgId });
    const outsiderToken = await mintToken(outsider);
    const tenant: Tenant = {
      userId: starter.id,
      orgId: starter.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    const suffix = crypto.randomUUID().slice(0, 8);
    const orderDates = ["2025-01-15", "2026-06-15"];
    let taskId: string | null = null;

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
            starter.orgId,
            customerId,
            `Confirm Customer ${suffix}`,
            `confirm-${suffix}@example.com`,
            "Test City",
          ],
        );
        await client.query(
          "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
          [starter.orgId, categoryId, `Confirm Category ${suffix}`],
        );
        await client.query(
          "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
          [
            starter.orgId,
            productId,
            `Confirm Product ${suffix}`,
            categoryId,
            40,
          ],
        );
        for (const [index, orderDate] of orderDates.entries()) {
          const orderId = `TCF-${suffix}-${index}`;
          await client.query(
            "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
            [starter.orgId, orderId, orderDate, customerId],
          );
          await client.query(
            "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
            [starter.orgId, orderId, productId, 3, 40],
          );
        }
      },
      { readOnly: false },
    );

    try {
      const started = await taskTool(starterToken, "generate_sales_report", {
        year: 2025,
        months: 18,
      });
      taskId = (started.body.result as unknown as TaskHandle).taskId;

      const waiting = await waitForTaskStatus(starterToken, taskId, [
        "input_required",
      ]);
      expect(waiting.status).toBe("input_required");
      const request = waiting.inputRequests?.confirm;
      expect(request?.method).toBe("elicitation/create");
      expect(request?.params?.mode).toBe("form");
      expect(request?.params?.message).toContain("18 months");
      expect(request?.params?.message).toContain("2025-01");
      expect(request?.params?.message).toContain("2026-06");
      expect(request?.params?.requestedSchema).toMatchObject({
        type: "object",
      });

      // Another member and another company cannot answer for the starter.
      const colleagueAnswer = await taskUpdate(colleagueToken, taskId, {
        confirm: { action: "accept", content: { confirm: true } },
      });
      expect(colleagueAnswer.body.error?.message).toMatch(
        /Only the user who started/,
      );
      const outsiderAnswer = await taskUpdate(outsiderToken, taskId, {
        confirm: { action: "accept", content: { confirm: true } },
      });
      expect(outsiderAnswer.body.error?.message).toMatch(
        /No report task with that ID/,
      );
      const stillWaiting = await taskGet(starterToken, taskId);
      expect(
        (stillWaiting.body.result as unknown as TaskState).status,
      ).toBe("input_required");

      const accepted = await taskUpdate(starterToken, taskId, {
        confirm: { action: "accept", content: { confirm: true } },
      });
      expect(accepted.body.error).toBeUndefined();
      expect(accepted.body.result.resultType).toBe("complete");

      let awaiting = false;
      for (let attempt = 0; attempt < 120; attempt++) {
        const status = await callTool(starterToken, "get_report_status", {
          run_id: taskId,
        });
        expect(status.body.result.isError).toBeFalsy();
        const current = status.body
          .result.structuredContent as unknown as {
          status: string;
          summary: {
            orderCount: number;
            totalRevenue: number;
            monthly: Array<{ month: string }>;
          } | null;
        };
        if (current.status === "awaiting_approval") {
          expect(current.summary?.orderCount).toBe(2);
          expect(current.summary?.totalRevenue).toBe(240);
          expect(current.summary?.monthly.map((row) => row.month)).toEqual([
            "2025-01",
            "2026-06",
          ]);
          awaiting = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      expect(awaiting).toBe(true);

      const approved = await callTool(starterToken, "approve_report", {
        run_id: taskId,
      });
      expect(approved.body.result.isError).toBeFalsy();
      const completed = await waitForTaskStatus(starterToken, taskId, [
        "completed",
      ]);
      expect(completed.result?.structuredContent).toMatchObject({
        runId: taskId,
        year: 2025,
        status: "published",
        summary: { totalRevenue: 240, orderCount: 2 },
      });
    } finally {
      if (taskId) {
        await withTenant(
          env,
          tenant,
          async (client) => {
            await client.query(
              "DELETE FROM reports WHERE org_id = $1 AND report_id = $2",
              [starter.orgId, taskId],
            );
            await client.query("DELETE FROM order_items WHERE org_id = $1", [
              starter.orgId,
            ]);
            await client.query("DELETE FROM orders WHERE org_id = $1", [
              starter.orgId,
            ]);
            await client.query("DELETE FROM products WHERE org_id = $1", [
              starter.orgId,
            ]);
            await client.query("DELETE FROM categories WHERE org_id = $1", [
              starter.orgId,
            ]);
            await client.query("DELETE FROM customers WHERE org_id = $1", [
              starter.orgId,
            ]);
          },
          { readOnly: false },
        );
      }
    }
  }, 150_000);

  it("cancels the task when the confirmation is declined", async () => {
    const user = await createUser("Task Decline User");
    const token = await mintToken(user);
    const tenant: Tenant = {
      userId: user.id,
      orgId: user.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    let taskId: string | null = null;

    try {
      const started = await taskTool(token, "generate_sales_report", {
        year: 2025,
        months: 18,
      });
      taskId = (started.body.result as unknown as TaskHandle).taskId;
      await waitForTaskStatus(token, taskId, ["input_required"]);

      const declined = await taskUpdate(token, taskId, {
        confirm: { action: "decline" },
      });
      expect(declined.body.error).toBeUndefined();
      expect(await waitWorkflowTerminated(taskId)).toBe("terminated");

      const after = await taskGet(token, taskId);
      const state = after.body.result as unknown as TaskState;
      expect(state.status).toBe("cancelled");
      expect(state.statusMessage).toMatch(/declined to confirm/);
    } finally {
      if (taskId) {
        await withTenant(
          env,
          tenant,
          (client) =>
            client.query(
              "DELETE FROM reports WHERE org_id = $1 AND report_id = $2",
              [user.orgId, taskId],
            ),
          { readOnly: false },
        );
      }
    }
  }, 120_000);

  it("cancels a waiting task when its user was removed before answering", async () => {
    const starter = await createUser("Task Removed Starter");
    const admin = await createUser("Task Removed Admin");
    await addMember(starter.orgId, admin.id, "admin");
    const starterToken = await mintToken(starter);
    const adminToken = await mintToken(admin, { orgId: starter.orgId });
    const adminTenant: Tenant = {
      userId: admin.id,
      orgId: starter.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    let taskId: string | null = null;

    try {
      const started = await taskTool(starterToken, "generate_sales_report", {
        year: 2025,
        months: 18,
      });
      taskId = (started.body.result as unknown as TaskHandle).taskId;
      await waitForTaskStatus(starterToken, taskId, ["input_required"]);

      await removeMember(starter.orgId, starter.id);

      // An answer arrives (from the company admin); the starter is no longer
      // a member, so the task is cancelled with a clear reason rather than
      // resumed.
      const answered = await taskUpdate(adminToken, taskId, {
        confirm: { action: "accept", content: { confirm: true } },
      });
      expect(answered.body.error).toBeUndefined();
      expect(await waitWorkflowTerminated(taskId)).toBe("terminated");

      const after = await taskGet(adminToken, taskId);
      const state = after.body.result as unknown as TaskState;
      expect(state.status).toBe("cancelled");
      expect(state.statusMessage).toMatch(/no longer a member/);

      const row = await withTenant(env, adminTenant, (client) =>
        client.query<{ status: string; cancel_reason: string | null }>(
          "SELECT status, cancel_reason FROM reports WHERE org_id = $1 AND report_id = $2",
          [starter.orgId, taskId],
        ),
      );
      expect(row.rows[0]?.status).toBe("cancelled");
      expect(row.rows[0]?.cancel_reason).toMatch(/no longer a member/);
    } finally {
      if (taskId) {
        await withTenant(
          env,
          adminTenant,
          (client) =>
            client.query(
              "DELETE FROM reports WHERE org_id = $1 AND report_id = $2",
              [starter.orgId, taskId],
            ),
          { readOnly: false },
        );
      }
    }
  }, 120_000);

  it("refuses a task ID from another company on tasks/get, tasks/cancel and tasks/update", async () => {
    const owner = await createUser("Task Isolation Owner");
    const outsider = await createUser("Task Isolation Outsider");
    const ownerToken = await mintToken(owner);
    const outsiderToken = await mintToken(outsider);
    const ownerTenant: Tenant = {
      userId: owner.id,
      orgId: owner.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    let taskId: string | null = null;

    try {
      const started = await taskTool(ownerToken, "generate_sales_report", {
        year: 2021,
      });
      expect(started.body.error).toBeUndefined();
      taskId = (started.body.result as unknown as TaskHandle).taskId;

      const deniedGet = await taskGet(outsiderToken, taskId);
      expect(deniedGet.body.error?.message).toMatch(
        /No report task with that ID/,
      );

      const deniedCancel = await taskCancel(outsiderToken, taskId);
      expect(deniedCancel.body.error?.message).toMatch(
        /No report task with that ID/,
      );

      const deniedUpdate = await taskUpdate(outsiderToken, taskId, {
        confirm: { action: "accept", content: { confirm: true } },
      });
      expect(deniedUpdate.body.error?.message).toMatch(
        /No report task with that ID/,
      );

      // None of the refused calls cancelled or hid the owner's task.
      const own = await taskGet(ownerToken, taskId);
      expect(own.body.error).toBeUndefined();
      const state = own.body.result as unknown as TaskState;
      expect(state.taskId).toBe(taskId);
      expect(state.status).not.toBe("cancelled");
    } finally {
      if (taskId) {
        await taskCancel(ownerToken, taskId).catch(() => undefined);
        await withTenant(
          env,
          ownerTenant,
          (client) =>
            client.query(
              "DELETE FROM reports WHERE org_id = $1 AND report_id = $2",
              [owner.orgId, taskId],
            ),
          { readOnly: false },
        );
      }
    }
  }, 120_000);
});
