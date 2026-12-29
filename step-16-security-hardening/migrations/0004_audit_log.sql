-- 0004_audit_log.sql
--
-- Security audit log for tool calls: who called which tool, when, and the
-- outcome. It deliberately records no arguments, no tool results, no tokens,
-- no confirmation state and no customer or user contact details. user_id and
-- org_id are opaque identifiers only.
--
-- This lives in the auth database beside memberships because it records
-- authentication/authorization events, not business records. No MCP tool reads
-- it, and the Worker only inserts parameterized rows; an operator can query it
-- through the Cloudflare D1 console or CLI.

CREATE TABLE IF NOT EXISTS "audit_log" (
  "id" text NOT NULL PRIMARY KEY,
  "org_id" text NOT NULL,
  "user_id" text NOT NULL,
  "tool_name" text NOT NULL CHECK (length("tool_name") BETWEEN 1 AND 100),
  "result" text NOT NULL CHECK ("result" IN (
    'ok',
    'error',
    'denied',
    'rate_limited',
    'confirmation_required',
    'task'
  )),
  "occurred_at" text NOT NULL
);

CREATE INDEX IF NOT EXISTS "audit_log_org_time_idx"
  ON "audit_log" ("org_id", "occurred_at" DESC);

CREATE INDEX IF NOT EXISTS "audit_log_org_user_time_idx"
  ON "audit_log" ("org_id", "user_id", "occurred_at" DESC);
