// A stand-in for WorkOS's API: the calls the hub makes through @workos-inc/node, kept in memory.
// It signs access tokens with a key made at start, and prints each one-time code instead of
// emailing it. The tests run it in-process; the web app can use it for a local run:
//
//   node test/workos-stand-in.ts        # listens on 127.0.0.1:4100, or PORT
//
// then start the hub with WORKOS_API_URL=http://127.0.0.1:4100, WORKOS_CLIENT_ID and
// WORKOS_API_KEY as printed (docs/auth.md, section 3.2). Never use it outside a developer's machine.
import { randomBytes, randomInt } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";

export const CLIENT_ID = "client_01STANDIN";
export const API_KEY = "sk_test_stand_in";

export type StandInOptions = {
  port?: number;
  /** Print nothing, not even the codes. */
  quiet?: boolean;
  /** How long an access token lives. */
  accessTokenSeconds?: number;
  /** Answer a code request for an address with no account this much later: the hub must not show it. */
  unknownEmailDelayMs?: number;
};

type User = { id: string; email: string };
type Org = { id: string; name: string };
type Membership = {
  id: string;
  userId: string;
  organizationId: string;
  status: "active" | "inactive" | "pending";
  role: { slug: string };
  createdAt: string;
  updatedAt: string;
};
type InvitationRecord = {
  id: string;
  email: string;
  organizationId: string | null;
  inviterUserId: string | null;
  acceptedUserId: string | null;
  roleSlug: string | null;
  token: string;
  state: "pending" | "accepted" | "expired" | "revoked";
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
};
type SessionRecord = {
  id: string;
  userId: string;
  organizationId?: string;
  status: "active" | "expired" | "revoked";
  expiresAt: string;
  endedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

const newId = (prefix: string) => `${prefix}_01${randomBytes(12).toString("hex").toUpperCase()}`;
const stamp = () => new Date().toISOString();
const userJson = (user: User) => ({
  object: "user",
  id: user.id,
  email: user.email,
  email_verified: true,
  first_name: null,
  last_name: null,
  profile_picture_url: null,
  created_at: stamp(),
  updated_at: stamp(),
});
const orgJson = (org: Org) => ({
  object: "organization",
  id: org.id,
  name: org.name,
  allow_profiles_outside_organization: false,
  domains: [],
  created_at: stamp(),
  updated_at: stamp(),
});
const listJson = (data: unknown[]) => ({
  object: "list",
  data,
  list_metadata: { before: null, after: null },
});

export async function startWorkosStandIn(options: StandInOptions = {}) {
  const keys = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "stand-in", alg: "RS256", use: "sig" };
  const users = new Map<string, User>(); // by lowercase email
  const usersById = new Map<string, User>();
  const orgs = new Map<string, Org>();
  const memberships = new Map<string, Membership>(); // by membership id
  const invitations = new Map<string, InvitationRecord>(); // by invitation id
  const sessions = new Map<string, SessionRecord>(); // by session id
  const codes = new Map<string, string>(); // email -> the last code
  const refreshTokens = new Map<string, { user: User; org?: string; sid: string }>();
  const pending = new Map<string, User>();
  const revoked = new Set<string>(); // session ids
  const failPaths = new Set<string>(); // optional fault injection for tests
  const hooks: {
    beforeRoute?: (info: { method: string; path: string }) => void | Promise<void>;
    afterRoute?: (info: { method: string; path: string; status: number }) => void | Promise<void>;
  } = {};
  let url = "";
  const issuer = () => `${url}/user_management/${CLIENT_ID}`;

  const ensureUser = (rawEmail: string): User => {
    const email = rawEmail.toLowerCase();
    const existing = users.get(email);
    if (existing) return existing;
    const created: User = { id: newId("user"), email };
    users.set(email, created);
    usersById.set(created.id, created);
    return created;
  };

  const findMembership = (userId: string, organizationId: string) =>
    [...memberships.values()].find(
      (m) => m.userId === userId && m.organizationId === organizationId,
    );

  const ensureActiveMembership = (userId: string, organizationId: string): Membership => {
    const existing = findMembership(userId, organizationId);
    const now = stamp();
    if (existing) {
      existing.status = "active";
      existing.updatedAt = now;
      return existing;
    }
    const created: Membership = {
      id: newId("om"),
      userId,
      organizationId,
      status: "active",
      role: { slug: "member" },
      createdAt: now,
      updatedAt: now,
    };
    memberships.set(created.id, created);
    return created;
  };

  const isActiveMember = (userId: string, organizationId: string) =>
    findMembership(userId, organizationId)?.status === "active";

  const membershipJson = (m: Membership) => {
    const user = usersById.get(m.userId);
    const org = orgs.get(m.organizationId);
    return {
      object: "organization_membership",
      id: m.id,
      user_id: m.userId,
      organization_id: m.organizationId,
      organization_name: org?.name,
      status: m.status,
      role: m.role,
      created_at: m.createdAt,
      updated_at: m.updatedAt,
      ...(user ? { user: userJson(user) } : {}),
    };
  };

  const invitationJson = (inv: InvitationRecord) => ({
    object: "invitation",
    id: inv.id,
    email: inv.email,
    state: inv.state,
    accepted_at: inv.acceptedAt,
    revoked_at: inv.revokedAt,
    expires_at: inv.expiresAt,
    organization_id: inv.organizationId,
    inviter_user_id: inv.inviterUserId,
    accepted_user_id: inv.acceptedUserId,
    role_slug: inv.roleSlug,
    token: inv.token,
    accept_invitation_url: `${url}/accept-invitation?token=${inv.token}`,
    created_at: inv.createdAt,
    updated_at: inv.updatedAt,
  });

  const sessionJson = (s: SessionRecord) => ({
    object: "session",
    id: s.id,
    user_id: s.userId,
    ip_address: "127.0.0.1",
    user_agent: "stand-in",
    ...(s.organizationId ? { organization_id: s.organizationId } : {}),
    auth_method: "MagicAuth",
    status: s.status,
    expires_at: s.expiresAt,
    ended_at: s.endedAt,
    created_at: s.createdAt,
    updated_at: s.updatedAt,
  });

  /**
   * An access token as WorkOS signs one; `claims` overrides any of it, for tests of bad tokens.
   * `expires` is jose's: a number is a time in epoch seconds, a string is from now ("5m").
   */
  const sign = (
    claims: JWTPayload,
    expires: string | number = `${options.accessTokenSeconds ?? 300}s`,
  ) =>
    new SignJWT({ iss: issuer(), client_id: CLIENT_ID, ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "stand-in" })
      .setIssuedAt()
      .setExpirationTime(expires)
      .sign(keys.privateKey);

  const orgsOf = (user: User) => [...orgs.values()].filter((o) => isActiveMember(user.id, o.id));

  async function session(user: User, org: string | undefined, sid = newId("session")) {
    const refresh = newId("rt");
    refreshTokens.set(refresh, { user, org, sid });
    const now = stamp();
    const existing = sessions.get(sid);
    if (existing) {
      existing.organizationId = org;
      existing.updatedAt = now;
    } else {
      sessions.set(sid, {
        id: sid,
        userId: user.id,
        organizationId: org,
        status: "active",
        expiresAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
        endedAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    return {
      user: userJson(user),
      organization_id: org,
      access_token: await sign({
        sub: user.id,
        sid,
        ...(org ? { org_id: org, role: "member" } : {}),
      }),
      refresh_token: refresh,
      authentication_method: "MagicAuth",
    };
  }

  async function signedIn(user: User): Promise<[number, unknown]> {
    const mine = orgsOf(user);
    if (mine.length < 2) return [200, await session(user, mine[0]?.id)];
    const token = newId("pat");
    pending.set(token, user);
    return [
      403,
      {
        code: "organization_selection_required",
        message: "The user must choose an organization.",
        pending_authentication_token: token,
        organizations: mine.map(({ id, name }) => ({ id, name })),
        user: userJson(user),
      },
    ];
  }

  const invalidGrant = (why: string): [number, unknown] => [
    400,
    { error: "invalid_grant", error_description: why },
  ];

  async function authenticate(body: Record<string, string>): Promise<[number, unknown]> {
    if (body.client_id !== CLIENT_ID || body.client_secret !== API_KEY) {
      return [400, { error: "invalid_client", error_description: "Unknown client." }];
    }
    if (body.grant_type === "urn:workos:oauth:grant-type:magic-auth:code") {
      const email = String(body.email).toLowerCase();
      if (!codes.has(email) || codes.get(email) !== body.code) {
        return [400, { code: "invalid_one_time_code", message: "The code is not valid." }];
      }
      codes.delete(email);
      // Magic Auth signs a new address up.
      const user = ensureUser(email);
      if (body.invitation_token) {
        const inv = [...invitations.values()].find((i) => i.token === body.invitation_token);
        if (
          inv?.state !== "pending" ||
          !inv.organizationId ||
          Date.parse(inv.expiresAt) <= Date.now() ||
          inv.email.toLowerCase() !== email
        ) {
          return [400, { code: "invalid_invitation", message: "The invitation is not valid." }];
        }
        const now = stamp();
        inv.state = "accepted";
        inv.acceptedAt = now;
        inv.acceptedUserId = user.id;
        inv.updatedAt = now;
        ensureActiveMembership(user.id, inv.organizationId);
        return [200, await session(user, inv.organizationId)];
      }
      return signedIn(user);
    }
    if (body.grant_type === "refresh_token") {
      const held = refreshTokens.get(body.refresh_token);
      refreshTokens.delete(body.refresh_token); // rotated
      if (!held || revoked.has(held.sid)) return invalidGrant("The session has ended.");
      const org = body.organization_id ?? held.org;
      if (org && !isActiveMember(held.user.id, org)) return invalidGrant("Not a member.");
      return [200, await session(held.user, org, held.sid)];
    }
    if (body.grant_type === "urn:workos:oauth:grant-type:organization-selection") {
      const user = pending.get(body.pending_authentication_token);
      pending.delete(body.pending_authentication_token);
      if (!user || !isActiveMember(user.id, body.organization_id)) {
        return invalidGrant("No such pending sign-in.");
      }
      return [200, await session(user, body.organization_id)];
    }
    return invalidGrant("Unsupported grant.");
  }

  async function route(
    method: string,
    path: string,
    search: URLSearchParams,
    body: Record<string, string>,
    authorized: boolean,
  ): Promise<[number, unknown]> {
    if (
      method === "GET" &&
      path === `/user_management/${CLIENT_ID}/.well-known/openid-configuration`
    ) {
      return [200, { issuer: issuer(), jwks_uri: `${url}/sso/jwks/${CLIENT_ID}` }];
    }
    if (method === "GET" && path === `/sso/jwks/${CLIENT_ID}`) return [200, { keys: [jwk] }];
    if (!authorized) return [401, { message: "Unauthorized" }];

    for (const prefix of failPaths) {
      if (path.startsWith(prefix)) return [503, { message: "Service unavailable" }];
    }

    if (method === "POST" && path === "/user_management/magic_auth") {
      const email = String(body.email).toLowerCase();
      if (!users.has(email) && options.unknownEmailDelayMs) {
        await new Promise((resolve) => setTimeout(resolve, options.unknownEmailDelayMs));
      }
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      codes.set(email, code);
      if (!options.quiet) console.log(`[workos stand-in] one-time code for ${email}: ${code}`);
      const expires = new Date(Date.now() + 10 * 60_000).toISOString();
      const magic = { object: "magic_auth", id: newId("magic_auth"), email, code };
      return [
        201,
        {
          ...magic,
          user_id: users.get(email)?.id ?? null,
          expires_at: expires,
          created_at: stamp(),
          updated_at: stamp(),
        },
      ];
    }
    if (method === "POST" && path === "/user_management/authenticate") return authenticate(body);

    // Organizations
    if (method === "POST" && path === "/organizations") {
      const org = { id: newId("org"), name: String(body.name) };
      orgs.set(org.id, org);
      return [201, orgJson(org)];
    }
    if (method === "GET" && path.startsWith("/organizations/")) {
      const org = orgs.get(decodeURIComponent(path.slice("/organizations/".length)));
      return org ? [200, orgJson(org)] : [404, { message: "Not found" }];
    }
    if (method === "PUT" && path.startsWith("/organizations/")) {
      const org = orgs.get(decodeURIComponent(path.slice("/organizations/".length)));
      if (!org) return [404, { message: "Not found" }];
      if (typeof body.name === "string") org.name = body.name;
      return [200, orgJson(org)];
    }

    // Users & user sessions
    if (method === "GET" && path === "/user_management/users") {
      const emailFilter = search.get("email")?.toLowerCase();
      const orgFilter = search.get("organization_id");
      const matched = [...users.values()].filter((u) => {
        if (emailFilter && u.email.toLowerCase() !== emailFilter) return false;
        if (
          orgFilter &&
          ![...memberships.values()].some(
            (m) => m.userId === u.id && m.organizationId === orgFilter,
          )
        ) {
          return false;
        }
        return true;
      });
      return [200, listJson(matched.map(userJson))];
    }
    const userSessionsMatch = /^\/user_management\/users\/([^/]+)\/sessions$/.exec(path);
    if (method === "GET" && userSessionsMatch) {
      const userId = decodeURIComponent(userSessionsMatch[1] as string);
      const matched = [...sessions.values()].filter((s) => s.userId === userId);
      return [200, listJson(matched.map(sessionJson))];
    }
    if (method === "GET" && path.startsWith("/user_management/users/")) {
      const userId = decodeURIComponent(path.slice("/user_management/users/".length));
      const user = usersById.get(userId);
      return user ? [200, userJson(user)] : [404, { message: "Not found" }];
    }

    // Organization memberships
    if (method === "POST" && path === "/user_management/organization_memberships") {
      if (!orgs.has(body.organization_id)) return [404, { message: "No such organization" }];
      const membership = ensureActiveMembership(body.user_id, body.organization_id);
      return [201, membershipJson(membership)];
    }
    if (method === "GET" && path === "/user_management/organization_memberships") {
      const orgFilter = search.get("organization_id");
      const userFilter = search.get("user_id");
      const statusesParam = search.get("statuses");
      const allowedStatuses = statusesParam
        ? new Set(statusesParam.split(",").filter(Boolean))
        : new Set(["active", "pending"]);
      const matched = [...memberships.values()].filter((m) => {
        if (orgFilter && m.organizationId !== orgFilter) return false;
        if (userFilter && m.userId !== userFilter) return false;
        if (!allowedStatuses.has(m.status)) return false;
        return true;
      });
      return [200, listJson(matched.map(membershipJson))];
    }
    const membershipAction =
      /^\/user_management\/organization_memberships\/([^/]+)\/(deactivate|reactivate)$/.exec(path);
    if (method === "PUT" && membershipAction) {
      const m = memberships.get(decodeURIComponent(membershipAction[1] as string));
      if (!m) return [404, { message: "Not found" }];
      m.status = membershipAction[2] === "deactivate" ? "inactive" : "active";
      m.updatedAt = stamp();
      return [200, membershipJson(m)];
    }

    // Invitations (match by_token and action routes before bare /:id)
    if (method === "POST" && path === "/user_management/invitations") {
      if (body.organization_id && !orgs.has(body.organization_id)) {
        return [404, { message: "No such organization" }];
      }
      const now = stamp();
      const days = Number(body.expires_in_days ?? 7) || 7;
      const inv: InvitationRecord = {
        id: newId("invitation"),
        email: String(body.email).toLowerCase(),
        organizationId: body.organization_id ?? null,
        inviterUserId: body.inviter_user_id ?? null,
        acceptedUserId: null,
        roleSlug: body.role_slug ?? null,
        token: newId("tok"),
        state: "pending",
        expiresAt: new Date(Date.now() + days * 24 * 3600_000).toISOString(),
        acceptedAt: null,
        revokedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      invitations.set(inv.id, inv);
      return [201, invitationJson(inv)];
    }
    if (method === "GET" && path === "/user_management/invitations") {
      const orgFilter = search.get("organization_id");
      const emailFilter = search.get("email")?.toLowerCase();
      const matched = [...invitations.values()].filter((inv) => {
        if (orgFilter && inv.organizationId !== orgFilter) return false;
        if (emailFilter && inv.email.toLowerCase() !== emailFilter) return false;
        return true;
      });
      return [200, listJson(matched.map(invitationJson))];
    }
    if (method === "GET" && path.startsWith("/user_management/invitations/by_token/")) {
      const token = decodeURIComponent(path.slice("/user_management/invitations/by_token/".length));
      const inv = [...invitations.values()].find((i) => i.token === token);
      return inv ? [200, invitationJson(inv)] : [404, { message: "Not found" }];
    }
    const inviteAction = /^\/user_management\/invitations\/([^/]+)\/(accept|revoke|resend)$/.exec(
      path,
    );
    if (method === "POST" && inviteAction) {
      const inv = invitations.get(decodeURIComponent(inviteAction[1] as string));
      if (!inv) return [404, { message: "Not found" }];
      const action = inviteAction[2];
      const now = stamp();
      if (action === "accept") {
        if (inv.state !== "pending" || Date.parse(inv.expiresAt) <= Date.now()) {
          return [400, { message: "Invitation is not pending" }];
        }
        const user = ensureUser(inv.email);
        inv.state = "accepted";
        inv.acceptedAt = now;
        inv.acceptedUserId = user.id;
        inv.updatedAt = now;
        if (inv.organizationId) ensureActiveMembership(user.id, inv.organizationId);
        return [200, invitationJson(inv)];
      }
      if (action === "revoke") {
        if (inv.state !== "pending") return [400, { message: "Invitation is not pending" }];
        inv.state = "revoked";
        inv.revokedAt = now;
        inv.updatedAt = now;
        return [200, invitationJson(inv)];
      }
      if (action === "resend") {
        if (inv.state !== "pending") return [400, { message: "Invitation is not pending" }];
        // Real WorkOS revokes the old invitation and creates a new one with a new id and token.
        inv.state = "revoked";
        inv.revokedAt = now;
        inv.updatedAt = now;
        const fresh: InvitationRecord = {
          ...inv,
          id: newId("invitation"),
          token: newId("tok"),
          state: "pending",
          revokedAt: null,
          acceptedAt: null,
          acceptedUserId: null,
          expiresAt: new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
          createdAt: now,
          updatedAt: now,
        };
        invitations.set(fresh.id, fresh);
        return [200, invitationJson(fresh)];
      }
    }
    if (method === "GET" && path.startsWith("/user_management/invitations/")) {
      const inv = invitations.get(
        decodeURIComponent(path.slice("/user_management/invitations/".length)),
      );
      return inv ? [200, invitationJson(inv)] : [404, { message: "Not found" }];
    }

    // Sessions
    if (method === "POST" && path === "/user_management/sessions/revoke") {
      revoked.add(body.session_id);
      const record = sessions.get(body.session_id);
      if (record) {
        record.status = "revoked";
        record.endedAt = stamp();
        record.updatedAt = stamp();
      }
      return [200, {}];
    }
    return [404, { message: "Not found" }];
  }

  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const parsedUrl = new URL(request.url ?? "/", "http://stand-in");
    const authorized = request.headers.authorization === `Bearer ${API_KEY}`;
    const method = request.method ?? "GET";
    if (hooks.beforeRoute) await hooks.beforeRoute({ method, path: parsedUrl.pathname });
    const [status, body] = await route(
      method,
      parsedUrl.pathname,
      parsedUrl.searchParams,
      raw ? JSON.parse(raw) : {},
      authorized,
    );
    if (hooks.afterRoute) await hooks.afterRoute({ method, path: parsedUrl.pathname, status });
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    issuer: issuer(),
    sign,
    /** The last code "emailed" to an address. */
    codeFor: (email: string) => codes.get(email.toLowerCase()),
    revoked,
    orgs,
    users,
    memberships,
    invitations,
    sessions,
    failPaths,
    hooks,
    /** Accepts a pending WorkOS invitation directly (as if clicked via WorkOS's own email link). */
    acceptInvitation(invitationId: string) {
      const inv = invitations.get(invitationId);
      if (!inv) throw new Error(`no such invitation: ${invitationId}`);
      const now = stamp();
      const user = ensureUser(inv.email);
      inv.state = "accepted";
      inv.acceptedAt = now;
      inv.acceptedUserId = user.id;
      inv.updatedAt = now;
      if (inv.organizationId) ensureActiveMembership(user.id, inv.organizationId);
      return { inv, user };
    },
    /** A person who already belongs to these organizations, as if invited earlier. */
    member(email: string, ...orgNames: string[]) {
      const user = ensureUser(email);
      const joined = orgNames.map((name) => ({ id: newId("org"), name }));
      for (const org of joined) {
        orgs.set(org.id, org);
        ensureActiveMembership(user.id, org.id);
      }
      return { userId: user.id, orgs: joined };
    },
    /** Adds an existing user to an existing WorkOS organization. */
    joinOrg(email: string, organizationId: string) {
      const user = ensureUser(email);
      const membership = ensureActiveMembership(user.id, organizationId);
      return { userId: user.id, membershipId: membership.id };
    },
    /** Creates an organization directly in WorkOS. */
    addOrg(name: string) {
      const org = { id: newId("org"), name };
      orgs.set(org.id, org);
      return org;
    },
    /** Creates an invitation directly in WorkOS, returning its record (including token). */
    addInvitation(input: {
      email: string;
      organizationId: string;
      expiresAt?: string;
      state?: InvitationRecord["state"];
    }) {
      const now = stamp();
      const inv: InvitationRecord = {
        id: newId("invitation"),
        email: input.email.toLowerCase(),
        organizationId: input.organizationId,
        inviterUserId: null,
        acceptedUserId: null,
        roleSlug: null,
        token: newId("tok"),
        state: input.state ?? "pending",
        expiresAt: input.expiresAt ?? new Date(Date.now() + 7 * 24 * 3600_000).toISOString(),
        acceptedAt: input.state === "accepted" ? now : null,
        revokedAt: input.state === "revoked" ? now : null,
        createdAt: now,
        updatedAt: now,
      };
      invitations.set(inv.id, inv);
      return inv;
    },
    /** Adds an active session directly for a user in an organization. */
    addSession(userId: string, organizationId?: string) {
      const now = stamp();
      const record: SessionRecord = {
        id: newId("session"),
        userId,
        organizationId,
        status: "active",
        expiresAt: new Date(Date.now() + 30 * 24 * 3600_000).toISOString(),
        endedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      sessions.set(record.id, record);
      return record;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

if (import.meta.main) {
  const standIn = await startWorkosStandIn({ port: Number(process.env.PORT ?? 4100) });
  console.log(`WorkOS stand-in on ${standIn.url}. Run the hub with:
  WORKOS_API_URL=${standIn.url}
  WORKOS_CLIENT_ID=${CLIENT_ID}
  WORKOS_API_KEY=${API_KEY}
One-time codes are printed here instead of emailed.`);
}
