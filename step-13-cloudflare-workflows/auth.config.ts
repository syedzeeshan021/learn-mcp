import { DatabaseSync } from "node:sqlite";
import { betterAuth } from "better-auth";
import { authPlugins } from "./src/auth";

/**
 * Config for the Better Auth CLI only (`npx auth generate`), which emits the
 * SQL for the D1 schema. It uses Node's built-in in-memory SQLite database:
 * the CLI needs a live Kysely handle to read the schema, and this one leaves
 * no file behind. The Worker builds its real instance in src/auth.ts.
 */
export default betterAuth({
	database: new DatabaseSync(":memory:"),
	secret: "schema-generation-only-secret-32-chars",
	baseURL: "http://localhost:8787",
	plugins: authPlugins({ BETTER_AUTH_URL: "http://localhost:8787" }),
});
