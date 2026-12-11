import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  callMcp,
  callTool,
  createUser,
  MCP_URL,
  mintToken,
  workerFetch,
} from "./helpers";

describe("the /mcp endpoint", () => {
  it("answers 401 with discovery info when no token is sent", async () => {
    const response = await callMcp(undefined, "tools/list", {});

    expect(response.status).toBe(401);

    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain("resource_metadata=");
  }, 30_000);

  it("rejects a token minted for a different server", async () => {
    const user = await createUser("Wrong audience");
    const token = await mintToken(user, {
      audience: "https://someone-else.example/mcp",
    });

    const response = await callMcp(token, "tools/list", {});
    expect(response.status).toBe(401);
  }, 30_000);
});

describe("CORS for browser-based clients", () => {
  it("answers a preflight from an MCP client origin", async () => {
    const response = await workerFetch(MCP_URL, {
      method: "OPTIONS",
      headers: {
        Origin: "https://claude.ai",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "authorization, content-type",
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://claude.ai",
    );
    expect(response.headers.get("access-control-allow-headers")).toContain(
      "authorization",
    );
  }, 30_000);

  it("does not echo an untrusted origin", async () => {
    const response = await workerFetch(MCP_URL, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.example",
        "Access-Control-Request-Method": "POST",
      },
    });

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }, 30_000);

  it("puts CORS headers on the 401 challenge", async () => {
    const response = await workerFetch(MCP_URL, {
      method: "POST",
      headers: {
        Origin: "https://claude.ai",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });

    expect(response.status).toBe(401);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://claude.ai",
    );
    expect(response.headers.get("access-control-expose-headers")).toContain(
      "WWW-Authenticate",
    );
  }, 30_000);
});

describe("the OAuth browser pages", () => {
  it("serves the sign-in page", async () => {
    const response = await workerFetch(`${BASE_URL}/sign-in?client_id=demo`);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(await response.text()).toContain("Sign in to Stockroom");
  }, 30_000);

  it("serves the consent page without reflecting query values as HTML", async () => {
    const payload = encodeURIComponent("<script>alert(1)</script>");
    const response = await workerFetch(
      `${BASE_URL}/consent?client_id=${payload}&scope=notes`,
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Allow access?");
    // The value is read by script and shown as text, never injected as HTML.
    expect(body).not.toContain("<script>alert(1)</script>");
  }, 30_000);
});

describe("tenant isolation", () => {
  it("keeps one user's notes out of another user's calls", async () => {
    const alice = await createUser("Alice");
    const bob = await createUser("Bob");
    const aliceToken = await mintToken(alice);
    const bobToken = await mintToken(bob);

    const created = await callTool(aliceToken, "create_note", {
      title: "Alice only",
      body: "Bob must never read this.",
    });
    const note = created.body.result.structuredContent as { id: string };

    // The stored key is exactly company + owner + note, and Bob cannot even
    // address it: his own prefix holds nothing.
    const aliceKey = `org:${alice.orgId}:user:${alice.id}:note:${note.id}`;
    expect(await env.NOTES.get(aliceKey)).not.toBeNull();
    expect(
      await env.NOTES.get(
        `org:${bob.orgId}:user:${bob.id}:note:${note.id}`,
      ),
    ).toBeNull();

    const read = await callTool(bobToken, "get_note", { id: note.id });
    expect(read.body.result.isError).toBe(true);
    expect(read.body.result.content[0]?.text).toContain("not found");

    const listed = await callTool(bobToken, "list_notes", {});
    const page = listed.body.result.structuredContent as { total: number };
    expect(page.total).toBe(0);

    const aliceRead = await callTool(aliceToken, "get_note", { id: note.id });
    expect(aliceRead.body.result.isError).toBeUndefined();

    const aliceList = await callTool(aliceToken, "list_notes", {});
    const alicePage = aliceList.body.result.structuredContent as {
      total: number;
    };
    expect(alicePage.total).toBe(1);
  }, 60_000);
});

describe("the personal company", () => {
  it("is created at sign-up and set active on the session", async () => {
    const user = await createUser("Session");

    const session = await env.AUTH_DB.prepare(
      "select activeOrganizationId from session where userId = ?",
    )
      .bind(user.id)
      .first<{ activeOrganizationId: string | null }>();

    expect(session?.activeOrganizationId).toBe(user.orgId);
  }, 60_000);
});

describe("company membership", () => {
  it("refuses a token that names a company the user does not belong to", async () => {
    const outsider = await createUser("Outsider");
    const owner = await createUser("Owner");

    // A valid token for the outsider, but for the owner's company.
    const token = await mintToken(outsider, { orgId: owner.orgId });

    const response = await callTool(token, "list_notes", {});
    expect(response.status).toBe(403);
  }, 60_000);
});

describe("company roles", () => {
  it("refuses list_company_members to members and allows admins", async () => {
    const admin = await createUser("Admin");
    const member = await createUser("Member");

    // As if the member had accepted an invitation to the admin's company.
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        member.id,
        "member",
        new Date().toISOString(),
      )
      .run();

    const adminToken = await mintToken(admin, { orgId: admin.orgId });
    const memberToken = await mintToken(member, { orgId: admin.orgId });

    const asMember = await callTool(memberToken, "list_company_members", {});
    expect(asMember.body.result.isError).toBe(true);
    expect(asMember.body.result.content[0]?.text).toContain("admin");

    const asAdmin = await callTool(adminToken, "list_company_members", {});
    expect(asAdmin.body.result.isError).toBeUndefined();

    const { members } = asAdmin.body.result.structuredContent as {
      members: Array<{ id: string; role: string }>;
    };
    expect(members.map((entry) => entry.id)).toContain(member.id);
  }, 60_000);

  it("re-checks the role on every request instead of trusting the token", async () => {
    const admin = await createUser("Demoted");
    const token = await mintToken(admin, { orgId: admin.orgId });

    const before = await callTool(token, "list_company_members", {});
    expect(before.body.result.isError).toBeUndefined();

    // The token is unchanged and still valid, but the membership is not.
    await env.AUTH_DB.prepare(
      "update member set role = 'member' where userId = ? and organizationId = ?",
    )
      .bind(admin.id, admin.orgId)
      .run();

    const after = await callTool(token, "list_company_members", {});
    expect(after.body.result.isError).toBe(true);
  }, 60_000);
});
