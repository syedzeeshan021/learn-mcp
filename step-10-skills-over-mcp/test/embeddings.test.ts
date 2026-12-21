import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
	embed,
	embeddingModel,
	embedOne,
	EmbeddingError,
	EMBEDDING_DIMENSIONS,
	EMBEDDING_MODEL,
	MAX_TEXTS_PER_EMBEDDING_REQUEST,
	TEST_EMBEDDER_MODEL,
	type EmbeddingAi,
} from "../src/embeddings";

function fixedVector(value = 0.25): number[] {
	return new Array<number>(EMBEDDING_DIMENSIONS).fill(value);
}

function fakeAi(
	respond: (model: string, texts: string[]) => unknown,
): { ai: EmbeddingAi; calls: Array<{ model: string; texts: string[] }> } {
	const calls: Array<{ model: string; texts: string[] }> = [];
	const ai = {
		run: async (model: string, input: { text: string[] }) => {
			calls.push({ model, texts: input.text });
			return respond(model, input.text);
		},
	};
	return { ai: ai as unknown as EmbeddingAi, calls };
}

describe("embeddings", () => {
	it("uses the deterministic test embedder in the test Worker", async () => {
		expect(env.EMBEDDER).toBe("test");

		const vectors = await embed(env, ["returns policy for opened products"]);

		expect(vectors).toHaveLength(1);
		expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
		expect(vectors[0]?.every((value) => Number.isFinite(value))).toBe(true);
	});

	it("is deterministic and gives the same model name wherever it stores", async () => {
		const first = await embedOne(env, "Can I return an unopened item?");
		const second = await embedOne(env, "Can I return an unopened item?");
		const other = await embedOne(env, "Does a chair have lumbar support?");

		expect(first).toEqual(second);
		expect(first).not.toEqual(other);
		expect(embeddingModel("test")).toBe(TEST_EMBEDDER_MODEL);
		expect(embeddingModel(undefined)).toBe(EMBEDDING_MODEL);
	});

	it("folds a few sales synonyms together in the test embedder", async () => {
		const po = await embedOne(env, "PO status");
		const purchaseOrder = await embedOne(env, "purchase order status");
		const refund = await embedOne(env, "refund rule");
		const returnRule = await embedOne(env, "return rule");

		expect(po).toEqual(purchaseOrder);
		expect(refund).toEqual(returnRule);
	});

	it("calls the real AI binding in batches and checks every vector", async () => {
		const { ai, calls } = fakeAi((model, texts) => ({
			data: texts.map(() => fixedVector(model.length)),
		}));
		const texts = Array.from(
			{ length: MAX_TEXTS_PER_EMBEDDING_REQUEST + 1 },
			(_, index) => `text ${index + 1}`,
		);

		const vectors = await embed({ AI: ai }, texts);

		expect(calls).toHaveLength(2);
		expect(calls[0]?.model).toBe(EMBEDDING_MODEL);
		expect(calls[0]?.texts).toHaveLength(MAX_TEXTS_PER_EMBEDDING_REQUEST);
		expect(calls[1]?.texts).toEqual([`text ${texts.length}`]);
		expect(vectors).toHaveLength(texts.length);
		expect(vectors[0]).toHaveLength(EMBEDDING_DIMENSIONS);
	});

	it("fails loudly when the model returns the wrong number of dimensions", async () => {
		const { ai } = fakeAi(() => ({ data: [[1, 2, 3]] }));

		await expect(embed({ AI: ai }, ["hello"])).rejects.toThrow(
			EmbeddingError,
		);
		await expect(embed({ AI: ai }, ["hello"])).rejects.toThrow(
			/expected 1024/i,
		);
	});

	it("fails loudly on non-finite values and a vector count mismatch", async () => {
		const badValue = fakeAi(() => ({
			data: [fixedVector().map((value, index) => (index === 0 ? NaN : value))],
		}));
		await expect(embed({ AI: badValue.ai }, ["hello"])).rejects.toThrow(
			EmbeddingError,
		);

		const wrongCount = fakeAi(() => ({ data: [fixedVector()] }));
		await expect(
			embed({ AI: wrongCount.ai }, ["one", "two"]),
		).rejects.toThrow(/returned 1 vector\(s\) for 2 text\(s\)/);
	});

	it("rejects empty text and a missing AI binding before calling anything", async () => {
		await expect(embed({ AI: undefined }, ["hello"])).rejects.toThrow(
			/EMBEDDER=test|AI binding is not configured/i,
		);
		await expect(
			embed({ EMBEDDER: "test" }, ["hello", "   "]),
		).rejects.toThrow(EmbeddingError);
	});
});
