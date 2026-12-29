import { describe, expect, it } from "vitest";
import { EVENTS_EXTENSION_ID } from "../src/events/schema";
import { TASKS_EXTENSION_ID } from "../src/reports/tasks";
import {
  MAX_IMPORT_CSV_BYTES,
  IMPORT_CSV_HEADER,
} from "../src/imports/csv";
import { MAX_POLICY_DOCUMENT_CHARS } from "../src/policy-documents";
import { MAX_PLAYBOOK_FIELD_CHARS } from "../src/company-playbook";
import {
  callMcp,
  callTool,
  createUser,
  mintToken,
  type McpResponse,
} from "./helpers";

/**
 * Input-boundary checks for every tool.
 *
 * Each case sends an argument that is too long, out of range, the wrong enum
 * or the wrong shape. The tool must reject it before touching the database,
 * a Durable Object or the model's output. Cases run with a fresh admin token
 * so the rejection comes from validation, not from a role or scope check.
 */

const EVENTS_CAPABILITIES = {
  extensions: { [EVENTS_EXTENSION_ID]: {} },
};
const TASKS_CAPABILITIES = {
  extensions: { [TASKS_EXTENSION_ID]: {} },
};

function wasRejected(response: McpResponse): boolean {
  if (response.status >= 400) return true;
  if (response.body.error) return true;
  return response.body.result?.isError === true;
}

function rejectionText(response: McpResponse): string {
  if (response.body.error) return response.body.error.message;
  return (response.body.result?.content ?? [])
    .map((block) => block.text ?? "")
    .join("\n");
}

describe("tool input validation", () => {
  it("rejects out-of-range and malformed arguments across tools", async () => {
    const user = await createUser("Input Validation Admin");
    const token = await mintToken(user);

    const cases: Array<[string, string, Record<string, unknown>]> = [
      ["list_company_members", "list_company_members", { extra: true }],
      ["list_my_companies", "list_my_companies", { org_id: "other" }],
      ["get_company_settings", "get_company_settings", { user_id: "other" }],
      [
        "update_company_settings currency",
        "update_company_settings",
        { currency: "US" },
      ],
      [
        "update_company_settings month",
        "update_company_settings",
        { fiscal_year_start_month: 13 },
      ],
      [
        "update_company_settings threshold",
        "update_company_settings",
        { sales_threshold: 1_000_000_000_001 },
      ],
      [
        "update_company_settings negative threshold",
        "update_company_settings",
        { sales_threshold: -0.01 },
      ],
      [
        "update_company_playbook too long",
        "update_company_playbook",
        { sales_targets: "a".repeat(MAX_PLAYBOOK_FIELD_CHARS + 1) },
      ],
      [
        "update_company_playbook extra field",
        "update_company_playbook",
        { sales_targets: "ok", org_id: "other" },
      ],
      [
        "invite_member role",
        "invite_member",
        { email: "person@example.com", role: "owner" },
      ],
      [
        "invite_member email",
        "invite_member",
        { email: "not-an-email", role: "member" },
      ],
      [
        "remove_member email",
        "remove_member",
        { email: "not-an-email" },
      ],
      [
        "remove_member token",
        "remove_member",
        { email: "person@example.com", confirmation_token: "x".repeat(4097) },
      ],
      [
        "search_sales_policy empty",
        "search_sales_policy",
        { question: "   " },
      ],
      [
        "search_sales_policy too long",
        "search_sales_policy",
        { question: "q".repeat(501) },
      ],
      ["find_products empty", "find_products", { query: "" }],
      [
        "find_products too long",
        "find_products",
        { query: "q".repeat(501) },
      ],
      [
        "add_policy_document path",
        "add_policy_document",
        { file: "../escape.md", content: "1. A rule." },
      ],
      [
        "add_policy_document size",
        "add_policy_document",
        { file: "policy.md", content: "1. " + "a".repeat(MAX_POLICY_DOCUMENT_CHARS) },
      ],
      [
        "describe_schema extra",
        "describe_schema",
        { table: "orders" },
      ],
      [
        "answer_business_question enum",
        "answer_business_question",
        { question: "DROP TABLE orders" },
      ],
      [
        "compare_designs enum",
        "compare_designs",
        { question: "not_a_question" },
      ],
      [
        "list_orders date range",
        "list_orders",
        { from: "2026-12-31", to: "2026-01-01" },
      ],
      [
        "list_orders bad date",
        "list_orders",
        { from: "2026-02-30" },
      ],
      ["list_orders limit low", "list_orders", { limit: 0 }],
      ["list_orders limit high", "list_orders", { limit: 51 }],
      [
        "list_orders huge cursor",
        "list_orders",
        { cursor: "c".repeat(201) },
      ],
      [
        "open_order_form email",
        "open_order_form",
        { customer_email: "bad" },
      ],
      [
        "open_order_form item",
        "open_order_form",
        { items: [{ product_name: "Widget", quantity: 1001 }] },
      ],
      [
        "create_order empty items",
        "create_order",
        { customer_email: "buyer@example.com", items: [] },
      ],
      [
        "create_order quantity",
        "create_order",
        {
          customer_email: "buyer@example.com",
          items: [{ product_name: "Widget", quantity: 0 }],
        },
      ],
      [
        "create_order too many items",
        "create_order",
        {
          customer_email: "buyer@example.com",
          items: Array.from({ length: 21 }, () => ({
            product_name: "Widget",
            quantity: 1,
          })),
        },
      ],
      [
        "bulk_import_orders csv size",
        "bulk_import_orders",
        { csv: `${IMPORT_CSV_HEADER.join(",")}\n` + "a".repeat(MAX_IMPORT_CSV_BYTES) },
      ],
      [
        "get_import_status uuid",
        "get_import_status",
        { import_id: "not-a-uuid" },
      ],
      [
        "generate_sales_report year",
        "generate_sales_report",
        { year: 1999 },
      ],
      [
        "generate_sales_report months",
        "generate_sales_report",
        { year: 2026, months: 37 },
      ],
      [
        "start_sales_report year",
        "start_sales_report",
        { year: 2101 },
      ],
      [
        "get_report_status uuid",
        "get_report_status",
        { run_id: "not-a-uuid" },
      ],
      [
        "approve_report uuid",
        "approve_report",
        { run_id: "not-a-uuid" },
      ],
      [
        "add_to_draft email",
        "add_to_draft",
        { customer_email: "bad" },
      ],
      [
        "add_to_draft impossible date",
        "add_to_draft",
        { order_date: "2026-02-30" },
      ],
      [
        "add_to_draft too many items",
        "add_to_draft",
        {
          items: Array.from({ length: 21 }, () => ({
            product_name: "Widget",
            quantity: 1,
          })),
        },
      ],
      ["view_draft extra", "view_draft", { org_id: "other" }],
      ["clear_draft token", "clear_draft", { confirmation_token: "x".repeat(4097) }],
      ["submit_draft extra", "submit_draft", { user_id: "other" }],
      [
        "get_sales_summary groupBy",
        "get_sales_summary",
        { groupBy: "evil" },
      ],
      [
        "get_sales_summary limit",
        "get_sales_summary",
        { groupBy: "month", limit: 51 },
      ],
      [
        "list_recent_events limit",
        "list_recent_events",
        { limit: 51 },
      ],
      [
        "list_recent_events event",
        "list_recent_events",
        { event_name: "order.deleted" },
      ],
    ];

    for (const [label, name, args] of cases) {
      const response = await callTool(token, name, args);
      expect(
        wasRejected(response),
        `${label} should be rejected; got ${JSON.stringify(response.body)}`,
      ).toBe(true);
      expect(rejectionText(response).length, label).toBeGreaterThan(0);
    }
  }, 120_000);

  it("rejects invalid protocols arguments for events, tasks and unknown fields", async () => {
    const user = await createUser("Protocol Validation Admin");
    const token = await mintToken(user);

    const eventCases: Array<[string, Record<string, unknown>]> = [
      [
        "events/poll",
        { name: "order.created", maxAgeMs: 31 * 24 * 60 * 60 * 1000 },
      ],
      ["events/poll", { name: "order.created", maxEvents: 0 }],
      ["events/poll", { name: "order.created", cursor: "c".repeat(501) }],
      [
        "events/subscribe",
        {
          name: "order.created",
          delivery: {
            url: "https://hooks.example.com/events",
            secret: "whsec_" + btoa("a".repeat(32)),
          },
          ttlMs: 59_999,
        },
      ],
      [
        "events/subscribe",
        {
          name: "order.created",
          delivery: {
            url: "https://hooks.example.com/events",
            secret: "whsec_" + btoa("a".repeat(32)),
          },
          maxAgeMs: -1,
        },
      ],
      [
        "events/unsubscribe",
        { name: "order.created", delivery: { url: "https://x.example/events" }, extra: true },
      ],
    ];

    for (const [method, params] of eventCases) {
      const response = await callMcp(token, method, params, 1, {
        modern: true,
        capabilities: EVENTS_CAPABILITIES,
      });
      expect(
        wasRejected(response),
        `${method} ${JSON.stringify(params)} should be rejected`,
      ).toBe(true);
    }

    const oversizedResponses = await callMcp(
      token,
      "tasks/update",
      {
        taskId: "00000000-0000-4000-8000-000000000001",
        inputResponses: Object.fromEntries(
          Array.from({ length: 21 }, (_, index) => [`key${index}`, true]),
        ),
      },
      1,
      { modern: true, capabilities: TASKS_CAPABILITIES },
    );
    expect(wasRejected(oversizedResponses)).toBe(true);

    const tooLongTaskId = await callMcp(
      token,
      "tasks/get",
      { taskId: "x".repeat(201) },
      1,
      { modern: true, capabilities: TASKS_CAPABILITIES },
    );
    expect(wasRejected(tooLongTaskId)).toBe(true);
  }, 120_000);
});
