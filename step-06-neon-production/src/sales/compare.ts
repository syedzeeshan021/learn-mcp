import type { Client } from "pg";
import {
  QUESTIONS,
  type QuestionId,
  type ResultRow,
} from "./questions";

/**
 * Run one named question twice, against the flat spreadsheet and against the
 * normalized tables, then report where the answers differ and which design
 * problems explain it.
 *
 * Both queries come from the fixed definitions in questions.ts; nothing here
 * accepts SQL.
 */

export type Difference = {
  key: string;
  kind: "only_in_flat" | "only_in_normalized" | "value_differs";
  column?: string;
  flat?: string | number | null;
  normalized?: string | number | null;
};

export type Comparison = {
  question: QuestionId;
  normalized: { rowCount: number; rows: ResultRow[] };
  flat: { rowCount: number; rows: ResultRow[] };
  differences: Difference[];
  anomalies: string[];
};

const MAX_ROWS = 20;
const MAX_DIFFERENCES = 20;

function keyOf(row: ResultRow, keyColumns: string[]): string {
  return keyColumns.length === 0
    ? "total"
    : keyColumns.map((column) => String(row[column])).join(" | ");
}

function isSame(left: string | number | null, right: string | number | null) {
  if (left === null || right === null) return left === right;

  const leftNumber = Number(left);
  const rightNumber = Number(right);
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return Math.abs(leftNumber - rightNumber) < 0.01;
  }
  return left === right;
}

export async function compareDesigns(
  client: Client,
  orgId: string,
  questionId: QuestionId,
): Promise<Comparison> {
  const question = QUESTIONS[questionId];

  const normalized = await client.query<ResultRow>(question.normalized, [orgId]);
  const flat = await client.query<ResultRow>(question.flat, [orgId]);

  const measures = normalized.fields
    .map((field) => field.name)
    .filter((name) => !question.keyColumns.includes(name));

  const flatByKey = new Map(flat.rows.map((row) => [keyOf(row, question.keyColumns), row]));
  const differences: Difference[] = [];

  for (const row of normalized.rows) {
    const key = keyOf(row, question.keyColumns);
    const flatRow = flatByKey.get(key);

    if (!flatRow) {
      differences.push({ key, kind: "only_in_normalized", normalized: row[key] ?? null });
      continue;
    }
    flatByKey.delete(key);

    for (const column of measures) {
      if (!isSame(row[column] ?? null, flatRow[column] ?? null)) {
        differences.push({
          key,
          kind: "value_differs",
          column,
          normalized: row[column] ?? null,
          flat: flatRow[column] ?? null,
        });
      }
    }
  }

  for (const [key, row] of flatByKey) {
    differences.push({ key, kind: "only_in_flat", flat: row[key] ?? null });
  }

  const stats = await client.query<{
    multi_product_cells: number;
    flat_rows: number;
    order_lines: number;
    customers_in_flat: number;
    customers: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM staging.flat_sales
         WHERE org_id = $1 AND product_name LIKE '%,%') AS multi_product_cells,
       (SELECT count(*)::int FROM staging.flat_sales WHERE org_id = $1) AS flat_rows,
       (SELECT count(*)::int FROM order_items WHERE org_id = $1) AS order_lines,
       (SELECT count(DISTINCT customer_email)::int FROM staging.flat_sales
         WHERE org_id = $1) AS customers_in_flat,
       (SELECT count(*)::int FROM customers WHERE org_id = $1) AS customers`,
    [orgId],
  );
  const s = stats.rows[0];

  const count = (kind: Difference["kind"]) =>
    differences.filter((difference) => difference.kind === kind).length;

  const anomalies: string[] = [];
  if (s.multi_product_cells > 0) {
    anomalies.push(
      `${s.multi_product_cells} flat row(s) hold several products in one cell, so one category and one price stand for all of them.`,
    );
  }
  anomalies.push(
    `The flat table repeats facts across ${s.flat_rows} rows that fit in ${s.order_lines} order lines; its ${s.customers_in_flat} customer copies are ${s.customers} customers once stored once.`,
  );
  if (count("only_in_flat") > 0) {
    anomalies.push(
      `${count("only_in_flat")} result key(s) appear only in the flat answer: it groups by the raw text, not by the real product or category.`,
    );
  }
  if (count("only_in_normalized") > 0) {
    anomalies.push(
      `${count("only_in_normalized")} result key(s) appear only in the normalized answer: the flat text hid or merged them.`,
    );
  }
  if (count("value_differs") > 0) {
    anomalies.push(
      `${count("value_differs")} value(s) differ for the same key: a repeated fact, or a multi-product price, disagrees with itself.`,
    );
  }
  if (differences.length === 0) {
    anomalies.push(
      "No differences for this question: it does not depend on the facts the flat design repeats.",
    );
  }

  return {
    question: questionId,
    normalized: {
      rowCount: normalized.rows.length,
      rows: normalized.rows.slice(0, MAX_ROWS),
    },
    flat: { rowCount: flat.rows.length, rows: flat.rows.slice(0, MAX_ROWS) },
    differences: differences.slice(0, MAX_DIFFERENCES),
    anomalies,
  };
}
