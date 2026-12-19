# Step 08 Notes — Search by Meaning with pgvector

**Live `/mcp` URL:** https://learn-mcp-step-08.syedzeeshan021.workers.dev/mcp

## What I built

Step 8 extends the step 7 multi-tenant sales MCP server with tenant-scoped search by meaning using pgvector in Neon. Policy documents are split into one passage per numbered rule, embedded with `@cf/baai/bge-m3` on Workers AI (1,024 dimensions), and searched inside the same tenant transaction and forced row-level security as the rest of the business data. Every policy answer cites the document and line, or the tool abstains below a similarity threshold. Product descriptions can also be searched by meaning (combined with word search). A fixed retrieval question set measures the search and runs in the test suite with a deterministic test embedder.

## Resources created for this step

- Worker: `learn-mcp-step-08` — https://learn-mcp-step-08.syedzeeshan021.workers.dev
- D1 auth database: `learn-mcp-step-08-auth` (`db54ee38-8723-4f6b-aafd-c6d82669d8d4`)
- KV namespace: `learn-mcp-step-08-cache` (`6547d62af6ac4b0b92e9e9ce1bcaba76`)
- Neon project with a shared database and an enterprise database, each with a development and production branch
- Hyperdrive configs (query caching off, origin role `stockroom_app`):
  - `learn-mcp-step-08` (shared) — `5ebb00443ea94994a0d24f073592cb81`
  - `learn-mcp-step-08-enterprise` (enterprise) — `a00450bac86740d8a8906115975cefab`
- Own `.dev.vars` (git-ignored) and `.dev.vars.example`; no secrets or connection strings are committed.

## Database migrations

All four databases (shared dev/prod, enterprise dev/prod) are migrated with `npm run migrate:all` and `npm run migrate:all -- --production`:

- `0009_semantic_search.sql` — enables the `vector` extension; creates `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line`, `content`, `embedding vector(1024)`, `embedding_model`) with the company in every key and composite foreign key; forces RLS with `USING` and `WITH CHECK` policies like step 6; grants to `stockroom_app`; revokes `TRUNCATE`; adds `description`, `description_embedding vector(1024)` and `description_embedding_model` to `products`; writes one plain sentence per sample product.
- `0010_product_descriptions.sql` — backfills the missing `Monitor Stand` description.
- `0011_product_search_vector.sql` — adds generated stored `description_tsv` (`to_tsvector('english', name + description)`) and a GIN index for word search beside meaning search.
- `0012_hnsw_indexes.sql` — adds HNSW indexes (`vector_cosine_ops`, `m = 16`, `ef_construction = 64`) on `policy_passages.embedding` and `products.description_embedding`.

## Embeddings, test embedder and policies

- `src/embeddings.ts`: `embed()` / `embedOne()` call `@cf/baai/bge-m3` through the Worker's `AI` binding and fail loudly unless every vector has exactly 1,024 finite numbers (`vectorLiteral()` checks the same before writing `vector(1024)`).
- Deterministic test embedder selected by `EMBEDDER=test` (model name `test-embedder-v1`). `vitest.config.ts` sets `EMBEDDER=test` and `remoteBindings: false`, so unit tests and CI need no network, token or Cloudflare login.
- `policies/northwind-traders.md` and `policies/globex-retail.md`: 12 numbered rules each covering discounts, returns and credit terms. Northwind allows up to 15% first-order discount (sales manager approval above 10%); Globex allows up to 8% (regional manager approval above 5%).
- `npm run embed` splits each policy into one passage per rule, embeds passages and product descriptions with the selected model, and replaces a document's previous version plus its passages in one transaction. Northwind goes to the shared database and Globex to the enterprise database. `--production` targets the production branches.
- The script runs in Node and calls Workers AI over REST using `CLOUDFLARE_ACCOUNT_ID` and `WORKERS_AI_API_TOKEN` from git-ignored `.dev.vars`. The token is deliberately not named `CLOUDFLARE_API_TOKEN`, because `cf` reads that name for deploys. `EMBEDDER=test npm run embed` works offline.
- Question and passages must use the same model: each model learns its own vector space, so vectors from two models cannot be compared even when both are 1,024 numbers long. Every stored row keeps `embedding_model` beside its vector and searches read only rows made by the current model.

## Tools added

- **`search_sales_policy`** (read-only): embeds the question, searches the three nearest policy passages for the signed-in company only inside the tenant transaction (`withTenant` → `runAsTenant` sets `app.tenant_id` per transaction; the company comes from the verified token, never tool input; the SQL also filters by `org_id` explicitly). Returns document, file, line, content and similarity. Below the threshold (or when nothing is close enough) it returns `abstained: true`, no passages, and a message telling the model to say the company's policies do not cover the question.
- **`find_products`** (read-only): searches product descriptions by meaning for the signed-in company (top 5). Hybrid search now runs word search (`ts_rank_cd` over `description_tsv` with `websearch_to_tsquery`) beside meaning search (cosine on `description_embedding`) in parallel, merges by product and keeps the higher normalized score. It abstains when nothing matches.
- **`add_policy_document`** (admin-only): splits a document into one passage per numbered rule, embeds the passages through the Worker's `AI` binding, and replaces the previous version of that document (by file name) for the company in one transaction. Annotations: `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true`, `openWorldHint: false`. Clear 403 error for members; clear errors for oversized documents (> 50,000 characters), too many rules (> 200), duplicate rule numbers or documents with no numbered rules — nothing is written on failure.

## Retrieval evaluation and threshold

- `evals/retrieval.json`: twelve questions, six per company — five answerable with expected document and line, one off-topic expecting `"abstain"`. Minimums: `foundInTopThree: 10`, `correctAbstentions: 2`.
- `npm run eval:retrieval` reports found-in-the-top-three and correct abstentions, fails with a non-zero exit code below either minimum, and supports `--sweep` and `--threshold=<n>`.
- `test/retrieval.test.ts` runs the same question set with the deterministic test embedder inside `npm test` as the CI gate; it fails if either number drops.
- Real-model run (`@cf/baai/bge-m3`):
  - **Found in top three: 10/10**
  - **Correct abstentions: 2/2**
  - Sweep: thresholds from 0.35 to 0.70 all passed. Highest off-topic nearest passage: 0.339 (chocolate cake question); lowest expected answer passage: 0.776.
  - **Threshold chosen: `REAL_SIMILARITY_THRESHOLD = 0.55`** (measured gap midpoint, margin both ways). Test embedder threshold stays `0.3`. Stored in `src/retrieval/threshold.ts`.
- Hybrid search trial for three product-code questions:
  - "ergonomic": word search found Ergonomic Chair (rank 0.100); meaning search returned all zeros — word won.
  - "back support while sitting": word search found nothing; meaning search found Standing Desk and Ergonomic Chair — meaning won.
  - "monitor at viewing height": both found Monitor Stand; meaning similarity 0.612 vs word rank 0.025 — meaning stronger.
  - Because the trial showed hybrid helps, hybrid search was added (migration `0011` + `src/retrieval/product-search.ts`).

## Indexes, EXPLAIN and cost

- Before HNSW (12 policy passages, 9 products): `EXPLAIN (ANALYZE, BUFFERS)` showed `Bitmap Heap Scan on policy_passages` using the primary-key index on `org_id` (from RLS) with the vector distance as a filter, and `Seq Scan on products` for product search — no vector index was used.
- After HNSW: at 12/9 rows the planner still chooses a sequential scan (~0.15 ms) because scanning a tiny table is fast and exact. A throwaway temp table with 2,000 synthetic vectors and an HNSW index chose `Index Scan using synthetic_passages_hnsw_idx` with `Order By: (embedding <=> ...)` in 0.327 ms.
- HNSW matters once a table grows to thousands of rows; the planner switches automatically when the index costs less than scanning every row. It is approximate, so forcing it on tiny tables is not worth it.
- Cost per 1,000 policy passages:
  - **Storage:** a `vector(1024)` is 1024 × 4 bytes = 4,096 bytes (~4.1 kB with header). 1,000 vectors ≈ 4.1 MB; row text and metadata ≈ 0.3–0.4 MB; HNSW index ≈ 4.4–4.7 MB. Total ≈ **8.7–9.2 MB per 1,000 passages** (table + index).
  - **Workers AI:** `@cf/baai/bge-m3` is $0.012 per 1M input tokens (1,075 neurons per 1M tokens; $0.011 per 1,000 neurons). At ~30 tokens per rule: 1,000 passages = 0.03M tokens ≈ **$0.00036** (~32 neurons). If rules average 100 tokens each: ~$0.0012. The free 10,000 neurons/day allows ~9.3M tokens/day ≈ ~310,000 passages/day, so 1,000 passages costs $0 within the daily free allowance.

## Deployment and two-company test setup

- Deployed with `cf deploy` as `learn-mcp-step-08`; production migrations `0011` and `0012` applied to both production databases, and production embeddings loaded with `@cf/baai/bge-m3`.
- Two test companies are set up in the deployed D1 auth database:

| Company | Tier / database | Name | Email | Password |
| --- | --- | --- | --- | --- |
| Northwind Traders | shared (`HYPERDRIVE`) | Northwind Demo | `northwind.demo@example.com` | `Northwind-Demo-2026!` |
| Globex Retail | enterprise (`HYPERDRIVE_ENTERPRISE`) | Globex Demo | `globex.demo@example.com` | `Globex-Demo-2026!` |

- Globex Retail has a `tenants` row with `tier = 'enterprise'` and `database_binding = 'HYPERDRIVE_ENTERPRISE'`; Northwind Traders uses the default shared tier.
- Each company has its own seeded catalog (9 products, sales rows) and 12 policy passages plus 9 product description embeddings in its own production database (Northwind in shared, Globex in enterprise). Both sign-ins were verified with HTTP 200.

### Connecting and prompts to try

MCP URL: `https://learn-mcp-step-08.syedzeeshan021.workers.dev/mcp`

- **Claude:** Settings → Connectors → Add custom connector → paste URL → sign in with the company's email/password → Allow.
- **ChatGPT:** Settings → Connectors (or Plugins/Developer mode) → Add custom MCP server → paste URL → sign in with the company's email/password → Allow.

**1. Policy question in the user's own words**
> "A customer wants to send back an opened item that turned out to be faulty. Can they return it, and what restocking fee applies?"
- Northwind user: cites **Northwind Traders Sales Policy line 11** (opened products returnable within 14 days when faulty; otherwise 15% restocking fee).
- Globex user: cites **Globex Retail Sales Policy line 11** (opened products only when faulty; 20% restocking fee).

**2. Question the policies don't answer — must abstain**
- Northwind user: "What is the capital of France?"
- Globex user: "How do I bake a chocolate cake?"
- Both should return `abstained: true` and the model should say the company's sales policies do not cover it (eval nearest similarities 0.267 and 0.339, below 0.55).

**3. Product search by meaning**
> "Do we sell anything that helps someone sit comfortably at a desk for long hours?"
- Should find **Ergonomic Chair** via its description ("An adjustable office chair with lumbar support, built for long hours at a desk").
- Alternative: "Do you have something to hold a computer monitor at a comfortable viewing height?" → **Monitor Stand**.

**4. Same question asked by each company, each getting its own rule**
> "What's the maximum discount a standard customer can receive on a first order?"
- Northwind user: cites **Northwind Traders Sales Policy line 4** — up to **15%**.
- Globex user: cites **Globex Retail Sales Policy line 4** — up to **8%**.
- Follow-up "Whose written approval is needed for a bigger discount?": Northwind → sales manager above 10% (line 5); Globex → regional manager above 5% (line 5).

## Testing and verification

- `npm run typecheck` passes (TypeScript strict, `cf workers types && tsc`).
- `npm test` passes: **20 test files, 191 tests**, including the retrieval eval with the test embedder and the cross-tenant suite showing one company's policy and product searches never return the other company's passage/product.
- Cross-tenant isolation: `test/tenancy/isolation.test.ts` adds a policy document and product description per company, searches from both sides, and asserts neither result contains the other company's data; forced RLS still filters rows when a query's `WHERE` is removed.
- Build/deploy produces a Worker with the AI binding, both Hyperdrive bindings, D1, KV and `BETTER_AUTH_SECRET` secret.

## Project defence

Project defence video link: _(add link here after recording — up to five minutes: it works, one tool end to end, one tenant-isolation decision, one change you made)_

## How to run

```bash
npm install
npm run dev                 # local Worker with cf dev
npm test                    # 20 files, 191 tests (test embedder, no network)
npm run typecheck           # cf workers types && tsc
npm run migrate:all         # apply migrations to the dev pair
npm run migrate:all -- --production
npm run embed               # real bge-m3 via Workers AI REST (dev pair)
npm run embed -- --production
npm run eval:retrieval      # real model: found in top three, correct abstentions
npm run eval:retrieval -- --sweep
npm run deploy              # cf deploy
```

Secrets live only in the git-ignored `.dev.vars` (never committed); `.dev.vars.example` documents the variable names.

## Reflection

### What I learned
- Embeddings turn text into vectors so similar meanings land close together, and the same model must embed both the question and the stored passages because different models have separate vector spaces.
- pgvector keeps vectors inside the same Neon database and row-level security as the business data, so search by meaning adds no new tenancy surface; the company is in every key and comes only from the verified token.
- Retrieval quality is measured with a fixed question set: citations by document and line, abstention below a measured threshold, and a CI test that fails if either metric drops.

### What was hard and how I got past it
- Tuning the similarity threshold was hard because it is only meaningful for one embedding space; I ran a threshold sweep with the real `@cf/baai/bge-m3` model and picked 0.55 from the measured gap between the highest off-topic score (0.339) and the lowest expected hit (0.776).
- Deciding whether hybrid search was worth adding was hard without evidence; I ran word search and meaning search side by side for three product-code questions, saw that word search caught literal codes while meaning search caught paraphrases, and added hybrid only where the trial showed a benefit.
- Making the local Node scripts (`embed`, `eval:retrieval`) call Workers AI like the Worker does was hard because the Worker uses an `AI` binding while scripts run outside it; I added a REST adapter using a separate `WORKERS_AI_API_TOKEN`, kept it in git-ignored `.dev.vars`, and added `.ts` import extensions so Node ESM could run the shared modules directly.

### What I will learn next on my own
- How to package reusable procedures as skills over MCP and how per-company skills can be served safely without leaking across tenants.
- How to use Durable Objects for small strongly consistent per-user state such as drafts and rate limits, keyed with tenant helpers.
- How to move long-running work to Cloudflare Queues and Workflows, carrying the tenant envelope and re-checking membership before consequential actions.
