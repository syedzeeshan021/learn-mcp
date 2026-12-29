import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/cimd-fetch";

const CLIENT_ID_URL = "https://client.example.com/oauth/client.json";

function stubFetch(status: number) {
  const fetch = vi.fn(async () => new Response(null, { status }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Client ID Metadata Document fetcher", () => {
  // A client_id URL is attacker-controlled: a redirect could bounce the
  // server from a public host to an internal one, so every redirect is refused.
  for (const status of [301, 302, 303, 307, 308]) {
    it(`refuses a ${status} redirect instead of following it`, async () => {
      const fetch = stubFetch(status);

      await expect(fetchClientMetadataResource(CLIENT_ID_URL)).rejects.toThrow(
        `${status}`,
      );

      expect(fetch).toHaveBeenCalledWith(
        new URL(CLIENT_ID_URL),
        expect.objectContaining({ redirect: "manual" }),
      );
    });
  }

  // 304 is not a redirect: it answers the plugin's If-None-Match revalidation.
  it("lets 304 Not Modified through so a cached document can be revalidated", async () => {
    stubFetch(304);

    const response = await fetchClientMetadataResource(CLIENT_ID_URL, {
      headers: { "If-None-Match": '"cached-etag"' },
    });

    expect(response.status).toBe(304);
  });

  it("rejects a non-HTTPS URL before making any request", async () => {
    const fetch = stubFetch(200);

    await expect(
      fetchClientMetadataResource("http://client.example.com/oauth/client.json"),
    ).rejects.toThrow();

    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects private, loopback and metadata hosts before making a request", async () => {
    const fetch = stubFetch(200);

    for (const url of [
      "https://127.0.0.1/oauth/client.json",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.5/oauth/client.json",
      "https://[::1]/oauth/client.json",
      "https://localhost/oauth/client.json",
    ]) {
      await expect(fetchClientMetadataResource(url), url).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });
});
