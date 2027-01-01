import type { Client } from "pg";
import { vectorLiteral } from "../embeddings.ts";
import type { PolicyPassage } from "../policy-documents.ts";

/**
 * Store one policy document and its passages, replacing any earlier version.
 *
 * The document's `file` is its identity inside the company, so loading a new
 * version of the same file removes the old document; the foreign key cascades
 * to its old passages so no stale rule can keep answering searches. The
 * caller opens the transaction (withTenant with `{ readOnly: false }`) and
 * embeds the passages before calling this, so a failed Workers AI call writes
 * nothing and the old version stays in place. Everything here runs on the
 * caller's tenant transaction, with row-level security already set.
 */

export type NewPolicyDocument = {
	file: string;
	title: string;
	passages: readonly PolicyPassage[];
	vectors: readonly (readonly number[])[];
	model: string;
};

export type StoredPolicyDocument = {
	documentId: string;
	file: string;
	title: string;
	passages: number;
	replaced: boolean;
	model: string;
};

export async function replacePolicyDocument(
	client: Client,
	orgId: string,
	input: NewPolicyDocument,
): Promise<StoredPolicyDocument> {
	if (input.passages.length === 0) {
		throw new Error("A policy document must contain at least one passage.");
	}
	if (input.passages.length !== input.vectors.length) {
		throw new Error(
			`A policy document has ${input.passages.length} passage(s) but ${input.vectors.length} embedding(s).`,
		);
	}

	const existing = await client.query<{ document_id: string }>(
		"SELECT document_id FROM policy_documents WHERE org_id = $1 AND file = $2",
		[orgId, input.file],
	);
	const replaced = existing.rows.length > 0;

	await client.query(
		"DELETE FROM policy_documents WHERE org_id = $1 AND file = $2",
		[orgId, input.file],
	);

	const document = await client.query<{ document_id: string }>(
		`INSERT INTO policy_documents (org_id, title, file, updated_at)
		 VALUES ($1, $2, $3, now())
		 RETURNING document_id`,
		[orgId, input.title, input.file],
	);
	const documentId = document.rows[0]?.document_id;
	if (!documentId) {
		throw new Error("The policy document row was not created.");
	}

	for (const [index, passage] of input.passages.entries()) {
		const vector = input.vectors[index];
		if (!vector) {
			throw new Error("Missing a passage embedding.");
		}
		await client.query(
			`INSERT INTO policy_passages
			        (org_id, document_id, line, content, embedding, embedding_model)
			 VALUES ($1, $2, $3, $4, $5::vector, $6)`,
			[
				orgId,
				documentId,
				passage.line,
				passage.content,
				vectorLiteral(vector),
				input.model,
			],
		);
	}

	return {
		documentId,
		file: input.file,
		title: input.title,
		passages: input.passages.length,
		replaced,
		model: input.model,
	};
}
