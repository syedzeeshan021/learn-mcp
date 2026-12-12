import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

/**
 * Apply the numbered SQL files in db/migrations/ once each, in order.
 *
 * Usage:
 *   npm run migrate                                  (reads DATABASE_URL)
 *   node db/migrate.ts "postgresql://..."             (any database)
 *
 * Row-level security is forced on the owner too (step 6), so a data migration
 * that touches business tables must name a company. Set ORG_ID and it is set
 * for each migration file:
 *   $env:ORG_ID="<company id>"; npm run migrate
 * A migration that spans companies must set app.tenant_id itself.
 *
 * Every file runs in its own transaction together with the row that records
 * it, so a failed migration leaves the database exactly as it was. Never edit
 * a file that has already run: add a new numbered one instead.
 */

const MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

// One runner at a time. The number is arbitrary; it only has to be the same
// in every run, so two people cannot apply the same file twice at once.
const MIGRATION_LOCK_ID = 725_005;

async function main(): Promise<void> {
  const url = process.argv[2] ?? process.env.DATABASE_URL;
  // A data migration runs under row-level security; name the company it works
  // for (or let the migration set app.tenant_id itself).
  const orgId = process.env.ORG_ID ?? null;
  if (!url) {
    throw new Error(
      "No database: pass a connection string as an argument or set DATABASE_URL.",
    );
  }

  const client = new Client({ connectionString: url });
  client.on("error", (error) => {
    console.error("Migration connection error:", error.message);
  });
  await client.connect();

  try {
    // The record of what ran: one row per applied file.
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
        console.log(`skip    ${file}`);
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
        console.log(`applied ${file}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(
          `Migration ${file} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    console.log("All migrations applied.");
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID])
      .catch(() => {});
    await client.end().catch(() => {});
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
