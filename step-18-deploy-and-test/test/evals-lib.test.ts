import { describe, expect, it } from "vitest";
import prompts from "../evals/prompts.json";
import {
	argumentValuesEqual,
	claudeToolDefinition,
	matchToolChoice,
	selectReadOnlyTools,
	validateAgainstSchema,
	validatePromptSet,
	type McpTool,
} from "../evals/lib";

describe("eval argument matching", () => {
	it("compares free text leniently and multi-line content exactly", () => {
		expect(argumentValuesEqual("Acme Retail.", "  acme   retail ")).toBe(true);
		expect(
			argumentValuesEqual(
				"Line one\r\nLine two",
				"Line one\nLine two\n",
				"content",
			),
		).toBe(true);
		expect(argumentValuesEqual("Line one", "line one", "content")).toBe(false);
		expect(argumentValuesEqual("2", 2, "quantity")).toBe(false);
	});

	it("accepts an omitted default and a stated default", () => {
		expect(
			matchToolChoice(
				{ tool: "list_orders", arguments: { customer: "Acme", limit: 20 } },
				{ tool: "list_orders", arguments: { customer: "acme" } },
			).pass,
		).toBe(true);
		expect(
			matchToolChoice(
				{ tool: "list_orders", arguments: { customer: "Acme" } },
				{ tool: "list_orders", arguments: { customer: "Acme", limit: 20 } },
			).pass,
		).toBe(true);
	});

	it("rejects a wrong tool, a changed value and an undeclared argument", () => {
		expect(
			matchToolChoice(
				{ tool: "list_orders", arguments: {} },
				{ tool: "get_sales_summary", arguments: {} },
			).pass,
		).toBe(false);
		expect(
			matchToolChoice(
				{ tool: "list_orders", arguments: { limit: 5 } },
				{ tool: "list_orders", arguments: { limit: 10 } },
			).pass,
		).toBe(false);
		expect(
			matchToolChoice(
				{ tool: "list_orders", arguments: {} },
				{ tool: "list_orders", arguments: { orgId: "org-other" } },
			).pass,
		).toBe(false);
	});
});

describe("eval prompt validation", () => {
	const tools: McpTool[] = [
		{
			name: "list_orders",
			inputSchema: {
				type: "object",
				properties: {
					customer: { type: "string", minLength: 1, maxLength: 80 },
					limit: { type: "integer", minimum: 1, maximum: 50 },
				},
				required: [],
				additionalProperties: false,
			},
			annotations: { readOnlyHint: true },
			_meta: { ui: { resourceUri: "ui://widgets/orders-table.html" } },
		},
		{
			name: "answer_business_question",
			inputSchema: {
				type: "object",
				properties: {
					question: {
						type: "string",
						enum: ["average_order_value", "top_products"],
					},
				},
				required: ["question"],
				additionalProperties: false,
			},
			annotations: { readOnlyHint: true },
		},
		{
			name: "remove_member",
			inputSchema: {
				type: "object",
				properties: {
					email: { type: "string", format: "email" },
				},
				required: ["email"],
				additionalProperties: false,
			},
			annotations: { readOnlyHint: false },
		},
	];

	it("selects only read-only, non-admin tools for the connector", () => {
		expect(
			selectReadOnlyTools([
				...tools,
				{
					name: "list_company_members",
					annotations: { readOnlyHint: true },
				},
			]).map((tool) => tool.name),
		).toEqual(["list_orders", "answer_business_question"]);
		expect(selectReadOnlyTools([{ name: "unannotated" }])).toEqual([]);
	});

	it("converts a tool to a Claude client tool", () => {
		const converted = claudeToolDefinition({
			...tools[0],
			inputSchema: { $schema: "https://json-schema.org/draft/2020-12/schema" },
		});
		expect(converted).toEqual({
			name: "list_orders",
			description: "",
			input_schema: {
				type: "object",
				properties: {},
			},
		});
	});

	it("validates nested arguments, enums, formats and widgets", () => {
		const errors: string[] = [];
		validateAgainstSchema(
			{ question: "unknown" },
			tools[1].inputSchema,
			"arguments",
			errors,
		);
		expect(errors.join("; ")).toContain("arguments.question is not one of");

		const missingErrors: string[] = [];
		validateAgainstSchema({}, tools[1].inputSchema, "arguments", missingErrors);
		expect(missingErrors.join("; ")).toContain("arguments.question is required");

		const emailErrors: string[] = [];
		validateAgainstSchema(
			{ email: "not-an-email" },
			tools[2].inputSchema,
			"arguments",
			emailErrors,
		);
		expect(emailErrors.join("; ")).toContain("is not a valid email");

		const base: {
			version: number;
			updated: string;
			prompts: Array<{
				number: number;
				id: string;
				persona: string;
				prompt: string;
				expected: {
					tool: string;
					arguments: Record<string, unknown>;
					widget: string | null;
				};
				connector: boolean;
			}>;
		} = {
			version: 1,
			updated: "2026-12-30",
			prompts: Array.from({ length: 30 }, (_, index) => ({
				number: index + 1,
				id: `p-${index}`,
				persona: "Sales staff",
				prompt: "Show orders",
				expected: {
					tool: "list_orders",
					arguments: { customer: "Acme" },
					widget: "ui://widgets/orders-table.html",
				},
				connector: true,
			})),
		};
		expect(validatePromptSet(base, tools.slice(0, 2)).ok).toBe(true);

		const bad = structuredClone(base);
		bad.prompts[0].expected.arguments = { orgId: "org-other" };
		bad.prompts[1].expected.widget = "ui://widgets/other.html";
		bad.prompts[2].expected.tool = "remove_member";
		bad.prompts[3].number = 99;
		const result = validatePromptSet(bad, tools);
		expect(result.ok).toBe(false);
		expect(result.errors.join("\n")).toContain(
			"arguments.orgId is not declared by the schema",
		);
		expect(result.errors.join("\n")).toContain("expects widget");
		expect(result.errors.join("\n")).toContain(
			"connector prompt but remove_member is not an allowed read-only tool",
		);
		expect(result.errors.join("\n")).toContain(
			"prompts[3] must be case number 4, found 99",
		);
	});

	it("has a valid 30-prompt set on disk, numbered 1 to 30", () => {
		expect(prompts.prompts.map((prompt) => prompt.number)).toEqual(
			Array.from({ length: 30 }, (_, index) => index + 1),
		);
		const result = validatePromptSet(prompts);
		expect(result.errors).toEqual([]);
		expect(result.ok).toBe(true);
	});
});
