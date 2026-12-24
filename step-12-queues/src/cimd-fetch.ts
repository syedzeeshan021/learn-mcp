import { validateClientIdUrl } from "@better-auth/cimd";

// Redirects a metadata fetch must never follow: a client could point its
// client_id at a public host and bounce us to an internal one.
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch transport for Client ID Metadata Documents on Cloudflare Workers.
 *
 * CIMD asks the transport to resolve a hostname once, reject RFC 6890
 * special-use addresses, pin the resolved address, and refuse redirects.
 * Workers' fetch does not expose DNS, so Cloudflare's network boundary does
 * the resolution and the connection. This transport enforces what the
 * application can: HTTPS only, a public host (validateClientIdUrl), and no
 * redirect following. A 304 is returned to the caller because CIMD
 * revalidates a cached document with If-None-Match.
 */
export async function fetchClientMetadataResource(
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const raw =
		typeof input === "string"
			? input
			: input instanceof URL
				? input.href
				: input.url;
	const url = new URL(raw);

	const problem = validateClientIdUrl(url.href);
	if (problem) {
		throw new Error(`Refusing Client ID Metadata Document fetch: ${problem}`);
	}

	const response = await fetch(url, { ...init, redirect: "manual" });

	if (REDIRECT_STATUSES.has(response.status)) {
		await response.body?.cancel();
		throw new Error(
			`Refusing Client ID Metadata Document redirect (${response.status}) from ${url.origin}`,
		);
	}

	return response;
}
