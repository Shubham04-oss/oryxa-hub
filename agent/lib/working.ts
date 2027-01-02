// Which of the person's agents have a turn running, in whichever chat. eve knows it, and tells
// agent/hooks/working.ts; the frame reads it from here (hub-routes.ts).
import { MAIN } from "#lib/agents.ts";
import type { Person } from "#lib/auth-person.ts";
import type { Query } from "#lib/db.ts";

/**
 * How long a turn that eve says nothing more of still counts, as eve can end one without telling a
 * hook. Counted from its last event, not its first, so a turn may take all day: only one answer of a
 * model's, or one command on their Mac, is ever silent for long.
 */
// ponytail: nothing limits that command, and after an hour of one its agent says "Idle" until it ends.
export const SILENT_MS = 60 * 60_000;

// ponytail: in this process's memory, like the Mac's lines (mac-link.ts), so the hub runs as one
// instance. A restart empties it, so no turn that died with the hub is on it; eve's first event of one
// that goes on puts that back.
const running = new Map<
  string,
  // `asked`: when eve was last asked about it (`forgetDead`).
  { person: string; agent: string | null; heard: number; screen: boolean; asked?: number }
>();

/**
 * Keeps whether this session of theirs works, by the last that eve said of it. `onScreen`: whether the step that it
 * begins now is on the screen of their cloud computer (`isOnScreen`, browser.ts).
 */
export function noteWork(
  { personId: person }: Person,
  session: string,
  agent: string | null,
  { works, onScreen }: { works: boolean; onScreen?: boolean },
  now: Date,
): void {
  if (!works) return void running.delete(session);
  const before = running.get(session);
  // Until its next step is elsewhere: it thinks in between.
  const screen = onScreen ?? !!before?.screen;
  running.set(session, { ...before, person, agent, heard: now.getTime(), screen });
}

/** How long a turn says nothing until eve is asked whether it still runs. */
const QUIET_MS = 10_000;
/**
 * How long its answer holds, for every window and the Mac app's own look. To say so eve goes through all that it
 * ever kept of the chat: 1 MB and a tenth of a second for 20,000 pieces, which is half an hour of writing in all,
 * and ten times that for 200,000.
 */
const ASKED_MS = 60_000;

/** Forgets those of this person's turns that died with their session, of which eve tells no hook. */
export async function forgetDead(
  { personId }: Person,
  runs: (session: string) => Promise<boolean>,
): Promise<void> {
  await Promise.all(
    [...running].map(async ([session, turn]) => {
      const { person, heard, asked = 0 } = turn;
      const now = Date.now();
      if (person !== personId || now - heard < QUIET_MS || now - asked < ASKED_MS) return;
      turn.asked = now;
      // One that can't be read counts until `SILENT_MS`.
      if (await runs(session).catch(() => true)) return;
      // Unless the next turn has begun meanwhile.
      if (running.get(session)?.heard === heard) running.delete(session);
    }),
  );
}

/** Whether a turn of this person's main agent runs right now, without saying in which chat or for how long. */
export function isWorking(personId: string, mainAgentId: string, now = Date.now()): boolean {
  for (const { person, agent, heard } of running.values()) {
    if (person === personId && (agent === null || agent === mainAgentId) && now - heard < SILENT_MS)
      return true;
  }
  return false;
}

/** How far the job `j` says it is, as a column. */
export const PROGRESS = `case when j.progress_of is not null
  then jsonb_build_object('done', j.progress_done, 'of', j.progress_of) end as progress`;
export type Progress = { done: number; of: number };

/**
 * Whose turns run, and in which chats: null for one that is in none, as from Slack. The chat's row says
 * whose it is; before a first turn's session is on it, the turn's own caller does. The title is for the
 * person's own screen, and none for the main chat, which is called nothing. `computer` when its last step
 * was on the screen of their cloud computer, so that a live picture of that shows it at work.
 */
export async function workingOf(query: Query, { personId }: Person) {
  const mine = [...running].filter(
    ([, { person, heard }]) => person === personId && Date.now() - heard < SILENT_MS,
  );
  if (!mine.length) return [];
  return query<{
    agent: string;
    conversationId: string | null;
    askedIn: string | null;
    title: string | null;
    progress: Progress | null;
    computer: boolean;
  }>(
    `select c.id as "conversationId", j.asked_in as "askedIn",
            case when not c.main then c.title end as title, ${PROGRESS}, w.screen as computer,
            coalesce(case when c.id is null then w.agent else c.agent_id end, ${MAIN}) as agent
       from unnest($1::text[], $2::uuid[], $3::boolean[]) as w (session, agent, screen)
            left join conversation c on c.session_id = w.session
            left join job j on j.conversation_id = c.id`,
    [
      mine.map(([session]) => session),
      mine.map(([, { agent }]) => agent),
      mine.map(([, { screen }]) => screen),
    ],
  );
}
