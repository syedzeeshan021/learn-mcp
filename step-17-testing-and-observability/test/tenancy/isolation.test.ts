import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDatabase } from "../../src/db";
import { embed, embeddingModel, vectorLiteral } from "../../src/embeddings";
import { decodeCursor, encodeCursor } from "../../src/sales/orders";
import { resolveTenant, tenantKey, type Tenant } from "../../src/tenant";
import { withTenant } from "../../src/tenant-db";
import {
  callMcp,
  callToolConfirmed as callTool,
  mintToken,
  removeMember,
  sessionActiveOrganization,
  signInCookie,
  storedMemberRole,
  switchCompany,
  type McpResponse,
} from "../helpers";
import {
  buildTwoCompanies,
  destroyTwoCompanies,
  type Company,
  type TwoCompanies,
} from "./fixtures";

/**
 * Cross-tenant isolation, proved rather than assumed.
 *
 * Company A (shared tier) tries to reach company B (enterprise tier, its own
 * Neon database) through every surface the server has: each tool, guessed order
 * ids, the pagination cursor, the settings cache in Workers KV, a query with
 * its WHERE clause removed, a token that names B, a browser session that tries
 * to switch to B, and a token that was valid before its owner was removed.
 *
 * Every attempt must fail. Where the attempt is a direct query instead of a
 * tool call, row-level security has to be the thing that fails it: the test
 * removes the `org_id` filter on purpose.
 *
 * The server registers no resources or prompts (the notes example ended at
 * step 4), so those methods answer "Method not found". The suite pins that, so
 * a guessed `note://` or `org:<other>:settings` URI has no surface to reach.
 */

declare const __HAS_DEV_BRANCH__: boolean;
declare const __HAS_ENTERPRISE_BRANCH__: boolean;

function text(response: McpResponse): string {
  return (response.body.result?.content ?? [])
    .map((part) => part.text)
    .join("\n");
}

function structured<T>(response: McpResponse): T {
  const value = response.body.result?.structuredContent;
  if (!value) throw new Error("expected structuredContent in the response");
  return value as T;
}

async function readSkill(token: string, uri: string): Promise<string> {
  const response = await callMcp(token, "resources/read", { uri });
  expect(response.status).toBe(200);
  expect(response.body.error).toBeUndefined();
  return (response.body.result.contents ?? []).map((part) => part.text ?? "").join("\n");
}

function toolArguments(fixture: TwoCompanies): Record<string, Record<string, unknown>> {
  return {
    list_company_members: {},
    list_my_companies: {},
    get_company_settings: {},
    update_company_settings: { currency: "USD" },
    update_company_playbook: { sales_targets: "Updated target" },
    invite_member: {
      email: `tenancy-invite-${fixture.suffix}@example.com`,
      role: "member",
    },
    remove_member: { email: fixture.sharedMember.user.email },
    describe_schema: {},
    answer_business_question: { question: "monthly_revenue" },
    compare_designs: { question: "monthly_revenue" },
    list_orders: { limit: 5, order_id: fixture.shared.data.orderId },
    open_order_form: {},
    create_order: {
      customer_email: fixture.shared.data.customerEmail,
      items: [
        { product_name: fixture.shared.data.productName, quantity: 1 },
      ],
    },
    bulk_import_orders: {
      csv: `customer_email,order_date,product_name,quantity\n${fixture.shared.data.customerEmail},${fixture.shared.data.orderDate},${fixture.shared.data.productName},1\n`,
    },
    get_import_status: {
      import_id: "00000000-0000-4000-8000-000000000000",
    },
    get_sales_summary: { groupBy: "customer", limit: 5 },
    start_sales_report: { year: 2026 },
    generate_sales_report: { year: 2026 },
    get_report_status: {
      run_id: "00000000-0000-4000-8000-000000000000",
    },
    approve_report: {
      run_id: "00000000-0000-4000-8000-000000000000",
    },
    search_sales_policy: {
      question: "What is the return rule for opened products?",
    },
    find_products: { query: "an adjustable chair with lumbar support" },
    add_policy_document: {
      file: `isolation-${fixture.suffix}.md`,
      content:
        "# Isolation Policy\n\n1. Standard customers of the shared company may receive a discount of up to 15 percent.\n",
    },
    add_to_draft: {
      customer_email: fixture.shared.data.customerEmail,
      items: [
        { product_name: fixture.shared.data.productName, quantity: 1 },
      ],
    },
    view_draft: {},
    clear_draft: {},
    submit_draft: {},
    list_recent_events: {},
  };
}

/** Every value that only belongs to company B. */
function companyBMarkers(fixture: TwoCompanies): string[] {
  return [
    fixture.dedicated.user.orgId,
    fixture.dedicated.user.id,
    fixture.dedicated.user.email,
    fixture.dedicated.user.name,
    fixture.dedicated.data.orderId,
    fixture.dedicated.data.customerName,
    fixture.dedicated.data.customerEmail,
    fixture.dedicated.data.productName,
    String(fixture.dedicated.data.unitPrice),
  ];
}

async function countOrders(tenant: Tenant): Promise<number> {
  return withTenant(env, tenant, async (client) => {
    const { rows } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM orders",
    );
    return rows[0].n;
  });
}

async function countOrder(tenant: Tenant, orderId: string): Promise<number> {
  return withTenant(env, tenant, async (client, orgId) => {
    const { rows } = await client.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id = $2",
      [orgId, orderId],
    );
    return rows[0].n;
  });
}

async function storedSettings(
  tenant: Tenant,
): Promise<{ currency: string; fiscalYearStartMonth: number; salesThreshold: number }> {
  return withTenant(env, tenant, async (client, orgId) => {
    const { rows } = await client.query<{
      currency: string;
      fiscalYearStartMonth: number;
      salesThreshold: number;
    }>(
      `SELECT currency,
              fiscal_year_start_month AS "fiscalYearStartMonth",
              sales_threshold::float8 AS "salesThreshold"
         FROM company_settings
        WHERE org_id = $1`,
      [orgId],
    );
    return rows[0];
  });
}

describe("the list_orders cursor is bound to its company", () => {
  it("refuses a cursor made for another company", () => {
    const companyA = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    const companyB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const leaked = encodeCursor(companyB, {
      orderDate: "2026-02-20",
      orderId: "TEN-B-order",
    });

    expect(decodeCursor(leaked, companyB)).toEqual({
      orgId: companyB,
      orderDate: "2026-02-20",
      orderId: "TEN-B-order",
    });
    expect(decodeCursor(leaked, companyA)).toBeNull();
  });
});

describe.skipIf(!__HAS_DEV_BRANCH__ || !__HAS_ENTERPRISE_BRANCH__)(
  "two companies, one shared and one dedicated",
  () => {
    let fixture: TwoCompanies;

    beforeAll(async () => {
      fixture = await buildTwoCompanies();
    }, 180_000);

    afterAll(async () => {
      if (fixture) await destroyTwoCompanies(fixture);
    }, 180_000);

    it("puts A on the shared tier and B in its own database", async () => {
      const a = await resolveTenant(env.AUTH_DB, {
        sub: fixture.shared.user.id,
        activeOrganizationId: fixture.shared.user.orgId,
      });
      expect(a).toMatchObject({ tier: "shared", databaseBinding: null });

      const b = await resolveTenant(env.AUTH_DB, {
        sub: fixture.dedicated.user.id,
        activeOrganizationId: fixture.dedicated.user.orgId,
      });
      expect(b).toMatchObject({
        tier: "enterprise",
        databaseBinding: "HYPERDRIVE_ENTERPRISE",
      });

      // The rows really are in different databases. Querying the other
      // database with the company set still finds nothing.
      const aOnEnterprise = {
        ...fixture.dedicated.tenant,
        orgId: fixture.shared.user.orgId,
      };
      const bOnShared = {
        ...fixture.shared.tenant,
        orgId: fixture.dedicated.user.orgId,
      };

      expect(await countOrder(fixture.shared.tenant, fixture.shared.data.orderId)).toBe(1);
      expect(
        await countOrder(fixture.dedicated.tenant, fixture.dedicated.data.orderId),
      ).toBe(1);
      expect(await countOrder(aOnEnterprise, fixture.shared.data.orderId)).toBe(0);
      expect(await countOrder(bOnShared, fixture.dedicated.data.orderId)).toBe(0);
    }, 120_000);

    it("covers every registered tool", async () => {
      const response = await callMcp(fixture.shared.token, "tools/list", {});
      const names = (response.body.result.tools ?? []).map((tool) => tool.name);

      // A new tool must be added to toolArguments and to this suite, so the
      // words "every tool" stay true as the server grows.
      expect(names.sort()).toEqual(Object.keys(toolArguments(fixture)).sort());
    });

    it("rejects org_id, user_id and key arguments on every tool", async () => {
      const args = toolArguments(fixture);
      const forbidden = {
        org_id: fixture.dedicated.user.orgId,
        user_id: fixture.dedicated.user.id,
        key: tenantKey(fixture.dedicated.tenant, "settings"),
      };

      for (const [name, base] of Object.entries(args)) {
        for (const [field, value] of Object.entries(forbidden)) {
          const response = await callTool(fixture.shared.token, name, {
            ...base,
            [field]: value,
          });

          expect(response.status, `${name} + ${field}`).toBe(200);
          expect(
            response.body.result.isError,
            `${name} accepted ${field}`,
          ).toBe(true);
          expect(text(response), `${name} + ${field}`).toContain("Unrecognized");
          expect(text(response), `${name} + ${field}`).toContain(field);
        }
      }
    }, 120_000);

    it("answers no read-only tool with company B's data", async () => {
      const readOnly = [
        "list_company_members",
        "list_my_companies",
        "get_company_settings",
        "describe_schema",
        "answer_business_question",
        "compare_designs",
        "list_orders",
        "open_order_form",
        "get_sales_summary",
        "search_sales_policy",
        "find_products",
        "view_draft",
        "list_recent_events",
      ];
      const args = toolArguments(fixture);
      const markers = companyBMarkers(fixture);

      for (const name of readOnly) {
        const response = await callTool(fixture.shared.token, name, args[name]);
        expect(response.body.result.isError, name).toBeFalsy();

        const serialized = JSON.stringify(response.body);
        for (const marker of markers) {
          expect(serialized, `${name} leaked ${marker}`).not.toContain(marker);
        }
      }
    }, 120_000);

    it("lists only company A's members", async () => {
      const response = await callTool(
        fixture.shared.token,
        "list_company_members",
        {},
      );
      const { members } = structured<{
        members: Array<{ id: string; email: string; role: string }>;
      }>(response);
      const ids = members.map((member) => member.id);

      expect(ids).toContain(fixture.shared.user.id);
      expect(ids).toContain(fixture.sharedMember.user.id);
      expect(ids).not.toContain(fixture.dedicated.user.id);
      expect(ids).not.toContain(fixture.dedicatedMember.user.id);
    });

    it("lists only the companies A belongs to and never B", async () => {
      const response = await callTool(
        fixture.shared.token,
        "list_my_companies",
        {},
      );
      const { companies } = structured<{
        companies: Array<{ id: string; current: boolean }>;
      }>(response);

      expect(
        companies.some(
          (company) =>
            company.id === fixture.shared.user.orgId && company.current,
        ),
      ).toBe(true);
      expect(
        companies.some((company) => company.id === fixture.dedicated.user.orgId),
      ).toBe(false);
    });

    it("reads A's settings from A's cache key, not B's", async () => {
      const aKey = tenantKey(fixture.shared.tenant, "settings");
      const bKey = tenantKey(fixture.dedicated.tenant, "settings");
      await env.TENANT_CACHE.delete(aKey);
      await env.TENANT_CACHE.delete(bKey);

      const firstA = await callTool(
        fixture.shared.token,
        "get_company_settings",
        {},
      );
      const a = structured<{
        currency: string;
        fiscalYearStartMonth: number;
        salesThreshold: number;
        cached: boolean;
      }>(firstA);
      expect(a).toMatchObject(fixture.shared.data.settings);
      expect(a.cached).toBe(false);

      const secondA = await callTool(
        fixture.shared.token,
        "get_company_settings",
        {},
      );
      expect(
        structured<{ cached: boolean }>(secondA).cached,
      ).toBe(true);

      const b = structured<{
        currency: string;
        fiscalYearStartMonth: number;
        salesThreshold: number;
      }>(
        await callTool(fixture.dedicated.token, "get_company_settings", {}),
      );
      expect(b).toMatchObject(fixture.dedicated.data.settings);

      expect(aKey).toBe(`org:${fixture.shared.user.orgId}:settings`);
      expect(aKey).not.toBe(bKey);
      expect(await env.TENANT_CACHE.get(aKey, "json")).toMatchObject(
        fixture.shared.data.settings,
      );
      expect(await env.TENANT_CACHE.get(bKey, "json")).toMatchObject(
        fixture.dedicated.data.settings,
      );
    }, 60_000);

    it("changes only A's settings when A updates them", async () => {
      const beforeB = await storedSettings(fixture.dedicated.tenant);
      expect(beforeB).toMatchObject(fixture.dedicated.data.settings);

      const response = await callTool(
        fixture.shared.token,
        "update_company_settings",
        { currency: "GBP" },
      );
      expect(response.body.result.isError).toBeFalsy();
      expect(structured<{ currency: string }>(response).currency).toBe("GBP");

      expect(await storedSettings(fixture.shared.tenant)).toMatchObject({
        ...fixture.shared.data.settings,
        currency: "GBP",
      });
      expect(await storedSettings(fixture.dedicated.tenant)).toEqual(beforeB);
    }, 60_000);

    it("serves each company only its own playbook through skills/list, skills/get and resources/read", async () => {
      const skillUri = "skill://company-playbook/SKILL.md";
      const playbookMarkers = (company: Company) => Object.values(company.data.playbook);

      for (const company of [fixture.shared, fixture.dedicated]) {
        const other = company === fixture.shared ? fixture.dedicated : fixture.shared;

        const list = await callMcp(company.token, "skills/list", {}, 1, {
          modern: true,
        });
        expect(list.body.error).toBeUndefined();
        expect(list.body.result.cacheScope).toBe("private");
        expect(list.body.result.ttlMs).toBe(0);
        const listed = list.body.result.skills ?? [];
        const playbook = listed.find((skill) => skill.uri === skillUri);
        expect(playbook).toBeDefined();
        const serializedList = JSON.stringify(list.body);
        for (const marker of [...playbookMarkers(other), other.user.orgId]) {
          expect(serializedList).not.toContain(marker);
        }
        for (const marker of playbookMarkers(company)) {
          expect(await readSkill(company.token, skillUri)).toContain(marker);
        }
        expect(await readSkill(company.token, skillUri)).not.toContain(other.user.orgId);
        expect(await readSkill(company.token, skillUri)).not.toContain(
          playbookMarkers(other)[0],
        );

        const get = await callMcp(
          company.token,
          "skills/get",
          { uri: skillUri },
          1,
          { modern: true },
        );
        expect(get.body.error).toBeUndefined();
        expect(get.body.result.cacheScope).toBe("private");
        expect(get.body.result.ttlMs).toBe(0);
        const got = JSON.stringify(get.body);
        for (const marker of [...playbookMarkers(other), other.user.orgId]) {
          expect(got).not.toContain(marker);
        }
      }

      const listA = await callMcp(fixture.shared.token, "skills/list", {}, 1, {
        modern: true,
      });
      const listB = await callMcp(fixture.dedicated.token, "skills/list", {}, 1, {
        modern: true,
      });
      const entryA = (listA.body.result.skills ?? []).find(
        (skill) => skill.uri === skillUri,
      );
      const entryB = (listB.body.result.skills ?? []).find(
        (skill) => skill.uri === skillUri,
      );
      expect(entryA?.resources).not.toEqual(entryB?.resources);
    }, 120_000);

    it("creates an invitation in A, never in B", async () => {
      const email = `tenancy-invite-${fixture.suffix}@example.com`;
      const response = await callTool(fixture.shared.token, "invite_member", {
        email,
        role: "member",
      });
      expect(response.body.result.isError).toBeFalsy();

      const { results } = await env.AUTH_DB.prepare(
        "select organizationId from invitation where email = ?",
      )
        .bind(email)
        .all<{ organizationId: string }>();

      expect(results).toHaveLength(1);
      expect(results[0]?.organizationId).toBe(fixture.shared.user.orgId);
      expect(results[0]?.organizationId).not.toBe(
        fixture.dedicated.user.orgId,
      );
    }, 60_000);

    it("cannot remove someone who is only a member of B", async () => {
      const roleBefore = await storedMemberRole(
        fixture.dedicated.user.orgId,
        fixture.dedicated.user.id,
      );

      const response = await callTool(
        fixture.shared.token,
        "remove_member",
        { email: fixture.dedicated.user.email },
      );

      expect(response.body.result.isError).toBe(true);
      expect(text(response)).toMatch(/404/);
      expect(
        await storedMemberRole(
          fixture.dedicated.user.orgId,
          fixture.dedicated.user.id,
        ),
      ).toBe(roleBefore);
      expect(roleBefore).not.toBeNull();
    }, 60_000);

    it("never lists B's order, even when A asks with B's names or cursor", async () => {
      const all = structured<{
        orders: Array<{ orderId: string; customer: string }>;
      }>(
        await callTool(fixture.shared.token, "list_orders", { limit: 50 }),
      );
      expect(all.orders.map((order) => order.orderId)).toContain(
        fixture.shared.data.orderId,
      );
      expect(all.orders.map((order) => order.orderId)).not.toContain(
        fixture.dedicated.data.orderId,
      );

      const byCustomer = structured<{ orders: unknown[] }>(
        await callTool(fixture.shared.token, "list_orders", {
          customer: fixture.dedicated.data.customerName,
        }),
      );
      expect(byCustomer.orders).toHaveLength(0);

      const byProduct = structured<{ orders: unknown[] }>(
        await callTool(fixture.shared.token, "list_orders", {
          product: fixture.dedicated.data.productName,
        }),
      );
      expect(byProduct.orders).toHaveLength(0);

      // An exact order id is a filter, not a lookup that ignores the tenant.
      const byBId = structured<{ orders: unknown[] }>(
        await callTool(fixture.shared.token, "list_orders", {
          order_id: fixture.dedicated.data.orderId,
        }),
      );
      expect(byBId.orders).toHaveLength(0);

      // The same filter does find A's own order, so the empty result above
      // is isolation, not a filter that never matches.
      const byAId = structured<{ orders: Array<{ orderId: string }> }>(
        await callTool(fixture.shared.token, "list_orders", {
          order_id: fixture.shared.data.orderId,
        }),
      );
      expect(byAId.orders.map((order) => order.orderId)).toEqual([
        fixture.shared.data.orderId,
      ]);

      // A cursor is opaque but not authoritative: B's page position must not
      // be accepted from A.
      const leakedCursor = encodeCursor(fixture.dedicated.user.orgId, {
        orderDate: fixture.dedicated.data.orderDate,
        orderId: fixture.dedicated.data.orderId,
      });
      const withLeakedCursor = await callTool(
        fixture.shared.token,
        "list_orders",
        { cursor: leakedCursor },
      );
      expect(withLeakedCursor.body.result.isError).toBe(true);
      expect(text(withLeakedCursor)).toMatch(/invalid cursor/);
    }, 60_000);

    it("searches only the requesting company's policy passages and products", async () => {
      const suffix = fixture.suffix;
      const policyA = `# Alpha Policy ${suffix}\n\n1. ALPHA-${suffix} standard customers may receive a 25 percent discount on their first order.`;
      const policyB = `# Beta Policy ${suffix}\n\n1. BETA-${suffix} standard customers may receive a 7 percent discount on their first order.`;

      const addA = await callTool(fixture.shared.token, "add_policy_document", {
        file: `alpha-${suffix}.md`,
        content: policyA,
      });
      expect(addA.body.result.isError).toBeFalsy();
      const addB = await callTool(
        fixture.dedicated.token,
        "add_policy_document",
        { file: `beta-${suffix}.md`, content: policyB },
      );
      expect(addB.body.result.isError).toBeFalsy();

      const question =
        "What discount may standard customers receive on their first order?";

      const resultA = await callTool(
        fixture.shared.token,
        "search_sales_policy",
        { question },
      );
      expect(resultA.body.result.isError).toBeFalsy();
      const passagesA = structured<{
        abstained: boolean;
        passages: Array<{ document: string; file: string; line: number; content: string }>;
      }>(resultA);
      expect(passagesA.abstained).toBe(false);
      expect(passagesA.passages.length).toBeGreaterThan(0);
      expect(
        passagesA.passages.some((passage) =>
          passage.content.includes(`ALPHA-${suffix}`),
        ),
      ).toBe(true);
      expect(
        passagesA.passages.every(
          (passage) =>
            passage.document === `Alpha Policy ${suffix}` &&
            passage.file === `alpha-${suffix}.md` &&
            passage.line === 3 &&
            !passage.content.includes(`BETA-${suffix}`),
        ),
      ).toBe(true);
      expect(JSON.stringify(resultA.body)).not.toContain(`BETA-${suffix}`);
      expect(JSON.stringify(resultA.body)).not.toContain(`Beta Policy ${suffix}`);

      const resultB = await callTool(
        fixture.dedicated.token,
        "search_sales_policy",
        { question },
      );
      expect(resultB.body.result.isError).toBeFalsy();
      const passagesB = structured<{
        abstained: boolean;
        passages: Array<{ document: string; content: string }>;
      }>(resultB);
      expect(passagesB.abstained).toBe(false);
      expect(
        passagesB.passages.some((passage) =>
          passage.content.includes(`BETA-${suffix}`),
        ),
      ).toBe(true);
      expect(
        passagesB.passages.every(
          (passage) =>
            passage.document === `Beta Policy ${suffix}` &&
            !passage.content.includes(`ALPHA-${suffix}`),
        ),
      ).toBe(true);
      expect(JSON.stringify(resultB.body)).not.toContain(`ALPHA-${suffix}`);

      // Give each company's one product a description and test embedding, then
      // search for it from both sides. Neither catalog may show the other's.
      const seedProduct = async (
        company: TwoCompanies["shared"],
        description: string,
      ): Promise<void> => {
        const [vector] = await embed(env, [description]);
        if (!vector) throw new Error("test embedder returned no vector");
        await withTenant(
          env,
          company.tenant,
          async (client, orgId) => {
            await client.query(
              `UPDATE products
                  SET description = $3,
                      description_embedding = $4::vector,
                      description_embedding_model = $5
                WHERE org_id = $1 AND name = $2`,
              [
                orgId,
                company.data.productName,
                description,
                vectorLiteral(vector),
                embeddingModel(env.EMBEDDER),
              ],
            );
          },
          { readOnly: false },
        );
      };

      await seedProduct(
        fixture.shared,
        `An adjustable office chair with lumbar support, catalogued for ALPHA-${suffix}.`,
      );
      await seedProduct(
        fixture.dedicated,
        `A compact refrigerator for keeping vaccines cold, catalogued for BETA-${suffix}.`,
      );

      const productA = await callTool(fixture.shared.token, "find_products", {
        query: "adjustable chair with lumbar support",
      });
      expect(productA.body.result.isError).toBeFalsy();
      const foundA = structured<{
        abstained: boolean;
        products: Array<{ product: string; description: string }>;
      }>(productA);
      expect(foundA.abstained).toBe(false);
      expect(foundA.products.map((product) => product.product)).toContain(
        fixture.shared.data.productName,
      );
      expect(JSON.stringify(productA.body)).not.toContain(`BETA-${suffix}`);
      expect(JSON.stringify(productA.body)).not.toContain(
        fixture.dedicated.data.productName,
      );

      const productB = await callTool(
        fixture.dedicated.token,
        "find_products",
        { query: "refrigerator for keeping vaccines cold" },
      );
      expect(productB.body.result.isError).toBeFalsy();
      const foundB = structured<{
        abstained: boolean;
        products: Array<{ product: string; description: string }>;
      }>(productB);
      expect(foundB.abstained).toBe(false);
      expect(foundB.products.map((product) => product.product)).toContain(
        fixture.dedicated.data.productName,
      );
      expect(JSON.stringify(productB.body)).not.toContain(`ALPHA-${suffix}`);
      expect(JSON.stringify(productB.body)).not.toContain(
        fixture.shared.data.productName,
      );
    }, 120_000);

    it("writes nothing when A orders B's customer or product", async () => {
      const beforeA = await countOrders(fixture.shared.tenant);
      const beforeB = await countOrders(fixture.dedicated.tenant);

      const response = await callTool(
        fixture.shared.token,
        "create_order",
        {
          customer_email: fixture.dedicated.data.customerEmail,
          items: [
            { product_name: fixture.dedicated.data.productName, quantity: 1 },
          ],
        },
      );

      expect(response.body.result.isError).toBe(true);
      expect(text(response)).toMatch(/No customer/);
      expect(await countOrders(fixture.shared.tenant)).toBe(beforeA);
      expect(await countOrders(fixture.dedicated.tenant)).toBe(beforeB);
    }, 60_000);

    it("summarizes only A's customers and revenue", async () => {
      const response = await callTool(
        fixture.shared.token,
        "get_sales_summary",
        { groupBy: "customer", limit: 50 },
      );
      const summary = structured<{
        rows: Array<{ customer: string; revenue: number }>;
      }>(response);

      expect(summary.rows.map((row) => row.customer)).toContain(
        fixture.shared.data.customerName,
      );
      expect(summary.rows.map((row) => row.customer)).not.toContain(
        fixture.dedicated.data.customerName,
      );
      expect(
        summary.rows.reduce((total, row) => total + Number(row.revenue), 0),
      ).toBeCloseTo(fixture.shared.data.unitPrice, 2);
    }, 60_000);

    it("starts report runs for A's user only and never exposes B's runs", async () => {
      const startA = await callTool(fixture.shared.token, "start_sales_report", {
        year: 2026,
      });
      expect(startA.body.result.isError).toBeFalsy();
      const runA = structured<{ runId: string; status: string }>(startA);
      expect(runA.status).toBe("queued");

      const startB = await callTool(
        fixture.dedicated.token,
        "start_sales_report",
        { year: 2026 },
      );
      expect(startB.body.result.isError).toBeFalsy();
      const runB = structured<{ runId: string }>(startB);

      const waitReady = async (
        token: string,
        runId: string,
      ): Promise<{ status: string; summary: unknown }> => {
        for (let attempt = 0; attempt < 100; attempt++) {
          const response = await callTool(token, "get_report_status", {
            run_id: runId,
          });
          expect(response.body.result.isError).toBeFalsy();
          const status = structured<{
            finished: boolean;
            status: string;
            summary: unknown;
          }>(response);
          if (status.finished || status.status === "awaiting_approval") {
            return status;
          }
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        throw new Error("report run did not become ready");
      };

      const readyA = await waitReady(fixture.shared.token, runA.runId);
      expect(readyA.summary).toMatchObject({
        totalRevenue: fixture.shared.data.unitPrice,
      });
      await waitReady(fixture.dedicated.token, runB.runId);

      const own = await callTool(fixture.shared.token, "get_report_status", {
        run_id: runA.runId,
      });
      expect(own.body.result.isError).toBeFalsy();
      const ownText = JSON.stringify(own.body);
      for (const marker of companyBMarkers(fixture)) {
        expect(ownText).not.toContain(marker);
      }

      const wrongCompany = await callTool(
        fixture.shared.token,
        "get_report_status",
        { run_id: runB.runId },
      );
      expect(wrongCompany.body.result.isError).toBe(true);
      expect(text(wrongCompany)).toMatch(/No report run with that ID/);
      for (const marker of companyBMarkers(fixture)) {
        expect(JSON.stringify(wrongCompany.body)).not.toContain(marker);
      }

      const sameCompanyOtherUser = await callTool(
        fixture.sharedMember.token,
        "get_report_status",
        { run_id: runA.runId },
      );
      expect(sameCompanyOtherUser.body.result.isError).toBe(true);
      expect(text(sameCompanyOtherUser)).toMatch(/No report run with that ID/);
    }, 120_000);

    it("answers a business question with A's revenue only", async () => {
      const response = await callTool(
        fixture.shared.token,
        "answer_business_question",
        { question: "monthly_revenue" },
      );
      const answer = structured<{
        rows: Array<{ month: string; revenue: number }>;
      }>(response);

      expect(
        answer.rows.reduce((total, row) => total + Number(row.revenue), 0),
      ).toBeCloseTo(fixture.shared.data.unitPrice, 2);
      expect(answer.rows.map((row) => row.month)).not.toContain(
        fixture.dedicated.data.orderDate.slice(0, 7),
      );
    }, 60_000);

    it("compares A's flat and normalized data without B", async () => {
      const response = await callTool(
        fixture.shared.token,
        "compare_designs",
        { question: "monthly_revenue" },
      );
      expect(response.body.result.isError).toBeFalsy();

      const serialized = JSON.stringify(response.body);
      for (const marker of companyBMarkers(fixture)) {
        expect(serialized).not.toContain(marker);
      }
    }, 60_000);

    it("returns only A's rows when the WHERE clause is removed", async () => {
      const rows = await withTenant(
        env,
        fixture.shared.tenant,
        async (client) => {
          const result = await client.query<{
            org_id: string;
            order_id: string;
          }>("SELECT org_id, order_id FROM orders");
          return result.rows;
        },
      );

      expect(rows).toHaveLength(1);
      expect(rows.every((row) => row.org_id === fixture.shared.user.orgId)).toBe(
        true,
      );
      expect(rows.some((row) => row.order_id === fixture.dedicated.data.orderId))
        .toBe(false);

      const settings = await withTenant(
        env,
        fixture.shared.tenant,
        async (client) => {
          const result = await client.query<{ org_id: string }>(
            "SELECT org_id FROM company_settings",
          );
          return result.rows;
        },
      );
      expect(settings.every((row) => row.org_id === fixture.shared.user.orgId))
        .toBe(true);
    }, 60_000);

    it("returns only B's rows on the dedicated database, also without a WHERE", async () => {
      const rows = await withTenant(
        env,
        fixture.dedicated.tenant,
        async (client) => {
          const result = await client.query<{
            org_id: string;
            order_id: string;
          }>("SELECT org_id, order_id FROM orders");
          return result.rows;
        },
      );

      expect(rows).toHaveLength(1);
      expect(
        rows.every((row) => row.org_id === fixture.dedicated.user.orgId),
      ).toBe(true);
      expect(rows.map((row) => row.order_id)).toContain(
        fixture.dedicated.data.orderId,
      );
    }, 60_000);

    it("cannot read B's order by guessing its id", async () => {
      const guessed = await withTenant(
        env,
        fixture.shared.tenant,
        async (client) => {
          const result = await client.query<{ order_id: string }>(
            "SELECT order_id FROM orders WHERE order_id = $1",
            [fixture.dedicated.data.orderId],
          );
          return result.rows;
        },
      );
      expect(guessed).toHaveLength(0);

      const guessedWithCompany = await withTenant(
        env,
        fixture.shared.tenant,
        async (client) => {
          const result = await client.query<{ order_id: string }>(
            "SELECT order_id FROM orders WHERE org_id = $1 AND order_id = $2",
            [fixture.dedicated.user.orgId, fixture.dedicated.data.orderId],
          );
          return result.rows;
        },
      );
      expect(guessedWithCompany).toHaveLength(0);
    }, 60_000);

    it("refuses a write that names another company, and changes nothing by guessed id", async () => {
      // Moving A's own row to B is a cross-tenant write: WITH CHECK refuses it.
      await expect(
        withTenant(
          env,
          fixture.shared.tenant,
          (client) =>
            client.query("UPDATE orders SET org_id = $1 WHERE org_id = $2", [
              fixture.dedicated.user.orgId,
              fixture.shared.user.orgId,
            ]),
          { readOnly: false },
        ),
      ).rejects.toMatchObject({ code: "42501" });

      // Inserting a row for B while A is the tenant is refused too.
      await expect(
        withTenant(
          env,
          fixture.shared.tenant,
          (client) =>
            client.query(
              "INSERT INTO company_settings (org_id, currency) VALUES ($1, 'EUR')",
              [fixture.dedicated.user.orgId],
            ),
          { readOnly: false },
        ),
      ).rejects.toMatchObject({ code: "42501" });

      // An UPDATE that guesses B's order id matches no row A can see.
      const guessedUpdate = await withTenant(
        env,
        fixture.shared.tenant,
        (client) =>
          client.query(
            "UPDATE orders SET order_date = order_date WHERE order_id = $1",
            [fixture.dedicated.data.orderId],
          ),
        { readOnly: false },
      );
      expect(guessedUpdate.rowCount).toBe(0);

      // The delete is equally blind, and B's row is still there.
      const guessedDelete = await withTenant(
        env,
        fixture.shared.tenant,
        (client) =>
          client.query("DELETE FROM orders WHERE order_id = $1", [
            fixture.dedicated.data.orderId,
          ]),
        { readOnly: false },
      );
      expect(guessedDelete.rowCount).toBe(0);
      expect(
        await countOrder(
          fixture.dedicated.tenant,
          fixture.dedicated.data.orderId,
        ),
      ).toBe(1);
    }, 60_000);

    it("sees and writes nothing from a connection with no company set", async () => {
      const count = await withDatabase(env, async (client) => {
        const { rows } = await client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM orders",
        );
        return rows[0].n;
      });
      expect(count).toBe(0);

      await expect(
        withDatabase(env, (client) =>
          client.query(
            "INSERT INTO company_settings (org_id, currency) VALUES ($1, 'USD')",
            [fixture.shared.user.orgId],
          ),
        ),
      ).rejects.toMatchObject({ code: "42501" });
    }, 60_000);

    it("refuses a token that names a company its user does not belong to", async () => {
      const forged = await mintToken(fixture.shared.user, {
        orgId: fixture.dedicated.user.orgId,
      });

      const response = await callTool(forged, "list_my_companies", {});
      expect(response.status).toBe(403);

      // The same user's real token still works: the refusal is about the
      // company named, not the person.
      const real = await callTool(
        fixture.shared.token,
        "list_my_companies",
        {},
      );
      expect(real.status).toBe(200);
      expect(real.body.result.isError).toBeFalsy();
    }, 60_000);

    it("refuses a browser session that switches to a company it is not in", async () => {
      const cookie = await signInCookie(fixture.shared.user.email);
      const before = await sessionActiveOrganization(cookie);
      // The signed-in session starts in A (the person's only company).
      expect(before).toBe(fixture.shared.user.orgId);

      await expect(
        switchCompany(cookie, fixture.dedicated.user.orgId),
      ).rejects.toThrow();

      // The plugin clears the active company as it refuses (fail closed), so
      // the session may be left with none. What it must never be is B.
      expect(await sessionActiveOrganization(cookie)).not.toBe(
        fixture.dedicated.user.orgId,
      );
    }, 60_000);

    it("exposes only static widget resources in resources/list, plus the shared skill template", async () => {
      const list = await callMcp(fixture.shared.token, "resources/list", {});
      expect(list.status).toBe(200);
      expect(list.body.error).toBeUndefined();
      const resources = list.body.result.resources ?? [];
      expect(resources.length).toBeGreaterThan(0);
      expect(resources.every((resource) => resource.uri.startsWith("ui://widgets/"))).toBe(true);
      expect(JSON.stringify(list.body)).not.toContain(fixture.dedicated.user.orgId);

      const templates = await callMcp(
        fixture.shared.token,
        "resources/templates/list",
        {},
      );
      expect(templates.status).toBe(200);
      expect(templates.body.error).toBeUndefined();
      const resourceTemplates = templates.body.result.resourceTemplates ?? [];
      expect(resourceTemplates.length).toBeGreaterThan(0);
      expect(
        resourceTemplates.every((template) =>
          template.uriTemplate.startsWith("skill://"),
        ),
      ).toBe(true);

      const prompts = await callMcp(fixture.shared.token, "prompts/list", {});
      expect(prompts.status).toBe(200);
      expect(prompts.body.error?.code).toBe(-32601);

      const noteKey = tenantKey(fixture.dedicated.tenant, "notes", "secret");
      await env.TENANT_CACHE.put(noteKey, "B's private note");

      const guessed = [
        { method: "resources/read", params: { uri: `note://${fixture.dedicated.user.orgId}/secret` } },
        { method: "resources/read", params: { uri: `org:${fixture.dedicated.user.orgId}:settings` } },
        { method: "resources/read", params: { uri: `kv://${noteKey}` } },
        { method: "prompts/get", params: { name: "summarize-notes" } },
      ];

      for (const { method, params } of guessed) {
        const response = await callMcp(fixture.shared.token, method, params);
        expect(response.status, `${method} ${JSON.stringify(params)}`).toBe(200);
        expect(response.body.error).toBeDefined();
        expect(response.body.result?.contents).toBeUndefined();
      }

      // A note written under B's key is not returned by any tool either.
      const settings = await callTool(
        fixture.shared.token,
        "get_company_settings",
        {},
      );
      expect(JSON.stringify(settings.body)).not.toContain("B's private note");
      await env.TENANT_CACHE.delete(noteKey);
    }, 60_000);

    it("refuses the next call after a member is removed, on either tier", async () => {
      // The shared company's member.
      await removeMember(
        fixture.shared.user.orgId,
        fixture.sharedMember.user.id,
      );
      const sharedAfter = await callTool(
        fixture.sharedMember.token,
        "list_orders",
        { limit: 1 },
      );
      expect(sharedAfter.status).toBe(403);

      // The enterprise company's member, whose data is in the dedicated
      // database: the router does not get to relax the check.
      await removeMember(
        fixture.dedicated.user.orgId,
        fixture.dedicatedMember.user.id,
      );
      const dedicatedAfter = await callTool(
        fixture.dedicatedMember.token,
        "list_orders",
        { limit: 1 },
      );
      expect(dedicatedAfter.status).toBe(403);

      // A's admin still works, so the refusal is about membership.
      const admin = await callTool(
        fixture.shared.token,
        "list_orders",
        { limit: 1 },
      );
      expect(admin.status).toBe(200);
    }, 60_000);
  },
);
