import { env } from "cloudflare:workers";
import { Client } from "pg";
import { describe, expect, it } from "vitest";

/**
 * The connector role must never bypass row-level security.
 *
 * A role created in the Neon console or API joins neon_superuser, which
 * carries BYPASSRLS, and BYPASSRLS skips every policy without any error. The
 * role is created in db/migrations/0005_app_role.sql instead; this test reads
 * rolbypassrls from pg_roles and fails if it is ever true.
 *
 * It needs the dev branch: set
 * CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE in .dev.vars.
 * Without one the test is skipped, so the rest of the suite still runs.
 */

declare const __HAS_DEV_BRANCH__: boolean;

describe.skipIf(!__HAS_DEV_BRANCH__)("connector role", () => {
  it("exists without BYPASSRLS or superuser", async () => {
    const client = new Client({
      connectionString: env.HYPERDRIVE.connectionString,
    });
    // The local Hyperdrive proxy can close the socket while pg is still
    // reading from it; without a listener that becomes an unhandled error.
    client.on("error", () => {});
    await client.connect();

    try {
      const { rows } = await client.query<{
        rolname: string;
        rolbypassrls: boolean;
        rolsuper: boolean;
        rolcreaterole: boolean;
        rolcreatedb: boolean;
      }>(
        `SELECT rolname, rolbypassrls, rolsuper, rolcreaterole, rolcreatedb
           FROM pg_roles
          WHERE rolname = 'stockroom_app'`,
      );

      expect(rows).toHaveLength(1);
      // The line that matters: a console-made role would be true here.
      expect(rows[0].rolbypassrls).toBe(false);
      expect(rows[0].rolsuper).toBe(false);
      expect(rows[0].rolcreaterole).toBe(false);
      expect(rows[0].rolcreatedb).toBe(false);

      // Membership would grant BYPASSRLS indirectly.
      const { rows: memberships } = await client.query<{ role: string }>(
        `SELECT granted.rolname AS role
           FROM pg_auth_members m
           JOIN pg_roles granted ON granted.oid = m.roleid
           JOIN pg_roles member ON member.oid = m.member
          WHERE member.rolname = 'stockroom_app'`,
      );

      expect(memberships.map((row) => row.role)).not.toContain("neon_superuser");

      // Least privilege: rows yes, schema changes no.
      const { rows: privileges } = await client.query<{
        can_create_schema_object: boolean;
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
      }>(
        `SELECT
           has_schema_privilege('public', 'CREATE') AS can_create_schema_object,
           has_table_privilege('orders', 'SELECT') AS can_select,
           has_table_privilege('orders', 'INSERT') AS can_insert,
           has_table_privilege('orders', 'UPDATE') AS can_update,
           has_table_privilege('orders', 'DELETE') AS can_delete,
           has_table_privilege('orders', 'TRUNCATE') AS can_truncate`,
      );

      expect(privileges[0].can_select).toBe(true);
      expect(privileges[0].can_insert).toBe(true);
      expect(privileges[0].can_update).toBe(true);
      expect(privileges[0].can_delete).toBe(true);
      expect(privileges[0].can_create_schema_object).toBe(false);
      expect(privileges[0].can_truncate).toBe(false);

      // The gaps of lesson 19.10, checked as the connector.
      const { rows: gaps } = await client.query<{
        connector_truncate: boolean;
        owner_truncate: boolean;
        unprotected_tables: number;
        loose_policies: number;
        definer_functions: number;
        unsafe_views: number;
        readable_matviews: number;
      }>(`
        SELECT
          has_table_privilege('stockroom_app', 'orders', 'TRUNCATE') AS connector_truncate,
          has_table_privilege('neondb_owner', 'orders', 'TRUNCATE') AS owner_truncate,
          (SELECT count(*)::int
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname IN ('public', 'staging')
              AND c.relkind = 'r'
              AND c.relname <> 'schema_migrations'
              AND NOT (c.relrowsecurity AND c.relforcerowsecurity)) AS unprotected_tables,
          (SELECT count(*)::int
             FROM pg_policies
            WHERE schemaname IN ('public', 'staging')
              -- No WITH CHECK is safe (Postgres then checks new rows with
              -- USING), but an explicit true is not.
              AND (qual = 'true' OR with_check = 'true')) AS loose_policies,
          (SELECT count(*)::int
             FROM pg_proc p
             JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE p.prosecdef
              AND n.nspname IN ('public', 'staging')
              AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')) AS definer_functions,
          (SELECT count(*)::int
             FROM pg_views v
             JOIN pg_class c ON c.relname = v.viewname
             JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = v.schemaname
            WHERE v.schemaname IN ('public', 'staging')
              AND has_table_privilege('stockroom_app', format('%I.%I', v.schemaname, v.viewname), 'SELECT')
              AND (c.reloptions IS NULL OR NOT ('security_invoker=true' = ANY (c.reloptions)))) AS unsafe_views,
          (SELECT count(*)::int
             FROM pg_matviews m
            WHERE m.schemaname IN ('public', 'staging')
              AND has_table_privilege('stockroom_app', format('%I.%I', m.schemaname, m.matviewname), 'SELECT')) AS readable_matviews
      `);

      expect(gaps[0].connector_truncate).toBe(false);
      expect(gaps[0].owner_truncate).toBe(false);
      expect(gaps[0].unprotected_tables).toBe(0);
      expect(gaps[0].loose_policies).toBe(0);
      expect(gaps[0].definer_functions).toBe(0);
      expect(gaps[0].unsafe_views).toBe(0);
      expect(gaps[0].readable_matviews).toBe(0);
    } finally {
      await client.end().catch(() => {});
    }
  });
});
