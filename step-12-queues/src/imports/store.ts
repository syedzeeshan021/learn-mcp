import type { Client } from "pg";

/**
 * Tenant-scoped Neon reads and writes for background order imports.
 *
 * Every query runs on the client `withTenant` provides, so row-level security
 * is set for the company and every query also names org_id explicitly.
 */

export async function createImport(
  client: Client,
  orgId: string,
  input: {
    importId: string;
    userId: string;
    totalRows: number;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO imports
       (org_id, import_id, created_by_user_id, status, total_rows)
     VALUES ($1, $2, $3, 'queued', $4)`,
    [orgId, input.importId, input.userId, input.totalRows],
  );
}

/**
 * Mark an import failed when it could not be queued. Only a queued or
 * processing import changes; a terminal row is left as it is.
 */
export async function failImport(
  client: Client,
  orgId: string,
  importId: string,
  reason: string,
): Promise<void> {
  await client.query(
    `UPDATE imports
        SET status = 'failed',
            failure_reason = $3,
            updated_at = now()
      WHERE org_id = $1
        AND import_id = $2
        AND status IN ('queued', 'processing')`,
    [orgId, importId, reason],
  );
}

/** How many failed rows get_import_status returns in detail per call. */
export const MAX_STATUS_FAILURES = 10;
/** How many distinct failure reasons are summarized per call. */
export const MAX_FAILURE_SUMMARIES = 5;

export type ImportStatusValue =
  | "queued"
  | "processing"
  | "completed"
  | "completed_with_errors"
  | "refused"
  | "failed";

export type ImportFailure = {
  rowNumber: number;
  reason: string;
};

export type ImportFailureSummary = {
  reason: string;
  count: number;
};

export type ImportStatusResult = {
  importId: string;
  status: ImportStatusValue;
  finished: boolean;
  totalRows: number;
  rowsDone: number;
  rowsFailed: number;
  rowsNotProcessed: number;
  refusalReason: string | null;
  failureReason: string | null;
  failures: ImportFailure[];
  failuresTruncated: boolean;
  remainingFailures: number;
  failureSummary: ImportFailureSummary[];
};

/**
 * Read one user's import status from Neon.
 *
 * The imports query names both the company and the signed-in user, so a user
 * cannot see another user's import even inside the same company (RLS enforces
 * the company; the user filter enforces whose import it is). Counts are
 * derived from import_rows, and completion is derived from those counts, so
 * the status cannot drift from the row receipts.
 */
export async function getImportStatus(
  client: Client,
  orgId: string,
  userId: string,
  importId: string,
): Promise<ImportStatusResult | null> {
  const found = await client.query<{
    import_id: string;
    status: string;
    refusal_reason: string | null;
    failure_reason: string | null;
    total_rows: number;
  }>(
    `SELECT import_id, status, refusal_reason, failure_reason, total_rows
       FROM imports
      WHERE org_id = $1
        AND import_id = $2
        AND created_by_user_id = $3
      LIMIT 1`,
    [orgId, importId, userId],
  );
  const record = found.rows[0];
  if (!record) return null;

  const counts = await client.query<{ rows_done: number; rows_failed: number }>(
    `SELECT count(*) FILTER (WHERE status = 'done')::int AS rows_done,
            count(*) FILTER (WHERE status = 'failed')::int AS rows_failed
       FROM import_rows
      WHERE org_id = $1 AND import_id = $2`,
    [orgId, importId],
  );
  const rowsDone = counts.rows[0]?.rows_done ?? 0;
  const rowsFailed = counts.rows[0]?.rows_failed ?? 0;
  const totalRows = record.total_rows;

  let failures: ImportFailure[] = [];
  let failureSummary: ImportFailureSummary[] = [];
  if (rowsFailed > 0) {
    const failedRows = await client.query<{
      row_number: number;
      reason: string | null;
    }>(
      `SELECT row_number, reason
         FROM import_rows
        WHERE org_id = $1
          AND import_id = $2
          AND status = 'failed'
        ORDER BY row_number
        LIMIT $3`,
      [orgId, importId, MAX_STATUS_FAILURES],
    );
    failures = failedRows.rows.map((row) => ({
      rowNumber: row.row_number,
      reason: row.reason ?? "No reason recorded.",
    }));

    const summary = await client.query<{ reason: string | null; count: number }>(
      `SELECT reason, count(*)::int AS count
         FROM import_rows
        WHERE org_id = $1
          AND import_id = $2
          AND status = 'failed'
        GROUP BY reason
        ORDER BY count DESC, reason ASC
        LIMIT $3`,
      [orgId, importId, MAX_FAILURE_SUMMARIES],
    );
    failureSummary = summary.rows.map((row) => ({
      reason: row.reason ?? "No reason recorded.",
      count: row.count,
    }));
  }

  const accountedRows = rowsDone + rowsFailed;
  const rawStatus = record.status;
  const finished =
    rawStatus === "refused" ||
    rawStatus === "failed" ||
    accountedRows >= totalRows;

  let status: ImportStatusValue;
  if (rawStatus === "refused") status = "refused";
  else if (rawStatus === "failed") status = "failed";
  else if (finished)
    status = rowsFailed > 0 ? "completed_with_errors" : "completed";
  else status = rawStatus === "queued" ? "queued" : "processing";

  return {
    importId: record.import_id,
    status,
    finished,
    totalRows,
    rowsDone,
    rowsFailed,
    rowsNotProcessed: Math.max(0, totalRows - accountedRows),
    refusalReason: record.refusal_reason,
    failureReason: record.failure_reason,
    failures,
    failuresTruncated: rowsFailed > failures.length,
    remainingFailures: Math.max(0, rowsFailed - failures.length),
    failureSummary,
  };
}
