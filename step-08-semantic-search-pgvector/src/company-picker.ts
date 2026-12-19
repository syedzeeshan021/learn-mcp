import type { createAuth } from "./auth";
import { companyPickerPage, type CompanyPickerChoice } from "./pages";
import { tenantRole } from "./tenant";

/**
 * The browser page that chooses the company a session works in.
 *
 * A connection's token speaks for one company for its whole life, so switching
 * company means changing the browser session's active company and reconnecting
 * the MCP client. This page is the one place that changes it: the company comes
 * from a form the signed-in person submits, and Better Auth checks that they
 * are still a member before it updates the session. A company in the URL is
 * never trusted.
 *
 * The page can be the middle of the OAuth redirect flow: the sign-in page sends
 * a person who belongs to more than one company here with the authorize
 * request as `next`, and the choice continues to it, so the token the client
 * receives names the company chosen here.
 */

type Auth = ReturnType<typeof createAuth>;

type Session = {
	user: { id: string; email: string };
	session: { activeOrganizationId?: string | null };
};

/** The signed-in session, or null. Never takes an identity from the request. */
async function sessionOf(auth: Auth, headers: Headers): Promise<Session | null> {
	const result = await auth.api.getSession({ headers });
	return (result as unknown as Session | null) ?? null;
}

/**
 * Every company the person belongs to, with the one their session names.
 *
 * This is a membership read scoped by the session's own user id; it returns
 * company names and roles, never business rows.
 */
async function choicesFor(
	db: D1Database,
	userId: string,
	currentOrgId: string | null,
): Promise<CompanyPickerChoice[]> {
	const { results } = await db
		.prepare(
			`SELECT o.id AS id, o.name AS name, m.role AS role
			   FROM member m
			   JOIN organization o ON o.id = m.organizationId
			  WHERE m.userId = ?
			  ORDER BY o.name, o.id`,
		)
		.bind(userId)
		.all<{ id: string; name: string; role: string }>();

	return results.map((row) => ({
		id: row.id,
		name: row.name,
		role: tenantRole(row.role),
		current: row.id === currentOrgId,
	}));
}

function signInRedirect(url: URL): Response {
	const next = safeNext(url.searchParams.get("next"));
	const picker = next
		? `/choose-company?next=${encodeURIComponent(next)}`
		: "/choose-company";
	const signIn = new URL("/sign-in", url.origin);
	signIn.searchParams.set("next", picker);
	return new Response(null, {
		status: 303,
		headers: { location: signIn.pathname + signIn.search },
	});
}

/**
 * A path on this server to continue to after the choice.
 *
 * Only a path is followed. "https://elsewhere" or "//elsewhere" would make
 * this page an open redirect, so both are ignored. A connector's authorize
 * request (`/api/auth/oauth2/authorize?...`) is such a path, and following it
 * is how the company chosen here reaches the token the client receives.
 */
export function safeNext(value: unknown): string | null {
	if (typeof value !== "string") return null;
	if (!value.startsWith("/") || value.startsWith("//")) return null;
	if (value.startsWith("/\\")) return null;
	return value;
}

/**
 * Answer GET and POST /choose-company.
 *
 * GET lists the person's companies. POST changes the session's active company
 * through the organization plugin, which checks membership itself; the local
 * check only gives a clearer refusal. The plugin's response headers are passed
 * on, so a refreshed session cookie reaches the browser.
 */
export async function chooseCompanyResponse(
	request: Request,
	auth: Auth,
	db: D1Database,
	url: URL,
): Promise<Response> {
	const session = await sessionOf(auth, request.headers);

	if (!session) return signInRedirect(url);

	const currentOrgId = session.session.activeOrganizationId ?? null;
	const choices = await choicesFor(db, session.user.id, currentOrgId);

	if (request.method === "GET") {
		return companyPickerPage({
			email: session.user.email,
			choices,
			switched: url.searchParams.get("switched") === "1",
			next: safeNext(url.searchParams.get("next")),
		});
	}

	if (request.method !== "POST") {
		return new Response("Method not allowed", { status: 405 });
	}

	const form = await request.formData();
	const organizationId = form.get("organizationId");
	let next = safeNext(form.get("next"));
	// Don't redirect back to the picker itself: that creates a loop when a
	// sign-out or sign-in sends the browser here with next=/choose-company.
	// After the choice the person sees "switched" and reconnects the client.
	if (next === url.pathname) next = null;

	if (typeof organizationId !== "string" || organizationId.length === 0) {
		return companyPickerPage(
			{
				email: session.user.email,
				choices,
				switched: false,
				next,
				error: "Choose a company from the list.",
			},
			400,
		);
	}

	// The plugin refuses a company the person does not belong to as well. This
	// check is here so the page can say why, without a second trip.
	if (!choices.some((choice) => choice.id === organizationId)) {
		return companyPickerPage(
			{
				email: session.user.email,
				choices,
				switched: false,
				next,
				error:
					"You are not a member of that company. Ask one of its admins for an invitation.",
			},
			403,
		);
	}

	try {
		const result = await auth.api.setActiveOrganization({
			body: { organizationId },
			headers: request.headers,
			returnHeaders: true,
		});

		const headers = new Headers({
			// A connector started this trip: continue its authorize request, so
			// the token it receives names the company chosen here. Otherwise
			// the person is told to reconnect the client themselves.
			location: next ?? "/choose-company?switched=1",
			"cache-control": "no-store",
		});
		for (const cookie of result.headers.getSetCookie()) {
			headers.append("set-cookie", cookie);
		}

		return new Response(null, { status: 303, headers });
	} catch (error) {
		const status = (error as { statusCode?: unknown }).statusCode;
		const forbidden = status === 403;

		return companyPickerPage(
			{
				email: session.user.email,
				choices,
				switched: false,
				next,
				error: forbidden
					? "You are not a member of that company any more. Choose another."
					: "The company could not be changed. Try again, or sign in again.",
			},
			forbidden ? 403 : 400,
		);
	}
}
