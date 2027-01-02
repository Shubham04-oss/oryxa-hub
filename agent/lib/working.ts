// Which of the person's agents have a turn running, in whichever chat and whichever process of the hub. eve knows
// it, and tells agent/hooks/working.ts; the frame reads it from here (hub-routes.ts).
import { MAIN } from "#lib/agents.ts";
import type { Person } from "#lib/auth-person.ts";
import { HUB, join } from "#lib/bus.ts";
import { type Query, transaction } from "#lib/db.ts";

/**
 * How long a turn that eve says nothing more of still counts, as eve can end one without telling a
 * hook. Counted from its last event, not its first, so a turn may take all day: only one answer of a
 * model's, or one command on their Mac, is ever silent for long.
 */
// ponytail: nothing limits that command, and after an hour of one its agent says "Idle" until it ends.
export const SILENT_MS = 60 * 60_000;

/** How often a turn that goes on as it was is written down: well within `QUIET_MS`. */
const WRITE_MS = 5_000;
/** What this process wrote last of each session (`working`, docs/schema.md). */
// ponytail: one short entry for each session stays here until the hub restarts, and for `WRITE_MS` after another
// process wrote, what this one knows can be what was before.
const written = new Map<
  string,
  { works: boolean; turn?: string; agent: string | null; screen?: boolean; at: number }
>();

/**
 * Keeps whether this session of theirs works, by the last that eve said of it. `onScreen`: whether the step that it
 * begins now is on the screen of their cloud computer (`isOnScreen`, browser.ts).
 */
export async function noteWork(
  person: Person,
  session: string,
  agent: string | null,
  { works, turn, onScreen }: { works: boolean; turn?: string; onScreen?: boolean },
  now: Date,
): Promise<void> {
  const before = written.get(session);
  const at = now.getTime();
  const isSame =
    before?.works === works &&
    (!works ||
      // eve's first word of a turn is without its id.
      ((before.turn === turn || !before.turn) &&
        before.agent === agent &&
        (onScreen === undefined || onScreen === before.screen)));
  if (isSame && at >= before.at && at - before.at < WRITE_MS) {
    before.turn = turn;
    return;
  }
  // One that is not there writes nothing (`hub_process`).
  if (works) await join().catch(() => {});
  await transaction(person, (query) =>
    works
      ? query(
          // Until its next step is elsewhere it is on the screen still: it thinks in between.
          `insert into working (org_id, person_id, session_id, agent_id, on_screen, heard_at, hub_id)
           select $1, $2, $3, $4, coalesce($5, false), $6, h.id from hub_process h where h.id = $7
           on conflict (person_id, session_id) do update
             set agent_id = excluded.agent_id, on_screen = coalesce($5, working.on_screen),
                 heard_at = excluded.heard_at, hub_id = excluded.hub_id`,
          [person.orgId, person.personId, session, agent, onScreen ?? null, now, HUB],
        )
      : query("delete from working where session_id = $1", [session]),
  );
  written.set(session, { works, turn, agent, screen: onScreen ?? before?.screen, at });
}

/** How long a turn says nothing until eve is asked whether it still runs. */
const QUIET_MS = 10_000;
/**
 * How long its answer holds, for every window and the Mac app's own look. To say so eve goes through all that it
 * ever kept of the chat: 1 MB and a tenth of a second for 20,000 pieces, which is half an hour of writing in all,
 * and ten times that for 200,000.
 */
const ASKED_MS = 60_000;

/**
 * Of these turns of this person's those that go on. Forgets the ones that died with their session, of which eve
 * tells no hook. What a process of the hub was at goes with its row (`hub_process`).
 */
export async function goingOn<Turn extends { session: string; quiet: boolean }>(
  person: Person,
  turns: Turn[],
  runs: (session: string) => Promise<boolean>,
): Promise<Turn[]> {
  const quiet = turns.filter((turn) => turn.quiet).map(({ session }) => session);
  if (!quiet.length) return turns;
  const now = Date.now();
  // Of several windows that look at once, one asks.
  const asked = await transaction(person, (query) =>
    query<{ session: string; heard: Date }>(
      `update working set asked_at = $2
        where session_id = any($1) and (asked_at is null or asked_at <= $3)
        returning session_id as session, heard_at as heard`,
      [quiet, new Date(now), new Date(now - ASKED_MS)],
    ),
  );
  const dead = new Set<string>();
  await Promise.all(
    asked.map(async ({ session, heard }) => {
      // One that can't be read counts until `SILENT_MS`.
      if (await runs(session).catch(() => true)) return;
      // Unless the next turn has begun meanwhile.
      const gone = await transaction(person, (query) =>
        query("delete from working where session_id = $1 and heard_at = $2 returning 1", [
          session,
          heard,
        ]),
      );
      if (gone.length) dead.add(session);
    }),
  );
  return turns.filter(({ session }) => !dead.has(session));
}

/**
 * Who in the asker's organization has a turn running right now, in whichever process, and which agent's it is: the
 * main one's by its id, or null where eve was not told one. Never in which chat.
 */
export const whoWorks = (query: Query) =>
  query<{ person: string; agent: string | null }>(
    "select person_id as person, agent_id as agent from app_working($1)",
    [new Date(Date.now() - SILENT_MS)],
  );

/** How far the job `j` says it is, as a column. */
export const PROGRESS = `case when j.progress_of is not null
  then jsonb_build_object('done', j.progress_done, 'of', j.progress_of) end as progress`;
export type Progress = { done: number; of: number };

/**
 * Whose turns run, and in which chats: null for one that is in none, as from Slack. The chat's row says
 * whose it is; before a first turn's session is on it, the turn's own caller does. The title is for the
 * person's own screen, and none for the main chat, which is called nothing. `computer` when its last step
 * was on the screen of their cloud computer, so that a live picture of that shows it at work. `quiet` is one that
 * eve is to be asked about (`goingOn`).
 */
export function workingOf(query: Query) {
  const now = Date.now();
  return query<{
    agent: string;
    conversationId: string | null;
    askedIn: string | null;
    title: string | null;
    progress: Progress | null;
    computer: boolean;
    session: string;
    quiet: boolean;
  }>(
    `select c.id as "conversationId", j.asked_in as "askedIn",
            case when not c.main then c.title end as title, ${PROGRESS}, w.on_screen as computer,
            coalesce(case when c.id is null then w.agent_id else c.agent_id end, ${MAIN}) as agent,
            w.session_id as session,
            w.heard_at <= $2 and (w.asked_at is null or w.asked_at <= $3) as quiet
       from working w
            left join conversation c on c.session_id = w.session_id
            left join job j on j.conversation_id = c.id
      where w.heard_at > $1 order by w.session_id`,
    [now - SILENT_MS, now - QUIET_MS, now - ASKED_MS].map((at) => new Date(at)),
  );
}
