import type { Client } from "pg";
import { vectorLiteral } from "../embeddings.ts";
import { similarityThreshold } from "./threshold.ts";

/**
 * Find products by hybrid search: word search beside meaning search.
 *
 * Word search (ts_rank_cd on a tsvector over name + description) catches
 * literal keyword matches such as "ergonomic" even when no description
 * contains that word. Meaning search (cosine on the bge-m3 embedding) catches
 * descriptive queries such as "something that supports my back" even when no
 * product name matches. Both run inside the tenant transaction and filter by
 * the verified company id, so a company can only ever see its own catalog
 * (book lesson 19.14).
 *
 * Results are merged by product: a product found by both searches gets the
 * higher of its two normalized scores, so word and meaning reinforce rather
 * than cancel each other. Word ranks are normalized to 0-1 by dividing by the
 * best word rank seen; cosine similarity is already on a 0-1 scale for
 * related items.
 *
 * A product without a description or an embedding can still be found by word
 * search. If neither search finds anything close enough, the tool abstains.
 */

export const MAX_PRODUCT_RESULTS = 5;

const MAX_HYBRID_CANDIDATES = 10;

const ABSTAIN_MESSAGE =
	"No product in the catalog matches that description. Tell the user plainly that the company's catalog does not appear to include a matching product; do not invent one.";

type ProductBase = {
	product_id: string;
	name: string;
	category: string;
	list_price: number;
	description: string;
};

type MeaningHitRow = ProductBase & {
	similarity: number;
};

type WordHitRow = ProductBase & {
	rank: number;
};

export type ProductHit = {
	product: string;
	category: string;
	listPrice: number;
	description: string;
	similarity: number;
};

export type ProductSearchResult = {
	abstained: boolean;
	products: ProductHit[];
	threshold: number;
	message: string;
};

export const FIND_PRODUCTS_WORD_SQL = `
  SELECT p.product_id,
         p.name,
         c.name AS category,
         p.list_price::float8 AS list_price,
         p.description,
         ts_rank_cd(p.description_tsv, websearch_to_tsquery('english', $2)) AS rank
    FROM products p
    JOIN categories c
      ON c.org_id = p.org_id
     AND c.category_id = p.category_id
   WHERE p.org_id = $1
     AND p.description_tsv @@ websearch_to_tsquery('english', $2)
   ORDER BY rank DESC, p.name
   LIMIT $3
`;

export const FIND_PRODUCTS_MEANING_SQL = `
  SELECT p.product_id,
         p.name,
         c.name AS category,
         p.list_price::float8 AS list_price,
         p.description,
         1 - (p.description_embedding <=> $2::vector) AS similarity
    FROM products p
    JOIN categories c
      ON c.org_id = p.org_id
     AND c.category_id = p.category_id
   WHERE p.org_id = $1
     AND p.description IS NOT NULL
     AND p.description_embedding IS NOT NULL
     AND p.description_embedding_model = $3
     AND 1 - (p.description_embedding <=> $2::vector) >= $4::float8
   ORDER BY p.description_embedding <=> $2::vector, p.name
   LIMIT $5
`;

export async function findProducts(
	client: Client,
	orgId: string,
	query: string,
	queryVector: readonly number[],
	model: string,
): Promise<ProductSearchResult> {
	const threshold = similarityThreshold(model);

	// Word and meaning searches are independent; run both in parallel.
	const [wordResult, meaningResult] = await Promise.all([
		client.query<WordHitRow>(FIND_PRODUCTS_WORD_SQL, [
			orgId,
			query,
			MAX_HYBRID_CANDIDATES,
		]),
		client.query<MeaningHitRow>(FIND_PRODUCTS_MEANING_SQL, [
			orgId,
			vectorLiteral(queryVector),
			model,
			threshold,
			MAX_HYBRID_CANDIDATES,
		]),
	]);

	const wordHits = wordResult.rows;
	const meaningHits = meaningResult.rows;

	if (wordHits.length === 0 && meaningHits.length === 0) {
		return {
			abstained: true,
			products: [],
			threshold,
			message: ABSTAIN_MESSAGE,
		};
	}

	// Normalize word ranks to 0-1 so they sit on the same scale as cosine
	// similarity. The best word match scores 1.0.
	const maxWordRank =
		wordHits.length > 0
			? Math.max(...wordHits.map((hit) => hit.rank))
			: 1;

	// Merge by product: keep the higher of word score and meaning score.
	const byProduct = new Map<string, ProductBase & { score: number }>();

	for (const hit of wordHits) {
		byProduct.set(hit.product_id, {
			...hit,
			score: hit.rank / maxWordRank,
		});
	}

	for (const hit of meaningHits) {
		const existing = byProduct.get(hit.product_id);
		if (existing) {
			existing.score = Math.max(existing.score, hit.similarity);
		} else {
			byProduct.set(hit.product_id, {
				...hit,
				score: hit.similarity,
			});
		}
	}

	const merged = Array.from(byProduct.values())
		.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
		.slice(0, MAX_PRODUCT_RESULTS);

	return {
		abstained: false,
		products: merged.map((hit) => ({
			product: hit.name,
			category: hit.category,
			listPrice: hit.list_price,
			description: hit.description,
			similarity: hit.score,
		})),
		threshold,
		message:
			"Answer from these catalog descriptions and cite the product name and the description you used. Do not claim features that are not in the returned descriptions; if none fits, say the catalog does not include it.",
	};
}

/** The sentence the model reads first, with product names and descriptions. */
export function productSearchText(result: ProductSearchResult): string {
	if (result.abstained) return result.message;
	const products = result.products
		.map(
			(product) =>
				`${product.product} (${product.category}, ${product.listPrice}): ${product.description} [similarity ${product.similarity.toFixed(3)}]`,
		)
		.join("\n");
	return `${result.message}\n${products}`;
}
