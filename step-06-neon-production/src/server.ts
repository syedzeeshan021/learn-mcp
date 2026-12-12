import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { compareDesigns } from "./sales/compare";
import { createOrder, OrderValidationError } from "./sales/create-order";
import { listOrders, ordersPageText } from "./sales/orders";
import {
  answerQuestion,
  QUESTION_IDS,
  QUESTIONS,
} from "./sales/questions";
import { describeSchema } from "./sales/schema";
import { getSalesSummary } from "./sales/summary";
import { listCompanyMembers, type Tenant } from "./tenant";

/**
 * A tool error the model can act on: MCP returns it as a normal result with
 * `isError: true`, so the conversation continues and the model can retry or
 * change its arguments, instead of the call throwing and the transport dying.
 */
function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

/**
 * A short, row-free description of an unexpected error.
 *
 * Postgres errors can quote the failing row ("Key (org_id, order_id)=(...)"),
 * so the raw message never goes back to the model or into the logs (book
 * lesson 19.10). The SQLSTATE code is enough to tell "retry" from "ask".
 */
function safeError(error: unknown): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String(error.code)
      : undefined;
  if (code) return `database error ${code}`;
  return error instanceof Error ? error.name : "unknown error";
}

/**
 * The same data as text, for clients that show the model only text content.
 * Results are small and capped, so this stays cheap.
 */
function dataText(value: unknown) {
  return { type: "text" as const, text: JSON.stringify(value, null, 2) };
}

/** One cell of a query result. The fixed queries return text, numbers or null. */
const resultValue = z.union([z.string(), z.number(), z.null()]);
const resultRow = z.record(z.string(), resultValue);

/** The enum help the model reads: each question id and what it answers. */
const QUESTION_HELP = QUESTION_IDS.map(
  (id) => `${id}: ${QUESTIONS[id].summary}`,
).join(" ");

const questionInput = z.object({
  question: z
    .enum(QUESTION_IDS)
    .describe(`The fixed question to run. ${QUESTION_HELP}`),
});

const listOrdersInput = z.object({
  from: z.iso
    .date()
    .optional()
    .describe("First order date to include (YYYY-MM-DD), inclusive."),
  to: z.iso
    .date()
    .optional()
    .describe("Last order date to include (YYYY-MM-DD), inclusive."),
  customer: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe("Part of a customer name; case-insensitive."),
  product: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "Part of a product name; only orders that contain that product.",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("Rows per page (1-50, default 20)."),
  cursor: z
    .string()
    .max(200)
    .optional()
    .describe(
      "nextCursor from the previous page. Leave it out for the first page.",
    ),
});

const summaryInput = z.object({
  groupBy: z
    .enum(["month", "product", "customer"])
    .describe("What to total by: month, product or customer."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(12)
    .describe("How many groups to return (1-50, default 12)."),
});

const createOrderInput = z.object({
  customer_email: z
    .email()
    .max(254)
    .describe(
      "The customer's exact email address, as stored (customers are unique by email inside a company).",
    ),
  order_date: z.iso
    .date()
    .optional()
    .describe("Order date (YYYY-MM-DD). Defaults to today."),
  items: z
    .array(
      z.object({
        product_name: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .describe("The product's exact name, case-sensitive."),
        quantity: z.number().int().min(1).max(1000).describe("Units ordered."),
      }),
    )
    .min(1)
    .max(20)
    .describe("Order lines. Each product may appear once."),
});

/**
 * Build a fresh MCP server for one request and register its tools.
 *
 * This runs on every request, so nothing here may be shared between requests:
 * each call gets its own McpServer instance. Business data is read from Neon
 * through a per-request connection (src/db.ts), never kept in memory.
 */
export function createServer(tenant: Tenant): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-06",
    version: "1.0.0",
  });

  // Admin-only on purpose: the role check runs in the handler on every call.
  // Hiding a tool from a list does not stop anyone calling it by name.
  server.registerTool(
    "list_company_members",
    {
      description:
        "List the people in your company and their roles. Admins only: members get a permission error.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            email: z.string(),
            role: z.string(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      if (tenant.role !== "admin") {
        return toolError(
          "403 Forbidden: only company admins can list members. Ask an admin of your company for access.",
        );
      }

      const members = await listCompanyMembers(env.AUTH_DB, tenant.orgId);

      return {
        content: [
          {
            type: "text",
            text: `Your company has ${members.length} member(s).`,
          },
        ],
        structuredContent: { members },
      };
    },
  );

  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the sales database behind your company's data: each table's columns, types, primary key, foreign keys, unique and check constraints. Use it when the user asks how the data is organized, what a table means, or which column to use. It returns no business rows.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            columns: z.array(
              z.object({
                name: z.string(),
                type: z.string(),
                notNull: z.boolean(),
              }),
            ),
            constraints: z.array(
              z.object({ name: z.string(), definition: z.string() }),
            ),
          }),
        ),
      }),
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const description = await forTenant(env, tenant.orgId, (client) =>
          describeSchema(client),
        );

        return {
          content: [
            {
              type: "text",
              text: `Described ${description.tables.length} tables: ${description.tables
                .map((table) => table.name)
                .join(", ")}. Every row is owned by a company through org_id.`,
            },
            dataText(description),
          ],
          structuredContent: description,
        };
      } catch (error) {
        return toolError(
          `Could not describe the schema (${safeError(error)}). Retry once; if it keeps failing, the Neon connection may be unavailable.`,
        );
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one named business question about the signed-in user's company with a fixed, reviewed SQL query. Pick the question from the enum. Use it for any question about sales, revenue, orders, products, categories, customers or cities. It never accepts SQL: you choose the question, the query is fixed.",
      inputSchema: questionInput,
      outputSchema: z.object({
        question: z.string(),
        columns: z.array(z.string()),
        rows: z.array(resultRow),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        const answer = await forTenant(env, tenant.orgId, (client) =>
          answerQuestion(client, tenant.orgId, question),
        );

        return {
          content: [
            {
              type: "text",
              text:
                answer.rows.length === 0
                  ? `${question}: no sales data for your company yet.`
                  : `${question}: ${answer.rows.length} row(s), with columns ${answer.columns.join(", ")}.`,
            },
            dataText({ columns: answer.columns, rows: answer.rows }),
          ],
          structuredContent: answer,
        };
      } catch (error) {
        return toolError(
          `Could not answer ${question} (${safeError(error)}). Retry once; if it keeps failing, the Neon connection may be unavailable.`,
        );
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run one of the same ten named questions against both the raw flat spreadsheet and the normalized tables, and report where the answers differ and which anomalies explain it. Use it when the user asks why normalization matters, whether the spreadsheet can be trusted, or why a flat-table number looks wrong.",
      inputSchema: questionInput,
      outputSchema: z.object({
        question: z.string(),
        normalized: z.object({
          rowCount: z.number().int(),
          rows: z.array(resultRow),
        }),
        flat: z.object({
          rowCount: z.number().int(),
          rows: z.array(resultRow),
        }),
        differences: z.array(
          z.object({
            key: z.string(),
            kind: z.enum([
              "only_in_flat",
              "only_in_normalized",
              "value_differs",
            ]),
            column: z.string().optional(),
            flat: resultValue.optional(),
            normalized: resultValue.optional(),
          }),
        ),
        anomalies: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      try {
        const comparison = await forTenant(env, tenant.orgId, (client) =>
          compareDesigns(client, tenant.orgId, question),
        );

        return {
          content: [
            {
              type: "text",
              text:
                comparison.differences.length === 0
                  ? `${question}: the flat and normalized answers agree. ${comparison.anomalies[0]}`
                  : `${question}: ${comparison.differences.length} difference(s) between the flat and normalized answers. ${comparison.anomalies[0]}`,
            },
            dataText(comparison),
          ],
          structuredContent: comparison,
        };
      } catch (error) {
        return toolError(
          `Could not compare the designs for ${question} (${safeError(error)}). Retry once; if it keeps failing, the Neon connection may be unavailable.`,
        );
      }
    },
  );

  server.registerTool(
    "list_orders",
    {
      description:
        "List your company's orders, newest first, with filters and cursor pagination. Each row has the order id, date, customer, number of lines and total. Filter by a date range, a customer name or a product name. Pass nextCursor back as cursor to get the next page. For totals instead of individual orders, use get_sales_summary.",
      inputSchema: listOrdersInput,
      outputSchema: z.object({
        orders: z.array(
          z.object({
            orderId: z.string(),
            orderDate: z.string(),
            customer: z.string(),
            lines: z.number().int(),
            total: z.number(),
          }),
        ),
        returned: z.number().int(),
        nextCursor: z.string().nullable(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      try {
        const page = await forTenant(env, tenant.orgId, (client) =>
          listOrders(client, tenant.orgId, {
            from,
            to,
            customer,
            product,
            limit,
            cursor,
          }),
        );

        return {
          content: [
            {
              type: "text",
              text: ordersPageText(page),
            },
            dataText(page.orders),
          ],
          structuredContent: page,
        };
      } catch (error) {
        return toolError(
          `Could not list orders (${safeError(error)}). Retry once; if it keeps failing, simplify the filters or check the Neon connection.`,
        );
      }
    },
  );

  server.registerTool(
    "create_order",
    {
      description:
        "Create an order for a customer of your company, with its order lines, in one transaction. Prices are copied from the product catalog at the time of the sale. Writes nothing if any customer or product is unknown: the error says which one. Needs the customer's exact email and exact product names.",
      inputSchema: createOrderInput,
      outputSchema: z.object({
        orderId: z.string(),
        orderDate: z.string(),
        customer: z.string(),
        lines: z.array(
          z.object({
            product: z.string(),
            quantity: z.number().int(),
            unitPrice: z.number(),
            lineTotal: z.number(),
          }),
        ),
        total: z.number(),
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async ({ customer_email, order_date, items }) => {
      const orderDate = order_date ?? new Date().toISOString().slice(0, 10);

      try {
        const created = await forTenant(
          env,
          tenant.orgId,
          (client) =>
            createOrder(client, tenant.orgId, {
              customerEmail: customer_email,
              orderDate,
              items: items.map((item) => ({
                productName: item.product_name,
                quantity: item.quantity,
              })),
            }),
          // The one tool that writes.
          { readOnly: false },
        );

        return {
          content: [
            {
              type: "text",
              text: `Created order ${created.orderId} for ${created.customer}: ${created.lines.length} line(s), total ${created.total}.`,
            },
            dataText(created),
          ],
          structuredContent: created,
        };
      } catch (error) {
        // A validation problem is the caller's to fix, so say what and how.
        if (error instanceof OrderValidationError) {
          return toolError(`${error.message} Nothing was written; fix it and call again.`);
        }
        return toolError(
          `Could not create the order (${safeError(error)}). Nothing was written; retry once.`,
        );
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      description:
        "Totals for your company grouped by month, product or customer: revenue per group, plus units sold for products and order counts for customers. Rows are capped, so check truncated. Use it for aggregate questions; use list_orders to browse individual orders.",
      inputSchema: summaryInput,
      outputSchema: z.object({
        groupBy: z.string(),
        question: z.string(),
        columns: z.array(z.string()),
        rows: z.array(resultRow),
        truncated: z.boolean(),
        revenueShown: z.number(),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ groupBy, limit }) => {
      try {
        const summary = await forTenant(env, tenant.orgId, (client) =>
          getSalesSummary(client, tenant.orgId, groupBy, limit),
        );

        return {
          content: [
            {
              type: "text",
              text: `${summary.rows.length} ${groupBy} group(s) shown, revenue ${summary.revenueShown}${summary.truncated ? "; more groups exist, so raise limit or ask a narrower question" : ""}.`,
            },
            dataText({ columns: summary.columns, rows: summary.rows }),
          ],
          structuredContent: summary,
        };
      } catch (error) {
        return toolError(
          `Could not summarize sales (${safeError(error)}). Retry once; if it keeps failing, check the Neon connection.`,
        );
      }
    },
  );

  return server;
}



