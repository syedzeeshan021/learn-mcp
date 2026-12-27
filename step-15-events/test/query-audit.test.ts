import { describe, expect, it } from "vitest";
import { BUSINESS_QUERIES } from "../src/sales/query-audit";

/**
 * A check of the queries themselves.
 *
 * RLS hides another company's rows even when a query has no company filter,
 * so the data matrix passes either way. This test reads each statement and
 * fails when it stops comparing org_id with the company parameter.
 */
describe("business queries name the company", () => {
  for (const [name, sql] of Object.entries(BUSINESS_QUERIES)) {
    it(name, () => {
      if (/^\s*select/i.test(sql)) {
        // A read must filter on the company parameter, not just join on it.
        expect(sql).toMatch(/\borg_id\s*=\s*\$1\b/i);
      } else {
        // A write must carry the company column and take it as $1.
        expect(sql).toMatch(/\borg_id\b/i);
        expect(sql).toMatch(/\$1\b/);
      }
    });
  }
});
