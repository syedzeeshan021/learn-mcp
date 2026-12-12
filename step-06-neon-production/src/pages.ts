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

function html(title: string, body: string): Response {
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
</style>
<body>
${body}
</body>
</html>`,
		{ headers: SECURITY_HEADERS },
	);
}

export function signInPage(): Response {
	return html(
		"Sign in",
		`<h1>Sign in to Stockroom</h1>
<p class="muted">Use your email and password. New here? Create an account below.</p>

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

<p id="error" class="error" hidden></p>

<script>
  const query = location.search.slice(1);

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

  function next() {
    // The signed authorize query is preserved: no open redirect.
    if (query) location.href = "/api/auth/oauth2/authorize?" + query;
    else document.body.insertAdjacentHTML("afterbegin", "<p>You are signed in.</p>");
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
</script>`,
	);
}

export function consentPage(): Response {
	return html(
		"Allow access",
		`<h1>Allow access?</h1>
<p class="muted">An app wants to use your Stockroom notes with your account.</p>

<p>App: <code id="client">unknown</code></p>
<p>Requested access: <code id="scope">basic</code></p>

<div class="row">
  <button id="allow" type="button">Allow</button>
  <button id="deny" type="button">Deny</button>
</div>

<p id="error" class="error" hidden></p>

<script>
  const params = new URLSearchParams(location.search);
  // Values are shown as text, never inserted as HTML.
  document.getElementById("client").textContent = params.get("client_id") || "unknown";
  document.getElementById("scope").textContent = params.get("scope") || "basic";

  async function decide(accept) {
    const errorBox = document.getElementById("error");
    errorBox.hidden = true;
    try {
      const response = await fetch("/api/auth/oauth2/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The whole signed query goes back, so the server can verify it.
        body: JSON.stringify({ accept, oauth_query: location.search.slice(1) }),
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
