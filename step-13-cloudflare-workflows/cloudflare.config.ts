import { bindings, defineConfig, exports, triggers } from "cf/config";
import { localHyperdriveConnectionString } from "./dev-vars.ts";

// `cf dev` talks to Postgres directly, so each binding needs a real connection
// string locally. They come from .dev.vars (git-ignored), never from this file.
const localConnectionString = localHyperdriveConnectionString();
const localEnterpriseConnectionString = localHyperdriveConnectionString(
  "HYPERDRIVE_ENTERPRISE",
);

export default defineConfig({
	worker: {
		name: "learn-mcp-step-13",
		compatibilityDate: "2026-12-21",
		entrypoint: "src/index.ts",
		// Per-user draft orders and rate-limit counters. SQLite is the
		// recommended storage backend for a new Durable Object class.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			// The year-end sales report Workflow. Its name includes the step
			// number because Workflow names are unique per account, so a later
			// copy of this config cannot take over this step's instances.
			GenerateSalesReportWorkflow: exports.workflow({
				name: "learn-mcp-step-13-generate-sales-report",
			}),
		},
		// Queue consumers in the same Worker that serves /mcp. The step number
		// in both queue names keeps later steps, which copy this config, from
		// consuming this step's messages: a queue has one consumer, so a shared
		// name would let the newer Worker take them.
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-13-order-imports",
				// Each message holds up to 50 CSV rows. Ten messages per
				// invocation is at most 500 rows, while each message still runs
				// as its own 50-row transaction, keeping the failure and retry
				// unit small. The maximum batch size is 100 messages.
				maxBatchSize: 10,
				// Deliver a partial batch after 5 seconds, so a small import
				// does not wait for a full batch to arrive.
				maxBatchTimeout: 5,
				// Three retries for transient database or network failures.
				// Invalid rows are recorded as failed rows and acknowledged, so
				// they do not consume retries.
				maxRetries: 3,
				// Wait 30 seconds before redelivery, giving Neon or Hyperdrive a
				// moment to recover instead of retrying immediately.
				retryDelay: 30,
				// After the retries run out, the message moves here instead of
				// being deleted. The DLQ consumer below records its rows as
				// failed so the import can finish.
				deadLetterQueue: "learn-mcp-step-13-order-imports-dlq",
			}),
			triggers.queue({
				name: "learn-mcp-step-13-order-imports-dlq",
				// The DLQ consumer only marks rows failed, so the same small
				// batches are plenty.
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				// No deadLetterQueue here: a DLQ for the DLQ would create a loop.
				// If recording the failure itself fails transiently, let the
				// platform retry it a few times.
				maxRetries: 3,
				retryDelay: 30,
			}),
		],
		env: {
			// Auth data only: users, sessions, companies, members and OAuth.
			// learn-mcp-step-13-auth: this step's own D1 database, so signing in
			// here never touches earlier steps' users while they are graded.
			AUTH_DB: bindings.d1({
				id: "394c5f23-2063-4e6e-815b-424cd31bc0ed",
			}),
			// Workers AI runs the embedding model beside the Worker, so no
			// outside API key is stored in the server. In tests EMBEDDER=test
			// selects the deterministic stand-in and remoteBindings: false
			// stops the test runner from reaching Cloudflare at all.
			AI: bindings.ai(),
			// Empty in production, so the real model is used. The test config
			// sets EMBEDDER=test before this file is evaluated. `cf dev` can
			// also set it in .dev.vars when working offline.
			EMBEDDER: bindings.text(process.env.EMBEDDER ?? ""),
			// Business data lives in Neon Postgres. Hyperdrive pools the
			// connections; this binding points at the shared production branch.
			// Locally, .dev.vars sets
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE to the
			// dev branch, so `cf dev` never touches production data.
			HYPERDRIVE: bindings.hyperdrive({
				// learn-mcp-step-13: the step-13 production database, created with
				// hyperdrive.json (query caching off, origin user stockroom_app).
				// Its own config, not an earlier step's, so a later migration here
				// cannot break the step that is still being graded.
				id: "734dd6c041224122bdd0bc446d6caf84",
				// Only used by `cf dev`; the deployed Worker uses the Hyperdrive
				// config above. Omitted when the variable is unset, so a deploy
				// still works without local secrets.
				...(localConnectionString
					? { dev: { connectionString: localConnectionString } }
					: {}),
			}),
			// The enterprise tier's own database. Same shape, different
			// Hyperdrive config, so the tenant router can reach a company's
			// dedicated Neon database without a tool knowing.
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				// learn-mcp-step-13-enterprise: the enterprise production database
				// (its own Neon database), query caching off, origin user
				// stockroom_app. A company reaches it only through the tenants
				// table; no tool names this binding.
				id: "6172ee0eee4b4c9c983de59af1916c6f",
				...(localEnterpriseConnectionString
					? { dev: { connectionString: localEnterpriseConnectionString } }
					: {}),
			}),
			// Small, read-mostly values shared by every company. Everything
			// stored here is named with tenantKey(), which starts the key with
			// the company, so two companies can never read the same entry.
			// Company settings are cached under org:<orgId>:settings.
			TENANT_CACHE: bindings.kv({
				id: "4c4c3b85512f487f8882fcfffa8f6965",
			}),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-13.syedzeeshan021.workers.dev",
			),
			// Set with `cf workers secrets update BETTER_AUTH_SECRET`;
			// .dev.vars supplies it for local development.
			BETTER_AUTH_SECRET: bindings.secret(),
			// Comma-separated origins of the identity providers companies may
			// link on /sso. Better Auth only fetches an IdP's discovery, token
			// and key documents from an origin listed here. Empty means no
			// company can link a provider yet; set it before handing /sso to a
			// customer. .dev.vars overrides it locally.
			SSO_TRUSTED_ORIGINS: bindings.text(""),
			// Producer binding: tools send import batch messages here with
			// env.ORDER_IMPORTS.sendBatch(). The consumer trigger above reads
			// the same queue in this Worker.
			ORDER_IMPORTS: bindings.queue({
				name: "learn-mcp-step-13-order-imports",
			}),
			// Workflow binding used by the report tools to start a run and check
			// its status. It points at this Worker's exported Workflow class.
			REPORT_WORKFLOW: bindings.workflow({
				name: "learn-mcp-step-13-generate-sales-report",
				worker: "learn-mcp-step-13",
				exportName: "GenerateSalesReportWorkflow",
			}),
		},
	},
});
