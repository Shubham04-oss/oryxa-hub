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
  startLetter,
  waitingLetter,
  weekLetter,
  welcomeLetter,
} from "#lib/letters.ts";
import { offLink } from "#lib/letters-off.ts";
import { isInQuietHours, minutesUntil } from "#lib/scheduler.ts";

export type Mailer = {
  workos: () => Promise<WorkOS>;
  /** The web app's. */
  origin: string;
  /** The hub's, which signs the link that turns an email off. */
  secret: string;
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

/** `due`, or when their quiet hours end, should it be in those. */
async function outOfQuiet(whom: Whom, due: Date): Promise<Date> {
  const [row] = await transaction(whom, (query) =>
    query<{ zone: string | null; quiet_start: string | null; quiet_end: string | null }>(
      `select p.time_zone as zone, pr.quiet_start, pr.quiet_end
         from profile pr join person p on p.id = pr.person_id`,
    ),
  );
  if (!isInQuietHours(due, row?.zone, row?.quiet_start, row?.quiet_end)) return due;
  // ponytail: by the clock, so on the night when it goes forward an hour too late. It goes out all the same.
  const minutes = minutesUntil(row?.quiet_end ?? "", due, row?.zone);
  return new Date(due.getTime() + minutes * MINUTE_MS);
}

const DAY = 24 * 60;
/**
 * What somebody new is written, and from and until how many minutes after they came. One that could not go until then is
 * left out: a welcome is none after two days, and the hand never comes on one day with the note.
 */
const NEWCOMERS = [
  { letter: "welcome", from: 10, to: 2 * DAY },
  { letter: "start", from: 2 * DAY, to: 6 * DAY },
  { letter: "week", from: 7 * DAY, to: Number.POSITIVE_INFINITY },
] as const;
const turnOf = (event: HubEvent, at: Date) => {
  const age = (at.getTime() - Date.parse(event.time)) / MINUTE_MS;
  return NEWCOMERS.findIndex(({ to }) => age < to);
};

/** When an event that was seen to is wanted again, for what comes after it; null when that was all. */
export function nextFor(event: HubEvent, mailer: Mailer): Date | null {
  if (event.type !== "person.created") return null;
  const next = NEWCOMERS[turnOf(event, now(mailer)) + 1];
  return next ? after(event, next.from) : null;
}

/** Until when it waits, or null when it is due. */
export async function heldUntil(event: HubEvent, mailer: Mailer): Promise<Date | null> {
  const at = now(mailer);
  switch (event.type) {
    // For the welcome, by then they have given their name in the first steps; and they are there, whatever the hour.
    case "person.created": {
      const whom = of(event.org, event.person);
      const { letter, from } = NEWCOMERS[turnOf(event, at)];
      const due = new Date(Math.max(after(event, from).getTime(), at.getTime()));
      const until = whom && letter !== "welcome" ? await outOfQuiet(whom, due) : due;
      return until > at ? until : null;
    }
    case "approval.requested":
    case "question.asked": {
      const whom = of(event.org, event.person);
      if (!whom) return null;
      const due = new Date(Math.max(after(event, 60).getTime(), at.getTime()));
      const end = await outOfQuiet(whom, due);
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

/** Once for its event, or for its `name` where that asks for more: taken before it goes, and given back when it did not. */
async function once(event: HubEvent, whom: Whom, to: string, letter: Letter, name = "") {
  const [taken] = await transaction(whom, (query) =>
    query(
      `insert into mail_sent (event_id, letter, org_id, person_id) values ($1, $2, $3, $4)
       on conflict do nothing returning event_id`,
      [event.id, name, whom.orgId, whom.personId],
    ),
  );
  if (!taken) return "repeat";
  try {
    await send(to, letter);
  } catch (error) {
    await transaction(whom, (query) =>
      query("delete from mail_sent where event_id = $1 and letter = $2", [event.id, name]),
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

/** The one of their first week whose turn it is. The hub looks at whether they asked something, never at what. */
async function newcomer(event: HubEvent, mailer: Mailer) {
  const whom = of(event.org, event.person);
  if (!whom) return "nothing";
  const { letter: name } = NEWCOMERS[turnOf(event, now(mailer))];
  const [row] = await transaction(whom, (query) =>
    query<{ sent: boolean; wanted: boolean }>(
      `select exists (select 1 from mail_sent where event_id = $1 and letter = $2) as sent,
              $2 = 'welcome' or tips_mail and ($2 <> 'start' or not exists
                (select 1 from said where not by_agent)) as wanted
         from profile`,
      [event.id, name],
    ),
  );
  // Most of the times that it comes are only to be held for longer: then nobody asks WorkOS anything.
  if (row?.sent) return "repeat";
  const to = row?.wanted ? await addressee(whom) : undefined;
  const email = to?.workos && !to.removed && (await addressOf(mailer, to.workos));
  if (!to || !email) return "nothing";
  const [main] = await agentsOf(whom);
  const { origin, secret } = mailer;
  const facts = { name: to.name, organization: to.organization, agent: calledOf(true, main.name) };
  const all = { ...facts, origin, off: offLink(secret, origin, whom) };
  const letter = { welcome: welcomeLetter, start: startLetter, week: weekLetter }[name](all);
  return once(event, whom, email, letter, name);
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
      return newcomer(event, mailer);
    case "approval.requested":
    case "question.asked":
      return waiting(event, mailer);
    default:
      return "nothing";
  }
}
