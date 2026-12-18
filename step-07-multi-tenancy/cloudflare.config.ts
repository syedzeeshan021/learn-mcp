import { bindings, defineConfig } from "cf/config";
import { localHyperdriveConnectionString } from "./dev-vars.ts";

// `cf dev` talks to Postgres directly, so each binding needs a real connection
// string locally. They come from .dev.vars (git-ignored), never from this file.
const localConnectionString = localHyperdriveConnectionString();
const localEnterpriseConnectionString = localHyperdriveConnectionString(
  "HYPERDRIVE_ENTERPRISE",
);

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		env: {
			// Auth data only: users, sessions, companies, members and OAuth.
			AUTH_DB: bindings.d1({
				id: "5f86c59a-b6a2-47d6-a31f-25b9ca1350da",
			}),
			// Business data lives in Neon Postgres. Hyperdrive pools the
			// connections; this binding points at the shared production branch.
			// Locally, .dev.vars sets
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE to the
			// dev branch, so `cf dev` never touches production data.
			HYPERDRIVE: bindings.hyperdrive({
				// learn-mcp-step-07: the step-07 production branch, created with
				// hyperdrive.json (query caching off, origin user stockroom_app).
				// Its own config, not step-06's, so a later migration here
				// cannot break the step that is still being graded.
				id: "00c8cd8078de4f17b642da3123ab4d81",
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
				// learn-mcp-step-07-enterprise: the enterprise production branch
				// (its own Neon database), query caching off, origin user
				// stockroom_app. A company reaches it only through the tenants
				// table; no tool names this binding.
				id: "041ac21be9574eb7b69098623c1d4a1b",
				...(localEnterpriseConnectionString
					? { dev: { connectionString: localEnterpriseConnectionString } }
					: {}),
			}),
			// Small, read-mostly values shared by every company. Everything
			// stored here is named with tenantKey(), which starts the key with
			// the company, so two companies can never read the same entry.
			// Company settings are cached under org:<orgId>:settings.
			TENANT_CACHE: bindings.kv({
				id: "262d7267dfea4826b8705fe6a5d6e426",
			}),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-07.syedzeeshan021.workers.dev",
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
		},
	},
});

