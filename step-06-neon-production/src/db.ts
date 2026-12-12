import { Client } from "pg";

/**
 * Where the business database lives.
 *
 * Hyperdrive pools the connections in front of Neon and gives the Worker a
 * connection string. Locally, `cf dev` uses the dev branch through
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars, so
 * the same code path runs against development data.
 */
export function connectionString(env: { HYPERDRIVE: Hyperdrive }): string {
  const url = env.HYPERDRIVE?.connectionString;
  if (!url) {
    throw new Error(
      "HYPERDRIVE is not configured. Add the binding to cloudflare.config.ts, and for local runs set CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars.",
    );
  }
  return url;
}

/**
 * Run one function against Neon, with a Client of its own, then close it.
 *
 * A Worker isolate serves many requests, so a connection is never shared
 * between them: one Client per request, always closed in `finally`. Creating
 * the Client is cheap because Hyperdrive keeps the real pool.
 */
export async function withDatabase<T>(
  env: { HYPERDRIVE: Hyperdrive },
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: connectionString(env) });

  // A dropped connection emits "error" on the Client. Without a listener,
  // Node treats it as an unhandled error and the request crashes; with one,
  // it is logged and the tool returns its normal error result.
  client.on("error", (error) => {
    // The local Hyperdrive proxy closes idle sockets after we are done with
    // them; that is not worth a log line. Real errors still are.
    if (error.message.includes("socket has been closed")) return;
    console.error("Neon connection error:", error.message);
  });

  await client.connect();
  try {
    return await fn(client);
  } finally {
    // Already closed after a failed query: there is nothing left to do.
    await client.end().catch(() => {});
  }
}

/**
 * Run one tool's queries as one company, in one transaction.
 *
 * The company comes from the verified token (never from tool input) and is
 * passed to set_config as a parameter, so it is never built into SQL text.
 * The `true` makes it transaction-local: when the transaction ends, the
 * setting is gone, so a pooled connection can never carry one company's
 * setting into the next request (book lesson 19.9).
 *
 * Row-level security reads app.tenant_id: with it set, the database keeps the
 * company's rows apart even when a query forgets its own filter (lesson
 * 19.8). Every query in the callback must run on `client`.
 *
 * Read-only by default: a tool that only reads cannot write even by mistake.
 * create_order passes { readOnly: false }.
 */
export async function forTenant<T>(
  env: { HYPERDRIVE: Hyperdrive },
  orgId: string,
  fn: (client: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  const readOnly = options.readOnly ?? true;

  return withDatabase(env, async (client) => {
    await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
    await client.query("SET LOCAL statement_timeout = '10s'");

    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [
        orgId,
      ]);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}
