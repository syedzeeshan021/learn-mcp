-- 0006_rls.sql
--
-- ROW-LEVEL SECURITY: the database itself keeps companies apart.
--
-- Book lessons 19.8 (a query that forgets its company filter) and 19.9 (the
-- company is set for one transaction only).
--
-- Every business table gets:
--   * ENABLE ROW LEVEL SECURITY: policies apply to normal roles;
--   * FORCE ROW LEVEL SECURITY: they apply to the table's owner too, so no
--     script or migration can skip them by accident;
--   * one policy for ALL roles and ALL commands (no TO clause):
--       USING      (org_id = current_setting('app.tenant_id', true))
--       WITH CHECK (org_id = current_setting('app.tenant_id', true))
--
-- current_setting(..., true) returns NULL when the setting is missing, and
-- `org_id = NULL` is never true: with no company set, a query sees no rows
-- and a write is refused (fail closed).
--
-- Set it only with set_config('app.tenant_id', $1, true) inside the
-- transaction that runs the queries (forTenant in src/db.ts), never with SET:
-- under a connection pool a session-level SET can outlive the request.

DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT schemaname, tablename
      FROM pg_tables
     WHERE schemaname IN ('public', 'staging')
       -- The migration bookkeeping table is not a business table.
       AND tablename <> 'schema_migrations'
  LOOP
    EXECUTE format(
      'ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY',
      t.schemaname, t.tablename
    );
    EXECUTE format(
      'ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY',
      t.schemaname, t.tablename
    );
    EXECUTE format(
      'DROP POLICY IF EXISTS tenant_isolation ON %I.%I',
      t.schemaname, t.tablename
    );
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I.%I
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))',
      t.schemaname, t.tablename
    );
  END LOOP;
END
$$;
