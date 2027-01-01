import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { sso } from "@better-auth/sso";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { OAUTH_SCOPES } from "./scopes";

/** The bindings and variables Better Auth needs from this Worker. */
export type AuthEnv = {
	AUTH_DB: D1Database;
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL: string;
	/**
	 * Comma-separated origins of the identity providers companies may link for
	 * single sign-on. Better Auth fetches discovery, token and key documents
	 * only from an origin listed here (or from this server's own origin).
	 */
	SSO_TRUSTED_ORIGINS?: string;
};

/**
 * The MCP protected-resource identifier: the URL clients connect to.
 * Access tokens are audience-bound to it, and it is published in the
 * protected-resource metadata.
 */
export function mcpResource(env: Pick<AuthEnv, "BETTER_AUTH_URL">): string {
	return new URL("/mcp", env.BETTER_AUTH_URL).href;
}

/**
 * The plugins this server runs, shared by the Worker and by the CLI that
 * generates the database schema (auth.config.ts).
 */
export function authPlugins(env: Pick<AuthEnv, "BETTER_AUTH_URL">) {
	return [
		// Companies (tenants), their members and roles. The person who
		// creates a company is its admin; invited people are members.
		organization({ creatorRole: "admin" }),

		// Per-company single sign-on. A provider is linked to one company,
		// and a person who signs in through it is added to that company as a
		// member. The provider is registered by the company's admin on /sso,
		// never by the public registration endpoint (disabled below).
		sso({
			organizationProvisioning: { defaultRole: "member" },
			// The company's identity provider says whether it verified an
			// address; without this the plugin treats every SSO address as
			// unverified and refuses to link an existing account. Better Auth
			// calls this a weak trust signal, and it is why /sso is an admin
			// page, why one domain belongs to one company, and why
			// /sso/start refuses to link an existing account whose own email
			// is still unverified. A production deployment should instead
			// turn on the plugin's domain verification and check domainVerified
			// before letting anyone sign in.
			trustEmailVerified: true,
		}),

		// Provides the signing keys and the /jwks endpoint that the MCP
		// resource server uses to verify access tokens. The header-setting
		// part is disabled because the MCP plugin issues the tokens.
		jwt({ disableSettingJwtHeader: true }),

		// The OAuth 2.1 authorization server for MCP clients: discovery
		// metadata, authorize/token/consent endpoints, and tokens bound to
		// this server's resource. It already extends oauthProvider(), so a
		// second oauthProvider() plugin would be a duplicate.
		mcp({
			loginPage: "/sign-in",
			consentPage: "/consent",
			resource: mcpResource(env),
			// The scopes the OAuth provider accepts and grants. The provider
			// publishes the resource scopes in protected-resource metadata and
			// each tool enforces its own scope through requireScopes().
			scopes: [...OAUTH_SCOPES],
			// Dynamic Client Registration lets MCP clients register themselves
			// automatically. CIMD is the 2026-07-28 preference, but many clients
			// (including MCP Inspector and Claude) still use DCR. Both switches
			// are needed: without unauthenticated registration the endpoint
			// refuses every client that has no signed-in session, which is
			// every MCP client registering at connect time.
			allowDynamicClientRegistration: true,
			allowUnauthenticatedClientRegistration: true,
		}),

		// Lets clients identify themselves with a URL as their client_id
		// (Client ID Metadata Documents), the 2026-07-28 preference over DCR.
		cimd({
			fetchClientMetadataResource,
			metadataProfile: "mcp-2026-07-28",
		}),
	];
}

/**
 * Build the Better Auth instance for one request.
 *
 * It is created per request because the D1 binding only exists in the
 * request's environment; nothing about the instance is kept in module memory.
 * Request handling uses sharedAuth() below so the setup cost is not paid on
 * every call.
 */
export function createAuth(env: AuthEnv) {
	const auth = betterAuth({
		// Better Auth 1.5+ detects a D1 binding and uses its own SQLite dialect.
		// D1 is for auth data only: users, sessions, OAuth clients and consents.
		database: env.AUTH_DB,

		// Signs sessions, cookies and OAuth state. A Worker secret in
		// production, a git-ignored .dev.vars value locally.
		secret: env.BETTER_AUTH_SECRET,

		// The public origin of this Worker. Better Auth serves its endpoints
		// under /api/auth, and discovery metadata is derived from this URL.
		baseURL: env.BETTER_AUTH_URL,

		// Browser requests from our own pages (sign-in, consent) are trusted.
		// A company's identity provider is an outbound destination, not a
		// browser origin, but Better Auth checks both against this list. The
		// operator opts an IdP in with SSO_TRUSTED_ORIGINS, so an admin cannot
		// make the server fetch any URL by registering a provider.
		trustedOrigins: [
			env.BETTER_AUTH_URL,
			...(env.SSO_TRUSTED_ORIGINS ?? "")
				.split(",")
				.map((origin) => origin.trim())
				.filter(Boolean),
		],

		// Email + password keeps this step to one sign-in method; SSO is the
		// optional extension later in the step.
		emailAndPassword: { enabled: true },

		// A failure that redirects (an SSO callback the provider refuses, an
		// account that cannot be linked) lands on our own page with ?error=...
		// rather than Better Auth's error page or, in production, the home page.
		onAPIError: { errorURL: "/sign-in" },

		// Workers do not receive X-Forwarded-For; Cloudflare sets this header.
		// Without it, every caller shares one rate-limit bucket.
		advanced: {
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},

		// The JWT plugin's /token route must stay off when the OAuth provider
		// issues the tokens (the MCP plugin), so there is one token endpoint.
		// Provider registration is also off as a public endpoint: /sso checks
		// that the caller administers the company and then calls the plugin's
		// API with that company, so a provider can never be registered
		// without an organization.
		disabledPaths: ["/token", "/sso/register"],

		databaseHooks: {
			user: {
				create: {
					// A new user's personal company is created right after the
					// user row: a company (tenant) and an admin membership.
					after: async (user) => {
						await auth.api.createOrganization({
							body: {
								name: `${user.name}'s company`,
								slug: `personal-${user.id}`,
								userId: user.id,
							},
						});

						// The session may already exist by now (sign-up creates it
						// before this hook resolves), and at session-create time
						// there was no membership yet. Point any such session at
						// the new company so the MCP token carries a tenant.
						const membership = await env.AUTH_DB.prepare(
							"SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1",
						)
							.bind(user.id)
							.first<{ organizationId: string }>();

						if (membership) {
							await env.AUTH_DB.prepare(
								"UPDATE session SET activeOrganizationId = ? WHERE userId = ? AND activeOrganizationId IS NULL",
							)
								.bind(membership.organizationId, user.id)
								.run();
						}
					},
				},
			},
			session: {
				create: {
					// Make the user's first company active as soon as a session
					// exists, so the MCP sign-in carries a company from the start.
					before: async (session) => {
						const membership = await env.AUTH_DB.prepare(
							"SELECT organizationId FROM member WHERE userId = ? ORDER BY createdAt LIMIT 1",
						)
							.bind(session.userId)
							.first<{ organizationId: string }>();

						return {
							data: {
								...session,
								activeOrganizationId: membership?.organizationId ?? null,
							},
						};
					},
				},
			},
		},

		plugins: authPlugins(env),
	});

	return auth;
}

/**
 * The auth instance shared by every request in one Worker isolate.
 *
 * Building a Better Auth instance runs every plugin's setup. On the Workers
 * Free plan a request gets 10 ms of CPU, and paying that setup on every request
 * (or on a cold isolate's first one) exceeds it. The instance holds no request
 * data: the D1 binding and configuration are fixed for the isolate, and each
 * call still passes its own request headers. A local dev server on another
 * origin gets its own instance because the key includes the base URL.
 */
const sharedAuthByConfig = new Map<string, ReturnType<typeof createAuth>>();

export function sharedAuth(env: AuthEnv) {
	const key = `${env.BETTER_AUTH_URL}\n${env.SSO_TRUSTED_ORIGINS ?? ""}`;
	let auth = sharedAuthByConfig.get(key);
	if (!auth) {
		auth = createAuth(env);
		sharedAuthByConfig.set(key, auth);
	}
	return auth;
}
