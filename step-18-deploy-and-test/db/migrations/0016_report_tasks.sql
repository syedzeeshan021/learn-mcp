-- 0016_report_tasks.sql
--
-- TASK PROGRESS, CANCELLATION AND CONFIRMATION FOR YEAR-END REPORTS.
--
-- A report now covers a chosen number of months starting in January of
-- report_year (12 by default). More than 12 months pauses the task in
-- awaiting_confirmation until the user answers the elicitation through
-- tasks/update; cancellation records a clear reason and terminates the run.
--
-- The status constraint is replaced to add awaiting_confirmation and
-- cancelled. Existing rows default to 12 months. RLS and grants are unchanged.

ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS reports_status_check;

ALTER TABLE public.reports ADD CONSTRAINT reports_status_check
  CHECK (status IN (
    'queued',
    'running',
    'awaiting_confirmation',
    'awaiting_approval',
    'published',
    'refused',
    'expired',
    'failed',
    'cancelled'
  ));

ALTER TABLE public.reports
  ADD COLUMN report_months integer NOT NULL DEFAULT 12
    CHECK (report_months BETWEEN 1 AND 36);

ALTER TABLE public.reports
  ADD COLUMN cancel_reason text;

COMMENT ON COLUMN public.reports.report_months IS
  'Consecutive months covered starting in January of report_year.';
COMMENT ON COLUMN public.reports.cancel_reason IS
  'Why the user, an admin, or the Workflow cancelled the report run.';
