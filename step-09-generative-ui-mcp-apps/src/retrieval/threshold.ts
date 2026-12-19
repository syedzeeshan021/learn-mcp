import { TEST_EMBEDDER_MODEL } from "../embeddings.ts";

/**
 * The lowest cosine similarity a search result needs to be shown.
 *
 * Cosine similarity runs from -1 to 1: 1 is the same direction, 0 is unrelated.
 * bge-m3 is the real model. Measured with `npm run eval:retrieval -- --sweep`
 * on this step's question set: the highest off-topic nearest passage scored
 * 0.339, the lowest expected passage scored 0.776, and every threshold from
 * 0.35 to 0.70 passed (10/10 found, 2/2 abstained). 0.55 sits in the middle
 * with margin on both sides. The deterministic test embedder hashes words
 * instead of learning meaning, so its unrelated pairs sit lower and related
 * pairs share only literal words; 0.3 lets the question set pass offline.
 * Both are measured values, not guesses: tune them with `npm run
 * eval:retrieval` when the model or passages change, and let the question set
 * fail the build when a change makes retrieval worse.
 */
export const REAL_SIMILARITY_THRESHOLD = 0.55;
export const TEST_SIMILARITY_THRESHOLD = 0.3;

/**
 * Pick the threshold for the model that made the vectors.
 *
 * A threshold is only meaningful for one embedding space: the same cosine
 * score means something different for a hashed test vector and for bge-m3.
 * The stored `embedding_model` selects the space, so the threshold follows it
 * rather than mixing the two.
 */
export function similarityThreshold(model: string): number {
	return model === TEST_EMBEDDER_MODEL
		? TEST_SIMILARITY_THRESHOLD
		: REAL_SIMILARITY_THRESHOLD;
}
