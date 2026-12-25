import {
  TOP_CUSTOMERS_LIMIT,
  TOP_PRODUCTS_LIMIT,
  type ReportPage,
  type ReportSummary,
} from "./schema";

/**
 * Merge the page steps' partial totals into the final report summary.
 *
 * This is a pure function: same pages in, same summary out. Money is summed in
 * integer cents so floating-point addition cannot drift between retries.
 */

function toCents(amount: number): number {
  return Math.round(amount * 100);
}

function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export function computeReportSummary(
  year: number,
  pages: ReportPage[],
): ReportSummary {
  const monthly = new Map<string, { orders: number; cents: number }>();
  const products = new Map<string, { units: number; cents: number }>();
  const customers = new Map<string, { orders: number; cents: number }>();
  let orderCount = 0;

  for (const page of pages) {
    orderCount += page.orderCount;

    for (const row of page.monthly) {
      const existing = monthly.get(row.month) ?? { orders: 0, cents: 0 };
      existing.orders += row.orders;
      existing.cents += toCents(row.revenue);
      monthly.set(row.month, existing);
    }

    for (const row of page.products) {
      const existing = products.get(row.product) ?? { units: 0, cents: 0 };
      existing.units += row.units;
      existing.cents += toCents(row.revenue);
      products.set(row.product, existing);
    }

    for (const row of page.customers) {
      const existing = customers.get(row.customer) ?? { orders: 0, cents: 0 };
      existing.orders += row.orders;
      existing.cents += toCents(row.revenue);
      customers.set(row.customer, existing);
    }
  }

  const totalCents = [...monthly.values()].reduce(
    (sum, row) => sum + row.cents,
    0,
  );

  return {
    year,
    orderCount,
    totalRevenue: fromCents(totalCents),
    averageOrderValue:
      orderCount > 0 ? fromCents(Math.round(totalCents / orderCount)) : 0,
    monthly: [...monthly.entries()]
      .map(([month, totals]) => ({
        month,
        orders: totals.orders,
        revenue: fromCents(totals.cents),
      }))
      .sort((a, b) => a.month.localeCompare(b.month)),
    products: [...products.entries()]
      .map(([product, totals]) => ({
        product,
        units: totals.units,
        revenue: fromCents(totals.cents),
      }))
      .sort(
        (a, b) => b.revenue - a.revenue || a.product.localeCompare(b.product),
      )
      .slice(0, TOP_PRODUCTS_LIMIT),
    customers: [...customers.entries()]
      .map(([customer, totals]) => ({
        customer,
        orders: totals.orders,
        revenue: fromCents(totals.cents),
      }))
      .sort(
        (a, b) => b.revenue - a.revenue || a.customer.localeCompare(b.customer),
      )
      .slice(0, TOP_CUSTOMERS_LIMIT),
  };
}
