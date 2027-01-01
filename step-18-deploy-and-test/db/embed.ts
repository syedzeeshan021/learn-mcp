import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { Client } from "pg";
import { embed as sharedEmbed, embeddingModel, vectorLiteral } from "../src/embeddings.ts";
import type { EmbeddingEnv } from "../src/embeddings.ts";
import {
	policyDocumentTitle,
	splitPolicyPassages,
} from "../src/policy-documents.ts";
import { embeddingEnvFromProcess } from "./workers-ai-rest.ts";
import {
	connectionSecretValues,
	redactSecrets,
	secretValuesFromEnv,
} from "../src/redaction.ts";

/**
 * Embed the sales policies (and product descriptions) for two companies.
 *
 * Usage:
 *   npm run embed                    (the dev pair)
 *   npm run embed -- --production    (the production pair)
 *   EMBEDDER=test npm run embed      (offline, deterministic vectors)
 *
 * The Worker embeds questions through its AI binding. This script runs in
 * Node, outside the Worker, so it calls the same model (`@cf/baai/bge-m3`)
 * over Workers AI's REST API with WORKERS_AI_API_TOKEN from .dev.vars.
 * Something like CLOUDFLARE_API_TOKEN is deliberately not used: `cf` reads that
 * name for deploys and would then use this restricted token there too.
 *
 * Northwind Traders' policy goes to the shared database and Globex Retail's to
 * the enterprise database, so a company's searches stay in its own database
 * under the same forced row-level security as every other business row. Each
 * policy is split into one passage per numbered rule, every passage is
 * embedded with the same model and stored with the model's name beside it, and
 * the previous version of the same file is replaced in one transaction.
 *
 * The target company ids default to the seeded demo companies and can be
 * overridden with NORTHWIND_ORG_ID and GLOBEX_ORG_ID in .dev.vars.
 */

const DEMO_ORG = "00000000-0000-0000-0000-000000000001";
const SECOND_DEMO_ORG = "00000000-0000-0000-0000-000000000002";

type Target = {
	/** Human label for logs and the fallback document title. */
	label: string;
	/** Environment variable that overrides the company id. */
	orgVariable: string;
	/** Company id used when the override is unset. */
	orgFallback: string;
	/** Policy markdown file in this step's folder. */
	policyFile: string;
	/** Owner connection variable for the dev branch. */
	devUrlVariable: string;
	/** Owner connection variable for the production branch. */
	productionUrlVariable: string;
	/** Which database this company's policy belongs to. */
	databaseLabel: string;
};

const TARGETS: Target[] = [
	{
		label: "Northwind Traders",
		orgVariable: "NORTHWIND_ORG_ID",
		orgFallback: DEMO_ORG,
		policyFile: "policies/northwind-traders.md",
		devUrlVariable: "DEV_DATABASE_URL",
		productionUrlVariable: "DATABASE_URL",
		databaseLabel: "shared database",
	},
	{
		label: "Globex Retail",
		orgVariable: "GLOBEX_ORG_ID",
		orgFallback: SECOND_DEMO_ORG,
		policyFile: "policies/globex-retail.md",
		devUrlVariable: "ENTERPRISE_DEV_DATABASE_URL",
		productionUrlVariable: "ENTERPRISE_DATABASE_URL",
		databaseLabel: "enterprise database",
	},
];

function requiredUrl(variable: string): string {
	const url = process.env[variable]?.trim();
	if (!url) {
		throw new Error(
			`Set ${variable} in .dev.vars (see .dev.vars.example), or pass --production only after setting the production owner URLs.`,
		);
	}
	return url;
}

function orgIdFor(target: Target): string {
	return process.env[target.orgVariable]?.trim() || target.orgFallback;
}

type ProductRow = {
	product_id: string;
	description: string;
};

async function embedCompany(
	target: Target,
	production: boolean,
	embedding: EmbeddingEnv,
): Promise<void> {
	const orgId = orgIdFor(target);
	const url = requiredUrl(
		production ? target.productionUrlVariable : target.devUrlVariable,
	);

	const content = await readFile(join(process.cwd(), target.policyFile), "utf8");
	const passages = splitPolicyPassages(content);
	const title = policyDocumentTitle(content, target.label);
	const file = basename(target.policyFile);
	const model = embeddingModel(embedding.EMBEDDER);

	const client = new Client({ connectionString: url });
	const connectionSecrets = connectionSecretValues(url);
	client.on("error", (error) => {
		console.error(
			`[${target.label}] connection error:`,
			redactSecrets(error.message, connectionSecrets),
		);
	});
	await client.connect();

	try {
		// Read the company's product descriptions first. Forced row-level
		// security applies to the owner too, so the company must be set.
		await client.query("BEGIN READ ONLY");
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [
			orgId,
		]);
		const { rows: products } = await client.query<ProductRow>(
			`SELECT product_id, description
			   FROM products
			  WHERE org_id = $1
			    AND description IS NOT NULL
			    AND btrim(description) <> ''
			  ORDER BY product_id`,
			[orgId],
		);
		await client.query("COMMIT");

		// Embed outside the write transaction: the network call should not
		// hold locks, and a failed request must leave the old version in place.
		const passageVectors = await sharedEmbed(
			embedding,
			passages.map((passage) => passage.content),
		);
		const productVectors = await sharedEmbed(
			embedding,
			products.map((product) => product.description),
		);

		await client.query("BEGIN");
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [
			orgId,
		]);

		// Replacing the document by its file name means re-running the script
		// updates the policy instead of storing a second copy. The cascade
		// removes the old passages in the same transaction.
		await client.query(
			"DELETE FROM policy_documents WHERE org_id = $1 AND file = $2",
			[orgId, file],
		);
		const document = await client.query<{ document_id: string }>(
			`INSERT INTO policy_documents (org_id, title, file, updated_at)
			 VALUES ($1, $2, $3, now())
			 RETURNING document_id`,
			[orgId, title, file],
		);
		const documentId = document.rows[0]?.document_id;
		if (!documentId) throw new Error("The policy document row was not created.");

		for (const [index, passage] of passages.entries()) {
			const vector = passageVectors[index];
			if (!vector) throw new Error("Missing a passage embedding.");
			await client.query(
				`INSERT INTO policy_passages
				        (org_id, document_id, line, content, embedding, embedding_model)
				 VALUES ($1, $2, $3, $4, $5::vector, $6)`,
				[orgId, documentId, passage.line, passage.content, vectorLiteral(vector), model],
			);
		}

		for (const [index, product] of products.entries()) {
			const vector = productVectors[index];
			if (!vector) throw new Error("Missing a product description embedding.");
			await client.query(
				`UPDATE products
				    SET description_embedding = $3::vector,
				        description_embedding_model = $4
				  WHERE org_id = $1 AND product_id = $2`,
				[orgId, product.product_id, vectorLiteral(vector), model],
			);
		}

		await client.query("COMMIT");
		console.log(
			`${target.label}: loaded ${passages.length} passage(s) from ${file} and embedded ${products.length} product description(s) for company ${orgId} in the ${target.databaseLabel} with ${model}.`,
		);
	} catch (error) {
		await client.query("ROLLBACK").catch(() => {});
		throw error;
	} finally {
		await client.end().catch(() => {});
	}
}

async function main(): Promise<void> {
	const production = process.argv.includes("--production");
	const embedding = embeddingEnvFromProcess();

	for (const target of TARGETS) {
		await embedCompany(target, production, embedding);
	}

	console.log(
		production
			? "Done: both production databases have their policy passages and product embeddings."
			: "Done: both development databases have their policy passages and product embeddings.",
	);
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
