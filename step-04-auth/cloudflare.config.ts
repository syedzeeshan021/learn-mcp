import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-11",
		entrypoint: "src/index.ts",
		env: {
			NOTES: bindings.kv({
				id: "3fccdab26fc543b88a592d9ee7bff1e3",
			}),
			AUTH_DB: bindings.d1({
				id: "d0095b76-5c5e-4c17-8b03-d2496f956e21",
			}),
			// Public origin of this Worker. .dev.vars overrides it locally.
			BETTER_AUTH_URL: bindings.text(
				"https://learn-mcp-step-04.syedzeeshan021.workers.dev",
			),
			// Set with `cf workers secrets update BETTER_AUTH_SECRET`;
			// .dev.vars supplies it for local development.
			BETTER_AUTH_SECRET: bindings.secret(),
		},
	},
});
