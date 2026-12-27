-- 0014_order_imports.sql
--
-- BACKGROUND ORDER IMPORTS, IN NEON UNDER THE SAME POLICIES.
--
-- An import is started by the bulk_import_orders tool and processed later by
-- the Worker's queue consumer. Both tables are business data: they carry
-- org_id and follow a company to its dedicated database, so the same tool and
-- consumer work on the shared and enterprise tiers without knowing the tier.
--
-- imports records the import as a whole: who started it, how many data rows it
-- has, and whether it was refused or failed before finishing. Per-row results
-- live in import_rows, keyed by (org_id, import_id, row_number), which is also
-- the consumer's idempotency record: a retried queue message writes the same
-- order id and row receipt, so it cannot create a duplicate order.
--
-- 0006_rls.sql looped over the tables that existed when it ran, so these new
-- tables repeat the same enable, force and one-policy setup, plus the explicit
-- grant to the connector role (as 0008_company_settings.sql does).

CREATE TABLE public.imports (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  -- The user whose token started the import. get_import_status shows a user
  -- only their own imports, even inside one company.
  created_by_user_id text NOT NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'refused', 'failed')),
  -- Why the import was refused (authority lost) or failed (for example the
  -- queue send failed). Both are terminal and reported by get_import_status.
  refusal_reason text,
  failure_reason text,
  total_rows integer NOT NULL CHECK (total_rows > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

COMMENT ON TABLE public.imports IS
  'One row per background order import: owner, status, row count and terminal reason.';

CREATE INDEX imports_user_idx
  ON public.imports (org_id, created_by_user_id, created_at DESC);

CREATE TABLE public.import_rows (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  -- 1-based data row number after the CSV header. Together with import_id it
  -- identifies one row across retries and duplicate deliveries.
  row_number integer NOT NULL CHECK (row_number > 0),
  status text NOT NULL CHECK (status IN ('done', 'failed')),
  -- Set when status is done: the deterministic order id written to orders.
  order_id text,
  -- Set when status is failed: a short reason the user can act on.
  reason text,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  CONSTRAINT import_rows_import_fk
    FOREIGN KEY (org_id, import_id)
    REFERENCES public.imports (org_id, import_id)
    ON DELETE CASCADE
);

COMMENT ON TABLE public.import_rows IS
  'Per-row outcome and idempotency record for each background order import.';

CREATE INDEX import_rows_status_idx
  ON public.import_rows (org_id, import_id, status);

ALTER TABLE public.imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.imports;

CREATE POLICY tenant_isolation ON public.imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE public.import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.import_rows FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.import_rows;

CREATE POLICY tenant_isolation ON public.import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.imports TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_rows TO stockroom_app;
