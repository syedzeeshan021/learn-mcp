import { TEST_EMBEDDER, type EmbeddingAi, type EmbeddingEnv } from "../src/embeddings.ts";

/**
 * A Workers AI REST adapter shaped like the Worker's AI binding.
 *
 * `npm run embed` and `npm run eval:retrieval` run in Node, outside the Worker,
 * so they call the same model (`@cf/baai/bge-m3`) over Workers AI's REST API
 * with WORKERS_AI_API_TOKEN from .dev.vars. The token stays in memory and is
 * never printed; errors report only the HTTP status, never the response body.
 */
export function workersAiFromRest(): EmbeddingAi {
	const accountId = process.env.CLOUDFLARE_ACCOUNT_ID?.trim();
	const token = process.env.WORKERS_AI_API_TOKEN?.trim();

	if (!accountId || !token) {
		throw new Error(
			"Set CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars to call Workers AI over its REST API (see .dev.vars.example), or run with EMBEDDER=test for the offline test embedder.",
		);
	}

	const adapter = {
		async run(
			model: string,
			input: { text: string[] },
		): Promise<unknown> {
			const response = await fetch(
				`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/${model}`,
				{
					method: "POST",
					headers: {
						Authorization: `Bearer ${token}`,
						"Content-Type": "application/json",
					},
					body: JSON.stringify(input),
				},
			);

			if (!response.ok) {
				throw new Error(
					`Workers AI request failed with HTTP ${response.status}. Check CLOUDFLARE_ACCOUNT_ID and that WORKERS_AI_API_TOKEN has Workers AI Read permission.`,
				);
			}

			const payload = (await response.json()) as {
				success?: boolean;
				result?: unknown;
			};

			if (payload.success === false) {
				throw new Error("Workers AI refused the embedding request.");
			}

			return payload.result;
		},
	};

	// The binding's run() is generic over every model; the adapter is called
	// only with EMBEDDING_MODEL and { text }, which is the shape above.
	return adapter as unknown as EmbeddingAi;
}

/** Select the deterministic test embedder or the real Workers AI model. */
export function embeddingEnvFromProcess(): EmbeddingEnv {
	const embedder = process.env.EMBEDDER?.trim();
	if (embedder === TEST_EMBEDDER) return { EMBEDDER: embedder };
	return { EMBEDDER: embedder, AI: workersAiFromRest() };
}
