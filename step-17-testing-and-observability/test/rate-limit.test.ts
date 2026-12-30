import { describe, expect, it } from "vitest";
import type { Tenant } from "../src/tenant";
import {
  EMBEDDING_LIMIT_MAX,
  READ_LIMIT_MAX,
  userStateFor,
  WRITE_LIMIT_MAX,
} from "../src/user-state";
import {
  callMcp,
  callToolConfirmed as callTool,
  createUser,
  mintToken,
} from "./helpers";

/**
 * The per-user write limit lives in the user's UserState Durable Object, so it
 * holds across requests and clients. clear_draft is a write tool that needs no
 * database, which lets this test exercise the limit without a Neon branch.
 */
describe("write-tool rate limit", () => {
  it("blocks the 21st write call with a clear retry time and keeps read-only tools working", async () => {
    const user = await createUser("Rate Limit User");
    const token = await mintToken(user);

    for (let i = 0; i < 20; i += 1) {
      const allowed = await callTool(token, "clear_draft", {}, i + 1);
      expect(allowed.status).toBe(200);
      expect(allowed.body.result.isError).toBeFalsy();
    }

    const blocked = await callTool(token, "clear_draft", {}, 21);
    expect(blocked.status).toBe(200);
    expect(blocked.body.error).toBeUndefined();
    expect(blocked.body.result.isError).toBe(true);

    const text = blocked.body.result.content[0]?.text ?? "";
    expect(text).toMatch(/429 Too Many Requests/);
    expect(text).toMatch(/RATE_LIMITED/);
    expect(text).toMatch(/at most 20 write-tool calls per user per minute/);
    expect(text).toMatch(
      /Try again in \d+ seconds?, at \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
    );
    expect(text).toMatch(/Do not retry sooner; read-only tools still work/);

    // Read-only tools are not counted and still work while writes are blocked.
    const view = await callTool(token, "view_draft", {}, 22);
    expect(view.status).toBe(200);
    expect(view.body.result.isError).toBeFalsy();
    expect(view.body.result.structuredContent).toEqual({
      draft: null,
      itemCount: 0,
      totalQuantity: 0,
    });
  });

  it("keeps independent read, embedding and write buckets per user", async () => {
    const tenant: Tenant = {
      userId: crypto.randomUUID(),
      orgId: crypto.randomUUID(),
      role: "member",
      tier: "shared",
      databaseBinding: null,
    };
    const state = userStateFor(tenant);

    const reads = await Promise.all(
      Array.from({ length: READ_LIMIT_MAX + 1 }, () => state.consumeRead()),
    );
    expect(reads.filter((result) => result.ok)).toHaveLength(READ_LIMIT_MAX);
    expect(reads.filter((result) => !result.ok)).toHaveLength(1);
    const deniedRead = reads.find((result) => !result.ok);
    if (!deniedRead || deniedRead.ok) throw new Error("expected a read denial");
    expect(deniedRead.limit).toBe(READ_LIMIT_MAX);

    // Exhausting reads did not consume the embedding or write budgets.
    const embedding = await state.consumeEmbedding();
    const write = await state.consumeWrite();
    expect(embedding.ok).toBe(true);
    expect(write.ok).toBe(true);
    expect(write.ok && write.limit).toBe(WRITE_LIMIT_MAX);

    const embeddings = await Promise.all(
      Array.from({ length: EMBEDDING_LIMIT_MAX - 1 }, () =>
        state.consumeEmbedding(),
      ),
    );
    expect(embeddings.filter((result) => result.ok)).toHaveLength(
      EMBEDDING_LIMIT_MAX - 1,
    );
    const deniedEmbedding = await state.consumeEmbedding();
    expect(deniedEmbedding.ok).toBe(false);
  });

  it("applies the read limit to tools and extension/resource methods without blocking writes", async () => {
    const user = await createUser("Read Limit Integration");
    const token = await mintToken(user);
    const tenant: Tenant = {
      userId: user.id,
      orgId: user.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    await Promise.all(
      Array.from({ length: READ_LIMIT_MAX }, () =>
        userStateFor(tenant).consumeRead(),
      ),
    );

    const read = await callTool(token, "view_draft", {});
    expect(read.body.result.isError).toBe(true);
    expect(read.body.result.content[0]?.text).toMatch(/429 Too Many Requests/);
    expect(read.body.result.content[0]?.text).toMatch(/RATE_LIMITED/);
    expect(read.body.result.content[0]?.text).toMatch(/read tool or extension calls/);

    const write = await callTool(token, "clear_draft", {});
    expect(write.body.result.isError).toBeFalsy();

    const resource = await callMcp(token, "resources/list", {});
    expect(resource.status).toBe(429);
    expect(resource.body.error?.message).toMatch(/429 Too Many Requests/);
  });

  it("applies the embedding limit before calling Workers AI", async () => {
    const user = await createUser("Embedding Limit Integration");
    const token = await mintToken(user);
    const tenant: Tenant = {
      userId: user.id,
      orgId: user.orgId,
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    };
    await Promise.all(
      Array.from({ length: EMBEDDING_LIMIT_MAX }, () =>
        userStateFor(tenant).consumeEmbedding(),
      ),
    );

    const search = await callTool(token, "find_products", { query: "lamp" });
    expect(search.body.result.isError).toBe(true);
    expect(search.body.result.content[0]?.text).toMatch(/429 Too Many Requests/);
    expect(search.body.result.content[0]?.text).toMatch(/embedding calls/);
  });
});
