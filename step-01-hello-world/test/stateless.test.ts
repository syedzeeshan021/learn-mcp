import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const NAMES = Array.from({ length: 20 }, (_, i) => `Learner ${i + 1}`);

type ToolResult = {
  id: number;
  result: { content: Array<{ type: string; text: string }> };
};

/**
 * Send one JSON-RPC tools/call for greet through the Worker's real /mcp
 * endpoint, and return the parsed result.
 */
async function callGreet(name: string, id: number): Promise<ToolResult> {
  const response = await exports.default.fetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name } },
    }),
  });

  expect(response.status).toBe(200);

  const body = await response.text();
  // Streamable HTTP answers as Server-Sent Events, one `data:` line per message.
  const json = body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length))
    .join("\n");

  return JSON.parse(json) as ToolResult;
}

describe("greet under concurrent requests", () => {
  it("gives each of 20 concurrent callers its own answer", async () => {
    // All 20 calls start before any of them settles, so they overlap in the
    // same Worker isolate, exactly where shared state would show up.
    const results = await Promise.all(
      NAMES.map((name, i) => callGreet(name, i + 1)),
    );

    results.forEach((result, i) => {
      expect(result.id).toBe(i + 1);

      const text = result.result.content[0]?.text ?? "";
      // The whole answer must belong to this caller: an exact match catches
      // both a missing name and another caller's name leaking in.
      expect(text).toBe(
        `Hello, ${NAMES[i]}! Welcome to Stockroom's MCP server.`,
      );
    });
  }, 30_000);
});
