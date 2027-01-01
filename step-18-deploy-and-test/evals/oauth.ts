/**
 * Obtain an MCP access token for the eval run through the server's own OAuth
 * flow, using a dedicated eval user's email and password.
 *
 * The script signs the eval user in (or signs them up the first time and lets
 * Better Auth create their company), registers a public OAuth client, completes
 * PKCE authorization with consent, and exchanges the code for a token. It uses
 * only web-standard APIs so the same code runs in Node and in the Workers
 * runtime tests.
 */

export type FetchLike = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

export type AcquireTokenOptions = {
	/** Public origin of the deployed server, such as https://example.workers.dev. */
	baseUrl: string;
	/** The protected resource URL, such as https://example.workers.dev/mcp. */
	mcpUrl: string;
	email: string;
	password: string;
	scopes?: readonly string[];
	redirectUri?: string;
	fetchImpl?: FetchLike;
};

export type AcquiredToken = {
	accessToken: string;
	clientId: string;
	scope: string;
	/** True when this run signed the eval user up (first run only). */
	signedUp: boolean;
};

const DEFAULT_SCOPES = ["mcp:read"] as const;
const DEFAULT_REDIRECT_URI = "http://localhost:53682/callback";

function toBase64Url(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function randomToken(bytes = 32): string {
	const buffer = new Uint8Array(bytes);
	crypto.getRandomValues(buffer);
	return toBase64Url(buffer);
}

async function pkceChallenge(verifier: string): Promise<string> {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(verifier),
	);
	return toBase64Url(new Uint8Array(digest));
}

function cookiesFrom(response: Response): string[] {
	const headers = response.headers as Headers & {
		getSetCookie?: () => string[];
	};
	const raw =
		typeof headers.getSetCookie === "function"
			? headers.getSetCookie()
			: response.headers.get("set-cookie")
				? [response.headers.get("set-cookie") as string]
				: [];
	return raw.map((cookie) => cookie.split(";")[0].trim()).filter(Boolean);
}

function mergeCookies(existing: string[], next: string[]): string[] {
	const byName = new Map<string, string>();
	for (const cookie of [...existing, ...next]) {
		const name = cookie.split("=")[0];
		if (name) byName.set(name, cookie);
	}
	return [...byName.values()];
}

async function responseDetail(response: Response): Promise<string> {
	let text = "";
	try {
		text = await response.text();
	} catch {
		text = "";
	}
	return `${response.status} ${response.statusText}${text ? `: ${text.slice(0, 300)}` : ""}`;
}

function locationOf(response: Response): string | null {
	if (response.status < 300 || response.status >= 400) return null;
	return response.headers.get("location");
}

function codeFromRedirect(
	location: string,
	baseUrl: string,
	redirectUri: string,
): string | null {
	const target = new URL(location, baseUrl);
	const expected = new URL(redirectUri);
	if (
		target.origin !== expected.origin ||
		target.pathname !== expected.pathname
	) {
		return null;
	}
	const error = target.searchParams.get("error");
	if (error) {
		throw new Error(
			`OAuth authorize failed: ${error} ${target.searchParams.get("error_description") ?? ""}`.trim(),
		);
	}
	return target.searchParams.get("code");
}

/**
 * Sign the eval user in, or create them on first use, and return the session
 * cookie header. The page origin header matches the server's trusted origin.
 */
async function signInOrSignUp(
	options: AcquireTokenOptions,
	fetchImpl: FetchLike,
): Promise<{ cookie: string; signedUp: boolean }> {
	const { baseUrl, email, password } = options;
	const headers = {
		"content-type": "application/json",
		origin: baseUrl,
	};

	const signIn = await fetchImpl(`${baseUrl}/api/auth/sign-in/email`, {
		method: "POST",
		headers,
		body: JSON.stringify({ email, password }),
	});
	let cookies = cookiesFrom(signIn);
	if (signIn.ok && cookies.length > 0) {
		return { cookie: cookies.join("; "), signedUp: false };
	}

	// A first run has no account yet. Sign-up creates the user and their
	// personal company through Better Auth's database hook.
	const signUp = await fetchImpl(`${baseUrl}/api/auth/sign-up/email`, {
		method: "POST",
		headers,
		body: JSON.stringify({
			name: "Stockroom Eval User",
			email,
			password,
		}),
	});
	const signUpCookies = cookiesFrom(signUp);
	cookies = mergeCookies(cookies, signUpCookies);
	if (!signUp.ok || cookies.length === 0) {
		throw new Error(
			`Could not sign in (${await responseDetail(signIn)}) or sign up (${await responseDetail(signUp)}) the eval user ${email}. Check EVAL_USER_EMAIL and EVAL_USER_PASSWORD.`,
		);
	}
	return { cookie: cookies.join("; "), signedUp: true };
}

async function registerClient(
	options: AcquireTokenOptions,
	fetchImpl: FetchLike,
): Promise<{ clientId: string; tokenEndpointAuthMethod: string }> {
	const { baseUrl, redirectUri } = options;
	const scopes = options.scopes ?? DEFAULT_SCOPES;
	const response = await fetchImpl(`${baseUrl}/api/auth/oauth2/register`, {
		method: "POST",
		headers: {
			"content-type": "application/json",
			origin: baseUrl,
			accept: "application/json",
		},
		body: JSON.stringify({
			client_name: "learn-mcp-evals",
			application_type: "native",
			redirect_uris: [redirectUri],
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
			scope: scopes.join(" "),
		}),
	});
	if (!response.ok) {
		throw new Error(
			`OAuth client registration failed (${await responseDetail(response)}).`,
		);
	}
	const body = (await response.json()) as {
		client_id?: string;
		token_endpoint_auth_method?: string;
	};
	if (!body.client_id) {
		throw new Error(
			"OAuth client registration returned no client_id.",
		);
	}
	return {
		clientId: body.client_id,
		tokenEndpointAuthMethod:
			body.token_endpoint_auth_method ?? "none",
	};
}

/**
 * Acquire an access token with the given scopes. The returned token is bound
 * to the MCP resource URL and to the eval user's active company.
 */
export async function acquireAccessToken(
	options: AcquireTokenOptions,
): Promise<AcquiredToken> {
	const fetchImpl = options.fetchImpl ?? fetch;
	const scopes = options.scopes ?? DEFAULT_SCOPES;
	const redirectUri = options.redirectUri ?? DEFAULT_REDIRECT_URI;
	const resolved: AcquireTokenOptions = {
		...options,
		scopes,
		redirectUri,
	};

	const { cookie, signedUp } = await signInOrSignUp(resolved, fetchImpl);
	let cookies = cookie.split("; ");
	const { clientId } = await registerClient(resolved, fetchImpl);

	const verifier = randomToken(48);
	const challenge = await pkceChallenge(verifier);
	const state = randomToken(16);
	const authorizeUrl = new URL(`${options.baseUrl}/api/auth/oauth2/authorize`);
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", clientId);
	authorizeUrl.searchParams.set("redirect_uri", redirectUri);
	authorizeUrl.searchParams.set("scope", scopes.join(" "));
	authorizeUrl.searchParams.set("state", state);
	authorizeUrl.searchParams.set("code_challenge", challenge);
	authorizeUrl.searchParams.set("code_challenge_method", "S256");
	authorizeUrl.searchParams.set("resource", options.mcpUrl);

	let current = authorizeUrl;
	let code: string | null = null;
	let consentQuery: string | null = null;

	// Follow the authorize redirect chain. The server either redirects straight
	// to the callback (already consented) or stops at its /consent page, which
	// the script then accepts through the consent endpoint. Better Auth returns
	// the redirect as a Location header, or as `{ redirect: true, url }` JSON
	// when the request accepts JSON.
	for (let hop = 0; hop < 6; hop += 1) {
		const response = await fetchImpl(current.href, {
			method: "GET",
			headers: {
				cookie: cookies.join("; "),
				accept: "text/html,application/json",
			},
			redirect: "manual",
		});
		cookies = mergeCookies(cookies, cookiesFrom(response));

		let target = locationOf(response);
		if (!target && response.ok) {
			const contentType = response.headers.get("content-type") ?? "";
			if (contentType.includes("application/json")) {
				const body = (await response.json()) as {
					redirect?: boolean;
					url?: string;
				};
				if (typeof body.url === "string") target = body.url;
			}
		}

		if (target) {
			const found = codeFromRedirect(
				target,
				options.baseUrl,
				redirectUri,
			);
			if (found) {
				code = found;
				break;
			}
			const next = new URL(target, current);
			if (next.pathname === "/consent") {
				consentQuery = next.search.replace(/^\?/, "");
				break;
			}
			if (
				next.pathname === "/sign-in" ||
				next.pathname === "/choose-company"
			) {
				throw new Error(
					`OAuth authorize stopped at ${next.pathname}; the eval user could not sign in automatically.`,
				);
			}
			current = next;
			continue;
		}

		if (response.ok) {
			throw new Error(
				`OAuth authorize returned ${response.status} at ${current.pathname} without a redirect.`,
			);
		}

		throw new Error(
			`OAuth authorize failed (${await responseDetail(response)}) at ${current.pathname}.`,
		);
	}

	if (!code && consentQuery !== null) {
		const consent = await fetchImpl(
			`${options.baseUrl}/api/auth/oauth2/consent`,
			{
				method: "POST",
				headers: {
					"content-type": "application/json",
					origin: options.baseUrl,
					cookie: cookies.join("; "),
					accept: "application/json",
				},
				body: JSON.stringify({ accept: true, oauth_query: consentQuery }),
				redirect: "manual",
			},
		);
		cookies = mergeCookies(cookies, cookiesFrom(consent));
		const location = locationOf(consent);
		if (location) {
			code = codeFromRedirect(
				location,
				options.baseUrl,
				redirectUri,
			);
		}
		if (!code && consent.ok) {
			const contentType = consent.headers.get("content-type") ?? "";
			if (contentType.includes("application/json")) {
				const body = (await consent.json()) as { url?: string };
				if (body.url) {
					code = codeFromRedirect(
						body.url,
						options.baseUrl,
						redirectUri,
					);
				}
			}
		}
		if (!code) {
			throw new Error(
				`OAuth consent did not return an authorization code (${await responseDetail(consent)}).`,
			);
		}
	}

	if (!code) {
		throw new Error("OAuth authorize did not return an authorization code.");
	}

	const tokenResponse = await fetchImpl(
		`${options.baseUrl}/api/auth/oauth2/token`,
		{
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				origin: options.baseUrl,
				accept: "application/json",
			},
			body: new URLSearchParams({
				grant_type: "authorization_code",
				code,
				redirect_uri: redirectUri,
				client_id: clientId,
				code_verifier: verifier,
			}).toString(),
		},
	);
	if (!tokenResponse.ok) {
		throw new Error(
			`OAuth token exchange failed (${await responseDetail(tokenResponse)}).`,
		);
	}
	const tokenBody = (await tokenResponse.json()) as {
		access_token?: string;
		scope?: string;
	};
	if (!tokenBody.access_token) {
		throw new Error("OAuth token response contained no access_token.");
	}
	return {
		accessToken: tokenBody.access_token,
		clientId,
		scope: tokenBody.scope ?? scopes.join(" "),
		signedUp,
	};
}
