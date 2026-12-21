import { describe, expect, it } from "vitest";
import {
	BASE_URL,
	addMember,
	cookieHeader,
	createUser,
	sessionActiveOrganization,
	signInCookie,
	workerFetch,
	type TestUser,
} from "./helpers";

/**
 * The company picker at /choose-company.
 *
 * These tests act as a browser: they carry the session cookie the sign-in page
 * would set, and inspect the redirect and the session's active company after
 * each choice. The company always comes from the submitted form, and the
 * organization plugin re-checks membership before changing the session.
 */

function fetchManual(
	input: string,
	init: RequestInit = {},
): Promise<Response> {
	return workerFetch(input, { redirect: "manual", ...init });
}

function getPicker(cookie?: string): Promise<Response> {
	return fetchManual(
		`${BASE_URL}/choose-company`,
		cookie ? { headers: { cookie } } : {},
	);
}

function postChoice(
	cookie: string | undefined,
	organizationId: string,
	next?: string,
): Promise<Response> {
	const body = new URLSearchParams({ organizationId });
	if (next) body.set("next", next);
	return fetchManual(`${BASE_URL}/choose-company`, {
		method: "POST",
		headers: {
			"content-type": "application/x-www-form-urlencoded",
			...(cookie ? { cookie } : {}),
		},
		body,
	});
}

/** A user in two companies: their own, and another user's as a member. */
async function twoCompanies(): Promise<{
	user: TestUser;
	other: TestUser;
	stranger: TestUser;
}> {
	const suffix = crypto.randomUUID().slice(0, 8);
	const user = await createUser(`Picker A ${suffix}`);
	const other = await createUser(`Picker B ${suffix}`);
	const stranger = await createUser(`Picker C ${suffix}`);

	await addMember(other.orgId, user.id, "member");

	return { user, other, stranger };
}

describe("choose a company", () => {
	it("sends a signed-out visitor to sign in and back to the picker", async () => {
		const response = await getPicker();
		expect(response.status).toBe(303);

		const target = new URL(
			response.headers.get("location") ?? "",
			BASE_URL,
		);
		expect(target.pathname).toBe("/sign-in");
		expect(target.searchParams.get("next")).toBe("/choose-company");
	});

	it("lists the person's companies, marks the current one and hides the rest", async () => {
		const { user, other, stranger } = await twoCompanies();
		const cookie = await signInCookie(user.email);

		const response = await getPicker(cookie);
		expect(response.status).toBe(200);

		const body = await response.text();
		// Names are escaped in the HTML, so match the part that has no
		// apostrophe ("Picker A abcd1234").
		expect(body).toContain(user.name);
		expect(body).toContain(other.name);
		expect(body).not.toContain(stranger.name);
		expect(body).toContain(user.email);
		// The user is admin of their own company and member of the other.
		expect(body).toContain("(admin)");
		expect(body).toContain("(member)");
		expect(body.match(/current/g)).toHaveLength(1);
	});

	it("switches the session's company to another membership", async () => {
		const { user, other } = await twoCompanies();
		const cookie = await signInCookie(user.email);
		expect(await sessionActiveOrganization(cookie)).toBe(user.orgId);

		const response = await postChoice(cookie, other.orgId);
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(
			"/choose-company?switched=1",
		);

		const nextCookie = cookieHeader(response.headers) || cookie;
		expect(await sessionActiveOrganization(nextCookie)).toBe(other.orgId);

		// The picker now marks the new company, and says to reconnect.
		const page = await fetchManual(
			`${BASE_URL}/choose-company?switched=1`,
			{ headers: { cookie: nextCookie } },
		);
		const body = await page.text();
		expect(body).toContain(other.name);
		expect(body).toContain("Reconnect your MCP client");
		expect(body.match(/current/g)).toHaveLength(1);
	});

	it("switches back to the first company", async () => {
		const { user, other } = await twoCompanies();
		let cookie = await signInCookie(user.email);

		const first = await postChoice(cookie, other.orgId);
		cookie = cookieHeader(first.headers) || cookie;
		expect(await sessionActiveOrganization(cookie)).toBe(other.orgId);

		const second = await postChoice(cookie, user.orgId);
		cookie = cookieHeader(second.headers) || cookie;
		expect(await sessionActiveOrganization(cookie)).toBe(user.orgId);
	});

	it("refuses a company the person does not belong to and keeps the session", async () => {
		const { user, stranger } = await twoCompanies();
		const cookie = await signInCookie(user.email);

		const response = await postChoice(cookie, stranger.orgId);
		expect(response.status).toBe(403);
		expect(await response.text()).toContain("not a member of that company");
		expect(await sessionActiveOrganization(cookie)).toBe(user.orgId);
	});

	it("refuses a choice with no company", async () => {
		const { user } = await twoCompanies();
		const cookie = await signInCookie(user.email);

		const response = await postChoice(cookie, "");
		expect(response.status).toBe(400);
		expect(await sessionActiveOrganization(cookie)).toBe(user.orgId);
	});

	it("sends a signed-out POST to sign in too", async () => {
		const response = await postChoice(undefined, crypto.randomUUID());
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(
			"/sign-in?next=%2Fchoose-company",
		);
	});

	it("keeps the connector's request through the sign-in redirect", async () => {
		const target = "/api/auth/oauth2/authorize?client_id=test&state=abc";
		const response = await fetchManual(
			`${BASE_URL}/choose-company?next=${encodeURIComponent(target)}`,
		);
		expect(response.status).toBe(303);

		const signIn = new URL(
			response.headers.get("location") ?? "",
			BASE_URL,
		);
		expect(signIn.pathname).toBe("/sign-in");
		// The picker's own next, itself naming the authorize request.
		expect(signIn.searchParams.get("next")).toBe(
			`/choose-company?next=${encodeURIComponent(target)}`,
		);
	});

	it("puts the pending request in the form, for the choice to continue it", async () => {
		const { user } = await twoCompanies();
		const cookie = await signInCookie(user.email);
		const target = "/api/auth/oauth2/authorize";

		const response = await fetchManual(
			`${BASE_URL}/choose-company?next=${encodeURIComponent(target)}`,
			{ headers: { cookie } },
		);
		const body = await response.text();
		expect(body).toContain(`name="next" value="${target}"`);
		// Mid-flow there is no "reconnect" advice, but the person can still
		// leave and sign in as another account without losing the request.
		expect(body).toContain("continue to your client");
		expect(body).toContain("Sign in with another account");
		expect(body).toContain(`/sign-out?next=${encodeURIComponent(target)}`);
	});

	it("continues to the connector's request after the choice", async () => {
		const { user, other } = await twoCompanies();
		const cookie = await signInCookie(user.email);
		const target = "/api/auth/oauth2/authorize?client_id=test&state=abc";

		const response = await postChoice(cookie, other.orgId, target);
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(target);

		const nextCookie = cookieHeader(response.headers) || cookie;
		expect(await sessionActiveOrganization(nextCookie)).toBe(other.orgId);
	});

	it("does not loop back to the picker when next is the picker itself", async () => {
		// Signing in through /sign-in?next=/choose-company sends a person in two
		// companies to /choose-company?next=/choose-company. After they choose,
		// following that next would land on the picker again instead of letting
		// them reconnect their client, which is the loop seen on a deployed
		// server. The guard drops a next that names this page.
		const { user, other } = await twoCompanies();
		const cookie = await signInCookie(user.email);

		const response = await postChoice(cookie, other.orgId, "/choose-company");
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(
			"/choose-company?switched=1",
		);

		const nextCookie = cookieHeader(response.headers) || cookie;
		expect(await sessionActiveOrganization(nextCookie)).toBe(other.orgId);

		const page = await fetchManual(
			`${BASE_URL}/choose-company?switched=1`,
			{ headers: { cookie: nextCookie } },
		);
		const body = await page.text();
		expect(body).toContain(other.name);
		expect(body).toContain("Reconnect your MCP client");
	});

	it("refuses an off-site next and stays on the picker", async () => {
		const { user, other } = await twoCompanies();
		const cookie = await signInCookie(user.email);

		for (const offSite of [
			"https://elsewhere.example/steal",
			"//elsewhere.example/steal",
		]) {
			const response = await postChoice(cookie, other.orgId, offSite);
			expect(response.status).toBe(303);
			expect(response.headers.get("location")).toBe(
				"/choose-company?switched=1",
			);
		}
	});

	it("sends a person in several companies to the picker after signing in", async () => {
		// The sign-in page reads the memberships the session now has and, when
		// there is more than one, chooses before the authorize request, because
		// a new session starts in the company the person joined first.
		const page = await workerFetch(`${BASE_URL}/sign-in`);
		const body = await page.text();
		expect(body).toContain("/api/auth/organization/list");
		expect(body).toContain("/choose-company?next=");
	});
});
