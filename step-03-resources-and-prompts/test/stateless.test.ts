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

type RpcResult = {
  id: number;
  result: {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    resources?: Array<{ uri: string; name: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string }>;
    messages?: Array<{
      role: string;
      content: { type: string; text: string };
    }>;
  };
  error?: { code: number; message: string };
};

/**
 * Send one JSON-RPC request through the Worker's real /mcp endpoint and
 * return the parsed response.
 */
async function call(
  method: string,
  params: Record<string, unknown>,
  id: number,
): Promise<RpcResult> {
  const response = await workerFetch("https://example.com/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });

  expect(response.status).toBe(200);

  const body = await response.text();
  // Streamable HTTP answers as Server-Sent Events, one `data:` line per
  // message; protocol errors may come back as a plain JSON body instead.
  const json = body
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length))
    .join("\n");

  return JSON.parse(json || body) as RpcResult;
}

/**
 * Call one tool through the Worker's /mcp endpoint.
 */
async function callTool(
  name: string,
  args: Record<string, unknown>,
  id: number,
): Promise<RpcResult> {
  return call("tools/call", { name, arguments: args }, id);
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

describe("notes as resources", () => {
  it("lists a note at note://{id} and returns its text from resources/read", async () => {
    const created = await callTool(
      "create_note",
      { title: "Attach me", body: "This note is a resource too." },
      300,
    );
    const note = created.result.structuredContent as {
      id: string;
      title: string;
    };

    const listed = await call("resources/list", {}, 301);
    const uris = (listed.result.resources ?? []).map((resource) => resource.uri);
    expect(uris).toContain(`note://${note.id}`);

    const read = await call(
      "resources/read",
      { uri: `note://${note.id}` },
      302,
    );
    expect(read.result.contents?.[0]?.text).toContain(
      "This note is a resource too.",
    );
  }, 30_000);

  it("reports a missing note as a protocol error, not empty contents", async () => {
    const response = await call(
      "resources/read",
      { uri: `note://${crypto.randomUUID()}` },
      303,
    );
    expect(response.error?.code).toBe(-32602);
  }, 30_000);
});

describe("the summarize_notes prompt", () => {
  it("is listed and scopes its message to an optional tag", async () => {
    const listed = await call("prompts/list", {}, 400);
    expect(listed.result.prompts?.map((prompt) => prompt.name)).toContain(
      "summarize_notes",
    );

    const plain = await call(
      "prompts/get",
      { name: "summarize_notes", arguments: {} },
      401,
    );
    expect(plain.result.messages?.[0]?.content.text).toContain("list_notes");

    const tagged = await call(
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "Karachi" } },
      402,
    );
    expect(tagged.result.messages?.[0]?.content.text).toContain("Karachi");
  }, 30_000);
});

