/**
 * Text embeddings, and the deterministic test embedder.
 *
 * An embedding is a list of numbers a model makes from text, so that texts
 * used in similar ways land close together (book lessons 19.13 and 19.14).
 * The real model is bge-m3 on Workers AI, called through the Worker's AI
 * binding, and it returns 1,024 numbers per text. The database columns are
 * vector(1024), so anything else is a bug we want to hear about at once.
 *
 * The question and the passages must be embedded with the same model: each
 * model learns its own space of dimensions, so two models' vectors cannot be
 * compared even when they are both 1,024 numbers long. Every stored row keeps
 * the model's name next to its vector for that reason.
 *
 * The deterministic test embedder exists so unit tests and CI need no network
 * and no Cloudflare login. It hashes the words of a text into 1,024 numbers
 * (with a few common sales synonyms folded together); it is a stand-in for
 * meaning, not a real language model, and it is selected only by EMBEDDER=test.
 */

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const TEST_EMBEDDER_MODEL = "test-embedder-v1";
export const TEST_EMBEDDER = "test";

/**
 * Workers AI accepts a batch of texts in one call, but a policy document can
 * hold more rules than one request should carry. Thirty-two short passages is
 * small enough for one request and keeps a failure to a manageable batch.
 */
export const MAX_TEXTS_PER_EMBEDDING_REQUEST = 32;

/**
 * The part of Workers AI this module needs. The Worker passes the real AI
 * binding; the Node scripts pass an adapter that calls the same model over the
 * REST API with a token.
 */
export type EmbeddingAi = Pick<Ai, "run">;

export type EmbeddingEnv = {
	AI?: EmbeddingAi;
	/** "test" selects the deterministic embedder; anything else uses Workers AI. */
	EMBEDDER?: string;
};

/** The model name stored beside every vector so searches only compare like with like. */
export function embeddingModel(embedder: string | undefined): string {
	return embedder === TEST_EMBEDDER ? TEST_EMBEDDER_MODEL : EMBEDDING_MODEL;
}

export class EmbeddingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "EmbeddingError";
	}
}

/**
 * Format a validated vector for pgvector's text input (`$n::vector`).
 *
 * A vector is always passed as a bound parameter, never built into SQL text,
 * so a text cannot smuggle SQL into a query; this only turns the numbers into
 * pgvector's `[1,2,3]` literal. The length is checked here too, so a vector
 * from anywhere cannot reach a vector(1024) column with the wrong shape.
 */
export function vectorLiteral(vector: readonly number[]): string {
	if (vector.length !== EMBEDDING_DIMENSIONS) {
		throw new EmbeddingError(
			`A vector has ${vector.length} dimension(s), expected ${EMBEDDING_DIMENSIONS}.`,
		);
	}
	if (!vector.every((value) => typeof value === "number" && Number.isFinite(value))) {
		throw new EmbeddingError("A vector contains a value that is not a finite number.");
	}
	return `[${vector.join(",")}]`;
}

/**
 * Embed one or more texts with the selected embedder.
 *
 * In real mode this calls the AI binding and checks the result before any
 * caller can store it or compare it: one vector per text, exactly 1,024 finite
 * numbers each. A bad shape throws instead of quietly guessing. Texts are sent
 * in small batches so one large policy cannot exceed a request limit.
 */
export async function embed(
	env: EmbeddingEnv,
	texts: readonly string[],
): Promise<number[][]> {
	if (texts.length === 0) return [];

	for (const [index, text] of texts.entries()) {
		if (typeof text !== "string" || text.trim().length === 0) {
			throw new EmbeddingError(`Cannot embed empty text at position ${index + 1}.`);
		}
	}

	if (env.EMBEDDER === TEST_EMBEDDER) {
		return texts.map(testEmbedding);
	}

	if (!env.AI) {
		throw new EmbeddingError(
			"The AI binding is not configured. Add AI: bindings.ai() to cloudflare.config.ts.",
		);
	}

	const vectors: number[][] = [];

	for (
		let start = 0;
		start < texts.length;
		start += MAX_TEXTS_PER_EMBEDDING_REQUEST
	) {
		const batch = texts.slice(start, start + MAX_TEXTS_PER_EMBEDDING_REQUEST);
		const output = await env.AI.run(EMBEDDING_MODEL, { text: batch });
		const data = (output as { data?: unknown } | null)?.data;

		if (!Array.isArray(data)) {
			throw new EmbeddingError(
				`${EMBEDDING_MODEL} did not return an embedding list (expected data: number[][]).`,
			);
		}
		if (data.length !== batch.length) {
			throw new EmbeddingError(
				`${EMBEDDING_MODEL} returned ${data.length} vector(s) for ${batch.length} text(s).`,
			);
		}

		for (const vector of data) {
			vectors.push(validateVector(vector, vectors.length));
		}
	}

	return vectors;
}

/** Embed one text with the selected embedder. */
export async function embedOne(
	env: EmbeddingEnv,
	text: string,
): Promise<number[]> {
	const [vector] = await embed(env, [text]);
	if (!vector) throw new EmbeddingError("The embedder returned no vector.");
	return vector;
}

/**
 * A deterministic stand-in embedder for tests and CI.
 *
 * Whole words are lowercased, lightly stemmed and hashed into the 1,024
 * dimensions, then the vector is normalised to unit length. Similar texts
 * share words, so their cosine distance is small; unrelated texts share none,
 * so their distance is near 1. A tiny synonym map lets a few sales phrases
 * (PO / purchase order, refund / return) match the way a real model would.
 */
export function testEmbedding(text: string): number[] {
	const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
	const words = testTokens(text);

	if (words.length === 0) {
		// A zero vector has no direction to compare, so give empty text a
		// fixed unit vector instead.
		vector[0] = 1;
		return vector;
	}

	for (const word of words) {
		const hash = fnv1a(word);
		const index = hash % EMBEDDING_DIMENSIONS;
		// Signed hashing: two different words that collide tend to cancel
		// instead of looking similar.
		vector[index] += (hash >>> 16) & 1 ? -1 : 1;
	}

	let norm = 0;
	for (const value of vector) norm += value * value;
	norm = Math.sqrt(norm);
	return vector.map((value) => value / norm);
}

const STOPWORDS = new Set([
	"a",
	"an",
	"and",
	"are",
	"as",
	"at",
	"be",
	"by",
	"can",
	"do",
	"does",
	"for",
	"from",
	"has",
	"have",
	"how",
	"i",
	"if",
	"in",
	"is",
	"it",
	"its",
	"may",
	"my",
	"of",
	"on",
	"or",
	"our",
	"that",
	"the",
	"their",
	"they",
	"this",
	"to",
	"was",
	"we",
	"what",
	"when",
	"which",
	"will",
	"with",
	"you",
	"your",
]);

const SYNONYMS: Record<string, string> = {
	bought: "purchase",
	buy: "purchase",
	buying: "purchase",
	damaged: "damage",
	deliveries: "delivery",
	delivered: "delivery",
	faulty: "fault",
	invoices: "invoice",
	paying: "pay",
	payments: "payment",
	po: "purchase order",
	policies: "policy",
	refund: "return",
	refunds: "return",
	returned: "return",
	returning: "return",
	returns: "return",
	settlement: "settle",
	settled: "settle",
};

function testTokens(text: string): string[] {
	const normalised = text
		.toLowerCase()
		.replace(/[\u2019']/g, "")
		.replace(/\bpo\b/g, "purchase order");

	const raw = normalised.match(/[a-z0-9]+/g) ?? [];
	return raw
		.flatMap((word) => (SYNONYMS[word] ?? word).split(" "))
		.map(stem)
		.filter((word) => word.length > 0 && !STOPWORDS.has(word));
}

function stem(word: string): string {
	if (word.length > 4 && word.endsWith("ies")) {
		return `${word.slice(0, -3)}y`;
	}
	if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) {
		return word.slice(0, -1);
	}
	return word;
}

function fnv1a(text: string): number {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193);
	}
	return hash >>> 0;
}

function validateVector(vector: unknown, index: number): number[] {
	if (!Array.isArray(vector)) {
		throw new EmbeddingError(`Embedding ${index + 1} is not a list of numbers.`);
	}
	if (vector.length !== EMBEDDING_DIMENSIONS) {
		throw new EmbeddingError(
			`Embedding ${index + 1} has ${vector.length} number(s), expected ${EMBEDDING_DIMENSIONS}. Check that the model matches vector(1024) and that the stored model is bge-m3.`,
		);
	}
	if (
		!vector.every(
			(value) => typeof value === "number" && Number.isFinite(value),
		)
	) {
		throw new EmbeddingError(
			`Embedding ${index + 1} contains a value that is not a finite number.`,
		);
	}
	return vector as number[];
}
