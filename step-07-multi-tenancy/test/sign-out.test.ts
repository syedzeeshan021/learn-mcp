import { describe, expect, it } from "vitest";
import {
	BASE_URL,
	createUser,
	signInCookie,
	workerFetch,
} from "./helpers";

function fetchManual(
	input: string,
	init: RequestInit = {},
): Promise<Response> {
	return workerFetch(input, { redirect: "manual", ...init });
}

describe("sign out", () => {
	it("shows the signed-in account and a sign-out form", async () => {
		const user = await createUser("Sign Out Page");
		const cookie = await signInCookie(user.email);

		const response = await fetchManual(`${BASE_URL}/sign-out`, {
			headers: { cookie },
		});
		expect(response.status).toBe(200);

		const body = await response.text();
		expect(body).toContain(user.email);
		expect(body).toContain('action="/sign-out"');
		expect(body).toContain("Sign out of Stockroom");
	}, 30_000);

	it("clears the session and returns to sign-in with a safe next", async () => {
		const user = await createUser("Sign Out Clear");
		const cookie = await signInCookie(user.email);

		const response = await fetchManual(`${BASE_URL}/sign-out`, {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				cookie,
			},
			body: new URLSearchParams({ next: "/choose-company" }),
		});
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe(
			`/sign-in?next=${encodeURIComponent("/choose-company")}`,
		);

		// The session is gone, so a page that needs one sends the browser to
		// sign in, even if the old cookie is presented again.
		const after = await fetchManual(`${BASE_URL}/choose-company`, {
			headers: { cookie },
		});
		expect(after.status).toBe(303);
		expect(after.headers.get("location")).toBe(
			"/sign-in?next=%2Fchoose-company",
		);
	}, 30_000);

	it("ignores an off-site next after signing out", async () => {
		const user = await createUser("Sign Out Offsite");
		const cookie = await signInCookie(user.email);

		const response = await fetchManual(`${BASE_URL}/sign-out`, {
			method: "POST",
			headers: {
				"content-type": "application/x-www-form-urlencoded",
				cookie,
			},
			body: new URLSearchParams({ next: "https://elsewhere.example/steal" }),
		});
		expect(response.status).toBe(303);
		expect(response.headers.get("location")).toBe("/sign-in");
	}, 30_000);
});
