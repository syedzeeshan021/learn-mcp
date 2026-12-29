import type { Client } from "pg";
import { resolveBackgroundTenant, type TenantEnvelope } from "../tenant";
import { withTenant } from "../tenant-db";
import { importOrderRow, recordFailedImportRow } from "./import-order";
import {
  IMPORT_DLQ_NAME,
  IMPORT_QUEUE_NAME,
  importBatchMessageSchema,
  type ImportRow,
} from "./messages";

/**
 * The Worker's queue() handler for step 13.
 *
 * Each queue message is handled independently with explicit ack() or retry(),
 * so one bad message never makes other messages in the batch be written again.
 *
 * Retry only transient infrastructure failures (Neon connection drops,
 * timeouts, deadlocks and serialization errors, a temporary database outage).
 * Row validation problems, unknown customer/product, a missing or foreign
 * import, a malformed message, duplicate delivery and a refused authority are
 * permanent outcomes: record what applies and acknowledge without retrying.
 */

const RETRY_DELAY_HINT =
  "transient database failure; queue consumer retry policy applies";

type ImportProcessingOutcome = "processed" | "refused" | "ignored" | "terminal";

function safeErrorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    return String((error as { code?: unknown }).code);
  }
  return error instanceof Error ? error.name : "unknown error";
}

export async function handleQueueBatch(
  batch: MessageBatch<unknown>,
  env: Env,
): Promise<void> {
  if (batch.queue === IMPORT_QUEUE_NAME) {
    for (const message of batch.messages) {
      await handleImportMessage(message, env);
    }
    return;
  }

  if (batch.queue === IMPORT_DLQ_NAME) {
    for (const message of batch.messages) {
      await handleDeadLetterMessage(message, env);
    }
    return;
  }

  // An unknown queue is not one of this Worker's configured consumers. Log it
  // without touching data and acknowledge so it cannot loop.
  console.warn(`Ignoring batch from unexpected queue ${batch.queue}`);
  batch.ackAll();
}

async function handleImportMessage(
  message: Message<unknown>,
  env: Env,
): Promise<void> {
  const parsed = importBatchMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    // A malformed message cannot be tied to a trustworthy company or import.
    // It is permanent, so acknowledge it rather than poisoning retries.
    console.warn(
      "Import message failed schema validation; acknowledged without processing.",
    );
    message.ack();
    return;
  }

  const { envelope, importId, batchNumber, rows } = parsed.data;

  try {
    const authority = await resolveBackgroundTenant(env.AUTH_DB, envelope);
    const outcome = await withTenant(
      env,
      authority.tenant,
      (client, orgId) =>
        processImportMessage(
          client,
          orgId,
          envelope,
          authority.allowed,
          authority.refusalReason,
          importId,
          rows,
        ),
      { readOnly: false },
    );

    if (outcome === "ignored") {
      console.warn(
        `org:${envelope.orgId}: import ${importId} does not belong to this user; message acknowledged without processing.`,
      );
    } else if (outcome === "refused") {
      console.warn(
        `org:${envelope.orgId}: import ${importId} refused (${authority.refusalReason ?? "authority lost"}).`,
      );
    }
    message.ack();
  } catch (error) {
    // Transient database errors roll the message transaction back. Retry this
    // message only; the configured maxRetries and retryDelay eventually move
    // it to the dead-letter queue if it keeps failing.
    console.warn(
      `org:${envelope.orgId}: import ${importId} batch ${batchNumber} will retry (${safeErrorCode(error)}): ${RETRY_DELAY_HINT}.`,
    );
    message.retry();
  }
}

async function processImportMessage(
  client: Client,
  orgId: string,
  envelope: TenantEnvelope,
  allowed: boolean,
  refusalReason: string | null,
  importId: string,
  rows: ImportRow[],
): Promise<ImportProcessingOutcome> {
  const found = await client.query<{
    created_by_user_id: string;
    status: string;
  }>(
    `SELECT created_by_user_id, status
       FROM imports
      WHERE org_id = $1 AND import_id = $2`,
    [orgId, importId],
  );
  const record = found.rows[0];

  // The import id must belong to this company and to the user in the envelope.
  // RLS already hides other companies; the user check also stops a message
  // from acting on someone else's import inside the same company.
  if (!record || record.created_by_user_id !== envelope.userId) {
    return "ignored";
  }

  if (record.status === "refused" || record.status === "failed") {
    return "terminal";
  }

  if (!allowed) {
    await client.query(
      `UPDATE imports
          SET status = 'refused',
              refusal_reason = $3,
              updated_at = now()
        WHERE org_id = $1
          AND import_id = $2
          AND status IN ('queued', 'processing')`,
      [orgId, importId, refusalReason ?? "Import refused."],
    );
    return "refused";
  }

  await client.query(
    `UPDATE imports
        SET status = CASE WHEN status = 'queued' THEN 'processing' ELSE status END,
            updated_at = now()
      WHERE org_id = $1 AND import_id = $2`,
    [orgId, importId],
  );

  for (const row of rows) {
    await importOrderRow(client, orgId, importId, row);
  }

  return "processed";
}

async function handleDeadLetterMessage(
  message: Message<unknown>,
  env: Env,
): Promise<void> {
  const parsed = importBatchMessageSchema.safeParse(message.body);
  if (!parsed.success) {
    console.warn(
      "Dead-letter message failed schema validation; acknowledged without processing.",
    );
    message.ack();
    return;
  }

  const { envelope, importId, rows } = parsed.data;

  try {
    const routing = await resolveBackgroundTenant(env.AUTH_DB, envelope);
    await withTenant(
      env,
      routing.tenant,
      async (client, orgId) => {
        const found = await client.query<{
          created_by_user_id: string;
          status: string;
        }>(
          `SELECT created_by_user_id, status
             FROM imports
            WHERE org_id = $1 AND import_id = $2`,
          [orgId, importId],
        );
        const record = found.rows[0];
        if (!record || record.created_by_user_id !== envelope.userId) return;
        if (record.status === "refused" || record.status === "failed") return;

        if (!routing.allowed) {
          // The acting user lost membership or a permitted role after the
          // message was queued. Record the refusal and do not write rows.
          await client.query(
            `UPDATE imports
                SET status = 'refused',
                    refusal_reason = $3,
                    updated_at = now()
              WHERE org_id = $1
                AND import_id = $2
                AND status IN ('queued', 'processing')`,
            [
              orgId,
              importId,
              routing.refusalReason ?? "Import refused.",
            ],
          );
          return;
        }

        await client.query(
          `UPDATE imports
              SET status = CASE WHEN status = 'queued' THEN 'processing' ELSE status END,
                  updated_at = now()
            WHERE org_id = $1 AND import_id = $2`,
          [orgId, importId],
        );

        for (const row of rows) {
          await recordFailedImportRow(
            client,
            orgId,
            importId,
            row.rowNumber,
            "Message exhausted retries and was moved to the dead-letter queue.",
          );
        }
      },
      { readOnly: false },
    );
    message.ack();
  } catch (error) {
    // The DLQ consumer has no dead-letter queue of its own; retry a temporary
    // database failure a few times, then Cloudflare drops the message.
    console.warn(
      `org:${envelope.orgId}: dead-letter message for import ${importId} will retry (${safeErrorCode(error)}): ${RETRY_DELAY_HINT}.`,
    );
    message.retry();
  }
}
