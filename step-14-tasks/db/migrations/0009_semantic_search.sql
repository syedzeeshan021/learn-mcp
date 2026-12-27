-- 0009_semantic_search.sql
--
-- SEARCH BY MEANING, INSIDE THE SAME DATABASE AND THE SAME POLICIES.
--
-- Book lessons 19.13 to 19.15. Clients ask about policies and product
-- descriptions in their own words, so search by meaning needs three things:
--
--   * pgvector, the Postgres extension that stores a vector and measures the
--     cosine distance between two vectors;
--   * policy_documents and policy_passages, one row per passage (one rule per
--     passage) with the company in every key and its embedding beside it;
--   * description and description_embedding on products, so a product can be
--     found by what it is for, not only by its name.
--
-- The column is vector(1024) because bge-m3 on Workers AI returns 1,024
-- numbers per text. Embeddings are produced later by the embedding layer, not
-- by SQL: this migration is schema and seed descriptions only.
--
-- pgvector is installed per database, not per project (Neon docs). This file
-- runs in every tenant database through `npm run migrate:all`, so each database
-- gets the extension, the tables and the policies.

CREATE EXTENSION IF NOT EXISTS vector;

-- One document per company. `file` is the document's stable identity inside
-- the company, so adding a new version replaces that document's passages
-- instead of creating a second copy. The company is part of the primary key,
-- so one company's document id can never stand for another company's row.
CREATE TABLE IF NOT EXISTS public.policy_documents (
  org_id text NOT NULL,
  document_id uuid NOT NULL DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(btrim(title)) > 0),
  file text NOT NULL CHECK (length(btrim(file)) > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id),
  UNIQUE (org_id, file)
);

COMMENT ON TABLE public.policy_documents IS
  'One policy document per company; a passage cites its title, file and line.';

-- One passage per rule. The key (org_id, document_id, line) is the citation a
-- person can check: document, line number. The composite foreign key carries
-- org_id as well, so a passage can only belong to a document of its own
-- company (book lesson 19.5: the company is in every relationship).
CREATE TABLE IF NOT EXISTS public.policy_passages (
  org_id text NOT NULL,
  document_id uuid NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL CHECK (length(btrim(content)) > 0),
  -- 1,024 numbers from bge-m3. The type itself refuses any other length.
  embedding vector(1024) NOT NULL,
  -- The model that made the vector. Two models' vectors are not comparable, so
  -- a search reads only rows made by the model it is using (book lesson 19.16).
  embedding_model text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id, line),
  CONSTRAINT policy_passages_document_fk
    FOREIGN KEY (org_id, document_id)
    REFERENCES public.policy_documents (org_id, document_id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.policy_passages IS
  'One passage per rule (one rule per row), with its embedding for search by meaning.';

-- 0006_rls.sql only looped over the tables that existed when it ran, so these
-- two new tables get the same three statements written out, exactly as
-- 0008_company_settings.sql did: enable, force, and one policy for every
-- command. With no company set, current_setting(..., true) is NULL, so a
-- query sees no rows and a write is refused (fail closed).
ALTER TABLE public.policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.policy_documents;
CREATE POLICY tenant_isolation ON public.policy_documents
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.policy_passages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON public.policy_passages;
CREATE POLICY tenant_isolation ON public.policy_passages
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- 0005_app_role.sql granted the connector access to tables that existed then
-- and set default privileges for tables created later by the migration role.
-- Write the grants out so this file shows the access it gives the Worker.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_documents TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.policy_passages TO stockroom_app;

-- TRUNCATE ignores row-level security, so keep it away from the new tables
-- just as 0007_hardening.sql did for the earlier ones.
REVOKE TRUNCATE ON public.policy_documents, public.policy_passages
  FROM stockroom_app, neondb_owner, neon_superuser, PUBLIC;

-- Product descriptions, so products can be found by what they are for.
-- Nullable on purpose: existing and newly created products may have no
-- description yet; the embedding script embeds those that have one.
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS description_embedding vector(1024);
ALTER TABLE public.products ADD COLUMN IF NOT EXISTS description_embedding_model text;

-- One plain sentence per sample product. The products table already has
-- FORCE ROW LEVEL SECURITY (0006), which applies to its owner too, so the
-- transaction must name the company whose rows it updates. The demo company
-- owns the seeded catalog; `npm run seed` copies these rows, including their
-- descriptions, into a learner's own company.
SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000001', true);

UPDATE public.products AS p
SET description = CASE p.name
  WHEN 'Ergonomic Chair' THEN
    'An adjustable office chair with lumbar support, built for long hours at a desk.'
  WHEN 'Standing Desk' THEN
    'A height-adjustable desk that lets you switch between sitting and standing.'
  WHEN 'Desk Lamp' THEN
    'A compact desk lamp that lights a work surface without taking up much room.'
  WHEN 'Wireless Keyboard' THEN
    'A cable-free keyboard that connects to a computer without wires.'
  WHEN 'Noise-Cancelling Headphones' THEN
    'Over-ear headphones that quiet surrounding noise while you listen.'
  WHEN 'Filing Cabinet' THEN
    'A steel cabinet with drawers for storing paper files and office records.'
  WHEN 'Notebook Set' THEN
    'A set of lined notebooks for meeting notes and everyday writing.'
  WHEN 'Whiteboard' THEN
    'A wall-mountable whiteboard for writing notes and planning together.'
  ELSE p.description
END
WHERE p.org_id = '00000000-0000-0000-0000-000000000001'
  AND p.description IS NULL
  AND p.name IN (
    'Ergonomic Chair',
    'Standing Desk',
    'Desk Lamp',
    'Wireless Keyboard',
    'Noise-Cancelling Headphones',
    'Filing Cabinet',
    'Notebook Set',
    'Whiteboard'
  );
