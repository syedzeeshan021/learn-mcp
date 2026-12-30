import { describe, expect, it } from "vitest";
import prompts from "../evals/prompts.json";
import { validatePromptSet, type McpTool } from "../evals/lib";
import { acquireAccessToken } from "../evals/oauth";
import { BASE_URL, callMcp, MCP_URL, workerFetch } from "./helpers";

/**
 * The eval script gets its own token through the server's real OAuth flow so
 * `npm run evals` needs no copied token. This test runs that flow in the
 * Workers runtime against the test bindings, then uses the token on /mcp.
 */
describe("eval OAuth flow", () => {
	it("signs the eval user up, authorizes, and lists tools with the token", async () => {
		const email = `eval-oauth-${crypto.randomUUID()}@example.com`;
		const password = "eval-oauth-password-123456";

		const result = await acquireAccessToken({
			baseUrl: new URL(BASE_URL).origin,
			mcpUrl: MCP_URL,
			email,
			password,
			fetchImpl: (input, init) => workerFetch(input, init),
		});

		expect(result.signedUp).toBe(true);
		expect(result.accessToken.length).toBeGreaterThan(20);
		expect(result.scope).toContain("mcp:read");

		const response = await callMcp(result.accessToken, "tools/list", {});
		expect(
			response.status,
			JSON.stringify(response.body).slice(0, 300),
		).toBe(200);
		const tools = (response.body.result?.tools ?? []) as McpTool[];
		expect(tools.length).toBe(28);

		const validation = validatePromptSet(prompts, tools);
		expect(validation.errors).toEqual([]);
		expect(validation.ok).toBe(true);
	});
});
