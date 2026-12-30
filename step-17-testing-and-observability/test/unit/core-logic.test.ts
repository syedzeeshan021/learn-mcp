import { describe, expect, it } from "vitest";
import { safeNext } from "../../src/company-picker";
import {
  canonicalArguments,
  confirmationBinding,
} from "../../src/confirmations";
import {
  importOrderId,
  MAX_IMPORT_QUANTITY,
  validateImportRow,
} from "../../src/imports/import-order";
import type { ImportRow } from "../../src/imports/messages";
import { decodeCursor, encodeCursor } from "../../src/sales/orders";

/**
 * Pure core logic, run inside the Workers runtime by the Cloudflare Vitest
 * plugin. None of these tests needs a database or network: they pin the small
 * functions that security and data-integrity decisions depend on.
 */

describe("import row validation", () => {
  const validRow: ImportRow = {
    rowNumber: 1,
    customerEmail: "buyer@example.com",
    orderDate: "2026-02-28",
    productName: "Desk Lamp",
    quantity: "2",
    fieldCount: 4,
  };

  it("trims and accepts a valid row", () => {
    expect(
      validateImportRow({
        ...validRow,
        customerEmail: "  buyer@example.com  ",
        orderDate: " 2026-02-28 ",
        productName: "  Desk Lamp  ",
        quantity: " 2 ",
      }),
    ).toEqual({
      ok: true,
      values: {
        customerEmail: "buyer@example.com",
        orderDate: "2026-02-28",
        productName: "Desk Lamp",
        quantity: 2,
      },
    });
  });

  it("gives a readable reason for each rejected field", () => {
    const cases: Array<[string, Partial<ImportRow>, string]> = [
      [
        "wrong column count",
        { fieldCount: 3 },
        "Expected 4 columns (customer_email, order_date, product_name, quantity); got 3.",
      ],
      [
        "bad email",
        { customerEmail: "not-an-email" },
        "customer_email is not a valid email address.",
      ],
      [
        "impossible date",
        { orderDate: "2026-02-30" },
        "order_date must be a valid date in YYYY-MM-DD format.",
      ],
      [
        "date in another format",
        { orderDate: "28/02/2026" },
        "order_date must be a valid date in YYYY-MM-DD format.",
      ],
      ["empty product", { productName: "   " }, "product_name is empty."],
      [
        "product too long",
        { productName: "x".repeat(201) },
        "product_name is longer than 200 characters.",
      ],
      [
        "control character",
        { productName: "Lamp\u0007" },
        "product_name contains control characters.",
      ],
      [
        "zero quantity",
        { quantity: "0" },
        `quantity must be a whole number from 1 to ${MAX_IMPORT_QUANTITY}.`,
      ],
      [
        "quantity over the limit",
        { quantity: String(MAX_IMPORT_QUANTITY + 1) },
        `quantity must be a whole number from 1 to ${MAX_IMPORT_QUANTITY}.`,
      ],
      [
        "decimal quantity",
        { quantity: "2.5" },
        `quantity must be a whole number from 1 to ${MAX_IMPORT_QUANTITY}.`,
      ],
    ];

    for (const [name, overrides, reason] of cases) {
      expect(validateImportRow({ ...validRow, ...overrides }), name).toEqual({
        ok: false,
        reason,
      });
    }
  });

  it("builds a deterministic, padded order id for retries", () => {
    const importId = "00000000-0000-4000-8000-000000000001";
    expect(importOrderId(importId, 1)).toBe(`IMP-${importId}-000001`);
    expect(importOrderId(importId, 42)).toBe(`IMP-${importId}-000042`);
    expect(importOrderId(importId, 42)).toBe(importOrderId(importId, 42));
  });
});

describe("order cursor binding", () => {
  const orgA = "org-a";
  const orgB = "org-b";
  const position = { orderDate: "2026-01-05", orderId: "ORD-0001" };

  it("round-trips a cursor for its own company", () => {
    const cursor = encodeCursor(orgA, position);
    expect(decodeCursor(cursor, orgA)).toEqual({ orgId: orgA, ...position });
  });

  it("rejects another company's cursor and malformed values", () => {
    const cursor = encodeCursor(orgA, position);
    expect(decodeCursor(cursor, orgB)).toBeNull();
    expect(decodeCursor("", orgA)).toBeNull();
    expect(
      decodeCursor(
        Buffer.from("not json", "utf8").toString("base64url"),
        orgA,
      ),
    ).toBeNull();
    expect(
      decodeCursor(
        Buffer.from(
          JSON.stringify({ orgId: orgA, orderDate: 1, orderId: "ORD-1" }),
          "utf8",
        ).toString("base64url"),
        orgA,
      ),
    ).toBeNull();
  });
});

describe("confirmation binding", () => {
  it("canonicalises argument key order", () => {
    expect(
      canonicalArguments({
        items: [{ quantity: 2, product_name: "Lamp" }],
        customer_email: "a@example.com",
      }),
    ).toBe(
      canonicalArguments({
        customer_email: "a@example.com",
        items: [{ product_name: "Lamp", quantity: 2 }],
      }),
    );
  });

  it("changes when the company, user, tool or arguments change", () => {
    const args = { items: [{ product_name: "Lamp", quantity: 2 }] };
    const baseline = confirmationBinding(
      { orgId: "org-1", userId: "user-1" },
      "clear_draft",
      args,
    );

    expect(
      confirmationBinding(
        { orgId: "org-1", userId: "user-1" },
        "clear_draft",
        { items: [{ quantity: 2, product_name: "Lamp" }] },
      ),
    ).toBe(baseline);
    expect(
      confirmationBinding(
        { orgId: "org-1", userId: "user-2" },
        "clear_draft",
        args,
      ),
    ).not.toBe(baseline);
    expect(
      confirmationBinding(
        { orgId: "org-2", userId: "user-1" },
        "clear_draft",
        args,
      ),
    ).not.toBe(baseline);
    expect(
      confirmationBinding(
        { orgId: "org-1", userId: "user-1" },
        "submit_draft",
        args,
      ),
    ).not.toBe(baseline);
    expect(
      confirmationBinding(
        { orgId: "org-1", userId: "user-1" },
        "clear_draft",
        { items: [{ product_name: "Lamp", quantity: 3 }] },
      ),
    ).not.toBe(baseline);
  });
});

describe("safe post-choice redirect", () => {
  it("allows a local path and refuses off-site targets", () => {
    expect(safeNext("/choose-company?next=1")).toBe("/choose-company?next=1");
    expect(safeNext("/api/auth/oauth2/authorize?client_id=x")).toBe(
      "/api/auth/oauth2/authorize?client_id=x",
    );

    for (const value of [
      "https://evil.example/steal",
      "//evil.example/steal",
      "/\\evil.example/steal",
      "",
      "choose-company",
      null,
      undefined,
      42,
    ]) {
      expect(safeNext(value), String(value)).toBeNull();
    }
  });
});
