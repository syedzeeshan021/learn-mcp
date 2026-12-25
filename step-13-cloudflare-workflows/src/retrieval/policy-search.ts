import type { Client } from "pg";
import { vectorLiteral } from "../embeddings.ts";
import { similarityThreshold } from "./threshold.ts";

/**
 * Search one company's policy passages by meaning.
 *
 * The question was embedded with the same model as the stored passages (the
 * caller checked that), so the vectors share one space. This query runs inside
 * the step 6 tenant transaction, with the company from the verified token and
 * row-level security set. It also filters by `org_id` explicitly: both the
 * policy and the filter should agree, so a missing tenant context can never
 * turn into another company's result (book lesson 19.8).
 *
 * pgvector's `<=>` returns cosine distance (1 - similarity), so smaller is
 * closer. Ordering by the distance is the nearest-neighbour search; the
 * threshold is applied to similarity, and a query with no row close enough
 * abstains instead of offering the least-bad passage (book lesson 19.15).
 * Reading only rows embedded by the current model keeps searches from
 * comparing vectors that do not share a space (book lesson 19.16).
 */

export const MAX_POLICY_RESULTS = 3;

const ABSTAIN_MESSAGE =
	"No policy passage is close enough to answer this question. Tell the user plainly that the company's sales policies do not cover it; do not guess or answer from general knowledge.";

type PolicyPassageRow = {
	document_id: string;
	title: string;
	file: string;
	line: number;
	content: string;
	similarity: number;
};

export type PolicyPassageHit = {
	/** The document's title, for the citation. */
	document: string;
	/** The document's stable file name, for the citation. */
	file: string;
	/** 1-based line in the original document. */
	line: number;
	content: string;
	similarity: number;
};

export type PolicySearchResult = {
	abstained: boolean;
	passages: PolicyPassageHit[];
	threshold: number;
	message: string;
};

export const SEARCH_POLICY_SQL = `
  SELECT d.document_id,
         d.title,
         d.file,
         p.line,
         p.content,
         1 - (p.embedding <=> $2::vector) AS similarity
    FROM policy_passages p
    JOIN policy_documents d
      ON d.org_id = p.org_id
     AND d.document_id = p.document_id
   WHERE p.org_id = $1
     AND p.embedding_model = $3
     AND 1 - (p.embedding <=> $2::vector) >= $4::float8
   ORDER BY p.embedding <=> $2::vector, p.line
   LIMIT $5
`;

export async function searchPolicyPassages(
	client: Client,
	orgId: string,
	queryVector: readonly number[],
	model: string,
): Promise<PolicySearchResult> {
	const threshold = similarityThreshold(model);
	const { rows } = await client.query<PolicyPassageRow>(SEARCH_POLICY_SQL, [
		orgId,
		vectorLiteral(queryVector),
		model,
		threshold,
		MAX_POLICY_RESULTS,
	]);

	if (rows.length === 0) {
		return {
			abstained: true,
			passages: [],
			threshold,
			message: ABSTAIN_MESSAGE,
		};
	}

	return {
		abstained: false,
		passages: rows.map((row) => ({
			document: row.title,
			file: row.file,
			line: row.line,
			content: row.content,
			similarity: row.similarity,
		})),
		threshold,
		message:
			"Answer only from these policy passages and cite the document and line for every rule you use. If they do not answer the question, say the policies do not cover it.",
	};
}

/** The sentence the model reads first, with its citation or abstention. */
export function policySearchText(result: PolicySearchResult): string {
	if (result.abstained) return result.message;
	const citations = result.passages
		.map(
			(passage) =>
				`${passage.document} (${passage.file}) line ${passage.line}: ${passage.content} [similarity ${passage.similarity.toFixed(3)}]`,
		)
		.join("\n");
	return `${result.message}\n${citations}`;
}
