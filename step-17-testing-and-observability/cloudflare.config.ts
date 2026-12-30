import { bindings, defineConfig, exports, triggers } from "cf/config";
import { localHyperdriveConnectionString } from "./dev-vars.ts";

// `cf dev` talks to Postgres directly, so each binding needs a real connection
// string locally. They come from .dev.vars (git-ignored), never from this file.
const localConnectionString = localHyperdriveConnectionString();
const localEnterpriseConnectionString = localHyperdriveConnectionString(
  "HYPERDRIVE_ENTERPRISE",
);

export default defineConfig({
	// This step lives in its own Cloudflare account ("learn-mcp-step-15 and
	// onwards") so earlier steps keep their D1 databases and Hyperdrive configs.
	accountId: "2a965636f588d0c21a519a1f294e6861",
	worker: {
		name: "learn-mcp-step-17",
		// Pinned workerd supports up to 2026-12-21; 2026-12-27 is rejected at
		// runtime with "newest date supported by this server binary is 2026-12-21".
		compatibilityDate: "2026-12-21",
		entrypoint: "src/index.ts",
		// Workers Logs (structured JSON from console.log) and traces, including
		// our custom db, queue, workflow and tool spans. Persisted so they can
		// be queried after a request finishes.
		observability: {
			enabled: true,
			logs: {
				enabled: true,
				invocationLogs: true,
				persist: true,
				headSamplingRate: 1,
			},
			traces: {
				enabled: true,
				persist: true,
				headSamplingRate: 1,
			},
		},
		// Per-user draft orders and rate-limit counters. SQLite is the
		// recommended storage backend for a new Durable Object class.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
			// Per-company event subscriptions and last-threshold state. The
			// object name is org:<orgId> from the tenant helper, so one company
			// can never reach another company's subscriptions.
			EventsState: exports.durableObject({ storage: "sqlite" }),
			// The year-end sales report Workflow. Its name includes the step
			// number because Workflow names are unique per account, so a later
			// copy of this config cannot take over this step's instances.
			GenerateSalesReportWorkflow: exports.workflow({
				name: "learn-mcp-step-17-generate-sales-report",
			}),
		},
		// Queue consumers in the same Worker that serves /mcp. The step number
		// in both queue names keeps later steps, which copy this config, from
		// consuming this step's messages: a queue has one consumer, so a shared
		// name would let the newer Worker take them.
		triggers: [
			triggers.queue({
				name: "learn-mcp-step-17-order-imports",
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
				deadLetterQueue: "learn-mcp-step-17-order-imports-dlq",
			}),
			triggers.queue({
				name: "learn-mcp-step-17-order-imports-dlq",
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
			// MCP Events fan-out: one small batch per invocation so a slow
			// subscriber does not hold up the create_order tool call that
			// committed the event. Retries are bounded and land in the DLQ.
			triggers.queue({
				name: "learn-mcp-step-17-events",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 5,
				retryDelay: 30,
				deadLetterQueue: "learn-mcp-step-17-events-dlq",
			}),
			triggers.queue({
				name: "learn-mcp-step-17-events-dlq",
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				maxRetries: 3,
				retryDelay: 30,
			}),
			// Sweeps outbox rows whose post-commit queue send failed, so an
			// event can never be lost to a transient queue error.
			triggers.scheduled({ schedule: "* * * * *" }),
		],
		env: {
			// Auth data only: users, sessions, companies, members and OAuth.
			// learn-mcp-step-17-auth: this step's own D1 database, so signing in
			// here never touches earlier steps' users while they are graded.
			AUTH_DB: bindings.d1({
				id: "7b28414e-30ec-46f0-87ea-fe97d8f89252",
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
				// learn-mcp-step-17: the step-17 production database, created with
				// hyperdrive.json (query caching off, origin user stockroom_app).
				// Its own config, not an earlier step's, so a later migration here
				// cannot break the step that is still being graded.
				id: "ef1d496881a644a0a20abec17ccd0a47",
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
				// learn-mcp-step-17-enterprise: the enterprise production database
				// (its own Neon database), query caching off, origin user
				// stockroom_app. A company reaches it only through the tenants
				// table; no tool names this binding.
				id: "bfca977ee705470fa013d07b0bbeb364",
				...(localEnterpriseConnectionString
					? { dev: { connectionString: localEnterpriseConnectionString } }
					: {}),
			}),
			// Small, read-mostly values shared by every company. Everything
			// stored here is named with tenantKey(), which starts the key with
			// the company, so two companies can never read the same entry.
			// Company settings are cached under org:<orgId>:settings.
			TENANT_CACHE: bindings.kv({
				id: "9c2f130b8a054c36bf79a3acf589caba",
			}),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-17.learn-mcp-step-15-and-onwards.workers.dev",
			),
			// Set with `cf workers secrets update BETTER_AUTH_SECRET`;
			// .dev.vars supplies it for local development.
			BETTER_AUTH_SECRET: bindings.secret(),
			// HMAC key for the sealed confirmation requestState and two-call
			// fallback tokens. Set with `cf workers secrets update
			// REQUEST_STATE_SECRET`; .dev.vars supplies it locally. Must be at
			// least 32 bytes.
			REQUEST_STATE_SECRET: bindings.secret(),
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
				name: "learn-mcp-step-17-order-imports",
			}),
			// Producer binding for transactional outbox messages. The event
			// consumer trigger above reads the same queue in this Worker.
			EVENTS_QUEUE: bindings.queue({
				name: "learn-mcp-step-17-events",
			}),
			// Workflow binding used by the report tools to start a run and check
			// its status. It points at this Worker's exported Workflow class.
			REPORT_WORKFLOW: bindings.workflow({
				name: "learn-mcp-step-17-generate-sales-report",
				worker: "learn-mcp-step-17",
				exportName: "GenerateSalesReportWorkflow",
			}),
		},
	},
});
