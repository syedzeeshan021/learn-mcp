import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { embed, embeddingModel } from "../src/embeddings.ts";
import {
	policyDocumentTitle,
	splitPolicyPassages,
} from "../src/policy-documents.ts";
import {
	parseRetrievalQuestionSet,
	RETRIEVAL_TOP_K,
	scoreRetrieval,
	summarizeRetrieval,
	THRESHOLD_SWEEP,
	type EvaluatedQuestion,
	type PolicyCorpus,
	type RetrievalReport,
} from "../src/retrieval/evaluate.ts";
import { similarityThreshold } from "../src/retrieval/threshold.ts";
import { embeddingEnvFromProcess } from "./workers-ai-rest.ts";
import { redactSecrets, secretValuesFromEnv } from "../src/redaction.ts";

/**
 * Run the retrieval question set and report found-in-the-top-three and correct
 * abstentions. Fails with a non-zero exit code when either number drops below
 * the minimum in evals/retrieval.json.
 *
 * Usage:
 *   npm run eval:retrieval                  (real bge-m3 via Workers AI)
 *   EMBEDDER=test npm run eval:retrieval    (offline deterministic embedder)
 *   npm run eval:retrieval -- --sweep       (show candidate thresholds once)
 *   npm run eval:retrieval -- --threshold=0.5
 *
 * The question set is embedded from the policy files in this folder, so the
 * evaluation needs no database connection. The Worker's search tool uses the
 * same passages and cosine similarity inside Postgres; the integration tests
 * cover the SQL query, and this measures what search finds.
 */

function thresholdOverride(): number | undefined {
	const args = process.argv.slice(2);
	for (const [index, arg] of args.entries()) {
		const value = arg.startsWith("--threshold=")
			? arg.slice("--threshold=".length)
			: arg === "--threshold"
				? args[index + 1]
				: undefined;
		if (value === undefined) continue;
		const threshold = Number(value);
		if (!Number.isFinite(threshold) || threshold < -1 || threshold > 1) {
			throw new Error(`--threshold must be a number between -1 and 1, got "${value}".`);
		}
		return threshold;
	}
	return undefined;
}

function expectedLabel(expected: EvaluatedQuestion["expected"]): string {
	return expected === "abstain"
		? "abstain"
		: `${expected.document} line ${expected.line}`;
}

function printReport(report: RetrievalReport, minimums: { foundInTopThree: number; correctAbstentions: number }): void {
	for (const result of report.results) {
		const status = result.passed ? "PASS" : "FAIL";
		if (result.expected === "abstain") {
			const nearest = result.nearest
				? `nearest ${result.nearest.similarity.toFixed(3)} (${result.nearest.file} line ${result.nearest.line})`
				: "nearest: none (no policy passages)";
			console.log(
				`${status} [${result.company}] ${result.question} -> expected abstain, ${nearest}`,
			);
			continue;
		}
		const top = result.top
			.map(
				(hit) =>
					`${hit.document} ${hit.file} line ${hit.line} (${hit.similarity.toFixed(3)})`,
			)
			.join("; ");
		const nearest =
			result.top.length === 0 && result.nearest
				? ` [below threshold; nearest ${result.nearest.similarity.toFixed(3)} ${result.nearest.file} line ${result.nearest.line}]`
				: "";
		console.log(
			`${status} [${result.company}] ${result.question} -> expected ${expectedLabel(result.expected)} | top ${report.limit}: ${top || "none"}${nearest}`,
		);
	}

	console.log("");
	console.log(`Threshold: ${report.threshold.toFixed(3)} (top ${report.limit})`);
	console.log(
		`Found in top three: ${report.foundInTopThree}/${report.answerableQuestions} (minimum ${minimums.foundInTopThree})`,
	);
	console.log(
		`Correct abstentions: ${report.correctAbstentions}/${report.offTopicQuestions} (minimum ${minimums.correctAbstentions})`,
	);

	if (
		report.foundInTopThree < minimums.foundInTopThree ||
		report.correctAbstentions < minimums.correctAbstentions
	) {
		console.log(
			"FAILED: retrieval dropped below the minimum in evals/retrieval.json.",
		);
		process.exitCode = 1;
	}
}

async function main(): Promise<void> {
	const questionSet = parseRetrievalQuestionSet(
		JSON.parse(
			await readFile(join(process.cwd(), "evals/retrieval.json"), "utf8"),
		),
	);

	const corpora: PolicyCorpus[] = [];
	for (const company of questionSet.companies) {
		const content = await readFile(join(process.cwd(), company.policyFile), "utf8");
		corpora.push({
			id: company.id,
			title: policyDocumentTitle(content, company.label),
			file: basename(company.policyFile),
			passages: splitPolicyPassages(content),
		});
	}

	const embedding = embeddingEnvFromProcess();
	const model = embeddingModel(embedding.EMBEDDER);

	console.log(`Model: ${model}`);
	console.log(`Questions: ${questionSet.companies.reduce((total, company) => total + company.questions.length, 0)}`);
	console.log("");

	const scored = await scoreRetrieval({
		questionSet,
		corpora,
		embedTexts: (texts) => embed(embedding, texts),
	});

	if (process.argv.includes("--sweep")) {
		console.log(`Sweep (top ${RETRIEVAL_TOP_K}, minimums ${questionSet.minimums.foundInTopThree} found / ${questionSet.minimums.correctAbstentions} abstained):`);
		for (const threshold of THRESHOLD_SWEEP) {
			const report = summarizeRetrieval(scored, threshold);
			const passes =
				report.foundInTopThree >= questionSet.minimums.foundInTopThree &&
				report.correctAbstentions >= questionSet.minimums.correctAbstentions;
			console.log(
				`  ${threshold.toFixed(2)} -> found ${report.foundInTopThree}/${report.answerableQuestions}, abstained ${report.correctAbstentions}/${report.offTopicQuestions}${passes ? "  <= passes minimums" : ""}`,
			);
		}
		return;
	}

	const threshold = thresholdOverride() ?? similarityThreshold(model);
	const report = summarizeRetrieval(scored, threshold);

	// Print the model beside the report so a saved log says which space it was
	// measured in; threshold tuning for the test embedder means nothing for
	// bge-m3 and vice versa.
	console.log(`Model: ${model}`);
	console.log("");
	printReport(report, questionSet.minimums);
}

main().catch((error) => {
	console.error(
		redactSecrets(
			error instanceof Error ? error.message : String(error),
			secretValuesFromEnv(process.env),
		),
	);
	process.exitCode = 1;
});
