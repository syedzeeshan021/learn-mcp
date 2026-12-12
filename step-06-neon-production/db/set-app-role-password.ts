import { Client } from "pg";

/**
 * Set the connector role's password.
 *
 * Usage:
 *   npm run set-role-password                       (reads DATABASE_URL)
 *   node --env-file=.dev.vars db/set-app-role-password.ts "postgresql://..."
 *                                                   (any branch's owner URL)
 *
 * Read from the git-ignored .dev.vars:
 *   DATABASE_URL      the owner role's connection string for one branch
 *   APP_DB_PASSWORD   the password to give stockroom_app
 *
 * The role itself is created by db/migrations/0005_app_role.sql without a
 * password, so no password ever sits in a committed file. Run this once per
 * branch, with DATABASE_URL pointing at that branch's owner connection.
 *
 * Note: ALTER ROLE is a utility statement, so the password cannot be sent as
 * a query parameter and appears in the statement text. On these bootcamp
 * branches that is acceptable; for a real client, rotate the password from
 * the Neon console afterwards.
 */

const url = process.argv[2] ?? process.env.DATABASE_URL;
const password = process.env.APP_DB_PASSWORD;

if (!url || !password) {
  throw new Error(
    "Set DATABASE_URL and APP_DB_PASSWORD in .dev.vars (see .dev.vars.example).",
  );
}

const ROLE = "stockroom_app";

const client = new Client({ connectionString: url });
client.on("error", (error) => console.error("Connection error:", error.message));
await client.connect();

try {
  await client.query(
    `ALTER ROLE ${ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`,
  );
  console.log(`Password set for ${ROLE}.`);
} finally {
  await client.end().catch(() => {});
}
