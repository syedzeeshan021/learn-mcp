import { cimd } from "@better-auth/cimd";
import { mcp } from "@better-auth/mcp";
import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { fetchClientMetadataResource } from "./cimd-fetch";

/** The bindings and variables Better Auth needs from this Worker. */
export type AuthEnv = {
	AUTH_DB: D1Database;
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL: string;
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
			// Dynamic Client Registration is the spec's fallback. CIMD is
			// preferred, so DCR stays off unless an older client needs it.
			allowDynamicClientRegistration: false,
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
		trustedOrigins: [env.BETTER_AUTH_URL],

		// Email + password keeps this step to one sign-in method; SSO is the
		// optional extension later in the step.
		emailAndPassword: { enabled: true },

		// Workers do not receive X-Forwarded-For; Cloudflare sets this header.
		// Without it, every caller shares one rate-limit bucket.
		advanced: {
			ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
		},

		// The JWT plugin's /token route must stay off when the OAuth provider
		// issues the tokens (the MCP plugin), so there is one token endpoint.
		disabledPaths: ["/token"],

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
