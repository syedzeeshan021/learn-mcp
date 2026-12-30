import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/server";
import { env as workerEnv } from "cloudflare:workers";
import { mcpResource, sharedAuth, type AuthEnv } from "./auth";
import { MCP_SCOPES, parseScopes, SCOPES } from "./scopes";
import {
  auditResultFromResponse,
  inspectMcpRequest,
  recordToolCallAudit,
  type AuditResult,
} from "./audit";
import { logToolCall, withSpan } from "./observability";
import { consumeRateLimit, rateLimitMessage } from "./rate-limit";
import { safeErrorForLog } from "./redaction";
import { chooseCompanyResponse, safeNext } from "./company-picker";
import { handleEventQueueBatch } from "./events/consumer";
import { EVENT_DLQ_NAME, EVENT_QUEUE_NAME } from "./events/messages";
import { flushPendingOutboxForAllTenants } from "./events/outbox";
import { handleQueueBatch } from "./imports/consumer";
import { invitationResponse } from "./invitation-route";
import { consentPage, signInPage, signOutPage } from "./pages";
import { createServer } from "./server";
import {
	ssoDeleteResponse,
	ssoLandingResponse,
	ssoRegisterResponse,
	ssoSettingsResponse,
	ssoStartResponse,
} from "./sso";
import { resolveTenant, type Tenant } from "./tenant";

// Exported as a Durable Object class; cloudflare.config.ts declares its
// `exports.UserState` entry with SQLite storage.
export { UserState } from "./user-state";
// Company-scoped event subscriptions and threshold state.
export { EventsState } from "./events/state";

// Exported as the generate_sales_report Workflow; cloudflare.config.ts
// declares it with exports.workflow() and binds it for this Worker's tools.
export { GenerateSalesReportWorkflow } from "./reports/workflow";

/**
 * Created once per Worker isolate, when the module first loads.
 *
 * The handler holds no request data. For every request it calls
 * createServer() from src/server.ts, which builds a new MCP server and
 * registers the tools, then answers that one request.
 *
 * The tenant arrives in `authInfo.extra.props`, set by the protected /mcp
 * route below after it verified the token and re-checked membership.
 */
const mcpHandler = createMcpHandler(
	(context) => {
		const tenant = context.authInfo?.extra?.props as Tenant | undefined;
		if (!tenant) {
			throw new Error("MCP request reached the handler without a tenant");
		}
		return createServer(tenant);
	},
	{
		// The handler checks the browser Origin header against this list
		// (DNS-rebinding protection). The MCP hosts the bootcamp tests in send
		// a browser Origin; keep localhost for local development and Inspector.
		allowedOriginHostnames: [
			"claude.ai",
			"claude.com",
			"chatgpt.com",
			"chat.openai.com",
			"localhost",
			"127.0.0.1",
			"[::1]",
		],
	},
);

// Start building the shared auth instance during Worker startup, from the
// startup CPU budget, rather than inside the first request. Creating it runs
// every Better Auth plugin's setup, which is more CPU than the Free plan's
// 10 ms per-request limit allows on a cold isolate. The instance is keyed by
// its configuration, so localhost requests below still get their own.
sharedAuth({
	AUTH_DB: workerEnv.AUTH_DB,
	BETTER_AUTH_SECRET: workerEnv.BETTER_AUTH_SECRET,
	BETTER_AUTH_URL: workerEnv.BETTER_AUTH_URL,
	SSO_TRUSTED_ORIGINS: workerEnv.SSO_TRUSTED_ORIGINS,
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
			(host === ownHost ||
				host === "claude.ai" ||
				host === "claude.com" ||
				host === "chatgpt.com" ||
				host === "chat.openai.com" ||
				isLocal)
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
		SSO_TRUSTED_ORIGINS: env.SSO_TRUSTED_ORIGINS,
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
		// The browser pages the OAuth flow redirects to, and the page an
		// invited person uses to join a company with a signed-in session.
		if (pathname === "/sign-in") return withCors(signInPage(), request, env);
		if (pathname === "/consent") return withCors(consentPage(), request, env);
		if (pathname === "/sign-out") {
			const config = authEnv(url, env);
			const auth = sharedAuth(config);

			if (request.method === "GET") {
				const session = await auth.api.getSession({ headers: request.headers });
				return withCors(
					signOutPage({
						email: session?.user.email ?? null,
						next: safeNext(url.searchParams.get("next")),
					}),
					request,
					env,
				);
			}

			if (request.method !== "POST") {
				return new Response("Method not allowed", { status: 405 });
			}

			const form = await request.formData().catch(() => undefined);
			const next = safeNext(form?.get("next"));
			const headers = new Headers({
				location: next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in",
				"cache-control": "no-store",
			});
			const result = await auth.api.signOut({
				headers: request.headers,
				returnHeaders: true,
			});
			for (const cookie of result.headers.getSetCookie()) {
				headers.append("set-cookie", cookie);
			}
			return withCors(new Response(null, { status: 303, headers }), request, env);
		}
		if (pathname === "/choose-company") {
			const config = authEnv(url, env);
			return withCors(
				await chooseCompanyResponse(
					request,
					sharedAuth(config),
					env.AUTH_DB,
					url,
				),
				request,
				env,
			);
		}
		if (pathname === "/accept-invitation") {
			const config = authEnv(url, env);
			return withCors(
				await invitationResponse(request, url, sharedAuth(config)),
				request,
				env,
			);
		}

		// Company single sign-on. /sso is the admin's settings page; the
		// sign-in page starts a sign-in here, and the provider returns to the
		// landing route, which makes the provider's company active.
		if (pathname === "/sso") {
			const config = authEnv(url, env);
			return withCors(
				await ssoSettingsResponse(
					request,
					sharedAuth(config),
					env.AUTH_DB,
					config.BETTER_AUTH_URL,
					url,
				),
				request,
				env,
			);
		}

		if (pathname === "/sso/register") {
			if (request.method !== "POST") {
				return new Response("Method not allowed", { status: 405 });
			}
			const config = authEnv(url, env);
			return withCors(
				await ssoRegisterResponse(
					request,
					sharedAuth(config),
					env.AUTH_DB,
					config.BETTER_AUTH_URL,
				),
				request,
				env,
			);
		}

		if (pathname === "/sso/delete") {
			if (request.method !== "POST") {
				return new Response("Method not allowed", { status: 405 });
			}
			const config = authEnv(url, env);
			return withCors(
				await ssoDeleteResponse(
					request,
					sharedAuth(config),
					env.AUTH_DB,
					config.BETTER_AUTH_URL,
				),
				request,
				env,
			);
		}

		if (pathname === "/sso/start") {
			const config = authEnv(url, env);
			return withCors(
				await ssoStartResponse(
					request,
					sharedAuth(config),
					env.AUTH_DB,
					config.BETTER_AUTH_URL,
				),
				request,
				env,
			);
		}

		if (pathname === "/sso/landing") {
			const config = authEnv(url, env);
			return withCors(
				await ssoLandingResponse(
					request,
					url,
					sharedAuth(config),
					env.AUTH_DB,
				),
				request,
				env,
			);
		}

		const isAuthPath =
			pathname === "/api/auth" || pathname.startsWith("/api/auth/");
		const isDiscoveryPath =
			pathname === "/.well-known" || pathname.startsWith("/.well-known/");

		if (isAuthPath || isDiscoveryPath) {
			return withCors(
				await sharedAuth(authEnv(url, env)).handler(request),
				request,
				env,
			);
		}

		if (pathname === "/mcp") {
			const config = authEnv(url, env);
			const auth = sharedAuth(config);

			// requireMcpAuth verifies the Bearer token's signature, issuer,
			// audience (this server's /mcp URL) and expiry. Every request needs
			// the baseline read scope; write/admin tools step up to their own
			// scope through the per-tool requireScopes checks.
			const resource = new URL(mcpResource(config));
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

					// Inspect the JSON-RPC body once for the audit log and for rate
					// limits on extension methods, resources and skills. Tool calls
					// enforce their own read/write/embedding limit inside the tool
					// handler so they still return an MCP tool error result.
					const requestBody = await mcpRequest
						.clone()
						.json()
						.catch(() => undefined);
					const inspected = inspectMcpRequest(requestBody);
					const rawRequestId =
						typeof requestBody === "object" &&
						requestBody !== null &&
						"id" in requestBody
							? (requestBody as { id?: unknown }).id
							: undefined;
					const requestId =
						typeof rawRequestId === "string" ||
						typeof rawRequestId === "number"
							? rawRequestId
							: null;

					if (inspected?.rateLimit) {
						try {
							const limited = await consumeRateLimit(
								tenant,
								inspected.rateLimit,
							);
							if (!limited.ok) {
								const message = rateLimitMessage(
									inspected.rateLimit,
									limited,
								);
								return Response.json(
									{
										jsonrpc: "2.0",
										id: requestId,
										error: { code: -32029, message },
									},
									{
										status: 429,
										headers: {
											"Retry-After": String(limited.retryAfterSeconds),
											"Cache-Control": "no-store",
										},
									},
								);
							}
						} catch (error) {
							console.warn(
								"Rate limit check failed:",
								safeErrorForLog(error),
							);
							return Response.json(
								{
									jsonrpc: "2.0",
									id: requestId,
									error: {
										code: -32603,
										message:
											"Could not check the request rate limit; retry once.",
									},
								},
								{ status: 503, headers: { "Cache-Control": "no-store" } },
							);
						}
					}

					const toolName = inspected?.toolName ?? "unknown";
					const startedAt = performance.now();
					const invokeHandler = () =>
						mcpHandler.fetch(mcpRequest, {
							authInfo: {
								token,
								clientId:
									typeof claims.azp === "string" ? claims.azp : "unknown",
								scopes: parseScopes(claims.scope),
								expiresAt:
									typeof claims.exp === "number" ? claims.exp : undefined,
								resource,
								resourceMetadataUrl:
									getOAuthProtectedResourceMetadataUrl(resource),
								// Only our resolved tenant travels here.
								extra: { props: tenant },
							},
						});
					const mcpResponse =
						inspected?.method === "tools/call"
							? await withSpan(
									"mcp.tool.call",
									{
										"mcp.tool.name": toolName,
										"tenant.org_id": tenant.orgId,
										"enduser.id": tenant.userId,
									},
									invokeHandler,
								)
							: await invokeHandler();
					const durationMs = performance.now() - startedAt;

					if (inspected?.method === "tools/call") {
						let outcome: AuditResult = "error";
						try {
							outcome = auditResultFromResponse(
								mcpResponse.status,
								mcpResponse.headers.get("content-type") ?? "",
								await mcpResponse.clone().text(),
							);
							await recordToolCallAudit(env.AUTH_DB, tenant, {
								toolName,
								result: outcome,
							});
						} catch (error) {
							// Audit trouble must never turn a completed tool action into
							// an apparent failure. The warning contains no request data.
							console.warn(
								"Tool call audit write failed:",
								safeErrorForLog(error, [
									env.BETTER_AUTH_SECRET,
									env.REQUEST_STATE_SECRET,
								]),
							);
						}
						// One structured JSON line per tool call: opaque IDs, duration,
						// outcome and error category only. Never arguments or results.
						logToolCall({
							tool: toolName,
							orgId: tenant.orgId,
							userId: tenant.userId,
							requestId,
							durationMs,
							result: outcome,
						});
					}

					return mcpResponse;
				},
				{
					resource: mcpResource(config),
					requiredScopes: [SCOPES.read],
					// Some clients (including ChatGPT's custom connector) only
					// request the scopes named in the first 401 challenge and do
					// not step up on a later 403. Name all MCP scopes upfront so
					// they can be granted at connect time; each tool still
					// enforces its own scope and the database role.
					challengeScopes: [...MCP_SCOPES],
				},
			)(request);

			return withCors(response, request, env);
		}

		// Only /mcp is an MCP endpoint. Do not hand an unknown path to the
		// stateless handler without the token gate above.
		return withCors(
			Response.json(
				{
					error: "not_found",
					error_description: "Unknown endpoint. Use POST /mcp.",
				},
				{ status: 404 },
			),
			request,
			env,
		);
	},

	async queue(batch, env) {
		await withSpan(
			"queue.consume",
			{
				"messaging.system": "cloudflare_queues",
				"messaging.destination.name": batch.queue,
				"messaging.batch.message_count": batch.messages.length,
			},
			async () => {
				if (
					batch.queue === EVENT_QUEUE_NAME ||
					batch.queue === EVENT_DLQ_NAME
				) {
					await handleEventQueueBatch(batch, env);
					return;
				}
				await handleQueueBatch(batch, env);
			},
		);
	},

	async scheduled(_controller, env, ctx) {
		// Retry outbox rows whose post-commit queue send failed.
		ctx.waitUntil(
			flushPendingOutboxForAllTenants(env).catch((error) => {
				console.warn(
					`Event outbox sweep failed (${error instanceof Error ? error.name : "unknown error"}).`,
				);
			}),
		);
	},
} satisfies ExportedHandler<Env>;
