import { z } from "zod";
import type { TenantEnvelope } from "../tenant";
import {
  IMPORT_BATCH_SIZE,
  MAX_IMPORT_CSV_BYTES,
  type ImportCsvRow,
} from "./csv";

/**
 * The contract between the producer tool and the queue consumer.
 *
 * A message carries one batch of rows plus the step 7 tenant envelope built
 * from the verified request. The CSV can never choose the company or user:
 * the envelope is created by the tool from the token, and the consumer
 * re-checks it against D1 before writing anything.
 */

export const IMPORT_QUEUE_NAME = "learn-mcp-step-17-order-imports";
export const IMPORT_DLQ_NAME = "learn-mcp-step-17-order-imports-dlq";

/** Leave headroom under Cloudflare Queues' 128 KB message limit. */
export const MAX_QUEUE_MESSAGE_BYTES = 120_000;

export const importRowSchema = z.strictObject({
  rowNumber: z.number().int().min(1).max(1_000_000),
  // The values stay as strings so the consumer can validate them and record a
  // readable reason instead of failing the whole batch. Each field is bounded
  // by the CSV size limit (parseImportCsv checks the real 64 KB byte limit
  // before any message is built), so one oversized field still becomes a
  // failed row rather than causing the whole message to be rejected.
  customerEmail: z.string().max(MAX_IMPORT_CSV_BYTES),
  orderDate: z.string().max(MAX_IMPORT_CSV_BYTES),
  productName: z.string().max(MAX_IMPORT_CSV_BYTES),
  quantity: z.string().max(MAX_IMPORT_CSV_BYTES),
  fieldCount: z.number().int().min(0).max(MAX_IMPORT_CSV_BYTES),
});

export const importBatchMessageSchema = z.strictObject({
  version: z.literal(1),
  envelope: z.strictObject({
    orgId: z.string().min(1).max(200),
    userId: z.string().min(1).max(200),
    requestId: z.string().min(1).max(200),
  }),
  importId: z.uuid(),
  batchNumber: z.number().int().min(1).max(1_000_000),
  rows: z.array(importRowSchema).min(1).max(IMPORT_BATCH_SIZE),
});

export type ImportRow = z.infer<typeof importRowSchema>;
export type ImportBatchMessage = z.infer<typeof importBatchMessageSchema>;

export function buildImportBatchMessage(
  envelope: TenantEnvelope,
  importId: string,
  batchNumber: number,
  rows: ImportCsvRow[],
): ImportBatchMessage {
  return {
    version: 1,
    envelope: {
      orgId: envelope.orgId,
      userId: envelope.userId,
      requestId: envelope.requestId,
    },
    importId,
    batchNumber,
    rows: rows.map((row) => ({
      rowNumber: row.rowNumber,
      customerEmail: row.customerEmail,
      orderDate: row.orderDate,
      productName: row.productName,
      quantity: row.quantity,
      fieldCount: row.fieldCount,
    })),
  };
}

/** Split rows into batches of at most IMPORT_BATCH_SIZE messages of rows. */
export function buildImportBatchMessages(
  envelope: TenantEnvelope,
  importId: string,
  rows: ImportCsvRow[],
): ImportBatchMessage[] {
  const messages: ImportBatchMessage[] = [];
  for (let start = 0; start < rows.length; start += IMPORT_BATCH_SIZE) {
    const batchRows = rows.slice(start, start + IMPORT_BATCH_SIZE);
    messages.push(
      buildImportBatchMessage(
        envelope,
        importId,
        messages.length + 1,
        batchRows,
      ),
    );
  }
  return messages;
}

/** Serialized byte size of one message, for the queue's 128 KB limit. */
export function serializedMessageBytes(message: ImportBatchMessage): number {
  return new TextEncoder().encode(JSON.stringify(message)).length;
}
