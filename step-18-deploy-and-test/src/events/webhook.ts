import type { WebhookSubscription } from "./state";
import type { EventOccurrence } from "./schema";
import { validateWebhookUrl } from "./url";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/**
 * Standard Webhooks signing: HMAC-SHA256 over id.timestamp.body.
 * The secret is the client's `whsec_` value, so its base64 part is decoded
 * before use and the `v1,` prefix is included in the header value.
 */
export async function webhookSignature(
  secret: string,
  webhookId: string,
  timestampSeconds: number,
  body: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    base64ToBytes(secret.slice("whsec_".length)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signed = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${webhookId}.${timestampSeconds}.${body}`),
  );
  return `v1,${bytesToBase64(new Uint8Array(signed))}`;
}

/** How long one webhook POST may take before it counts as a failure. */
export const WEBHOOK_TIMEOUT_MS = 5_000;

export type WebhookDeliveryResult = {
  ok: boolean;
  retryable: boolean;
  status?: number;
  error?: string;
};

export type WebhookFetch = typeof fetch;

type SignedDeliveryOptions = {
  fetchImpl?: WebhookFetch;
  now?: number;
  timeoutMs?: number;
};

async function postSignedWebhook(
  subscription: Pick<WebhookSubscription, "id" | "url" | "secret">,
  body: Record<string, unknown>,
  options: SignedDeliveryOptions = {},
): Promise<WebhookDeliveryResult> {
  const urlCheck = validateWebhookUrl(subscription.url);
  if (!urlCheck.ok) {
    return {
      ok: false,
      retryable: false,
      error: "invalid_url",
    };
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const timestampSeconds = Math.floor(now / 1000);
  const webhookId = `msg_${crypto.randomUUID().replaceAll("-", "")}`;
  const rawBody = JSON.stringify(body);
  const signature = await webhookSignature(
    subscription.secret,
    webhookId,
    timestampSeconds,
    rawBody,
  );

  try {
    const response = await fetchImpl(urlCheck.url.href, {
      method: "POST",
      // Never follow a redirect: it could point at an internal address.
      redirect: "manual",
      signal: AbortSignal.timeout(options.timeoutMs ?? WEBHOOK_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": String(timestampSeconds),
        "webhook-signature": signature,
        "X-MCP-Subscription-Id": subscription.id,
      },
      body: rawBody,
    });

    if (response.status >= 200 && response.status < 300) {
      return { ok: true, retryable: false, status: response.status };
    }
    if (response.status >= 300 && response.status < 400) {
      return {
        ok: false,
        retryable: false,
        status: response.status,
        error: "redirect_blocked",
      };
    }
    const retryable =
      response.status === 408 ||
      response.status === 425 ||
      response.status === 429 ||
      response.status >= 500;
    return {
      ok: false,
      retryable,
      status: response.status,
      error: response.status >= 500 ? "http_5xx" : "http_4xx",
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : "network_error";
    return {
      ok: false,
      retryable: true,
      error:
        name === "TimeoutError" || name === "AbortError"
          ? "timeout"
          : "connection_refused",
    };
  }
}

/** Deliver one event occurrence to a webhook subscription. */
export async function deliverWebhookEvent(
  subscription: Pick<WebhookSubscription, "id" | "url" | "secret">,
  occurrence: EventOccurrence,
  options: SignedDeliveryOptions = {},
): Promise<WebhookDeliveryResult> {
  return postSignedWebhook(
    subscription,
    {
      eventId: occurrence.eventId,
      name: occurrence.name,
      timestamp: occurrence.timestamp,
      data: occurrence.data,
      cursor: null,
    },
    options,
  );
}

/** Deliver a signed control envelope such as `terminated` or `gap`. */
export async function deliverWebhookControl(
  subscription: Pick<WebhookSubscription, "id" | "url" | "secret">,
  body: Record<string, unknown>,
  options: SignedDeliveryOptions = {},
): Promise<WebhookDeliveryResult> {
  return postSignedWebhook(subscription, body, options);
}
