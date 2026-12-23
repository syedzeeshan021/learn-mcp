-- 0011_product_search_vector.sql
--
-- HYBRID SEARCH: word search beside meaning search for product catalog.
--
-- A tsvector column lets PostgreSQL rank products by full-text search on name
-- and description, while the embedding column handles meaning search. The two
-- results are combined in the application layer (product-search.ts): a query
-- like "ergonomic" matches by word even when no description contains it, and
-- "something that supports my back" matches by meaning even when no name does.
--
-- Book lessons 19.14 (search by words beside search by meaning) and 19.16
-- (measure before changing). The eval question set is the measure: if hybrid
-- does not improve found-in-top-three, revert this migration's effect on the
-- tool and keep meaning-only search.

-- Force row-level security applies to the owner too, so name the company whose
-- rows we backfill (step 6 pattern).
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000001', true);

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS description_tsv tsvector
    GENERATED ALWAYS AS (
      to_tsvector('english', coalesce(name, '') || ' ' || coalesce(description, ''))
    ) STORED;

CREATE INDEX IF NOT EXISTS products_description_tsv_idx
  ON public.products USING GIN (description_tsv);

-- Backfill is automatic for stored generated columns; existing rows already
-- have their tsvector computed. New rows get it on insert/update.

GRANT SELECT ON public.products TO stockroom_app;

COMMENT ON COLUMN public.products.description_tsv IS
  'Full-text search vector over product name and description, for hybrid search.';
