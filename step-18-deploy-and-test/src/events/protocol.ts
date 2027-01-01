import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Tenant } from "../tenant";
import { withTenant } from "../tenant-db";
import {
  outboxEventOccurrence,
  selectCurrentEventSeq,
  selectEventsAfterCursor,
} from "./outbox";
import {
  EVENT_DEFINITIONS,
  EVENT_NAMES,
  eventSubscriptionArgumentsSchema,
  type EventName,
} from "./schema";
import { eventsStateFor, validWebhookSecret } from "./state";
import { validateWebhookUrl } from "./url";

/**
 * Custom JSON-RPC handlers for the MCP Events extension
 * (`io.modelcontextprotocol/events`): discovery, poll and webhook subscribe.
 *
 * The pinned MCP SDK 2.4.0 has no typed Events methods, so these are
 * registered the same way as tasks/get and tasks/cancel in src/server.ts.
 * The company always comes from the per-request tenant built from the verified
 * token; no events/* parameter can name a company or user.
 */

const EVENTS_NOT_FOUND = -32023;
const EVENTS_FORBIDDEN = -32024;
const EVENTS_UNSUPPORTED = -32026;

export const EVENT_POLL_DEFAULT_MS = 15_000;
export const EVENT_POLL_MAX_EVENTS_DEFAULT = 50;
export const EVENT_POLL_MAX_EVENTS_LIMIT = 100;

const eventNameSchema = z.enum(EVENT_NAMES);
const eventCursorSchema = z.string().min(1).max(500);

export const eventsListInput = z.strictObject({
  cursor: z.string().max(500).optional(),
});

export const eventsPollInput = z.strictObject({
  name: eventNameSchema,
  arguments: eventSubscriptionArgumentsSchema.optional(),
  cursor: eventCursorSchema.nullable().optional(),
  maxAgeMs: z
    .number()
    .int()
    .nonnegative()
    .max(30 * 24 * 60 * 60 * 1000)
    .optional(),
  maxEvents: z.number().int().min(1).max(EVENT_POLL_MAX_EVENTS_LIMIT).optional(),
});

export const eventsSubscribeInput = z.strictObject({
  name: eventNameSchema,
  arguments: eventSubscriptionArgumentsSchema.optional(),
  delivery: z.strictObject({
    mode: z.literal("webhook").optional(),
    url: z.string().min(1).max(2048),
    secret: z.string().min(1).max(1000),
  }),
  cursor: eventCursorSchema.nullable().optional(),
  maxAgeMs: z
    .number()
    .int()
    .nonnegative()
    .max(30 * 24 * 60 * 60 * 1000)
    .optional(),
  ttlMs: z
    .number()
    .int()
    .min(60_000)
    .max(24 * 60 * 60 * 1000)
    .nullable()
    .optional(),
});

export const eventsUnsubscribeInput = z.strictObject({
  name: eventNameSchema,
  arguments: eventSubscriptionArgumentsSchema.optional(),
  delivery: z.strictObject({
    url: z.string().min(1).max(2048),
  }),
});

export type EventsListParams = z.infer<typeof eventsListInput>;
export type EventsPollParams = z.infer<typeof eventsPollInput>;
export type EventsSubscribeParams = z.infer<typeof eventsSubscribeInput>;
export type EventsUnsubscribeParams = z.infer<typeof eventsUnsubscribeInput>;

export type EventPollResult = {
  resultType: "complete";
  events: Array<ReturnType<typeof outboxEventOccurrence>>;
  cursor: string;
  truncated: boolean;
  hasMore: boolean;
  nextPollMs: number;
};

function encodeCursor(seq: string): string {
  const raw = btoa(`evt:${seq}`);
  return raw.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeCursor(cursor: string): string {
  try {
    const normalised = cursor.replaceAll("-", "+").replaceAll("_", "/");
    const padded = normalised.padEnd(
      normalised.length + ((4 - (normalised.length % 4)) % 4),
      "=",
    );
    const decoded = atob(padded);
    if (!decoded.startsWith("evt:")) throw new Error("bad prefix");
    const seq = decoded.slice("evt:".length);
    if (!/^\d+$/.test(seq)) throw new Error("bad sequence");
    return seq;
  } catch {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      "Invalid events/poll cursor.",
    );
  }
}

async function currentCursor(
  env: Env,
  tenant: Tenant,
  name: EventName,
): Promise<string> {
  const seq = await withTenant(env, tenant, (client, orgId) =>
    selectCurrentEventSeq(client, orgId, name),
  );
  return encodeCursor(seq);
}

/** `events/list`: return the two event descriptors. */
export function listEvents() {
  return {
    resultType: "complete" as const,
    events: EVENT_DEFINITIONS.map((event) => ({
      name: event.name,
      title: event.title,
      description: event.description,
      delivery: [...event.delivery],
      inputSchema: event.inputSchema,
      payloadSchema: event.payloadSchema,
    })),
  };
}

/** `events/poll`: read occurrences after the client's cursor. */
export async function pollEvents(
  env: Env,
  tenant: Tenant,
  input: EventsPollParams,
): Promise<EventPollResult> {
  const name = input.name;
  const requestedCursor = input.cursor ?? null;

  if (requestedCursor === null) {
    // A null cursor means "start from now": return no old events, only the
    // current watermark for subsequent polls.
    return {
      resultType: "complete",
      events: [],
      cursor: await currentCursor(env, tenant, name),
      truncated: false,
      hasMore: false,
      nextPollMs: EVENT_POLL_DEFAULT_MS,
    };
  }

  const afterSeq = decodeCursor(requestedCursor);
  const limit = input.maxEvents ?? EVENT_POLL_MAX_EVENTS_DEFAULT;
  const floor =
    input.maxAgeMs !== undefined ? Date.now() - input.maxAgeMs : null;

  const result = await withTenant(env, tenant, async (client, orgId) => {
    const rows = await selectEventsAfterCursor(
      client,
      orgId,
      name,
      afterSeq,
      Math.min(limit + 1, EVENT_POLL_MAX_EVENTS_LIMIT + 1),
    );
    const events: EventPollResult["events"] = [];
    let cursorSeq = afterSeq;
    let truncated = false;
    let hasMore = false;

    for (const row of rows) {
      if (floor !== null && Date.parse(row.occurredAt) < floor) {
        // The client's cursor fell before maxAgeMs; skip the stale rows and
        // advance the watermark so the gap is reported once.
        truncated = true;
        cursorSeq = row.seq;
        continue;
      }
      if (events.length >= limit) {
        hasMore = true;
        break;
      }
      events.push(outboxEventOccurrence(row));
      cursorSeq = row.seq;
    }

    return { events, cursorSeq, truncated, hasMore };
  });

  return {
    resultType: "complete",
    events: result.events,
    cursor: encodeCursor(result.cursorSeq),
    truncated: result.truncated,
    hasMore: result.hasMore,
    nextPollMs: EVENT_POLL_DEFAULT_MS,
  };
}

/** `events/subscribe`: register or refresh an authenticated webhook. */
export async function subscribeToEvent(
  env: Env,
  tenant: Tenant,
  input: EventsSubscribeParams,
) {
  if (input.delivery.mode !== undefined && input.delivery.mode !== "webhook") {
    throw new ProtocolError(
      EVENTS_UNSUPPORTED,
      "Unsupported",
      { feature: "deliveryMode", value: input.delivery.mode },
    );
  }
  if (!tenant.userId) {
    throw new ProtocolError(EVENTS_FORBIDDEN, "Forbidden");
  }

  const urlCheck = validateWebhookUrl(input.delivery.url);
  if (!urlCheck.ok) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, urlCheck.reason);
  }
  if (!validWebhookSecret(input.delivery.secret)) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      "Webhook secret must be whsec_ followed by base64 of 24 to 64 random bytes.",
    );
  }

  const state = eventsStateFor(tenant);
  const result = await state.upsertWebhookSubscription({
    userId: tenant.userId,
    eventName: input.name,
    arguments: input.arguments,
    url: urlCheck.url.href,
    secret: input.delivery.secret,
    ttlMs: input.ttlMs,
  });
  if (!result.ok) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, result.error);
  }

  const cursor =
    input.cursor ?? (await currentCursor(env, tenant, input.name));

  return {
    resultType: "complete" as const,
    id: result.subscription.id,
    refreshBefore:
      result.subscription.refreshBefore === null
        ? null
        : new Date(result.subscription.refreshBefore).toISOString(),
    cursor,
    truncated: false,
  };
}

/** `events/unsubscribe`: remove a webhook subscription by its key. */
export async function unsubscribeFromEvent(
  env: Env,
  tenant: Tenant,
  input: EventsUnsubscribeParams,
) {
  const urlCheck = validateWebhookUrl(input.delivery.url);
  if (!urlCheck.ok) {
    throw new ProtocolError(ProtocolErrorCode.InvalidParams, urlCheck.reason);
  }
  const removed = await eventsStateFor(tenant).removeWebhookSubscription({
    userId: tenant.userId,
    eventName: input.name,
    arguments: input.arguments,
    url: urlCheck.url.href,
  });
  if (!removed) {
    throw new ProtocolError(EVENTS_NOT_FOUND, "NotFound", {
      kind: "subscription",
    });
  }
  return { resultType: "complete" as const };
}

export { EVENTS_FORBIDDEN, EVENTS_NOT_FOUND, EVENTS_UNSUPPORTED };
