/**
 * Pure helpers shared by the eval script and its unit tests.
 *
 * Nothing here touches the network, the filesystem or the Workers runtime, so
 * the comparison rules can be tested offline and reused in the Node script.
 */

export type ExpectedChoice = {
	tool: string;
	arguments: Record<string, unknown>;
	widget: string | null;
};

export type EvalPrompt = {
	/** Case number, 1 to 30, in the order shown in the prompt set. */
	number: number;
	id: string;
	persona: string;
	prompt: string;
	expected: ExpectedChoice;
	/** True for the short read-only run through the Claude API MCP connector. */
	connector: boolean;
};

export type PromptSet = {
	version: number;
	updated: string;
	description?: string;
	prompts: EvalPrompt[];
};

/**
 * Values a tool applies when an argument is omitted.
 *
 * The model may leave a defaulted argument out, or state the default
 * explicitly; both are the same call to the server. These are the defaults
 * declared in the tool input schemas in src/server.ts.
 */
export const TOOL_ARGUMENT_DEFAULTS: Record<
	string,
	Record<string, unknown>
> = {
	list_orders: { limit: 20 },
	get_sales_summary: { limit: 12 },
	list_recent_events: { limit: 20 },
	generate_sales_report: { months: 12 },
	invite_member: { role: "member" },
};

/**
 * Read-only tools that still need the admin scope, so the read-only MCP
 * connector run (which requests only mcp:read) leaves them out.
 */
export const ADMIN_SCOPE_TOOLS = ["list_company_members"];

export type McpTool = {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
	_meta?: { ui?: { resourceUri?: unknown } };
};

function schemaTypes(schema: Record<string, unknown>): string[] {
	const type = schema.type;
	if (typeof type === "string") return [type];
	if (Array.isArray(type)) {
		return type.filter((entry): entry is string => typeof entry === "string");
	}
	return [];
}

function valueMatchesType(value: unknown, type: string): boolean {
	switch (type) {
		case "object":
			return isPlainObject(value);
		case "array":
			return Array.isArray(value);
		case "string":
			return typeof value === "string";
		case "number":
			return typeof value === "number" && Number.isFinite(value);
		case "integer":
			return typeof value === "number" && Number.isInteger(value);
		case "boolean":
			return typeof value === "boolean";
		case "null":
			return value === null;
		default:
			return true;
	}
}

function matchesFormat(value: string, format: string): boolean {
	if (format === "date") {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
		const parsed = new Date(`${value}T00:00:00Z`);
		return (
			!Number.isNaN(parsed.getTime()) &&
			parsed.toISOString().slice(0, 10) === value
		);
	}
	if (format === "email") {
		return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
	}
	if (format === "uuid") {
		return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
			value,
		);
	}
	return true;
}

/**
 * Validate one expected argument value against the JSON Schema the server
 * published in `tools/list` (the subset Zod 4 emits for these schemas).
 *
 * The eval prompt set is checked with this before any model is called, so an
 * expected argument with the wrong type, a missing required argument or a
 * value outside an enum fails fast instead of looking like a model mistake.
 */
export function validateAgainstSchema(
	value: unknown,
	schema: unknown,
	path: string,
	errors: string[],
): void {
	if (!isPlainObject(schema)) return;

	const alternatives = schema.anyOf ?? schema.oneOf;
	if (Array.isArray(alternatives) && alternatives.length > 0) {
		const alternativeErrors: string[] = [];
		const matched = alternatives.some((alternative) => {
			const trial: string[] = [];
			validateAgainstSchema(value, alternative, path, trial);
			if (trial.length === 0) return true;
			alternativeErrors.push(...trial);
			return false;
		});
		if (!matched && alternativeErrors.length > 0) {
			errors.push(alternativeErrors[0] ?? `${path} did not match a schema`);
		}
		return;
	}

	if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
		errors.push(`${path} is not one of ${JSON.stringify(schema.enum)}`);
		return;
	}
	if (Object.hasOwn(schema, "const") && value !== schema.const) {
		errors.push(`${path} must equal ${JSON.stringify(schema.const)}`);
		return;
	}

	const types = schemaTypes(schema);
	if (types.length > 0 && !types.some((type) => valueMatchesType(value, type))) {
		errors.push(`${path} must be of type ${types.join(" or ")}`);
		return;
	}

	if (typeof value === "string") {
		if (
			typeof schema.minLength === "number" &&
			value.length < schema.minLength
		) {
			errors.push(`${path} is shorter than ${schema.minLength}`);
		}
		if (
			typeof schema.maxLength === "number" &&
			value.length > schema.maxLength
		) {
			errors.push(`${path} is longer than ${schema.maxLength}`);
		}
		if (typeof schema.pattern === "string") {
			let pattern: RegExp | null = null;
			try {
				pattern = new RegExp(schema.pattern);
			} catch {
				pattern = null;
			}
			if (pattern && !pattern.test(value)) {
				errors.push(`${path} does not match ${schema.pattern}`);
			}
		}
		if (typeof schema.format === "string" && !matchesFormat(value, schema.format)) {
			errors.push(`${path} is not a valid ${schema.format}`);
		}
	}

	if (typeof value === "number") {
		if (typeof schema.minimum === "number" && value < schema.minimum) {
			errors.push(`${path} is below ${schema.minimum}`);
		}
		if (typeof schema.maximum === "number" && value > schema.maximum) {
			errors.push(`${path} is above ${schema.maximum}`);
		}
		if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) {
			errors.push(`${path} must be above ${schema.exclusiveMinimum}`);
		}
		if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) {
			errors.push(`${path} must be below ${schema.exclusiveMaximum}`);
		}
	}

	if (Array.isArray(value)) {
		if (typeof schema.minItems === "number" && value.length < schema.minItems) {
			errors.push(`${path} has fewer than ${schema.minItems} items`);
		}
		if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
			errors.push(`${path} has more than ${schema.maxItems} items`);
		}
		if (schema.items !== undefined) {
			value.forEach((item, index) =>
				validateAgainstSchema(item, schema.items, `${path}[${index}]`, errors),
			);
		}
	}

	if (isPlainObject(value)) {
		const properties = isPlainObject(schema.properties)
			? schema.properties
			: {};
		const required = Array.isArray(schema.required)
			? schema.required.filter((key): key is string => typeof key === "string")
			: [];
		for (const key of required) {
			if (!Object.hasOwn(value, key)) {
				errors.push(`${path}.${key} is required`);
			}
		}
		for (const [key, child] of Object.entries(value)) {
			if (Object.hasOwn(properties, key)) {
				validateAgainstSchema(child, properties[key], `${path}.${key}`, errors);
			} else if (schema.additionalProperties === false) {
				errors.push(`${path}.${key} is not declared by the schema`);
			}
		}
	}
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.getPrototypeOf(value) === Object.prototype
	);
}

/**
 * Compare one argument value.
 *
 * Free-text arguments are compared after trimming, collapsing whitespace,
 * lowercasing and dropping a trailing full stop, because those differences do
 * not change what the server does. Multi-line content (policy documents and
 * CSV) keeps its line breaks and case, and only line endings and outer
 * whitespace are normalized. Numbers must stay numbers and arrays of lines
 * may arrive in any order.
 */
export function argumentValuesEqual(
	expected: unknown,
	actual: unknown,
	key = "",
): boolean {
	if (typeof expected === "string") {
		if (typeof actual !== "string") return false;
		if (key === "content" || key === "csv") {
			const normalizeBlock = (text: string) =>
				text.replace(/\r\n?/g, "\n").trim();
			return normalizeBlock(expected) === normalizeBlock(actual);
		}
		const normalizeText = (text: string) =>
			text
				.replace(/\s+/g, " ")
				.trim()
				.replace(/\.$/, "")
				.toLowerCase();
		return normalizeText(expected) === normalizeText(actual);
	}

	if (typeof expected === "number") {
		return typeof actual === "number" && expected === actual;
	}

	if (typeof expected === "boolean" || expected === null) {
		return expected === actual;
	}

	if (Array.isArray(expected)) {
		if (!Array.isArray(actual) || expected.length !== actual.length) {
			return false;
		}
		const remaining = [...actual];
		for (const item of expected) {
			const index = remaining.findIndex((candidate) =>
				argumentValuesEqual(item, candidate, key),
			);
			if (index === -1) return false;
			remaining.splice(index, 1);
		}
		return true;
	}

	if (isPlainObject(expected)) {
		if (!isPlainObject(actual)) return false;
		const expectedKeys = Object.keys(expected);
		const actualKeys = Object.keys(actual);
		if (expectedKeys.length !== actualKeys.length) return false;
		return expectedKeys.every(
			(key) =>
				Object.hasOwn(actual, key) &&
				argumentValuesEqual(expected[key], actual[key], key),
		);
	}

	return false;
}

export type MatchResult = {
	pass: boolean;
	problems: string[];
};

/**
 * Check whether the model's chosen tool and arguments match the expected call.
 *
 * Tool names must match exactly. Every expected argument must match, except
 * that an expected default may be omitted (the server applies it). An extra
 * argument is accepted only when it is the tool's declared default; any other
 * extra argument is a failure because strict schemas would reject it.
 */
export function matchToolChoice(
	expected: { tool: string; arguments: Record<string, unknown> },
	actual: { tool: string | null; arguments: unknown },
	defaults: Record<string, Record<string, unknown>> = TOOL_ARGUMENT_DEFAULTS,
): MatchResult {
	const problems: string[] = [];

	if (actual.tool === null) {
		problems.push("no tool call was made");
		return { pass: false, problems };
	}

	if (actual.tool !== expected.tool) {
		problems.push(`expected tool ${expected.tool}, got ${actual.tool}`);
	}

	if (!isPlainObject(actual.arguments)) {
		problems.push("tool arguments are missing or not an object");
		return { pass: false, problems };
	}

	const toolDefaults = defaults[expected.tool] ?? {};
	const expectedArgs = expected.arguments;

	for (const [key, expectedValue] of Object.entries(expectedArgs)) {
		if (!Object.hasOwn(actual.arguments, key)) {
			if (
				Object.hasOwn(toolDefaults, key) &&
				argumentValuesEqual(expectedValue, toolDefaults[key], key)
			) {
				continue;
			}
			problems.push(`missing argument ${key}`);
			continue;
		}
		const actualValue = actual.arguments[key];
		if (!argumentValuesEqual(expectedValue, actualValue, key)) {
			problems.push(
				`argument ${key} differs: expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)}`,
			);
		}
	}

	for (const [key, actualValue] of Object.entries(actual.arguments)) {
		if (Object.hasOwn(expectedArgs, key)) continue;
		if (
			Object.hasOwn(toolDefaults, key) &&
			argumentValuesEqual(toolDefaults[key], actualValue, key)
		) {
			continue;
		}
		problems.push(
			`unexpected argument ${key}: ${JSON.stringify(actualValue)}`,
		);
	}

	return { pass: problems.length === 0, problems };
}

/**
 * Pick the tools the read-only MCP connector run may see.
 *
 * Only tools the server marks readOnlyHint are kept, minus tools that need
 * the admin scope. If the server returned no read-only hints at all the list
 * is empty, and the caller refuses to run rather than exposing every tool.
 */
export function selectReadOnlyTools(
	tools: readonly McpTool[],
	excludedNames: readonly string[] = ADMIN_SCOPE_TOOLS,
): McpTool[] {
	const excluded = new Set(excludedNames);
	return tools.filter(
		(tool) =>
			tool.annotations?.readOnlyHint === true && !excluded.has(tool.name),
	);
}

/** Convert an MCP tool from tools/list into a Claude API client tool. */
export function claudeToolDefinition(tool: McpTool): {
	name: string;
	description: string;
	input_schema: Record<string, unknown>;
} {
	const inputSchema = tool.inputSchema ?? {};
	const input_schema: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(inputSchema)) {
		// Zod's JSON Schema output carries a dialect marker that the Claude API
		// does not need; the rest is passed through unchanged.
		if (key === "$schema") continue;
		input_schema[key] = value;
	}
	if (input_schema.type === undefined) input_schema.type = "object";
	if (input_schema.properties === undefined) input_schema.properties = {};
	return {
		name: tool.name,
		description: tool.description ?? "",
		input_schema,
	};
}

export type ValidationResult = {
	ok: boolean;
	errors: string[];
};

/**
 * Validate the prompt set itself, and when tool definitions are supplied,
 * check that every expected tool and argument exists in the server's schemas
 * and that the connector prompts are all read-only.
 */
export function validatePromptSet(
	data: unknown,
	tools?: readonly McpTool[],
): ValidationResult {
	const errors: string[] = [];
	if (!isPlainObject(data)) {
		return { ok: false, errors: ["prompt file is not a JSON object"] };
	}
	if (!Array.isArray(data.prompts)) {
		return { ok: false, errors: ["prompt file has no prompts array"] };
	}
	const prompts = data.prompts as unknown[];
	if (prompts.length !== 30) {
		errors.push(`expected 30 prompts, found ${prompts.length}`);
	}

	const toolByName = new Map((tools ?? []).map((tool) => [tool.name, tool]));
	const readOnlyNames = new Set(
		tools ? selectReadOnlyTools(tools).map((tool) => tool.name) : [],
	);
	const seenIds = new Set<string>();
	let connectorCount = 0;

	prompts.forEach((raw, index) => {
		const where = `prompts[${index}]`;
		if (!isPlainObject(raw)) {
			errors.push(`${where} is not an object`);
			return;
		}
		if (raw.number !== index + 1) {
			errors.push(
				`${where} must be case number ${index + 1}, found ${String(raw.number)}`,
			);
		}
		const id = raw.id;
		if (typeof id !== "string" || id.length === 0) {
			errors.push(`${where} has no id`);
		} else if (seenIds.has(id)) {
			errors.push(`${where} repeats id ${id}`);
		} else {
			seenIds.add(id);
		}
		if (typeof raw.persona !== "string" || raw.persona.trim() === "") {
			errors.push(`${where} has no persona`);
		}
		if (typeof raw.prompt !== "string" || raw.prompt.trim() === "") {
			errors.push(`${where} has no prompt`);
		}
		if (typeof raw.connector !== "boolean") {
			errors.push(`${where} connector must be true or false`);
		} else if (raw.connector) {
			connectorCount += 1;
		}
		const expected = raw.expected;
		if (!isPlainObject(expected)) {
			errors.push(`${where} has no expected object`);
			return;
		}
		if (typeof expected.tool !== "string" || expected.tool.length === 0) {
			errors.push(`${where} expected.tool must be a tool name`);
			return;
		}
		if (!isPlainObject(expected.arguments)) {
			errors.push(`${where} expected.arguments must be an object`);
		}
		if (
			expected.widget !== null &&
			(typeof expected.widget !== "string" ||
				!expected.widget.startsWith("ui://"))
		) {
			errors.push(`${where} expected.widget must be a ui:// URI or null`);
		}

		if (tools) {
			const tool = toolByName.get(expected.tool);
			if (!tool) {
				errors.push(
					`${where} expects unknown tool ${expected.tool}`,
				);
			} else if (isPlainObject(expected.arguments)) {
				const schemaErrors: string[] = [];
				validateAgainstSchema(
					expected.arguments,
					tool.inputSchema ?? {},
					"arguments",
					schemaErrors,
				);
				for (const error of schemaErrors) {
					errors.push(`${where} (${expected.tool}) ${error}`);
				}
				const widget =
					typeof tool._meta?.ui?.resourceUri === "string"
						? tool._meta.ui.resourceUri
						: null;
				if ((expected.widget ?? null) !== widget) {
					errors.push(
						`${where} expects widget ${String(expected.widget)}, but ${expected.tool} declares ${String(widget)}`,
					);
				}
			}
			if (raw.connector === true && !readOnlyNames.has(expected.tool)) {
				errors.push(
					`${where} is a connector prompt but ${expected.tool} is not an allowed read-only tool`,
				);
			}
		}
	});

	if (connectorCount === 0) {
		errors.push("no prompts are marked for the read-only connector run");
	}

	return { ok: errors.length === 0, errors };
}
