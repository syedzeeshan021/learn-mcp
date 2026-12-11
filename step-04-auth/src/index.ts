import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { createAuth, mcpResource, type AuthEnv } from "./auth";
import { consentPage, signInPage } from "./pages";
import { createServer } from "./server";
import { resolveTenant, type Tenant } from "./tenant";

/**
 * Created once per Worker isolate, when the module first loads.
 *
 * The handler holds no request data. For every request it calls
 * createServer() from src/server.ts, which builds a new MCP server and
 * registers the tools, resources and prompts, then answers that one request.
 *
 * The tenant arrives in `authInfo.extra.props`, set by the protected /mcp
 * route below after it verified the token and re-checked membership.
 *
 * The handler also owns the `subscriptions/listen` bus. Its `notify` controls
 * publish change events to every open listen stream in this isolate, so the
 * server gets them and can announce a new or deleted note resource.
 */
const mcpHandler = createMcpHandler((context) => {
	const tenant = context.authInfo?.extra?.props as Tenant | undefined;
	if (!tenant) {
		throw new Error("MCP request reached the handler without a tenant");
	}
	return createServer(tenant, mcpHandler.notify);
});

/**
 * Better Auth's view of this request's origin.
 *
 * Locally the server runs on Vite's port, not the deployed URL, so the
 * request's own origin is used there. Everywhere else the configured URL is
 * the canonical one.
 */
/**
 * Origins allowed to make browser requests to this server: our own origin,
 * the MCP clients' web origins, and localhost for development.
 */
function isAllowedOrigin(origin: string, env: Env): boolean {
	try {
		const url = new URL(origin);
		const ownHost = new URL(env.BETTER_AUTH_URL).hostname;
		const host = url.hostname;
		const isLocal = host === "localhost" || host === "127.0.0.1";

		return (
			(url.protocol === "https:" || isLocal) &&
			(host === ownHost || host === "claude.ai" || host === "chatgpt.com" || isLocal)
		);
	} catch {
		return false;
	}
}

/** CORS headers for one request, with the origin echoed only if allowed. */
function corsHeaders(request: Request, env: Env): Headers {
	const headers = new Headers({ Vary: "Origin" });
	const origin = request.headers.get("Origin");

	if (origin && isAllowedOrigin(origin, env)) {
		headers.set("Access-Control-Allow-Origin", origin);
	}

	return headers;
}

/**
 * Add CORS headers to a response. The MCP handler applies its own CORS to the
 * requests it answers, but the auth challenge is returned before it runs, and
 * browser-based clients cannot read a 401 without these headers.
 */
function withCors(response: Response, request: Request, env: Env): Response {
	const headers = new Headers(response.headers);
	for (const [name, value] of corsHeaders(request, env)) {
		headers.set(name, value);
	}
	if (!headers.has("Access-Control-Expose-Headers")) {
		headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
	}

	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers,
	});
}

function authEnv(url: URL, env: Env): AuthEnv {
	const isLocal =
		url.hostname === "localhost" || url.hostname === "127.0.0.1";

	return {
		AUTH_DB: env.AUTH_DB,
		BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
		BETTER_AUTH_URL: isLocal ? url.origin : env.BETTER_AUTH_URL,
	};
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		const { pathname } = url;

		// CORS preflight: answer it before any auth check, or a browser-based
		// client never sends the real request.
		if (request.method === "OPTIONS") {
			const headers = corsHeaders(request, env);

			if (headers.has("Access-Control-Allow-Origin")) {
				headers.set(
					"Access-Control-Allow-Methods",
					"GET, POST, DELETE, OPTIONS",
				);
				headers.set(
					"Access-Control-Allow-Headers",
					request.headers.get("Access-Control-Request-Headers") ??
						"Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Method, Mcp-Session-Id",
				);
				headers.set("Access-Control-Expose-Headers", "WWW-Authenticate");
				headers.set("Access-Control-Max-Age", "86400");
			}

			return new Response(null, { status: 204, headers });
		}

		// Better Auth owns its endpoints and the OAuth discovery documents
		// that MCP clients look for after a 401.
		// The browser pages the OAuth flow redirects to.
		if (pathname === "/sign-in") return signInPage();
		if (pathname === "/consent") return consentPage();

		const isAuthPath =
			pathname === "/api/auth" || pathname.startsWith("/api/auth/");
		const isDiscoveryPath =
			pathname === "/.well-known" || pathname.startsWith("/.well-known/");

		if (isAuthPath || isDiscoveryPath) {
			return createAuth(authEnv(url, env)).handler(request);
		}

		if (pathname === "/mcp") {
			const config = authEnv(url, env);
			const auth = createAuth(config);

			// requireMcpAuth verifies the Bearer token (signature, issuer,
			// audience, expiry) and answers 401 with the discovery challenge
			// when it is missing or invalid.
			const response = await requireMcpAuth(
				auth,
				async (mcpRequest, claims) => {
					const tenant = await resolveTenant(env.AUTH_DB, claims);

					if (!tenant) {
						return Response.json(
							{
								error: "forbidden",
								error_description:
									"No company membership for this user.",
							},
							{ status: 403 },
						);
					}

					const token =
						mcpRequest.headers
							.get("authorization")
							?.replace(/^Bearer\s+/i, "") ?? "";

					return mcpHandler.fetch(mcpRequest, {
						authInfo: {
							token,
							clientId:
								typeof claims.azp === "string" ? claims.azp : "unknown",
							scopes:
								typeof claims.scope === "string"
									? claims.scope.split(" ")
									: [],
							expiresAt:
								typeof claims.exp === "number" ? claims.exp : undefined,
							// Only our resolved tenant travels here. Never log it.
							extra: { props: tenant },
						},
					});
				},
				{ resource: mcpResource(config) },
			)(request);

			return withCors(response, request, env);
		}

		return mcpHandler(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
