import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import questionSetJson from "../evals/retrieval.json";
import globexPolicy from "../policies/globex-retail.md?raw";
import northwindPolicy from "../policies/northwind-traders.md?raw";
import { embed, embeddingModel } from "../src/embeddings";
import { policyDocumentTitle, splitPolicyPassages } from "../src/policy-documents";
import {
	cosineSimilarity,
	evaluateRetrieval,
	parseRetrievalQuestionSet,
	type PolicyCorpus,
} from "../src/retrieval/evaluate";
import { similarityThreshold } from "../src/retrieval/threshold";

/**
 * The CI gate for retrieval.
 *
 * Runs the same evals/retrieval.json question set as `npm run eval:retrieval`,
 * but with the deterministic test embedder, so it needs no network, no token
 * and no database. The build fails if either found-in-the-top-three or correct
 * abstentions drops below the minimum recorded with the questions (book lesson
 * 19.16). The real model is measured separately with `npm run eval:retrieval`.
 */

const POLICY_BY_FILE: Record<string, string> = {
	"policies/northwind-traders.md": northwindPolicy,
	"policies/globex-retail.md": globexPolicy,
};

function corporaFor(
	questionSet: ReturnType<typeof parseRetrievalQuestionSet>,
): PolicyCorpus[] {
	return questionSet.companies.map((company) => {
		const content = POLICY_BY_FILE[company.policyFile];
		if (content === undefined) {
			throw new Error(`No policy fixture loaded for ${company.policyFile}`);
		}
		return {
			id: company.id,
			title: policyDocumentTitle(content, company.label),
			file: company.policyFile.split("/").pop() ?? company.policyFile,
			passages: splitPolicyPassages(content),
		};
	});
}

describe("retrieval question set", () => {
	it("has twelve valid questions, six per company, five answerable and one abstaining", () => {
		const questionSet = parseRetrievalQuestionSet(questionSetJson);
		expect(questionSet.companies).toHaveLength(2);
		expect(
			questionSet.companies.reduce(
				(total, company) => total + company.questions.length,
				0,
			),
		).toBe(12);
		for (const company of questionSet.companies) {
			expect(company.questions).toHaveLength(6);
			expect(
				company.questions.filter((question) => question.expected === "abstain"),
			).toHaveLength(1);
		}
	});

	it("computes cosine similarity from direction, including opposite and zero vectors", () => {
		expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
		expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
		expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1);
		expect(cosineSimilarity([0, 0], [1, 2])).toBe(0);
	});

	it("meets found-in-top-three and correct abstentions with the test embedder", async () => {
		const questionSet = parseRetrievalQuestionSet(questionSetJson);
		const model = embeddingModel(env.EMBEDDER);
		expect(model).toBe("test-embedder-v1");

		const report = await evaluateRetrieval({
			questionSet,
			corpora: corporaFor(questionSet),
			embedTexts: (texts) => embed(env, texts),
			threshold: similarityThreshold(model),
		});

		expect(report.answerableQuestions).toBe(10);
		expect(report.offTopicQuestions).toBe(2);
		expect(report.foundInTopThree).toBeGreaterThanOrEqual(
			questionSet.minimums.foundInTopThree,
		);
		expect(report.correctAbstentions).toBeGreaterThanOrEqual(
			questionSet.minimums.correctAbstentions,
		);
	});
});
