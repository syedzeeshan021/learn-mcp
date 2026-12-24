import type { Client } from "pg";
import { runAsTenant } from "./db";
import {
  TENANT_BINDING_NAMES,
  type TenantBindingName,
} from "./tenant-bindings";
import type { Tenant } from "./tenant";

export { TENANT_BINDING_NAMES, type TenantBindingName };

/**
 * The tenant router.
 *
 * This is the one place that turns a tenant context into a database
 * connection. A shared company uses the shared Hyperdrive pool; an enterprise
 * company uses the Hyperdrive config that points at its own Neon database.
 * The company is set for one transaction either way, because both databases
 * run the same migrations and therefore the same row-level security policies.
 *
 * Tool code never imports this module's binding names, never receives the tier
 * and never tests it. It calls `withTenant` and gets a scoped client: the
 * database choice is already made. That is what keeps one copy of every tool
 * correct on both tiers and lets a company move between tiers without a code
 * change (test/no-tier-in-tools.test.ts keeps it that way).
 */

/** The business-database bindings this Worker is deployed with. */
export type TenantDatabases = {
  HYPERDRIVE: Hyperdrive;
  HYPERDRIVE_ENTERPRISE: Hyperdrive;
};

/** The binding every company uses unless its tenants row says otherwise. */
export const SHARED_BINDING: TenantBindingName = "HYPERDRIVE";

/** A tenant row that cannot be routed safely. The caller gets a tool error. */
export class TenantRoutingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantRoutingError";
  }
}

function isTenantBindingName(value: string): value is TenantBindingName {
  return (TENANT_BINDING_NAMES as readonly string[]).includes(value);
}

/**
 * Which database binding a company uses.
 *
 * Shared companies always use the shared pool. If a shared row names a
 * different binding, that is a provisioning mistake and the call is refused
 * rather than followed: sending a shared company to a dedicated database it
 * has no rows in would look like data loss, and could expose another
 * customer's database to a tool.
 *
 * An enterprise company must name a known, non-shared binding. A missing row
 * value or a typo also fails closed: the alternative is silently reading the
 * wrong database.
 */
export function databaseBindingName(tenant: Tenant): TenantBindingName {
  if (tenant.tier === "shared") {
    if (tenant.databaseBinding && tenant.databaseBinding !== SHARED_BINDING) {
      throw new TenantRoutingError(
        `Company ${tenant.orgId} is on the shared tier but names the ${tenant.databaseBinding} binding.`,
      );
    }
    return SHARED_BINDING;
  }

  const name = tenant.databaseBinding;
  if (!name) {
    throw new TenantRoutingError(
      `Company ${tenant.orgId} is on the enterprise tier but names no database binding.`,
    );
  }
  if (!isTenantBindingName(name)) {
    throw new TenantRoutingError(
      `Company ${tenant.orgId} names the unknown database binding ${name}.`,
    );
  }
  if (name === SHARED_BINDING) {
    throw new TenantRoutingError(
      `Company ${tenant.orgId} is on the enterprise tier but points at the shared database.`,
    );
  }

  return name;
}

/**
 * Run one tool's queries for one tenant, in one transaction, on the right
 * database.
 *
 * The callback receives the client and the company id, never the tier or the
 * binding; the database choice has already been made. Every query must run on
 * `client`. The transaction is read-only unless the tool passes
 * `{ readOnly: false }`.
 */
export async function withTenant<T>(
  env: TenantDatabases,
  tenant: Tenant,
  fn: (client: Client, orgId: string) => Promise<T>,
  options: { readOnly?: boolean } = {},
): Promise<T> {
  const bindingName = databaseBindingName(tenant);

  return runAsTenant(
    env[bindingName],
    bindingName,
    tenant.orgId,
    (client) => fn(client, tenant.orgId),
    options,
  );
}
