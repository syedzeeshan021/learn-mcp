import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Build a fresh MCP server for one request and register its tools.
 *
 * This runs on every request, so nothing here may be shared between requests:
 * each call gets its own McpServer instance. Anything that must outlive a
 * request belongs in a store (KV, D1, Neon or a Durable Object), not in a
 * variable outside this function.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "1.0.0",
  });

  server.registerTool(
    "greet",
    {
      description:
        "Return a friendly greeting for a person's name. Use it when the user asks to be greeted or wants a hello message.",
      inputSchema: z.object({
        name: z
          .string()
          .min(1)
          .max(100)
          .describe("The name of the person to greet"),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => ({
      content: [
        {
          type: "text",
          text: `Hello, ${name}! Welcome to Stockroom's MCP server.`,
        },
      ],
    }),
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Return the current date and time, optionally in a specific IANA time zone such as 'Asia/Karachi'. Use it for questions about the current time or date.",
      inputSchema: z.object({
        timezone: z
          .string()
          .min(1)
          .optional()
          .describe(
            "IANA time zone name, for example 'Asia/Karachi'. Defaults to UTC.",
          ),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const zone = timezone ?? "UTC";

      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-US", {
          dateStyle: "full",
          timeStyle: "long",
          timeZone: zone,
        }).format(new Date());
      } catch {
        // Intl throws for an unknown zone. Answer with a clear, recoverable
        // error the model can act on instead of letting the call fail.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${zone}". Use an IANA name such as "Asia/Karachi", or omit it for UTC.`,
            },
          ],
        };
      }

      return {
        content: [
          {
            type: "text",
            text: `The current time in ${zone} is ${formatted}.`,
          },
        ],
      };
    },
  );

  return server;
}
