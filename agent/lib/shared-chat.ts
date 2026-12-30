import { activeTurn, data, deliveries, reply, type SessionView, turns } from "eve/events";
import type { Session } from "eve/sessions";
import type { Person } from "#lib/auth-person.ts";
import { refuse } from "#lib/auth-routes.ts";
import { type Query, transaction } from "#lib/db.ts";
import { eventId } from "#lib/events.ts";
import { kept } from "#lib/inbox.ts";
import { saysAsleep } from "#lib/mac-model.ts";
import { TAKEN_BACK, viewOf } from "#lib/session-view.ts";

// A chat that people of one organization share (docs/schema.md, `shared_chat`). Who may see it is the
// database's to decide: every query here runs as the person who asks, and finds nothing of a chat that
// they are not in.

/** How many messages one reading of a chat gives. */
const PAGE = 200;
/** How many chats the list has. ponytail: older ones are not listed; page it as conversations are. */
const LISTED = 100;

export const notFound = () => refuse(404, "shared_chat_not_found", "You are in no such chat.");
const notTheirs = () =>
  refuse(403, "not_your_chat", "Only the person who began this chat can do that.");
const memberNotFound = () => refuse(404, "member_not_found", "No such team member.");

/**
 * What a private chat says, a turn at a time: what the person asked, and the answer once it is whole.
 * Not what the agent said on its way there, which may tell what it read; that, like its steps and any
 * file, stays private. So nothing of an answer that paused with the Mac: its rest comes in one piece,
 * with what was said between the steps.
 */
export function saidIn(view: SessionView): { turnId: string; asked: string; answer: string }[] {
  // Gathered once: asked for one turn, each of eve's selectors goes through the whole chat.
  const brought = new Map<string, string[]>();
  for (const { turnId, reply, parts = [] } of deliveries(view)) {
    // Nobody said anything in the rest of a paused reply, nor in an answer that came too late.
    if (!turnId || reply || parts.length === 0) continue;
    const words = parts.flatMap((part) => (part.kind === "text" ? part.text : []));
    brought.set(turnId, [...(brought.get(turnId) ?? []), ...words]);
  }
  for (const { turnId } of data(view, { kind: TAKEN_BACK })) brought.delete(turnId ?? "");
  return turns(view).flatMap(({ turnId, outcome }) => {
    const asked = brought.get(turnId);
    if (!asked) return [];
    // ponytail: a reply that broke off on the Mac still ends as a whole one, on words of the hub's.
    // It needs a mark of its own before an agent can answer here (ORY-430).
    const last = outcome === "completed" ? String(reply(view, turnId).at(-1)?.value ?? "") : "";
    return {
      turnId,
      asked: kept(asked.join("\n\n")).trim(),
      answer: saysAsleep(last) ? "" : kept(last).trim(),
    };
  });
}

/** An answer goes to the chat once. Hashed, as the other members may read a message's key. */
const answerKey = (conversation: string, turnId: string) => eventId("answer", conversation, turnId);

/** The chat, held until the transaction ends, so that one change of it follows another. */
async function held(query: Query, chat: string): Promise<{ startedBy: string; last: number }> {
  const [row] = await query<{ started_by: string; last_n: number }>(
    "select started_by, last_n from shared_chat where id = $1 for update",
    [chat],
  );
  if (!row) throw notFound();
  return { startedBy: row.started_by, last: row.last_n };
}

type Words = { key: string; text: string; byAgent: boolean };
/** Adds what this person or their agent said, after the `last` of a chat that is held. */
async function add(query: Query, person: Person, chat: string, last: number, words: Words[]) {
  if (words.length === 0) return;
  await query(
    `insert into shared_chat_message (org_id, chat_id, n, key, person_id, by_agent, text)
     select $1, $2, $3 + said.place, said.key, $4, said.by_agent, said.text
       from unnest($5::text[], $6::boolean[], $7::text[]) with ordinality
         as said (key, by_agent, text, place)`,
    [
      ...[person.orgId, chat, last, person.personId],
      words.map(({ key }) => key),
      words.map(({ byAgent }) => byAgent),
      words.map(({ text }) => text),
    ],
  );
  await query("update shared_chat set last_n = $2 where id = $1", [chat, last + words.length]);
}

/**
 * Begins one from a private chat of the person's, with what was said there. Their agent goes on working
 * in that one. Again with the same `id`, it changes nothing.
 */
export async function begin(
  person: Person,
  { id, conversation }: { id: string; conversation: string },
  attachSession: (session: string) => Pick<Session, "stream">,
  signal?: AbortSignal,
): Promise<void> {
  const [theirs] = await transaction(person, (query) =>
    query<{ title: string; session_id: string | null; kind: string }>(
      "select title, session_id, kind from conversation where id = $1",
      [conversation],
    ),
  );
  if (!theirs) throw refuse(404, "conversation_not_found", "You have no such conversation.");
  // It begins with words of the hub's, which would read as the person's.
  if (theirs.kind === "brief") throw refuse(409, "brief_not_shared", "A brief is not shared.");
  const view = theirs.session_id && (await viewOf(attachSession(theirs.session_id), signal));
  if (view && activeTurn(view)) {
    throw refuse(409, "still_writing", "Your agent is still writing there.");
  }
  const words = (view ? saidIn(view) : []).flatMap(({ turnId, asked, answer }) => [
    ...(asked
      ? [{ key: eventId("asked", conversation, turnId), text: asked, byAgent: false }]
      : []),
    ...(answer ? [{ key: answerKey(conversation, turnId), text: answer, byAgent: true }] : []),
  ]);
  try {
    await transaction(person, async (query) => {
      const own = [person.orgId, id, person.personId];
      await query(
        "insert into shared_chat (org_id, id, started_by, title) values ($1, $2, $3, $4)",
        [...own, theirs.title],
      );
      await query(
        "insert into shared_chat_member (org_id, chat_id, person_id) values ($1, $2, $3)",
        own,
      );
      await query(
        `insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id, read_to)
         values ($1, $2, $3, $4, $5)`,
        [...own, conversation, words.length],
      );
      await add(query, person, id, 0, words);
    });
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== "23505") throw error;
    const begun = await transaction(person, (query) =>
      query("select 1 from shared_chat_agent where chat_id = $1 and conversation_id = $2", [
        id,
        conversation,
      ]),
    );
    if (begun.length === 0) {
      throw refuse(409, "already_shared", "That chat is shared already.");
    }
  }
}

/** Lets a teammate in, or back in. */
export const letIn = (person: Person, chat: string, who: string | null) =>
  transaction(person, async (query) => {
    const { startedBy } = await held(query, chat);
    if (startedBy !== person.personId) throw notTheirs();
    const [there] = await query("select 1 from person where id = $1 and removed_at is null", [who]);
    if (!who || !there) throw memberNotFound();
    await query(
      `insert into shared_chat_member (org_id, chat_id, person_id) values ($1, $2, $3)
       on conflict (chat_id, person_id) do update set left_at = null`,
      [person.orgId, chat, who],
    );
  });

/** Takes a teammate out, or the person themselves. */
export const takeOut = (person: Person, chat: string, who: string | null) =>
  transaction(person, async (query) => {
    const { startedBy } = await held(query, chat);
    if (!who) throw memberNotFound();
    if (who !== person.personId && startedBy !== person.personId) throw notTheirs();
    await query(
      `update shared_chat_member set left_at = now()
        where chat_id = $1 and person_id = $2 and left_at is null`,
      [chat, who],
    );
  });

/** Says something as the person, once for each `key`, and gives its number. */
export const say = (person: Person, chat: string, key: string, text: string) =>
  transaction(person, async (query) => {
    const { last } = await held(query, chat);
    const [before] = await query<{ n: number }>(
      "select n from shared_chat_message where chat_id = $1 and person_id = $2 and key = $3",
      [chat, person.personId, key],
    );
    if (before) return before.n;
    await add(query, person, chat, last, [{ key, text, byAgent: false }]);
    return last + 1;
  });

/** The chat, who is in it, and what was said after the message numbered `after`. */
export const read = (person: Person, id: string, after: number) =>
  transaction(person, async (query) => {
    const [chat] = await query<{ id: string; title: string; startedBy: string; last: number }>(
      `select id, title, started_by as "startedBy", last_n as last from shared_chat where id = $1`,
      [id],
    );
    if (!chat) throw notFound();
    const people = await query<{ id: string; name: string }>(
      `select p.id, p.display_name as name
         from shared_chat_member m join person p on p.id = m.person_id
        where m.chat_id = $1 and m.left_at is null and p.removed_at is null
        order by m.joined_at, p.id`,
      [id],
    );
    // Who said it is what the hub saved, whatever the words claim.
    const messages = await query(
      `select m.n, m.person_id as person, p.display_name as name, m.by_agent as "byAgent", m.text,
              m.sent_at as at
         from shared_chat_message m join person p on p.id = m.person_id
        where m.chat_id = $1 and m.n > $2 order by m.n limit ${PAGE}`,
      [id, after],
    );
    return { chat, people, messages };
  });

/** The shared chats this person is in, the one with the newest message first. */
export const list = (person: Person) =>
  transaction(person, (query) =>
    query(
      `select c.id, c.title, coalesce(m.sent_at, c.created_at) as "lastActive"
         from shared_chat c
         left join shared_chat_message m on m.chat_id = c.id and m.n = c.last_n
        order by "lastActive" desc, c.id limit ${LISTED}`,
    ),
  );
