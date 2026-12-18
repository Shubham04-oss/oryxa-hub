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

export async function startWorkosStandIn(options: StandInOptions = {}) {
  const keys = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(keys.publicKey)), kid: "stand-in", alg: "RS256", use: "sig" };
  const users = new Map<string, User>(); // by email
  const orgs = new Map<string, Org>();
  const members = new Set<string>(); // `${user id} ${org id}`
  const codes = new Map<string, string>(); // email -> the last code
  const refreshTokens = new Map<string, { user: User; org?: string; sid: string }>();
  const pending = new Map<string, User>();
  const revoked = new Set<string>(); // session ids
  let url = "";
  const issuer = () => `${url}/user_management/${CLIENT_ID}`;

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

  const orgsOf = (user: User) =>
    [...orgs.values()].filter((o) => members.has(`${user.id} ${o.id}`));

  async function session(user: User, org: string | undefined, sid = newId("session")) {
    const refresh = newId("rt");
    refreshTokens.set(refresh, { user, org, sid });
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
      const user = users.get(email) ?? { id: newId("user"), email };
      users.set(email, user);
      return signedIn(user);
    }
    if (body.grant_type === "refresh_token") {
      const held = refreshTokens.get(body.refresh_token);
      refreshTokens.delete(body.refresh_token); // rotated
      if (!held || revoked.has(held.sid)) return invalidGrant("The session has ended.");
      const org = body.organization_id ?? held.org;
      if (org && !members.has(`${held.user.id} ${org}`)) return invalidGrant("Not a member.");
      return [200, await session(held.user, org, held.sid)];
    }
    if (body.grant_type === "urn:workos:oauth:grant-type:organization-selection") {
      const user = pending.get(body.pending_authentication_token);
      pending.delete(body.pending_authentication_token);
      if (!user || !members.has(`${user.id} ${body.organization_id}`)) {
        return invalidGrant("No such pending sign-in.");
      }
      return [200, await session(user, body.organization_id)];
    }
    return invalidGrant("Unsupported grant.");
  }

  async function route(
    method: string,
    path: string,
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
    if (method === "POST" && path === "/organizations") {
      const org = { id: newId("org"), name: String(body.name) };
      orgs.set(org.id, org);
      return [201, orgJson(org)];
    }
    if (method === "GET" && path.startsWith("/organizations/")) {
      const org = orgs.get(decodeURIComponent(path.slice("/organizations/".length)));
      return org ? [200, orgJson(org)] : [404, { message: "Not found" }];
    }
    if (method === "POST" && path === "/user_management/organization_memberships") {
      if (!orgs.has(body.organization_id)) return [404, { message: "No such organization" }];
      members.add(`${body.user_id} ${body.organization_id}`);
      const membership = { object: "organization_membership", id: newId("om"), status: "active" };
      return [
        201,
        {
          ...membership,
          user_id: body.user_id,
          organization_id: body.organization_id,
          role: { slug: "member" },
          created_at: stamp(),
          updated_at: stamp(),
        },
      ];
    }
    if (method === "POST" && path === "/user_management/sessions/revoke") {
      revoked.add(body.session_id);
      return [200, {}];
    }
    return [404, { message: "Not found" }];
  }

  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const path = new URL(request.url ?? "/", "http://stand-in").pathname;
    const authorized = request.headers.authorization === `Bearer ${API_KEY}`;
    const [status, body] = await route(
      request.method ?? "GET",
      path,
      raw ? JSON.parse(raw) : {},
      authorized,
    );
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
    /** A person who already belongs to these organizations, as if invited earlier. */
    member(email: string, ...orgNames: string[]) {
      const user = users.get(email) ?? { id: newId("user"), email };
      users.set(email, user);
      const joined = orgNames.map((name) => ({ id: newId("org"), name }));
      for (const org of joined) {
        orgs.set(org.id, org);
        members.add(`${user.id} ${org.id}`);
      }
      return { userId: user.id, orgs: joined };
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
