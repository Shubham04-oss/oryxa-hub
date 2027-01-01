// Which of the person's chats ended a turn that they have not looked at. agent/hooks/inbox.ts says
// when one ends, and the web app up to when they have looked (hub-routes.ts), both in eve's time.
import type { TurnObservation } from "eve/events";
import { CALLED, MAIN } from "#lib/agents.ts";
import type { Person } from "#lib/auth-person.ts";
import { type Query, transaction } from "#lib/db.ts";

// ponytail: the newest only. Past that a chat has no mark until newer ones are opened, and is then told
// of as if it had just ended; page through them once someone leaves so many unread.
const LISTED = 100;

/** Only a chat's last turn counts, so the one before is news no more once the next begins. */
export const turnBegan = (person: Person, session: string) =>
  transaction(person, (query) =>
    query("update conversation set ended_at = null where session_id = $1", [session]),
  );

/**
 * Keeps how a turn ended, and whether that took long enough to tell of it: a minute, without what it
 * waited for an answer. What the hub `posted` counts too: a reminder, what a clock or the end of a job began,
 * as nobody was there, or the rest of a reply, which took longer, as a Mac is called asleep only after one.
 * Never one that is `quiet`: what came of a task, which the chat that asked is about to say, or a brief, which
 * has a notification of its own.
 */
// ponytail: the wait for a sign-in counts as work, as the Inbox, which knows the waits, has none.
export const turnEnded = (
  person: Person,
  session: string,
  turn: TurnObservation,
  posted?: "rest" | "reminder" | "schedule" | "quiet",
) =>
  transaction(person, (query) =>
    query(
      `update conversation
          set ended_turn = $2, ended_at = $3, ended_failed = $4,
              ended_long = kind = 'chat' and not $8 and ($5 or $3::timestamptz - $6::timestamptz - coalesce(
                (select sum(upper(waited) - lower(waited))
                   from (select unnest(range_agg(tstzrange(opened_at, settled_at))) as waited
                           from inbox_item where session_id = $1 and turn_id = $2) asked),
                '0') >= '1 minute'),
              ended_reminder = $7
        where session_id = $1 and kind in ('chat', 'brief')`,
      [
        ...[session, turn.turnId, turn.endedAt, turn.outcome === "failed", Boolean(posted)],
        ...[turn.startedAt, posted === "reminder", posted === "quiet"],
      ],
    ),
  );

/**
 * eve's id of the turn that ended in a chat `c`. eve counts them anew in each session, so once the main chat
 * has gone on in another, the id says in which: else that turn would count as told of already.
 */
export const ENDED_TURN = `c.ended_turn || case when c.past_sessions = '{}' then ''
  else '.' || cardinality(c.past_sessions) end`;

/** The marks, newest first, with what a notification may say: ids and the agent's name alone. */
export const unseenOf = (query: Query) =>
  query<{
    conversationId: string;
    agent: string;
    name: string;
    turn: string;
    at: Date;
    failed: boolean;
    long: boolean;
    reminder: boolean;
  }>(
    `select c.id as "conversationId", coalesce(c.agent_id, ${MAIN}) as agent, ${CALLED} as name,
            ${ENDED_TURN} as turn, c.ended_at as at, c.ended_failed as failed, c.ended_long as long,
            coalesce(c.ended_reminder, false) as reminder
       from conversation c
      where c.ended_at > coalesce(c.seen_at, '-infinity')
      order by c.ended_at desc, c.id limit $1`,
    [LISTED],
  );
