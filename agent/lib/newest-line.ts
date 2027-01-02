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
const lineIn = (session: string) => `(select jsonb_build_object(
    'who', case when s.by_agent then 'agent' else 'you' end,
    'text', left(${FIRST}, ${SHOWN}) || case when char_length(${FIRST}) > ${SHOWN} then '…' else '' end)
  from said s
 where s.person_id = c.person_id and s.session_id = ${session} and ${IS_THEIRS}
 order by s.said_at desc, s.id desc limit 1)`;
/**
 * The first line of the newest message, null where there is none. Its index is `said_in_chat`. Of the session
 * before too: nobody may have written yet in the one that the chat went on in.
 */
export const NEWEST_LINE = `coalesce(${lineIn("c.session_id")},
  ${lineIn("c.past_sessions[cardinality(c.past_sessions)]")})`;
export type NewestLine = { who: "you" | "agent"; text: string };
