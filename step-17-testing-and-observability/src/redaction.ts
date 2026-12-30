/**
 * Secret-safe formatting for logs, errors and operator scripts.
 *
 * Secrets must never reach a log line, an error response or a tool result. The
 * helpers here remove the exact secret values known to the current process
 * (Worker secrets, connection strings, passwords and tokens) and common
 * credential shapes such as `Bearer ...`, `postgresql://user:pass@...`,
 * `whsec_...` and `password=...`. They are a last line of defence: code should
 * still avoid logging raw request data, tokens or full personal records.
 */

/** Environment variables whose values are secret and must never be printed. */
export const SECRET_ENV_NAMES = [
  "BETTER_AUTH_SECRET",
  "REQUEST_STATE_SECRET",
  "DATABASE_URL",
  "DEV_DATABASE_URL",
  "ENTERPRISE_DATABASE_URL",
  "ENTERPRISE_DEV_DATABASE_URL",
  "APP_DB_PASSWORD",
  "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
  "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE",
  "WORKERS_AI_API_TOKEN",
] as const;

export type SecretEnv = Record<string, string | undefined>;

function safeDecode(value: string): string[] {
  const variants = [value];
  try {
    const decoded = decodeURIComponent(value);
    if (decoded !== value) variants.push(decoded);
  } catch {
    // Not URL-encoded; keep the original only.
  }
  return variants;
}

/** Values that make up a PostgreSQL URL, including the decoded password. */
export function connectionSecretValues(url: string | undefined): string[] {
  if (!url) return [];
  const values = new Set<string>(safeDecode(url));
  try {
    const parsed = new URL(url);
    if (parsed.password) {
      for (const password of safeDecode(parsed.password)) values.add(password);
    }
    if (parsed.username && parsed.password) {
      values.add(`${parsed.username}:${parsed.password}`);
    }
  } catch {
    // A malformed URL is still removed as a whole the exact-value pass.
  }
  return [...values].filter((value) => value.length >= 4);
}

/** Exact secret values present in an environment record. */
export function secretValuesFromEnv(env: SecretEnv): string[] {
  const values = new Set<string>();
  for (const name of SECRET_ENV_NAMES) {
    const value = env[name]?.trim();
    if (value) {
      for (const secret of connectionSecretValues(value)) values.add(secret);
    }
  }
  for (const urlName of [
    "DATABASE_URL",
    "DEV_DATABASE_URL",
    "ENTERPRISE_DATABASE_URL",
    "ENTERPRISE_DEV_DATABASE_URL",
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE",
    "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE",
  ] as const) {
    const url = env[urlName]?.trim();
    if (url) for (const value of connectionSecretValues(url)) values.add(value);
  }
  return [...values].filter((value) => value.length >= 4);
}

/**
 * Remove secret values and credential-shaped strings from text.
 *
 * Short values (under four characters) are left alone because replacing them
 * would corrupt ordinary log text; real secrets are much longer.
 */
export function redactSecrets(
  text: string,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  let output = text;

  for (const candidate of secrets) {
    if (typeof candidate !== "string" || candidate.length < 4) continue;
    for (const variant of safeDecode(candidate)) {
      if (variant.length >= 4) {
        output = output.split(variant).join("[REDACTED]");
      }
    }
  }

  // Entire connection URLs, including any username and password.
  output = output.replace(
    /\bpostgres(?:ql)?:\/\/[^\s"'`<>]+/gi,
    "[REDACTED_DATABASE_URL]",
  );
  // Bearer tokens (OAuth access tokens, Workers AI tokens).
  output = output.replace(
    /\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi,
    "$1 [REDACTED]",
  );
  // Standard Webhooks signing secrets.
  output = output.replace(/\bwhsec_[A-Za-z0-9+/=]+/g, "whsec_[REDACTED]");
  // Common key=value or "key": "value" shapes.
  output = output.replace(
    /\b(password|passwd|secret|client[_-]?secret|token|api[_-]?key|authorization)\b(\s*[:=]\s*)(["']?)[^\s,;"'<>]+/gi,
    "$1$2$3[REDACTED]",
  );
  // JSON Web Tokens (three dot-separated base64url parts).
  output = output.replace(
    /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
    "[REDACTED_JWT]",
  );

  return output;
}

/**
 * A short, safe description of an error for logs.
 *
 * Database errors report only the SQLSTATE code; other errors report the name
 * and a redacted message. Never pass the result to a client as-is: tool results
 * keep using their own short `safeError`.
 */
export function safeErrorForLog(
  error: unknown,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" || typeof code === "number") {
      return `database error ${String(code)}`;
    }
  }
  if (error instanceof Error) {
    const message = redactSecrets(error.message, secrets).trim();
    return message ? `${error.name}: ${message}` : error.name;
  }
  return "unknown error";
}

/** Redact a message that will be shown to a browser or an API caller. */
export function redactErrorMessage(
  error: unknown,
  secrets: readonly (string | null | undefined)[] = [],
): string {
  if (error instanceof Error && error.message) {
    return redactSecrets(error.message, secrets);
  }
  return "The request could not be completed.";
}
