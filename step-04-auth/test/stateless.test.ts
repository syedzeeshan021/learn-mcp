import { beforeAll, describe, expect, it } from "vitest";
import {
  callMcp,
  callTool,
  createUser,
  mintToken,
  type TestUser,
} from "./helpers";

const TITLES = Array.from({ length: 20 }, (_, i) => `Concurrent note ${i + 1}`);

let user: TestUser;
let token: string;

beforeAll(async () => {
  user = await createUser("Writer");
  token = await mintToken(user);
}, 60_000);

describe("create_note under concurrent requests", () => {
  it("gives each of 20 concurrent callers its own note", async () => {
    // All 20 calls start before any of them settles, so they overlap in the
    // same Worker isolate, exactly where shared state would show up.
    const results = await Promise.all(
      TITLES.map((title, i) =>
        callTool(token, "create_note", { title, body: `Body for ${title}` }, i + 1),
      ),
    );

    const created = results.map((result, i) => {
      expect(result.body.id).toBe(i + 1);
      expect(result.body.result.isError).toBeUndefined();

      const text = result.body.result.content[0]?.text ?? "";
      expect(text).toContain(TITLES[i]);

      return result.body.result.structuredContent as {
        id: string;
        title: string;
      };
    });

    created.forEach((note, i) => expect(note.title).toBe(TITLES[i]));
    // Every call got its own note, never another caller's.
    expect(new Set(created.map((note) => note.id)).size).toBe(TITLES.length);

    // And the notes survived the requests in KV, where any copy can read them.
    const listed = await callTool(token, "list_notes", { limit: 50 }, 99);
    const page = listed.body.result.structuredContent as {
      total: number;
    };
    expect(page.total).toBe(TITLES.length);
  }, 30_000);
});

describe("recoverable errors", () => {
  it("explains a missing note instead of throwing", async () => {
    const id = crypto.randomUUID();

    const got = await callTool(token, "get_note", { id }, 200);
    expect(got.body.result.isError).toBe(true);
    expect(got.body.result.content[0]?.text).toContain("not found");
    expect(got.body.result.content[0]?.text).toContain("list_notes");

    const deleted = await callTool(token, "delete_note", { id }, 201);
    expect(deleted.body.result.isError).toBe(true);
    expect(deleted.body.result.content[0]?.text).toContain("nothing was deleted");
  }, 30_000);

  it("reports invalid input as a tool error", async () => {
    const bad = await callTool(token, "get_note", { id: "not-a-uuid" }, 202);
    expect(bad.body.result.isError).toBe(true);
    expect(bad.body.result.content[0]?.text).toContain("Invalid UUID");
  }, 30_000);
});

describe("notes as resources", () => {
  it("lists a note at note://{id} and returns its text from resources/read", async () => {
    const created = await callTool(
      token,
      "create_note",
      { title: "Attach me", body: "This note is a resource too." },
      300,
    );
    const note = created.body.result.structuredContent as {
      id: string;
      title: string;
    };

    const listed = await callMcp(token, "resources/list", {}, 301);
    const uris = (listed.body.result.resources ?? []).map(
      (resource) => resource.uri,
    );
    expect(uris).toContain(`note://${note.id}`);

    const read = await callMcp(
      token,
      "resources/read",
      { uri: `note://${note.id}` },
      302,
    );
    expect(read.body.result.contents?.[0]?.text).toContain(
      "This note is a resource too.",
    );
  }, 30_000);

  it("reports a missing note as a protocol error, not empty contents", async () => {
    const response = await callMcp(
      token,
      "resources/read",
      { uri: `note://${crypto.randomUUID()}` },
      303,
    );
    expect(response.body.error?.code).toBe(-32602);
  }, 30_000);
});

describe("the summarize_notes prompt", () => {
  it("is listed and scopes its message to an optional tag", async () => {
    const listed = await callMcp(token, "prompts/list", {}, 400);
    expect(listed.body.result.prompts?.map((prompt) => prompt.name)).toContain(
      "summarize_notes",
    );

    const plain = await callMcp(
      token,
      "prompts/get",
      { name: "summarize_notes", arguments: {} },
      401,
    );
    expect(plain.body.result.messages?.[0]?.content.text).toContain("list_notes");

    const tagged = await callMcp(
      token,
      "prompts/get",
      { name: "summarize_notes", arguments: { tag: "Karachi" } },
      402,
    );
    expect(tagged.body.result.messages?.[0]?.content.text).toContain("Karachi");
  }, 30_000);
});
