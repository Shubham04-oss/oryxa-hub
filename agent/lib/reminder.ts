// A reminder: words that the person chose, posted by the hub into their main chat, or into a chat of its own
// while that one is busy (agent/schedules/reminder.ts). No model runs for it, and nobody's Mac has to be
// there. A task (agent/schedules/task.ts) has a chat of its own too.
import type { RouteHandlerArgs } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import type { Person } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { type Query, transaction } from "#lib/db.ts";
import { eventId, publish } from "#lib/events.ts";
import { isWaitedFor } from "#lib/job.ts";
import { hasPaused, remindOnMac } from "#lib/mac-link.ts";
import { isFree, mainNow, sessionAt } from "#lib/main-chat.ts";
import {
  hubChannel,
  hubSession,
  isInQuietHours,
  lateSince,
  localDateInTimeZone,
} from "#lib/scheduler.ts";
import { REMINDER } from "#lib/session-view.ts";
import { ENDED_TURN } from "#lib/unseen.ts";

/** The most characters that one has, or a task. */
export const MOST_WORDS = 1_000;

/** What one that comes more than 10 minutes late says after its words. */
export function lateWords(due: Date, now: Date, timeZone?: string | null) {
  const at = lateSince(due, now, timeZone);
  if (!at) return "";
  const day = localDateInTimeZone(due, timeZone);
  const on =
    day === localDateInTimeZone(now, timeZone)
      ? ""
      : ` on ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(day))}`;
  return `\n\nLate: it was due at ${at}${on}.`;
}

/** What it says when it comes. */
export const reminderText = (words: string, due: Date, now: Date, timeZone?: string | null) =>
  `${REMINDER} ${words}${lateWords(due, now, timeZone)}`;

/** One of the times that a reminder or task comes. */
type Tick = {
  kind: "reminder" | "task";
  schedule: string;
  execution: string;
  words: string;
  agent: string | null;
};

/** Where a tick went, for when it is tried again: in the main chat, once it was said there. */
async function placeOf(person: Person, { schedule, execution }: Tick) {
  const [tick] = await transaction(person, (query) =>
    query<{ session: string | null; main: boolean }>(
      `select session_id as session,
              exists (select 1 from conversation c
                       where c.main and o.session_id = any(c.past_sessions || c.session_id)) as main
         from schedule_occurrence o where schedule_id = $1 and execution_id = $2`,
      [schedule, execution],
    ),
  );
  return tick?.session ? { session: tick.session, main: tick.main } : undefined;
}
const keepPlace = (query: Query, { schedule, execution }: Tick, session: string) =>
  query(
    "update schedule_occurrence set session_id = $3 where schedule_id = $1 and execution_id = $2",
    [schedule, execution, session],
  );

/**
 * Says a reminder, once however often its tick comes: in the main chat, begun if they have none, or in a chat
 * of its own while something else has to be answered there first, so that it is never late.
 */
export async function sayReminder(
  person: Person,
  auth: SessionAuthContext,
  one: Omit<Tick, "kind">,
  text: string,
): Promise<void> {
  const tick = { ...one, kind: "reminder" as const };
  const options = { auth, idempotencyKey: `reminder:${tick.execution}` };
  const before = await placeOf(person, tick);
  if (before?.main) return;
  const main = await mainNow(person);
  if (before || !(await isFree(person, main.id))) {
    const { session } = await scheduleChat(await hubChannel(), person, auth, tick);
    await session.reply(text, options);
    return;
  }
  await (await hubSession(main.session)).reply(text, options);
  // Only now: a next try looks again whether the main chat is free, unless it was said there.
  // ponytail: a hub that stops right here says it twice, when eve is upgraded or they write there before the
  // next try. Once for sure needs a column that says it was tried there.
  await transaction(person, async (query) => {
    await keepPlace(query, tick, main.session);
    await query("update conversation set last_active_at = now() where id = $1", [main.id]);
  });
}

/**
 * The chat of one reminder or task, as this person: the same each time it comes. It is listed as the first
 * comes, among those of the agent it was set with, and goes by the words that it has now.
 */
export async function scheduleChat(
  from: RouteHandlerArgs["from"],
  person: Person,
  auth: SessionAuthContext,
  one: Tick,
) {
  const chatAt = async (address: string) => ({
    there: from(address),
    session: await sessionAt(from, address, auth),
  });
  const address = `${one.kind}:${one.schedule}`;
  let chat = await chatAt(address);
  const before = await placeOf(person, one);
  // A tick that is tried again goes where it went, or a task that is at work there would run twice. Else not
  // to a chat that is busy: it would wait there for the end of the turn, for good when that asked them
  // something they never answer. Nor a task to one with a paused answer to them, whose rest it would stop,
  // nor where its last run is not over or not told: this one would take its place.
  // ponytail: it still waits when they write there between this look and its coming.
  const isElsewhere = before
    ? before.session !== chat.session.id
    : (await chat.session.getTurnState()).status !== "idle" ||
      (one.kind === "task" &&
        (hasPaused(person, chat.session.id) || (await isWaitedFor(person, chat.session.id))));
  if (isElsewhere) chat = await chatAt(`${address}:${one.execution}`);
  const { session } = chat;
  await transaction(person, (query) => keepPlace(query, one, session.id));
  // By the session: one chat is one session for life.
  const id = eventId(`${one.kind}.conversation`, person.personId, session.id);
  const [row] = await transaction(person, (query) =>
    query<{ started: boolean }>(
      `insert into conversation (org_id, person_id, id, session_id, title, agent_id)
       values ($1, $2, $3, $4, $5, (select id from agent
                                     where id = $6 and kind <> 'main' and removed_at is null))
       on conflict (person_id, id) do update set title = excluded.title, last_active_at = now()
       returning xmax = 0 as started`,
      [person.orgId, person.personId, id, session.id, cleanText(one.words, 80), one.agent],
    ),
  );
  if (row?.started)
    await publish({
      id: eventId("conversation.started", person.personId, id),
      version: 1,
      time: new Date().toISOString(),
      org: person.orgId,
      person: person.personId,
      type: "conversation.started",
      data: { conversation: id },
    });
  return { ...chat, id };
}

/**
 * Tells their Mac app of those they have not looked at: as one comes, and as the app comes on the line, since
 * it may have come while the Mac slept. Never in their quiet hours, nor later of one that came in them.
 */
export async function tellReminder(person: Pick<Person, "orgId" | "personId">): Promise<void> {
  const rows = await transaction(person, (query) =>
    query<{ id: string; at: Date; zone: string | null; from: string | null; to: string | null }>(
      `select c.id || ' ' || ${ENDED_TURN} as id, c.ended_at as at, p.time_zone as zone,
              to_char(pr.quiet_start, 'HH24:MI') as "from", to_char(pr.quiet_end, 'HH24:MI') as "to"
         from conversation c join person p on p.id = c.person_id
         left join profile pr on pr.person_id = p.id
        where c.ended_reminder and c.ended_at > coalesce(c.seen_at, '-infinity')
        order by c.ended_at desc limit 100`,
    ),
  );
  const loud = rows.filter(({ at, zone, from, to }) =>
    [new Date(), at].every((time) => !isInQuietHours(time, zone, from, to)),
  );
  if (loud.length)
    remindOnMac(
      person,
      loud.map(({ id }) => id),
    );
}
