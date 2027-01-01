/**
 * Deliberately bad counter-example from step 02.
 *
 * NOT registered on the server: this file exists only to compare with the
 * real tools in src/server.ts. The note tools it parodied were replaced by
 * the sales tools in step 05. Do not copy this pattern.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNoteTool(server: McpServer) {
  server.registerTool(
    "thing",
    {
      // No description, no annotations, no output schema.
      // Every field is optional and unconstrained, so the model has to guess.
      inputSchema: z.object({
        data: z.string().optional(),
        id: z.any().optional(), // z.any() on purpose: the bad version accepts anything
      }),
    },
    async ({ data, id }) => ({
      // No error path, no structure: just whatever came in.
      content: [
        { type: "text", text: `data=${data ?? ""} id=${JSON.stringify(id)}` },
      ],
    }),
  );
}
