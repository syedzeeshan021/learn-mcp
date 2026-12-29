import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import {
  addMember,
  callToolConfirmed as callTool,
  createUser,
  mintToken,
  type McpResponse,
} from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

const DEMO_ORG = "00000000-0000-0000-0000-000000000001";

/** Give a signed-in test user membership in the demo company that has data. */
async function joinDemoCompany(userId: string): Promise<void> {
  await env.AUTH_DB.prepare(
    `insert or ignore into organization (id, name, slug, createdAt)
     values (?, ?, ?, ?)`,
  )
    .bind(
      DEMO_ORG,
      "Demo Company",
      "demo-company",
      new Date().toISOString(),
    )
    .run();
  await addMember(DEMO_ORG, userId, "admin");
}

type Draft = {
  draftId: string;
  customerEmail: string | null;
  orderDate: string | null;
  items: Array<{ productName: string; quantity: number }>;
  createdAt: number;
  updatedAt: number;
};

function draftOf(response: McpResponse): Draft | null {
  expect(response.status).toBe(200);
  expect(response.body.error).toBeUndefined();
  expect(response.body.result.isError).toBeFalsy();
  return (
    (response.body.result.structuredContent?.draft as Draft | null) ?? null
  );
}

describe("draft order tools", () => {
  it("builds, views and clears a draft over several calls", async () => {
    const user = await createUser("Draft Builder");
    const token = await mintToken(user);

    const empty = await callTool(token, "view_draft", {});
    expect(draftOf(empty)).toBeNull();
    expect(empty.body.result.structuredContent).toEqual({
      draft: null,
      itemCount: 0,
      totalQuantity: 0,
    });

    const first = await callTool(token, "add_to_draft", {
      items: [
        { product_name: "Widget A", quantity: 2 },
        { product_name: "Widget B", quantity: 1 },
      ],
    });
    const firstDraft = draftOf(first);
    expect(firstDraft).not.toBeNull();
    expect(firstDraft?.items).toEqual([
      { productName: "Widget A", quantity: 2 },
      { productName: "Widget B", quantity: 1 },
    ]);
    expect(firstDraft?.customerEmail).toBeNull();

    const second = await callTool(token, "add_to_draft", {
      customer_email: "buyer@example.com",
      order_date: "2026-12-15",
      items: [{ product_name: "Widget A", quantity: 3 }],
    });
    const updated = draftOf(second);
    expect(updated?.draftId).toBe(firstDraft?.draftId);
    expect(updated?.customerEmail).toBe("buyer@example.com");
    expect(updated?.orderDate).toBe("2026-12-15");
    expect(updated?.items).toEqual([
      { productName: "Widget A", quantity: 5 },
      { productName: "Widget B", quantity: 1 },
    ]);
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(
      firstDraft?.updatedAt ?? 0,
    );

    const viewed = await callTool(token, "view_draft", {});
    expect(draftOf(viewed)).toEqual(updated);
    expect(viewed.body.result.structuredContent).toMatchObject({
      itemCount: 2,
      totalQuantity: 6,
    });

    const cleared = await callTool(token, "clear_draft", {});
    expect(cleared.body.result.isError).toBeFalsy();
    expect(cleared.body.result.structuredContent).toEqual({ cleared: true });

    const again = await callTool(token, "clear_draft", {});
    expect(again.body.result.structuredContent).toEqual({ cleared: false });
    expect(draftOf(await callTool(token, "view_draft", {}))).toBeNull();
  });

  it("rejects an empty add_to_draft without changing the draft", async () => {
    const user = await createUser("Draft Empty Add");
    const token = await mintToken(user);

    const response = await callTool(token, "add_to_draft", {});
    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(/Nothing to add/);
    expect(draftOf(await callTool(token, "view_draft", {}))).toBeNull();
  });

  it("rejects adding above the per-product limit without changing the draft", async () => {
    const user = await createUser("Draft Quantity Limit");
    const token = await mintToken(user);

    await callTool(token, "add_to_draft", {
      items: [{ product_name: "Widget A", quantity: 1000 }],
    });
    const tooMany = await callTool(token, "add_to_draft", {
      items: [{ product_name: "Widget A", quantity: 1 }],
    });
    expect(tooMany.body.result.isError).toBe(true);
    expect(tooMany.body.result.content[0]?.text).toMatch(/above the 1000 limit/);
    expect(draftOf(await callTool(token, "view_draft", {}))?.items).toEqual([
      { productName: "Widget A", quantity: 1000 },
    ]);
  });

  it("keeps each user's draft in that user's own object", async () => {
    const first = await createUser("Draft Isolation One");
    const second = await createUser("Draft Isolation Two");
    const firstToken = await mintToken(first);
    const secondToken = await mintToken(second);

    await callTool(firstToken, "add_to_draft", {
      items: [{ product_name: "First Product", quantity: 1 }],
    });
    await callTool(secondToken, "add_to_draft", {
      items: [{ product_name: "Second Product", quantity: 2 }],
    });

    expect(draftOf(await callTool(firstToken, "view_draft", {}))?.items).toEqual(
      [{ productName: "First Product", quantity: 1 }],
    );
    expect(
      draftOf(await callTool(secondToken, "view_draft", {}))?.items,
    ).toEqual([{ productName: "Second Product", quantity: 2 }]);
  });

  it("validates submit_draft and keeps the draft when it cannot submit", async () => {
    const user = await createUser("Draft Submit Checks");
    const token = await mintToken(user);

    const noDraft = await callTool(token, "submit_draft", {});
    expect(noDraft.body.result.isError).toBe(true);
    expect(noDraft.body.result.content[0]?.text).toMatch(/No draft order/);

    await callTool(token, "add_to_draft", {
      items: [{ product_name: "Widget A", quantity: 1 }],
    });
    const noCustomer = await callTool(token, "submit_draft", {});
    expect(noCustomer.body.result.isError).toBe(true);
    expect(noCustomer.body.result.content[0]?.text).toMatch(
      /no customer email/i,
    );
    expect(draftOf(await callTool(token, "view_draft", {}))?.items).toHaveLength(
      1,
    );

    await callTool(token, "clear_draft", {});
    await callTool(token, "add_to_draft", {
      customer_email: "buyer@example.com",
    });
    const noItems = await callTool(token, "submit_draft", {});
    expect(noItems.body.result.isError).toBe(true);
    expect(noItems.body.result.content[0]?.text).toMatch(/no product lines/i);
    expect(draftOf(await callTool(token, "view_draft", {}))?.items).toEqual(
      [],
    );
  });
});

describe.skipIf(!__HAS_DEV_BRANCH__)("submit_draft against Neon", () => {
  it("creates the order with create_order logic and only then clears the draft", async () => {
    const user = await createUser("Draft Submitter");
    await joinDemoCompany(user.id);
    const token = await mintToken(user, { orgId: DEMO_ORG });

    const [customerEmail, productName] = await forTenant(
      env,
      DEMO_ORG,
      async (client) => {
        const customer = await client.query<{ email: string }>(
          "SELECT email FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
          [DEMO_ORG],
        );
        const product = await client.query<{ name: string }>(
          "SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1",
          [DEMO_ORG],
        );
        return [customer.rows[0].email, product.rows[0].name] as const;
      },
    );

    await callTool(token, "add_to_draft", {
      customer_email: customerEmail,
      order_date: "2026-12-18",
      items: [{ product_name: productName, quantity: 2 }],
    });

    const submitted = await callTool(token, "submit_draft", {});
    const created = submitted.body.result.structuredContent as
      | { orderId: string; total: number; customer: string }
      | undefined;
    expect(submitted.status).toBe(200);
    expect(submitted.body.error).toBeUndefined();
    expect(submitted.body.result.isError).toBeFalsy();
    expect(created?.orderId).toMatch(/^WEB-20261218-/);
    expect(submitted.body.result.content[0]?.text).toMatch(
      /The draft was cleared\./,
    );
    expect(draftOf(await callTool(token, "view_draft", {}))).toBeNull();

    const orderId = created?.orderId;
    if (!orderId) throw new Error("submit_draft returned no order id");
    try {
      const stored = await forTenant(env, DEMO_ORG, (client) =>
        client.query<{ n: number }>(
          "SELECT count(*)::int AS n FROM orders WHERE org_id = $1 AND order_id = $2",
          [DEMO_ORG, orderId],
        ),
      );
      expect(stored.rows[0]?.n).toBe(1);
    } finally {
      await forTenant(
        env,
        DEMO_ORG,
        async (client) => {
          await client.query(
            "DELETE FROM order_items WHERE org_id = $1 AND order_id = $2",
            [DEMO_ORG, orderId],
          );
          await client.query(
            "DELETE FROM orders WHERE org_id = $1 AND order_id = $2",
            [DEMO_ORG, orderId],
          );
        },
        { readOnly: false },
      );
    }
  }, 60_000);

  it("keeps the draft when the order cannot be created", async () => {
    const user = await createUser("Draft Rejected");
    await joinDemoCompany(user.id);
    const token = await mintToken(user, { orgId: DEMO_ORG });

    const customerEmail = await forTenant(env, DEMO_ORG, async (client) => {
      const { rows } = await client.query<{ email: string }>(
        "SELECT email FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1",
        [DEMO_ORG],
      );
      return rows[0].email;
    });

    await callTool(token, "add_to_draft", {
      customer_email: customerEmail,
      items: [{ product_name: "Not A Real Product In This Company", quantity: 1 }],
    });

    const submitted = await callTool(token, "submit_draft", {});
    expect(submitted.body.result.isError).toBe(true);
    expect(submitted.body.result.content[0]?.text).toMatch(
      /No product with that name/,
    );
    expect(draftOf(await callTool(token, "view_draft", {}))?.items).toHaveLength(
      1,
    );

    await callTool(token, "clear_draft", {});
  }, 60_000);
});
