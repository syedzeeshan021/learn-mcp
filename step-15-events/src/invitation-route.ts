import type { createAuth } from "./auth";
import { findCompanyName, findInvitation } from "./companies";
import { acceptInvitationPage } from "./pages";

type Auth = ReturnType<typeof createAuth>;

/**
 * The invitation acceptance page, with its form POST.
 *
 * This is the one place in the step that has a *browser session* rather than a
 * connector's OAuth token, so it is the one place that can call the
 * organization plugin's accept endpoint. Everything before that call is a
 * check with a clear page: the invitation exists, is still pending and has not
 * expired; the visitor is signed in; the signed-in address is the invited one;
 * and that address is verified.
 *
 * The ID in the URL only names the invitation. Possessing the link proves
 * nothing without the invited, verified account, which is the limit this step
 * writes down in TENANCY.md because it sends no email.
 */
export async function invitationResponse(
	request: Request,
	url: URL,
	auth: Auth,
): Promise<Response> {
	// The link carries the id in the query. The form posts it in the body, so
	// both are read: a page load shows the form, and its POST names the same
	// invitation even though the form action has no query string.
	const body =
		request.method === "POST"
			? await request.formData().catch(() => undefined)
			: undefined;
	const fromBody = body?.get("id");
	const invitationId =
		url.searchParams.get("id") ??
		(typeof fromBody === "string" ? fromBody : "");

	if (!invitationId) {
		return acceptInvitationPage({
			kind: "invalid",
			reason: "This link has no invitation id.",
		});
	}

	const session = await auth.api.getSession({ headers: request.headers });
	const invitation = await findInvitation(auth, invitationId);

	if (!invitation) {
		return acceptInvitationPage({
			kind: "invalid",
			reason: "This invitation does not exist or was cancelled.",
		});
	}

	if (invitation.status !== "pending") {
		return acceptInvitationPage({
			kind: "invalid",
			reason: "This invitation was already used or cancelled.",
		});
	}

	if (
		Number.isNaN(invitation.expiresAt.valueOf()) ||
		invitation.expiresAt <= new Date()
	) {
		return acceptInvitationPage({
			kind: "invalid",
			reason: "This invitation has expired.",
		});
	}

	const companyName =
		(await findCompanyName(auth, invitation.organizationId)) ?? "the company";
	const acceptPath = `/accept-invitation?id=${encodeURIComponent(invitationId)}`;

	if (!session) {
		return acceptInvitationPage({
			kind: "signed-out",
			email: invitation.email,
			companyName,
			signInHref: `/sign-in?next=${encodeURIComponent(acceptPath)}`,
		});
	}

	const signedInAs = session.user.email;

	// Compare whole addresses, lowercased. `startsWith`, a domain match or a
	// local part match would all let the wrong person in.
	if (signedInAs.toLowerCase() !== invitation.email) {
		return acceptInvitationPage({
			kind: "wrong-email",
			email: invitation.email,
			signedInAs,
		});
	}

	if (!session.user.emailVerified) {
		return acceptInvitationPage({
			kind: "unverified",
			email: invitation.email,
		});
	}

	// A GET only shows the form. Joining a company is a write, so it happens
	// on the POST the form sends, never on a page load or a link prefetch.
	if (request.method !== "POST") {
		return acceptInvitationPage({
			kind: "ready",
			invitationId,
			email: invitation.email,
			companyName,
			signedInAs,
		});
	}

	try {
		const { headers } = await auth.api.acceptInvitation({
			body: { invitationId },
			headers: request.headers,
			returnHeaders: true,
		});

		const page = acceptInvitationPage({ kind: "accepted", companyName });

		// The plugin makes the new company active for this session. Forward the
		// cookie it set, or the browser keeps naming the previous company.
		for (const cookie of headers.getSetCookie()) {
			page.headers.append("set-cookie", cookie);
		}

		return page;
	} catch (error) {
		return acceptInvitationPage({
			kind: "error",
			message:
				error instanceof Error
					? error.message
					: "The invitation could not be accepted.",
		});
	}
}
