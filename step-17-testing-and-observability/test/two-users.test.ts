import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { CONFIRMATION_KEY } from "../src/confirmations";
import type { Tenant } from "../src/tenant";
import { withTenant } from "../src/tenant-db";
import {
  addMember,
  callMcp,
  callTool,
  createUser,
  mintToken,
  type McpResponse,
} from "./helpers";

declare const __HAS_DEV_BRANCH__: boolean;

const FORM_ELICITATION = { elicitation: { form: {} } };

type ToolResult = {
  resultType?: string;
  requestState?: string;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type Draft = {
  draftId: string;
  customerEmail: string | null;
  items: Array<{ productName: string; quantity: number }>;
};

function resultOf(response: McpResponse): ToolResult {
  expect(response.status).toBe(200);
  expect(response.body.error).toBeUndefined();
  return (response.body.result ?? {}) as unknown as ToolResult;
}

function textOf(response: McpResponse): string {
  return (resultOf(response).content ?? [])
    .map((part) => part.text ?? "")
    .join("\n");
}

function draftOf(response: McpResponse): Draft | null {
  const result = resultOf(response);
  expect(result.isError, textOf(response)).toBeUndefined();
  return (result.structuredContent?.draft as Draft | null) ?? null;
}

function modernCall(
  token: string,
  name: string,
  args: Record<string, unknown>,
  options: {
    capabilities?: Record<string, unknown>;
    requestState?: string;
    inputResponses?: Record<string, unknown>;
    id?: number;
  } = {},
) {
  const params: Record<string, unknown> = { name, arguments: args };
  if (options.requestState !== undefined) {
    params.requestState = options.requestState;
  }
  if (options.inputResponses !== undefined) {
    params.inputResponses = options.inputResponses;
  }
  return callMcp(token, "tools/call", params, options.id ?? 1, {
    modern: true,
    capabilities: options.capabilities ?? FORM_ELICITATION,
  });
}

function accepted(word: string) {
  return {
    [CONFIRMATION_KEY]: {
      action: "accept",
      content: { confirmation: word },
    },
  };
}

/**
 * Two signed-in people who belong to the same company. The owner is an admin;
 * the colleague is a plain member whose token names the owner's company, as it
 * would after choosing that company at connect time.
 */
async function sameCompanyPair(label: string) {
  const owner = await createUser(`${label} Owner`);
  const colleague = await createUser(`${label} Colleague`);
  await addMember(owner.orgId, colleague.id, "member");

  return {
    owner,
    colleague,
    orgId: owner.orgId,
    ownerToken: await mintToken(owner),
    colleagueToken: await mintToken(colleague, { orgId: owner.orgId }),
  };
}

describe("two users in one company over /mcp", () => {
  it("keeps each member's draft and write budget separate", async () => {
    const { ownerToken, colleagueToken } = await sameCompanyPair("Two Drafts");

    // The owner uses all 20 write calls allowed in this minute.
    for (let i = 0; i < 20; i += 1) {
      const added = await callTool(
        ownerToken,
        "add_to_draft",
        {
          items: [{ product_name: "Owner Product", quantity: 1 }],
        },
        i + 1,
      );
      expect(resultOf(added).isError).toBeUndefined();
    }
    const blocked = await callTool(
      ownerToken,
      "add_to_draft",
      { items: [{ product_name: "Owner Product", quantity: 1 }] },
      21,
    );
    expect(resultOf(blocked).isError).toBe(true);
    expect(textOf(blocked)).toMatch(/429 Too Many Requests/);

    // The colleague still has their own write budget, even in the same company.
    const colleagueAdded = await callTool(
      colleagueToken,
      "add_to_draft",
      { items: [{ product_name: "Colleague Product", quantity: 2 }] },
      1,
    );
    expect(draftOf(colleagueAdded)?.items).toEqual([
      { productName: "Colleague Product", quantity: 2 },
    ]);

    // Each user's Durable Object holds only their own draft.
    expect(draftOf(await callTool(ownerToken, "view_draft", {}, 2))?.items).toEqual(
      [{ productName: "Owner Product", quantity: 20 }],
    );
    expect(
      draftOf(await callTool(colleagueToken, "view_draft", {}, 2))?.items,
    ).toEqual([{ productName: "Colleague Product", quantity: 2 }]);
  });

  it("refuses a colleague's confirmation state and token inside the same company", async () => {
    const { ownerToken, colleagueToken } =
      await sameCompanyPair("Two Confirmations");

    await callTool(ownerToken, "add_to_draft", {
      items: [{ product_name: "Owner Product", quantity: 1 }],
    });
    await callTool(colleagueToken, "add_to_draft", {
      items: [{ product_name: "Colleague Product", quantity: 1 }],
    });

    // Form elicitation: the sealed requestState is bound to the owner, not
    // just the company.
    const prompt = resultOf(await modernCall(ownerToken, "clear_draft", {}));
    expect(prompt.resultType).toBe("input_required");
    expect(typeof prompt.requestState).toBe("string");

    const colleagueRetry = await modernCall(
      colleagueToken,
      "clear_draft",
      {},
      {
        requestState: prompt.requestState,
        inputResponses: accepted("CLEAR"),
        id: 2,
      },
    );
    expect(resultOf(colleagueRetry).isError).toBe(true);
    expect(textOf(colleagueRetry)).toContain(
      "not valid for this company, user, tool and arguments",
    );

    // Two-call fallback: the sealed token is bound the same way.
    const fallback = resultOf(await callTool(ownerToken, "clear_draft", {}, 3));
    const confirmationToken = fallback.structuredContent
      ?.confirmationToken as string;
    expect(confirmationToken).toBeTruthy();

    const colleagueReplay = await callTool(
      colleagueToken,
      "clear_draft",
      { confirmation_token: confirmationToken },
      4,
    );
    expect(resultOf(colleagueReplay).isError).toBe(true);
    expect(textOf(colleagueReplay)).toContain(
      "not valid for this company, user, tool and arguments",
    );

    // Nothing was cleared by either attempt.
    expect(draftOf(await callTool(ownerToken, "view_draft", {}, 5))?.items).toEqual(
      [{ productName: "Owner Product", quantity: 1 }],
    );
    expect(
      draftOf(await callTool(colleagueToken, "view_draft", {}, 5))?.items,
    ).toEqual([{ productName: "Colleague Product", quantity: 1 }]);

    // The owner's own token works and clears only the owner's draft.
    const cleared = await callTool(
      ownerToken,
      "clear_draft",
      { confirmation_token: confirmationToken },
      6,
    );
    expect(resultOf(cleared).isError).toBeUndefined();
    expect(resultOf(cleared).structuredContent).toMatchObject({ cleared: true });
    expect(draftOf(await callTool(ownerToken, "view_draft", {}, 7))).toBeNull();
    expect(
      draftOf(await callTool(colleagueToken, "view_draft", {}, 7))?.items,
    ).toEqual([{ productName: "Colleague Product", quantity: 1 }]);
  });
});

describe.skipIf(!__HAS_DEV_BRANCH__)(
  "two users sharing one company database",
  () => {
    it("both read the same company order while keeping their own drafts", async () => {
      const { owner, ownerToken, colleagueToken } =
        await sameCompanyPair("Two Readers");
      const suffix = crypto.randomUUID().slice(0, 8).toLowerCase();
      const customerName = `Two User Customer ${suffix}`;
      const productName = `Two User Product ${suffix}`;
      const orderId = `TWO-${suffix}`;
      const tenant: Tenant = {
        userId: owner.id,
        orgId: owner.orgId,
        role: "admin",
        tier: "shared",
        databaseBinding: null,
      };

      try {
        await withTenant(
          env,
          tenant,
          async (client, orgId) => {
            const customerId = crypto.randomUUID();
            const categoryId = crypto.randomUUID();
            const productId = crypto.randomUUID();
            await client.query(
              "INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1,$2,$3,$4,$5)",
              [
                orgId,
                customerId,
                customerName,
                `two-${suffix}@example.com`,
                "Test City",
              ],
            );
            await client.query(
              "INSERT INTO categories (org_id, category_id, name) VALUES ($1,$2,$3)",
              [orgId, categoryId, `${productName} category`],
            );
            await client.query(
              "INSERT INTO products (org_id, product_id, name, category_id, list_price) VALUES ($1,$2,$3,$4,$5)",
              [orgId, productId, productName, categoryId, 55],
            );
            await client.query(
              "INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1,$2,$3,$4)",
              [orgId, orderId, "2026-03-10", customerId],
            );
            await client.query(
              "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1,$2,$3,$4,$5)",
              [orgId, orderId, productId, 1, 55],
            );
          },
          { readOnly: false },
        );

        // Both members of the company see the company's shared order data.
        for (const token of [ownerToken, colleagueToken]) {
          const response = await callTool(token, "list_orders", {});
          expect(resultOf(response).isError, textOf(response)).toBeUndefined();
          const orders = (
            response.body.result.structuredContent as {
              orders?: Array<{
                orderId: string;
                customer: string;
                total: number;
              }>;
            }
          ).orders;
          expect(orders).toContainEqual(
            expect.objectContaining({
              orderId,
              customer: customerName,
              total: 55,
            }),
          );
        }

        // But a draft is still private to the person who built it.
        await callTool(ownerToken, "add_to_draft", {
          items: [{ product_name: productName, quantity: 1 }],
        });
        expect(
          draftOf(await callTool(colleagueToken, "view_draft", {})),
        ).toBeNull();
      } finally {
        await withTenant(
          env,
          tenant,
          async (client, orgId) => {
            await client.query("DELETE FROM order_items WHERE org_id = $1", [
              orgId,
            ]);
            await client.query("DELETE FROM orders WHERE org_id = $1", [orgId]);
            await client.query("DELETE FROM products WHERE org_id = $1", [
              orgId,
            ]);
            await client.query("DELETE FROM categories WHERE org_id = $1", [
              orgId,
            ]);
            await client.query("DELETE FROM customers WHERE org_id = $1", [
              orgId,
            ]);
          },
          { readOnly: false },
        ).catch(() => {});
      }
    }, 60_000);
  },
);
