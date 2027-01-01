import { env } from "cloudflare:workers";
import type { Client } from "pg";
import { tenantKey, type Tenant, type TenantTier } from "../../src/tenant";
import { withTenant } from "../../src/tenant-db";
import {
  addMember,
  createUser,
  mintToken,
  setTenantTier,
  type TestUser,
} from "../helpers";

/**
 * The two companies the cross-tenant suite attacks from.
 *
 * They are deliberately different in every dimension a leak could hide in:
 *
 *   - Shared is on the shared tier (HYPERDRIVE); Dedicated is on the
 *     enterprise tier (HYPERDRIVE_ENTERPRISE), so the same tool reaches two
 *     physically different Neon databases.
 *   - Their orders, customers, products, settings and dates all differ, so an
 *     answer that mixes them is visible.
 *   - Each has an extra plain member whose token is minted before the suite
 *     starts, so removal can be tested on a token that was valid a moment ago.
 *
 * The fixture cleans up its own business rows and cache entries; auth rows stay
 * behind, as they do in the other tests, and every run gets fresh ids.
 */

export type CompanyData = {
  orderId: string;
  orderDate: string;
  customerName: string;
  customerEmail: string;
  productName: string;
  unitPrice: number;
  settings: {
    currency: string;
    fiscalYearStartMonth: number;
    salesThreshold: number;
  };
  playbook: {
    salesTargets: string;
    productTerms: string;
    signoffSteps: string;
  };
};

export type Company = {
  user: TestUser;
  token: string;
  tenant: Tenant;
  data: CompanyData;
};

export type Member = {
  user: TestUser;
  token: string;
};

export type TwoCompanies = {
  suffix: string;
  /** Company A: the shared-tier company the attacks come from. */
  shared: Company;
  /** Company B: the enterprise company with its own database. */
  dedicated: Company;
  sharedMember: Member;
  dedicatedMember: Member;
};

const ENTERPRISE_BINDING = "HYPERDRIVE_ENTERPRISE";

function tenantFor(
  user: TestUser,
  tier: TenantTier,
  databaseBinding: string | null,
): Tenant {
  return {
    userId: user.id,
    orgId: user.orgId,
    // signUpEmail's creatorRole is admin, so the person who created the
    // company can call the admin tools.
    role: "admin",
    tier,
    databaseBinding,
  };
}

async function seedCompany(
  client: Client,
  orgId: string,
  data: CompanyData,
): Promise<void> {
  const customerId = crypto.randomUUID();
  const categoryId = crypto.randomUUID();
  const productId = crypto.randomUUID();

  await client.query(
    "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
    [orgId, customerId, data.customerName, data.customerEmail, "Test City"],
  );
  await client.query(
    "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
    [orgId, categoryId, `${data.productName} category`],
  );
  await client.query(
    "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
    [orgId, productId, data.productName, categoryId, data.unitPrice],
  );
  await client.query(
    "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
    [orgId, data.orderId, data.orderDate, customerId],
  );
  await client.query(
    "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
    [orgId, data.orderId, productId, 1, data.unitPrice],
  );
  await client.query(
    `INSERT INTO company_settings
       (org_id, currency, fiscal_year_start_month, sales_threshold)
     VALUES ($1, $2, $3, $4)`,
    [
      orgId,
      data.settings.currency,
      data.settings.fiscalYearStartMonth,
      data.settings.salesThreshold,
    ],
  );
  await client.query(
    `INSERT INTO company_playbook
       (org_id, sales_targets, product_terms, signoff_steps)
     VALUES ($1, $2, $3, $4)`,
    [
      orgId,
      data.playbook.salesTargets,
      data.playbook.productTerms,
      data.playbook.signoffSteps,
    ],
  );
}

async function createCompany(input: {
  name: string;
  tier: TenantTier;
  data: CompanyData;
}): Promise<Company> {
  const user = await createUser(input.name);

  if (input.tier === "enterprise") {
    await setTenantTier(user.orgId, "enterprise", ENTERPRISE_BINDING);
  }

  const tenant = tenantFor(
    user,
    input.tier,
    input.tier === "enterprise" ? ENTERPRISE_BINDING : null,
  );

  await withTenant(
    env,
    tenant,
    (client, orgId) => seedCompany(client, orgId, input.data),
    { readOnly: false },
  );

  return { user, token: await mintToken(user), tenant, data: input.data };
}

async function createMember(name: string, orgId: string): Promise<Member> {
  const user = await createUser(name);
  await addMember(orgId, user.id, "member");
  // The token names the company the member joined, as choosing it at connect
  // time would. It is minted before any removal so the test can prove that a
  // token which was valid a moment ago stops working.
  return { user, token: await mintToken(user, { orgId }) };
}

export async function buildTwoCompanies(): Promise<TwoCompanies> {
  const suffix = crypto.randomUUID().slice(0, 8).toLowerCase();

  const sharedData: CompanyData = {
    orderId: `TEN-A-${suffix}`,
    orderDate: "2026-01-10",
    customerName: `Alpha Customer ${suffix}`,
    customerEmail: `alpha-${suffix}@example.com`,
    productName: `Alpha Product ${suffix}`,
    unitPrice: 111.5,
    settings: {
      currency: "PKR",
      fiscalYearStartMonth: 1,
      salesThreshold: 1111,
    },
    playbook: {
      salesTargets: `Alpha target ${suffix}: 120 orders`,
      productTerms: `Alpha terms ${suffix}: net 30`,
      signoffSteps: `Alpha sign-off ${suffix}: manager approves discounts`,
    },
  };

  const dedicatedData: CompanyData = {
    orderId: `TEN-B-${suffix}`,
    orderDate: "2026-02-20",
    customerName: `Beta Customer ${suffix}`,
    customerEmail: `beta-${suffix}@example.com`,
    productName: `Beta Product ${suffix}`,
    unitPrice: 222.5,
    settings: {
      currency: "EUR",
      fiscalYearStartMonth: 7,
      salesThreshold: 2222,
    },
    playbook: {
      salesTargets: `Beta target ${suffix}: 80 orders`,
      productTerms: `Beta terms ${suffix}: prepaid`,
      signoffSteps: `Beta sign-off ${suffix}: director approves returns`,
    },
  };

  const shared = await createCompany({
    name: `Tenancy shared ${suffix}`,
    tier: "shared",
    data: sharedData,
  });

  const dedicated = await createCompany({
    name: `Tenancy dedicated ${suffix}`,
    tier: "enterprise",
    data: dedicatedData,
  });

  return {
    suffix,
    shared,
    dedicated,
    sharedMember: await createMember(
      `Tenancy shared member ${suffix}`,
      shared.user.orgId,
    ),
    dedicatedMember: await createMember(
      `Tenancy dedicated member ${suffix}`,
      dedicated.user.orgId,
    ),
  };
}

async function deleteCompany(client: Client, orgId: string): Promise<void> {
  await client.query("DELETE FROM reports WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM policy_documents WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM order_items WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM products WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM categories WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM customers WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM company_settings WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM company_playbook WHERE org_id = $1", [orgId]);
  await client.query("DELETE FROM staging.flat_sales WHERE org_id = $1", [orgId]);
}

export async function destroyTwoCompanies(fixture: TwoCompanies): Promise<void> {
  for (const company of [fixture.shared, fixture.dedicated]) {
    await withTenant(env, company.tenant, (client, orgId) =>
      deleteCompany(client, orgId),
      { readOnly: false },
    ).catch(() => {});
    await env.TENANT_CACHE.delete(tenantKey(company.tenant, "settings"));
  }

  // The D1 rows this fixture added beyond the accounts themselves.
  await env.AUTH_DB.prepare("delete from tenants where org_id = ?")
    .bind(fixture.dedicated.user.orgId)
    .run();
  await env.AUTH_DB.prepare(
    "delete from invitation where organizationId in (?, ?)",
  )
    .bind(fixture.shared.user.orgId, fixture.dedicated.user.orgId)
    .run();
  await env.AUTH_DB.prepare("delete from member where userId in (?, ?)")
    .bind(fixture.sharedMember.user.id, fixture.dedicatedMember.user.id)
    .run();
}
