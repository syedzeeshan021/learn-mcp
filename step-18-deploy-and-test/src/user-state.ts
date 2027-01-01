import { DurableObject, exports } from "cloudflare:workers";
import { tenantObjectName, type Tenant } from "./tenant";

const DRAFT_KEY = "draft";
const WRITE_LIMIT_KEY = "write-limit";
const READ_LIMIT_KEY = "read-limit";
const EMBEDDING_LIMIT_KEY = "embedding-limit";
export const MAX_DRAFT_ITEMS = 20;
export const MAX_DRAFT_QUANTITY = 1000;
export const WRITE_LIMIT_MAX = 20;
export const WRITE_LIMIT_WINDOW_MS = 60_000;
export const READ_LIMIT_MAX = 120;
export const READ_LIMIT_WINDOW_MS = 60_000;
export const EMBEDDING_LIMIT_MAX = 20;
export const EMBEDDING_LIMIT_WINDOW_MS = 60_000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export type DraftItem = {
  productName: string;
  quantity: number;
};

export type Draft = {
  draftId: string;
  customerEmail: string | null;
  orderDate: string | null;
  items: DraftItem[];
  createdAt: number;
  updatedAt: number;
};

export type AddToDraftInput = {
  customerEmail?: string;
  orderDate?: string;
  items?: DraftItem[];
};

export type ClearDraftResult = {
  cleared: boolean;
  draftId: string | null;
};

export type AddToDraftResult =
  | { ok: true; draft: Draft }
  | { ok: false; error: string };

export type WriteLimitResult =
  | { ok: true; remaining: number; limit: number }
  | {
      ok: false;
      retryAfterSeconds: number;
      retryAt: number;
      limit: number;
    };

export type RateLimitResult = WriteLimitResult;

/**
 * One signed-in user's small, strongly consistent state.
 *
 * Each object is named `org:<orgId>:user:<userId>` by tenantObjectName(), built
 * from the company and user in the verified token. It is created lazily on
 * first access and survives Worker restarts because its data lives in the
 * object's private storage, not in a Worker isolate. Draft orders and the
 * write-tool rate limit will live here; business records stay in Neon.
 */
export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  /**
   * The object name and ID Cloudflare routed this call to, for diagnostics and
   * tests. The name is set because callers use `idFromName()`.
   */
  async identity(): Promise<{ name: string | null; id: string }> {
    return {
      name: this.ctx.id.name ?? null,
      id: this.ctx.id.toString(),
    };
  }

  /** The user's current draft order, or null when they have none. */
  async getDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>(DRAFT_KEY)) ?? null;
  }

  /**
   * Set draft fields and add product lines atomically.
   *
   * Adding a product already in the draft increases its quantity, so building
   * an order over several messages works the way a person expects. The whole
   * change is one storage transaction: a validation failure changes nothing.
   *
   * Validation failures return `{ ok: false, error }` instead of throwing,
   * because an error thrown across a Durable Object RPC loses its class and
   * becomes a generic internal error. Only storage failures throw.
   */
  async addToDraft(input: AddToDraftInput): Promise<AddToDraftResult> {
    if (
      input.customerEmail === undefined &&
      input.orderDate === undefined &&
      (input.items === undefined || input.items.length === 0)
    ) {
      return {
        ok: false,
        error: "Provide customer_email, order_date or at least one item.",
      };
    }

    return this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<Draft>(DRAFT_KEY);
      const now = Date.now();
      const items = existing
        ? existing.items.map((item) => ({ ...item }))
        : [];

      const incomingItems = input.items ?? [];
      if (incomingItems.length > MAX_DRAFT_ITEMS) {
        return {
          ok: false,
          error: `At most ${MAX_DRAFT_ITEMS} product lines can be added at once.`,
        };
      }
      for (const incoming of incomingItems) {
        const productName = incoming.productName.trim();
        if (!productName) {
          return { ok: false, error: "A product name cannot be empty." };
        }
        if (productName.length > 120) {
          return {
            ok: false,
            error: "A product name cannot be longer than 120 characters.",
          };
        }
        if (/[\u0000-\u001F\u007F]/.test(productName)) {
          return {
            ok: false,
            error: "A product name cannot contain control characters.",
          };
        }
        if (
          !Number.isInteger(incoming.quantity) ||
          incoming.quantity < 1 ||
          incoming.quantity > MAX_DRAFT_QUANTITY
        ) {
          return {
            ok: false,
            error: `Quantity for "${productName}" must be a whole number from 1 to ${MAX_DRAFT_QUANTITY}.`,
          };
        }

        const found = items.find((item) => item.productName === productName);
        if (found) {
          const quantity = found.quantity + incoming.quantity;
          if (quantity > MAX_DRAFT_QUANTITY) {
            return {
              ok: false,
              error: `The draft would have ${quantity} of "${productName}", above the ${MAX_DRAFT_QUANTITY} limit for one product.`,
            };
          }
          found.quantity = quantity;
        } else {
          if (items.length >= MAX_DRAFT_ITEMS) {
            return {
              ok: false,
              error: `The draft already has ${MAX_DRAFT_ITEMS} product lines, the most one order can have. Clear the draft to start again.`,
            };
          }
          items.push({ productName, quantity: incoming.quantity });
        }
      }

      if (
        input.customerEmail !== undefined &&
        (input.customerEmail.length > 254 ||
          !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.customerEmail))
      ) {
        return { ok: false, error: "The customer email is not valid." };
      }
      if (
        input.orderDate !== undefined &&
        (!/^\d{4}-\d{2}-\d{2}$/.test(input.orderDate) ||
          Number.isNaN(Date.parse(`${input.orderDate}T00:00:00Z`)) ||
          new Date(`${input.orderDate}T00:00:00Z`)
            .toISOString()
            .slice(0, 10) !== input.orderDate)
      ) {
        return {
          ok: false,
          error: "The order date must be a valid date in YYYY-MM-DD format.",
        };
      }

      const draft: Draft = {
        draftId: existing?.draftId ?? crypto.randomUUID(),
        customerEmail:
          input.customerEmail ?? existing?.customerEmail ?? null,
        orderDate: input.orderDate ?? existing?.orderDate ?? null,
        items,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      };

      await txn.put(DRAFT_KEY, draft);
      // One alarm per object: touching the draft moves the single alarm to
      // 24 hours after this latest change.
      await txn.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
      return { ok: true as const, draft };
    });
  }

  /**
   * Reserve one call in a rolling window for this user.
   *
   * A rolling window of accepted call timestamps gives an exact limit per
   * minute. Because all calls for this user reach this one object and the
   * read-modify-write is one storage transaction, two simultaneous calls
   * cannot both take the same last slot. Each bucket has its own key so a
   * burst of reads cannot consume the write budget (or the embedding budget).
   */
  private async consumeWindow(
    key: string,
    max: number,
    windowMs: number,
  ): Promise<RateLimitResult> {
    return this.ctx.storage.transaction(async (txn) => {
      const now = Date.now();
      const cutoff = now - windowMs;
      const stored = (await txn.get<number[]>(key)) ?? [];
      const recent = stored.filter(
        (timestamp) =>
          typeof timestamp === "number" &&
          timestamp > cutoff &&
          timestamp <= now,
      );

      if (recent.length >= max) {
        const oldest = Math.min(...recent);
        const retryAt = oldest + windowMs;
        // Keep the pruned list so old timestamps do not accumulate.
        await txn.put(key, recent);
        return {
          ok: false as const,
          retryAfterSeconds: Math.max(
            1,
            Math.ceil((retryAt - now) / 1000),
          ),
          retryAt,
          limit: max,
        };
      }

      recent.push(now);
      await txn.put(key, recent);
      return {
        ok: true as const,
        remaining: max - recent.length,
        limit: max,
      };
    });
  }

  /** Reserve one write-tool call for this user (20 per minute). */
  async consumeWrite(): Promise<RateLimitResult> {
    return this.consumeWindow(
      WRITE_LIMIT_KEY,
      WRITE_LIMIT_MAX,
      WRITE_LIMIT_WINDOW_MS,
    );
  }

  /** Reserve one read tool, resource, skill or read extension call (120/min). */
  async consumeRead(): Promise<RateLimitResult> {
    return this.consumeWindow(
      READ_LIMIT_KEY,
      READ_LIMIT_MAX,
      READ_LIMIT_WINDOW_MS,
    );
  }

  /** Reserve one embedding-backed tool call (20 per minute). */
  async consumeEmbedding(): Promise<RateLimitResult> {
    return this.consumeWindow(
      EMBEDDING_LIMIT_KEY,
      EMBEDDING_LIMIT_MAX,
      EMBEDDING_LIMIT_WINDOW_MS,
    );
  }

  /**
   * Delete the draft. Passing an expected id clears only that version, so a
   * submit that finishes late never deletes a newer draft.
   */
  async clearDraft(expectedDraftId?: string): Promise<ClearDraftResult> {
    return this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<Draft>(DRAFT_KEY);
      if (!existing) return { cleared: false, draftId: null };
      if (
        expectedDraftId !== undefined &&
        existing.draftId !== expectedDraftId
      ) {
        return { cleared: false, draftId: existing.draftId };
      }
      await txn.delete(DRAFT_KEY);
      await txn.deleteAlarm();
      return { cleared: true, draftId: existing.draftId };
    });
  }

  /**
   * Runs when the draft's 24-hour alarm fires. Cloudflare may call this at
   * least once, and a draft may have been touched after the alarm was set, so
   * check its age before deleting. A fresh draft gets a new alarm for the rest
   * of its 24 hours.
   */
  async alarm(): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<Draft>(DRAFT_KEY);
      if (!existing) return;

      const expiresAt = existing.updatedAt + DRAFT_TTL_MS;
      if (expiresAt <= Date.now()) {
        await txn.delete(DRAFT_KEY);
      } else {
        await txn.setAlarm(expiresAt);
      }
    });
  }
}

/** The deterministic Durable Object name for one user in one company. */
export function userStateName(tenant: Tenant): string {
  return tenantObjectName(tenant);
}

/**
 * The own-Worker binding exposed by `cloudflare.config.ts`'s `exports` entry.
 *
 * Cloudflare's cf config reaches a Worker's own exported class through the
 * loopback `exports` object from `cloudflare:workers` (the same object the
 * tests use as `exports.default`). The generated global types only infer named
 * exports when the config imports the entrypoint, which would make the config
 * and the generated `Env` type circular here, so this one shape is named
 * locally. The export name must match `exports.UserState` in
 * cloudflare.config.ts.
 */
type WorkerExports = {
  UserState: DurableObjectNamespace<UserState>;
};

function userStateBinding(): DurableObjectNamespace<UserState> {
  return (exports as unknown as WorkerExports).UserState;
}

/**
 * Get the Durable Object for the signed-in user.
 *
 * The tenant comes from the verified token, never from tool input, so a model
 * cannot choose another person's object or another company's copy of the same
 * user ID. `idFromName()` makes every call for this company and user reach the
 * same object, from any Worker copy.
 */
export function userStateFor(tenant: Tenant): DurableObjectStub<UserState> {
  const binding = userStateBinding();
  const id = binding.idFromName(userStateName(tenant));
  return binding.get(id);
}
