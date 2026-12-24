import { createHash } from "node:crypto";
import type { WorkOS } from "@workos-inc/node";
import { HttpError, localDev } from "eve/channels/auth";
import {
  crossSite,
  fromWebApp,
  type PendingData,
  readCookie,
  type SessionData,
  sessions,
  setCookie,
  type WorkosSettings,
} from "#lib/auth.ts";
import { personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { sendCode } from "#lib/email.ts";

/** What a route handler gets from eve that these use. */
type Context = { requestIp: string | null; waitUntil: (task: Promise<unknown>) => void };
export type Handler = (request: Request, context: Context) => Promise<Response>;

export function answer(status: number, body: object, cookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
/** A refusal to throw from inside a route: what it answers with. */
export const refuse = (status: number, code: string, message: string) =>
  new HttpError(status, { code, message });
const fail = (status: number, code: string, error: string, cookies?: string[]) =>
  answer(status, { ok: false, code, error }, cookies);
const signInRequired = (cookies?: string[]) =>
  fail(401, "sign_in_required", "Sign in to continue.", cookies);
const slowDown = () => fail(429, "slow_down", "Too many tries. Wait a few minutes.");
const invalidCode = () => fail(400, "invalid_code", "That code is not right, or it has expired.");
// Only after a verified code, so it tells nothing to anyone but the address's owner.
const signUpClosed = () =>
  fail(403, "sign_up_closed", "Sign-up is not open to this address.", [setCookie("pending", "")]);

/** What `me` says under `eve dev` with no WorkOS: the stand-in local caller. */
export const STAND_IN = {
  person: "local-dev",
  email: null,
  organization: { name: "Local" },
  role: "owner",
  standIn: true,
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const email = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");
const isEmail = (value: string) => value.length <= 254 && EMAIL.test(value);

/** Whether this address may create a team: listed itself, or its exact domain is (ORY-378). */
export const maySignUp = (allow: string[], address: string) =>
  allow.some((entry) => (entry.includes("@") ? entry === address : address.endsWith(`@${entry}`)));

export async function body(request: Request): Promise<Record<string, unknown>> {
  const parsed: unknown = await request.json().catch(() => null);
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

// Per address, per caller and for everyone together, over ten minutes. Codes for made-up addresses
// bounce, and enough bounces make SES stop all of our email, so sending has a ceiling: only while the
// hub sends them itself, because past it nobody new gets in.
// ponytail: a flood can hold it shut for everyone; keep a share for the listed domains if one does.
const WINDOW_MS = 10 * 60_000;
const LIMITS = {
  start: { email: 3, caller: 10, all: 100 },
  verify: { email: 5, caller: 30, all: undefined },
};

/**
 * How often codes may be asked for and tried.
 * ponytail: counted in this process's memory, so a restart or a second task starts afresh. The edge's
 * rate rule on /eve/v1/auth/* (infra/envs/dev/edge.tf) is off while oryxa.in's one ruleset is
 * mandate's (edge_rate_limit): turn it on, or keep the count in a shared store, before sign-up is
 * open wider than the listed domains.
 */
export function limiter(now = Date.now) {
  const hits = new Map<string, number[]>();
  return (action: keyof typeof LIMITS, address: string, caller: string): boolean => {
    const t = now();
    if (hits.size > 50_000) {
      for (const [key, times] of hits) if (times.every((x) => t - x >= WINDOW_MS)) hits.delete(key);
    }
    // Keyed by a hash, so the map holds no address.
    const counted = [
      [`${action} ${createHash("sha256").update(address).digest("hex")}`, LIMITS[action].email],
      [`${action} ${caller}`, LIMITS[action].caller],
      ...(LIMITS[action].all && process.env.HUB_EMAIL_FROM
        ? ([[action, LIMITS[action].all]] as const)
        : []),
    ] as const;
    const recent = counted.map(([key]) => (hits.get(key) ?? []).filter((x) => t - x < WINDOW_MS));
    if (counted.some(([, max], i) => (recent[i]?.length ?? 0) >= max)) return false;
    for (const [i, [key]] of counted.entries()) hits.set(key, [...(recent[i] ?? []), t]);
    return true;
  };
}

// ponytail: Cloudflare's header is trusted because, deployed, only the tunnel reaches the hub.
const callerOf = (request: Request, context: Context) =>
  request.headers.get("cf-connecting-ip") ?? context.requestIp ?? "unknown";

/** A failed WorkOS call, kept apart from the hub's own errors. */
class WorkosFailed extends Error {
  readonly reason: unknown;
  constructor(reason: unknown) {
    super("A WorkOS call failed");
    this.reason = reason;
  }
}
const viaWorkos = <T>(call: Promise<T>) =>
  call.catch((reason: unknown) => {
    throw new WorkosFailed(reason);
  });

/** What is safe to log about a WorkOS failure: its kind, never its message, which may name a person. */
const describe = (reason: unknown) => {
  const { name, status } = (reason ?? {}) as { name?: string; status?: number };
  return `${name ?? "Error"}${status ? ` ${status}` : ""}`;
};

function fromWorkos(reason: unknown, refusedAnswer: () => Response): Response {
  const { name, status } = (reason ?? {}) as { name?: string; status?: number };
  if (name === "RateLimitExceededException") return slowDown();
  if (name === "AuthenticationException") {
    return fail(
      403,
      "sign_in_method_unsupported",
      "This sign-in needs a step the hub does not offer yet.",
    );
  }
  // 401 means WorkOS refused our API key: the hub's fault, not the person's.
  if (typeof status === "number" && status >= 400 && status < 500 && status !== 401) {
    return refusedAnswer();
  }
  console.error("workos: unavailable:", describe(reason));
  return fail(503, "auth_unavailable", "Sign-in cannot be checked right now.");
}

/**
 * The web app's sign-in and sign-up (docs/auth.md, section 3.2): an email and a one-time code,
 * through WorkOS's API. Addresses and codes are never logged or stored by the hub.
 */
export function authHandlers(settings: WorkosSettings | null): Record<string, Handler> {
  if (!settings) {
    const notConfigured: Handler = async () =>
      fail(404, "not_configured", "Sign-in is not configured.");
    return {
      codeStart: notConfigured,
      codeVerify: notConfigured,
      team: notConfigured,
      organization: notConfigured,
      refresh: notConfigured,
      signOut: notConfigured,
      // Under `eve dev`, the same stand-in caller the agent's routes accept.
      me: async (request) =>
        (await localDev()(request)) ? answer(200, STAND_IN) : signInRequired(),
    };
  }

  const hub = sessions(settings);
  const allow = limiter();
  let client: Promise<WorkOS> | undefined;
  const workos = () => {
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

  /** Checks the request came from the web app, and turns refusals into answers. */
  const route =
    (refusedAnswer: () => Response, handle: Handler): Handler =>
    async (request, context) => {
      if (!fromWebApp(request, settings)) return crossSite().response;
      try {
        return await handle(request, context);
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        if (error instanceof WorkosFailed) return fromWorkos(error.reason, refusedAnswer);
        throw error;
      }
    };

  /** A verified WorkOS sign-in, in an organization: the person in our database, then the cookie. */
  async function startSession(
    signedIn: { accessToken: string; refreshToken: string },
    address: string,
    orgName: string,
    context: Context,
  ): Promise<Response> {
    const claims = await hub.verify(signedIn.accessToken);
    try {
      await personFor(claims.org_id as string, claims.sub as string, orgName);
    } catch (error) {
      // A removed person gets no session, here or at WorkOS.
      const sid = claims.sid;
      if (typeof sid === "string") {
        context.waitUntil(
          workos()
            .then((w) => w.userManagement.revokeSession({ sessionId: sid }))
            .catch(() => {}),
        );
      }
      throw error;
    }
    const sealed = await hub.cookies.seal("session", {
      at: signedIn.accessToken,
      rt: signedIn.refreshToken,
      em: address,
    });
    return answer(200, { ok: true, next: "done" }, [
      setCookie("session", sealed),
      setCookie("pending", ""),
    ]);
  }

  const pendingOf = (request: Request) =>
    hub.cookies.open<PendingData>("pending", readCookie(request, "pending"));
  const sessionOf = (request: Request) =>
    hub.cookies.open<SessionData>("session", readCookie(request, "session"));

  return {
    codeStart: route(signInRequired, async (request, context) => {
      const address = email((await body(request)).email);
      if (!isEmail(address)) return fail(400, "invalid_email", "That is not an email address.");
      if (!allow("start", address, callerOf(request, context))) return slowDown();
      // Answered before WorkOS is called, so a known and an unknown address look the same, in what
      // the hub says and in how long it takes. WorkOS makes the code; the hub sends it, once its own
      // email is set up.
      context.waitUntil(
        workos()
          .then((w) => w.userManagement.createMagicAuth({ email: address }))
          .then(({ code }) => sendCode(address, code))
          .catch((reason) =>
            console.error("workos: a one-time code was not sent:", describe(reason)),
          ),
      );
      return answer(200, { ok: true });
    }),

    codeVerify: route(invalidCode, async (request, context) => {
      const input = await body(request);
      const address = email(input.email);
      const code = typeof input.code === "string" ? input.code.trim() : "";
      if (!isEmail(address) || !/^\d{6}$/.test(code)) return invalidCode();
      if (!allow("verify", address, callerOf(request, context))) return slowDown();
      const w = await workos();
      let signedIn: Awaited<ReturnType<typeof w.userManagement.authenticateWithMagicAuth>>;
      try {
        signedIn = await w.userManagement.authenticateWithMagicAuth({
          clientId: settings.clientId,
          code,
          email: address,
        });
      } catch (reason) {
        const failure = reason as {
          code?: string;
          pendingAuthenticationToken?: string;
          rawData?: { organizations?: { id: string; name: string }[]; user?: { id?: string } };
        };
        // A member of several organizations chooses one first.
        if (
          failure.code === "organization_selection_required" &&
          failure.pendingAuthenticationToken &&
          failure.rawData?.user?.id
        ) {
          const organizations = (failure.rawData.organizations ?? []).map(({ id, name }) => ({
            id,
            name,
          }));
          const sealed = await hub.cookies.seal("pending", {
            em: address,
            uid: failure.rawData.user.id,
            pat: failure.pendingAuthenticationToken,
            orgs: organizations,
          });
          return answer(200, { ok: true, next: "choose_organization", organizations }, [
            setCookie("pending", sealed),
          ]);
        }
        throw new WorkosFailed(reason);
      }
      // Verified, in no organization yet: sign-up names one, if this address may.
      if (!signedIn.organizationId) {
        if (!maySignUp(settings.signUpAllow, address)) return signUpClosed();
        const sealed = await hub.cookies.seal("pending", {
          em: address,
          uid: signedIn.user.id,
          rt: signedIn.refreshToken,
        });
        return answer(200, { ok: true, next: "name_team" }, [setCookie("pending", sealed)]);
      }
      const org = await viaWorkos(w.organizations.getOrganization(signedIn.organizationId));
      return startSession(signedIn, address, org.name, context);
    }),

    team: route(signInRequired, async (request, context) => {
      const pending = await pendingOf(request);
      if (!pending?.rt || !pending.uid) return signInRequired();
      // Again here: the list may have changed while the pending sign-in waited.
      if (!maySignUp(settings.signUpAllow, pending.em)) return signUpClosed();
      const raw = (await body(request)).name;
      const name = typeof raw === "string" ? raw.trim() : "";
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
      if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
        return fail(400, "invalid_name", "A team name is 1 to 100 characters.");
      }
      const w = await workos();
      const org = await viaWorkos(w.organizations.createOrganization({ name }));
      await viaWorkos(
        w.userManagement.createOrganizationMembership({
          userId: pending.uid,
          organizationId: org.id,
        }),
      );
      // The same WorkOS session, now in the new organization.
      const signedIn = await viaWorkos(
        w.userManagement.authenticateWithRefreshToken({
          clientId: settings.clientId,
          refreshToken: pending.rt,
          organizationId: org.id,
        }),
      );
      return startSession(signedIn, pending.em, name, context);
    }),

    organization: route(signInRequired, async (request, context) => {
      const pending = await pendingOf(request);
      if (!pending?.pat) return signInRequired();
      const { organizationId } = await body(request);
      const chosen = pending.orgs?.find(({ id }) => id === organizationId);
      if (!chosen)
        return fail(400, "invalid_organization", "Choose one of the organizations offered.");
      const w = await workos();
      const signedIn = await viaWorkos(
        w.userManagement.authenticateWithOrganizationSelection({
          clientId: settings.clientId,
          pendingAuthenticationToken: pending.pat,
          organizationId: chosen.id,
        }),
      );
      return startSession(signedIn, pending.em, chosen.name, context);
    }),

    me: async (request) => {
      try {
        const session = await sessionOf(request);
        if (!session) return signInRequired();
        const person = await hub.personOf(session);
        const [org] = await transaction({ orgId: person.orgId, personId: null }, (query) =>
          query<{ name: string }>("select name from org"),
        );
        return answer(200, {
          person: person.personId,
          email: session.em,
          organization: { name: org?.name ?? "" },
          role: person.role,
          standIn: false,
        });
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        throw error;
      }
    },

    refresh: route(
      () => signInRequired([setCookie("session", "")]),
      async (request) => {
        const session = await sessionOf(request);
        if (!session) return signInRequired([setCookie("session", "")]);
        const { decodeJwt } = await import("jose");
        const { org_id } = decodeJwt(session.at);
        const w = await workos();
        // WorkOS may rotate the refresh token: keep the one it returns.
        const signedIn = await viaWorkos(
          w.userManagement.authenticateWithRefreshToken({
            clientId: settings.clientId,
            refreshToken: session.rt,
            organizationId: typeof org_id === "string" ? org_id : undefined,
          }),
        );
        const sealed = await hub.cookies.seal("session", {
          at: signedIn.accessToken,
          rt: signedIn.refreshToken,
          em: session.em,
        });
        return answer(200, { ok: true }, [setCookie("session", sealed)]);
      },
    ),

    signOut: route(
      () => answer(200, { ok: true }),
      async (request) => {
        const session = await sessionOf(request);
        if (session) {
          const { decodeJwt } = await import("jose");
          const { sid } = decodeJwt(session.at);
          if (typeof sid === "string") {
            // Signed out here whatever WorkOS says; a session it keeps ends with its own expiry.
            await workos()
              .then((w) => w.userManagement.revokeSession({ sessionId: sid }))
              .catch((reason) =>
                console.error("workos: a session was not revoked:", describe(reason)),
              );
          }
        }
        return answer(200, { ok: true }, [setCookie("session", ""), setCookie("pending", "")]);
      },
    ),
  };
}
