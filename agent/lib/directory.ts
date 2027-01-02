// The organization's active people and how each one's main agent stands (ORY-430). Read through
// `app_directory()` and `app_waiting()` so nothing private of another person's agent or Inbox leaves them.
import { calledOf } from "#lib/about.ts";
import type { Person } from "#lib/auth-person.ts";
import { type Query, transaction } from "#lib/db.ts";
import { stillAway } from "#lib/scheduler.ts";
import { isWorking } from "#lib/working.ts";

/** How a teammate's main agent stands right now, without saying in which chat or for how long. */
export type DirectoryState = "off" | "waiting" | "working" | "ready";

export type DirectoryAgent = {
  id: string;
  name: string;
  look: number | null;
  state: DirectoryState;
};

export type DirectoryEntry = {
  id: string;
  name: string;
  title: string;
  awayUntil: string;
  agent: DirectoryAgent;
};

type DirectoryRow = {
  id: string;
  name: string;
  title: string;
  away_until: string;
  time_zone: string | null;
  agent_id: string;
  agent_name: string;
  agent_look: number | null;
  agent_off: boolean;
};

/**
 * Picks the first state that holds: off, waiting, working, else ready.
 * Kept in one small function so a later step can change where working is kept.
 */
export function stateOf(facts: {
  off: boolean;
  waiting: boolean;
  working: boolean;
}): DirectoryState {
  if (facts.off) return "off";
  if (facts.waiting) return "waiting";
  if (facts.working) return "working";
  return "ready";
}

/** Reads the directory inside an existing transaction scoped to `person`. */
export async function directoryIn(query: Query, _person: Person): Promise<DirectoryEntry[]> {
  const rows = await query<DirectoryRow>(
    `select d.id, d.name, d.title,
            coalesce(to_char(d.away_until, 'YYYY-MM-DD'), '') as away_until,
            p.time_zone,
            d.agent_id, d.agent_name, d.agent_look, d.agent_off
       from app_directory() d
       join person p on p.id = d.id
      order by p.created_at asc, p.id asc`,
  );
  const waitingRows = await query<{ person_id: string }>("select app_waiting() as person_id");
  const waiting = new Set(waitingRows.map(({ person_id }) => person_id));
  const now = Date.now();
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    title: row.title,
    awayUntil: stillAway(row.away_until, row.time_zone),
    agent: {
      id: row.agent_id,
      name: calledOf(true, row.agent_name),
      look: row.agent_look,
      state: stateOf({
        off: row.agent_off,
        waiting: waiting.has(row.id),
        working: isWorking(row.id, row.agent_id, now),
      }),
    },
  }));
}

/** Every active person in `person`'s organization and how their main agent stands. */
export const directoryOf = (person: Person): Promise<DirectoryEntry[]> =>
  transaction(person, (query) => directoryIn(query, person));
