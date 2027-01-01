/**
 * One request's tenant, and the names derived from it.
 *
 * `userId` and `orgId` come only from the verified access token (and the
 * session it names), never from a tool argument, a header or the model's text.
 * `role` and `tier` are re-read from the database on every request, so a
 * removed member, a demoted admin or a company moved to another tier takes
 * effect on the next call. A token speaks for one company for its whole life:
 * there is no switch-company tool, and the user reconnects to change company.
 */

/** What the caller may do in the company. */
export type TenantRole = "admin" | "member";

/**
 * Map a stored membership role to this server's two roles.
 *
 * Only the two known privileged roles count as admin. Any other or unknown
 * role is treated as a member, so a typo or a future custom role fails closed
 * instead of granting admin.
 */
export function tenantRole(role: string): TenantRole {
	return role === "owner" || role === "admin" ? "admin" : "member";
}

/** Where the company's business rows live. */
export type TenantTier = "shared" | "enterprise";

export type Tenant = {
	userId: string;
	orgId: string;
	role: TenantRole;
	tier: TenantTier;
	/**
	 * The Worker binding that reaches this company's database, from the
	 * tenants table. Null for a shared company, which uses the shared pool.
	 * The router resolves the name through a fixed map; this is never a
	 * connection string.
	 */
	databaseBinding: string | null;
};

/** The service identity used by the scheduled outbox sweeper (no person). */
export const SYSTEM_EVENT_OUTBOX_SWEEPER_ID = "system:event-outbox-sweeper";

/** The service identity used when a report expires because no approval arrived. */
export const SYSTEM_REPORT_EXPIRER_ID = "system:report-expiry";

/**
 * Every company with its routing tier, for background sweeps that have no
 * signed-in user behind them (the event outbox retry schedule).
 *
 * This is the only place outside the router that reads the tier vocabulary;
 * callers get a plain Tenant and still go through withTenant, so row-level
 * security and per-company database routing stay intact. The only caller is
 * the scheduled outbox sweeper, which runs under its own least-scope service
 * identity and only reads/marks event_outbox rows; it never acts as a member
 * or calls user-facing tools.
 */
export async function listAllTenants(db: D1Database): Promise<Tenant[]> {
	const { results } = await db
		.prepare(
			`SELECT o.id AS orgId, t.tier AS tier, t.database_binding AS databaseBinding
			   FROM organization o
			   LEFT JOIN tenants t ON t.org_id = o.id`,
		)
		.all<{
			orgId: string;
			tier: string | null;
			databaseBinding: string | null;
		}>();
	return results.map((row) => {
		const enterprise = row.tier === "enterprise";
		return {
			userId: SYSTEM_EVENT_OUTBOX_SWEEPER_ID,
			orgId: row.orgId,
			role: "member" as const,
			tier: enterprise ? ("enterprise" as const) : ("shared" as const),
			databaseBinding: enterprise ? (row.databaseBinding ?? null) : null,
		};
	});
}

type MemberRow = {
	id: string;
	role: string;
	name: string;
	email: string;
};

type MembershipRow = {
	role: string;
	tier: string | null;
	databaseBinding: string | null;
};

function stringClaim(
	claims: Record<string, unknown>,
	...names: string[]
): string | undefined {
	for (const name of names) {
		const value = claims[name];
		if (typeof value === "string" && value.length > 0) return value;
	}
	return undefined;
}

/**
 * Resolve the tenant from verified token claims.
 *
 * The company is read from the token when it carries one (an organization
 * claim), otherwise from the session the token names (`sid`). Whichever it is,
 * membership and role are then checked in D1. A token that names a company the
 * user does not belong to resolves to null instead of falling back to another
 * company.
 *
 * `tier` defaults to shared when the company has no tenants row: a missing row
 * must never send a company to a dedicated database by accident. The binding
 * name is returned only for an enterprise company; the router validates it
 * against a fixed map before opening a connection.
 */
export async function resolveTenant(
	db: D1Database,
	claims: Record<string, unknown>,
): Promise<Tenant | null> {
	const userId = typeof claims.sub === "string" ? claims.sub : undefined;
	if (!userId) return null;

	const fromToken = stringClaim(
		claims,
		"activeOrganizationId",
		"org_id",
		"organizationId",
		"org",
	);
	const fromSession =
		fromToken || typeof claims.sid !== "string"
			? undefined
			: await activeOrganization(db, claims.sid);
	const orgId = fromToken ?? fromSession;

	// Fail closed: no company named by the token or its session means no
	// tenant. Guessing the user's first membership would be wrong as soon as
	// someone belongs to two companies.
	if (!orgId) return null;

	// One query answers both questions: is this person still a member, and
	// which tier is the company on? The LEFT JOIN keeps a company with no
	// tenants row on the shared tier.
	const membership = await db
		.prepare(
			`SELECT m.role AS role, t.tier AS tier, t.database_binding AS databaseBinding
			   FROM member m
			   LEFT JOIN tenants t ON t.org_id = m.organizationId
			  WHERE m.userId = ? AND m.organizationId = ?
			  LIMIT 1`,
		)
		.bind(userId, orgId)
		.first<MembershipRow>();

	if (!membership) return null;

	// Only the two known privileged roles count as admin; anything else is a
	// member, so a typo or a future custom role fails closed.
	const isEnterprise = membership.tier === "enterprise";

	return {
		userId,
		orgId,
		role: tenantRole(membership.role),
		// The CHECK constraint allows only the two tiers, but a value that is
		// not enterprise is still treated as shared rather than trusted.
		tier: isEnterprise ? "enterprise" : "shared",
		// Only an enterprise company may name a binding. Returning it for a
		// shared company would let a bad row send it somewhere unexpected.
		databaseBinding: isEnterprise
			? (membership.databaseBinding ?? null)
			: null,
	};
}

/** The company the token's session last chose, if the token carries no claim. */
async function activeOrganization(
	db: D1Database,
	sessionId: string,
): Promise<string | undefined> {
	const session = await db
		.prepare(
			"SELECT activeOrganizationId FROM session WHERE id = ? OR token = ? LIMIT 1",
		)
		.bind(sessionId, sessionId)
		.first<{ activeOrganizationId: string | null }>();

	return session?.activeOrganizationId ?? undefined;
}

/** Everyone in one company, with their role. Auth data, so it comes from D1. */
export async function listCompanyMembers(
	db: D1Database,
	orgId: string,
): Promise<MemberRow[]> {
	const { results } = await db
		.prepare(
			`SELECT u.id, m.role, u.name, u.email
			   FROM member m
			   JOIN user u ON u.id = m.userId
			  WHERE m.organizationId = ?
			  ORDER BY m.createdAt`,
		)
		.bind(orgId)
		.all<MemberRow>();

	return results;
}

/**
 * A key part must be a stable identifier, not free text: letters, digits, dot,
 * underscore and hyphen only. Rejecting `:` stops one part from pretending to
 * be another part of the key, and keeps `org:<orgId>` a real prefix rather than
 * something a caller can forge.
 */
const KEY_PART = /^[A-Za-z0-9._-]+$/;

function keyPart(value: string, name: string): string {
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`${name} must be a non-empty string`);
	}
	if (!KEY_PART.test(value)) {
		throw new Error(
			`${name} may only contain letters, digits, dot, underscore and hyphen`,
		);
	}
	return value;
}

/**
 * A Workers KV key that belongs to one company.
 *
 * Every key in shared storage starts with the company, so two companies can
 * never read the same entry: `tenantKey(ctx, "settings")` is
 * `org:<orgId>:settings`. Never build a key by hand; a bare `"settings"` is
 * the bug this helper exists to prevent (book lesson 18.12).
 */
export function tenantKey(ctx: Tenant, ...parts: string[]): string {
	const prefix = `org:${keyPart(ctx.orgId, "orgId")}`;
	if (parts.length === 0) return prefix;
	return `${prefix}:${parts
		.map((part, index) => keyPart(part, `tenantKey part ${index + 1}`))
		.join(":")}`;
}

/**
 * A Durable Object name for one company's state.
 *
 * Per-user state (a draft, a rate limit) is named with both the company and the
 * person, so one person's object can never be reached with another person's
 * name. Company-wide state uses the company alone. Both are built from the
 * verified context, never from tool input.
 */
export function tenantObjectName(
	ctx: Tenant,
	scope: "user" | "company" = "user",
): string {
	const company = `org:${keyPart(ctx.orgId, "orgId")}`;
	return scope === "company"
		? company
		: `${company}:user:${keyPart(ctx.userId, "userId")}`;
}

/**
 * The company and user carried with background work.
 *
 * A queue message, Workflow run, task or event can be handled long after the
 * request that started it. The handler re-checks this envelope against the
 * database before each consequential action, because membership and role can
 * change while the work waits. `requestId` is generated by the server, not by
 * the client, so it names the request that started the work.
 */
export type TenantEnvelope = {
	orgId: string;
	userId: string;
	requestId: string;
};

/** Build a tenant envelope for one piece of background work. */
export function tenantEnvelope(
	ctx: Tenant,
	requestId: string,
): TenantEnvelope {
	if (typeof requestId !== "string" || requestId.length === 0) {
		throw new Error("requestId must be a non-empty string");
	}
	if (requestId.length > 200) {
		throw new Error("requestId must be 200 characters or fewer");
	}

	return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

/**
 * Resolve a company's database routing for scheduled work that has no signed-in
 * user behind it. The caller passes a fixed service identity constant and gets
 * a tenant with only the routing context it needs; the service identity is
 * recorded in the tenant so logs and tests can tell it apart from a person.
 */
export async function resolveServiceTenant(
	db: D1Database,
	orgId: string,
	serviceUserId: string,
): Promise<Tenant> {
	if (!serviceUserId.startsWith("system:")) {
		throw new Error("A service tenant needs a system: identity.");
	}
	const company = await db
		.prepare(
			`SELECT tier, database_binding AS databaseBinding
			   FROM tenants
			  WHERE org_id = ?
			  LIMIT 1`,
		)
		.bind(orgId)
		.first<{ tier: string | null; databaseBinding: string | null }>();
	const isEnterprise = company?.tier === "enterprise";
	return {
		userId: serviceUserId,
		orgId,
		role: "member",
		tier: isEnterprise ? "enterprise" : "shared",
		databaseBinding: isEnterprise
			? (company?.databaseBinding ?? null)
			: null,
	};
}

/**
 * Roles allowed to run order imports. Members can already call create_order,
 * so an import allows the same company members; an unknown role fails closed.
 */
export function canImportOrders(role: string): boolean {
	return role === "owner" || role === "admin" || role === "member";
}

/**
 * Whether a stored membership role may perform background work that acts for a
 * person (imports, reports, events). Unknown or restricted roles fail closed;
 * the concrete action still re-checks the specific role it needs (for example
 * an admin approver) before the consequential write.
 */
export function canActInBackground(role: string): boolean {
	return canImportOrders(role);
}

export type BackgroundTenant = {
	tenant: Tenant;
	allowed: boolean;
	refusalReason: string | null;
};

/**
 * Resolve the company and user carried by a queue message's tenant envelope.
 *
 * The envelope was written by the server from a verified token, but the work
 * can run long after that request. Membership and role are therefore re-read
 * from D1 here, right before the consumer acts, so a user removed or demoted
 * since starting the import is refused. The company's current database binding
 * is read fresh too, so the router reaches the right database. When the user is
 * no longer a member, a routing tenant is still returned so the consumer can
 * mark the import refused instead of leaving it unfinished forever.
 */
export async function resolveBackgroundTenant(
	db: D1Database,
	envelope: TenantEnvelope,
): Promise<BackgroundTenant> {
	const membership = await db
		.prepare(
			`SELECT m.role AS role, t.tier AS tier, t.database_binding AS databaseBinding
			   FROM member m
			   LEFT JOIN tenants t ON t.org_id = m.organizationId
			  WHERE m.userId = ? AND m.organizationId = ?
			  LIMIT 1`,
		)
		.bind(envelope.userId, envelope.orgId)
		.first<MembershipRow>();

	if (membership) {
		const isEnterprise = membership.tier === "enterprise";
		const tenant: Tenant = {
			userId: envelope.userId,
			orgId: envelope.orgId,
			role: tenantRole(membership.role),
			tier: isEnterprise ? "enterprise" : "shared",
			databaseBinding: isEnterprise
				? (membership.databaseBinding ?? null)
				: null,
		};
		const allowed = canActInBackground(membership.role);
		return {
			tenant,
			allowed,
			refusalReason: allowed
				? null
				: "Your role no longer permits this background action.",
		};
	}

	const company = await db
		.prepare(
			`SELECT tier, database_binding AS databaseBinding
			   FROM tenants
			  WHERE org_id = ?
			  LIMIT 1`,
		)
		.bind(envelope.orgId)
		.first<{ tier: string | null; databaseBinding: string | null }>();
	const isEnterprise = company?.tier === "enterprise";

	return {
		tenant: {
			userId: envelope.userId,
			orgId: envelope.orgId,
			role: "member",
			tier: isEnterprise ? "enterprise" : "shared",
			databaseBinding: isEnterprise
				? (company?.databaseBinding ?? null)
				: null,
		},
		allowed: false,
		refusalReason: "You are no longer a member of this company.",
	};
}

export type PublishAuthority = {
	allowed: boolean;
	reason: string | null;
};

/**
 * Re-check the two people involved in publishing a report, fresh from D1.
 *
 * Called inside the publish step right before the report row changes to
 * published: the approver must still be an admin (owner/admin, as in
 * tenantRole) of the same company, and the starter must still be a member.
 * A removed or demoted person takes effect immediately; an unknown role fails
 * closed as a non-admin.
 */
export async function checkReportPublishAuthority(
	db: D1Database,
	input: {
		orgId: string;
		starterUserId: string;
		approverUserId: string;
	},
): Promise<PublishAuthority> {
	const approver = await db
		.prepare(
			`SELECT role
			   FROM member
			  WHERE organizationId = ?
			    AND userId = ?
			  LIMIT 1`,
		)
		.bind(input.orgId, input.approverUserId)
		.first<{ role: string }>();

	if (!approver) {
		return {
			allowed: false,
			reason: "The approver is no longer a member of this company.",
		};
	}
	if (tenantRole(approver.role) !== "admin") {
		return {
			allowed: false,
			reason: "The approver is no longer an admin of this company.",
		};
	}

	const starter = await db
		.prepare(
			`SELECT role
			   FROM member
			  WHERE organizationId = ?
			    AND userId = ?
			  LIMIT 1`,
		)
		.bind(input.orgId, input.starterUserId)
		.first<{ role: string }>();

	if (!starter) {
		return {
			allowed: false,
			reason: "The report's starter is no longer a member of this company.",
		};
	}
	if (!canActInBackground(starter.role)) {
		return {
			allowed: false,
			reason: "The report's starter no longer has a role permitted to run reports.",
		};
	}

	return { allowed: true, reason: null };
}
