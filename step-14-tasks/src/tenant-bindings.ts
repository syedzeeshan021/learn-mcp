/**
 * Every business-database binding name this Worker is deployed with.
 *
 * A Worker's bindings are fixed at deploy time, so this list is the complete
 * set of databases a tenants row can point a company at. The router
 * (src/tenant-db.ts) uses it to validate a row, and the migration script
 * (db/migrate-all.ts) uses it to make sure no database is forgotten. Adding an
 * enterprise customer in its own project means adding a binding here, in
 * cloudflare.config.ts and in the migration script's URL map, then deploying.
 */
export const TENANT_BINDING_NAMES = [
  "HYPERDRIVE",
  "HYPERDRIVE_ENTERPRISE",
] as const;

export type TenantBindingName = (typeof TENANT_BINDING_NAMES)[number];
