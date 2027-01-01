import { Client } from "pg";

/**
 * Run read-only SQL for one verification test company while you work out the
 * oracle answers yourself.
 *
 * Usage:
 *   npm run oracle:sql -- A "SELECT ..."
 *   npm run oracle:sql -- B "SELECT ..."
 *
 * It connects to the production branch (DATABASE_URL), sets app.tenant_id for
 * the chosen company in a read-only transaction, and prints the rows. It does
 * not contain any oracle questions or answers.
 */

const label = process.argv[2]?.trim().toUpperCase();
const sql = process.argv.slice(3).join(" ").trim();
const orgIds: Record<string, string | undefined> = {
	A: process.env.VERIFY_ORG_A_ID,
	B: process.env.VERIFY_ORG_B_ID,
};

if (!label || !(label in orgIds) || !sql) {
	console.error('Usage: npm run oracle:sql -- A|B "SELECT ..."');
	process.exit(1);
}
const orgId = orgIds[label];
if (!orgId) {
	console.error(
		`VERIFY_ORG_${label}_ID is missing from .dev.vars (the test company id from the D1 organization table).`,
	);
	process.exit(1);
}

const cleaned = sql.replace(/;+\s*$/, "").trim();
if (!/^(select|with)\b/i.test(cleaned) || cleaned.includes(";")) {
	console.error("Only one read-only SELECT or WITH query is allowed.");
	process.exit(1);
}

const ownerUrl = process.env.DATABASE_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!ownerUrl || !appPassword) {
	console.error(
		"DATABASE_URL and APP_DB_PASSWORD must be set in .dev.vars.",
	);
	process.exit(1);
}

// Read as the Worker's connector role, so row-level security applies just as
// it does in the deployed server.
const url = new URL(ownerUrl);
url.username = "stockroom_app";
url.password = appPassword;
const client = new Client({ connectionString: url.href });
await client.connect();
try {
	await client.query("BEGIN READ ONLY");
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [
		orgId,
	]);
	const result = await client.query(cleaned);
	await client.query("COMMIT");
	console.log(JSON.stringify(result.rows, null, 2));
} catch (error) {
	await client.query("ROLLBACK").catch(() => {});
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
} finally {
	await client.end().catch(() => {});
}
