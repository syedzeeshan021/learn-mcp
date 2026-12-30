import { env, exports } from "cloudflare:workers";
import schema from "../migrations/0001_auth.sql?raw";
import tenantsSchema from "../migrations/0002_tenants.sql?raw";
import ssoSchema from "../migrations/0003_sso.sql?raw";
import auditSchema from "../migrations/0004_audit_log.sql?raw";
import { createAuth } from "../src/auth";
import { MCP_SCOPES } from "../src/scopes";

/**
 * Run a migration file's commented statements through D1.
 *
 * D1's exec runs one statement per line, so a multi-line CREATE TABLE is
 * split into incomplete fragments. Strip the comments and put each statement
 * on one line; the deployed database applies the real files with cf.
 */
function flatten(sql: string): string {
  return sql
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("--"))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function hasTable(name: string): Promise<unknown> {
  return env.AUTH_DB.prepare(
    "select name from sqlite_master where type = 'table' and name = ?",
  )
    .bind(name)
    .first();
}

/**
 * The test runtime starts with an empty D1 database, so the real migrations are
 * applied once, exactly as they are applied to the deployed database.
 */
if (!(await hasTable("user"))) {
  await env.AUTH_DB.exec(schema);
}

if (!(await hasTable("tenants"))) {
  await env.AUTH_DB.exec(flatten(tenantsSchema));
}

if (!(await hasTable("ssoProvider"))) {
  await env.AUTH_DB.exec(flatten(ssoSchema));
}

if (!(await hasTable("audit_log"))) {
  await env.AUTH_DB.exec(flatten(auditSchema));
}

export const BASE_URL = env.BETTER_AUTH_URL ?? "http://localhost:5173";
export const MCP_URL = `${BASE_URL}/mcp`;

export const worker = exports.default;

export function workerFetch(
  input: string,
  init?: RequestInit,
): Promise<Response> {
  if (!worker) throw new Error("The Worker's default export is missing");
  return worker.fetch(input, init);
}

export function testAuth() {
  return createAuth({
    AUTH_DB: env.AUTH_DB,
    BETTER_AUTH_SECRET:
      env.BETTER_AUTH_SECRET ?? "test-secret-that-is-long-enough-32-chars",
    BETTER_AUTH_URL: BASE_URL,
  });
}

export type TestUser = {
  id: string;
  name: string;
  email: string;
  orgId: string;
};

/** The password every test account is created with. */
export const TEST_PASSWORD = "correct-horse-battery-staple";

/** Sign a user up through Better Auth, which also creates their company. */
export async function createUser(
  name: string,
  address?: string,
): Promise<TestUser> {
  const auth = testAuth();
  const email =
    address ??
    `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${crypto.randomUUID()}@example.com`;

  const result = await auth.api.signUpEmail({
    body: { email, password: TEST_PASSWORD, name },
  });

  const membership = await env.AUTH_DB.prepare(
    "select organizationId from member where userId = ? limit 1",
  )
    .bind(result.user.id)
    .first<{ organizationId: string }>();

  if (!membership) throw new Error("personal company was not created");

  return {
    id: result.user.id,
    name: result.user.name,
    email,
    orgId: membership.organizationId,
  };
}

/** The `Cookie` request header value from a response's Set-Cookie headers. */
export function cookieHeader(headers: Headers): string {
  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

/** Sign a test user in and return the cookie header for later requests. */
export async function signInCookie(email: string): Promise<string> {
  const auth = testAuth();
  const { headers } = await auth.api.signInEmail({
    body: { email, password: TEST_PASSWORD },
    returnHeaders: true,
  });
  return cookieHeader(headers);
}

/** The company a browser session currently names, read through Better Auth. */
export async function sessionActiveOrganization(
  cookie: string,
): Promise<string | null> {
  const auth = testAuth();
  const session = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  // The organization plugin adds activeOrganizationId at runtime, beyond the
  // core session type.
  return (
    (
      session?.session as { activeOrganizationId?: string | null } | undefined
    )?.activeOrganizationId ?? null
  );
}

/** Switch the company a browser session names, as the plugin's page would. */
export async function switchCompany(
  cookie: string,
  orgId: string,
): Promise<string> {
  const auth = testAuth();
  const { headers } = await auth.api.setActiveOrganization({
    body: { organizationId: orgId },
    headers: new Headers({ cookie }),
    returnHeaders: true,
  });
  return cookieHeader(headers);
}

/**
 * Stand in for the operator's `npm run verify-email -- <address>`.
 *
 * The deployed script runs the same update through the Cloudflare CLI; in a
 * test the same statement goes straight to the test database.
 */
export async function markEmailVerified(email: string): Promise<void> {
  await env.AUTH_DB.prepare(
    "update user set emailVerified = 1 where lower(email) = ?",
  )
    .bind(email.toLowerCase())
    .run();
}

export type SsoProviderRow = {
  providerId: string;
  issuer: string;
  domain: string;
  organizationId: string | null;
  oidcConfig: string | null;
};

/** Insert a provider directly, as registration would, minus the plugin. */
export async function insertSsoProvider(input: {
  providerId: string;
  orgId: string;
  domain: string;
  issuer: string;
  userId: string;
}): Promise<void> {
  await env.AUTH_DB.prepare(
    `insert into ssoProvider
       (id, issuer, oidcConfig, samlConfig, userId, providerId, organizationId, domain)
     values (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      crypto.randomUUID(),
      input.issuer,
      JSON.stringify({
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        skipDiscovery: true,
        authorizationEndpoint: `${BASE_URL}/mock-idp/authorize`,
        tokenEndpoint: `${BASE_URL}/mock-idp/token`,
        jwksEndpoint: `${BASE_URL}/mock-idp/jwks`,
      }),
      null,
      input.userId,
      input.providerId,
      input.orgId,
      input.domain,
    )
    .run();
}

export async function findSsoProvider(
  providerId: string,
): Promise<SsoProviderRow | null> {
  return env.AUTH_DB.prepare(
    `select providerId, issuer, domain, organizationId, oidcConfig
       from ssoProvider where providerId = ?`,
  )
    .bind(providerId)
    .first<SsoProviderRow>();
}

/** A member's stored role, or null when they are not a member. */
export async function storedMemberRole(
  orgId: string,
  userId: string,
): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(
    "select role from member where organizationId = ? and userId = ?",
  )
    .bind(orgId, userId)
    .first<{ role: string }>();
  return row?.role ?? null;
}

/**
 * Mint an access token for the user, as the OAuth provider would. Passing an
 * org id puts it in the token, like the company chosen at connect time.
 */
export async function mintToken(
  user: TestUser,
  options: {
    orgId?: string;
    audience?: string;
    issuer?: string;
    scopes?: readonly string[];
    expiresInSeconds?: number;
  } = {},
): Promise<string> {
  const auth = testAuth();
  const now = Math.floor(Date.now() / 1000);

  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        sub: user.id,
        iss: options.issuer ?? `${BASE_URL}/api/auth`,
        aud: options.audience ?? MCP_URL,
        // requireMcpAuth requires this claim: it names the client the
        // token was issued to (the real provider sets it too).
        azp: "test-client",
        scope: (options.scopes ?? MCP_SCOPES).join(" "),
        iat: now,
        exp: now + (options.expiresInSeconds ?? 600),
        // Real tokens carry the company chosen at connect time (or a session
        // id the resolver can read it from). Tests default to the user's own.
        activeOrganizationId: options.orgId ?? user.orgId,
      },
    },
  });

  return token;
}

/** Add a user to a company with a role, as an invitation acceptance would. */
export async function addMember(
  orgId: string,
  userId: string,
  role: "admin" | "member",
): Promise<void> {
  await env.AUTH_DB.prepare(
    "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
  )
    .bind(crypto.randomUUID(), orgId, userId, role, new Date().toISOString())
    .run();
}

/** Change a member's role, as an admin demoting them would. */
export async function setMemberRole(
  orgId: string,
  userId: string,
  role: "admin" | "member",
): Promise<void> {
  await env.AUTH_DB.prepare(
    "update member set role = ? where organizationId = ? and userId = ?",
  )
    .bind(role, orgId, userId)
    .run();
}

/** Remove a member, as an admin removing them would. */
export async function removeMember(
  orgId: string,
  userId: string,
): Promise<void> {
  await env.AUTH_DB.prepare(
    "delete from member where organizationId = ? and userId = ?",
  )
    .bind(orgId, userId)
    .run();
}

/** Put a company on a tier, as the tenant router will read it. */
export async function setTenantTier(
  orgId: string,
  tier: "shared" | "enterprise",
  databaseBinding: string | null = null,
): Promise<void> {
  await env.AUTH_DB.prepare(
    `insert into tenants (org_id, tier, database_binding) values (?, ?, ?)
       on conflict(org_id) do update set
         tier = excluded.tier,
         database_binding = excluded.database_binding`,
  )
    .bind(orgId, tier, databaseBinding)
    .run();
}

export type RpcResult = {
  id: number;
  result: {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    resources?: Array<{ uri: string; name: string }>;
    resourceTemplates?: Array<{ uriTemplate: string; name: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string }>;
    messages?: Array<{ role: string; content: { type: string; text: string } }>;
    tools?: Array<{
      name: string;
      inputSchema?: Record<string, unknown>;
      description?: string;
      _meta?: Record<string, unknown>;
    }>;
    skills?: Array<{
      uri: string;
      frontmatter: Record<string, unknown>;
      resources:
        | Array<{ uri: string; digest: string; size: number }>
        | "dynamic";
    }>;
    skill?: {
      uri: string;
      frontmatter: Record<string, unknown>;
      resources:
        | Array<{ uri: string; digest: string; size: number }>
        | "dynamic";
    };
    ttlMs?: number;
    cacheScope?: string;
    capabilities?: Record<string, unknown>;
    resultType?: string;
  };
  error?: { code: number; message: string };
};

export type McpResponse = {
  status: number;
  headers: Headers;
  body: RpcResult;
};

/** Send one JSON-RPC request to the Worker's /mcp endpoint. */
export async function callMcp(
  token: string | undefined,
  method: string,
  params: Record<string, unknown>,
  id = 1,
  options: {
    modern?: boolean;
    capabilities?: Record<string, unknown>;
  } = {},
): Promise<McpResponse> {
  const headers: Record<string, string> = {
    // A request built in a test has no Host header; the MCP handler checks it.
    Host: new URL(MCP_URL).host,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  let requestParams = params;
  if (options.modern) {
    const protocolVersion = "2026-07-28";
    headers["MCP-Protocol-Version"] = protocolVersion;
    headers["Mcp-Method"] = method;
    if (typeof params.uri === "string") headers["Mcp-Name"] = params.uri;
    if (typeof params.name === "string") headers["Mcp-Name"] = params.name;
    if (typeof params.taskId === "string") headers["Mcp-Name"] = params.taskId;
    requestParams = {
      ...params,
      _meta: {
        ...((params._meta as Record<string, unknown> | undefined) ?? {}),
        "io.modelcontextprotocol/protocolVersion": protocolVersion,
        "io.modelcontextprotocol/clientInfo": {
          name: "learn-mcp-test",
          version: "1.0.0",
        },
        "io.modelcontextprotocol/clientCapabilities": options.capabilities ?? {},
      },
    };
  }

  const response = await workerFetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params: requestParams,
    }),
  });

  const text = await response.text();
  const json = text
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => line.slice("data: ".length))
    .join("\n");

  const body = (json || text).trim();

  return {
    status: response.status,
    headers: response.headers,
    body: (body ? JSON.parse(body) : {}) as RpcResult,
  };
}

export function callTool(
  token: string | undefined,
  name: string,
  args: Record<string, unknown>,
  id = 1,
): Promise<McpResponse> {
  return callMcp(token, "tools/call", { name, arguments: args }, id);
}

type ConfirmationChallenge = {
  confirmationRequired?: boolean;
  confirmationToken?: string;
};

/**
 * Call a tool that now requires confirmation using the two-call fallback:
 * if the first call returns a challenge, send the sealed token back with the
 * same arguments. Ordinary errors and non-destructive tools pass straight
 * through.
 */
export async function callToolConfirmed(
  token: string | undefined,
  name: string,
  args: Record<string, unknown>,
  id = 1,
): Promise<McpResponse> {
  const first = await callTool(token, name, args, id);
  const result = first.body.result as unknown as
    | {
        isError?: boolean;
        structuredContent?: ConfirmationChallenge;
      }
    | undefined;
  if (
    first.status !== 200 ||
    result?.isError ||
    result?.structuredContent?.confirmationRequired !== true
  ) {
    return first;
  }
  const confirmationToken = result.structuredContent.confirmationToken;
  if (!confirmationToken) {
    throw new Error("confirmation challenge did not include a token");
  }
  return callTool(
    token,
    name,
    { ...args, confirmation_token: confirmationToken },
    id + 1,
  );
}
