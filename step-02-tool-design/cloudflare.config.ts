import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-09",
		entrypoint: "src/index.ts",
		env: {
			NOTES: bindings.kv({
				id: "bb0db62d58524e7290127fd310acb6b6",
			}),
		},
	},
});
