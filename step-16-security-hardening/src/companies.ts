import type { createAuth } from "./auth";
import { tenantRole, type Tenant, type TenantRole } from "./tenant";

/**
 * The control plane's company tools.
 *
 * Everything here reads or writes Better Auth's own tables in D1: the
 * companies a person belongs to, and the invitations and memberships of one
 * company. Business values stay in Neon (src/company-settings.ts).
 *
 * The organization plugin's HTTP endpoints expect a signed-in browser session.
 * A connector call carries an OAuth token instead, so the tools call the
 * plugin's database adapter with the tenant that was already resolved from
 * that token, and do the admin check themselves. The browser page that accepts
 * an invitation is the one place that has a session, so it uses the plugin's
 * own accept endpoint (src/invitation-route.ts).
 */

type Auth = ReturnType<typeof createAuth>;

/** How long an invitation stays acceptable. */
export const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A refusal the caller can act on: the tool returns its status and message in
 * the 403-style error text instead of throwing an opaque failure.
 */
export class MembershipError extends Error {
	constructor(
		readonly status: number,
		message: string,
	) {
		super(message);
		this.name = "MembershipError";
	}
}

export type CompanySummary = {
	id: string;
	name: string;
	role: TenantRole;
	/** True for the company this connection's token speaks for. */
	current: boolean;
};

type MembershipRow = {
	organizationId: string;
	role: string;
};

type MemberRow = {
	id: string;
	organizationId: string;
	userId: string;
	role: string;
};

type UserRow = {
	id: string;
	email: string;
};

export type Invitation = {
	id: string;
	organizationId: string;
	email: string;
	role: string;
	status: string;
	expiresAt: Date;
	createdAt: Date;
	inviterId: string;
};

/**
 * Every company the signed-in person belongs to.
 *
 * This is the one company-aware read that does not go through the tenant
 * router: it reads D1 membership rows for the person, and each row names its
 * own company. That is safe because the query is scoped by `tenant.userId`,
 * which comes from the verified token, and because it returns only membership
 * data (a name and a role), never a company's business rows.
 */
export async function listMyCompanies(
	db: D1Database,
	tenant: Tenant,
): Promise<CompanySummary[]> {
	const { results } = await db
		.prepare(
			`SELECT o.id AS id, o.name AS name, m.role AS role
			   FROM member m
			   JOIN organization o ON o.id = m.organizationId
			  WHERE m.userId = ?
			  ORDER BY o.name, o.id`,
		)
		.bind(tenant.userId)
		.all<{ id: string; name: string; role: string }>();

	return results.map((row) => ({
		id: row.id,
		name: row.name,
		role: tenantRole(row.role),
		current: row.id === tenant.orgId,
	}));
}

/** One invitation by id, with its dates normalised. */
export async function findInvitation(
	auth: Auth,
	invitationId: string,
): Promise<Invitation | null> {
	const { adapter } = await auth.$context;
	const row = await adapter.findOne<Invitation>({
		model: "invitation",
		where: [{ field: "id", value: invitationId }],
	});

	return row ? normaliseInvitation(row) : null;
}

/** The company's display name, for the acceptance page. */
export async function findCompanyName(
	auth: Auth,
	orgId: string,
): Promise<string | null> {
	const { adapter } = await auth.$context;
	const row = await adapter.findOne<{ name: string }>({
		model: "organization",
		where: [{ field: "id", value: orgId }],
	});

	return row?.name ?? null;
}

/**
 * Create, or refresh, a pending invitation for one address.
 *
 * The caller's admin role has already been checked by the tool. The adapter
 * writes D1 exactly as the plugin's own endpoint would: one invitation row
 * with a role, an expiry and the inviter. No email is sent (there is no mail
 * provider in this step), so the admin shares the returned accept URL.
 *
 * Calling it again for the same address returns the same pending invitation
 * and refreshes its expiry and role, so a lost link does not litter the table.
 */
export async function inviteMember(
	auth: Auth,
	tenant: Tenant,
	email: string,
	role: TenantRole,
): Promise<Invitation> {
	const { adapter } = await auth.$context;
	const address = email.trim().toLowerCase();
	const organizationId = tenant.orgId;

	const user = await adapter.findOne<UserRow>({
		model: "user",
		where: [{ field: "email", value: address }],
	});

	if (user) {
		const membership = await adapter.findOne<MemberRow>({
			model: "member",
			where: [
				{ field: "organizationId", value: organizationId },
				{ field: "userId", value: user.id },
			],
		});

		if (membership) {
			throw new MembershipError(
				409,
				`${address} is already a member of your company.`,
			);
		}
	}

	const pending = await adapter.findOne<Invitation>({
		model: "invitation",
		where: [
			{ field: "organizationId", value: organizationId },
			{ field: "email", value: address },
			{ field: "status", value: "pending" },
		],
	});

	if (pending) {
		const expiresAt = new Date(Date.now() + INVITATION_TTL_MS);
		const refreshed = await adapter.update<Invitation>({
			model: "invitation",
			where: [{ field: "id", value: pending.id }],
			update: { role, expiresAt, inviterId: tenant.userId },
		});

		return normaliseInvitation(refreshed ?? { ...pending, role, expiresAt });
	}

	const created = await adapter.create<Invitation>({
		model: "invitation",
		data: {
			organizationId,
			email: address,
			role,
			status: "pending",
			expiresAt: new Date(Date.now() + INVITATION_TTL_MS),
			createdAt: new Date(),
			inviterId: tenant.userId,
		},
	});

	return normaliseInvitation(created);
}

/**
 * Remove one membership by email.
 *
 * The membership row is the access right: `resolveTenant` re-reads it on every
 * request, so the removed person's next call is refused even though their
 * token is still valid. Their open browser sessions also stop naming this
 * company, so a later sign-in does not land in a company they left.
 *
 * The last admin cannot be removed, because nobody would be left who can
 * change settings or manage members.
 */
export async function removeMemberByEmail(
	auth: Auth,
	tenant: Tenant,
	email: string,
): Promise<{ email: string }> {
	const { adapter } = await auth.$context;
	const address = email.trim().toLowerCase();
	const organizationId = tenant.orgId;

	const user = await adapter.findOne<UserRow>({
		model: "user",
		where: [{ field: "email", value: address }],
	});

	if (!user) {
		throw new MembershipError(404, `No account uses ${address}.`);
	}

	const member = await adapter.findOne<MemberRow>({
		model: "member",
		where: [
			{ field: "organizationId", value: organizationId },
			{ field: "userId", value: user.id },
		],
	});

	if (!member) {
		throw new MembershipError(
			404,
			`${address} is not a member of your company.`,
		);
	}

	if (tenantRole(member.role) === "admin") {
		const members = await adapter.findMany<MemberRow>({
			model: "member",
			where: [{ field: "organizationId", value: organizationId }],
		});
		const admins = members.filter(
			(row) => tenantRole(row.role) === "admin",
		);

		if (admins.length <= 1) {
			throw new MembershipError(
				409,
				`${address} is the company's only admin. Make someone else an admin before removing them.`,
			);
		}
	}

	await adapter.delete({
		model: "member",
		where: [{ field: "id", value: member.id }],
	});

	// A pending invitation to the same address would otherwise let the removed
	// person join again without a fresh decision by an admin.
	await adapter.deleteMany({
		model: "invitation",
		where: [
			{ field: "organizationId", value: organizationId },
			{ field: "email", value: address },
			{ field: "status", value: "pending" },
		],
	});

	// Clear this company from the person's sessions. Their token still names
	// it, but the membership check on the next request refuses it.
	await adapter.updateMany({
		model: "session",
		where: [
			{ field: "userId", value: user.id },
			{ field: "activeOrganizationId", value: organizationId },
		],
		update: { activeOrganizationId: null },
	});

	return { email: address };
}

function normaliseInvitation(row: Invitation): Invitation {
	return {
		...row,
		email: row.email.toLowerCase(),
		expiresAt: new Date(row.expiresAt),
		createdAt: new Date(row.createdAt),
	};
}
