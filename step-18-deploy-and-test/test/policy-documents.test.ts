import { describe, expect, it } from "vitest";
import globexPolicy from "../policies/globex-retail.md?raw";
import northwindPolicy from "../policies/northwind-traders.md?raw";
import {
	MAX_POLICY_DOCUMENT_CHARS,
	MAX_POLICY_PASSAGES,
	PolicyDocumentError,
	policyDocumentTitle,
	splitPolicyPassages,
} from "../src/policy-documents";

describe("policy documents", () => {
	it("splits a document into one passage per numbered rule with its line", () => {
		const passages = splitPolicyPassages(
			[
				"# Returns Policy",
				"",
				"## Opened items",
				"1. Opened products may be returned within 14 days when faulty.",
				"Notes between rules are not passages.",
				"2. Custom items cannot be returned.",
			].join("\n"),
		);

		expect(passages).toEqual([
			{
				line: 4,
				content: "Opened products may be returned within 14 days when faulty.",
			},
			{
				line: 6,
				content: "Custom items cannot be returned.",
			},
		]);
	});

	it("reads the title from the first heading and falls back when absent", () => {
		expect(policyDocumentTitle("# Globex Policy\n\n1. Rule.", "fallback")).toBe(
			"Globex Policy",
		);
		expect(policyDocumentTitle("No heading\n1. Rule.", "fallback")).toBe(
			"fallback",
		);
	});

	it("splits both sales policies in this step into their numbered rules", () => {
		for (const content of [northwindPolicy, globexPolicy]) {
			const passages = splitPolicyPassages(content);
			expect(passages).toHaveLength(12);
			expect(policyDocumentTitle(content, "missing")).toMatch(/Policy$/);
		}

		const northwind = splitPolicyPassages(northwindPolicy);
		const globex = splitPolicyPassages(globexPolicy);
		expect(northwind[0]?.content).toContain("15 percent");
		expect(globex[0]?.content).toContain("8 percent");
	});

	it("refuses empty, duplicate-numbered, ruleless and oversized documents", () => {
		expect(() => splitPolicyPassages("   ")).toThrow(PolicyDocumentError);
		expect(() =>
			splitPolicyPassages("1. First rule.\n1. Repeated number."),
		).toThrow(/numbered more than once/i);
		expect(() => splitPolicyPassages("No numbered rules here.")).toThrow(
			/no numbered rules/i,
		);
		expect(() =>
			splitPolicyPassages(
				`1. ${"a".repeat(MAX_POLICY_DOCUMENT_CHARS)}`,
			),
		).toThrow(/too large/i);
		expect(() =>
			splitPolicyPassages(
				Array.from(
					{ length: MAX_POLICY_PASSAGES + 1 },
					(_, index) => `${index + 1}. Rule ${index + 1}.`,
				).join("\n"),
			),
		).toThrow(/too many rules/i);
	});
});
