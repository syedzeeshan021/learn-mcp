import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vitest";
import {
  BASE_URL,
  addMember,
  cookieHeader,
  createUser,
  findSsoProvider,
  insertSsoProvider,
  markEmailVerified,
  sessionActiveOrganization,
  signInCookie,
  storedMemberRole,
  switchCompany,
  workerFetch,
  type TestUser,
} from "./helpers";

/**
 * Per-company single sign-on.
 *
 * The plugin's OIDC handshake is exercised end to end against a stubbed
 * identity provider: the token and UserInfo endpoints are intercepted in
 * `globalThis.fetch`, while the sign-in, callback and landing requests travel
 * through this Worker exactly as a browser's would.
 */

const realFetch = globalThis.fetch;

/**
 * The test client follows redirects by default, which would hide every 303
 * this step relies on. Send them manually and inspect each hop.
 */
function fetchManual(input: string, init: RequestInit = {}): Promise<Response> {
  return workerFetch(input, { redirect: "manual", ...init });
}

afterEach(() => {
  globalThis.fetch = realFetch;
});

function uniqueDomain(): string {
  return `acme-${crypto.randomUUID().slice(0, 8)}.test`;
}

function form(fields: Record<string, string>): URLSearchParams {
  return new URLSearchParams({
    slug: "idp",
    clientId: "client-123",
    clientSecret: "client-secret-123",
    skipDiscovery: "on",
    ...fields,
  });
}

async function registerProvider(
  cookie: string,
  input: { issuer: string; domain: string; slug?: string },
  extra: Record<string, string> = {},
): Promise<Response> {
  return fetchManual(`${BASE_URL}/sso/register`, {
    method: "POST",
    headers: {
      cookie,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form({
      slug: input.slug ?? "idp",
      issuer: input.issuer,
      domain: input.domain,
      authorizationEndpoint: `${BASE_URL}/mock-idp/authorize`,
      tokenEndpoint: `${BASE_URL}/mock-idp/token`,
      jwksEndpoint: `${BASE_URL}/mock-idp/jwks`,
      userInfoEndpoint: `${BASE_URL}/mock-idp/userinfo`,
      ...extra,
    }),
  });
}

function savedProviderId(response: Response): string {
  const location = response.headers.get("location") ?? "";
  const saved = new URL(location, BASE_URL).searchParams.get("saved");
  if (!saved) throw new Error(`no provider id in ${location}`);
  return saved;
}

async function organizationSlug(orgId: string): Promise<string> {
  const row = await env.AUTH_DB.prepare(
    "select slug from organization where id = ?",
  )
    .bind(orgId)
    .first<{ slug: string }>();
  if (!row) throw new Error("organization not found");
  return row.slug;
}

async function providerCount(orgId: string): Promise<number> {
  const row = await env.AUTH_DB.prepare(
    "select count(*) as total from ssoProvider where organizationId = ?",
  )
    .bind(orgId)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

async function userIdByEmail(email: string): Promise<string | null> {
  const row = await env.AUTH_DB.prepare(
    "select id from user where email = ?",
  )
    .bind(email)
    .first<{ id: string }>();
  return row?.id ?? null;
}

describe("the /sso settings page", () => {
  it("has no public provider registration endpoint", async () => {
    // The plugin's own endpoint is disabled, so a provider cannot be created
    // without a signed-in admin and the company their session names.
    const response = await fetchManual(`${BASE_URL}/api/auth/sso/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        providerId: "sneaky",
        issuer: `${BASE_URL}/mock-idp`,
        domain: uniqueDomain(),
        oidcConfig: { clientId: "c", clientSecret: "s" },
      }),
    });

    expect(response.status).toBe(404);
  });

  it("asks a visitor without a session to sign in first", async () => {
    const response = await fetchManual(`${BASE_URL}/sso`);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/sign-in?next=%2Fsso");
  });

  it("refuses a member of the active company", async () => {
    const admin = await createUser("Sso Owner");
    const member = await createUser("Sso Plain Member");
    await addMember(admin.orgId, member.id, "member");

    // The person's own company is their oldest membership, so the session
    // must be switched to the admin's company before the page is opened.
    const cookie = await switchCompany(
      await signInCookie(member.email),
      admin.orgId,
    );

    const response = await registerProvider(cookie, {
      issuer: `${BASE_URL}/mock-idp`,
      domain: uniqueDomain(),
    });

    expect(response.status).toBe(403);
    expect(await providerCount(admin.orgId)).toBe(0);
  });

  it("connects a provider to the admin's company, not to a company named in the form", async () => {
    const admin = await createUser("Sso Admin");
    const other = await createUser("Sso Other");
    const domain = uniqueDomain();
    const cookie = await signInCookie(admin.email);

    const response = await registerProvider(
      cookie,
      { issuer: `${BASE_URL}/mock-idp`, domain },
      // A form field the route never reads. The company comes from the
      // signed-in session, so this must have no effect.
      { organizationId: other.orgId },
    );

    expect(response.status).toBe(303);

    const providerId = savedProviderId(response);
    expect(providerId).toBe(
      `${(await organizationSlug(admin.orgId)).toLowerCase()}-idp`,
    );

    const provider = await findSsoProvider(providerId);
    expect(provider?.organizationId).toBe(admin.orgId);
    expect(provider?.domain).toBe(domain);
  });

  it("shows the redirect URI and never the client secret", async () => {
    const admin = await createUser("Sso Page Admin");
    const cookie = await signInCookie(admin.email);
    const providerId = savedProviderId(
      await registerProvider(cookie, {
        issuer: `${BASE_URL}/mock-idp`,
        domain: uniqueDomain(),
      }),
    );

    const page = await fetchManual(`${BASE_URL}/sso`, {
      headers: { cookie },
    });
    const body = await page.text();

    expect(page.status).toBe(200);
    expect(body).toContain(providerId);
    expect(body).toContain(`${BASE_URL}/api/auth/sso/callback/${providerId}`);
    expect(body).not.toContain("client-secret-123");
  });

  it("refuses a second provider for the same company", async () => {
    const admin = await createUser("Sso Twice");
    const cookie = await signInCookie(admin.email);

    const first = await registerProvider(cookie, {
      issuer: `${BASE_URL}/mock-idp`,
      domain: uniqueDomain(),
    });
    expect(first.status).toBe(303);

    const second = await registerProvider(
      cookie,
      { issuer: `${BASE_URL}/mock-idp`, domain: uniqueDomain() },
      { slug: "second" },
    );

    expect(second.status).toBe(200);
    expect(await providerCount(admin.orgId)).toBe(1);
  });
});

describe("the /sso/start sign-in step", () => {
  it("sends the browser to the provider that matches the work email's domain", async () => {
    const admin = await createUser("Sso Router");
    const domain = uniqueDomain();
    const providerId = savedProviderId(
      await registerProvider(await signInCookie(admin.email), {
        issuer: `${BASE_URL}/mock-idp`,
        domain,
      }),
    );

    const response = await fetchManual(`${BASE_URL}/sso/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `someone@${domain}`, next: "/" }),
    });

    expect(response.status).toBe(200);
    const data = (await response.json()) as { url: string };
    const url = new URL(data.url);

    expect(`${url.origin}${url.pathname}`).toBe(
      `${BASE_URL}/mock-idp/authorize`,
    );
    expect(url.searchParams.get("client_id")).toBe("client-123");
    expect(url.searchParams.get("state")).toBeTruthy();
    expect(url.searchParams.get("redirect_uri")).toBe(
      `${BASE_URL}/api/auth/sso/callback/${providerId}`,
    );

    // The state cookie must reach the browser, or the callback cannot verify
    // the response it gets back from the provider.
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it("answers a domain no company has linked", async () => {
    const response = await fetchManual(`${BASE_URL}/sso/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "someone@unlinked-domain.test" }),
    });

    expect(response.status).toBe(404);
    const data = (await response.json()) as { message: string };
    expect(data.message).toContain("No company here signs in");
  });
});

describe("the /sso/landing step", () => {
  it("makes the provider's company active for someone who belongs to two", async () => {
    const admin = await createUser("Sso Land Admin");
    const person = await createUser("Sso Land Person");
    const domain = uniqueDomain();
    const providerId = `acme-${crypto.randomUUID().slice(0, 8)}`;

    await insertSsoProvider({
      providerId,
      orgId: admin.orgId,
      domain,
      issuer: `${BASE_URL}/mock-idp`,
      userId: admin.id,
    });
    await addMember(admin.orgId, person.id, "member");

    const before = await signInCookie(person.email);
    expect(await sessionActiveOrganization(before)).toBe(person.orgId);

    const response = await fetchManual(
      `${BASE_URL}/sso/landing?providerId=${providerId}&next=%2F`,
      { headers: { cookie: before } },
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");

    const after = cookieHeader(response.headers);
    expect(await sessionActiveOrganization(after)).toBe(admin.orgId);
    // The role is the one the invitation gave, not one SSO invents.
    expect(await storedMemberRole(admin.orgId, person.id)).toBe("member");
  });

  it("refuses someone the provider's company has not added", async () => {
    const admin = await createUser("Sso No Admin");
    const person = await createUser("Sso No Person");
    const domain = uniqueDomain();
    const providerId = `acme-${crypto.randomUUID().slice(0, 8)}`;

    await insertSsoProvider({
      providerId,
      orgId: admin.orgId,
      domain,
      issuer: `${BASE_URL}/mock-idp`,
      userId: admin.id,
    });

    const cookie = await signInCookie(person.email);
    const response = await fetchManual(
      `${BASE_URL}/sso/landing?providerId=${providerId}`,
      { headers: { cookie } },
    );

    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Not a member of that company");
    // A refusal leaves the session where it was.
    expect(await sessionActiveOrganization(cookie)).toBe(person.orgId);

    await env.AUTH_DB.prepare(
      `insert into invitation
         (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
       values (?, ?, ?, 'member', 'pending', ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        person.email,
        new Date(Date.now() + 3_600_000).toISOString(),
        new Date().toISOString(),
        admin.id,
      )
      .run();

    const withInvite = await fetchManual(
      `${BASE_URL}/sso/landing?providerId=${providerId}`,
      { headers: { cookie } },
    );
    expect(await withInvite.text()).toContain("invitation");
  });
});

describe("a whole SSO sign-in", () => {
  it("adds a new staff member to the provider's company as a member and lands there", async () => {
    const admin = await createUser("Sso Flow Admin");
    const domain = uniqueDomain();
    const providerId = savedProviderId(
      await registerProvider(await signInCookie(admin.email), {
        issuer: `${BASE_URL}/mock-idp`,
        domain,
      }),
    );

    const staffEmail = `staff-${crypto.randomUUID().slice(0, 8)}@${domain}`;

    // Stand in for the company's identity provider. Endpoints live on this
    // Worker's own origin, which Better Auth always trusts, so no extra
    // trusted origin is needed in the test.
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      if (url === `${BASE_URL}/mock-idp/token`) {
        return Response.json({
          access_token: "mock-access-token",
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email profile",
        });
      }

      if (url === `${BASE_URL}/mock-idp/userinfo`) {
        return Response.json({
          sub: `idp-${staffEmail}`,
          email: staffEmail,
          email_verified: true,
          name: "SSO Staff",
        });
      }

      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    // 1. The sign-in page asks this Worker which provider to use.
    const start = await fetchManual(`${BASE_URL}/sso/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: staffEmail, next: "/" }),
    });
    expect(start.status).toBe(200);
    const authorize = new URL(
      ((await start.json()) as { url: string }).url,
    );
    const state = authorize.searchParams.get("state");
    expect(state).toBeTruthy();

    // 2. The provider redirects back to the callback with a code.
    const callback = await fetchManual(
      `${BASE_URL}/api/auth/sso/callback/${providerId}?code=mock-code&state=${encodeURIComponent(state ?? "")}`,
      { headers: { cookie: cookieHeader(start.headers) } },
    );
    expect(callback.status).toBe(302);
    const landing = callback.headers.get("location") ?? "";
    expect(landing).toContain(`/sso/landing?providerId=${providerId}`);

    // 3. Landing makes the provider's company active.
    const landed = await fetchManual(landing, {
      headers: { cookie: cookieHeader(callback.headers) },
    });
    expect(landed.status).toBe(303);
    expect(landed.headers.get("location")).toBe("/");

    const sessionCookie = cookieHeader(landed.headers);
    expect(await sessionActiveOrganization(sessionCookie)).toBe(admin.orgId);

    // 4. The new account is a member, not an admin, and the personal company
    //    a new account always gets is not the one the session names.
    const staffId = await userIdByEmail(staffEmail);
    expect(staffId).toBeTruthy();
    expect(await storedMemberRole(admin.orgId, staffId ?? "")).toBe("member");

    const personal = await env.AUTH_DB.prepare(
      `select m.organizationId as orgId
         from member m
        where m.userId = ? and m.organizationId <> ?`,
    )
      .bind(staffId, admin.orgId)
      .first<{ orgId: string }>();
    expect(personal?.orgId).toBeTruthy();
    expect(await sessionActiveOrganization(sessionCookie)).not.toBe(
      personal?.orgId,
    );
  });

  it("keeps an existing member's role when they sign in through the provider", async () => {
    const admin = await createUser("Sso Keep Admin");
    const domain = uniqueDomain();
    const person: TestUser = await createUser(
      "Sso Keep Person",
      `keep-${crypto.randomUUID().slice(0, 8)}@${domain}`,
    );
    const providerId = savedProviderId(
      await registerProvider(await signInCookie(admin.email), {
        issuer: `${BASE_URL}/mock-idp`,
        domain,
      }),
    );
    await addMember(admin.orgId, person.id, "admin");

    // Linking an SSO identity to an existing password account needs that
    // account's own address verified. The operator's stand-in for the emailed
    // link (`npm run verify-email`) does exactly this update.
    await markEmailVerified(person.email);
    const verified = await env.AUTH_DB.prepare(
      "select emailVerified from user where id = ?",
    )
      .bind(person.id)
      .first<{ emailVerified: number }>();
    expect(verified?.emailVerified).toBe(1);

    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;

      if (url === `${BASE_URL}/mock-idp/token`) {
        return Response.json({
          access_token: "mock-access-token",
          token_type: "Bearer",
          expires_in: 3600,
        });
      }

      if (url === `${BASE_URL}/mock-idp/userinfo`) {
        return Response.json({
          sub: `idp-${person.id}`,
          email: person.email,
          email_verified: true,
          name: person.name,
        });
      }

      return realFetch(input as RequestInfo, init);
    }) as typeof fetch;

    const start = await fetchManual(`${BASE_URL}/sso/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: person.email }),
    });
    expect(start.status).toBe(200);
    const state = new URL(
      ((await start.json()) as { url: string }).url,
    ).searchParams.get("state");

    const callback = await fetchManual(
      `${BASE_URL}/api/auth/sso/callback/${providerId}?code=mock-code&state=${encodeURIComponent(state ?? "")}`,
      { headers: { cookie: cookieHeader(start.headers) } },
    );
    expect({
      status: callback.status,
      location: callback.headers.get("location") ?? "",
    }).toEqual({
      status: 302,
      location: expect.stringContaining(`/sso/landing?providerId=${providerId}`),
    });

    const landed = await fetchManual(callback.headers.get("location") ?? "/", {
      headers: { cookie: cookieHeader(callback.headers) },
    });
    expect(landed.status).toBe(200);

    // Linking leaves an existing membership alone, including its role.
    expect(await storedMemberRole(admin.orgId, person.id)).toBe("admin");
    expect({
      cookie: cookieHeader(landed.headers),
    }).toEqual({ cookie: expect.stringContaining("session_token") });
    expect(
      await sessionActiveOrganization(cookieHeader(landed.headers)),
    ).toBe(admin.orgId);
  });

  it("refuses to link an existing account whose own email is not verified", async () => {
    const admin = await createUser("Sso Unverified Admin");
    const domain = uniqueDomain();
    const person = await createUser(
      "Sso Unverified Person",
      `unverified-${crypto.randomUUID().slice(0, 8)}@${domain}`,
    );
    const providerId = savedProviderId(
      await registerProvider(await signInCookie(admin.email), {
        issuer: `${BASE_URL}/mock-idp`,
        domain,
      }),
    );
    await addMember(admin.orgId, person.id, "member");

    // No mock IdP fetch is stubbed: the route must stop before any handshake.
    const response = await fetchManual(`${BASE_URL}/sso/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: person.email }),
    });

    expect(response.status).toBe(403);
    const data = (await response.json()) as { message: string };
    expect(data.message).toContain("npm run verify-email");
    expect(data.message).toContain(person.email);

    // Nothing moved: the provider is still the admin's, the account is still
    // unverified, and no SSO account was linked to it.
    expect((await findSsoProvider(providerId))?.organizationId).toBe(
      admin.orgId,
    );
    const verified = await env.AUTH_DB.prepare(
      "select emailVerified from user where id = ?",
    )
      .bind(person.id)
      .first<{ emailVerified: number }>();
    expect(verified?.emailVerified).toBe(0);
    const linked = await env.AUTH_DB.prepare(
      "select count(*) as total from account where userId = ? and providerId = ?",
    )
      .bind(person.id, providerId)
      .first<{ total: number }>();
    expect(linked?.total).toBe(0);
  });
});
