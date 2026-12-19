import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { DEFAULT_COMPANY_SETTINGS } from "../src/company-settings";
import { tenantKey, type Tenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import {
  callTool,
  createUser,
  mintToken,
  setMemberRole,
  type McpResponse,
} from "./helpers";

/**
 * Company settings: business values in Neon, cached in Workers KV.
 *
 * The cache is the point of the step: a read must come from KV when it can,
 * from the company's database when it cannot, and never from another company's
 * entry. The tests also clear the cache and read again, so a tool that answered
 * from KV alone would fail; and they read the row directly, so a tool that
 * wrote only to KV would fail too.
 */

declare const __HAS_DEV_BRANCH__: boolean;

function tenantFor(
  user: { id: string; orgId: string },
  role: "admin" | "member" = "admin",
): Tenant {
  return {
    userId: user.id,
    orgId: user.orgId,
    role,
    tier: "shared",
    databaseBinding: null,
  };
}

function settingsOf(response: McpResponse): Record<string, unknown> {
  return response.body.result.structuredContent ?? {};
}

async function readSettings(user: {
  id: string;
  orgId: string;
}): Promise<{
  currency: string;
  threshold: string;
} | null> {
  const { rows } = await withTenant(env, tenantFor(user), (client, orgId) =>
    client.query<{ currency: string; threshold: string }>(
      `SELECT currency, sales_threshold::text AS threshold
         FROM company_settings
        WHERE org_id = $1`,
      [orgId],
    ),
  );

  return rows[0] ?? null;
}

describe.skipIf(!__HAS_DEV_BRANCH__)("company settings", () => {
  it("returns the defaults before a company changes anything", async () => {
    const user = await createUser("Settings defaults");
    const token = await mintToken(user);

    const response = await callTool(token, "get_company_settings", {});

    expect(response.status).toBe(200);
    expect(response.body.result.isError).toBeFalsy();
    expect(settingsOf(response)).toEqual({
      ...DEFAULT_COMPANY_SETTINGS,
      cached: false,
    });
    // A read never creates a row just to answer.
    expect(await readSettings(user)).toBeNull();
  }, 30_000);

  it("serves the second read from the company's cache", async () => {
    const user = await createUser("Settings cache");
    const token = await mintToken(user);

    const first = await callTool(token, "get_company_settings", {});
    expect(settingsOf(first).cached).toBe(false);

    const second = await callTool(token, "get_company_settings", {});
    expect(settingsOf(second).cached).toBe(true);
    expect(second.body.result.content[0]?.text).toMatch(/from cache/);

    // The entry is named with the company, exactly as tenantKey builds it.
    const cached = await env.TENANT_CACHE.get(
      tenantKey(tenantFor(user), "settings"),
      "json",
    );
    expect(cached).toEqual(DEFAULT_COMPANY_SETTINGS);
  }, 30_000);

  it("never hands one company's cache to another", async () => {
    const first = await createUser("Settings first company");
    const second = await createUser("Settings second company");

    // The first company changes its settings, then caches the answer.
    await callTool(await mintToken(first), "update_company_settings", {
      currency: "PKR",
      sales_threshold: 55,
    });
    await callTool(await mintToken(first), "get_company_settings", {});

    const other = await callTool(
      await mintToken(second),
      "get_company_settings",
      {},
    );
    expect(settingsOf(other)).toEqual({
      ...DEFAULT_COMPANY_SETTINGS,
      cached: false,
    });

    // Different companies, different keys. The second company's entry holds
    // its own defaults, never the first company's values.
    const firstKey = tenantKey(tenantFor(first), "settings");
    const secondKey = tenantKey(tenantFor(second), "settings");
    expect(firstKey).not.toBe(secondKey);

    expect(await env.TENANT_CACHE.get(firstKey, "json")).toMatchObject({
      currency: "PKR",
      salesThreshold: 55,
    });
    expect(await env.TENANT_CACHE.get(secondKey, "json")).toEqual(
      DEFAULT_COMPANY_SETTINGS,
    );
  }, 30_000);

  it("lets a member read, and refuses a member's change", async () => {
    const user = await createUser("Settings member");
    await setMemberRole(user.orgId, user.id, "member");
    const token = await mintToken(user);

    const read = await callTool(token, "get_company_settings", {});
    expect(read.body.result.isError).toBeFalsy();

    const write = await callTool(token, "update_company_settings", {
      currency: "PKR",
    });
    expect(write.body.result.isError).toBe(true);
    expect(write.body.result.content[0]?.text).toMatch(/403 Forbidden/);
    // Nothing was written.
    expect(await readSettings(user)).toBeNull();

    // The same call succeeds once the person is an admin again.
    await setMemberRole(user.orgId, user.id, "admin");
    const allowed = await callTool(token, "update_company_settings", {
      currency: "PKR",
    });
    expect(allowed.body.result.isError).toBeFalsy();
    expect(settingsOf(allowed).currency).toBe("PKR");
  }, 30_000);

  it("writes to Neon, then clears the cached copy", async () => {
    const user = await createUser("Settings update");
    const token = await mintToken(user);

    // Warm the cache with the defaults first.
    await callTool(token, "get_company_settings", {});
    const key = tenantKey(tenantFor(user), "settings");
    expect(await env.TENANT_CACHE.get(key)).not.toBeNull();

    const update = await callTool(token, "update_company_settings", {
      currency: "pkr",
      fiscal_year_start_month: 7,
      sales_threshold: 2500,
    });

    expect(update.body.result.isError).toBeFalsy();
    // Lower case was accepted and normalised, not stored as typed.
    expect(settingsOf(update)).toEqual({
      currency: "PKR",
      fiscalYearStartMonth: 7,
      salesThreshold: 2500,
    });

    // The cache entry is gone, so the next read cannot repeat the old answer.
    expect(await env.TENANT_CACHE.get(key)).toBeNull();

    // The next read comes from Neon and returns the committed values.
    const read = await callTool(token, "get_company_settings", {});
    expect(settingsOf(read)).toEqual({
      currency: "PKR",
      fiscalYearStartMonth: 7,
      salesThreshold: 2500,
      cached: false,
    });

    // And the row really is in the company's database.
    expect(await readSettings(user)).toEqual({
      currency: "PKR",
      threshold: "2500.00",
    });
  }, 30_000);

  it("keeps each company's settings apart in Neon", async () => {
    const first = await createUser("Settings owner");
    const second = await createUser("Settings other owner");

    await callTool(await mintToken(first), "update_company_settings", {
      sales_threshold: 99,
    });

    const otherRead = await callTool(
      await mintToken(second),
      "get_company_settings",
      {},
    );
    expect(settingsOf(otherRead)).toEqual({
      ...DEFAULT_COMPANY_SETTINGS,
      cached: false,
    });
    expect(await readSettings(second)).toBeNull();
  }, 30_000);

  it("treats a malformed cache value as a miss", async () => {
    const user = await createUser("Settings bad cache");
    const token = await mintToken(user);
    const key = tenantKey(tenantFor(user), "settings");

    await env.TENANT_CACHE.put(key, "not a settings object");

    const response = await callTool(token, "get_company_settings", {});
    expect(settingsOf(response)).toEqual({
      ...DEFAULT_COMPANY_SETTINGS,
      cached: false,
    });

    // The bad value was replaced, not kept.
    expect(await env.TENANT_CACHE.get(key, "json")).toEqual(
      DEFAULT_COMPANY_SETTINGS,
    );
  }, 30_000);

  it("rejects values outside the allowed range, and an empty change", async () => {
    const user = await createUser("Settings validation");
    const token = await mintToken(user);

    for (const args of [
      { currency: "RUPEES" },
      { fiscal_year_start_month: 13 },
      { sales_threshold: -1 },
    ]) {
      const response = await callTool(token, "update_company_settings", args);
      expect(response.body.result.isError).toBe(true);
    }

    const empty = await callTool(token, "update_company_settings", {});
    expect(empty.body.result.isError).toBe(true);
    expect(empty.body.result.content[0]?.text).toMatch(/No settings to change/);

    expect(await readSettings(user)).toBeNull();
  }, 30_000);
});
