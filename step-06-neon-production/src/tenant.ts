/**
 * The caller's identity for one request.
 *
 * `userId` and `orgId` come only from the verified access token (and the
 * session it names), never from a tool argument. `role` is re-read from the
 * membership table on every request, so a removal or demotion takes effect on
 * the next call.
 */
export type Tenant = {
	userId: string;
	orgId: string;
	role: "admin" | "member";
};

type MemberRow = {
	id: string;
	role: string;
	name: string;
	email: string;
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
 * claim), otherwise from the session the token names (`sid`), and only as a
 * last resort from the user's first membership. Whichever it is, membership
 * and role are then checked in D1: a token that names a company the user does
 * not belong to resolves to null instead of falling back.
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

	let orgId = fromToken;

	if (!orgId && typeof claims.sid === "string") {
		const session = await db
			.prepare(
				"SELECT activeOrganizationId FROM session WHERE id = ? OR token = ? LIMIT 1",
			)
			.bind(claims.sid, claims.sid)
			.first<{ activeOrganizationId: string | null }>();
		orgId = session?.activeOrganizationId ?? undefined;
	}

	// Fail closed: no company named by the token or its session means no
	// tenant. Guessing the user's first membership would be wrong as soon as
	// someone belongs to two companies.
	if (!orgId) return null;

	const membership = await db
		.prepare(
			"SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1",
		)
		.bind(userId, orgId)
		.first<{ role: string }>();

	if (!membership) return null;

	// Only the two known privileged roles count as admin. Any other or
	// unknown role is treated as a member, so a typo or a future custom role
	// fails closed instead of granting admin.
	const isAdmin = membership.role === "owner" || membership.role === "admin";

	return {
		userId,
		orgId,
		role: isAdmin ? "admin" : "member",
	};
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
