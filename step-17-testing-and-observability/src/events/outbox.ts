import type { Client } from "pg";
import type { Tenant } from "../tenant";
import { listAllTenants } from "../tenant";
import { withSpan } from "../observability";
import { withTenant, type TenantDatabases } from "../tenant-db";
import {
  buildEventQueueMessage,
  EVENT_QUEUE_NAME,
  eventEnvelopeSchema,
  type EventEnvelope,
} from "./messages";
import {
  ORDER_CREATED_EVENT,
  SALES_THRESHOLD_REACHED_EVENT,
  orderCreatedPayloadSchema,
  salesThresholdReachedPayloadSchema,
  type EventName,
  type EventOccurrence,
  type OrderCreatedPayload,
  type SalesThresholdReachedPayload,
} from "./schema";

/**
 * Transactional outbox for MCP Events.
 *
 * Every row is written in the same tenant transaction as the business change
 * (see src/sales/create-order.ts). Publishing happens after commit: a queue
 * message names only the outbox row and its tenant envelope, and the consumer
 * loads the row under row-level security. A send failure leaves queued_at
 * NULL so the next publish or the scheduled sweeper retries it.
 */

export type EventOutboxEnv = TenantDatabases & {
  EVENTS_QUEUE: Queue;
};

export type EventOutboxSweepEnv = EventOutboxEnv & {
  AUTH_DB: D1Database;
};

const EVENT_COLUMNS = `
  id,
  seq::text AS seq,
  org_id AS "orgId",
  event_type AS "eventType",
  event_id AS "eventId",
  dedupe_key AS "dedupeKey",
  payload,
  user_id AS "userId",
  request_id AS "requestId",
  occurred_at AS "occurredAt",
  queued_at AS "queuedAt",
  dispatched_at AS "dispatchedAt"`;

type RawOutboxRow = {
  id: string;
  seq: string;
  orgId: string;
  eventType: string;
  eventId: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  userId: string;
  requestId: string;
  occurredAt: Date | string;
  queuedAt: Date | string | null;
  dispatchedAt: Date | string | null;
};

export type OutboxEvent = {
  id: string;
  seq: string;
  orgId: string;
  eventType: EventName;
  eventId: string;
  dedupeKey: string;
  payload: Record<string, unknown>;
  envelope: EventEnvelope;
  occurredAt: string;
  queuedAt: string | null;
  dispatchedAt: string | null;
};

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: RawOutboxRow): OutboxEvent {
  return {
    id: row.id,
    seq: String(row.seq),
    orgId: row.orgId,
    eventType: row.eventType as EventName,
    eventId: row.eventId,
    dedupeKey: row.dedupeKey,
    payload: row.payload,
    envelope: {
      orgId: row.orgId,
      userId: row.userId,
      requestId: row.requestId,
    },
    occurredAt: iso(row.occurredAt) ?? new Date().toISOString(),
    queuedAt: iso(row.queuedAt),
    dispatchedAt: iso(row.dispatchedAt),
  };
}

export const MONTH_REVENUE_QUERY = `
  SELECT COALESCE(SUM(oi.quantity * oi.unit_price), 0)::numeric(14, 2)::float8 AS total
    FROM order_items oi
    JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
   WHERE o.org_id = $1
     AND o.order_date >= $2::date
     AND o.order_date < $3::date`;

export const INSERT_EVENT_QUERY = `
  INSERT INTO event_outbox
    (org_id, event_type, event_id, dedupe_key, payload, user_id, request_id)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
  ON CONFLICT (org_id, event_type, dedupe_key) DO NOTHING
  RETURNING ${EVENT_COLUMNS}`;

export const SELECT_EVENT_BY_ID_QUERY = `
  SELECT ${EVENT_COLUMNS}
    FROM event_outbox
   WHERE org_id = $1 AND id = $2`;

export const SELECT_PENDING_EVENTS_QUERY = `
  SELECT ${EVENT_COLUMNS}
    FROM event_outbox
   WHERE org_id = $1
     AND queued_at IS NULL
     AND dispatched_at IS NULL
   ORDER BY seq
   LIMIT $2`;

export const MARK_EVENT_QUEUED_QUERY = `
  UPDATE event_outbox
     SET queued_at = now()
   WHERE org_id = $1
     AND id = ANY($2::uuid[])
     AND queued_at IS NULL`;

export const MARK_EVENT_DISPATCHED_QUERY = `
  UPDATE event_outbox
     SET dispatched_at = now()
   WHERE org_id = $1
     AND id = $2
     AND dispatched_at IS NULL
  RETURNING id`;

export const SELECT_EVENTS_AFTER_CURSOR_QUERY = `
  SELECT ${EVENT_COLUMNS}
    FROM event_outbox
   WHERE org_id = $1
     AND event_type = $2
     AND seq > $3::bigint
   ORDER BY seq ASC
   LIMIT $4`;

export const SELECT_CURRENT_EVENT_SEQ_QUERY = `
  SELECT COALESCE(MAX(seq), 0)::text AS seq
    FROM event_outbox
   WHERE org_id = $1
     AND event_type = $2`;

export const SELECT_RECENT_EVENTS_QUERY = `
  SELECT ${EVENT_COLUMNS}
    FROM event_outbox
   WHERE org_id = $1
     AND ($2::text IS NULL OR event_type = $2)
   ORDER BY seq DESC
   LIMIT $3`;

export function orderCreatedEventId(orgId: string, orderId: string): string {
  return `${ORDER_CREATED_EVENT}:${orgId}:${orderId}`;
}

export function salesThresholdEventId(
  orgId: string,
  month: string,
  threshold: number,
): string {
  return `${SALES_THRESHOLD_REACHED_EVENT}:${orgId}:${month}:${threshold.toFixed(2)}`;
}

/** First day and exclusive next-month first day for a YYYY-MM month. */
export function monthBounds(month: string): {
  start: string;
  endExclusive: string;
} {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    throw new Error(`Invalid event month: ${month}`);
  }
  const [year, monthNumber] = month.split("-").map(Number);
  const start = `${month}-01`;
  const endExclusive = new Date(Date.UTC(year!, monthNumber!, 1))
    .toISOString()
    .slice(0, 10);
  return { start, endExclusive };
}

/** Month-to-date sales total for one company, before the new order. */
export async function readMonthRevenue(
  client: Client,
  orgId: string,
  month: string,
): Promise<number> {
  const { start, endExclusive } = monthBounds(month);
  const { rows } = await client.query<{ total: number }>(MONTH_REVENUE_QUERY, [
    orgId,
    start,
    endExclusive,
  ]);
  return Math.round(Number(rows[0]?.total ?? 0) * 100) / 100;
}

function assertEnvelopeOrg(envelope: EventEnvelope, orgId: string): void {
  const parsed = eventEnvelopeSchema.parse(envelope);
  if (parsed.orgId !== orgId) {
    throw new Error("The event envelope does not belong to this company.");
  }
}

/**
 * Insert `order.created` in the caller's open transaction. The caller has
 * already inserted the order and its lines; a rollback removes both.
 */
export async function insertOrderCreatedEvent(
  client: Client,
  orgId: string,
  envelope: EventEnvelope,
  payload: OrderCreatedPayload,
): Promise<OutboxEvent | null> {
  assertEnvelopeOrg(envelope, orgId);
  const validPayload = orderCreatedPayloadSchema.parse(payload);
  const eventId = orderCreatedEventId(orgId, validPayload.orderId);
  const { rows } = await client.query<RawOutboxRow>(INSERT_EVENT_QUERY, [
    orgId,
    ORDER_CREATED_EVENT,
    eventId,
    validPayload.orderId,
    JSON.stringify(validPayload),
    envelope.userId,
    envelope.requestId,
  ]);
  return rows[0] ? mapRow(rows[0]) : null;
}

/**
 * Insert `sales.threshold_reached` in the caller's open transaction. The
 * unique (org_id, event_type, dedupe_key) constraint makes a repeated crossing
 * for the same company/month/threshold a no-op, so the event fires once.
 */
export async function insertSalesThresholdEvent(
  client: Client,
  orgId: string,
  envelope: EventEnvelope,
  payload: SalesThresholdReachedPayload,
): Promise<OutboxEvent | null> {
  assertEnvelopeOrg(envelope, orgId);
  const validPayload = salesThresholdReachedPayloadSchema.parse(payload);
  const eventId = salesThresholdEventId(
    orgId,
    validPayload.month,
    validPayload.threshold,
  );
  const dedupeKey = `${validPayload.month}:${validPayload.threshold.toFixed(2)}`;
  const { rows } = await client.query<RawOutboxRow>(INSERT_EVENT_QUERY, [
    orgId,
    SALES_THRESHOLD_REACHED_EVENT,
    eventId,
    dedupeKey,
    JSON.stringify(validPayload),
    envelope.userId,
    envelope.requestId,
  ]);
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function readOutboxEventById(
  client: Client,
  orgId: string,
  outboxId: string,
): Promise<OutboxEvent | null> {
  const { rows } = await client.query<RawOutboxRow>(
    SELECT_EVENT_BY_ID_QUERY,
    [orgId, outboxId],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

/** Convert an outbox row to the event occurrence a client receives. */
export function outboxEventOccurrence(event: OutboxEvent): EventOccurrence {
  return {
    eventId: event.eventId,
    name: event.eventType,
    timestamp: event.occurredAt,
    data: event.payload,
  };
}

export async function markEventDispatched(
  client: Client,
  orgId: string,
  outboxId: string,
): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    MARK_EVENT_DISPATCHED_QUERY,
    [orgId, outboxId],
  );
  return rows.length > 0;
}

/**
 * Send every not-yet-queued outbox row for one company to the events queue.
 * A failed send is logged and swallowed: the tool call that committed the
 * business change must still return success, and the row stays queued_at NULL
 * for the next attempt or the scheduled sweeper.
 */
export async function publishPendingOutboxForTenant(
  env: EventOutboxEnv,
  tenant: Tenant,
): Promise<{ queued: number }> {
  const pending = await withTenant(env, tenant, async (client, orgId) => {
    const { rows } = await client.query<RawOutboxRow>(
      SELECT_PENDING_EVENTS_QUERY,
      [orgId, 50],
    );
    return rows.map(mapRow);
  });
  if (pending.length === 0) return { queued: 0 };

  try {
    await withSpan(
      "queue.send",
      {
        "messaging.system": "cloudflare_queues",
        "messaging.destination.name": EVENT_QUEUE_NAME,
        "messaging.batch.message_count": pending.length,
        "tenant.org_id": tenant.orgId,
      },
      () =>
        env.EVENTS_QUEUE.sendBatch(
          pending.map((event) => ({
            body: buildEventQueueMessage(event.envelope, event.id),
          })),
        ),
    );
  } catch (error) {
    console.warn(
      `org:${tenant.orgId}: event outbox send failed; rows stay pending for retry (${error instanceof Error ? error.name : "unknown error"}).`,
    );
    return { queued: 0 };
  }

  await withTenant(
    env,
    tenant,
    async (client, orgId) => {
      await client.query(MARK_EVENT_QUEUED_QUERY, [
        orgId,
        pending.map((event) => event.id),
      ]);
    },
    { readOnly: false },
  );
  return { queued: pending.length };
}

/**
 * Scheduled sweep over every company: retries outbox rows whose queue send
 * failed after the original request committed. Each company is handled
 * through its own tenant transaction, so one company's error never blocks the
 * rest and row-level security stays in force.
 */
export async function flushPendingOutboxForAllTenants(
  env: EventOutboxSweepEnv,
): Promise<{ companies: number; queued: number }> {
  const tenants = await listAllTenants(env.AUTH_DB);
  let queued = 0;
  let companies = 0;
  for (const tenant of tenants) {
    companies += 1;
    try {
      const result = await publishPendingOutboxForTenant(env, tenant);
      queued += result.queued;
    } catch (error) {
      console.warn(
        `org:${tenant.orgId}: event outbox sweep failed (${error instanceof Error ? error.name : "unknown error"}).`,
      );
    }
  }
  return { companies, queued };
}

export async function selectEventsAfterCursor(
  client: Client,
  orgId: string,
  eventType: EventName,
  afterSeq: string,
  limit: number,
): Promise<OutboxEvent[]> {
  const { rows } = await client.query<RawOutboxRow>(
    SELECT_EVENTS_AFTER_CURSOR_QUERY,
    [orgId, eventType, afterSeq, limit],
  );
  return rows.map(mapRow);
}

export async function selectCurrentEventSeq(
  client: Client,
  orgId: string,
  eventType: EventName,
): Promise<string> {
  const { rows } = await client.query<{ seq: string }>(
    SELECT_CURRENT_EVENT_SEQ_QUERY,
    [orgId, eventType],
  );
  return String(rows[0]?.seq ?? "0");
}

/**
 * Newest-first outbox rows for the fallback tool. `eventType` is an optional
 * filter; RLS still limits every row to the caller's company.
 */
export async function selectRecentOutboxEvents(
  client: Client,
  orgId: string,
  eventType: EventName | null,
  limit: number,
): Promise<OutboxEvent[]> {
  const { rows } = await client.query<RawOutboxRow>(
    SELECT_RECENT_EVENTS_QUERY,
    [orgId, eventType, limit],
  );
  return rows.map(mapRow);
}
