-- 0002_tenants.sql
--
-- THE CONTROL PLANE'S VIEW OF EACH COMPANY.
--
-- A company's tier decides which database its business rows live in:
--   * shared     the shared Neon database, with row-level security;
--   * enterprise its own Neon database, through its own Hyperdrive binding.
--
-- The table lives in D1 beside membership, because the tier has to be read
-- before the Worker can open a business connection. It holds no business rows
-- and no connection string: database_binding names a binding that is declared
-- in cloudflare.config.ts, so a wrong row can never point at a database the
-- Worker was not deployed with.
--
-- A company with no row here is shared. That is the default tier, so the
-- router does not need a row for every small customer.

CREATE TABLE IF NOT EXISTS tenants (
  org_id TEXT PRIMARY KEY
    REFERENCES organization(id) ON DELETE CASCADE,
  tier TEXT NOT NULL DEFAULT 'shared'
    CHECK (tier IN ('shared', 'enterprise')),
  -- The Worker binding that reaches this company's database. NULL for a
  -- shared company, which uses the HYPERDRIVE binding.
  database_binding TEXT
);
