// A reminder: words that the person chose, posted into a chat of its own by the hub
// (agent/schedules/reminder.ts). No model runs for it, and nobody's Mac has to be there.
import { type RouteHandlerArgs, SessionStrandedError } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import type { Person } from "#lib/auth-person.ts";
import { cleanText } from "#lib/brief.ts";
import { transaction } from "#lib/db.ts";
import { eventId, publish } from "#lib/events.ts";
import { lateSince, localDateInTimeZone } from "#lib/scheduler.ts";
import { REMINDER } from "#lib/session-view.ts";

/** The most characters one has. */
export const MOST_WORDS = 500;

/** What its chat says when it comes. */
export function reminderText(words: string, due: Date, now: Date, timeZone?: string | null) {
  const at = lateSince(due, now, timeZone);
  if (!at) return `${REMINDER} ${words}`;
  const day = localDateInTimeZone(due, timeZone);
  const on =
    day === localDateInTimeZone(now, timeZone)
      ? ""
      : ` on ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(day))}`;
  return `${REMINDER} ${words}\n\nLate: it was due at ${at}${on}.`;
}

/**
 * Posts one into its chat as this person, and gives the eve session of that. The chat is listed as the first
 * comes, among those of the agent it was set with, and goes by the words that the reminder has now.
 */
export async function postReminder(
  from: RouteHandlerArgs["from"],
  person: Person,
  auth: SessionAuthContext,
  one: { schedule: string; execution: string; words: string; text: string; agent: string | null },
): Promise<string> {
  const chatAt = async (address: string) => {
    const there = from(address);
    const { session } = await there.create({ auth }).catch(async (error) => {
      // Its chat is from before eve was upgraded, and takes nothing more: it goes on in a new one.
      if (!SessionStrandedError.is(error)) throw error;
      await there.end();
      return there.create({ auth });
    });
    return session;
  };
  const address = `reminder:${one.schedule}`;
  let session = await chatAt(address);
  // It would wait there for the end of the turn: for good, when that asked them something they never answer.
  if ((await session.getTurnState()).status !== "idle")
    session = await chatAt(`${address}:${one.execution}`);
  // By the session: one chat is one session for life.
  const chat = eventId("reminder.conversation", person.personId, session.id);
  const [row] = await transaction(person, (query) =>
    query<{ started: boolean }>(
      `insert into conversation (org_id, person_id, id, session_id, title, agent_id)
       values ($1, $2, $3, $4, $5, (select id from agent
                                     where id = $6 and kind <> 'main' and removed_at is null))
       on conflict (person_id, id) do update set title = excluded.title, last_active_at = now()
       returning xmax = 0 as started`,
      [person.orgId, person.personId, chat, session.id, cleanText(one.words, 80), one.agent],
    ),
  );
  if (row?.started)
    await publish({
      id: eventId("conversation.started", person.personId, chat),
      version: 1,
      time: new Date().toISOString(),
      org: person.orgId,
      person: person.personId,
      type: "conversation.started",
      data: { conversation: chat },
    });
  // A tick that comes twice says it once.
  await session.reply(one.text, { auth, idempotencyKey: `reminder:${one.execution}` });
  return session.id;
}
