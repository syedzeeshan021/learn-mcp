import { z } from "zod";

/** Queue and dead-letter queue names for MCP event fan-out. */
export const EVENT_QUEUE_NAME = "learn-mcp-step-18-events";
export const EVENT_DLQ_NAME = "learn-mcp-step-18-events-dlq";

/**
 * The step 7 tenant envelope carried on every event queue message.
 *
 * The outbox row stores the same three values in columns so the consumer can
 * reconstruct the envelope without trusting tool input, and the company is
 * re-checked against D1 before delivery.
 */
export const eventEnvelopeSchema = z.strictObject({
  orgId: z.string().min(1).max(200),
  userId: z.string().min(1).max(200),
  requestId: z.string().min(1).max(200),
});

export type EventEnvelope = z.infer<typeof eventEnvelopeSchema>;

/**
 * A queue message names the outbox row, not the payload. The consumer loads
 * the row inside the tenant transaction, so the payload cannot be tampered
 * with in the queue and RLS proves which company it belongs to.
 */
export const eventQueueMessageSchema = z.strictObject({
  envelope: eventEnvelopeSchema,
  outboxId: z.uuid(),
});

export type EventQueueMessage = z.infer<typeof eventQueueMessageSchema>;

export function buildEventQueueMessage(
  envelope: EventEnvelope,
  outboxId: string,
): EventQueueMessage {
  return eventQueueMessageSchema.parse({ envelope, outboxId });
}
