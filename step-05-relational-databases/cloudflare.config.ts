import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-05",
		compatibilityDate: "2026-12-11",
		entrypoint: "src/index.ts",
		env: {
			// Auth data only: users, sessions, companies, members and OAuth.
			AUTH_DB: bindings.d1({
				id: "3cf4743c-3940-4d5c-8899-93f3f6700190",
			}),
			// Business data lives in Neon Postgres. Set with
			// `cf workers secrets update DATABASE_URL`; .dev.vars supplies it
			// for local development.
			DATABASE_URL: bindings.secret(),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-05.syedzeeshan021.workers.dev",
			),
			// Set with `cf workers secrets update BETTER_AUTH_SECRET`;
			// .dev.vars supplies it for local development.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
});
