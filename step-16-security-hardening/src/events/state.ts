import { DurableObject, exports } from "cloudflare:workers";
import { tenantObjectName, type Tenant } from "../tenant";
import {
  isEventName,
  type EventName,
  type EventSubscriptionArguments,
} from "./schema";
import { validateWebhookUrl } from "./url";

/**
 * One company's event subscriptions and threshold state.
 *
 * Named `org:<orgId>` through tenantObjectName(tenant, "company"), built from
 * the verified company and never from tool input. One object per company keeps
 * fan-out for company-wide events in one place and keeps the "last threshold
 * sent" record company-wide; the trade-off is recorded in NOTES.md.
 */

export const SUBSCRIPTION_PREFIX = "sub:";
export const THRESHOLD_PREFIX = "threshold:";
export const WEBHOOK_TTL_DEFAULT_MS = 60 * 60 * 1000;
export const WEBHOOK_TTL_MAX_MS = 24 * 60 * 60 * 1000;
export const WEBHOOK_TTL_MIN_MS = 60 * 1000;

export type WebhookSubscription = {
  /** Server-derived id, stable for (userId, url, eventName, arguments). */
  id: string;
  userId: string;
  eventName: EventName;
  arguments: EventSubscriptionArguments;
  url: string;
  /** Standard Webhooks secret supplied by the client (`whsec_...`). */
  secret: string;
  createdAt: number;
  refreshBefore: number | null;
  active: boolean;
  lastDeliveryAt: number | null;
  lastError: string | null;
};

export type UpsertWebhookSubscriptionInput = {
  userId: string;
  eventName: string;
  arguments?: Record<string, unknown>;
  url: string;
  secret: string;
  ttlMs?: number | null;
};

export type UpsertWebhookSubscriptionResult =
  | { ok: true; subscription: WebhookSubscription; refreshed: boolean }
  | { ok: false; error: string };

function canonicalArguments(value: unknown): EventSubscriptionArguments {
  // Both events currently accept empty arguments only; keep this helper ready
  // for future filters while rejecting anything unknown.
  if (value === undefined || value === null) return {};
  const parsed = value as Record<string, unknown>;
  if (typeof parsed !== "object" || Array.isArray(parsed) || Object.keys(parsed).length > 0) {
    throw new Error("Unsupported subscription arguments.");
  }
  return {};
}

async function subscriptionId(
  userId: string,
  url: string,
  eventName: EventName,
  args: EventSubscriptionArguments,
): Promise<string> {
  const payload = JSON.stringify([userId, url, eventName, args]);
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(payload),
  );
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sub_${hex.slice(0, 32)}`;
}

export function validWebhookSecret(secret: string): boolean {
  if (!secret.startsWith("whsec_")) return false;
  const encoded = secret.slice("whsec_".length);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  try {
    const binary = atob(encoded);
    return binary.length >= 24 && binary.length <= 64;
  } catch {
    return false;
  }
}

export class EventsState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
  }

  async identity(): Promise<{ name: string | null; id: string }> {
    return {
      name: this.ctx.id.name ?? null,
      id: this.ctx.id.toString(),
    };
  }

  /**
   * Create or refresh a webhook subscription. Refreshing the same
   * (user, url, event, arguments) keeps the same id and resets its TTL.
   */
  async upsertWebhookSubscription(
    input: UpsertWebhookSubscriptionInput,
  ): Promise<UpsertWebhookSubscriptionResult> {
    if (!isEventName(input.eventName)) {
      return { ok: false, error: `Unknown event type: ${input.eventName}` };
    }
    if (typeof input.userId !== "string" || input.userId.length === 0) {
      return { ok: false, error: "A subscription needs a signed-in user." };
    }
    const urlCheck = validateWebhookUrl(input.url);
    if (!urlCheck.ok) {
      return { ok: false, error: urlCheck.reason };
    }
    if (!validWebhookSecret(input.secret)) {
      return {
        ok: false,
        error:
          "Webhook secret must be whsec_ followed by base64 of 24 to 64 random bytes.",
      };
    }

    let args: EventSubscriptionArguments;
    try {
      args = canonicalArguments(input.arguments);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : "Invalid arguments.",
      };
    }

    const now = Date.now();
    const suggested =
      input.ttlMs === null || input.ttlMs === undefined
        ? WEBHOOK_TTL_DEFAULT_MS
        : input.ttlMs;
    if (!Number.isFinite(suggested) || suggested <= 0) {
      return { ok: false, error: "ttlMs must be a positive number or null." };
    }
    const ttl = Math.min(
      WEBHOOK_TTL_MAX_MS,
      Math.max(WEBHOOK_TTL_MIN_MS, Math.trunc(suggested)),
    );
    const id = await subscriptionId(
      input.userId,
      urlCheck.url.href,
      input.eventName,
      args,
    );

    return this.ctx.storage.transaction(async (txn) => {
      const existing = await txn.get<WebhookSubscription>(
        `${SUBSCRIPTION_PREFIX}${id}`,
      );
      const subscription: WebhookSubscription = {
        id,
        userId: input.userId,
        eventName: input.eventName as EventName,
        arguments: args,
        url: urlCheck.url.href,
        secret: input.secret,
        createdAt: existing?.createdAt ?? now,
        refreshBefore: now + ttl,
        active: true,
        lastDeliveryAt: existing?.lastDeliveryAt ?? null,
        lastError: null,
      };
      await txn.put(`${SUBSCRIPTION_PREFIX}${id}`, subscription);
      return { ok: true as const, subscription, refreshed: Boolean(existing) };
    });
  }

  /** Remove one webhook subscription by its subscription key. */
  async removeWebhookSubscription(input: {
    userId: string;
    eventName: string;
    arguments?: Record<string, unknown>;
    url: string;
  }): Promise<boolean> {
    if (!isEventName(input.eventName)) return false;
    const urlCheck = validateWebhookUrl(input.url);
    if (!urlCheck.ok) return false;
    let args: EventSubscriptionArguments;
    try {
      args = canonicalArguments(input.arguments);
    } catch {
      return false;
    }
    const id = await subscriptionId(
      input.userId,
      urlCheck.url.href,
      input.eventName,
      args,
    );
    return this.ctx.storage.transaction(async (txn) => {
      const key = `${SUBSCRIPTION_PREFIX}${id}`;
      const existing = await txn.get<WebhookSubscription>(key);
      if (!existing) return false;
      await txn.delete(key);
      return true;
    });
  }

  async removeSubscriptionById(id: string): Promise<boolean> {
    return this.ctx.storage.transaction(async (txn) => {
      const key = `${SUBSCRIPTION_PREFIX}${id}`;
      const existing = await txn.get<WebhookSubscription>(key);
      if (!existing) return false;
      await txn.delete(key);
      return true;
    });
  }

  /**
   * All non-expired webhook subscriptions for this company, optionally
   * narrowed to one event type. Expired entries are pruned as they are seen.
   */
  async listWebhookSubscriptions(
    eventName?: EventName,
  ): Promise<WebhookSubscription[]> {
    const now = Date.now();
    const entries = await this.ctx.storage.list<WebhookSubscription>({
      prefix: SUBSCRIPTION_PREFIX,
    });
    const subscriptions: WebhookSubscription[] = [];
    const expired: string[] = [];
    for (const [key, value] of entries) {
      if (!value || typeof value !== "object") continue;
      if (value.refreshBefore !== null && value.refreshBefore <= now) {
        expired.push(key);
        continue;
      }
      if (!isEventName(value.eventName)) continue;
      if (eventName && value.eventName !== eventName) continue;
      subscriptions.push(value);
    }
    if (expired.length > 0) {
      await this.ctx.storage.delete(expired);
    }
    return subscriptions;
  }

  async recordDeliveryResult(
    id: string,
    result: { ok: boolean; error?: string | null },
  ): Promise<void> {
    await this.ctx.storage.transaction(async (txn) => {
      const key = `${SUBSCRIPTION_PREFIX}${id}`;
      const existing = await txn.get<WebhookSubscription>(key);
      if (!existing) return;
      existing.lastDeliveryAt = Date.now();
      existing.lastError = result.ok ? null : (result.error ?? "delivery_failed");
      await txn.put(key, existing);
    });
  }

  /** The last threshold recorded as sent for one YYYY-MM month. */
  async getLastThresholdSent(month: string): Promise<number | null> {
    const stored = await this.ctx.storage.get<{
      month: string;
      threshold: number;
      sentAt: number;
    }>(`${THRESHOLD_PREFIX}${month}`);
    return stored?.threshold ?? null;
  }

  /**
   * Record that a threshold event for this month was sent. Returns whether
   * this is the first record at or above that threshold; the outbox's unique
   * constraint remains the transactional source of truth.
   */
  async recordThresholdSent(
    month: string,
    threshold: number,
  ): Promise<{ month: string; threshold: number; first: boolean }> {
    return this.ctx.storage.transaction(async (txn) => {
      const key = `${THRESHOLD_PREFIX}${month}`;
      const existing = await txn.get<{
        month: string;
        threshold: number;
        sentAt: number;
      }>(key);
      const first = !existing || existing.threshold < threshold;
      if (first) {
        await txn.put(key, {
          month,
          threshold,
          sentAt: Date.now(),
        });
      }
      return {
        month,
        threshold: first ? threshold : existing!.threshold,
        first,
      };
    });
  }
}

export function eventsStateName(tenant: Tenant): string {
  return tenantObjectName(tenant, "company");
}

type WorkerExports = {
  EventsState: DurableObjectNamespace<EventsState>;
};

function eventsStateBinding(): DurableObjectNamespace<EventsState> {
  return (exports as unknown as WorkerExports).EventsState;
}

/** Get the company-scoped events object for this verified tenant. */
export function eventsStateFor(tenant: Tenant): DurableObjectStub<EventsState> {
  const binding = eventsStateBinding();
  const id = binding.idFromName(eventsStateName(tenant));
  return binding.get(id);
}
