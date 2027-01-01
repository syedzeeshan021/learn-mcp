/**
 * OAuth scopes this server understands.
 *
 * The OAuth provider advertises these scopes and issues them in access tokens.
 * Each registered tool names the one scope it needs with requireScopes(); the
 * MCP SDK turns a missing scope into an HTTP 403 insufficient_scope challenge.
 * Scope checks answer only "may this client do this kind of operation with
 * this token"; company membership and admin roles are still checked in the
 * database on every request.
 */
export const SCOPES = {
	read: "mcp:read",
	write: "mcp:write",
	admin: "mcp:admin",
} as const;

export type McpScope = (typeof SCOPES)[keyof typeof SCOPES];

/** The scopes that apply to this MCP resource. */
export const MCP_SCOPES = [
	SCOPES.read,
	SCOPES.write,
	SCOPES.admin,
] as const;

/**
 * Scopes accepted by the OAuth provider. The first four are Better Auth's
 * default OAuth/OIDC scopes (kept so OIDC discovery and offline refresh tokens
 * continue to work); the last three are this server's tool scopes. Protected
 * resource metadata filters the OIDC-only scopes out automatically.
 */
export const OAUTH_SCOPES = [
	"openid",
	"profile",
	"email",
	"offline_access",
	...MCP_SCOPES,
] as const;

/** Split a verified token's `scope` claim into individual scope names. */
export function parseScopes(value: unknown): string[] {
	if (typeof value === "string") {
		return value.split(/\s+/).filter(Boolean);
	}
	if (Array.isArray(value)) {
		return value.filter(
			(scope): scope is string =>
				typeof scope === "string" && scope.trim().length > 0,
		);
	}
	return [];
}
