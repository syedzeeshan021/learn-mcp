import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import {
  DRAFT_TTL_MS,
  userStateFor,
  userStateName,
  type Draft,
} from "../src/user-state";
import type { Tenant } from "../src/tenant";

/**
 * UserState routing: the object name comes from the verified company and user,
 * so two people who happen to share a user ID in different companies reach
 * different objects with separate storage.
 */

const base: Tenant = {
  orgId: "11111111-1111-1111-1111-111111111111",
  userId: "22222222-2222-2222-2222-222222222222",
  role: "member",
  tier: "shared",
  databaseBinding: null,
};

describe("userStateFor", () => {
  it("reaches the same object for the same company and user", async () => {
    const first = userStateFor(base);
    // Role and tier may change between requests; the object name must not.
    const second = userStateFor({
      ...base,
      role: "admin",
      tier: "enterprise",
      databaseBinding: "HYPERDRIVE_ENTERPRISE",
    });

    expect(userStateName(base)).toBe(
      `org:${base.orgId}:user:${base.userId}`,
    );
    expect(first.id.equals(second.id)).toBe(true);
    expect((await first.identity()).id).toBe((await second.identity()).id);
  });

  it("never shares an object when the same user ID is in two companies", async () => {
    const userId = "33333333-3333-3333-3333-333333333333";
    const companyA: Tenant = {
      ...base,
      orgId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      userId,
    };
    const companyB: Tenant = {
      ...base,
      orgId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      userId,
    };

    const stubA = userStateFor(companyA);
    const stubB = userStateFor(companyB);

    expect(userStateName(companyA)).toBe(
      `org:${companyA.orgId}:user:${userId}`,
    );
    expect(userStateName(companyB)).toBe(
      `org:${companyB.orgId}:user:${userId}`,
    );
    expect(stubA.id.equals(stubB.id)).toBe(false);

    const [identityA, identityB] = await Promise.all([
      stubA.identity(),
      stubB.identity(),
    ]);
    expect(identityA.id).not.toBe(identityB.id);
    expect(identityA.name).toBe(userStateName(companyA));
    expect(identityB.name).toBe(userStateName(companyB));

    // Storage is private to each object: a value written to A is not in B.
    const marker = `only-${companyA.orgId}`;
    await runInDurableObject(stubA, async (_instance, state) => {
      await state.storage.put("isolation-probe", marker);
    });

    const fromA = await runInDurableObject(stubA, async (_instance, state) =>
      state.storage.get<string>("isolation-probe"),
    );
    const fromB = await runInDurableObject(stubB, async (_instance, state) =>
      state.storage.get<string>("isolation-probe"),
    );
    expect(fromA).toBe(marker);
    expect(fromB).toBeUndefined();
  });

  it("allows exactly 20 simultaneous write calls in a minute and rejects the 21st", async () => {
    const tenant: Tenant = {
      ...base,
      orgId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      userId: "44444444-4444-4444-4444-444444444444",
    };
    const stub = userStateFor(tenant);

    const results = await Promise.all(
      Array.from({ length: 21 }, () => stub.consumeWrite()),
    );
    const accepted = results.filter((result) => result.ok);
    const rejected = results.filter((result) => !result.ok);

    expect(accepted).toHaveLength(20);
    expect(rejected).toHaveLength(1);

    const denial = rejected[0];
    if (!denial || denial.ok) throw new Error("expected one rate-limit denial");
    expect(denial.limit).toBe(20);
    expect(denial.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(denial.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(denial.retryAt).toBeGreaterThan(Date.now() - 1000);
  });

  it("counts each company separately, even for the same user ID", async () => {
    const userId = "55555555-5555-5555-5555-555555555555";
    const first = userStateFor({
      ...base,
      orgId: "dddddddd-dddd-dddd-dddd-dddddddddddd",
      userId,
    });
    const second = userStateFor({
      ...base,
      orgId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
      userId,
    });

    for (let i = 0; i < 20; i += 1) {
      expect((await first.consumeWrite()).ok).toBe(true);
    }
    expect((await first.consumeWrite()).ok).toBe(false);
    expect((await second.consumeWrite()).ok).toBe(true);
  });

  it("sets a 24-hour draft alarm, moves it when touched, and cancels it on clear", async () => {
    const tenant: Tenant = {
      ...base,
      orgId: "ffffffff-ffff-ffff-ffff-ffffffffffff",
      userId: "66666666-6666-6666-6666-666666666666",
    };
    const stub = userStateFor(tenant);

    const first = await stub.addToDraft({
      items: [{ productName: "Widget A", quantity: 1 }],
    });
    expect(first.ok).toBe(true);
    const firstAlarm = await runInDurableObject(stub, (_instance, state) =>
      state.storage.getAlarm(),
    );
    expect(firstAlarm).toBe(
      first.ok ? first.draft.updatedAt + DRAFT_TTL_MS : 0,
    );

    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await stub.addToDraft({
      items: [{ productName: "Widget B", quantity: 1 }],
    });
    expect(second.ok).toBe(true);
    const secondAlarm = await runInDurableObject(stub, (_instance, state) =>
      state.storage.getAlarm(),
    );
    expect(secondAlarm).toBe(
      second.ok ? second.draft.updatedAt + DRAFT_TTL_MS : 0,
    );
    expect(secondAlarm).toBeGreaterThan(firstAlarm ?? 0);

    const cleared = await stub.clearDraft();
    expect(cleared.cleared).toBe(true);
    expect(
      await runInDurableObject(stub, (_instance, state) =>
        state.storage.getAlarm(),
      ),
    ).toBeNull();
  });

  it("deletes a stale draft in alarm() and keeps a fresh one", async () => {
    const tenant: Tenant = {
      ...base,
      orgId: "99999999-9999-9999-9999-999999999999",
      userId: "77777777-7777-7777-7777-777777777777",
    };
    const stub = userStateFor(tenant);

    await stub.addToDraft({
      items: [{ productName: "Widget A", quantity: 1 }],
    });
    await runInDurableObject(stub, async (instance) => {
      await instance.alarm();
    });
    expect(await stub.getDraft()).not.toBeNull();

    await runInDurableObject(stub, async (_instance, state) => {
      const draft = await state.storage.get<Draft>("draft");
      if (!draft) throw new Error("expected a draft");
      await state.storage.put("draft", {
        ...draft,
        updatedAt: Date.now() - DRAFT_TTL_MS - 1,
      });
    });
    await runInDurableObject(stub, async (instance) => {
      await instance.alarm();
    });
    expect(await stub.getDraft()).toBeNull();
  });
});
