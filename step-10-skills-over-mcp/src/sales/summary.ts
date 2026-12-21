import type { Client } from "pg";
import { QUESTIONS, type QuestionId, type ResultRow } from "./questions";

/**
 * Totals by month, product or customer.
 *
 * Each grouping is one of the fixed questions already reviewed in
 * questions.ts, so the SQL is reused rather than written twice: the question
 * runs as a subquery and only the row cap is added around it. Nothing here
 * accepts SQL.
 */

/** The fixed question behind each grouping. */
export const SUMMARY_GROUPS = {
  month: "monthly_revenue",
  product: "top_products",
  customer: "best_customers",
} as const satisfies Record<string, QuestionId>;

export type SummaryGroup = keyof typeof SUMMARY_GROUPS;

export type SalesSummary = {
  groupBy: SummaryGroup;
  /** The fixed question that produced the rows. */
  question: QuestionId;
  columns: string[];
  rows: ResultRow[];
  /** True when there were more groups than the limit. */
  truncated: boolean;
  /** Revenue of the rows shown (not of the whole company). */
  revenueShown: number;
};

export async function getSalesSummary(
  client: Client,
  orgId: string,
  groupBy: SummaryGroup,
  limit: number,
): Promise<SalesSummary> {
  const question = SUMMARY_GROUPS[groupBy];

  // $1 belongs to the question inside the subquery; $2 caps the outer rows.
  // Fetching one extra row tells us the result was truncated.
  const result = await client.query<ResultRow>(
    `SELECT * FROM (${QUESTIONS[question].normalized}) AS summary LIMIT $2`,
    [orgId, limit + 1],
  );

  const truncated = result.rows.length > limit;
  const rows = result.rows.slice(0, limit);

  // Rows are already rounded by the question; this just avoids float noise
  // when adding them up.
  const revenueShown =
    Math.round(
      rows.reduce(
        (sum, row) => sum + (typeof row.revenue === "number" ? row.revenue : 0),
        0,
      ) * 100,
    ) / 100;

  return {
    groupBy,
    question,
    columns: result.fields.map((field) => field.name),
    rows,
    truncated,
    revenueShown,
  };
}
