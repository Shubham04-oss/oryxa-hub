// Which of the hub's events become an email, to whom and when (docs/auth.md, 3.2). What each says is in letters.ts.
import type { WorkOS } from "@workos-inc/node";
import { calledOf } from "#lib/about.ts";
import { looksOf } from "#lib/agents.ts";
import { transaction } from "#lib/db.ts";
import { send } from "#lib/email.ts";
import type { Look } from "#lib/email-html.ts";
import type { HubEvent } from "#lib/events.ts";
import {
  type Letter,
  type Place,
  placeLetter,
  waitingLetter,
  welcomeLetter,
} from "#lib/letters.ts";
import { isInQuietHours, minutesUntil } from "#lib/scheduler.ts";

export type Mailer = {
  workos: () => Promise<WorkOS>;
  /** The web app's. */
  origin: string;
  now?: () => Date;
};

const MINUTE_MS = 60_000;
const now = (mailer: Mailer) => mailer.now?.() ?? new Date();
const after = (event: HubEvent, minutes: number) =>
  new Date(Date.parse(event.time) + minutes * MINUTE_MS);

/** Whom an event of theirs is about; null for the local stand-in, which is nobody. */
const of = (orgId?: string, personId?: string) =>
  orgId && personId ? ({ orgId, personId } as const) : null;
type Whom = NonNullable<ReturnType<typeof of>>;

/** Until when it waits, or null when it is due. */
export async function heldUntil(event: HubEvent, mailer: Mailer): Promise<Date | null> {
  const at = now(mailer);
  switch (event.type) {
    // By then they have given their name in the first steps.
    case "person.created": {
      const due = after(event, 10);
      return due > at ? due : null;
    }
    case "approval.requested":
    case "question.asked": {
      const whom = of(event.org, event.person);
      if (!whom) return null;
      const [row] = await transaction(whom, (query) =>
        query<{ zone: string | null; quiet_start: string | null; quiet_end: string | null }>(
          `select p.time_zone as zone, pr.quiet_start, pr.quiet_end
             from profile pr join person p on p.id = pr.person_id`,
        ),
      );
      const due = new Date(Math.max(after(event, 60).getTime(), at.getTime()));
      const quiet = isInQuietHours(due, row?.zone, row?.quiet_start, row?.quiet_end);
      // ponytail: by the clock, so on the night when it goes forward an hour too late. It goes out all the same.
      const end = quiet
        ? new Date(due.getTime() + minutesUntil(row?.quiet_end ?? "", due, row?.zone) * MINUTE_MS)
        : due;
      return end > at ? end : null;
    }
    default:
      return null;
  }
}

type Addressee = {
  name: string;
  zone: string | null;
  removed: boolean;
  organization: string;
  /** Their id at WorkOS, which has their address: the hub keeps none. */
  workos: string | null;
  /** What the team calls whoever did it. */
  by: string;
};

const addressee = async (whom: Whom, by: string | null = null) => {
  const [row] = await transaction(whom, (query) =>
    query<Addressee>(
      `select p.display_name as name, p.time_zone as zone, p.removed_at is not null as removed,
              (select name from org) as organization,
              (select subject from identity
                where person_id = p.id and provider = 'workos' limit 1) as workos,
              coalesce((select display_name from person where id = $2), '') as by
         from person p where p.id = $1`,
      [whom.personId, by],
    ),
  );
  return row;
};

const addressOf = async ({ workos }: Mailer, user: string) =>
  (await workos()).userManagement.getUser(user).then(
    ({ email }) => email,
    (reason: unknown) => {
      if ((reason as { status?: number } | null)?.status === 404) return null;
      throw reason;
    },
  );

/** Once for its event: taken before the email goes, and given back when it did not. */
async function once(event: HubEvent, whom: Whom, to: string, letter: Letter) {
  const [taken] = await transaction(whom, (query) =>
    query(
      `insert into mail_sent (event_id, org_id, person_id) values ($1, $2, $3)
       on conflict do nothing returning event_id`,
      [event.id, whom.orgId, whom.personId],
    ),
  );
  if (!taken) return "repeat";
  try {
    await send(to, letter);
  } catch (error) {
    await transaction(whom, (query) =>
      query("delete from mail_sent where event_id = $1", [event.id]),
    );
    throw error;
  }
  return "sent";
}

/** To whom something happened in the team. What they did themselves is no news to them. */
async function place(event: HubEvent, target: string, what: Place, mailer: Mailer) {
  const whom = of(event.org, target);
  if (!whom || target === event.person) return "nothing";
  const to = await addressee(whom, event.person);
  // One removed since hears of that alone.
  const isNews = to && (!to.removed || what === "removed");
  const email = isNews && to.workos && (await addressOf(mailer, to.workos));
  if (!to || !email) return "nothing";
  const { name, organization, by, zone } = to;
  const facts = { name, organization, by, zone, place: what, origin: mailer.origin };
  const letter = placeLetter({ ...facts, at: new Date(event.time), now: now(mailer) });
  return once(event, whom, email, letter);
}

/** The person's agents as the web app lists them, oldest first. */
const agentsOf = (whom: Whom) =>
  transaction(whom, (query) =>
    query<{ id: string; kind: string; name: string; look: number | null }>(
      `select id, kind, name, look from agent where removed_at is null
        order by kind = 'main' desc, created_at, id`,
    ),
  );

async function welcome(event: HubEvent, mailer: Mailer) {
  const whom = of(event.org, event.person);
  const to = whom && (await addressee(whom));
  const email = to?.workos && !to.removed && (await addressOf(mailer, to.workos));
  if (!whom || !to || !email) return "nothing";
  const [main] = await agentsOf(whom);
  const { name, organization } = to;
  const facts = { name, organization, origin: mailer.origin };
  return once(event, whom, email, welcomeLetter({ ...facts, agent: calledOf(true, main.name) }));
}

// Not what is older than two days, which no event of its own is still held for: it was there before the hub sent its own
// email, or its chat can take no answer any more.
const WAITS = `status = 'open' and mailed_at is null and opened_at > $1::timestamptz - interval '2 days'`;
// 59 minutes: the question's row is written a moment after its event's time.
const OVERDUE = `exists (select 1 from inbox_item
  where ${WAITS} and opened_at <= $1::timestamptz - interval '59 minutes')`;

/** All that waits for them, in one email: a younger question is told of along with the one that is due. */
async function waiting(event: HubEvent, mailer: Mailer) {
  const whom = of(event.org, event.person);
  if (!whom) return "nothing";
  const at = now(mailer);
  // Most are answered within the hour: then nobody asks WorkOS anything.
  const [due] = await transaction(whom, (query) =>
    query<{ due: boolean }>(`select waiting_mail and ${OVERDUE} as due from profile`, [at]),
  );
  const to = due?.due ? await addressee(whom) : undefined;
  const email = to?.workos && !to.removed && (await addressOf(mailer, to.workos));
  if (!to || !email) return "nothing";
  const agents = await agentsOf(whom);
  const looks = looksOf(agents);
  const taken = await transaction(whom, (query) =>
    query<{ id: string; opened_at: Date; agent: string | null }>(
      `update inbox_item i set mailed_at = $1 where ${WAITS} and ${OVERDUE}
       returning id, opened_at,
         (select agent_id from conversation where session_id = i.session_id limit 1) as agent`,
      [at],
    ),
  );
  if (!taken.length) return "nothing";
  taken.sort((a, b) => a.opened_at.getTime() - b.opened_at.getTime());
  // One removed since, or in none of our chats, is the main one's, which is first.
  const asking = new Set(
    taken.map(({ agent }) =>
      Math.max(
        0,
        agents.findIndex(({ id }) => id === agent),
      ),
    ),
  );
  const letter = waitingLetter({
    ...{ name: to.name, zone: to.zone, origin: mailer.origin, now: at },
    agents: [...asking].map((n) => {
      const main = agents[n].kind === "main";
      return { name: calledOf(main, agents[n].name), look: looks[n] as Look, main };
    }),
    askedAt: taken[0].opened_at,
  });
  try {
    await send(email, letter);
  } catch (error) {
    await transaction(whom, (query) =>
      query("update inbox_item set mailed_at = null where id = any($1)", [
        taken.map(({ id }) => id),
      ]),
    );
    throw error;
  }
  return "sent";
}

/** "nothing" where there is nobody to tell, nothing to tell, or they do not want it. Throws to be tried again. */
export async function mailFor(
  event: HubEvent,
  mailer: Mailer,
): Promise<"sent" | "repeat" | "nothing"> {
  switch (event.type) {
    case "member.role_changed":
      return place(event, event.data.target, event.data.to, mailer);
    case "member.removed":
      return place(event, event.data.target, "removed", mailer);
    case "ownership.transferred":
      return place(event, event.data.to, "handed-over", mailer);
    case "person.created":
      return welcome(event, mailer);
    case "approval.requested":
    case "question.asked":
      return waiting(event, mailer);
    default:
      return "nothing";
  }
}
