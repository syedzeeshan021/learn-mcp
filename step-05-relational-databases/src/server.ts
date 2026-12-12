import { McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { withReadOnlyDatabase } from "./db";
import { compareDesigns } from "./sales/compare";
import {
  answerQuestion,
  QUESTION_IDS,
  QUESTIONS,
} from "./sales/questions";
import { describeSchema } from "./sales/schema";
import { listCompanyMembers, type Tenant } from "./tenant";

/**
 * A tool error the model can act on: MCP returns it as a normal result with
 * `isError: true`, so the conversation continues and the model can retry or
 * change its arguments, instead of the call throwing and the transport dying.
 */
function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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

/**
 * Build a fresh MCP server for one request and register its tools.
 *
 * This runs on every request, so nothing here may be shared between requests:
 * each call gets its own McpServer instance. Business data is read from Neon
 * through a per-request connection (src/db.ts), never kept in memory.
 */
export function createServer(tenant: Tenant): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-05",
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
        const description = await withReadOnlyDatabase(env, (client) =>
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
          `Could not describe the schema (${errorMessage(error)}). Retry once; if it keeps failing, the Neon connection may be unavailable.`,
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
        const answer = await withReadOnlyDatabase(env, (client) =>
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
          `Could not answer ${question} (${errorMessage(error)}). Retry once; if it keeps failing, the Neon connection may be unavailable.`,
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
        const comparison = await withReadOnlyDatabase(env, (client) =>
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
          `Could not compare the designs for ${question} (${errorMessage(error)}). Retry once; if it keeps failing, the Neon connection may be unavailable.`,
        );
      }
    },
  );

  return server;
}
