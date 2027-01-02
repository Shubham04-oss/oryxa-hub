import { createHash } from "node:crypto";
import { HttpError, localDev } from "eve/channels/auth";
import {
  crossSite,
  describeWorkosError,
  findAcceptedWorkosInvitationIds,
  fromWebApp,
  type PendingData,
  readCookie,
  type SessionData,
  sessions,
  setCookie,
  type WorkosSettings,
  workosClient,
} from "#lib/auth.ts";
import { personFor, type Role, rolesIn } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { sendCode } from "#lib/email.ts";
import { eventId, publish } from "#lib/events.ts";

export { describeWorkosError, workosClient };

/** What a route handler gets from eve that these use. */
type Context = { requestIp: string | null; waitUntil: (task: Promise<unknown>) => void };
export type Handler = (request: Request, context: Context) => Promise<Response>;

export function answer(status: number, body: object, cookies: string[] = []): Response {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
}
/** The headers of an answer that stays open, as server-sent events. */
export const EVENT_STREAM = {
  "content-type": "text/event-stream",
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
};
/** A refusal to throw from inside a route: what it answers with. */
export const refuse = (status: number, code: string, message: string) =>
  new HttpError(status, { code, message });
export const fail = (status: number, code: string, error: string, cookies?: string[]) =>
  answer(status, { ok: false, code, error }, cookies);
const signInRequired = (cookies?: string[]) =>
  fail(401, "sign_in_required", "Sign in to continue.", cookies);
const slowDown = () => fail(429, "slow_down", "Too many tries. Wait a few minutes.");
const invalidCode = () => fail(400, "invalid_code", "That code is not right, or it has expired.");
const invitationInvalid = () =>
  fail(404, "invitation_invalid", "This invitation is not valid or has expired.");
const emailMismatch = () =>
  fail(403, "email_mismatch", "This invitation was sent to a different email address.");
// Only after a verified code, so it tells nothing to anyone but the address's owner.
const signUpClosed = () =>
  fail(403, "sign_up_closed", "Sign-up is not open to this address.", [setCookie("pending", "")]);
const personRemoved = () =>
  fail(403, "person_removed", "This person was removed.", [setCookie("pending", "")]);

/** What `me` says under `eve dev` with no WorkOS: the stand-in local caller. */
export const STAND_IN = {
  person: "local-dev",
  email: null,
  organization: { id: "local-dev", name: "Local" },
  role: "owner" as Role,
  standIn: true,
};

// Narrower than mail allows: the address goes on to WorkOS and into an email's header.
const EMAIL = /^[\w.+%'-]+@[a-z\d.-]+\.[a-z\d-]+$/i;
export const normalizeEmail = (value: unknown) =>
  typeof value === "string" ? value.trim().toLowerCase() : "";
export const isEmail = (value: string) => value.length <= 254 && EMAIL.test(value);

const INVITE_TOKEN = /^[A-Za-z0-9._-]{1,256}$/;
const invitationTokenOf = (value: unknown) =>
  typeof value === "string" && INVITE_TOKEN.test(value.trim()) ? value.trim() : "";

/** Whether this address may create a team: anybody when `*`, else listed itself or its exact domain (ORY-378). */
export const maySignUp = (allow: string[], address: string) =>
  (allow.length === 1 && allow[0] === "*") ||
  allow.some(
    (entry) =>
      entry !== "*" && (entry.includes("@") ? entry === address : address.endsWith(`@${entry}`)),
  );

/** More than anything that is sent signed in: what the Mac app reports goes up to 100 texts at a time. */
const MOST_BYTES = 16 * 1024 * 1024;
/** What anyone may send: an address, a code, a token or a name. */
const MOST_BYTES_UNKNOWN = 16 * 1024;

/** A request's JSON object, read no further than `most` bytes: it is held in the one process for everyone. */
export async function body(request: Request, most = MOST_BYTES): Promise<Record<string, unknown>> {
  const tooLarge = () => refuse(413, "too_large", "That is more than the hub takes at once.");
  if (Number(request.headers.get("content-length")) > most) throw tooLarge();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > most) throw tooLarge();
    chunks.push(chunk);
  }
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(new TextDecoder().decode(Buffer.concat(chunks)));
  } catch {}
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

// Over ten minutes: for one caller and address (`own`), for an address whoever asks, for a caller, and for
// everyone together. An address has far more than one caller may use up, so that no stranger can shut its
// person out, and still too few to guess a code. Codes for made-up addresses
// bounce, and enough bounces make SES stop all of our email, so sending has a ceiling: only while the
// hub sends them itself, because past it nobody new gets in.
// ponytail: a flood can hold it shut for everyone; keep a share for the listed domains if one does.
const WINDOW_MS = 10 * 60_000;
const LIMITS = {
  start: { own: 3, email: 12, caller: 10, all: 100 },
  verify: { own: 5, email: 30, caller: 30, all: undefined },
  inviteLookup: { own: undefined, email: undefined, caller: 30, all: undefined },
  // By the person at WorkOS, in place of an address: each try can leave an empty organization there.
  team: { own: undefined, email: 5, caller: 30, all: undefined },
};

/**
 * How often codes and invitation lookups may be asked for and tried.
 * ponytail: many callers together can still use up an address. A count of its own for the browser that asked
 * for the code would end that, if anyone tries.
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
    const spec = LIMITS[action];
    // Keyed by a hash, so the map holds no address.
    const hash = createHash("sha256").update(address).digest("hex");
    const counted: [string, number][] = [[`${action} ${caller}`, spec.caller]];
    if (spec.own) counted.push([`${action} ${hash} ${caller}`, spec.own]);
    if (spec.email) counted.push([`${action} ${hash}`, spec.email]);
    if (spec.all && process.env.HUB_EMAIL_FROM) counted.push([action, spec.all]);
    const recent = counted.map(([key]) => (hits.get(key) ?? []).filter((x) => t - x < WINDOW_MS));
    if (counted.some(([, max], i) => (recent[i]?.length ?? 0) >= max)) return false;
    for (const [i, [key]] of counted.entries()) hits.set(key, [...(recent[i] ?? []), t]);
    return true;
  };
}

// ponytail: Cloudflare's header is trusted because, deployed, only the tunnel reaches the hub.
const callerOf = (request: Request, context: Context) =>
  networkOf(request.headers.get("cf-connecting-ip") ?? context.requestIp ?? "unknown");

/** An IPv6 address by its first half: one home has all the rest, and would count as any number of callers. */
export function networkOf(ip: string): string {
  const v4 = /^::ffff:([\d.]+)$/i.exec(ip)?.[1];
  if (v4 || !ip.includes(":")) return v4 ?? ip;
  const [head = [], tail = []] = ip.split("::").map((half) => half.split(":").filter(Boolean));
  const gap = Array<string>(Math.max(0, 8 - head.length - tail.length)).fill("0");
  const groups = ip.includes("::") ? [...head, ...gap, ...tail] : head;
  return groups
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":");
}

/** A failed WorkOS call, kept apart from the hub's own errors. */
export class WorkosFailed extends Error {
  readonly reason: unknown;
  constructor(reason: unknown) {
    super("A WorkOS call failed");
    this.reason = reason;
  }
}
export const viaWorkos = <T>(call: Promise<T>) =>
  call.catch((reason: unknown) => {
    throw new WorkosFailed(reason);
  });

export function fromWorkos(reason: unknown, refusedAnswer: () => Response): Response {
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
  console.error("workos: unavailable:", describeWorkosError(reason));
  return fail(503, "auth_unavailable", "Sign-in cannot be checked right now.");
}

/**
 * The web app's sign-in, sign-up, and invitation acceptance (docs/auth.md, section 3.2): an email
 * and a one-time code, through WorkOS's API. Addresses and codes are never logged or stored.
 */
export function authHandlers(settings: WorkosSettings | null): Record<string, Handler> {
  if (!settings) {
    const notConfigured: Handler = async () =>
      fail(404, "not_configured", "Sign-in is not configured.");
    return {
      codeStart: notConfigured,
      codeVerify: notConfigured,
      inviteLookup: notConfigured,
      inviteAccept: notConfigured,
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
  const workos = workosClient(settings);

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

  /** A removed person gets no session, here or at WorkOS. */
  function endAtWorkos(sid: unknown, context: Context) {
    if (typeof sid !== "string") return;
    context.waitUntil(
      workos()
        .then((w) => w.userManagement.revokeSession({ sessionId: sid }))
        .catch(() => {}),
    );
  }

  /** A verified WorkOS sign-in, in an organization: the person in our database, then the cookie. */
  async function startSession(
    signedIn: { accessToken: string; refreshToken: string },
    address: string,
    orgName: string,
    context: Context,
    options?: { workosInvitationId?: string },
  ): Promise<Response> {
    const claims = await hub.verify(signedIn.accessToken);
    try {
      await personFor(claims.org_id as string, claims.sub as string, orgName, {
        workosInvitationId: options?.workosInvitationId,
        findAcceptedInvitationIds: options?.workosInvitationId
          ? undefined
          : () =>
              findAcceptedWorkosInvitationIds(
                workos,
                claims.org_id as string,
                claims.sub as string,
                address,
              ),
        onInvitationAccepted: ({ invitationId, workosInvitationId, role, person }) => {
          const time = new Date().toISOString();
          context.waitUntil(
            publish({
              id: eventId(
                "invitation.accepted",
                invitationId ?? workosInvitationId,
                person.personId,
              ),
              version: 1,
              time,
              org: person.orgId,
              person: person.personId,
              type: "invitation.accepted",
              data: {
                ...(invitationId ? { invitation: invitationId } : {}),
                role,
              },
            }),
          );
        },
      });
    } catch (error) {
      endAtWorkos(claims.sid, context);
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

  /** Looks up an invitation by token and verifies it is pending, unexpired, and bound to an org. */
  async function lookupPendingInvitation(token: string) {
    const w = await workos();
    const inv = await viaWorkos(w.userManagement.findInvitationByToken(token));
    if (inv.state !== "pending" || !inv.organizationId || inv.expiresAt.getTime() <= Date.now()) {
      return null;
    }
    return { inv, organizationId: inv.organizationId };
  }

  const pendingOf = (request: Request) =>
    hub.cookies.open<PendingData>("pending", readCookie(request, "pending"));
  const sessionOf = (request: Request) =>
    hub.cookies.open<SessionData>("session", readCookie(request, "session"));

  return {
    inviteLookup: route(invitationInvalid, async (request, context) => {
      if (!allow("inviteLookup", "", callerOf(request, context))) return slowDown();
      const token = invitationTokenOf((await body(request, MOST_BYTES_UNKNOWN)).token);
      if (!token) return invitationInvalid();
      const w = await workos();
      const inv = await viaWorkos(w.userManagement.findInvitationByToken(token));
      if (!inv.organizationId) return invitationInvalid();
      if (inv.state === "revoked" || inv.state === "expired") return invitationInvalid();
      if (inv.state === "pending" && inv.expiresAt.getTime() <= Date.now()) {
        return invitationInvalid();
      }
      const org = await viaWorkos(w.organizations.getOrganization(inv.organizationId));
      if (inv.state === "accepted") {
        return answer(200, { ok: true, state: "accepted", organizationName: org.name });
      }
      if (inv.state === "pending") {
        return answer(200, {
          ok: true,
          state: "pending",
          organizationName: org.name,
          email: inv.email,
          expiresAt: inv.expiresAt.toISOString(),
        });
      }
      return invitationInvalid();
    }),

    inviteAccept: route(invitationInvalid, async (request, context) => {
      const session = await sessionOf(request);
      if (!session) return signInRequired();
      // Verify the current access token so expired/tampered cookies fail closed with invalid_token.
      await hub.verify(session.at);
      const token = invitationTokenOf((await body(request, MOST_BYTES_UNKNOWN)).token);
      if (!token) return invitationInvalid();
      const found = await lookupPendingInvitation(token);
      if (!found) return invitationInvalid();
      if (session.em.toLowerCase() !== found.inv.email.toLowerCase()) return emailMismatch();
      const w = await workos();
      await viaWorkos(w.userManagement.acceptInvitation(found.inv.id));
      const signedIn = await viaWorkos(
        w.userManagement.authenticateWithRefreshToken({
          clientId: settings.clientId,
          refreshToken: session.rt,
          organizationId: found.organizationId,
        }),
      );
      const org = await viaWorkos(w.organizations.getOrganization(found.organizationId));
      return startSession(signedIn, session.em, org.name, context, {
        workosInvitationId: found.inv.id,
      });
    }),

    codeStart: route(signInRequired, async (request, context) => {
      const input = await body(request, MOST_BYTES_UNKNOWN);
      const address = normalizeEmail(input.email);
      if (!isEmail(address)) return fail(400, "invalid_email", "That is not an email address.");
      if (!allow("start", address, callerOf(request, context))) return slowDown();
      if (
        input.invitationToken !== undefined &&
        input.invitationToken !== null &&
        input.invitationToken !== ""
      ) {
        const token = invitationTokenOf(input.invitationToken);
        if (!token) return invitationInvalid();
        let found: Awaited<ReturnType<typeof lookupPendingInvitation>>;
        try {
          found = await lookupPendingInvitation(token);
        } catch (error) {
          if (error instanceof WorkosFailed) return fromWorkos(error.reason, invitationInvalid);
          throw error;
        }
        if (!found) return invitationInvalid();
        if (found.inv.email.toLowerCase() !== address) return emailMismatch();
      }
      // Answered before WorkOS is called, so a known and an unknown address look the same, in what
      // the hub says and in how long it takes. WorkOS makes the code; the hub sends it, once its own
      // email is set up.
      context.waitUntil(
        workos()
          .then((w) => w.userManagement.createMagicAuth({ email: address }))
          .then(({ code }) => sendCode(address, code))
          .catch((reason) =>
            console.error("workos: a one-time code was not sent:", describeWorkosError(reason)),
          ),
      );
      return answer(200, { ok: true });
    }),

    codeVerify: route(invalidCode, async (request, context) => {
      const input = await body(request, MOST_BYTES_UNKNOWN);
      const address = normalizeEmail(input.email);
      const code = typeof input.code === "string" ? input.code.trim() : "";
      if (!isEmail(address) || !/^\d{6}$/.test(code)) return invalidCode();
      if (!allow("verify", address, callerOf(request, context))) return slowDown();
      const w = await workos();

      // Path A: explicit invitation token passed from /invite?token=...
      const hasToken =
        input.invitationToken !== undefined &&
        input.invitationToken !== null &&
        input.invitationToken !== "";
      let explicitInvite: { id: string; organizationId: string; token: string } | null = null;
      if (hasToken) {
        const token = invitationTokenOf(input.invitationToken);
        if (!token) return invitationInvalid();
        let found: Awaited<ReturnType<typeof lookupPendingInvitation>>;
        try {
          found = await lookupPendingInvitation(token);
        } catch (error) {
          if (error instanceof WorkosFailed) return fromWorkos(error.reason, invitationInvalid);
          throw error;
        }
        if (!found) return invitationInvalid();
        if (found.inv.email.toLowerCase() !== address) return emailMismatch();
        explicitInvite = { id: found.inv.id, organizationId: found.organizationId, token };
      }

      let signedIn: Awaited<ReturnType<typeof w.userManagement.authenticateWithMagicAuth>>;
      try {
        signedIn = await w.userManagement.authenticateWithMagicAuth({
          clientId: settings.clientId,
          code,
          email: address,
          ...(explicitInvite ? { invitationToken: explicitInvite.token } : {}),
        });
      } catch (reason) {
        const failure = reason as {
          code?: string;
          pendingAuthenticationToken?: string;
          rawData?: { organizations?: { id: string; name: string }[]; user?: { id?: string } };
        };
        if (
          failure.code === "organization_selection_required" &&
          failure.pendingAuthenticationToken &&
          failure.rawData?.user?.id
        ) {
          const organizations = (failure.rawData.organizations ?? []).map(({ id, name }) => ({
            id,
            name,
          }));
          // If an explicit invitation was verified, enter the invited organization directly.
          if (explicitInvite) {
            const matched = organizations.find(({ id }) => id === explicitInvite.organizationId);
            if (matched) {
              const selected = await viaWorkos(
                w.userManagement.authenticateWithOrganizationSelection({
                  clientId: settings.clientId,
                  pendingAuthenticationToken: failure.pendingAuthenticationToken,
                  organizationId: matched.id,
                }),
              );
              return startSession(selected, address, matched.name, context, {
                workosInvitationId: explicitInvite.id,
              });
            }
          }
          // A member of several organizations chooses one first.
          const sealed = await hub.cookies.seal("pending", {
            em: address,
            uid: failure.rawData.user.id,
            pat: failure.pendingAuthenticationToken,
            orgs: organizations,
          });
          // Only helps them tell the teams apart, so without it they choose all the same.
          const roles = await rolesIn(
            failure.rawData.user.id,
            organizations.map(({ id }) => id),
          ).catch((): Record<string, Role> => ({}));
          const offered = organizations.map((org) => ({ ...org, role: roles[org.id] }));
          return answer(200, { ok: true, next: "choose_organization", organizations: offered }, [
            setCookie("pending", sealed),
          ]);
        }
        throw new WorkosFailed(reason);
      }

      if (explicitInvite) {
        const finalSignedIn =
          signedIn.organizationId === explicitInvite.organizationId
            ? signedIn
            : await viaWorkos(
                w.userManagement.authenticateWithRefreshToken({
                  clientId: settings.clientId,
                  refreshToken: signedIn.refreshToken,
                  organizationId: explicitInvite.organizationId,
                }),
              );
        const org = await viaWorkos(w.organizations.getOrganization(explicitInvite.organizationId));
        return startSession(finalSignedIn, address, org.name, context, {
          workosInvitationId: explicitInvite.id,
        });
      }

      // Path B: verified, in no organization yet. Check pending WorkOS invitations BEFORE
      // HUB_SIGNUP_ALLOW so invited teammates always join, while uninvited users stay closed.
      if (!signedIn.organizationId) {
        const allInvites = await viaWorkos(
          w.userManagement
            .listInvitations({ email: address })
            .then((list) => list.autoPagination()),
        );
        const pendingByOrg = new Map<string, (typeof allInvites)[number]>();
        for (const inv of allInvites) {
          if (
            inv.state === "pending" &&
            inv.organizationId &&
            inv.expiresAt.getTime() > Date.now() &&
            !pendingByOrg.has(inv.organizationId)
          ) {
            pendingByOrg.set(inv.organizationId, inv);
          }
        }
        const pendingInvites = [...pendingByOrg.values()];
        if (pendingInvites.length === 1) {
          const inv = pendingInvites[0] as (typeof pendingInvites)[number];
          const orgId = inv.organizationId as string;
          await viaWorkos(w.userManagement.acceptInvitation(inv.id));
          const inOrg = await viaWorkos(
            w.userManagement.authenticateWithRefreshToken({
              clientId: settings.clientId,
              refreshToken: signedIn.refreshToken,
              organizationId: orgId,
            }),
          );
          const org = await viaWorkos(w.organizations.getOrganization(orgId));
          return startSession(inOrg, address, org.name, context, { workosInvitationId: inv.id });
        }
        if (pendingInvites.length >= 2) {
          const choices = await Promise.all(
            pendingInvites.map(async (inv) => {
              const orgId = inv.organizationId as string;
              const org = await viaWorkos(w.organizations.getOrganization(orgId));
              return { id: orgId, name: org.name, invitationId: inv.id };
            }),
          );
          const organizations = choices.map(({ id, name }) => ({ id, name }));
          const sealed = await hub.cookies.seal("pending", {
            em: address,
            uid: signedIn.user.id,
            rt: signedIn.refreshToken,
            orgs: organizations,
            invites: choices.map(({ id, name, invitationId }) => ({
              id: invitationId,
              organizationId: id,
              organizationName: name,
            })),
          });
          return answer(200, { ok: true, next: "choose_organization", organizations }, [
            setCookie("pending", sealed),
          ]);
        }

        // Removing someone makes their membership inactive, so WorkOS names no organization for them.
        const removedFrom = await viaWorkos(
          w.userManagement.listOrganizationMemberships({
            userId: signedIn.user.id,
            statuses: ["inactive"],
          }),
        );
        if (removedFrom.data.length > 0) {
          const { decodeJwt } = await import("jose");
          endAtWorkos(decodeJwt(signedIn.accessToken).sid, context);
          return personRemoved();
        }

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
      // A choose_organization pending cookie (pat or invites) can never create a new team.
      if (!pending?.rt || !pending.uid || pending.pat || pending.invites) return signInRequired();
      // Again here: the list may have changed while the pending sign-in waited.
      if (!maySignUp(settings.signUpAllow, pending.em)) return signUpClosed();
      const raw = (await body(request, MOST_BYTES_UNKNOWN)).name;
      const name = typeof raw === "string" ? raw.trim() : "";
      // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
      if (!name || name.length > 100 || /[\u0000-\u001f\u007f]/.test(name)) {
        return fail(400, "invalid_name", "A team name is 1 to 100 characters.");
      }
      if (!allow("team", pending.uid, callerOf(request, context))) return slowDown();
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
      const { organizationId } = await body(request, MOST_BYTES_UNKNOWN);
      if (pending?.pat) {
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
      }
      if (pending?.invites && pending.rt) {
        const chosen = pending.invites.find((inv) => inv.organizationId === organizationId);
        if (!chosen)
          return fail(400, "invalid_organization", "Choose one of the organizations offered.");
        const w = await workos();
        await viaWorkos(w.userManagement.acceptInvitation(chosen.id));
        const signedIn = await viaWorkos(
          w.userManagement.authenticateWithRefreshToken({
            clientId: settings.clientId,
            refreshToken: pending.rt,
            organizationId: chosen.organizationId,
          }),
        );
        return startSession(signedIn, pending.em, chosen.organizationName, context, {
          workosInvitationId: chosen.id,
        });
      }
      return signInRequired();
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
          organization: { id: person.orgId, name: org?.name ?? "" },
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
                console.error("workos: a session was not revoked:", describeWorkosError(reason)),
              );
          }
        }
        return answer(200, { ok: true }, [setCookie("session", ""), setCookie("pending", "")]);
      },
    ),
  };
}
