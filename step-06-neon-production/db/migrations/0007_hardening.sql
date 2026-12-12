-- 0007_hardening.sql
--
-- The gaps row-level security does not cover (book lesson 19.10).
--
-- RLS filters rows in queries. It does not stop TRUNCATE, it does not look
-- inside SECURITY DEFINER functions (which run with their creator's rights),
-- and a view can read its base tables with the view owner's rights unless it
-- is security_invoker.

-- 1. TRUNCATE ignores row-level security, so remove the right itself.
--    The owner inherits grants from neon_superuser, so revoking only from
--    neondb_owner would leave a path through the membership.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging
  FROM stockroom_app, neondb_owner, neon_superuser, PUBLIC;

-- 2. SECURITY DEFINER functions run as their creator and skip the caller's
--    policies: the connector must not be able to execute any.
DO $$
DECLARE
  f record;
BEGIN
  FOR f IN
    SELECT n.nspname,
           p.proname,
           pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.prosecdef
       AND n.nspname IN ('public', 'staging')
  LOOP
    EXECUTE format(
      'REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM stockroom_app, PUBLIC',
      f.nspname, f.proname, f.args
    );
  END LOOP;
END
$$;

-- Future functions start with no EXECUTE for anyone; grant it deliberately.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- 3. Views: readable by the connector only when security_invoker is set, so
--    the view runs with the caller's rights and the caller's policies.
DO $$
DECLARE
  v record;
BEGIN
  FOR v IN
    SELECT schemaname, viewname, c.reloptions
      FROM pg_views
      JOIN pg_class c ON c.relname = viewname
      JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = schemaname
     WHERE schemaname IN ('public', 'staging')
  LOOP
    IF v.reloptions IS NULL
       OR NOT ('security_invoker=true' = ANY (v.reloptions)) THEN
      EXECUTE format(
        'REVOKE ALL ON %I.%I FROM stockroom_app',
        v.schemaname, v.viewname
      );
    END IF;
  END LOOP;
END
$$;

-- 4. Materialized views: no policies apply to them, so the connector never
--    reads one.
DO $$
DECLARE
  m record;
BEGIN
  FOR m IN
    SELECT schemaname, matviewname
      FROM pg_matviews
     WHERE schemaname IN ('public', 'staging')
  LOOP
    EXECUTE format(
      'REVOKE ALL ON %I.%I FROM stockroom_app',
      m.schemaname, m.matviewname
    );
  END LOOP;
END
$$;
