import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Marks one address as verified in the deployed auth database.
 *
 * A real deployment verifies an address by emailing a link and recording the
 * click. This step sends no email at all (see TENANCY.md, section 9), so an
 * invitation cannot be accepted until someone stands in for that click. This
 * script is that stand-in: it is the operator's statement that the address
 * belongs to the person who signed up.
 *
 * Usage:
 *   npm run verify-email -- person@example.com
 *
 * It uses the Cloudflare CLI's D1 query command, so it needs the same
 * `cf` sign-in the rest of the step uses. It changes `emailVerified` only;
 * nothing else about the account moves.
 */

const email = (process.argv[2] ?? "").trim().toLowerCase();

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  console.error("Usage: npm run verify-email -- person@example.com");
  process.exit(1);
}

const config = readFileSync(
  resolve(process.cwd(), "cloudflare.config.ts"),
  "utf8",
);

const databaseId = /AUTH_DB:\s*bindings\.d1\(\{\s*id:\s*"([^"]+)"/.exec(
  config,
)?.[1];

if (!databaseId) {
  console.error(
    "Could not find the AUTH_DB database id in cloudflare.config.ts.",
  );
  process.exit(1);
}

// Double a quote rather than interpolating raw text: the email is validated,
// but the SQL is still built from a value, so it is escaped as one.
const literal = email.replace(/'/g, "''");
const sql = `UPDATE user SET emailVerified = 1 WHERE lower(email) = '${literal}'`;

const cfBin = resolve(process.cwd(), "node_modules/cf/bin/cf");

const output = execFileSync(
  process.execPath,
  [cfBin, "d1", "query", databaseId, "--sql", sql],
  { encoding: "utf8" },
);

const start = output.indexOf("[");
if (start < 0) {
  console.error(output.trim());
  process.exit(1);
}

const results = JSON.parse(output.slice(start)) as Array<{
  meta?: { changes?: number };
}>;
const changed = results.reduce(
  (total, result) => total + (result.meta?.changes ?? 0),
  0,
);

if (changed > 0) {
  console.log(`Verified ${email}. They can now accept an invitation.`);
} else {
  console.log(
    `No account uses ${email}. Ask them to sign up first, then run this again.`,
  );
  process.exitCode = 1;
}
