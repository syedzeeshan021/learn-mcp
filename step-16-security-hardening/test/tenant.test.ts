import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  checkReportPublishAuthority,
  listAllTenants,
  resolveBackgroundTenant,
  resolveServiceTenant,
  resolveTenant,
  SYSTEM_EVENT_OUTBOX_SWEEPER_ID,
  SYSTEM_REPORT_EXPIRER_ID,
  tenantEnvelope,
  tenantKey,
  tenantObjectName,
  type Tenant,
} from "../src/tenant";
import {
  addMember,
  callTool,
  callMcp,
  createUser,
  mintToken,
  removeMember,
  setMemberRole,
  setTenantTier,
} from "./helpers";

/**
 * The tenant module: one context per request, built from the token, and the
 * helpers every later step uses to name shared storage.
 *
 * The integration tests go through the real /mcp endpoint, so they also prove
 * that the membership check runs before a tool is reached.
 */

const ctx: Tenant = {
  orgId: "11111111-1111-1111-1111-111111111111",
  userId: "22222222-2222-2222-2222-222222222222",
  role: "member",
  tier: "shared",
  databaseBinding: null,
};

describe("resolveTenant", () => {
  it("resolves the company from the token and defaults to the shared tier", async () => {
    const user = await createUser("Tenant resolver");

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      activeOrganizationId: user.orgId,
    });

    expect(tenant).toEqual({
      userId: user.id,
      orgId: user.orgId,
      // Better Auth's creatorRole is admin, so the first member is an admin.
      role: "admin",
      tier: "shared",
      databaseBinding: null,
    });
  }, 30_000);

  it("reads the enterprise tier and its binding from the tenants table", async () => {
    const user = await createUser("Tenant enterprise");
    await setTenantTier(user.orgId, "enterprise", "HYPERDRIVE_ENTERPRISE");

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      activeOrganizationId: user.orgId,
    });

    expect(tenant?.tier).toBe("enterprise");
    expect(tenant?.databaseBinding).toBe("HYPERDRIVE_ENTERPRISE");
  }, 30_000);

  it("refuses a token whose company the user has left", async () => {
    const user = await createUser("Tenant removed");
    await removeMember(user.orgId, user.id);

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      activeOrganizationId: user.orgId,
    });

    expect(tenant).toBeNull();
  }, 30_000);

  it("reads the current role on every call, so a demotion applies at once", async () => {
    const user = await createUser("Tenant demoted");
    await setMemberRole(user.orgId, user.id, "member");

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      activeOrganizationId: user.orgId,
    });

    expect(tenant?.role).toBe("member");
  }, 30_000);

  it("treats an unknown role as a member, never an admin", async () => {
    const user = await createUser("Tenant unknown role");
    await env.AUTH_DB.prepare(
      "update member set role = 'auditor' where organizationId = ? and userId = ?",
    )
      .bind(user.orgId, user.id)
      .run();

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      activeOrganizationId: user.orgId,
    });

    expect(tenant?.role).toBe("member");
  }, 30_000);

  it("does not fall back when the token names another company", async () => {
    const user = await createUser("Tenant other company");
    const other = await createUser("Tenant other company two");

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      activeOrganizationId: other.orgId,
    });

    expect(tenant).toBeNull();
  }, 30_000);

  it("reads the company from the session when the token has no company claim", async () => {
    const user = await createUser("Tenant session");
    const session = await env.AUTH_DB.prepare(
      "select id from session where userId = ? order by createdAt desc limit 1",
    )
      .bind(user.id)
      .first<{ id: string }>();

    const tenant = await resolveTenant(env.AUTH_DB, {
      sub: user.id,
      sid: session?.id,
    });

    expect(tenant?.orgId).toBe(user.orgId);
  }, 30_000);

  it("fails closed with no company and no session", async () => {
    const user = await createUser("Tenant no company");

    await expect(
      resolveTenant(env.AUTH_DB, { sub: user.id }),
    ).resolves.toBeNull();
  }, 30_000);
});

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey(ctx, "settings")).toBe(`org:${ctx.orgId}:settings`);
    expect(tenantKey(ctx, "limits", "hourly")).toBe(
      `org:${ctx.orgId}:limits:hourly`,
    );
  });

  it("with no parts returns just the company prefix", () => {
    expect(tenantKey(ctx)).toBe(`org:${ctx.orgId}`);
  });

  it("refuses a part that could forge another part of the key", () => {
    expect(() => tenantKey(ctx, "settings:other")).toThrow(/letters, digits/);
    expect(() => tenantKey(ctx, "")).toThrow(/non-empty/);
    expect(() => tenantKey(ctx, "two words")).toThrow(/letters, digits/);
  });
});

describe("tenantObjectName", () => {
  it("names per-user state with the company and the person", () => {
    expect(tenantObjectName(ctx)).toBe(
      `org:${ctx.orgId}:user:${ctx.userId}`,
    );
  });

  it("can name company-wide state with the company alone", () => {
    expect(tenantObjectName(ctx, "company")).toBe(`org:${ctx.orgId}`);
  });

  it("refuses an id that is not a stable identifier", () => {
    expect(() =>
      tenantObjectName({ ...ctx, orgId: "org:another" }),
    ).toThrow(/letters, digits/);
  });
});

describe("tenantEnvelope", () => {
  it("carries the company, the person and the request", () => {
    const envelope = tenantEnvelope(ctx, "request-1");

    expect(envelope).toEqual({
      orgId: ctx.orgId,
      userId: ctx.userId,
      requestId: "request-1",
    });
    // The role and tier stay in the request context: a background handler
    // re-reads them from the database instead of trusting a snapshot.
    expect(Object.keys(envelope)).toEqual(["orgId", "userId", "requestId"]);
  });

  it("refuses an empty request id", () => {
    expect(() => tenantEnvelope(ctx, "")).toThrow(/non-empty/);
  });
});

describe("no tool accepts a tenant", () => {
  const FORBIDDEN = new Set([
    "org",
    "org_id",
    "orgId",
    "organization",
    "organization_id",
    "organizationId",
    "tenant",
    "tenant_id",
    "tenantId",
    "company",
    "company_id",
    "companyId",
    "user",
    "user_id",
    "userId",
  ]);

  type SchemaNode = {
    type?: string;
    properties?: Record<string, SchemaNode>;
    additionalProperties?: unknown;
    items?: SchemaNode;
    anyOf?: SchemaNode[];
    oneOf?: SchemaNode[];
    allOf?: SchemaNode[];
  };

  function walk(schema: SchemaNode, path: string): void {
    if (schema.type === "object" && schema.properties) {
      expect(
        schema.additionalProperties,
        `${path} must reject arguments it did not declare`,
      ).toBe(false);

      for (const [name, child] of Object.entries(schema.properties)) {
        expect(FORBIDDEN.has(name), `${path}.${name} names a tenant`).toBe(
          false,
        );
        walk(child, `${path}.${name}`);
      }
    }

    if (schema.items) walk(schema.items, `${path}[]`);

    for (const key of ["anyOf", "oneOf", "allOf"] as const) {
      (schema[key] ?? []).forEach((child, index) =>
        walk(child, `${path}.${key}[${index}]`),
      );
    }
  }

  it("declares no company or user argument, and rejects undeclared ones", async () => {
    const user = await createUser("Tenant schema");
    const token = await mintToken(user);

    const response = await callMcp(token, "tools/list", {});
    expect(response.status).toBe(200);

    const tools = response.body.result.tools ?? [];
    expect(tools.length).toBeGreaterThan(0);

    for (const tool of tools) {
      walk(
        (tool.inputSchema ?? {}) as SchemaNode,
        `${tool.name}.inputSchema`,
      );
    }
  }, 30_000);

  it("refuses a call that names another company", async () => {
    const user = await createUser("Tenant argument");
    const other = await createUser("Tenant argument other");
    const token = await mintToken(user);

    const response = await callTool(token, "list_company_members", {
      org_id: other.orgId,
    });

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(
      /Unrecognized key: "org_id"/,
    );
  }, 30_000);

  it("refuses an unknown user argument", async () => {
    const user = await createUser("Tenant user argument");
    const token = await mintToken(user);

    const response = await callTool(token, "list_company_members", {
      user_id: user.id,
    });

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(
      /Unrecognized key: "user_id"/,
    );
  }, 30_000);
});

describe("the /mcp endpoint enforces the tenant", () => {
  it("refuses a removed member's token on its next call", async () => {
    const user = await createUser("Tenant removed token");
    const token = await mintToken(user);
    await removeMember(user.orgId, user.id);

    const response = await callTool(token, "list_company_members", {});

    expect(response.status).toBe(403);
  }, 30_000);

  it("refuses a demoted admin calling an admin tool", async () => {
    const user = await createUser("Tenant demoted tool");
    const token = await mintToken(user);

    const before = await callTool(token, "list_company_members", {});
    expect(before.status).toBe(200);
    expect(before.body.result.isError).toBeFalsy();

    await setMemberRole(user.orgId, user.id, "member");

    const after = await callTool(token, "list_company_members", {});
    expect(after.status).toBe(200);
    expect(after.body.result.isError).toBe(true);
    expect(after.body.result.content[0]?.text).toMatch(/403/);
  }, 30_000);
});

describe("background authority", () => {
  it("refuses a removed member and a demoted role when background work resumes", async () => {
    const removed = await createUser("Background Removed");
    const envelope = tenantEnvelope(
      {
        userId: removed.id,
        orgId: removed.orgId,
        role: "admin",
        tier: "shared",
        databaseBinding: null,
      },
      crypto.randomUUID(),
    );
    const before = await resolveBackgroundTenant(env.AUTH_DB, envelope);
    expect(before.allowed).toBe(true);

    await removeMember(removed.orgId, removed.id);
    const afterRemoval = await resolveBackgroundTenant(env.AUTH_DB, envelope);
    expect(afterRemoval.allowed).toBe(false);
    expect(afterRemoval.refusalReason).toMatch(/no longer a member/i);
    // The routing tenant is still returned so the consumer can record the
    // refusal instead of leaving the background work unfinished forever.
    expect(afterRemoval.tenant.orgId).toBe(removed.orgId);

    const demoted = await createUser("Background Demoted");
    const demotedEnvelope = tenantEnvelope(
      {
        userId: demoted.id,
        orgId: demoted.orgId,
        role: "admin",
        tier: "shared",
        databaseBinding: null,
      },
      crypto.randomUUID(),
    );
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'guest' WHERE organizationId = ? AND userId = ?",
    )
      .bind(demoted.orgId, demoted.id)
      .run();
    const afterDemotion = await resolveBackgroundTenant(
      env.AUTH_DB,
      demotedEnvelope,
    );
    expect(afterDemotion.allowed).toBe(false);
    expect(afterDemotion.refusalReason).toMatch(/role/i);
  }, 30_000);

  it("re-checks both people before publishing a report", async () => {
    const starter = await createUser("Publish Authority Starter");
    const approver = await createUser("Publish Authority Approver");
    await addMember(starter.orgId, approver.id, "admin");

    const input = {
      orgId: starter.orgId,
      starterUserId: starter.id,
      approverUserId: approver.id,
    };
    expect(await checkReportPublishAuthority(env.AUTH_DB, input)).toEqual({
      allowed: true,
      reason: null,
    });

    await setMemberRole(starter.orgId, approver.id, "member");
    expect(await checkReportPublishAuthority(env.AUTH_DB, input)).toEqual({
      allowed: false,
      reason: "The approver is no longer an admin of this company.",
    });

    await setMemberRole(starter.orgId, approver.id, "admin");
    await env.AUTH_DB.prepare(
      "UPDATE member SET role = 'guest' WHERE organizationId = ? AND userId = ?",
    )
      .bind(starter.orgId, starter.id)
      .run();
    expect(await checkReportPublishAuthority(env.AUTH_DB, input)).toEqual({
      allowed: false,
      reason:
        "The report's starter no longer has a role permitted to run reports.",
    });
  }, 30_000);

  it("runs scheduled work under its own least-scope service identity", async () => {
    const user = await createUser("Service Identity Company");
    const serviceTenant = await resolveServiceTenant(
      env.AUTH_DB,
      user.orgId,
      SYSTEM_REPORT_EXPIRER_ID,
    );
    expect(serviceTenant).toEqual({
      userId: SYSTEM_REPORT_EXPIRER_ID,
      orgId: user.orgId,
      role: "member",
      tier: "shared",
      databaseBinding: null,
    });
    await expect(
      resolveServiceTenant(env.AUTH_DB, user.orgId, user.id),
    ).rejects.toThrow(/system:/);

    const tenants = await listAllTenants(env.AUTH_DB);
    const swept = tenants.find((tenant) => tenant.orgId === user.orgId);
    expect(swept?.userId).toBe(SYSTEM_EVENT_OUTBOX_SWEEPER_ID);
  }, 30_000);
});
