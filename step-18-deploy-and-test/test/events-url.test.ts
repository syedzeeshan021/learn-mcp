import { describe, expect, it } from "vitest";
import { validateWebhookUrl } from "../src/events/url";
import { deliverWebhookEvent, webhookSignature } from "../src/events/webhook";

const SECRET = `whsec_${btoa("a".repeat(32))}`;

describe("webhook URL validation", () => {
  it("accepts public https URLs", () => {
    for (const raw of [
      "https://hooks.example.com/events",
      "https://8.8.8.8/hook",
      "https://[2606:4700:4700::1111]/hook",
    ]) {
      expect(validateWebhookUrl(raw), raw).toMatchObject({ ok: true });
    }
  });

  it("rejects non-https, credentials, local names and private literals", () => {
    for (const raw of [
      "http://hooks.example.com/events",
      "ftp://hooks.example.com/events",
      "https://user:pass@hooks.example.com/events",
      "https://localhost/events",
      "https://printer.local/events",
      "https://intranet/events",
      "https://127.0.0.1/events",
      "https://10.0.0.5/events",
      "https://172.16.0.1/events",
      "https://192.168.1.10/events",
      "https://169.254.169.254/events",
      "https://0.0.0.0/events",
      "https://[::1]/events",
      "https://[fc00::1]/events",
      "https://[fe80::1]/events",
      "https://[::ffff:127.0.0.1]/events",
      "not a url",
    ]) {
      expect(validateWebhookUrl(raw), raw).toMatchObject({ ok: false });
    }
  });
});

describe("webhook delivery", () => {
  it("signs the raw body and never follows redirects", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(null, { status: 200 });
    }) as typeof fetch;

    const result = await deliverWebhookEvent(
      {
        id: "sub_test",
        url: "https://hooks.example.com/events",
        secret: SECRET,
      },
      {
        eventId: "order.created:org-1:WEB-1",
        name: "order.created",
        timestamp: "2026-12-27T00:00:00.000Z",
        data: {
          orderId: "WEB-1",
          customerName: "Sana Malik",
          orderDate: "2026-12-27",
          total: 10,
        },
      },
      { fetchImpl: fakeFetch, now: 1_800_000_000_000 },
    );

    expect(result.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.init.redirect).toBe("manual");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["webhook-signature"]).toMatch(/^v1,/);
    expect(headers["webhook-timestamp"]).toBe("1800000000");
    expect(headers["X-MCP-Subscription-Id"]).toBe("sub_test");

    const expected = await webhookSignature(
      SECRET,
      headers["webhook-id"]!,
      1_800_000_000,
      String(call.init.body),
    );
    expect(headers["webhook-signature"]).toBe(expected);
    expect(JSON.parse(String(call.init.body))).toMatchObject({
      eventId: "order.created:org-1:WEB-1",
      name: "order.created",
      cursor: null,
    });
  });

  it("treats a redirect response as a non-retryable failure", async () => {
    const fakeFetch = (async () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/internal" },
      })) as typeof fetch;

    const result = await deliverWebhookEvent(
      {
        id: "sub_test",
        url: "https://hooks.example.com/events",
        secret: SECRET,
      },
      {
        eventId: "evt-1",
        name: "order.created",
        timestamp: "2026-12-27T00:00:00.000Z",
        data: {},
      },
      { fetchImpl: fakeFetch },
    );
    expect(result).toMatchObject({
      ok: false,
      retryable: false,
      error: "redirect_blocked",
    });
  });
});
