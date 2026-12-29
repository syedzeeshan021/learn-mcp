import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleEventQueueBatch } from "../src/events/consumer";
import {
  EVENT_QUEUE_NAME,
  buildEventQueueMessage,
} from "../src/events/messages";
import { eventsStateFor } from "../src/events/state";
import { EVENTS_EXTENSION_ID } from "../src/events/schema";
import { forTenant } from "../src/db";
import { tenantEnvelope, type Tenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import { createOrder } from "../src/sales/create-order";
import {
  addMember,
  callMcp,
  callTool,
  createUser,
  mintToken,
  removeMember,
  type TestUser,
} from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

const EVENTS_CAPABILITIES = {
  extensions: { [EVENTS_EXTENSION_ID]: {} },
};

type OutboxRow = {
  id: string;
  seq: string;
  event_type: string;
  event_id: string;
  payload: Record<string, unknown>;
  user_id: string;
  request_id: string;
  queued_at: string | null;
  dispatched_at: string | null;
};

type TestCompany = {
  user: TestUser;
  token: string;
  tenant: Tenant;
  customerName: string;
  customerEmail: string;
  productName: string;
  cleanup: () => Promise<void>;
};

async function createEventCompany(
  label: string,
  threshold = 100,
): Promise<TestCompany> {
  const user = await createUser(`Events ${label} ${crypto.randomUUID().slice(0, 6)}`);
  const token = await mintToken(user);
  const orgId = user.orgId;
  const customerName = `Events Customer ${crypto.randomUUID().slice(0, 6)}`;
  const customerEmail = `events-${orgId.slice(0, 8)}@example.com`;
  const productName = `Events Product ${orgId.slice(0, 8)}`;

  await forTenant(
    env,
    orgId,
    async (client) => {
      const customerId = crypto.randomUUID();
      const categoryId = crypto.randomUUID();
      const productId = crypto.randomUUID();
      await client.query(
        "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
        [orgId, customerId, customerName, customerEmail, "Test City"],
      );
      await client.query(
        "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
        [orgId, categoryId, `Events Category ${orgId.slice(0, 8)}`],
      );
      await client.query(
        "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
        [orgId, productId, productName, categoryId, 60],
      );
      await client.query(
        `INSERT INTO company_settings
           (org_id, currency, fiscal_year_start_month, sales_threshold)
         VALUES ($1, 'USD', 1, $2)`,
        [orgId, threshold],
      );
    },
    { readOnly: false },
  );

  const tenant: Tenant = {
    userId: user.id,
    orgId,
    role: "admin",
    tier: "shared",
    databaseBinding: null,
  };

  return {
    user,
    token,
    tenant,
    customerName,
    customerEmail,
    productName,
    cleanup: async () => {
      await forTenant(
        env,
        orgId,
        async (client) => {
          await client.query("DELETE FROM event_outbox WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
          await client.query("DELETE FROM company_settings WHERE org_id = $1", [orgId]);
        },
        { readOnly: false },
      );
    },
  };
}

async function outboxRows(
  orgId: string,
  eventType?: string,
): Promise<OutboxRow[]> {
  return withTenant(env, {
    userId: "test-reader",
    orgId,
    role: "member",
    tier: "shared",
    databaseBinding: null,
  }, async (client) => {
    const { rows } = await client.query<OutboxRow>(
      eventType
        ? `SELECT id::text AS id, seq::text AS seq, event_type, event_id, payload,
                  user_id, request_id, queued_at, dispatched_at
             FROM event_outbox
            WHERE org_id = $1 AND event_type = $2
            ORDER BY seq`
        : `SELECT id::text AS id, seq::text AS seq, event_type, event_id, payload,
                  user_id, request_id, queued_at, dispatched_at
             FROM event_outbox
            WHERE org_id = $1
            ORDER BY seq`,
      eventType ? [orgId, eventType] : [orgId],
    );
    return rows;
  });
}

async function placeOrder(company: TestCompany, date = "2026-03-10") {
  return callTool(company.token, "create_order", {
    customer_email: company.customerEmail,
    order_date: date,
    items: [{ product_name: company.productName, quantity: 1 }],
  });
}

/**
 * Create an order through the same transactional helper without publishing
 * to the queue, so a test can call the consumer itself deterministically.
 */
async function createDirectOrder(company: TestCompany, date = "2026-03-10") {
  return withTenant(
    env,
    company.tenant,
    (client, orgId) =>
      createOrder(
        client,
        orgId,
        {
          customerEmail: company.customerEmail,
          orderDate: date,
          items: [{ productName: company.productName, quantity: 1 }],
        },
        { envelope: tenantEnvelope(company.tenant, crypto.randomUUID()) },
      ),
    { readOnly: false },
  );
}

type FakeHandle = {
  message: Message<unknown>;
  acked: number;
  retried: number;
};

function makeBatch(queue: string, bodies: unknown[]): MessageBatch<unknown> {
  const handles: FakeHandle[] = bodies.map((body) => {
    const handle: FakeHandle = {
      message: undefined as unknown as Message<unknown>,
      acked: 0,
      retried: 0,
    };
    handle.message = {
      id: crypto.randomUUID(),
      timestamp: new Date(),
      body,
      attempts: 1,
      ack: () => {
        handle.acked += 1;
      },
      retry: () => {
        handle.retried += 1;
      },
    } as unknown as Message<unknown>;
    return handle;
  });
  return {
    queue,
    messages: handles.map((handle) => handle.message),
    ackAll: () => {
      for (const handle of handles) handle.acked += 1;
    },
    retryAll: () => {
      for (const handle of handles) handle.retried += 1;
    },
  } as unknown as MessageBatch<unknown>;
}

describe.skipIf(!__HAS_DEV_BRANCH__)("event emission and delivery", () => {
  it("writes order.created and sales.threshold_reached in the order transaction", async () => {
    const company = await createEventCompany("Threshold", 100);
    try {
      const first = await placeOrder(company);
      expect(first.body.result.isError).toBeFalsy();
      const firstOrder = first.body.result.structuredContent!.orderId as string;

      let rows = await outboxRows(company.user.orgId);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.event_type).toBe("order.created");
      expect(rows[0]!.payload).toEqual({
        orderId: firstOrder,
        customerName: company.customerName,
        orderDate: "2026-03-10",
        total: 60,
      });
      expect(Object.keys(rows[0]!.payload).sort()).toEqual([
        "customerName",
        "orderDate",
        "orderId",
        "total",
      ]);
      expect(rows[0]!.user_id).toBe(company.user.id);
      expect(rows[0]!.request_id.length).toBeGreaterThan(0);
      expect(rows[0]!.queued_at).not.toBeNull();

      // 60 + 60 crosses the threshold of 100 for March.
      const second = await placeOrder(company);
      expect(second.body.result.isError).toBeFalsy();
      rows = await outboxRows(company.user.orgId);
      expect(rows).toHaveLength(3);
      const thresholdRows = rows.filter(
        (row) => row.event_type === "sales.threshold_reached",
      );
      expect(thresholdRows).toHaveLength(1);
      expect(thresholdRows[0]!.payload).toEqual({
        month: "2026-03",
        total: 120,
        threshold: 100,
      });

      // A later order in the same month cannot fire the threshold again.
      const third = await placeOrder(company);
      expect(third.body.result.isError).toBeFalsy();
      rows = await outboxRows(company.user.orgId);
      expect(rows).toHaveLength(4);
      expect(
        rows.filter((row) => row.event_type === "sales.threshold_reached"),
      ).toHaveLength(1);

      // A rolled-back order writes no outbox row.
      const before = rows.length;
      const failed = await callTool(company.token, "create_order", {
        customer_email: company.customerEmail,
        order_date: "2026-03-11",
        items: [{ product_name: "No such product", quantity: 1 }],
      });
      expect(failed.body.result.isError).toBeTruthy();
      expect(await outboxRows(company.user.orgId)).toHaveLength(before);
    } finally {
      await company.cleanup();
    }
  }, 180_000);

  it("serves events/list and replays occurrences through events/poll with cursors", async () => {
    const company = await createEventCompany("Poll", 100);
    try {
      const listed = await callMcp(
        company.token,
        "events/list",
        {},
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(listed.body.error).toBeUndefined();
      const listedResult = listed.body.result as unknown as {
        events: Array<{ name: string; delivery: string[] }>;
      };
      const events = listedResult.events;
      expect(events.map((event) => event.name)).toEqual([
        "order.created",
        "sales.threshold_reached",
      ]);
      expect(events[0]!.delivery).toEqual(["poll", "webhook"]);

      const initial = await callMcp(
        company.token,
        "events/poll",
        { name: "order.created", arguments: {}, cursor: null },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(initial.body.error).toBeUndefined();
      const initialResult = initial.body.result as unknown as {
        events: unknown[];
        cursor: string;
      };
      expect(initialResult.events).toEqual([]);
      const startCursor = initialResult.cursor;
      expect(startCursor.length).toBeGreaterThan(0);

      const created = await createDirectOrder(company);
      const orderId = created.orderId;

      const polled = await callMcp(
        company.token,
        "events/poll",
        { name: "order.created", arguments: {}, cursor: startCursor },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(polled.body.error).toBeUndefined();
      const polledResult = polled.body.result as unknown as {
        events: Array<{
          eventId: string;
          name: string;
          data: Record<string, unknown>;
        }>;
        cursor: string;
      };
      const polledEvents = polledResult.events;
      expect(polledEvents).toHaveLength(1);
      expect(polledEvents[0]).toMatchObject({
        name: "order.created",
        data: { orderId, total: 60 },
      });

      // Polling again from the returned cursor yields nothing new.
      const again = await callMcp(
        company.token,
        "events/poll",
        {
          name: "order.created",
          arguments: {},
          cursor: polledResult.cursor,
        },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(
        (again.body.result as unknown as { events: unknown[] }).events,
      ).toEqual([]);

      // Example reaction flow: the event leads the model to widget-backed
      // tools, and the skill explains the report-task/widget steps.
      const listedTools = await callMcp(company.token, "tools/list", {});
      const tools = (
        listedTools.body.result as unknown as {
          tools: Array<{
            name: string;
            _meta?: { ui?: { resourceUri?: string } };
          }>;
        }
      ).tools;
      const widgetUri = (name: string) =>
        tools.find((tool) => tool.name === name)?._meta?.ui?.resourceUri;

      expect(widgetUri("generate_sales_report")).toBe(
        "ui://widgets/task-status.html",
      );
      expect(widgetUri("get_sales_summary")).toBe(
        "ui://widgets/sales-chart.html",
      );
      expect(widgetUri("list_orders")).toBe(
        "ui://widgets/orders-table.html",
      );

      const summary = await callTool(company.token, "get_sales_summary", {
        groupBy: "month",
        limit: 12,
      });
      expect(summary.body.result.isError).toBeFalsy();
      expect(summary.body.result.structuredContent).toMatchObject({
        groupBy: "month",
      });

      const skill = await callMcp(company.token, "resources/read", {
        uri: "skill://monthly-sales-review/SKILL.md",
      });
      const skillText = (skill.body.result.contents ?? [])
        .map((part) => part.text ?? "")
        .join("\n");
      expect(skillText).toContain("Reacting to events");
      expect(skillText).toContain("sales.threshold_reached");
      expect(skillText).toContain("generate_sales_report");
      expect(skillText).toContain("list_orders");

      // Another company cannot see this company's outbox rows through RLS.
      const other = await createEventCompany("PollOther", 100);
      try {
        const leaked = await forTenant(
          env,
          other.user.orgId,
          async (client) => {
            const { rows } = await client.query<{ n: number }>(
              "SELECT count(*)::int AS n FROM event_outbox WHERE org_id = $1",
              [company.user.orgId],
            );
            return rows[0]!.n;
          },
        );
        expect(leaked).toBe(0);

        // Even through the fallback tool, company B sees none of A's events.
        const ownRecent = await callTool(company.token, "list_recent_events", {});
        expect(ownRecent.body.result.isError).toBeFalsy();
        const ownRecentResult = ownRecent.body.result
          .structuredContent as unknown as {
          events: Array<{ eventId: string; name: string; data: Record<string, unknown> }>;
          count: number;
        };
        expect(ownRecentResult.count).toBe(1);
        expect(ownRecentResult.events[0]).toMatchObject({
          name: "order.created",
          data: { orderId },
        });

        // Reading the same outbox again returns unique eventIds, no copies.
        const ownRecentAgain = await callTool(
          company.token,
          "list_recent_events",
          { event_name: "order.created" },
        );
        const ownRecentAgainResult = ownRecentAgain.body.result
          .structuredContent as unknown as {
          events: Array<{ eventId: string }>;
          count: number;
        };
        expect(ownRecentAgainResult.count).toBe(1);
        expect(
          new Set(ownRecentAgainResult.events.map((event) => event.eventId)).size,
        ).toBe(ownRecentAgainResult.events.length);

        const otherRecent = await callTool(other.token, "list_recent_events", {});
        expect(otherRecent.body.result.isError).toBeFalsy();
        const otherRecentResult = otherRecent.body.result
          .structuredContent as unknown as {
          events: Array<{ eventId: string; data: Record<string, unknown> }>;
          count: number;
        };
        expect(otherRecentResult.count).toBe(0);
        expect(otherRecentResult.events).toEqual([]);
      } finally {
        await other.cleanup();
      }
    } finally {
      await company.cleanup();
    }
  }, 180_000);

  it("delivers only to same-company subscribers and ignores duplicate queue delivery", async () => {
    const companyA = await createEventCompany("WebhookA", 100);
    const companyB = await createEventCompany("WebhookB", 100);
    try {
      const secret = `whsec_${btoa("b".repeat(32))}`;
      const urlA = `https://hooks.example.com/events/a-${crypto.randomUUID()}`;
      const urlB = `https://hooks.example.com/events/b-${crypto.randomUUID()}`;

      const subscribeA = await callMcp(
        companyA.token,
        "events/subscribe",
        {
          name: "order.created",
          arguments: {},
          delivery: { mode: "webhook", url: urlA, secret },
          cursor: null,
        },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(subscribeA.body.error).toBeUndefined();
      const subscriptionA = (
        subscribeA.body.result as unknown as { id: string }
      ).id;
      expect(subscriptionA).toMatch(/^sub_/);

      const subscribeB = await callMcp(
        companyB.token,
        "events/subscribe",
        {
          name: "order.created",
          arguments: {},
          delivery: { mode: "webhook", url: urlB, secret },
          cursor: null,
        },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(subscribeB.body.error).toBeUndefined();

      const calls: Array<{ url: string; init: RequestInit }> = [];
      const fakeFetch = (async (
        url: string | URL | Request,
        init?: RequestInit,
      ) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(null, { status: 200 });
      }) as typeof fetch;

      const createdA = await createDirectOrder(companyA);
      const orderA = createdA.orderId;
      const rowsA = await outboxRows(companyA.user.orgId, "order.created");
      const eventA = rowsA[rowsA.length - 1]!;
      const messageA = buildEventQueueMessage(
        tenantEnvelope(companyA.tenant, eventA.request_id),
        eventA.id,
      );

      const batchA = makeBatch(EVENT_QUEUE_NAME, [messageA]);
      await handleEventQueueBatch(batchA, env, { fetchImpl: fakeFetch });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url).toBe(urlA);
      const headersA = calls[0]!.init.headers as Record<string, string>;
      expect(headersA["X-MCP-Subscription-Id"]).toBe(subscriptionA);
      expect(headersA["webhook-signature"]).toMatch(/^v1,/);
      const bodyA = JSON.parse(String(calls[0]!.init.body));
      expect(bodyA).toMatchObject({
        eventId: eventA.event_id,
        name: "order.created",
        data: { orderId: orderA, total: 60 },
      });

      const dispatched = await outboxRows(companyA.user.orgId, "order.created");
      expect(dispatched[0]!.dispatched_at).not.toBeNull();

      // The same queue message again is acknowledged without another send.
      await handleEventQueueBatch(
        makeBatch(EVENT_QUEUE_NAME, [messageA]),
        env,
        { fetchImpl: fakeFetch },
      );
      expect(calls).toHaveLength(1);

      // The fallback tool still shows exactly one occurrence for that event.
      const recentA = await callTool(companyA.token, "list_recent_events", {
        event_name: "order.created",
      });
      expect(recentA.body.result.isError).toBeFalsy();
      const recentAResult = recentA.body.result
        .structuredContent as unknown as {
        events: Array<{ eventId: string; name: string; data: Record<string, unknown> }>;
        count: number;
      };
      expect(recentAResult.count).toBe(1);
      expect(recentAResult.events[0]).toMatchObject({
        eventId: eventA.event_id,
        name: "order.created",
        data: { orderId: orderA },
      });

      // Company B's event reaches only B's subscriber.
      await createDirectOrder(companyB);
      const rowsB = await outboxRows(companyB.user.orgId, "order.created");
      const eventB = rowsB[0]!;
      await handleEventQueueBatch(
        makeBatch(EVENT_QUEUE_NAME, [
          buildEventQueueMessage(
            tenantEnvelope(companyB.tenant, eventB.request_id),
            eventB.id,
          ),
        ]),
        env,
        { fetchImpl: fakeFetch },
      );
      expect(calls).toHaveLength(2);
      expect(calls[1]!.url).toBe(urlB);
    } finally {
      await companyA.cleanup();
      await companyB.cleanup();
    }
  }, 180_000);

  it("drops a removed subscriber and records the threshold state on dispatch", async () => {
    const owner = await createEventCompany("RemovedOwner", 100);
    const memberUser = await createUser(`Removed Member ${crypto.randomUUID().slice(0, 6)}`);
    try {
      await addMember(owner.user.orgId, memberUser.id, "admin");
      const memberToken = await mintToken(memberUser, { orgId: owner.user.orgId });
      const secret = `whsec_${btoa("c".repeat(32))}`;
      const memberUrl = `https://hooks.example.com/events/member-${crypto.randomUUID()}`;
      const ownerUrl = `https://hooks.example.com/events/owner-${crypto.randomUUID()}`;

      const memberSub = await callMcp(
        memberToken,
        "events/subscribe",
        {
          name: "order.created",
          arguments: {},
          delivery: { mode: "webhook", url: memberUrl, secret },
          cursor: null,
        },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(memberSub.body.error).toBeUndefined();

      const thresholdSub = await callMcp(
        owner.token,
        "events/subscribe",
        {
          name: "sales.threshold_reached",
          arguments: {},
          delivery: { mode: "webhook", url: ownerUrl, secret },
          cursor: null,
        },
        1,
        { modern: true, capabilities: EVENTS_CAPABILITIES },
      );
      expect(thresholdSub.body.error).toBeUndefined();

      await removeMember(owner.user.orgId, memberUser.id);

      // First order 60, second order 60 crosses 100.
      await createDirectOrder(owner);
      await createDirectOrder(owner);

      const calls: Array<{ url: string; init: RequestInit }> = [];
      const fakeFetch = (async (
        url: string | URL | Request,
        init?: RequestInit,
      ) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(null, { status: 200 });
      }) as typeof fetch;

      const orderRows = await outboxRows(owner.user.orgId, "order.created");
      const latestOrder = orderRows[orderRows.length - 1]!;
      await handleEventQueueBatch(
        makeBatch(EVENT_QUEUE_NAME, [
          buildEventQueueMessage(
            tenantEnvelope(owner.tenant, latestOrder.request_id),
            latestOrder.id,
          ),
        ]),
        env,
        { fetchImpl: fakeFetch },
      );
      // The removed member's subscription was dropped before delivery.
      expect(calls.some((call) => call.url === memberUrl)).toBe(false);

      const remaining = await eventsStateFor(owner.tenant).listWebhookSubscriptions();
      expect(remaining.every((subscription) => subscription.userId !== memberUser.id)).toBe(true);

      const thresholdRows = await outboxRows(
        owner.user.orgId,
        "sales.threshold_reached",
      );
      expect(thresholdRows).toHaveLength(1);
      const thresholdRow = thresholdRows[0]!;
      await handleEventQueueBatch(
        makeBatch(EVENT_QUEUE_NAME, [
          buildEventQueueMessage(
            tenantEnvelope(owner.tenant, thresholdRow.request_id),
            thresholdRow.id,
          ),
        ]),
        env,
        { fetchImpl: fakeFetch },
      );
      expect(calls.some((call) => call.url === ownerUrl)).toBe(true);
      expect(
        await eventsStateFor(owner.tenant).getLastThresholdSent("2026-03"),
      ).toBe(100);
    } finally {
      await owner.cleanup();
    }
  }, 180_000);

  it("refuses to deliver an event after the originating user is removed", async () => {
    const company = await createEventCompany("RemovedOriginator", 100);
    try {
      await createDirectOrder(company);
      const rows = await outboxRows(company.user.orgId, "order.created");
      const latest = rows[rows.length - 1]!;
      expect(latest.dispatched_at).toBeNull();

      await removeMember(company.user.orgId, company.user.id);

      const calls: Array<{ url: string }> = [];
      const fakeFetch = (async (url: string | URL | Request) => {
        calls.push({ url: String(url) });
        return new Response(null, { status: 200 });
      }) as typeof fetch;
      const batch = makeBatch(EVENT_QUEUE_NAME, [
        buildEventQueueMessage(
          tenantEnvelope(company.tenant, latest.request_id),
          latest.id,
        ),
      ]);
      await handleEventQueueBatch(batch, env, { fetchImpl: fakeFetch });
      expect(calls).toHaveLength(0);

      const after = await outboxRows(company.user.orgId, "order.created");
      expect(after.find((row) => row.id === latest.id)?.dispatched_at).toBeNull();
    } finally {
      await company.cleanup();
    }
  }, 180_000);
});
