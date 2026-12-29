import { describe, expect, it } from "vitest";
import { MCP_SCOPES, SCOPES } from "../src/scopes";
import {
  addMember,
  BASE_URL,
  callMcp,
  callTool,
  createUser,
  mintToken,
  workerFetch,
} from "./helpers";

const WRITE_TOOLS = [
  "create_order",
  "bulk_import_orders",
  "generate_sales_report",
  "start_sales_report",
  "add_to_draft",
  "clear_draft",
  "submit_draft",
] as const;

const ADMIN_TOOLS = [
  "list_company_members",
  "update_company_settings",
  "update_company_playbook",
  "invite_member",
  "remove_member",
  "add_policy_document",
  "approve_report",
] as const;

function challenge(response: { headers: Headers }): string {
  return response.headers.get("www-authenticate") ?? "";
}

describe("MCP token validation", () => {
  it("rejects a token minted for another issuer", async () => {
    const user = await createUser("Wrong issuer");
    const token = await mintToken(user, {
      issuer: "https://other-auth.example/api/auth",
    });

    const response = await callMcp(token, "tools/list", {});
    expect(response.status).toBe(401);
    expect(challenge(response)).toContain("Bearer");
    expect(challenge(response)).toContain("invalid_token");
    expect(challenge(response)).toContain("resource_metadata=");
  });

  it("rejects an expired token", async () => {
    const user = await createUser("Expired token");
    const token = await mintToken(user, { expiresInSeconds: -60 });

    const response = await callMcp(token, "tools/list", {});
    expect(response.status).toBe(401);
    expect(challenge(response)).toContain("invalid_token");
  });

  it("rejects a token minted for another audience", async () => {
    const user = await createUser("Wrong audience scopes");
    const token = await mintToken(user, {
      audience: "https://someone-else.example/mcp",
    });

    const response = await callMcp(token, "tools/list", {});
    expect(response.status).toBe(401);
    expect(challenge(response)).toContain("invalid_token");
  });

  it("closes unknown paths instead of passing them to the MCP handler", async () => {
    const response = await workerFetch(`${BASE_URL}/not-an-mcp-endpoint`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });

    expect(response.status).toBe(404);
    expect(await response.text()).toContain("not_found");
  });
});

describe("per-tool OAuth scopes", () => {
  it("advertises the MCP scopes in protected resource metadata", async () => {
    const response = await workerFetch(
      `${BASE_URL}/.well-known/oauth-protected-resource/mcp`,
    );
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as {
      scopes_supported?: string[];
    };
    for (const scope of MCP_SCOPES) {
      expect(metadata.scopes_supported).toContain(scope);
    }
  });

  it("asks an unauthenticated client for every MCP scope upfront", async () => {
    const response = await callMcp(undefined, "tools/list", {});
    expect(response.status).toBe(401);
    // Clients that do not perform 403 scope step-up (ChatGPT's connector) need
    // read, write and admin named in the initial challenge to grant them at
    // connect time. Each tool still checks its own scope on every call.
    expect(challenge(response)).toContain(
      `scope="${[...MCP_SCOPES].join(" ")}"`,
    );
  });

  it("answers 403 insufficient_scope when the token lacks the baseline read scope", async () => {
    const user = await createUser("No baseline scope");
    const token = await mintToken(user, { scopes: [SCOPES.write] });

    const response = await callMcp(token, "tools/list", {});
    expect(response.status).toBe(403);
    const header = challenge(response);
    expect(header).toContain('error="insufficient_scope"');
    expect(header).toContain(`scope="${SCOPES.read}"`);
    expect(header).toContain("resource_metadata=");
  });

  it("allows read tools with mcp:read and refuses write tools with 403", async () => {
    const user = await createUser("Read only");
    const token = await mintToken(user, { scopes: [SCOPES.read] });

    const read = await callTool(token, "list_my_companies", {});
    expect(read.status).toBe(200);
    expect(read.body.result.isError).toBeUndefined();

    const write = await callTool(token, "create_order", {
      customer_email: "nobody@example.com",
      items: [{ product_name: "Desk Lamp", quantity: 1 }],
    });
    expect(write.status).toBe(403);
    const header = challenge(write);
    expect(header).toContain('error="insufficient_scope"');
    expect(header).toContain(`scope="${SCOPES.write}"`);
    expect(header).toContain("resource_metadata=");
  });

  it("refuses every write tool when the token only has mcp:read", async () => {
    const user = await createUser("Write scope gate");
    const token = await mintToken(user, { scopes: [SCOPES.read] });

    for (const name of WRITE_TOOLS) {
      const response = await callTool(token, name, {});
      expect(response.status, name).toBe(403);
      expect(challenge(response), name).toContain(
        `scope="${SCOPES.write}"`,
      );
    }
  });

  it("refuses every admin tool when the token lacks mcp:admin", async () => {
    const user = await createUser("Admin scope gate");
    const token = await mintToken(user, {
      scopes: [SCOPES.read, SCOPES.write],
    });

    for (const name of ADMIN_TOOLS) {
      const response = await callTool(token, name, {});
      expect(response.status, name).toBe(403);
      expect(challenge(response), name).toContain(
        `scope="${SCOPES.admin}"`,
      );
    }
  });

  it("still checks the database role after the mcp:admin scope check passes", async () => {
    const admin = await createUser("Role admin");
    const member = await createUser("Role member");
    await addMember(admin.orgId, member.id, "member");

    const memberToken = await mintToken(member, {
      orgId: admin.orgId,
      scopes: [SCOPES.read, SCOPES.admin],
    });
    const asMember = await callTool(memberToken, "list_company_members", {});
    expect(asMember.status).toBe(200);
    expect(asMember.body.result.isError).toBe(true);
    expect(asMember.body.result.content[0]?.text).toContain("403 Forbidden");

    const adminToken = await mintToken(admin, {
      scopes: [SCOPES.read, SCOPES.admin],
    });
    const asAdmin = await callTool(adminToken, "list_company_members", {});
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body.result.isError).toBeUndefined();
  });
});
