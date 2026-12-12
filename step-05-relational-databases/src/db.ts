import { Client } from "pg";

/**
 * Where the business database lives.
 *
 * Step 5 reads the connection string from a Worker secret (`DATABASE_URL`).
 * Step 6 adds Hyperdrive and changes only this function to return the
 * Hyperdrive binding's connection string, so no query code changes.
 */
export function connectionString(env: { DATABASE_URL: string }): string {
  const url = env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Add it to .dev.vars for local runs, or run `cf workers secrets update DATABASE_URL` for the deployed Worker.",
    );
  }
  return url;
}

/**
 * Run one function against Neon, with a Client of its own, then close it.
 *
 * A Worker isolate serves many requests, so a connection is never shared
 * between them: one Client per request, always closed in `finally`.
 */
export async function withDatabase<T>(
  env: { DATABASE_URL: string },
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const client = new Client({ connectionString: connectionString(env) });

  // A dropped connection emits "error" on the Client. Without a listener,
  // Node treats it as an unhandled error and the request crashes; with one,
  // it is logged and the tool returns its normal error result.
  client.on("error", (error) => {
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
 * Run read-only work in one transaction.
 *
 * The transaction is READ ONLY, so a tool cannot write even by mistake, and
 * a slow query is stopped after five seconds instead of holding the request.
 */
export async function withReadOnlyDatabase<T>(
  env: { DATABASE_URL: string },
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  return withDatabase(env, async (client) => {
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '5s'");

    try {
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  });
}
