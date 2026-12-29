import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";
import { connectionSecretValues, redactSecrets } from "../src/redaction.ts";

/**
 * The migration runner shared by every entry point.
 *
 * Both `db/migrate.ts` (one database) and `db/migrate-all.ts` (every tenant
 * database) call this, so the shared database and each dedicated database are
 * brought up by exactly the same code and the same numbered files. A database
 * is migrated by applying the files it has not recorded in its own
 * `schema_migrations` table; that record is per database, which is what lets
 * one company's database be a migration behind during a staged rollout.
 *
 * Every file runs in its own transaction together with the row that records
 * it, so a failed migration leaves the database exactly as it was. Never edit
 * a file that has already run: add a new numbered one instead (expand and
 * contract, book lesson 19.6).
 */

const MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

// One runner at a time per database. The number is arbitrary; it only has to
// be the same in every run, so two people cannot apply the same file twice at
// once.
const MIGRATION_LOCK_ID = 725_005;

export type MigrationTarget = {
  /** How the run is labelled in the log, e.g. "shared (HYPERDRIVE)". */
  label: string;
  /** The owner connection string for this database. */
  url: string;
  /**
   * A company id for a data migration that touches business tables. Forced
   * row-level security applies to the owner too, so a data migration must name
   * the company it works for, or set app.tenant_id itself.
   */
  orgId?: string | null;
};

export async function applyMigrations({
  label,
  url,
  orgId = null,
}: MigrationTarget): Promise<void> {
  const client = new Client({ connectionString: url });
  const connectionSecrets = connectionSecretValues(url);
  client.on("error", (error) => {
    console.error(
      `[${label}] connection error:`,
      redactSecrets(error.message, connectionSecrets),
    );
  });

  await client.connect();

  try {
    // The record of what ran: one row per applied file, in this database.
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

    const applied = new Set(
      (
        await client.query<{ id: string }>("SELECT id FROM schema_migrations")
      ).rows.map((row) => row.id),
    );

    const files = (await readdir(MIGRATIONS_DIR))
      .filter((file) => file.endsWith(".sql"))
      .sort();

    for (const file of files) {
      if (applied.has(file)) {
        console.log(`[${label}] skip    ${file}`);
        continue;
      }

      const sql = await readFile(join(MIGRATIONS_DIR, file), "utf8");

      try {
        await client.query("BEGIN");
        if (orgId) {
          await client.query("SELECT set_config('app.tenant_id', $1, true)", [
            orgId,
          ]);
        }
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (id) VALUES ($1)", [
          file,
        ]);
        await client.query("COMMIT");
        console.log(`[${label}] applied ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(
          `Migration ${file} failed on ${label}: ${redactSecrets(
            error instanceof Error ? error.message : String(error),
            connectionSecrets,
          )}`,
        );
      }
    }

    console.log(`[${label}] all migrations applied.`);
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID])
      .catch(() => {});
    await client.end().catch(() => {});
  }
}
