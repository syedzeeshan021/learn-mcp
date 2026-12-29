-- 0017_events.sql
--
-- TRANSACTIONAL OUTBOX FOR MCP EVENTS.
--
-- Every business event is written in the same transaction as the change that
-- caused it. A rolled-back order therefore leaves no event row, and a queue
-- send that fails after the commit cannot lose the event: the row stays in
-- the outbox with queued_at IS NULL until the publisher (or the scheduled
-- sweeper) sends it again.
--
-- The step 7 tenant envelope is carried on each row as org_id, user_id and
-- request_id, and org_id is the row-level security key like every other
-- business table. A queue message carries the same envelope and the consumer
-- re-checks the subscriber's membership before delivering.
--
-- event_id and dedupe_key are unique per company. order.created uses the
-- order ID as its dedupe key; sales.threshold_reached uses month:threshold,
-- so crossing a threshold twice in a month cannot emit the event twice.

CREATE TABLE IF NOT EXISTS public.event_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  org_id text NOT NULL,
  event_type text NOT NULL
    CHECK (event_type IN ('order.created', 'sales.threshold_reached')),
  event_id text NOT NULL,
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
  user_id text NOT NULL,
  request_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  queued_at timestamptz,
  dispatched_at timestamptz,
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, event_type, dedupe_key)
);

CREATE INDEX IF NOT EXISTS event_outbox_org_seq_idx
  ON public.event_outbox (org_id, seq);

COMMENT ON TABLE public.event_outbox IS
  'Transactional outbox of MCP Events occurrences, scoped by org_id.';

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation ON public.event_outbox;

CREATE POLICY tenant_isolation ON public.event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_outbox TO stockroom_app;
