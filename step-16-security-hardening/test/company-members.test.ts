import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import {
  BASE_URL,
  callToolConfirmed as callTool,
  createUser,
  mintToken,
  setMemberRole,
  TEST_PASSWORD,
  testAuth,
  workerFetch,
  type McpResponse,
  type TestUser,
} from "./helpers";

/**
 * Companies and members: the control plane, in Better Auth's D1 tables.
 *
 * The tools have an OAuth token, not a browser session, so they write through
 * the organization plugin's database adapter and check the caller's admin role
 * themselves. The tests therefore check both halves: what the tools decide, and
 * what is really in D1 afterwards. The acceptance page is tested through the
 * Worker, with a real sign-in cookie, because that is the only part with a
 * session.
 */

async function membership(
  orgId: string,
  userId: string,
): Promise<{ id: string; role: string } | null> {
  return env.AUTH_DB.prepare(
    "select id, role from member where organizationId = ? and userId = ?",
  )
    .bind(orgId, userId)
    .first<{ id: string; role: string }>();
}

async function invitations(
  orgId: string,
): Promise<Array<{ id: string; email: string; status: string }>> {
  const { results } = await env.AUTH_DB.prepare(
    "select id, email, status from invitation where organizationId = ? order by createdAt",
  )
    .bind(orgId)
    .all<{ id: string; email: string; status: string }>();

  return results;
}

function structured(response: McpResponse): Record<string, unknown> {
  return response.body.result.structuredContent ?? {};
}

/** Mark an address verified, as an emailed link would. */
async function verifyEmail(email: string): Promise<void> {
  await env.AUTH_DB.prepare(
    "update user set emailVerified = 1 where lower(email) = ?",
  )
    .bind(email.toLowerCase())
    .run();
}

/** Sign in through Better Auth and reduce its cookies to a Cookie header. */
async function signIn(email: string): Promise<string> {
  const auth = testAuth();
  const { headers } = await auth.api.signInEmail({
    body: { email, password: TEST_PASSWORD },
    returnHeaders: true,
  });

  return headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

function invitationUrl(id: string): string {
  return `${BASE_URL}/accept-invitation?id=${encodeURIComponent(id)}`;
}

describe("list_my_companies", () => {
  it("lists both companies and marks the one this token works in", async () => {
    const member = await createUser("Companies member");
    const host = await createUser("Companies host");
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        host.orgId,
        member.id,
        "member",
        new Date().toISOString(),
      )
      .run();

    const response = await callTool(
      await mintToken(member),
      "list_my_companies",
      {},
    );

    expect(response.status).toBe(200);
    const companies = structured(response).companies as Array<{
      id: string;
      name: string;
      role: string;
      current: boolean;
    }>;

    expect(companies).toHaveLength(2);

    const own = companies.find((company) => company.id === member.orgId);
    expect(own).toMatchObject({ role: "admin", current: true });

    const joined = companies.find((company) => company.id === host.orgId);
    expect(joined).toMatchObject({ role: "member", current: false });

    // The tool says how to switch, because no tool can.
    expect(response.body.result.content[0]?.text).toMatch(/reconnect/);
  }, 30_000);
});

describe("invite_member", () => {
  it("refuses a member and writes nothing", async () => {
    const user = await createUser("Invite member refusal");
    await setMemberRole(user.orgId, user.id, "member");

    const response = await callTool(await mintToken(user), "invite_member", {
      email: "newcomer@example.com",
    });

    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(/403 Forbidden/);
    expect(await invitations(user.orgId)).toHaveLength(0);
  }, 30_000);

  it("creates a pending invitation without adding a member", async () => {
    const admin = await createUser("Invite admin");
    const email = `invitee-${crypto.randomUUID()}@example.com`;

    const response = await callTool(await mintToken(admin), "invite_member", {
      email,
      role: "admin",
    });

    expect(response.body.result.isError).toBeFalsy();
    const result = structured(response);
    expect(result).toMatchObject({ email, role: "admin" });
    expect(String(result.acceptUrl)).toContain("/accept-invitation?id=");

    const rows = await invitations(admin.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email, status: "pending" });

    // The invitation is a pending decision, not a membership.
    const member = await env.AUTH_DB.prepare(
      "select m.id from member m join user u on u.id = m.userId where u.email = ?",
    )
      .bind(email)
      .first();
    expect(member).toBeNull();
  }, 30_000);

  it("refreshes the same pending invitation instead of duplicating it", async () => {
    const admin = await createUser("Invite refresh");
    const token = await mintToken(admin);
    const email = `refresh-${crypto.randomUUID()}@example.com`;

    const first = await callTool(token, "invite_member", { email });
    const second = await callTool(token, "invite_member", {
      email,
      role: "admin",
    });

    expect(structured(second).invitationId).toBe(
      structured(first).invitationId,
    );
    expect(structured(second).role).toBe("admin");

    const rows = await invitations(admin.orgId);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe("pending");
  }, 30_000);

  it("refuses an address that is already a member", async () => {
    const admin = await createUser("Invite member already");
    const guest = await createUser("Invite member already guest");
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        guest.id,
        "member",
        new Date().toISOString(),
      )
      .run();

    const response = await callTool(await mintToken(admin), "invite_member", {
      email: guest.email,
    });

    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(/409 Conflict/);
    expect(await invitations(admin.orgId)).toHaveLength(0);
  }, 30_000);
});

describe("remove_member", () => {
  it("removes a member, whose token is refused on its next call", async () => {
    const admin = await createUser("Remove admin");
    const guest = await createUser("Remove guest");
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        guest.id,
        "member",
        new Date().toISOString(),
      )
      .run();

    const guestToken = await mintToken(guest, { orgId: admin.orgId });
    const before = await callTool(guestToken, "list_my_companies", {});
    expect(before.status).toBe(200);

    const response = await callTool(await mintToken(admin), "remove_member", {
      email: guest.email,
    });
    expect(response.body.result.isError).toBeFalsy();
    expect(structured(response)).toEqual({ email: guest.email, removed: true });

    expect(await membership(admin.orgId, guest.id)).toBeNull();

    // The token is still valid; the membership it names is not.
    const after = await callTool(guestToken, "list_my_companies", {});
    expect(after.status).toBe(403);
  }, 30_000);

  it("refuses to remove someone from another company", async () => {
    const admin = await createUser("Remove cross admin");
    const outsider = await createUser("Remove cross outsider");

    const response = await callTool(await mintToken(admin), "remove_member", {
      email: outsider.email,
    });

    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(/404 Not Found/);
    // Their own company is untouched.
    expect(await membership(outsider.orgId, outsider.id)).not.toBeNull();
    const ownCall = await callTool(
      await mintToken(outsider),
      "list_my_companies",
      {},
    );
    expect(ownCall.status).toBe(200);
  }, 30_000);

  it("refuses to remove the company's only admin", async () => {
    const admin = await createUser("Remove last admin");

    const response = await callTool(await mintToken(admin), "remove_member", {
      email: admin.email,
    });

    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(/409 Conflict/);
    expect(await membership(admin.orgId, admin.id)).not.toBeNull();
  }, 30_000);

  it("lets one admin remove another admin", async () => {
    const first = await createUser("Remove two admins first");
    const second = await createUser("Remove two admins second");
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        first.orgId,
        second.id,
        "admin",
        new Date().toISOString(),
      )
      .run();

    const response = await callTool(await mintToken(first), "remove_member", {
      email: second.email,
    });

    expect(response.body.result.isError).toBeFalsy();
    expect(await membership(first.orgId, second.id)).toBeNull();
  }, 30_000);

  it("deletes a pending invitation for the removed address", async () => {
    const admin = await createUser("Remove pending admin");
    const guest = await createUser("Remove pending guest");
    const token = await mintToken(admin);

    await callTool(token, "invite_member", { email: guest.email });
    expect(await invitations(admin.orgId)).toHaveLength(1);

    // As if the invitation had been accepted.
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        guest.id,
        "member",
        new Date().toISOString(),
      )
      .run();

    await callTool(token, "remove_member", { email: guest.email });

    // Otherwise the removed person could rejoin from the old link.
    expect(await invitations(admin.orgId)).toHaveLength(0);
  }, 30_000);

  it("refuses a member", async () => {
    const admin = await createUser("Remove member caller admin");
    const caller = await createUser("Remove member caller");
    const guest = await createUser("Remove member caller guest");

    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        guest.id,
        "member",
        new Date().toISOString(),
      )
      .run();
    await env.AUTH_DB.prepare(
      "insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)",
    )
      .bind(
        crypto.randomUUID(),
        admin.orgId,
        caller.id,
        "member",
        new Date().toISOString(),
      )
      .run();

    const response = await callTool(
      await mintToken(caller, { orgId: admin.orgId }),
      "remove_member",
      { email: guest.email },
    );

    expect(response.body.result.isError).toBe(true);
    expect(response.body.result.content[0]?.text).toMatch(/403 Forbidden/);
    expect(await membership(admin.orgId, guest.id)).not.toBeNull();
  }, 30_000);
});

describe("accepting an invitation", () => {
  async function invite(
    admin: TestUser,
    email: string,
  ): Promise<{ id: string; url: string }> {
    const response = await callTool(await mintToken(admin), "invite_member", {
      email,
    });
    expect(response.body.result.isError).toBeFalsy();
    const id = String(structured(response).invitationId);
    return { id, url: invitationUrl(id) };
  }

  it("refuses an unknown invitation", async () => {
    const response = await workerFetch(
      `${BASE_URL}/accept-invitation?id=${crypto.randomUUID()}`,
    );

    expect(response.status).toBe(410);
    expect(await response.text()).toMatch(/Invitation not available/);
  }, 30_000);

  it("asks a signed-out visitor to sign in with the invited address", async () => {
    const admin = await createUser("Accept signed out admin");
    const email = `signed-out-${crypto.randomUUID()}@example.com`;
    const { url } = await invite(admin, email);

    const response = await workerFetch(url);

    expect(response.status).toBe(200);
    const page = await response.text();
    expect(page).toContain(email);
    expect(page).toMatch(/\/sign-in\?next=/);
  }, 30_000);

  it("refuses a signed-in visitor who is not the invited person", async () => {
    const admin = await createUser("Accept wrong admin");
    const stranger = await createUser("Accept wrong stranger");
    const email = `wrong-${crypto.randomUUID()}@example.com`;
    const { url } = await invite(admin, email);

    const response = await workerFetch(url, {
      headers: { cookie: await signIn(stranger.email) },
    });

    expect(response.status).toBe(403);
    const page = await response.text();
    expect(page).toMatch(/This invitation is for someone else/);
  }, 30_000);

  it("refuses an account whose email is not verified", async () => {
    const admin = await createUser("Accept unverified admin");
    const invitee = await createUser("Accept unverified invitee");
    const { url } = await invite(admin, invitee.email);
    const cookie = await signIn(invitee.email);

    const get = await workerFetch(url, { headers: { cookie } });
    expect(get.status).toBe(403);
    expect(await get.text()).toMatch(/Verify your email first/);

    // A POST cannot skip the check either.
    const post = await workerFetch(url, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ id: new URL(url).searchParams.get("id")! }),
    });
    expect(post.status).toBe(403);
    expect(await membership(admin.orgId, invitee.id)).toBeNull();
  }, 30_000);

  it("joins on POST for the verified invited account", async () => {
    const admin = await createUser("Accept admin");
    const invitee = await createUser("Accept invitee");
    await verifyEmail(invitee.email);
    const { id, url } = await invite(admin, invitee.email);
    const cookie = await signIn(invitee.email);

    // A page load only shows the form: joining is a write.
    const get = await workerFetch(url, { headers: { cookie } });
    expect(get.status).toBe(200);
    expect(await get.text()).toMatch(/Join/);
    expect(await membership(admin.orgId, invitee.id)).toBeNull();

    const post = await workerFetch(url, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ id }),
    });

    expect(post.status).toBe(200);
    expect(await post.text()).toMatch(/You joined/);

    expect(await membership(admin.orgId, invitee.id)).toMatchObject({
      role: "member",
    });
    expect((await invitations(admin.orgId))[0]).toMatchObject({
      status: "accepted",
    });

    // The invitation also became the session's active company.
    const session = await env.AUTH_DB.prepare(
      "select activeOrganizationId from session where userId = ? order by createdAt desc limit 1",
    )
      .bind(invitee.id)
      .first<{ activeOrganizationId: string | null }>();
    expect(session?.activeOrganizationId).toBe(admin.orgId);

    // A token for the new company works and marks it as current.
    const joined = await callTool(
      await mintToken(invitee, { orgId: admin.orgId }),
      "list_my_companies",
      {},
    );
    expect(joined.status).toBe(200);
    const companies = structured(joined).companies as Array<{
      id: string;
      current: boolean;
    }>;
    expect(companies.find((company) => company.id === admin.orgId)?.current).toBe(
      true,
    );
  }, 60_000);

  it("refuses an expired invitation", async () => {
    const admin = await createUser("Accept expired admin");
    const invitee = await createUser("Accept expired invitee");
    await verifyEmail(invitee.email);
    const { id, url } = await invite(admin, invitee.email);

    await env.AUTH_DB.prepare(
      "update invitation set expiresAt = ? where id = ?",
    )
      .bind(new Date(Date.now() - 60_000).toISOString(), id)
      .run();

    const response = await workerFetch(url, {
      headers: { cookie: await signIn(invitee.email) },
    });

    expect(response.status).toBe(410);
    expect(await response.text()).toMatch(/expired/);
    expect(await membership(admin.orgId, invitee.id)).toBeNull();
  }, 60_000);

  it("clears the company from a removed member's session", async () => {
    const admin = await createUser("Accept removal admin");
    const invitee = await createUser("Accept removal invitee");
    await verifyEmail(invitee.email);
    const { id, url } = await invite(admin, invitee.email);
    const cookie = await signIn(invitee.email);

    const accepted = await workerFetch(url, {
      method: "POST",
      headers: {
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ id }),
    });
    expect(accepted.status).toBe(200);
    expect(await membership(admin.orgId, invitee.id)).not.toBeNull();

    await callTool(await mintToken(admin), "remove_member", {
      email: invitee.email,
    });

    // A later sign-in must not land in a company the person has left.
    const session = await env.AUTH_DB.prepare(
      "select activeOrganizationId from session where userId = ? order by createdAt desc limit 1",
    )
      .bind(invitee.id)
      .first<{ activeOrganizationId: string | null }>();
    expect(session?.activeOrganizationId).toBeNull();
  }, 60_000);
});
