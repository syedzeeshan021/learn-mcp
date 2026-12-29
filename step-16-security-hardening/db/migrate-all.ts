import {
  TENANT_BINDING_NAMES,
  type TenantBindingName,
} from "../src/tenant-bindings.ts";
import { redactSecrets, secretValuesFromEnv } from "../src/redaction.ts";
import { applyMigrations } from "./migrate-lib.ts";

/**
 * Apply the numbered migrations to every tenant database this Worker can
 * reach: the shared database and each dedicated database behind a binding.
 *
 * Usage:
 *   npm run migrate:all                 (the dev pair)
 *   npm run migrate:all -- --production (the production pair)
 *
 * The binding list is the same one the router uses (src/tenant-bindings.ts),
 * so a database cannot be added to the router and forgotten here. The Record
 * below must name every binding, which the compiler enforces; a missing
 * connection string is an error, not a silent skip, because a database that is
 * skipped is how one enterprise company ends up two migrations behind (book
 * lesson 19.6).
 *
 * Both entries use the same runner and the same files, so no database can be
 * brought up with a different schema by accident. Each database records what
 * it applied in its own schema_migrations table.
 *
 * Set ORG_ID in the rare case that a data migration touches business tables;
 * forced row-level security applies to the owner too.
 */

type Target = {
  /** How the run is labelled in the log. */
  label: string;
  /** The owner connection string's variable for the dev pair. */
  development: string;
  /** The owner connection string's variable for the production pair. */
  production: string;
};

const TARGETS: Record<TenantBindingName, Target> = {
  HYPERDRIVE: {
    label: "shared",
    development: "DEV_DATABASE_URL",
    production: "DATABASE_URL",
  },
  HYPERDRIVE_ENTERPRISE: {
    label: "enterprise",
    development: "ENTERPRISE_DEV_DATABASE_URL",
    production: "ENTERPRISE_DATABASE_URL",
  },
};

async function main(): Promise<void> {
  const production = process.argv.includes("--production");
  const orgId = process.env.ORG_ID ?? null;
  const missing: string[] = [];

  // Check every target before touching any of them: a run that migrates the
  // shared database and then dies on a missing enterprise URL leaves the
  // impression that every database is up to date.
  const plan = TENANT_BINDING_NAMES.map((binding) => {
    const target = TARGETS[binding];
    const variable = production ? target.production : target.development;
    const url = process.env[variable]?.trim();

    if (!url) {
      missing.push(variable);
      return null;
    }

    return { binding, target, url };
  });

  if (missing.length > 0) {
    throw new Error(
      `Missing ${missing.join(", ")} in .dev.vars. Every tenant database must be migrated, so the run stops instead of skipping one. See .dev.vars.example.`,
    );
  }

  for (const entry of plan) {
    if (!entry) continue;
    const { binding, target, url } = entry;

    console.log(`\n${target.label} database (${binding})`);
    await applyMigrations({
      label: `${target.label} (${binding})`,
      url,
      orgId,
    });
  }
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
