import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireAccessToken } from "../evals/oauth.ts";

/**
 * Level 4 verification: run the oracle comparison.
 *
 * Reads the `cases` JSON block from verification/oracle.md (the answers you
 * worked out yourself), calls each case's tool over MCP as the two test users
 * through the server's real OAuth flow, and compares the structured result
 * with your expected answer under the case's match rule. It never computes
 * an oracle answer itself, and it refuses to run while any `expected` is
 * still null.
 *
 * Usage:
 *   npm run verify:oracle
 *
 * Environment (in .dev.vars, never committed):
 *   VERIFY_MCP_URL          the deployed /mcp URL (defaults to the step-17 Worker)
 *   VERIFY_USER_A_EMAIL / _PASSWORD   Company A's test user
 *   VERIFY_USER_B_EMAIL / _PASSWORD   Company B's test user
 *
 * It writes verification/oracle-results.md and exits non-zero on any mismatch.
 */

const projectRoot = fileURLToPath(new URL("..", import.meta.url).href);
const ORACLE_PATH = join(projectRoot, "verification", "oracle.md");
const OUT_PATH = join(projectRoot, "verification", "oracle-results.md");
const DEFAULT_MCP_URL =
	"https://learn-mcp-step-17.learn-mcp-step-15-and-onwards.workers.dev/mcp";

type PickSpec = {
	row?: unknown;
	column?: string;
	count?: number;
	forbiddenMonth?: string;
	forbiddenValue?: unknown;
};

type OracleCase = {
	id: string;
	user: "A" | "B";
	tool: string;
	arguments: Record<string, unknown>;
	rule:
		| "centsExact"
		| "centsTolerance"
		| "rankingExact"
		| "orderCount"
		| "empty"
		| "crossTenant";
	pick: PickSpec;
	expected: unknown;
};

type OracleBlock = {
	version: number;
	cases: OracleCase[];
};

type CaseResult = {
	oracle: OracleCase;
	pass: boolean;
	detail: string;
	actual: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" && value !== null && !Array.isArray(value)
	);
}

/** Pull the last fenced ```json block out of oracle.md. */
function extractJsonBlock(markdown: string): string {
	const blocks = [
		...markdown.matchAll(/```json\r?\n([\s\S]*?)```/g),
	].map((match) => match[1] ?? "");
	const last = blocks.at(-1);
	if (!last) {
		throw new Error(
			"verification/oracle.md has no ```json block with the cases.",
		);
	}
	return last;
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

async function callTool(
	mcpUrl: string,
	token: string,
	tool: string,
	args: Record<string, unknown>,
): Promise<{ isError: boolean; structured: unknown; text: string }> {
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
			method: "tools/call",
			params: { name: tool, arguments: args },
		}),
		signal: AbortSignal.timeout(60_000),
	});
	const text = await response.text();
	if (!response.ok) {
		throw new Error(
			`tools/call ${tool} failed (${response.status}): ${text.slice(0, 400)}`,
		);
	}
	const body = parseJsonOrSse(text);
	if (!isRecord(body)) throw new Error("tools/call returned a non-object.");
	if (isRecord(body.error)) {
		throw new Error(
			`tools/call ${tool} returned JSON-RPC error: ${String(body.error.message)}`,
		);
	}
	const result = body.result;
	if (!isRecord(result)) throw new Error("tools/call returned no result.");
	const content = Array.isArray(result.content)
		? result.content.filter(isRecord)
		: [];
	const contentText = content
		.filter((block) => block.type === "text")
		.map((block) => (typeof block.text === "string" ? block.text : ""))
		.join("\n");
	return {
		isError: result.isError === true,
		structured: result.structuredContent,
		text: contentText,
	};
}

function cents(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		return Math.round(value * 100);
	}
	if (typeof value === "string") {
		const parsed = Number(value.replace(/[^0-9.\-]/g, ""));
		if (Number.isFinite(parsed)) return Math.round(parsed * 100);
	}
	return null;
}

function findRows(structured: unknown): Record<string, unknown>[] {
	if (!isRecord(structured)) return [];
	for (const key of ["rows", "events", "orders"]) {
		const value = structured[key];
		if (Array.isArray(value)) {
			return value.filter(isRecord);
		}
	}
	return [];
}

function pickRow(
	rows: readonly Record<string, unknown>[],
	pick: PickSpec,
): Record<string, unknown> | null {
	if (typeof pick.row === "number") return rows[pick.row] ?? null;
	if (isRecord(pick.row)) {
		return (
			rows.find((row) =>
				Object.entries(pick.row as Record<string, unknown>).every(
					([key, value]) => row[key] === value,
				),
			) ?? null
		);
	}
	return rows[0] ?? null;
}

function applyRule(oracle: OracleCase, structured: unknown): CaseResult {
	const rows = findRows(structured);
	const pick = oracle.pick ?? {};
	const base = { oracle, actual: structured, pass: false, detail: "" };

	switch (oracle.rule) {
		case "centsExact":
		case "centsTolerance": {
			const row = pickRow(rows, pick);
			const actual = row ? row[pick.column ?? ""] : undefined;
			const expectedCents = cents(oracle.expected);
			const actualCents = cents(actual);
			if (expectedCents === null || actualCents === null) {
				return {
					...base,
					detail: `cannot compare as money: expected ${JSON.stringify(oracle.expected)}, actual ${JSON.stringify(actual)}`,
				};
			}
			const diff = Math.abs(actualCents - expectedCents);
			const pass =
				oracle.rule === "centsExact" ? diff === 0 : diff <= 1;
			return {
				...base,
				pass,
				detail: pass
					? `${actualCents} cents matches`
					: `expected ${expectedCents} cents, got ${actualCents} (diff ${diff})`,
			};
		}
		case "rankingExact": {
			const expected = oracle.expected;
			if (!Array.isArray(expected)) {
				return {
					...base,
					detail: "expected must be an array of names in order",
				};
			}
			const column = pick.column ?? "";
			const actualNames = rows
				.slice(0, expected.length)
				.map((row) => String(row[column] ?? ""));
			const pass =
				actualNames.length === expected.length &&
				actualNames.every((name, index) => name === expected[index]);
			return {
				...base,
				pass,
				detail: pass
					? "order matches"
					: `expected [${expected.join(", ")}], got [${actualNames.join(", ")}]`,
			};
		}
		case "orderCount": {
			const expected =
				typeof oracle.expected === "number" ? oracle.expected : null;
			if (expected === null) {
				return { ...base, detail: "expected must be the number of rows" };
			}
			const pass = rows.length === expected;
			return {
				...base,
				pass,
				detail: pass
					? `${rows.length} row(s)`
					: `expected ${expected} row(s), got ${rows.length}`,
			};
		}
		case "empty": {
			const pass = rows.length === 0;
			return {
				...base,
				pass,
				detail: pass
					? "no rows, as expected"
					: `expected no rows, got ${rows.length}: ${JSON.stringify(rows).slice(0, 200)}`,
			};
		}
		case "crossTenant": {
			const month = pick.forbiddenMonth;
			if (month !== undefined) {
				const leak = rows.some((row) => row.month === month);
				return {
					...base,
					pass: !leak,
					detail: leak
						? `the other company's data appeared (${JSON.stringify(rows).slice(0, 200)})`
						: "no cross-tenant data in the structured result",
				};
			}
			if (pick.column !== undefined) {
				const forbiddenCents = cents(pick.forbiddenValue);
				if (forbiddenCents === null) {
					return {
						...base,
						detail: "fill pick.forbiddenValue with the other company's expected value",
					};
				}
				const candidates = pick.row !== undefined ? [pickRow(rows, pick)].filter((row): row is Record<string, unknown> => row !== null) : rows;
				const leak = candidates.some(
					(row) => cents(row[pick.column ?? ""]) === forbiddenCents,
				);
				return {
					...base,
					pass: !leak,
					detail: leak
						? `the other company's value appeared (${JSON.stringify(candidates).slice(0, 200)})`
						: "no cross-tenant data in the structured result",
				};
			}
			const leak = rows.length > 0;
			return {
				...base,
				pass: !leak,
				detail: leak
					? `the other company's data appeared (${JSON.stringify(rows).slice(0, 200)})`
					: "no cross-tenant data in the structured result",
			};
		}
	}
}

function mdCell(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/\|/g, "\\|")
		.replace(/\r?\n/g, "<br>");
}

async function main(): Promise<void> {
	const mcpUrl =
		process.env.VERIFY_MCP_URL?.trim() || DEFAULT_MCP_URL;
	const markdown = await readFile(ORACLE_PATH, "utf8");
	const block = JSON.parse(extractJsonBlock(markdown)) as OracleBlock;
	if (!Array.isArray(block.cases) || block.cases.length < 10) {
		throw new Error(
			`The oracle must have at least 10 cases; found ${Array.isArray(block.cases) ? block.cases.length : 0}.`,
		);
	}

	const unfilled = block.cases.filter(
		(item) =>
			item.expected === null ||
			item.expected === undefined ||
			(item.rule === "crossTenant" &&
				item.pick?.column !== undefined &&
				(item.pick.forbiddenValue === null ||
					item.pick.forbiddenValue === undefined)),
	);
	if (unfilled.length > 0) {
		console.error(
			"Refusing to compare: work out the answers yourself first and fill every case's `expected` and cross-tenant `forbiddenValue` in verification/oracle.md.",
		);
		for (const item of unfilled) console.error(`- ${item.id}`);
		process.exitCode = 1;
		return;
	}

	const users = {
		A: {
			email: process.env.VERIFY_USER_A_EMAIL?.trim() ?? "",
			password: process.env.VERIFY_USER_A_PASSWORD ?? "",
		},
		B: {
			email: process.env.VERIFY_USER_B_EMAIL?.trim() ?? "",
			password: process.env.VERIFY_USER_B_PASSWORD ?? "",
		},
	} as const;
	for (const [name, user] of Object.entries(users)) {
		if (!user.email || !user.password) {
			throw new Error(
				`VERIFY_USER_${name}_EMAIL and VERIFY_USER_${name}_PASSWORD must be set in .dev.vars (the two test users; see .dev.vars.example).`,
			);
		}
	}

	const origin = new URL(mcpUrl).origin;
	const tokens: Record<"A" | "B", string> = {
		A: (
			await acquireAccessToken({
				baseUrl: origin,
				mcpUrl,
				email: users.A.email,
				password: users.A.password,
			})
		).accessToken,
		B: (
			await acquireAccessToken({
				baseUrl: origin,
				mcpUrl,
				email: users.B.email,
				password: users.B.password,
			})
		).accessToken,
	};

	const results: CaseResult[] = [];
	for (const oracle of block.cases) {
		const response = await callTool(
			mcpUrl,
			tokens[oracle.user],
			oracle.tool,
			oracle.arguments,
		);
		if (response.isError) {
			results.push({
				oracle,
				pass: false,
				detail: `the tool returned an error: ${response.text.slice(0, 200)}`,
				actual: response.structured,
			});
		} else {
			const result = applyRule(oracle, response.structured);
			results.push(result);
		}
		console.log(
			`[${oracle.id}] ${results.at(-1)?.pass ? "PASS" : "FAIL"}: ${results.at(-1)?.detail}`,
		);
	}

	const passed = results.filter((result) => result.pass).length;
	const lines = [
		"# Oracle comparison results",
		"",
		`Generated by \`npm run verify:oracle\` against ${mcpUrl} on ${new Date().toISOString()}.`,
		"",
		`**${passed} of ${results.length} cases passed.**`,
		"",
		"| # | Case | User | Tool | Rule | Result | Detail |",
		"| ---: | --- | --- | --- | --- | --- | --- |",
	];
	results.forEach((result, index) => {
		lines.push(
			`| ${index + 1} | \`${mdCell(result.oracle.id)}\` | ${result.oracle.user} | \`${mdCell(result.oracle.tool)}\` | \`${mdCell(result.oracle.rule)}\` | ${result.pass ? "PASS" : "FAIL"} | ${mdCell(result.detail)} |`,
		);
	});
	lines.push("");
	await writeFile(OUT_PATH, lines.join("\n"), "utf8");
	console.log(`Wrote verification/oracle-results.md (${passed}/${results.length} passed).`);
	if (passed !== results.length) process.exitCode = 1;
}

main().catch((error: unknown) => {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
});
