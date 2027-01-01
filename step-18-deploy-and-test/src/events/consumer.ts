import type { Client } from "pg";
import { resolveBackgroundTenant, type TenantEnvelope } from "../tenant";
import { withTenant } from "../tenant-db";
import {
  EVENT_DLQ_NAME,
  EVENT_QUEUE_NAME,
  eventQueueMessageSchema,
} from "./messages";
import {
  markEventDispatched,
  outboxEventOccurrence,
  readOutboxEventById,
  type OutboxEvent,
} from "./outbox";
import {
  ORDER_CREATED_EVENT,
  SALES_THRESHOLD_REACHED_EVENT,
  orderCreatedPayloadSchema,
  salesThresholdReachedPayloadSchema,
  type EventOccurrence,
} from "./schema";
import { eventsStateFor, type WebhookSubscription } from "./state";
import { deliverWebhookEvent, type WebhookFetch } from "./webhook";

/**
 * Queue consumer for MCP event fan-out.
 *
 * A message carries the step 7 tenant envelope and an outbox row id. The
 * consumer re-checks the originating authority in D1, loads the row under
 * row-level security, then sends the event only to webhook subscribers in
 * that same company. Each subscriber's current membership is re-checked
 * before delivery; a removed subscriber is dropped and terminated.
 *
 * Duplicate queue delivery is harmless: a row already marked dispatched is
 * acknowledged without sending again, and every redelivery keeps the same
 * eventId so clients can deduplicate at-least-once delivery.
 */

export type EventConsumerOptions = {
  fetchImpl?: WebhookFetch;
};

type ParsedEvent =
  | { type: typeof ORDER_CREATED_EVENT; occurrence: EventOccurrence }
  | {
      type: typeof SALES_THRESHOLD_REACHED_EVENT;
      occurrence: EventOccurrence;
      month: string;
      threshold: number;
    };

function parseOutboxEvent(event: OutboxEvent): ParsedEvent | null {
  if (event.eventType === ORDER_CREATED_EVENT) {
    const payload = orderCreatedPayloadSchema.safeParse(event.payload);
    if (!payload.success) return null;
    return {
      type: ORDER_CREATED_EVENT,
      occurrence: {
        eventId: event.eventId,
        name: ORDER_CREATED_EVENT,
        timestamp: event.occurredAt,
        data: payload.data,
      },
    };
  }
  if (event.eventType === SALES_THRESHOLD_REACHED_EVENT) {
    const payload = salesThresholdReachedPayloadSchema.safeParse(event.payload);
    if (!payload.success) return null;
    return {
      type: SALES_THRESHOLD_REACHED_EVENT,
      occurrence: {
        eventId: event.eventId,
        name: SALES_THRESHOLD_REACHED_EVENT,
        timestamp: event.occurredAt,
        data: payload.data,
      },
      month: payload.data.month,
      threshold: payload.data.threshold,
    };
  }
  return null;
}

async function handleEventMessage(
  message: Message<unknown>,
  env: Env,
  options: EventConsumerOptions,
): Promise<void> {
  const parsed = eventQueueMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    console.warn(
      "Event queue message failed schema validation; acknowledged without processing.",
    );
    message.ack();
    return;
  }

  const { envelope, outboxId } = parsed.data;

  try {
    const authority = await resolveBackgroundTenant(env.AUTH_DB, envelope);
    if (!authority.allowed) {
      console.warn(
        `org:${envelope.orgId}: event ${outboxId} refused (${authority.refusalReason ?? "authority lost"}).`,
      );
      message.ack();
      return;
    }

    const event = await withTenant(env, authority.tenant, (client, orgId) =>
      readOutboxEventById(client, orgId, outboxId),
    );
    if (!event) {
      console.warn(
        `org:${envelope.orgId}: event ${outboxId} not found in this company; acknowledged without processing.`,
      );
      message.ack();
      return;
    }

    if (
      event.envelope.orgId !== envelope.orgId ||
      event.envelope.userId !== envelope.userId ||
      event.envelope.requestId !== envelope.requestId
    ) {
      console.warn(
        `org:${envelope.orgId}: event ${outboxId} envelope does not match its outbox row; acknowledged without processing.`,
      );
      message.ack();
      return;
    }

    if (event.dispatchedAt) {
      // Duplicate queue delivery: the event already went out. Clients also
      // deduplicate by eventId, so receiving it twice would still be safe.
      message.ack();
      return;
    }

    const parsedEvent = parseOutboxEvent(event);
    if (!parsedEvent) {
      console.warn(
        `org:${envelope.orgId}: event ${outboxId} has an invalid payload; acknowledged without processing.`,
      );
      message.ack();
      return;
    }

    const state = eventsStateFor(authority.tenant);
    const subscriptions = (
      await state.listWebhookSubscriptions(parsedEvent.type)
    ).filter((subscription) => subscription.active);

    let retryableFailure = false;
    for (const subscription of subscriptions) {
      const subscriberAuthority = await resolveBackgroundTenant(
        env.AUTH_DB,
        {
          orgId: envelope.orgId,
          userId: subscription.userId,
          requestId: envelope.requestId,
        },
      );
      if (!subscriberAuthority.allowed) {
        // Access was revoked: drop the subscription and send it nothing.
        await state.removeSubscriptionById(subscription.id);
        continue;
      }

      const result = await deliverWebhookEvent(
        subscription as WebhookSubscription,
        parsedEvent.occurrence,
        { fetchImpl: options.fetchImpl },
      );
      if (result.ok) {
        await state.recordDeliveryResult(subscription.id, { ok: true });
        continue;
      }

      await state.recordDeliveryResult(subscription.id, {
        ok: false,
        error: result.error ?? "delivery_failed",
      });
      if (result.error === "invalid_url") {
        // Cannot ever deliver to a URL that fails validation now.
        await state.removeSubscriptionById(subscription.id);
        continue;
      }
      if (result.retryable) {
        retryableFailure = true;
      }
    }

    if (retryableFailure) {
      // Keep dispatched_at NULL so the queue retries the whole message. Any
      // successful subscriber may get the same eventId again; clients
      // deduplicate within the subscription.
      message.retry();
      return;
    }

    await withTenant(
      env,
      authority.tenant,
      (client: Client, orgId: string) =>
        markEventDispatched(client, orgId, event.id),
      { readOnly: false },
    );

    if (parsedEvent.type === SALES_THRESHOLD_REACHED_EVENT) {
      await state.recordThresholdSent(
        parsedEvent.month,
        parsedEvent.threshold,
      );
    }

    message.ack();
  } catch (error) {
    console.warn(
      `org:${envelope.orgId}: event ${outboxId} will retry (${error instanceof Error ? error.name : "unknown error"}).`,
    );
    message.retry();
  }
}

export async function handleEventQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
  options: EventConsumerOptions = {},
): Promise<void> {
  if (batch.queue === EVENT_QUEUE_NAME) {
    for (const message of batch.messages) {
      await handleEventMessage(message, env, options);
    }
    return;
  }

  if (batch.queue === EVENT_DLQ_NAME) {
    for (const message of batch.messages) {
      const parsed = eventQueueMessageSchema.safeParse(message.body);
      if (parsed.success) {
        console.warn(
          `org:${parsed.data.envelope.orgId}: event ${parsed.data.outboxId} exhausted retries in the dead-letter queue.`,
        );
      } else {
        console.warn(
          "Event dead-letter message failed schema validation; acknowledged.",
        );
      }
      message.ack();
    }
    return;
  }

  console.warn(`Ignoring batch from unexpected queue ${batch.queue}`);
  batch.ackAll();
}

export type { TenantEnvelope };
