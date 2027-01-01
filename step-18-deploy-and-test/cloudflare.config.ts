import { bindings, defineConfig, exports as exportsTriggers, triggers } from "cf/config";
import { localHyperdriveConnectionString } from "./dev-vars.ts";

// This step lives in its own Cloudflare account ("learn-mcp-step-15 and
// onwards") so earlier steps keep their D1 databases and Hyperdrive configs.
const ACCOUNT_ID = "2a965636f588d0c21a519a1f294e6861";

// The newest compatibility date this step's pinned workerd binary supports.
// workerd rejects a later date at startup with "newest date supported by this
// server binary is 2026-12-21", so keep this aligned with steps 16 and 17.
const COMPATIBILITY_DATE = "2026-12-21";

type Environment = "development" | "staging" | "production";

type EnvironmentResources = {
  /** Worker name, unique per environment, so each deploy has its own URL. */
  workerName: string;
  /** D1 auth database (users, sessions, companies, OAuth). Auth data only. */
  authDbId: string;
  /** KV namespace for the per-company settings cache. */
  cacheKvId: string;
  /** Hyperdrive config for the Neon database every shared-tier company uses. */
  hyperdriveId: string;
  /** Hyperdrive config for the enterprise tier's own Neon database. */
  hyperdriveEnterpriseId: string;
  /** Prefix shared by the four queues, three triggers and workflow names. */
  queuePrefix: string;
  /** Workflow registration name, unique per environment in one account. */
  workflowName: string;
  /** The Worker's public origin in this environment. */
  betterAuthUrl: string;
  /** True for local development: use .dev.vars connection strings. */
  local: boolean;
};

// Every resource is listed here once, per environment. Each mode returns a
// complete configuration from this table, so nothing is inherited from
// another environment by accident. A staging deploy can never reach
// production's D1, KV, queues, workflow or Neon database.
const RESOURCES: Record<Environment, EnvironmentResources> = {
  // Local `cf dev` and the Vitest suite (mode "test"). These resources are
  // simulated on the machine, except the Neon dev databases reached through
  // Hyperdrive with the connection strings from .dev.vars.
  development: {
    workerName: "learn-mcp-step-18-dev",
    authDbId: "0ad887b0-1a41-42e0-ab03-7aa0f05debba",
    cacheKvId: "59ad561867004acca3b12960787248ba",
    // Never deployed (see the local check below); the connection strings in
    // .dev.vars point at the step-18 branch's dev databases.
    hyperdriveId: "00000000-0000-0000-0000-000000000000",
    hyperdriveEnterpriseId: "00000000-0000-0000-0000-000000000000",
    queuePrefix: "learn-mcp-step-18-dev",
    workflowName: "learn-mcp-step-18-dev-generate-sales-report",
    betterAuthUrl: "http://localhost:5173",
    local: true,
  },
  staging: {
    workerName: "learn-mcp-step-18-staging",
    authDbId: "0a2f04a6-3bf7-4a28-b0c3-e7f9e1928120",
    cacheKvId: "b2ba723cff3a4028861f77b4beb0a808",
    hyperdriveId: "bc3910f00899494ca878db0067eafdf4",
    hyperdriveEnterpriseId: "61ca529f1aa34def9525534882085c31",
    queuePrefix: "learn-mcp-step-18-staging",
    workflowName: "learn-mcp-step-18-staging-generate-sales-report",
    betterAuthUrl:
      "https://learn-mcp-step-18-staging.learn-mcp-step-15-and-onwards.workers.dev",
    local: false,
  },
  production: {
    workerName: "learn-mcp-step-18",
    authDbId: "8fb86382-0ae0-4edd-8c8b-d6d5782e6cba",
    cacheKvId: "17e5f09892f34e0e82d299c548c27257",
    hyperdriveId: "0aa2a1cdadd84d6aa65b856a32cee365",
    hyperdriveEnterpriseId: "9f7eb26479bd43849dda3b64137c79b0",
    queuePrefix: "learn-mcp-step-18",
    workflowName: "learn-mcp-step-18-generate-sales-report",
    betterAuthUrl:
      "https://learn-mcp-step-18.learn-mcp-step-15-and-onwards.workers.dev",
    local: false,
  },
};

/**
 * Which environment a mode selects. `cf dev` uses "development", `cf build`
 * and `cf deploy` default to "production" unless `--mode` is passed, and the
 * Vitest Workers integration uses "test". API commands that evaluate the
 * config without a mode get production, and every deploy-like command passes
 * a mode explicitly anyway.
 */
function environmentFor(mode: string | undefined): Environment {
  switch (mode) {
    case "development":
    case "test":
      return "development";
    case "staging":
      return "staging";
    case "production":
    case undefined:
      return "production";
    default:
      throw new Error(
        `Unknown mode "${mode}". Use development, staging or production.`,
      );
  }
}

function configFor(environment: Environment) {
  const r = RESOURCES[environment];

  // Only the local environment has dev connection strings, and they are read
  // from .dev.vars (git-ignored). Production and staging builds therefore
  // never embed a database password in their build output.
  const localShared = r.local
    ? localHyperdriveConnectionString("HYPERDRIVE")
    : undefined;
  const localEnterprise = r.local
    ? localHyperdriveConnectionString("HYPERDRIVE_ENTERPRISE")
    : undefined;

  // Each environment owns every queue name: a queue has one consumer Worker,
  // so sharing a name would let one environment consume another's messages.
  const orderImports = `${r.queuePrefix}-order-imports`;
  const orderImportsDlq = `${r.queuePrefix}-order-imports-dlq`;
  const events = `${r.queuePrefix}-events`;
  const eventsDlq = `${r.queuePrefix}-events-dlq`;

  return {
    accountId: ACCOUNT_ID,
    worker: {
      name: r.workerName,
      compatibilityDate: COMPATIBILITY_DATE,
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
      // Per-user draft orders and rate-limit counters, per-company event
      // subscriptions, and the year-end sales report Workflow. Each Worker in
      // an environment gets its own Durable Object namespaces, and the
      // workflow name includes the environment so names stay unique in the
      // account.
      exports: {
        UserState: exportsTriggers.durableObject({ storage: "sqlite" }),
        EventsState: exportsTriggers.durableObject({ storage: "sqlite" }),
        GenerateSalesReportWorkflow: exportsTriggers.workflow({
          name: r.workflowName,
        }),
      },
      // Queue consumers in the same Worker that serves /mcp. Each message of
      // order imports holds up to 50 CSV rows; ten messages per invocation is
      // at most 500 rows, while each message still runs as its own 50-row
      // transaction, keeping the failure and retry unit small. Three retries
      // for transient database or network failures; invalid rows are recorded
      // as failed rows and acknowledged so they do not consume a retry. The
      // DLQ consumer records rows as failed so the import can finish.
      triggers: [
        triggers.queue({
          name: orderImports,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30,
          deadLetterQueue: orderImportsDlq,
        }),
        triggers.queue({
          name: orderImportsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30,
        }),
        // MCP Events fan-out: one small batch per invocation so a slow
        // subscriber does not hold up the create_order tool call that
        // committed the event. Retries are bounded and land in the DLQ.
        triggers.queue({
          name: events,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 5,
          retryDelay: 30,
          deadLetterQueue: eventsDlq,
        }),
        triggers.queue({
          name: eventsDlq,
          maxBatchSize: 10,
          maxBatchTimeout: 5,
          maxRetries: 3,
          retryDelay: 30,
        }),
        // Sweeps outbox rows whose post-commit queue send failed, so an event
        // can never be lost to a transient queue error.
        triggers.scheduled({ schedule: "* * * * *" }),
      ],
      env: {
        // Auth data only: users, sessions, companies, members and OAuth.
        AUTH_DB: bindings.d1({ id: r.authDbId }),
        // Workers AI runs the embedding model beside the Worker, so no
        // outside API key is stored in the server. In tests EMBEDDER=test
        // selects the deterministic stand-in and remoteBindings: false stops
        // the test runner from reaching Cloudflare at all.
        AI: bindings.ai(),
        // Empty in production, so the real model is used. The test config sets
        // EMBEDDER=test before this file is evaluated. `cf dev` can also set
        // it in .dev.vars when working offline.
        EMBEDDER: bindings.text(process.env.EMBEDDER ?? ""),
        // Business data lives in Neon Postgres. Hyperdrive pools the
        // connections; this binding points at the environment's shared
        // database. Locally, .dev.vars sets
        // CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE to the dev
        // database, so `cf dev` never touches staging or production data.
        HYPERDRIVE: bindings.hyperdrive({
          id: r.hyperdriveId,
          ...(localShared ? { dev: { connectionString: localShared } } : {}),
        }),
        // The enterprise tier's own database. Same shape, different Hyperdrive
        // config, so the tenant router can reach a company's dedicated Neon
        // database without a tool knowing.
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
          id: r.hyperdriveEnterpriseId,
          ...(localEnterprise
            ? { dev: { connectionString: localEnterprise } }
            : {}),
        }),
        // Small, read-mostly values shared by every company. Everything stored
        // here is named with tenantKey(), which starts the key with the
        // company, so two companies can never read the same entry.
        TENANT_CACHE: bindings.kv({ id: r.cacheKvId }),
        // Public origin of this Worker in this environment. Locally, requests
        // to localhost use their own origin (see src/index.ts).
        BETTER_AUTH_URL: bindings.text(r.betterAuthUrl),
        // Set with `cf workers secrets update BETTER_AUTH_SECRET` for each
        // deployed Worker; .dev.vars supplies it for local development.
        BETTER_AUTH_SECRET: bindings.secret(),
        // HMAC key for the sealed confirmation requestState and two-call
        // fallback tokens. Must be at least 32 bytes.
        REQUEST_STATE_SECRET: bindings.secret(),
        // Comma-separated origins of the identity providers companies may link
        // on /sso. Empty means no company can link a provider yet. .dev.vars
        // overrides it locally.
        SSO_TRUSTED_ORIGINS: bindings.text(""),
        // Producer binding: tools send import batch messages here with
        // env.ORDER_IMPORTS.sendBatch(). The consumer trigger above reads the
        // same queue in this Worker.
        ORDER_IMPORTS: bindings.queue({ name: orderImports }),
        // Producer binding for transactional outbox messages. The event
        // consumer trigger above reads the same queue in this Worker.
        EVENTS_QUEUE: bindings.queue({ name: events }),
        // Workflow binding used by the report tools to start a run and check
        // its status. It points at this Worker's exported Workflow class.
        REPORT_WORKFLOW: bindings.workflow({
          name: r.workflowName,
          worker: r.workerName,
          exportName: "GenerateSalesReportWorkflow",
        }),
      },
    },
  };
}

export default defineConfig(({ mode }) => configFor(environmentFor(mode)));
