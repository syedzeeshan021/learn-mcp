import { env, exports } from "cloudflare:workers";
import schema from "../migrations/0001_auth.sql?raw";
import { createAuth } from "../src/auth";

/**
 * The test runtime starts with an empty D1 database, so the real migration is
 * applied once, exactly as it is applied to the deployed database.
 */
const hasSchema = await env.AUTH_DB.prepare(
  "select name from sqlite_master where type = 'table' and name = 'user'",
).first();

if (!hasSchema) {
  await env.AUTH_DB.exec(schema);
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

/** Sign a user up through Better Auth, which also creates their company. */
export async function createUser(name: string): Promise<TestUser> {
  const auth = testAuth();
  const email = `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${crypto.randomUUID()}@example.com`;

  const result = await auth.api.signUpEmail({
    body: { email, password: "correct-horse-battery-staple", name },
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

/**
 * Mint an access token for the user, as the OAuth provider would. Passing an
 * org id puts it in the token, like the company chosen at connect time.
 */
export async function mintToken(
  user: TestUser,
  options: { orgId?: string; audience?: string } = {},
): Promise<string> {
  const auth = testAuth();
  const now = Math.floor(Date.now() / 1000);

  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        sub: user.id,
        iss: `${BASE_URL}/api/auth`,
        aud: options.audience ?? MCP_URL,
        // requireMcpAuth requires this claim: it names the client the
        // token was issued to (the real provider sets it too).
        azp: "test-client",
        scope: "mcp:read mcp:write",
        iat: now,
        exp: now + 600,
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

export type RpcResult = {
  id: number;
  result: {
    content: Array<{ type: string; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    resources?: Array<{ uri: string; name: string }>;
    contents?: Array<{ uri: string; mimeType?: string; text?: string }>;
    prompts?: Array<{ name: string }>;
    messages?: Array<{ role: string; content: { type: string; text: string } }>;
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
): Promise<McpResponse> {
  const headers: Record<string, string> = {
    // A request built in a test has no Host header; the MCP handler checks it.
    Host: new URL(MCP_URL).host,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await workerFetch(MCP_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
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
