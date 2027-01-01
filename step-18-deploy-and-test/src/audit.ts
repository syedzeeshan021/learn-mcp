import type { Tenant } from "./tenant";
import type { RateLimitBucket } from "./rate-limit";

/**
 * Audit log of MCP tool calls.
 *
 * One row records who called which tool, when, and a small outcome enum. The
 * log never stores tool arguments, tool results, headers, tokens, confirmation
 * state, email addresses, names or any customer data: those can contain
 * secrets or personal information, and the log is meant to answer "who did
 * what, and did it succeed?" not to duplicate the business database.
 *
 * The table is in the auth D1 database (migration 0004_audit_log.sql), beside
 * memberships, because this is security metadata rather than business data.
 * No MCP tool exposes it.
 */

export const AUDIT_RESULTS = [
  "ok",
  "error",
  "denied",
  "rate_limited",
  "confirmation_required",
  "task",
] as const;

export type AuditResult = (typeof AUDIT_RESULTS)[number];

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** Keep only a declared-tool-shaped name; never store arbitrary request text. */
export function safeAuditToolName(value: unknown): string {
  return typeof value === "string" && TOOL_NAME_PATTERN.test(value)
    ? value
    : "unknown";
}

export type McpRequestAudit = {
  method: string;
  /** Only present for tools/call; already normalized to a safe tool name. */
  toolName: string | null;
  /** Rate-limit bucket to apply before the handler, or null for tools/call. */
  rateLimit: RateLimitBucket | null;
};

const WRITE_METHODS = new Set([
  "events/subscribe",
  "events/unsubscribe",
  "tasks/cancel",
  "tasks/update",
]);

/** Inspect a parsed JSON-RPC request body for auditing and extension limits. */
export function inspectMcpRequest(body: unknown): McpRequestAudit | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  const record = body as { method?: unknown; params?: unknown };
  if (typeof record.method !== "string") return null;
  const method = record.method;

  if (method === "tools/call") {
    const params =
      typeof record.params === "object" &&
      record.params !== null &&
      !Array.isArray(record.params)
        ? (record.params as { name?: unknown })
        : {};
    // Read/write/embedding limits for tool calls are enforced inside each
    // tool handler so the response stays a normal MCP tool error result.
    return {
      method,
      toolName: safeAuditToolName(params.name),
      rateLimit: null,
    };
  }

  return {
    method,
    toolName: null,
    rateLimit: WRITE_METHODS.has(method) ? "write" : "read",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOfContent(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) =>
      isRecord(block) && typeof block.text === "string" ? block.text : "",
    )
    .join(" ");
}

function classifyErrorText(text: string): AuditResult {
  if (/^\s*429\b/.test(text) || /\bRATE_LIMITED\b/.test(text)) {
    return "rate_limited";
  }
  if (/^\s*403\b/.test(text) || /\b403 Forbidden\b/.test(text)) {
    return "denied";
  }
  return "error";
}

function classifyPayload(payload: unknown): AuditResult | null {
  if (!isRecord(payload)) return null;

  // JSON-RPC error response, or a transport-level error body.
  if (isRecord(payload.error)) {
    const message =
      typeof payload.error.message === "string" ? payload.error.message : "";
    return classifyErrorText(message);
  }
  if (typeof payload.error === "string") {
    const description =
      typeof payload.error_description === "string"
        ? payload.error_description
        : payload.error;
    return classifyErrorText(description);
  }

  // JSON-RPC success response: { jsonrpc, id, result: CallToolResult }.
  const result =
    "jsonrpc" in payload || "id" in payload
      ? payload.result
      : payload;
  if (!isRecord(result)) return null;

  if (result.resultType === "input_required") {
    return "confirmation_required";
  }
  if (result.resultType === "task") return "task";

  const structured = isRecord(result.structuredContent)
    ? result.structuredContent
    : null;
  if (
    structured?.confirmationRequired === true ||
    result.confirmationRequired === true
  ) {
    return "confirmation_required";
  }

  if (result.isError === true) {
    return classifyErrorText(textOfContent(result.content));
  }

  return "ok";
}

/**
 * Classify the HTTP response to one tools/call exchange.
 *
 * Supports plain JSON and the SSE framing used by some MCP hosts. Only the
 * outcome enum is returned; the body text is never stored or logged.
 */
export function auditResultFromResponse(
  status: number,
  contentType: string,
  bodyText: string,
): AuditResult {
  if (status === 429) return "rate_limited";
  if (status === 401 || status === 403) return "denied";

  const payloads: unknown[] = [];
  if (contentType.toLowerCase().includes("text/event-stream")) {
    for (const line of bodyText.split(/\r?\n/)) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice("data:".length).trim();
      if (!data || data === "[DONE]") continue;
      try {
        payloads.push(JSON.parse(data));
      } catch {
        // Ignore non-JSON keepalive frames.
      }
    }
  } else if (bodyText.trim().length > 0) {
    try {
      payloads.push(JSON.parse(bodyText));
    } catch {
      // Fall through to the HTTP status fallback.
    }
  }

  for (const payload of [...payloads].reverse()) {
    const result = classifyPayload(payload);
    if (result) return result;
  }
  return status >= 400 ? "error" : "ok";
}

export type AuditEntry = {
  toolName: string;
  result: AuditResult;
  occurredAt?: Date;
};

/**
 * Insert one audit row. Every value is parameterized; no tool arguments or
 * result content is passed here by design.
 */
export async function recordToolCallAudit(
  db: D1Database,
  tenant: Pick<Tenant, "orgId" | "userId">,
  entry: AuditEntry,
): Promise<void> {
  const occurredAt = (entry.occurredAt ?? new Date()).toISOString();
  await db
    .prepare(
      `INSERT INTO audit_log
         (id, org_id, user_id, tool_name, result, occurred_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      crypto.randomUUID(),
      tenant.orgId.slice(0, 200),
      tenant.userId.slice(0, 200),
      safeAuditToolName(entry.toolName),
      entry.result,
      occurredAt,
    )
    .run();
}

/** Read recent audit rows for one company (operator/tests; not an MCP tool). */
export async function listAuditEntries(
  db: D1Database,
  orgId: string,
  limit = 50,
): Promise<
  Array<{
    orgId: string;
    userId: string;
    toolName: string;
    result: AuditResult;
    occurredAt: string;
  }>
> {
  const safeLimit = Math.max(1, Math.min(200, Math.trunc(limit)));
  const { results } = await db
    .prepare(
      `SELECT org_id AS "orgId",
              user_id AS "userId",
              tool_name AS "toolName",
              result AS result,
              occurred_at AS "occurredAt"
         FROM audit_log
        WHERE org_id = ?
        ORDER BY occurred_at DESC, id DESC
        LIMIT ?`,
    )
    .bind(orgId, safeLimit)
    .all<{
      orgId: string;
      userId: string;
      toolName: string;
      result: AuditResult;
      occurredAt: string;
    }>();
  return results;
}
