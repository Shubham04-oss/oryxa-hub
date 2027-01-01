import { ForbiddenError } from "eve/channels/auth";
import type { SessionAuthContext } from "eve/context";
import { type Query, transaction } from "#lib/db.ts";
import { createdEvents, publishInOrder } from "#lib/events.ts";

export const ROLES = ["owner", "admin", "member"] as const;
export type Role = (typeof ROLES)[number];

/** Fail-closed role parser: any unrecognized value degrades to the least-privileged role. */
export function parseRole(value: unknown): Role {
  return value === "owner" || value === "admin" || value === "member" ? value : "member";
}

/** Who a verified caller is in the hub: every field comes from our own database. */
export type Person = { orgId: string; personId: string; role: Role };

/**
 * The person a turn's verified caller is, from the attributes `workosAuth` set on it; null for any
 * other caller (the local stand-in under `eve dev`, a schedule, a service). Never from the model.
 */
export function personOf(auth: SessionAuthContext | null | undefined): Person | null {
  const { org_id, person_id, role } = auth?.attributes ?? {};
  if (auth?.principalType !== "user" || typeof org_id !== "string") return null;
  // workosAuth makes the principal the person; anything else did not come from it.
  if (typeof person_id !== "string" || auth.principalId !== person_id) return null;
  return { orgId: org_id, personId: person_id, role: parseRole(role) };
}

/**
 * Whether a verified person is still in the team. A turn keeps the caller its message came with, so
 * what it does later asks again.
 */
export async function inTeam(person: Person): Promise<boolean> {
  const rows = await transaction(person, (query) =>
    query("select 1 from person where id = $1 and removed_at is null", [person.personId]),
  );
  return rows.length > 0;
}

/** Another request created the same organization or person first; this one rolls back and retries. */
class LostRace extends Error {}

export type PersonForOptions = {
  /** When joining via a WorkOS invitation, assigns its role and marks org_invitation accepted. */
  workosInvitationId?: string;
  /**
   * When creating a brand-new person in an existing org without an explicit workosInvitationId,
   * resolves accepted WorkOS invitation ids for this user in this org so invites accepted outside
   * the hub (or after a rotated refresh token) still apply their role.
   */
  findAcceptedInvitationIds?: () => Promise<string[]>;
  /** Called after commit when an invitation acceptance was recorded. */
  onInvitationAccepted?: (accepted: {
    invitationId?: string;
    workosInvitationId: string;
    role: "admin" | "member";
    person: Person;
  }) => void;
};

/**
 * What a verified WorkOS user is in each of these WorkOS organizations, for somebody who chooses one of
 * their own. Without those where they are nobody of ours yet, or were removed.
 */
export async function rolesIn(
  userId: string,
  workosOrgIds: readonly string[],
): Promise<Record<string, Role>> {
  const orgs = await transaction({ orgId: null, personId: null }, (query) =>
    query<{ id: string; org: string }>(
      "select workos_org_id as id, org_id as org from workos_org where workos_org_id = any($1::text[])",
      [workosOrgIds],
    ),
  );
  const found = await Promise.all(
    orgs.map(async ({ id, org }) => {
      const [person] = await transaction({ orgId: org, personId: null }, (query) =>
        query<{ role: string }>(
          `select p.role from identity i join person p on p.id = i.person_id
           where i.provider = 'workos' and i.issuer = $1 and i.subject = $2 and p.removed_at is null`,
          [`workos:${id}`, userId],
        ),
      );
      return person ? [[id, parseRole(person.role)] as const] : [];
    }),
  );
  return Object.fromEntries(found.flat());
}

async function markInvitationAccepted(
  query: Query,
  workosInvitationId: string,
  personId: string,
): Promise<{ id: string; role: "admin" | "member" } | null> {
  const [row] = await query<{ id: string; role: string }>(
    `update org_invitation
        set accepted_at = now(), accepted_person_id = $2, updated_at = now()
      where workos_invitation_id = $1 and accepted_at is null and revoked_at is null
     returning id, role`,
    [workosInvitationId, personId],
  );
  if (!row) return null;
  return { id: row.id, role: row.role === "admin" ? "admin" : "member" };
}

/**
 * The person a verified WorkOS user is, inside a WorkOS organization. The first sign-in creates
 * their person, identity, profile and main agent, and our organization too if it is new, named
 * `orgName`; the person who creates an organization becomes its owner. Two first sign-ins at once
 * create one of each: the unique keys on workos_org and identity refuse the slower one, which
 * retries and finds the faster one's rows.
 */
export async function personFor(
  workosOrgId: string,
  userId: string,
  orgName = "",
  options?: PersonForOptions,
): Promise<Person> {
  const issuer = `workos:${workosOrgId}`;
  for (let attempt = 1; ; attempt++) {
    // Ids for rows this request may create: the scope has to name them before they exist.
    const [ids] = await transaction({ orgId: null, personId: null }, (query) =>
      query<{ org: string | null; new_org: string; new_person: string }>(
        `select (select org_id from workos_org where workos_org_id = $1) as org,
                uuidv7() as new_org, uuidv7() as new_person`,
        [workosOrgId],
      ),
    );
    if (ids.org) {
      const [known] = await transaction({ orgId: ids.org, personId: null }, (query) =>
        query<{ id: string; role: string; removed_at: Date | null }>(
          `select p.id, p.role, p.removed_at from identity i join person p on p.id = i.person_id
           where i.provider = 'workos' and i.issuer = $1 and i.subject = $2`,
          [issuer, userId],
        ),
      );
      if (known?.removed_at) {
        throw new ForbiddenError({ code: "person_removed", message: "This person was removed." });
      }
      if (known) {
        const existing: Person = {
          orgId: ids.org,
          personId: known.id,
          role: parseRole(known.role),
        };
        if (options?.workosInvitationId) {
          const accepted = await transaction(existing, (query) =>
            markInvitationAccepted(query, options.workosInvitationId as string, existing.personId),
          );
          if (accepted) {
            options.onInvitationAccepted?.({
              invitationId: accepted.id,
              workosInvitationId: options.workosInvitationId,
              role: accepted.role,
              person: existing,
            });
          }
        }
        return existing;
      }
    }

    let candidateInvitationIds = options?.workosInvitationId ? [options.workosInvitationId] : [];
    // Only query WorkOS for externally accepted invitations when creating a brand-new person in an
    // existing org that actually has at least one open hub invitation row.
    if (ids.org && candidateInvitationIds.length === 0 && options?.findAcceptedInvitationIds) {
      const openInvites = await transaction({ orgId: ids.org, personId: null }, (query) =>
        query<{ id: string }>(
          `select id from org_invitation
            where accepted_at is null and revoked_at is null
            limit 1`,
        ),
      );
      if (openInvites.length > 0) {
        candidateInvitationIds = await options.findAcceptedInvitationIds();
      }
    }

    const scope = { orgId: ids.org ?? ids.new_org, personId: ids.new_person };
    try {
      const created = await transaction(scope, async (query) => {
        if (!ids.org) {
          // The name comes from sign-up or from WorkOS; a request that only carries a token has none.
          await query("insert into org (id, name) values ($1, $2)", [scope.orgId, orgName]);
          const won = await query(
            `insert into workos_org (org_id, workos_org_id) values ($1, $2)
             on conflict (workos_org_id) do nothing returning org_id`,
            [scope.orgId, workosOrgId],
          );
          if (won.length === 0) throw new LostRace();
        }
        let role: Role = ids.org ? "member" : "owner";
        let pendingInvitationId: string | undefined;
        let matchedWorkosInvitationId: string | undefined;
        if (ids.org && candidateInvitationIds.length > 0) {
          const [inv] = await query<{ id: string; workos_invitation_id: string; role: string }>(
            `select id, workos_invitation_id, role from org_invitation
              where workos_invitation_id = any($1::text[])
                and accepted_at is null
                and revoked_at is null
              order by array_position($1::text[], workos_invitation_id) asc
              limit 1
              for update`,
            [candidateInvitationIds],
          );
          if (inv) {
            role = inv.role === "admin" ? "admin" : "member";
            pendingInvitationId = inv.id;
            matchedWorkosInvitationId = inv.workos_invitation_id;
          }
        }
        await query("insert into person (id, org_id, role) values ($1, $2, $3)", [
          scope.personId,
          scope.orgId,
          role,
        ]);
        const won = await query(
          `insert into identity (org_id, person_id, provider, issuer, subject)
           values ($1, $2, 'workos', $3, $4)
           on conflict (provider, issuer, subject) do nothing returning id`,
          [scope.orgId, scope.personId, issuer, userId],
        );
        if (won.length === 0) throw new LostRace();
        if (pendingInvitationId && matchedWorkosInvitationId) {
          await markInvitationAccepted(query, matchedWorkosInvitationId, scope.personId);
        }
        await query("insert into profile (person_id, org_id) values ($1, $2)", [
          scope.personId,
          scope.orgId,
        ]);
        const [agent] = await query<{ id: string }>(
          "insert into agent (org_id, person_id, kind, name) values ($1, $2, 'main', 'Main') returning id",
          [scope.orgId, scope.personId],
        );
        return {
          agentId: agent.id,
          role,
          acceptedInvitationId: pendingInvitationId,
          acceptedWorkosInvitationId: matchedWorkosInvitationId,
        };
      });
      const person: Person = { ...scope, role: created.role };
      // Only after the commit, so a rolled-back or lost race publishes nothing. Not awaited: a slow
      // or failed publish must not delay or fail sign-in, and `publish` never throws.
      // ponytail: a crash between the commit and this publish loses these events, so the rows exist
      // and no audit row says so; an outbox in the same transaction closes it (docs/schema.md, 5).
      void publishInOrder(
        createdEvents({
          ...person,
          agentId: created.agentId,
          newOrg: !ids.org,
          via: "workos",
          now: new Date(),
        }),
      );
      const acceptedWorkosId = created.acceptedWorkosInvitationId ?? options?.workosInvitationId;
      if (acceptedWorkosId) {
        options?.onInvitationAccepted?.({
          invitationId: created.acceptedInvitationId,
          workosInvitationId: acceptedWorkosId,
          role: person.role === "admin" ? "admin" : "member",
          person,
        });
      }
      return person;
    } catch (error) {
      // One retry finds the winner's rows; a third loss means something else is wrong.
      if (!(error instanceof LostRace) || attempt === 3) throw error;
    }
  }
}
