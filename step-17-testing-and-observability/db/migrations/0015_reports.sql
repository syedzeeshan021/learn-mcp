-- 0015_reports.sql
--
-- YEAR-END SALES REPORTS, IN NEON UNDER THE SAME POLICIES.
--
-- A report is started by the start_sales_report tool later in this step and
-- built by the generate_sales_report Workflow. The row is keyed by
-- (org_id, report_id), where report_id is also the Workflow instance ID, so a
-- retried Workflow step can upsert the same row instead of creating a second
-- report.
--
-- created_by_user_id is the person who started the run: status and report
-- reads are limited to that user inside the company, while RLS keeps every
-- other company out. The report follows the company to its dedicated database
-- on the enterprise tier because it is business data.
--
-- 0006_rls.sql looped over the tables that existed when it ran, so this table
-- repeats the same enable, force and one-policy setup, plus the explicit grant
-- to the connector role (as 0008_company_settings.sql and 0014_order_imports.sql
-- do).

CREATE TABLE public.reports (
  org_id text NOT NULL,
  report_id uuid NOT NULL,
  created_by_user_id text NOT NULL,
  report_year integer NOT NULL
    CHECK (report_year BETWEEN 2000 AND 2100),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN (
      'queued',
      'running',
      'awaiting_approval',
      'published',
      'refused',
      'expired',
      'failed'
    )),
  -- The step the model can show while the Workflow is running, for example
  -- "reading orders (page 2)" or "awaiting approval".
  current_step text NOT NULL DEFAULT 'queued',
  pages_read integer NOT NULL DEFAULT 0 CHECK (pages_read >= 0),
  orders_read integer NOT NULL DEFAULT 0 CHECK (orders_read >= 0),
  -- Totals by month, product and customer, saved once the compute step runs.
  summary jsonb,
  refusal_reason text,
  failure_reason text,
  approved_by_user_id text,
  approved_at timestamptz,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, report_id)
);

COMMENT ON TABLE public.reports IS
  'One row per year-end sales report Workflow run: owner, progress, summary and outcome.';

CREATE INDEX reports_user_idx
  ON public.reports (org_id, created_by_user_id, created_at DESC);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.reports;

CREATE POLICY tenant_isolation ON public.reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.reports TO stockroom_app;
