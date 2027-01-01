/**
 * The two small browser pages the OAuth flow needs.
 *
 * Better Auth redirects people here with a *signed* query string (the
 * `oauth_query`), so neither page ever navigates to a URL taken from an
 * unsigned parameter. Both pages post back to Better Auth's own endpoints.
 */

const SECURITY_HEADERS = {
	"content-type": "text/html; charset=utf-8",
	"cache-control": "no-store",
	"content-security-policy":
		"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
	"x-frame-options": "DENY",
	"referrer-policy": "same-origin",
};

function html(title: string, body: string, status = 200): Response {
	return new Response(
		`<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 4rem auto; padding: 0 1rem; }
  h1 { font-size: 1.4rem; margin-bottom: .25rem; }
  .muted { opacity: .7; margin-top: 0; }
  label { display: block; margin: 1rem 0 .25rem; font-weight: 600; }
  input { width: 100%; padding: .6rem; font: inherit; box-sizing: border-box; }
  button { font: inherit; padding: .6rem 1rem; margin-top: 1rem; cursor: pointer; }
  .row { display: flex; gap: .5rem; }
  .error { color: #c00; white-space: pre-wrap; }
  code { word-break: break-all; }
  ul.companies { list-style: none; padding: 0; }
  ul.companies li { margin: 0; padding: 1rem 0; border-top: 1px solid rgba(128, 128, 128, .3); }
  ul.companies li:first-child { border-top: 0; }
  ul.companies li form { margin-top: .35rem; }
</style>
<body>
${body}
</body>
</html>`,
		{ status, headers: SECURITY_HEADERS },
	);
}

/**
 * Escape a value before it goes into page HTML.
 *
 * The invitation page shows an email address and a company name, both typed by
 * people, so they are text, never markup. The sign-in and consent pages keep
 * their values in script strings and set them with textContent, which needs no
 * escaping.
 */
function escapeHtml(value: string): string {
	return value.replace(
		/[&<>"']/g,
		(character) =>
			({
				"&": "&amp;",
				"<": "&lt;",
				">": "&gt;",
				'"': "&quot;",
				"'": "&#39;",
			})[character] ?? character,
	);
}

/**
 * The sign-out page. Signing out changes a browser's session, so a GET only
 * confirms who is signed in and shows the form; the POST does the work.
 */
export function signOutPage(state: {
	email: string | null;
	next: string | null;
}): Response {
	const who = state.email
		? `You are signed in as <strong>${escapeHtml(state.email)}</strong>.`
		: "You are not signed in.";
	const nextField = state.next
		? `\n  <input type="hidden" name="next" value="${escapeHtml(state.next)}">`
		: "";
	const form = state.email
		? `<form method="post" action="/sign-out">${nextField}
  <button type="submit">Sign out</button>
</form>`
		: `<p><a href="/sign-in">Sign in</a></p>`;

	return html(
		"Sign out",
		`<h1>${state.email ? "Sign out of Stockroom" : "Not signed in"}</h1>
<p class="muted">${who}</p>
${form}`,
	);
}

export function signInPage(): Response {
	return html(
		"Sign in",
		`<h1>Sign in to Stockroom</h1>
<p class="muted">Use your email and password, or your company's single sign-on. New here? Create an account below.</p>
<p class="muted">Already belong to more than one company? <a href="/choose-company">Choose the company to work in</a> before you connect.</p>
<p id="current" class="muted" hidden></p>

<form id="signin">
  <label for="si-email">Email</label>
  <input id="si-email" name="email" type="email" autocomplete="username" required>
  <label for="si-password">Password</label>
  <input id="si-password" name="password" type="password" autocomplete="current-password" required>
  <button type="submit">Sign in</button>
</form>

<details>
  <summary>New here? Create an account</summary>
  <form id="signup">
    <label for="su-name">Name</label>
    <input id="su-name" name="name" type="text" autocomplete="name" required>
    <label for="su-email">Email</label>
    <input id="su-email" name="email" type="email" autocomplete="username" required>
    <label for="su-password">Password</label>
    <input id="su-password" name="password" type="password" autocomplete="new-password" minlength="8" required>
    <button type="submit">Create account</button>
  </form>
</details>

<form id="sso">
  <label for="sso-email">Work email (single sign-on)</label>
  <input id="sso-email" name="email" type="email" autocomplete="username" required>
  <button type="submit">Continue with your company</button>
</form>

<p id="error" class="error" hidden></p>

<script>
  const query = location.search.slice(1);

  fetch("/api/auth/get-session")
    .then((response) => (response.ok ? response.json() : null))
    .then((session) => {
      const email = session?.user?.email;
      if (!email) return;
      const box = document.getElementById("current");
      box.textContent = "";
      box.append("This browser is already signed in as ");
      const strong = document.createElement("strong");
      strong.textContent = email;
      box.append(strong, ". Signing in below replaces that session, or ");
      const link = document.createElement("a");
      link.href = "/sign-out";
      link.textContent = "sign out";
      box.append(link, ".");
      box.hidden = false;
    })
    .catch(() => {});

  function showError(error) {
    const box = document.getElementById("error");
    box.textContent = error instanceof Error ? error.message : String(error);
    box.hidden = false;
  }

  async function post(path, body) {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.message || data.error?.message || response.statusText);
    }
  }

  function desiredNext() {
    // An invitation or SSO link comes back here with ?next=..., but only a
    // same-origin path is followed: an attacker-supplied absolute URL would
    // turn this page into an open redirect.
    const target = nextTarget();
    if (target) return target;
    const params = new URLSearchParams(location.search);
    if (!params.has("next") && params.has("client_id") && query) {
      // The signed authorize query is preserved: no open redirect. A stray
      // parameter such as ?error= is not an authorize request, so it is not
      // forwarded.
      return "/api/auth/oauth2/authorize?" + query;
    }
    return null;
  }

  async function belongsToMoreThanOneCompany() {
    // The connection that follows this sign-in will read the session's active
    // company once, so someone in several companies chooses it here, before
    // the authorize request, rather than landing in whichever company they
    // joined first.
    try {
      const response = await fetch("/api/auth/organization/list");
      if (!response.ok) return false;
      const companies = await response.json();
      return Array.isArray(companies) && companies.length > 1;
    } catch {
      return false;
    }
  }

  async function next() {
    const target = desiredNext();
    if (!target) {
      document.body.insertAdjacentHTML("afterbegin", "<p>You are signed in.</p>");
      return;
    }
    if (await belongsToMoreThanOneCompany()) {
      location.href = "/choose-company?next=" + encodeURIComponent(target);
      return;
    }
    location.href = target;
  }

  function nextTarget() {
    const value = new URLSearchParams(location.search).get("next");
    if (!value) return null;
    try {
      const url = new URL(value, location.origin);
      return url.origin === location.origin ? url.pathname + url.search : null;
    } catch {
      return null;
    }
  }

  const ssoError = new URLSearchParams(location.search).get("ssoError");
  if (ssoError) showError(new Error(ssoError));

  // A redirect failure arrives as ?error=... (Better Auth's error endpoint
  // forwards here). Known codes get a sentence a person can act on.
  const errorCode = new URLSearchParams(location.search).get("error");
  if (errorCode && !ssoError) {
    if (errorCode === "account not linked" || errorCode === "account_not_linked") {
      showError(new Error("This email already has an account here. Sign in with your password, or ask an operator to verify the address before using single sign-on."));
    } else if (errorCode === "please_restart_the_process" || errorCode === "state_mismatch") {
      showError(new Error("The single sign-on attempt expired or was interrupted. Try again."));
    } else {
      showError(new Error("Single sign-on did not finish. Try again, or ask your company's admin."));
    }
  }

  document.getElementById("signin").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await post("/api/auth/sign-in/email", { email: form.get("email"), password: form.get("password") });
      next();
    } catch (error) { showError(error); }
  });

  document.getElementById("signup").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      await post("/api/auth/sign-up/email", {
        name: form.get("name"),
        email: form.get("email"),
        password: form.get("password"),
      });
      next();
    } catch (error) { showError(error); }
  });

  document.getElementById("sso").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      const response = await fetch("/sso/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), next: desiredNext() }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || response.statusText);
      if (!data.url) throw new Error("No identity provider answered.");
      location.href = data.url;
    } catch (error) { showError(error); }
  });
</script>`,
	);
}

export function consentPage(): Response {
	return html(
		"Allow access",
		`<h1>Allow access?</h1>
<p class="muted">An app wants to use your Stockroom data with your account.</p>
<p class="muted" id="account"></p>

<p>App: <code id="client">unknown</code></p>
<p>Requested access: <code id="scope">basic</code></p>

<div class="row">
  <button id="allow" type="button">Allow</button>
  <button id="deny" type="button">Deny</button>
</div>

<p id="error" class="error" hidden></p>
<p class="muted"><a id="switch" href="/sign-out">Sign in with another account</a></p>

<script>
  const query = location.search.slice(1);
  const params = new URLSearchParams(query);
  // Values are shown as text, never inserted as HTML.
  document.getElementById("client").textContent = params.get("client_id") || "unknown";
  document.getElementById("scope").textContent = params.get("scope") || "basic";

  fetch("/api/auth/get-session")
    .then((response) => (response.ok ? response.json() : null))
    .then((session) => {
      const email = session?.user?.email;
      if (email) document.getElementById("account").textContent = "Signed in as " + email + ".";
      if (params.has("client_id")) {
        document.getElementById("switch").href =
          "/sign-out?next=" + encodeURIComponent("/api/auth/oauth2/authorize?" + query);
      }
    })
    .catch(() => {});

  async function decide(accept) {
    const errorBox = document.getElementById("error");
    errorBox.hidden = true;
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The whole signed query goes back, so the server can verify it.
        body: JSON.stringify({ accept, oauth_query: query }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.message || data.error_description || response.statusText);
      if (!data.url) throw new Error("The server did not return a redirect.");
      location.href = data.url;
    } catch (error) {
      errorBox.textContent = error instanceof Error ? error.message : String(error);
      errorBox.hidden = false;
    }
  }

  document.getElementById("allow").addEventListener("click", () => decide(true));
  document.getElementById("deny").addEventListener("click", () => decide(false));
</script>`,
	);
}

/** One company a signed-in person may choose, with their role in it. */
export type CompanyPickerChoice = {
	id: string;
	name: string;
	role: "admin" | "member";
	current: boolean;
};

export type CompanyPickerState = {
	email: string;
	choices: CompanyPickerChoice[];
	switched: boolean;
	/** A same-origin path to continue to after the choice, such as the
	 * authorize request a connector started. Never an absolute URL. */
	next?: string | null;
	error?: string;
};

/**
 * The company picker.
 *
 * A connector's token names one company for its whole life, so changing
 * company means changing the browser session here and reconnecting the client.
 * Every company name and the address are typed by people, so they are escaped
 * text. The current company is not a form: there is nothing to change.
 */
export function companyPickerPage(
	state: CompanyPickerState,
	status = 200,
): Response {
	const current = state.choices.find((choice) => choice.current);
	const switched = state.switched
		? `<p class="muted">This browser session now names <strong>${escapeHtml(
				current?.name ?? "another company",
			)}</strong>. Reconnect your MCP client: remove the connector and add it again, so its next connection works in that company.</p>`
		: "";
	const error = state.error
		? `<p class="error">${escapeHtml(state.error)}</p>`
		: "";

	const nextField = state.next
		? `<input type="hidden" name="next" value="${escapeHtml(state.next)}">`
		: "";
	const signOutHref = state.next
		? `/sign-out?next=${encodeURIComponent(state.next)}`
		: "/sign-out";

	const companies = state.choices
		.map((choice) =>
			choice.current
				? `<li><strong>${escapeHtml(choice.name)}</strong> <span class="muted">(${choice.role})</span> — current</li>`
				: `<li>
  <form method="post" action="/choose-company">
    <input type="hidden" name="organizationId" value="${escapeHtml(choice.id)}">
    ${nextField}
    <strong>${escapeHtml(choice.name)}</strong> <span class="muted">(${choice.role})</span>
    <button type="submit">Work in this company</button>
  </form>
</li>`,
		)
		.join("\n");

	return html(
		"Choose a company",
		`<h1>Choose a company</h1>
<p class="muted">Signed in as <strong>${escapeHtml(state.email)}</strong>. ${
			state.next
				? "A connection works in one company at a time. Choose the company this connection should work in, and you will continue to your client."
				: "A connection works in one company at a time, so choose it here, then reconnect your MCP client to work in it."
		}</p>
${switched}${error}
<ul class="companies">
${companies}
</ul>
<p class="muted">The company listed without a button is the one this browser session works in now. To work in another company, choose <strong>Work in this company</strong> beside it. Then remove the connector from your MCP client and add it again: the client keeps the company its connection was authorized for until it reconnects.</p>
<p class="muted">Only companies you belong to are listed. A company can be added by an admin of that company, through an invitation.</p>
<p class="muted"><a href="${escapeHtml(signOutHref)}">Sign in with another account</a></p>`,
		status,
	);
}

/** What the invitation page needs to say, decided by src/invitation-route.ts. */
export type InvitationPageState =
	| { kind: "invalid"; reason: string }
	| {
			kind: "signed-out";
			email: string;
			companyName: string;
			signInHref: string;
	  }
	| { kind: "wrong-email"; email: string; signedInAs: string }
	| { kind: "unverified"; email: string }
	| {
			kind: "ready";
			invitationId: string;
			email: string;
			companyName: string;
			signedInAs: string;
	  }
	| { kind: "accepted"; companyName: string }
	| { kind: "error"; message: string };

/**
 * The acceptance page for an invitation.
 *
 * The invitation ID in the URL is not a bearer token: it only names the
 * invitation. The person must already be signed in, the signed-in account must
 * be the invited address, and that address must be verified. A form posts back
 * to this server, so a page prefetch cannot join a company by accident.
 */
export function acceptInvitationPage(state: InvitationPageState): Response {
	switch (state.kind) {
		case "invalid":
			return html(
				"Invitation not available",
				`<h1>Invitation not available</h1>
<p class="muted">${escapeHtml(state.reason)}</p>
<p>Ask an admin of the company to send you a new invitation.</p>`,
				410,
			);

		case "signed-out":
			return html(
				"Sign in to accept",
				`<h1>Join ${escapeHtml(state.companyName)}</h1>
<p class="muted">This invitation is for <strong>${escapeHtml(state.email)}</strong>.</p>
<p>Sign in with that address, or create an account with it, and then come back to this page.</p>
<p><a href="${escapeHtml(state.signInHref)}">Sign in or create an account</a></p>`,
			);

		case "wrong-email":
			return html(
				"Wrong account",
				`<h1>This invitation is for someone else</h1>
<p class="muted">It was sent to <strong>${escapeHtml(state.email)}</strong>, but you are signed in as <strong>${escapeHtml(state.signedInAs)}</strong>.</p>
<p>Sign in with the invited address to accept it. An invitation link is not enough on its own.</p>`,
				403,
			);

		case "unverified":
			return html(
				"Verify your email first",
				`<h1>Verify your email first</h1>
<p class="muted">This invitation is for <strong>${escapeHtml(state.email)}</strong>.</p>
<p>Accepting needs an account whose email address is verified, so the server knows the person accepting is the person invited. This server sends no email, so an operator verifies the address with:</p>
<p><code>npm run verify-email -- ${escapeHtml(state.email)}</code></p>
<p>Then reopen this page.</p>`,
				403,
			);

		case "ready":
			return html(
				"Accept invitation",
				`<h1>Join ${escapeHtml(state.companyName)}</h1>
<p class="muted">You are signed in as <strong>${escapeHtml(state.signedInAs)}</strong>, the address this invitation was sent to.</p>
<form method="post" action="/accept-invitation">
  <input type="hidden" name="id" value="${escapeHtml(state.invitationId)}">
  <button type="submit">Join ${escapeHtml(state.companyName)}</button>
</form>
<p>After you join, reconnect this connector and choose the company to work in it.</p>`,
			);

		case "accepted":
			return html(
				"Invitation accepted",
				`<h1>You joined ${escapeHtml(state.companyName)}</h1>
<p>Reconnect your MCP client and choose this company to work in it. A connection's token speaks for one company for its whole life, so the company is chosen at connect time.</p>`,
			);

		case "error":
			return html(
				"Invitation not accepted",
				`<h1>Invitation not accepted</h1>
<p class="muted">${escapeHtml(state.message)}</p>
<p>Reopen the invitation link and try again, or ask an admin for a new invitation.</p>`,
				400,
			);
	}
}

/** What the /sso page needs to show, decided by src/sso.ts. */
export type SsoPageState =
	| { kind: "no-company" }
	| { kind: "not-member"; email: string }
	| { kind: "not-admin"; companyName: string }
	| {
			kind: "ready";
			companyName: string;
			companySlug: string;
			provider: {
				providerId: string;
				issuer: string;
				domain: string;
				redirectURI: string;
			} | null;
			error?: string;
			saved?: boolean;
	  };

/**
 * The company admin's single sign-on page.
 *
 * It shows either the linked provider (with the redirect URI to paste into
 * the provider's settings) or the form that links one. Nothing on this page
 * chooses the company: the session's active company, checked against
 * membership and role by src/sso.ts, decides which company the row belongs to.
 */
export function ssoPage(state: SsoPageState, status = 200): Response {
	switch (state.kind) {
		case "no-company":
			return html(
				"Choose a company first",
				`<h1>Choose a company first</h1>
<p class="muted">Your session does not name a company, so there is no company to configure.</p>
<p>Sign in again, or accept an invitation to a company, then return to this page.</p>
<p><a href="/sign-in?next=%2Fsso">Sign in</a></p>`,
				409,
			);

		case "not-member":
			return html(
				"Company not available",
				`<h1>Company not available</h1>
<p class="muted">Your session names a company that <strong>${escapeHtml(state.email)}</strong> is no longer a member of.</p>
<p>Sign in again to choose another company.</p>
<p><a href="/sign-in">Sign in</a></p>`,
				403,
			);

		case "not-admin":
			return html(
				"Admins only",
				`<h1>Admins only</h1>
<p class="muted">Single sign-on is a company setting, so only an admin of ${escapeHtml(state.companyName)} can change it.</p>
<p>Ask one of your company's admins to connect the identity provider.</p>`,
				403,
			);

		case "ready": {
			const saved = state.saved
				? `<p class="muted">Saved. Your provider is linked to ${escapeHtml(state.companyName)}.</p>`
				: "";
			const error = state.error
				? `<p class="error">${escapeHtml(state.error)}</p>`
				: "";

			if (state.provider) {
				const provider = state.provider;
				return html(
					`Single sign-on for ${state.companyName}`,
					`<h1>Single sign-on for ${escapeHtml(state.companyName)}</h1>
<p class="muted">Staff who sign in through this provider join ${escapeHtml(state.companyName)} as members.</p>
${saved}${error}
<p>Provider: <code>${escapeHtml(provider.providerId)}</code></p>
<p>Issuer: <code>${escapeHtml(provider.issuer)}</code></p>
<p>Email domain: <code>${escapeHtml(provider.domain)}</code></p>
<p>Redirect URI to allow at the provider:</p>
<p><code>${escapeHtml(provider.redirectURI)}</code></p>
<p>Staff sign in at <code>/sign-in</code> with their work email and choose <strong>Continue with your company</strong>.</p>
<form method="post" action="/sso/delete" onsubmit="return confirm('Remove the provider for this company?')">
  <input type="hidden" name="providerId" value="${escapeHtml(provider.providerId)}">
  <button type="submit">Remove provider</button>
</form>
<p><a href="/sso">Reload</a></p>`,
					status,
				);
			}

			return html(
				`Single sign-on for ${state.companyName}`,
				`<h1>Single sign-on for ${escapeHtml(state.companyName)}</h1>
<p class="muted">Link one OIDC identity provider (Okta, Entra ID, Google Workspace and others). Staff who sign in through it join ${escapeHtml(state.companyName)} as members.</p>
${saved}${error}
<form method="post" action="/sso/register">
  <label for="slug">Provider name</label>
  <input id="slug" name="slug" value="okta" maxlength="31" pattern="[a-z0-9][a-z0-9-]{0,30}" required>
  <p class="muted">A short id. It becomes <code>${escapeHtml(state.companySlug)}-&lt;name&gt;</code>.</p>

  <label for="issuer">Issuer</label>
  <input id="issuer" name="issuer" type="url" placeholder="https://acme.okta.com" required>

  <label for="domain">Email domain</label>
  <input id="domain" name="domain" placeholder="acme.com" required>

  <label for="clientId">Client ID</label>
  <input id="clientId" name="clientId" required>

  <label for="clientSecret">Client secret</label>
  <input id="clientSecret" name="clientSecret" type="password" autocomplete="off" required>

  <label for="discoveryEndpoint">Discovery URL (optional)</label>
  <input id="discoveryEndpoint" name="discoveryEndpoint" type="url" placeholder="Leave empty to use the issuer">

  <details>
    <summary>Set the endpoints by hand</summary>
    <label><input type="checkbox" name="skipDiscovery"> Skip discovery</label>
    <label for="authorizationEndpoint">Authorization endpoint</label>
    <input id="authorizationEndpoint" name="authorizationEndpoint" type="url">
    <label for="tokenEndpoint">Token endpoint</label>
    <input id="tokenEndpoint" name="tokenEndpoint" type="url">
    <label for="jwksEndpoint">JWKS endpoint</label>
    <input id="jwksEndpoint" name="jwksEndpoint" type="url">
    <label for="userInfoEndpoint">UserInfo endpoint (optional)</label>
    <input id="userInfoEndpoint" name="userInfoEndpoint" type="url">
  </details>

  <button type="submit">Connect provider</button>
</form>
<p>The server only contacts identity provider origins an operator allowed in <code>SSO_TRUSTED_ORIGINS</code>.</p>`,
				status,
			);
		}
	}
}

/** What an SSO sign-in landing page needs to say, decided by src/sso.ts. */
export type SsoLandingState =
	| { kind: "invalid"; reason: string }
	| {
			kind: "not-member";
			email: string;
			companyName: string;
			invitationPending: boolean;
	  }
	| { kind: "signed-in"; companyName: string }
	| { kind: "error"; message: string };

/**
 * The page an SSO sign-in lands on when there is nowhere else to go.
 *
 * Landing in a company is not the same as having a membership: the plugin
 * adds a member only when the provider names the company and no invitation is
 * pending. When it did not, this page says so instead of pretending.
 */
export function ssoLandingPage(
	state: SsoLandingState,
	status = 200,
): Response {
	switch (state.kind) {
		case "invalid":
			return html(
				"Sign-in link not available",
				`<h1>Sign-in link not available</h1>
<p class="muted">${escapeHtml(state.reason)}</p>
<p>Go to <a href="/sign-in">sign in</a> and try again.</p>`,
				404,
			);

		case "not-member":
			return html(
				"Not a member of that company",
				`<h1>Not a member of that company</h1>
<p class="muted">You signed in as <strong>${escapeHtml(state.email)}</strong>, but that account is not a member of ${escapeHtml(state.companyName)}.</p>
${
	state.invitationPending
		? `<p>Your invitation to ${escapeHtml(state.companyName)} is still pending. Open the invitation link your admin sent you and accept it first.</p>`
		: `<p>Ask an admin of ${escapeHtml(state.companyName)} for an invitation, or sign in with a different account.</p>`
}
<p><a href="/sign-in">Sign in again</a></p>`,
				403,
			);

		case "signed-in":
			return html(
				"Signed in",
				`<h1>Signed in to ${escapeHtml(state.companyName)}</h1>
<p>This browser session now names ${escapeHtml(state.companyName)}. Return to your MCP client and reconnect: a connection's token speaks for one company for its whole life.</p>
<p><a href="/">Continue</a></p>`,
			);

		case "error":
			return html(
				"Sign-in not finished",
				`<h1>Sign-in not finished</h1>
<p class="muted">${escapeHtml(state.message)}</p>
<p><a href="/sign-in">Try again</a></p>`,
				status,
			);
	}
}
