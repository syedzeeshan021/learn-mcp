import { z } from "zod";
import type { PolicyPassage } from "../policy-documents.ts";

/**
 * The retrieval question set: fixed questions with the passage that should
 * come back, or "abstain" when the policies do not answer them.
 *
 * Retrieval is measured, not guessed at (book lesson 19.16). A change that
 * makes search worse, such as a new splitter, a different embedder or a
 * threshold moved too high, shows up here before a user sees a wrong citation.
 * The set lives in `evals/retrieval.json`, so the same questions are used by
 * the CLI against the real model and by the test suite with the deterministic
 * test embedder.
 */

const expectedSourceSchema = z.strictObject({
	document: z.string().trim().min(1),
	line: z.number().int().positive(),
});

const retrievalQuestionSchema = z.strictObject({
	question: z.string().trim().min(1),
	expected: z.union([z.literal("abstain"), expectedSourceSchema]),
});

const retrievalCompanySchema = z.strictObject({
	id: z.string().trim().min(1),
	label: z.string().trim().min(1),
	policyFile: z.string().trim().min(1),
	questions: z.array(retrievalQuestionSchema).length(6),
});

const questionSetSchema = z
	.strictObject({
		companies: z.array(retrievalCompanySchema).length(2),
		minimums: z.strictObject({
			foundInTopThree: z.number().int().min(0).max(10),
			correctAbstentions: z.number().int().min(0).max(2),
		}),
	})
	.superRefine((set, context) => {
		const seenIds = new Set<string>();

		for (const [companyIndex, company] of set.companies.entries()) {
			if (seenIds.has(company.id)) {
				context.addIssue({
					code: "custom",
					path: ["companies", companyIndex, "id"],
					message: `Duplicate company id "${company.id}".`,
				});
			}
			seenIds.add(company.id);

			const answerable = company.questions.filter(
				(question) => question.expected !== "abstain",
			).length;
			const abstain = company.questions.filter(
				(question) => question.expected === "abstain",
			).length;
			if (answerable !== 5 || abstain !== 1) {
				context.addIssue({
					code: "custom",
					path: ["companies", companyIndex, "questions"],
					message:
						"Each company needs five answerable questions and one off-topic question that should abstain.",
				});
			}

			// The same wording may be asked of both companies on purpose: the
			// eval checks that each gets its own policy's rule. Only duplicates
			// inside one company's set are rejected.
			const seenQuestions = new Set<string>();
			for (const [questionIndex, question] of company.questions.entries()) {
				const key = question.question.trim().toLowerCase();
				if (seenQuestions.has(key)) {
					context.addIssue({
						code: "custom",
						path: [
							"companies",
							companyIndex,
							"questions",
							questionIndex,
						],
						message: `Duplicate question "${question.question}".`,
					});
				}
				seenQuestions.add(key);
			}
		}
	});

export type ExpectedSource = z.infer<typeof expectedSourceSchema>;
export type RetrievalQuestion = z.infer<typeof retrievalQuestionSchema>;
export type RetrievalCompanyQuestionSet = z.infer<typeof retrievalCompanySchema>;
export type RetrievalQuestionSet = z.infer<typeof questionSetSchema>;

export function parseRetrievalQuestionSet(raw: unknown): RetrievalQuestionSet {
	return questionSetSchema.parse(raw);
}

export type PolicyCorpus = {
	/** Matches a company id in the question set. */
	id: string;
	/** The document's title, as returned in a citation. */
	title: string;
	/** The document's file name, as returned in a citation. */
	file: string;
	passages: readonly PolicyPassage[];
};

export type EmbedTexts = (texts: readonly string[]) => Promise<number[][]>;

export type ScoredPassage = {
	document: string;
	file: string;
	line: number;
	content: string;
	similarity: number;
};

export type ScoredQuestion = {
	companyId: string;
	company: string;
	question: string;
	expected: ExpectedSource | "abstain";
	/** Every passage for the company, nearest first. */
	ranked: readonly ScoredPassage[];
};

export type EvaluatedQuestion = {
	companyId: string;
	company: string;
	question: string;
	expected: ExpectedSource | "abstain";
	passed: boolean;
	abstained: boolean;
	/** The top results at or above the threshold, nearest first. */
	top: ScoredPassage[];
	/** The nearest passage even when it is below the threshold, for tuning. */
	nearest: ScoredPassage | null;
};

export type RetrievalReport = {
	threshold: number;
	limit: number;
	foundInTopThree: number;
	answerableQuestions: number;
	correctAbstentions: number;
	offTopicQuestions: number;
	results: EvaluatedQuestion[];
};

export const RETRIEVAL_TOP_K = 3;

/** Cosine similarity in [-1, 1]: 1 is the same direction, 0 is unrelated. */
export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
	if (a.length !== b.length) {
		throw new Error(`Cannot compare vectors of lengths ${a.length} and ${b.length}.`);
	}
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let index = 0; index < a.length; index++) {
		const left = a[index] ?? 0;
		const right = b[index] ?? 0;
		dot += left * right;
		normA += left * left;
		normB += right * right;
	}
	if (normA === 0 || normB === 0) return 0;
	return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * Embed the passages and questions, then rank every passage for every
 * question. The scoring is done once so a caller can test several thresholds
 * without paying for another round of embeddings.
 */
export async function scoreRetrieval(input: {
	questionSet: RetrievalQuestionSet;
	corpora: readonly PolicyCorpus[];
	embedTexts: EmbedTexts;
}): Promise<ScoredQuestion[]> {
	const corpusById = new Map(input.corpora.map((corpus) => [corpus.id, corpus]));

	const texts: string[] = [];
	const passageRanges = new Map<
		string,
		{ start: number; corpus: PolicyCorpus }
	>();
	const questionRanges = new Map<
		string,
		{ start: number; company: RetrievalCompanyQuestionSet }
	>();

	for (const company of input.questionSet.companies) {
		const corpus = corpusById.get(company.id);
		if (!corpus) {
			throw new Error(`No policy corpus was loaded for company "${company.id}".`);
		}
		if (corpus.passages.length === 0) {
			throw new Error(`Company "${company.id}" has no policy passages.`);
		}
		passageRanges.set(company.id, { start: texts.length, corpus });
		texts.push(...corpus.passages.map((passage) => passage.content));
	}

	for (const company of input.questionSet.companies) {
		questionRanges.set(company.id, { start: texts.length, company });
		texts.push(...company.questions.map((question) => question.question));
	}

	const vectors = await input.embedTexts(texts);
	if (vectors.length !== texts.length) {
		throw new Error(
			`The embedder returned ${vectors.length} vector(s) for ${texts.length} text(s).`,
		);
	}

	const scored: ScoredQuestion[] = [];

	for (const company of input.questionSet.companies) {
		const passageRange = passageRanges.get(company.id);
		const questionRange = questionRanges.get(company.id);
		if (!passageRange || !questionRange) continue;

		const passages = passageRange.corpus.passages.map((passage, index) => ({
			document: passageRange.corpus.title,
			file: passageRange.corpus.file,
			line: passage.line,
			content: passage.content,
			vector: vectors[passageRange.start + index] ?? [],
		}));

		for (const [index, question] of company.questions.entries()) {
			const queryVector = vectors[questionRange.start + index] ?? [];
			const ranked = passages
				.map((passage) => ({
					document: passage.document,
					file: passage.file,
					line: passage.line,
					content: passage.content,
					similarity: cosineSimilarity(queryVector, passage.vector),
				}))
				.sort(
					(left, right) =>
						right.similarity - left.similarity ||
						left.line - right.line ||
						left.file.localeCompare(right.file),
				);

			scored.push({
				companyId: company.id,
				company: company.label,
				question: question.question,
				expected: question.expected,
				ranked,
			});
		}
	}

	return scored;
}

/**
 * Apply one threshold and count found-in-the-top-three and correct abstentions.
 *
 * Mirrors the search tool: filter out everything below the threshold, take the
 * three nearest remaining passages, and abstain when none remain. A question is
 * found when its expected document and line is among those three.
 */
export function summarizeRetrieval(
	scored: readonly ScoredQuestion[],
	threshold: number,
	limit = RETRIEVAL_TOP_K,
): RetrievalReport {
	const results: EvaluatedQuestion[] = scored.map((item) => {
		const above = item.ranked
			.filter((passage) => passage.similarity >= threshold)
			.slice(0, limit);
		const nearest = item.ranked[0] ?? null;
		const abstained = above.length === 0;

		const expected = item.expected;
		const passed =
			expected === "abstain"
				? abstained
				: above.some(
						(passage) =>
							passage.document === expected.document &&
							passage.line === expected.line,
					);

		return {
			companyId: item.companyId,
			company: item.company,
			question: item.question,
			expected: item.expected,
			passed,
			abstained,
			top: above,
			nearest,
		};
	});

	const answerable = results.filter((result) => result.expected !== "abstain");
	const offTopic = results.filter((result) => result.expected === "abstain");

	return {
		threshold,
		limit,
		foundInTopThree: answerable.filter((result) => result.passed).length,
		answerableQuestions: answerable.length,
		correctAbstentions: offTopic.filter((result) => result.passed).length,
		offTopicQuestions: offTopic.length,
		results,
	};
}

export async function evaluateRetrieval(input: {
	questionSet: RetrievalQuestionSet;
	corpora: readonly PolicyCorpus[];
	embedTexts: EmbedTexts;
	threshold: number;
}): Promise<RetrievalReport> {
	const scored = await scoreRetrieval(input);
	return summarizeRetrieval(scored, input.threshold);
}

/** Candidate thresholds shown by `npm run eval:retrieval -- --sweep`. */
export const THRESHOLD_SWEEP = [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7] as const;
