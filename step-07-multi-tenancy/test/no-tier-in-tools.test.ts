import createOrderSource from "../src/sales/create-order.ts?raw";
import compareSource from "../src/sales/compare.ts?raw";
import companiesSource from "../src/companies.ts?raw";
import settingsSource from "../src/company-settings.ts?raw";
import ordersSource from "../src/sales/orders.ts?raw";
import questionsSource from "../src/sales/questions.ts?raw";
import schemaSource from "../src/sales/schema.ts?raw";
import summarySource from "../src/sales/summary.ts?raw";
import serverSource from "../src/server.ts?raw";
import { describe, expect, it } from "vitest";

/**
 * Tools must not know which tier a company is on.
 *
 * The router (src/tenant-db.ts) is the only place that maps a tenant to a
 * binding, and the only place the word "enterprise" belongs. A tool that tests
 * the tier, or names a binding, will eventually get it wrong in one branch (the
 * exam's Domain 1 question), so this test reads the tool sources and fails if
 * one grows that knowledge. It is a cheap architectural guard, not a runtime
 * check: the integration test proves the behaviour by flipping a tier.
 */
describe("no tool code knows the tier", () => {
  const toolFiles: Record<string, string> = {
    "src/server.ts": serverSource,
    "src/companies.ts": companiesSource,
    "src/company-settings.ts": settingsSource,
    "src/sales/create-order.ts": createOrderSource,
    "src/sales/compare.ts": compareSource,
    "src/sales/orders.ts": ordersSource,
    "src/sales/questions.ts": questionsSource,
    "src/sales/schema.ts": schemaSource,
    "src/sales/summary.ts": summarySource,
  };

  for (const [file, source] of Object.entries(toolFiles)) {
    it(`${file} names no tier or binding`, () => {
      expect(source, file).not.toMatch(/enterprise/i);
      expect(source, file).not.toMatch(/HYPERDRIVE/);
      expect(source, file).not.toMatch(/databaseBinding|database_binding/);
      expect(source, file).not.toMatch(/tenant\.tier/);
    });
  }
});
