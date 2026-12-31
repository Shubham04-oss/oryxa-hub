// The one chat a person always has, with their main agent (docs/design.md, section 4). An eve session does
// not last for ever: the hub begins this chat at an address of its own, and goes on with it in a new session
// once eve takes nothing more in the one it had.
import { randomUUID } from "node:crypto";
import { type RouteHandlerArgs, SessionStrandedError } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import type { Session, SessionSendOptions } from "eve/sessions";
import { callerOf } from "#lib/auth.ts";
import type { Person } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { eventId, publish } from "#lib/events.ts";
import { ASLEEP_MS, hasPaused } from "#lib/mac-link.ts";
import { saysAsleep } from "#lib/mac-model.ts";
import { oneAtATime } from "#lib/one-at-a-time.ts";
import { hubChannel, hubSession } from "#lib/scheduler.ts";

type Main = { id: string; session: string };

/**
 * The session at an address of the hub's own channel: the one there, or one begun now. One from before eve
 * was upgraded takes nothing more, so another takes its place.
 */
export async function sessionAt(
  from: RouteHandlerArgs["from"],
  address: string,
  auth: SessionAuthContext,
): Promise<Session> {
  const there = from(address);
  const { session } = await there.create({ auth }).catch(async (error) => {
    if (!SessionStrandedError.is(error)) throw error;
    await there.end();
    return there.create({ auth });
  });
  return session;
}

const addressOf = (person: Person) => `main:${person.personId}`;
const sessionNow = async (person: Person) =>
  (await sessionAt(await hubChannel(), addressOf(person), callerOf(person))).id;

// One at a time: of two that find it stranded, the second would end the session the first has just begun.
const inTurn = <T>(person: Person, next: () => Promise<T>) => oneAtATime(addressOf(person), next);

const fact = (person: Person) => ({
  version: 1 as const,
  time: new Date().toISOString(),
  org: person.orgId,
  person: person.personId,
});

async function begin(person: Person): Promise<Main> {
  const find = () =>
    transaction(person, (query) =>
      query<Main>("select id, session_id as session from conversation where main"),
    );
  const [had] = await find();
  if (had) return had;
  // eve's first, as a row without a session would be a chat that nobody can write in.
  const session = await sessionNow(person);
  const id = randomUUID();
  await transaction(person, (query) =>
    query(
      `insert into conversation (org_id, person_id, id, session_id, title, main)
       values ($1, $2, $3, $4, 'Main chat', true)`,
      [person.orgId, person.personId, id, session],
    ),
  );
  await publish({
    ...{ id: eventId("conversation.started", person.personId, id), ...fact(person) },
    ...{ type: "conversation.started", data: { conversation: id } },
  });
  return { id, session };
}

/** Their main chat, begun if they have none. */
export const mainChat = (person: Person): Promise<Main> => inTurn(person, () => begin(person));

/**
 * Goes on in a new session when `over` is the main chat's and takes nothing more, and keeps the old one
 * among those before. Changes nothing for one that still works or is not the chat's, so it is safe to repeat.
 */
export const renewMain = (person: Person, over: string): Promise<Main> =>
  inTurn(person, async () => {
    const main = await begin(person);
    if (main.session !== over) return main;
    const session = await sessionNow(person);
    if (session === over) return main;
    await transaction(person, (query) =>
      query(
        `update conversation set session_id = $2, past_sessions = past_sessions || session_id
          where main and session_id = $1`,
        [over, session],
      ),
    );
    await publish({
      ...{ id: eventId("conversation.changed", person.personId, main.id, session) },
      ...{ ...fact(person), session, type: "conversation.changed" },
      data: { conversation: main.id, fields: ["session_id"] },
    });
    return { id: main.id, session };
  });

/** Their main chat in a session that takes messages now, begun if they have none. */
export const mainNow = async (person: Person) =>
  renewMain(person, (await mainChat(person)).session);

/** One of their chats that has begun. The main one is in a session that takes messages. */
async function chatOf(person: Person, chat: string) {
  const [row] = await transaction(person, (query) =>
    query<{ session: string; main: boolean }>(
      `select session_id as session, main from conversation
        where id = $1 and session_id is not null`,
      [chat],
    ),
  );
  // Only a try to begin it tells: of a session that takes nothing more eve still says how it was.
  return row?.main ? { ...row, ...(await renewMain(person, row.session)) } : row;
}

/**
 * Sends to one of their chats: the main one by its address, any other by its session. Throws eve's
 * `SessionStrandedError` for another one from before an upgrade: only the main chat goes on after that.
 */
export async function sendToChat(
  person: Person,
  chat: string,
  text: string,
  options: SessionSendOptions,
) {
  const there = await chatOf(person, chat);
  if (!there) throw new Error("They have no such chat, or it has not begun.");
  const to = there.main ? (await hubChannel())(addressOf(person)) : await hubSession(there.session);
  return to.send(text, options);
}

/** Whether the last it said is that the Mac fell asleep, while the rest of that may still come. */
async function saysPaused(session: Session): Promise<boolean> {
  let paused = false;
  // Its last lines hold the end of the last reply: the main chat is too long to read all of it.
  for await (const event of session.stream({ follow: false, startIndex: -20 }))
    if (event.type === "content.completed" && event.data.kind === "text")
      paused = saysAsleep(event.data.value) && Date.now() - Date.parse(event.meta.at) < ASLEEP_MS;
  return paused;
}

/**
 * Whether something may be said there now: no turn runs or waits, nothing is asked of them, by eve or by
 * their Mac's agent, and no reply is paused.
 */
// ponytail: they may write there between this look and what is then sent, which waits for that turn's end.
export async function isFree(person: Person, chat: string): Promise<boolean> {
  const there = await chatOf(person, chat);
  if (!there) return false;
  const session = await hubSession(there.session);
  // The turn first: what the Mac's agent asks is kept as its turn ends.
  if ((await session.getTurnState()).status !== "idle") return false;
  const asked = await transaction(person, (query) =>
    query("select 1 from inbox_item where session_id = $1 and status = 'open' limit 1", [
      there.session,
    ]),
  );
  if (asked.length || hasPaused(person, there.session)) return false;
  // The hub forgets a paused reply when it restarts, the chat does not.
  return !(await saysPaused(session));
}
