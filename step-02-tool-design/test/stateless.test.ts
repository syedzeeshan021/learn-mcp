import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const TITLES = Array.from({ length: 20 }, (_, i) => `Concurrent note ${i + 1}`);

// cf infers the Worker's exports from a config path, so the type is optional
// even though the default export always exists at runtime.
const worker = exports.default;

function workerFetch(input: string, init: RequestInit): Promise<Response> {
  if (!worker) throw new Error("The Worker's default export is missing");
  return worker.fetch(input, init);
}

type ToolResult = {
  id: number;
  result: {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
  };
};

/**
 * Send one JSON-RPC tools/call through the Worker's real /mcp endpoint and
 * return the parsed result.
 */
async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number,
): Promise<ToolResult> {
  const response = await workerFetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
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

describe("create_note under concurrent requests", () => {
  it("gives each of 20 concurrent callers its own note", async () => {
    // All 20 calls start before any of them settles, so they overlap in the
    // same Worker isolate, exactly where shared state would show up.
    const results = await Promise.all(
      TITLES.map((title, i) =>
        callTool("create_note", { title, body: `Body for ${title}` }, i + 1),
      ),
    );

    const created = results.map((result, i) => {
      expect(result.id).toBe(i + 1);
      expect(result.result.isError).toBeUndefined();

      const text = result.result.content[0]?.text ?? "";
      expect(text).toContain(TITLES[i]);

      return result.result.structuredContent as {
        id: string;
        title: string;
      };
    });

    created.forEach((note, i) => expect(note.title).toBe(TITLES[i]));
    // Every call got its own note, never another caller's.
    expect(new Set(created.map((note) => note.id)).size).toBe(TITLES.length);

    // And the notes survived the requests in KV, where any copy can read them.
    const listed = await callTool("list_notes", { limit: 50 }, 99);
    const page = listed.result.structuredContent as {
      total: number;
    };
    expect(page.total).toBe(TITLES.length);
  }, 30_000);
});

describe("recoverable errors", () => {
  it("explains a missing note instead of throwing", async () => {
    const id = crypto.randomUUID();

    const got = await callTool("get_note", { id }, 200);
    expect(got.result.isError).toBe(true);
    expect(got.result.content[0]?.text).toContain("not found");
    expect(got.result.content[0]?.text).toContain("list_notes");

    const deleted = await callTool("delete_note", { id }, 201);
    expect(deleted.result.isError).toBe(true);
    expect(deleted.result.content[0]?.text).toContain("nothing was deleted");
  }, 30_000);

  it("reports invalid input as a tool error", async () => {
    const bad = await callTool("get_note", { id: "not-a-uuid" }, 202);
    expect(bad.result.isError).toBe(true);
    expect(bad.result.content[0]?.text).toContain("Invalid UUID");
  }, 30_000);
});

