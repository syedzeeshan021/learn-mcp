import { Client } from "pg";

/**
 * Show which database one company's business rows live in.
 *
 * Usage:
 *   npm run which-database -- <orgId>
 *
 * Reads both production branches as the connector role (stockroom_app), the
 * role the Worker uses, so row-level security is on for both. Each branch is
 * read in a read-only transaction: first with no company set, then with
 * app.tenant_id set to the given company. The branch that reports the
 * company's orders is the one the tenant router reaches for that company.
 *
 * Only names and hosts are printed, never a password or a connection string.
 */

const orgId = process.argv[2]?.trim();
if (!orgId) {
	console.error("Usage: npm run which-database -- <orgId>");
	process.exit(1);
}

const appPassword = process.env.APP_DB_PASSWORD;
if (!appPassword) {
	throw new Error("APP_DB_PASSWORD is missing from .dev.vars");
}

const branches = [
	{
		label: "shared database",
		config: "learn-mcp-step-12",
		ownerUrl: process.env.DATABASE_URL,
	},
	{
		label: "enterprise database",
		config: "learn-mcp-step-12-enterprise",
		ownerUrl: process.env.ENTERPRISE_DATABASE_URL,
	},
];

for (const branch of branches) {
	if (!branch.ownerUrl) {
		console.log(
			`\n${branch.label}: ${branch.config}\n  skipped: its owner URL is not in .dev.vars`,
		);
		continue;
	}

	// The same host and database as the Hyperdrive origin; only the
	// credentials change, to the connector role the Worker connects as.
	const url = new URL(branch.ownerUrl);
	url.username = "stockroom_app";
	url.password = appPassword;
	const client = new Client({ connectionString: url.href });
	url.password = "";

	await client.connect();
	try {
		await client.query("begin read only");
		const hidden = await client.query("select count(*)::int as n from orders");
		await client.query("select set_config('app.tenant_id', $1, true)", [
			orgId,
		]);
		const mine = await client.query(
			"select count(*)::int as n from orders where org_id = $1",
			[orgId],
		);
		const newest = await client.query(
			`select o.order_id, o.order_date::text as date, c.name as customer
			   from orders o
			   join customers c
			     on c.org_id = o.org_id and c.customer_id = o.customer_id
			  where o.org_id = $1
			  order by o.order_date desc, o.order_id desc
			  limit 3`,
			[orgId],
		);
		const who = await client.query("select current_user");
		await client.query("commit");

		console.log(
			`\n${branch.label}: ${branch.config} (${url.hostname})`,
		);
		console.log(`  connected as: ${who.rows[0].current_user}`);
		console.log(
			`  no company set: ${hidden.rows[0].n} orders visible (row-level security)`,
		);
		console.log(
			`  company ${orgId}: ${mine.rows[0].n} orders`,
		);
		for (const row of newest.rows) {
			console.log(`    ${row.date}  ${row.order_id}  ${row.customer}`);
		}
	} finally {
		await client.end().catch(() => {});
	}
}
