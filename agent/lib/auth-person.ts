import { ForbiddenError } from "eve/channels/auth";
import type { SessionAuthContext } from "eve/context";
import { transaction } from "#lib/db.ts";
import { createdEvents, publishInOrder } from "#lib/events.ts";

/** Who a verified caller is in the hub: every field comes from our own database. */
export type Person = { orgId: string; personId: string; role: string };

/**
 * The person a turn's verified caller is, from the attributes `workosAuth` set on it; null for any
 * other caller (the local stand-in under `eve dev`, a schedule, a service). Never from the model.
 */
export function personOf(auth: SessionAuthContext | null | undefined): Person | null {
  const { org_id, person_id, role } = auth?.attributes ?? {};
  if (auth?.principalType !== "user" || typeof org_id !== "string") return null;
  // workosAuth makes the principal the person; anything else did not come from it.
  if (typeof person_id !== "string" || auth.principalId !== person_id) return null;
  return { orgId: org_id, personId: person_id, role: typeof role === "string" ? role : "member" };
}

/** Another request created the same organization or person first; this one rolls back and retries. */
class LostRace extends Error {}

/**
 * The person a verified WorkOS user is, inside a WorkOS organization. The first sign-in creates
 * their person, identity, profile and main agent, and our organization too if it is new, named
 * `orgName`; the person who creates an organization becomes its owner. Two first sign-ins at once create one of
 * each: the unique keys on workos_org and identity refuse the slower one, which retries and finds
 * the faster one's rows.
 */
export async function personFor(
  workosOrgId: string,
  userId: string,
  orgName = "",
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
      if (known) return { orgId: ids.org, personId: known.id, role: known.role };
    }

    const person: Person = {
      orgId: ids.org ?? ids.new_org,
      personId: ids.new_person,
      role: ids.org ? "member" : "owner",
    };
    try {
      const agentId = await transaction(person, async (query) => {
        if (!ids.org) {
          // The name comes from sign-up or from WorkOS; a request that only carries a token has none.
          await query("insert into org (id, name) values ($1, $2)", [person.orgId, orgName]);
          const won = await query(
            `insert into workos_org (org_id, workos_org_id) values ($1, $2)
             on conflict (workos_org_id) do nothing returning org_id`,
            [person.orgId, workosOrgId],
          );
          if (won.length === 0) throw new LostRace();
        }
        await query("insert into person (id, org_id, role) values ($1, $2, $3)", [
          person.personId,
          person.orgId,
          person.role,
        ]);
        const won = await query(
          `insert into identity (org_id, person_id, provider, issuer, subject)
           values ($1, $2, 'workos', $3, $4)
           on conflict (provider, issuer, subject) do nothing returning id`,
          [person.orgId, person.personId, issuer, userId],
        );
        if (won.length === 0) throw new LostRace();
        await query("insert into profile (person_id, org_id) values ($1, $2)", [
          person.personId,
          person.orgId,
        ]);
        const [agent] = await query<{ id: string }>(
          "insert into agent (org_id, person_id, kind, name) values ($1, $2, 'main', 'Main') returning id",
          [person.orgId, person.personId],
        );
        return agent.id;
      });
      // Only after the commit, so a rolled-back or lost race publishes nothing. Not awaited: a slow
      // or failed publish must not delay or fail sign-in, and `publish` never throws.
      // ponytail: a crash between the commit and this publish loses these events, so the rows exist
      // and no audit row says so; an outbox in the same transaction closes it (docs/schema.md, 5).
      void publishInOrder(
        createdEvents({ ...person, agentId, newOrg: !ids.org, via: "workos", now: new Date() }),
      );
      return person;
    } catch (error) {
      // One retry finds the winner's rows; a third loss means something else is wrong.
      if (!(error instanceof LostRace) || attempt === 3) throw error;
    }
  }
}
