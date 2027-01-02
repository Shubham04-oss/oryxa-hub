import { hkdfSync } from "node:crypto";
import type { WorkOS } from "@workos-inc/node";
import { type AuthFn, ForbiddenError, HttpError, UnauthenticatedError } from "eve/channels/auth";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { type Person, personFor } from "#lib/auth-person.ts";
import { eventId, publish } from "#lib/events.ts";

/** What the hub needs to sign people in with WorkOS (docs/auth.md, section 3.2). */
export type WorkosSettings = {
  clientId: string;
  apiKey: string;
  /** WorkOS's API, or the stand-in in test/workos-stand-in.ts. */
  apiUrl: string;
  /** Seals the cookies. */
  sessionSecret: string;
  /** The web app's origin; a state-changing request from anywhere else is refused. */
  webOrigin: string;
  /** Who may create a team: full addresses and domains (lowercase), or `["*"]` for anybody. Empty means nobody. */
  signUpAllow: string[];
};

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** A URL a setting or another service named, https unless it is on this machine. */
export function urlSetting(name: string, value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} is not a URL`);
  }
  // https, except for a stand-in or a web app on this machine.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && LOOPBACK.has(url.hostname))) {
    throw new Error(`${name} must be https (http only on this machine)`);
  }
  return url;
}

/** WorkOS settings from the environment, or null when unset, so `eve dev` runs without WorkOS. */
export function workosFromEnv(env: NodeJS.ProcessEnv = process.env): WorkosSettings | null {
  if (!env.WORKOS_CLIENT_ID) return null;
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  const clientId = need("WORKOS_CLIENT_ID");
  // It goes into URL paths.
  if (!/^client_[0-9A-Za-z]+$/.test(clientId)) {
    throw new Error("WORKOS_CLIENT_ID is not a WorkOS client id (client_...)");
  }
  const sessionSecret = need("HUB_SESSION_SECRET");
  if (sessionSecret.length < 32)
    throw new Error("HUB_SESSION_SECRET is shorter than 32 characters");
  const webOrigin = need("HUB_WEB_ORIGIN");
  if (urlSetting("HUB_WEB_ORIGIN", webOrigin).origin !== webOrigin) {
    throw new Error("HUB_WEB_ORIGIN is not an origin, such as https://app.example.com");
  }
  return {
    clientId,
    apiKey: need("WORKOS_API_KEY"),
    apiUrl: urlSetting("WORKOS_API_URL", env.WORKOS_API_URL || "https://api.workos.com").origin,
    sessionSecret,
    webOrigin,
    signUpAllow: signUpAllowFrom(env.HUB_SIGNUP_ALLOW ?? ""),
  };
}

/** `HUB_SIGNUP_ALLOW`: comma-separated addresses (`someone@oryxa.in`) and domains (`oryxa.in`), or `*` alone for anybody. */
function signUpAllowFrom(value: string): string[] {
  if (value.trim() === "*") return ["*"];
  const entries = value
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (!/^([^\s@,*]+@)?[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(entry)) {
      throw new Error("HUB_SIGNUP_ALLOW must be * alone, or comma-separated addresses and domains");
    }
  }
  return entries;
}

// jose's codes for a token that is wrong, as opposed to keys that could not be fetched.
const BAD_TOKEN = new Set([
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWT_INVALID",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
]);

export const refused = (message: string) =>
  new UnauthenticatedError({
    code: "invalid_token",
    message,
    challenges: [{ scheme: "Bearer", parameters: { error: "invalid_token" } }],
  });

export const unavailable = () =>
  new HttpError(503, { code: "auth_unavailable", message: "Sign-in cannot be checked right now." });

/** Lazy WorkOS client factory bound to one set of settings. */
export function workosClient(settings: WorkosSettings): () => Promise<WorkOS> {
  let client: Promise<WorkOS> | undefined;
  return () => {
    client ??= import("@workos-inc/node").then(({ WorkOS }) => {
      const url = new URL(settings.apiUrl);
      return new WorkOS(settings.apiKey, {
        clientId: settings.clientId,
        apiHostname: url.hostname,
        https: url.protocol === "https:",
        // 0, not undefined, so the SDK never reads a port from its own environment variables.
        port: Number(url.port) || 0,
      });
    });
    return client;
  };
}

/** What is safe to log about a WorkOS failure: its kind, never its message, which may name a person. */
export const describeWorkosError = (reason: unknown) => {
  const { name, status } = (reason ?? {}) as { name?: string; status?: number };
  return `${name ?? "Error"}${status ? ` ${status}` : ""}`;
};

/**
 * Finds accepted WorkOS invitation ids for this user in this organization, newest first, so an
 * invitation accepted outside the hub (or after a rotated refresh token) still grants its role.
 */
export async function findAcceptedWorkosInvitationIds(
  workos: () => Promise<WorkOS>,
  workosOrgId: string,
  userId: string,
  verifiedEmail?: string,
): Promise<string[]> {
  try {
    const w = await workos();
    const email = verifiedEmail ? verifiedEmail.trim().toLowerCase() : null;
    const matchesUser = (
      inv: {
        organizationId: string | null;
        state: string;
        acceptedUserId: string | null;
        email: string;
      },
      userEmail: string | null,
    ) =>
      inv.organizationId === workosOrgId &&
      inv.state === "accepted" &&
      (inv.acceptedUserId === userId ||
        (inv.acceptedUserId === null &&
          userEmail !== null &&
          inv.email.toLowerCase() === userEmail));
    const sortNewest = <T extends { acceptedAt: Date | null; createdAt: Date }>(list: T[]) =>
      list.sort(
        (a, b) =>
          (b.acceptedAt?.getTime() ?? b.createdAt.getTime()) -
          (a.acceptedAt?.getTime() ?? a.createdAt.getTime()),
      );

    if (email) {
      const byEmail = await (
        await w.userManagement.listInvitations({ organizationId: workosOrgId, email })
      ).autoPagination();
      const matched = sortNewest(byEmail.filter((inv) => matchesUser(inv, email)));
      if (matched.length > 0) return matched.map((inv) => inv.id);
    }

    const all = await (
      await w.userManagement.listInvitations({ organizationId: workosOrgId })
    ).autoPagination();
    let resolvedEmail = email;
    let matched = sortNewest(all.filter((inv) => matchesUser(inv, resolvedEmail)));
    if (matched.length === 0 && !resolvedEmail) {
      const user = await w.userManagement.getUser(userId).catch((reason: unknown) => {
        if ((reason as { status?: number } | null)?.status === 404) return null;
        throw reason;
      });
      if (user?.emailVerified && user.email) {
        resolvedEmail = user.email.toLowerCase();
        matched = sortNewest(all.filter((inv) => matchesUser(inv, resolvedEmail)));
      }
    }
    return matched.map((inv) => inv.id);
  } catch (reason) {
    if ((reason as { status?: number } | null)?.status === 404) return [];
    console.error("workos: unavailable:", describeWorkosError(reason));
    throw unavailable();
  }
}

/** Checks a WorkOS AuthKit access token the way WorkOS says to, and returns its claims. */
function verifier(settings: WorkosSettings): (token: string) => Promise<JWTPayload> {
  const discovery = `${settings.apiUrl}/user_management/${settings.clientId}/.well-known/openid-configuration`;
  let keys: Promise<{ issuer: string; jwks: JWTVerifyGetKey }> | undefined;
  const load = async () => {
    const { createRemoteJWKSet } = await import("jose");
    const response = await fetch(discovery, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`WorkOS discovery answered ${response.status}`);
    const { issuer, jwks_uri } = (await response.json()) as Record<string, unknown>;
    if (typeof issuer !== "string" || typeof jwks_uri !== "string") {
      throw new Error("WorkOS discovery names no issuer or jwks_uri");
    }
    // jose caches the keys and refetches when a token names a key it has not seen.
    return { issuer, jwks: createRemoteJWKSet(new URL(jwks_uri)) };
  };

  return async (token) => {
    const { errors, jwtVerify } = await import("jose");
    try {
      // A failed fetch is retried by the next request, not cached.
      keys ??= load().catch((error) => {
        keys = undefined;
        throw error;
      });
      const { issuer, jwks } = await keys;
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub"],
      });
      // AuthKit access tokens carry no audience; client_id binds the token to our application.
      if (payload.client_id !== settings.clientId)
        throw refused("The token is for another client.");
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        throw refused("The token names no user.");
      }
      return payload;
    } catch (error) {
      if (HttpError.is(error)) throw error;
      if (error instanceof errors.JOSEError && BAD_TOKEN.has(error.code)) {
        throw refused("The session is not valid.");
      }
      // WorkOS or its keys could not be reached: say so, rather than sign the person out.
      console.error("workos: cannot check tokens:", error instanceof Error ? error.name : "error");
      throw unavailable();
    }
  };
}

export const SESSION_COOKIE = "__Host-hub_session";
export const PENDING_COOKIE = "__Host-hub_pending";
// A pending sign-in (verified, organization not chosen yet) lasts minutes and is never a session.
const LIFETIME = { session: 30 * 24 * 3600, pending: 10 * 60 } as const;
type Kind = keyof typeof LIFETIME;
const NAME = { session: SESSION_COOKIE, pending: PENDING_COOKIE };

/** What the session cookie holds, sealed: WorkOS's tokens and the address, for `me`. */
export type SessionData = { at: string; rt: string; em: string };
/** What the pending cookie holds, sealed: enough to finish the sign-in it started. */
export type PendingData = {
  em: string;
  uid: string;
  rt?: string;
  pat?: string;
  orgs?: { id: string; name: string }[];
  invites?: { id: string; organizationId: string; organizationName: string }[];
};

/**
 * A Set-Cookie value. `__Host-` makes the browser insist on Secure, Path=/ and no Domain, so the
 * cookie goes to this host only and over HTTPS only. Scripts cannot read it, and no other site's
 * request carries it.
 */
export function setCookie(kind: Kind, value: string): string {
  return `${NAME[kind]}=${value}; Path=/; Max-Age=${value ? LIFETIME[kind] : 0}; HttpOnly; Secure; SameSite=Strict`;
}

export function readCookie(request: Request, kind: Kind): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (part.slice(0, at).trim() === NAME[kind]) return part.slice(at + 1).trim() || null;
  }
  return null;
}

/** Encrypts and authenticates cookie contents, so the browser can neither read nor forge them. */
function sealer(secret: string) {
  const key = new Uint8Array(hkdfSync("sha256", secret, "", "oryxa-hub cookies", 32));
  return {
    async seal(kind: Kind, data: SessionData | PendingData): Promise<string> {
      const { EncryptJWT } = await import("jose");
      return new EncryptJWT({ ...data })
        .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
        .setAudience(kind) // a pending cookie can never open as a session, nor the reverse
        .setIssuedAt()
        .setExpirationTime(`${LIFETIME[kind]}s`)
        .encrypt(key);
    },
    async open<T extends SessionData | PendingData>(kind: Kind, value: string | null) {
      if (!value) return null;
      const { jwtDecrypt } = await import("jose");
      try {
        const { payload } = await jwtDecrypt(value, key, {
          audience: kind,
          keyManagementAlgorithms: ["dir"],
          contentEncryptionAlgorithms: ["A256GCM"],
        });
        return payload as unknown as T;
      } catch {
        return null;
      }
    },
  };
}

/** The checks every signed-in request goes through, for one set of settings. */
export function sessions(settings: WorkosSettings) {
  const verify = verifier(settings);
  const cookies = sealer(settings.sessionSecret);
  const workos = workosClient(settings);
  return {
    verify,
    cookies,
    /** Who a session belongs to: its WorkOS token, checked as WorkOS documents, then our database. */
    async personOf(session: SessionData): Promise<Person> {
      const claims = await verify(session.at);
      if (typeof claims.org_id !== "string" || claims.org_id.length === 0) {
        throw new ForbiddenError({
          code: "organization_required",
          message: "Sign in through an organization.",
        });
      }
      const workosOrgId = claims.org_id;
      const userId = claims.sub as string;
      return personFor(workosOrgId, userId, "", {
        findAcceptedInvitationIds: () =>
          findAcceptedWorkosInvitationIds(workos, workosOrgId, userId, session.em),
        onInvitationAccepted: ({ invitationId, workosInvitationId, role, person }) => {
          void publish({
            id: eventId("invitation.accepted", invitationId ?? workosInvitationId, person.personId),
            version: 1,
            time: new Date().toISOString(),
            org: person.orgId,
            person: person.personId,
            type: "invitation.accepted",
            data: {
              ...(invitationId ? { invitation: invitationId } : {}),
              role,
            },
          });
        },
      });
    },
  };
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** A cookie rides along with any request to this host, so a state change must come from the web app. */
export function fromWebApp(request: Request, settings: WorkosSettings): boolean {
  return SAFE_METHODS.has(request.method) || request.headers.get("origin") === settings.webOrigin;
}

export const crossSite = () =>
  new ForbiddenError({
    code: "cross_site_request",
    message: "This request did not come from the web app.",
  });

/** A person the hub has verified, as eve's caller. `personOf` reads it back (auth-person.ts). */
export const callerOf = (person: Person) => ({
  principalType: "user" as const,
  principalId: person.personId,
  authenticator: "workos",
  attributes: { org_id: person.orgId, person_id: person.personId, role: person.role },
});

/**
 * The agent's own routes: the session cookie, checked on every request. The person, organization
 * and role come from the verified token and our database only. With no cookie, or with WorkOS not
 * configured, it skips, so the next entry in the walk decides.
 */
export function workosAuth(settings: WorkosSettings | null = workosFromEnv()): AuthFn<Request> {
  const hub = settings && sessions(settings);
  return async (request) => {
    const sealed = readCookie(request, "session");
    if (!settings || !hub || !sealed) return null;
    if (!fromWebApp(request, settings)) throw crossSite();
    const session = await hub.cookies.open<SessionData>("session", sealed);
    if (!session) throw refused("The session cookie is not valid.");
    return callerOf(await hub.personOf(session));
  };
}
