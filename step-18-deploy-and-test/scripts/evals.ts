import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	claudeToolDefinition,
	matchToolChoice,
	selectReadOnlyTools,
	validatePromptSet,
	type EvalPrompt,
	type MatchResult,
	type McpTool,
	type PromptSet,
} from "../evals/lib.ts";
import { acquireAccessToken } from "../evals/oauth.ts";

/**
 * Run the tool-selection evals against the staged server.
 *
 * Part 1 (choice-only): read the tool definitions from the staging server's
 * `tools/list`, send each of the 30 prompts to the Claude API with those
 * definitions as client tools, and compare the tool name and arguments the
 * model returns. The API never executes those tools, so prompts that write
 * data change nothing.
 *
 * Part 2 (read-only MCP connector): send a short subset of read-only prompts
 * with the staging server attached through the Messages API MCP connector.
 * The API really calls the server's tools; write and admin tools are disabled
 * in the toolset and the token only has mcp:read. The connector returns no
 * MCP Apps widgets, so widgets are checked in the manual pass.
 *
 * Usage:
 *   npm run evals                      validate against tools/list, then skip paid calls
 *   npm run evals -- --check-prompts   validate against tools/list only (no API calls)
 *   npm run evals -- --dry-run         print the plan; make no requests at all
 *   npm run evals -- --paid            explicit opt-in: run the paid Claude API evals
 *   npm run evals -- --paid --model=claude-haiku-5-5
 *
 * Paid Claude API calls are OFF by default, even when ANTHROPIC_API_KEY is
 * present in .dev.vars. The no-credit route is the full manual pass in
 * evals/manual-results.md; this script still validates the prompt set and
 * makes no paid calls unless --paid is passed.
 *
 * Environment (in .dev.vars, never committed):
 *   ANTHROPIC_API_KEY       only used with --paid
 *   EVAL_MCP_URL            staging /mcp URL (defaults to the step-18 Worker)
 *   EVAL_MCP_TOKEN          optional existing token; otherwise use the user below
 *   EVAL_USER_EMAIL         staging test user the script signs in or signs up
 *   EVAL_USER_PASSWORD      password for that test user
 *   EVAL_MODEL              optional model override (default claude-haiku-5-5)
 */

const projectRoot = fileURLToPath(new URL("..", import.meta.url).href);
const DEFAULT_MCP_URL =
	"https://learn-mcp-step-18.learn-mcp-step-15-and-onwards.workers.dev/mcp";
const DEFAULT_MODEL = "claude-haiku-5-5";
const DEFAULT_OUT = "evals/results.md";
const CLAUDE_API_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2026-10-21";
// Belt and braces: paid calls are refused at the transport unless main() saw
// the explicit --paid flag. Running `npm run evals` with a key in .dev.vars
// still makes zero Anthropic API requests.
let paidCallsEnabled = false;
// The docs frontmatter and the "required beta headers" table name
// mcp-client-2026-11-21; older code samples on the same page still show
// mcp-client-2025-11-20. Set EVAL_MCP_BETA to override if the API changes.
const DEFAULT_MCP_BETA = "mcp-client-2026-11-21";
const MCP_SERVER_NAME = "stockroom-staging";
const CHOICE_SYSTEM_PROMPT =
	"You are Stockroom's sales assistant, connected to the signed-in company's MCP server. The user is a sales manager or sales staff member at that company. Call exactly one tool that best fulfils the request, with arguments that match its input schema exactly. Each prompt includes the details needed to choose and call the tool; the server handles any confirmation a tool requires.";
const CONNECTOR_SYSTEM_PROMPT =
	"You are Stockroom's sales assistant, connected to the signed-in company's MCP server through the MCP connector. Use the server's tools to answer the user's request, and base your answer only on the tool results.";
// Published Claude Haiku 5.5 list price for prompts up to 100k input tokens,
// on 2026-12-30: $0.10 per million input tokens, $0.50 per million output.
const HAIKU_INPUT_PRICE_PER_MTOK = 0.1;
const HAIKU_OUTPUT_PRICE_PER_MTOK = 0.5;

type CliOptions = {
	mcpUrl: string;
	model: string;
	outPath: string;
	jsonPath: string;
	checkPrompts: boolean;
	/** True only when --paid was passed: the explicit opt-in for paid API calls. */
	paid: boolean;
	/** True when --dry-run was passed: print the plan and make no requests. */
	dryRun: boolean;
	betaHeader: string;
};

type ChoiceActual = {
	tool: string | null;
	arguments: unknown;
	text: string;
};

type ChoiceResult = {
	prompt: EvalPrompt;
	actual: ChoiceActual;
	match: MatchResult;
	usage: UsageCounts;
};

type ConnectorResult = {
	prompt: EvalPrompt;
	actual: ChoiceActual;
	match: MatchResult;
	executed: boolean;
	toolError: boolean;
	toolErrorText: string | null;
	problems: string[];
	usage: UsageCounts;
};

type UsageCounts = {
	inputTokens: number;
	outputTokens: number;
};

type AutomatedRun = {
	generatedAt: string;
	stagingUrl: string;
	model: string;
	betaHeader: string;
	promptSet: PromptSet;
	toolCount: number;
	connectorTools: string[];
	choiceOnly: {
		total: number;
		passed: number;
		failed: number;
		usage: UsageCounts;
		results: ChoiceResult[];
	};
	connector: {
		total: number;
		passed: number;
		failed: number;
		usage: UsageCounts;
		results: ConnectorResult[];
	};
};

type ClaudeMessage = {
	content?: unknown;
	usage?: { input_tokens?: unknown; output_tokens?: unknown };
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseArgs(argv: readonly string[]): CliOptions {
	let mcpUrl = process.env.EVAL_MCP_URL?.trim() || DEFAULT_MCP_URL;
	let model = process.env.EVAL_MODEL?.trim() || DEFAULT_MODEL;
	let outPath = DEFAULT_OUT;
	let checkPrompts = false;
	let paid = false;
	let dryRun = false;
	let betaHeader =
		process.env.EVAL_MCP_BETA?.trim() || DEFAULT_MCP_BETA;

	for (const arg of argv) {
		if (arg === "--check-prompts") {
			checkPrompts = true;
		} else if (arg === "--paid") {
			paid = true;
		} else if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg.startsWith("--mcp-url=")) {
			mcpUrl = arg.slice("--mcp-url=".length);
		} else if (arg.startsWith("--model=")) {
			model = arg.slice("--model=".length);
		} else if (arg.startsWith("--out=")) {
			outPath = arg.slice("--out=".length);
		} else if (arg.startsWith("--beta=")) {
			betaHeader = arg.slice("--beta=".length);
		} else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: npm run evals [-- --check-prompts | --dry-run | --paid] [--model=claude-haiku-5-5] [--out=evals/results.md]\n" +
					"  default         validate prompts against tools/list, then stop before any paid Claude API call\n" +
					"  --check-prompts validate prompts against tools/list and exit (no Claude API calls)\n" +
					"  --dry-run       print what would run and exit without sending any request at all\n" +
					"  --paid          explicit opt-in: run the paid Claude API choice-only and connector evals",
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}

	if (!mcpUrl) throw new Error("EVAL_MCP_URL is empty.");
	try {
		new URL(mcpUrl);
	} catch {
		throw new Error(`EVAL_MCP_URL is not a URL: ${mcpUrl}`);
	}

	const jsonPath = outPath.endsWith(".md")
		? `${outPath.slice(0, -3)}.json`
		: `${outPath}.json`;

	return {
		mcpUrl,
		model,
		outPath,
		jsonPath,
		checkPrompts,
		paid,
		dryRun,
		betaHeader,
	};
}

async function loadPromptSet(): Promise<PromptSet> {
	const raw = await readFile(
		join(projectRoot, "evals", "prompts.json"),
		"utf8",
	);
	return JSON.parse(raw) as PromptSet;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseJsonOrSse(text: string): unknown {
	const dataLines = text
		.split(/\r?\n/)
		.filter((line) => line.startsWith("data: "))
		.map((line) => line.slice("data: ".length));
	const body = (dataLines.length > 0 ? dataLines.join("\n") : text).trim();
	if (!body) throw new Error("Empty response body.");
	return JSON.parse(body) as unknown;
}

/**
 * Fetch the tool definitions from the staging server's `tools/list`.
 * The stateless MCP handler answers a direct JSON-RPC request.
 */
async function fetchTools(mcpUrl: string, token: string): Promise<McpTool[]> {
	const response = await fetch(mcpUrl, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/list",
			params: {},
		}),
		signal: AbortSignal.timeout(30_000),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(
			`tools/list failed (${response.status}): ${text.slice(0, 500)}`,
		);
	}
	const body = parseJsonOrSse(text);
	if (!isRecord(body)) {
		throw new Error("tools/list returned a non-object response.");
	}
	if (isRecord(body.error)) {
		throw new Error(
			`tools/list returned JSON-RPC error ${String(body.error.code)}: ${String(body.error.message)}`,
		);
	}
	const result = body.result;
	if (!isRecord(result) || !Array.isArray(result.tools)) {
		throw new Error("tools/list returned no tools array.");
	}
	return result.tools.flatMap((tool): McpTool[] => {
		if (!isRecord(tool) || typeof tool.name !== "string") return [];
		const inputSchema = isRecord(tool.inputSchema)
			? tool.inputSchema
			: undefined;
		const annotations = isRecord(tool.annotations)
			? {
					readOnlyHint:
						typeof tool.annotations.readOnlyHint === "boolean"
							? tool.annotations.readOnlyHint
							: undefined,
					destructiveHint:
						typeof tool.annotations.destructiveHint === "boolean"
							? tool.annotations.destructiveHint
							: undefined,
				}
			: undefined;
		const metaUi =
			isRecord(tool._meta) && isRecord(tool._meta.ui)
				? tool._meta.ui
				: undefined;
		const meta =
			metaUi && typeof metaUi.resourceUri === "string"
				? { ui: { resourceUri: metaUi.resourceUri } }
				: undefined;
		return [
			{
				name: tool.name,
				description:
					typeof tool.description === "string"
						? tool.description
						: undefined,
				inputSchema,
				annotations,
				_meta: meta,
			},
		];
	});
}

async function stagingToken(
	mcpUrl: string,
	scopes?: readonly string[],
): Promise<{ token: string; signedUp: boolean; source: "env" | "oauth" }> {
	const existing = process.env.EVAL_MCP_TOKEN?.trim();
	if (existing) {
		return { token: existing, signedUp: false, source: "env" };
	}
	const email = process.env.EVAL_USER_EMAIL?.trim();
	const password = process.env.EVAL_USER_PASSWORD;
	if (!email || !password) {
		throw new Error(
			"Set EVAL_MCP_TOKEN, or EVAL_USER_EMAIL and EVAL_USER_PASSWORD, in .dev.vars (see .dev.vars.example). The eval script uses the staging server's own OAuth flow to get its token.",
		);
	}
	const url = new URL(mcpUrl);
	const result = await acquireAccessToken({
		baseUrl: url.origin,
		mcpUrl,
		email,
		password,
		scopes: scopes ?? ["mcp:read"],
	});
	return {
		token: result.accessToken,
		signedUp: result.signedUp,
		source: "oauth",
	};
}

function addUsage(total: UsageCounts, message: ClaudeMessage): UsageCounts {
	const input = message.usage?.input_tokens;
	const output = message.usage?.output_tokens;
	return {
		inputTokens:
			total.inputTokens + (typeof input === "number" ? input : 0),
		outputTokens:
			total.outputTokens + (typeof output === "number" ? output : 0),
	};
}

function textFromBlocks(blocks: readonly Record<string, unknown>[]): string {
	return blocks
		.filter((block) => block.type === "text")
		.map((block) => (typeof block.text === "string" ? block.text : ""))
		.filter(Boolean)
		.join("\n")
		.slice(0, 1_000);
}

async function callClaude(
	request: Record<string, unknown>,
	options: { betaHeader?: string } = {},
): Promise<ClaudeMessage> {
	if (!paidCallsEnabled) {
		throw new Error(
			"Paid Claude API calls are disabled. Pass --paid explicitly to run the automated eval; the default and no-credit routes make no Anthropic API calls (see evals/manual-results.md).",
		);
	}
	const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
	if (!apiKey) {
		throw new Error(
			"ANTHROPIC_API_KEY is missing from .dev.vars (or the environment). Add a Claude API key, or use the manual pass described in evals/manual-results.md when you have no API credits.",
		);
	}
	const headers: Record<string, string> = {
		"content-type": "application/json",
		"x-api-key": apiKey,
		"anthropic-version": ANTHROPIC_VERSION,
	};
	if (options.betaHeader) {
		headers["anthropic-beta"] = options.betaHeader;
	}

	const maxAttempts = 4;
	let lastError: Error | undefined;
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		let response: Response;
		try {
			response = await fetch(CLAUDE_API_URL, {
				method: "POST",
				headers,
				body: JSON.stringify(request),
				signal: AbortSignal.timeout(180_000),
			});
		} catch (error) {
			lastError =
				error instanceof Error ? error : new Error(String(error));
			if (attempt < maxAttempts) {
				await sleep(1_000 * 2 ** (attempt - 1));
				continue;
			}
			throw new Error(
				`Claude API request failed after ${maxAttempts} attempts: ${lastError.message}`,
			);
		}

		const text = await response.text();
		if (response.ok) {
			let parsed: unknown;
			try {
				parsed = JSON.parse(text) as unknown;
			} catch {
				throw new Error(
					`Claude API returned invalid JSON: ${text.slice(0, 300)}`,
				);
			}
			if (!isRecord(parsed)) {
				throw new Error("Claude API returned a non-object response.");
			}
			return parsed as ClaudeMessage;
		}

		const retryable =
			response.status === 429 || response.status >= 500;
		if (retryable && attempt < maxAttempts) {
			const retryAfter = Number(response.headers.get("retry-after"));
			const waitMs =
				Number.isFinite(retryAfter) && retryAfter > 0
					? Math.min(retryAfter * 1_000, 60_000)
					: 1_000 * 2 ** (attempt - 1);
			await sleep(waitMs);
			continue;
		}

		let detail = text.slice(0, 1_000);
		try {
			const parsed = JSON.parse(text) as unknown;
			if (
				isRecord(parsed) &&
				isRecord(parsed.error) &&
				typeof parsed.error.message === "string"
			) {
				detail = `${String(parsed.error.type ?? "error")}: ${parsed.error.message}`;
			}
		} catch {
			// Keep the raw response snippet.
		}
		throw new Error(`Claude API error ${response.status}: ${detail}`);
	}
	throw lastError ?? new Error("Claude API request failed.");
}

async function runChoiceOnly(
	prompt: EvalPrompt,
	tools: readonly McpTool[],
	model: string,
): Promise<ChoiceResult> {
	const message = await callClaude({
		model,
		max_tokens: 1_024,
		system: CHOICE_SYSTEM_PROMPT,
		tools: tools.map(claudeToolDefinition),
		tool_choice: { type: "any", disable_parallel_tool_use: true },
		messages: [{ role: "user", content: prompt.prompt }],
	});
	const blocks = Array.isArray(message.content)
		? message.content.filter(isRecord)
		: [];
	const toolUse = blocks.find((block) => block.type === "tool_use");
	const actual: ChoiceActual = {
		tool:
			toolUse && typeof toolUse.name === "string" ? toolUse.name : null,
		arguments:
			toolUse && isRecord(toolUse.input) ? toolUse.input : null,
		text: textFromBlocks(blocks),
	};
	const match = matchToolChoice(
		{ tool: prompt.expected.tool, arguments: prompt.expected.arguments },
		{ tool: actual.tool, arguments: actual.arguments },
	);
	return {
		prompt,
		actual,
		match,
		usage: addUsage({ inputTokens: 0, outputTokens: 0 }, message),
	};
}

async function runConnectorPrompt(
	prompt: EvalPrompt,
	mcpUrl: string,
	token: string,
	model: string,
	betaHeader: string,
	connectorTools: readonly McpTool[],
): Promise<ConnectorResult> {
	const message = await callClaude(
		{
			model,
			max_tokens: 2_048,
			system: CONNECTOR_SYSTEM_PROMPT,
			messages: [{ role: "user", content: prompt.prompt }],
			mcp_servers: [
				{
					type: "url",
					url: mcpUrl,
					name: MCP_SERVER_NAME,
					authorization_token: token,
				},
			],
			tools: [
				{
					type: "mcp_toolset",
					mcp_server_name: MCP_SERVER_NAME,
					default_config: { enabled: false },
					configs: Object.fromEntries(
						connectorTools.map((tool) => [
							tool.name,
							{ enabled: true },
						]),
					),
				},
			],
		},
		{ betaHeader },
	);

	const blocks = Array.isArray(message.content)
		? message.content.filter(isRecord)
		: [];
	const toolUses = blocks.filter(
		(block) => block.type === "mcp_tool_use",
	);
	const toolResults = blocks.filter(
		(block) => block.type === "mcp_tool_result",
	);
	const firstUse = toolUses[0];
	const result =
		toolResults.find(
			(block) =>
				firstUse !== undefined &&
				block.tool_use_id === firstUse.id,
		) ?? toolResults[0];

	const actual: ChoiceActual = {
		tool:
			firstUse && typeof firstUse.name === "string"
				? firstUse.name
				: null,
		arguments:
			firstUse && isRecord(firstUse.input) ? firstUse.input : null,
		text: textFromBlocks(blocks),
	};
	const match = matchToolChoice(
		{ tool: prompt.expected.tool, arguments: prompt.expected.arguments },
		{ tool: actual.tool, arguments: actual.arguments },
	);
	const executed = firstUse !== undefined && result !== undefined;
	const toolError = result?.is_error === true;
	let toolErrorText: string | null = null;
	if (toolError) {
		const resultBlocks = Array.isArray(result?.content)
			? result.content.filter(isRecord)
			: [];
		toolErrorText =
			textFromBlocks(resultBlocks) || "tool returned is_error: true";
	}
	const problems = [...match.problems];
	if (!executed) {
		problems.push("the connector did not record a tool result");
	}
	if (toolUses.length > 1) {
		problems.push(
			`the model called ${toolUses.length} tools; expected one`,
		);
	}
	if (toolError) {
		problems.push(`tool returned an error: ${toolErrorText}`);
	}

	return {
		prompt,
		actual,
		match,
		executed,
		toolError,
		toolErrorText,
		problems,
		usage: addUsage({ inputTokens: 0, outputTokens: 0 }, message),
	};
}

function addUsageTotals(
	left: UsageCounts,
	right: UsageCounts,
): UsageCounts {
	return {
		inputTokens: left.inputTokens + right.inputTokens,
		outputTokens: left.outputTokens + right.outputTokens,
	};
}

function estimateCostUsd(usage: UsageCounts): number {
	return (
		(usage.inputTokens * HAIKU_INPUT_PRICE_PER_MTOK +
			usage.outputTokens * HAIKU_OUTPUT_PRICE_PER_MTOK) /
		1_000_000
	);
}

function formatCost(usage: UsageCounts): string {
	const usd = estimateCostUsd(usage);
	return `$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
}

function mdCell(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\|/g, "\\|")
		.replace(/\r?\n/g, "<br>");
}

function codeCell(value: unknown): string {
	const text =
		typeof value === "string" ? value : JSON.stringify(value ?? null);
	return `<code>${mdCell(text)}</code>`;
}

function shortPrompt(prompt: string): string {
	const singleLine = prompt.replace(/\s+/g, " ").trim();
	return singleLine.length > 110
		? `${singleLine.slice(0, 107)}...`
		: singleLine;
}

function resultLabel(passed: boolean): string {
	return passed ? "PASS" : "FAIL";
}

function renderMarkdown(run: AutomatedRun): string {
	const lines: string[] = [];
	const { choiceOnly, connector } = run;
	const totalUsage = addUsageTotals(
		choiceOnly.usage,
		connector.usage,
	);

	lines.push("# Eval results");
	lines.push("");
	lines.push(
		"Generated by `npm run evals`. This file covers the automated runs. The manual pass in claude.ai, Claude Desktop and ChatGPT is recorded in [`manual-results.md`](manual-results.md), and widgets are checked there because the Claude API MCP connector returns no MCP Apps widgets.",
	);
	lines.push("");
	lines.push(`- Generated: ${run.generatedAt}`);
	lines.push(`- Staging MCP server: ${run.stagingUrl}`);
	lines.push(
		`- Model: \`${run.model}\` (prompt set version ${run.promptSet.version}, ${run.promptSet.prompts.length} prompts, ${run.toolCount} tools from \`tools/list\`)`,
	);
	lines.push(
		`- Connector beta header: \`${run.betaHeader}\``,
	);
	lines.push("");
	lines.push("## Summary");
	lines.push("");
	lines.push("| Part | Prompts | Passed | Failed | Tokens (in / out) | Est. cost |");
	lines.push("| --- | ---: | ---: | ---: | ---: | ---: |");
	lines.push(
		`| Choice-only (no tools executed) | ${choiceOnly.total} | ${choiceOnly.passed} | ${choiceOnly.failed} | ${choiceOnly.usage.inputTokens} / ${choiceOnly.usage.outputTokens} | ${formatCost(choiceOnly.usage)} |`,
	);
	lines.push(
		`| Read-only MCP connector (tools executed) | ${connector.total} | ${connector.passed} | ${connector.failed} | ${connector.usage.inputTokens} / ${connector.usage.outputTokens} | ${formatCost(connector.usage)} |`,
	);
	lines.push(
		`| **Total** | **${choiceOnly.total + connector.total}** | **${choiceOnly.passed + connector.passed}** | **${choiceOnly.failed + connector.failed}** | **${totalUsage.inputTokens} / ${totalUsage.outputTokens}** | **${formatCost(totalUsage)}** |`,
	);
	lines.push("");
	lines.push(
		"Cost is an estimate at published Claude Haiku 5.5 list prices for prompts up to 100k input tokens (2026-12-30): $0.10 per million input tokens, $0.50 per million output tokens. Your actual bill may differ.",
	);

	lines.push("");
	lines.push("## Choice-only eval");
	lines.push("");
	lines.push(
		"Each prompt was sent to the Claude API with the staging server's `tools/list` definitions as client tools and `tool_choice` set to `any` (one tool, none executed). Tool names must match exactly; defaulted arguments may be omitted or stated, and other arguments must match.",
	);
	lines.push("");
	lines.push(
		"| # | ID | Persona | Prompt | Expected tool | Expected arguments | Expected widget | Chosen tool | Chosen arguments | Result | Notes |",
	);
	lines.push("| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
	choiceOnly.results.forEach((result) => {
		lines.push(
			`| ${result.prompt.number} | \`${mdCell(result.prompt.id)}\` | ${mdCell(result.prompt.persona)} | ${mdCell(shortPrompt(result.prompt.prompt))} | \`${mdCell(result.prompt.expected.tool)}\` | ${codeCell(result.prompt.expected.arguments)} | ${result.prompt.expected.widget ? `\`${mdCell(result.prompt.expected.widget)}\`` : "none"} | ${result.actual.tool ? `\`${mdCell(result.actual.tool)}\`` : "none"} | ${result.actual.arguments ? codeCell(result.actual.arguments) : "none"} | ${resultLabel(result.match.pass)} | ${mdCell(result.match.problems.join("; ") || "tool and arguments match")} |`,
		);
	});

	lines.push("");
	lines.push("## Read-only MCP connector eval");
	lines.push("");
	lines.push(
		"Each prompt was sent with the staging server attached through the Messages API MCP connector, so the tools really ran. The toolset disabled every tool by default and enabled only these read-only, non-admin tools, and the token had only `mcp:read`: " +
			run.connectorTools.map((name) => `\`${name}\``).join(", ") +
			". The connector returns no widgets; the `Expected widget` column is checked in the manual pass.",
	);
	lines.push("");
	lines.push(
		"| # | ID | Prompt | Expected tool | Expected arguments | Expected widget | Chosen tool | Chosen arguments | Executed | Result | Notes |",
	);
	lines.push("| ---: | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
	connector.results.forEach((result) => {
		lines.push(
			`| ${result.prompt.number} | \`${mdCell(result.prompt.id)}\` | ${mdCell(shortPrompt(result.prompt.prompt))} | \`${mdCell(result.prompt.expected.tool)}\` | ${codeCell(result.prompt.expected.arguments)} | ${result.prompt.expected.widget ? `\`${mdCell(result.prompt.expected.widget)}\`` : "none"} | ${result.actual.tool ? `\`${mdCell(result.actual.tool)}\`` : "none"} | ${result.actual.arguments ? codeCell(result.actual.arguments) : "none"} | ${result.executed ? (result.toolError ? "yes (error)" : "yes") : "no"} | ${resultLabel(result.problems.length === 0)} | ${mdCell(result.problems.join("; ") || "tool and arguments match; tool ran without error")} |`,
		);
	});

	lines.push("");
	lines.push("## Manual pass");
	lines.push("");
	lines.push(
		"A passing automated run does not prove what a person sees in a real client. Run the same prompts in claude.ai, Claude Desktop and ChatGPT, check both the tool chosen and the widget shown, and record pass or fail for each client in [`manual-results.md`](manual-results.md).",
	);
	lines.push("");

	return lines.join("\n");
}

function buildJson(run: AutomatedRun): string {
	return JSON.stringify(run, null, 2);
}

async function main(): Promise<void> {
	const options = parseArgs(process.argv.slice(2));
	const promptSet = await loadPromptSet();

	if (options.dryRun) {
		const localCheck = validatePromptSet(promptSet);
		if (!localCheck.ok) {
			console.error("The eval prompt set is invalid:");
			for (const error of localCheck.errors) console.error(`- ${error}`);
			process.exitCode = 1;
			return;
		}
		const connectorCount = promptSet.prompts.filter(
			(prompt) => prompt.connector,
		).length;
		console.log(
			`Dry run: ${promptSet.prompts.length} numbered prompts (${connectorCount} read-only connector prompts).`,
		);
		console.log(
			`Staging tools/list would be read from: ${options.mcpUrl}`,
		);
		console.log(
			options.paid
				? "Paid Claude API calls: WOULD RUN (--paid was passed)."
				: "Paid Claude API calls: DISABLED (default; pass --paid only when you have credits).",
		);
		console.log(
			"No network requests were sent and no Anthropic API calls were made.",
		);
		return;
	}

	console.log(`Loading tool definitions from ${options.mcpUrl} ...`);
	const auth = await stagingToken(options.mcpUrl);
	if (auth.signedUp) {
		console.log(
			"Created the staging eval user and its personal company (first run).",
		);
	}
	const tools = await fetchTools(options.mcpUrl, auth.token);
	console.log(`Fetched ${tools.length} tool definitions.`);

	const validation = validatePromptSet(promptSet, tools);
	if (!validation.ok) {
		console.error("The eval prompt set does not match the server:");
		for (const error of validation.errors) console.error(`- ${error}`);
		process.exitCode = 1;
		return;
	}
	const connectorTools = selectReadOnlyTools(tools);
	if (connectorTools.length === 0) {
		throw new Error(
			"No read-only tools were found in the server's tool annotations; refusing to attach the server to the connector run.",
		);
	}
	const connectorPrompts = promptSet.prompts.filter(
		(prompt) => prompt.connector,
	);
	const readOnlyNames = new Set(connectorTools.map((tool) => tool.name));
	for (const prompt of connectorPrompts) {
		if (!readOnlyNames.has(prompt.expected.tool)) {
			throw new Error(
				`Connector prompt ${prompt.id} expects ${prompt.expected.tool}, which is not enabled for the read-only connector run.`,
			);
		}
	}
	console.log(
		`Validated ${promptSet.prompts.length} prompts (${connectorPrompts.length} read-only connector prompts; ${connectorTools.length} read-only tools enabled for the connector).`,
	);

	if (options.checkPrompts) {
		console.log("Check passed; no Claude API calls were made.");
		return;
	}

	if (!options.paid) {
		console.log("");
		console.log(
			"Paid Claude API calls are DISABLED by default, even when ANTHROPIC_API_KEY is set.",
		);
		console.log(
			process.env.ANTHROPIC_API_KEY?.trim()
				? "No Anthropic API request was sent. Pass --paid explicitly to run the paid automated eval."
				: "No Anthropic API request was sent. For the no-credit route, record all 30 numbered cases in evals/manual-results.md.",
		);
		console.log(
			"To opt in to paid calls: npm run evals -- --paid",
		);
		return;
	}

	paidCallsEnabled = true;
	if (!process.env.ANTHROPIC_API_KEY?.trim()) {
		throw new Error(
			"ANTHROPIC_API_KEY is missing from .dev.vars (or the environment). Add a Claude API key to run the paid automated eval, or follow the no-credit manual pass in evals/manual-results.md and record why in NOTES.md.",
		);
	}
	const mcpUrl = new URL(options.mcpUrl);
	if (mcpUrl.protocol !== "https:") {
		throw new Error(
			`The MCP connector needs the staging server's public https URL; EVAL_MCP_URL is ${options.mcpUrl}.`,
		);
	}

	console.log(
		`Running choice-only eval for ${promptSet.prompts.length} prompts with ${options.model} ...`,
	);
	const choiceResults: ChoiceResult[] = [];
	for (const [index, prompt] of promptSet.prompts.entries()) {
		const result = await runChoiceOnly(prompt, tools, options.model);
		choiceResults.push(result);
		console.log(
			`[choice ${index + 1}/${promptSet.prompts.length}] ${prompt.id}: ${result.match.pass ? "PASS" : `FAIL (${result.match.problems.join("; ")})`}`,
		);
	}

	console.log(
		`Running read-only MCP connector eval for ${connectorPrompts.length} prompts ...`,
	);
	const connectorAuth = await stagingToken(options.mcpUrl, ["mcp:read"]);
	if (connectorAuth.signedUp) {
		console.log(
			"Created the staging eval user and its personal company (first run).",
		);
	}
	const connectorResults: ConnectorResult[] = [];
	for (const [index, prompt] of connectorPrompts.entries()) {
		const result = await runConnectorPrompt(
			prompt,
			options.mcpUrl,
			connectorAuth.token,
			options.model,
			options.betaHeader,
			connectorTools,
		);
		connectorResults.push(result);
		console.log(
			`[connector ${index + 1}/${connectorPrompts.length}] ${prompt.id}: ${result.problems.length === 0 ? "PASS" : `FAIL (${result.problems.join("; ")})`}`,
		);
	}

	const choicePassed = choiceResults.filter(
		(result) => result.match.pass,
	).length;
	const connectorPassed = connectorResults.filter(
		(result) => result.problems.length === 0,
	).length;
	const choiceUsage = choiceResults.reduce(
		(total, result) => addUsageTotals(total, result.usage),
		{ inputTokens: 0, outputTokens: 0 },
	);
	const connectorUsage = connectorResults.reduce(
		(total, result) => addUsageTotals(total, result.usage),
		{ inputTokens: 0, outputTokens: 0 },
	);

	const run: AutomatedRun = {
		generatedAt: new Date().toISOString(),
		stagingUrl: options.mcpUrl,
		model: options.model,
		betaHeader: options.betaHeader,
		promptSet,
		toolCount: tools.length,
		connectorTools: connectorTools.map((tool) => tool.name),
		choiceOnly: {
			total: choiceResults.length,
			passed: choicePassed,
			failed: choiceResults.length - choicePassed,
			usage: choiceUsage,
			results: choiceResults,
		},
		connector: {
			total: connectorResults.length,
			passed: connectorPassed,
			failed: connectorResults.length - connectorPassed,
			usage: connectorUsage,
			results: connectorResults,
		},
	};

	const outPath = join(projectRoot, options.outPath);
	const jsonPath = join(projectRoot, options.jsonPath);
	await writeFile(outPath, renderMarkdown(run), "utf8");
	await writeFile(jsonPath, buildJson(run), "utf8");

	console.log("");
	console.log(
		`Choice-only: ${choicePassed}/${choiceResults.length} passed.`,
	);
	console.log(
		`Read-only MCP connector: ${connectorPassed}/${connectorResults.length} passed.`,
	);
	console.log(
		`Wrote ${options.outPath} and ${options.jsonPath}.`,
	);

	if (
		choicePassed !== choiceResults.length ||
		connectorPassed !== connectorResults.length
	) {
		process.exitCode = 1;
	}
}

main().catch((error: unknown) => {
	console.error(
		error instanceof Error ? error.message : String(error),
	);
	process.exitCode = 1;
});
