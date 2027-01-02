// What was said last in a chat, for the lists of them (docs/design.md, section 8): a piece of a query, `c` its
// conversation. A file of its own, as said.ts, which keeps the words, and job.ts load each other.

/** How much of a line is shown. */
export const SHOWN = 160;

// A chat that worked for a shared one goes with it: once they are out of that, what its people said to each
// other is not theirs to see.
export const IS_THEIRS = `not exists (select 1 from shared_chat_agent a where a.conversation_id = c.id
  and a.chat_id not in (select app_chats()))`;

/** A brief's own chat, once the brief was said in the main chat (say-brief.ts): it would be there twice. */
// ponytail: of two in one day the first is there again, as the day's row is the second's.
export const IS_SAID_BRIEF = `exists (select 1 from brief b
  where b.session_id = c.session_id and b.conversation_id <> c.id)`;

const FIRST = "split_part(s.text, chr(10), 1)";
/**
 * The first line of the newest message, null where there is none. Its index is `said_in_chat`. Of the sessions
 * before too, the newest first: eve may have been upgraded since anybody wrote there. In order already, so none
 * is read before the first that has one.
 */
export const NEWEST_LINE = `(select jsonb_build_object(
    'who', case when s.by_agent then 'agent' else 'you' end,
    'text', left(${FIRST}, ${SHOWN}) || case when char_length(${FIRST}) > ${SHOWN} then '…' else '' end)
  from (select session, n from unnest(c.past_sessions || c.session_id) with ordinality one (session, n)
         order by n desc) one
       cross join lateral (select by_agent, text from said
                            where person_id = c.person_id and session_id = one.session
                            order by said_at desc, id desc limit 1) s
 where ${IS_THEIRS}
 order by one.n desc limit 1)`;
export type NewestLine = { who: "you" | "agent"; text: string };
