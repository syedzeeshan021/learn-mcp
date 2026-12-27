import { describe, expect, it } from "vitest";
import { callTool, createUser, mintToken } from "./helpers";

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
});
