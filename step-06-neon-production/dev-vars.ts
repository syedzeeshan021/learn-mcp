import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Reads `.dev.vars` (git-ignored) into a plain object.
 *
 * `cf dev` evaluates cloudflare.config.ts before the Vite plugin loads
 * `.dev.vars` for the Worker, and the plugin deliberately keeps those values
 * out of process.env. So the config and the test runner both read the file
 * here. The password stays in .dev.vars and is never written into a file that
 * is committed.
 */
export function readDevVars(): Record<string, string> {
  const path = resolve(process.cwd(), ".dev.vars");
  if (!existsSync(path)) return {};

  const values: Record<string, string> = {};
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    values[trimmed.slice(0, eq).trim()] = value;
  }
  return values;
}

/**
 * The database URL `cf dev` should reach through the HYPERDRIVE binding.
 *
 * A real environment variable wins, so a learner can point at another branch
 * without editing the file. Without it, `cf dev` cannot start (the error is
 * "Hyperdrive binding HYPERDRIVE must define dev.connectionString").
 */
export function localHyperdriveConnectionString(): string | undefined {
  const value =
    process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE ??
    readDevVars().CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
  return value?.trim() ? value.trim() : undefined;
}
