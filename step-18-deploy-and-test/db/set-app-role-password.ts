import { Client } from "pg";
import {
  connectionSecretValues,
  redactSecrets,
} from "../src/redaction.ts";

/**
 * Set the connector role's password on the development branches.
 *
 * Usage:
 *   npm run set-role-password                         (both dev branches)
 *   npm run set-role-password -- --shared             (DEV_DATABASE_URL only)
 *   npm run set-role-password -- --enterprise         (ENTERPRISE_DEV_DATABASE_URL only)
 *   npm run set-role-password -- "postgresql://..."   (any branch's owner URL)
 *
 * Read from the git-ignored .dev.vars:
 *   DEV_DATABASE_URL             the shared dev branch's owner connection
 *   ENTERPRISE_DEV_DATABASE_URL  the enterprise dev branch's owner connection
 *   APP_DB_PASSWORD              the password to give stockroom_app
 *
 * The role itself is created by db/migrations/0005_app_role.sql without a
 * password, so no password ever sits in a committed file. The default updates
 * both development branches because step 7 uses two databases (shared and
 * enterprise); production connections are made only when a URL is passed
 * explicitly.
 *
 * Note: ALTER ROLE is a utility statement, so the password cannot be sent as
 * a query parameter and appears in the statement text. On these bootcamp
 * branches that is acceptable; for a real client, rotate the password from
 * the Neon console afterwards.
 */

type Target = {
  /** How the run is labelled in the log. */
  label: string;
  url: string;
};

function urlFrom(variable: string): string {
  const url = process.env[variable]?.trim();
  if (!url) {
    throw new Error(
      `Set ${variable} in .dev.vars (see .dev.vars.example).`,
    );
  }
  return url;
}

const args = process.argv.slice(2);
const positional = args.find((arg) => !arg.startsWith("--"));
const flags = args.filter((arg) => arg.startsWith("--"));
const password = process.env.APP_DB_PASSWORD;

if (!password) {
  throw new Error(
    "Set APP_DB_PASSWORD in .dev.vars (see .dev.vars.example).",
  );
}

const knownFlags = new Set(["--shared", "--enterprise"]);
for (const flag of flags) {
  if (!knownFlags.has(flag)) {
    throw new Error(`Unknown option ${flag}. Use --shared or --enterprise.`);
  }
}

let targets: Target[];
if (positional) {
  targets = [{ label: "named branch", url: positional }];
} else if (flags.length > 0) {
  targets = [];
  if (flags.includes("--shared")) {
    targets.push({ label: "shared dev", url: urlFrom("DEV_DATABASE_URL") });
  }
  if (flags.includes("--enterprise")) {
    targets.push({
      label: "enterprise dev",
      url: urlFrom("ENTERPRISE_DEV_DATABASE_URL"),
    });
  }
} else {
  targets = [
    { label: "shared dev", url: urlFrom("DEV_DATABASE_URL") },
    {
      label: "enterprise dev",
      url: urlFrom("ENTERPRISE_DEV_DATABASE_URL"),
    },
  ];
}

const ROLE = "stockroom_app";

for (const target of targets) {
  const client = new Client({ connectionString: target.url });
  const secrets = [
    password,
    ...connectionSecretValues(target.url),
  ];
  client.on("error", (error) =>
    console.error(
      "Connection error:",
      redactSecrets(error.message, secrets),
    ),
  );
  try {
    await client.connect();
    await client.query(
      `ALTER ROLE ${ROLE} WITH LOGIN PASSWORD ${client.escapeLiteral(password)}`,
    );
    console.log(`${target.label}: password set for ${ROLE}.`);
  } catch (error) {
    console.error(
      `${target.label}: failed (${redactSecrets(
        error instanceof Error ? error.message : String(error),
        secrets,
      )})`,
    );
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
}

if (process.exitCode) process.exit(process.exitCode);
