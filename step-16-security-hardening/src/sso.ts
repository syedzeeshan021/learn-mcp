import { z } from "zod";
import type { createAuth } from "./auth";
import { ssoLandingPage, ssoPage } from "./pages";
import { redactErrorMessage } from "./redaction";
import { tenantRole, type TenantRole } from "./tenant";

/**
 * Per-company single sign-on.
 *
 * A company's admin registers one OIDC provider on /sso. The provider row
 * names the company (`organizationId`), so when someone signs in through it
 * Better Auth's SSO plugin adds that person to the company as a member. The
 * company is never taken from the form: it comes from the admin's signed-in
 * session, exactly as a tool's tenant comes from the verified token.
 *
 * The plugin's own registration endpoint is disabled (see src/auth.ts). This
 * module is the only way in, so a provider can never be created without a
 * company, and only that company's admin can create it.
 */

type Auth = ReturnType<typeof createAuth>;

/** The columns this module reads. The client secret is never returned. */
type ProviderRow = {
	providerId: string;
	issuer: string;
	domain: string;
	organizationId: string | null;
	oidcConfig: string | null;
};

type OrganizationRow = { id: string; name: string; slug: string };
type MembershipRow = { role: string };

/**
 * The shape the plugin stores in ssoProvider.oidcConfig. The endpoint's own
 * type treats the body loosely, so this local type keeps the route honest.
 */
type OidcRegistration = {
	clientId: string;
	clientSecret: string;
	discoveryEndpoint?: string;
	authorizationEndpoint?: string;
	tokenEndpoint?: string;
	jwksEndpoint?: string;
	userInfoEndpoint?: string;
	skipDiscovery?: boolean;
};

const PROVIDER_COLUMNS =
	"providerId, issuer, domain, organizationId, oidcConfig";

const providerQueries = {
	providerId: `SELECT ${PROVIDER_COLUMNS} FROM ssoProvider WHERE providerId = ?`,
	domain: `SELECT ${PROVIDER_COLUMNS} FROM ssoProvider WHERE lower(domain) = ?`,
	organizationId: `SELECT ${PROVIDER_COLUMNS} FROM ssoProvider WHERE organizationId = ?`,
} as const;

async function findProvider(
	db: D1Database,
	by: keyof typeof providerQueries,
	value: string,
): Promise<ProviderRow | null> {
	const bound = by === "domain" ? value.toLowerCase() : value;
	return db.prepare(providerQueries[by]).bind(bound).first<ProviderRow>();
}

/** The caller's role in one company, or null when they are not a member. */
async function memberRole(
	auth: Auth,
	userId: string,
	orgId: string,
): Promise<TenantRole | null> {
	const { adapter } = await auth.$context;
	const row = await adapter.findOne<MembershipRow>({
		model: "member",
		where: [
			{ field: "userId", value: userId },
			{ field: "organizationId", value: orgId },
		],
	});

	return row ? tenantRole(row.role) : null;
}

async function findOrganization(
	auth: Auth,
	orgId: string,
): Promise<OrganizationRow | null> {
	const { adapter } = await auth.$context;
	return adapter.findOne<OrganizationRow>({
		model: "organization",
		where: [{ field: "id", value: orgId }],
	});
}

/**
 * The local account that already uses an address, if any.
 *
 * Single sign-on links to an existing account only when that account's own
 * address is verified (Better Auth's `requireLocalEmailVerified` default).
 * Without that rule, anyone could sign up with a colleague's address and wait
 * for the colleague's SSO sign-in to land in the account they created.
 */
async function findLocalUser(
	db: D1Database,
	email: string,
): Promise<{ id: string; emailVerified: boolean } | null> {
	const row = await db
		.prepare("select id, emailVerified from user where lower(email) = ?")
		.bind(email.toLowerCase())
		.first<{ id: string; emailVerified: number }>();

	return row ? { id: row.id, emailVerified: row.emailVerified === 1 } : null;
}

/** A pending invitation for this address would explain a missing membership. */
async function hasPendingInvitation(
	auth: Auth,
	orgId: string,
	email: string,
): Promise<boolean> {
	const { adapter } = await auth.$context;
	const row = await adapter.findOne<{ id: string }>({
		model: "invitation",
		where: [
			{ field: "organizationId", value: orgId },
			{ field: "email", value: email.toLowerCase() },
			{ field: "status", value: "pending" },
		],
	});

	return row !== null;
}

/**
 * The company of the signed-in admin, with the two checks every /sso route
 * makes. Returning a Response means the request stops here.
 */
async function adminCompany(
	request: Request,
	auth: Auth,
): Promise<{ organization: OrganizationRow; orgId: string } | Response> {
	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		return redirectTo(`/sign-in?next=${encodeURIComponent("/sso")}`);
	}

	// The active company is chosen at sign-in and cannot be set from a form.
	// It is re-checked against membership below, so a stale session cannot
	// reach a company the person has left. The organization plugin adds this
	// field to the session at runtime; the core session type does not know it.
	const orgId =
		(
			session.session as {
				activeOrganizationId?: string | null;
			}
		).activeOrganizationId ?? null;
	if (!orgId) return ssoPage({ kind: "no-company" });

	const organization = await findOrganization(auth, orgId);
	const role = await memberRole(auth, session.user.id, orgId);

	if (!organization || !role) {
		return ssoPage({ kind: "not-member", email: session.user.email });
	}

	if (role !== "admin") {
		return ssoPage({ kind: "not-admin", companyName: organization.name });
	}

	return { organization, orgId };
}

function isResponse(
	value: { organization: OrganizationRow } | Response,
): value is Response {
	return value instanceof Response;
}

function providerView(provider: ProviderRow | null, origin: string) {
	if (!provider) return null;

	return {
		providerId: provider.providerId,
		issuer: provider.issuer,
		domain: provider.domain,
		redirectURI: `${origin}/api/auth/sso/callback/${encodeURIComponent(provider.providerId)}`,
	};
}

function redirectTo(location: string): Response {
	return new Response(null, { status: 303, headers: { location } });
}

function appendCookies(target: Headers, source: Headers): void {
	for (const cookie of source.getSetCookie()) {
		target.append("set-cookie", cookie);
	}
}

function messageOf(
	error: unknown,
	secrets: readonly (string | null | undefined)[] = [],
): string {
	return redactErrorMessage(error, secrets);
}

/** Client secrets stored in a provider row, for redacting provider errors. */
function providerSecrets(
	provider: ProviderRow | null | undefined,
): string[] {
	if (!provider?.oidcConfig) return [];
	try {
		const config = JSON.parse(provider.oidcConfig) as {
			clientSecret?: unknown;
		};
		return typeof config.clientSecret === "string"
			? [config.clientSecret]
			: [];
	} catch {
		return [];
	}
}

function statusOf(error: unknown): number {
	if (
		typeof error === "object" &&
		error !== null &&
		"statusCode" in error &&
		typeof (error as { statusCode: unknown }).statusCode === "number"
	) {
		return (error as { statusCode: number }).statusCode;
	}

	return 400;
}

/** Only an https URL, or http on the machine this server runs on. */
function isHttpsOrLocalhost(value: string): boolean {
	try {
		const url = new URL(value);
		if (url.protocol === "https:") return true;
		return (
			url.protocol === "http:" &&
			(url.hostname === "localhost" || url.hostname === "127.0.0.1")
		);
	} catch {
		return false;
	}
}

const endpointUrl = z
	.string()
	.trim()
	.refine(isHttpsOrLocalhost, "Use an https URL.");

/**
 * The provider registration form. `slug` is only the short name: the stored
 * providerId is prefixed with the company's slug, so two companies can both
 * call their provider "okta" without colliding.
 */
const registrationSchema = z
	.object({
		slug: z
			.string()
			.trim()
			.toLowerCase()
			.regex(
				/^[a-z0-9][a-z0-9-]{0,30}$/,
				"Use lowercase letters, digits and hyphens (up to 31 characters).",
			),
		issuer: endpointUrl,
		domain: z
			.string()
			.trim()
			.toLowerCase()
			.max(253)
			.regex(
				/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/,
				"Use an email domain such as acme.com.",
			),
		clientId: z.string().trim().min(1, "Enter the client id.").max(255),
		clientSecret: z.string().min(1, "Enter the client secret.").max(2048),
		discoveryEndpoint: z.union([z.literal(""), endpointUrl]),
		skipDiscovery: z.boolean(),
		authorizationEndpoint: z.union([z.literal(""), endpointUrl]),
		tokenEndpoint: z.union([z.literal(""), endpointUrl]),
		jwksEndpoint: z.union([z.literal(""), endpointUrl]),
		userInfoEndpoint: z.union([z.literal(""), endpointUrl]),
	})
	.superRefine((value, ctx) => {
		if (!value.skipDiscovery) return;

		for (const field of [
			"authorizationEndpoint",
			"tokenEndpoint",
			"jwksEndpoint",
		] as const) {
			if (value[field]) continue;

			ctx.addIssue({
				code: "custom",
				path: [field],
				message:
					"Required when discovery is off: paste the endpoint from your provider.",
			});
		}
	});

function formField(form: FormData, name: string): string {
	const value = form.get(name);
	return typeof value === "string" ? value : "";
}

function registrationInput(form: FormData) {
	return {
		slug: formField(form, "slug"),
		issuer: formField(form, "issuer"),
		domain: formField(form, "domain"),
		clientId: formField(form, "clientId"),
		clientSecret: formField(form, "clientSecret"),
		discoveryEndpoint: formField(form, "discoveryEndpoint"),
		skipDiscovery: formField(form, "skipDiscovery") === "on",
		authorizationEndpoint: formField(form, "authorizationEndpoint"),
		tokenEndpoint: formField(form, "tokenEndpoint"),
		jwksEndpoint: formField(form, "jwksEndpoint"),
		userInfoEndpoint: formField(form, "userInfoEndpoint"),
	};
}

function oidcConfigFrom(
	input: z.infer<typeof registrationSchema>,
): OidcRegistration {
	if (!input.skipDiscovery) {
		return {
			clientId: input.clientId,
			clientSecret: input.clientSecret,
			...(input.discoveryEndpoint
				? { discoveryEndpoint: input.discoveryEndpoint }
				: {}),
		};
	}

	return {
		clientId: input.clientId,
		clientSecret: input.clientSecret,
		skipDiscovery: true,
		authorizationEndpoint: input.authorizationEndpoint,
		tokenEndpoint: input.tokenEndpoint,
		jwksEndpoint: input.jwksEndpoint,
		...(input.userInfoEndpoint
			? { userInfoEndpoint: input.userInfoEndpoint }
			: {}),
		...(input.discoveryEndpoint
			? { discoveryEndpoint: input.discoveryEndpoint }
			: {}),
	};
}

/**
 * GET /sso: the admin's provider page, or the empty form.
 * POST /sso is not used; the form posts to /sso/register.
 */
export async function ssoSettingsResponse(
	request: Request,
	auth: Auth,
	db: D1Database,
	origin: string,
	url: URL,
): Promise<Response> {
	const admin = await adminCompany(request, auth);
	if (isResponse(admin)) return admin;

	const provider = await findProvider(db, "organizationId", admin.orgId);

	return ssoPage({
		kind: "ready",
		companyName: admin.organization.name,
		companySlug: admin.organization.slug,
		provider: providerView(provider, origin),
		saved: url.searchParams.has("saved"),
	});
}

/** POST /sso/register: link one OIDC provider to the admin's company. */
export async function ssoRegisterResponse(
	request: Request,
	auth: Auth,
	db: D1Database,
	origin: string,
): Promise<Response> {
	const admin = await adminCompany(request, auth);
	if (isResponse(admin)) return admin;

	const form = await request.formData().catch(() => undefined);
	if (!form) {
		return ssoPage({
			kind: "ready",
			companyName: admin.organization.name,
			companySlug: admin.organization.slug,
			provider: null,
			error: "The form could not be read.",
		});
	}

	const parsed = registrationSchema.safeParse(registrationInput(form));
	if (!parsed.success) {
		return ssoPage({
			kind: "ready",
			companyName: admin.organization.name,
			companySlug: admin.organization.slug,
			provider: null,
			error:
				parsed.error.issues[0]?.message ?? "Check the provider details.",
		});
	}

	const input = parsed.data;
	const providerId = `${admin.organization.slug}-${input.slug}`.toLowerCase();

	if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(providerId)) {
		return ssoPage({
			kind: "ready",
			companyName: admin.organization.name,
			companySlug: admin.organization.slug,
			provider: null,
			error: "The provider name is too long for this company's slug. Use a shorter name.",
		});
	}

	// One provider per company in this step: sign-in by company resolves one
	// row, so a second provider would make the answer depend on row order.
	const existingForCompany = await findProvider(
		db,
		"organizationId",
		admin.orgId,
	);
	if (existingForCompany) {
		return ssoPage({
			kind: "ready",
			companyName: admin.organization.name,
			companySlug: admin.organization.slug,
			provider: providerView(existingForCompany, origin),
			error: "This company already has a provider. Remove it before adding another.",
		});
	}

	// An email domain identifies one company at sign-in time. Letting two
	// companies claim the same domain would make that choice ambiguous.
	const existingDomain = await findProvider(db, "domain", input.domain);
	if (existingDomain) {
		return ssoPage({
			kind: "ready",
			companyName: admin.organization.name,
			companySlug: admin.organization.slug,
			provider: null,
			error: "Another company already uses that email domain.",
		});
	}

	try {
		// The plugin checks again that the caller administers organizationId.
		// This call is the only path to registration: the public
		// /api/auth/sso/register endpoint is disabled in src/auth.ts.
		await auth.api.registerSSOProvider({
			body: {
				providerId,
				issuer: input.issuer,
				domain: input.domain,
				organizationId: admin.orgId,
				oidcConfig: oidcConfigFrom(input),
			},
			headers: request.headers,
		});

		return redirectTo(`/sso?saved=${encodeURIComponent(providerId)}`);
	} catch (error) {
		return ssoPage(
			{
				kind: "ready",
				companyName: admin.organization.name,
				companySlug: admin.organization.slug,
				provider: null,
				error: messageOf(error, [input.clientSecret]),
			},
			statusOf(error),
		);
	}
}

/** POST /sso/delete: remove this company's provider. */
export async function ssoDeleteResponse(
	request: Request,
	auth: Auth,
	db: D1Database,
	origin: string,
): Promise<Response> {
	const admin = await adminCompany(request, auth);
	if (isResponse(admin)) return admin;

	const form = await request.formData().catch(() => undefined);
	const providerId = form ? formField(form, "providerId") : "";
	const provider = providerId
		? await findProvider(db, "providerId", providerId)
		: null;

	// The row must belong to the admin's company. The plugin repeats this
	// check; doing it here keeps the route's answer clear.
	if (!provider || provider.organizationId !== admin.orgId) {
		return ssoPage({
			kind: "ready",
			companyName: admin.organization.name,
			companySlug: admin.organization.slug,
			provider: providerView(
				await findProvider(db, "organizationId", admin.orgId),
				origin,
			),
			error: "That provider does not belong to your company.",
		});
	}

	try {
		await auth.api.deleteSSOProvider({
			body: { providerId: provider.providerId },
			headers: request.headers,
		});
	} catch (error) {
		return ssoPage(
			{
				kind: "ready",
				companyName: admin.organization.name,
				companySlug: admin.organization.slug,
				provider: providerView(provider, origin),
				error: messageOf(error, providerSecrets(provider)),
			},
			statusOf(error),
		);
	}

	return redirectTo("/sso");
}

const startSchema = z.object({
	email: z
		.string()
		.trim()
		.min(3)
		.max(320)
		.regex(/^[^@\s]+@[^@\s]+\.[^@\s]+$/, "Enter a work email address."),
	next: z.string().max(2048).optional(),
});

/**
 * Only a same-origin path is accepted as `next`. An absolute URL would turn
 * the landing page into an open redirect.
 */
function safeNext(value: string | null | undefined): string | null {
	if (!value || !value.startsWith("/") || value.startsWith("//")) return null;

	try {
		const parsed = new URL(value, "https://same-origin.invalid");
		if (parsed.origin !== "https://same-origin.invalid") return null;
		return parsed.pathname + parsed.search;
	} catch {
		return null;
	}
}

function landingHref(providerId: string, next: string | null): string {
	const params = new URLSearchParams({ providerId });
	if (next) params.set("next", next);
	return `/sso/landing?${params.toString()}`;
}

/**
 * POST /sso/start: resolve the provider from the work email's domain and send
 * the browser to it.
 *
 * Resolving here, rather than asking Better Auth to guess, means the callback
 * URL can name the provider. The landing route then knows which company the
 * sign-in belongs to, even for a person who belongs to several.
 */
export async function ssoStartResponse(
	request: Request,
	auth: Auth,
	db: D1Database,
	origin: string,
): Promise<Response> {
	if (request.method !== "POST") {
		return Response.json({ message: "Method not allowed." }, { status: 405 });
	}

	const parsed = startSchema.safeParse(
		await request.json().catch(() => undefined),
	);
	if (!parsed.success) {
		return Response.json(
			{
				message:
					parsed.error.issues[0]?.message ?? "Enter a work email address.",
			},
			{ status: 400 },
		);
	}

	const email = parsed.data.email.toLowerCase();
	const next = safeNext(parsed.data.next);
	const domain = email.slice(email.lastIndexOf("@") + 1);
	const provider = await findProvider(db, "domain", domain);

	if (!provider || !provider.organizationId) {
		return Response.json(
			{
				message:
					"No company here signs in with that email domain. Use your email and password, or ask your admin.",
			},
			{ status: 404 },
		);
	}

	// The identity provider will assert this address. If a password account
	// already uses it, the plugin links the two only when that account's own
	// email is verified; stopping here says why, where the plugin's refusal
	// would arrive as a bare "account not linked" page.
	const localUser = await findLocalUser(db, email);
	if (localUser && !localUser.emailVerified) {
		return Response.json(
			{
				message:
					"This address already has a password account here, and that account's email is not verified yet. An operator verifies it with `npm run verify-email -- " +
					email +
					"`, then single sign-on can link to it.",
			},
			{ status: 403 },
		);
	}

	try {
		const { headers, response } = await auth.api.signInSSO({
			body: {
				providerId: provider.providerId,
				email,
				callbackURL: `${origin}${landingHref(provider.providerId, next)}`,
			},
			headers: request.headers,
			returnHeaders: true,
		});

		if (!response.url) {
			return Response.json(
				{ message: "The identity provider did not answer." },
				{ status: 502 },
			);
		}

		const answer = Response.json({ url: response.url });
		// better-auth stores the OAuth state in a signed cookie. The browser
		// must receive it or the callback cannot verify the response.
		appendCookies(answer.headers, headers);
		return answer;
	} catch (error) {
		return Response.json(
			{ message: messageOf(error, providerSecrets(provider)) },
			{ status: statusOf(error) },
		);
	}
}

/**
 * GET /sso/landing: finish an SSO sign-in in the provider's company.
 *
 * Better Auth creates the session and adds the person to the provider's
 * company before redirecting here. The session's active company, though, was
 * chosen at session creation from the person's oldest membership, which for an
 * SSO user is the personal company created with their account. This route
 * makes the provider's company active instead, then resumes the original
 * request (the MCP authorize query) or shows a short confirmation.
 */
export async function ssoLandingResponse(
	request: Request,
	url: URL,
	auth: Auth,
	db: D1Database,
): Promise<Response> {
	const providerId = url.searchParams.get("providerId") ?? "";
	const next = safeNext(url.searchParams.get("next"));

	const session = await auth.api.getSession({ headers: request.headers });
	if (!session) {
		return redirectTo(
			`/sign-in?next=${encodeURIComponent(landingHref(providerId, next))}`,
		);
	}

	const provider = providerId
		? await findProvider(db, "providerId", providerId)
		: null;
	if (!provider || !provider.organizationId) {
		return ssoLandingPage({
			kind: "invalid",
			reason: "This sign-in does not name a company identity provider.",
		});
	}

	const orgId = provider.organizationId;
	const organization = await findOrganization(auth, orgId);
	const role = await memberRole(auth, session.user.id, orgId);
	const companyName = organization?.name ?? "the company";

	if (!role) {
		return ssoLandingPage({
			kind: "not-member",
			email: session.user.email,
			companyName,
			invitationPending: await hasPendingInvitation(
				auth,
				orgId,
				session.user.email,
			),
		});
	}

	try {
		// The plugin re-checks membership before changing the session. The
		// check above only makes the refusal message clearer.
		const { headers } = await auth.api.setActiveOrganization({
			body: { organizationId: orgId },
			headers: request.headers,
			returnHeaders: true,
		});

		if (next) {
			const response = new Response(null, {
				status: 303,
				headers: { location: next },
			});
			appendCookies(response.headers, headers);
			return response;
		}

		const page = ssoLandingPage({ kind: "signed-in", companyName });
		appendCookies(page.headers, headers);
		return page;
	} catch (error) {
		return ssoLandingPage(
			{
				kind: "error",
				message: messageOf(error, providerSecrets(provider)),
			},
			statusOf(error),
		);
	}
}
