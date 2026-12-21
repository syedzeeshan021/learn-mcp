-- 0013_company_playbook.sql
--
-- PER-COMPANY PLAYBOOK SETTINGS, IN NEON, UNDER THE SAME POLICIES.
--
-- The company-playbook skill is generated for the signed-in company from
-- three plain-text settings: sales targets, product terms and sign-off steps.
-- They are business data, so they live with the company's rows and follow it
-- to its own database on the dedicated tier. The columns are plain text, never
-- parsed as instructions, and bounded tightly in both SQL and the tool schema.
--
-- 0006_rls.sql looped over the tables that existed when it ran, so this table
-- needs the same enable, force and tenant policy written out here.

CREATE TABLE IF NOT EXISTS public.company_playbook (
  org_id text PRIMARY KEY,
  sales_targets text NOT NULL DEFAULT ''
    CHECK (char_length(sales_targets) <= 500),
  product_terms text NOT NULL DEFAULT ''
    CHECK (char_length(product_terms) <= 500),
  signoff_steps text NOT NULL DEFAULT ''
    CHECK (char_length(signoff_steps) <= 500),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.company_playbook IS
  'One row per company: plain-text sales targets, product terms and sign-off steps for the company-playbook skill.';

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.company_playbook;

CREATE POLICY tenant_isolation ON public.company_playbook
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.company_playbook TO stockroom_app;
