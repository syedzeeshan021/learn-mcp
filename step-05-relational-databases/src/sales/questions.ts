import type { Client } from "pg";

/**
 * The ten business questions, each with two fixed queries: one over the
 * normalized tables, one over the raw flat spreadsheet.
 *
 * The model only ever picks an id from the enum. It never writes SQL: the
 * query text below is the only thing that runs.
 */

export const QUESTION_IDS = [
  "monthly_revenue",
  "orders_by_month",
  "top_products",
  "best_customers",
  "orders_per_customer",
  "sales_by_category",
  "revenue_share_by_category",
  "revenue_by_city",
  "average_order_value",
  "top_customer_last_month",
] as const;

export type QuestionId = (typeof QUESTION_IDS)[number];

export type Question = {
  /** What the answer means, for the tool description and the model. */
  summary: string;
  /** Columns that identify one result row; empty for a single-row answer. */
  keyColumns: string[];
  normalized: string;
  flat: string;
};

export const QUESTIONS: Record<QuestionId, Question> = {
  monthly_revenue: {
    summary: "Revenue per month, from order lines.",
    keyColumns: ["month"],
    normalized: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
        FROM order_items oi
        JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
       WHERE o.org_id = $1
       GROUP BY 1
       ORDER BY 1`,
    flat: `
      SELECT to_char(f.order_date, 'YYYY-MM') AS month,
             round(sum(f.quantity * f.unit_price)::numeric, 2)::float8 AS revenue
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY 1
       ORDER BY 1`,
  },

  orders_by_month: {
    summary: "How many orders were placed each month.",
    keyColumns: ["month"],
    normalized: `
      SELECT to_char(o.order_date, 'YYYY-MM') AS month,
             count(*)::int AS orders
        FROM orders o
       WHERE o.org_id = $1
       GROUP BY 1
       ORDER BY 1`,
    flat: `
      SELECT to_char(f.order_date, 'YYYY-MM') AS month,
             count(DISTINCT f.order_id)::int AS orders
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY 1
       ORDER BY 1`,
  },

  top_products: {
    summary: "Products ranked by revenue, with units sold.",
    keyColumns: ["product"],
    normalized: `
      SELECT p.name AS product,
             sum(oi.quantity)::int AS units,
             round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
        FROM order_items oi
        JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
       WHERE o.org_id = $1
       GROUP BY p.product_id, p.name
       ORDER BY revenue DESC, product`,
    flat: `
      SELECT f.product_name AS product,
             sum(f.quantity)::int AS units,
             round(sum(f.quantity * f.unit_price)::numeric, 2)::float8 AS revenue
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY f.product_name
       ORDER BY revenue DESC, product`,
  },

  best_customers: {
    summary: "Customers ranked by revenue, with their number of orders.",
    keyColumns: ["customer"],
    normalized: `
      SELECT c.name AS customer,
             count(DISTINCT o.order_id)::int AS orders,
             round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
        FROM customers c
        JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE c.org_id = $1
       GROUP BY c.customer_id, c.name
       ORDER BY revenue DESC, customer`,
    flat: `
      SELECT f.customer_name AS customer,
             count(DISTINCT f.order_id)::int AS orders,
             round(sum(f.quantity * f.unit_price)::numeric, 2)::float8 AS revenue
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY f.customer_name
       ORDER BY revenue DESC, customer`,
  },

  orders_per_customer: {
    summary: "How many orders each customer placed.",
    keyColumns: ["customer"],
    normalized: `
      SELECT c.name AS customer,
             count(o.order_id)::int AS orders
        FROM customers c
        JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
       WHERE c.org_id = $1
       GROUP BY c.customer_id, c.name
       ORDER BY orders DESC, customer`,
    flat: `
      SELECT f.customer_name AS customer,
             count(DISTINCT f.order_id)::int AS orders
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY f.customer_name
       ORDER BY orders DESC, customer`,
  },

  sales_by_category: {
    summary: "Revenue per product category.",
    keyColumns: ["category"],
    normalized: `
      SELECT cat.name AS category,
             round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
        FROM order_items oi
        JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
        JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
        JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
       WHERE o.org_id = $1
       GROUP BY cat.name
       ORDER BY revenue DESC, category`,
    flat: `
      SELECT f.category AS category,
             round(sum(f.quantity * f.unit_price)::numeric, 2)::float8 AS revenue
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY f.category
       ORDER BY revenue DESC, category`,
  },

  revenue_share_by_category: {
    summary: "Each category's revenue and its percentage of the total.",
    keyColumns: ["category"],
    normalized: `
      WITH by_category AS (
        SELECT cat.name AS category, sum(oi.quantity * oi.unit_price) AS revenue
          FROM order_items oi
          JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
          JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
          JOIN categories cat ON cat.org_id = p.org_id AND cat.category_id = p.category_id
         WHERE o.org_id = $1
         GROUP BY cat.name
      )
      SELECT category,
             round(revenue::numeric, 2)::float8 AS revenue,
             round(((revenue / sum(revenue) OVER ()) * 100)::numeric, 2)::float8 AS percent
        FROM by_category
       ORDER BY revenue DESC, category`,
    flat: `
      WITH by_category AS (
        SELECT f.category, sum(f.quantity * f.unit_price) AS revenue
          FROM staging.flat_sales f
         WHERE f.org_id = $1
         GROUP BY f.category
      )
      SELECT category,
             round(revenue::numeric, 2)::float8 AS revenue,
             round(((revenue / sum(revenue) OVER ()) * 100)::numeric, 2)::float8 AS percent
        FROM by_category
       ORDER BY revenue DESC, category`,
  },

  revenue_by_city: {
    summary: "Revenue per customer city.",
    keyColumns: ["city"],
    normalized: `
      SELECT c.city AS city,
             round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
        FROM customers c
        JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE c.org_id = $1
       GROUP BY c.city
       ORDER BY revenue DESC, city`,
    flat: `
      SELECT f.customer_city AS city,
             round(sum(f.quantity * f.unit_price)::numeric, 2)::float8 AS revenue
        FROM staging.flat_sales f
       WHERE f.org_id = $1
       GROUP BY f.customer_city
       ORDER BY revenue DESC, city`,
  },

  average_order_value: {
    summary: "Order count, total revenue and the average value of an order.",
    keyColumns: [],
    normalized: `
      WITH order_totals AS (
        SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS total
          FROM orders o
          JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
         WHERE o.org_id = $1
         GROUP BY o.order_id
      )
      SELECT count(*)::int AS orders,
             round(sum(total)::numeric, 2)::float8 AS revenue,
             round(avg(total)::numeric, 2)::float8 AS average_order_value
        FROM order_totals`,
    flat: `
      WITH order_totals AS (
        SELECT f.order_id, sum(f.quantity * f.unit_price) AS total
          FROM staging.flat_sales f
         WHERE f.org_id = $1
         GROUP BY f.order_id
      )
      SELECT count(*)::int AS orders,
             round(sum(total)::numeric, 2)::float8 AS revenue,
             round(avg(total)::numeric, 2)::float8 AS average_order_value
        FROM order_totals`,
  },

  top_customer_last_month: {
    summary: "The customer with the most revenue in the latest month of data.",
    keyColumns: ["customer"],
    normalized: `
      WITH last_month AS (
        SELECT date_trunc('month', max(order_date)) AS month
          FROM orders WHERE org_id = $1
      )
      SELECT c.name AS customer,
             round(sum(oi.quantity * oi.unit_price)::numeric, 2)::float8 AS revenue
        FROM customers c
        JOIN orders o ON o.org_id = c.org_id AND o.customer_id = c.customer_id
        JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
       WHERE c.org_id = $1
         AND date_trunc('month', o.order_date) = (SELECT month FROM last_month)
       GROUP BY c.customer_id, c.name
       ORDER BY revenue DESC, customer
       LIMIT 1`,
    flat: `
      WITH last_month AS (
        SELECT date_trunc('month', max(order_date)) AS month
          FROM staging.flat_sales WHERE org_id = $1
      )
      SELECT f.customer_name AS customer,
             round(sum(f.quantity * f.unit_price)::numeric, 2)::float8 AS revenue
        FROM staging.flat_sales f
       WHERE f.org_id = $1
         AND date_trunc('month', f.order_date) = (SELECT month FROM last_month)
       GROUP BY f.customer_name
       ORDER BY revenue DESC, customer
       LIMIT 1`,
  },
};

export type ResultRow = Record<string, string | number | null>;

export type QuestionAnswer = {
  question: QuestionId;
  columns: string[];
  rows: ResultRow[];
};

/** Run one named question with the tenant's org id as the only parameter. */
export async function answerQuestion(
  client: Client,
  orgId: string,
  question: QuestionId,
): Promise<QuestionAnswer> {
  const result = await client.query<ResultRow>(QUESTIONS[question].normalized, [
    orgId,
  ]);

  return {
    question,
    columns: result.fields.map((field) => field.name),
    rows: result.rows,
  };
}
