import { Client } from "pg";
import { withSpan } from "./observability";
import { connectionSecretValues, redactSecrets } from "./redaction";

/**
 * Where the business database lives.
 *
 * Hyperdrive pools the connections in front of Neon and gives the Worker a
 * connection string. Locally, `cf dev` uses the dev branch through
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING> in .dev.vars, so the
 * same code path runs against development data.
 *
 * This module knows how to run a query as one company against one binding. It
 * deliberately does not know which company uses which binding: that choice is
 * made in src/tenant-db.ts, the tenant router, and nowhere else.
 */

/** The shared business database, used by every company on the shared tier. */
export type SharedDatabaseEnv = { HYPERDRIVE: Hyperdrive };

function connectionString(binding: Hyperdrive, name: string): string {
  const url = binding?.connectionString;
  if (!url) {
    throw new Error(
      `${name} is not configured. Add the binding to cloudflare.config.ts, and for local runs set CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${name} in .dev.vars.`,
    );
  }
  return url;
}

/**
 * Run one function against one Hyperdrive binding, with a Client of its own,
 * then close it.
 *
 * A Worker isolate serves many requests, so a connection is never shared
 * between them: one Client per request, always closed in `finally`. Creating
 * the Client is cheap because Hyperdrive keeps the real pool.
 */
async function withBinding<T>(
  binding: Hyperdrive,
  name: string,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  const connection = connectionString(binding, name);
  const client = new Client({ connectionString: connection });
  const connectionSecrets = connectionSecretValues(connection);

  // A dropped connection emits "error" on the Client. Without a listener,
  // Node treats it as an unhandled error and the request crashes; with one,
  // it is logged and the tool returns its normal error result. The message is
  // redacted so a connection string or password can never reach a log line.
  client.on("error", (error) => {
    // The local Hyperdrive proxy closes idle sockets after we are done with
    // them; that is not worth a log line. Real errors still are.
    if (error.message.includes("socket has been closed")) return;
    console.error(
      "Neon connection error:",
      redactSecrets(error.message, connectionSecrets),
    );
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
 * Run one function against the shared database with no company set.
 *
 * Nothing is visible under forced row-level security, which is exactly what
 * the tests assert. Tool code never calls this; it uses the tenant router.
 */
export async function withDatabase<T>(
  env: SharedDatabaseEnv,
  fn: (client: Client) => Promise<T>,
): Promise<T> {
  return withSpan(
    "db.query",
    {
      "db.system": "postgresql",
      "db.binding": "HYPERDRIVE",
      "db.read_only": true,
    },
    () => withBinding(env.HYPERDRIVE, "HYPERDRIVE", fn),
  );
}

/**
 * Run one tool's queries as one company against one binding, in one
 * transaction.
 *
 * The company comes from the verified token (never from tool input) and is
 * passed to set_config as a parameter, so it is never built into SQL text. The
 * `true` makes it transaction-local: when the transaction ends, the setting is
 * gone, so a pooled connection can never carry one company's setting into the
 * next request (book lesson 19.9). The dedicated database runs the same
 * migrations, so it has the same policies and needs the same setting.
 *
 * Row-level security reads app.tenant_id: with it set, the database keeps the
 * company's rows apart even when a query forgets its own filter (lesson 19.8).
 * Every query in the callback must run on `client`.
 *
 * Read-only by default: a tool that only reads cannot write even by mistake.
 * create_order passes { readOnly: false }.
 */
export async function runAsTenant<T>(
  binding: Hyperdrive,
  bindingName: string,
  orgId: string,
  fn: (client: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  const readOnly = options.readOnly ?? true;

  return withSpan(
    "db.transaction",
    {
      "db.system": "postgresql",
      "db.binding": bindingName,
      "db.read_only": readOnly,
      "tenant.org_id": orgId,
    },
    () =>
      withBinding(binding, bindingName, async (client) => {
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
      }),
  );
}

/**
 * Run one function as one company against the shared database.
 *
 * This is the step 6 form, kept for scripts and tests that talk to the shared
 * pool. Tool code uses `withTenant` from src/tenant-db.ts, so a company on the
 * enterprise tier reaches its own database without any tool knowing.
 */
export async function forTenant<T>(
  env: SharedDatabaseEnv,
  orgId: string,
  fn: (client: Client) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  return runAsTenant(
    env.HYPERDRIVE,
    "HYPERDRIVE",
    orgId,
    fn,
    options,
  );
}
