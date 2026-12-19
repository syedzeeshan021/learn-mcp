import { describe, expect, it } from "vitest";
import { ordersPageText, type OrderPage } from "../src/sales/orders";

/**
 * The text the model reads must carry the cursor.
 *
 * In Claude, the first version put nextCursor only in structuredContent and
 * the text said "pass nextCursor as cursor", so the model had no value to pass
 * and paging stopped after one page (screenshot: screenshots/claude web1.png).
 */

function page(overrides: Partial<OrderPage> = {}): OrderPage {
  return {
    orders: [
      {
        orderId: "WEB-20260115-00000001",
        orderDate: "2026-01-15",
        customer: "Ayesha Khan",
        lines: 2,
        total: 7250,
      },
    ],
    returned: 1,
    nextCursor: "eyJvcmRlckRhdGUiOiIyMDI2LTAxLTE1In0",
    ...overrides,
  };
}

describe("ordersPageText", () => {
  it("gives the model the cursor value, not just its name", () => {
    const text = ordersPageText(page());
    expect(text).toContain('cursor "eyJvcmRlckRhdGUiOiIyMDI2LTAxLTE1In0"');
    expect(text).toContain("More available");
  });

  it("says when there is no next page", () => {
    const text = ordersPageText(page({ nextCursor: null }));
    expect(text).toContain("last page");
    expect(text).not.toContain("cursor");
  });

  it("handles an empty page", () => {
    const text = ordersPageText(
      page({ orders: [], returned: 0, nextCursor: null }),
    );
    expect(text).toBe("No orders match these filters.");
  });
});
