-- 0008_company_settings.sql
--
-- PER-COMPANY SETTINGS, IN NEON, UNDER THE SAME POLICIES.
--
-- Settings are business data, not auth data: a company's currency, its fiscal
-- year and its low-sales threshold belong with its rows, and they follow it to
-- a dedicated database when the company moves to the enterprise tier. The
-- control plane already holds the company itself (D1 `organization`) and its
-- tier (D1 `tenants`), so this table holds only the values.
--
-- One row per company. A company with no row is not broken: the tools return
-- the defaults in src/company-settings.ts, and the first change inserts the
-- row. The primary key is also the tenant key, which keeps the RLS policy
-- simple and makes a second row for the same company impossible.
--
-- 0006_rls.sql looped over the tables that existed when it ran, so this table
-- needs the same three statements written out: enable, force, and one policy
-- for every command. The company is set with
-- set_config('app.tenant_id', $1, true) inside the transaction, as before.

CREATE TABLE IF NOT EXISTS public.company_settings (
  org_id text PRIMARY KEY,
  -- ISO 4217, three capitals. Keep the check tight: a currency code is read
  -- by every report, so a typo here would be copied everywhere.
  currency text NOT NULL DEFAULT 'USD'
    CHECK (currency ~ '^[A-Z]{3}$'),
  -- The month the fiscal year starts in: 1 = January, 12 = December.
  fiscal_year_start_month smallint NOT NULL DEFAULT 1
    CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  -- The low-sales alert threshold, in the company's currency. 0 turns the
  -- alert off. numeric, not float, because money is not a float.
  sales_threshold numeric(12, 2) NOT NULL DEFAULT 10000
    CHECK (sales_threshold >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.company_settings IS
  'One row per company: currency, fiscal year start month and low-sales alert threshold.';

ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_settings;

CREATE POLICY tenant_isolation ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- 0005_app_role.sql granted the connector access to tables that existed then
-- and set default privileges for tables created later by the migration role.
-- The explicit grant makes this table's access visible in its own file, and
-- costs nothing if default privileges already covered it.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_settings TO stockroom_app;
