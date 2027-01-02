import { createHash } from "node:crypto";
import { HttpError } from "eve/channels/auth";
import {
  crossSite,
  fromWebApp,
  readCookie,
  type SessionData,
  sessions,
  type WorkosSettings,
} from "#lib/auth.ts";
import { type Person, parseRole, type Role } from "#lib/auth-person.ts";
import {
  answer,
  body,
  describeWorkosError,
  fromWorkos,
  isEmail,
  normalizeEmail,
  viaWorkos,
  WorkosFailed,
  workosClient,
} from "#lib/auth-routes.ts";
import { type ComposioSettings, composio, composioFromEnv } from "#lib/composio.ts";
import { type Query, transaction } from "#lib/db.ts";
import { directoryIn } from "#lib/directory.ts";
import { sendInvitation } from "#lib/email.ts";
import { eventId, HubEvent, publish } from "#lib/events.ts";
import type { HubHandler } from "#lib/hub-routes.ts";
import { type MemorySettings, memoryFromEnv, memoryStore } from "#lib/memory.ts";
import {
  disablePersonClocks,
  type SchedulerSdkClient,
  type SchedulerSettings,
  stillAway,
} from "#lib/scheduler.ts";
import { vmClient, vmFromEnv } from "#lib/vm.ts";

type Context = {
  params: Readonly<Record<string, string>>;
  waitUntil: (task: Promise<unknown>) => void;
};

const refuse = (status: number, code: string, message: string) =>
  new HttpError(status, { code, message });
const forbidden = () => refuse(403, "forbidden", "You do not have permission to do that.");
const memberNotFound = () => refuse(404, "member_not_found", "No such team member.");
const invitationNotFound = () => refuse(404, "invitation_not_found", "No such invitation.");
const slowDown = () => refuse(429, "slow_down", "Too many invitations. Wait before trying again.");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses
const CONTROL = /[\u0000-\u001f\u007f]/;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TS =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const CHANGED_AT = "(extract(epoch from updated_at) * 1000000)::bigint::text as changed_at";
const MAX_USAGE_RANGE_MS = 90 * 24 * 3600 * 1000;
const DEFAULT_USAGE_RANGE_MS = 30 * 24 * 3600 * 1000;

/** How long an invitation works, from when it was last sent. */
const INVITATION_DAYS = 7;

const AUDIT_TYPES = new Set<string>(HubEvent.options.map((option) => option.shape.type.value));

const now = () => new Date().toISOString();

const strictKeys = (input: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(input).length > 0 && Object.keys(input).every((key) => allowed.includes(key));

const optionalKeys = (input: Record<string, unknown>, allowed: readonly string[]) =>
  Object.keys(input).every((key) => allowed.includes(key));

/** Fail-closed role guard against the person loaded from verified session auth. */
export function requireRole(allowed: readonly Role[], person: Person): void {
  if (!allowed.includes(person.role)) throw forbidden();
}

/** Serializes membership and role mutations within one organization without blocking reads. */
async function lockOrg(query: Query, orgId: string): Promise<void> {
  await query("select 1 from org where id = $1 for no key update", [orgId]);
}

/** Re-verifies the actor's live role and active state inside a mutation transaction. */
async function assertActorRole(
  query: Query,
  actorId: string,
  allowed: readonly Role[],
): Promise<Role> {
  const [actor] = await query<{ role: string; removed_at: Date | null }>(
    "select role, removed_at from person where id = $1 for share",
    [actorId],
  );
  if (!actor || actor.removed_at) {
    throw refuse(403, "person_removed", "This person was removed.");
  }
  const role = parseRole(actor.role);
  if (!allowed.includes(role)) throw forbidden();
  return role;
}

/** Locks all active owners in deterministic order so concurrent mutations cannot leave zero owners. */
async function assertNotLastOwner(query: Query, targetId: string): Promise<void> {
  const owners = await query<{ id: string }>(
    "select id from person where role = 'owner' and removed_at is null order by id for update",
  );
  if (owners.length <= 1 && owners.some((owner) => owner.id === targetId)) {
    throw refuse(409, "last_owner", "An organization must keep at least one owner.");
  }
}

// Invitation rate limits over one hour: 20 per organization, 3 per recipient address hash, and
// 100 globally when the hub sends invitation emails via SES.
// ponytail: counted in process memory, so a restart or a second task starts afresh.
const INVITE_WINDOW_MS = 60 * 60_000;
const INVITE_LIMITS = { org: 20, email: 3, all: 100 };

export function inviteLimiter(nowMs = Date.now) {
  const hits = new Map<string, number[]>();
  return (orgId: string, address: string): boolean => {
    const t = nowMs();
    if (hits.size > 50_000) {
      for (const [key, times] of hits) {
        if (times.every((x) => t - x >= INVITE_WINDOW_MS)) hits.delete(key);
      }
    }
    const emailHash = createHash("sha256").update(address).digest("hex");
    const counted: [string, number][] = [
      [`org ${orgId}`, INVITE_LIMITS.org],
      [`email ${emailHash}`, INVITE_LIMITS.email],
      ...(process.env.HUB_EMAIL_FROM ? ([["all", INVITE_LIMITS.all]] as [string, number][]) : []),
    ];
    const recent = counted.map(([key]) =>
      (hits.get(key) ?? []).filter((x) => t - x < INVITE_WINDOW_MS),
    );
    if (counted.some(([, max], i) => (recent[i]?.length ?? 0) >= max)) return false;
    for (const [i, [key]] of counted.entries()) hits.set(key, [...(recent[i] ?? []), t]);
    return true;
  };
}

function isValidIsoTimestamp(raw: string): boolean {
  const match = ISO_TS.exec(raw);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  if (match[7]) {
    const tzHour = Number(match[8]);
    const tzMin = Number(match[9]);
    if (tzHour > 14 || tzMin > 59 || (tzHour === 14 && tzMin > 0)) return false;
  }
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (
    calendar.getUTCFullYear() !== year ||
    calendar.getUTCMonth() !== month - 1 ||
    calendar.getUTCDate() !== day
  ) {
    return false;
  }
  return Number.isFinite(Date.parse(raw));
}

function parseDateBound(raw: string, bound: "from" | "to"): Date | null {
  const dateOnly = DATE_ONLY.exec(raw);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const d = new Date(
      bound === "from"
        ? Date.UTC(year, month - 1, day, 0, 0, 0, 0)
        : Date.UTC(year, month - 1, day, 23, 59, 59, 999),
    );
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) {
      return null;
    }
    return d;
  }
  if (!isValidIsoTimestamp(raw)) return null;
  return new Date(Date.parse(raw));
}

function encodeAuditCursor(occurredAtIso: string, eventIdValue: string): string {
  return Buffer.from(`${occurredAtIso}|${eventIdValue}`, "utf8").toString("base64url");
}

function decodeAuditCursor(raw: string): { occurredAt: string; eventId: string } | null {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(raw)) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(raw, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const parts = decoded.split("|");
  if (parts.length !== 2) return null;
  const [occurredAt, id] = parts as [string, string];
  if (!isValidIsoTimestamp(occurredAt) || !UUID.test(id)) {
    return null;
  }
  return { occurredAt, eventId: id };
}

function memberIdParam(param: string | undefined): string {
  if (!param || !UUID.test(param)) throw memberNotFound();
  return param;
}

function invitationIdParam(param: string | undefined): string {
  if (!param || !UUID.test(param)) throw invitationNotFound();
  return param;
}

function orgNameIn(input: Record<string, unknown>): string {
  if (!strictKeys(input, ["name"]) || typeof input.name !== "string") {
    throw refuse(400, "invalid_name", "An organization name is 1 to 100 characters.");
  }
  const name = input.name.trim();
  if (!name || name.length > 100 || CONTROL.test(name)) {
    throw refuse(400, "invalid_name", "An organization name is 1 to 100 characters.");
  }
  return name;
}

function isWorkosNotFound(reason: unknown): boolean {
  return (reason as { status?: number } | null)?.status === 404;
}

type MemberRow = {
  id: string;
  display_name: string;
  title: string;
  role: string;
  time_zone: string | null;
  away_until: string;
  created_at: Date;
  removed_at: Date | null;
  workos_user_id: string | null;
};

type UsageBucketRow = {
  turns: number;
  input_tokens: string;
  output_tokens: string;
  cached_tokens: string;
  cache_write_tokens: string;
};

const toUsageMetrics = (row: UsageBucketRow | undefined) => ({
  turns: Number(row?.turns ?? 0),
  inputTokens: Number(row?.input_tokens ?? 0),
  outputTokens: Number(row?.output_tokens ?? 0),
  cachedTokens: Number(row?.cached_tokens ?? 0),
  cacheWriteTokens: Number(row?.cache_write_tokens ?? 0),
});

/** What removing someone erases outside our database, as the answer names what it could not. */
type Erased = "apps" | "files" | "memory";

/**
 * Team directory, invitations, member lifecycle, organization settings, and admin usage/audit
 * routes under /eve/v1/hub/ (ORY-405).
 */
export function teamHandlers(
  settings: WorkosSettings | null,
  composioSettings?: ComposioSettings | null,
  memorySettings?: MemorySettings | null,
  schedulerOptions?: { settings?: SchedulerSettings | null; client?: SchedulerSdkClient },
) {
  const hub = settings && sessions(settings);
  const workos = settings ? workosClient(settings) : null;
  const allowInvite = inviteLimiter();

  const route =
    (
      allowed: readonly Role[],
      handle: (request: Request, person: Person, context: Context) => Promise<Response>,
      refusedWorkos: () => Response = () =>
        answer(400, {
          ok: false,
          code: "workos_refused",
          error: "The request could not be completed.",
        }),
    ): HubHandler =>
    async (request, context) => {
      if (!settings || !hub || !workos) {
        return answer(404, {
          ok: false,
          code: "not_configured",
          error: "Sign-in is not configured.",
        });
      }
      try {
        if (!fromWebApp(request, settings)) throw crossSite();
        const sealed = readCookie(request, "session");
        const session = await hub.cookies.open<SessionData>("session", sealed);
        if (!session) throw refuse(401, "sign_in_required", "Sign in to continue.");
        const person = await hub.personOf(session);
        requireRole(allowed, person);
        return await handle(request, person, context);
      } catch (error) {
        if (HttpError.is(error)) return error.response;
        if (error instanceof WorkosFailed) return fromWorkos(error.reason, refusedWorkos);
        throw error;
      }
    };

  /**
   * Erases what a removed person leaves outside our database: their app sign-ins, their cloud
   * computer and their memory. Each may fail alone, and can be erased again. Answers what failed.
   */
  async function erase(
    actor: Person,
    targetId: string,
    removed: { changedAt: string; accounts: readonly string[] },
    waitUntil: Context["waitUntil"],
  ): Promise<Erased[]> {
    const target = { orgId: actor.orgId, personId: targetId };
    const failed: Erased[] = [];
    const failing = (what: Erased, reason: unknown) => {
      failed.push(what);
      return { personId: targetId, error: reason instanceof Error ? reason.name : "Error" };
    };
    const about = () => ({
      version: 1 as const,
      time: now(),
      org: actor.orgId,
      person: actor.personId,
    });

    // What is not set up here has nothing of theirs, so it is not a failure.
    if (removed.accounts.length > 0) {
      try {
        const active = composioSettings === undefined ? composioFromEnv() : composioSettings;
        const api = active && composio(active);
        const results = await Promise.allSettled(
          removed.accounts.map((id) => api?.deleteAccount(id)),
        );
        const refused = results.find((result) => result.status === "rejected");
        if (refused) throw refused.reason;
      } catch (reason) {
        console.error("composio: accounts not deleted:", failing("apps", reason));
      }
    }
    try {
      const active = vmFromEnv();
      if (active) {
        await vmClient(active).wipeVm(target);
        waitUntil(
          publish({
            ...about(),
            id: eventId("sandbox.wiped", targetId, removed.changedAt),
            type: "sandbox.wiped",
            data: { target_person: targetId },
          }),
        );
      }
    } catch (reason) {
      console.error("sandbox: wipe failed:", failing("files", reason));
    }
    // Last, so a reply of theirs that was just ending has kept what it would by now.
    try {
      const active = memorySettings === undefined ? memoryFromEnv() : memorySettings;
      if (active) {
        const { deleted } = await memoryStore(active).clear(target, waitUntil);
        waitUntil(
          publish({
            ...about(),
            id: eventId("memory.cleared", targetId, removed.changedAt),
            type: "memory.cleared",
            data: { deleted, target_person: targetId },
          }),
        );
      }
    } catch (reason) {
      console.error("memory: wipe failed:", failing("memory", reason));
    }
    return failed;
  }

  /** Whether an invitation's email went out. The invitation itself stands either way. */
  async function emailInvitation(
    email: Omit<Parameters<typeof sendInvitation>[0], "webOrigin">,
  ): Promise<boolean> {
    if (!settings) return false;
    try {
      await sendInvitation({ ...email, webOrigin: settings.webOrigin });
      return true;
    } catch (reason) {
      console.error("workos: an invitation email was not sent:", describeWorkosError(reason));
      return false;
    }
  }

  return {
    /** GET /eve/v1/hub/team/members */
    members: route(["owner", "admin", "member"], async (request, person) => {
      const params = new URL(request.url).searchParams;
      const status = params.get("status") ?? "active";
      if (status !== "active" && status !== "removed" && status !== "all") {
        throw refuse(400, "invalid_query", "Status must be active, removed, or all.");
      }
      const emailsParam = params.get("emails");
      if (emailsParam !== null && emailsParam !== "true" && emailsParam !== "false") {
        throw refuse(400, "invalid_query", "emails must be true or false.");
      }
      const includeEmails = emailsParam !== "false";
      if (status !== "active" && person.role === "member") throw forbidden();

      const { rows, workosOrgId, directory } = await transaction(person, async (query) => {
        const wOrg = includeEmails
          ? (
              await query<{ workos_org_id: string }>(
                "select workos_org_id from workos_org where org_id = $1",
                [person.orgId],
              )
            )[0]
          : undefined;
        const members = await query<MemberRow>(
          `select p.id, p.display_name, p.title, p.role, p.time_zone, p.created_at, p.removed_at,
                  coalesce(to_char(p.away_until, 'YYYY-MM-DD'), '') as away_until,
                  i.subject as workos_user_id
             from person p
             left join identity i
               on i.person_id = p.id and i.org_id = p.org_id and i.provider = 'workos'
            where ($1 = 'all'
               or ($1 = 'active' and p.removed_at is null)
               or ($1 = 'removed' and p.removed_at is not null))
            order by p.created_at asc, p.id asc`,
          [status],
        );
        const directory = status === "removed" ? [] : await directoryIn(query, person);
        return { rows: members, workosOrgId: wOrg?.workos_org_id ?? null, directory };
      });

      const emails = new Map<string, string>();
      let emailsUnavailable = false;
      if (includeEmails && workosOrgId && workos) {
        try {
          const w = await workos();
          const memberships = await (
            await w.userManagement.listOrganizationMemberships({
              organizationId: workosOrgId,
              statuses: ["active", "inactive", "pending"],
            })
          ).autoPagination();
          for (const membership of memberships) {
            if (membership.user?.email) emails.set(membership.userId, membership.user.email);
          }
        } catch (reason) {
          console.error("workos: team directory emails unavailable:", describeWorkosError(reason));
          emailsUnavailable = true;
        }
      }

      const byId = new Map(directory.map((entry) => [entry.id, entry]));
      return answer(200, {
        members: rows.map((row) => {
          const entry = byId.get(row.id);
          const agent = entry?.agent;
          return {
            id: row.id,
            displayName: row.display_name,
            title: row.title,
            email:
              includeEmails && row.workos_user_id ? (emails.get(row.workos_user_id) ?? null) : null,
            role: parseRole(row.role),
            timeZone: row.time_zone ?? "",
            awayUntil: row.removed_at
              ? ""
              : (entry?.awayUntil ?? stillAway(row.away_until, row.time_zone)),
            status: row.removed_at ? "removed" : "active",
            joinedAt: row.created_at.toISOString(),
            removedAt: row.removed_at ? row.removed_at.toISOString() : null,
            ...(agent && { agent }),
          };
        }),
        emailsUnavailable,
      });
    }),

    /** PATCH /eve/v1/hub/team/members/:id */
    changeMemberRole: route(["owner"], async (request, person, { params, waitUntil }) => {
      const targetId = memberIdParam(params.id);
      const input = await body(request);
      if (
        !strictKeys(input, ["role"]) ||
        (input.role !== "owner" && input.role !== "admin" && input.role !== "member")
      ) {
        throw refuse(400, "invalid_role", "Role must be owner, admin, or member.");
      }
      const nextRole: Role = input.role;

      const saved = await transaction(person, async (query) => {
        await lockOrg(query, person.orgId);
        await assertActorRole(query, person.personId, ["owner"]);
        const [target] = await query<{ id: string; role: string; removed_at: Date | null }>(
          "select id, role, removed_at from person where id = $1 for update",
          [targetId],
        );
        if (!target || target.removed_at) throw memberNotFound();
        const prevRole = parseRole(target.role);
        if (prevRole === nextRole) return { prevRole, changedAt: "" };
        if (prevRole === "owner" && nextRole !== "owner") {
          await assertNotLastOwner(query, targetId);
        }
        const [updated] = await query<{ changed_at: string }>(
          `update person set role = $2, updated_at = now() where id = $1 returning ${CHANGED_AT}`,
          [targetId, nextRole],
        );
        return { prevRole, changedAt: updated?.changed_at ?? "" };
      });

      if (saved.changedAt) {
        waitUntil(
          publish({
            id: eventId("member.role_changed", targetId, saved.changedAt),
            version: 1,
            time: now(),
            org: person.orgId,
            person: person.personId,
            type: "member.role_changed",
            data: { target: targetId, from: saved.prevRole, to: nextRole },
          }),
        );
      }
      return answer(200, { ok: true, member: { id: targetId, role: nextRole } });
    }),

    /** DELETE /eve/v1/hub/team/members/:id */
    removeMember: route(["owner", "admin"], async (_request, person, { params, waitUntil }) => {
      const targetId = memberIdParam(params.id);
      if (targetId === person.personId) {
        throw refuse(409, "cannot_remove_self", "You cannot remove yourself.");
      }

      // Scoped to the target's personId so RLS lets this single atomic transaction pause their
      // agents, disable their schedules, and disconnect their apps while org-scoped
      // person/identity stay visible.
      const removed = await transaction(
        { orgId: person.orgId, personId: targetId },
        async (query) => {
          await lockOrg(query, person.orgId);
          const actorRole = await assertActorRole(query, person.personId, ["owner", "admin"]);
          const [target] = await query<{ id: string; role: string; removed_at: Date | null }>(
            "select id, role, removed_at from person where id = $1 for update",
            [targetId],
          );
          if (!target || target.removed_at) throw memberNotFound();
          const targetRole = parseRole(target.role);
          if (actorRole === "admin" && targetRole !== "member") throw forbidden();
          if (targetRole === "owner") await assertNotLastOwner(query, targetId);

          const [wOrg] = await query<{ workos_org_id: string }>(
            "select workos_org_id from workos_org where org_id = $1",
            [person.orgId],
          );
          const [ident] = await query<{ subject: string }>(
            "select subject from identity where person_id = $1 and provider = 'workos'",
            [targetId],
          );
          const [updated] = await query<{ changed_at: string }>(
            `update person set removed_at = now(), updated_at = now() where id = $1 returning ${CHANGED_AT}`,
            [targetId],
          );
          await query(
            `update agent set paused_at = now(), updated_at = now()
              where person_id = $1 and removed_at is null and paused_at is null`,
            [targetId],
          );
          const disabledSchedules = await query<{ clock_name: string }>(
            `update schedule
                set enabled = false, state = 'inactive', updated_at = now()
              where person_id = $1 and (enabled = true or state = 'active')
             returning clock_name`,
            [targetId],
          );
          const removedConnections = await query<{ account_id: string }>(
            `update connection set removed_at = now(), updated_at = now()
              where person_id = $1 and removed_at is null
             returning account_id`,
            [targetId],
          );
          // The search's copy of what they said. eve still has their chats, to be read again if they come back.
          await query("delete from said where person_id = $1", [targetId]);
          await query("update conversation set said_kept = false where person_id = $1", [targetId]);
          return {
            changedAt: updated?.changed_at ?? "",
            disabledClocks: disabledSchedules.map((row) => row.clock_name),
            accounts: removedConnections.map((row) => row.account_id),
            workosOrgId: wOrg?.workos_org_id ?? null,
            workosUserId: ident?.subject ?? null,
          };
        },
      );

      waitUntil(
        publish({
          id: eventId("member.removed", targetId, removed.changedAt),
          version: 1,
          time: now(),
          org: person.orgId,
          person: person.personId,
          type: "member.removed",
          data: { target: targetId },
        }),
      );

      // Post-commit: best-effort disable the removed member's EventBridge Scheduler clocks.
      if (removed.disabledClocks.length > 0) {
        await disablePersonClocks(removed.disabledClocks, {
          personId: targetId,
          settings: schedulerOptions?.settings,
          schedulerClient: schedulerOptions?.client,
        });
      }

      // Post-commit: deactivate WorkOS membership and revoke ONLY sessions for this organization.
      if (removed.workosOrgId && removed.workosUserId && workos) {
        const w = await workos();
        try {
          const memberships = await (
            await w.userManagement.listOrganizationMemberships({
              userId: removed.workosUserId,
              organizationId: removed.workosOrgId,
              statuses: ["active", "pending"],
            })
          ).autoPagination();
          for (const membership of memberships) {
            if (
              membership.organizationId === removed.workosOrgId &&
              membership.status !== "inactive"
            ) {
              await w.userManagement.deactivateOrganizationMembership(membership.id);
            }
          }
        } catch (reason) {
          console.error("workos: membership was not deactivated:", describeWorkosError(reason));
        }

        try {
          const userSessions = await (
            await w.userManagement.listSessions(removed.workosUserId)
          ).autoPagination();
          for (const userSession of userSessions) {
            // Only revoke sessions belonging to this organization; other orgs' sessions stay live.
            if (
              userSession.organizationId === removed.workosOrgId &&
              userSession.status === "active"
            ) {
              await w.userManagement
                .revokeSession({ sessionId: userSession.id })
                .catch((reason) =>
                  console.error("workos: a session was not revoked:", describeWorkosError(reason)),
                );
            }
          }
        } catch (reason) {
          console.error("workos: sessions were not listed:", describeWorkosError(reason));
        }
      }

      return answer(200, {
        ok: true,
        failed: await erase(person, targetId, removed, waitUntil),
      });
    }),

    /**
     * POST /eve/v1/hub/team/members/:id/erase: tries again what a removal could not erase. Not a
     * second DELETE, which would remove someone who was reactivated in between.
     */
    eraseMember: route(["owner", "admin"], async (_request, person, { params, waitUntil }) => {
      const targetId = memberIdParam(params.id);
      const removed = await transaction(
        { orgId: person.orgId, personId: targetId },
        async (query) => {
          await lockOrg(query, person.orgId);
          const actorRole = await assertActorRole(query, person.personId, ["owner", "admin"]);
          const [target] = await query<{ role: string; removed_at: Date | null; removed: string }>(
            `select role, removed_at,
                    (extract(epoch from removed_at) * 1000000)::bigint::text as removed
               from person where id = $1`,
            [targetId],
          );
          if (!target) throw memberNotFound();
          if (actorRole === "admin" && parseRole(target.role) !== "member") throw forbidden();
          if (!target.removed_at) {
            throw refuse(409, "member_already_active", "This member is already active.");
          }
          const accounts = await query<{ account_id: string }>(
            `select c.account_id from connection c join person p on p.id = c.person_id
              where p.id = $1 and c.removed_at = p.removed_at`,
            [targetId],
          );
          return { changedAt: target.removed, accounts: accounts.map((row) => row.account_id) };
        },
      );
      return answer(200, {
        ok: true,
        failed: await erase(person, targetId, removed, waitUntil),
      });
    }),

    /** POST /eve/v1/hub/team/members/:id/reactivate */
    reactivateMember: route(["owner", "admin"], async (request, person, { params, waitUntil }) => {
      const targetId = memberIdParam(params.id);
      const input = await body(request);
      if (!optionalKeys(input, ["role"])) {
        throw refuse(400, "invalid_role", "Role must be member or admin.");
      }
      const role = input.role === undefined ? "member" : input.role;
      if (role !== "member" && role !== "admin") {
        throw refuse(400, "invalid_role", "Role must be member or admin.");
      }
      if (role === "admin" && person.role !== "owner") throw forbidden();

      const info = await transaction(person, async (query) => {
        await assertActorRole(
          query,
          person.personId,
          role === "admin" ? ["owner"] : ["owner", "admin"],
        );
        const [target] = await query<{ id: string; removed_at: Date | null }>(
          "select id, removed_at from person where id = $1",
          [targetId],
        );
        if (!target) throw memberNotFound();
        if (!target.removed_at) {
          throw refuse(409, "member_already_active", "This member is already active.");
        }
        const [wOrg] = await query<{ workos_org_id: string }>(
          "select workos_org_id from workos_org where org_id = $1",
          [person.orgId],
        );
        const [ident] = await query<{ subject: string }>(
          "select subject from identity where person_id = $1 and provider = 'workos'",
          [targetId],
        );
        return {
          workosOrgId: wOrg?.workos_org_id ?? null,
          workosUserId: ident?.subject ?? null,
        };
      });

      // Reactivate WorkOS membership FIRST (fail-closed): if WorkOS refuses or is unreachable,
      // Postgres stays untouched.
      if (!info.workosOrgId || !info.workosUserId || !workos) throw memberNotFound();
      const w = await workos();
      const memberships = await viaWorkos(
        w.userManagement
          .listOrganizationMemberships({
            userId: info.workosUserId,
            organizationId: info.workosOrgId,
            statuses: ["active", "inactive", "pending"],
          })
          .then((list) => list.autoPagination()),
      );
      const membership = memberships.find((m) => m.organizationId === info.workosOrgId);
      if (!membership) {
        await viaWorkos(
          w.userManagement.createOrganizationMembership({
            userId: info.workosUserId,
            organizationId: info.workosOrgId,
          }),
        );
      } else if (membership.status === "inactive") {
        await viaWorkos(w.userManagement.reactivateOrganizationMembership(membership.id));
      }

      // Scoped to targetId so RLS lets this transaction turn their agents on again while leaving
      // schedules disabled.
      const reactivated = await transaction(
        { orgId: person.orgId, personId: targetId },
        async (query) => {
          await lockOrg(query, person.orgId);
          await assertActorRole(
            query,
            person.personId,
            role === "admin" ? ["owner"] : ["owner", "admin"],
          );
          const [target] = await query<{ id: string; removed_at: Date | null }>(
            "select id, removed_at from person where id = $1 for update",
            [targetId],
          );
          if (!target) throw memberNotFound();
          if (!target.removed_at) {
            throw refuse(409, "member_already_active", "This member is already active.");
          }
          // Those the removal turned off, in its one transaction. One they had turned off stays off.
          await query(
            `update agent set paused_at = null, updated_at = now() from person p
              where p.id = $1 and agent.person_id = p.id and agent.removed_at is null
                and agent.paused_at = p.removed_at`,
            [targetId],
          );
          const [updated] = await query<{ changed_at: string }>(
            `update person set removed_at = null, role = $2, updated_at = now()
              where id = $1 returning ${CHANGED_AT}`,
            [targetId, role],
          );
          return { changedAt: updated?.changed_at ?? "" };
        },
      );

      waitUntil(
        publish({
          id: eventId("member.reactivated", targetId, reactivated.changedAt),
          version: 1,
          time: now(),
          org: person.orgId,
          person: person.personId,
          type: "member.reactivated",
          data: { target: targetId, role },
        }),
      );
      return answer(200, { ok: true, member: { id: targetId, role, status: "active" } });
    }),

    /** GET /eve/v1/hub/team/invitations */
    invitations: route(["owner", "admin"], async (_request, person) => {
      const { rows, workosOrgId } = await transaction(person, async (query) => {
        const [wOrg] = await query<{ workos_org_id: string }>(
          "select workos_org_id from workos_org where org_id = $1",
          [person.orgId],
        );
        const pending = await query<{
          id: string;
          workos_invitation_id: string;
          role: string;
          invited_by: string;
          created_at: Date;
        }>(
          `select id, workos_invitation_id, role, invited_by, created_at
             from org_invitation
            where accepted_at is null and revoked_at is null
            order by created_at desc, id desc`,
        );
        return { rows: pending, workosOrgId: wOrg?.workos_org_id ?? null };
      });

      if (!workosOrgId || !workos) return answer(200, { invitations: [] });
      const w = await workos();
      const workosInvites = await viaWorkos(
        w.userManagement
          .listInvitations({ organizationId: workosOrgId })
          .then((list) => list.autoPagination()),
      );
      const byWorkosId = new Map(workosInvites.map((inv) => [inv.id, inv]));
      const nowMs = Date.now();
      const invitations = rows.flatMap((row) => {
        const wInv = byWorkosId.get(row.workos_invitation_id);
        if (wInv?.state !== "pending" || wInv.expiresAt.getTime() <= nowMs) return [];
        return [
          {
            id: row.id,
            email: wInv.email,
            role: row.role === "admin" ? "admin" : "member",
            invitedBy: row.invited_by,
            createdAt: row.created_at.toISOString(),
            expiresAt: wInv.expiresAt.toISOString(),
          },
        ];
      });
      return answer(200, { invitations });
    }),

    /** POST /eve/v1/hub/team/invitations */
    createInvitation: route(["owner", "admin"], async (request, person, { waitUntil }) => {
      const input = await body(request);
      if (!strictKeys(input, ["email", "role"])) {
        throw refuse(400, "invalid_invitation", "Provide an email address and an optional role.");
      }
      const address = normalizeEmail(input.email);
      if (!isEmail(address)) {
        throw refuse(400, "invalid_email", "That is not an email address.");
      }
      const role = input.role === undefined ? "member" : input.role;
      if (role !== "member" && role !== "admin") {
        throw refuse(400, "invalid_role", "Role must be member or admin.");
      }
      if (role === "admin" && person.role !== "owner") throw forbidden();
      if (!allowInvite(person.orgId, address)) throw slowDown();

      const orgContext = await transaction(person, async (query) => {
        await assertActorRole(
          query,
          person.personId,
          role === "admin" ? ["owner"] : ["owner", "admin"],
        );
        const [org] = await query<{ name: string }>("select name from org where id = $1", [
          person.orgId,
        ]);
        const [wOrg] = await query<{ workos_org_id: string }>(
          "select workos_org_id from workos_org where org_id = $1",
          [person.orgId],
        );
        const [actor] = await query<{ display_name: string }>(
          "select display_name from person where id = $1",
          [person.personId],
        );
        const [ident] = await query<{ subject: string }>(
          "select subject from identity where person_id = $1 and provider = 'workos'",
          [person.personId],
        );
        return {
          orgName: org?.name ?? "",
          workosOrgId: wOrg?.workos_org_id ?? null,
          actorName: actor?.display_name ?? "",
          actorWorkosUserId: ident?.subject ?? null,
        };
      });
      if (!orgContext.workosOrgId || !workos) {
        throw refuse(503, "auth_unavailable", "Organization is not linked to WorkOS.");
      }

      const w = await workos();
      const matchingUsers = await viaWorkos(
        w.userManagement.listUsers({ email: address }).then((list) => list.autoPagination()),
      );
      const existingUser = matchingUsers.find((u) => u.email.toLowerCase() === address);
      if (existingUser) {
        const issuer = `workos:${orgContext.workosOrgId}`;
        const [localMember] = await transaction(person, (query) =>
          query<{ id: string; removed_at: Date | null }>(
            `select p.id, p.removed_at
               from identity i join person p on p.id = i.person_id
              where i.provider = 'workos' and i.issuer = $1 and i.subject = $2`,
            [issuer, existingUser.id],
          ),
        );
        if (localMember) {
          if (localMember.removed_at) {
            return answer(409, {
              ok: false,
              code: "member_removed",
              error: "This person was previously removed. Reactivate them instead.",
              personId: localMember.id,
            });
          }
          throw refuse(
            409,
            "already_member",
            "This person is already a member of the organization.",
          );
        }
        const existingMemberships = await viaWorkos(
          w.userManagement
            .listOrganizationMemberships({
              userId: existingUser.id,
              organizationId: orgContext.workosOrgId,
              statuses: ["active", "inactive"],
            })
            .then((list) => list.autoPagination()),
        );
        const match = existingMemberships.find((m) => m.organizationId === orgContext.workosOrgId);
        if (match?.status === "active") {
          throw refuse(
            409,
            "already_member",
            "This person is already a member of the organization.",
          );
        }
        if (match?.status === "inactive") {
          throw refuse(
            409,
            "member_removed",
            "This person was previously removed. Reactivate them instead.",
          );
        }
      }

      const existingInvites = await viaWorkos(
        w.userManagement
          .listInvitations({ organizationId: orgContext.workosOrgId, email: address })
          .then((list) => list.autoPagination()),
      );
      const pendingWorkosInvites = existingInvites.filter(
        (inv) =>
          inv.organizationId === orgContext.workosOrgId &&
          inv.state === "pending" &&
          inv.expiresAt.getTime() > Date.now(),
      );
      if (pendingWorkosInvites.length > 0) {
        const [localInvite] = await transaction(person, (query) =>
          query<{ id: string }>(
            `select id from org_invitation
              where workos_invitation_id = any($1::text[])
                and accepted_at is null
                and revoked_at is null
              order by created_at desc
              limit 1`,
            [pendingWorkosInvites.map((inv) => inv.id)],
          ),
        );
        return answer(409, {
          ok: false,
          code: "invitation_exists",
          error: "A pending invitation already exists for this email.",
          ...(localInvite ? { invitationId: localInvite.id } : {}),
        });
      }

      const created = await viaWorkos(
        w.userManagement.sendInvitation({
          email: address,
          organizationId: orgContext.workosOrgId,
          inviterUserId: orgContext.actorWorkosUserId ?? undefined,
          expiresInDays: INVITATION_DAYS,
        }),
      );

      let saved: { id: string; created_at: Date };
      try {
        saved = await transaction(person, async (query) => {
          await assertActorRole(
            query,
            person.personId,
            role === "admin" ? ["owner"] : ["owner", "admin"],
          );
          const [row] = await query<{ id: string; created_at: Date }>(
            `insert into org_invitation (org_id, workos_invitation_id, role, invited_by)
             values ($1, $2, $3, $4)
             returning id, created_at`,
            [person.orgId, created.id, role, person.personId],
          );
          return row as { id: string; created_at: Date };
        });
      } catch (error) {
        // Compensate so a failed DB re-check or insert never leaves an orphaned live WorkOS invite.
        await w.userManagement
          .revokeInvitation(created.id)
          .catch((reason) => console.error("workos: unavailable:", describeWorkosError(reason)));
        throw error;
      }

      const emailed = await emailInvitation({
        to: address,
        organizationName: orgContext.orgName,
        inviterName: orgContext.actorName,
        token: created.token,
        expiresAt: created.expiresAt,
      });

      waitUntil(
        publish({
          id: eventId("invitation.created", saved.id),
          version: 1,
          time: now(),
          org: person.orgId,
          person: person.personId,
          type: "invitation.created",
          data: { invitation: saved.id, role },
        }),
      );

      return answer(201, {
        ok: true,
        emailed,
        invitation: {
          id: saved.id,
          email: created.email,
          role,
          invitedBy: person.personId,
          createdAt: saved.created_at.toISOString(),
          expiresAt: created.expiresAt.toISOString(),
        },
      });
    }),

    /** POST /eve/v1/hub/team/invitations/:id/resend */
    resendInvitation: route(
      ["owner", "admin"],
      async (_request, person, { params, waitUntil }) => {
        const id = invitationIdParam(params.id);
        const found = await transaction(person, async (query) => {
          const actorRole = await assertActorRole(query, person.personId, ["owner", "admin"]);
          const [inv] = await query<{
            id: string;
            workos_invitation_id: string;
            role: string;
            invited_by: string;
            created_at: Date;
            accepted_at: Date | null;
            revoked_at: Date | null;
          }>(
            `select id, workos_invitation_id, role, invited_by, created_at, accepted_at, revoked_at
               from org_invitation where id = $1`,
            [id],
          );
          if (!inv || inv.accepted_at || inv.revoked_at) throw invitationNotFound();
          if (inv.role === "admin" && actorRole !== "owner") throw forbidden();
          const [wOrg] = await query<{ workos_org_id: string }>(
            "select workos_org_id from workos_org where org_id = $1",
            [person.orgId],
          );
          const [org] = await query<{ name: string }>("select name from org where id = $1", [
            person.orgId,
          ]);
          const [actor] = await query<{ display_name: string }>(
            "select display_name from person where id = $1",
            [person.personId],
          );
          return {
            inv,
            workosOrgId: wOrg?.workos_org_id ?? null,
            orgName: org?.name ?? "",
            actorName: actor?.display_name ?? "",
          };
        });

        if (!found.workosOrgId || !workos) throw invitationNotFound();
        const w = await workos();
        let existing: Awaited<ReturnType<typeof w.userManagement.getInvitation>>;
        try {
          existing = await viaWorkos(
            w.userManagement.getInvitation(found.inv.workos_invitation_id),
          );
        } catch (error) {
          if (error instanceof WorkosFailed && isWorkosNotFound(error.reason)) {
            throw invitationNotFound();
          }
          throw error;
        }
        if (existing.organizationId !== found.workosOrgId || existing.state !== "pending") {
          throw invitationNotFound();
        }
        if (!allowInvite(person.orgId, existing.email.toLowerCase())) throw slowDown();

        const resent = await viaWorkos(
          w.userManagement.resendInvitation(found.inv.workos_invitation_id),
        );

        let changedAt: string;
        try {
          changedAt = await transaction(person, async (query) => {
            await assertActorRole(
              query,
              person.personId,
              found.inv.role === "admin" ? ["owner"] : ["owner", "admin"],
            );
            // WorkOS resendInvitation rotates the invitation id and token; CAS-update the new id.
            const [updated] = await query<{ changed_at: string }>(
              `update org_invitation
                  set workos_invitation_id = $2, updated_at = now()
                where id = $1
                  and workos_invitation_id = $3
                  and accepted_at is null
                  and revoked_at is null
               returning ${CHANGED_AT}`,
              [id, resent.id, found.inv.workos_invitation_id],
            );
            if (!updated) throw invitationNotFound();
            return updated.changed_at;
          });
        } catch (error) {
          // Compensate so a concurrent revoke or failed DB update never leaves resent.id live.
          await w.userManagement
            .revokeInvitation(resent.id)
            .catch((reason) => console.error("workos: unavailable:", describeWorkosError(reason)));
          throw error;
        }

        const emailed = await emailInvitation({
          to: resent.email,
          organizationName: found.orgName,
          inviterName: found.actorName,
          token: resent.token,
          expiresAt: resent.expiresAt,
        });

        waitUntil(
          publish({
            id: eventId("invitation.resent", id, changedAt),
            version: 1,
            time: now(),
            org: person.orgId,
            person: person.personId,
            type: "invitation.resent",
            data: { invitation: id },
          }),
        );

        return answer(200, {
          ok: true,
          emailed,
          invitation: {
            id,
            email: resent.email,
            role: found.inv.role === "admin" ? "admin" : "member",
            invitedBy: found.inv.invited_by,
            createdAt: found.inv.created_at.toISOString(),
            expiresAt: resent.expiresAt.toISOString(),
          },
        });
      },
      () => invitationNotFound().response,
    ),

    /** DELETE /eve/v1/hub/team/invitations/:id */
    revokeInvitation: route(
      ["owner", "admin"],
      async (_request, person, { params, waitUntil }) => {
        const id = invitationIdParam(params.id);
        // Retry once if an overlapping resend rotates workos_invitation_id before our CAS commits.
        for (let attempt = 0; attempt < 2; attempt++) {
          const found = await transaction(person, async (query) => {
            const actorRole = await assertActorRole(query, person.personId, ["owner", "admin"]);
            const [inv] = await query<{
              id: string;
              workos_invitation_id: string;
              role: string;
              accepted_at: Date | null;
              revoked_at: Date | null;
            }>(
              `select id, workos_invitation_id, role, accepted_at, revoked_at
                 from org_invitation where id = $1`,
              [id],
            );
            if (!inv || inv.accepted_at || inv.revoked_at) throw invitationNotFound();
            if (inv.role === "admin" && actorRole !== "owner") throw forbidden();
            const [wOrg] = await query<{ workos_org_id: string }>(
              "select workos_org_id from workos_org where org_id = $1",
              [person.orgId],
            );
            return { inv, workosOrgId: wOrg?.workos_org_id ?? null };
          });

          if (!found.workosOrgId || !workos) throw invitationNotFound();
          const w = await workos();
          let existing: Awaited<ReturnType<typeof w.userManagement.getInvitation>>;
          try {
            existing = await viaWorkos(
              w.userManagement.getInvitation(found.inv.workos_invitation_id),
            );
          } catch (error) {
            if (error instanceof WorkosFailed && isWorkosNotFound(error.reason)) {
              throw invitationNotFound();
            }
            throw error;
          }
          if (existing.organizationId !== found.workosOrgId) throw invitationNotFound();
          if (existing.state === "accepted") {
            throw refuse(
              409,
              "invitation_already_accepted",
              "This invitation was already accepted.",
            );
          }
          if (existing.state === "pending") {
            try {
              await viaWorkos(w.userManagement.revokeInvitation(found.inv.workos_invitation_id));
            } catch (error) {
              if (
                error instanceof WorkosFailed &&
                (error.reason as { status?: number } | null)?.status === 400
              ) {
                const refreshed = await viaWorkos(
                  w.userManagement.getInvitation(found.inv.workos_invitation_id),
                );
                if (refreshed.state === "accepted") {
                  throw refuse(
                    409,
                    "invitation_already_accepted",
                    "This invitation was already accepted.",
                  );
                }
                // Concurrently revoked (e.g. by resend); fall through to CAS so we catch rotation.
              } else {
                throw error;
              }
            }
          }

          const outcome = await transaction(person, async (query) => {
            await assertActorRole(
              query,
              person.personId,
              found.inv.role === "admin" ? ["owner"] : ["owner", "admin"],
            );
            const updated = await query(
              `update org_invitation
                  set revoked_at = now(), revoked_by = $2, updated_at = now()
                where id = $1
                  and workos_invitation_id = $3
                  and accepted_at is null
                  and revoked_at is null
               returning id`,
              [id, person.personId, found.inv.workos_invitation_id],
            );
            if (updated.length > 0) return "revoked" as const;
            const [current] = await query<{
              workos_invitation_id: string;
              accepted_at: Date | null;
              revoked_at: Date | null;
            }>(
              `select workos_invitation_id, accepted_at, revoked_at
                 from org_invitation where id = $1`,
              [id],
            );
            if (
              current &&
              !current.accepted_at &&
              !current.revoked_at &&
              current.workos_invitation_id !== found.inv.workos_invitation_id
            ) {
              return "rotated" as const;
            }
            return "gone" as const;
          });

          if (outcome === "revoked") {
            waitUntil(
              publish({
                id: eventId("invitation.revoked", id),
                version: 1,
                time: now(),
                org: person.orgId,
                person: person.personId,
                type: "invitation.revoked",
                data: { invitation: id },
              }),
            );
            return answer(200, { ok: true });
          }
          if (outcome === "gone") throw invitationNotFound();
        }
        throw refuse(409, "invitation_rotated", "This invitation was just resent. Try again.");
      },
      () => invitationNotFound().response,
    ),

    /** GET /eve/v1/hub/org */
    org: route(["owner", "admin"], async (_request, person) => {
      const [row] = await transaction(person, (query) =>
        query<{
          id: string;
          name: string;
          created_at: Date;
          updated_at: Date;
          active_members: number;
          removed_members: number;
          pending_invitations: number;
        }>(
          `select o.id, o.name, o.created_at, o.updated_at,
                  (select count(*)::int from person where removed_at is null) as active_members,
                  (select count(*)::int from person where removed_at is not null) as removed_members,
                  (select count(*)::int from org_invitation
                    where accepted_at is null and revoked_at is null
                      and updated_at > now() - make_interval(days => $2)) as pending_invitations
             from org o
            where o.id = $1`,
          [person.orgId, INVITATION_DAYS],
        ),
      );
      if (!row) throw refuse(404, "org_not_found", "Organization not found.");
      return answer(200, {
        organization: {
          id: row.id,
          name: row.name,
          createdAt: row.created_at.toISOString(),
          updatedAt: row.updated_at.toISOString(),
          activeMembers: row.active_members,
          removedMembers: row.removed_members,
          pendingInvitations: row.pending_invitations,
        },
      });
    }),

    /** PATCH /eve/v1/hub/org */
    updateOrg: route(["owner", "admin"], async (request, person, { waitUntil }) => {
      const name = orgNameIn(await body(request));
      const current = await transaction(person, async (query) => {
        await assertActorRole(query, person.personId, ["owner", "admin"]);
        const [org] = await query<{ id: string; name: string }>(
          "select id, name from org where id = $1",
          [person.orgId],
        );
        const [wOrg] = await query<{ workos_org_id: string }>(
          "select workos_org_id from workos_org where org_id = $1",
          [person.orgId],
        );
        return { name: org?.name ?? "", workosOrgId: wOrg?.workos_org_id ?? null };
      });
      if (current.name === name) {
        return answer(200, { ok: true, organization: { id: person.orgId, name } });
      }
      if (!current.workosOrgId || !workos) {
        throw refuse(503, "auth_unavailable", "Organization is not linked to WorkOS.");
      }

      // Update WorkOS org name FIRST (fail-closed) before updating our database.
      const w = await workos();
      await viaWorkos(
        w.organizations.updateOrganization({ organization: current.workosOrgId, name }),
      );

      const changedAt = await transaction(person, async (query) => {
        await lockOrg(query, person.orgId);
        await assertActorRole(query, person.personId, ["owner", "admin"]);
        const [updated] = await query<{ changed_at: string }>(
          `update org set name = $2, updated_at = now() where id = $1 returning ${CHANGED_AT}`,
          [person.orgId, name],
        );
        return updated?.changed_at ?? "";
      });

      if (changedAt) {
        waitUntil(
          publish({
            id: eventId("org.changed", person.orgId, changedAt),
            version: 1,
            time: now(),
            org: person.orgId,
            person: person.personId,
            type: "org.changed",
            data: { fields: ["name"] },
          }),
        );
      }
      return answer(200, { ok: true, organization: { id: person.orgId, name } });
    }),

    /** POST /eve/v1/hub/org/transfer-ownership */
    transferOwnership: route(["owner"], async (request, person, { waitUntil }) => {
      const input = await body(request);
      if (!strictKeys(input, ["targetPersonId", "demoteSelfTo"])) {
        throw refuse(400, "invalid_target", "Provide targetPersonId and optional demoteSelfTo.");
      }
      const targetPersonId = input.targetPersonId;
      if (typeof targetPersonId !== "string" || !UUID.test(targetPersonId)) {
        throw refuse(400, "invalid_target", "That is not a valid team member id.");
      }
      const demoteSelfTo = input.demoteSelfTo === undefined ? "admin" : input.demoteSelfTo;
      if (demoteSelfTo !== "admin" && demoteSelfTo !== "owner") {
        throw refuse(400, "invalid_role", "demoteSelfTo must be admin or owner.");
      }
      if (targetPersonId === person.personId) {
        throw refuse(
          409,
          "cannot_transfer_to_self",
          "Choose another active member to transfer ownership to.",
        );
      }

      const changedAt = await transaction(person, async (query) => {
        await lockOrg(query, person.orgId);
        await assertActorRole(query, person.personId, ["owner"]);
        // Lock actor and target in deterministic id order to avoid deadlocks.
        const rows = await query<{ id: string; role: string; removed_at: Date | null }>(
          "select id, role, removed_at from person where id in ($1, $2) order by id for update",
          [person.personId, targetPersonId],
        );
        const actor = rows.find((r) => r.id === person.personId);
        const target = rows.find((r) => r.id === targetPersonId);
        if (!actor || actor.removed_at || parseRole(actor.role) !== "owner") throw forbidden();
        if (!target || target.removed_at) throw memberNotFound();

        const [promoted] = await query<{ changed_at: string }>(
          `update person set role = 'owner', updated_at = now() where id = $1 returning ${CHANGED_AT}`,
          [targetPersonId],
        );
        if (demoteSelfTo === "admin") {
          await query("update person set role = 'admin', updated_at = now() where id = $1", [
            person.personId,
          ]);
        }
        return promoted?.changed_at ?? "";
      });

      waitUntil(
        publish({
          id: eventId("ownership.transferred", person.orgId, targetPersonId, changedAt),
          version: 1,
          time: now(),
          org: person.orgId,
          person: person.personId,
          type: "ownership.transferred",
          data: { from: person.personId, to: targetPersonId, self_role: demoteSelfTo },
        }),
      );
      return answer(200, { ok: true, owner: targetPersonId, selfRole: demoteSelfTo });
    }),

    /** GET /eve/v1/hub/org/usage */
    usage: route(["owner", "admin"], async (request, person) => {
      const params = new URL(request.url).searchParams;
      const toRaw = params.get("to");
      const fromRaw = params.get("from");
      const toDate = toRaw ? parseDateBound(toRaw, "to") : new Date();
      if (!toDate) throw refuse(400, "invalid_range", "The end date is not valid.");
      const fromDate = fromRaw
        ? parseDateBound(fromRaw, "from")
        : new Date(toDate.getTime() - DEFAULT_USAGE_RANGE_MS);
      if (!fromDate) throw refuse(400, "invalid_range", "The start date is not valid.");
      if (fromDate.getTime() > toDate.getTime()) {
        throw refuse(400, "invalid_range", "The start date must be before the end date.");
      }
      if (toDate.getTime() - fromDate.getTime() > MAX_USAGE_RANGE_MS) {
        throw refuse(400, "invalid_range", "The date range cannot exceed 90 days.");
      }

      const data = await transaction(person, async (query) => {
        const [totals] = await query<UsageBucketRow>(
          `select count(*)::int as turns,
                  coalesce(sum(input_tokens), 0)::bigint as input_tokens,
                  coalesce(sum(output_tokens), 0)::bigint as output_tokens,
                  coalesce(sum(cached_tokens), 0)::bigint as cached_tokens,
                  coalesce(sum(cache_write_tokens), 0)::bigint as cache_write_tokens
             from usage_ledger
            where occurred_at >= $1 and occurred_at <= $2`,
          [fromDate, toDate],
        );
        const byPerson = await query<UsageBucketRow & { person_id: string; display_name: string }>(
          `select u.person_id,
                  coalesce(p.display_name, '') as display_name,
                  count(*)::int as turns,
                  coalesce(sum(u.input_tokens), 0)::bigint as input_tokens,
                  coalesce(sum(u.output_tokens), 0)::bigint as output_tokens,
                  coalesce(sum(u.cached_tokens), 0)::bigint as cached_tokens,
                  coalesce(sum(u.cache_write_tokens), 0)::bigint as cache_write_tokens
             from usage_ledger u
             left join person p on p.id = u.person_id and p.org_id = u.org_id
            where u.occurred_at >= $1 and u.occurred_at <= $2
            group by u.person_id, p.display_name
            order by (coalesce(sum(u.input_tokens), 0) + coalesce(sum(u.output_tokens), 0)) desc,
                     u.person_id asc`,
          [fromDate, toDate],
        );
        const byModel = await query<UsageBucketRow & { model: string }>(
          `select coalesce(model, '') as model,
                  count(*)::int as turns,
                  coalesce(sum(input_tokens), 0)::bigint as input_tokens,
                  coalesce(sum(output_tokens), 0)::bigint as output_tokens,
                  coalesce(sum(cached_tokens), 0)::bigint as cached_tokens,
                  coalesce(sum(cache_write_tokens), 0)::bigint as cache_write_tokens
             from usage_ledger
            where occurred_at >= $1 and occurred_at <= $2
            group by model
            order by (coalesce(sum(input_tokens), 0) + coalesce(sum(output_tokens), 0)) desc,
                     model asc`,
          [fromDate, toDate],
        );
        const byDay = await query<UsageBucketRow & { day: string }>(
          `select to_char((occurred_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day,
                  count(*)::int as turns,
                  coalesce(sum(input_tokens), 0)::bigint as input_tokens,
                  coalesce(sum(output_tokens), 0)::bigint as output_tokens,
                  coalesce(sum(cached_tokens), 0)::bigint as cached_tokens,
                  coalesce(sum(cache_write_tokens), 0)::bigint as cache_write_tokens
             from usage_ledger
            where occurred_at >= $1 and occurred_at <= $2
            group by (occurred_at at time zone 'UTC')::date
            order by (occurred_at at time zone 'UTC')::date asc`,
          [fromDate, toDate],
        );
        return { totals, byPerson, byModel, byDay };
      });

      return answer(200, {
        from: fromDate.toISOString(),
        to: toDate.toISOString(),
        totals: toUsageMetrics(data.totals),
        byPerson: data.byPerson.map((row) => ({
          personId: row.person_id,
          displayName: row.display_name,
          ...toUsageMetrics(row),
        })),
        byModel: data.byModel.map((row) => ({
          model: row.model,
          ...toUsageMetrics(row),
        })),
        byDay: data.byDay.map((row) => ({
          day: row.day,
          ...toUsageMetrics(row),
        })),
      });
    }),

    /** GET /eve/v1/hub/org/audit */
    audit: route(["owner", "admin"], async (request, person) => {
      const params = new URL(request.url).searchParams;
      const type = params.get("type") || null;
      if (type && !AUDIT_TYPES.has(type)) {
        throw refuse(400, "invalid_query", "That is not a recognized event type.");
      }
      const personId = params.get("personId") || null;
      if (personId && !UUID.test(personId)) {
        throw refuse(400, "invalid_query", "That is not a valid person id.");
      }
      const limitRaw = params.get("limit");
      let limit = 50;
      if (limitRaw !== null && limitRaw !== "") {
        if (!/^\d+$/.test(limitRaw)) {
          throw refuse(400, "invalid_query", "Limit must be an integer between 1 and 100.");
        }
        limit = Number(limitRaw);
        if (limit < 1 || limit > 100) {
          throw refuse(400, "invalid_query", "Limit must be an integer between 1 and 100.");
        }
      }
      const beforeRaw = params.get("before");
      let cursor: { occurredAt: string; eventId: string } | null = null;
      if (beforeRaw) {
        cursor = decodeAuditCursor(beforeRaw);
        if (!cursor) throw refuse(400, "invalid_cursor", "That pagination cursor is not valid.");
      }

      const rows = await transaction(person, (query) =>
        query<{
          event_id: string;
          occurred_at: Date;
          cursor_time: string;
          person_id: string | null;
          agent_id: string | null;
          turn_id: string | null;
          type: string;
          data: Record<string, unknown>;
        }>(
          `select event_id, occurred_at,
                  to_char(occurred_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as cursor_time,
                  person_id, agent_id, turn_id, type, data
             from audit_log
            where ($1::text is null or type = $1)
              and ($2::uuid is null or person_id = $2)
              and ($3::timestamptz is null or (occurred_at, event_id) < ($3::timestamptz, $4::uuid))
            order by occurred_at desc, event_id desc
            limit $5`,
          [type, personId, cursor?.occurredAt ?? null, cursor?.eventId ?? null, limit + 1],
        ),
      );

      const hasMore = rows.length > limit;
      const page = hasMore ? rows.slice(0, limit) : rows;
      const last = page.at(-1);
      const nextCursor =
        hasMore && last ? encodeAuditCursor(last.cursor_time, last.event_id) : null;

      return answer(200, {
        events: page.map((row) => ({
          id: row.event_id,
          occurredAt: row.occurred_at.toISOString(),
          personId: row.person_id,
          agentId: row.agent_id,
          turnId: row.turn_id,
          type: row.type,
          data: row.data,
        })),
        nextCursor,
      });
    }),
  };
}
