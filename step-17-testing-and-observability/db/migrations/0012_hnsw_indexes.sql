-- 0012_hnsw_indexes.sql
--
-- HNSW VECTOR INDEXES FOR SEARCH BY MEANING.
--
-- Book lesson 19.14. pgvector's HNSW index finds near neighbours in
-- sub-linear time, at the cost of exactness (an approximate nearest-neighbour
-- search). It is a small table today (12 policy passages, 9 products), so
-- `EXPLAIN` shows the planner scanning or using the primary key instead: a
-- sequential scan is exact and fast at this size. The planner switches to an
-- HNSW index on its own once the table grows enough that the index costs less
-- than scanning every row (typically thousands of rows and up), so create it
-- now and let the planner choose.
--
-- `vector_cosine_ops` matches the `<=>` cosine-distance operator used by the
-- search queries. One index per vector column, because products and passages
-- are searched separately. Row-level security still applies to every row the
-- index returns; the index only changes how rows are found, not which company
-- may see them.

CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw_idx
  ON public.policy_passages
  USING hnsw (embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw_idx
  ON public.products
  USING hnsw (description_embedding vector_cosine_ops)
  WITH (m = 16, ef_construction = 64);

COMMENT ON INDEX public.policy_passages_embedding_hnsw_idx IS
  'Approximate nearest-neighbour index for policy passage embeddings (cosine distance).';
COMMENT ON INDEX public.products_description_embedding_hnsw_idx IS
  'Approximate nearest-neighbour index for product description embeddings (cosine distance).';
