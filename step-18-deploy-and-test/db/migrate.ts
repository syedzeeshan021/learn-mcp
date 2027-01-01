import { applyMigrations } from "./migrate-lib.ts";
import { redactSecrets, secretValuesFromEnv } from "../src/redaction.ts";

/**
 * Apply the numbered SQL files in db/migrations/ once each, in order, to one
 * database.
 *
 * Usage:
 *   npm run migrate                                  (reads DEV_DATABASE_URL)
 *   node db/migrate.ts "postgresql://..."             (any database)
 *   npm run migrate:all                              (every dev database)
 *
 * `DEV_DATABASE_URL` is the development branch's owner connection; the script
 * falls back to `DATABASE_URL` when it is unset. To migrate production, pass
 * that branch's owner URL as the argument, or use `migrate:all` with
 * `--production`, so a local command never writes to production by habit.
 *
 * For a data migration that touches business tables, set ORG_ID and it is set
 * for each migration file:
 *   $env:ORG_ID="<company id>"; npm run migrate
 * A migration that spans companies must set app.tenant_id itself.
 */

async function main(): Promise<void> {
  const url =
    process.argv[2] ??
    process.env.DEV_DATABASE_URL ??
    process.env.DATABASE_URL;
  const orgId = process.env.ORG_ID ?? null;

  if (!url) {
    throw new Error(
      "No database: pass a connection string as an argument, or set DEV_DATABASE_URL (or DATABASE_URL).",
    );
  }

  await applyMigrations({ label: "database", url, orgId });
}

main().catch((error) => {
  console.error(
    redactSecrets(
      error instanceof Error ? error.message : String(error),
      secretValuesFromEnv(process.env),
    ),
  );
  process.exitCode = 1;
});
