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
import productSearchSource from "../src/retrieval/product-search.ts?raw";
import policySearchSource from "../src/retrieval/policy-search.ts?raw";
import policyStoreSource from "../src/retrieval/policy-store.ts?raw";
import thresholdSource from "../src/retrieval/threshold.ts?raw";
import policyDocumentsSource from "../src/policy-documents.ts?raw";
import skillsSource from "../src/skills.ts?raw";
import companyPlaybookSource from "../src/company-playbook.ts?raw";
import importCsvSource from "../src/imports/csv.ts?raw";
import importMessagesSource from "../src/imports/messages.ts?raw";
import importStoreSource from "../src/imports/store.ts?raw";
import importOrderSource from "../src/imports/import-order.ts?raw";
import importConsumerSource from "../src/imports/consumer.ts?raw";
import reportSchemaSource from "../src/reports/schema.ts?raw";
import reportStoreSource from "../src/reports/store.ts?raw";
import reportSummarySource from "../src/reports/summary.ts?raw";
import reportWorkflowSource from "../src/reports/workflow.ts?raw";
import reportStatusSource from "../src/reports/status.ts?raw";
import reportTasksSource from "../src/reports/tasks.ts?raw";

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
    "src/retrieval/policy-search.ts": policySearchSource,
    "src/retrieval/product-search.ts": productSearchSource,
    "src/retrieval/policy-store.ts": policyStoreSource,
    "src/retrieval/threshold.ts": thresholdSource,
    "src/policy-documents.ts": policyDocumentsSource,
    "src/skills.ts": skillsSource,
    "src/company-playbook.ts": companyPlaybookSource,
    "src/imports/csv.ts": importCsvSource,
    "src/imports/messages.ts": importMessagesSource,
    "src/imports/store.ts": importStoreSource,
    "src/imports/import-order.ts": importOrderSource,
    "src/imports/consumer.ts": importConsumerSource,
    "src/reports/schema.ts": reportSchemaSource,
    "src/reports/store.ts": reportStoreSource,
    "src/reports/summary.ts": reportSummarySource,
    "src/reports/workflow.ts": reportWorkflowSource,
    "src/reports/status.ts": reportStatusSource,
    "src/reports/tasks.ts": reportTasksSource,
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
