-- 0003_sso.sql
--
-- PER-COMPANY SINGLE SIGN-ON.
--
-- One row links one company's identity provider to that company:
--   * organizationId is the company a successful sign-in lands in;
--   * domain is the email domain used to find the provider at sign-in;
--   * oidcConfig holds the client id, the client secret and the endpoints
--     as JSON (Better Auth's SSO plugin owns this shape).
--
-- The table lives in D1 with the rest of the auth data. It is not a business
-- table: no tool reads it, and only the company's admin can create or delete
-- a row through /sso. The providerId is globally unique, so it is prefixed
-- with the company's slug by the route that registers it.

CREATE TABLE IF NOT EXISTS "ssoProvider" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "issuer" TEXT NOT NULL,
  "oidcConfig" TEXT,
  "samlConfig" TEXT,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "providerId" TEXT NOT NULL UNIQUE,
  "organizationId" TEXT,
  "domain" TEXT NOT NULL
);

-- Sign-in resolves a provider by its email domain, and /sso reads the one
-- provider of the admin's company. Both are lookups, so both get an index.
CREATE INDEX IF NOT EXISTS "ssoProvider_organizationId_idx"
  ON "ssoProvider" ("organizationId");

CREATE INDEX IF NOT EXISTS "ssoProvider_domain_idx"
  ON "ssoProvider" ("domain");
