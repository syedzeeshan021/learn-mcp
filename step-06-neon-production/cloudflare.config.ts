import { bindings, defineConfig } from "cf/config";
import { localHyperdriveConnectionString } from "./dev-vars.ts";

// `cf dev` talks to Postgres directly, so the binding needs a real connection
// string locally. It comes from .dev.vars (git-ignored), never from this file.
const localConnectionString = localHyperdriveConnectionString();

export default defineConfig({
	worker: {
		name: "learn-mcp-step-06",
		compatibilityDate: "2026-12-12",
		entrypoint: "src/index.ts",
		env: {
			// Auth data only: users, sessions, companies, members and OAuth.
			AUTH_DB: bindings.d1({
				id: "1bb30332-7fe7-484f-976b-a834d8848201",
			}),
			// Business data lives in Neon Postgres. Hyperdrive pools the
			// connections; this binding points at the production branch.
			// Locally, .dev.vars sets
			// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE to the
			// dev branch, so `cf dev` never touches production data.
			HYPERDRIVE: bindings.hyperdrive({
				id: "588a852c94b3450886801588040ba215",
				// Only used by `cf dev`; the deployed Worker uses the Hyperdrive
				// config above. Omitted when the variable is unset, so a deploy
				// still works without local secrets.
				...(localConnectionString
					? { dev: { connectionString: localConnectionString } }
					: {}),
			}),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-06.syedzeeshan021.workers.dev",
			),
			// Set with `cf workers secrets update BETTER_AUTH_SECRET`;
			// .dev.vars supplies it for local development.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
});

