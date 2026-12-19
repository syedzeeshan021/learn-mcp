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
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-18",
		entrypoint: "src/index.ts",
		env: {
			// Auth data only: users, sessions, companies, members and OAuth.
			// learn-mcp-step-08-auth: this step's own D1 database, so signing in
			// here never touches step-07's users while it is graded.
			AUTH_DB: bindings.d1({
				id: "db54ee38-8723-4f6b-aafd-c6d82669d8d4",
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
				// learn-mcp-step-08: the step-08 production branch, created with
				// hyperdrive.json (query caching off, origin user stockroom_app).
				// Its own config, not step-07's, so a later migration here
				// cannot break the step that is still being graded.
				id: "5ebb00443ea94994a0d24f073592cb81",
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
				// learn-mcp-step-08-enterprise: the enterprise production branch
				// (its own Neon database), query caching off, origin user
				// stockroom_app. A company reaches it only through the tenants
				// table; no tool names this binding.
				id: "a00450bac86740d8a8906115975cefab",
				...(localEnterpriseConnectionString
					? { dev: { connectionString: localEnterpriseConnectionString } }
					: {}),
			}),
			// Small, read-mostly values shared by every company. Everything
			// stored here is named with tenantKey(), which starts the key with
			// the company, so two companies can never read the same entry.
			// Company settings are cached under org:<orgId>:settings.
			TENANT_CACHE: bindings.kv({
				id: "6547d62af6ac4b0b92e9e9ce1bcaba76",
			}),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-08.syedzeeshan021.workers.dev",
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
