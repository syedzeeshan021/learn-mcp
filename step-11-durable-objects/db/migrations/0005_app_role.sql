-- 0005_app_role.sql
--
-- TWO ROLES FOR THE SERVER
--
--   * The owner role (neondb_owner) runs migrations and owns the schema.
--   * The connector role (stockroom_app) is what the Worker uses through
--     Hyperdrive: it can read and write business rows, but it cannot change
--     the schema, and it has NOBYPASSRLS so row-level security applies to it.
--
-- Create the connector role here, in SQL, never in the Neon console or API:
-- a role made in the console or API joins neon_superuser, which carries
-- BYPASSRLS, and a role with BYPASSRLS skips every policy. The test in
-- test/app-role.test.ts reads rolbypassrls and fails if it is ever true.
--
-- The role has no password here on purpose: a password in a committed file
-- would live in the repository forever. db/set-app-role-password.ts sets it
-- from the git-ignored .dev.vars.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    -- Set every attribute here: a role with CREATEROLE cannot change
    -- BYPASSRLS, REPLICATION or SUPERUSER afterwards, only a superuser can.
    CREATE ROLE stockroom_app
      NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  ELSE
    -- Fail closed: an existing role with any of these would weaken every
    -- policy below it, so stop instead of carrying on.
    IF EXISTS (
      SELECT 1 FROM pg_roles
       WHERE rolname = 'stockroom_app'
         AND (rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb)
    ) THEN
      RAISE EXCEPTION
        'stockroom_app already exists with BYPASSRLS, SUPERUSER, CREATEROLE or CREATEDB; fix it by hand';
    END IF;
  END IF;
END
$$;

-- Connect to whichever database this migration runs in (neondb).
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stockroom_app', current_database());
END
$$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO stockroom_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA staging TO stockroom_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO stockroom_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA staging TO stockroom_app;

-- No schema changes: no CREATE on the schemas. No TRUNCATE either: row-level
-- security does not cover TRUNCATE, so the right itself must be absent.
REVOKE CREATE ON SCHEMA public, staging FROM stockroom_app;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM stockroom_app;

-- Tables added by later migrations get the same grants, so a new table is
-- never silently unusable by the Worker.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO stockroom_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO stockroom_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA staging GRANT USAGE, SELECT ON SEQUENCES TO stockroom_app;
